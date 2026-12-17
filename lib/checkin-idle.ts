// 室内タブレットの本人確認（components/checkin/CheckinTablet.tsx）の無操作の待ち時間。画面側で使うので node の部品を読むファイルと分ける。
export type ConfirmScreen = "list" | "person" | "form";
/** 操作が無いとき最初の画面へ戻すまでの時間。カメラを開いている間は撮影の準備で触らないので長めに取る */
export function confirmIdleLimitMs(screen: ConfirmScreen, cameraOpen: boolean): number {
  if (cameraOpen || screen === "form") return 5 * 60_000;
  return screen === "list" ? 60_000 : 3 * 60_000;
}
