// 宿泊者名簿 (/guest-register) — Google Sheets/Drive 連携とレコード組み立て。
// 認証は lib/sheets-backup.ts と同じ env (GOOGLE_CLIENT_ID/SECRET/REFRESH_TOKEN_SEKAICHI) を使用。
// 書き込み先スプシ: 宿泊者名簿_旅館業_民泊（旅館業用/民泊用タブ・1名1行・A〜W列。T=顔写真リンク 2026-07-24追加・
// U=予約番号・V=撮影方法・W=入力端末 2026-11-10 追加・X=身分証(Driveリンク) 2026-11-12 追加・
// Y〜AC=追加の事前ヒアリング（対象物件の行だけ・lib/guest-register-precheckin.ts）2026-12-03 追加。
// ops は A6:U だけを読むので V〜X を足しても列位置は変わらない）
// 集計式は 民泊用!A6:A505 参照のため、追記行が505行を超えたら式レンジの拡張が必要。
// スプシ・旅券写しフォルダとも共有ドライブ「SEKAI STAY」内（2026-07-14 移行）。
// Drive API は supportsAllDrives 必須（外すと共有ドライブ内の親が 404 になる）。

const SHEET_ID = (process.env.GUEST_REGISTER_SHEET_ID || "1Kki7oukd5yM73FH8kJvhzTxJyw4MCmlm8x1r09OhhQw").trim();
const DRIVE_FOLDER_ID = (process.env.GUEST_REGISTER_DRIVE_FOLDER_ID || "1jQeGxUv1wPf8hfMgC2HvhZ7SdvPrKvQ6").trim();
const API_TIMEOUT_MS = 15_000;

import { ALL_NATIONALITY_JA } from "./nationalities.ts";
import { isKioskProperty } from "./guest-register-kiosk.ts";
import { MAX_GUESTS } from "./guest-register-limits.ts";
import {
  isExtraPrecheckinProperty, parseBirthDate, parsePrecheckin, precheckinCells, type PrecheckinInput,
} from "./guest-register-precheckin.ts";
import { isOrdinanceProperty, ordinanceRoomName } from "./guest-register-ordinance.ts";

export const NATIONALITIES: readonly string[] = ALL_NATIONALITY_JA;

export type PropertyType = "民泊" | "旅館業";

export interface Property {
  id: string;
  name: string;
  nameEn: string;
  type: PropertyType;
  licenseNo: string;
  active: boolean;
  /** 物件の位置（物件マスタ G・H 列・Beds24 の物件情報と同じ値）。予約ごとのリンクから来た本人確認の距離判定に使う */
  lat?: number;
  lng?: number;
}

export interface GuestInput {
  name: string;
  jaResident: boolean;
  address: string;
  nationality: string;
  occupation: string;
  contact: string;
  passportNo: string;
  gender: string;
  age: string;
  prevStay: string;
  nextDest: string;
  /** 送信前にブラウザから Drive「受付中」フォルダへ直接置いた写真のファイル ID（"" = 未添付） */
  photoFileId: string;
  facePhotoFileId: string;
  /** 写真の撮り方（画面の申告）。camera = カメラ直接起動の入力 / file = ファイル選択 / "" = 申告なし（旧画面） */
  photoMethod?: CaptureMethod;
  photoAgeSec?: number;
  facePhotoMethod?: CaptureMethod;
  facePhotoAgeSec?: number;
  /** 国内に住所がある宿泊者の身分証の写真（玄関の共有端末モードの施設だけ・それ以外は常に ""） */
  idPhotoFileId?: string;
  idPhotoMethod?: CaptureMethod;
  idPhotoAgeSec?: number;
  /** 生年月日 yyyy-mm-dd（追加の事前ヒアリング・条例の記載事項の対象物件だけ・それ以外は無し） */
  birthDate?: string;
}

export type CaptureMethod = "" | "camera" | "file";
/** 画面をどう開いたか（画面の申告）。fixed-url = ?p= 付きで開いて施設が固定 / list = 一覧から選択 / "" = 申告なし */
export type EntryKind = "" | "fixed-url" | "list";

export interface RegisterInput {
  propertyId: string;
  checkin: string; // yyyy-mm-dd
  checkout: string; // yyyy-mm-dd
  checkinTime: string; // HH:MM or ""（条例上乗せ・わかる場合のみ）
  checkoutTime: string; // HH:MM or ""
  note: string;
  /** 案内リンクの b=（ops が付ける Beds24 予約番号）。名簿と予約の突き合わせ用。手入力の直アクセスでは "" */
  bookingRef: string;
  guests: GuestInput[];
  entry?: EntryKind;
  /** 追加の事前ヒアリング（対象物件だけ・それ以外は undefined） */
  precheckin?: PrecheckinInput;
}

export { MAX_GUESTS };
/** 写真1枚の上限。ブラウザで縮小できない原本（HEIC・巨大 JPEG）もそのまま置けるよう Vercel の 4.5MB とは無関係に取る */
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
/** ブラウザから Google へ直接 PUT できなかったときの迂回路（/api/guest-register/photo）で受ける上限。
 *  Vercel 関数の受信上限 4.5MB の内側に取る。縮小済みの写真（〜450KB）は必ず収まる */
export const MAX_PROXY_UPLOAD_BYTES = 4 * 1024 * 1024;
export const ALLOWED_PHOTO_MIME: ReadonlySet<string> = new Set(["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"]);
/** 送信前の写真の置き場。送信時に claimStagedPhoto が名簿フォルダへ移す。残骸は cleanupStagedPhotos が消す */
const STAGING_FOLDER_NAME = "受付中（未送信）";
const DRIVE_ID_RE = /^[A-Za-z0-9_-]{10,128}$/;
/** 当フォームのセッションで作られた写真の印（Drive の appProperties・当アプリの認証でしか付けられない）。
 *  staged = 受付中フォルダの原本 / claimed = 送信で名簿フォルダへ置いたコピー。掃除は staged だけを消す */
const MARK_KEY = "guestRegister";
const MARK_STAGED = "staged";
const MARK_CLAIMED = "claimed";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const FIELD_MAX: Record<string, number> = {
  name: 100,
  address: 300,
  nationality: 30,
  occupation: 100,
  contact: 200,
  passportNo: 30,
  gender: 10,
  age: 10,
  prevStay: 100,
  nextDest: 100,
  note: 500,
};

// 玄関の共有端末モードの施設では、国内に住所がある宿泊者にも身分証の写真を 1 枚求める（2026-11-12 テンイチ決定・
// 旅館業の ICT 本人確認は「顔及び身分証・旅券」。国内住所なしは旅券の写しで足りるので二重に求めない）
export function needsIdPhoto(guest: Pick<GuestInput, "jaResident">, propertyId: string): boolean {
  return isKioskProperty(propertyId) && guest.jaResident;
}

// 国内住所なしは国籍を問わず旅券必須（2026-07-10 テンイチ指示。外国籍は法令上の義務・日本国籍は運用上の必須）
export function needsPassport(guest: Pick<GuestInput, "jaResident" | "nationality">): boolean {
  return !guest.jaResident;
}

export function calcNights(checkin: string, checkout: string): number {
  const a = Date.parse(checkin + "T00:00:00Z");
  const b = Date.parse(checkout + "T00:00:00Z");
  if (!Number.isFinite(a) || !Number.isFinite(b)) return NaN;
  return Math.round((b - a) / 86_400_000);
}

function trimTo(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

function driveIdOrEmpty(value: unknown): string {
  return typeof value === "string" && DRIVE_ID_RE.test(value) ? value : "";
}

function captureMethodOf(value: unknown): CaptureMethod {
  return value === "camera" || value === "file" ? value : "";
}

function ageSecOf(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 86_400 ? value : -1;
}

// クライアント送信 JSON を検証済み RegisterInput に正規化。不正なら日英併記のエラー文字列を返す。
export function parseRegisterInput(raw: unknown): { input?: RegisterInput; error?: string } {
  if (!raw || typeof raw !== "object") return { error: "リクエストの形式が不正です / Invalid request" };
  const r = raw as Record<string, unknown>;
  const propertyId = trimTo(r.propertyId, 50);
  const checkin = trimTo(r.checkin, 10);
  const checkout = trimTo(r.checkout, 10);
  // 条例上乗せの任意時刻。形式不正は黙って落とす（登録をブロックしない）
  const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
  const checkinTime = TIME_RE.test(trimTo(r.checkinTime, 5)) ? trimTo(r.checkinTime, 5) : "";
  const checkoutTime = TIME_RE.test(trimTo(r.checkoutTime, 5)) ? trimTo(r.checkoutTime, 5) : "";
  const note = trimTo(r.note, FIELD_MAX.note);
  // 数字だけを受ける（ゲストが編集できる URL 由来の値をそのままシートに書かない）
  const bookingRefRaw = trimTo(r.bookingRef, 12);
  const bookingRef = /^\d{5,12}$/.test(bookingRefRaw) ? bookingRefRaw : "";
  if (!propertyId) return { error: "宿泊施設を選択してください / Please select the property" };
  if (!DATE_RE.test(checkin) || !DATE_RE.test(checkout)) {
    return { error: "宿泊日を入力してください / Please enter your stay dates" };
  }
  const nights = calcNights(checkin, checkout);
  if (!Number.isFinite(nights) || nights < 1 || nights > 90) {
    return { error: "宿泊日程が正しくありません / Invalid stay dates" };
  }
  if (!Array.isArray(r.guests) || r.guests.length < 1 || r.guests.length > MAX_GUESTS) {
    return { error: `宿泊者は1〜${MAX_GUESTS}名で入力してください / 1–${MAX_GUESTS} guests per submission` };
  }
  const extra = isExtraPrecheckinProperty(propertyId);
  const guests: GuestInput[] = [];
  for (const g of r.guests as Record<string, unknown>[]) {
    if (!g || typeof g !== "object") return { error: "宿泊者情報が不正です / Invalid guest data" };
    guests.push({
      name: trimTo(g.name, FIELD_MAX.name),
      jaResident: g.jaResident === true,
      address: trimTo(g.address, FIELD_MAX.address),
      nationality: trimTo(g.nationality, FIELD_MAX.nationality),
      occupation: trimTo(g.occupation, FIELD_MAX.occupation),
      contact: trimTo(g.contact, FIELD_MAX.contact),
      passportNo: trimTo(g.passportNo, FIELD_MAX.passportNo),
      gender: trimTo(g.gender, FIELD_MAX.gender),
      age: trimTo(g.age, FIELD_MAX.age),
      prevStay: trimTo(g.prevStay, FIELD_MAX.prevStay),
      nextDest: trimTo(g.nextDest, FIELD_MAX.nextDest),
      photoFileId: driveIdOrEmpty(g.photoFileId),
      facePhotoFileId: driveIdOrEmpty(g.facePhotoFileId),
      photoMethod: captureMethodOf(g.photoMethod),
      photoAgeSec: ageSecOf(g.photoAgeSec),
      facePhotoMethod: captureMethodOf(g.facePhotoMethod),
      facePhotoAgeSec: ageSecOf(g.facePhotoAgeSec),
      // 身分証は共有端末モードの施設×国内住所ありのときだけ受け取る（他の施設の名簿の挙動は変えない）
      ...(isKioskProperty(propertyId) && g.jaResident === true
        ? { idPhotoFileId: driveIdOrEmpty(g.idPhotoFileId), idPhotoMethod: captureMethodOf(g.idPhotoMethod), idPhotoAgeSec: ageSecOf(g.idPhotoAgeSec) }
        : { idPhotoFileId: "", idPhotoMethod: "" as CaptureMethod, idPhotoAgeSec: -1 }),
      ...(extra || isOrdinanceProperty(propertyId) ? { birthDate: parseBirthDate(g.birthDate) } : {}),
    });
  }
  const entry: EntryKind = r.entry === "fixed-url" || r.entry === "list" ? r.entry : "";
  return {
    input: {
      propertyId, checkin, checkout, checkinTime, checkoutTime, note, bookingRef, guests, entry,
      ...(extra ? { precheckin: parsePrecheckin(r.precheckin) } : {}),
    },
  };
}

// 写真の有無（旅券: 国内住所なしは必須・顔写真: 全員必須 2026-07-24・身分証: 共有端末モード×国内住所ありは必須 2026-11-12）
export function validatePhotos(input: RegisterInput): string | null {
  for (let i = 0; i < input.guests.length; i++) {
    const g = input.guests[i];
    const who = `宿泊者${i + 1} / Guest ${i + 1}`;
    if (needsPassport(g) && !g.photoFileId) return `${who}: パスポート写真を添付してください / Passport photo is required`;
    if (!g.facePhotoFileId) return `${who}: 顔写真を添付してください / Face photo is required`;
    if (needsIdPhoto(g, input.propertyId) && !g.idPhotoFileId) return `${who}: 身分証の写真を添付してください / ID photo is required`;
  }
  return null;
}

// 法定必須項目の充足チェック（民泊=職業必須 / 旅館業=連絡先必須・両方とも氏名住所連絡先は取る）
export function validateGuests(input: RegisterInput, type: PropertyType): string | null {
  for (let i = 0; i < input.guests.length; i++) {
    const g = input.guests[i];
    const who = `宿泊者${i + 1} / Guest ${i + 1}`;
    if (!g.name) return `${who}: 氏名を入力してください / Name is required`;
    if (!g.address) return `${who}: 住所を入力してください / Address is required`;
    if (!g.contact) return `${who}: 連絡先を入力してください / Contact is required`;
    if (!(NATIONALITIES as readonly string[]).includes(g.nationality)) {
      return `${who}: 国籍を選択してください / Nationality is required`;
    }
    if (type === "民泊" && !g.occupation) {
      return `${who}: 職業を入力してください / Occupation is required`;
    }
    if (needsPassport(g) && !g.passportNo) {
      return `${who}: 旅券番号を入力してください / Passport number is required`;
    }
  }
  return null;
}

function formatDateSlash(iso: string): string {
  return iso.replaceAll("-", "/");
}

// USER_ENTERED での数式解釈を防ぐ（例: "+44-20-1234-5678" が計算されて -6888 になる）。
// 先頭アポストロフィは Sheets 上ではテキスト指定として非表示。数式インジェクション対策を兼ねる。
export function escapeCell(value: string): string {
  return /^[=+\-@]/.test(value) ? `'${value}` : value;
}

export function nowJstString(): string {
  return new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit",
  }).format(new Date());
}

export function makeGroupId(): string {
  const now = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" }).format(new Date()); // yyyy-mm-dd
  const rand = Array.from({ length: 4 }, () => "ABCDEFGHJKMNPQRSTUVWXYZ23456789"[Math.floor(Math.random() * 31)]).join("");
  return `G-${now.slice(2, 4)}${now.slice(5, 7)}${now.slice(8, 10)}-${rand}`;
}

// V 列「撮影方法」・W 列「入力端末」。どちらも画面（ブラウザ）の申告をそのまま残す記録であって、
// 施設の端末でその場で撮ったことの証明ではない（改造した画面からは任意の値を送れる）。
function captureLabel(method: CaptureMethod | undefined, ageSec: number | undefined): string {
  if (method === "camera") return `カメラ起動${ageSec !== undefined && ageSec >= 0 ? `(撮影から${ageSec}秒)` : ""}`;
  if (method === "file") return `ファイル選択${ageSec !== undefined && ageSec >= 0 ? `(撮影から${ageSec}秒)` : ""}`;
  return "申告なし";
}

export function captureCell(g: GuestInput, hasPassportPhoto: boolean, hasIdPhoto = false): string {
  if (!g.facePhotoMethod && !g.photoMethod && !g.idPhotoMethod) return "";
  const parts = [`顔:${captureLabel(g.facePhotoMethod, g.facePhotoAgeSec)}`];
  if (hasPassportPhoto) parts.push(`旅券:${captureLabel(g.photoMethod, g.photoAgeSec)}`);
  if (hasIdPhoto) parts.push(`身分証:${captureLabel(g.idPhotoMethod, g.idPhotoAgeSec)}`);
  return parts.join(" / ");
}

export function entryCell(entry: EntryKind | undefined, propertyId: string): string {
  const kiosk = isKioskProperty(propertyId) ? "・共有端末モード" : "";
  if (entry === "fixed-url") return `施設固定URL(p=${propertyId})${kiosk}`;
  if (entry === "list") return `一覧から選択${kiosk}`;
  return "";
}

// 追加の事前ヒアリング対象物件だけ Y〜AC（生年月日・職業・駐車場の利用・車種・宿泊目的）、条例の記載事項の対象物件は
// Y（生年月日）だけを足す。対象外は A〜X のまま
function extraCells(input: RegisterInput, property: Property, g: GuestInput): string[] {
  if (isExtraPrecheckinProperty(property.id)) return precheckinCells(g, input.precheckin, escapeCell);
  return isOrdinanceProperty(property.id) ? [(g.birthDate || "").replaceAll("-", "/")] : [];
}

// 民泊用タブ A〜X列（1名1行・U=予約番号・V=撮影方法・W=入力端末・X=身分証）。定期報告の式が参照するのは A(届出番号) H(国籍) J(開始日) L(終了日)。
export function buildMinpakuRows(
  input: RegisterInput, property: Property, groupId: string,
  photoLinks: (string | null)[], facePhotoLinks: (string | null)[], receivedAt: string,
  idPhotoLinks: (string | null)[] = [],
): unknown[][] {
  const nights = calcNights(input.checkin, input.checkout);
  return input.guests.map((g, i) => [
    property.licenseNo,
    groupId,
    i === 0 ? "代表者" : "同行者",
    escapeCell(g.name),
    escapeCell(g.address),
    escapeCell(g.occupation),
    escapeCell(g.contact),
    g.nationality,
    g.passportNo ? escapeCell(g.passportNo) : "－",
    formatDateSlash(input.checkin),
    input.checkinTime || "",
    formatDateSlash(input.checkout),
    input.checkoutTime || "",
    nights,
    photoLinks[i] ? "有" : "－",
    escapeCell(input.note),
    property.name,
    photoLinks[i] || "",
    receivedAt,
    facePhotoLinks[i] || "",
    input.bookingRef,
    captureCell(g, !!photoLinks[i], !!idPhotoLinks[i]),
    entryCell(input.entry, property.id),
    idPhotoLinks[i] || "",
    ...extraCells(input, property, g),
  ]);
}

// 旅館業用タブ A〜X列（1名1行・U=予約番号・V=撮影方法・W=入力端末・X=身分証）。No.列は =ROW()-5 で自動採番（行削除にも追従）。
export function buildRyokanRows(
  input: RegisterInput, property: Property, groupId: string,
  photoLinks: (string | null)[], facePhotoLinks: (string | null)[], receivedAt: string,
  idPhotoLinks: (string | null)[] = [],
): unknown[][] {
  return input.guests.map((g, i) => [
    "=ROW()-5",
    formatDateSlash(input.checkin),
    escapeCell(g.name),
    escapeCell(g.address),
    escapeCell(g.contact),
    g.nationality === "日本" ? "（日本）" : g.nationality,
    g.passportNo ? escapeCell(g.passportNo) : "－",
    photoLinks[i] ? "有" : "－",
    escapeCell(g.gender),
    escapeCell(g.age),
    escapeCell(g.prevStay),
    escapeCell(g.nextDest),
    input.checkinTime ? `${formatDateSlash(input.checkin)} ${input.checkinTime}` : "",
    // 退室時刻の入力が無くても退室日は必ず書く（空だと滞在中の予約を特定できない）。N 列は日時の書式なので、
    // 日付のまま入れると「0:00」と出て深夜の退室に見える → 先頭のアポストロフィで文字として入れる
    input.checkoutTime ? `${formatDateSlash(input.checkout)} ${input.checkoutTime}` : `'${formatDateSlash(input.checkout)}`,
    ordinanceRoomName(property.id), // O 列「室名」
    escapeCell([input.note, `受付ID: ${groupId}`].filter(Boolean).join("｜")),
    property.name,
    photoLinks[i] || "",
    receivedAt,
    facePhotoLinks[i] || "",
    input.bookingRef,
    captureCell(g, !!photoLinks[i], !!idPhotoLinks[i]),
    entryCell(input.entry, property.id),
    idPhotoLinks[i] || "",
    ...extraCells(input, property, g),
  ]);
}

// ───────────────────────── Google API (fetch 直叩き・googleapis 非依存) ─────────────────────────

let tokenCache: { token: string; expiresAt: number } | null = null;

async function getAccessToken(): Promise<string> {
  if (tokenCache && Date.now() < tokenCache.expiresAt - 60_000) return tokenCache.token;
  const clientId = (process.env.GOOGLE_CLIENT_ID || "").trim();
  const clientSecret = (process.env.GOOGLE_CLIENT_SECRET || "").trim();
  const refreshToken = (process.env.GOOGLE_REFRESH_TOKEN_SEKAICHI || "").trim();
  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error("GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET / GOOGLE_REFRESH_TOKEN_SEKAICHI not configured");
  }
  const resp = await fetchWithTimeout("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }),
  });
  if (!resp.ok) {
    const text = await resp.text().catch(() => "");
    throw new Error(`token refresh ${resp.status}: ${text.slice(0, 200)}`);
  }
  const data = (await resp.json()) as { access_token: string; expires_in: number };
  tokenCache = { token: data.access_token, expiresAt: Date.now() + data.expires_in * 1000 };
  return data.access_token;
}

async function fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), API_TIMEOUT_MS);
  try {
    // Next.js の Data Cache を無効化（Vercel はデプロイをまたいで fetch 結果を保持するため、
    // これが無いと物件マスタの読み取りが古いスナップショットに固着する。2026-09-02 実障害）
    return await fetch(url, { cache: "no-store", ...init, signal: ac.signal });
  } finally {
    clearTimeout(timer);
  }
}

// Drive は 1 件だけ応答が返らないことがある（2026-10-17: 8 枚中 7 枚は 2 秒で複製、1 枚だけ 15 秒無応答で送信全体が失敗）。
// 写真の確認と複製に限り、無応答・通信断・5xx・429 を 1 回だけ再試行する。複製が二重になっても同じフォルダに同じ写真が残るだけ。
export async function retryTransientOnce(call: () => Promise<Response>, waitMs = 1000): Promise<Response> {
  try {
    const res = await call();
    if (res.status !== 429 && res.status < 500) return res;
    await res.body?.cancel().catch(() => {});
  } catch (e) {
    if (!(e instanceof Error) || (e.name !== "AbortError" && e.name !== "TypeError")) throw e;
  }
  await new Promise((r) => setTimeout(r, waitMs));
  return call();
}

export async function appendRows(tab: "旅館業用" | "民泊用", rows: unknown[][]): Promise<void> {
  return appendSheetRows(`${tab}!A6:AC`, rows);
}

/** 名簿スプシの任意のタブ・範囲へ追記（本人確認タブなど名簿本体以外もここを通す）。
 *  RAW はセルを数式として解釈しない（ゲスト入力をそのまま書くタブは RAW にする） */
export async function appendSheetRows(a1Range: string, rows: unknown[][], valueInputOption: "USER_ENTERED" | "RAW" = "USER_ENTERED"): Promise<void> {
  const token = await getAccessToken();
  const range = encodeURIComponent(a1Range);
  const resp = await fetchWithTimeout(
    `https://sheets.googleapis.com/v4/spreadsheets/${SHEET_ID}/values/${range}:append?valueInputOption=${valueInputOption}&insertDataOption=INSERT_ROWS`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ values: rows }),
    },
  );
  if (!resp.ok) {
    const text = await resp.text().catch(() => "");
    throw new Error(`sheets append ${resp.status}: ${text.slice(0, 300)}`);
  }
}

/** 名簿スプシの複数範囲を 1 回の要求で読む（表示どおりの文字列）。範囲ごとに行の配列を返す（末尾の空行は API が省く） */
export async function batchGetSheetValues(a1Ranges: string[]): Promise<string[][][]> {
  const token = await getAccessToken();
  const qs = a1Ranges.map((r) => `ranges=${encodeURIComponent(r)}`).join("&");
  const resp = await fetchWithTimeout(
    `https://sheets.googleapis.com/v4/spreadsheets/${SHEET_ID}/values:batchGet?${qs}&majorDimension=ROWS&valueRenderOption=FORMATTED_VALUE`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!resp.ok) {
    const text = await resp.text().catch(() => "");
    throw new Error(`sheets batchGet ${resp.status}: ${text.slice(0, 200)}`);
  }
  const data = (await resp.json()) as { valueRanges?: { values?: unknown[][] }[] };
  return a1Ranges.map((_, i) => (data.valueRanges?.[i]?.values || []).map((row) => row.map((c) => (c == null ? "" : String(c)))));
}

// ─── 旅券写しの保管フォルダ階層: 報告期間 / 物件 / 予約（受付ID_代表者） ───────

// 民泊定期報告の2ヶ月区切り（2-3月/4-5月/…/12-1月）で期間ラベルを作る。旅館業物件も同じ区切りで揃える。
export function reportPeriodLabel(checkinIso: string): string {
  const m = checkinIso.match(/^(\d{4})-(\d{2})/);
  if (!m) return "期間不明";
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (month === 12) return `${year}年12月-${year + 1}年1月`;
  if (month === 1) return `${year - 1}年12月-${year}年1月`;
  const start = month % 2 === 0 ? month : month - 1;
  return `${year}年${start}-${start + 1}月`;
}

// Drive のフォルダ名に使えるようにだけ整える（スペース・日本語はそのまま可）
export function sanitizeFolderName(s: string): string {
  return s.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "不明";
}

// Promise をキャッシュして同一インスタンス内の同時リクエストを直列化（重複作成防止）
const folderCache = new Map<string, Promise<string>>(); // `${parentId}/${name}` → folderId

async function searchFolder(name: string, parentId: string, token: string): Promise<string | null> {
  const q = encodeURIComponent(
    `name = '${name.replaceAll("'", "\\'")}' and '${parentId}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
  );
  const res = await fetchWithTimeout(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id)&orderBy=createdTime&pageSize=1&supportsAllDrives=true&includeItemsFromAllDrives=true`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`drive folder search ${res.status}: ${text.slice(0, 200)}`);
  }
  const data = (await res.json()) as { files?: { id: string }[] };
  return data.files?.[0]?.id || null;
}

async function findOrCreateFolder(name: string, parentId: string): Promise<string> {
  const token = await getAccessToken();
  const existing = await searchFolder(name, parentId, token);
  if (existing) return existing;
  const created = await fetchWithTimeout("https://www.googleapis.com/drive/v3/files?fields=id&supportsAllDrives=true", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ name, parents: [parentId], mimeType: "application/vnd.google-apps.folder" }),
  });
  if (!created.ok) {
    const text = await created.text().catch(() => "");
    throw new Error(`drive folder create ${created.status}: ${text.slice(0, 200)}`);
  }
  // 別インスタンスと同時作成した場合に備え、createdTime 最古の同名フォルダへ収束させる
  // （自分の作成分が最古でなければそちらを使う。余った空フォルダは実害なし）
  const canonical = await searchFolder(name, parentId, token).catch(() => null);
  return canonical || ((await created.json()) as { id: string }).id;
}

/** 報告期間/物件/予約 の3階層を（無ければ作りつつ）辿り、末端フォルダIDを返す。 */
export async function ensurePassportFolder(checkin: string, propertyName: string, bookingLabel: string): Promise<string> {
  let parent = DRIVE_FOLDER_ID;
  for (const name of [reportPeriodLabel(checkin), sanitizeFolderName(propertyName), sanitizeFolderName(bookingLabel)]) {
    const key = `${parent}/${name}`;
    let promise = folderCache.get(key);
    if (!promise) {
      promise = findOrCreateFolder(name, parent);
      folderCache.set(key, promise);
      promise.catch(() => folderCache.delete(key)); // 失敗を居座らせない
    }
    parent = await promise;
  }
  return parent;
}

export function photoExt(mime: string): string {
  return ({ "image/png": "png", "image/webp": "webp", "image/heic": "heic", "image/heif": "heif" } as Record<string, string>)[mime] || "jpg";
}

export function stagingFileName(mime: string, now: number = Date.now()): string {
  return `staging_${now}_${Math.random().toString(36).slice(2, 8)}.${photoExt(mime)}`;
}

export async function ensureStagingFolder(): Promise<string> {
  const key = `${DRIVE_FOLDER_ID}/${STAGING_FOLDER_NAME}`;
  let promise = folderCache.get(key);
  if (!promise) {
    promise = findOrCreateFolder(STAGING_FOLDER_NAME, DRIVE_FOLDER_ID);
    folderCache.set(key, promise);
    promise.catch(() => folderCache.delete(key));
  }
  return promise;
}

/**
 * ブラウザが写真を Drive へ直接 PUT するための再開可能アップロードのセッション URL を発行する。
 * Origin を付けて開始すると、その Origin からの PUT が CORS を通る（2026-09-28 実測）。
 * サイズは X-Upload-Content-Length で固定され、超過分は Drive 側が 400 で拒否する。
 */
export async function createPhotoUploadSession(mime: string, size: number, origin: string): Promise<string> {
  const token = await getAccessToken();
  const parent = await ensureStagingFolder();
  const resp = await fetchWithTimeout(
    "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Type": mime,
        "X-Upload-Content-Length": String(size),
        Origin: origin,
      },
      body: JSON.stringify({ name: stagingFileName(mime), parents: [parent], appProperties: { [MARK_KEY]: MARK_STAGED } }),
    },
  );
  if (!resp.ok) {
    const text = await resp.text().catch(() => "");
    throw new Error(`drive upload session ${resp.status}: ${text.slice(0, 300)}`);
  }
  const uri = resp.headers.get("location");
  if (!uri) throw new Error("drive upload session: no Location header");
  return uri;
}

/** Drive の multipart アップロード本文（メタデータ JSON + ファイル本体）。boundary は画像バイト列に出ない長さの乱数 */
export function buildMultipartUpload(
  metadata: Record<string, unknown>,
  mime: string,
  bytes: Uint8Array,
  boundary = `sekai_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`,
): { body: Buffer; contentType: string } {
  const head = Buffer.from(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: ${mime}\r\n\r\n`,
    "utf8",
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");
  return { body: Buffer.concat([head, Buffer.from(bytes), tail]), contentType: `multipart/related; boundary=${boundary}` };
}

/**
 * ブラウザから Google へ直接 PUT できなかった写真を、当サーバー経由で受付中フォルダへ置く（直接 PUT と同じ名前・印）。
 * 2026-10-03〜10-21 に 11 件、iPhone/Android の回線で「Failed to fetch / Load failed」のまま諦めていた分の迂回路。
 */
export async function uploadStagedPhoto(mime: string, bytes: Uint8Array): Promise<string> {
  const token = await getAccessToken();
  const parent = await ensureStagingFolder();
  const { body, contentType } = buildMultipartUpload(
    { name: stagingFileName(mime), parents: [parent], appProperties: { [MARK_KEY]: MARK_STAGED } },
    mime,
    bytes,
  );
  const resp = await retryTransientOnce(() => fetchWithTimeout(
    "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id",
    // Node の Buffer は fetch の body にそのまま渡せる（型定義だけが BodyInit と合わない）
    { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": contentType }, body: body as unknown as BodyInit },
  ));
  if (!resp.ok) {
    const text = await resp.text().catch(() => "");
    throw new Error(`drive multipart upload ${resp.status}: ${text.slice(0, 300)}`);
  }
  const data = (await resp.json()) as { id?: string };
  if (!data.id) throw new Error("drive multipart upload: no id");
  return data.id;
}

/** ゲスト端末の記録のうち #409 に出すもの＝人が動くべき失敗だけ。画面の案内で済む記録（読めず選び直し・縮小できず原本送信・
 *  サイズ超過・迂回で成功・位置情報）は Vercel ログだけに残す。未知の stage は見落とさないよう通知する（2026-10-22 テンイチ承認） */
export function clientFailureNeedsAction(stage: string): boolean {
  switch (stage) {
    case "upload": case "submit": return true;
    case "read": case "compress": case "compress-fallback": case "upload-fallback": case "geo": return false;
    default: return true;
  }
}

/** ゲスト端末の失敗記録（telemetry）に添える運営向けの説明。通知を読む人が次に何をすべきか分かる文にする */
export function clientFailureHint(stage: string): string {
  switch (stage) {
    case "read": return "ゲストの端末が選んだ写真を読めませんでした（撮影直後やクラウド上の写真で起きます）。画面には選び直しの案内が出ているので、対応は不要です。";
    case "compress-fallback": return "写真を縮小できず原本のまま送りました（HEIC など）。アップロード自体は続いているので、同じ予約で upload の失敗が続かなければ対応は不要です。";
    case "compress": return "写真が 20MB を超えていました。画面には小さい写真を選ぶ案内が出ています。";
    case "upload-fallback": return "ゲストの回線から Google へ直接送れず、自社サーバー経由で写真を置きました。アップロードは成功しているので対応は不要です（直接送れない回線がどれだけあるかの記録）。";
    case "upload": return "写真のアップロードが、Google への直接送信（2 回）も自社サーバー経由も失敗しました。ゲストの回線が切れているか写真が 4MB を超えています。同じ予約で続くようなら、ゲストに回線を変えるか別の写真で試すよう案内してください。";
    case "submit": return "名簿の送信が失敗しました。同じ予約で成功の記録が無ければ、ゲストに再送をお願いしてください。";
    default: return "";
  }
}

export interface StagedFileMeta { id: string; parents?: string[]; mimeType?: string; size?: string; trashed?: boolean; appProperties?: Record<string, string> }

/** ゲストの操作で直る失敗（写真の再添付で解消）。それ以外の Error はサーバー障害として扱う */
export class StagedPhotoError extends Error {}

// 送信で受け取った ID が「このフォームのセッションで置かれた写真」であることを印で確かめる。
// 当社 Drive 上の別ファイルの ID を渡して名簿フォルダへ複製させる悪用を防ぐ。
export function verifyStagedFileMeta(meta: StagedFileMeta): string | null {
  if (meta.trashed) return "trashed";
  if (meta.appProperties?.[MARK_KEY] !== MARK_STAGED) return "not an uploaded register photo";
  if (!ALLOWED_PHOTO_MIME.has(meta.mimeType || "")) return `mime ${meta.mimeType || "(none)"}`;
  const size = Number(meta.size || 0);
  if (!(size > 0)) return "empty";
  if (size > MAX_UPLOAD_BYTES) return "too large";
  return null;
}

/**
 * 受付中の写真を検証し、名簿フォルダへ「コピー」して閲覧リンクを返す。
 * 移動でなくコピーにする理由: 掃除ジョブ（受付中の古い原本を削除）と送信が同時に走っても、
 * 名簿フォルダ側のコピーは掃除の対象にならず登録済み写真が消えない（Codex レビュー 2026-09-28）。
 * 原本は受付中に残るので、シート書き込みだけ失敗した再送でも同じ写真をそのまま使える。
 * 原本が掃除で消えた後（24h 超）の再送は 404 → StagedPhotoError（ゲストに再添付を求める）。
 */
export async function claimStagedPhoto(fileId: string, baseName: string, parentId: string = DRIVE_FOLDER_ID): Promise<string> {
  if (!DRIVE_ID_RE.test(fileId)) throw new StagedPhotoError("bad id");
  const token = await getAccessToken();
  const auth = { Authorization: `Bearer ${token}` };
  const metaRes = await retryTransientOnce(() => fetchWithTimeout(
    `https://www.googleapis.com/drive/v3/files/${fileId}?fields=id,parents,mimeType,size,trashed,appProperties&supportsAllDrives=true`,
    { headers: auth },
  ));
  if (metaRes.status === 404) throw new StagedPhotoError("not found");
  if (!metaRes.ok) {
    const text = await metaRes.text().catch(() => "");
    throw new Error(`drive get ${metaRes.status}: ${text.slice(0, 200)}`);
  }
  const meta = (await metaRes.json()) as StagedFileMeta;
  const problem = verifyStagedFileMeta(meta);
  if (problem) throw new StagedPhotoError(problem);
  const copied = await retryTransientOnce(() => fetchWithTimeout(
    `https://www.googleapis.com/drive/v3/files/${fileId}/copy?supportsAllDrives=true&fields=id,webViewLink`,
    {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({
        name: `${baseName}.${photoExt(meta.mimeType || "")}`,
        parents: [parentId],
        appProperties: { [MARK_KEY]: MARK_CLAIMED },
      }),
    },
  ));
  if (copied.status === 404) throw new StagedPhotoError("deleted before claim");
  if (!copied.ok) {
    const text = await copied.text().catch(() => "");
    throw new Error(`drive copy ${copied.status}: ${text.slice(0, 300)}`);
  }
  const data = (await copied.json()) as { id: string; webViewLink?: string };
  return data.webViewLink || `https://drive.google.com/file/d/${data.id}/view`;
}

/** 受付中フォルダの古い原本を消す（送信済み分は名簿フォルダにコピーがあるので原本は不要）。消した件数を返す */
export async function cleanupStagedPhotos(olderThanMs: number, now: number = Date.now()): Promise<number> {
  const token = await getAccessToken();
  const staging = await ensureStagingFolder();
  const auth = { Authorization: `Bearer ${token}` };
  const cutoff = new Date(now - olderThanMs).toISOString();
  const q = encodeURIComponent(
    `'${staging}' in parents and createdTime < '${cutoff}' and trashed = false and appProperties has { key='${MARK_KEY}' and value='${MARK_STAGED}' }`,
  );
  let deleted = 0;
  let pageToken = "";
  do {
    const res = await fetchWithTimeout(
      `https://www.googleapis.com/drive/v3/files?q=${q}&fields=nextPageToken,files(id)&pageSize=100&supportsAllDrives=true&includeItemsFromAllDrives=true${pageToken ? `&pageToken=${pageToken}` : ""}`,
      { headers: auth },
    );
    if (!res.ok) throw new Error(`drive list ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`);
    const data = (await res.json()) as { nextPageToken?: string; files?: { id: string }[] };
    for (const f of data.files || []) {
      const del = await fetchWithTimeout(`https://www.googleapis.com/drive/v3/files/${f.id}?supportsAllDrives=true`, { method: "DELETE", headers: auth });
      if (del.ok || del.status === 404) deleted++;
      else console.error(`[guest-register] staging delete ${f.id} -> ${del.status}`);
    }
    pageToken = data.nextPageToken || "";
  } while (pageToken);
  return deleted;
}

// ───────────────────────── 物件マスタ ─────────────────────────

let propertyCache: { data: Property[]; fetchedAt: number } | null = null;
const PROPERTY_CACHE_MS = 5 * 60 * 1000;

function coords(latRaw: string | undefined, lngRaw: string | undefined): { lat?: number; lng?: number } {
  const lat = Number((latRaw || "").trim());
  const lng = Number((lngRaw || "").trim());
  // 空欄・0（Beds24 の未設定値）・範囲外は「位置なし」
  if (!latRaw?.trim() || !lngRaw?.trim() || !Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return {};
  return { lat, lng };
}

export async function fetchProperties(): Promise<Property[]> {
  if (propertyCache && Date.now() - propertyCache.fetchedAt < PROPERTY_CACHE_MS) return propertyCache.data;
  const token = await getAccessToken();
  const range = encodeURIComponent("物件マスタ!A2:H200");
  const resp = await fetchWithTimeout(
    `https://sheets.googleapis.com/v4/spreadsheets/${SHEET_ID}/values/${range}`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!resp.ok) {
    if (propertyCache) return propertyCache.data; // stale-on-error
    const text = await resp.text().catch(() => "");
    throw new Error(`properties fetch ${resp.status}: ${text.slice(0, 200)}`);
  }
  const data = (await resp.json()) as { values?: string[][] };
  const props: Property[] = (data.values || [])
    .map((r) => ({
      id: (r[0] || "").trim(),
      name: (r[1] || "").trim(),
      nameEn: (r[2] || "").trim(),
      type: (r[3] || "").trim() as PropertyType,
      licenseNo: (r[4] || "").trim(),
      active: (r[5] || "").trim() === "有",
      ...coords(r[6], r[7]),
    }))
    .filter((p) => p.id && p.name && (p.type === "民泊" || p.type === "旅館業"));
  propertyCache = { data: props, fetchedAt: Date.now() };
  return props;
}

export function sanitizeFilePart(s: string): string {
  return s.replace(/[\\/:*?"<>|\s]+/g, "_").slice(0, 40) || "guest";
}

// 名簿フォームの失敗の Slack 通知を、同じ予約・同じ段階では 1 日 1 件に束ね、テスト予約を除く（2026-12-16「人に届く通知を減らす」）。
// 12/6 は同じ予約で 2 分に 4 通、12/2 はテスト予約（99999999・自動ブラウザ）が 3 通出ていた。記録（Vercel ログ）は全件残す。
// 束ねの記憶はサーバーの中だけ（再起動・別の実行環境では忘れて 1 件多く出る＝黙る側には倒れない）。予約番号が無い失敗・記憶があふれたときは束ねない。
// 止め方: REGISTER_FAILURE_BUNDLE=off
const failureNoticeSeen = new Map<string, string>();

export function isTestRegistration(bookingRef: string, userAgent: string): boolean {
  return /^9{6,}$/.test(bookingRef.trim()) || /^test/i.test(bookingRef.trim()) || /HeadlessChrome/i.test(userAgent);
}

/**
 * 送るかどうかと、送れたあとに呼ぶ記録。チェックインのフォームは予約リンク以外だと物件 ID を送るので、
 * 鍵に端末（User-Agent）とエラー文も含め「同じ端末の同じ失敗の繰り返し」だけを束ねる（別のゲスト様の失敗は束ねない）。
 * 送る前に予約し（同時に届いた同じ失敗を二重に送らない）、Slack に送れなかったら release() で外す（次の失敗でまた送る）。
 */
export function clientFailureNotice(
  a: { stage: string; bookingRef: string; userAgent: string; message?: string; nowMs?: number },
  env: NodeJS.ProcessEnv = process.env,
  seen: Map<string, string> = failureNoticeSeen,
): { notify: boolean; release: () => void } {
  const noop = () => {};
  if ((env.REGISTER_FAILURE_BUNDLE ?? "").trim() === "off") return { notify: true, release: noop };
  if (isTestRegistration(a.bookingRef, a.userAgent)) return { notify: false, release: noop };
  const ref = a.bookingRef.trim();
  if (!ref) return { notify: true, release: noop };
  const day = new Date((a.nowMs ?? Date.now()) + 9 * 3_600_000).toISOString().slice(0, 10);
  // 入口は認証が無いので、エラー文・端末まで同じものだけを束ねる（別の失敗を先回りの送信で黙らせない）
  const key = `${ref}|${a.stage}|${(a.message ?? "").slice(0, 120)}|${a.userAgent.slice(0, 200)}`;
  if (seen.get(key) === day) return { notify: false, release: noop };
  if (seen.size > 500) seen.forEach((d, k) => { if (d !== day) seen.delete(k); });
  if (seen.size > 2000) return { notify: true, release: noop };
  seen.set(key, day);
  return { notify: true, release: () => { if (seen.get(key) === day) seen.delete(key); } };
}

// postToSlack の失敗のうち、送り直してよいもの。timeout は 1 通目が届いている場合があり、ratelimited は送り直しても通らない。
export function shouldRetrySlackPost(error: string | undefined): boolean {
  const e = (error ?? "").trim();
  // slack error: 2xx は HTTP は通ったが本文の読み取り中に打ち切られたもの（1 通目が届いている）
  return e !== "timeout" && e !== "slack error: ratelimited" && e !== "slack error: 429" && !/^slack error: 2\d\d$/.test(e);
}
