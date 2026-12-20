import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Badge } from "@/components/ui/badge";
import { PageHeader, Skeleton } from "@/components/ui/misc";
import { RiNotReady, RiRestricted, RiTabs, Section } from "@/components/revenue-intelligence/shared";
import { GenerateReportForm, PrepareMonthlyButton, ReportSettingsRow } from "@/components/revenue-intelligence/reports-client";
import { canEditClients, requireStaff } from "@/lib/auth/staff";
import { IS_DEMO_MODE } from "@/lib/config";
import { isUuid, listClients } from "@/lib/data/supabase-clients";
import { listReportSettings, listReports } from "@/lib/data/revenue-intelligence";
import { addDays, formatPeriod, londonToday, monthBounds } from "@/lib/revenue/dates";
import { REPORT_KIND_LABELS, REPORT_STATUS_LABELS } from "@/lib/revenue/report-metrics";
import { formatDateTime } from "@/lib/format";

export const metadata: Metadata = { title: "Client Reports" };

export default function ReportsPage({ searchParams }: PageProps<"/revenue-intelligence/reports">) {
  return (
    <>
      <PageHeader eyebrow="Revenue intelligence" title="Client Reports"
        description="Branded performance reports built from recorded figures. Every report is reviewed and approved by a person; approved figures are fixed. Automatic scheduling and email delivery are switched off." />
      <RiTabs active="/revenue-intelligence/reports" />
      {IS_DEMO_MODE ? <RiRestricted title="Not available in demo mode" description="Reports are built from real records." /> : (
        <Suspense fallback={<Skeleton className="h-[32rem] rounded-2xl" />}><Live searchParams={searchParams} /></Suspense>
      )}
    </>
  );
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
const STATUS_TONE: Record<string, "amber" | "teal" | "blue" | "slate" | "rose"> = { draft: "slate", awaiting_review: "amber", approved: "teal", distributed: "blue", superseded: "slate", failed: "rose" };

async function Live({ searchParams }: { searchParams: PageProps<"/revenue-intelligence/reports">["searchParams"] }) {
  const staff = await requireStaff();
  const p = await searchParams;
  const clientParam = one(p.client);
  const clientId = clientParam && isUuid(clientParam) ? clientParam : null;
  const statusParam = one(p.status);
  const status = statusParam && REPORT_STATUS_LABELS[statusParam] ? statusParam : null;
  const [clients, reports, settings] = await Promise.all([listClients(), listReports(clientId, status), listReportSettings()]);
  if (reports === "not_ready") return <RiNotReady what="Client reports" />;
  const isAdmin = staff.role === "owner" || staff.role === "admin";
  const active = clients.filter((c) => c.status !== "archived").map((c) => ({ id: c.id, name: c.businessName }));
  const today = londonToday();
  const lastMonth = monthBounds(addDays(monthBounds(today).from, -1));
  const awaiting = reports.filter((r) => r.status === "awaiting_review").length;
  return (
    <div className="space-y-6">
      {awaiting > 0 && <div role="status" className="rounded-2xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{awaiting} report{awaiting === 1 ? " is" : "s are"} waiting for review.</div>}
      {canEditClients(staff.role) && active.length > 0 && (
        <Section title="Generate a report" description="Figures are calculated by the database for the period (UK business days) and compared with the previous period.">
          <GenerateReportForm clients={active} defaultFrom={lastMonth.from} defaultTo={lastMonth.to} isAdmin={isAdmin} />
        </Section>
      )}
      <form method="get" action="/revenue-intelligence/reports" className="flex flex-wrap items-end gap-3 rounded-2xl border border-line bg-surface p-4 shadow-card" aria-label="Filter reports">
        <label className="flex min-w-[12rem] flex-1 flex-col gap-1 text-xs font-semibold text-muted">Client
          <select name="client" defaultValue={clientId ?? ""} className="rounded-xl border border-line bg-surface px-3 py-2 text-sm text-ink"><option value="">All clients</option>{active.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        </label>
        <label className="flex min-w-[10rem] flex-1 flex-col gap-1 text-xs font-semibold text-muted">Status
          <select name="status" defaultValue={status ?? ""} className="rounded-xl border border-line bg-surface px-3 py-2 text-sm text-ink"><option value="">Any status</option>{Object.entries(REPORT_STATUS_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        </label>
        <button type="submit" className="rounded-xl bg-brand px-4 py-2 text-sm font-semibold text-white hover:bg-brand-600">Apply</button>
      </form>
      <Section title="Reports" description={`${reports.length} shown.`}>
        {reports.length === 0 ? <p className="text-sm text-muted">No reports yet.</p> : (
          <ul className="divide-y divide-line">
            {reports.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
                <span className="min-w-0">
                  <Link className="font-semibold text-brand hover:underline" href={`/revenue-intelligence/reports/${r.id}`}>{REPORT_KIND_LABELS[r.kind] ?? r.kind}</Link>{" "}
                  <span className="text-muted">· {r.clientName ?? "All clients"} · {formatPeriod(r.periodStart, r.periodEnd)} · v{r.version}</span>
                  <span className="block text-xs text-muted">Generated {formatDateTime(r.generatedAt)}{r.approvedAt ? ` · approved ${formatDateTime(r.approvedAt)}` : ""}{r.failureReason ? ` · ${r.failureReason}` : ""}</span>
                </span>
                <span className="flex items-center gap-2">
                  <Badge tone={STATUS_TONE[r.status] ?? "slate"}>{REPORT_STATUS_LABELS[r.status]}</Badge>
                  {r.status !== "failed" && <a className="rounded-xl border border-line px-3 py-1.5 text-sm font-semibold text-navy hover:bg-ice" href={`/api/revenue-intelligence/reports/${r.id}/pdf`}>PDF</a>}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>
      {isAdmin && (
        <Section title="Monthly reports" description="Choose which clients get a monthly report. Automatic scheduling is switched off: prepare last month's reports with the button, then review each one.">
          <div className="mb-4"><PrepareMonthlyButton month={lastMonth.from} label={formatPeriod(lastMonth.from, lastMonth.to)} /></div>
          <ul className="divide-y divide-line">
            {active.map((c) => {
              const s = settings.find((x) => x.clientId === c.id);
              return <ReportSettingsRow key={c.id} clientId={c.id} name={c.name} enabled={s?.monthlyEnabled ?? false} day={s?.generateDay ?? 3} />;
            })}
          </ul>
        </Section>
      )}
    </div>
  );
}
