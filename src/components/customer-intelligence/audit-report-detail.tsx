import { Download } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { PageHeader } from "@/components/ui/misc";
import { BarList, Kpi, KpiGrid, Section, Timeline, humanise } from "@/components/revenue-intelligence/shared";
import { ReportReviewActions } from "@/components/revenue-intelligence/reports-client";
import { HealthScore } from "./audit-view";
import { TYPE_LABELS, type OpportunityType } from "@/lib/customer-intelligence/labels";
import type { AuditSnapshot } from "@/lib/customer-intelligence/audit-pdf";
import { formatMoney } from "@/lib/revenue/money";
import { formatBusinessDate } from "@/lib/revenue/dates";
import { REPORT_STATUS_LABELS } from "@/lib/revenue/report-metrics";
import { formatDateTime } from "@/lib/format";

/** On-screen preview of a database audit report (same snapshot as the PDF). */
export function AuditReportDetail({ report: r, isAdmin }: {
  report: { id: string; version: number; status: string; clientName: string | null; snapshot: unknown; failureReason?: string | null; events: { kind: string; note: string | null; occurredAt: string }[] };
  isAdmin: boolean;
}) {
  const s = r.snapshot as AuditSnapshot | null;
  const m = (s?.measures ?? {}) as Record<string, number | null>;
  const t = Number(m.total ?? 0);
  const p = (a: number | null | undefined) => (a === null || a === undefined || !t ? "—" : `${Math.round((Number(a) / t) * 100)}%`);
  return (
    <>
      <PageHeader eyebrow={r.clientName ?? ""} title={`Database Opportunity Audit${s ? `: ${formatBusinessDate(s.as_of)}` : ""}`}
        breadcrumbs={[{ label: "Client Reports", href: "/revenue-intelligence/reports" }, { label: `v${r.version}` }]}
        actions={<div className="flex flex-wrap items-center gap-2">
          <Badge tone={r.status === "approved" ? "teal" : r.status === "awaiting_review" ? "amber" : "slate"}>{REPORT_STATUS_LABELS[r.status] ?? r.status} · v{r.version}</Badge>
          {s && <a className="inline-flex items-center gap-1.5 rounded-xl border border-line px-3 py-2 text-sm font-semibold text-navy hover:bg-ice" href={`/api/revenue-intelligence/reports/${r.id}/pdf`}><Download className="size-4" aria-hidden />PDF</a>}
          {isAdmin && <ReportReviewActions id={r.id} status={r.status} hasDiscrepancies={false} />}
        </div>} />
      {!s ? <p className="text-sm text-[#b42318]">This report has no figures.</p> : (
        <div className="space-y-6">
          {r.status === "awaiting_review" && <div role="status" className="rounded-2xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">Draft for review. It contains totals only (no individual customers, other clients, internal notes or operating costs){s.includes_commission ? " and INCLUDES commission terms" : ""}. Nothing is sent to the client automatically.</div>}
          <Section title="Database health"><HealthScore score={s.health.score} components={s.health.components} /></Section>
          <KpiGrid>
            <Kpi label="Customer records" value={t.toLocaleString("en-GB")} note={`${(m.unique_identities ?? 0).toLocaleString("en-GB")} unique`} />
            <Kpi label="Eligible on a channel" value={(m.any_eligible ?? 0).toLocaleString("en-GB")} note={p(m.any_eligible)} />
            <Kpi label="Dormant" value={(m.dormant ?? 0).toLocaleString("en-GB")} note={`${(m.high_value_dormant ?? 0).toLocaleString("en-GB")} high-value`} />
            <Kpi label="Estimated opportunity" value={formatMoney(s.values.estimated_opportunity_pence, { whole: true })} note="An estimate, not revenue" />
          </KpiGrid>
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <Section title="Opportunities found"><BarList items={Object.entries(s.opportunities.by_type ?? {}).map(([k, v]) => ({ label: TYPE_LABELS[k as OpportunityType] ?? k, value: v }))} format={(v) => v.toLocaleString("en-GB")} /></Section>
            <Section title="Scenarios included">
              {s.scenarios.length === 0 ? <p className="text-sm text-muted">No scenarios were marked for the report.</p> : (
                <ul className="space-y-2 text-sm">{s.scenarios.map((x) => <li key={x.name} className="flex justify-between gap-2"><span>{x.name}</span><span className="tabular-nums font-semibold">{x.results?.ok ? formatMoney(x.results.net_revenue_pence, { whole: true }) : "—"}</span></li>)}</ul>
              )}
              <p className="mt-2 text-xs text-muted">Illustrative only.{s.includes_commission ? " Commission and fee figures are included." : " Commission and fee figures are left out."}</p>
            </Section>
          </div>
          <Section title="Limitations"><ul className="list-disc space-y-1 pl-5 text-sm">{s.limitations.map((l) => <li key={l}>{l}</li>)}</ul></Section>
          <Section title="Approval history"><Timeline items={r.events.map((e, i) => ({ id: i, title: humanise(e.kind), note: e.note, at: formatDateTime(e.occurredAt) }))} /></Section>
        </div>
      )}
    </>
  );
}
