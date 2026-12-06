// 本人確認の画面を開いたままの室内タブレットが、ゲストの操作なしで正常な状態へ戻るための判定（画面側で使う・2026-12-06）。

/** 送信完了の画面を閉じて空のフォームへ戻すまでの秒数（室内 QR・位置情報のみ。予約リンクはゲスト自身のスマホなので戻さない） */
export const CHECKIN_KIOSK_BACK_SEC = 90;
/** 無効画面を表示中に取り直す間隔 */
export const CHECKIN_INVALID_RETRY_MS = 60_000;
/** 画面の再表示で取り直すとき、前回の読み込みからこれより短ければ取り直さない（読み込み直後の再表示で回り続けない） */
export const CHECKIN_INVALID_MIN_GAP_MS = 10_000;

export function shouldAutoBack(via: "qr" | "link" | "geo"): boolean {
  return via !== "link";
}

/** 1 秒ごとの減算。0 以下になったら戻す */
export function kioskBackTick(remaining: number): { remaining: number; reset: boolean } {
  const next = Math.max(0, Math.floor(remaining) - 1);
  return { remaining: next, reset: next <= 0 };
}

export function shouldRetryInvalid(now: number, loadedAt: number): boolean {
  return now - loadedAt >= CHECKIN_INVALID_MIN_GAP_MS;
}

/** 送信が入口の都合（Cookie 切れ等）で断られたとき、位置情報を高精度で取り直して「位置情報のみ」の入口で 1 回だけ送り直すか。
 *  予約リンクは対象外（別の予約へ写真を付けない）。403＝入口が無効、422 の missing/coarse＝室内 QR の任意・低精度の位置では足りない。 */
export function shouldRetryWithGeo(args: { via: "qr" | "link" | "geo"; retried: boolean; status: number; geo?: unknown }): boolean {
  if (args.via === "link" || args.retried) return false;
  if (args.status === 403) return true;
  return args.via === "qr" && args.status === 422 && (args.geo === "missing" || args.geo === "coarse");
}
