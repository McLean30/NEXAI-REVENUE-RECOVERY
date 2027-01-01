"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAction } from "@/components/revenue-intelligence/use-action";
import { saveSequenceAction } from "@/lib/actions/conversations";
import type { SequenceDetail } from "@/lib/data/conversations";
import { analyseSms } from "@/lib/sms/segments";
import { DEFAULT_SETTINGS, defaultFollowupSteps } from "@/lib/followups/templates";

type Step = { step_no: number; channel: "email" | "sms"; delay_days: number; subject: string | null; body: string; sender_identity: string };
const input = "mt-1 block w-full rounded-xl border border-line px-3 py-2 text-sm";

type Origin = { id: string; kind: "email_campaign" | "sms_campaign"; name: string; sent: boolean; basis: string | null };
const BASIS: Record<string, string> = { completed_service: "the customer's completed service", quote: "the customer's quotation", first_name: "first name only" };

/**
 * Sequence editor: steps, timing, limits and UK quiet hours. Saving never schedules anything; it needs approval.
 * New sequences default to two email follow-ups on Day 4 and Day 8 after the original send, written for the
 * original campaign's personalisation, from the client's registered sender.
 */
export function SequenceEditor({ clientId, origins, existing, senderEmail, smsSender }: {
  clientId: string; origins: Origin[]; existing: SequenceDetail | null; senderEmail: string | null; smsSender: string;
}) {
  const router = useRouter();
  const { run, pending, error } = useAction();
  const [name, setName] = useState(existing?.name ?? "Non-responder follow-up");
  const first = origins.find((o) => o.sent);
  const [origin, setOrigin] = useState(existing ? (existing.originCampaignId ?? existing.originSmsCampaignId ?? "") : (first?.id ?? ""));
  // An existing sequence keeps its own timing (older ones count each step from the previous step); nothing is changed silently.
  const [settings, setSettings] = useState(existing ? { ...existing.settings, timing: existing.settings.timing ?? ("after_previous" as const) } : DEFAULT_SETTINGS);
  const sender = senderEmail ?? "";
  // Email steps are always sent from the client's registered sender (shown, not typed).
  const [steps, setSteps] = useState<Step[]>(existing?.steps.map((s) => ({ step_no: s.stepNo, channel: s.channel, delay_days: s.delayDays, subject: s.subject, body: s.body,
    sender_identity: s.channel === "email" && senderEmail ? senderEmail : s.senderIdentity }))
    ?? defaultFollowupSteps(first?.basis, sender));
  const [edited, setEdited] = useState(false);
  const o = origins.find((x) => x.id === origin);
  const fromOriginal = settings.timing === "from_original";
  const set = (i: number, p: Partial<Step>) => { setEdited(true); setSteps(steps.map((s, j) => (j === i ? { ...s, ...p } : s))); };
  const chooseOrigin = (id: string) => {
    setOrigin(id);
    // A new, untouched sequence follows the chosen campaign's personalisation with the matching default text.
    if (!existing && !edited) setSteps(defaultFollowupSteps(origins.find((x) => x.id === id)?.basis, sender));
  };
  return (
    <form className="space-y-4 rounded-2xl border border-line bg-surface p-4 shadow-card" onSubmit={(e) => { e.preventDefault(); if (!o) return;
      run(() => saveSequenceAction({ id: existing?.id ?? null, clientId, name, originKind: o.kind, originId: o.id, settings, steps: steps.map((s, i) => ({ ...s, step_no: i + 1, subject: s.channel === "email" ? s.subject : null })) }),
        { success: existing ? "Saved: approval withdrawn, review and approve again" : "Sequence saved as a draft", onDone: (id) => router.push(`/campaign-studio/follow-ups/${id}`) }); }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-xs font-semibold text-muted">Name<input className={input} value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={80} /></label>
        <label className="text-xs font-semibold text-muted">Follows up on
          <select className={input} value={origin} onChange={(e) => chooseOrigin(e.target.value)} disabled={!!existing} required>
            <option value="">Choose a sent campaign…</option>
            {origins.map((x) => <option key={x.id} value={x.id} disabled={!x.sent}>{x.kind === "sms_campaign" ? "SMS" : "Email"}: {x.name}{x.sent ? "" : " (not sent: can't be followed up)"}</option>)}
          </select></label>
      </div>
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
          const sms = s.channel === "sms" ? analyseSms(s.body) : null;
          return (
            <li key={i} className="rounded-xl border border-line p-3">
              <div className="flex flex-wrap items-end gap-2">
                <span className="text-sm font-semibold text-navy">Step {i + 1}</span>
                <label className="text-xs font-semibold text-muted">Channel<select className={input} value={s.channel} onChange={(e) => set(i, { channel: e.target.value as Step["channel"], sender_identity: e.target.value === "sms" ? smsSender : sender })}><option value="email">Email (Brevo)</option><option value="sms">SMS (Textbee)</option></select></label>
                <label className="w-44 text-xs font-semibold text-muted">{fromOriginal || i === 0 ? "Days after the original send" : "Days after the previous step"}<input type="number" min={1} max={60} className={input} value={s.delay_days} onChange={(e) => set(i, { delay_days: Number(e.target.value) })} /></label>
                {s.channel === "email"
                  ? <p className="min-w-40 flex-1 text-xs font-semibold text-muted">Sender<span className="mt-1 block rounded-xl border border-line bg-ice/60 px-3 py-2 text-sm font-normal text-ink">{s.sender_identity || "No registered sender"}</span></p>
                  : <label className="min-w-40 flex-1 text-xs font-semibold text-muted">Sender<input className={input} value={s.sender_identity} onChange={(e) => set(i, { sender_identity: e.target.value })} /></label>}
                {steps.length > 1 && <Button size="sm" variant="ghost" icon={<Trash2 className="size-4" />} onClick={() => { setEdited(true); setSteps(steps.filter((_, j) => j !== i)); }}>Remove</Button>}
              </div>
              {s.channel === "email" && <label className="mt-2 block text-xs font-semibold text-muted">Subject<input className={input} value={s.subject ?? ""} onChange={(e) => set(i, { subject: e.target.value })} maxLength={200} /></label>}
              <label className="mt-2 block text-xs font-semibold text-muted">Message<textarea className={`${input} min-h-20`} value={s.body} onChange={(e) => set(i, { body: e.target.value })} maxLength={s.channel === "sms" ? 918 : 3000} /></label>
              {sms && <p className="mt-1 text-xs text-muted">{sms.characters} characters · {sms.segments} part(s) · include an opt-out (e.g. &quot;Reply STOP to opt out&quot;)</p>}
            </li>
          );
        })}
      </ol>
      {steps.length < Math.min(5, settings.max_attempts) && <Button variant="ghost" size="sm" icon={<Plus className="size-4" />} onClick={() => { setEdited(true); setSteps([...steps, { ...defaultFollowupSteps(o?.basis, sender)[1], step_no: steps.length + 1,
        delay_days: fromOriginal ? Math.min(60, (steps[steps.length - 1]?.delay_days ?? 4) + 4) : 4 }]); }}>Add step</Button>}
      {error && <p role="alert" className="text-sm text-[#b42318]">{error}</p>}
      <div className="flex gap-2"><Button type="submit" loading={pending} disabled={!o || (!senderEmail && steps.some((s) => s.channel === "email"))}>{existing ? "Save new version" : "Save draft"}</Button></div>
      <p className="text-xs text-muted">Saving never schedules anything. A person must approve the exact steps and audience, then activate it. Each follow-up is checked again just before it is sent, and any reply, unsubscribe or STOP stops the remaining steps.</p>
    </form>
  );
}
