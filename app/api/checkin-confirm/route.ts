// 室内タブレットの「登録の確認と撮影だけ」（/checkin/<物件ID>・対象は lib/checkin-roster-confirm.ts の物件だけ）。
//   { action: "list", propertyId }  → いま滞在中の予約の登録者を伏せ字で返す。出せないときは { ok: true, guests: [] }（画面は今までのフォームに戻す）
//   { action: "send", payload }     → 選んだ登録者（ref）に写真を結びつけて「本人確認」タブに記録する
// どちらも室内の印（httpOnly Cookie の物件の鍵）が要る。予約リンク・位置情報のみの入口では使えない。
// 応答に出すのは伏せ字の名前・ref・旅券の撮影が要るか・受付番号だけ。氏名・予約番号・日程は応答にもログにも出さない。キャッシュさせない。
import { NextRequest, NextResponse } from "next/server";
import { batchGetSheetValues, fetchProperties, type Property } from "@/lib/guest-register";
import { CHECKIN_COOKIE, checkinSecretsFromEnv, readCheckinAccess } from "@/lib/checkin-verify";
import {
  confirmNote, currentRegistrants, decideConfirmGuest, isRosterConfirmProperty, parseConfirmInput, registrantViews, rosterConfirmNames,
  rosterGuestRanges, rosterGuestsFromRanges, type CurrentRegistrants,
} from "@/lib/checkin-roster-confirm";
import { saveCheckin } from "@/lib/checkin-record";
import { allowedOrigin, getClientIp, makeRateLimiter } from "@/lib/guest-register-request";
import { jstNow } from "@/lib/checkin-booking-lookup";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// 1 人ずつ送る・同じ建物の端末が同じ回線を使うので、まとめて送る /api/checkin-verify（10 回）より多く取る
const checkSendRate = makeRateLimiter(60, 60 * 60 * 1000);
const checkListRate = makeRateLimiter(120, 60 * 60 * 1000);

type ErrorCode = "entry" | "rate" | "format" | "changed" | "residence" | "passport" | "photoRead" | "photoUpload" | "record" | "server";

function reply(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store, max-age=0" } });
}
const fail = (code: ErrorCode, status: number) => reply({ ok: false, code }, status);

async function loadRegistrants(property: Property, properties: Property[], secret: string, now: Date): Promise<CurrentRegistrants> {
  const ranges = rosterGuestRanges(property.type);
  const rows = rosterGuestsFromRanges(property.type, await batchGetSheetValues(ranges));
  return currentRegistrants(rows, rosterConfirmNames(property.id, properties), now, property.id, secret);
}

export async function POST(req: NextRequest) {
  if (!allowedOrigin(req)) return fail("entry", 403);
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return fail("format", 400);
  }
  if (!body || typeof body !== "object" || (body.action !== "list" && body.action !== "send")) return fail("format", 400);
  const sending = body.action === "send";
  if (!(sending ? checkSendRate : checkListRate)(getClientIp(req))) return fail("rate", 429);

  const input = sending ? parseConfirmInput(body.payload) : null;
  if (sending && !input) return fail("format", 400);
  const propertyId = input ? input.propertyId : typeof body.propertyId === "string" ? body.propertyId : "";

  const secrets = checkinSecretsFromEnv();
  const access = readCheckinAccess(req.cookies.get(CHECKIN_COOKIE)?.value, propertyId, secrets);
  if (access?.via !== "qr" || !isRosterConfirmProperty(propertyId)) return fail("entry", 403);

  let property: Property | undefined;
  let current: CurrentRegistrants;
  try {
    const properties = await fetchProperties();
    property = properties.find((p) => p.id === propertyId && p.active);
    if (!property) return fail("entry", 403);
    current = await loadRegistrants(property, properties, secrets.room, new Date());
  } catch (e) {
    console.error("[checkin-confirm] roster read failed:", e);
    return fail("server", 500);
  }
  if (!current.ok) console.warn(`[checkin-confirm] no list reason=${current.reason} property=${property.id}`);

  if (!input) return reply({ ok: true, guests: current.ok ? registrantViews(current.registrants) : [] });

  // 一覧を出した後に組が替わった・登録が変わった → 別の予約に写真を付けない
  const registrant = current.ok ? current.registrants.find((r) => r.ref === input.ref) : undefined;
  if (!current.ok || !registrant) return fail("changed", 409);
  const decided = decideConfirmGuest(registrant, input);
  if (!decided.ok) return fail(decided.code, 400);

  const saved = await saveCheckin(
    { propertyId: property.id, bookingRef: current.booking, lastName: "", arrivalDate: current.checkin, guests: [decided.guest], geo: input.geo },
    property, "qr", confirmNote(current.groupId, current.booking), jstNow(new Date()).date,
  );
  if (!saved.ok) return fail(saved.reason, saved.reason === "photoRead" ? 400 : 500);
  return reply({ ok: true, receiptId: saved.receiptId });
}
