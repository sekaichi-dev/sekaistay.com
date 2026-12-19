// 自治体の条例・細則で宿泊者名簿の記載事項が増える物件（画面とサーバーの両方がここだけを見る）。
// 対象物件だけ: 生年月日（宿泊者ごと）・到着/出発時刻を必須、国内に住所が無い宿泊者は前泊地・行先地も必須、
// 室名はゲストに聞かずサーバーが名簿の「室名」列へ書く。対象外の物件の画面・必須項目・行は変えない。
// 900000034 = T.K.ハイツ 北区 401（東京都北区・旅館業・2026-12-19 テンイチ承認）。
// 付け替え手順: Beds24 の本物の ID が決まったら、下のキー "900000034" をその ID に書き換えて反映する（他に直す所は無い）。
import { isValidBirthDate } from "./guest-register-precheckin.ts";

const ORDINANCE_PROPERTIES: ReadonlyMap<string, { roomName: string }> = new Map([
  ["900000034", { roomName: "401" }],
]);

export function isOrdinanceProperty(propertyId: string | null | undefined): boolean {
  return !!propertyId && ORDINANCE_PROPERTIES.has(propertyId);
}

/** 名簿の「室名」列に書く値。対象外の物件は ""（従来どおり空欄） */
export function ordinanceRoomName(propertyId: string): string {
  return ORDINANCE_PROPERTIES.get(propertyId)?.roomName ?? "";
}

export type OrdinanceField = "checkinTime" | "checkoutTime" | "birthDate" | "prevStay" | "nextDest";

interface OrdinanceInput {
  checkinTime: string;
  checkoutTime: string;
  guests: { jaResident: boolean | null; birthDate?: string; prevStay: string; nextDest: string }[];
}

/** 対象物件で足りない最初の項目（guest は 0 始まり・予約ごとの項目では省略）。全部そろっていれば null */
export function missingOrdinanceField(input: OrdinanceInput, today: Date = new Date()): { field: OrdinanceField; guest?: number } | null {
  if (!input.checkinTime) return { field: "checkinTime" };
  if (!input.checkoutTime) return { field: "checkoutTime" };
  for (let guest = 0; guest < input.guests.length; guest++) {
    const g = input.guests[guest];
    if (!isValidBirthDate(g.birthDate || "", today)) return { field: "birthDate", guest };
    if (g.jaResident === false) {
      if (!g.prevStay.trim()) return { field: "prevStay", guest };
      if (!g.nextDest.trim()) return { field: "nextDest", guest };
    }
  }
  return null;
}

const MESSAGES: Record<OrdinanceField, string> = {
  checkinTime: "チェックイン予定時刻を入力してください / Planned check-in time is required",
  checkoutTime: "チェックアウト予定時刻を入力してください / Planned check-out time is required",
  birthDate: "生年月日を入力してください / Date of birth is required",
  prevStay: "前泊地を入力してください / Previous place of stay is required",
  nextDest: "行先地を入力してください / Next destination is required",
};

/** サーバー側の必須チェック（対象物件のときだけ呼ぶ）。不足があれば日英併記のエラー文字列 */
export function validateOrdinance(input: OrdinanceInput, today: Date = new Date()): string | null {
  const m = missingOrdinanceField(input, today);
  if (!m) return null;
  return m.guest === undefined ? MESSAGES[m.field] : `宿泊者${m.guest + 1} / Guest ${m.guest + 1}: ${MESSAGES[m.field]}`;
}
