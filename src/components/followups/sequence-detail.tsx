"use client";

import { useRef, useState } from "react";
import { CalendarClock, Play } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useAction } from "@/components/revenue-intelligence/use-action";
import { approveSequenceAction, claimStepAction, evaluateSequenceAction, runWorkerAction, sendFollowupStepLiveAction, sequenceModeAction, sequenceStatusAction } from "@/lib/actions/conversations";
import type { SequenceDetail as Detail } from "@/lib/data/conversations";
import { STRATEGIES, followupBreakdown, inQuietHours, nextDailyRun, nextPermittedTime, strategyOf } from "@/lib/followups/templates";
import { analyseSms } from "@/lib/sms/segments";

const dt = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-GB", { timeZone: "Europe/London", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");
const TONE: Record<string, "teal" | "amber" | "slate" | "rose" | "sky"> = { pending: "slate", due: "sky", held: "amber", stopped: "slate", completed: "teal", expired: "slate" };
/** Holds that need a person (never sent by the scheduler): personalisation review, a failed or uncertain send, an edit. */
const REVIEW_HOLD = /^(Needs personalisation review|Not sent: Needs personalisation review|Dispatch failed|Outcome uncertain|Uncertain reply|Sequence edited)/;
const DELIVERY: Record<string, string> = { delivered: "delivered to the handset", sent: "sent by the phone", failed: "handset delivery failed", expired: "expired before delivery", rejected: "rejected by the network" };
const newKey = () => `ui-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

function Stat({ label, value, hint, testId }: { label: string; value: number | string; hint: string; testId: string }) {
  return (
    <div className="rounded-xl border border-line p-3" data-testid={testId}>
      <p className="text-xl font-semibold text-navy">{value}</p>
      <p className="text-xs font-semibold text-ink">{label}</p>
      <p className="mt-0.5 text-[11px] leading-snug text-muted">{hint}</p>
    </div>
  );
}

/**
 * Review, approve, activate, evaluate (or dry-run) and work the due queue. Without the server and database sending
 * switches every claim is simulated; with them, "Send step" sends that one step for real after every check.
 */
export function SequenceDetail({ seq, canEdit, live, now, runHour = 10 }: { seq: Detail; canEdit: boolean; live: boolean; now: string; runHour?: number }) {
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
  const fromOriginal = seq.settings.timing === "from_original";
  const quiet = { start: seq.settings.quiet_start_hour, end: seq.settings.quiet_end_hour };
  const quietNow = inQuietHours(new Date(now), quiet.start, quiet.end);
  const b = followupBreakdown({ steps: seq.steps.length, quiet, audience: seq.audience, enrolments: seq.enrolments, attempts: seq.attempts }, new Date(now));
  const auto = seq.mode === "auto";
  const strategy = strategyOf(seq.steps);
  const hasSms = seq.steps.some((s) => s.channel === "sms");
  const hasEmail = seq.steps.some((s) => s.channel === "email");
  const ch = seq.audience?.channels;
  // A due date is when a step becomes eligible; an automatic sequence is sent at the next daily run after it.
  const runAfter = (iso: string | null) => (iso ? nextDailyRun(new Date(Math.max(new Date(iso).getTime(), new Date(now).getTime())), runHour, quiet.start, quiet.end)?.toISOString() ?? null : null);
  const sendable = (e: Detail["enrolments"][number]) => (e.status === "due" || e.status === "pending" || (e.status === "held" && !REVIEW_HOLD.test(e.heldReason ?? "")))
    && !!e.nextDueAt && new Date(e.nextDueAt).getTime() <= new Date(now).getTime() && e.nextStep <= seq.steps.length;
  const sentAt = seq.originSentAt ?? seq.audience?.origin.sent_at ?? null;
  const stepDue = (i: number) => {
    if (!sentAt) return null;
    const days = fromOriginal ? seq.steps[i].delayDays : seq.steps.slice(0, i + 1).reduce((n, s) => n + s.delayDays, 0);
    return nextPermittedTime(new Date(new Date(sentAt).getTime() + days * 86_400_000), quiet.start, quiet.end).toISOString();
  };
  const policy = seq.audience?.policy;
  return (
    <div className="space-y-6">
      <section aria-labelledby="bd-h" className="rounded-2xl border border-line bg-surface p-4 shadow-card">
        <h2 id="bd-h" className="mb-1 text-[15px] font-semibold text-navy">Where everyone stands</h2>
        <p className="mb-3 text-xs text-muted">Original campaign: <strong>{seq.originName}</strong>{sentAt ? `, sent ${dt(sentAt)}` : ""}. Strategy: <strong data-testid="fu-strategy-label">{strategy === "custom" ? "custom steps" : STRATEGIES[strategy].label}</strong>. {live ? "Sending is switched on." : "Sending is switched off: nothing is sent, steps are only simulated."}</p>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
          <Stat testId="bd-sent" label="Received the original" value={b.originalRecipients} hint="Customers the original campaign was sent to." />
          <Stat testId="bd-responded" label="Responded" value={b.responded} hint="Replied by email or SMS: no more follow-ups." />
          <Stat testId="bd-optout" label="Unsubscribed or STOP" value={b.optedOut} hint="Opted out or suppressed: never contacted again." />
          <Stat testId="bd-excluded" label="Excluded (other)" value={b.excludedOther} hint="Permanently excluded for another reason (e.g. ineligible, complaint, missing facts)." />
          <Stat testId="bd-eligible" label="Eligible non-responders" value={b.eligible} hint="Enrolled in this sequence." />
          {hasEmail && ch && <Stat testId="bd-email-ok" label="Can get the email steps" value={ch.email_ok} hint="Eligible customers with email marketing permission." />}
          {hasSms && ch && <Stat testId="bd-sms-ok" label="Can get the SMS steps" value={ch.sms_ok} hint="Their own SMS permission and a valid mobile. Email permission doesn't count." />}
          <Stat testId="bd-waiting" label="Waiting for their date" value={b.waiting} hint="Eligible, but the next step isn't due yet." />
          <Stat testId="bd-due" label={quietNow ? "Due after quiet hours" : "Due now"} value={quietNow ? b.waitingQuietHours : b.dueNow} hint={quietNow ? "Due, waiting for UK quiet hours to end." : "The next step can be sent now."} />
          <Stat testId="bd-held" label="Temporarily held" value={b.held} hint="Another message's cooldown, a recent conversation or a send to check. Rechecked automatically." />
          <Stat testId="bd-first" label="First follow-up sent" value={b.firstSent} hint="Accepted by Brevo (or the SMS gateway)." />
          <Stat testId="bd-final" label="Final follow-up sent" value={b.finalSent} hint="The last step was accepted." />
          {hasEmail && <Stat testId="bd-email-sent" label="Emails sent" value={b.emailSent} hint="Accepted by Brevo." />}
          {hasSms && <Stat testId="bd-sms-sent" label="Texts sent" value={b.smsSent} hint={`Accepted by the SMS gateway; ${b.smsDelivered} confirmed delivered to the handset.`} />}
          {hasSms && <Stat testId="bd-sms-not" label="SMS step not sent" value={b.smsNotEligible} hint="No SMS permission or no valid mobile: nothing was sent in its place." />}
          <Stat testId="bd-failed" label="Failed or uncertain" value={b.failedOrUncertain} hint="Never retried automatically: check and reconcile." />
          <Stat testId="bd-done" label="Completed" value={b.completed} hint="Every step was sent." />
          <Stat testId="bd-stopped" label="Stopped" value={b.stopped} hint="Stopped by a response, opt-out, cancellation or the sequence window." />
          <Stat testId="bd-next" label="Next scheduled" value={b.nextScheduled ? dt(nextPermittedTime(new Date(b.nextScheduled), quiet.start, quiet.end).toISOString()) : "—"} hint="Quiet hours defer a step to the next permitted time." />
          {b.simulated > 0 && <Stat testId="bd-sim" label="Simulated steps" value={b.simulated} hint="Recorded as simulated: nothing was sent." />}
        </div>
      </section>
      <section aria-labelledby="tl-h" className="rounded-2xl border border-line bg-surface p-4 shadow-card">
        <h2 id="tl-h" className="mb-2 flex items-center gap-2 text-[15px] font-semibold text-navy"><CalendarClock className="size-4" aria-hidden />Timeline (version {seq.version})</h2>
        <ol className="relative space-y-3 border-l-2 border-line pl-4">
          <li><p className="text-sm font-semibold">Original {originChannel === "email" ? "email" : "SMS"} send: {seq.originName}</p>
            <p className="text-xs text-muted">{seq.audience?.origin.ok ? `Sent ${dt(seq.audience.origin.sent_at ?? null)}` : seq.audience?.origin.reason ?? "Not sent"}</p></li>
          {seq.steps.map((s) => (
            <li key={s.stepNo}>
              <p className="text-sm font-semibold">Step {s.stepNo}{s.stepNo === seq.steps.length && seq.steps.length > 1 ? " (final)" : ""}: {s.channel === "sms" ? "SMS" : "Email"} · {fromOriginal || s.stepNo === 1 ? `Day ${s.delayDays} after the original send` : `${s.delayDays} day${s.delayDays === 1 ? "" : "s"} after the previous step`}</p>
              {stepDue(s.stepNo - 1) && <p className="text-xs text-muted">{fromOriginal ? "Due from" : "Earliest"} {dt(stepDue(s.stepNo - 1))} UK time (the original send plus {fromOriginal ? s.delayDays : seq.steps.slice(0, s.stepNo).reduce((n, x) => n + x.delayDays, 0)} days, outside quiet hours)</p>}
              {s.subject && <p className="text-xs font-semibold text-navy">{s.subject}</p>}
              <p className="whitespace-pre-wrap text-sm text-ink/80">{s.body}</p>
              <p className="text-xs text-muted">From {s.senderIdentity}</p>
            </li>))}
        </ol>
        <p className="mt-3 text-xs text-muted">Stops after {seq.settings.expiry_days} days · at most {seq.settings.max_attempts} follow-ups · at least {seq.settings.min_gap_hours}h apart · never between {seq.settings.quiet_start_hour}:00 and {seq.settings.quiet_end_hour}:00 UK time. Any response by email or SMS stops the remaining steps.</p>
      </section>

      <section aria-labelledby="aud-h" className="rounded-2xl border border-line bg-surface p-4 shadow-card">
        <h2 id="aud-h" className="mb-2 text-[15px] font-semibold text-navy">Audience</h2>
        {!seq.audience?.origin.ok ? <p className="text-sm text-[#9f1c13]">{seq.audience?.origin.reason ?? "The original send isn't confirmed as sent."} Only genuinely sent originals can be followed up.</p> : (
          <>
            <p className="text-sm"><strong>{seq.audience.eligible}</strong> eligible{seq.audience.held ? <> (<strong>{seq.audience.held}</strong> temporarily held)</> : null} · <strong>{seq.audience.excluded}</strong> excluded{seq.approvedAudience !== null ? ` · ${seq.approvedAudience} approved` : ""}</p>
            {ch && (hasSms || hasEmail) && (
              <div className="mt-2 rounded-xl bg-ice/60 p-3 text-sm" data-testid="aud-channels">
                <p className="font-semibold text-navy">By channel (of the {seq.audience.eligible} eligible)</p>
                {hasEmail && <p>Email steps: <strong>{ch.email_ok}</strong> can receive them{Object.keys(ch.email_reasons).length ? "; not sent to " : ""}{Object.entries(ch.email_reasons).map(([r, n]) => `${n} (${r})`).join(", ")}.</p>}
                {hasSms && <p>SMS steps: <strong>{ch.sms_ok}</strong> can receive them{Object.keys(ch.sms_reasons).length ? "; not sent to " : ""}{Object.entries(ch.sms_reasons).map(([r, n]) => `${n} (${r})`).join(", ")}.</p>}
                <p className="mt-1 text-xs text-muted">Each channel needs its own permission. A customer who can&apos;t get a step isn&apos;t sent it, nothing is sent in its place, and their sequence ends there with the reason shown.</p>
              </div>)}
            {Object.keys(seq.audience.reasons).length > 0 && <ul className="mt-1 list-disc pl-5 text-sm text-muted">{Object.entries(seq.audience.reasons).map(([r, n]) => <li key={r}>{r}: {n}</li>)}</ul>}
            {(seq.audience.held ?? 0) > 0 && <ul className="mt-1 list-disc pl-5 text-sm text-muted" data-testid="aud-held">{seq.audience.rows.filter((r) => r.eligible && r.reason).slice(0, 20).map((r) => <li key={r.contact_id}>{r.reason}</li>)}</ul>}
            <p className="mt-2 text-xs text-muted">The original campaign&apos;s own email doesn&apos;t count as a recent contact for its follow-ups. Any other campaign or message does: a customer emailed by something else is <strong>temporarily held</strong> until that cooldown ends, and each step is checked again just before sending. <strong>Excluded</strong> customers (responded, unsubscribed, ineligible, complaints, missing facts) are never followed up.</p>
          </>
        )}
      </section>

      <section aria-labelledby="pv-h" className="rounded-2xl border border-line bg-surface p-4 shadow-card">
        <h2 id="pv-h" className="mb-1 text-[15px] font-semibold text-navy">Exactly what customers receive</h2>
        <p className="mb-2 text-xs text-muted">Rendered from each customer&apos;s recorded facts, the same way as at sending. Nothing is invented: a customer missing a fact is held, never sent generic text.</p>
        {seq.previews.length === 0 ? <p className="text-sm text-muted">No eligible customers to preview.</p> : (
          <div className="space-y-3" data-testid="fu-previews">
            {seq.previews.map((p, i) => (
              <div key={i} className="rounded-xl border border-line p-3">
                <p className="text-sm font-semibold text-navy">{p.customerName}</p>
                <ol className="mt-1 space-y-2">{p.steps.map((st) => {
                  const a = st.channel === "sms" && st.text ? analyseSms(st.text) : null;
                  return (
                    <li key={st.stepNo} className="text-sm">
                      <p className="text-xs font-semibold text-muted">Step {st.stepNo} · {st.channel === "sms" ? "SMS" : "Email"}</p>
                      {!st.ok ? <p className="text-[#93370d]">Would be held: {st.reason}</p> : (<>
                        {st.subject && <p className="text-xs font-semibold text-navy">{st.subject}</p>}
                        <p className="whitespace-pre-wrap text-ink/80">{st.text}</p>
                        {a && <p className="text-xs text-muted" data-testid="fu-pv-sms">{a.characters} characters · {a.segments} part{a.segments === 1 ? "" : "s"} ({a.encoding}{a.encoding === "UCS-2" ? `: ${a.unicodeCharacters.join(" ")} uses Unicode, so fewer characters fit in each part` : ""})</p>}
                      </>)}
                    </li>);
                })}</ol>
              </div>))}
          </div>)}
      </section>

      {canEdit && (
        <section aria-labelledby="ctl-h" className="rounded-2xl border border-line bg-surface p-4 shadow-card">
          <h2 id="ctl-h" className="mb-2 text-[15px] font-semibold text-navy">Approval and status</h2>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Badge tone={seq.status === "active" ? "teal" : seq.status === "draft" ? "slate" : "amber"}>{seq.status}</Badge>
            <span className="text-muted">Mode: {auto ? `automatic: the daily run (${runHour}:00 UK time) sends due steps, when automatic sending is switched on` : "manual: a person sends each due step"}</span>
          </div>
          {seq.status === "draft" && (
            <label className="mt-2 block text-xs font-semibold text-muted">Sending mode
              <select className="mt-1 block w-full rounded-xl border border-line px-3 py-2 text-sm sm:w-auto" value={seq.mode} disabled={pending} data-testid="fu-mode"
                onChange={(e) => run(() => sequenceModeAction({ id: seq.id, mode: e.target.value }), { success: "Mode changed: review and approve again" })}>
                <option value="manual">Manual: a person sends each due step</option>
                <option value="auto">Automatic: the daily run sends due steps</option>
              </select></label>)}
          {seq.status === "draft" && (
            <div className="mt-3 space-y-2 rounded-xl bg-ice/60 p-3 text-sm">
              <p>You are approving exactly: version {seq.version}, {seq.steps.length} step(s), the senders and timings above, the limits, and the {seq.audience?.eligible ?? 0} eligible customers. Any edit withdraws approval.</p>
              {policy && <p className="text-xs text-muted" data-testid="fu-policy">Contact policy: each customer gets {policy.messages_30_days} message{policy.messages_30_days === 1 ? "" : "s"} in 30 days (the original plus {seq.steps.length} follow-up{seq.steps.length === 1 ? "" : "s"}){policy.max_30_days !== null ? `; the client allows ${policy.max_30_days}` : "; the client sets no monthly limit"}. Other campaigns keep their {policy.email_cooldown_days}-day email cooldown.</p>}
              {policy && !policy.ok && <ul role="alert" className="list-disc rounded-xl bg-[#fef3f2] p-3 pl-6 text-sm text-[#9f1c13]" data-testid="fu-policy-problems">{policy.problems.map((x) => <li key={x}>{x}</li>)}</ul>}
              {isCross && <label className="flex items-start gap-2"><input type="checkbox" className="mt-0.5 size-4" checked={cross} onChange={(e) => setCross(e.target.checked)} />
                <span>I confirm following up an {originChannel === "email" ? "email" : "SMS"} send by {originChannel === "email" ? "SMS" : "email"} (a different channel).</span></label>}
              <Button loading={pending} disabled={!seq.fingerprint || !seq.audience?.origin.ok || (isCross && !cross) || (policy ? !policy.ok : false)}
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
          {canEdit && seq.status === "active" && !live && <Button variant="ghost" loading={pending} onClick={() => run(() => runWorkerAction({ clientId: seq.clientId }), { success: (r) => `Local worker: ${r.claimed} simulated, ${r.notSent.length} held or stopped` })}>Run local worker (simulated)</Button>}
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
                <span className="text-xs text-muted">step {Math.min(e.nextStep, seq.steps.length)}{seq.steps[Math.min(e.nextStep, seq.steps.length) - 1]?.channel === "sms" ? " (SMS)" : " (email)"} · due {dt(e.nextDueAt ? nextPermittedTime(new Date(e.nextDueAt), quiet.start, quiet.end).toISOString() : null)}{auto && seq.status === "active" && ["pending", "due", "held"].includes(e.status) && e.nextDueAt ? ` · next automatic run ${dt(runAfter(e.nextDueAt))}` : ""}{e.heldReason ? ` · held: ${e.heldReason}` : ""}{e.stopReason ? ` · ${e.stopReason}` : ""}</span>
                {canEdit && seq.status === "active" && sendable(e) && (live
                  ? <Button className="ml-auto" size="sm" loading={pending} disabled={quietNow} onClick={() => run(() => sendFollowupStepLiveAction({ sequenceId: seq.id, enrolmentId: e.id, stepNo: e.nextStep, claimKey: keyFor(e.id, e.nextStep) }),
                    { success: (r) => (r.status === "accepted" ? `Step ${e.nextStep} sent to ${e.customerName} (accepted by the provider).` : `Not sent (${r.status}): ${r.reason ?? "checked again and held"}`) })}>{quietNow ? "Quiet hours: send later" : `Send step ${e.nextStep} now`}</Button>
                  : <Button className="ml-auto" size="sm" loading={pending} onClick={() => run(() => claimStepAction({ sequenceId: seq.id, enrolmentId: e.id, stepNo: e.nextStep, claimKey: keyFor(e.id, e.nextStep) }),
                    { success: (r) => (r.status === "simulated" ? `Step ${e.nextStep} simulated for ${e.customerName}. Nothing was sent.` : `Not sent: ${r.reason}`) })}>Approve step {e.nextStep} (simulate)</Button>
                )}
              </li>))}
          </ul>
        )}
      </section>

      <section aria-labelledby="hist-h" className="rounded-2xl border border-line bg-surface p-4 shadow-card">
        <h2 id="hist-h" className="mb-2 text-[15px] font-semibold text-navy">History</h2>
        {seq.attempts.length === 0 ? <p className="text-sm text-muted">No attempts yet.</p> : (
          <ul className="space-y-1 text-sm">{seq.attempts.map((a) => <li key={a.id}>{dt(a.claimedAt)} · {a.customerName} · step {a.stepNo} by {a.channel === "sms" ? "SMS" : "email"} · <Badge tone={a.status === "simulated" || a.status === "withdrawn" ? "amber" : a.status === "uncertain" || a.status === "failed" ? "rose" : "teal"}>{a.status === "accepted" ? (a.channel === "sms" ? "accepted by the SMS gateway" : "accepted by Brevo") : a.status === "withdrawn" ? "not sent (checked again first)" : a.status}</Badge>
            {a.channel === "sms" && a.status === "accepted" && <span className="text-xs text-muted"> · {a.deliveryStatus ? `${DELIVERY[a.deliveryStatus] ?? a.deliveryStatus} ${dt(a.deliveryStatusAt)}` : "no handset delivery report yet"}</span>}</li>)}</ul>
        )}
        <p className="mt-2 text-xs text-muted">Each step is attempted at most once per customer (a step withdrawn before reaching the provider, e.g. at the plan allowance, waits and is tried again). A failed or uncertain send is never retried automatically. &quot;Accepted&quot; means the provider took the message; for texts a handset delivery report may follow. A reply or STOP that arrives while a message is already with the provider stops every later step, but can&apos;t recall the message already accepted.</p>
      </section>
    </div>
  );
}
