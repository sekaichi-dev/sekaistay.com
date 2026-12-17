import { test } from "node:test";
import assert from "node:assert/strict";

const {
  calcNights, needsPassport, parseRegisterInput, validateGuests,
  buildMinpakuRows, buildRyokanRows, makeGroupId, sanitizeFilePart, escapeCell,
  reportPeriodLabel, sanitizeFolderName, NATIONALITIES, MAX_GUESTS, clientFailureNotice, shouldRetrySlackPost,
} = await import("./guest-register.ts");

test("NATIONALITIES: 網羅リスト（190超・重複なし・最後はその他）", () => {
  assert.ok(NATIONALITIES.length > 190, `length=${NATIONALITIES.length}`);
  assert.equal(new Set(NATIONALITIES).size, NATIONALITIES.length);
  for (const c of ["オーストリア", "チェコ", "ウクライナ", "南アフリカ", "無国籍"]) {
    assert.ok(NATIONALITIES.includes(c), c);
  }
  assert.equal(NATIONALITIES[NATIONALITIES.length - 1], "その他");
});

test("validateGuests: 新リストの国籍（オーストリア）を受理・リスト外は拒否", () => {
  const at = { ...input(), guests: [guest({ nationality: "オーストリア" })] };
  assert.equal(validateGuests(at, "民泊"), null);
  const bad = { ...input(), guests: [guest({ nationality: "イギリス" })] };
  assert.match(validateGuests(bad, "民泊")!, /国籍/);
});

test("parseRegisterInput: 予定時刻は HH:MM のみ受理・不正は空で通す", () => {
  const ok = parseRegisterInput(input({ checkinTime: "15:30", checkoutTime: "10:00" }));
  assert.equal(ok.input!.checkinTime, "15:30");
  assert.equal(ok.input!.checkoutTime, "10:00");
  const ng = parseRegisterInput(input({ checkinTime: "9:00", checkoutTime: "25:00" }));
  assert.equal(ng.error, undefined);
  assert.equal(ng.input!.checkinTime, "");
  assert.equal(ng.input!.checkoutTime, "");
});

test("buildMinpakuRows: 予定時刻が K/M 列に入る（未入力は空欄）", () => {
  const withTime = buildMinpakuRows(
    input({ checkinTime: "15:30", checkoutTime: "10:00" }) as never,
    property() as never, "G-1", [null], [null], "2026/07/03 14:00",
  );
  assert.equal(withTime[0][10], "15:30"); // K 開始時刻
  assert.equal(withTime[0][12], "10:00"); // M 終了時刻
  const noTime = buildMinpakuRows(input() as never, property() as never, "G-1", [null], [null], "2026/07/03 14:00");
  assert.equal(noTime[0][10], "");
  assert.equal(noTime[0][12], "");
});

test("buildRyokanRows: 予定時刻が 到着日時/出発日時 列に日付付きで入る", () => {
  const rows = buildRyokanRows(
    input({ checkinTime: "15:30", checkoutTime: "10:00" }) as never,
    property({ type: "旅館業", licenseNo: "" }) as never, "G-1", [null], [null], "2026/07/03 14:00",
  );
  assert.equal(rows[0][12], "2026/07/15 15:30"); // M 到着日時
  assert.equal(rows[0][13], "2026/07/17 10:00"); // N 出発日時
});

test("reportPeriodLabel: 民泊定期報告の2ヶ月区切り", () => {
  assert.equal(reportPeriodLabel("2026-07-14"), "2026年6-7月");
  assert.equal(reportPeriodLabel("2026-06-01"), "2026年6-7月");
  assert.equal(reportPeriodLabel("2026-04-30"), "2026年4-5月");
  assert.equal(reportPeriodLabel("2026-02-15"), "2026年2-3月");
  assert.equal(reportPeriodLabel("2026-12-31"), "2026年12月-2027年1月");
  assert.equal(reportPeriodLabel("2027-01-05"), "2026年12月-2027年1月");
  assert.equal(reportPeriodLabel("bad"), "期間不明");
});

test("sanitizeFolderName: 禁止文字のみ除去しスペース・ハイフンは保持", () => {
  assert.equal(sanitizeFolderName("オグラビル 203"), "オグラビル 203");
  assert.equal(sanitizeFolderName("G-260710-XXZF_Martin_Chroust"), "G-260710-XXZF_Martin_Chroust");
  assert.equal(sanitizeFolderName("a/b:c*d"), "a b c d");
  assert.equal(sanitizeFolderName(""), "不明");
});

const guest = (over: Record<string, unknown> = {}) => ({
  name: "John Smith",
  jaResident: false,
  address: "1 Main St, London, UK",
  nationality: "英国",
  occupation: "会社員",
  contact: "+44-20-1234-5678",
  passportNo: "P1234567A",
  gender: "", age: "", prevStay: "", nextDest: "",
  ...over,
});

const input = (over: Record<string, unknown> = {}) => ({
  propertyId: "TEST-M",
  checkin: "2026-07-15",
  checkout: "2026-07-17",
  note: "",
  guests: [guest()],
  ...over,
});

const property = (over: Record<string, unknown> = {}) => ({
  id: "TEST-M", name: "テスト物件", nameEn: "Test Property",
  type: "民泊" as const, licenseNo: "M019999999", active: true,
  ...over,
});

test("calcNights: 2泊", () => {
  assert.equal(calcNights("2026-07-15", "2026-07-17"), 2);
});

test("calcNights: 月跨ぎ・不正値", () => {
  assert.equal(calcNights("2026-07-31", "2026-08-02"), 2);
  assert.ok(Number.isNaN(calcNights("bad", "2026-08-02")));
});

test("needsPassport: 国内住所なしなら国籍を問わず true", () => {
  assert.equal(needsPassport({ jaResident: false, nationality: "英国" }), true);
  assert.equal(needsPassport({ jaResident: true, nationality: "英国" }), false);
  assert.equal(needsPassport({ jaResident: false, nationality: "日本" }), true); // 日本国籍でも国外居住は必須（運用上）
  assert.equal(needsPassport({ jaResident: true, nationality: "日本" }), false);
});

test("parseRegisterInput: 正常系", () => {
  const { input: parsed, error } = parseRegisterInput(input());
  assert.equal(error, undefined);
  assert.equal(parsed!.guests.length, 1);
  assert.equal(parsed!.guests[0].name, "John Smith");
});

test("parseRegisterInput: 日付不正・checkout<=checkin を拒否", () => {
  assert.ok(parseRegisterInput(input({ checkin: "2026/07/15" })).error);
  assert.ok(parseRegisterInput(input({ checkout: "2026-07-15" })).error);
  assert.ok(parseRegisterInput(input({ checkout: "2026-07-14" })).error);
});

test("parseRegisterInput: ゲスト0名・上限超を拒否し、定員の大きい物件（16 名）まで 1 回で通す", () => {
  assert.ok(MAX_GUESTS >= 16, `MAX_GUESTS=${MAX_GUESTS}`);
  assert.ok(parseRegisterInput(input({ guests: [] })).error);
  assert.equal(parseRegisterInput(input({ guests: Array.from({ length: 9 }, () => guest()) })).input!.guests.length, 9);
  assert.equal(parseRegisterInput(input({ guests: Array.from({ length: 16 }, () => guest()) })).input!.guests.length, 16);
  assert.equal(parseRegisterInput(input({ guests: Array.from({ length: MAX_GUESTS }, () => guest()) })).input!.guests.length, MAX_GUESTS);
  assert.match(parseRegisterInput(input({ guests: Array.from({ length: MAX_GUESTS + 1 }, () => guest()) })).error!, new RegExp(`1〜${MAX_GUESTS}名`));
});

test("validateGuests: 民泊は職業必須・旅館業は不要", () => {
  const noJob = { ...input(), guests: [guest({ occupation: "" })] };
  assert.match(validateGuests(noJob, "民泊")!, /職業/);
  assert.equal(validateGuests(noJob, "旅館業"), null);
});

test("validateGuests: 連絡先は両形態で必須", () => {
  const noContact = { ...input(), guests: [guest({ contact: "" })] };
  assert.match(validateGuests(noContact, "民泊")!, /連絡先/);
  assert.match(validateGuests(noContact, "旅館業")!, /連絡先/);
});

test("validateGuests: 国内住所なし外国籍は旅券番号必須", () => {
  const noPassport = { ...input(), guests: [guest({ passportNo: "" })] };
  assert.match(validateGuests(noPassport, "旅館業")!, /旅券番号/);
  const jaResident = { ...input(), guests: [guest({ passportNo: "", jaResident: true })] };
  assert.equal(validateGuests(jaResident, "旅館業"), null);
});

test("validateGuests: リスト外の国籍を拒否", () => {
  const bad = { ...input(), guests: [guest({ nationality: "UK" })] };
  assert.match(validateGuests(bad, "民泊")!, /国籍/);
});

test("buildMinpakuRows: 列マッピング A届出番号〜T顔写真", () => {
  const rows = buildMinpakuRows(
    input({ guests: [guest(), guest({ name: "Jane Smith" })] }) as never,
    property() as never,
    "G-260715-TEST",
    ["https://drive.google.com/x", null],
    ["https://drive.google.com/face1", "https://drive.google.com/face2"],
    "2026/07/03 14:00",
  );
  assert.equal(rows.length, 2);
  const [rep, comp] = rows;
  assert.equal(rep[0], "M019999999"); // A 届出番号
  assert.equal(rep[1], "G-260715-TEST"); // B グループID
  assert.equal(rep[2], "代表者"); // C 種別
  assert.equal(comp[2], "同行者");
  assert.equal(rep[7], "英国"); // H 国籍（定期報告の COUNTIFS が参照）
  assert.equal(rep[9], "2026/07/15"); // J 宿泊開始日
  assert.equal(rep[11], "2026/07/17"); // L 宿泊終了日
  assert.equal(rep[13], 2); // N 宿泊数
  assert.equal(rep[14], "有"); // O 旅券写し
  assert.equal(comp[14], "－");
  assert.equal(rep[17], "https://drive.google.com/x"); // R Driveリンク
  assert.equal(rep[18], "2026/07/03 14:00"); // S 受付日時
  assert.equal(rep[19], "https://drive.google.com/face1"); // T 顔写真リンク
  assert.equal(comp[19], "https://drive.google.com/face2");
});

test("buildRyokanRows: No.は自動採番式・日本人は旅券－", () => {
  const rows = buildRyokanRows(
    input({ guests: [guest({ nationality: "日本", jaResident: true, passportNo: "" })] }) as never,
    property({ type: "旅館業", licenseNo: "" }) as never,
    "G-260715-TEST",
    [null],
    ["https://drive.google.com/face1"],
    "2026/07/03 14:00",
  );
  const [row] = rows;
  assert.equal(row[0], "=ROW()-5"); // A No.
  assert.equal(row[1], "2026/07/15"); // B 宿泊日
  assert.equal(row[5], "（日本）"); // F 国籍
  assert.equal(row[6], "－"); // G 旅券番号
  assert.match(String(row[15]), /受付ID: G-260715-TEST/); // P 備考
  assert.equal(row[19], "https://drive.google.com/face1"); // T 顔写真リンク
});

test("makeGroupId: フォーマット", () => {
  assert.match(makeGroupId(), /^G-\d{6}-[A-Z2-9]{4}$/);
});

test("escapeCell: +始まりの国際電話番号を数式解釈させない", () => {
  assert.equal(escapeCell("+44-20-1234-5678"), "'+44-20-1234-5678");
  assert.equal(escapeCell("=1+2"), "'=1+2");
  assert.equal(escapeCell("090-1234-5678"), "090-1234-5678"); // ハイフン先頭以外はそのまま
  assert.equal(escapeCell("-note"), "'-note");
});

test("buildMinpakuRows: 連絡先の + がエスケープされる", () => {
  const rows = buildMinpakuRows(
    input() as never, property() as never, "G-1", [null], [null], "2026/07/03 14:00",
  );
  assert.equal(rows[0][6], "'+44-20-1234-5678");
});

test("buildMinpakuRows: 任意提供の旅券番号・写しも記録される（国内住所あり）", () => {
  const rows = buildMinpakuRows(
    input({ guests: [guest({ jaResident: true, passportNo: "P7654321B" })] }) as never,
    property() as never,
    "G-1",
    ["https://drive.google.com/opt"],
    [null],
    "2026/07/03 14:00",
  );
  assert.equal(rows[0][8], "P7654321B"); // I 旅券番号（needsPassport でなくても提供があれば記録）
  assert.equal(rows[0][14], "有"); // O 旅券写し
  assert.equal(rows[0][17], "https://drive.google.com/opt"); // R Driveリンク
});

test("buildRyokanRows: 任意提供の旅券番号・写しも記録される（日本人ゲスト）", () => {
  const rows = buildRyokanRows(
    input({ guests: [guest({ nationality: "日本", jaResident: true, passportNo: "TK1234567" })] }) as never,
    property({ type: "旅館業", licenseNo: "" }) as never,
    "G-1",
    ["https://drive.google.com/opt"],
    [null],
    "2026/07/03 14:00",
  );
  assert.equal(rows[0][6], "TK1234567"); // G 旅券番号
  assert.equal(rows[0][7], "有"); // H 旅券写し
  assert.equal(rows[0][17], "https://drive.google.com/opt"); // R Driveリンク
});

test("sanitizeFilePart: 記号・空白を除去", () => {
  assert.equal(sanitizeFilePart("John / Smith:*?"), "John_Smith_");
  assert.equal(sanitizeFilePart(""), "guest");
});

// 2026-09-20: 名簿を「物件×到着日」で突き合わせていたため、同じ日に到着する別の予約の名簿で
// 鍵案内が出ていた（Lake Side INN）。案内リンクの b=予約番号 を U 列に残し、予約単位で突き合わせる。
test("bookingRef: 数字の予約番号だけ受け取り、両タブの U 列に入る", () => {
  const ok = parseRegisterInput({ ...input(), bookingRef: "93363867" });
  assert.equal(ok.input!.bookingRef, "93363867");
  for (const bad of ["=HYPERLINK(1)", "12ab", "123", "", undefined]) {
    assert.equal(parseRegisterInput({ ...input(), bookingRef: bad }).input!.bookingRef, "", String(bad));
  }
  const m = buildMinpakuRows(ok.input! as never, property() as never, "G-1", [null], [null], "2026/09/20 10:00");
  assert.equal(m[0].length, 24); // A〜U は従来どおり・V 撮影方法・W 入力端末（2026-11-10）・X 身分証（2026-11-12）を末尾に足した
  assert.equal(m[0][20], "93363867");
  const r = buildRyokanRows(ok.input! as never, property({ type: "旅館業" }) as never, "G-1", [null], [null], "2026/09/20 10:00");
  assert.equal(r[0].length, 24);
  assert.equal(r[0][20], "93363867");
  assert.equal(r[0][18], "2026/09/20 10:00"); // S=受付日時 は動かさない（ops が列固定で読む）
});

// ───────── 写真の直接アップロード（受付中フォルダ→送信時に名簿フォルダへ移動）─────────
const { verifyStagedFileMeta, stagingFileName, photoExt, MAX_UPLOAD_BYTES } = await import("./guest-register.ts");

test("parseRegisterInput: 写真のファイルIDは Drive ID 形式だけ受け、それ以外は空にする", () => {
  const ok = parseRegisterInput(input({ guests: [guest({ photoFileId: "1xvIXWnVDmtT7PrPBXnxb5DUqIFvWa6jr", facePhotoFileId: "abc_DEF-123456" })] }));
  assert.equal(ok.input!.guests[0].photoFileId, "1xvIXWnVDmtT7PrPBXnxb5DUqIFvWa6jr");
  assert.equal(ok.input!.guests[0].facePhotoFileId, "abc_DEF-123456");
  const bad = parseRegisterInput(input({ guests: [guest({ photoFileId: "../etc?x=1", facePhotoFileId: 123 })] }));
  assert.equal(bad.input!.guests[0].photoFileId, "");
  assert.equal(bad.input!.guests[0].facePhotoFileId, "");
});

test("verifyStagedFileMeta: 当フォームの印つき（staged）・許可MIME・空でない・上限内だけ通す", () => {
  const good = { id: "f1", parents: ["STAGING"], mimeType: "image/jpeg", size: "1234", appProperties: { guestRegister: "staged" } };
  assert.equal(verifyStagedFileMeta(good), null);
  assert.equal(verifyStagedFileMeta({ ...good, parents: ["ANYWHERE"] }), null); // 置き場所は見ない
  assert.match(verifyStagedFileMeta({ ...good, appProperties: undefined })!, /register photo/);
  assert.match(verifyStagedFileMeta({ ...good, appProperties: { guestRegister: "x" } })!, /register photo/);
  assert.match(verifyStagedFileMeta({ ...good, mimeType: "application/pdf" })!, /mime/);
  assert.match(verifyStagedFileMeta({ ...good, size: "0" })!, /empty/);
  assert.match(verifyStagedFileMeta({ ...good, size: String(MAX_UPLOAD_BYTES + 1) })!, /large/);
  assert.match(verifyStagedFileMeta({ ...good, trashed: true })!, /trashed/);
  assert.equal(verifyStagedFileMeta({ ...good, mimeType: "image/heic" }), null);
  // 名簿フォルダ側のコピー（claimed）を原本として再利用させない
  assert.match(verifyStagedFileMeta({ ...good, appProperties: { guestRegister: "claimed" } })!, /register photo/);
});

test("stagingFileName / photoExt: MIME に応じた拡張子・一意な名前", () => {
  assert.equal(photoExt("image/jpeg"), "jpg");
  assert.equal(photoExt("image/heic"), "heic");
  assert.equal(photoExt("image/png"), "png");
  const a = stagingFileName("image/heic", 1700000000000);
  assert.match(a, /^staging_1700000000000_[a-z0-9]+\.heic$/);
  assert.notEqual(a, stagingFileName("image/heic", 1700000000000));
});

test("clientFailureHint: 運営が読む説明は既知の stage にだけ付く", async () => {
  const { clientFailureHint } = await import("./guest-register.ts");
  for (const stage of ["read", "compress-fallback", "compress", "upload", "submit"]) {
    assert.ok(clientFailureHint(stage).length > 10, stage);
  }
  assert.equal(clientFailureHint("unknown"), "");
  assert.match(clientFailureHint("read"), /選び直し/);
});

test("retryTransientOnce: 無応答・5xx・429 は 1 回だけ再試行し、それ以外はそのまま返す", async () => {
  const { retryTransientOnce } = await import("./guest-register.ts");
  const abort = () => Object.assign(new Error("This operation was aborted"), { name: "AbortError" });
  const seq = (...steps: (number | Error)[]) => {
    let n = 0;
    const call = async () => {
      const s = steps[n++];
      if (s instanceof Error) throw s;
      return new Response("x", { status: s });
    };
    return { call, calls: () => n };
  };

  let s = seq(abort(), 200);
  assert.equal((await retryTransientOnce(s.call, 0)).status, 200);
  assert.equal(s.calls(), 2);

  s = seq(503, 200);
  assert.equal((await retryTransientOnce(s.call, 0)).status, 200);
  s = seq(429, 200);
  assert.equal((await retryTransientOnce(s.call, 0)).status, 200);
  s = seq(new TypeError("fetch failed"), 200);
  assert.equal((await retryTransientOnce(s.call, 0)).status, 200);

  for (const status of [200, 404, 403]) {
    s = seq(status, 200);
    assert.equal((await retryTransientOnce(s.call, 0)).status, status);
    assert.equal(s.calls(), 1);
  }

  s = seq(abort(), abort());
  await assert.rejects(retryTransientOnce(s.call, 0), { name: "AbortError" });
  assert.equal(s.calls(), 2);

  s = seq(new RangeError("bug"), 200);
  await assert.rejects(retryTransientOnce(s.call, 0), RangeError);
  assert.equal(s.calls(), 1);
});

// --- 写真の自社サーバー経由アップロード（Google へ直接 PUT できない回線の迂回路・2026-10-22） ---
const { buildMultipartUpload, clientFailureHint, MAX_PROXY_UPLOAD_BYTES } = await import("./guest-register.ts");

test("buildMultipartUpload: Drive の multipart/related（メタデータ JSON + 画像バイト列）を組み立てる", () => {
  const bytes = new Uint8Array([0xff, 0xd8, 0x00, 0x0d, 0x0a, 0x2d, 0x2d, 0xff, 0xd9]);
  const meta = { name: "staging_1.jpg", parents: ["p1"], appProperties: { guestRegister: "staged" } };
  const { body, contentType } = buildMultipartUpload(meta, "image/jpeg", bytes, "sekai-boundary");
  assert.equal(contentType, "multipart/related; boundary=sekai-boundary");
  const text = body.toString("latin1");
  assert.ok(text.startsWith("--sekai-boundary\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n"), text.slice(0, 80));
  assert.ok(text.includes(JSON.stringify(meta)));
  assert.ok(text.includes("\r\n--sekai-boundary\r\nContent-Type: image/jpeg\r\n\r\n"));
  assert.ok(text.endsWith("\r\n--sekai-boundary--\r\n"));
  // 画像バイト列はそのまま（CRLF や "--" を含んでも壊れない）
  const start = body.indexOf(Buffer.from("Content-Type: image/jpeg\r\n\r\n")) + "Content-Type: image/jpeg\r\n\r\n".length;
  assert.deepEqual([...body.subarray(start, start + bytes.length)], [...bytes]);
});

test("MAX_PROXY_UPLOAD_BYTES: Vercel 関数の受信上限 4.5MB より小さい", () => {
  assert.ok(MAX_PROXY_UPLOAD_BYTES < 4.5 * 1024 * 1024);
  assert.ok(MAX_PROXY_UPLOAD_BYTES >= 2 * 1024 * 1024);
});

test("clientFailureHint: 迂回で成功した記録は対応不要・両経路とも失敗した記録は回線の説明", () => {
  assert.match(clientFailureHint("upload-fallback"), /対応は不要/);
  assert.match(clientFailureHint("upload-fallback"), /Google/);
  assert.match(clientFailureHint("upload"), /自社サーバー経由|サーバー経由/);
});

// --- #409 に出すのは人が動くべき失敗だけ（対応不要の記録は Vercel ログだけ・2026-10-22 テンイチ承認） ---
const { clientFailureNeedsAction } = await import("./guest-register.ts");

test("clientFailureNeedsAction: 両経路とも失敗・送信失敗は通知、対応不要の記録は通知しない、未知の stage は通知（fail-open）", () => {
  for (const s of ["upload", "submit"]) assert.equal(clientFailureNeedsAction(s), true, s);
  for (const s of ["read", "compress", "compress-fallback", "upload-fallback", "geo"]) assert.equal(clientFailureNeedsAction(s), false, s);
  assert.equal(clientFailureNeedsAction("something-new"), true);
  assert.equal(clientFailureNeedsAction(""), true);
});

// ───────── 2026-11-10 共有端末: V 撮影方法・W 入力端末（画面の申告の記録・証明ではない）─────────
const { captureCell, entryCell } = await import("./guest-register.ts");

test("V・W 列: 既存の A〜U 列の並びは変えず、末尾に撮影方法と入力端末を足す", () => {
  const raw = input({
    propertyId: "T422", checkinTime: "15:00", checkoutTime: "10:00", bookingRef: "93363867", entry: "fixed-url",
    guests: [guest({ photoFileId: "1xvIXWnVDmtT7PrPBXnxb5DUqIFvWa6jr", facePhotoFileId: "abc_DEF-123456",
      photoMethod: "camera", photoAgeSec: 12, facePhotoMethod: "camera", facePhotoAgeSec: 5 })],
  });
  const parsed = parseRegisterInput({ ...raw, bookingRef: "93363867" }).input!;
  const prop = property({ id: "T422", type: "旅館業" });
  const r = buildRyokanRows(parsed as never, prop as never, "G-9", ["https://p"], ["https://f"], "2026/11/10 20:00");
  // 旧来の列（ops は A6:U を列位置で読む）
  assert.equal(r[0][0], "=ROW()-5");
  assert.equal(r[0][1], "2026/07/15");
  assert.equal(r[0][2], "John Smith");
  assert.equal(r[0][15], "受付ID: G-9");
  assert.equal(r[0][16], "テスト物件");
  assert.equal(r[0][17], "https://p");
  assert.equal(r[0][18], "2026/11/10 20:00");
  assert.equal(r[0][19], "https://f");
  assert.equal(r[0][20], "93363867");
  assert.equal(r[0][21], "顔:カメラ起動(撮影から5秒) / 旅券:カメラ起動(撮影から12秒)");
  assert.equal(r[0][22], "施設固定URL(p=T422)・共有端末モード");
  const m = buildMinpakuRows(parsed as never, property({ id: "T422" }) as never, "G-9", [null], ["https://f"], "2026/11/10 20:00");
  assert.equal(m[0][1], "G-9");
  assert.equal(m[0][18], "2026/11/10 20:00");
  assert.equal(m[0][19], "https://f");
  assert.equal(m[0][20], "93363867");
  assert.equal(m[0][21], "顔:カメラ起動(撮影から5秒)"); // 旅券の写しが無ければ顔だけ
});

test("V・W 列: 旧画面（申告なし）は空欄・不正値は申告なし扱い", () => {
  const old = parseRegisterInput(input()).input!;
  assert.equal(old.entry, "");
  assert.equal(old.guests[0].photoMethod, "");
  assert.equal(old.guests[0].facePhotoAgeSec, -1);
  const rows = buildMinpakuRows(old as never, property() as never, "G-1", [null], [null], "x");
  assert.equal(rows[0][21], "");
  assert.equal(rows[0][22], "");
  const bad = parseRegisterInput(input({ entry: "=HYPERLINK(1)", guests: [guest({ facePhotoMethod: "=1", facePhotoAgeSec: 1.5, photoMethod: "file", photoAgeSec: -3 })] })).input!;
  assert.equal(bad.entry, "");
  assert.equal(bad.guests[0].facePhotoMethod, "");
  assert.equal(bad.guests[0].facePhotoAgeSec, -1);
  assert.equal(captureCell(bad.guests[0], true), "顔:申告なし / 旅券:ファイル選択");
});

test("entryCell: 一覧から選んだ場合と共有端末モード以外の物件", () => {
  assert.equal(entryCell("list", "351180"), "一覧から選択");
  assert.equal(entryCell("list", "T422"), "一覧から選択・共有端末モード");
  assert.equal(entryCell("fixed-url", "351180"), "施設固定URL(p=351180)");
  assert.equal(entryCell("", "T422"), "");
});

const { needsIdPhoto, validatePhotos } = await import("./guest-register.ts");
const FACE = "face_FILE-123456";
const PASS = "pass_FILE-123456";
const IDP = "idph_FILE-123456";

test("needsIdPhoto: 共有端末モードの施設×国内住所ありだけ true", () => {
  assert.equal(needsIdPhoto({ jaResident: true }, "T422"), true);
  assert.equal(needsIdPhoto({ jaResident: false }, "T422"), false); // 国外居住は旅券で足りる
  assert.equal(needsIdPhoto({ jaResident: true }, "351180"), false); // 非対象施設は変化なし
  assert.equal(needsIdPhoto({ jaResident: true }, ""), false);
});

test("validatePhotos: 共有端末モード×国内住所ありは身分証なしを拒否・ありなら通す", () => {
  const ng = parseRegisterInput(input({ propertyId: "T422", guests: [guest({ jaResident: true, nationality: "日本", facePhotoFileId: FACE })] })).input!;
  assert.match(validatePhotos(ng)!, /身分証/);
  const ok = parseRegisterInput(input({ propertyId: "T422", guests: [guest({ jaResident: true, nationality: "日本", facePhotoFileId: FACE, idPhotoFileId: IDP, idPhotoMethod: "camera", idPhotoAgeSec: 4 })] })).input!;
  assert.equal(validatePhotos(ok), null);
  assert.equal(ok.guests[0].idPhotoFileId, IDP);
  // 2 人目だけ欠けても拒否（宿泊者全員分）
  const two = parseRegisterInput(input({ propertyId: "T422", guests: [
    guest({ jaResident: true, nationality: "日本", facePhotoFileId: FACE, idPhotoFileId: IDP }),
    guest({ jaResident: true, nationality: "日本", facePhotoFileId: FACE }),
  ] })).input!;
  assert.match(validatePhotos(two)!, /宿泊者2.*身分証/);
});

test("validatePhotos: 共有端末モードでも国外居住は身分証不要（旅券の写しで足りる）・送られても受け取らない", () => {
  const abroad = parseRegisterInput(input({ propertyId: "T422", guests: [guest({ jaResident: false, facePhotoFileId: FACE, photoFileId: PASS, idPhotoFileId: IDP })] })).input!;
  assert.equal(validatePhotos(abroad), null);
  assert.equal(abroad.guests[0].idPhotoFileId, "");
  const noPass = parseRegisterInput(input({ propertyId: "T422", guests: [guest({ jaResident: false, facePhotoFileId: FACE })] })).input!;
  assert.match(validatePhotos(noPass)!, /パスポート/);
});

test("validatePhotos: 非対象施設は今までどおり（国内住所ありは顔写真だけで通り、身分証は受け取らない）", () => {
  const dom = parseRegisterInput(input({ propertyId: "351180", guests: [guest({ jaResident: true, nationality: "日本", facePhotoFileId: FACE, idPhotoFileId: IDP })] })).input!;
  assert.equal(validatePhotos(dom), null);
  assert.equal(dom.guests[0].idPhotoFileId, "");
  const noFace = parseRegisterInput(input({ propertyId: "351180", guests: [guest({ jaResident: true, nationality: "日本" })] })).input!;
  assert.match(validatePhotos(noFace)!, /顔写真/);
});

test("X 列: 身分証のリンクは末尾に足し、A〜W の並びは変えない・撮影方法に身分証が載る", () => {
  const parsed = parseRegisterInput(input({ propertyId: "T422", entry: "fixed-url", guests: [guest({ jaResident: true, nationality: "日本", passportNo: "",
    facePhotoFileId: FACE, facePhotoMethod: "camera", facePhotoAgeSec: 5, idPhotoFileId: IDP, idPhotoMethod: "camera", idPhotoAgeSec: 7 })] })).input!;
  const r = buildRyokanRows(parsed as never, property({ id: "T422", type: "旅館業" }) as never, "G-9", [null], ["https://f"], "2026/11/12 20:00", ["https://id"]);
  assert.equal(r[0].length, 24);
  assert.equal(r[0][7], "－"); // H 旅券写しの保存 は旅券だけを表す
  assert.equal(r[0][19], "https://f");
  assert.equal(r[0][21], "顔:カメラ起動(撮影から5秒) / 身分証:カメラ起動(撮影から7秒)");
  assert.equal(r[0][22], "施設固定URL(p=T422)・共有端末モード");
  assert.equal(r[0][23], "https://id");
  // 身分証なし（非対象施設・旧呼び出し）は X 列が空
  const old = buildMinpakuRows(parseRegisterInput(input()).input! as never, property() as never, "G-1", [null], [null], "x");
  assert.equal(old[0].length, 24);
  assert.equal(old[0][23], "");
});

test("名簿フォームの失敗通知: 同じ予約・同じ端末・同じ失敗は 1 日 1 件、テスト予約は出さない、送れなかったら記録しない（止め方 REGISTER_FAILURE_BUNDLE=off）", () => {
  const seen = new Map<string, string>();
  const ua = "Mozilla/5.0 (Linux; Android 10; K) Chrome/158.0.0.0";
  const t = Date.parse("2026-12-05T16:20:00Z");
  const call = (bookingRef: string, o: { stage?: string; nowMs?: number; userAgent?: string; message?: string; env?: NodeJS.ProcessEnv; sent?: boolean } = {}) => {
    const n = clientFailureNotice({ stage: o.stage ?? "submit", bookingRef, userAgent: o.userAgent ?? ua, message: o.message ?? "QR 無効", nowMs: o.nowMs ?? t }, o.env ?? {}, seen);
    if (n.notify && o.sent === false) n.release();
    return n.notify;
  };
  assert.equal(call("HMK343P4YP", { sent: false }), true);
  assert.equal(call("HMK343P4YP"), true, "前回は送れなかったのでまた出す");
  assert.equal(call("HMK343P4YP", { nowMs: t + 120_000 }), false, "送る前に予約しているので同時に届いた 2 件目は出さない");
  assert.equal(call("HMK343P4YP", { stage: "upload" }), true, "段階が違えば別");
  assert.equal(call("HMK343P4YP", { message: "別のエラー" }), true, "エラー文が違えば別");
  assert.equal(call("HMK343P4YP", { userAgent: "Mozilla/5.0 (iPhone) Safari" }), true, "別の端末（同じ物件の別のゲスト様）は別");
  assert.equal(call("HMK343P4YP", { nowMs: t + 86_400_000 }), true, "翌日はまた出す");
  assert.equal(call("99999999"), false);
  assert.equal(call("ABC", { userAgent: "Mozilla/5.0 HeadlessChrome/147" }), false);
  assert.equal(call(""), true);
  assert.equal(call(""), true, "予約番号が無いものは束ねない");
  assert.equal(call("HMK343P4YP", { nowMs: t + 130_000, env: { REGISTER_FAILURE_BUNDLE: "off" } }), true);
  assert.equal(call("99999999", { env: { REGISTER_FAILURE_BUNDLE: "off" } }), true);
});

test("名簿フォームの失敗通知の送り直し: timeout と ratelimited は送り直さない（1 通目が届いている・通らない）、それ以外は送り直す", () => {
  assert.equal(shouldRetrySlackPost("timeout"), false);
  assert.equal(shouldRetrySlackPost("slack error: ratelimited"), false);
  assert.equal(shouldRetrySlackPost("slack error: 429"), false);
  assert.equal(shouldRetrySlackPost("slack error: 200"), false, "本文の読み取り中に打ち切られた（届いている）");
  assert.equal(shouldRetrySlackPost("slack error: 500"), true);
  assert.equal(shouldRetrySlackPost("slack error: internal_error"), true);
  assert.equal(shouldRetrySlackPost("fetch failed"), true);
  assert.equal(shouldRetrySlackPost(undefined), true);
});

test("buildRyokanRows: 退室日（N 列）は時刻の入力が無くても必ず入る（日付だけのときは文字として書き 0:00 を出さない）", () => {
  const prop: import("./guest-register.ts").Property = { id: "r1", name: "テスト荘", nameEn: "", type: "旅館業", licenseNo: "", active: true };
  const parsed = (o: Record<string, unknown>) => parseRegisterInput(input(o)).input!;
  const cell = (o: Record<string, unknown>) => buildRyokanRows(parsed(o), prop, "G-261210-AAAA", [null], [null], "x")[0][13];
  const slash = parsed({}).checkout.replaceAll("-", "/");
  assert.equal(cell({ checkoutTime: "" }), `'${slash}`);
  assert.equal(cell({ checkoutTime: "10:00" }), `${slash} 10:00`);
});
