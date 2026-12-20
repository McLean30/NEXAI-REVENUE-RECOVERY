"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { CheckCircle2, FilePlus2, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Field, Input, Select, Textarea } from "@/components/ui/form-controls";
import { approveReportAction, generateReportAction, prepareMonthlyReportsAction, recordDistributionAction, saveReportSettingsAction } from "@/lib/actions/revenue-intelligence";
import { REPORT_KIND_LABELS } from "@/lib/revenue/report-metrics";
import { useAction } from "./use-action";

const CLIENT_KINDS = ["monthly", "weekly", "quarterly", "annual", "custom", "campaign", "quotation", "appointment", "revenue"] as const;
const ADMIN_KINDS = ["commission_statement", "reconciliation", "internal"] as const;

export function GenerateReportForm({ clients, defaultFrom, defaultTo, isAdmin }: { clients: { id: string; name: string }[]; defaultFrom: string; defaultTo: string; isAdmin: boolean }) {
  const router = useRouter();
  const [clientId, setClientId] = useState(clients[0]?.id ?? "");
  const [kind, setKind] = useState<string>("monthly");
  const [from, setFrom] = useState(defaultFrom);
  const [to, setTo] = useState(defaultTo);
  const { run, pending, error } = useAction();
  const internal = kind === "internal";
  return (
    <form className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" onSubmit={(e) => {
      e.preventDefault();
      run(() => generateReportAction({ clientId: internal ? null : clientId, kind, from, to }), {
        success: "Report generated and waiting for review", refresh: false,
        onDone: (d) => router.push(`/revenue-intelligence/reports/${d.id}`),
      });
    }}>
      <Field id="gr-kind" label="Report" required>
        <Select id="gr-kind" value={kind} onChange={(e) => setKind(e.target.value)}>
          {CLIENT_KINDS.map((k) => <option key={k} value={k}>{REPORT_KIND_LABELS[k]}</option>)}
          {isAdmin && ADMIN_KINDS.map((k) => <option key={k} value={k}>{REPORT_KIND_LABELS[k]}{k === "internal" ? " (owner/admin)" : ""}</option>)}
        </Select>
      </Field>
      {!internal && <Field id="gr-client" label="Client" required><Select id="gr-client" value={clientId} onChange={(e) => setClientId(e.target.value)}>{clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>}
      <Field id="gr-from" label="From" required><Input id="gr-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
      <Field id="gr-to" label="To" required><Input id="gr-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
      {error && <p role="alert" className="text-sm text-[#b42318] sm:col-span-2 lg:col-span-4">{error}</p>}
      <div className="sm:col-span-2 lg:col-span-4"><Button type="submit" icon={<FilePlus2 className="size-4" />} loading={pending}>Generate for review</Button>
        <span className="ml-3 text-xs text-muted">Generating again for the same period creates a new version; earlier unapproved versions are superseded.</span></div>
    </form>
  );
}

export function ReportReviewActions({ id, status, hasDiscrepancies }: { id: string; status: string; hasDiscrepancies: boolean }) {
  const [approveOpen, setApproveOpen] = useState(false);
  const [distOpen, setDistOpen] = useState(false);
  const [note, setNote] = useState("");
  const [how, setHow] = useState("");
  const { run, pending } = useAction();
  return (
    <div className="flex flex-wrap gap-2">
      {status === "awaiting_review" && <Button icon={<CheckCircle2 className="size-4" />} variant="success" onClick={() => setApproveOpen(true)}>Approve</Button>}
      {status === "approved" && <Button icon={<Send className="size-4" />} variant="secondary" onClick={() => setDistOpen(true)}>Record that it was shared</Button>}
      <ConfirmDialog open={approveOpen} title="Approve this report?" confirmLabel="Approve" confirmVariant="success" loading={pending} confirmDisabled={hasDiscrepancies && !note}
        description={hasDiscrepancies ? "There are commission discrepancies. Explain why it can still be approved. Approved figures are fixed: later changes need a new version." : "Approved figures are fixed: later changes need a new version. Approving does not send anything."}
        onCancel={() => setApproveOpen(false)} onConfirm={() => run(() => approveReportAction({ id, note: note || null }), { success: "Report approved", onDone: () => setApproveOpen(false) })}>
        <Field id="ap-note" label="Review note" required={hasDiscrepancies}><Textarea id="ap-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} /></Field>
      </ConfirmDialog>
      <ConfirmDialog open={distOpen} title="Record how the report was shared" confirmLabel="Record" loading={pending} confirmDisabled={!how}
        description="Automatic report emails are switched off. Download the PDF, share it yourself, then record it here for the audit trail."
        onCancel={() => setDistOpen(false)} onConfirm={() => run(() => recordDistributionAction({ id, note: how }), { success: "Recorded", onDone: () => setDistOpen(false) })}>
        <Field id="dist-how" label="How and to whom" required><Input id="dist-how" value={how} onChange={(e) => setHow(e.target.value)} maxLength={500} placeholder="e.g. Emailed PDF to the client's owner on 4 Nov" /></Field>
      </ConfirmDialog>
    </div>
  );
}

export function ReportSettingsRow({ clientId, name, enabled, day }: { clientId: string; name: string; enabled: boolean; day: number }) {
  const [on, setOn] = useState(enabled);
  const [d, setD] = useState(String(day));
  const { run, pending } = useAction();
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
      <span className="font-semibold text-navy">{name}</span>
      <span className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1.5"><input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} />Monthly report</label>
        <label className="flex items-center gap-1.5">on day<input type="number" min={1} max={28} value={d} onChange={(e) => setD(e.target.value)} className="w-16 rounded-lg border border-line px-2 py-1" /></label>
        <Button size="sm" variant="secondary" loading={pending} onClick={() => run(() => saveReportSettingsAction({ clientId, monthlyEnabled: on, generateDay: Number(d) }), { success: "Saved" })}>Save</Button>
      </span>
    </li>
  );
}

export function PrepareMonthlyButton({ month, label }: { month: string; label: string }) {
  const { run, pending } = useAction();
  return <Button size="sm" loading={pending} onClick={() => run(() => prepareMonthlyReportsAction({ month }), { success: (d) => `${d.generated} prepared, ${d.skipped} already existed` })}>Prepare {label} reports now</Button>;
}
