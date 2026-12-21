"use client";

import { useRef, useState } from "react";
import { CalendarClock, Play } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useAction } from "@/components/revenue-intelligence/use-action";
import { approveSequenceAction, claimStepAction, evaluateSequenceAction, runWorkerAction, sequenceStatusAction } from "@/lib/actions/conversations";
import type { SequenceDetail as Detail } from "@/lib/data/conversations";

const dt = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-GB", { timeZone: "Europe/London", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");
const TONE: Record<string, "teal" | "amber" | "slate" | "rose" | "sky"> = { pending: "slate", due: "sky", held: "amber", stopped: "slate", completed: "teal", expired: "slate" };
const newKey = () => `ui-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/** Review, approve, activate, evaluate (or dry-run) and work the due queue. Every claim is simulated. */
export function SequenceDetail({ seq, canEdit, now }: { seq: Detail; canEdit: boolean; now: string }) {
  const { run, pending, error } = useAction();
  const [cross, setCross] = useState(false);
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof evaluateSequenceAction>> | null>(null);
  const [at, setAt] = useState("");
  const keys = useRef(new Map<string, string>());
  const keyFor = (e: string, s: number) => { const k = `${e}:${s}`; if (!keys.current.has(k)) keys.current.set(k, newKey()); return keys.current.get(k)!; };
  const originChannel = seq.originKind === "email_campaign" ? "email" : "sms";
  const isCross = seq.steps.some((s) => s.channel !== originChannel);
  const approvedCurrent = seq.approvedVersion === seq.version;
  const due = seq.enrolments.filter((e) => e.status === "due" || (e.status === "pending" && e.nextDueAt && new Date(e.nextDueAt).getTime() <= new Date(now).getTime()));
  return (
    <div className="space-y-6">
      <section aria-labelledby="tl-h" className="rounded-2xl border border-line bg-surface p-4 shadow-card">
        <h2 id="tl-h" className="mb-2 flex items-center gap-2 text-[15px] font-semibold text-navy"><CalendarClock className="size-4" aria-hidden />Timeline (version {seq.version})</h2>
        <ol className="relative space-y-3 border-l-2 border-line pl-4">
          <li><p className="text-sm font-semibold">Original {originChannel === "email" ? "email" : "SMS"} send: {seq.originName}</p>
            <p className="text-xs text-muted">{seq.audience?.origin.ok ? `Sent ${dt(seq.audience.origin.sent_at ?? null)}` : seq.audience?.origin.reason ?? "Not sent"}</p></li>
          {seq.steps.map((s) => (
            <li key={s.stepNo}>
              <p className="text-sm font-semibold">Step {s.stepNo}: {s.channel === "sms" ? "SMS" : "Email"} · {s.delayDays} day{s.delayDays === 1 ? "" : "s"} {s.stepNo === 1 ? "after the send" : "after the previous step"}</p>
              {s.subject && <p className="text-xs font-semibold text-navy">{s.subject}</p>}
              <p className="whitespace-pre-wrap text-sm text-ink/80">{s.body}</p>
              <p className="text-xs text-muted">From {s.senderIdentity}</p>
            </li>))}
        </ol>
        <p className="mt-3 text-xs text-muted">Stops after {seq.settings.expiry_days} days · at most {seq.settings.max_attempts} attempts · at least {seq.settings.min_gap_hours}h apart · never between {seq.settings.quiet_start_hour}:00 and {seq.settings.quiet_end_hour}:00 UK time. Any response by email or SMS stops the remaining steps.</p>
      </section>

      <section aria-labelledby="aud-h" className="rounded-2xl border border-line bg-surface p-4 shadow-card">
        <h2 id="aud-h" className="mb-2 text-[15px] font-semibold text-navy">Audience</h2>
        {!seq.audience?.origin.ok ? <p className="text-sm text-[#9f1c13]">{seq.audience?.origin.reason ?? "The original send isn't confirmed as sent."} Only genuinely sent originals can be followed up.</p> : (
          <>
            <p className="text-sm"><strong>{seq.audience.eligible}</strong> eligible · <strong>{seq.audience.excluded}</strong> excluded{seq.approvedAudience !== null ? ` · ${seq.approvedAudience} approved` : ""}</p>
            {Object.keys(seq.audience.reasons).length > 0 && <ul className="mt-1 list-disc pl-5 text-sm text-muted">{Object.entries(seq.audience.reasons).map(([r, n]) => <li key={r}>{r}: {n}</li>)}</ul>}
          </>
        )}
      </section>

      {canEdit && (
        <section aria-labelledby="ctl-h" className="rounded-2xl border border-line bg-surface p-4 shadow-card">
          <h2 id="ctl-h" className="mb-2 text-[15px] font-semibold text-navy">Approval and status</h2>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Badge tone={seq.status === "active" ? "teal" : seq.status === "draft" ? "slate" : "amber"}>{seq.status}</Badge>
            <span className="text-muted">Mode: manual approval of each step (automatic mode is off)</span>
          </div>
          {seq.status === "draft" && (
            <div className="mt-3 space-y-2 rounded-xl bg-ice/60 p-3 text-sm">
              <p>You are approving exactly: version {seq.version}, {seq.steps.length} step(s), the senders and timings above, the limits, and the {seq.audience?.eligible ?? 0} eligible customers. Any edit withdraws approval.</p>
              {isCross && <label className="flex items-start gap-2"><input type="checkbox" className="mt-0.5 size-4" checked={cross} onChange={(e) => setCross(e.target.checked)} />
                <span>I confirm following up an {originChannel === "email" ? "email" : "SMS"} send by {originChannel === "email" ? "SMS" : "email"} (a different channel).</span></label>}
              <Button loading={pending} disabled={!seq.fingerprint || !seq.audience?.origin.ok || (isCross && !cross)}
                onClick={() => run(() => approveSequenceAction({ id: seq.id, version: seq.version, fingerprint: seq.fingerprint!, crossChannel: cross }), { success: "Approved. Activate it when ready." })}>Approve this version</Button>
            </div>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            {seq.status === "approved" && <Button icon={<Play className="size-4" />} loading={pending} onClick={() => run(() => sequenceStatusAction({ id: seq.id, action: "activate" }), { success: "Active (manual step approval)" })}>Activate</Button>}
            {seq.status === "active" && <Button variant="secondary" onClick={() => run(() => sequenceStatusAction({ id: seq.id, action: "pause" }), { success: "Paused" })}>Pause</Button>}
            {seq.status === "paused" && approvedCurrent && <Button variant="secondary" onClick={() => run(() => sequenceStatusAction({ id: seq.id, action: "resume" }), { success: "Resumed" })}>Resume</Button>}
            {["draft", "approved", "active", "paused"].includes(seq.status) && <Button variant="danger" onClick={() => run(() => sequenceStatusAction({ id: seq.id, action: "cancel" }), { success: "Cancelled: all pending steps stopped" })}>Cancel sequence</Button>}
          </div>
          {error && <p role="alert" className="mt-2 text-sm text-[#b42318]">{error}</p>}
        </section>
      )}

      <section aria-labelledby="eval-h" className="rounded-2xl border border-line bg-surface p-4 shadow-card">
        <h2 id="eval-h" className="mb-2 text-[15px] font-semibold text-navy">Evaluate</h2>
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-xs font-semibold text-muted">Dry run as of (optional)<input type="datetime-local" className="mt-1 block rounded-xl border border-line px-3 py-2 text-sm" value={at} onChange={(e) => setAt(e.target.value)} /></label>
          <Button variant="secondary" loading={pending} onClick={() => run(() => evaluateSequenceAction({ id: seq.id, dryRun: true, at: at ? new Date(at).toISOString() : null }), { refresh: false, onDone: (d) => setPreview({ ok: true, data: d }) })}>Dry run (changes nothing)</Button>
          {canEdit && seq.status === "active" && <Button loading={pending} onClick={() => run(() => evaluateSequenceAction({ id: seq.id, dryRun: false, at: null }), { success: (d) => `Evaluated: ${Object.entries(d.counts).map(([k, v]) => `${v} ${k}`).join(", ") || "nothing changed"}` })}>Evaluate now</Button>}
          {canEdit && seq.status === "active" && <Button variant="ghost" loading={pending} onClick={() => run(() => runWorkerAction({ clientId: seq.clientId }), { success: (r) => `Local worker: ${r.claimed} simulated, ${r.notSent.length} held or stopped` })}>Run local worker (simulated)</Button>}
        </div>
        {preview?.ok && (
          <div className="mt-3 text-sm" role="status">
            <p className="font-semibold">Dry run: {Object.entries(preview.data.counts).map(([k, v]) => `${v} ${k}`).join(", ") || "no changes"}</p>
            <ul className="mt-1 space-y-0.5 text-xs text-muted">{preview.data.items.slice(0, 50).map((i) => <li key={i.enrolment_id}>{seq.enrolments.find((e) => e.id === i.enrolment_id)?.customerName ?? "Customer"}: step {i.step} {i.from} → {i.to}{i.reason ? ` (${i.reason})` : ""}</li>)}</ul>
          </div>
        )}
      </section>

      <section aria-labelledby="due-h" className="rounded-2xl border border-line bg-surface p-4 shadow-card">
        <h2 id="due-h" className="mb-2 text-[15px] font-semibold text-navy">Customers ({seq.enrolments.length}) · {due.length} due</h2>
        {seq.enrolments.length === 0 ? <p className="text-sm text-muted">No one is enrolled. Approval enrols exactly the eligible audience.</p> : (
          <ul className="divide-y divide-line">
            {seq.enrolments.map((e) => (
              <li key={e.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                <span className="font-semibold text-navy">{e.customerName}</span><Badge tone={TONE[e.status] ?? "slate"}>{e.status}</Badge>
                <span className="text-xs text-muted">step {Math.min(e.nextStep, seq.steps.length)} · due {dt(e.nextDueAt)}{e.heldReason ? ` · held: ${e.heldReason}` : ""}{e.stopReason ? ` · ${e.stopReason}` : ""}</span>
                {canEdit && seq.status === "active" && (e.status === "due" || e.status === "pending") && e.nextDueAt && new Date(e.nextDueAt).getTime() <= new Date(now).getTime() && e.nextStep <= seq.steps.length && (
                  <Button className="ml-auto" size="sm" loading={pending} onClick={() => run(() => claimStepAction({ sequenceId: seq.id, enrolmentId: e.id, stepNo: e.nextStep, claimKey: keyFor(e.id, e.nextStep) }),
                    { success: (r) => (r.status === "simulated" ? `Step ${e.nextStep} simulated for ${e.customerName}. Nothing was sent.` : `Not sent: ${r.reason}`) })}>Approve step {e.nextStep} (simulate)</Button>
                )}
              </li>))}
          </ul>
        )}
      </section>

      <section aria-labelledby="hist-h" className="rounded-2xl border border-line bg-surface p-4 shadow-card">
        <h2 id="hist-h" className="mb-2 text-[15px] font-semibold text-navy">History</h2>
        {seq.attempts.length === 0 ? <p className="text-sm text-muted">No attempts yet.</p> : (
          <ul className="space-y-1 text-sm">{seq.attempts.map((a) => <li key={a.id}>{dt(a.claimedAt)} · {a.customerName} · step {a.stepNo} by {a.channel === "sms" ? "SMS" : "email"} · <Badge tone={a.status === "simulated" ? "amber" : a.status === "uncertain" || a.status === "failed" ? "rose" : "teal"}>{a.status}</Badge></li>)}</ul>
        )}
        <p className="mt-2 text-xs text-muted">Each step is attempted at most once per customer. An uncertain attempt is never retried automatically.</p>
      </section>
    </div>
  );
}
