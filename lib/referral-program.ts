// ご紹介プログラム（/referral-program・限定公開）の入力検証・照合・通知文の組み立て。
// 保存は lib/referral-program-store.ts、HTTP 受け口は app/api/referral-program/route.ts。
// 旧紹介制度（/referral・referrers 台帳・2026-10-10 受付終了）とは別物で、紹介コードや振込先は扱わない。
// 営業リードの lead_submissions / 吉蔵CRM / 営業ポータル / 広告計測には流さない。

export const REFERRER_TYPES = [
  { value: 'individual', label: '個人' },
  { value: 'corporate', label: '法人' },
] as const

export const OWNER_STATUSES = [
  { value: 'self', label: 'ご自身で運営中' },
  { value: 'delegated', label: '運営会社に委託中' },
  { value: 'starting', label: 'これから始めたい' },
  { value: 'unknown', label: 'わからない' },
] as const

export type ReferrerType = (typeof REFERRER_TYPES)[number]['value']
export type OwnerStatus = (typeof OWNER_STATUSES)[number]['value']

export const REFERRAL_LIMITS = {
  name: 100,
  company: 200,
  email: 254,
  phone: 40,
  location: 200,
  note: 1000,
} as const

export type ReferralSubmission = {
  referrerName: string
  referrerCompany: string
  referrerType: ReferrerType
  referrerEmail: string
  referrerPhone: string
  ownerName: string
  ownerPhone: string
  ownerEmail: string
  ownerLocation: string
  ownerStatus: OwnerStatus
  note: string
}

const EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/

function str(v: unknown, max: number): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : ''
}

/** 電話番号を数字だけにそろえる（+81 → 0）。照合と形式チェックに使う。 */
export function normalizePhone(v: string): string {
  let d = v.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/\D/g, '')
  if (d.startsWith('81') && (d.length === 11 || d.length === 12)) d = '0' + d.slice(2)
  return d
}

export function isValidPhone(v: string): boolean {
  const d = normalizePhone(v)
  return d.length >= 10 && d.length <= 11 && d.startsWith('0')
}

export function normalizeEmail(v: string): string {
  return v.trim().toLowerCase()
}

export function validateReferralSubmission(
  body: Record<string, unknown>,
): { ok: true; value: ReferralSubmission } | { ok: false; error: string } {
  const L = REFERRAL_LIMITS
  const v: ReferralSubmission = {
    referrerName: str(body.referrerName, L.name),
    referrerCompany: str(body.referrerCompany, L.company),
    referrerType: str(body.referrerType, 20) as ReferrerType,
    referrerEmail: str(body.referrerEmail, L.email),
    referrerPhone: str(body.referrerPhone, L.phone),
    ownerName: str(body.ownerName, L.name),
    ownerPhone: str(body.ownerPhone, L.phone),
    ownerEmail: str(body.ownerEmail, L.email),
    ownerLocation: str(body.ownerLocation, L.location),
    ownerStatus: str(body.ownerStatus, 20) as OwnerStatus,
    note: str(body.note, L.note),
  }
  if (!v.referrerName) return { ok: false, error: 'ご紹介者様のお名前を入力してください。' }
  if (!REFERRER_TYPES.some((t) => t.value === v.referrerType))
    return { ok: false, error: '個人か法人かを選んでください。' }
  if (!EMAIL_RE.test(v.referrerEmail)) return { ok: false, error: 'ご紹介者様のメールアドレスの形式が正しくありません。' }
  if (!isValidPhone(v.referrerPhone)) return { ok: false, error: 'ご紹介者様の電話番号を正しく入力してください。' }
  if (!v.ownerName) return { ok: false, error: 'オーナー様のお名前を入力してください。' }
  if (!v.ownerPhone && !v.ownerEmail)
    return { ok: false, error: 'オーナー様の電話番号かメールアドレスのどちらかを入力してください。' }
  if (v.ownerPhone && !isValidPhone(v.ownerPhone)) return { ok: false, error: 'オーナー様の電話番号を正しく入力してください。' }
  if (v.ownerEmail && !EMAIL_RE.test(v.ownerEmail))
    return { ok: false, error: 'オーナー様のメールアドレスの形式が正しくありません。' }
  if (!OWNER_STATUSES.some((s) => s.value === v.ownerStatus))
    return { ok: false, error: 'オーナー様の現在の状況を選んでください。' }
  if (body.ownerConsent !== true)
    return { ok: false, error: 'オーナー様からご連絡の了承を得ていることを確認してください。' }
  return { ok: true, value: v }
}

/**
 * このフォームでの「テスト入力」の判定。名前や社員のアドレスでは決めない
 * （社員が電話で受けたご紹介を代わりに入力することがあり、担当へ届かなくなるため）。
 * 試し送信は example.com などのテスト用ドメインか .invalid のアドレスで行う。
 */
const TEST_EMAIL_DOMAINS = ['example.com', 'example.org', 'example.net', 'test.com']
export function isReferralTestEmail(email: string): boolean {
  const domain = normalizeEmail(email).split('@')[1] ?? ''
  return TEST_EMAIL_DOMAINS.includes(domain) || domain.endsWith('.invalid')
}

export function labelOf<T extends { value: string; label: string }>(list: readonly T[], value: string): string {
  return list.find((x) => x.value === value)?.label ?? value
}

// ── 既存リードとの照合（表示だけ・自動で断らない） ──────────────────────

export type ExistingContact = {
  source: 'lead' | 'referral'
  createdAt: string
  name: string
  email: string | null
  phone: string | null
}

export type MatchHit = ExistingContact & { by: Array<'email' | 'phone'> }

/** オーナー様のメール・電話が既存の問い合わせ／過去の紹介と一致するものを返す。 */
export function findOwnerMatches(
  owner: { email: string; phone: string },
  existing: ExistingContact[],
): MatchHit[] {
  const email = owner.email ? normalizeEmail(owner.email) : ''
  const phone = owner.phone ? normalizePhone(owner.phone) : ''
  const hits: MatchHit[] = []
  for (const c of existing) {
    const by: Array<'email' | 'phone'> = []
    if (email && c.email && normalizeEmail(c.email) === email) by.push('email')
    if (phone.length >= 10 && c.phone && normalizePhone(c.phone) === phone) by.push('phone')
    if (by.length) hits.push({ ...c, by })
  }
  return hits.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
}

/** 照合の結果。lookup が失敗したら「なし」と言わず「判定できず」にする。 */
export type MatchResult = { status: 'none' } | { status: 'hit'; hits: MatchHit[] } | { status: 'error' }

export function describeMatch(m: MatchResult): string[] {
  if (m.status === 'error') return ['判定できず（照合に失敗しました。営業ポータルで確認してください）']
  if (m.status === 'none') return ['一致なし（サイトのお問い合わせ・過去のご紹介に同じメール・電話はありません）']
  const lines = ['一致あり（すでに接点がある可能性があります。対象外かどうかを確認してください）']
  for (const h of m.hits.slice(0, 5)) {
    const src = h.source === 'lead' ? 'サイトのお問い合わせ' : '過去のご紹介'
    const by = h.by.map((b) => (b === 'email' ? 'メール' : '電話')).join('・')
    lines.push(`・${src} ${formatJst(new Date(h.createdAt))} ${h.name} 様（${by}が一致）`)
  }
  if (m.hits.length > 5) lines.push(`・ほか ${m.hits.length - 5} 件`)
  return lines
}

// ── 通知文 ─────────────────────────────────────────────

export function formatJst(date: Date): string {
  const p = new Intl.DateTimeFormat('ja-JP', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(date)
  const get = (t: string) => p.find((x) => x.type === t)?.value ?? ''
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')} JST`
}

export function buildReferralSubject(s: ReferralSubmission, m: MatchResult): string {
  const flag = m.status === 'hit' ? '【既存の接点あり】' : m.status === 'error' ? '【照合できず】' : ''
  return `【ご紹介】${s.ownerName} 様（ご紹介者: ${s.referrerName} 様）${flag}`
}

export function buildReferralBody(
  s: ReferralSubmission,
  m: MatchResult,
  meta: { receivedAt: Date; id: string | null; saved: boolean },
): string {
  const lines = [
    'ご紹介フォーム（sekaistay.com/referral-program）から新しいご紹介が届きました。',
    '',
    `受付日時: ${formatJst(meta.receivedAt)}（「ご紹介から1年以内」の起算日）`,
    meta.saved ? `受付番号: ${meta.id}` : '※受付の保存に失敗しました。このメールを受付の記録として残してください。',
    '',
    '■ 既存の接点',
    ...describeMatch(m),
    '',
    '■ ご紹介いただくオーナー様',
    `お名前: ${s.ownerName} 様`,
    `電話番号: ${s.ownerPhone || '（未記入）'}`,
    `メールアドレス: ${s.ownerEmail || '（未記入）'}`,
    `物件の所在地: ${s.ownerLocation || '（未記入）'}`,
    `現在の状況: ${labelOf(OWNER_STATUSES, s.ownerStatus)}`,
    `補足: ${s.note || '（なし）'}`,
    'ご連絡の了承: オーナー様から了承を得ている（ご紹介者様が確認済み）',
    '',
    '■ ご紹介者様',
    `お名前: ${s.referrerName} 様`,
    `会社名・屋号: ${s.referrerCompany || '（未記入）'}`,
    `区分: ${labelOf(REFERRER_TYPES, s.referrerType)}`,
    `メールアドレス: ${s.referrerEmail}`,
    `電話番号: ${s.referrerPhone}`,
    '',
    'このメールに返信すると、ご紹介者様あてになります。',
  ]
  return lines.join('\n')
}

/** Slack の mrkdwn で <!channel> やリンク・メンションとして解釈されないようにする。 */
export function escapeSlack(v: string): string {
  return v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

export function buildReferralSlackText(raw: ReferralSubmission, m: MatchResult, receivedAt: Date): string {
  const s = Object.fromEntries(
    Object.entries(raw).map(([k, v]) => [k, escapeSlack(String(v))]),
  ) as ReferralSubmission
  const match = describeMatch(m).map(escapeSlack)
  return [
    `*🤝 ご紹介フォーム: ${s.ownerName} 様*（ご紹介者: ${s.referrerName} 様${s.referrerCompany ? `／${s.referrerCompany}` : ''}）`,
    `*受付:* ${formatJst(receivedAt)}`,
    `*ご紹介者様:* ${labelOf(REFERRER_TYPES, s.referrerType)} / ${s.referrerEmail} / ${s.referrerPhone}`,
    `*オーナー様:* ${s.ownerPhone || '電話なし'} / ${s.ownerEmail || 'メールなし'} / ${s.ownerLocation || '所在地未記入'} / ${labelOf(OWNER_STATUSES, s.ownerStatus)}`,
    `*既存の接点:* ${match[0]}`,
    ...match.slice(1),
    ...(s.note ? [`*補足:* ${s.note}`] : []),
    '同じ内容を担当あてのメールでも送っています（メールが届いていなければこの投稿が受付の記録です）。',
  ].join('\n')
}
