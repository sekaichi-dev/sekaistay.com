import { test } from "node:test";
import assert from "node:assert/strict";

const { MAX_GUESTS, PHOTO_REQUESTS_PER_HOUR, mapLimit } = await import("./guest-register-limits.ts");

test("limits: 上限の人数ぶんの写真（名簿＋本人確認で 1 人 2 枚ずつ）が 1 時間の要求上限に収まる", () => {
  assert.ok(PHOTO_REQUESTS_PER_HOUR >= MAX_GUESTS * 2 * 2);
});

test("mapLimit: 同時実行数を守り、入力の順で返す", async () => {
  let running = 0;
  let peak = 0;
  const out = await mapLimit(Array.from({ length: 40 }, (_, i) => i), 8, async (n) => {
    running++;
    peak = Math.max(peak, running);
    await new Promise((r) => setTimeout(r, (n * 7) % 5));
    running--;
    return n * 2;
  });
  assert.equal(peak, 8);
  assert.deepEqual(out, Array.from({ length: 40 }, (_, i) => i * 2));
  assert.deepEqual(await mapLimit([], 8, async () => 1), []);
});

test("mapLimit: 1 件失敗したら失敗で終わる", async () => {
  await assert.rejects(mapLimit([1, 2, 3], 2, async (n) => { if (n === 2) throw new Error("x"); return n; }), /x/);
});
