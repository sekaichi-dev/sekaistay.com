import { test } from "node:test";
import assert from "node:assert/strict";

const {
  roomKey, verifyRoomKey, checkinUrl, parseCheckinInput, parseCheckinGuest, parseGeo, buildCheckinRows, bookingCell,
  listCheckinPhotos, photoNote, makeCheckinReceiptId, checkinPhotoBaseName, checkinCookieValue, bookingCookieValue, readCheckinAccess,
  bookingKey, verifyBookingKey, bookingCheckinUrl, distanceM, geoDistance, checkGeoNear, GEO_NEAR_M,
  CHECKIN_SHEET_HEADER, MAX_CHECKIN_GUESTS, checkinCookieMaxAge, entryLabel, decideCheckinEntry, GEO_ENTRY_NOTE,
  BOOKING_AUTO_FOUND_NOTE, BOOKING_AUTO_NONE_NOTE,
} = await import("./checkin-verify.ts");

const SECRET = "test-secret";
const ID = "a1b2c3d4e5f6g7h8i9";
const ID2 = "z9y8x7w6v5u4t3s2r1";

function guest(over: Record<string, unknown> = {}) {
  return { name: "Kim Minsu", jaResident: true, selfieFileId: ID, passportFileId: "", method: "camera", ...over };
}

function payload(over: Record<string, unknown> = {}) {
  return { propertyId: "351180", bookingRef: "94204472", guests: [guest()], geo: { status: "denied" }, ...over };
}

test("roomKey: 物件ごとに違う 16 文字・同じ入力なら同じ鍵", () => {
  const a = roomKey("351180", SECRET);
  assert.equal(a.length, 16);
  assert.equal(a, roomKey("351180", SECRET));
  assert.notEqual(a, roomKey("351183", SECRET));
  assert.notEqual(a, roomKey("351180", "other"));
});

test("verifyRoomKey: 正しい鍵だけ通す（別物件・長さ違い・秘密なしは拒否）", () => {
  const k = roomKey("351180", SECRET);
  assert.equal(verifyRoomKey("351180", k, SECRET), true);
  assert.equal(verifyRoomKey("351183", k, SECRET), false);
  assert.equal(verifyRoomKey("351180", k.slice(0, 15), SECRET), false);
  assert.equal(verifyRoomKey("351180", k + "0", SECRET), false);
  assert.equal(verifyRoomKey("351180", k, ""), false);
  assert.equal(verifyRoomKey("", k, SECRET), false);
});

test("checkinUrl: /c/<物件ID>?k=<鍵>（末尾スラッシュは重ねない）", () => {
  const u = checkinUrl("https://sekaistay.com/", "351180", SECRET);
  assert.equal(u, `https://sekaistay.com/c/351180?k=${roomKey("351180", SECRET)}`);
});

const LINK = "link-secret";
const SECRETS = { room: SECRET, link: LINK };

test("readCheckinAccess: QR の印は物件と鍵が揃ったときだけ通す", () => {
  const v = checkinCookieValue("351180", roomKey("351180", SECRET));
  assert.deepEqual(readCheckinAccess(v, "351180", SECRETS), { via: "qr" });
  assert.equal(readCheckinAccess(v, "351183", SECRETS), null);
  assert.equal(readCheckinAccess(checkinCookieValue("351183", roomKey("351180", SECRET)), "351183", SECRETS), null);
  assert.equal(readCheckinAccess(undefined, "351180", SECRETS), null);
  assert.equal(readCheckinAccess("351180", "351180", SECRETS), null);
  assert.equal(readCheckinAccess(v, "351180", { room: "", link: LINK }), null);
});

test("bookingKey: ops と同じ式（固定値で照合）・予約ごと物件ごとに違う", () => {
  // ops（sekai-stay-ops の checkin-link）にも同じ値の検査がある。式を変えると両方落ちる
  assert.equal(bookingKey("351180", "94204472", "test-secret"), "2df351dbc4419bbb");
  assert.notEqual(bookingKey("351180", "94204472", LINK), bookingKey("351180", "94204473", LINK));
  assert.notEqual(bookingKey("351180", "94204472", LINK), bookingKey("351183", "94204472", LINK));
  // QR の鍵とは別物（QR の秘密と同じ値でも鍵は一致しない）
  assert.notEqual(bookingKey("351180", "94204472", SECRET), roomKey("351180", SECRET));
});

test("verifyBookingKey: 予約 ID は数字だけ・鍵と秘密が揃ったときだけ通す", () => {
  const k = bookingKey("351180", "94204472", LINK);
  assert.equal(verifyBookingKey("351180", "94204472", k, LINK), true);
  assert.equal(verifyBookingKey("351180", "94204473", k, LINK), false);
  assert.equal(verifyBookingKey("351183", "94204472", k, LINK), false);
  assert.equal(verifyBookingKey("351180", "94204472", k, ""), false);
  assert.equal(verifyBookingKey("351180", "HMABC", bookingKey("351180", "HMABC", LINK), LINK), false);
});

test("bookingCheckinUrl: /c/<物件ID>?b=<予約ID>&k=<予約鍵>", () => {
  assert.equal(bookingCheckinUrl("https://sekaistay.com/", "351180", "94204472", LINK), `https://sekaistay.com/c/351180?b=94204472&k=${bookingKey("351180", "94204472", LINK)}`);
});

test("readCheckinAccess: リンクの印は予約 ID を返す・QR の秘密では通らない・形が違えば null", () => {
  const v = bookingCookieValue("351180", "94204472", bookingKey("351180", "94204472", LINK));
  assert.deepEqual(readCheckinAccess(v, "351180", SECRETS), { via: "link", bookingId: "94204472" });
  assert.equal(readCheckinAccess(v, "351183", SECRETS), null);
  assert.equal(readCheckinAccess(v, "351180", { room: SECRET, link: "" }), null);
  assert.equal(readCheckinAccess(bookingCookieValue("351180", "94204472", bookingKey("351180", "94204472", SECRET)), "351180", SECRETS), null);
  assert.equal(readCheckinAccess(`${v}:x`, "351180", SECRETS), null);
});

const PLACE = { lat: 35.6833344, lng: 139.677536 };

test("distanceM: 緯度 0.001 度はおよそ 111m", () => {
  const d = distanceM(PLACE, { lat: PLACE.lat + 0.001, lng: PLACE.lng });
  assert.ok(d > 110 && d < 112, String(d));
});

test("checkGeoNear: 500m 以内・誤差 500m 以内だけ near", () => {
  const at = (dLat: number, accuracy?: number) => ({ status: "ok" as const, lat: PLACE.lat + dLat, lng: PLACE.lng, accuracy });
  assert.equal(GEO_NEAR_M, 500);
  assert.equal(checkGeoNear(at(0.001, 30), PLACE), "near");
  assert.equal(checkGeoNear(at(0.0044, 30), PLACE), "near"); // 約 489m
  assert.equal(checkGeoNear(at(0.0046, 30), PLACE), "far"); // 約 511m
  assert.equal(checkGeoNear(at(0.001, 800), PLACE), "coarse");
  assert.equal(checkGeoNear(at(0.001), PLACE), "coarse");
  assert.equal(checkGeoNear({ status: "denied" }, PLACE), "missing");
  assert.equal(checkGeoNear(at(0, 10), {}), "missing");
});

test("geoDistance: 位置情報か物件の位置が無ければ undefined", () => {
  assert.equal(geoDistance({ status: "ok", lat: PLACE.lat, lng: PLACE.lng, accuracy: 5 }, PLACE), 0);
  assert.equal(geoDistance({ status: "unavailable" }, PLACE), undefined);
  assert.equal(geoDistance({ status: "ok", lat: 1, lng: 1 }, {}), undefined);
});

test("parseCheckinInput: 予約番号ありの正常系", () => {
  const { input, error } = parseCheckinInput(payload());
  assert.equal(error, undefined);
  assert.equal(input!.bookingRef, "94204472");
  assert.equal(input!.guests.length, 1);
  assert.equal(input!.guests[0].selfieFileId, ID);
  assert.equal(input!.geo.status, "denied");
});

test("parseCheckinInput: 室内 QR・位置情報のみは予約の入力なしで通る（サーバーが名簿から探す）", () => {
  for (const via of ["qr", "geo", undefined]) {
    const { input, error } = parseCheckinInput(payload({ via, bookingRef: "" }));
    assert.equal(error, undefined, String(via));
    assert.equal(input!.bookingRef, "");
    assert.equal(input!.lastName, "");
    assert.equal(input!.arrivalDate, "");
  }
});

test("parseCheckinInput: 予約ごとのリンクは従来どおり予約番号が要る", () => {
  assert.equal(parseCheckinInput(payload({ via: "link", bookingRef: "" })).error, "booking");
  assert.equal(parseCheckinInput(payload({ via: "link", bookingRef: "94204472" })).input!.bookingRef, "94204472");
});

test("parseCheckinInput: 旧画面から届いた予約番号・姓＋到着日はそのまま受ける（形式は確かめる）", () => {
  assert.equal(parseCheckinInput(payload({ via: "qr", bookingRef: "94204472" })).input!.bookingRef, "94204472");
  const old = parseCheckinInput(payload({ via: "geo", bookingRef: "", lastName: "Kim", arrivalDate: "2026-10-12" })).input!;
  assert.equal(old.lastName, "Kim");
  assert.equal(old.arrivalDate, "2026-10-12");
  assert.equal(parseCheckinInput(payload({ bookingRef: "", lastName: "Kim", arrivalDate: "12/10/2026" })).error, "arrival");
  assert.equal(parseCheckinInput(payload({ via: "qr", bookingRef: "AB-12" })).error, "booking");
});

test("parseCheckinInput: 予約番号は英数字 20 文字まで（Airbnb 確認コードは大文字に揃える）", () => {
  assert.equal(parseCheckinInput(payload({ bookingRef: "AB-12" })).error, "booking");
  assert.equal(parseCheckinInput(payload({ bookingRef: "hmabc12345" })).input!.bookingRef, "HMABC12345");
  assert.equal(parseCheckinInput(payload({ bookingRef: "A".repeat(21) })).error, "booking");
  assert.equal(bookingCell("94204472"), "b:94204472");
  assert.equal(bookingCell("HMABC12345"), "HMABC12345");
  assert.equal(bookingCell(""), "");
  assert.equal(parseCheckinInput(payload({ propertyId: "" })).error, "invalid qr");
  assert.equal(parseCheckinInput(null).error, "invalid payload");
});

test("parseCheckinInput: 宿泊者は 1〜上限（名簿と同じ）・全員分の自撮りが要る", () => {
  assert.equal(parseCheckinInput(payload({ guests: [] })).error, "guests");
  assert.equal(parseCheckinInput(payload({ guests: Array(16).fill(guest()) })).input!.guests.length, 16);
  assert.equal(parseCheckinInput(payload({ guests: Array(MAX_CHECKIN_GUESTS).fill(guest()) })).input!.guests.length, MAX_CHECKIN_GUESTS);
  assert.equal(parseCheckinInput(payload({ guests: Array(MAX_CHECKIN_GUESTS + 1).fill(guest()) })).error, "guests");
  assert.equal(parseCheckinInput(payload({ guests: [guest(), guest({ selfieFileId: "" })] })).error, "selfie");
  assert.equal(parseCheckinInput(payload({ guests: [guest(), guest({ name: "" })] })).error, "name");
  assert.equal(parseCheckinInput(payload({ guests: [guest(), guest()] })).input!.guests.length, 2);
});

test("parseCheckinGuest: 国内住所が無ければ旅券ページ必須・Drive ID 形式以外は拒否・撮影方法は camera 既定", () => {
  assert.equal(parseCheckinGuest(guest({ jaResident: false })).error, "passport");
  assert.equal(parseCheckinGuest(guest({ jaResident: false, passportFileId: ID2 })).guest!.passportFileId, ID2);
  assert.equal(parseCheckinGuest(guest({ jaResident: "yes" })).error, "residence");
  assert.equal(parseCheckinGuest(guest({ selfieFileId: "../etc" })).error, "selfie");
  assert.equal(parseCheckinGuest(guest({ passportFileId: "bad" })).error, "passport");
  assert.equal(parseCheckinGuest(guest({ method: "gallery" })).guest!.method, "camera");
  assert.equal(parseCheckinGuest(guest({ method: "file" })).guest!.method, "file");
});

test("parseGeo: ok は緯度経度が要る・範囲外は取得不可・不明な状態は未取得", () => {
  assert.deepEqual(parseGeo({ status: "ok", lat: 35.68, lng: 139.69, accuracy: 12.7 }), { status: "ok", lat: 35.68, lng: 139.69, accuracy: 13 });
  assert.deepEqual(parseGeo({ status: "ok", lat: 95, lng: 139 }), { status: "unavailable" });
  assert.deepEqual(parseGeo({ status: "ok" }), { status: "unavailable" });
  assert.deepEqual(parseGeo({ status: "denied", lat: 1, lng: 2 }), { status: "denied" });
  assert.deepEqual(parseGeo({ status: "weird" }), { status: "skipped" });
  assert.deepEqual(parseGeo(undefined), { status: "skipped" });
});

test("listCheckinPhotos / photoNote / checkinPhotoBaseName: 宿泊者順に自撮り→旅券の並び", () => {
  const { input } = parseCheckinInput(payload({ guests: [guest(), guest({ name: "Lee", jaResident: false, passportFileId: ID2, method: "file" })] }));
  const photos = listCheckinPhotos(input!);
  assert.deepEqual(photos.map((p) => [p.guestIndex, p.kind]), [[0, "selfie"], [1, "selfie"], [1, "passport"]]);
  assert.equal(photoNote(input!, photos[0]), "宿泊者1/2 顔+身分証・画面内カメラ・国内住所あり");
  assert.equal(photoNote(input!, photos[2]), "宿泊者2/2 旅券ページ・ファイル選択・国内住所なし");
  assert.equal(checkinPhotoBaseName("351180", "C1", photos[2]), "本人確認_351180_C1_2_旅券");
  assert.equal(checkinPhotoBaseName("351180", "C1", photos[0]), "本人確認_351180_C1_1_顔身分証");
});

test("buildCheckinRows: 1 枚 1 行・列順は見出しどおり・氏名は宿泊者ごと・予約番号は b: 付き", () => {
  const { input } = parseCheckinInput(payload({
    guests: [guest(), guest({ name: "Lee Jiwoo", jaResident: false, passportFileId: ID2 })],
    geo: { status: "ok", lat: 35.68, lng: 139.69, accuracy: 10 },
  }));
  const rows = buildCheckinRows(input!, { id: "351180", name: "FIKA渋谷本町 101", lat: 35.681, lng: 139.69 }, "C20261012-AB12", ["https://drive/1", "https://drive/2", "https://drive/3"], "2026/10/12 16:05", "qr");
  assert.equal(rows.length, 3);
  assert.equal(rows[0].length, CHECKIN_SHEET_HEADER.length);
  assert.deepEqual(rows[0], ["2026/10/12 16:05", "351180", "FIKA渋谷本町 101", "b:94204472", "Kim Minsu", "", "1/3", "取得", "35.68,139.69", "10", "https://drive/1", "", "", "宿泊者1/2 顔+身分証・画面内カメラ・国内住所あり", "C20261012-AB12", "室内QR", "111"]);
  assert.equal(rows[1][4], "Lee Jiwoo");
  assert.equal(rows[2][6], "3/3");
  assert.equal(rows[2][10], "https://drive/3");
  assert.equal(rows[2][13], "宿泊者2/2 旅券ページ・画面内カメラ・国内住所なし");
});

test("buildCheckinRows: 位置情報を拒否したら「拒否」で座標は空・氏名の先頭の = は数式として解釈させない", () => {
  const { input } = parseCheckinInput(payload({ bookingRef: "", lastName: "Kim", arrivalDate: "2026-10-12", guests: [guest({ name: "=HYPERLINK(1)" })] }));
  const [row] = buildCheckinRows(input!, { id: "351180", name: "x" }, "C1", ["l"], "t", "link");
  assert.equal(row[3], "");
  assert.equal(row[4], "'=HYPERLINK(1)");
  assert.equal(row[5], "2026-10-12");
  assert.equal(row[7], "拒否");
  assert.equal(row[8], "");
  assert.equal(row[9], "");
  assert.equal(row[13], "宿泊者1/1 顔+身分証・画面内カメラ・国内住所あり・予約の姓=Kim");
  assert.equal(row[15], "予約リンク");
  assert.equal(row[16], "");
});

test("makeCheckinReceiptId: 形式", () => {
  assert.match(makeCheckinReceiptId(new Date("2026-10-12T20:00:00Z")), /^C20261013-[A-Z0-9]{4}$/);
});

test("checkinCookieMaxAge: 室内の入口は 400 日（開いたままのタブレットで切れない）・予約ごとのリンクは 24 時間", () => {
  assert.equal(checkinCookieMaxAge("qr"), 400 * 24 * 60 * 60);
  assert.equal(checkinCookieMaxAge("link"), 24 * 60 * 60);
});

test("entryLabel: P 列の入口は 室内QR / 予約リンク / 位置情報", () => {
  assert.equal(entryLabel("qr"), "室内QR");
  assert.equal(entryLabel("link"), "予約リンク");
  assert.equal(entryLabel("geo"), "位置情報");
  const { input } = parseCheckinInput(payload({ geo: { status: "ok", lat: PLACE.lat, lng: PLACE.lng, accuracy: 20 } }));
  const [row] = buildCheckinRows(input!, { id: "351180", name: "x", ...PLACE }, "C1", ["l"], "t", "geo");
  assert.equal(row[15], "位置情報");
  assert.equal(row[16], "0");
  assert.equal(row[11], ""); // 判定は人が入れる
  assert.ok(row[13].endsWith(`・${GEO_ENTRY_NOTE}`), row[13]);
  assert.equal(GEO_ENTRY_NOTE, "入口の印なし（位置情報のみ）・要確認");
  const [qrRow] = buildCheckinRows(input!, { id: "351180", name: "x", ...PLACE }, "C1", ["l"], "t", "qr");
  assert.ok(!qrRow[13].includes(GEO_ENTRY_NOTE));
});

test("decideCheckinEntry: Cookie 無しは位置が取れない・粗い・遠い・物件の位置が無いとき必ず拒否（QR の「位置は任意」が漏れない）", () => {
  const ok = (accuracy: number | undefined, dLat = 0) => ({ status: "ok" as const, lat: PLACE.lat + dLat, lng: PLACE.lng, accuracy });
  const geos = [
    { status: "denied" as const }, { status: "unavailable" as const }, { status: "skipped" as const },
    ok(undefined), ok(501), ok(10, 0.0046), ok(10, 1),
  ];
  for (const claimedVia of ["qr", "geo", "link", undefined, "x"]) {
    for (const geo of geos) {
      for (const property of [PLACE, {}, { lat: PLACE.lat }, undefined]) {
        const d = decideCheckinEntry({ access: null, claimedVia, bookingRef: "1", property, geo });
        assert.equal(d.ok, false, JSON.stringify({ claimedVia, geo, property }));
      }
    }
    // 位置が取れて近くても、物件の位置が無ければ受けない
    for (const property of [{}, { lat: PLACE.lat }, { lng: PLACE.lng }, undefined]) {
      assert.equal(decideCheckinEntry({ access: null, claimedVia, bookingRef: "1", property, geo: ok(10) }).ok, false);
    }
  }
  // Cookie 無しで受かるのは「近い・誤差 500m 以内・物件の位置あり」の位置情報入口だけ
  const d = decideCheckinEntry({ access: null, claimedVia: "qr", bookingRef: "1", property: PLACE, geo: ok(500, 0.004) });
  assert.deepEqual(d, { ok: true, access: { via: "geo" } });
});

test("readCheckinAccess: Cookie から位置情報の入口は作られない", () => {
  assert.equal(readCheckinAccess("351180:geo", "351180", SECRETS), null);
  assert.equal(readCheckinAccess("geo", "351180", SECRETS), null);
});

test("decideCheckinEntry: Cookie 無し＋近い→位置情報で受ける／遠い・誤差大・位置なし→422／物件に位置なし・無効物件→403", () => {
  const near = { status: "ok" as const, lat: PLACE.lat + 0.001, lng: PLACE.lng, accuracy: 30 };
  const far = { status: "ok" as const, lat: PLACE.lat + 0.01, lng: PLACE.lng, accuracy: 30 };
  const base = { access: null, bookingRef: "94204472", property: PLACE };
  // 室内 QR の画面を開いたまま Cookie が切れた端末（via=qr）も、位置情報のみの画面（via=geo）も同じ判定
  for (const claimedVia of ["qr", "geo", undefined]) {
    assert.deepEqual(decideCheckinEntry({ ...base, claimedVia, geo: near }), { ok: true, access: { via: "geo" } });
    assert.deepEqual(decideCheckinEntry({ ...base, claimedVia, geo: far }), { ok: false, status: 422, reason: "geoFar", geo: "far" });
  }
  assert.deepEqual(decideCheckinEntry({ ...base, claimedVia: "geo", geo: { status: "denied" } }), { ok: false, status: 422, reason: "geoEntryMissing", geo: "missing" });
  assert.deepEqual(decideCheckinEntry({ ...base, claimedVia: "geo", geo: { ...near, accuracy: 900 } }), { ok: false, status: 422, reason: "geoCoarse", geo: "coarse" });
  assert.deepEqual(decideCheckinEntry({ ...base, claimedVia: "geo", property: {}, geo: near }), { ok: false, status: 403, reason: "qr" });
  assert.deepEqual(decideCheckinEntry({ ...base, claimedVia: "geo", property: undefined, geo: near }), { ok: false, status: 403, reason: "qr" });
});

test("decideCheckinEntry: 予約リンクの画面で Cookie 無しは近くても拒否（別の予約に写真を付けない）", () => {
  const near = { status: "ok" as const, lat: PLACE.lat, lng: PLACE.lng, accuracy: 10 };
  assert.deepEqual(decideCheckinEntry({ access: null, claimedVia: "link", bookingRef: "94204472", property: PLACE, geo: near }), { ok: false, status: 403, reason: "qr" });
});

test("decideCheckinEntry: Cookie ありは従来どおり（QR は位置任意・リンクは位置必須・入口や予約が違えば 409）", () => {
  const near = { status: "ok" as const, lat: PLACE.lat, lng: PLACE.lng, accuracy: 10 };
  const qr = { via: "qr" as const };
  const link = { via: "link" as const, bookingId: "94204472" };
  assert.deepEqual(decideCheckinEntry({ access: qr, claimedVia: "qr", bookingRef: "1", property: {}, geo: { status: "denied" } }), { ok: true, access: qr });
  assert.deepEqual(decideCheckinEntry({ access: qr, claimedVia: "geo", bookingRef: "1", property: {}, geo: { status: "denied" } }), { ok: true, access: qr });
  assert.deepEqual(decideCheckinEntry({ access: qr, claimedVia: "link", bookingRef: "1", property: PLACE, geo: near }), { ok: false, status: 409, reason: "stale" });
  assert.deepEqual(decideCheckinEntry({ access: qr, claimedVia: "qr", bookingRef: "1", property: undefined, geo: near }), { ok: false, status: 403, reason: "qr" });
  assert.deepEqual(decideCheckinEntry({ access: link, claimedVia: "link", bookingRef: "94204472", property: PLACE, geo: near }), { ok: true, access: link });
  assert.deepEqual(decideCheckinEntry({ access: link, claimedVia: "link", bookingRef: "94204473", property: PLACE, geo: near }), { ok: false, status: 409, reason: "stale" });
  assert.deepEqual(decideCheckinEntry({ access: link, claimedVia: "qr", bookingRef: "94204472", property: PLACE, geo: near }), { ok: false, status: 409, reason: "stale" });
  assert.deepEqual(decideCheckinEntry({ access: link, claimedVia: "geo", bookingRef: "94204472", property: PLACE, geo: near }), { ok: false, status: 409, reason: "stale" });
  assert.deepEqual(decideCheckinEntry({ access: link, claimedVia: "link", bookingRef: "94204472", property: PLACE, geo: { status: "denied" } }), { ok: false, status: 422, reason: "geoMissing", geo: "missing" });
  assert.deepEqual(decideCheckinEntry({ access: link, claimedVia: "link", bookingRef: "94204472", property: {}, geo: near }), { ok: false, status: 403, reason: "qr" });
});

test("buildCheckinRows: 予約の自動特定の結果を備考の末尾に足す（位置情報のみの印の後）", () => {
  const { input } = parseCheckinInput(payload({ geo: { status: "ok", lat: PLACE.lat, lng: PLACE.lng, accuracy: 20 } }));
  const [geoRow] = buildCheckinRows(input!, { id: "351180", name: "x", ...PLACE }, "C1", ["l"], "t", "geo", BOOKING_AUTO_NONE_NOTE);
  assert.equal(geoRow[13], `宿泊者1/1 顔+身分証・画面内カメラ・国内住所あり・${GEO_ENTRY_NOTE}・${BOOKING_AUTO_NONE_NOTE}`);
  const [qrRow] = buildCheckinRows(input!, { id: "351180", name: "x", ...PLACE }, "C1", ["l"], "t", "qr", BOOKING_AUTO_FOUND_NOTE);
  assert.equal(qrRow[13], `宿泊者1/1 顔+身分証・画面内カメラ・国内住所あり・${BOOKING_AUTO_FOUND_NOTE}`);
  assert.equal(qrRow[3], "b:94204472");
});
