// 本人確認の送信から「いま物件に滞在している予約」を名簿スプシで探す（2026-12-06・ゲストに予約番号を入れさせない）。
// 名簿の行に物件 ID の列は無いので、物件マスタの物件名（Q 列）で照合する。1 名 1 行なので予約番号（無ければ受付ID）で 1 予約にまとめる。
//   民泊用   : B=受付ID J=チェックイン日 L=チェックアウト日 Q=物件名 U=予約番号（lib/guest-register.ts buildMinpakuRows）
//   旅館業用 : B=チェックイン日 N=チェックアウト「日 時刻」（時刻の入力が無い行は空） P=備考（「受付ID: G-…」を含む） Q=物件名 U=予約番号（buildRyokanRows）
// 予約の情報はサーバーの中だけで使い、画面・応答には出さない。

import type { PropertyType } from "./guest-register.ts";

export interface RosterStay {
  propertyName: string;
  /** yyyy-mm-dd */
  checkin: string;
  /** yyyy-mm-dd。旅館業用で退室時刻の入力が無い行は ""（退室日不明） */
  checkout: string;
  /** 予約番号（`b:` は外す）。無ければ "" */
  booking: string;
  /** 受付ID（G-…）。無ければ "" */
  groupId: string;
}

/** 読む範囲（1 回の batchGet・データは 6 行目から）。名前・住所などの列は読まない */
export function rosterLookupRanges(type: PropertyType): string[] {
  return type === "民泊"
    ? ["民泊用!B6:B", "民泊用!J6:L", "民泊用!Q6:Q", "民泊用!U6:U"]
    : ["旅館業用!B6:B", "旅館業用!N6:Q", "旅館業用!U6:U"];
}

/** "2026/12/06"・"2026-12-6"・"2026/12/06 15:00" → "2026-12-06"。読めなければ "" */
export function rosterDate(v: string | undefined): string {
  const m = /^\s*(\d{4})[/-](\d{1,2})[/-](\d{1,2})(?:\s|$)/.exec(v || "");
  if (!m) return "";
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return "";
  return `${m[1]}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

const BOOKING_RE = /^[A-Za-z0-9]{1,20}$/;
/** U 列: `b:94204472`・`94204472`・`94,204,472`・Airbnb の確認コード → 予約番号。読めなければ "" */
export function rosterBooking(v: string | undefined): string {
  const s = (v || "").trim().replace(/^b:/i, "").replace(/,/g, "").trim().toUpperCase();
  return BOOKING_RE.test(s) ? s : "";
}

const GROUP_RE = /G-[A-Z0-9]{6}-[A-Z0-9]{4}/;

/** batchGet の結果（rosterLookupRanges の順）を行に直す */
export function rosterStaysFromRanges(type: PropertyType, ranges: string[][][]): RosterStay[] {
  const col = (i: number, r: number, c = 0) => (ranges[i]?.[r]?.[c] ?? "").toString();
  const n = Math.max(0, ...ranges.map((x) => x.length));
  const out: RosterStay[] = [];
  for (let r = 0; r < n; r++) {
    if (type === "民泊") {
      out.push({
        groupId: (GROUP_RE.exec(col(0, r)) || [""])[0],
        checkin: rosterDate(col(1, r, 0)),
        checkout: rosterDate(col(1, r, 2)),
        propertyName: col(2, r).trim(),
        booking: rosterBooking(col(3, r)),
      });
    } else {
      out.push({
        checkin: rosterDate(col(0, r)),
        checkout: rosterDate(col(1, r, 0)),
        groupId: (GROUP_RE.exec(col(1, r, 2)) || [""])[0],
        propertyName: col(1, r, 3).trim(),
        booking: rosterBooking(col(2, r)),
      });
    }
  }
  return out;
}

/** JST の日付（yyyy-mm-dd）と時 */
export function jstNow(now: Date): { date: string; hour: number } {
  const jst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  return { date: jst.toISOString().slice(0, 10), hour: jst.getUTCHours() };
}

export type CurrentBooking =
  | { ok: true; booking: string; groupId: string; checkin: string; checkout: string }
  | { ok: false; reason: "none" | "ambiguous" };

const normName = (s: string) => s.replace(/\s+/g, " ").trim();

/** 名簿フォームが受ける最長の泊数（parseRegisterInput）。退室日が分からない行は、チェックイン日からこの日数まで滞在中かもしれないとみなす */
const MAX_STAY_NIGHTS = 90;

function addDays(iso: string, days: number): string {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** 受信時刻（JST）にその物件に滞在している予約を 1 つに決める。
 *  チェックイン日 ≤ 今日 ≤ チェックアウト日の行を予約番号→受付ID→日程でまとめる。境界の日は時刻で除く
 *  （12:00 以降は今日チェックアウトの予約＝退室済み、12:00 前は今日チェックインの予約＝未着）。
 *  残りがちょうど 1 件のときだけ特定する。日程が重なる予約が残る・退室日が分からず滞在中かもしれない別の予約がある、は特定しない。
 *  旅館業用で退室日が空の行は、チェックイン当日（12:00 以降）だけ候補になり、翌日から MAX_STAY_NIGHTS 日は「滞在中かもしれない」として他の予約の特定を止める */
export function resolveCurrentBooking(rows: RosterStay[], propertyName: string, now: Date): CurrentBooking {
  const name = normName(propertyName);
  if (!name) return { ok: false, reason: "none" };
  const { date: today, hour } = jstNow(now);
  type Group = { booking: string; groupId: string; checkin: string; checkout: string; unknownOut: boolean };
  const groups = new Map<string, Group>();
  // 先に同じ予約の行をまとめ（退室日はどれかの行で分かればそれを使う）、その後で日程を判定する
  for (const r of rows) {
    if (normName(r.propertyName) !== name || !r.checkin || r.checkin > today) continue;
    if (r.checkout && r.checkout < r.checkin) continue;
    const unknownOut = !r.checkout;
    const key = r.booking ? `b:${r.booking}` : r.groupId ? `g:${r.groupId}` : `d:${r.checkin}~${r.checkout}`;
    const g = groups.get(key);
    if (!g) {
      groups.set(key, { booking: r.booking, groupId: r.groupId, checkin: r.checkin, checkout: r.checkout, unknownOut });
    } else {
      // 同じ予約の宿泊者ごとの行。日程は広い側に寄せ、退室日がどれかの行で分かればそれを使う
      if (!g.groupId) g.groupId = r.groupId;
      if (r.checkin < g.checkin) g.checkin = r.checkin;
      if (r.checkout && (!g.checkout || r.checkout > g.checkout)) g.checkout = r.checkout;
      g.unknownOut = !g.checkout;
    }
  }
  const active = Array.from(groups.values()).filter((g) => (g.unknownOut ? addDays(g.checkin, MAX_STAY_NIGHTS) >= today : today <= g.checkout));
  // 退室日が分からずチェックイン翌日以降の予約は、滞在中かどうか決められない → 他の予約も特定しない
  if (active.some((g) => g.unknownOut && g.checkin < today)) return { ok: false, reason: "ambiguous" };
  const list = active.filter((g) => {
    if (hour < 12) return !(g.checkin === today && g.checkout !== today); // 今日チェックインの予約はまだ着いていない
    return !(g.checkout === today && g.checkin !== today); // 今日チェックアウトの予約はもう出ている
  });
  if (list.length === 0) return { ok: false, reason: "none" };
  if (list.length !== 1) return { ok: false, reason: "ambiguous" };
  const f = list[0];
  return { ok: true, booking: f.booking, groupId: f.groupId, checkin: f.checkin, checkout: f.checkout };
}
