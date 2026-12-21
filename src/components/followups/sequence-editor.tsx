"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAction } from "@/components/revenue-intelligence/use-action";
import { saveSequenceAction } from "@/lib/actions/conversations";
import type { SequenceDetail } from "@/lib/data/conversations";
import { analyseSms } from "@/lib/sms/segments";

type Step = { step_no: number; channel: "email" | "sms"; delay_days: number; subject: string | null; body: string; sender_identity: string };
const input = "mt-1 block w-full rounded-xl border border-line px-3 py-2 text-sm";

/** Sequence editor: steps, delays, limits and UK quiet hours. Saving a sequence never schedules anything; it needs approval. */
export function SequenceEditor({ clientId, origins, existing, senderEmail, smsSender }: {
  clientId: string; origins: { id: string; kind: "email_campaign" | "sms_campaign"; name: string; sent: boolean }[]; existing: SequenceDetail | null; senderEmail: string; smsSender: string;
}) {
  const router = useRouter();
  const { run, pending, error } = useAction();
  const [name, setName] = useState(existing?.name ?? "Non-responder follow-up");
  const [origin, setOrigin] = useState(existing ? (existing.originCampaignId ?? existing.originSmsCampaignId ?? "") : (origins.find((o) => o.sent)?.id ?? ""));
  const [settings, setSettings] = useState(existing?.settings ?? { expiry_days: 30, quiet_start_hour: 20, quiet_end_hour: 9, max_attempts: 2, min_gap_hours: 48 });
  const [steps, setSteps] = useState<Step[]>(existing?.steps.map((s) => ({ step_no: s.stepNo, channel: s.channel, delay_days: s.delayDays, subject: s.subject, body: s.body, sender_identity: s.senderIdentity }))
    ?? [{ step_no: 1, channel: "email", delay_days: 4, subject: "Just checking in", body: "Hi {{first_name}}, we wanted to check whether you'd like us to help with this. Simply reply to this email.", sender_identity: senderEmail }]);
  const o = origins.find((x) => x.id === origin);
  const set = (i: number, p: Partial<Step>) => setSteps(steps.map((s, j) => (j === i ? { ...s, ...p } : s)));
  return (
    <form className="space-y-4 rounded-2xl border border-line bg-surface p-4 shadow-card" onSubmit={(e) => { e.preventDefault(); if (!o) return;
      run(() => saveSequenceAction({ id: existing?.id ?? null, clientId, name, originKind: o.kind, originId: o.id, settings, steps: steps.map((s, i) => ({ ...s, step_no: i + 1, subject: s.channel === "email" ? s.subject : null })) }),
        { success: existing ? "Saved: approval withdrawn, review and approve again" : "Sequence saved as a draft", onDone: (id) => router.push(`/campaign-studio/follow-ups/${id}`) }); }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-xs font-semibold text-muted">Name<input className={input} value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={80} /></label>
        <label className="text-xs font-semibold text-muted">Follows up on
          <select className={input} value={origin} onChange={(e) => setOrigin(e.target.value)} disabled={!!existing} required>
            <option value="">Choose a sent campaign…</option>
            {origins.map((x) => <option key={x.id} value={x.id} disabled={!x.sent}>{x.kind === "sms_campaign" ? "SMS" : "Email"}: {x.name}{x.sent ? "" : " (not sent: can't be followed up)"}</option>)}
          </select></label>
      </div>
      <fieldset className="grid gap-3 sm:grid-cols-5">
        <legend className="mb-1 text-xs font-semibold text-navy">Limits</legend>
        {([["expiry_days", "Stop after (days)", 1, 120], ["max_attempts", "Max attempts", 1, 5], ["min_gap_hours", "Min hours between", 24, 720], ["quiet_start_hour", "Quiet from (UK hour)", 0, 23], ["quiet_end_hour", "Quiet until (UK hour)", 0, 23]] as const).map(([k, l, mn, mx]) => (
          <label key={k} className="text-xs font-semibold text-muted">{l}<input type="number" min={mn} max={mx} className={input} value={settings[k]} onChange={(e) => setSettings({ ...settings, [k]: Number(e.target.value) })} /></label>))}
      </fieldset>
      <ol className="space-y-3">
        {steps.map((s, i) => {
          const sms = s.channel === "sms" ? analyseSms(s.body) : null;
          return (
            <li key={i} className="rounded-xl border border-line p-3">
              <div className="flex flex-wrap items-end gap-2">
                <span className="text-sm font-semibold text-navy">Step {i + 1}</span>
                <label className="text-xs font-semibold text-muted">Channel<select className={input} value={s.channel} onChange={(e) => set(i, { channel: e.target.value as Step["channel"], sender_identity: e.target.value === "sms" ? smsSender : senderEmail })}><option value="email">Email (Brevo)</option><option value="sms">SMS (Textbee)</option></select></label>
                <label className="w-36 text-xs font-semibold text-muted">{i === 0 ? "Days after the send" : "Days after the last step"}<input type="number" min={1} max={60} className={input} value={s.delay_days} onChange={(e) => set(i, { delay_days: Number(e.target.value) })} /></label>
                <label className="min-w-40 flex-1 text-xs font-semibold text-muted">Sender<input className={input} value={s.sender_identity} onChange={(e) => set(i, { sender_identity: e.target.value })} /></label>
                {steps.length > 1 && <Button size="sm" variant="ghost" icon={<Trash2 className="size-4" />} onClick={() => setSteps(steps.filter((_, j) => j !== i))}>Remove</Button>}
              </div>
              {s.channel === "email" && <label className="mt-2 block text-xs font-semibold text-muted">Subject<input className={input} value={s.subject ?? ""} onChange={(e) => set(i, { subject: e.target.value })} maxLength={200} /></label>}
              <label className="mt-2 block text-xs font-semibold text-muted">Message<textarea className={`${input} min-h-20`} value={s.body} onChange={(e) => set(i, { body: e.target.value })} maxLength={s.channel === "sms" ? 918 : 3000} /></label>
              {sms && <p className="mt-1 text-xs text-muted">{sms.characters} characters · {sms.segments} part(s) · include an opt-out (e.g. &quot;Reply STOP to opt out&quot;)</p>}
            </li>
          );
        })}
      </ol>
      {steps.length < Math.min(5, settings.max_attempts) && <Button variant="ghost" size="sm" icon={<Plus className="size-4" />} onClick={() => setSteps([...steps, { step_no: steps.length + 1, channel: "email", delay_days: 7, subject: "One last check", body: "Hi {{first_name}}, just a last check in case this is still useful. Reply any time.", sender_identity: senderEmail }])}>Add step</Button>}
      {error && <p role="alert" className="text-sm text-[#b42318]">{error}</p>}
      <div className="flex gap-2"><Button type="submit" loading={pending} disabled={!o}>{existing ? "Save new version" : "Save draft"}</Button></div>
      <p className="text-xs text-muted">Saving never schedules anything. A person must approve the exact steps and audience, then activate it. Automatic sending is off.</p>
    </form>
  );
}
