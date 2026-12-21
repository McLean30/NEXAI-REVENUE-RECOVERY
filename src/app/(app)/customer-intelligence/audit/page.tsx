import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Users } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { EmptyState, PageHeader, Skeleton } from "@/components/ui/misc";
import { RiNotReady, RiRestricted, Section } from "@/components/revenue-intelligence/shared";
import { CiTabs, ClientPicker } from "@/components/customer-intelligence/shared";
import { ClientAuditView } from "@/components/customer-intelligence/audit-view";
import { AuditReportPanel, ProspectCreateForm, ScenarioCalculator } from "@/components/customer-intelligence/audit-client";
import { resolveClient } from "@/components/customer-intelligence/page-utils";
import { canEditClients, requireStaff } from "@/lib/auth/staff";
import { IS_DEMO_MODE } from "@/lib/config";
import { getDatabaseAudit, listAuditReports, listProspectAudits, listScenarios } from "@/lib/data/customer-intelligence";
import { formatBusinessDate } from "@/lib/revenue/dates";
import { formatMoney } from "@/lib/revenue/money";

export const metadata: Metadata = { title: "Database Opportunity Audit" };

export default function AuditPage({ searchParams }: PageProps<"/customer-intelligence/audit">) {
  return (
    <>
      <PageHeader eyebrow="Customer intelligence" title="Database Opportunity Audit"
        description="How complete, contactable and valuable a customer database is, what could be done with it, and what that could be worth under scenarios you set. Projections are illustrative and never recorded as revenue." />
      {IS_DEMO_MODE ? <RiRestricted title="Not available in demo mode" description="The audit works from real records." /> : (
        <Suspense fallback={<Skeleton className="h-[36rem] rounded-2xl" />}><Live searchParams={searchParams} /></Suspense>
      )}
    </>
  );
}

async function Live({ searchParams }: { searchParams: PageProps<"/customer-intelligence/audit">["searchParams"] }) {
  const staff = await requireStaff();
  const params = await searchParams;
  const { clients, client } = await resolveClient(params.client);
  const isAdmin = staff.role === "owner" || staff.role === "admin";
  if (!client) return <Card><EmptyState icon={<Users className="size-6" />} title="No clients yet" description="Add a client to audit its database." /></Card>;
  const [audit, scenarios, reports, prospectList] = await Promise.all([
    getDatabaseAudit(client.id), listScenarios({ clientId: client.id }), listAuditReports(client.id), isAdmin ? listProspectAudits() : Promise.resolve([] as const),
  ]);
  const prospects = prospectList === "not_ready" ? [] : prospectList;
  if (audit === "not_ready" || scenarios === "not_ready") return (<><CiTabs active="/customer-intelligence/audit" /><RiNotReady what="Customer Intelligence" /></>);
  const link = (path: string, extra: Record<string, string> = {}) => `${path}?${new URLSearchParams({ client: client.id, ...extra })}`;
  const m = audit.measures as Record<string, number | null>;
  const canEdit = canEditClients(staff.role);
  return (
    <div className="space-y-6">
      <CiTabs active="/customer-intelligence/audit" clientId={client.id} />
      <ClientPicker action="/customer-intelligence/audit" clients={clients} clientId={client.id} />
      <ClientAuditView audit={audit} link={link} />
      <Section title="Revenue potential calculator" description={`Three editable scenarios compared side by side. Save them to include in the audit report.${m.avg_job_value ? ` Average job value starts from this client's completed jobs (${formatMoney(m.avg_job_value, { whole: true })}).` : " No completed job values are recorded, so enter an average job value."}`}>
        <ScenarioCalculator owner={{ clientId: client.id }} saved={scenarios} canEdit={canEdit} showCommission={isAdmin}
          defaults={{ databaseSize: m.total ?? null, eligible: m.any_eligible ?? null, averageValuePence: m.avg_job_value ?? null, commissionBps: null }} />
      </Section>
      <Section title="Branded audit report" description="Preview, approve and share through Client Reports.">
        <AuditReportPanel clientId={client.id} isAdmin={isAdmin} canEdit={canEdit} />
        {reports.length > 0 && (
          <ul className="mt-4 divide-y divide-line">
            {reports.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                <Link className="font-semibold text-brand" href={`/revenue-intelligence/reports/${r.id}`}>Version {r.version} · {formatBusinessDate(r.generatedAt.slice(0, 10))}</Link>
                <span className="flex gap-2">{r.includesCommission && <Badge tone="amber" dot={false}>Includes commission</Badge>}<Badge tone={r.status === "approved" || r.status === "distributed" ? "teal" : "slate"}>{r.status.replace("_", " ")}</Badge></span>
              </li>
            ))}
          </ul>
        )}
      </Section>
      {isAdmin && (
        <Section title="Prospect audits" description="Owner and admin only. Analyse a prospective client's list (or their totals) without adding anything to client records. Deleted automatically on the expiry date.">
          {prospects.length > 0 && (
            <ul className="mb-4 divide-y divide-line rounded-2xl border border-line">
              {prospects.map((p) => (
                <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
                  <span className="min-w-0"><Link className="font-semibold text-brand" href={`/customer-intelligence/audit/prospects/${p.id}`}>{p.label}</Link><span className="block text-xs text-muted">{p.inputKind === "records" ? `${(p.rows ?? 0).toLocaleString("en-GB")} rows` : "Totals only"} · deletes {formatBusinessDate(p.expiresAt.slice(0, 10))}{p.retainContactDetails ? " · contact details kept for conversion" : ""}</span></span>
                  <Badge tone={p.status === "analysed" ? "teal" : p.status === "converted" ? "navy" : "slate"}>{p.status}</Badge>
                </li>
              ))}
            </ul>
          )}
          <ProspectCreateForm />
        </Section>
      )}
    </div>
  );
}
