// 室内タブレットの「登録の確認と撮影だけ」（2026-12-17・ARCBLISS 太宰府口）。
// 名簿の入力は到着前に 1 回だけ（/guest-register）。到着後の端末では、いま滞在中の予約の登録者を伏せ字の名前で出し、
// 本人が選んで撮影する。氏名・予約番号・受付IDはサーバーの中だけで使い、画面には伏せ字と、登録者ごとの不透明な印（ref）だけを渡す。
// 滞在中の予約を 1 つに決めきれない・登録が無い・伏せ字で見分けられないときは一覧を出さず、今までのフォームで受ける。

import { createHmac } from "node:crypto";
import { parseGeo, type CaptureMethod, type GeoInput } from "./checkin-verify.ts";
import { resolveCurrentBooking, rosterLookupRanges, rosterStaysFromRanges, type RosterStay } from "./checkin-booking-lookup.ts";
import type { PropertyType } from "./guest-register.ts";

/** 対象の端末（物件 ID）→ 名簿で登録者を探す物件 ID。
 *  ⚠️ 室内の印は掲示用の QR と同じ鍵から作る。QR を掲示・配布している物件を足すと、過去に QR を読んだ人のスマホから
 *  後の組の伏せ字の一覧が見えるので足さない（ARCBLISS は QR の掲示が無く、鍵は備え付けの端末だけにある・2026-12-05 確認）。
 *  2A・2B の端末は「2階まるごと」（363084）の予約の方も使うので、両方の名簿を見る（両方に滞在中の予約があれば決めない） */
const ROSTER_CONFIRM: Readonly<Record<string, readonly string[]>> = {
  "363080": ["363080", "363084"],
  "363081": ["363081", "363084"],
  "363082": ["363082"],
  "363083": ["363083"],
  "363084": ["363084"],
};

/** 止め方: CHECKIN_ROSTER_CONFIRM=off（全端末が今までのフォームに戻る） */
export function isRosterConfirmProperty(propertyId: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.CHECKIN_ROSTER_CONFIRM ?? "").trim() !== "off" && Object.hasOwn(ROSTER_CONFIRM, propertyId);
}

/** 登録者を探す物件名（名簿の Q 列と照合する）。端末の物件自身が物件マスタに無ければ空 */
export function rosterConfirmNames(propertyId: string, properties: readonly { id: string; name: string }[]): string[] {
  const ids = Object.hasOwn(ROSTER_CONFIRM, propertyId) ? ROSTER_CONFIRM[propertyId] : [];
  const names = ids.map((id) => properties.find((p) => p.id === id)?.name || "");
  return names.every(Boolean) ? names : [];
}

export interface RosterGuest extends RosterStay {
  name: string;
  /** 国外在住か。登録時に国外在住の方だけ旅券の写しが必須なので「旅券写しの保存」列で決める。読めなければ null（画面で聞く） */
  abroad: boolean | null;
}

/** 予約の特定に使う列（rosterLookupRanges）に、氏名と「旅券写しの保存」（有/－）だけを足す。住所・旅券番号・連絡先・写真は読まない */
export function rosterGuestRanges(type: PropertyType): string[] {
  return [...rosterLookupRanges(type), ...(type === "民泊" ? ["民泊用!D6:D", "民泊用!O6:O"] : ["旅館業用!C6:C", "旅館業用!H6:H"])];
}

function abroadOf(v: string): boolean | null {
  const s = v.trim();
  return s === "有" ? true : s === "－" ? false : null;
}

export function rosterGuestsFromRanges(type: PropertyType, ranges: string[][][]): RosterGuest[] {
  const base = rosterLookupRanges(type).length;
  const cell = (i: number, r: number) => (ranges[i]?.[r]?.[0] ?? "").toString();
  return rosterStaysFromRanges(type, ranges.slice(0, base)).map((s, r) => ({ ...s, name: cell(base, r).trim(), abroad: abroadOf(cell(base + 1, r)) }));
}

const normName = (s: string) => s.normalize("NFKC").replace(/\s+/g, " ").trim();
const nameKey = (s: string) => normName(s).toUpperCase();

/** 伏せ字の名前。level 1 = 各語の先頭だけ、2 = 先頭と末尾（3 文字以上の語）、3 = 先頭 2 文字（4 文字以上の語）。
 *  1 文字の語は最初の語だけ見せる（「李 明」→「李 *」）。1 文字だけの名前は見せない */
export function maskName(name: string, level: 1 | 2 | 3 = 1): string {
  const words = normName(name).split(" ").filter(Boolean).map((w) => Array.from(w));
  return words.map((w, i) => {
    if (w.length === 1) return i === 0 && words.length > 1 ? w[0] : "*";
    if (level === 2 && w.length >= 3) return w[0] + "*".repeat(w.length - 2) + w[w.length - 1];
    if (level === 3 && w.length >= 4) return w[0] + w[1] + "*".repeat(w.length - 2);
    return w[0] + "*".repeat(w.length - 1);
  }).join(" ");
}

/** 全員を見分けられる伏せ字。同じ伏せ字になった人だけ段階を上げ、それでも同じなら null（別の人の登録に写真を付けないため一覧を出さない） */
export function maskNames(names: readonly string[]): string[] | null {
  const levels: (1 | 2 | 3)[] = names.map(() => 1);
  for (;;) {
    const masked = names.map((n, i) => maskName(n, levels[i]));
    const dup = masked.map((m) => masked.filter((x) => x === m).length > 1);
    if (!dup.some(Boolean)) return masked;
    if (dup.some((d, i) => d && levels[i] === 3)) return null;
    dup.forEach((d, i) => { if (d) levels[i] = (levels[i] + 1) as 2 | 3; });
  }
}

export interface Registrant {
  ref: string;
  masked: string;
  /** 以下はサーバーの中だけで使う */
  name: string;
  abroad: boolean | null;
}

export type CurrentRegistrants =
  | { ok: true; booking: string; groupId: string; checkin: string; registrants: Registrant[] }
  | { ok: false; reason: "none" | "ambiguous" | "checkout-unknown" | "no-key" | "changed" | "names" };

/** いま滞在中の予約（当日到着を含む・境界の時刻は resolveCurrentBooking と同じ）の登録者。names は rosterConfirmNames の結果。
 *  次のときは前後の組の名前を出しかねないので一覧を出さない:
 *   - 滞在中の予約を 1 つに決められない・退室日が分からない
 *   - 同じ予約番号の登録に、別の日程か別の部屋のものがある（日程・部屋の変更。どちらが今の予約か名簿だけでは決められない） */
export function currentRegistrants(rows: readonly RosterGuest[], names: readonly string[], now: Date, propertyId: string, secret: string): CurrentRegistrants {
  if (names.length === 0 || !secret) return { ok: false, reason: "none" };
  const wanted = new Set(names.map(normName));
  const here = rows.filter((r) => wanted.has(normName(r.propertyName))).map((r) => ({ ...r, propertyName: names[0] }));
  const found = resolveCurrentBooking(here, names[0], now);
  if (!found.ok) return found;
  if (!found.checkout) return { ok: false, reason: "checkout-unknown" };
  if (!found.booking && !found.groupId) return { ok: false, reason: "no-key" };
  const mine = rows.filter((r) => (found.booking ? r.booking === found.booking : !r.booking && r.groupId === found.groupId));
  if (mine.some((r) => normName(r.propertyName) !== normName(mine[0].propertyName) || r.checkin !== mine[0].checkin || r.checkout !== mine[0].checkout)) {
    return { ok: false, reason: "changed" };
  }
  // 同じ人が登録し直した行は 1 人にまとめる。居住地が食い違えば画面で聞く
  const people = new Map<string, { name: string; abroad: boolean | null }>();
  for (const r of mine) {
    const key = nameKey(r.name);
    if (!key) continue;
    const prev = people.get(key);
    // 一度食い違った（null）人は、後の行がそろっていても分からないままにする
    people.set(key, { name: r.name, abroad: prev && (prev.abroad === null || prev.abroad !== r.abroad) ? null : r.abroad });
  }
  const list = Array.from(people.entries());
  const masked = maskNames(list.map(([, p]) => p.name));
  if (list.length === 0 || !masked) return { ok: false, reason: "names" };
  const stay = `${found.booking ? `b:${found.booking}` : `g:${found.groupId}`}:${found.checkin}`;
  return {
    ok: true, booking: found.booking, groupId: found.groupId, checkin: found.checkin,
    registrants: list.map(([key, p], i) => ({
      ref: createHmac("sha256", secret).update(`checkin-registrant:${propertyId}:${stay}:${key}`).digest("hex").slice(0, 32),
      masked: masked[i], name: p.name, abroad: p.abroad,
    })),
  };
}

/** 画面に渡す 1 人分。passport = 旅券の撮影が要るか（null = 登録から分からないので画面で居住地を聞く） */
export interface RegistrantView { ref: string; masked: string; passport: boolean | null }

export function registrantViews(registrants: readonly Registrant[]): RegistrantView[] {
  return registrants.map((r) => ({ ref: r.ref, masked: r.masked, passport: r.abroad }));
}

export interface ConfirmInput {
  propertyId: string;
  ref: string;
  selfieFileId: string;
  passportFileId: string;
  method: CaptureMethod;
  /** 登録から居住地が分からないときだけ画面で聞いた答え */
  jaResident?: boolean;
  geo: GeoInput;
}

const DRIVE_ID_RE = /^[A-Za-z0-9_-]{10,128}$/;
const REF_RE = /^[0-9a-f]{32}$/;

export function parseConfirmInput(raw: unknown): ConfirmInput | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const s = (v: unknown) => (typeof v === "string" ? v : "");
  if (!s(r.propertyId) || s(r.propertyId).length > 20 || !REF_RE.test(s(r.ref)) || !DRIVE_ID_RE.test(s(r.selfieFileId))) return null;
  if (r.passportFileId && !DRIVE_ID_RE.test(s(r.passportFileId))) return null;
  return {
    propertyId: s(r.propertyId), ref: s(r.ref), selfieFileId: s(r.selfieFileId), passportFileId: s(r.passportFileId),
    method: r.method === "file" ? "file" : "camera",
    ...(typeof r.jaResident === "boolean" ? { jaResident: r.jaResident } : {}),
    geo: parseGeo(r.geo),
  };
}

/** 登録内容（分からなければ画面の答え）で居住地を決め、国外在住なら旅券の写真を求める。国内在住なら旅券の写真は受け取らない */
export function decideConfirmGuest(registrant: Pick<Registrant, "name" | "abroad">, input: ConfirmInput):
  | { ok: true; guest: { name: string; jaResident: boolean; selfieFileId: string; passportFileId: string; method: CaptureMethod } }
  | { ok: false; code: "residence" | "passport" } {
  const jaResident = registrant.abroad === null ? input.jaResident : !registrant.abroad;
  if (jaResident === undefined) return { ok: false, code: "residence" };
  if (!jaResident && !input.passportFileId) return { ok: false, code: "passport" };
  return { ok: true, guest: { name: registrant.name, jaResident, selfieFileId: input.selfieFileId, passportFileId: jaResident ? "" : input.passportFileId, method: input.method } };
}

/** 備考: どの登録と結びつけたか */
export function confirmNote(groupId: string, booking: string): string {
  return `登録済みの宿泊者と照合（本人が名前を選択）${groupId ? `・名簿の受付ID ${groupId}` : ""}${booking ? "" : "・予約番号なし"}`;
}
