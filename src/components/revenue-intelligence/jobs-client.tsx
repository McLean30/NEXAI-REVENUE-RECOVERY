"use client";

import { useState } from "react";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Field, Input, Select, Textarea } from "@/components/ui/form-controls";
import {
  attributionAction, createJobAction, disputePaymentAction, moveJobAction, outcomeUpdateAction, recordPaymentAction, verifyPaymentAction,
} from "@/lib/actions/revenue-intelligence";
import { formatMoney, parseGbpToPence } from "@/lib/revenue/money";
import { ATTRIBUTION_LABELS, JOB_STAGE_LABELS, OUTCOME_LABELS, PAYMENT_KIND_LABELS, jobNextStages } from "@/lib/revenue/labels";
import { CustomerPicker } from "./quotation-client";
import { useAction } from "./use-action";

function newKey(): string {
  return `pay-${crypto.randomUUID()}`;
}

export interface JobPrefill { replyId: string; clientId: string; contactId: string | null; contactName: string | null; campaignId: string | null; channel: "email" | "sms"; summary: string }

export function NewJobForm({ clients, today, prefill = null }: { clients: { id: string; name: string }[]; today: string; prefill?: JobPrefill | null }) {
  const [clientId, setClientId] = useState(prefill?.clientId ?? clients[0]?.id ?? "");
  const [customer, setCustomer] = useState<{ id: string; name: string } | null>(prefill?.contactId ? { id: prefill.contactId, name: prefill.contactName ?? "Linked customer" } : null);
  const [lead, setLead] = useState<JobPrefill | null>(prefill);
  const [description, setDescription] = useState("");
  const [service, setService] = useState("");
  const [source, setSource] = useState<"quotation_recovery" | "fill_my_diary" | "reply" | "reactivation" | "manual">(prefill ? "reply" : "manual");
  const [channel, setChannel] = useState<"email" | "sms" | "both" | "phone" | "other" | "unknown">(prefill?.channel ?? "unknown");
  const [leadOn, setLeadOn] = useState(today);
  const [estimate, setEstimate] = useState("");
  const [externalRef, setExternalRef] = useState("");
  const { run, pending, error, setError } = useAction();
  return (
    <form className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" onSubmit={(e) => {
      e.preventDefault();
      const est = parseGbpToPence(estimate);
      if (!est.ok) { setError("Enter the estimate in pounds, or leave it blank."); return; }
      run(() => createJobAction({
        clientId, contactId: customer?.id ?? null, description, serviceCategory: service || null, attributionSource: source, channel, leadReceivedOn: leadOn,
        estimatedValuePence: est.pence, externalRef: externalRef || null, quotationId: null,
        replyId: lead && lead.clientId === clientId ? lead.replyId : null, campaignId: lead && lead.clientId === clientId ? lead.campaignId : null, capacityClaimId: null,
      }), { success: "Job added", onDone: () => { setDescription(""); setEstimate(""); setExternalRef(""); setCustomer(null); setLead(null); } });
    }}>
      {lead && (
        <p className="rounded-xl bg-brand-50 p-3 text-sm text-navy sm:col-span-2 lg:col-span-3">
          Linked to the lead <strong>{lead.summary}</strong>. <button type="button" className="font-semibold text-brand underline" onClick={() => setLead(null)}>Don&apos;t link</button>
        </p>
      )}
      <Field id="nj-client" label="Client" required><Select id="nj-client" value={clientId} onChange={(e) => { setClientId(e.target.value); setCustomer(null); }}>{clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
      <CustomerPicker clientId={clientId} value={customer} onChange={setCustomer} id="nj-customer" />
      <Field id="nj-desc" label="Description" required><Input id="nj-desc" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} required /></Field>
      <Field id="nj-service" label="Service"><Input id="nj-service" value={service} onChange={(e) => setService(e.target.value)} maxLength={120} /></Field>
      <Field id="nj-source" label="Where it came from" hint="Attribution is reviewed separately by an owner or admin.">
        <Select id="nj-source" value={source} onChange={(e) => setSource(e.target.value as typeof source)}>
          <option value="manual">Recorded manually</option><option value="reply">Campaign reply</option><option value="quotation_recovery">Lost quotation recovery</option><option value="fill_my_diary">Fill My Diary</option><option value="reactivation">Customer reactivation</option>
        </Select>
      </Field>
      <Field id="nj-channel" label="Channel"><Select id="nj-channel" value={channel} onChange={(e) => setChannel(e.target.value as typeof channel)}><option value="unknown">Not recorded</option><option value="email">Email</option><option value="sms">Text</option><option value="both">Email and text</option><option value="phone">Phone</option><option value="other">Other</option></Select></Field>
      <Field id="nj-lead" label="Lead received" required><Input id="nj-lead" type="date" max={today} value={leadOn} onChange={(e) => setLeadOn(e.target.value)} /></Field>
      <Field id="nj-est" label="Estimated value (£)" hint="An estimate, never counted as revenue."><Input id="nj-est" inputMode="decimal" value={estimate} onChange={(e) => setEstimate(e.target.value)} /></Field>
      <Field id="nj-ref" label="Client's job reference"><Input id="nj-ref" value={externalRef} onChange={(e) => setExternalRef(e.target.value)} maxLength={100} /></Field>
      {error && <p role="alert" className="text-sm text-[#b42318] sm:col-span-2 lg:col-span-3">{error}</p>}
      <div className="sm:col-span-2 lg:col-span-3"><Button type="submit" icon={<Plus className="size-4" />} loading={pending} disabled={!clientId || !description}>Add job</Button></div>
    </form>
  );
}

export function JobActions({ job, canEdit, isAdmin }: { job: { id: string; stage: string; attributionStatus: string; hasLink: boolean }; canEdit: boolean; isAdmin: boolean }) {
  const [to, setTo] = useState("");
  const [note, setNote] = useState("");
  const [attr, setAttr] = useState<"attributed" | "not_attributed" | "disputed" | "unreviewed">("attributed");
  const [evidence, setEvidence] = useState("");
  const { run, pending, error } = useAction();
  if (!canEdit) return <p className="text-sm text-muted">Your role is read-only.</p>;
  const next = jobNextStages(job.stage);
  const needsNote = ["cancelled", "lost", "disputed", "refunded"].includes(to);
  return (
    <div className="space-y-5">
      <section className="space-y-2">
        <h3 className="text-sm font-semibold text-navy">Move stage</h3>
        <div className="flex flex-wrap gap-2">
          <Select aria-label="New stage" value={to} onChange={(e) => setTo(e.target.value)} className="max-w-xs"><option value="">Choose a stage</option>{next.map((s) => <option key={s} value={s}>{JOB_STAGE_LABELS[s]}</option>)}</Select>
          <Input aria-label="Note" placeholder={needsNote ? "Reason (required)" : "Note"} value={note} onChange={(e) => setNote(e.target.value)} className="min-w-0 flex-[1_1_12rem]" />
          <Button size="sm" disabled={!to || (needsNote && !note)} loading={pending} onClick={() => run(() => moveJobAction({ jobId: job.id, to, note: note || null }), { success: "Stage updated", onDone: () => { setTo(""); setNote(""); } })}>Move</Button>
        </div>
        <p className="text-xs text-muted">Marking a job paid records the stage only. Revenue counts once a payment is recorded and verified.</p>
      </section>
      {isAdmin && (
        <section className="space-y-2">
          <h3 className="text-sm font-semibold text-navy">Attribution review</h3>
          <p className="text-xs text-muted">Currently: {ATTRIBUTION_LABELS[job.attributionStatus]}. Only attributed jobs count towards recovered revenue and commission.{!job.hasLink && " Link the job to an NRR lead, campaign, quotation or appointment before attributing it."}</p>
          <div className="grid gap-2">
            <Select aria-label="Decision" value={attr} onChange={(e) => setAttr(e.target.value as typeof attr)}><option value="attributed">Attributed to NRR</option><option value="not_attributed">Not from NRR</option><option value="disputed">Disputed</option><option value="unreviewed">Back to unreviewed</option></Select>
            <Input aria-label="Evidence" placeholder="Evidence for the decision" value={evidence} onChange={(e) => setEvidence(e.target.value)} />
            <Button size="sm" variant="secondary" className="justify-self-start" disabled={!evidence} loading={pending} onClick={() => run(() => attributionAction({ jobId: job.id, status: attr, note: evidence }), { success: "Attribution recorded", onDone: () => setEvidence("") })}>Save</Button>
          </div>
        </section>
      )}
      {error && <p role="alert" className="text-sm text-[#b42318]">{error}</p>}
    </div>
  );
}

export function PaymentForm({ jobId, originals, today }: { jobId: string; originals: { id: string; label: string }[]; today: string }) {
  const [kind, setKind] = useState<"deposit" | "part" | "final" | "refund" | "credit_note" | "correction">("final");
  const [amount, setAmount] = useState("");
  const [receivedOn, setReceivedOn] = useState(today);
  const [vat, setVat] = useState<"inc_vat" | "ex_vat" | "no_vat" | "unknown">("unknown");
  const [refundOf, setRefundOf] = useState("");
  const [ref, setRef] = useState("");
  const [evidence, setEvidence] = useState("");
  const [key, setKey] = useState(newKey);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const { run, pending, error, setError } = useAction();
  const negative = kind === "refund" || kind === "credit_note";
  const parsed = parseGbpToPence(amount, { allowNegative: kind === "correction" });
  const needsLink = kind === "refund" || kind === "correction";
  return (
    <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => {
      e.preventDefault();
      if (!parsed.ok || parsed.pence === null || parsed.pence === 0) { setError("Enter the amount in pounds."); return; }
      if (needsLink && !refundOf) { setError("Choose the payment this relates to."); return; }
      setConfirmOpen(true);
    }}>
      <Field id="pf-kind" label="Type" required>
        <Select id="pf-kind" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
          {Object.entries(PAYMENT_KIND_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </Select>
      </Field>
      <Field id="pf-amount" label="Amount (£)" required hint={negative ? "Enter the amount refunded; it is recorded as a reduction." : kind === "correction" ? "Positive or negative." : undefined}>
        <Input id="pf-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} aria-invalid={!parsed.ok} />
      </Field>
      <Field id="pf-date" label="Date received" required><Input id="pf-date" type="date" max={today} value={receivedOn} onChange={(e) => setReceivedOn(e.target.value)} /></Field>
      <Field id="pf-vat" label="VAT"><Select id="pf-vat" value={vat} onChange={(e) => setVat(e.target.value as typeof vat)}><option value="unknown">Not known</option><option value="inc_vat">Includes VAT</option><option value="ex_vat">Excludes VAT</option><option value="no_vat">No VAT</option></Select></Field>
      {needsLink && (
        <Field id="pf-link" label={kind === "refund" ? "Refund of" : "Corrects"} required className="sm:col-span-2">
          <Select id="pf-link" value={refundOf} onChange={(e) => setRefundOf(e.target.value)}><option value="">Choose a payment</option>{originals.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</Select>
        </Field>
      )}
      <Field id="pf-ref" label="Reference" hint="Invoice or bank reference. A repeated reference is recognised as a duplicate."><Input id="pf-ref" value={ref} onChange={(e) => setRef(e.target.value)} maxLength={120} /></Field>
      <Field id="pf-evidence" label="Evidence"><Input id="pf-evidence" value={evidence} onChange={(e) => setEvidence(e.target.value)} maxLength={2000} placeholder="e.g. client confirmed by email on…" /></Field>
      {error && <p role="alert" className="text-sm text-[#b42318] sm:col-span-2">{error}</p>}
      <div className="sm:col-span-2"><Button type="submit" loading={pending}>Record payment</Button></div>
      <ConfirmDialog open={confirmOpen} title="Record this payment?" confirmLabel="Record" loading={pending}
        description={`${PAYMENT_KIND_LABELS[kind]} of ${parsed.ok && parsed.pence !== null ? formatMoney(Math.abs(parsed.pence)) : ""} on ${receivedOn}. Recorded payments can't be edited or deleted — mistakes are fixed with a correction. It starts unverified and counts as revenue only after an owner or admin verifies it.`}
        onCancel={() => setConfirmOpen(false)}
        onConfirm={() => run(() => recordPaymentAction({
          jobId, kind, amountPence: parsed.ok && parsed.pence !== null ? parsed.pence : 0, receivedOn, vatTreatment: vat, refundOf: kind === "refund" ? refundOf || null : null,
          corrects: kind === "correction" ? refundOf || null : null, externalRef: ref || null, evidence: evidence || null, notes: null, idempotencyKey: key,
        }), {
          success: (d) => (d.duplicate ? "Already recorded — no duplicate was added" : "Payment recorded (unverified)"),
          onDone: () => { setConfirmOpen(false); setAmount(""); setRef(""); setEvidence(""); setRefundOf(""); setKey(newKey()); },
        })} />
    </form>
  );
}

export function PaymentRowActions({ paymentId, jobId, status, disputed }: { paymentId: string; jobId: string; status: string; disputed: boolean }) {
  const [disputeOpen, setDisputeOpen] = useState(false);
  const [note, setNote] = useState("");
  const { run, pending } = useAction();
  return (
    <span className="flex flex-wrap gap-1.5">
      {status !== "verified" && <Button size="sm" variant="success" loading={pending} onClick={() => run(() => verifyPaymentAction({ paymentId, jobId, status: "verified" }), { success: "Payment verified" })}>Verify</Button>}
      {status === "unverified" && <Button size="sm" variant="ghost" loading={pending} onClick={() => run(() => verifyPaymentAction({ paymentId, jobId, status: "rejected" }), { success: "Payment rejected" })}>Reject</Button>}
      {disputed
        ? <Button size="sm" variant="ghost" loading={pending} onClick={() => run(() => disputePaymentAction({ paymentId, jobId, disputed: false, note: null }), { success: "Dispute cleared" })}>Clear dispute</Button>
        : <Button size="sm" variant="ghost" onClick={() => setDisputeOpen(true)}>Dispute</Button>}
      <ConfirmDialog open={disputeOpen} title="Mark this payment as disputed?" confirmLabel="Mark disputed" confirmVariant="danger" loading={pending} confirmDisabled={!note}
        description="A disputed payment stops counting as revenue and commission until the dispute is cleared." onCancel={() => setDisputeOpen(false)}
        onConfirm={() => run(() => disputePaymentAction({ paymentId, jobId, disputed: true, note }), { success: "Marked as disputed", onDone: () => setDisputeOpen(false) })}>
        <Field id={`dispute-${paymentId}`} label="What is disputed" required><Textarea id={`dispute-${paymentId}`} rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} /></Field>
      </ConfirmDialog>
    </span>
  );
}

export function OutcomeEditor({ outcome }: { outcome: { id: string; status: string; jobId: string | null; pending: Record<string, unknown> | null } }) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState(outcome.status);
  const [note, setNote] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [evidence, setEvidence] = useState("");
  const { run, pending } = useAction();
  return (
    <>
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>Update</Button>
      <ConfirmDialog open={open} title="Record the client's update" confirmLabel="Save" loading={pending}
        description="Record what the client told you about this lead. Payment received needs evidence before revenue is counted."
        onCancel={() => setOpen(false)}
        onConfirm={() => run(() => outcomeUpdateAction({ id: outcome.id, status: status as "awaiting_client_update", note: note || null, clientConfirmed: confirmed, paymentEvidence: evidence || null, jobId: outcome.jobId }), { success: "Outcome saved", onDone: () => setOpen(false) })}>
        <div className="mt-3 grid gap-3">
          {outcome.pending && <p className="rounded-xl bg-amber-50 p-2 text-xs text-amber-900">The client submitted an update through a link: {String(outcome.pending.status ?? "")}{outcome.pending.note ? ` — ${String(outcome.pending.note)}` : ""}. Check it before saving.</p>}
          <Field id={`oe-status-${outcome.id}`} label="Outcome" required><Select id={`oe-status-${outcome.id}`} value={status} onChange={(e) => setStatus(e.target.value)}>{Object.entries(OUTCOME_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
          <Field id={`oe-note-${outcome.id}`} label="Note"><Textarea id={`oe-note-${outcome.id}`} rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
          {status === "payment_received" && <Field id={`oe-ev-${outcome.id}`} label="Payment evidence"><Input id={`oe-ev-${outcome.id}`} value={evidence} onChange={(e) => setEvidence(e.target.value)} /></Field>}
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />The client confirmed this directly</label>
        </div>
      </ConfirmDialog>
    </>
  );
}

export function StageBadge({ stage }: { stage: string }) {
  const tone = stage === "paid" ? "teal" : ["cancelled", "lost", "refunded"].includes(stage) ? "slate" : stage === "disputed" ? "rose" : ["completed", "invoiced", "partially_paid"].includes(stage) ? "amber" : "navy";
  return <Badge tone={tone} dot={false}>{JOB_STAGE_LABELS[stage] ?? stage}</Badge>;
}
