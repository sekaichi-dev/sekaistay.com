"use client";

/* 室内タブレットの本人確認（/checkin/<物件ID>・室内の印が有効な端末で、対象は lib/checkin-roster-confirm.ts の物件だけ・2026-12-17）
 * 名簿は到着前に登録済みなので、ここでは「登録者の中から自分を選ぶ → 撮影」だけ。氏名・居住地は入力させない。
 *  - 最初の画面には名前を出さない（置きっぱなしの端末に前の組の名前が残らないように）。押したときに取り直す
 *  - 名前は伏せ字だけをサーバーから受け取る。滞在中の予約を決められない・登録が無い・読めないときは今までのフォームに切り替える
 *  - 国外在住かどうかはサーバーが登録内容から決める（passport=true なら旅券も撮影）。分からない人にだけ居住地を聞く
 *  - 一定時間さわらなければ最初の画面を取り直す（写真も選んだ名前も消える）
 */

import { useCallback, useEffect, useRef, useState } from "react";
import CheckinVerifyForm, { CameraCapture, T, detectLang, getGeo, hasCameraApi, type Kind, type Lang, type Shot } from "@/components/checkin/CheckinVerifyForm";
import { compressImage, readIntoMemory, reportFailure, uploadPhoto } from "@/components/guest-register/photo-upload";
import { CHECKIN_KIOSK_BACK_SEC, kioskBackTick } from "@/lib/checkin-kiosk";
import { confirmIdleLimitMs } from "@/lib/checkin-idle";

const C: Record<Lang, {
  lead: string; steps: string[]; start: string; loading: string;
  listTitle: string; listLead: string; done: string; notListed: string;
  chosen: string; back: string; needPassport: string;
  errExpired: string; errRate: string; errResidence: string; errSelfie: string; errPassport: string; toForm: string;
}> = {
  ja: {
    lead: "事前のご登録ありがとうございます。ご到着後は、ご登録の確認と写真の撮影だけで完了します。宿泊される方全員、お一人ずつお願いします。",
    steps: ["ご自身のお名前を選ぶ", "顔の横に身分証を持って撮影する", "送信する"],
    start: "はじめる", loading: "確認しています…",
    listTitle: "ご自身のお名前を押してください", listLead: "個人情報を守るため、お名前の一部だけを表示しています。", done: "撮影済み",
    notListed: "お名前がない方・まだ登録していない方はこちら",
    chosen: "ご登録のお名前", back: "お名前を選び直す", needPassport: "ご登録の内容により、パスポートの顔写真ページも撮影してください。",
    errExpired: "ご登録の内容を確認できませんでした。最初の画面からやり直すか、下のボタンからお手続きください。",
    errRate: "送信回数の上限に達しました。時間をおいてお試しください。",
    errResidence: "お住まいを選択してください", errSelfie: "顔＋身分証の写真を撮影してください", errPassport: "パスポートの顔写真ページを撮影してください",
    toForm: "お名前を入力して手続きする",
  },
  en: {
    lead: "Thank you for registering in advance. Now that you have arrived, just confirm your registration and take a photo. Every guest needs to do this, one at a time.",
    steps: ["Choose your name", "Take a photo holding your ID next to your face", "Send"],
    start: "Start", loading: "Checking…",
    listTitle: "Tap your name", listLead: "To protect your privacy, only part of each name is shown.", done: "Done",
    notListed: "My name is not here / I have not registered yet",
    chosen: "Registered name", back: "Choose a different name", needPassport: "Based on your registration, please also photograph your passport photo page.",
    errExpired: "We could not confirm your registration. Please start again, or use the button below to continue.",
    errRate: "Too many requests. Please try again later.",
    errResidence: "Please select where you live", errSelfie: "Please take the face + ID photo", errPassport: "Please photograph the passport photo page",
    toForm: "Enter my name instead",
  },
  ko: {
    lead: "사전 등록해 주셔서 감사합니다. 도착 후에는 등록 확인과 사진 촬영만 하시면 됩니다. 투숙하시는 모든 분이 한 분씩 진행해 주세요.",
    steps: ["본인 이름 선택", "얼굴 옆에 신분증을 들고 촬영", "전송"],
    start: "시작하기", loading: "확인 중…",
    listTitle: "본인의 이름을 눌러 주세요", listLead: "개인정보 보호를 위해 이름의 일부만 표시합니다.", done: "촬영 완료",
    notListed: "이름이 없거나 아직 등록하지 않으신 분",
    chosen: "등록된 이름", back: "이름 다시 선택", needPassport: "등록 내용에 따라 여권 사진면도 촬영해 주세요.",
    errExpired: "등록 내용을 확인할 수 없습니다. 처음 화면부터 다시 하시거나 아래 버튼으로 진행해 주세요.",
    errRate: "전송 횟수 한도에 도달했습니다. 잠시 후 다시 시도해 주세요.",
    errResidence: "거주지를 선택하세요", errSelfie: "얼굴＋신분증 사진을 촬영하세요", errPassport: "여권 사진면을 촬영하세요",
    toForm: "이름을 입력하여 진행",
  },
  zh: {
    lead: "感谢您提前登记。抵达后只需确认登记信息并拍照即可。请每位住客逐一完成。",
    steps: ["选择您的姓名", "将证件举在脸旁拍照", "发送"],
    start: "开始", loading: "确认中…",
    listTitle: "请点击您的姓名", listLead: "为保护个人信息，仅显示姓名的一部分。", done: "已拍摄",
    notListed: "没有我的姓名／尚未登记",
    chosen: "登记姓名", back: "重新选择姓名", needPassport: "根据您的登记内容，请同时拍摄护照照片页。",
    errExpired: "无法确认您的登记信息。请从初始画面重新开始，或使用下方按钮继续。",
    errRate: "发送次数已达上限，请稍后再试。",
    errResidence: "请选择居住地", errSelfie: "请拍摄脸部＋证件照片", errPassport: "请拍摄护照照片页",
    toForm: "输入姓名办理",
  },
};

interface Guest { ref: string; masked: string; passport: boolean | null }
type Screen = "start" | "loading" | "list" | "person" | "done" | "form";

const LIST_TIMEOUT_MS = 20_000;

export default function CheckinTablet(props: { propertyId: string; propertyName: string; propertyNameEn: string }) {
  const { propertyId } = props;
  const [lang, setLang] = useState<Lang>("ja");
  useEffect(() => { setLang(detectLang()); }, []);
  const t = T[lang];
  const c = C[lang];

  const [screen, setScreen] = useState<Screen>("start");
  const [guests, setGuests] = useState<Guest[]>([]);
  const [doneRefs, setDoneRefs] = useState<string[]>([]);
  const [chosen, setChosen] = useState<Guest | null>(null);
  const [jaResident, setJaResident] = useState<boolean | null>(null);
  const [selfie, setSelfie] = useState<Shot | null>(null);
  const [passport, setPassport] = useState<Shot | null>(null);
  const [camera, setCamera] = useState<Kind | null>(null);
  const [busy, setBusy] = useState<Kind | null>(null);
  const [consent, setConsent] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [expired, setExpired] = useState(false);
  const [receiptId, setReceiptId] = useState("");
  const [backIn, setBackIn] = useState(0);
  const [cameraApi, setCameraApi] = useState(true);
  useEffect(() => { setCameraApi(hasCameraApi()); }, []);

  // ページごと取り直す（画面に残った名前・写真を確実に消し、室内の印も確かめ直す）
  const goStart = useCallback(() => { window.location.assign(`/checkin/${encodeURIComponent(propertyId)}`); }, [propertyId]);

  // 戻る操作などで古い画面がそのまま復元されたら取り直す
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => { if (e.persisted) window.location.reload(); };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);

  // 無操作で最初の画面へ。スリープから戻った直後のタップで期限切れの画面が延命しないよう、操作を記録する前に期限を見る
  const workingRef = useRef(false);
  workingRef.current = submitting || busy !== null;
  const idleLimit = screen === "list" || screen === "person" || screen === "form" ? confirmIdleLimitMs(screen, camera !== null) : 0;
  useEffect(() => {
    if (!idleLimit) return;
    let last = Date.now();
    let leaving = false;
    const check = () => {
      if (workingRef.current) last = Date.now();
      if (!leaving && Date.now() - last >= idleLimit) { leaving = true; goStart(); }
      return leaving;
    };
    const touch = () => { if (!check()) last = Date.now(); };
    const events = ["pointerdown", "keydown", "input", "scroll"] as const;
    for (const ev of events) window.addEventListener(ev, touch, { capture: true, passive: true });
    document.addEventListener("visibilitychange", check);
    const id = window.setInterval(check, 1000);
    return () => {
      for (const ev of events) window.removeEventListener(ev, touch, { capture: true });
      document.removeEventListener("visibilitychange", check);
      window.clearInterval(id);
    };
  }, [idleLimit, goStart]);

  useEffect(() => {
    if (screen !== "done") return;
    const id = window.setTimeout(() => {
      const { remaining, reset } = kioskBackTick(backIn);
      if (reset) goStart(); else setBackIn(remaining);
    }, 1000);
    return () => window.clearTimeout(id);
  }, [screen, backIn, goStart]);

  function clearPerson() {
    for (const s of [selfie, passport]) if (s) URL.revokeObjectURL(s.previewUrl);
    setSelfie(null); setPassport(null); setJaResident(null); setConsent(false); setError(""); setExpired(false); setChosen(null); setReceiptId("");
  }

  async function loadList() {
    clearPerson();
    setScreen("loading");
    const ac = new AbortController();
    const timer = window.setTimeout(() => ac.abort(), LIST_TIMEOUT_MS);
    let list: Guest[] = [];
    try {
      const res = await fetch("/api/checkin-confirm", {
        method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store", signal: ac.signal,
        body: JSON.stringify({ action: "list", propertyId }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; guests?: Guest[] };
      if (res.ok && data.ok && Array.isArray(data.guests)) list = data.guests;
    } catch { /* 読めないときは下で今までのフォームに切り替える */ } finally {
      window.clearTimeout(timer);
    }
    setGuests(list);
    setScreen(list.length > 0 ? "list" : "form");
  }

  const needsPassport = chosen ? (chosen.passport ?? (jaResident === null ? null : !jaResident)) : null;

  async function onPhoto(kind: Kind, file: File | null, method: Shot["method"]) {
    if (!file) return;
    setError("");
    setBusy(kind);
    const info = (f: File) => `checkin ${kind} ${f.type || "(no type)"} ${f.size}B`;
    try {
      const source = await readIntoMemory(file);
      if (!source) { setError(t.errUnreadable); reportFailure("read", "UNREADABLE", info(file), propertyId); return; }
      let compressed: File;
      try {
        const r = await compressImage(source, 1600, 450_000, `${kind}.jpg`);
        compressed = r.file;
        if (!r.compressed) reportFailure("compress-fallback", "ORIGINAL_SENT", info(source), propertyId);
      } catch {
        setError(t.errTooLarge); reportFailure("compress", "TOO_LARGE", info(file), propertyId); return;
      }
      try {
        const fileId = await uploadPhoto(compressed, propertyId);
        const old = kind === "selfie" ? selfie : passport;
        if (old) URL.revokeObjectURL(old.previewUrl);
        (kind === "selfie" ? setSelfie : setPassport)({ fileId, previewUrl: URL.createObjectURL(compressed), method });
      } catch (e) {
        setError(t.errUpload); reportFailure("upload", String((e as Error)?.message || e), info(compressed), propertyId);
      }
    } finally {
      setBusy(null);
    }
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (!chosen) return;
    if (needsPassport === null) return setError(c.errResidence);
    if (!selfie) return setError(c.errSelfie);
    if (needsPassport && !passport) return setError(c.errPassport);
    if (!consent) return setError(t.errConsent);
    setSubmitting(true);
    try {
      const geo = await getGeo(false);
      const res = await fetch("/api/checkin-confirm", {
        method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store",
        body: JSON.stringify({
          action: "send",
          payload: {
            propertyId, ref: chosen.ref, selfieFileId: selfie.fileId, passportFileId: needsPassport ? passport?.fileId || "" : "",
            method: selfie.method === "file" || (needsPassport && passport?.method === "file") ? "file" : "camera",
            ...(chosen.passport === null ? { jaResident: jaResident === true } : {}),
            geo,
          },
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; receiptId?: string; code?: string };
      if (!res.ok || !data.ok) {
        const code = data.code || `HTTP ${res.status}`;
        const messages: Record<string, string> = {
          changed: c.errExpired, entry: c.errExpired, rate: c.errRate, residence: c.errResidence, passport: c.errPassport, photoRead: t.errUnreadable, photoUpload: t.errUpload,
        };
        setError(messages[code] || t.errSubmit);
        setExpired(code === "changed" || code === "entry");
        reportFailure("submit", code, "checkin tablet", propertyId);
        return;
      }
      setDoneRefs((prev) => [...prev, chosen.ref]);
      clearPerson();
      setReceiptId(data.receiptId || "");
      setBackIn(CHECKIN_KIOSK_BACK_SEC);
      setScreen("done");
      window.scrollTo({ top: 0 });
    } catch (err) {
      setError(t.errSubmit);
      reportFailure("submit", String((err as Error)?.message || err), "checkin tablet fetch threw", propertyId);
    } finally {
      setSubmitting(false);
    }
  }

  // 今までのフォーム（未登録の方・予約を特定できないとき）。受付は /api/checkin-verify のまま
  if (screen === "form") {
    return <CheckinVerifyForm propertyId={propertyId} propertyName={props.propertyName} propertyNameEn={props.propertyNameEn} initialLang={lang} />;
  }

  const propertyLabel = lang !== "ja" && props.propertyNameEn ? props.propertyNameEn : props.propertyName;
  const card = "rounded-switch-lg border border-switch-stone-border bg-white";
  const primary = "w-full rounded-switch-md bg-switch-teal px-6 py-4 text-[17px] font-bold text-white hover:bg-switch-teal-deep disabled:opacity-50 transition-colors";
  const secondary = "w-full rounded-switch-md border border-switch-stone-border bg-white px-5 py-3.5 text-[14px] font-semibold text-switch-charcoal hover:bg-switch-stone-over disabled:opacity-50 transition-colors";

  const shotRow = (kind: Kind, shot: Shot | null) => {
    const cls = `inline-flex items-center gap-2 rounded-switch-md px-5 py-3 text-[15px] font-semibold cursor-pointer transition-colors disabled:opacity-50 ${shot ? "border border-switch-stone-border bg-white text-switch-charcoal hover:bg-switch-stone-over" : "bg-switch-teal text-white hover:bg-switch-teal-deep"}`;
    const label = busy === kind ? t.uploading : shot ? t.retake : `📷 ${t.take}`;
    return (
      <div className={`${card} p-4 sm:p-5`}>
        <h2 className="text-[16px] font-bold text-switch-charcoal">{kind === "selfie" ? t.selfie : t.passport}</h2>
        <p className="mt-1 text-[13px] text-switch-gray-mid leading-relaxed">{kind === "selfie" ? t.selfieWhy : t.passportWhy}</p>
        {kind === "selfie" && (
          <ul className="mt-2 text-[13px] text-switch-gray-dark leading-relaxed list-disc pl-5">{t.selfieTips.map((tip) => <li key={tip}>{tip}</li>)}</ul>
        )}
        <div className="mt-4 flex items-center gap-4 flex-wrap">
          {shot && <img src={shot.previewUrl} alt="" className={`rounded-switch-md border border-switch-teal bg-white object-cover ${kind === "selfie" ? "w-[96px] aspect-[3/4]" : "w-[128px] aspect-[4/3]"}`} />}
          {cameraApi ? (
            <button type="button" disabled={!!busy} onClick={() => setCamera(kind)} className={cls}>{label}</button>
          ) : (
            <label className={cls}>
              <input type="file" accept="image/*" capture={kind === "selfie" ? "user" : "environment"} className="hidden" disabled={!!busy}
                onClick={(e) => { (e.target as HTMLInputElement).value = ""; }}
                onChange={(e) => void onPhoto(kind, e.target.files?.[0] || null, "file")} />
              {label}
            </label>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="min-h-screen bg-switch-cloud">
      <header className="bg-switch-charcoal">
        <div className="max-w-xl mx-auto px-5 py-4 flex items-center justify-between gap-4">
          <button type="button" onClick={goStart} disabled={submitting} aria-label={t.home} className="shrink-0 p-1 -m-1">
            <img src="/images/switch/logo-lockup.png" alt="SEKAI STAY" className="h-[22px] w-auto invert" />
          </button>
          <div className="inline-flex rounded-pill border border-white/25 overflow-hidden text-[11px] sm:text-[12px] font-semibold sm:tracking-wide">
            {(Object.keys(T) as Lang[]).map((l) => (
              <button key={l} type="button" onClick={() => setLang(l)}
                className={`px-2 sm:px-2.5 py-1.5 text-center whitespace-nowrap transition-colors ${lang === l ? "bg-white text-switch-charcoal" : "text-white/70 hover:text-white"}`}>
                {T[l].label}
              </button>
            ))}
          </div>
        </div>
      </header>
      {camera && (
        <CameraCapture kind={camera} t={t} onClose={() => setCamera(null)}
          onCapture={(file) => { const kind = camera; setCamera(null); void onPhoto(kind, file, "camera"); }} />
      )}

      <main className="max-w-xl mx-auto px-5 py-8">
        {(screen === "start" || screen === "loading") && (
          <>
            <h1 className="text-[24px] font-bold text-switch-charcoal tracking-tight mb-1">{t.title}</h1>
            <p className="text-[13px] text-switch-gray-mid mb-4">{t.property}: <span className="text-switch-charcoal font-semibold">{propertyLabel}</span></p>
            <p className="text-[15px] text-switch-gray-dark leading-relaxed mb-6">{c.lead}</p>
            <ol className="mb-8 border-t border-switch-stone-border">
              {c.steps.map((s, i) => (
                <li key={s} className="flex items-baseline gap-4 border-b border-switch-stone-border py-3.5 text-[15px] text-switch-charcoal">
                  <span className="font-mono-editorial text-[12px] text-switch-teal-deep">{`0${i + 1}`}</span>{s}
                </li>
              ))}
            </ol>
            <button type="button" onClick={() => void loadList()} disabled={screen === "loading"} className={primary}>{screen === "loading" ? c.loading : c.start}</button>
            <p className="mt-5 text-[11.5px] text-switch-gray-mid leading-relaxed">{t.legal}</p>
          </>
        )}

        {screen === "list" && (
          <>
            <h1 className="text-[24px] font-bold text-switch-charcoal tracking-tight mb-2">{c.listTitle}</h1>
            <p className="text-[14px] text-switch-gray-dark leading-relaxed mb-6">{c.listLead}</p>
            <ul className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-8">
              {guests.map((g) => {
                const done = doneRefs.includes(g.ref);
                return (
                  <li key={g.ref}>
                    <button type="button" disabled={done} onClick={() => { setChosen(g); setScreen("person"); window.scrollTo({ top: 0 }); }}
                      className={`w-full min-h-[64px] rounded-switch-lg border px-5 py-4 text-left text-[18px] font-bold break-all transition-colors ${done ? "border-switch-stone-border bg-switch-stone-02 text-switch-gray-mid" : "border-switch-teal bg-white text-switch-charcoal hover:bg-switch-teal-tint"}`}>
                      {g.masked}
                      {done && <span className="block mt-0.5 text-[12px] font-semibold text-switch-teal-deep">✓ {c.done}</span>}
                    </button>
                  </li>
                );
              })}
            </ul>
            <button type="button" onClick={() => setScreen("form")} className={secondary}>{c.notListed}</button>
          </>
        )}

        {screen === "person" && chosen && (
          <form onSubmit={onSubmit} noValidate>
            <fieldset disabled={submitting} className="space-y-5 min-w-0 border-0 p-0 m-0">
              <div className="flex items-end justify-between gap-4">
                <div className="min-w-0">
                  <p className="text-[12px] text-switch-gray-mid">{c.chosen}</p>
                  <h1 className="text-[22px] font-bold text-switch-charcoal break-all">{chosen.masked}</h1>
                </div>
                <button type="button" disabled={!!busy} onClick={() => { clearPerson(); setScreen("list"); }}
                  className="shrink-0 py-1 text-[13px] text-switch-gray-mid underline underline-offset-2 disabled:opacity-50">{c.back}</button>
              </div>
              {chosen.passport === null && (
                <div className={`${card} p-4 sm:p-5`}>
                  <h2 className="text-[16px] font-bold text-switch-charcoal mb-3">{t.residence}</h2>
                  <div className="grid grid-cols-2 gap-2">
                    {([true, false] as const).map((v) => (
                      <button key={String(v)} type="button" aria-pressed={jaResident === v} onClick={() => setJaResident(v)}
                        className={`rounded-switch-md border px-3 py-3 text-[14px] font-semibold transition-colors ${jaResident === v ? "border-switch-teal bg-switch-teal-tint text-switch-teal-deep" : "border-switch-stone-border bg-white text-switch-charcoal hover:bg-switch-stone-over"}`}>
                        {v ? t.resJa : t.resAbroad}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {chosen.passport === true && <p className="text-[14px] text-switch-gray-dark leading-relaxed">{c.needPassport}</p>}
              {shotRow("selfie", selfie)}
              {needsPassport && shotRow("passport", passport)}
              <label className="flex items-start gap-3 text-[13px] text-switch-gray-dark leading-relaxed">
                <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-0.5 h-5 w-5 shrink-0 accent-switch-teal" />
                <span>{t.consent}</span>
              </label>
              {error && <p className="rounded-switch-md border border-danger-border bg-danger-bg px-4 py-3 text-[13px] text-danger" role="alert">{error}</p>}
              {expired ? (
                <div className="space-y-3">
                  <button type="button" onClick={goStart} className={primary}>{t.home}</button>
                  <button type="button" onClick={() => setScreen("form")} className={secondary}>{c.toForm}</button>
                </div>
              ) : (
                <button type="submit" disabled={submitting || !!busy} className={primary}>{submitting ? t.submitting : t.submit}</button>
              )}
              <p className="text-[11.5px] text-switch-gray-mid leading-relaxed">{t.legal}</p>
            </fieldset>
          </form>
        )}

        {screen === "done" && (
          <>
            <div className="rounded-switch-lg border border-switch-teal bg-switch-teal-tint p-6">
              <h1 className="text-[22px] font-bold text-switch-teal-deep mb-2">✓ {t.doneTitle}</h1>
              <p className="text-[15px] text-switch-charcoal leading-relaxed mb-4">{t.doneBody}</p>
              <p className="text-[13px] text-switch-gray-mid">{t.receipt}: <span className="font-mono-editorial text-switch-charcoal">{receiptId}</span></p>
            </div>
            <div className="mt-8 space-y-3">
              <button type="button" onClick={() => void loadList()} className={primary}>{t.kioskNext}</button>
              <button type="button" onClick={goStart} className={secondary}>{t.home}</button>
              <p className="text-[13px] text-switch-gray-mid leading-[1.8]">{t.kioskAutoBack(backIn)}</p>
            </div>
          </>
        )}
      </main>
    </div>
  );
}
