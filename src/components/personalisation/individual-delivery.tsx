"use client";

import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/form-controls";
import { useAction } from "@/components/revenue-intelligence/use-action";
import { approveIndividualAction, reconcileIndividualAction, sendIndividualBatchAction, setDeliveryModeAction, type IndividualBatchReport } from "@/lib/actions/individual-email";

type Mode = "brevo_campaign" | "individual_personalised";
interface Summary { enabled?: boolean; paused?: boolean; approved_at?: string | null; approved_count?: number | null; approved_fingerprint?: string | null; final_recipients?: number; counts?: Record<string, number> }
export interface RecipientOutcome { id: string; label: string; status: string; error: string | null; finishedAt: string | null; providerMessageId: boolean }

const STATUS: Record<string, { label: string; tone: "teal" | "amber" | "rose" | "navy" | "slate" }> = {
  claimed: { label: "Sending", tone: "navy" }, accepted: { label: "Accepted by Brevo", tone: "teal" }, reconciled_sent: { label: "Confirmed sent", tone: "teal" },
  failed: { label: "Failed (not sent)", tone: "rose" }, uncertain: { label: "Check in Brevo", tone: "amber" }, withdrawn: { label: "Not sent", tone: "slate" },
  reconciled_not_sent: { label: "Confirmed not sent", tone: "slate" },
};

function batchMessage(r: IndividualBatchReport): string {
  if (r.claimed === 0) {
    const stale = r.interrupted ? ` ${r.interrupted} email${r.interrupted === 1 ? "" : "s"} from an interrupted batch now need checking.` : "";
    return r.campaignStatus === "sent" ? `All done: the campaign is marked as sent.${stale}` : `Nobody is waiting to be sent.${stale}`;
  }
  const parts = [`${r.accepted} accepted by Brevo`, r.uncertain && `${r.uncertain} to check`, r.failed && `${r.failed} failed`, r.withdrawn && `${r.withdrawn} not sent`,
    r.released && `${r.released} returned to the queue`].filter(Boolean).join(", ");
  return `Batch: ${parts}.${r.reasons.length ? ` ${r.reasons.join("; ")}.` : ""}${r.campaignStatus === "sent" ? " The campaign is now marked as sent." : ""}`;
}

/**
 * Email campaign delivery: one Brevo campaign (first name only per recipient) or
 * individually personalised emails (verified history; one email each). Owner/admin.
 * Every blocker shown comes from the same server checks the send applies.
 */
export function IndividualDelivery({ campaignId, mode, summary, fingerprint, canManage, blockers, sender, replyTo, recipients, campaignStatus }: {
  campaignId: string; mode: Mode; summary: Summary | null; fingerprint: string | null; canManage: boolean; blockers: string[];
  sender: { email: string; name: string } | null; replyTo: string | null; recipients: RecipientOutcome[]; campaignStatus: string | null;
}) {
  const { run, pending, error } = useAction();
  const [value, setValue] = useState<Mode>(mode);
  const [last, setLast] = useState<string | null>(null);
  const counts = summary?.counts ?? {};
  const started = Object.entries(counts).some(([k, n]) => k !== "approved" && n > 0);
  const approvedCurrent = !!summary?.approved_at && summary?.approved_fingerprint === fingerprint;
  const finalN = summary?.final_recipients ?? 0;
  const waiting = counts.approved ?? 0;
  // Approval needs everything except the send switches and the approval itself.
  const approveBlockers = blockers.filter((b) => !/switch|Unsubscribe links|BREVO_API_KEY|paused|Not approved/.test(b));
  return (
    <div className="space-y-3" data-testid="individual-delivery">
      <p className="text-sm text-muted">
        A Brevo campaign can only personalise the first name per recipient: Brevo keeps one shared contact per email address, so per-client history can&apos;t be stored there safely.
        Individually personalised emails are rendered here from each customer&apos;s verified history and sent one by one (Brevo transactional): exactly the text previewed below,
        with its own unsubscribe link. Each costs one transactional email in Brevo.
      </p>
      {canManage && !started ? (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <Field id="pz-mode" label="Delivery" required className="sm:min-w-80">
            <Select id="pz-mode" value={value} onChange={(e) => setValue(e.target.value as Mode)}>
              <option value="brevo_campaign">Brevo campaign (first name only)</option>
              <option value="individual_personalised">Individually personalised emails (verified history)</option>
            </Select>
          </Field>
          <Button variant="secondary" loading={pending} disabled={value === mode} onClick={() => run(() => setDeliveryModeAction({ campaignId, mode: value }), { success: "Delivery updated: approve again" })}>Save delivery</Button>
        </div>
      ) : <p className="text-sm"><Badge tone="navy">{mode === "individual_personalised" ? "Individually personalised emails" : "Brevo campaign (first name only)"}</Badge></p>}
      {mode === "individual_personalised" && (
        <>
          <dl className="grid gap-1 rounded-xl border border-line p-3 text-sm sm:grid-cols-[9rem_1fr]" data-testid="individual-identity">
            <dt className="text-muted">From</dt><dd className="break-all">{sender ? `${sender.name} <${sender.email}>` : <span className="text-rose-700">Not set</span>}</dd>
            <dt className="text-muted">Replies go to</dt><dd className="break-all">{replyTo ?? <span className="text-rose-700">Not set</span>}</dd>
            {campaignStatus && <><dt className="text-muted">Campaign</dt><dd>{campaignStatus === "sent" ? "Sent (follow-ups can use it)" : campaignStatus === "uncertain" ? "Outcome to check" : campaignStatus}</dd></>}
          </dl>
          <p className="text-sm" data-testid="individual-counts">
            {finalN} recipient{finalN === 1 ? "" : "s"} can receive it now = {finalN} individual email{finalN === 1 ? "" : "s"}.
            {approvedCurrent ? ` Approved for ${summary?.approved_count} recipient${summary?.approved_count === 1 ? "" : "s"}.` : ""}
            {Object.keys(counts).length > 0 && ` Progress: ${Object.entries(counts).map(([k, n]) => `${(STATUS[k]?.label ?? k.replace(/_/g, " ")).toLowerCase()} ${n}`).join(", ")}.`}
          </p>
          {canManage && !started && (
            approveBlockers.length === 0
              ? <Button variant="secondary" loading={pending} disabled={finalN < 1} onClick={() => run(() => approveIndividualAction({ campaignId, confirmedCount: finalN }), { success: (r) => `Approved for ${r.count} recipient${r.count === 1 ? "" : "s"}` })}>
                  {approvedCurrent ? "Approve again" : `Approve ${finalN} individual email${finalN === 1 ? "" : "s"}`}</Button>
              : <p className="text-xs text-muted">Approval is available once the problems below are fixed.</p>
          )}
          {blockers.length > 0
            ? <ul className="list-disc rounded-xl bg-canvas p-3 pl-7 text-xs text-muted" data-testid="individual-blockers">{blockers.map((b) => <li key={b}>{b}</li>)}</ul>
            : canManage && waiting > 0 && (
              <Button loading={pending} onClick={() => run(() => sendIndividualBatchAction({ campaignId }), { success: batchMessage, onDone: (r) => setLast(batchMessage(r)) })}>
                Send next batch ({Math.min(10, waiting)})</Button>
            )}
          {(error || last) && (
            <p role="status" className={`rounded-xl p-3 text-sm ${error ? "bg-rose-50 text-rose-800" : "bg-canvas text-ink"}`} data-testid="individual-result">{error ?? last}</p>
          )}
          {recipients.length > 0 && <RecipientList recipients={recipients} canManage={canManage} />}
        </>
      )}
    </div>
  );
}

function RecipientList({ recipients, canManage }: { recipients: RecipientOutcome[]; canManage: boolean }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[30rem] text-left text-sm" data-testid="individual-recipients">
        <thead><tr className="text-xs text-muted"><th className="py-2 pr-3 font-medium">Recipient</th><th className="py-2 pr-3 font-medium">Outcome</th><th className="py-2 font-medium">Details</th></tr></thead>
        <tbody>
          {recipients.map((r) => (
            <tr key={r.id} className="border-t border-line align-top">
              <td className="py-2 pr-3">{r.label}</td>
              <td className="py-2 pr-3"><Badge tone={STATUS[r.status]?.tone ?? "slate"}>{STATUS[r.status]?.label ?? r.status}</Badge></td>
              <td className="py-2 text-xs text-muted">
                {r.error ?? (r.status === "accepted" ? `Brevo message ID recorded${r.finishedAt ? ` · ${new Date(r.finishedAt).toLocaleString("en-GB", { timeZone: "Europe/London" })}` : ""}` : "")}
                {canManage && r.status === "uncertain" && <Reconcile sendId={r.id} />}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** An uncertain email is never resent: the owner checks Brevo's logs and records what happened. */
function Reconcile({ sendId }: { sendId: string }) {
  const { run, pending } = useAction();
  const [note, setNote] = useState("");
  const ok = note.trim().length >= 5;
  return (
    <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-end">
      <Field id={`rc-${sendId}`} label="How you checked (e.g. Brevo log, delivered 14:02)" className="sm:min-w-64">
        <Input id={`rc-${sendId}`} value={note} maxLength={400} onChange={(e) => setNote(e.target.value)} />
      </Field>
      <Button size="sm" variant="secondary" loading={pending} disabled={!ok} onClick={() => run(() => reconcileIndividualAction({ sendId, result: "sent", note }), { success: "Recorded as sent" })}>It was sent</Button>
      <Button size="sm" variant="secondary" loading={pending} disabled={!ok} onClick={() => run(() => reconcileIndividualAction({ sendId, result: "not_sent", note }), { success: "Recorded as not sent" })}>It wasn&apos;t sent</Button>
    </div>
  );
}
