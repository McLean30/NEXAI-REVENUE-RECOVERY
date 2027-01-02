"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAction } from "@/components/revenue-intelligence/use-action";
import { saveSequenceAction } from "@/lib/actions/conversations";
import type { SequenceDetail } from "@/lib/data/conversations";
import { checkSmsBody } from "@/lib/sms/compose";
import { STRATEGIES, defaultStepText, strategiesFor, strategyOf, strategySettings, strategySteps, type FollowupStrategy } from "@/lib/followups/templates";

type Step = { step_no: number; channel: "email" | "sms"; delay_days: number; subject: string | null; body: string; sender_identity: string };
const input = "mt-1 block w-full rounded-xl border border-line px-3 py-2 text-sm";

type Origin = { id: string; kind: "email_campaign" | "sms_campaign"; name: string; sent: boolean; basis: string | null };
const BASIS: Record<string, string> = { completed_service: "the customer's completed service", quote: "the customer's quotation", first_name: "first name only" };

/**
 * Sequence editor: strategy, steps, timing, limits and UK quiet hours. Saving never schedules anything; it needs approval.
 * A strategy fills in editable default steps (email only: Day 4 and Day 8 emails; email then SMS: Day 4 email and Day 8
 * SMS; SMS only: one Day 4 text), written for the original campaign's personalisation. Emails come from the client's
 * registered sender, texts from the client's registered phone. An existing sequence is never changed unless the
 * person edits it or picks a strategy.
 */
export function SequenceEditor({ clientId, clientName, origins, existing, senderEmail, smsSender }: {
  clientId: string; clientName: string; origins: Origin[]; existing: SequenceDetail | null; senderEmail: string | null; smsSender: string;
}) {
  const router = useRouter();
  const { run, pending, error } = useAction();
  const [name, setName] = useState(existing?.name ?? "Non-responder follow-up");
  const first = origins.find((o) => o.sent);
  const [origin, setOrigin] = useState(existing ? (existing.originCampaignId ?? existing.originSmsCampaignId ?? "") : (first?.id ?? ""));
  // An existing sequence keeps its own timing (older ones count each step from the previous step); nothing is changed silently.
  const sender = senderEmail ?? "";
  const firstStrategy: FollowupStrategy = strategiesFor(first?.kind ?? "email_campaign")[0];
  const [settings, setSettings] = useState<SequenceDetail["settings"]>(existing ? { ...existing.settings, timing: existing.settings.timing ?? ("after_previous" as const) } : strategySettings(firstStrategy));
  // Emails are always sent from the client's registered sender and texts from its registered phone (shown, not typed).
  const [steps, setSteps] = useState<Step[]>(existing?.steps.map((s) => ({ step_no: s.stepNo, channel: s.channel, delay_days: s.delayDays, subject: s.subject, body: s.body,
    sender_identity: s.channel === "email" && senderEmail ? senderEmail : s.channel === "sms" ? smsSender : s.senderIdentity }))
    ?? strategySteps(firstStrategy, first?.basis, sender, smsSender));
  const [edited, setEdited] = useState(false);
  const o = origins.find((x) => x.id === origin);
  const fromOriginal = settings.timing === "from_original";
  const current = strategyOf(steps);
  const offered = strategiesFor(o?.kind ?? "email_campaign");
  const set = (i: number, p: Partial<Step>) => { setEdited(true); setSteps(steps.map((s, j) => (j === i ? { ...s, ...p } : s))); };
  const chooseStrategy = (k: FollowupStrategy) => {
    setEdited(true);
    setSteps(strategySteps(k, o?.basis, sender, smsSender));
    setSettings({ ...settings, max_attempts: Math.max(settings.max_attempts, STRATEGIES[k].plan.length), strategy: k, timing: "from_original" });
  };
  const chooseOrigin = (id: string) => {
    setOrigin(id);
    const next = origins.find((x) => x.id === id);
    // A new, untouched sequence follows the chosen campaign's channel and personalisation with the matching default steps.
    if (!existing && !edited) { const k = strategiesFor(next?.kind ?? "email_campaign")[0]; setSteps(strategySteps(k, next?.basis, sender, smsSender)); setSettings(strategySettings(k)); }
  };
  return (
    <form className="space-y-4 rounded-2xl border border-line bg-surface p-4 shadow-card" onSubmit={(e) => { e.preventDefault(); if (!o) return;
      run(() => saveSequenceAction({ id: existing?.id ?? null, clientId, name, originKind: o.kind, originId: o.id, settings: { ...settings, ...(current !== "custom" ? { strategy: current } : {}) },
        steps: steps.map((s, i) => ({ ...s, step_no: i + 1, subject: s.channel === "email" ? s.subject : null })) }),
        { success: existing ? "Saved: approval withdrawn, review and approve again" : "Sequence saved as a draft", onDone: (id) => router.push(`/campaign-studio/follow-ups/${id}`) }); }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-xs font-semibold text-muted">Name<input className={input} value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={80} /></label>
        <label className="text-xs font-semibold text-muted">Follows up on
          <select className={input} value={origin} onChange={(e) => chooseOrigin(e.target.value)} disabled={!!existing} required>
            <option value="">Choose a sent campaign…</option>
            {origins.map((x) => <option key={x.id} value={x.id} disabled={!x.sent}>{x.kind === "sms_campaign" ? "SMS" : "Email"}: {x.name}{x.sent ? "" : " (not sent: can't be followed up)"}</option>)}
          </select></label>
      </div>
      {o && (
        <fieldset data-testid="fu-strategy">
          <legend className="mb-1 text-xs font-semibold text-navy">Strategy</legend>
          <div className="grid gap-2 sm:grid-cols-3">
            {offered.map((k) => (
              <label key={k} className={`flex cursor-pointer items-start gap-2 rounded-xl border p-3 text-sm ${current === k ? "border-teal bg-ice/60" : "border-line"}`}>
                <input type="radio" name="fu-strategy" className="mt-0.5 size-4" checked={current === k} onChange={() => chooseStrategy(k)} />
                <span><span className="block font-semibold text-navy">{STRATEGIES[k].label}</span><span className="block text-xs text-muted">{STRATEGIES[k].summary}</span></span>
              </label>))}
          </div>
          <p className="mt-1 text-xs text-muted">{current === "custom" ? "Custom steps: edit them below." : "Defaults only: edit any step, timing, text or channel below before approval."}
            {steps.some((s) => s.channel === "sms") && o.kind === "email_campaign" ? " Texts only go to customers with their own recorded SMS permission and a valid mobile: email permission never counts, and no one is emailed instead." : ""}</p>
        </fieldset>)}
      {o && <p className="text-xs text-muted" data-testid="fu-basis">Personalisation: {BASIS[o.basis ?? "first_name"] ?? "first name only"} (the same as the original campaign). A customer without the facts a step needs is held, never sent generic text.</p>}
      {!senderEmail && <p role="alert" className="rounded-xl bg-[#fef3f2] p-3 text-sm text-[#9f1c13]">This client has no registered sender email. Add it on the client&apos;s page first: follow-up emails are only sent from the client&apos;s registered, Brevo-verified sender.</p>}
      <fieldset className="grid gap-3 sm:grid-cols-5">
        <legend className="mb-1 text-xs font-semibold text-navy">Limits</legend>
        {([["expiry_days", "Stop after (days)", 1, 120], ["max_attempts", "Maximum follow-ups", 1, 5], ["min_gap_hours", "Min hours between", 24, 720], ["quiet_start_hour", "Quiet from (UK hour)", 0, 23], ["quiet_end_hour", "Quiet until (UK hour)", 0, 23]] as const).map(([k, l, mn, mx]) => (
          <label key={k} className="text-xs font-semibold text-muted">{l}<input type="number" min={mn} max={mx} className={input} value={settings[k]} onChange={(e) => setSettings({ ...settings, [k]: Number(e.target.value) })} /></label>))}
      </fieldset>
      <label className="block text-xs font-semibold text-muted">Timing
        <select className={input} value={settings.timing} onChange={(e) => setSettings({ ...settings, timing: e.target.value as "from_original" | "after_previous" })} data-testid="fu-timing">
          <option value="from_original">Each step counts days from the original send (recommended: Day 4, Day 8)</option>
          <option value="after_previous">Each step counts days from the previous step</option>
        </select></label>
      <ol className="space-y-3">
        {steps.map((s, i) => {
          const sms = s.channel === "sms" ? checkSmsBody(s.body, clientName) : null;
          return (
            <li key={i} className="rounded-xl border border-line p-3">
              <div className="flex flex-wrap items-end gap-2">
                <span className="text-sm font-semibold text-navy">Step {i + 1}</span>
                <label className="text-xs font-semibold text-muted">Channel<select className={input} value={s.channel} onChange={(e) => { const ch = e.target.value as Step["channel"]; set(i, { channel: ch, sender_identity: ch === "sms" ? smsSender : sender, ...defaultStepText(ch, o?.basis) }); }}><option value="email">Email (Brevo)</option><option value="sms">SMS (Textbee)</option></select></label>
                <label className="w-44 text-xs font-semibold text-muted">{fromOriginal || i === 0 ? "Days after the original send" : "Days after the previous step"}<input type="number" min={1} max={60} className={input} value={s.delay_days} onChange={(e) => set(i, { delay_days: Number(e.target.value) })} /></label>
                <p className="min-w-40 flex-1 text-xs font-semibold text-muted">Sender<span className="mt-1 block rounded-xl border border-line bg-ice/60 px-3 py-2 text-sm font-normal text-ink">{s.channel === "sms" ? `${s.sender_identity} (the client's registered phone)` : s.sender_identity || "No registered sender"}</span></p>
                {steps.length > 1 && <Button size="sm" variant="ghost" icon={<Trash2 className="size-4" />} onClick={() => { setEdited(true); setSteps(steps.filter((_, j) => j !== i)); }}>Remove</Button>}
              </div>
              {s.channel === "email" && <label className="mt-2 block text-xs font-semibold text-muted">Subject<input className={input} value={s.subject ?? ""} onChange={(e) => set(i, { subject: e.target.value })} maxLength={200} /></label>}
              <label className="mt-2 block text-xs font-semibold text-muted">Message<textarea className={`${input} min-h-20`} value={s.body} onChange={(e) => set(i, { body: e.target.value })} maxLength={s.channel === "sms" ? 918 : 3000} /></label>
              {sms && (
                <div className="mt-1 text-xs text-muted" data-testid={`fu-sms-${i + 1}`}>
                  <p>As written: {sms.asWritten.characters} characters, {sms.asWritten.segments} part{sms.asWritten.segments === 1 ? "" : "s"} ({sms.asWritten.encoding}). Longest likely once personalised: {sms.estimate.segments} part{sms.estimate.segments === 1 ? "" : "s"}. The exact text for each customer is shown on the sequence page before approval.</p>
                  {sms.problems.map((x) => <p key={x.code} role={x.severity === "block" ? "alert" : undefined} className={x.severity === "block" ? "text-[#b42318]" : "text-[#93370d]"}>{x.message}</p>)}
                </div>)}
            </li>
          );
        })}
      </ol>
      {steps.length < Math.min(5, settings.max_attempts) && <Button variant="ghost" size="sm" icon={<Plus className="size-4" />} onClick={() => { setEdited(true); const ch = o?.kind === "sms_campaign" ? "sms" : "email";
        setSteps([...steps, { step_no: steps.length + 1, channel: ch, ...defaultStepText(ch, o?.basis), sender_identity: ch === "sms" ? smsSender : sender,
        delay_days: fromOriginal ? Math.min(60, (steps[steps.length - 1]?.delay_days ?? 4) + 4) : 4 }]); }}>Add step</Button>}
      {error && <p role="alert" className="text-sm text-[#b42318]">{error}</p>}
      <div className="flex gap-2"><Button type="submit" loading={pending} disabled={!o || (!senderEmail && steps.some((s) => s.channel === "email")) || steps.some((s) => s.channel === "sms" && !checkSmsBody(s.body, clientName).canSubmit)}>{existing ? "Save new version" : "Save draft"}</Button></div>
      <p className="text-xs text-muted">Saving never schedules anything. A person must approve the exact steps and audience, then activate it. Each follow-up is checked again just before it is sent, and any reply, unsubscribe or STOP stops the remaining steps.</p>
    </form>
  );
}
