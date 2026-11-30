'use client'

import { useEffect, useState, FormEvent } from 'react'
import Header from '@/components/Header'
import Footer from '@/components/Footer'
import { OWNER_STATUSES, REFERRAL_LIMITS, REFERRER_TYPES, validateReferralSubmission } from '@/lib/referral-program'

const inputCls =
  'w-full rounded-md border border-rule bg-paper px-4 py-3 text-[15px] text-ink outline-none transition placeholder:text-ink/40 focus:border-sekai-teal'

/* 資料（ご紹介プログラム 06・08 ページ）の文言に合わせる。金額・条件を言い換えない。 */
const STEPS = [
  { no: '01', title: 'フォームからご紹介', body: 'ご自身とオーナー様の情報を入力するだけ。1分ほどで完了します。' },
  { no: '02', title: '当社からオーナー様へ連絡', body: '担当者からオーナー様へ直接ご連絡します。' },
  { no: '03', title: '説明・契約は当社が対応', body: 'ご説明から契約まで、当社が丁寧に対応します。' },
  { no: '04', title: '運営開始の翌月末に報酬お振込み', body: '請求書と振込先口座をお送りください。' },
]

const TERMS: { label: string; body: string }[] = [
  { label: '紹介報酬', body: '1オーナー様につき 30,000円（税込／物件数にかかわらず一律）' },
  { label: '対象', body: 'ご紹介から1年以内に運営委託契約を締結したオーナー様（運営開始時期は問いません）' },
  { label: 'お支払い', body: '運営開始月の翌月末にお振込み。請求書と振込先口座をお送りください' },
  { label: '既存オーナー様からのご紹介', body: '弊社に運営をお任せいただいているオーナー様には、お振込みに代えて運営代行手数料と相殺する形でお支払いします' },
  { label: '対象外', body: '弊社がすでに商談中・お問い合わせ済みのオーナー様' },
  { label: 'ご注意', body: '個人の方は、雑所得としてご自身でご申告ください' },
]

export default function ReferralProgramPage() {
  const [submitting, setSubmitting] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState('')
  const [referrerType, setReferrerType] = useState('')
  const [ownerStatus, setOwnerStatus] = useState('')

  // 完了画面に切り替わってページが短くなった後でスクロールする（先に動かすとフッターまで飛ぶ）
  useEffect(() => {
    if (done) document.getElementById('referral-form')?.scrollIntoView({ block: 'start' })
  }, [done])

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    setError('')
    const data = new FormData(e.currentTarget)
    const v = (k: string) => String(data.get(k) || '').trim()
    const payload = {
      referrerName: v('referrerName'),
      referrerCompany: v('referrerCompany'),
      referrerType,
      referrerEmail: v('referrerEmail'),
      referrerPhone: v('referrerPhone'),
      ownerName: v('ownerName'),
      ownerPhone: v('ownerPhone'),
      ownerEmail: v('ownerEmail'),
      ownerLocation: v('ownerLocation'),
      ownerStatus,
      note: v('note'),
      ownerConsent: data.get('ownerConsent') === 'on',
      website: v('website'),
    }
    // ブラウザ任せの入力チェックは、見えない選択肢で案内が出ず無反応に見える（iPhone）。サーバーと同じ判定をここで行い、ボタンの上に出す
    const checked = validateReferralSubmission(payload)
    if (!checked.ok) {
      setError(checked.error)
      return
    }
    setSubmitting(true)
    try {
      const res = await fetch('/api/referral-program', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      if (res.ok) {
        setDone(true)
        return
      }
      const body = await res.json().catch(() => ({}))
      setError(body?.error || '送信に失敗しました。時間をおいて再度お試しください。')
    } catch {
      setError('通信エラーが発生しました。時間をおいて再度お試しください。')
    }
    setSubmitting(false)
  }

  return (
    <>
      <Header />
      <main className="bg-ivory">
        <section className="w-full bg-ivory pb-20 pt-28 sm:pb-28 sm:pt-36">
          <div className="mx-auto max-w-6xl px-6 sm:px-8">
            <h2 className="label-giant text-[clamp(2.5rem,6vw,4.375rem)] text-ink">REFERRAL</h2>
            <p className="mt-2 text-[clamp(1.125rem,1.8vw,1.375rem)] font-bold text-ink">SEKAI STAY ご紹介フォーム</p>
            <p className="mt-10 max-w-2xl text-[15px] leading-[1.95] text-ink/75">
              民泊の運営や開業でお困りの方を、SEKAI STAY へご紹介ください。詳しい説明や営業は、SEKAI STAY にお任せください。
            </p>

            <div className="mt-14 grid gap-10 sm:mt-16 md:grid-cols-4">
              {STEPS.map((p) => (
                <div key={p.no} className="border-t-2 border-sekai-teal pt-5">
                  <span className="font-grotesk block text-[1.25rem] font-bold leading-none text-sekai-teal">STEP {p.no}</span>
                  <h3 className="mt-4 text-[1.125rem] font-bold leading-snug text-ink">{p.title}</h3>
                  <p className="mt-3 text-[14px] leading-[1.9] text-ink/70">{p.body}</p>
                </div>
              ))}
            </div>

            <dl className="mt-16 divide-y divide-rule rounded-lg border border-rule bg-paper">
              {TERMS.map((t) => (
                <div key={t.label} className="grid gap-1 px-6 py-4 sm:grid-cols-[8rem_1fr] sm:gap-6">
                  <dt className="text-[14px] font-bold text-ink">{t.label}</dt>
                  <dd className="text-[14px] leading-[1.8] text-ink/75">{t.body}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>

        <section id="referral-form" className="w-full bg-mist py-24 sm:py-32">
          <div className="mx-auto max-w-3xl px-6 sm:px-8">
            {done ? (
              <div className="rounded-lg border border-rule bg-paper p-8 text-center sm:p-12">
                <h2 className="text-[clamp(1.5rem,3vw,2rem)] font-bold text-ink">ご紹介ありがとうございます</h2>
                <p className="mt-5 text-[14px] leading-[1.95] text-ink/70">担当者からオーナー様へご連絡します。</p>
              </div>
            ) : (
              <>
                <h2 className="label-giant text-[clamp(2.5rem,6vw,4.375rem)] text-ink">FORM</h2>
                <p className="mt-2 text-[clamp(1.125rem,1.8vw,1.375rem)] font-bold text-ink">ご紹介フォーム</p>

                <form onSubmit={handleSubmit} noValidate className="mt-10 space-y-10 rounded-lg border border-rule bg-paper p-6 sm:p-10">
                  {/* 見えない項目（bot 対策）。人は触れない */}
                  <div aria-hidden className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
                    <label>
                      Website
                      <input type="text" name="website" tabIndex={-1} autoComplete="off" />
                    </label>
                  </div>

                  <fieldset className="space-y-6">
                    <legend className="mb-2 text-[1.0625rem] font-bold text-ink">ご紹介者様（あなた）の情報</legend>
                    <Field label="お名前" required>
                      <input type="text" name="referrerName" required maxLength={REFERRAL_LIMITS.name} className={inputCls} placeholder="山田 太郎" />
                    </Field>
                    <Field label="会社名・屋号（任意）">
                      <input type="text" name="referrerCompany" maxLength={REFERRAL_LIMITS.company} className={inputCls} placeholder="株式会社〇〇" />
                    </Field>
                    <Field label="個人・法人" required>
                      <div className="flex flex-col gap-3 sm:flex-row sm:gap-6">
                        {REFERRER_TYPES.map((t) => (
                          <label key={t.value} className="flex cursor-pointer items-center gap-2 text-[15px] text-ink">
                            <input type="radio" name="referrerType" value={t.value} required checked={referrerType === t.value} onChange={() => setReferrerType(t.value)} className="h-4 w-4 accent-sekai-teal" />
                            {t.label}
                          </label>
                        ))}
                      </div>
                    </Field>
                    <Field label="メールアドレス" required>
                      <input type="email" name="referrerEmail" required maxLength={REFERRAL_LIMITS.email} className={inputCls} placeholder="example@email.com" />
                    </Field>
                    <Field label="電話番号" required>
                      <input type="tel" name="referrerPhone" required maxLength={REFERRAL_LIMITS.phone} className={inputCls} placeholder="090-1234-5678" />
                    </Field>
                  </fieldset>

                  <fieldset className="space-y-6">
                    <legend className="mb-2 w-full border-t border-rule pt-8 text-[1.0625rem] font-bold text-ink">ご紹介いただくオーナー様の情報</legend>
                    <Field label="お名前" required>
                      <input type="text" name="ownerName" required maxLength={REFERRAL_LIMITS.name} className={inputCls} placeholder="鈴木 花子" />
                    </Field>
                    <p className="-mb-2 text-[13px] text-ink/60">電話番号かメールアドレスの、どちらか 1 つは必ずご記入ください。</p>
                    <div className="grid gap-6 sm:grid-cols-2">
                      <Field label="電話番号">
                        <input type="tel" name="ownerPhone" maxLength={REFERRAL_LIMITS.phone} className={inputCls} placeholder="090-1234-5678" />
                      </Field>
                      <Field label="メールアドレス">
                        <input type="email" name="ownerEmail" maxLength={REFERRAL_LIMITS.email} className={inputCls} placeholder="owner@email.com" />
                      </Field>
                    </div>
                    <Field label="物件の所在地（任意）">
                      <input type="text" name="ownerLocation" maxLength={REFERRAL_LIMITS.location} className={inputCls} placeholder="都道府県・市区町村まで（例: 千葉県いすみ市）" />
                    </Field>
                    <Field label="現在の状況" required>
                      <div className="grid gap-2 sm:grid-cols-2">
                        {OWNER_STATUSES.map((o) => (
                          <label
                            key={o.value}
                            className={`cursor-pointer rounded-md border px-3 py-3 text-[14px] font-bold text-ink transition ${ownerStatus === o.value ? 'border-sekai-teal bg-teal-tint' : 'border-rule bg-paper hover:border-ink/40'}`}
                          >
                            <input type="radio" name="ownerStatus" value={o.value} required checked={ownerStatus === o.value} onChange={() => setOwnerStatus(o.value)} className="sr-only" />
                            {o.label}
                          </label>
                        ))}
                      </div>
                    </Field>
                    <Field label="補足（任意）">
                      <textarea name="note" rows={4} maxLength={REFERRAL_LIMITS.note} className={inputCls + ' resize-none'} placeholder="ご関係・ご連絡しやすい時間帯・お困りのことなど" />
                    </Field>
                  </fieldset>

                  <div className="space-y-4 border-t border-rule pt-8">
                    <label className="flex cursor-pointer items-start gap-3 text-[14px] leading-[1.8] text-ink">
                      <input type="checkbox" name="ownerConsent" required className="mt-1 h-4 w-4 shrink-0 accent-sekai-teal" />
                      <span>
                        オーナー様から、SEKAI STAY の担当者がご連絡することについて了承を得ています
                        <span className="ml-1 text-sekai-teal">*</span>
                      </span>
                    </label>
                  </div>

                  <div className="space-y-3">
                    {error && (
                      <div role="alert" className="rounded-md border border-red-300 bg-red-50 px-4 py-3 text-[14px] font-bold text-red-700">
                        {error}
                      </div>
                    )}
                    <button
                      type="submit"
                      disabled={submitting}
                      className="group inline-flex min-h-[54px] w-full items-center justify-center gap-2 rounded-md bg-navy px-8 text-[15px] font-bold text-white transition-all hover:-translate-y-0.5 hover:bg-navy-hover disabled:opacity-50 disabled:hover:translate-y-0"
                    >
                      {submitting ? '送信中...' : '紹介する'}
                    </button>
                    <p className="text-center text-[12px] text-ink/50">
                      送信により<a href="/privacy" className="font-bold text-sekai-teal hover:underline">プライバシーポリシー</a>に同意したものとみなします
                    </p>
                  </div>
                </form>

                <p className="mt-8 text-center text-[13px] leading-[1.9] text-ink/60">
                  ご不明な点は担当 松本 凌輔（<a href="mailto:ryosuke@sekaichi.org" className="text-sekai-teal hover:underline">ryosuke@sekaichi.org</a>）までお問い合わせください。
                </p>
              </>
            )}
          </div>
        </section>
      </main>
      <Footer />
    </>
  )
}

function Field({ label, required, children }: { label: string; required?: boolean; children: React.ReactNode }) {
  return (
    <div>
      <label className="mb-2 block text-[14px] font-bold text-ink">
        {label}
        {required && <span className="ml-1 text-sekai-teal">*</span>}
      </label>
      {children}
    </div>
  )
}
