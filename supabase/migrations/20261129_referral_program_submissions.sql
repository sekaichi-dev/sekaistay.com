-- ご紹介プログラム（sekaistay.com/referral-program・限定公開）の受付台帳。
-- 旧紹介制度の referrers（紹介コード・振込先）とは別。振込先口座・紹介コードは持たない。
-- created_at が「ご紹介から1年以内」の起算日になる。
-- 適用先: 本番 competitor-intel（eorqerlewysynrnkdavc）。

create table if not exists public.referral_program_submissions (
  id                uuid primary key default gen_random_uuid(),
  created_at        timestamptz not null default now(),
  referrer_name     text not null,
  referrer_company  text,
  referrer_type     text not null check (referrer_type in ('individual', 'corporate')),
  referrer_email    text not null,
  referrer_phone    text not null,
  owner_name        text not null,
  owner_phone       text,
  owner_email       text,
  owner_location    text,
  owner_status      text not null check (owner_status in ('self', 'delegated', 'starting', 'unknown')),
  note              text,
  owner_consent     boolean not null default false,
  match_status      text not null check (match_status in ('none', 'hit', 'error')),
  match_detail      jsonb,
  -- 担当へメールも Slack も届かず、紹介者に再送を頼んだ時刻（この行は照合の対象外）
  notify_failed_at  timestamptz,
  kind              text not null default 'real' check (kind in ('real', 'test')),
  client_ip         text,
  user_agent        text,
  constraint referral_program_owner_contact check (owner_phone is not null or owner_email is not null)
);

alter table public.referral_program_submissions add column if not exists notify_failed_at timestamptz;

create index if not exists idx_referral_program_created_at on public.referral_program_submissions (created_at desc);
create index if not exists idx_referral_program_owner_email on public.referral_program_submissions (lower(owner_email));

-- 他のテーブルと同じく、サーバー（service_role）だけが読み書きする。
alter table public.referral_program_submissions enable row level security;

drop policy if exists referral_program_submissions_service_all on public.referral_program_submissions;
create policy referral_program_submissions_service_all on public.referral_program_submissions
  as permissive for all to service_role
  using (true) with check (true);

revoke all on public.referral_program_submissions from anon, authenticated;
