// 宿泊者名簿・本人確認で 1 回に送れる人数の上限（サーバー検証・画面・後片付けの安全確認がすべてこれを使う）。
// 画面からも読むので、Google の認証やシート ID を持つ lib/guest-register.ts とは分けて置く。
// 当社物件の最大定員（Beds24 maxPeople の最大 16 名・2026-12-08 実測）を余裕をもって覆う値。
export const MAX_GUESTS = 20;

/** 写真の置き場を作る要求（/photo-session・/photo）の 1 時間あたりの上限。名簿と本人確認で
 *  1 人あたり最大 2 枚ずつ（顔＋旅券 or 身分証）を同じ端末から送る＋撮り直しの余裕 */
export const PHOTO_REQUESTS_PER_HOUR = MAX_GUESTS * 2 * 2 + 20;

/** 送信時に Drive の写真を名簿フォルダへ複製する同時実行数（人数が多いと一斉に Drive を叩いて制限に当たるため） */
export const PHOTO_CLAIM_CONCURRENCY = 8;

/** fn を同時に最大 limit 件ずつ実行し、入力と同じ順で結果を返す。1 件でも失敗したらその失敗で終わる */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}
