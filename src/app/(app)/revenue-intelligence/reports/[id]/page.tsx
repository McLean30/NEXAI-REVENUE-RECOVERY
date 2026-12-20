import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Download } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody } from "@/components/ui/card";
import { PageHeader, Skeleton } from "@/components/ui/misc";
import { BarList, Kpi, KpiGrid, RiNotReady, RiRestricted, Section, Timeline, humanise } from "@/components/revenue-intelligence/shared";
import { ReportReviewActions } from "@/components/revenue-intelligence/reports-client";
import { requireStaff } from "@/lib/auth/staff";
import { IS_DEMO_MODE } from "@/lib/config";
import { getReport } from "@/lib/data/revenue-intelligence";
import { formatMoney } from "@/lib/revenue/money";
import { formatPeriod } from "@/lib/revenue/dates";
import { REPORT_KIND_LABELS, REPORT_STATUS_LABELS, SOURCE_LABELS, compare, executiveSummary, formatMultiple, formatRate, rateExplanation } from "@/lib/revenue/report-metrics";
import { formatDateTime } from "@/lib/format";

export const metadata: Metadata = { title: "Report" };

export default function ReportPage({ params }: PageProps<"/revenue-intelligence/reports/[id]">) {
  if (IS_DEMO_MODE) return <RiRestricted title="Not available in demo mode" description="Reports are built from real records." />;
  return <Suspense fallback={<Skeleton className="h-[40rem] rounded-2xl" />}><Live params={params} /></Suspense>;
}

async function Live({ params }: { params: PageProps<"/revenue-intelligence/reports/[id]">["params"] }) {
  const staff = await requireStaff();
  const { id } = await params;
  const r = await getReport(id);
  if (r === "not_ready") return <RiNotReady what="Client reports" />;
  if (!r) notFound();
  const isAdmin = staff.role === "owner" || staff.role === "admin";
  const s = r.snapshot;
  const title = REPORT_KIND_LABELS[r.kind] ?? humanise(r.kind);
  return (
    <>
      <PageHeader eyebrow={r.clientName ?? "All clients"} title={`${title}: ${formatPeriod(r.periodStart, r.periodEnd)}`}
        breadcrumbs={[{ label: "Client Reports", href: "/revenue-intelligence/reports" }, { label: `v${r.version}` }]}
        actions={<div className="flex flex-wrap items-center gap-2">
          <Badge tone={r.status === "approved" ? "teal" : r.status === "awaiting_review" ? "amber" : r.status === "failed" ? "rose" : "slate"}>{REPORT_STATUS_LABELS[r.status]} · v{r.version}</Badge>
          {s && <a className="inline-flex items-center gap-1.5 rounded-xl border border-line px-3 py-2 text-sm font-semibold text-navy hover:bg-ice" href={`/api/revenue-intelligence/reports/${r.id}/pdf`}><Download className="size-4" aria-hidden />PDF</a>}
          {s && <a className="inline-flex items-center gap-1.5 rounded-xl border border-line px-3 py-2 text-sm font-semibold text-navy hover:bg-ice" href={`/api/revenue-intelligence/reports/${r.id}/csv`}><Download className="size-4" aria-hidden />CSV</a>}
          {isAdmin && <ReportReviewActions id={r.id} status={r.status} hasDiscrepancies={(s?.discrepancies.commission_out_of_sync ?? 0) > 0} />}
        </div>} />
      {!s ? <Card><CardBody><p className="text-sm text-[#b42318]">This report couldn&apos;t be generated: {r.failureReason ?? "unknown error"}. Generate it again once the problem is fixed.</p></CardBody></Card> : (
        <div className="space-y-6">
          {r.status === "awaiting_review" && <div role="status" className="rounded-2xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">Draft for review. Check the figures below{isAdmin ? ", then approve" : "; an owner or admin approves reports"}. Nothing is sent to the client automatically.</div>}
          {isAdmin && (s.discrepancies.attribution_issues + s.discrepancies.unverified_payments + s.discrepancies.disputed_payments + s.discrepancies.commission_out_of_sync) > 0 && (
            <div role="status" className="rounded-2xl border border-[#f3c5c0] bg-[#fdeeee] p-3 text-sm text-[#8a1c12]">
              <strong>For the reviewer (not shown to the client):</strong> {s.discrepancies.attribution_issues} attribution issues, {s.discrepancies.unverified_payments} unverified payments in the period, {s.discrepancies.disputed_payments} disputed payments, {s.discrepancies.commission_out_of_sync} payments with commission out of sync.
            </div>
          )}
          <Section title="Executive summary" description={`Compared with ${formatPeriod(s.period.previous_from, s.period.previous_to)}.`}>
            <ul className="list-disc space-y-1.5 pl-5 text-sm">{executiveSummary(s).map((l) => <li key={l}>{l}</li>)}</ul>
          </Section>
          <KpiGrid>
            <Kpi label="Confirmed recovered revenue" value={formatMoney(s.current.recovered_revenue_pence, { whole: true })} trend={compare(s.current.recovered_revenue_pence, s.previous.recovered_revenue_pence, "money")} tone="good" />
            <Kpi label="Paying jobs" value={String(s.current.paying_jobs)} trend={compare(s.current.paying_jobs, s.previous.paying_jobs)} />
            <Kpi label="Customers who replied" value={String(s.current.unique_replies)} note="Automated replies excluded" trend={compare(s.current.unique_replies, s.previous.unique_replies)} />
            <Kpi label="Appointments confirmed" value={String(s.current.appointments_arranged)} trend={compare(s.current.appointments_arranged, s.previous.appointments_arranged)} />
          </KpiGrid>
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <Section title="Rates" description="Each rate shows what it's out of. With nothing to measure against it is “Unavailable”, not 0%.">
              <ul className="divide-y divide-line text-sm">
                {([["Reply rate", s.rates.reply_rate, "replied", "customers contacted"], ["Interest rate", s.rates.interest_rate, "interested", "customers who replied"], ["Text delivery rate", s.rates.sms_delivery_rate, "delivered", "texts with a final status"], ["Leads that became paying jobs", s.rates.handover_to_paying, "paying jobs", "leads passed over"]] as const).map(([label, rate, n, d]) => (
                  <li key={label} className="flex items-baseline justify-between gap-3 py-2"><span><span className="font-semibold text-navy">{label}</span><span className="block text-xs text-muted">{rateExplanation(rate, n, d)}</span></span><span className="tabular-nums font-semibold">{formatRate(rate)}</span></li>
                ))}
              </ul>
            </Section>
            <Section title="Commercial return" description="Revenue remaining after fees isn't profit: it doesn't include the client's own costs.">
              <dl className="divide-y divide-line text-sm">
                {([["Confirmed recovered revenue", formatMoney(s.commercial.recovered_revenue_pence)], ["Commission", formatMoney(s.commercial.commission_pence)], ["Running charges", formatMoney(s.commercial.running_charges_pence)], ["Total fees", formatMoney(s.commercial.total_fees_pence)], ["Revenue remaining after fees", formatMoney(s.commercial.revenue_after_fees_pence)], ["Revenue for every £1 of fees", formatMultiple(s.commercial.revenue_to_fee_multiple)]] as const).map(([k, v]) => (
                  <div key={k} className="flex justify-between gap-3 py-2"><dt>{k}</dt><dd className="tabular-nums font-semibold">{v}</dd></div>
                ))}
              </dl>
              <p className="mt-2 text-xs text-muted">{s.commercial.roi_note}</p>
            </Section>
          </div>
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <Section title="From contact to paid work">
              <table className="w-full text-sm">
                <thead className="text-left text-xs uppercase tracking-wide text-muted"><tr><th className="py-1.5">Stage</th><th className="py-1.5 text-right">This period</th><th className="py-1.5 text-right">Previous</th></tr></thead>
                <tbody className="divide-y divide-line">
                  {([["Customers contacted by text", "customers_contacted"], ["Emails submitted", "emails_submitted"], ["Customers who replied", "unique_replies"], ["Interested", "interested"], ["Qualified", "qualified"], ["Leads passed to the team", "handovers"], ["Appointments confirmed", "appointments_arranged"], ["Quotations recovered", "quotations_recovered"], ["Jobs won", "jobs_won"], ["Jobs completed", "jobs_completed"], ["Paying jobs", "paying_jobs"]] as const).map(([label, key]) => (
                    <tr key={key}><td className="py-1.5">{label}</td><td className="py-1.5 text-right tabular-nums">{s.current[key] ?? "Not recorded"}</td><td className="py-1.5 text-right tabular-nums text-muted">{s.previous[key] ?? "Not recorded"}</td></tr>
                  ))}
                </tbody>
              </table>
            </Section>
            <Section title="Revenue by source"><BarList items={Object.entries(s.current.revenue_by_source ?? {}).map(([k, v]) => ({ label: SOURCE_LABELS[k] ?? k, value: v }))} format={(v) => formatMoney(v, { whole: true })} /></Section>
          </div>
          <Section title="Actions for the next period">
            <ul className="list-disc space-y-1 pl-5 text-sm">
              {s.outstanding_actions.awaiting_client_update > 0 && <li>{s.outstanding_actions.awaiting_client_update} leads passed to the team are waiting for an update.</li>}
              {s.outstanding_actions.completed_unpaid > 0 && <li>{s.outstanding_actions.completed_unpaid} completed jobs don&apos;t have full payment confirmed.</li>}
              {s.outstanding_actions.quotations_price_review > 0 && <li>{s.outstanding_actions.quotations_price_review} quotations need a price check.</li>}
              {s.recommendations.map((rec) => <li key={rec.title}><strong>{rec.title}</strong>: {rec.evidence}.</li>)}
              {s.outstanding_actions.awaiting_client_update + s.outstanding_actions.completed_unpaid + s.outstanding_actions.quotations_price_review + s.recommendations.length === 0 && <li>Nothing outstanding.</li>}
            </ul>
          </Section>
          {s.audience === "internal" && s.internal && (
            <Section title="Internal only">
              <p className="text-sm">Operating costs recorded: {s.internal.operating_costs_recorded ? formatMoney(s.internal.operating_costs_pence) : "none"}.</p>
            </Section>
          )}
          <Section title="Approval history" description={`Snapshot fingerprint ${r.snapshotSha256?.slice(0, 16) ?? "—"}…${r.pdfSha256 ? ` · PDF fingerprint ${r.pdfSha256.slice(0, 16)}…` : ""}`}>
            <Timeline items={r.events.map((e, i) => ({ id: i, title: humanise(e.kind), note: e.note, at: formatDateTime(e.occurredAt) }))} />
            {r.distributionNote && <p className="mt-2 text-sm">Shared: {r.distributionNote}</p>}
          </Section>
        </div>
      )}
    </>
  );
}
