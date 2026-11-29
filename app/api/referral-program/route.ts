// ご紹介フォーム（/referral-program・限定公開）の受け口。
// 受付は referral_program_submissions に保存し、担当（REFERRAL_PROGRAM_NOTIFY_EMAIL・既定は松本様）へメール、
// #404（SLACK_REFERRAL_CHANNEL_ID）へ Slack 通知する。営業リードの経路（lead_submissions 等）には流さない。
// 迷惑送信の対策は /api/report-requests/submit（/contact）と同じ Origin 確認＋IP ごとの回数制限に、見えない項目を足したもの。

import { NextRequest, NextResponse } from 'next/server'
import { handleReferralSubmission, MAIL_FROM } from '@/lib/referral-program-handler'
import { insertReferralSubmission, loadExistingContacts, markReferralNotifyFailed } from '@/lib/referral-program-store'
import { sendGmail } from '@/lib/gmail-send'
import { postToSlack } from '@/lib/slack-notify'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const ALLOWED_HOSTS = new Set(['sekaistay.com', 'www.sekaistay.com', 'localhost:3000', 'localhost'])

const rateMap = new Map<string, number[]>()
const RATE_WINDOW_MS = 60 * 60 * 1000
const RATE_LIMIT = 10

function checkRate(ip: string): boolean {
  const now = Date.now()
  const recent = (rateMap.get(ip) || []).filter((t) => now - t < RATE_WINDOW_MS)
  if (recent.length >= RATE_LIMIT) return false
  recent.push(now)
  rateMap.set(ip, recent)
  if (rateMap.size > 1000) rateMap.clear()
  return true
}

function getOriginHost(req: NextRequest): string | null {
  for (const h of ['origin', 'referer']) {
    const v = req.headers.get(h)
    if (v) {
      try {
        return new URL(v).host.toLowerCase()
      } catch {}
    }
  }
  return null
}

export async function POST(req: NextRequest) {
  const host = getOriginHost(req)
  if (process.env.NODE_ENV === 'production' && (!host || !ALLOWED_HOSTS.has(host))) {
    return NextResponse.json({ error: 'Forbidden origin' }, { status: 403 })
  }

  let body: Record<string, unknown>
  try {
    const parsed: unknown = await req.json()
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not object')
    body = parsed as Record<string, unknown>
  } catch {
    return NextResponse.json({ error: '送信内容を読み取れませんでした。' }, { status: 400 })
  }

  // 見えない項目（bot だけが埋める）。入っていたら静かに捨てる。
  // Vercel が付ける x-real-ip を優先する（x-forwarded-for の先頭は送り手が偽れる）
  const ip = req.headers.get('x-real-ip')?.trim() || (req.headers.get('x-forwarded-for') || '').split(',').pop()?.trim() || 'unknown'
  if (typeof body.website === 'string' && body.website.trim()) {
    console.warn(`[referral-program] honeypot drop ip=${ip}`)
    return NextResponse.json({ ok: true })
  }

  if (!checkRate(ip)) {
    return NextResponse.json({ error: '送信が続いています。しばらく時間をおいてからお試しください。' }, { status: 429 })
  }
  const userAgent = req.headers.get('user-agent')?.slice(0, 500) || undefined

  const result = await handleReferralSubmission(body, {
    now: () => new Date(),
    loadExisting: loadExistingContacts,
    insert: (input) => insertReferralSubmission({ ...input, clientIp: ip, userAgent }),
    markNotifyFailed: markReferralNotifyFailed,
    sendMail: async (m) => {
      await sendGmail({ ...m, from: MAIL_FROM, fromName: 'SEKAI STAY ご紹介フォーム' })
    },
    postSlack: async (text) => {
      const channel = (process.env.SLACK_REFERRAL_CHANNEL_ID || '').trim()
      if (!channel || !(process.env.SLACK_BOT_TOKEN || '').trim()) {
        return { ok: false, error: 'SLACK_REFERRAL_CHANNEL_ID / SLACK_BOT_TOKEN not configured' }
      }
      return postToSlack(channel, { text, blocks: [{ type: 'section', text: { type: 'mrkdwn', text } }] })
    },
    env: {
      notifyEmail: process.env.REFERRAL_PROGRAM_NOTIFY_EMAIL,
      testEmail: process.env.REFERRAL_PROGRAM_TEST_EMAIL,
      sendMode: process.env.SEKAI_SEND_MODE,
    },
    log: (m) => console.warn(m),
  })
  return NextResponse.json(result.body, { status: result.status })
}
