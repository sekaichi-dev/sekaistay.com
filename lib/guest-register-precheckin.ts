// 物件ごとの「追加の事前ヒアリング」（オーナー様が出迎えのために到着前に求める項目）。
// 対象物件だけ: 宿泊者ごとに生年月日・性別・職業を必須、予約ごとにチェックイン予定時刻・駐車場の利用（ありなら車種）・宿泊目的を必須にする。
// 名簿シートには既存列の右（Y〜AC）に足す。対象外の物件の画面・送信内容・行（A〜X）は変えない。
// 372003 = ヴィラ・ラメール逗子葉山（川崎様・旅館業・Beds24 物件 ID。2026-12-03 松本様依頼）。
export const EXTRA_PRECHECKIN_PROPERTY_IDS: ReadonlySet<string> = new Set(["372003"]);

export function isExtraPrecheckinProperty(propertyId: string | null | undefined): boolean {
  return !!propertyId && EXTRA_PRECHECKIN_PROPERTY_IDS.has(propertyId);
}

export const PARKING_VALUES = ["あり", "なし"] as const;
export type Parking = "" | (typeof PARKING_VALUES)[number];

export const PURPOSE_VALUES = ["観光・レジャー", "ビジネス", "帰省・知人訪問", "その他"] as const;
export type Purpose = "" | (typeof PURPOSE_VALUES)[number];

export const GENDER_VALUES = ["男", "女", "その他"] as const;

/** 予約ごと（代表者のところで 1 回）の追加項目 */
export interface PrecheckinInput {
  parking: Parking;
  carModel: string;
  purpose: Purpose;
  purposeOther: string;
}

export const blankPrecheckin = (): PrecheckinInput => ({ parking: "", carModel: "", purpose: "", purposeOther: "" });

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function trimTo(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

/** 生年月日（yyyy-mm-dd）。実在する日付で 1900 年以降・今日以前のときだけ true */
export function isValidBirthDate(value: string, today: Date = new Date()): boolean {
  if (!DATE_RE.test(value)) return false;
  const t = Date.parse(value + "T00:00:00Z");
  if (!Number.isFinite(t)) return false;
  if (new Date(t).toISOString().slice(0, 10) !== value) return false; // 2026-02-30 などを弾く
  return value >= "1900-01-01" && t <= today.getTime();
}

export function parsePrecheckin(raw: unknown): PrecheckinInput {
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const parking = (PARKING_VALUES as readonly string[]).includes(r.parking as string) ? (r.parking as Parking) : "";
  const purpose = (PURPOSE_VALUES as readonly string[]).includes(r.purpose as string) ? (r.purpose as Purpose) : "";
  return {
    parking,
    carModel: parking === "あり" ? trimTo(r.carModel, 100) : "",
    purpose,
    purposeOther: purpose === "その他" ? trimTo(r.purposeOther, 100) : "",
  };
}

export function parseBirthDate(raw: unknown): string {
  return trimTo(raw, 10);
}

type PrecheckinGuest = { birthDate?: string; gender: string; occupation: string };

/** サーバー側の必須チェック（対象物件のときだけ呼ぶ）。不足があれば日英併記のエラー文字列 */
export function validatePrecheckin(
  input: { checkinTime: string; guests: PrecheckinGuest[]; precheckin?: PrecheckinInput },
  today: Date = new Date(),
): string | null {
  if (!input.checkinTime) return "チェックイン予定時刻を入力してください / Planned check-in time is required";
  for (let i = 0; i < input.guests.length; i++) {
    const g = input.guests[i];
    const who = `宿泊者${i + 1} / Guest ${i + 1}`;
    if (!isValidBirthDate(g.birthDate || "", today)) return `${who}: 生年月日を入力してください / Date of birth is required`;
    if (!(GENDER_VALUES as readonly string[]).includes(g.gender)) return `${who}: 性別を選択してください / Gender is required`;
    if (!g.occupation) return `${who}: 職業を入力してください / Occupation is required`;
  }
  const p = input.precheckin;
  if (!p || !p.parking) return "駐車場のご利用を選択してください / Please tell us whether you will use the parking";
  if (p.parking === "あり" && !p.carModel) return "車種を入力してください / Car model is required";
  if (!p.purpose) return "宿泊目的を選択してください / Purpose of stay is required";
  if (p.purpose === "その他" && !p.purposeOther) return "宿泊目的（その他）の内容を入力してください / Please describe the purpose of your stay";
  return null;
}

/** シートの見出し（Y〜AC）。行の追加列と同じ順 */
export const PRECHECKIN_HEADERS = ["生年月日", "職業", "駐車場の利用", "車種", "宿泊目的"] as const;

/** 対象物件の行の右に足すセル（Y〜AC）。escape はシート書き込み側の escapeCell を渡す */
export function precheckinCells(
  g: PrecheckinGuest,
  p: PrecheckinInput | undefined,
  escape: (s: string) => string,
): string[] {
  const purpose = p?.purpose === "その他" ? `その他: ${p.purposeOther}` : p?.purpose || "";
  return [
    (g.birthDate || "").replaceAll("-", "/"),
    escape(g.occupation),
    p?.parking || "",
    p?.parking === "あり" ? escape(p.carModel) : "",
    escape(purpose),
  ];
}
