import { test } from "node:test";
import assert from "node:assert/strict";

const {
  confirmNote, currentRegistrants, decideConfirmGuest, isRosterConfirmProperty, maskName, maskNames, parseConfirmInput, registrantViews,
  rosterConfirmNames, rosterGuestRanges, rosterGuestsFromRanges,
} = await import("./checkin-roster-confirm.ts");
const { confirmIdleLimitMs } = await import("./checkin-idle.ts");
const { buildRyokanRows, buildMinpakuRows } = await import("./guest-register.ts");
type RosterGuest = import("./checkin-roster-confirm.ts").RosterGuest;

const A = "テスト荘 2A", WHOLE = "テスト荘 2階まるごと";
const PROPS = [
  { id: "363080", name: A }, { id: "363081", name: "テスト荘 2B" }, { id: "363082", name: "テスト荘 3F" },
  { id: "363083", name: "テスト荘 4F" }, { id: "363084", name: WHOLE },
];
const NAMES = [A, WHOLE];
const SECRET = "test-secret";
const at = (s: string) => new Date(`${s}+09:00`);
const row = (name: string, o: Partial<RosterGuest> = {}): RosterGuest => ({
  propertyName: A, checkin: "2026-12-16", checkout: "2026-12-18", booking: "90000001", groupId: "G-261210-AAAA", name, abroad: false, ...o,
});
const run = (rows: RosterGuest[], now = "2026-12-17T20:00:00", names = NAMES) => currentRegistrants(rows, names, at(now), "363080", SECRET);
const masks = (r: ReturnType<typeof run>) => (r.ok ? r.registrants.map((x) => x.masked) : r.reason);

test("対象は ARCBLISS の 5 物件だけ・環境変数 off で全部止まる", () => {
  for (const p of PROPS) assert.equal(isRosterConfirmProperty(p.id, {} as NodeJS.ProcessEnv), true);
  for (const id of ["T422", "900000018", "351115", "", "constructor"]) assert.equal(isRosterConfirmProperty(id, {} as NodeJS.ProcessEnv), false);
  assert.equal(isRosterConfirmProperty("363080", { CHECKIN_ROSTER_CONFIRM: "off" } as unknown as NodeJS.ProcessEnv), false);
});

test("2A・2B の端末は 2階まるごとの名簿も見る。物件マスタに名前が無ければ探さない", () => {
  assert.deepEqual(rosterConfirmNames("363080", PROPS), [A, WHOLE]);
  assert.deepEqual(rosterConfirmNames("363082", PROPS), ["テスト荘 3F"]);
  assert.deepEqual(rosterConfirmNames("363084", PROPS), [WHOLE]);
  assert.deepEqual(rosterConfirmNames("363080", PROPS.slice(0, 1)), []);
  assert.deepEqual(rosterConfirmNames("T422", PROPS), []);
});

test("伏せ字: 氏名の全体は出ない", () => {
  assert.equal(maskName("TARO YAMADA"), "T*** Y*****");
  assert.equal(maskName("山田 太郎"), "山* 太*");
  assert.equal(maskName("山田太郎"), "山***");
  assert.equal(maskName("李 明"), "李 *");
  assert.equal(maskName("李"), "*");
  for (const n of ["TARO YAMADA", "山田太郎", "李 明", "李", "王明", "J K", "A B C"]) {
    for (const l of [1, 2, 3] as const) assert.notEqual(maskName(n, l), n, `${n} level ${l}`);
  }
});

test("伏せ字が同じになる人だけ文字を足して見分け、それでも同じなら一覧を出さない", () => {
  assert.deepEqual(maskNames(["山田太郎", "山田花子", "SARA LEE"]), ["山**郎", "山**子", "S*** L**"]);
  assert.deepEqual(maskNames(["TARO SATO", "TOMO SATO"]), ["TA** SA**", "TO** SA**"]);
  assert.equal(maskNames(["佐藤 一郎", "佐藤 一浪"]), null);
  assert.equal(masks(run([row("佐藤 一郎"), row("佐藤 一浪")])), "names");
});

test("滞在中の予約の登録者だけを出す（前の組・次の組・別の部屋は出さない）", () => {
  const rows = [
    row("PREV GUEST", { booking: "90000000", groupId: "G-261201-AAAA", checkin: "2026-12-14", checkout: "2026-12-16" }),
    row("TARO YAMADA"), row("HANAKO SUZUKI", { abroad: true }),
    row("NEXT GUEST", { booking: "90000002", groupId: "G-261211-AAAA", checkin: "2026-12-18", checkout: "2026-12-20" }),
    row("OTHER ROOM", { booking: "90000003", propertyName: "テスト荘 3F" }),
  ];
  const r = run(rows);
  assert.deepEqual(masks(r), ["T*** Y*****", "H***** S*****"]);
  // 入れ替え日: 10 時前は前の組・15 時以降は次の組・その間は出さない
  assert.deepEqual(masks(run(rows, "2026-12-18T09:59:00")), ["T*** Y*****", "H***** S*****"]);
  assert.equal(masks(run(rows, "2026-12-18T12:00:00")), "none");
  assert.deepEqual(masks(run(rows, "2026-12-18T15:00:00")), ["N*** G****"]);
});

test("次の組が未登録でも、チェックアウト日の 10 時以降に前の組を出さない", () => {
  for (const h of ["10:00", "14:59", "15:00", "23:00"]) assert.equal(masks(run([row("TARO YAMADA")], `2026-12-18T${h}:00`)), "none", h);
  assert.equal(masks(run([row("TARO YAMADA")], "2026-12-19T09:00:00")), "none");
});

test("予約を 1 つに絞れない・退室日が分からない・鍵が無いときは出さない", () => {
  assert.equal(masks(run([row("A AA"), row("B BB", { booking: "90000009" })])), "ambiguous");
  assert.equal(masks(run([row("A AA"), row("B BB", { booking: "", groupId: "G-261210-BBBB" })])), "ambiguous");
  // 2A と 2階まるごとの両方に滞在中の予約がある
  assert.equal(masks(run([row("A AA"), row("B BB", { booking: "90000009", propertyName: WHOLE })])), "ambiguous");
  // 退室日が空の古い行: 当日も翌日以降も出さない。別の予約の一覧も止める
  assert.equal(masks(run([row("A AA", { checkout: "" })], "2026-12-16T20:00:00")), "checkout-unknown");
  assert.equal(masks(run([row("A AA", { checkout: "" })])), "ambiguous");
  assert.equal(masks(run([row("A AA"), row("OLD OLD", { booking: "90000000", checkin: "2026-12-01", checkout: "" })])), "ambiguous");
  assert.equal(masks(run([row("A AA", { booking: "", groupId: "" })])), "no-key");
  assert.equal(masks(run([])), "none");
  assert.equal(masks(run([row("A AA")], undefined, [])), "none");
  assert.equal(currentRegistrants([row("A AA")], NAMES, at("2026-12-17T20:00:00"), "363080", "").ok, false);
  assert.equal(masks(run([row("")])), "names");
});

test("同じ予約番号の登録に別の日程・別の部屋があるときは出さない", () => {
  assert.equal(masks(run([row("A AA"), row("A AA", { checkin: "2026-12-23", checkout: "2026-12-25" })])), "changed");
  assert.equal(masks(run([row("A AA"), row("A AA", { propertyName: "テスト荘 3F" })])), "changed");
});

test("2階まるごとの予約は 2A の端末に出る・受付IDだけの登録も出る", () => {
  assert.deepEqual(masks(run([row("A AA", { propertyName: WHOLE })])), ["A A*"]);
  const r = run([row("A AA", { booking: "" })]);
  assert.ok(r.ok && r.booking === "" && r.groupId === "G-261210-AAAA");
});

test("登録し直した同じ人は 1 人にまとめ、居住地が食い違えば分からない扱い", () => {
  const r = run([row("Taro Yamada"), row("TARO  YAMADA", { groupId: "G-261211-CCCC", abroad: true }), row("SARA LEE")]);
  assert.ok(r.ok);
  assert.deepEqual(r.registrants.map((x) => [x.masked, x.abroad]), [["T*** Y*****", null], ["S*** L**", false]]);
});

test("居住地が一度食い違った人は、3 行目以降がそろっていても分からない扱いのまま", () => {
  for (const order of [[true, false, false], [false, true, true], [null, false, false]]) {
    const r = run(order.map((abroad) => row("TARO YAMADA", { abroad })));
    assert.ok(r.ok && r.registrants.length === 1 && r.registrants[0].abroad === null, String(order));
  }
});

test("ref は予約・端末・秘密ごとに変わり、画面に渡す値に氏名・予約番号・受付ID・日程が入らない", () => {
  const r = run([row("TARO YAMADA", { abroad: true })]);
  const other = run([row("TARO YAMADA", { booking: "90000005" })]);
  const device = currentRegistrants([row("TARO YAMADA")], NAMES, at("2026-12-17T20:00:00"), "363084", SECRET);
  assert.ok(r.ok && other.ok && device.ok);
  assert.equal(new Set([r, other, device].map((x) => x.registrants[0].ref)).size, 3);
  const views = registrantViews(r.registrants);
  assert.deepEqual(Object.keys(views[0]).sort(), ["masked", "passport", "ref"]);
  assert.doesNotMatch(JSON.stringify(views), /TARO|YAMADA|90000001|G-2612|2026-12/);
});

const FILE = "driveFileId_0001";
const payload = (o: Record<string, unknown> = {}) => ({ propertyId: "363080", ref: "a".repeat(32), selfieFileId: FILE, passportFileId: "", method: "camera", geo: { status: "denied" }, ...o });

test("parseConfirmInput: 形式が違えば受けない", () => {
  assert.equal(parseConfirmInput(payload())?.ref, "a".repeat(32));
  for (const bad of [null, "x", payload({ ref: "zz" }), payload({ selfieFileId: "" }), payload({ passportFileId: "../x" }), payload({ propertyId: 1 })]) assert.equal(parseConfirmInput(bad), null);
  assert.equal(parseConfirmInput(payload({ name: "偽名" }) as unknown) && "name" in parseConfirmInput(payload({ name: "偽名" }))!, false);
});

test("decideConfirmGuest: 居住地は登録内容が優先・国外在住は旅券が必須・国内在住の旅券写真は受け取らない", () => {
  const reg = (abroad: boolean | null) => ({ name: "TARO YAMADA", abroad });
  const inp = (o = {}) => parseConfirmInput(payload(o))!;
  assert.deepEqual(decideConfirmGuest(reg(true), inp({ jaResident: true })), { ok: false, code: "passport" });
  assert.deepEqual(decideConfirmGuest(reg(null), inp()), { ok: false, code: "residence" });
  assert.deepEqual(decideConfirmGuest(reg(null), inp({ jaResident: false })), { ok: false, code: "passport" });
  const jp = decideConfirmGuest(reg(false), inp({ jaResident: false, passportFileId: FILE }));
  assert.ok(jp.ok && jp.guest.jaResident && jp.guest.passportFileId === "" && jp.guest.name === "TARO YAMADA");
  const ab = decideConfirmGuest(reg(true), inp({ passportFileId: FILE }));
  assert.ok(ab.ok && !ab.guest.jaResident && ab.guest.passportFileId === FILE);
});

// 名簿の書き込み（build*Rows）と読み取りの列がずれないことを、実際に書く行から確かめる
function sheetRanges(rows: unknown[][], ranges: string[]): string[][][] {
  const idx = (c: string) => Array.from(c).reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
  return ranges.map((r) => {
    const [, from, to] = /!([A-Z]+)6:([A-Z]+)$/.exec(r)!;
    // 先頭のアポストロフィはシートでは「文字」の指定で、読み取り値には出ない
    return rows.map((row) => row.slice(idx(from), idx(to) + 1).map((v) => String(v ?? "").replace(/^'/, "")));
  });
}

test("buildRyokanRows / buildMinpakuRows の行から登録者を読める（退室時刻なしでも退室日が入る）", () => {
  const guest = { address: "x", nationality: "日本", occupation: "会社員", contact: "c", gender: "", age: "", prevStay: "", nextDest: "", photoFileId: "", facePhotoFileId: "" };
  const input = {
    propertyId: "363080", checkin: "2026-12-16", checkout: "2026-12-18", checkinTime: "", checkoutTime: "", note: "", bookingRef: "90000001",
    guests: [{ ...guest, name: "TARO YAMADA", jaResident: true, passportNo: "" }, { ...guest, name: "SARA LEE", jaResident: false, passportNo: "XX0000000" }],
  };
  const build = { 旅館業: buildRyokanRows, 民泊: buildMinpakuRows } as const;
  for (const type of ["旅館業", "民泊"] as const) {
    const prop = { id: "363080", name: A, nameEn: "", type, licenseNo: "L", active: true };
    const rows = build[type](input, prop, "G-261210-AAAA", [null, "https://example.com/p"], [null, null], "2026/12/10 10:00");
    const got = rosterGuestsFromRanges(type, sheetRanges(rows, rosterGuestRanges(type)));
    assert.deepEqual(got.map((g) => [g.name, g.abroad, g.checkin, g.checkout, g.booking, g.groupId, g.propertyName]), [
      ["TARO YAMADA", false, "2026-12-16", "2026-12-18", "90000001", "G-261210-AAAA", A],
      ["SARA LEE", true, "2026-12-16", "2026-12-18", "90000001", "G-261210-AAAA", A],
    ], type);
    const r = run(got);
    assert.deepEqual(masks(r), ["T*** Y*****", "S*** L**"]);
  }
});

test("rosterGuestRanges: 住所・連絡先・旅券番号・写真の列を読まない", () => {
  assert.deepEqual(rosterGuestRanges("旅館業"), ["旅館業用!B6:B", "旅館業用!N6:Q", "旅館業用!U6:U", "旅館業用!C6:C", "旅館業用!H6:H"]);
  assert.deepEqual(rosterGuestRanges("民泊"), ["民泊用!B6:B", "民泊用!J6:L", "民泊用!Q6:Q", "民泊用!U6:U", "民泊用!D6:D", "民泊用!O6:O"]);
});

test("備考と無操作の待ち時間", () => {
  assert.equal(confirmNote("G-261210-AAAA", "90000001"), "登録済みの宿泊者と照合（本人が名前を選択）・名簿の受付ID G-261210-AAAA");
  assert.ok(confirmNote("G-261210-AAAA", "").endsWith("・予約番号なし"));
  assert.equal(confirmIdleLimitMs("list", false), 60_000);
  assert.equal(confirmIdleLimitMs("person", false), 180_000);
  assert.equal(confirmIdleLimitMs("person", true), 300_000);
  assert.equal(confirmIdleLimitMs("form", false), 300_000);
});
