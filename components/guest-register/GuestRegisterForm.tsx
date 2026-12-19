"use client";

/* 宿泊者名簿フォーム（/guest-register）
 * 物件マスタの形態（民泊/旅館業）で必須項目を自動分岐:
 *  - 民泊: 氏名・住所・職業・連絡先・宿泊日・国籍（+国内住所なし外国籍は旅券番号/写し）
 *  - 旅館業: 氏名・住所・連絡先・宿泊日（+同上。性別/年齢/前泊地/行先地は条例上乗せ・任意）
 * 人数は URL の n/nc が初期値で、ゲスト自身が同行者カードを追加・削除して調整できる
 * （予約後の人数変更に対応。2026-09-07 テンイチ指示。代表者カードは削除不可・上限 MAX_GUESTS）。
 * パスポート欄は「日本国外に居住」を選んだ時のみ表示（表示時は国籍を問わず必須）。
 * 顔写真は居住地・国籍を問わず全ゲスト必須（2026-07-24 テンイチ指示・本人確認用）。
 * 写真は選んだ時点で1枚ずつ、ブラウザから Google Drive の受付中フォルダへ直接置く
 * （/api/guest-register/photo-session が発行する URL へ PUT）。送信本体は Drive のファイル ID だけを送る。
 * こうすると Vercel 関数の 4.5MB 上限が枚数・原本サイズに関係しなくなる（2026-09-28 予約 93483531 の送信失敗の再発防止）。
 * 縮小はブラウザで可能なときだけ（旅券 1600px/450KB・顔 1200px/300KB 目安）。HEIC 等でデコードできない原本は
 * 20MB までそのまま置く。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MAX_GUESTS } from "@/lib/guest-register-limits";
import { FREQUENT_NATIONALITIES, OTHER_NATIONALITIES, FALLBACK_NATIONALITIES } from "@/lib/nationalities";
import { compressImage, readIntoMemory, reportFailure, uploadPhoto } from "./photo-upload";
import StaffPreviewBanner from "@/components/StaffPreviewBanner";
import { isStaffPreview } from "@/lib/staff-preview";
import { isKioskProperty, resolveLockedProperty } from "@/lib/guest-register-kiosk";
import {
  blankPrecheckin, isExtraPrecheckinProperty, lockedStayDates, PURPOSE_VALUES, type PrecheckinInput,
} from "@/lib/guest-register-precheckin";
import { isOrdinanceProperty, missingOrdinanceField } from "@/lib/guest-register-ordinance";
import { blankRegisterFields, emptyGuest, hasEnteredData, kioskIdleTick, needsKioskIdPhoto, photoAgeSec, type GuestForm } from "@/lib/guest-register-form-state";


type PhotoKind = "passport" | "face" | "id";

type Lang = "ja" | "en";
type PropertyType = "民泊" | "旅館業";

interface PropertyOption {
  id: string;
  name: string;
  nameEn: string;
  type: PropertyType;
}

const T = {
  ja: {
    eyebrow: "GUEST REGISTRATION",
    title: "宿泊者名簿のご登録",
    // 狭い画面で「義務付けられてい／ます」のように語の途中で折り返さないよう文節ごとに区切る（各文節は 1 行に収まる長さ）
    lede: ["日本の法令", "（旅館業法・", "住宅宿泊事業法）", "により、", "ご宿泊者全員の", "名簿登録が", "義務付けられています。", "チェックイン前の", "ご登録に", "ご協力ください。"],
    sec1: "ご宿泊情報",
    property: "ご宿泊施設",
    propertyPlaceholder: "施設を選択してください",
    propertyLoading: "読み込み中…",
    propertyError: "施設一覧を取得できませんでした。再読み込みしてください。",
    checkin: "チェックイン日",
    checkout: "チェックアウト日",
    checkinTime: "チェックイン予定時刻",
    checkoutTime: "チェックアウト予定時刻",
    timeOptional: "（任意）",
    nights: (n: number) => `${n}泊`,
    sec2: "宿泊者情報",
    repBadge: "代表者",
    compBadge: (i: number) => `同行者 ${i}`,
    childBadge: (i: number) => `お子様 ${i}`,
    removeGuest: "このカードを削除",
    addGuest: "宿泊者を追加",
    guestNote: "ご宿泊者全員（お子様を含む）のご登録が必要です。ご予約時から人数が変わった場合は、カードの追加・削除で調整してください。",
    name: "氏名",
    namePh: "山田 太郎 / TARO YAMADA",
    nameHint: "外国籍の方はパスポート表記と同じローマ字でご記入ください。",
    residence: "お住まい",
    residenceJa: "日本国内に住所がある",
    residenceAbroad: "日本国外に居住",
    nationality: "国籍",
    nationalityPh: "選択してください",
    natFrequent: "よく選ばれる国・地域",
    natAll: "すべての国・地域",
    address: "住所",
    addressPh: "都道府県から番地まで / Full home address",
    sameAsRep: "代表者と同じ",
    occupation: "職業",
    occupationPh: "会社員、学生 など",
    contact: "連絡先（電話またはメール）",
    contactPh: "090-1234-5678 / name@example.com",
    passportTitle: "パスポート情報",
    passportWhy: "日本国内に住所をお持ちでないお客様には、パスポート番号のご記入と写しのご提出をお願いしています（外国籍のお客様は法令上の義務です）。",
    passportNo: "パスポート番号",
    passportPhoto: "パスポート写真ページの画像",
    photoSelect: "画像を選択",
    photoCamera: "カメラで撮影",
    photoCameraRetake: "撮り直す",
    kioskOptionalTitle: "追加情報（必須・渋谷区の条例に基づく記載事項）",
    errCheckinTime: "チェックイン予定時刻を入力してください",
    errCheckoutTime: "チェックアウト予定時刻を入力してください",
    errAge: (w: string) => `${w}: 年齢を入力してください`,
    errPrevStay: (w: string) => `${w}: 前泊地を入力してください`,
    errNextDest: (w: string) => `${w}: 行先地を入力してください`,
    kioskNext: "次の方の登録へ",
    kioskAutoBack: (s: number) => `${s}秒後に最初の画面に戻ります。`,
    idleTitle: "入力を続けますか？",
    idleBody: (s: number) => `操作がないため、あと${s}秒で入力内容を消去して最初の画面に戻ります。`,
    idleContinue: "続ける",
    photoRetake: "画像を変更",
    photoRemove: "削除",
    photoAttached: "添付済み",
    photoHint: "顔写真のあるページを撮影してください。画像は自動で圧縮されます。",
    photoTooLarge: "画像が大きすぎます（20MBまで）。設定を下げて撮影するか、スクリーンショットをお試しください。",
    photoUploadFailed: "写真のアップロードに失敗しました。通信状況をご確認のうえ、もう一度写真を選択してください。",
    photoUnreadable: "写真を読み込めませんでした。撮影し直すか、別の写真を選んでください。",
    photoUploading: "アップロード中…",
    facePhotoLabel: "顔写真",
    facePhotoWhy: "ご本人確認のため、ご宿泊者全員にお顔がはっきり写った写真のご提出をお願いしています（自撮り写真で構いません）。",
    facePhotoHint: "正面からお顔がはっきり写った画像を添付してください。画像は自動で圧縮されます。",
    idPhotoLabel: "身分証の写真",
    idPhotoWhy: "ご本人確認のため、日本国内に住所がある方は身分証（運転免許証・マイナンバーカードの表面・健康保険証・パスポートなど）の氏名が分かる面を撮影してください。",
    idPhotoMyNumber: "マイナンバーカードは裏面（個人番号が記載された面）を撮影しないでください。",
    idPhotoHint: "氏名の文字が読めるように撮影してください。画像は自動で圧縮されます。",
    errIdPhoto: (w: string) => `${w}: 身分証の写真を添付してください`,
    optionalTitle: "追加情報（任意・自治体条例対応）",
    gender: "性別",
    genderOptions: ["", "男", "女", "その他"],
    genderLabels: ["選択しない", "男", "女", "その他"],
    genderPh: "選択してください",
    birthDate: "生年月日",
    preTitle: "ご到着前の確認事項",
    parking: "駐車場のご利用",
    parkingYes: "あり",
    parkingNo: "なし",
    carModel: "車種",
    carModelPh: "例: トヨタ プリウス（白）",
    parkingNote: "※あり、として頂く事で、一台分の玄関前駐車場(5m×2.5m)をご宿泊中ご利用いただけます。",
    purpose: "主な宿泊目的",
    purposeMulti: "（複数選択可）",
    purposeLabels: ["観光・グルメ", "記念日(お誕生日、お祝い事等)", "レジャー(マリンスポーツ等)", "ビジネス(リモートワーク等)", "貸別荘", "その他"],
    purposeOther: "その他の内容",
    purposeOtherPh: "例: 結婚式への参列",
    operatedBy: "運営: SEKAI STAY",
    requiredBadge: "必須",
    stayDates: "ご宿泊日",
    fmtDate: (ymd: string) => new Date(ymd + "T00:00:00Z").toLocaleDateString("ja-JP", { timeZone: "UTC", year: "numeric", month: "long", day: "numeric", weekday: "short" }),
    extraCompBadge: (i: number) => `ご同行者${"①②③④⑤⑥⑦⑧"[i - 1] ?? i}`,
    extraChildBadge: (i: number) => `お子様${"①②③④⑤⑥⑦⑧"[i - 1] ?? i}`,
    extraAddGuest: "＋ご同行者",
    extraGuestNote: "ご宿泊全員のご登録を必ず遅くともチェックイン前日迄にお願いします。ご同行者様(お子様も含む)の登録も必須となっております。",
    errBirthDate: (w: string) => `${w}: 生年月日を入力してください`,
    errGender: (w: string) => `${w}: 性別を選択してください`,
    errParking: "駐車場のご利用を選択してください",
    errCarModel: "車種を入力してください",
    age: "年齢",
    prevStay: "前泊地",
    prevStayPh: "例: 自宅、東京都内ホテル",
    nextDest: "行先地",
    nextDestPh: "例: 京都、帰国",
    sec3: "確認・送信",
    consent: "入力した情報が旅館業法・住宅宿泊事業法に基づく宿泊者名簿として3年間保管され、法令に基づき行政機関等へ提示・報告される場合があることに同意します。",
    privacy: "プライバシーポリシー",
    submit: "登録する",
    submitting: "送信中…",
    previewBanner: "運営プレビュー — ゲストに見える画面です。送信はできません。",
    previewNoSubmit: "運営プレビューのため送信できません",
    previewNoPhoto: "運営プレビューのため写真は選べません",
    successTitle: "ご登録ありがとうございました",
    successBody: "宿泊者名簿への登録が完了しました。当日のチェックインをお待ちしております。",
    receiptId: "受付ID",
    successMore: "同じご予約で登録漏れの方がいる場合は、このページから追加でご登録いただけます。",
    registerMore: "続けて登録する",
    errRequired: "未入力の必須項目があります",
    errProperty: "ご宿泊施設を選択してください",
    errDates: "チェックイン日・チェックアウト日を正しく入力してください",
    errName: (w: string) => `${w}: 氏名を入力してください`,
    errResidence: (w: string) => `${w}: お住まいを選択してください`,
    errAddress: (w: string) => `${w}: 住所を入力してください`,
    errNationality: (w: string) => `${w}: 国籍を選択してください`,
    errOccupation: (w: string) => `${w}: 職業を入力してください`,
    errContact: (w: string) => `${w}: 連絡先を入力してください`,
    errPassportNo: (w: string) => `${w}: パスポート番号を入力してください`,
    errPhoto: (w: string) => `${w}: パスポート写真を添付してください`,
    errFacePhoto: (w: string) => `${w}: 顔写真を添付してください`,
    errConsent: "保管への同意にチェックしてください",
    errSubmit: "送信に失敗しました。通信環境をご確認のうえ再度お試しください。",
    legalFoot: "この名簿は作成日から3年間保管され、旅館業法第6条・住宅宿泊事業法第8条に基づき、行政機関の求めに応じて提示されます。",
  },
  en: {
    eyebrow: "GUEST REGISTRATION",
    title: "Guest Registration",
    lede: ["Japanese law (Hotel Business Act / Private Lodging Business Act) requires all guests to be registered before check-in. Please complete this form for every member of your party."],
    sec1: "Your Stay",
    property: "Property",
    propertyPlaceholder: "Select your property",
    propertyLoading: "Loading…",
    propertyError: "Could not load the property list. Please reload the page.",
    checkin: "Check-in date",
    checkout: "Check-out date",
    checkinTime: "Planned check-in time",
    checkoutTime: "Planned check-out time",
    timeOptional: " (optional)",
    nights: (n: number) => `${n} night${n > 1 ? "s" : ""}`,
    sec2: "Guest Details",
    repBadge: "Lead guest",
    compBadge: (i: number) => `Guest ${i + 1}`,
    childBadge: (i: number) => `Child ${i}`,
    removeGuest: "Remove this card",
    addGuest: "Add a guest",
    guestNote: "Every guest, including children, must be registered. If your party size has changed since booking, add or remove cards below.",
    name: "Full name",
    namePh: "TARO YAMADA",
    nameHint: "Please write your name exactly as it appears in your passport.",
    residence: "Where do you live?",
    residenceJa: "I have an address in Japan",
    residenceAbroad: "I live outside Japan",
    nationality: "Nationality",
    nationalityPh: "Select",
    natFrequent: "Frequently selected",
    natAll: "All countries & regions",
    address: "Home address",
    addressPh: "Full home address",
    sameAsRep: "Same as lead guest",
    occupation: "Occupation",
    occupationPh: "e.g. Office worker, Student",
    contact: "Contact (phone or email)",
    contactPh: "+81-90-1234-5678 / name@example.com",
    passportTitle: "Passport",
    passportWhy: "Guests without an address in Japan are required to provide their passport number and a copy of their passport (a legal requirement for guests of foreign nationality).",
    passportNo: "Passport number",
    passportPhoto: "Photo of your passport ID page",
    photoSelect: "Choose image",
    photoCamera: "Take a photo",
    photoCameraRetake: "Retake",
    kioskOptionalTitle: "Additional details (required by local ordinance)",
    errCheckinTime: "Please enter the planned check-in time",
    errCheckoutTime: "Please enter the planned check-out time",
    errAge: (w: string) => `${w}: please enter the age`,
    errPrevStay: (w: string) => `${w}: please enter the previous place of stay`,
    errNextDest: (w: string) => `${w}: please enter the next destination`,
    kioskNext: "Next guest",
    kioskAutoBack: (s: number) => `Returning to the start screen in ${s} seconds.`,
    idleTitle: "Are you still there?",
    idleBody: (s: number) => `No activity was detected. Your entries will be cleared in ${s} seconds.`,
    idleContinue: "Continue",
    photoRetake: "Change image",
    photoRemove: "Remove",
    photoAttached: "Attached",
    photoHint: "Take a photo of the page with your portrait. The image is compressed automatically.",
    photoTooLarge: "The image is too large (max 20MB). Please try a smaller photo or a screenshot.",
    photoUploadFailed: "The photo could not be uploaded. Please check your connection and select the photo again.",
    photoUnreadable: "The photo could not be read. Please retake it or choose another photo.",
    photoUploading: "Uploading…",
    facePhotoLabel: "Face photo",
    facePhotoWhy: "For identity verification, every guest is asked to provide a clear photo of their face (a selfie is fine).",
    facePhotoHint: "Attach a clear, front-facing photo of your face. The image is compressed automatically.",
    idPhotoLabel: "Photo of your ID",
    idPhotoWhy: "For identity verification, guests with an address in Japan are asked to photograph the side of an ID that shows their name (driver's license, front of My Number Card, health insurance card, passport, etc.).",
    idPhotoMyNumber: "Do not photograph the back of a My Number Card (the side with the individual number).",
    idPhotoHint: "Make sure the name on the ID is readable. The image is compressed automatically.",
    errIdPhoto: (w: string) => `${w}: please attach a photo of your ID`,
    optionalTitle: "Additional details (optional)",
    gender: "Gender",
    genderOptions: ["", "男", "女", "その他"],
    genderLabels: ["Prefer not to say", "Male", "Female", "Other"],
    genderPh: "Please select",
    birthDate: "Date of birth",
    preTitle: "Before your arrival",
    parking: "Will you use the parking?",
    parkingYes: "Yes",
    parkingNo: "No",
    carModel: "Car model",
    carModelPh: "e.g. Toyota Prius (white)",
    parkingNote: "If you select Yes, one parking space in front of the entrance (5m × 2.5m) is reserved for you during your stay.",
    purpose: "Main purpose of stay",
    purposeMulti: " (select all that apply)",
    purposeLabels: ["Sightseeing & dining", "Anniversary (birthday, celebration, etc.)", "Leisure (marine sports, etc.)", "Business (remote work, etc.)", "Vacation rental", "Other"],
    purposeOther: "Other (details)",
    purposeOtherPh: "e.g. Attending a wedding",
    operatedBy: "Operated by SEKAI STAY",
    requiredBadge: "Required",
    stayDates: "Stay dates",
    fmtDate: (ymd: string) => new Date(ymd + "T00:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", year: "numeric", month: "short", day: "numeric", weekday: "short" }),
    extraCompBadge: (i: number) => `Companion ${i}`,
    extraChildBadge: (i: number) => `Child ${i}`,
    extraAddGuest: "+ Companion",
    extraGuestNote: "Please register every guest no later than the day before check-in. Registration of all accompanying guests (including children) is required.",
    errBirthDate: (w: string) => `${w}: please enter the date of birth`,
    errGender: (w: string) => `${w}: please select the gender`,
    errParking: "Please tell us whether you will use the parking",
    errCarModel: "Please enter the car model",
    age: "Age",
    prevStay: "Previous place of stay",
    prevStayPh: "e.g. Home, hotel in Tokyo",
    nextDest: "Next destination",
    nextDestPh: "e.g. Kyoto, returning home",
    sec3: "Review & Submit",
    consent: "I agree that this information will be kept for 3 years as the official guest register required by Japanese law, and may be disclosed to government authorities as required by law.",
    privacy: "Privacy Policy",
    submit: "Register",
    submitting: "Submitting…",
    previewBanner: "Staff preview — this is the page the guest sees. Submitting is disabled.",
    previewNoSubmit: "Submitting is disabled in the staff preview.",
    previewNoPhoto: "Photos cannot be selected in the staff preview.",
    successTitle: "Thank you!",
    successBody: "Your registration is complete. We look forward to welcoming you.",
    receiptId: "Receipt ID",
    successMore: "If anyone in your party has not been registered yet, you can submit another registration from this page.",
    registerMore: "Register more guests",
    errRequired: "Some required fields are missing",
    errProperty: "Please select your property",
    errDates: "Please enter valid check-in and check-out dates",
    errName: (w: string) => `${w}: please enter the full name`,
    errResidence: (w: string) => `${w}: please select where you live`,
    errAddress: (w: string) => `${w}: please enter the home address`,
    errNationality: (w: string) => `${w}: please select the nationality`,
    errOccupation: (w: string) => `${w}: please enter the occupation`,
    errContact: (w: string) => `${w}: please enter a contact`,
    errPassportNo: (w: string) => `${w}: please enter the passport number`,
    errPhoto: (w: string) => `${w}: please attach a passport photo`,
    errFacePhoto: (w: string) => `${w}: please attach a face photo`,
    errConsent: "Please agree to the data retention terms",
    errSubmit: "Submission failed. Please check your connection and try again.",
    legalFoot: "This register is kept for 3 years and presented to government authorities upon request, as required by the Hotel Business Act (Art. 6) and the Private Lodging Business Act (Art. 8).",
  },
} as const;

const inputCls = "w-full rounded-switch-md border border-switch-stone-border bg-white px-3.5 py-2.5 text-[15px] text-switch-charcoal placeholder:text-switch-stone-text-disabled focus:outline-none focus:border-switch-teal focus:ring-2 focus:ring-switch-teal/20 transition-colors";
// 日付・時刻: iOS の date/time 入力は標準の見た目のままだと width 指定を無視して枠からはみ出す（実機で確認）。
// appearance を外して他の入力欄と同じ箱にし、外すと中央に寄る値は左寄せに戻す。空欄で高さが潰れないよう最低高を持たせる
const dateTimeCls = `${inputCls} block box-border appearance-none min-w-0 max-w-full min-h-[3rem] text-left [&::-webkit-date-and-time-value]:text-left`;
const labelCls = "block text-[13px] font-semibold text-switch-charcoal mb-1.5";
// 事前ヒアリング物件のチェックイン予定時刻: 枠を強調色で太く（見落とし防止・2026-12-05 川崎様）
const emphTimeCls = dateTimeCls.replace("border border-switch-stone-border bg-white", "border-2 border-switch-teal bg-switch-teal-tint/20");
// クリエイティブガイド準拠: アクセントはティール（オレンジ不使用・2026-07-24）
const requiredMark = <span className="ml-1 text-[10px] font-bold text-switch-teal align-middle">*</span>;

export default function GuestRegisterForm() {
  const [lang, setLang] = useState<Lang>("ja");
  const [properties, setProperties] = useState<PropertyOption[] | null>(null);
  const [propertiesError, setPropertiesError] = useState(false);
  const [propertyId, setPropertyId] = useState("");
  // URL の p=（案内リンク・玄関端末のホーム画面）。一覧にある物件なら施設欄を固定する
  const [urlPropertyId, setUrlPropertyId] = useState("");
  const [kioskCountdown, setKioskCountdown] = useState(0);
  const [checkin, setCheckin] = useState("");
  const [checkout, setCheckout] = useState("");
  const [checkinTime, setCheckinTime] = useState("");
  const [checkoutTime, setCheckoutTime] = useState("");
  // 案内リンクの ci/co が両方そろっていた（事前ヒアリング物件ではこの日付を書き換えられない表示にする）
  const [datesFromLink, setDatesFromLink] = useState(false);
  const [guests, setGuests] = useState<GuestForm[]>([emptyGuest()]);
  const [bookingRef, setBookingRef] = useState("");
  // 追加の事前ヒアリング（対象物件だけ・予約ごとに 1 回）
  const [pre, setPre] = useState<PrecheckinInput>(blankPrecheckin());
  const [consent, setConsent] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [receiptId, setReceiptId] = useState("");
  // 圧縮中の写真キー（旅券 = "p0"〜 / 顔写真 = "f0"〜 / 身分証 = "i0"〜）
  const [photoBusy, setPhotoBusy] = useState<string | null>(null);
  // 写真欄ごとの失敗理由。ページ末尾のエラー欄はスマホだと写真ボタンから遠く、ゲストが気づけない（2026-10-08 に 5 回やり直し）
  const [photoErrors, setPhotoErrors] = useState<Record<string, string>>({});
  // 運営プレビュー（?preview=1 のときだけ）。送信と写真の受付（Drive の受付中フォルダへ書く）を止める
  const [preview, setPreview] = useState(false);
  // 共有端末の無操作リセット: 確認の残り秒数（0 = 確認を出していない）
  const [idleWarn, setIdleWarn] = useState(0);
  // 初期化のたびに入力欄を作り直す（ファイル入力は React の管理外で、前の人が撮った写真を保持し続けるため）
  const [formEpoch, setFormEpoch] = useState(0);
  const lastActivityRef = useRef(0);
  // カメラ（ファイル入力）を開いている間は無操作として数えない（開いた時刻・0 = 閉じている）
  const pickerOpenedAtRef = useRef(0);
  const busyRef = useRef(false);
  // 処理中の写真の数（写真欄は複数あり、photoBusy は最後に始めた 1 つしか表さない）と、画面を空に戻した回数
  const photosInFlightRef = useRef(0);
  const resetEpochRef = useRef(0);

  const t = T[lang];

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (isStaffPreview(params)) setPreview(true);
    const q = params.get("lang");
    if (q === "en" || (q !== "ja" && !navigator.language.startsWith("ja"))) setLang("en");
    const p = params.get("p");
    if (p) { setPropertyId(p); setUrlPropertyId(p); }
    // b = 予約番号（案内リンクに付与）。名簿と予約を 1 対 1 で突き合わせるため、そのまま送り返す。
    const b = params.get("b") || "";
    if (/^\d{5,12}$/.test(b)) setBookingRef(b);
    // 予約情報からのプリフィル（案内メッセージのリンクに付与: ci/co=宿泊日・n=人数・gn=代表者名）。
    // あくまで初期値＝ゲストは自由に編集できる。不正値は無視。
    const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
    const ci = params.get("ci") || "";
    const co = params.get("co") || "";
    if (DATE_RE.test(ci)) setCheckin(ci);
    if (DATE_RE.test(co) && (!DATE_RE.test(ci) || co > ci)) setCheckout(co);
    if (lockedStayDates(ci, co)) setDatesFromLink(true);
    const nRaw = params.get("n") || "";
    const n = /^\d{1,2}$/.test(nRaw) ? Number.parseInt(nRaw, 10) : NaN;
    // nc = お子様の人数（Beds24 の numChild 由来・任意）。大人カードの後ろにお子様カードを作る。
    const ncRaw = params.get("nc") || "";
    const ncParsed = /^\d{1,2}$/.test(ncRaw) ? Number.parseInt(ncRaw, 10) : 0;
    const gn = (params.get("gn") || "").trim().slice(0, 100);
    if ((Number.isFinite(n) && n >= 1) || gn) {
      const count = Number.isFinite(n) ? Math.min(Math.max(n, 1), MAX_GUESTS) : 1;
      const children = Math.min(Math.max(ncParsed, 0), count - 1); // 代表者は常に大人
      setGuests(() => {
        const arr = Array.from({ length: count }, (_, idx) => emptyGuest(idx >= count - children));
        if (gn) arr[0].name = gn;
        return arr;
      });
    }
  }, []);

  useEffect(() => {
    fetch("/api/guest-register/properties")
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((d) => setProperties(d.properties || []))
      .catch(() => setPropertiesError(true));
  }, []);

  const property = useMemo(
    () => properties?.find((p) => p.id === propertyId) || null,
    [properties, propertyId],
  );
  const lockedProperty = useMemo(() => resolveLockedProperty(urlPropertyId, properties), [urlPropertyId, properties]);
  // 玄関の共有端末で使う物件: カメラ撮影のみ・自動補完なし・送信後に空へ戻す・条例の記載事項を必須に
  const kiosk = isKioskProperty(property?.id);
  const ac = kiosk ? "off" : undefined;
  // オーナー様が出迎えのために事前ヒアリングを求める物件: 生年月日・性別・到着時刻・駐車場を必須に（職業・宿泊目的は任意）
  const extra = isExtraPrecheckinProperty(property?.id);
  // 条例で記載事項が増える物件: 生年月日・到着/出発時刻・（国外居住は）前泊地・行先地を必須に
  const ordinance = isOrdinanceProperty(property?.id);
  const timesRequired = kiosk || ordinance;
  const showOccupation = property?.type === "民泊" || extra;
  const occupationRequired = property?.type === "民泊";
  const datesLocked = extra && datesFromLink && !!checkin && !!checkout;

  // 共有端末では完了画面を一定時間で閉じて最初の画面に戻す（次の人に受付 ID や前の人の気配を残さない）
  useEffect(() => {
    if (!kiosk || !receiptId) return;
    if (kioskCountdown <= 0) { setReceiptId(""); return; }
    const id = window.setTimeout(() => setKioskCountdown((c) => c - 1), 1000);
    return () => window.clearTimeout(id);
  }, [kiosk, receiptId, kioskCountdown]);

  const nights = useMemo(() => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(checkin) || !/^\d{4}-\d{2}-\d{2}$/.test(checkout)) return 0;
    const n = Math.round((Date.parse(checkout) - Date.parse(checkin)) / 86_400_000);
    return Number.isFinite(n) ? n : 0;
  }, [checkin, checkout]);

  const updateGuest = useCallback((index: number, patch: Partial<GuestForm>) => {
    setGuests((prev) => prev.map((g, i) => (i === index ? { ...g, ...patch } : g)));
  }, []);

  // カード見出し・エラー文用のゲスト呼称（代表者 / 同行者 N / お子様 N・区分別連番）
  const guestLabels = useMemo(() => {
    let adults = 0;
    let children = 0;
    return guests.map((g, i) => {
      if (i === 0) return t.repBadge;
      if (extra) return g.isChild ? t.extraChildBadge(++children) : t.extraCompBadge(++adults);
      return g.isChild ? t.childBadge(++children) : t.compBadge(++adults);
    });
  }, [guests, t, extra]);

  // 国外居住なら国籍を問わずパスポート必須（2026-07-10 テンイチ指示）
  const needsPassport = (g: GuestForm) => g.jaResident === false;

  // 「すべての国・地域」は表示言語の呼び名で並べ替え（無国籍/その他は常に最後）
  const otherNationalities = useMemo(() => {
    const idx = lang === "en" ? 1 : 0;
    return [...OTHER_NATIONALITIES].sort((a, b) => a[idx].localeCompare(b[idx], lang === "en" ? "en" : "ja"));
  }, [lang]);

  // 旅券写しは判読性重視の 1600px/450KB・顔写真は本人確認できれば足りるので 1200px/300KB。
  // 縮小したらその場で Drive へ置き、フォームにはファイル ID だけ持つ。
  async function onPhotoChange(kind: PhotoKind, index: number, file: File | null) {
    if (preview) return;
    if (!file) return;
    // 共有端末で開始後に画面が空へ戻ったら（無操作リセット・送信後）、この写真の結果は次の人のカードに書かない
    const epoch = resetEpochRef.current;
    const stale = () => resetEpochRef.current !== epoch;
    photosInFlightRef.current += 1;
    try {
      await handlePhoto(kind, index, file, stale);
    } finally {
      photosInFlightRef.current -= 1;
    }
  }

  async function handlePhoto(kind: PhotoKind, index: number, file: File, stale: () => boolean) {
    setError("");
    const slot = `${kind === "passport" ? "p" : kind === "id" ? "i" : "f"}${index}`;
    // 共有端末はカメラ直接起動の入力（capture 属性つき）・それ以外はファイル選択。画面の申告として名簿の V 列に残す
    const method = kiosk ? "camera" : "file";
    const ageSec = photoAgeSec(file.lastModified, Date.now());
    setPhotoBusy(slot);
    setPhotoErrors((prev) => ({ ...prev, [slot]: "" }));
    const apply = (patch: Partial<GuestForm>) => { if (!stale()) updateGuest(index, patch); };
    const failSlot = (msg: string) => { if (stale()) return; setError(msg); setPhotoErrors((prev) => ({ ...prev, [slot]: msg })); };
    const clear = kind === "passport"
      ? { photoFileId: "", photoName: "", photoMethod: "" as const, photoAgeSec: -1 }
      : kind === "id"
        ? { idPhotoFileId: "", idPhotoName: "", idPhotoMethod: "" as const, idPhotoAgeSec: -1 }
        : { facePhotoFileId: "", facePhotoName: "", facePhotoMethod: "" as const, facePhotoAgeSec: -1 };
    const source = await readIntoMemory(file);
    if (!source) {
      apply(clear);
      failSlot(t.photoUnreadable);
      setPhotoBusy(null);
      reportFailure("read", "UNREADABLE", `${kind} ${file.type || "(no type)"} ${file.size}B`, bookingRef);
      return;
    }
    let compressed: File;
    try {
      // 身分証は旅券と同じく文字の判読性重視
      const r = kind === "passport" || kind === "id"
        ? await compressImage(source, 1600, 450_000, kind === "id" ? "id.jpg" : "passport.jpg")
        : await compressImage(source, 1200, 300_000, "face.jpg");
      compressed = r.file;
      if (!r.compressed) reportFailure("compress-fallback", "ORIGINAL_SENT", `${kind} ${source.type || "(no type)"} ${source.size}B`, bookingRef);
    } catch {
      apply(clear);
      failSlot(t.photoTooLarge);
      setPhotoBusy(null);
      reportFailure("compress", "TOO_LARGE", `${kind} ${file.type || "(no type)"} ${file.size}B`, bookingRef);
      return;
    }
    try {
      const fileId = await uploadPhoto(compressed, bookingRef);
      apply(kind === "passport"
        ? { photoFileId: fileId, photoName: file.name, photoMethod: method, photoAgeSec: ageSec }
        : kind === "id"
          ? { idPhotoFileId: fileId, idPhotoName: file.name, idPhotoMethod: method, idPhotoAgeSec: ageSec }
          : { facePhotoFileId: fileId, facePhotoName: file.name, facePhotoMethod: method, facePhotoAgeSec: ageSec });
    } catch (e) {
      apply(clear);
      failSlot(t.photoUploadFailed);
      reportFailure("upload", String((e as Error)?.message || e), `${kind} ${compressed.type} ${compressed.size}B (orig ${file.size}B)`, bookingRef);
    } finally {
      setPhotoBusy(null);
    }
  }

  function validate(): string | null {
    if (!property) return t.errProperty;
    if (nights < 1 || nights > 90) return t.errDates;
    if ((kiosk || extra) && !checkinTime) return t.errCheckinTime;
    if (kiosk && !checkoutTime) return t.errCheckoutTime;
    for (let i = 0; i < guests.length; i++) {
      const g = guests[i];
      const who = guestLabels[i];
      if (!g.name.trim()) return t.errName(who);
      if (g.jaResident === null) return t.errResidence(who);
      if (!g.nationality) return t.errNationality(who);
      if (!(i > 0 && g.sameAddress) && !g.address.trim()) return t.errAddress(who);
      if (extra && !g.birthDate) return t.errBirthDate(who);
      if (extra && !g.gender) return t.errGender(who);
      if (occupationRequired && !g.occupation.trim()) return t.errOccupation(who);
      if (!(i > 0 && g.sameContact) && !g.contact.trim()) return t.errContact(who);
      if (!g.facePhotoFileId) return t.errFacePhoto(who);
      if (needsKioskIdPhoto(kiosk, g) && !g.idPhotoFileId) return t.errIdPhoto(who);
      if (kiosk) {
        if (!g.age.trim()) return t.errAge(who);
        if (!g.prevStay.trim()) return t.errPrevStay(who);
        if (!g.nextDest.trim()) return t.errNextDest(who);
      }
      if (needsPassport(g)) {
        if (!g.passportNo.trim()) return t.errPassportNo(who);
        if (!g.photoFileId) return t.errPhoto(who);
      }
    }
    if (ordinance) {
      const m = missingOrdinanceField({ checkinTime, checkoutTime, guests });
      const who = m?.guest === undefined ? "" : guestLabels[m.guest];
      if (m?.field === "checkinTime") return t.errCheckinTime;
      if (m?.field === "checkoutTime") return t.errCheckoutTime;
      if (m?.field === "birthDate") return t.errBirthDate(who);
      if (m?.field === "prevStay") return t.errPrevStay(who);
      if (m?.field === "nextDest") return t.errNextDest(who);
    }
    if (extra) {
      if (!pre.parking) return t.errParking;
      if (pre.parking === "あり" && !pre.carModel.trim()) return t.errCarModel;
    }
    if (!consent) return t.errConsent;
    return null;
  }

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (preview) return;
    setError("");
    const validationError = validate();
    if (validationError) {
      setError(validationError);
      return;
    }
    setSubmitting(true);
    try {
      const rep = guests[0];
      const payload = {
        propertyId,
        checkin,
        checkout,
        checkinTime,
        checkoutTime,
        note: "", // 備考欄はUI廃止（API/名簿の列互換のため空文字を送る）
        bookingRef,
        guests: guests.map((g, i) => ({
          name: g.name,
          jaResident: g.jaResident === true,
          address: i > 0 && g.sameAddress ? rep.address : g.address,
          nationality: g.nationality,
          occupation: g.occupation,
          contact: i > 0 && g.sameContact ? rep.contact : g.contact,
          passportNo: g.jaResident === false ? g.passportNo : "", // 国内住所ありはパスポート情報を送らない（欄も非表示）
          gender: g.gender,
          age: g.age,
          prevStay: g.prevStay,
          nextDest: g.nextDest,
          photoFileId: g.jaResident === false ? g.photoFileId : "",
          facePhotoFileId: g.facePhotoFileId,
          photoMethod: g.jaResident === false ? g.photoMethod : "",
          photoAgeSec: g.jaResident === false ? g.photoAgeSec : -1,
          facePhotoMethod: g.facePhotoMethod,
          facePhotoAgeSec: g.facePhotoAgeSec,
          // 身分証は共有端末モード×国内住所ありのときだけ送る（国外居住に切り替えた人の写真は送らない）
          idPhotoFileId: needsKioskIdPhoto(kiosk, g) ? g.idPhotoFileId : "",
          idPhotoMethod: needsKioskIdPhoto(kiosk, g) ? g.idPhotoMethod : "",
          idPhotoAgeSec: needsKioskIdPhoto(kiosk, g) ? g.idPhotoAgeSec : -1,
          ...(extra || ordinance ? { birthDate: g.birthDate } : {}),
        })),
        ...(extra ? { precheckin: pre } : {}),
        // 画面をどう開いたか（?p= で施設が固定 / 一覧から選択）。名簿の W 列に残す記録（申告であって証明ではない）
        entry: lockedProperty ? "fixed-url" : "list",
      };
      const res = await fetch("/api/guest-register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ payload, website: (document.getElementById("gr-website") as HTMLInputElement)?.value || "" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setError(data.error || t.errSubmit);
        reportFailure("submit", data.error || `HTTP ${res.status}`, "", bookingRef);
        return;
      }
      setReceiptId(data.receiptId || "OK");
      if (kiosk) {
        // 共有端末: 送った内容を画面の状態から即座に消す（戻る操作や次の人に前の人の入力が残らないように）
        clearAll();
        setKioskCountdown(20);
      }
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (e) {
      setError(t.errSubmit);
      reportFailure("submit", String((e as Error)?.message || e), "fetch threw", bookingRef);
    } finally {
      setSubmitting(false);
    }
  }

  // 送信後・無操作リセットの共通の初期化（施設と表示言語は残す）。消す項目は blankRegisterFields() が正本
  function clearAll() {
    const blank = blankRegisterFields();
    setGuests(blank.guests);
    setConsent(blank.consent);
    setError("");
    setPhotoErrors({});
    // 共有端末では次の人が別の予約なので、リンクの予約番号（b=）も引き継がない
    setBookingRef(blank.bookingRef);
    setCheckin(blank.checkin);
    setCheckout(blank.checkout);
    setCheckinTime(blank.checkinTime);
    setCheckoutTime(blank.checkoutTime);
    setPre(blankPrecheckin());
    setIdleWarn(0);
    setFormEpoch((n) => n + 1);
    resetEpochRef.current += 1;
  }

  // 共有端末の無操作リセット: 入力が 1 文字でもある状態で 3 分操作が無ければ確認を出し、30 秒反応が無ければ空に戻す。
  // 送信中・写真のアップロード中・カメラを開いている間は数えない。
  busyRef.current = submitting || photoBusy !== null;
  const dirty = hasEnteredData({ checkin, checkout, checkinTime, checkoutTime, bookingRef, consent, guests });
  const idleArmed = kiosk && !preview && !receiptId && dirty;
  const clearAllRef = useRef(clearAll);
  clearAllRef.current = clearAll;
  useEffect(() => {
    if (!idleArmed) { setIdleWarn(0); return; }
    const mark = () => {
      // スリープ等でタイマーが止まっていた間に期限が切れていたら、操作時刻を更新する前に空へ戻す
      // （復帰直後の focus やタップで前の人の入力が残らないように）
      const { phase } = kioskIdleTick(Date.now(), {
        lastActivity: lastActivityRef.current, pickerOpenedAt: pickerOpenedAtRef.current, busy: busyRef.current || photosInFlightRef.current > 0,
      });
      if (phase.phase === "expired") { clearAllRef.current(); window.scrollTo({ top: 0 }); return; }
      lastActivityRef.current = Date.now();
      pickerOpenedAtRef.current = 0;
    };
    // cancel = カメラを閉じた（対応ブラウザのみ）・focus = カメラから画面に戻った。どちらもカメラを開いた状態を解く
    const events = ["pointerdown", "touchstart", "keydown", "input", "change", "scroll", "wheel", "cancel", "focus"] as const;
    for (const ev of events) window.addEventListener(ev, mark, { capture: true, passive: true });
    lastActivityRef.current = Date.now();
    const id = window.setInterval(() => {
      const { phase: p, lastActivity } = kioskIdleTick(Date.now(), {
        lastActivity: lastActivityRef.current, pickerOpenedAt: pickerOpenedAtRef.current, busy: busyRef.current || photosInFlightRef.current > 0,
      });
      lastActivityRef.current = lastActivity;
      if (p.phase === "active") setIdleWarn(0);
      else if (p.phase === "warn") setIdleWarn(p.secondsLeft);
      else { clearAllRef.current(); window.scrollTo({ top: 0 }); }
    }, 1000);
    return () => {
      for (const ev of events) window.removeEventListener(ev, mark, { capture: true });
      window.clearInterval(id);
    };
  }, [idleArmed]);

  function onPickerOpen(e: React.MouseEvent<HTMLInputElement>) {
    (e.target as HTMLInputElement).value = "";
    pickerOpenedAtRef.current = Date.now();
  }
  function onPickerClosed() {
    pickerOpenedAtRef.current = 0;
    lastActivityRef.current = Date.now();
  }

  function resetForNext() {
    if (kiosk) {
      clearAll();
    } else {
      setGuests([emptyGuest()]);
      setConsent(false);
      setError("");
    }
    setKioskCountdown(0);
    setReceiptId("");
  }

  const langToggle = (
    <div className="inline-flex rounded-pill border border-white/25 overflow-hidden text-[12px] font-semibold tracking-wide">
      {(["ja", "en"] as Lang[]).map((l) => (
        <button
          key={l}
          type="button"
          onClick={() => setLang(l)}
          className={`w-16 min-h-[44px] text-center transition-colors ${lang === l ? "bg-white text-switch-charcoal" : "text-white/70 hover:text-white"}`}
        >
          {l === "ja" ? "日本語" : "EN"}
        </button>
      ))}
    </div>
  );

  const sectionHead = (num: string, title: string) => (
    <div className="flex items-baseline gap-3 mb-5">
      <span className="font-mono-editorial text-[11px] tracking-ticker text-switch-teal-deep/70">{num}</span>
      <h2 className="text-[20px] sm:text-[22px] font-bold text-switch-charcoal tracking-tight">{title}</h2>
      <span className="flex-1 h-px bg-switch-stone-border translate-y-[-4px]" />
    </div>
  );

  const checkinTimeField = extra ? (
    <>
      <label htmlFor="gr-checkin-time" className={`${labelCls} font-bold`}>
        {t.checkinTime}
        <span className="ml-1.5 inline-block rounded-pill bg-switch-teal px-2 py-0.5 text-[10px] font-bold text-white align-middle">{t.requiredBadge}</span>
      </label>
      <input id="gr-checkin-time" type="time" value={checkinTime} onChange={(e) => setCheckinTime(e.target.value)} className={emphTimeCls} />
    </>
  ) : (
    <>
      <label htmlFor="gr-checkin-time" className={labelCls}>{t.checkinTime}{timesRequired ? requiredMark : <span className="whitespace-nowrap font-normal text-switch-gray-mid">{t.timeOptional}</span>}</label>
      <input id="gr-checkin-time" type="time" value={checkinTime} onChange={(e) => setCheckinTime(e.target.value)} className={dateTimeCls} />
    </>
  );
  const checkoutTimeField = (
    <>
      <label htmlFor="gr-checkout-time" className={labelCls}><span className="whitespace-nowrap text-[12px] tracking-tight sm:text-[13px] sm:tracking-normal">{t.checkoutTime}</span>{timesRequired ? requiredMark : <span className="whitespace-nowrap font-normal text-switch-gray-mid">{t.timeOptional}</span>}</label>
      <input id="gr-checkout-time" type="time" value={checkoutTime} onChange={(e) => setCheckoutTime(e.target.value)} className={dateTimeCls} />
    </>
  );

  return (
    <div className="min-h-screen bg-switch-cloud">
      {/* ヘッダーバンド */}
      <header className="bg-switch-charcoal">
        <div className="max-w-2xl mx-auto px-5 py-5 flex items-center justify-between gap-4">
          {/* 公式ロゴ（黒PNGを invert で白表示・ダーク背景用）。事前ヒアリング物件は物件名が主役なので小さく添える */}
          <img src="/images/switch/logo-lockup.png" alt="SEKAI STAY" className={`${extra ? "h-[14px] opacity-70" : "h-[22px]"} w-auto invert shrink-0`} />
          {langToggle}
        </div>
        <div className="max-w-2xl mx-auto px-5 pb-10 pt-2">
          <p className="font-mono-editorial text-[10px] tracking-ticker text-switch-teal-bright mb-3">{t.eyebrow}</p>
          {extra && property ? (
            <>
              <h1 data-testid="gr-property-title" className="text-[26px] sm:text-[32px] font-bold text-white tracking-tight leading-snug">
                {lang === "en" && property.nameEn ? property.nameEn : property.name}
              </h1>
              <p className="mt-1 mb-4 text-[12px] text-white/55 tracking-wide">{t.operatedBy}</p>
              <p className="text-[16px] sm:text-[18px] font-semibold text-white/90 mb-3">{t.title}</p>
            </>
          ) : (
            <h1 className="text-[26px] sm:text-[32px] font-bold text-white tracking-tight leading-snug mb-3">{t.title}</h1>
          )}
          <p className="text-[14px] sm:text-[15px] leading-[1.9] text-white/70 max-w-xl">{t.lede.map((part, k) => <span key={k} className="inline-block">{part}</span>)}</p>
        </div>
      </header>

      {preview && <StaffPreviewBanner title={t.previewBanner} />}

      <main className="max-w-2xl mx-auto px-5 py-10 pb-20">
        {receiptId ? (
          <div className="bg-white border border-switch-gray-pale rounded-switch-lg shadow-switch-card p-8 sm:p-10 text-center">
            <div className="mx-auto w-14 h-14 rounded-full bg-switch-teal-tint flex items-center justify-center mb-5">
              <svg width="26" height="26" viewBox="0 0 24 24" fill="none" className="text-switch-teal">
                <path d="M20 6L9 17l-5-5" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </div>
            <h2 className="text-[22px] font-bold text-switch-charcoal mb-2">{t.successTitle}</h2>
            <p className="text-[14px] text-switch-gray-dark leading-[1.9] mb-6">{t.successBody}</p>
            <div className="inline-block bg-switch-stone-01 border border-switch-gray-pale rounded-switch-md px-5 py-3 mb-6">
              <span className="block font-mono-editorial text-[10px] tracking-ticker text-switch-gray-mid mb-1">{t.receiptId}</span>
              <span className="font-mono-editorial text-[16px] font-bold text-switch-teal-deep">{receiptId}</span>
            </div>
            <p className="text-[13px] text-switch-gray-mid leading-[1.8] mb-6">{kiosk ? t.kioskAutoBack(kioskCountdown) : t.successMore}</p>
            <button
              type="button"
              onClick={resetForNext}
              className="rounded-switch-md border border-switch-stone-border bg-white px-6 py-3 text-[14px] font-semibold text-switch-charcoal hover:bg-switch-stone-over transition-colors"
            >
              {kiosk ? t.kioskNext : t.registerMore}
            </button>
          </div>
        ) : (
          <form key={formEpoch} onSubmit={onSubmit} noValidate autoComplete={ac}>
            {/* honeypot */}
            <input id="gr-website" type="text" name="website" tabIndex={-1} autoComplete="off" className="hidden" aria-hidden="true" />

            {/* 01 ご宿泊情報 */}
            <section className="bg-white border border-switch-gray-pale rounded-switch-lg shadow-switch-card p-6 sm:p-8 mb-6">
              {sectionHead("01", t.sec1)}
              <div className="space-y-5">
                <div>
                  <label htmlFor="gr-property" className={labelCls}>{t.property}{requiredMark}</label>
                  {lockedProperty ? (
                    <div id="gr-property" className={`${inputCls} bg-switch-stone-01`} aria-readonly="true">
                      {lang === "en" && lockedProperty.nameEn ? lockedProperty.nameEn : lockedProperty.name}
                    </div>
                  ) : urlPropertyId && properties === null && !propertiesError ? (
                    <div className={`${inputCls} bg-switch-stone-01 text-switch-gray-mid`}>{t.propertyLoading}</div>
                  ) : (
                  <select
                    id="gr-property"
                    value={propertyId}
                    onChange={(e) => setPropertyId(e.target.value)}
                    className={inputCls}
                  >
                    <option value="">
                      {propertiesError ? t.propertyError : properties === null ? t.propertyLoading : t.propertyPlaceholder}
                    </option>
                    {(properties || []).map((p) => (
                      <option key={p.id} value={p.id}>
                        {lang === "en" && p.nameEn ? p.nameEn : p.name}
                      </option>
                    ))}
                  </select>
                  )}
                </div>
                {datesLocked ? (
                  <>
                    <div>
                      <p className={labelCls}>{t.stayDates}</p>
                      <div data-testid="gr-stay-dates" className={`${inputCls} bg-switch-stone-01`} aria-readonly="true">
                        {t.fmtDate(checkin)} → {t.fmtDate(checkout)}
                        <span className="ml-2 font-semibold text-switch-teal-deep">{t.nights(nights)}</span>
                      </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-5 sm:gap-4 items-end [&>*]:min-w-0">
                      <div>{checkinTimeField}</div>
                      <div>{checkoutTimeField}</div>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="grid grid-cols-2 gap-3 sm:gap-4 items-end [&>*]:min-w-0">
                      <div>
                        <label htmlFor="gr-checkin" className={labelCls}>{t.checkin}{requiredMark}</label>
                        <input id="gr-checkin" type="date" value={checkin} onChange={(e) => setCheckin(e.target.value)} className={dateTimeCls} />
                      </div>
                      <div>{checkinTimeField}</div>
                    </div>
                    <div className="grid grid-cols-2 gap-3 sm:gap-4 items-end [&>*]:min-w-0">
                      <div>
                        <label htmlFor="gr-checkout" className={labelCls}>{t.checkout}{requiredMark}</label>
                        <input id="gr-checkout" type="date" value={checkout} min={checkin || undefined} onChange={(e) => setCheckout(e.target.value)} className={dateTimeCls} />
                      </div>
                      <div>{checkoutTimeField}</div>
                    </div>
                  </>
                )}
                {nights > 0 && !datesLocked && (
                  <p className="text-[12px] text-switch-teal-deep font-semibold">{t.nights(nights)}</p>
                )}
              </div>
            </section>

            {/* 02 宿泊者情報（ゲスト毎に独立カード・見出しは1人目のカード内・代表者以外は削除可／末尾に追加可） */}
            <section className="mb-6">
              <div className="space-y-5">
                {guests.map((g, i) => (
                  <div key={i} className="bg-white border border-switch-gray-pale rounded-switch-lg shadow-switch-card p-6 sm:p-8">
                    {i === 0 && (
                      <>
                        {sectionHead("02", t.sec2)}
                        <p className={extra ? "text-[13px] font-semibold text-switch-charcoal leading-[1.8] -mt-2 mb-6" : "text-[13px] text-switch-gray-mid leading-[1.8] -mt-2 mb-6"}>{extra ? t.extraGuestNote : t.guestNote}</p>
                      </>
                    )}
                    <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                      <span className={`inline-block rounded-pill px-3 py-1 text-[11px] font-bold tracking-wide ${i === 0 ? "bg-switch-teal-deep text-white" : g.isChild ? "bg-switch-stone-01 text-switch-gray-dark border border-switch-gray-pale" : "bg-switch-teal-tint text-switch-teal-deep"}`}>
                        {guestLabels[i]}
                      </span>
                      {/* 区分は予約情報(nc)からの決めつけ（代表者は常に大人）。代表者以外はカードを削除できる */}
                      {i > 0 && (
                        <button
                          type="button"
                          onClick={() => setGuests((prev) => prev.filter((_, j) => j !== i))}
                          className="text-[12px] text-switch-gray-mid hover:text-danger underline underline-offset-2"
                        >
                          {t.removeGuest}
                        </button>
                      )}
                    </div>

                    <div className="space-y-4">
                      <div>
                        <label className={labelCls}>{t.name}{requiredMark}</label>
                        <input type="text" autoComplete={ac} autoCorrect={ac} spellCheck={kiosk ? false : undefined} value={g.name} maxLength={100} placeholder={t.namePh}
                          onChange={(e) => updateGuest(i, { name: e.target.value })} className={inputCls} />
                        <p className="mt-1 text-[12px] text-switch-gray-mid">{t.nameHint}</p>
                      </div>

                      <div className="grid sm:grid-cols-2 gap-4">
                        <div>
                          <label className={labelCls}>{t.residence}{requiredMark}</label>
                          <div className="space-y-1.5">
                            {([true, false] as const).map((v) => (
                              <label key={String(v)} className="flex items-center gap-2.5 rounded-switch-md border border-switch-stone-border bg-white px-3.5 py-2.5 cursor-pointer has-[:checked]:border-switch-teal has-[:checked]:bg-switch-teal-tint/40 transition-colors">
                                <input
                                  type="radio"
                                  name={`residence-${i}`}
                                  checked={g.jaResident === v}
                                  onChange={() => updateGuest(i, { jaResident: v })}
                                  className="accent-[#167B81]"
                                />
                                <span className="text-[13px] text-switch-charcoal">{v ? t.residenceJa : t.residenceAbroad}</span>
                              </label>
                            ))}
                          </div>
                        </div>
                        <div>
                          <label className={labelCls}>{t.nationality}{requiredMark}</label>
                          <select value={g.nationality} onChange={(e) => updateGuest(i, { nationality: e.target.value })} className={inputCls}>
                            <option value="">{t.nationalityPh}</option>
                            <optgroup label={t.natFrequent}>
                              {FREQUENT_NATIONALITIES.map(([ja, en]) => (
                                <option key={ja} value={ja}>{lang === "en" ? en : ja}</option>
                              ))}
                            </optgroup>
                            <optgroup label={t.natAll}>
                              {otherNationalities.map(([ja, en]) => (
                                <option key={ja} value={ja}>{lang === "en" ? en : ja}</option>
                              ))}
                              {FALLBACK_NATIONALITIES.map(([ja, en]) => (
                                <option key={ja} value={ja}>{lang === "en" ? en : ja}</option>
                              ))}
                            </optgroup>
                          </select>
                        </div>
                      </div>

                      <div>
                        <div className="flex items-center justify-between mb-1.5">
                          <label className="text-[13px] font-semibold text-switch-charcoal">{t.address}{requiredMark}</label>
                          {i > 0 && (
                            <label className="flex items-center gap-1.5 text-[12px] text-switch-gray-mid cursor-pointer">
                              <input type="checkbox" checked={g.sameAddress} className="accent-[#167B81]"
                                onChange={(e) => updateGuest(i, { sameAddress: e.target.checked })} />
                              {t.sameAsRep}
                            </label>
                          )}
                        </div>
                        {!(i > 0 && g.sameAddress) && (
                          <input type="text" autoComplete={ac} autoCorrect={ac} spellCheck={kiosk ? false : undefined} value={g.address} maxLength={300} placeholder={t.addressPh}
                            onChange={(e) => updateGuest(i, { address: e.target.value })} className={inputCls} />
                        )}
                      </div>

                      <div className="grid sm:grid-cols-2 gap-4">
                        {showOccupation && (
                          <div>
                            <label className={labelCls}>{t.occupation}{occupationRequired ? requiredMark : <span className="whitespace-nowrap font-normal text-switch-gray-mid">{t.timeOptional}</span>}</label>
                            <input type="text" autoComplete={ac} autoCorrect={ac} spellCheck={kiosk ? false : undefined} value={g.occupation} maxLength={100} placeholder={t.occupationPh}
                              onChange={(e) => updateGuest(i, { occupation: e.target.value })} className={inputCls} />
                          </div>
                        )}
                        <div className={showOccupation ? "" : "sm:col-span-2"}>
                          <div className="flex items-center justify-between mb-1.5">
                            <label className="text-[13px] font-semibold text-switch-charcoal">{t.contact}{requiredMark}</label>
                            {i > 0 && (
                              <label className="flex items-center gap-1.5 text-[12px] text-switch-gray-mid cursor-pointer">
                                <input type="checkbox" checked={g.sameContact} className="accent-[#167B81]"
                                  onChange={(e) => updateGuest(i, { sameContact: e.target.checked })} />
                                {t.sameAsRep}
                              </label>
                            )}
                          </div>
                          {!(i > 0 && g.sameContact) && (
                            <input type="text" autoComplete={ac} autoCorrect={ac} spellCheck={kiosk ? false : undefined} value={g.contact} maxLength={200} placeholder={t.contactPh}
                              onChange={(e) => updateGuest(i, { contact: e.target.value })} className={inputCls} />
                          )}
                        </div>
                      </div>

                      {/* 顔写真は居住地・国籍を問わず全ゲスト必須（本人確認用・2026-07-24） */}
                      <div>
                        <label className={labelCls}>{t.facePhotoLabel}{requiredMark}</label>
                        <p className="text-[11.5px] text-switch-gray-mid leading-relaxed mb-2">{t.facePhotoWhy}</p>
                        <label className={`inline-flex items-center gap-2 rounded-switch-md border px-4 py-2.5 text-[13px] font-semibold cursor-pointer transition-colors ${g.facePhotoFileId ? "border-switch-teal bg-switch-teal-tint text-switch-teal-deep" : "border-switch-stone-border bg-white text-switch-charcoal hover:bg-switch-stone-over"}${preview ? " pointer-events-none opacity-60" : ""}`}>
                          <input
                            type="file"
                            accept="image/*"
                            className="hidden"
                            disabled={preview}
                            onClick={onPickerOpen}
                            capture={kiosk ? "user" : undefined}
                            onChange={(e) => { onPickerClosed(); onPhotoChange("face", i, e.target.files?.[0] || null); }}
                          />
                          {photoBusy === `f${i}` ? t.photoUploading : g.facePhotoFileId ? `✓ ${t.photoAttached}` : kiosk ? t.photoCamera : t.photoSelect}
                        </label>
                        {photoErrors[`f${i}`] && <p className="mt-2 text-[12px] text-danger leading-relaxed" role="alert">{photoErrors[`f${i}`]}</p>}
                        {g.facePhotoFileId && (
                          <div className="mt-1 flex items-center gap-1 text-[12px] text-switch-gray-mid">
                            <span className="min-w-0 break-all">{g.facePhotoName}</span>
                            <button
                              type="button"
                              onClick={() => updateGuest(i, { facePhotoFileId: "", facePhotoName: "", facePhotoMethod: "", facePhotoAgeSec: -1 })}
                              className="shrink-0 min-h-[44px] px-2 underline underline-offset-2 hover:text-danger"
                            >
                              {t.photoRemove}
                            </button>
                          </div>
                        )}
                        <p className="mt-1.5 text-[12px] text-switch-gray-mid">{t.facePhotoHint}</p>
                        {preview && <p className="mt-1 text-[12px] text-amber-900">{t.previewNoPhoto}</p>}
                      </div>

                      {/* 身分証欄は玄関の共有端末モード×国内住所ありの時だけ表示（背面カメラでその場撮影のみ・2026-11-12） */}
                      {needsKioskIdPhoto(kiosk, g) && (
                      <div className="rounded-switch-md border p-4 sm:p-5 border-switch-teal/35 bg-switch-teal-tint/40">
                        <label className={labelCls}>{t.idPhotoLabel}{requiredMark}</label>
                        <p className="text-[11.5px] text-switch-gray-mid leading-relaxed mb-2">{t.idPhotoWhy}</p>
                        <p className="text-[12px] font-semibold text-amber-900 leading-relaxed mb-3">{t.idPhotoMyNumber}</p>
                        <label className={`inline-flex items-center gap-2 rounded-switch-md border px-4 py-2.5 text-[13px] font-semibold cursor-pointer transition-colors ${g.idPhotoFileId ? "border-switch-teal bg-switch-teal-tint text-switch-teal-deep" : "border-switch-stone-border bg-white text-switch-charcoal hover:bg-switch-stone-over"}${preview ? " pointer-events-none opacity-60" : ""}`}>
                          <input
                            type="file"
                            accept="image/*"
                            className="hidden"
                            disabled={preview}
                            onClick={onPickerOpen}
                            capture="environment"
                            data-testid={`id-photo-${i}`}
                            onChange={(e) => { onPickerClosed(); onPhotoChange("id", i, e.target.files?.[0] || null); }}
                          />
                          {photoBusy === `i${i}` ? t.photoUploading : g.idPhotoFileId ? `✓ ${t.photoAttached}` : t.photoCamera}
                        </label>
                        {photoErrors[`i${i}`] && <p className="mt-2 text-[12px] text-danger leading-relaxed" role="alert">{photoErrors[`i${i}`]}</p>}
                        {g.idPhotoFileId && (
                          <div className="mt-1 flex items-center gap-1 text-[12px] text-switch-gray-mid">
                            <span className="min-w-0 break-all">{g.idPhotoName}</span>
                            <button
                              type="button"
                              onClick={() => updateGuest(i, { idPhotoFileId: "", idPhotoName: "", idPhotoMethod: "", idPhotoAgeSec: -1 })}
                              className="shrink-0 min-h-[44px] px-2 underline underline-offset-2 hover:text-danger"
                            >
                              {t.photoRemove}
                            </button>
                          </div>
                        )}
                        <p className="mt-1.5 text-[12px] text-switch-gray-mid">{t.idPhotoHint}</p>
                        {preview && <p className="mt-1 text-[12px] text-amber-900">{t.previewNoPhoto}</p>}
                      </div>
                      )}

                      {/* パスポート欄は国外居住を選んだ時だけ表示（国内住所ありは法定不要）。表示時は国籍を問わず必須 */}
                      {g.jaResident === false && (
                      <div className="rounded-switch-md border p-4 sm:p-5 border-switch-teal/35 bg-switch-teal-tint/40">
                        <p className="text-[13px] font-bold text-switch-charcoal mb-1">{t.passportTitle}</p>
                        <p className="text-[11.5px] text-switch-gray-mid leading-relaxed mb-4">{t.passportWhy}</p>
                        <div className="space-y-4">
                          <div>
                            <label className={labelCls}>{t.passportNo}{requiredMark}</label>
                            <input type="text" autoComplete={ac} autoCorrect={ac} spellCheck={kiosk ? false : undefined} value={g.passportNo} maxLength={30} placeholder="XX1234567"
                              onChange={(e) => updateGuest(i, { passportNo: e.target.value })} className={inputCls} />
                          </div>
                          <div>
                            <label className={labelCls}>{t.passportPhoto}{requiredMark}</label>
                            <label className={`inline-flex items-center gap-2 rounded-switch-md border px-4 py-2.5 text-[13px] font-semibold cursor-pointer transition-colors ${g.photoFileId ? "border-switch-teal bg-switch-teal-tint text-switch-teal-deep" : "border-switch-stone-border bg-white text-switch-charcoal hover:bg-switch-stone-over"}${preview ? " pointer-events-none opacity-60" : ""}`}>
                              <input
                                type="file"
                                accept="image/*"
                                className="hidden"
                                disabled={preview}
                                onClick={onPickerOpen}
                                capture={kiosk ? "environment" : undefined}
                                onChange={(e) => { onPickerClosed(); onPhotoChange("passport", i, e.target.files?.[0] || null); }}
                              />
                              {photoBusy === `p${i}` ? t.photoUploading : g.photoFileId ? `✓ ${t.photoAttached}` : kiosk ? t.photoCamera : t.photoSelect}
                            </label>
                            {photoErrors[`p${i}`] && <p className="mt-2 text-[12px] text-danger leading-relaxed" role="alert">{photoErrors[`p${i}`]}</p>}
                            {g.photoFileId && (
                              <div className="mt-1 flex items-center gap-1 text-[12px] text-switch-gray-mid">
                                <span className="min-w-0 break-all">{g.photoName}</span>
                                <button
                                  type="button"
                                  onClick={() => updateGuest(i, { photoFileId: "", photoName: "", photoMethod: "", photoAgeSec: -1 })}
                                  className="shrink-0 min-h-[44px] px-2 underline underline-offset-2 hover:text-danger"
                                >
                                  {t.photoRemove}
                                </button>
                              </div>
                            )}
                            <p className="mt-1.5 text-[12px] text-switch-gray-mid">{t.photoHint}</p>
                            {preview && <p className="mt-1 text-[12px] text-amber-900">{t.previewNoPhoto}</p>}
                          </div>
                        </div>
                      </div>
                      )}

                      {ordinance && !extra && (
                        <div>
                          <label htmlFor={`gr-birth-${i}`} className={labelCls}>{t.birthDate}{requiredMark}</label>
                          <input id={`gr-birth-${i}`} type="date" value={g.birthDate} min="1900-01-01" max={new Date().toISOString().slice(0, 10)}
                            onChange={(e) => updateGuest(i, { birthDate: e.target.value })} className={dateTimeCls} />
                        </div>
                      )}

                      {/* 必須になる人（国外居住）には、折りたたみの「任意」欄でなくここに出す */}
                      {ordinance && g.jaResident === false && (
                        <div className="grid sm:grid-cols-2 gap-4">
                          <div>
                            <label htmlFor={`gr-prev-${i}`} className={labelCls}>{t.prevStay}{requiredMark}</label>
                            <input id={`gr-prev-${i}`} type="text" value={g.prevStay} maxLength={100} placeholder={t.prevStayPh}
                              onChange={(e) => updateGuest(i, { prevStay: e.target.value })} className={inputCls} />
                          </div>
                          <div>
                            <label htmlFor={`gr-next-${i}`} className={labelCls}>{t.nextDest}{requiredMark}</label>
                            <input id={`gr-next-${i}`} type="text" value={g.nextDest} maxLength={100} placeholder={t.nextDestPh}
                              onChange={(e) => updateGuest(i, { nextDest: e.target.value })} className={inputCls} />
                          </div>
                        </div>
                      )}

                      {extra && (
                        <div className="grid grid-cols-2 gap-3 sm:gap-4 items-end [&>*]:min-w-0">
                          <div>
                            <label htmlFor={`gr-birth-${i}`} className={labelCls}>{t.birthDate}{requiredMark}</label>
                            <input id={`gr-birth-${i}`} type="date" value={g.birthDate} min="1900-01-01" max={new Date().toISOString().slice(0, 10)}
                              onChange={(e) => updateGuest(i, { birthDate: e.target.value })} className={dateTimeCls} />
                          </div>
                          <div>
                            <label htmlFor={`gr-gender-${i}`} className={labelCls}>{t.gender}{requiredMark}</label>
                            <select id={`gr-gender-${i}`} value={g.gender} onChange={(e) => updateGuest(i, { gender: e.target.value })} className={inputCls}>
                              <option value="">{t.genderPh}</option>
                              {t.genderOptions.map((v, gi) => v && (
                                <option key={gi} value={v}>{t.genderLabels[gi]}</option>
                              ))}
                            </select>
                          </div>
                        </div>
                      )}

                      {extra && i === 0 && (
                        <div data-testid="gr-precheckin" className="rounded-switch-md border border-switch-teal/40 bg-switch-teal-tint/30 px-4 py-4 space-y-4">
                          <p className="text-[13px] font-semibold text-switch-charcoal">{t.preTitle}</p>
                          <div>
                            <p className={labelCls}>{t.parking}{requiredMark}</p>
                            <div className="space-y-2">
                              <label className="flex flex-wrap items-center gap-x-2.5 gap-y-2 rounded-switch-md border border-switch-stone-border bg-white px-3.5 py-2.5 cursor-pointer has-[:checked]:border-switch-teal has-[:checked]:bg-switch-teal-tint/40 transition-colors">
                                <input type="radio" name="gr-parking" checked={pre.parking === "あり"}
                                  onChange={() => setPre((p) => ({ ...p, parking: "あり" }))} className="accent-[#167B81]" />
                                <span className="text-[13px] text-switch-charcoal">{t.parkingYes}</span>
                                <span className="flex min-w-0 flex-1 basis-[12rem] items-center gap-2 text-[13px] text-switch-charcoal">
                                  <span className="shrink-0">（{t.carModel}{pre.parking === "あり" && requiredMark}:</span>
                                  <input id="gr-car-model" type="text" value={pre.carModel} maxLength={100} placeholder={t.carModelPh} aria-label={t.carModel}
                                    onChange={(e) => setPre((p) => ({ ...p, parking: "あり", carModel: e.target.value }))}
                                    className={`${inputCls} min-w-0 py-2 text-[14px]`} />
                                  <span className="shrink-0">）</span>
                                </span>
                              </label>
                              <label className="flex items-center gap-2.5 rounded-switch-md border border-switch-stone-border bg-white px-3.5 py-2.5 cursor-pointer has-[:checked]:border-switch-teal has-[:checked]:bg-switch-teal-tint/40 transition-colors">
                                <input type="radio" name="gr-parking" checked={pre.parking === "なし"}
                                  onChange={() => setPre((p) => ({ ...p, parking: "なし" }))} className="accent-[#167B81]" />
                                <span className="text-[13px] text-switch-charcoal">{t.parkingNo}</span>
                              </label>
                            </div>
                            <p className="mt-2 text-[12px] text-switch-gray-dark leading-[1.7]">{t.parkingNote}</p>
                          </div>
                          <div>
                            <p className={labelCls}>
                              {t.purpose}<span className="whitespace-nowrap font-normal text-switch-gray-mid">{t.timeOptional}{t.purposeMulti}</span>
                            </p>
                            <div className="grid sm:grid-cols-2 gap-2">
                              {PURPOSE_VALUES.map((v, pi) => (
                                <label key={v} className="flex items-center gap-2.5 rounded-switch-md border border-switch-stone-border bg-white px-3.5 py-2.5 cursor-pointer has-[:checked]:border-switch-teal has-[:checked]:bg-switch-teal-tint/40 transition-colors">
                                  <input type="checkbox" checked={pre.purposes.includes(v)} className="accent-[#167B81]"
                                    onChange={(e) => setPre((p) => ({
                                      ...p,
                                      purposes: PURPOSE_VALUES.filter((x) => (x === v ? e.target.checked : p.purposes.includes(x))),
                                    }))} />
                                  <span className="text-[13px] text-switch-charcoal">{t.purposeLabels[pi]}</span>
                                </label>
                              ))}
                            </div>
                          </div>
                          {pre.purposes.includes("その他") && (
                            <div>
                              <label htmlFor="gr-purpose-other" className={labelCls}>{t.purposeOther}<span className="whitespace-nowrap font-normal text-switch-gray-mid">{t.timeOptional}</span></label>
                              <input id="gr-purpose-other" type="text" value={pre.purposeOther} maxLength={100} placeholder={t.purposeOtherPh}
                                onChange={(e) => setPre((p) => ({ ...p, purposeOther: e.target.value }))} className={inputCls} />
                            </div>
                          )}
                        </div>
                      )}

                      {property?.type === "旅館業" && (
                        <details open={kiosk || undefined} className="rounded-switch-md border border-switch-gray-pale bg-switch-stone-01 px-4 py-3">
                          <summary className="-my-3 py-3 text-[13px] font-semibold text-switch-gray-dark cursor-pointer select-none">{kiosk ? t.kioskOptionalTitle : t.optionalTitle}</summary>
                          <div className="grid sm:grid-cols-2 gap-4 pt-4">
                            {!extra && (
                            <div>
                              <label className={labelCls}>{t.gender}</label>
                              <select value={g.gender} onChange={(e) => updateGuest(i, { gender: e.target.value })} className={inputCls}>
                                {t.genderOptions.map((v, gi) => (
                                  <option key={gi} value={v}>{t.genderLabels[gi]}</option>
                                ))}
                              </select>
                            </div>
                            )}
                            <div>
                              <label className={labelCls}>{t.age}{kiosk && requiredMark}</label>
                              <input type="text" autoComplete={ac} autoCorrect={ac} spellCheck={kiosk ? false : undefined} inputMode="numeric" value={g.age} maxLength={10}
                                onChange={(e) => updateGuest(i, { age: e.target.value })} className={inputCls} />
                            </div>
                            {!(ordinance && g.jaResident === false) && (<>
                            <div>
                              <label className={labelCls}>{t.prevStay}{kiosk && requiredMark}</label>
                              <input type="text" autoComplete={ac} autoCorrect={ac} spellCheck={kiosk ? false : undefined} value={g.prevStay} maxLength={100} placeholder={t.prevStayPh}
                                onChange={(e) => updateGuest(i, { prevStay: e.target.value })} className={inputCls} />
                            </div>
                            <div>
                              <label className={labelCls}>{t.nextDest}{kiosk && requiredMark}</label>
                              <input type="text" autoComplete={ac} autoCorrect={ac} spellCheck={kiosk ? false : undefined} value={g.nextDest} maxLength={100} placeholder={t.nextDestPh}
                                onChange={(e) => updateGuest(i, { nextDest: e.target.value })} className={inputCls} />
                            </div>
                            </>)}
                          </div>
                        </details>
                      )}
                    </div>
                  </div>
                ))}
                {guests.length < MAX_GUESTS && (
                  <button
                    type="button"
                    onClick={() => setGuests((prev) => [...prev, emptyGuest()])}
                    className="w-full rounded-switch-lg border border-dashed border-switch-stone-border bg-white/60 py-4 text-[14px] font-semibold text-switch-teal-deep hover:bg-switch-teal-tint/40 hover:border-switch-teal transition-colors"
                  >
                    {extra ? t.extraAddGuest : `＋ ${t.addGuest}`}
                  </button>
                )}
              </div>

            </section>

            {/* 03 確認・送信 */}
            <section className="bg-white border border-switch-gray-pale rounded-switch-lg shadow-switch-card p-6 sm:p-8">
              {sectionHead("03", t.sec3)}
              <div className="space-y-5">
                <label className="flex items-start gap-3 rounded-switch-md border border-switch-gray-pale bg-switch-stone-01 p-4 cursor-pointer">
                  <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)}
                    className="mt-0.5 accent-[#167B81] shrink-0" />
                  <span className="text-[13px] text-switch-charcoal/85 leading-relaxed">
                    {t.consent}{" "}
                    <a href="/privacy" target="_blank" rel="noopener noreferrer" className="inline-block text-switch-teal-deep underline underline-offset-2">{t.privacy}</a>
                  </span>
                </label>

                {error && (
                  <div className="rounded-switch-md border border-danger-border bg-danger-bg px-4 py-3 text-[13px] text-danger" role="alert">
                    {error}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={preview || submitting || photoBusy !== null}
                  className="w-full rounded-switch-md bg-switch-teal hover:bg-switch-teal-deep disabled:bg-switch-stone-03 disabled:cursor-not-allowed py-4 text-[16px] font-bold text-white tracking-wide transition-colors active:scale-[0.99]"
                >
                  {submitting ? t.submitting : t.submit}
                </button>
                {preview && <p className="text-[12px] leading-[1.8] text-amber-900" aria-live="polite">{t.previewNoSubmit}</p>}
                <p className="text-[13px] text-switch-gray-mid leading-[1.8]">{t.legalFoot}</p>
              </div>
            </section>
          </form>
        )}
      </main>

      {idleWarn > 0 && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-switch-charcoal/60 px-5" role="alertdialog" aria-modal="true" aria-labelledby="gr-idle-title">
          <div className="w-full max-w-sm rounded-switch-lg bg-white p-7 text-center shadow-switch-card">
            <h2 id="gr-idle-title" className="text-[18px] font-bold text-switch-charcoal mb-2">{t.idleTitle}</h2>
            <p className="text-[14px] leading-[1.8] text-switch-gray-dark mb-6" aria-live="polite">{t.idleBody(idleWarn)}</p>
            <button
              type="button"
              onClick={() => { lastActivityRef.current = Date.now(); setIdleWarn(0); }}
              className="w-full rounded-switch-md bg-switch-teal hover:bg-switch-teal-deep py-3.5 text-[16px] font-bold text-white tracking-wide transition-colors"
            >
              {t.idleContinue}
            </button>
          </div>
        </div>
      )}

      <footer className="border-t border-switch-gray-pale py-8">
        <p className="text-center text-[11px] tracking-[0.14em] text-switch-gray-mid/70">
          © SEKAI STAY — Guest Register
        </p>
      </footer>
    </div>
  );
}
