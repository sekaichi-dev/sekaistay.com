// ゲストの端末で起きた失敗（写真アップロード・送信）の記録。ゲストが OTA で知らせてくれない限り
// 誰にも見えなかった失敗を、Vercel ログと Slack（設定時）で見えるようにする。
import { NextRequest, NextResponse } from "next/server";
import { allowedOrigin, getClientIp, makeRateLimiter } from "@/lib/guest-register-request";
import { postToSlack } from "@/lib/slack-notify";
import { clientFailureHint, clientFailureNeedsAction, clientFailureNotice, shouldRetrySlackPost } from "@/lib/guest-register";

export const runtime = "nodejs";

const checkRate = makeRateLimiter(30, 60 * 60 * 1000);
const clip = (v: unknown, n: number) => (typeof v === "string" ? v.slice(0, n) : "");

export async function POST(req: NextRequest) {
  if (!allowedOrigin(req)) return NextResponse.json({ ok: false }, { status: 403 });
  if (!checkRate(getClientIp(req))) return NextResponse.json({ ok: false }, { status: 429 });
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false }, { status: 400 });
  }
  const line = [
    `stage=${clip(body.stage, 40)}`,
    `message=${clip(body.message, 300)}`,
    `detail=${clip(body.detail, 300)}`,
    `booking=${clip(body.bookingRef, 12)}`,
    `ua=${req.headers.get("user-agent") || ""}`,
  ].join(" | ");
  console.error("[guest-register] client failure:", line);
  const channel = (process.env.SLACK_GUEST_REGISTER_ALERT_CHANNEL_ID || "").trim();
  // 対応不要の記録（原本送信・迂回で成功など）は Vercel ログだけ。Slack は人が動くべき失敗だけ（2026-10-22）
  // 同じ予約・同じ失敗の繰り返しは 1 日 1 件、テスト予約は出さない（Vercel ログには全件残る・止め方 REGISTER_FAILURE_BUNDLE=off）
  if (channel && clientFailureNeedsAction(clip(body.stage, 40))) {
    const notice = clientFailureNotice({ stage: clip(body.stage, 40), bookingRef: clip(body.bookingRef, 12), message: clip(body.message, 300), userAgent: req.headers.get("user-agent") || "" });
    if (notice.notify) {
      const hint = clientFailureHint(clip(body.stage, 40));
      const text = `宿泊者名簿フォームでゲスト側の失敗\n${line}${hint ? `\n${hint}` : ""}`;
      // 送信中に重なった同じ失敗は束ねて捨てているので、失敗したら同じ中身で 1 回だけ送り直す（timeout・ratelimited は除く）
      let r: { ok: boolean; error?: string } = await postToSlack(channel, { text }).catch((e) => ({ ok: false, error: String(e) }));
      if (!r.ok && shouldRetrySlackPost(r.error)) r = await postToSlack(channel, { text }).catch((e) => ({ ok: false, error: String(e) }));
      if (!r.ok) {
        notice.release();
        console.error("[guest-register] telemetry slack failed:", r.error);
      }
    }
  }
  return NextResponse.json({ ok: true });
}
