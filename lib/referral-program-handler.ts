// ご紹介フォームの受付処理（検証→照合→保存→メール→Slack）。外部とのやり取りは deps で差し替える。

import {
  buildReferralBody,
  buildReferralSlackText,
  buildReferralSubject,
  findOwnerMatches,
  isReferralTestEmail,
  validateReferralSubmission,
  type ExistingContact,
  type MatchResult,
  type ReferralSubmission,
} from './referral-program.ts'

export const DEFAULT_NOTIFY_EMAIL = 'ryosuke@sekaichi.org'
export const TEST_NOTIFY_EMAIL = 'tenichi@sekaichi.org'
/** 送信元。lib/gmail-send.ts の認証アカウント（採用フォームと同じ）。 */
export const MAIL_FROM = TEST_NOTIFY_EMAIL

export type ReferralDeps = {
  now: () => Date
  loadExisting: () => Promise<ExistingContact[]>
  insert: (input: {
    s: ReferralSubmission
    kind: 'real' | 'test'
    matchStatus: MatchResult['status']
    matchDetail: unknown
  }) => Promise<{ id: string; created_at: string }>
  markNotifyFailed: (id: string) => Promise<void>
  sendMail: (msg: { to: string; replyTo: string; replyToName: string; subject: string; text: string }) => Promise<void>
  postSlack: (text: string) => Promise<{ ok: boolean; error?: string }>
  env: { notifyEmail?: string; testEmail?: string; sendMode?: string }
  log: (msg: string) => void
}

export type ReferralResult = { status: number; body: Record<string, unknown> }

export function isTestSendMode(env: ReferralDeps['env']): boolean {
  return (env.sendMode || '').trim().toLowerCase() === 'test'
}

/** 送り先を決める。テスト送信（SEKAI_SEND_MODE=test）かテスト入力なら本番の担当へは送らない。 */
export function resolveNotifyTarget(kind: 'real' | 'test', env: ReferralDeps['env']): { to: string; slack: boolean } {
  if (isTestSendMode(env) || kind === 'test') return { to: (env.testEmail || '').trim() || TEST_NOTIFY_EMAIL, slack: false }
  return { to: (env.notifyEmail || '').trim() || DEFAULT_NOTIFY_EMAIL, slack: true }
}

export async function handleReferralSubmission(
  body: Record<string, unknown>,
  deps: ReferralDeps,
): Promise<ReferralResult> {
  const parsed = validateReferralSubmission(body)
  if (!parsed.ok) return { status: 400, body: { error: parsed.error } }
  const s = parsed.value
  // テスト送信の受付もテストとして保存する（本物の照合対象に混ぜない）
  const kind: 'real' | 'test' = isTestSendMode(deps.env) || isReferralTestEmail(s.referrerEmail) ? 'test' : 'real'
  const receivedAt = deps.now()

  let match: MatchResult
  try {
    const hits = findOwnerMatches({ email: s.ownerEmail, phone: s.ownerPhone }, await deps.loadExisting())
    match = hits.length ? { status: 'hit', hits } : { status: 'none' }
  } catch (err: any) {
    deps.log(`[referral-program] match lookup failed: ${err?.message || err}`)
    match = { status: 'error' }
  }

  let saved: { id: string; created_at: string } | null = null
  try {
    saved = await deps.insert({
      s,
      kind,
      matchStatus: match.status,
      matchDetail: match.status === 'hit' ? match.hits.slice(0, 20) : null,
    })
  } catch (err: any) {
    deps.log(`[referral-program] save failed: ${err?.message || err}`)
  }
  const at = saved ? new Date(saved.created_at) : receivedAt

  const target = resolveNotifyTarget(kind, deps.env)
  let mailed = false
  try {
    await deps.sendMail({
      to: target.to,
      replyTo: s.referrerEmail,
      replyToName: s.referrerName,
      subject: buildReferralSubject(s, match),
      text: buildReferralBody(s, match, { receivedAt: at, id: saved?.id ?? null, saved: !!saved }),
    })
    mailed = true
  } catch (err: any) {
    // 受付を取りこぼさないよう識別情報だけログに残す（連絡先はログに出さない）
    deps.log(`[referral-program] mail failed id=${saved?.id ?? '-'} saved=${!!saved}: ${err?.message || err}`)
  }

  let slacked = false
  if (target.slack) {
    const r = await deps.postSlack(buildReferralSlackText(s, match, at)).catch((e: any) => ({ ok: false, error: String(e) }))
    if (r.ok) slacked = true
    else deps.log(`[referral-program] slack failed: ${r.error}`)
  }

  // 担当にメールか Slack のどちらかが届いたときだけ成功。どちらも届かなければ再送してもらう
  // （保存だけできても誰も気づかない）。届かなかった行には印を付けて、再送分の照合で自分自身に一致させない。
  // 印付けに失敗しても「一致あり」と多めに出るだけで、見落とす側には倒れない。
  if (!mailed && !slacked) {
    deps.log(`[referral-program] not delivered to staff id=${saved?.id ?? '-'} saved=${!!saved}`)
    if (saved) {
      await deps.markNotifyFailed(saved.id).catch((e: any) => deps.log(`[referral-program] mark failed id=${saved?.id}: ${e?.message || e}`))
    }
    return { status: 500, body: { error: '送信に失敗しました。時間をおいて再度お試しください。' } }
  }
  deps.log(`[referral-program] received id=${saved?.id ?? '-'} kind=${kind} match=${match.status} saved=${!!saved} mailed=${mailed} slacked=${slacked}`)
  return { status: 200, body: { ok: true } }
}
