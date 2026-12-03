import { test } from "node:test";
import assert from "node:assert/strict";

const {
  isExtraPrecheckinProperty, isValidBirthDate, parsePrecheckin, validatePrecheckin, precheckinCells, PRECHECKIN_HEADERS,
} = await import("./guest-register-precheckin.ts");
const { parseRegisterInput, buildRyokanRows, buildMinpakuRows, escapeCell } = await import("./guest-register.ts");

const TODAY = new Date("2026-12-03T00:00:00Z");
const EXTRA_ID = "372003";

const guest = (over: Record<string, unknown> = {}) => ({
  name: "山田 太郎", jaResident: true, address: "神奈川県逗子市1-1", nationality: "日本",
  occupation: "会社員", contact: "090-1234-5678", passportNo: "",
  gender: "男", age: "", prevStay: "", nextDest: "", birthDate: "1990-05-01",
  ...over,
});
const raw = (over: Record<string, unknown> = {}) => ({
  propertyId: EXTRA_ID, checkin: "2026-12-10", checkout: "2026-12-12", checkinTime: "16:00", checkoutTime: "",
  note: "", guests: [guest()],
  precheckin: { parking: "あり", carModel: "トヨタ プリウス", purpose: "観光・レジャー", purposeOther: "" },
  ...over,
});
const property = (over: Record<string, unknown> = {}) => ({
  id: EXTRA_ID, name: "ヴィラ・ラメール逗子葉山", nameEn: "Villa La Mer", type: "旅館業" as const, licenseNo: "", active: true, ...over,
});

test("対象物件の判定は ID セットだけ", () => {
  assert.equal(isExtraPrecheckinProperty(EXTRA_ID), true);
  assert.equal(isExtraPrecheckinProperty("369002"), false);
  assert.equal(isExtraPrecheckinProperty(""), false);
  assert.equal(isExtraPrecheckinProperty(undefined), false);
});

test("isValidBirthDate: 実在日・1900 年以降・今日以前", () => {
  assert.equal(isValidBirthDate("1990-05-01", TODAY), true);
  assert.equal(isValidBirthDate("2026-12-03", TODAY), true);
  assert.equal(isValidBirthDate("2026-12-04", TODAY), false);
  assert.equal(isValidBirthDate("1899-12-31", TODAY), false);
  assert.equal(isValidBirthDate("1990-02-30", TODAY), false);
  assert.equal(isValidBirthDate("", TODAY), false);
  assert.equal(isValidBirthDate("1990/05/01", TODAY), false);
});

test("parsePrecheckin: 選択肢外は空・駐車場なしの車種とその他以外の自由入力は捨てる", () => {
  assert.deepEqual(parsePrecheckin({ parking: "maybe", purpose: "旅行" }), { parking: "", carModel: "", purpose: "", purposeOther: "" });
  assert.deepEqual(parsePrecheckin({ parking: "なし", carModel: "X", purpose: "ビジネス", purposeOther: "Y" }),
    { parking: "なし", carModel: "", purpose: "ビジネス", purposeOther: "" });
  assert.deepEqual(parsePrecheckin(null), { parking: "", carModel: "", purpose: "", purposeOther: "" });
});

test("parseRegisterInput: 対象物件だけ生年月日と precheckin を受け取る", () => {
  const extra = parseRegisterInput(raw()).input!;
  assert.equal(extra.guests[0].birthDate, "1990-05-01");
  assert.equal(extra.precheckin!.carModel, "トヨタ プリウス");
  const other = parseRegisterInput(raw({ propertyId: "369002" })).input!;
  assert.equal(other.precheckin, undefined);
  assert.equal("birthDate" in other.guests[0], false);
});

test("validatePrecheckin: 正常系は null", () => {
  assert.equal(validatePrecheckin(parseRegisterInput(raw()).input!, TODAY), null);
  const other = raw({ precheckin: { parking: "なし", purpose: "その他", purposeOther: "結婚式" } });
  assert.equal(validatePrecheckin(parseRegisterInput(other).input!, TODAY), null);
});

test("validatePrecheckin: 各必須項目の欠け", () => {
  const v = (over: Record<string, unknown>) => validatePrecheckin(parseRegisterInput(raw(over)).input!, TODAY);
  assert.match(v({ checkinTime: "" })!, /チェックイン予定時刻/);
  assert.match(v({ guests: [guest(), guest({ birthDate: "" })] })!, /宿泊者2.*生年月日/);
  assert.match(v({ guests: [guest({ birthDate: "2030-01-01" })] })!, /生年月日/);
  assert.match(v({ guests: [guest({ gender: "" })] })!, /性別/);
  assert.match(v({ guests: [guest({ gender: "unknown" })] })!, /性別/);
  assert.match(v({ guests: [guest({ occupation: "  " })] })!, /職業/);
  assert.match(v({ precheckin: undefined })!, /駐車場/);
  assert.match(v({ precheckin: { parking: "あり", carModel: "", purpose: "ビジネス" } })!, /車種/);
  assert.match(v({ precheckin: { parking: "なし", purpose: "" } })!, /宿泊目的/);
  assert.match(v({ precheckin: { parking: "なし", purpose: "その他", purposeOther: "" } })!, /その他/);
});

test("buildRyokanRows: 対象物件は X の右に Y〜AC（生年月日・職業・駐車場・車種・宿泊目的）", () => {
  const input = parseRegisterInput(raw({ guests: [guest(), guest({ name: "山田 花子", gender: "女", birthDate: "1992-01-02", occupation: "=evil" })] })).input!;
  const rows = buildRyokanRows(input, property(), "G-1", [null, null], [null, null], "2026/12/03 10:00");
  assert.equal(rows[0].length, 24 + PRECHECKIN_HEADERS.length);
  assert.deepEqual(rows[0].slice(24), ["1990/05/01", "会社員", "あり", "トヨタ プリウス", "観光・レジャー"]);
  assert.deepEqual(rows[1].slice(24), ["1992/01/02", "'=evil", "あり", "トヨタ プリウス", "観光・レジャー"]);
  assert.equal(rows[0][8], "男"); // I 性別は既存列のまま
  assert.equal(rows[0][12], "2026/12/10 16:00"); // M 到着日時
});

test("precheckinCells: 駐車場なしは車種空・その他は内容つき", () => {
  assert.deepEqual(
    precheckinCells({ birthDate: "1990-05-01", gender: "男", occupation: "学生" }, { parking: "なし", carModel: "", purpose: "その他", purposeOther: "結婚式" }, escapeCell),
    ["1990/05/01", "学生", "なし", "", "その他: 結婚式"],
  );
});

test("対象外の物件は行が従来どおり 24 列（A〜X）・余計な値を送っても変わらない", () => {
  for (const type of ["旅館業", "民泊"] as const) {
    const id = type === "民泊" ? "369002" : "265980";
    const input = parseRegisterInput(raw({ propertyId: id })).input!;
    const p = property({ id, type, licenseNo: type === "民泊" ? "M140069848" : "" });
    const rows = type === "民泊"
      ? buildMinpakuRows(input, p, "G-1", [null], [null], "x")
      : buildRyokanRows(input, p, "G-1", [null], [null], "x");
    assert.equal(rows[0].length, 24, type);
  }
});
