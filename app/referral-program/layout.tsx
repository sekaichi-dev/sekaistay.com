import type { Metadata } from 'next'

// 紹介プログラム資料の 8 ページ目から案内する限定公開ページ。
// 検索に出さない（noindex）・sitemap / ナビ / フッターには載せない。
export const metadata: Metadata = {
  title: 'ご紹介フォーム', // 親の template で「ご紹介フォーム | SEKAI STAY」
  description: 'SEKAI STAY ご紹介プログラムのご紹介フォームです。',
  robots: { index: false, follow: false, googleBot: { index: false, follow: false } },
  alternates: { canonical: null },
}

export default function ReferralProgramLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>
}
