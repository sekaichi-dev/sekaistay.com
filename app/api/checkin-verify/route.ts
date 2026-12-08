// チェックイン時の本人確認の受付。入口は 3 つ（室内 QR・予約ごとのリンク・位置情報のみ。判定は decideCheckinEntry）。写真を名簿フォルダへ置き「本人確認」タブに記録する。
// 予約リンクと位置情報のみは、位置情報が物件の近く（GEO_NEAR_M 以内）のときだけ受ける。予約リンクの予約番号はリンクの予約 ID。
// 写真本体はここに来ない（名簿フォームと同じく /api/guest-register/photo-session の URL へ直接 PUT 済みの Drive ID を受ける）。
// QR の鍵は /c/<物件ID> が置いた httpOnly Cookie から読む（本文には入れない）。
// 室内 QR・位置情報のみはゲストに予約を入力させない（2026-12-06）。受信時刻（JST）にその物件に滞在中の予約を名簿から探して予約番号の列に入れる。
// 見つからない・決まらない・読めないときは空のまま受け、備考に「要確認」を残す（受付は止めない）。予約の情報は応答に出さない。
import { NextRequest, NextResponse } from "next/server";
import {
  appendSheetRows, batchGetSheetValues, claimStagedPhoto, ensurePassportFolder, fetchProperties, nowJstString, sanitizeFilePart, StagedPhotoError,
} from "@/lib/guest-register";
import {
  BOOKING_AUTO_FOUND_NOTE, BOOKING_AUTO_NONE_NOTE, CHECKIN_COOKIE, CHECKIN_SHEET_RANGE, buildCheckinRows, checkinPhotoBaseName, decideCheckinEntry, checkinSecretsFromEnv, geoDistance, listCheckinPhotos,
  makeCheckinReceiptId, parseCheckinInput, readCheckinAccess,
} from "@/lib/checkin-verify";
import { allowedOrigin, getClientIp, makeRateLimiter } from "@/lib/guest-register-request";
import { PHOTO_CLAIM_CONCURRENCY, mapLimit } from "@/lib/guest-register-limits";
import { resolveCurrentBooking, rosterLookupRanges, rosterStaysFromRanges } from "@/lib/checkin-booking-lookup";

export const runtime = "nodejs";
export const maxDuration = 60;

const checkRate = makeRateLimiter(10, 60 * 60 * 1000);

const ERR = {
  origin: "Forbidden origin",
  rate: "送信回数の上限に達しました。時間をおいてお試しください / Too many requests. Please try again later.",
  format: "リクエストの形式が不正です / Invalid request",
  qr: "このQRコード・リンクは無効です。お部屋に掲示のQRコードを読み取ってください / This QR code or link is not valid. Please scan the code posted in your room.",
  geoMissing: "位置情報の利用を許可してから、もう一度送信してください（お宿にいることの確認に使います）。許可できない場合は、お部屋に掲示のQRコードからお送りください / Please allow location access and send again (we use it to confirm you are at the property). If you cannot, use the QR code posted in your room.",
  geoEntryMissing: "位置情報の利用を許可して、もう一度送信してください（お宿にいることの確認に使います）。許可できない場合は運営までご連絡ください / Please allow location access and send again (we use it to confirm you are at the property). If you cannot, please contact us.",
  geoCoarse: "現在地を正確に取得できませんでした。窓際や屋外で、もう一度送信してください / We could not get an accurate location. Please move near a window or outside and send again.",
  stale: "別の予約のリンクが開かれたため、この画面からは送信できません。ご案内したリンクを開き直してください / Another booking's link was opened in this browser. Please open the link we sent you again.",
  geoFar: "現在地がお宿から離れています。お部屋、またはお宿のすぐ近くで送信してください / You appear to be away from the property. Please send from your room or right outside the property.",
  booking: "予約番号、または姓と到着日を入力してください / Enter your booking number, or your last name and arrival date.",
  photos: "宿泊者全員の写真を撮影してください / Please take the photos for every guest.",
  name: "宿泊者の氏名を入力してください / Please enter each guest's name.",
  passport: "国外にお住まいの方はパスポートの顔写真ページも撮影してください / Guests living outside Japan: please also photograph the passport photo page.",
  closed: "現在受付できません。運営までご連絡ください / Not accepting right now. Please contact us.",
  server: "サーバーエラーが発生しました。時間をおいてお試しください / Server error. Please try again later.",
  photoRead: "写真を読み込めませんでした。もう一度撮影してください / We could not read the photo. Please take it again.",
  photoUpload: "写真の保存に失敗しました。時間をおいてお試しください / Could not save the photo. Please try again.",
  record: "受付に失敗しました。時間をおいてお試しください / Could not complete. Please try again.",
};

function todayJstIso(): string {
  return new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export async function POST(req: NextRequest) {
  if (!allowedOrigin(req)) return NextResponse.json({ error: ERR.origin }, { status: 403 });
  if (!checkRate(getClientIp(req))) return NextResponse.json({ error: ERR.rate }, { status: 429 });

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: ERR.format }, { status: 400 });
  }
  // honeypot: bot が埋めたら成功を装って破棄
  if (typeof body.website === "string" && body.website.length > 0) {
    return NextResponse.json({ ok: true, receiptId: makeCheckinReceiptId() });
  }

  const { input, error } = parseCheckinInput(body.payload);
  if (!input) {
    const status = error === "invalid qr" ? 403 : 400;
    const message = error === "invalid qr" ? ERR.qr
      : error === "guests" || error === "selfie" ? ERR.photos
      : error === "name" || error === "residence" ? ERR.name
      : error === "passport" ? ERR.passport
      : error === "invalid payload" ? ERR.format : ERR.booking;
    return NextResponse.json({ error: message }, { status });
  }

  // 秘密が両方とも未設定なら何も受け付けない（fail-closed）。片方だけならその入口だけ readCheckinAccess が通す
  const secrets = checkinSecretsFromEnv();
  if (!secrets.room && !secrets.link) {
    console.error("[checkin-verify] CHECKIN_QR_SECRET / CHECKIN_LINK_SECRET not configured");
    return NextResponse.json({ error: ERR.closed }, { status: 503 });
  }
  const cookieAccess = readCheckinAccess(req.cookies.get(CHECKIN_COOKIE)?.value, input.propertyId, secrets);
  const claimedVia = (body.payload as { via?: unknown } | undefined)?.via;

  let property;
  try {
    property = (await fetchProperties()).find((p) => p.id === input.propertyId && p.active);
  } catch (e) {
    console.error("[checkin-verify] properties fetch failed:", e);
    return NextResponse.json({ error: ERR.server }, { status: 500 });
  }

  const decision = decideCheckinEntry({ access: cookieAccess, claimedVia, bookingRef: input.bookingRef, property, geo: input.geo });
  if (!decision.ok) {
    if (decision.status === 422 && property) {
      // 物件の位置がずれている（郊外）・ゲストが本当に離れている、の切り分け用に距離と誤差を残す
      const tag = cookieAccess?.via === "link" ? `link geo rejected property=${property.id} booking=${cookieAccess.bookingId}` : `geo-entry rejected property=${property.id}`;
      console.warn(`[checkin-verify] ${tag} result=${decision.geo} distance=${geoDistance(input.geo, property) ?? "-"} accuracy=${input.geo.accuracy ?? "-"}`);
    }
    return NextResponse.json(decision.status === 422 ? { error: ERR[decision.reason], geo: decision.geo } : { error: ERR[decision.reason] }, { status: decision.status });
  }
  const access = decision.access;
  if (!property) return NextResponse.json({ error: ERR.qr }, { status: 403 });
  if (access.via === "link") {
    input.lastName = "";
    input.arrivalDate = "";
  }

  // 予約番号が無い送信（室内 QR・位置情報のみ）は名簿から滞在中の予約を探す。旧画面から届いた予約番号はそのまま使う
  let bookingNote = "";
  if (access.via !== "link" && !input.bookingRef) {
    try {
      const ranges = rosterLookupRanges(property.type);
      const found = resolveCurrentBooking(rosterStaysFromRanges(property.type, await batchGetSheetValues(ranges)), property.name, new Date());
      if (found.ok) {
        input.bookingRef = found.booking;
        bookingNote = found.booking ? BOOKING_AUTO_FOUND_NOTE : `${BOOKING_AUTO_FOUND_NOTE}（予約番号なし・名簿の受付ID ${found.groupId || "なし"}）`;
      } else {
        bookingNote = BOOKING_AUTO_NONE_NOTE;
        console.warn(`[checkin-verify] booking lookup ${found.reason} property=${property.id}`);
      }
    } catch (e) {
      bookingNote = BOOKING_AUTO_NONE_NOTE;
      console.error("[checkin-verify] roster lookup failed:", e);
    }
  }

  const receiptId = makeCheckinReceiptId();
  const receivedAt = nowJstString();
  const periodDate = input.arrivalDate || todayJstIso();
  const bookingLabel = `本人確認_${input.bookingRef || sanitizeFilePart(input.lastName || input.guests[0].name)}`;

  let photoLinks: string[];
  try {
    let folderId: string | undefined;
    try {
      folderId = await ensurePassportFolder(periodDate, property.name, bookingLabel);
    } catch (e) {
      console.error("[checkin-verify] folder ensure failed (fallback to root):", e);
    }
    photoLinks = await mapLimit(listCheckinPhotos(input), PHOTO_CLAIM_CONCURRENCY, (ref) =>
      claimStagedPhoto(ref.fileId, checkinPhotoBaseName(property.id, receiptId, ref), folderId),
    );
  } catch (e) {
    if (e instanceof StagedPhotoError) {
      console.error("[checkin-verify] staged photo rejected:", e.message);
      return NextResponse.json({ error: ERR.photoRead }, { status: 400 });
    }
    console.error("[checkin-verify] drive claim failed:", e);
    return NextResponse.json({ error: ERR.photoUpload }, { status: 500 });
  }

  try {
    // RAW: ゲスト入力（姓）を含むので数式として解釈させない
    await appendSheetRows(CHECKIN_SHEET_RANGE, buildCheckinRows(input, property, receiptId, photoLinks, receivedAt, access.via, bookingNote), "RAW");
  } catch (e) {
    console.error("[checkin-verify] sheets append failed:", e);
    return NextResponse.json({ error: ERR.record }, { status: 500 });
  }

  return NextResponse.json({ ok: true, receiptId });
}
