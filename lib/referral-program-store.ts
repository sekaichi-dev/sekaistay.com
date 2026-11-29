// ご紹介プログラムの受付の保存と、既存リードとの照合用データの取得。
// テーブル: referral_program_submissions（supabase/migrations/20261129_referral_program_submissions.sql）

import { getSupabaseAdmin } from "./supabase";
import type { ExistingContact, ReferralSubmission } from "./referral-program";

const PAGE = 1000;

export async function insertReferralSubmission(input: {
  s: ReferralSubmission;
  kind: "real" | "test";
  matchStatus: "none" | "hit" | "error";
  matchDetail: unknown;
  clientIp: string;
  userAgent?: string;
}): Promise<{ id: string; created_at: string }> {
  const { s } = input;
  const { data, error } = await getSupabaseAdmin()
    .from("referral_program_submissions")
    .insert({
      referrer_name: s.referrerName,
      referrer_company: s.referrerCompany || null,
      referrer_type: s.referrerType,
      referrer_email: s.referrerEmail,
      referrer_phone: s.referrerPhone,
      owner_name: s.ownerName,
      owner_phone: s.ownerPhone || null,
      owner_email: s.ownerEmail || null,
      owner_location: s.ownerLocation || null,
      owner_status: s.ownerStatus,
      note: s.note || null,
      owner_consent: true,
      match_status: input.matchStatus,
      match_detail: input.matchDetail ?? null,
      kind: input.kind,
      client_ip: input.clientIp,
      user_agent: input.userAgent ?? null,
    })
    .select("id, created_at")
    .single();
  if (error || !data) throw new Error(`referral_program_submissions insert failed: ${error?.message || "no row"}`);
  return data as { id: string; created_at: string };
}

export async function markReferralNotifyFailed(id: string): Promise<void> {
  const { error } = await getSupabaseAdmin()
    .from("referral_program_submissions")
    .update({ notify_failed_at: new Date().toISOString() })
    .eq("id", id);
  if (error) throw new Error(`referral_program_submissions update failed: ${error.message}`);
}

/** 一意キー順に全ページ取る（PostgREST は 1,000 行で黙って切れる）。 */
async function fetchAll<T>(table: string, columns: string, apply: (q: any) => any): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const q = apply(getSupabaseAdmin().from(table).select(columns)).order("id").range(from, from + PAGE - 1);
    const { data, error } = await q;
    if (error) throw new Error(`${table} select failed: ${error.message}`);
    out.push(...((data || []) as T[]));
    if (!data || data.length < PAGE) return out;
  }
}

/**
 * 照合用に、サイトのお問い合わせ（lead_submissions）と過去のご紹介の連絡先を取る。
 * 電話は書式がばらばらなので DB 側では絞れず、全件を取ってコード側でそろえて比べる。
 */
export async function loadExistingContacts(): Promise<ExistingContact[]> {
  type LeadRow = { id: string; created_at: string; name: string; email: string | null; phone: string | null };
  type RefRow = { id: string; created_at: string; owner_name: string; owner_email: string | null; owner_phone: string | null };
  const [leads, refs] = await Promise.all([
    fetchAll<LeadRow>("lead_submissions", "id, created_at, name, email, phone", (q) => q.eq("kind", "real")),
    fetchAll<RefRow>("referral_program_submissions", "id, created_at, owner_name, owner_email, owner_phone", (q) =>
      q.eq("kind", "real").is("notify_failed_at", null),
    ),
  ]);
  return [
    ...leads.map((r) => ({ source: "lead" as const, createdAt: r.created_at, name: r.name, email: r.email, phone: r.phone })),
    ...refs.map((r) => ({
      source: "referral" as const,
      createdAt: r.created_at,
      name: r.owner_name,
      email: r.owner_email,
      phone: r.owner_phone,
    })),
  ];
}
