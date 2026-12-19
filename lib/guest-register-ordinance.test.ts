import { test } from "node:test";
import assert from "node:assert/strict";

const { isOrdinanceProperty, missingOrdinanceField, ordinanceRoomName, validateOrdinance } = await import("./guest-register-ordinance.ts");
const { parseRegisterInput, buildRyokanRows, buildMinpakuRows, validateGuests } = await import("./guest-register.ts");

const KITA = "900000034";
const TODAY = new Date("2026-12-19T00:00:00Z");

const guest = (over: Record<string, unknown> = {}) => ({
  name: "見本 太郎", jaResident: true, address: "東京都見本区1-1", nationality: "日本", occupation: "", contact: "sample@example.com",
  passportNo: "", gender: "", age: "", prevStay: "", nextDest: "", birthDate: "1990-05-01", ...over,
});
const abroad = (over: Record<string, unknown> = {}) => guest({
  name: "SAMPLE GUEST", jaResident: false, address: "1 Sample St", nationality: "米国", passportNo: "XX0000000",
  prevStay: "京都", nextDest: "帰国", birthDate: "1985-12-31", ...over,
});
const raw = (over: Record<string, unknown> = {}) => ({
  propertyId: KITA, checkin: "2027-02-10", checkout: "2027-02-12", checkinTime: "16:00", checkoutTime: "10:00",
  note: "", guests: [guest(), abroad()], ...over,
});
const parse = (over: Record<string, unknown> = {}) => parseRegisterInput(raw(over)).input!;
const property = (over: Record<string, unknown> = {}) => ({
  id: KITA, name: "見本 401", nameEn: "Sample 401", type: "旅館業" as const, licenseNo: "", active: true, ...over,
});

test("対象物件の判定と室名", () => {
  assert.equal(isOrdinanceProperty(KITA), true);
  assert.equal(ordinanceRoomName(KITA), "401");
  for (const id of ["372003", "T422", "900000018", "265980", "", undefined]) assert.equal(isOrdinanceProperty(id), false);
  assert.equal(ordinanceRoomName("265980"), "");
});

test("必須が 1 つでも欠けたら止まる・全部あれば通る", () => {
  const v = (over: Record<string, unknown> = {}) => validateOrdinance(parse(over), TODAY);
  assert.equal(v(), null);
  assert.match(v({ checkinTime: "" })!, /チェックイン予定時刻/);
  assert.match(v({ checkoutTime: "25:00" })!, /チェックアウト予定時刻/);
  assert.match(v({ guests: [guest(), abroad({ birthDate: "" })] })!, /宿泊者2.*生年月日/);
  assert.match(v({ guests: [guest({ birthDate: "2027-01-01" })] })!, /宿泊者1.*生年月日/);
  assert.match(v({ guests: [abroad({ prevStay: "  " })] })!, /前泊地/);
  assert.match(v({ guests: [abroad({ nextDest: "" })] })!, /行先地/);
});

test("前泊地・行先地は国内に住所がある人には求めない", () => {
  assert.equal(validateOrdinance(parse({ guests: [guest()] }), TODAY), null);
  // 画面でお住まいが未選択（null）の間も求めない（先にお住まいの未選択で止まる）
  assert.equal(missingOrdinanceField({ checkinTime: "16:00", checkoutTime: "10:00", guests: [{ jaResident: null, birthDate: "1990-05-01", prevStay: "", nextDest: "" }] }, TODAY), null);
});

test("名簿の行に全項目が入る（K 前泊地・L 行先地・M 到着・N 出発・O 室名・Y 生年月日）", () => {
  const rows = buildRyokanRows(parse(), property(), "G-1", [null, "link"], ["f", "f"], "x");
  assert.equal(rows[0].length, 25);
  assert.deepEqual(rows[1].slice(10, 15), ["京都", "帰国", "2027/02/10 16:00", "2027/02/12 10:00", "401"]);
  assert.equal(rows[0][14], "401");
  assert.equal(rows[0][24], "1990/05/01");
  assert.equal(rows[1][24], "1985/12/31");
});

test("ゲストの送信に室名が混ざっても名簿には設定の値を書く", () => {
  const rows = buildRyokanRows(parse({ roomName: "999", guests: [guest({ roomName: "999" })] }), property(), "G-1", [null], ["f"], "x");
  assert.equal(rows[0][14], "401");
});

test("他の物件は従来どおり（時刻・生年月日なしで通り、室名は空・24 列）", () => {
  for (const type of ["旅館業", "民泊"] as const) {
    const input = parse({ propertyId: "265980", checkinTime: "", checkoutTime: "", guests: [abroad({ occupation: "会社員", prevStay: "", nextDest: "" })] });
    assert.equal("birthDate" in input.guests[0], false);
    assert.equal(validateGuests(input, type), null);
    const p = property({ id: "265980", type });
    const rows = (type === "民泊" ? buildMinpakuRows : buildRyokanRows)(input, p, "G-1", [null], ["f"], "x");
    assert.equal(rows[0].length, 24);
    if (type === "旅館業") assert.equal(rows[0][14], "");
  }
});
