import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Badge } from "@/components/ui/badge";
import { PageHeader, Skeleton } from "@/components/ui/misc";
import { DefinitionList, RiNotReady, RiRestricted, Section, Timeline, humanise } from "@/components/revenue-intelligence/shared";
import { JobActions, PaymentForm, PaymentRowActions, StageBadge } from "@/components/revenue-intelligence/jobs-client";
import { canEditClients, requireStaff } from "@/lib/auth/staff";
import { IS_DEMO_MODE } from "@/lib/config";
import { getJob } from "@/lib/data/revenue-intelligence";
import { formatMoney } from "@/lib/revenue/money";
import { formatBusinessDate, londonToday } from "@/lib/revenue/dates";
import { ATTRIBUTION_LABELS, ISSUE_LABELS, JOB_STAGE_LABELS, OUTCOME_LABELS, PAYMENT_KIND_LABELS } from "@/lib/revenue/labels";
import { SOURCE_LABELS } from "@/lib/revenue/report-metrics";
import { formatDateTime } from "@/lib/format";

export const metadata: Metadata = { title: "Job" };

export default function JobPage({ params }: PageProps<"/revenue-intelligence/jobs/[id]">) {
  if (IS_DEMO_MODE) return <RiRestricted title="Not available in demo mode" description="Jobs and payments work from real records." />;
  return <Suspense fallback={<Skeleton className="h-[32rem] rounded-2xl" />}><Live params={params} /></Suspense>;
}

async function Live({ params }: { params: PageProps<"/revenue-intelligence/jobs/[id]">["params"] }) {
  const staff = await requireStaff();
  const { id } = await params;
  const j = await getJob(id);
  if (j === "not_ready") return <RiNotReady what="Jobs and payments" />;
  if (!j) notFound();
  const isAdmin = staff.role === "owner" || staff.role === "admin";
  const canEdit = canEditClients(staff.role);
  const verified = j.payments.filter((p) => p.verificationStatus === "verified" && !p.disputed);
  const verifiedNet = verified.reduce((n, p) => n + p.amountPence, 0);
  const recordedNet = j.payments.filter((p) => p.verificationStatus !== "rejected").reduce((n, p) => n + p.amountPence, 0);
  const counts = j.attributionStatus === "attributed" && j.stage !== "disputed";
  const originals = j.payments.filter((p) => ["deposit", "part", "final"].includes(p.kind)).map((p) => ({ id: p.id, label: `${PAYMENT_KIND_LABELS[p.kind]} ${formatMoney(p.amountPence)} on ${formatBusinessDate(p.receivedOn)}` }));
  return (
    <>
      <PageHeader eyebrow={j.clientName} title={j.description} breadcrumbs={[{ label: "Jobs & Payments", href: "/revenue-intelligence/jobs" }, { label: j.description.slice(0, 40) }]}
        actions={<div className="flex flex-wrap gap-2"><StageBadge stage={j.stage} /><Badge tone={j.attributionStatus === "attributed" ? "teal" : j.attributionStatus === "disputed" ? "rose" : "slate"}>{ATTRIBUTION_LABELS[j.attributionStatus]}</Badge></div>} />
      {j.issues.length > 0 && (
        <div role="status" className="mb-6 rounded-2xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          <strong>Needs review:</strong> {j.issues.map((i) => `${ISSUE_LABELS[i.issue] ?? i.issue} (${i.detail})`).join("; ")}
        </div>
      )}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        <div className="space-y-6 xl:col-span-2">
          <Section title="Payment ledger" description="Every entry is kept. Refunds, credit notes and corrections are added as new entries; nothing is edited or deleted.">
            <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="rounded-2xl border border-line p-3"><div className="text-xs text-muted">Recorded (net)</div><div className="text-lg font-semibold text-navy">{formatMoney(recordedNet)}</div></div>
              <div className="rounded-2xl border border-line p-3"><div className="text-xs text-muted">Verified (net)</div><div className="text-lg font-semibold text-navy">{formatMoney(verifiedNet)}</div></div>
              <div className="rounded-2xl border border-line p-3"><div className="text-xs text-muted">Counts as recovered revenue</div><div className="text-lg font-semibold text-teal-700">{counts ? formatMoney(verifiedNet) : "£0.00"}</div><div className="text-xs text-muted">{counts ? "Verified and attributed" : "Needs attribution to NRR"}</div></div>
            </div>
            {j.payments.length === 0 ? <p className="text-sm text-muted">No payments recorded.</p> : (
              <ul className="divide-y divide-line rounded-2xl border border-line">
                {j.payments.map((p) => (
                  <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                    <span className="min-w-0">
                      <span className="font-semibold tabular-nums text-navy">{formatMoney(p.amountPence)}</span> {PAYMENT_KIND_LABELS[p.kind]} · {formatBusinessDate(p.receivedOn)}{" "}
                      <Badge tone={p.verificationStatus === "verified" ? "teal" : p.verificationStatus === "rejected" ? "slate" : "amber"}>{humanise(p.verificationStatus)}</Badge>
                      {p.disputed && <Badge tone="rose">Disputed</Badge>}
                      <span className="block text-xs text-muted">{[p.externalRef && `Ref ${p.externalRef}`, p.vatTreatment !== "unknown" && humanise(p.vatTreatment).replace("vat", "VAT"), p.evidence, p.disputeNote && `Dispute: ${p.disputeNote}`].filter(Boolean).join(" · ") || "No reference"}</span>
                    </span>
                    {isAdmin && <PaymentRowActions paymentId={p.id} jobId={j.id} status={p.verificationStatus} disputed={p.disputed} />}
                  </li>
                ))}
              </ul>
            )}
            {canEdit && <div className="mt-5 border-t border-line pt-5"><h3 className="mb-3 text-sm font-semibold text-navy">Record a payment</h3><PaymentForm jobId={j.id} originals={originals} today={londonToday()} /></div>}
            {!isAdmin && <p className="mt-3 text-xs text-muted">An owner or admin verifies payments before they count.</p>}
          </Section>
          <Section title="Timeline">
            <Timeline items={j.events.map((e) => ({ id: e.id, title: e.kind === "stage" ? `${JOB_STAGE_LABELS[e.fromStage ?? ""] ?? e.fromStage} → ${JOB_STAGE_LABELS[e.toStage ?? ""] ?? e.toStage}` : humanise(e.kind), note: e.note, at: formatDateTime(e.occurredAt) }))} />
          </Section>
        </div>
        <div className="space-y-6">
          <Section title="Actions"><JobActions job={{ id: j.id, stage: j.stage, attributionStatus: j.attributionStatus, hasLink: !!(j.replyId || j.campaignId || j.smsCampaignId || j.quotationId || j.capacityClaimId) }} canEdit={canEdit} isAdmin={isAdmin} /></Section>
          <Section title="Details">
            <DefinitionList items={[
              { term: "Customer", value: j.customerName ?? "Not linked" },
              { term: "Service", value: j.serviceCategory ?? "Not recorded" },
              { term: "Source", value: SOURCE_LABELS[j.attributionSource] ?? j.attributionSource },
              { term: "Channel", value: humanise(j.channel) },
              { term: "Lead received", value: formatBusinessDate(j.leadReceivedOn) },
              { term: "Completed", value: j.completedOn ? formatBusinessDate(j.completedOn) : "Not yet" },
              { term: "Estimate", value: j.estimatedValuePence === null ? "Not recorded" : `${formatMoney(j.estimatedValuePence)} (estimate)` },
              { term: "Accepted value", value: j.acceptedValuePence === null ? "Not recorded" : formatMoney(j.acceptedValuePence) },
              { term: "Client reference", value: j.externalRef ?? "Not recorded" },
              { term: "Attribution note", value: j.attributionNote ?? "None" },
            ]} />
            <div className="mt-4 flex flex-wrap gap-2 text-sm">
              {j.quotationId && <Link className="font-semibold text-brand hover:underline" href={`/revenue-intelligence/quotations/${j.quotationId}`}>Quotation</Link>}
              {j.replyId && <Link className="font-semibold text-brand hover:underline" href={`/replies-leads?reply=${j.replyId}`}>Lead</Link>}
            </div>
          </Section>
          {j.outcome && (
            <Section title="Client update">
              <p className="text-sm"><Badge tone="slate">{OUTCOME_LABELS[j.outcome.status]}</Badge>{j.outcome.clientConfirmed && <Badge tone="teal">Confirmed by client</Badge>}</p>
              {j.outcome.paymentEvidence && <p className="mt-1 text-xs text-muted">Evidence: {j.outcome.paymentEvidence}</p>}
            </Section>
          )}
        </div>
      </div>
    </>
  );
}
