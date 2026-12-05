import { test } from "node:test";
import assert from "node:assert/strict";

const {
  isExtraPrecheckinProperty, isValidBirthDate, parsePrecheckin, validatePrecheckin, precheckinCells, PRECHECKIN_HEADERS, lockedStayDates, PURPOSE_UNANSWERED,
} = await import("./guest-register-precheckin.ts");
const { parseRegisterInput, buildRyokanRows, buildMinpakuRows, escapeCell, validateGuests } = await import("./guest-register.ts");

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
  precheckin: { parking: "あり", carModel: "トヨタ プリウス", purposes: ["観光・グルメ"], purposeOther: "" },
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

test("parsePrecheckin: 選択肢外は捨てる・駐車場なしの車種とその他以外の自由入力は捨てる・目的は選択肢の順に重複なし", () => {
  assert.deepEqual(parsePrecheckin({ parking: "maybe", purposes: ["旅行"] }), { parking: "", carModel: "", purposes: [], purposeOther: "" });
  assert.deepEqual(parsePrecheckin({ parking: "なし", carModel: "X", purposes: ["ビジネス(リモートワーク等)"], purposeOther: "Y" }),
    { parking: "なし", carModel: "", purposes: ["ビジネス(リモートワーク等)"], purposeOther: "" });
  assert.deepEqual(parsePrecheckin({ parking: "なし", purposes: ["貸別荘", "観光・グルメ", "貸別荘", 3] }).purposes, ["観光・グルメ", "貸別荘"]);
  assert.deepEqual(parsePrecheckin({ parking: "なし", purposes: "観光・グルメ" }).purposes, []);
  assert.deepEqual(parsePrecheckin(null), { parking: "", carModel: "", purposes: [], purposeOther: "" });
});

test("lockedStayDates: ci/co が両方とも実在日で 1〜90 泊のときだけ固定", () => {
  assert.deepEqual(lockedStayDates("2026-12-15", "2026-12-17"), { checkin: "2026-12-15", checkout: "2026-12-17" });
  assert.equal(lockedStayDates("2026-12-15", ""), null);
  assert.equal(lockedStayDates(null, "2026-12-17"), null);
  assert.equal(lockedStayDates("2026-12-17", "2026-12-15"), null);
  assert.equal(lockedStayDates("2026-12-15", "2026-12-15"), null);
  assert.equal(lockedStayDates("2026-02-30", "2026-03-02"), null);
  assert.equal(lockedStayDates("2026-01-01", "2026-06-01"), null);
  assert.equal(lockedStayDates("2026-13-01", "2026-13-02"), null);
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
  const other = raw({ precheckin: { parking: "なし", purposes: ["その他"], purposeOther: "結婚式" } });
  assert.equal(validatePrecheckin(parseRegisterInput(other).input!, TODAY), null);
});

test("validatePrecheckin: 職業・宿泊目的は空でも通る（任意）", () => {
  const v = (over: Record<string, unknown>) => validatePrecheckin(parseRegisterInput(raw(over)).input!, TODAY);
  assert.equal(v({ guests: [guest({ occupation: "" }), guest({ occupation: "  " })] }), null);
  assert.equal(v({ precheckin: { parking: "なし", purposes: [] } }), null);
  assert.equal(v({ precheckin: { parking: "なし", purposes: ["その他"], purposeOther: "" } }), null);
});

test("validateGuests: 対象物件（旅館業）は職業が空でも通る・民泊は従来どおり必須", () => {
  const input = parseRegisterInput(raw({ guests: [guest({ occupation: "" })] })).input!;
  assert.equal(validateGuests(input, "旅館業"), null);
  assert.match(validateGuests(input, "民泊")!, /職業/);
});

test("validatePrecheckin: 各必須項目の欠け", () => {
  const v = (over: Record<string, unknown>) => validatePrecheckin(parseRegisterInput(raw(over)).input!, TODAY);
  assert.match(v({ checkinTime: "" })!, /チェックイン予定時刻/);
  assert.match(v({ guests: [guest(), guest({ birthDate: "" })] })!, /宿泊者2.*生年月日/);
  assert.match(v({ guests: [guest({ birthDate: "2030-01-01" })] })!, /生年月日/);
  assert.match(v({ guests: [guest({ gender: "" })] })!, /性別/);
  assert.match(v({ guests: [guest({ gender: "unknown" })] })!, /性別/);
  assert.match(v({ precheckin: undefined })!, /駐車場/);
  assert.match(v({ precheckin: { parking: "あり", carModel: "", purposes: [] } })!, /車種/);
});

test("buildRyokanRows: 対象物件は X の右に Y〜AC（生年月日・職業・駐車場・車種・宿泊目的）", () => {
  const input = parseRegisterInput(raw({ guests: [guest(), guest({ name: "山田 花子", gender: "女", birthDate: "1992-01-02", occupation: "=evil" })] })).input!;
  const rows = buildRyokanRows(input, property(), "G-1", [null, null], [null, null], "2026/12/03 10:00");
  assert.equal(rows[0].length, 24 + PRECHECKIN_HEADERS.length);
  assert.deepEqual(rows[0].slice(24), ["1990/05/01", "会社員", "あり", "トヨタ プリウス", "観光・グルメ"]);
  assert.deepEqual(rows[1].slice(24), ["1992/01/02", "'=evil", "あり", "トヨタ プリウス", "観光・グルメ"]);
  assert.equal(rows[0][8], "男"); // I 性別は既存列のまま
  assert.equal(rows[0][12], "2026/12/10 16:00"); // M 到着日時
});

test("precheckinCells: 駐車場なしは車種空・複数の目的は「、」で連結・その他は内容つき", () => {
  assert.deepEqual(
    precheckinCells({ birthDate: "1990-05-01", gender: "男", occupation: "学生" },
      { parking: "なし", carModel: "", purposes: ["観光・グルメ", "記念日(お誕生日、お祝い事等)", "その他"], purposeOther: "結婚式" }, escapeCell),
    ["1990/05/01", "学生", "なし", "", "観光・グルメ、記念日(お誕生日、お祝い事等)、その他: 結婚式"],
  );
});

test("precheckinCells: 職業・目的が空なら職業は空・目的は「未回答」（ops の通知が空だと止まるため）", () => {
  assert.deepEqual(
    precheckinCells({ birthDate: "1990-05-01", gender: "女", occupation: "" }, { parking: "あり", carModel: "N-BOX", purposes: [], purposeOther: "" }, escapeCell),
    ["1990/05/01", "", "あり", "N-BOX", PURPOSE_UNANSWERED],
  );
  assert.equal(
    precheckinCells({ birthDate: "", gender: "", occupation: "" }, { parking: "なし", carModel: "", purposes: ["その他"], purposeOther: "" }, escapeCell)[4],
    "その他",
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
