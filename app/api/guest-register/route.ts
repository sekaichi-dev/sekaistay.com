import { NextRequest, NextResponse } from "next/server";
import {
  parseRegisterInput, validateGuests, validatePhotos, needsPassport, needsIdPhoto, makeGroupId, nowJstString,
  buildMinpakuRows, buildRyokanRows, appendRows, claimStagedPhoto, ensurePassportFolder,
  fetchProperties, sanitizeFilePart, StagedPhotoError,
} from "@/lib/guest-register";
import { allowedOrigin, getClientIp, makeRateLimiter } from "@/lib/guest-register-request";
import { PHOTO_CLAIM_CONCURRENCY, mapLimit } from "@/lib/guest-register-limits";
import { isExtraPrecheckinProperty, validatePrecheckin } from "@/lib/guest-register-precheckin";
import { isOrdinanceProperty, validateOrdinance } from "@/lib/guest-register-ordinance";

// 写真はここには来ない。ブラウザが /photo-session の URL へ直接置いた Drive ファイル ID だけを受け取り、
// 検証して名簿フォルダへ移す（送信本体は小さな JSON なので Vercel の 4.5MB 上限に当たらない）。
export const runtime = "nodejs";
export const maxDuration = 60;

const checkRate = makeRateLimiter(10, 60 * 60 * 1000);

export async function POST(req: NextRequest) {
  if (!allowedOrigin(req)) return NextResponse.json({ error: "Forbidden origin" }, { status: 403 });
  if (!checkRate(getClientIp(req))) {
    return NextResponse.json(
      { error: "送信回数の上限に達しました。時間をおいてお試しください / Too many requests. Please try again later." },
      { status: 429 },
    );
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "リクエストの形式が不正です / Invalid request" }, { status: 400 });
  }

  // honeypot: bot が埋めたら成功を装って破棄
  if (typeof body.website === "string" && body.website.length > 0) {
    return NextResponse.json({ ok: true, receiptId: makeGroupId() });
  }

  const { input, error: parseError } = parseRegisterInput(body.payload);
  if (!input) return NextResponse.json({ error: parseError }, { status: 400 });

  let property;
  try {
    const properties = await fetchProperties();
    property = properties.find((p) => p.id === input.propertyId && p.active);
  } catch (e) {
    console.error("[guest-register] properties fetch failed:", e);
    return NextResponse.json(
      { error: "サーバーエラーが発生しました。時間をおいてお試しください / Server error. Please try again later." },
      { status: 500 },
    );
  }
  if (!property) {
    return NextResponse.json({ error: "宿泊施設を選択してください / Please select the property" }, { status: 400 });
  }
  if (property.type === "民泊" && !property.licenseNo) {
    console.error(`[guest-register] property ${property.id} is 民泊 but has no 届出番号`);
    return NextResponse.json(
      { error: "この施設は現在受付できません。運営までご連絡ください / This property is not accepting registrations." },
      { status: 400 },
    );
  }

  const guestError = validateGuests(input, property.type);
  if (guestError) return NextResponse.json({ error: guestError }, { status: 400 });

  // 追加の事前ヒアリング対象物件（オーナー様の出迎え用）は生年月日・性別・到着時刻・駐車場も必須（職業・宿泊目的は任意）
  if (isExtraPrecheckinProperty(property.id)) {
    const precheckinError = validatePrecheckin(input);
    if (precheckinError) return NextResponse.json({ error: precheckinError }, { status: 400 });
  }

  // 条例で記載事項が増える物件は生年月日・到着/出発時刻・（国内住所なしは）前泊地・行先地も必須
  if (isOrdinanceProperty(property.id)) {
    // 室名・前泊地などの列は旅館業用タブにしか無い。物件マスタの形態が違うと黙って欠けるので受け付けない
    if (property.type !== "旅館業") {
      console.error(`[guest-register] property ${property.id} needs 旅館業 columns but 物件マスタ type is ${property.type}`);
      return NextResponse.json(
        { error: "この施設は現在受付できません。運営までご連絡ください / This property is not accepting registrations." },
        { status: 400 },
      );
    }
    const ordinanceError = validateOrdinance(input);
    if (ordinanceError) return NextResponse.json({ error: ordinanceError }, { status: 400 });
  }

  const photoError = validatePhotos(input);
  if (photoError) return NextResponse.json({ error: photoError }, { status: 400 });

  const groupId = makeGroupId();
  const receivedAt = nowJstString();
  const datePart = input.checkin.replaceAll("-", "");

  let photoLinks: (string | null)[];
  let facePhotoLinks: (string | null)[];
  let idPhotoLinks: (string | null)[];
  try {
    // 保管先: 報告期間（2ヶ月区切り）/ 物件 / 予約（受付ID_代表者）。フォルダ作成に失敗しても登録は止めない。
    let folderId: string | undefined;
    try {
      folderId = await ensurePassportFolder(input.checkin, property.name, `${groupId}_${sanitizeFilePart(input.guests[0].name)}`);
    } catch (e) {
      console.error("[guest-register] passport folder ensure failed (fallback to root):", e);
    }
    // 身分証（共有端末モード×国内住所あり）は旅券の写しと同じフォルダに「身分証_」の名前で置く
    const claims = input.guests.map((g) => {
      const base = `${property.id}_${datePart}_${sanitizeFilePart(g.name)}_${groupId}`;
      return [
        needsPassport(g) && g.photoFileId ? [g.photoFileId, base] : null,
        [g.facePhotoFileId, `顔写真_${base}`],
        needsIdPhoto(g, property.id) && g.idPhotoFileId ? [g.idPhotoFileId, `身分証_${base}`] : null,
      ] as const;
    });
    const links = await mapLimit(claims.flat(), PHOTO_CLAIM_CONCURRENCY, (c) =>
      c ? claimStagedPhoto(c[0], c[1], folderId) : Promise.resolve(null),
    );
    photoLinks = input.guests.map((_, i) => links[i * 3]);
    facePhotoLinks = input.guests.map((_, i) => links[i * 3 + 1]);
    idPhotoLinks = input.guests.map((_, i) => links[i * 3 + 2]);
  } catch (e) {
    if (e instanceof StagedPhotoError) {
      console.error("[guest-register] staged photo rejected:", e.message);
      return NextResponse.json(
        { error: "写真を読み込めませんでした。写真をもう一度添付してください / We could not read a photo. Please attach it again." },
        { status: 400 },
      );
    }
    console.error("[guest-register] drive claim failed:", e);
    return NextResponse.json(
      { error: "写真のアップロードに失敗しました。時間をおいてお試しください / Photo upload failed. Please try again." },
      { status: 500 },
    );
  }

  try {
    const rows = property.type === "民泊"
      ? buildMinpakuRows(input, property, groupId, photoLinks, facePhotoLinks, receivedAt, idPhotoLinks)
      : buildRyokanRows(input, property, groupId, photoLinks, facePhotoLinks, receivedAt, idPhotoLinks);
    await appendRows(property.type === "民泊" ? "民泊用" : "旅館業用", rows);
  } catch (e) {
    console.error("[guest-register] sheets append failed:", e);
    return NextResponse.json(
      { error: "登録に失敗しました。時間をおいてお試しください / Registration failed. Please try again." },
      { status: 500 },
    );
  }

  return NextResponse.json({ ok: true, receiptId: groupId });
}
