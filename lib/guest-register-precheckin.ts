// 物件ごとの「追加の事前ヒアリング」（オーナー様が出迎えのために到着前に求める項目）。
// 対象物件だけ: 宿泊者ごとに生年月日・性別を必須（職業は任意）、予約ごとにチェックイン予定時刻・駐車場の利用（ありなら車種）を必須、
// 宿泊目的は任意の複数選択（2026-12-05 川崎様のフィードバック・旅館業なので職業は法定必須でない）。
// 名簿シートには既存列の右（Y〜AC）に足す。対象外の物件の画面・送信内容・行（A〜X）は変えない。
// 372003 = ヴィラ・ラメール逗子葉山（川崎様・旅館業・Beds24 物件 ID。2026-12-03 松本様依頼）。
export const EXTRA_PRECHECKIN_PROPERTY_IDS: ReadonlySet<string> = new Set(["372003"]);

export function isExtraPrecheckinProperty(propertyId: string | null | undefined): boolean {
  return !!propertyId && EXTRA_PRECHECKIN_PROPERTY_IDS.has(propertyId);
}

export const PARKING_VALUES = ["あり", "なし"] as const;
export type Parking = "" | (typeof PARKING_VALUES)[number];

export const PURPOSE_VALUES = [
  "観光・グルメ", "記念日(お誕生日、お祝い事等)", "レジャー(マリンスポーツ等)", "ビジネス(リモートワーク等)", "貸別荘", "その他",
] as const;
export type Purpose = (typeof PURPOSE_VALUES)[number];
/** 宿泊目的を選ばなかったときに AC 列へ書く値（ops の事前チェックイン通知は AC が空だと送らないため空にしない） */
export const PURPOSE_UNANSWERED = "未回答";

export const GENDER_VALUES = ["男", "女", "その他"] as const;

/** 予約ごと（代表者のところで 1 回）の追加項目 */
export interface PrecheckinInput {
  parking: Parking;
  carModel: string;
  purposes: Purpose[];
  purposeOther: string;
}

export const blankPrecheckin = (): PrecheckinInput => ({ parking: "", carModel: "", purposes: [], purposeOther: "" });

/** 案内リンクの ci/co が両方とも実在日で 1〜90 泊なら固定表示に使う日付。片方でも欠ける・不正なら null（入力欄のまま） */
export function lockedStayDates(ci: string | null | undefined, co: string | null | undefined): { checkin: string; checkout: string } | null {
  const real = (v: string) => {
    const t = DATE_RE.test(v) ? Date.parse(v + "T00:00:00Z") : NaN;
    return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === v;
  };
  if (!ci || !co || !real(ci) || !real(co)) return null;
  const nights = Math.round((Date.parse(co) - Date.parse(ci)) / 86_400_000);
  return nights >= 1 && nights <= 90 ? { checkin: ci, checkout: co } : null;
}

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
  const picked = new Set(Array.isArray(r.purposes) ? r.purposes : []);
  const purposes = PURPOSE_VALUES.filter((v) => picked.has(v));
  return {
    parking,
    carModel: parking === "あり" ? trimTo(r.carModel, 100) : "",
    purposes,
    purposeOther: purposes.includes("その他") ? trimTo(r.purposeOther, 100) : "",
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
  }
  const p = input.precheckin;
  if (!p || !p.parking) return "駐車場のご利用を選択してください / Please tell us whether you will use the parking";
  if (p.parking === "あり" && !p.carModel) return "車種を入力してください / Car model is required";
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
  // 複数選択は「、」で連結して既存の AC 列 1 セルに入れる（列構成は変えない）
  const purpose = (p?.purposes || [])
    .map((v) => (v === "その他" && p?.purposeOther ? `その他: ${p.purposeOther}` : v))
    .join("、") || PURPOSE_UNANSWERED;
  return [
    (g.birthDate || "").replaceAll("-", "/"),
    escape(g.occupation),
    p?.parking || "",
    p?.parking === "あり" ? escape(p.carModel) : "",
    escape(purpose),
  ];
}
