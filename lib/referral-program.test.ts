import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  validateReferralSubmission,
  normalizePhone,
  findOwnerMatches,
  describeMatch,
  buildReferralSubject,
  buildReferralBody,
  buildReferralSlackText,
  type ExistingContact,
} from './referral-program.ts'
import { handleReferralSubmission, resolveNotifyTarget, type ReferralDeps } from './referral-program-handler.ts'
import { isReferralTestEmail } from './referral-program.ts'

const valid = {
  referrerName: '山田 太郎',
  referrerCompany: '',
  referrerType: 'individual',
  referrerEmail: 'taro@example.jp',
  referrerPhone: '090-1234-5678',
  ownerName: '鈴木 花子',
  ownerPhone: '080-1111-2222',
  ownerEmail: '',
  ownerLocation: '千葉県いすみ市',
  ownerStatus: 'self',
  note: '',
  ownerConsent: true,
}

// ── 入力検証 ──
test('正しい入力は通り、前後の空白は落ちる', () => {
  const r = validateReferralSubmission({ ...valid, referrerName: '  山田 太郎 ' })
  assert.equal(r.ok, true)
  if (r.ok) assert.equal(r.value.referrerName, '山田 太郎')
})

for (const [field, value] of [
  ['referrerName', ''],
  ['referrerType', 'other'],
  ['referrerEmail', 'taro(at)example.jp'],
  ['referrerPhone', '12345'],
  ['ownerName', '  '],
  ['ownerStatus', ''],
  ['ownerPhone', 'abc-def'],
] as const) {
  test(`${field}=${JSON.stringify(value)} は弾く`, () => {
    assert.equal(validateReferralSubmission({ ...valid, [field]: value }).ok, false)
  })
}

test('オーナー様の電話とメールが両方空なら弾く／どちらか一方なら通す', () => {
  assert.equal(validateReferralSubmission({ ...valid, ownerPhone: '', ownerEmail: '' }).ok, false)
  assert.equal(validateReferralSubmission({ ...valid, ownerPhone: '', ownerEmail: 'hanako@example.jp' }).ok, true)
  assert.equal(validateReferralSubmission({ ...valid, ownerEmail: 'bad@', ownerPhone: '' }).ok, false)
})

test('了承のチェックは true のときだけ通す（文字列 "true" も不可）', () => {
  assert.equal(validateReferralSubmission({ ...valid, ownerConsent: false }).ok, false)
  assert.equal(validateReferralSubmission({ ...valid, ownerConsent: 'true' }).ok, false)
})

test('メールのカンマ区切りで宛先を増やす入力は弾く', () => {
  assert.equal(validateReferralSubmission({ ...valid, referrerEmail: 'a@example.jp,b@example.jp' }).ok, false)
})

test('電話番号は全角・+81・記号をそろえる', () => {
  assert.equal(normalizePhone('０９０－１２３４－５６７８'), '09012345678')
  assert.equal(normalizePhone('+81 90-1234-5678'), '09012345678')
  assert.equal(normalizePhone('(03) 1234 5678'), '0312345678')
})

// ── 既存リードとの照合 ──
const existing: ExistingContact[] = [
  { source: 'lead', createdAt: '2026-09-01T03:00:00Z', name: '鈴木 花子', email: 'Hanako@Example.jp', phone: '+81 80-1111-2222' },
  { source: 'referral', createdAt: '2026-11-01T03:00:00Z', name: '別人', email: null, phone: '03-0000-0000' },
]

test('電話が書式違いでも一致する', () => {
  const hits = findOwnerMatches({ email: '', phone: '08011112222' }, existing)
  assert.equal(hits.length, 1)
  assert.deepEqual(hits[0].by, ['phone'])
})

test('メールは大文字小文字を無視して一致し、両方一致なら両方を返す', () => {
  const hits = findOwnerMatches({ email: 'hanako@example.jp', phone: '080-1111-2222' }, existing)
  assert.deepEqual(hits[0].by, ['email', 'phone'])
})

test('一致しなければ空・空欄同士は一致にしない', () => {
  assert.equal(findOwnerMatches({ email: 'x@example.jp', phone: '090-9999-9999' }, existing).length, 0)
  assert.equal(findOwnerMatches({ email: '', phone: '' }, [{ ...existing[0], email: '', phone: '' }]).length, 0)
})

test('照合の表示: なし／あり／判定できず', () => {
  assert.match(describeMatch({ status: 'none' })[0], /^一致なし/)
  assert.match(describeMatch({ status: 'error' })[0], /^判定できず/)
  const hit = describeMatch({ status: 'hit', hits: findOwnerMatches({ email: 'hanako@example.jp', phone: '' }, existing) })
  assert.match(hit[0], /^一致あり/)
  assert.match(hit[1], /サイトのお問い合わせ 2026-09-01 12:00 JST 鈴木 花子 様（メールが一致）/)
})

// ── 通知文 ──
test('件名に一致ありの印が付く', () => {
  const r = validateReferralSubmission(valid)
  assert.ok(r.ok)
  if (!r.ok) return
  assert.equal(buildReferralSubject(r.value, { status: 'none' }), '【ご紹介】鈴木 花子 様（ご紹介者: 山田 太郎 様）')
  assert.match(buildReferralSubject(r.value, { status: 'hit', hits: [] }), /【既存の接点あり】$/)
  assert.match(buildReferralSubject(r.value, { status: 'error' }), /【照合できず】$/)
})

test('本文に受付日時（起算日）・受付番号・双方の情報が入る', () => {
  const r = validateReferralSubmission({ ...valid, referrerCompany: '株式会社サンプル', referrerType: 'corporate' })
  assert.ok(r.ok)
  if (!r.ok) return
  const body = buildReferralBody(r.value, { status: 'none' }, { receivedAt: new Date('2026-12-02T01:30:00Z'), id: 'abc', saved: true })
  assert.match(body, /受付日時: 2026-12-02 10:30 JST（「ご紹介から1年以内」の起算日）/)
  assert.match(body, /受付番号: abc/)
  assert.match(body, /会社名・屋号: 株式会社サンプル/)
  assert.match(body, /区分: 法人/)
  assert.match(body, /現在の状況: ご自身で運営中/)
  assert.match(body, /メールアドレス: （未記入）/)
  const unsaved = buildReferralBody(r.value, { status: 'none' }, { receivedAt: new Date(), id: null, saved: false })
  assert.match(unsaved, /保存に失敗しました/)
})

test('Slack 本文はメンションやリンクとして解釈されない', () => {
  const r = validateReferralSubmission({ ...valid, ownerName: '<!channel> 花子', note: '<https://evil.example|x>' })
  assert.ok(r.ok)
  if (!r.ok) return
  const text = buildReferralSlackText(r.value, { status: 'none' }, new Date('2026-12-02T01:30:00Z'))
  assert.ok(!text.includes('<!channel>'))
  assert.match(text, /&lt;!channel&gt; 花子/)
})

// ── 受付処理（保存・送信） ──
function makeDeps(over: Partial<ReferralDeps> = {}) {
  const calls = { insert: [] as any[], mail: [] as any[], slack: [] as string[], logs: [] as string[], failed: [] as string[] }
  const deps: ReferralDeps = {
    now: () => new Date('2026-12-02T01:30:00Z'),
    loadExisting: async () => existing,
    insert: async (input) => {
      calls.insert.push(input)
      return { id: 'row-1', created_at: '2026-12-02T01:30:05Z' }
    },
    markNotifyFailed: async (id) => {
      calls.failed.push(id)
    },
    sendMail: async (m) => {
      calls.mail.push(m)
    },
    postSlack: async (t) => {
      calls.slack.push(t)
      return { ok: true }
    },
    env: {},
    log: (m) => calls.logs.push(m),
    ...over,
  }
  return { deps, calls }
}

test('正常: 保存→担当（既定 ryosuke@）へメール→Slack。照合結果も保存する', async () => {
  const { deps, calls } = makeDeps()
  const res = await handleReferralSubmission({ ...valid }, deps)
  assert.equal(res.status, 200)
  assert.equal(calls.insert[0].matchStatus, 'hit')
  assert.equal(calls.insert[0].kind, 'real')
  assert.equal(calls.mail[0].to, 'ryosuke@sekaichi.org')
  assert.equal(calls.mail[0].replyTo, 'taro@example.jp')
  assert.match(calls.mail[0].subject, /【既存の接点あり】/)
  assert.match(calls.mail[0].text, /受付番号: row-1/)
  assert.equal(calls.slack.length, 1)
})

test('宛先は REFERRAL_PROGRAM_NOTIFY_EMAIL で変えられる', async () => {
  const { deps, calls } = makeDeps({ env: { notifyEmail: 'sales@example.jp' } })
  await handleReferralSubmission({ ...valid }, deps)
  assert.equal(calls.mail[0].to, 'sales@example.jp')
})

test('SEKAI_SEND_MODE=test と社内テスト入力は担当へ送らず、Slack も出さない', async () => {
  assert.deepEqual(resolveNotifyTarget('real', { sendMode: 'test', notifyEmail: 'sales@example.jp' }).slack, false)
  assert.notEqual(resolveNotifyTarget('real', { sendMode: 'test' }).to, 'ryosuke@sekaichi.org')
  const { deps, calls } = makeDeps()
  await handleReferralSubmission({ ...valid, referrerEmail: 'taro@example.com' }, deps)
  assert.notEqual(calls.mail[0].to, 'ryosuke@sekaichi.org')
  assert.equal(calls.slack.length, 0)
  assert.equal(calls.insert[0].kind, 'test')
})

test('照合に失敗しても受付は続け、「判定できず」で知らせる', async () => {
  const { deps, calls } = makeDeps({ loadExisting: async () => { throw new Error('db down') } })
  const res = await handleReferralSubmission({ ...valid }, deps)
  assert.equal(res.status, 200)
  assert.equal(calls.insert[0].matchStatus, 'error')
  assert.match(calls.mail[0].text, /判定できず/)
})

test('保存に失敗してもメールが届けば成功扱い（本文に保存失敗を書く）', async () => {
  const { deps, calls } = makeDeps({ insert: async () => { throw new Error('no table') } })
  const res = await handleReferralSubmission({ ...valid }, deps)
  assert.equal(res.status, 200)
  assert.match(calls.mail[0].text, /保存に失敗しました/)
})

test('メールが失敗しても Slack が届けば成功扱い（Slack に紹介者の連絡先も載る）', async () => {
  const { deps, calls } = makeDeps({ sendMail: async () => { throw new Error('token') } })
  assert.equal((await handleReferralSubmission({ ...valid }, deps)).status, 200)
  assert.equal(calls.failed.length, 0)
  assert.match(calls.slack[0], /taro@example\.jp/)
  assert.match(calls.slack[0], /090-1234-5678/)
})

test('保存できてもメールも Slack も届かなければ 500（再送してもらう・印は付けない）', async () => {
  const { deps, calls } = makeDeps({
    sendMail: async () => { throw new Error('token') },
    postSlack: async () => ({ ok: false, error: 'not configured' }),
  })
  assert.equal((await handleReferralSubmission({ ...valid }, deps)).status, 500)
  assert.equal(calls.insert.length, 1)
  assert.deepEqual(calls.failed, ['row-1'])
})

test('テスト送信でメールが届かなければ 500（Slack は出さないので）', async () => {
  const { deps } = makeDeps({ env: { sendMode: 'test' }, sendMail: async () => { throw new Error('token') } })
  assert.equal((await handleReferralSubmission({ ...valid }, deps)).status, 500)
})

test('届かなかった印の付与に失敗しても 500 を返す（落ちない）', async () => {
  const { deps } = makeDeps({
    sendMail: async () => { throw new Error('token') },
    postSlack: async () => ({ ok: false, error: 'x' }),
    markNotifyFailed: async () => { throw new Error('db') },
  })
  assert.equal((await handleReferralSubmission({ ...valid }, deps)).status, 500)
})

test('保存に失敗しても Slack だけ届けば成功扱い', async () => {
  const { deps } = makeDeps({
    insert: async () => { throw new Error('x') },
    sendMail: async () => { throw new Error('y') },
  })
  assert.equal((await handleReferralSubmission({ ...valid }, deps)).status, 200)
})

test('Slack が失敗してもメールが届けば成功のまま', async () => {
  const { deps, calls } = makeDeps({ postSlack: async () => ({ ok: false, error: 'not_in_channel' }) })
  assert.equal((await handleReferralSubmission({ ...valid }, deps)).status, 200)
  assert.ok(calls.logs.some((l) => l.includes('slack failed')))
})

test('入力が不正なら保存も送信もしない', async () => {
  const { deps, calls } = makeDeps()
  const res = await handleReferralSubmission({ ...valid, ownerConsent: false }, deps)
  assert.equal(res.status, 400)
  assert.equal(calls.insert.length + calls.mail.length + calls.slack.length, 0)
})

test('テスト送信モードの受付は保存もテスト扱い', async () => {
  const { deps, calls } = makeDeps({ env: { sendMode: 'test' } })
  await handleReferralSubmission({ ...valid }, deps)
  assert.equal(calls.insert[0].kind, 'test')
  assert.equal(calls.slack.length, 0)
})

test('名前や社員のアドレスではテスト扱いにしない（代理入力が担当へ届く）', async () => {
  assert.equal(isReferralTestEmail('ryosuke@sekaichi.org'), false)
  assert.equal(isReferralTestEmail('x@foo.invalid'), true)
  const { deps, calls } = makeDeps()
  await handleReferralSubmission({ ...valid, referrerName: 'Testa 花子', referrerEmail: 'toyo@sekaichi.org' }, deps)
  assert.equal(calls.insert[0].kind, 'real')
  assert.equal(calls.mail[0].to, 'ryosuke@sekaichi.org')
  assert.equal(calls.slack.length, 1)
})

test('保存もメールも Slack も失敗したら 500', async () => {
  const { deps } = makeDeps({
    insert: async () => { throw new Error('x') },
    sendMail: async () => { throw new Error('y') },
    postSlack: async () => ({ ok: false, error: 'z' }),
  })
  assert.equal((await handleReferralSubmission({ ...valid }, deps)).status, 500)
})

test('メール失敗のログにオーナー様の氏名・連絡先を出さない', async () => {
  const { deps, calls } = makeDeps({ sendMail: async () => { throw new Error('token') } })
  await handleReferralSubmission({ ...valid }, deps)
  const log = calls.logs.join('\n')
  assert.ok(!log.includes('鈴木') && !log.includes('080-1111-2222'))
})
