import { test } from "node:test";
import assert from "node:assert/strict";

const {
  CHECKIN_KIOSK_BACK_SEC, CHECKIN_INVALID_MIN_GAP_MS, CHECKIN_INVALID_RETRY_MS, kioskBackTick, shouldAutoBack, shouldRetryInvalid, shouldRetryWithGeo,
} = await import("./checkin-kiosk.ts");

test("kioskBackTick: 90 秒から 1 秒ずつ減り、0 で戻す（負にならない）", () => {
  assert.equal(CHECKIN_KIOSK_BACK_SEC, 90);
  let r = CHECKIN_KIOSK_BACK_SEC;
  let n = 0;
  for (;;) { const t = kioskBackTick(r); n++; r = t.remaining; if (t.reset) break; }
  assert.equal(n, 90);
  assert.deepEqual(kioskBackTick(1), { remaining: 0, reset: true });
  assert.deepEqual(kioskBackTick(0), { remaining: 0, reset: true });
  assert.deepEqual(kioskBackTick(-5), { remaining: 0, reset: true });
});

test("shouldAutoBack: 室内 QR・位置情報のみは戻す・予約リンク（ゲストのスマホ）は戻さない", () => {
  assert.equal(shouldAutoBack("qr"), true);
  assert.equal(shouldAutoBack("geo"), true);
  assert.equal(shouldAutoBack("link"), false);
});

test("shouldRetryInvalid: 読み込みから 10 秒未満は取り直さない（回り続けない）・定期は 60 秒", () => {
  assert.equal(CHECKIN_INVALID_RETRY_MS, 60_000);
  assert.equal(shouldRetryInvalid(1000 + CHECKIN_INVALID_MIN_GAP_MS - 1, 1000), false);
  assert.equal(shouldRetryInvalid(1000 + CHECKIN_INVALID_MIN_GAP_MS, 1000), true);
});

test("shouldRetryWithGeo: 403 か QR の低精度 missing/coarse のとき 1 回だけ・予約リンクは送り直さない", () => {
  assert.equal(shouldRetryWithGeo({ via: "qr", retried: false, status: 403 }), true);
  assert.equal(shouldRetryWithGeo({ via: "geo", retried: false, status: 403 }), true);
  assert.equal(shouldRetryWithGeo({ via: "qr", retried: true, status: 403 }), false);
  assert.equal(shouldRetryWithGeo({ via: "link", retried: false, status: 403 }), false);
  assert.equal(shouldRetryWithGeo({ via: "qr", retried: false, status: 422, geo: "missing" }), true);
  assert.equal(shouldRetryWithGeo({ via: "qr", retried: false, status: 422, geo: "coarse" }), true);
  assert.equal(shouldRetryWithGeo({ via: "qr", retried: false, status: 422, geo: "far" }), false);
  assert.equal(shouldRetryWithGeo({ via: "geo", retried: false, status: 422, geo: "missing" }), false);
  assert.equal(shouldRetryWithGeo({ via: "qr", retried: false, status: 409 }), false);
  assert.equal(shouldRetryWithGeo({ via: "qr", retried: false, status: 500 }), false);
});
