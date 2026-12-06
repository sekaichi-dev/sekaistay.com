import { test } from "node:test";
import assert from "node:assert/strict";

const {
  resolveCurrentBooking, rosterStaysFromRanges, rosterLookupRanges, rosterDate, rosterBooking, jstNow,
} = await import("./checkin-booking-lookup.ts");

const P = "FIKA渋谷本町 101";
type Stay = { propertyName: string; checkin: string; checkout: string; booking: string; groupId: string };
const stay = (over: Partial<Stay> = {}): Stay => ({ propertyName: P, checkin: "2026-12-05", checkout: "2026-12-08", booking: "94204472", groupId: "G-261201-ABCD", ...over });
/** JST の時刻を UTC の Date に */
const at = (jst: string) => new Date(`${jst}+09:00`);

test("jstNow: UTC 15:00 は JST の翌日 0 時", () => {
  assert.deepEqual(jstNow(new Date("2026-12-05T15:00:00Z")), { date: "2026-12-06", hour: 0 });
});

test("rosterDate / rosterBooking: 表示形式の揺れを吸収・空や不正は空", () => {
  assert.equal(rosterDate("2026/12/06"), "2026-12-06");
  assert.equal(rosterDate("2026-12-6"), "2026-12-06");
  assert.equal(rosterDate("2026/12/06 15:00"), "2026-12-06");
  assert.equal(rosterDate(""), "");
  assert.equal(rosterDate("12/06/2026"), "");
  assert.equal(rosterDate("2026/02/30"), "");
  assert.equal(rosterDate("未定"), "");
  assert.equal(rosterBooking("b:94204472"), "94204472");
  assert.equal(rosterBooking("94,204,472"), "94204472");
  assert.equal(rosterBooking("hmabc12345"), "HMABC12345");
  assert.equal(rosterBooking(""), "");
  assert.equal(rosterBooking("b:12-34"), "");
});

test("1 件: 滞在中の予約の番号を返す", () => {
  const r = resolveCurrentBooking([stay()], P, at("2026-12-06T16:00:00"));
  assert.deepEqual(r, { ok: true, booking: "94204472", groupId: "G-261201-ABCD", checkin: "2026-12-05", checkout: "2026-12-08" });
});

test("0 件: 名簿に無い・日程外・物件違いは none", () => {
  assert.deepEqual(resolveCurrentBooking([], P, at("2026-12-06T16:00:00")), { ok: false, reason: "none" });
  assert.deepEqual(resolveCurrentBooking([stay({ checkin: "2026-12-07", checkout: "2026-12-09" })], P, at("2026-12-06T16:00:00")), { ok: false, reason: "none" });
  assert.deepEqual(resolveCurrentBooking([stay({ checkin: "2026-12-01", checkout: "2026-12-05" })], P, at("2026-12-06T09:00:00")), { ok: false, reason: "none" });
  assert.deepEqual(resolveCurrentBooking([stay({ propertyName: "FIKA渋谷本町 102" })], P, at("2026-12-06T16:00:00")), { ok: false, reason: "none" });
  assert.deepEqual(resolveCurrentBooking([stay()], "", at("2026-12-06T16:00:00")), { ok: false, reason: "none" });
});

const booked = (r: ReturnType<typeof resolveCurrentBooking>) => (r.ok ? r.booking : r.reason);

test("同日入れ替え: 10 時前は退室する側・10〜15 時は決めない・15 時以降は入室する側", () => {
  const rows = [stay({ booking: "111", groupId: "G-261201-AAAA", checkin: "2026-12-03", checkout: "2026-12-06" }), stay({ booking: "222", groupId: "G-261205-BBBB", checkin: "2026-12-06", checkout: "2026-12-09" })];
  assert.equal(booked(resolveCurrentBooking(rows, P, at("2026-12-06T09:59:00"))), "111");
  assert.equal(booked(resolveCurrentBooking(rows, P, at("2026-12-06T10:00:00"))), "none");
  assert.equal(booked(resolveCurrentBooking(rows, P, at("2026-12-06T14:59:00"))), "none");
  assert.equal(booked(resolveCurrentBooking(rows, P, at("2026-12-06T15:00:00"))), "222");
});

test("入れ替えの無い連泊の途中の日は時刻に関係なく特定する", () => {
  const rows = [stay({ checkin: "2026-12-05", checkout: "2026-12-08" })];
  for (const t of ["00:30", "09:59", "10:00", "12:00", "14:59", "15:00", "23:59"]) {
    assert.equal(booked(resolveCurrentBooking(rows, P, at(`2026-12-06T${t}:00`))), "94204472", t);
  }
});

test("日程が重なる予約が残るときは時刻で選ばず特定しない（名簿の重複・予約変更）", () => {
  const rows = [stay({ booking: "111", checkin: "2026-12-04", checkout: "2026-12-08" }), stay({ booking: "222", checkin: "2026-12-05", checkout: "2026-12-07" })];
  assert.deepEqual(resolveCurrentBooking(rows, P, at("2026-12-06T15:00:00")), { ok: false, reason: "ambiguous" });
  const turnoverPlusOverlap = [stay({ booking: "111", checkin: "2026-12-03", checkout: "2026-12-08" }), stay({ booking: "222", checkin: "2026-12-06", checkout: "2026-12-09" })];
  assert.deepEqual(resolveCurrentBooking(turnoverPlusOverlap, P, at("2026-12-06T15:00:00")), { ok: false, reason: "ambiguous" });
});

test("同日入れ替えでも決まらない（同じ日に 2 予約が入室）は ambiguous", () => {
  const rows = [stay({ booking: "111", checkin: "2026-12-06", checkout: "2026-12-07" }), stay({ booking: "222", checkin: "2026-12-06", checkout: "2026-12-08" })];
  assert.deepEqual(resolveCurrentBooking(rows, P, at("2026-12-06T15:00:00")), { ok: false, reason: "ambiguous" });
  // 15 時前は今日チェックインの予約はまだ着いていないとみなす → 決めない
  assert.deepEqual(resolveCurrentBooking(rows, P, at("2026-12-06T10:00:00")), { ok: false, reason: "none" });
});

test("同じ予約の宿泊者ごとの行・別々に出した名簿（受付ID違い）は 1 予約にまとめる", () => {
  const rows = [stay(), stay(), stay({ groupId: "G-261202-ZZZZ" })];
  const r = resolveCurrentBooking(rows, P, at("2026-12-06T16:00:00"));
  assert.equal(r.ok && r.booking, "94204472");
});

test("予約番号の無い名簿は受付ID でまとめ、予約番号は空で返す", () => {
  const r = resolveCurrentBooking([stay({ booking: "" }), stay({ booking: "" })], P, at("2026-12-06T16:00:00"));
  assert.deepEqual(r, { ok: true, booking: "", groupId: "G-261201-ABCD", checkin: "2026-12-05", checkout: "2026-12-08" });
});

test("片方だけ名簿がある日（退室する側だけ）: 10 時前だけその予約・以降は特定しない（次の客に前の客の番号を入れない）", () => {
  const rows = [stay({ checkin: "2026-12-04", checkout: "2026-12-06" })];
  assert.equal(booked(resolveCurrentBooking(rows, P, at("2026-12-06T09:59:00"))), "94204472");
  assert.equal(booked(resolveCurrentBooking(rows, P, at("2026-12-06T10:00:00"))), "none");
  assert.equal(booked(resolveCurrentBooking(rows, P, at("2026-12-06T14:59:00"))), "none");
  assert.equal(booked(resolveCurrentBooking(rows, P, at("2026-12-06T15:00:00"))), "none");
});

test("片方だけ名簿がある日（入室する側だけ）: 15 時以降だけその予約・前は特定しない（前の客に次の客の番号を入れない）", () => {
  const rows = [stay({ checkin: "2026-12-06", checkout: "2026-12-08" })];
  assert.equal(booked(resolveCurrentBooking(rows, P, at("2026-12-06T09:59:00"))), "none");
  assert.equal(booked(resolveCurrentBooking(rows, P, at("2026-12-06T10:00:00"))), "none");
  assert.equal(booked(resolveCurrentBooking(rows, P, at("2026-12-06T14:59:00"))), "none");
  assert.equal(booked(resolveCurrentBooking(rows, P, at("2026-12-06T15:00:00"))), "94204472");
});

test("別物件の行が混ざっても対象物件だけで決める（物件名の空白の揺れは吸収）", () => {
  const rows = [stay({ propertyName: "別の物件", booking: "999" }), stay({ propertyName: " FIKA渋谷本町  101 " })];
  const r = resolveCurrentBooking(rows, P, at("2026-12-06T16:00:00"));
  assert.equal(r.ok && r.booking, "94204472");
});

test("日付が空・不正な行は無視する（チェックアウトが無い行はチェックイン当日だけ）", () => {
  assert.deepEqual(resolveCurrentBooking([stay({ checkin: "" })], P, at("2026-12-06T16:00:00")), { ok: false, reason: "none" });
  assert.deepEqual(resolveCurrentBooking([stay({ checkout: "2026-12-01" })], P, at("2026-12-06T16:00:00")), { ok: false, reason: "none" });
});

test("退室日が分からない行（旅館業用で退室時刻なし）: チェックイン当日の午後だけ候補・翌日以降は他の予約も特定しない", () => {
  const noOut = [stay({ checkin: "2026-12-06", checkout: "" })];
  const r = resolveCurrentBooking(noOut, P, at("2026-12-06T16:00:00"));
  assert.equal(r.ok && r.booking, "94204472");
  assert.deepEqual(resolveCurrentBooking(noOut, P, at("2026-12-06T10:00:00")), { ok: false, reason: "none" });
  assert.deepEqual(resolveCurrentBooking(noOut, P, at("2026-12-07T16:00:00")), { ok: false, reason: "ambiguous" });
  // 退室日不明の前の予約が残っていると、今日チェックインの予約も決めない
  const withNext = [stay({ booking: "111", checkin: "2026-12-04", checkout: "" }), stay({ booking: "222", checkin: "2026-12-06", checkout: "2026-12-08" })];
  assert.deepEqual(resolveCurrentBooking(withNext, P, at("2026-12-06T16:00:00")), { ok: false, reason: "ambiguous" });
  // 90 日より前の退室日不明の行は止めない
  const old = [stay({ booking: "111", checkin: "2026-08-01", checkout: "" }), stay({ booking: "222", checkin: "2026-12-05", checkout: "2026-12-08" })];
  assert.equal(resolveCurrentBooking(old, P, at("2026-12-06T16:00:00")).ok, true);
  // 同じ予約の別の行に退室日があればそれを使う
  const mixed = [stay({ checkin: "2026-12-04", checkout: "" }), stay({ checkin: "2026-12-04", checkout: "2026-12-08" })];
  assert.equal(resolveCurrentBooking(mixed, P, at("2026-12-06T16:00:00")).ok, true);
  // 同じ予約の別の行の退室日が過ぎていれば、退室日不明の行があっても後の予約を止めない
  const pastMixed = [stay({ booking: "111", checkin: "2026-12-01", checkout: "" }), stay({ booking: "111", checkin: "2026-12-01", checkout: "2026-12-03" }), stay({ booking: "222", checkin: "2026-12-05", checkout: "2026-12-08" })];
  const r2 = resolveCurrentBooking(pastMixed, P, at("2026-12-06T16:00:00"));
  assert.equal(r2.ok && r2.booking, "222");
  // 日程変更で出し直した行（退室日不明）に旧日程の退室日を当てない → 滞在中かもしれないので特定しない
  const changed = [stay({ booking: "111", checkin: "2026-12-01", checkout: "2026-12-03" }), stay({ booking: "111", checkin: "2026-12-05", checkout: "" }), stay({ booking: "222", checkin: "2026-12-06", checkout: "2026-12-08" })];
  assert.deepEqual(resolveCurrentBooking(changed, P, at("2026-12-06T16:00:00")), { ok: false, reason: "ambiguous" });
});

test("日程変更の前後の行の間の日は、その予約を滞在中とみなさない", () => {
  const rows = [stay({ booking: "111", checkin: "2026-12-01", checkout: "2026-12-03" }), stay({ booking: "111", checkin: "2026-12-10", checkout: "2026-12-12" }), stay({ booking: "222", checkin: "2026-12-05", checkout: "2026-12-08" })];
  const r = resolveCurrentBooking(rows, P, at("2026-12-06T16:00:00"));
  assert.equal(r.ok && r.booking, "222");
});

test("rosterStaysFromRanges: 民泊用 B/J:L/Q/U の列を行に直す（途中の空行もずれない）", () => {
  assert.deepEqual(rosterLookupRanges("民泊"), ["民泊用!B6:B", "民泊用!J6:L", "民泊用!Q6:Q", "民泊用!U6:U"]);
  const rows = rosterStaysFromRanges("民泊", [
    [["G-261201-ABCD"], [], ["G-261205-BBBB"]],
    [["2026/12/05", "", "2026/12/08"], [], ["2026/12/06", "15:00", "2026/12/09"]],
    [[P], [], [P]],
    [["b:94204472"], [], []],
  ]);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[0], { groupId: "G-261201-ABCD", checkin: "2026-12-05", checkout: "2026-12-08", propertyName: P, booking: "94204472" });
  assert.deepEqual(rows[1], { groupId: "", checkin: "", checkout: "", propertyName: "", booking: "" });
  assert.deepEqual(rows[2], { groupId: "G-261205-BBBB", checkin: "2026-12-06", checkout: "2026-12-09", propertyName: P, booking: "" });
});

test("rosterStaysFromRanges: 旅館業用 B/N:Q/U（退室は「日 時刻」・受付ID は備考から）", () => {
  assert.deepEqual(rosterLookupRanges("旅館業"), ["旅館業用!B6:B", "旅館業用!N6:Q", "旅館業用!U6:U"]);
  const rows = rosterStaysFromRanges("旅館業", [
    [["2026/12/05"], ["2026/12/06"]],
    [["2026/12/08 10:00", "", "早めに到着｜受付ID: G-261201-ABCD", P], ["", "", "受付ID: G-261205-BBBB", P]],
    [["94204472"]],
  ]);
  assert.deepEqual(rows[0], { checkin: "2026-12-05", checkout: "2026-12-08", groupId: "G-261201-ABCD", propertyName: P, booking: "94204472" });
  assert.deepEqual(rows[1], { checkin: "2026-12-06", checkout: "", groupId: "G-261205-BBBB", propertyName: P, booking: "" });
});
