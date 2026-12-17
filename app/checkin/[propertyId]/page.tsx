import type { Metadata } from "next";
import { cookies } from "next/headers";
import CheckinVerifyForm from "@/components/checkin/CheckinVerifyForm";
import CheckinTablet from "@/components/checkin/CheckinTablet";
import { fetchProperties } from "@/lib/guest-register";
import { CHECKIN_COOKIE, checkinSecretsFromEnv, readCheckinAccess } from "@/lib/checkin-verify";
import { isRosterConfirmProperty } from "@/lib/checkin-roster-confirm";

// 撮影ページ。鍵は URL でなく /c/<物件ID> が置いた httpOnly Cookie から読む（室内 QR・予約ごとのリンク）。
// Cookie が無い・合わないときは、物件の位置（物件マスタ G・H 列）があれば「位置情報のみ」の入口としてフォームを出す
// （Cookie が切れた室内タブレットが再読み込みで戻れるように・2026-12-06）。物件が無い・位置が無い・秘密が未設定なら出さない（fail-closed）。
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "チェックイン時の本人確認 | ID Check — SEKAI STAY",
  description: "SEKAI STAY 管理施設のチェックイン時の本人確認。お部屋のQRコードまたはご案内したリンクから、顔と身分証を一緒に写した写真をお送りください。",
  robots: { index: false, follow: false },
};

export default async function CheckinPage({ params }: { params: { propertyId: string } }) {
  const propertyId = (params.propertyId || "").trim();
  const secrets = checkinSecretsFromEnv();
  const access = readCheckinAccess(cookies().get(CHECKIN_COOKIE)?.value, propertyId, secrets);

  let property: { id: string; name: string; nameEn: string; lat?: number; lng?: number } | undefined;
  if (propertyId && (secrets.room || secrets.link)) {
    try {
      property = (await fetchProperties()).find((p) => p.id === propertyId && p.active);
    } catch (e) {
      console.error("[checkin] properties fetch failed:", e);
    }
  }

  const hasPlace = property?.lat !== undefined && property?.lng !== undefined;
  if (!property || ((!access || access.via === "link") && !hasPlace)) return <CheckinVerifyForm invalid />;
  // 室内の印（Cookie）が有効な端末だけ「登録の確認と撮影だけ」の画面にする。予約リンク・位置情報のみの入口では登録者の一覧を出さない
  if (access?.via === "qr" && isRosterConfirmProperty(property.id)) {
    return <CheckinTablet propertyId={property.id} propertyName={property.name} propertyNameEn={property.nameEn} />;
  }
  return (
    <CheckinVerifyForm
      propertyId={property.id}
      propertyName={property.name}
      propertyNameEn={property.nameEn}
      bookingId={access?.via === "link" ? access.bookingId : undefined}
      geoRequired={!access}
    />
  );
}
