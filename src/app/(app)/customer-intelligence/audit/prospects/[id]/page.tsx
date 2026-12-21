import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { ArrowLeft, SearchX } from "lucide-react";
import { ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Breadcrumbs, EmptyState, PageHeader, Skeleton } from "@/components/ui/misc";
import { DefinitionList, RiNotReady, RiRestricted, Section, Timeline } from "@/components/revenue-intelligence/shared";
import { ProspectSummaryView } from "@/components/customer-intelligence/audit-view";
import { AggregateForm, ProspectAdminActions, ProspectUpload, ScenarioCalculator } from "@/components/customer-intelligence/audit-client";
import { one, resolveClient } from "@/components/customer-intelligence/page-utils";
import { requireStaff } from "@/lib/auth/staff";
import { IS_DEMO_MODE } from "@/lib/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getProspectAudit, listScenarios } from "@/lib/data/customer-intelligence";
import { formatBusinessDate, londonToday } from "@/lib/revenue/dates";
import { formatMoney } from "@/lib/revenue/money";

export const metadata: Metadata = { title: "Prospect audit" };

export default function ProspectAuditPage({ params, searchParams }: PageProps<"/customer-intelligence/audit/prospects/[id]">) {
  if (IS_DEMO_MODE) return <RiRestricted title="Not available in demo mode" description="Prospect audits need the database." />;
  return <Suspense fallback={<Skeleton className="h-[32rem] rounded-2xl" />}><Live params={params} searchParams={searchParams} /></Suspense>;
}

const dt = (iso: string) => new Date(iso).toLocaleString("en-GB", { timeZone: "Europe/London", dateStyle: "medium", timeStyle: "short" });

async function Live({ params, searchParams }: { params: PageProps<"/customer-intelligence/audit/prospects/[id]">["params"]; searchParams: PageProps<"/customer-intelligence/audit/prospects/[id]">["searchParams"] }) {
  const staff = await requireStaff();
  if (staff.role !== "owner" && staff.role !== "admin") return <RiRestricted title="Owners and admins only" description="Prospect audits are restricted to owners and admins." />;
  const { id } = await params;
  const sp = await searchParams;
  const found = await getProspectAudit(id);
  if (found === "not_ready") return <RiNotReady what="Customer Intelligence" />;
  if (!found) return <Card><EmptyState headingLevel="h1" icon={<SearchX className="size-6" />} title="Prospect audit not found" description="It may have expired and been deleted." action={<ButtonLink href="/customer-intelligence/audit" variant="secondary" icon={<ArrowLeft className="size-4" aria-hidden />}>Back</ButtonLink>} /></Card>;
  const { audit: a, log } = found;
  const present = one(sp.present) === "1";
  // Viewing and presenting are recorded (no content).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const supabase: any = await createSupabaseServerClient();
  await supabase.rpc("nrr_prospect_audit_log_event", { p_audit_id: a.id, p_action: present ? "presented" : "viewed" });
  const scenarios = await listScenarios({ prospectAuditId: a.id });
  const m = a.summary?.measures ?? {};

  if (present && a.summary) {
    return (
      <div className="mx-auto max-w-6xl space-y-8 py-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div><p className="text-sm font-semibold uppercase tracking-wide text-brand">Database Opportunity Audit</p><h1 className="text-3xl font-bold text-navy">{a.label}</h1><p className="text-muted">Prepared {formatBusinessDate(londonToday())} by Nexai Revenue Recovery</p></div>
          <Link href={`/customer-intelligence/audit/prospects/${a.id}`} className="text-sm font-semibold text-brand">Leave presentation mode</Link>
        </div>
        <ProspectSummaryView summary={a.summary} large />
        {scenarios !== "not_ready" && scenarios.length > 0 && (
          <Section title="What it could be worth (illustrative)">
            <div className="grid gap-4 md:grid-cols-3">
              {scenarios.map((s) => s.results.ok && (
                <div key={s.id} className="rounded-2xl bg-ice/60 p-5"><p className="text-sm font-semibold text-navy">{s.name}</p><p className="mt-1 text-3xl font-bold tabular-nums text-navy">{formatMoney(s.results.net_revenue_pence, { whole: true })}</p>
                  <p className="text-sm text-muted">{s.results.paying_jobs} paying jobs from {s.results.eligible_audience.toLocaleString("en-GB")} people</p></div>
              ))}
            </div>
            <p className="mt-3 text-xs text-muted">Illustrative scenarios built from the assumptions shown, not a forecast or guarantee.</p>
          </Section>
        )}
        <p className="text-xs text-muted">No individual customer details are shown. Figures describe the list as supplied.</p>
      </div>
    );
  }

  const { clients } = await resolveClient(undefined);
  return (
    <>
      <Breadcrumbs items={[{ label: "Database Audit", href: "/customer-intelligence/audit" }, { label: a.label }]} />
      <PageHeader eyebrow="Prospect audit" title={a.label} description={`Deleted automatically on ${formatBusinessDate(a.expiresAt.slice(0, 10))}. Kept apart from client customers, campaigns, Atlas and Make.`} />
      <div className="space-y-6">
        <Section title="Details" action={<ProspectAdminActions auditId={a.id} canConvert={a.retainContactDetails && a.status !== "converted"} clients={clients} />}>
          <DefinitionList items={[
            { term: "Input", value: a.inputKind === "records" ? `${(a.rows ?? 0).toLocaleString("en-GB")} customer rows` : "Totals only" },
            { term: "Processing authority", value: a.authorityStatement },
            { term: "Contact details", value: a.retainContactDetails ? "Kept for a possible conversion" : "Not kept (derived facts only)" },
            { term: "Status", value: a.status },
          ]} />
        </Section>
        <Section title={a.inputKind === "records" ? "Add the customer list" : "Enter the totals"}>
          {a.inputKind === "records" ? (a.status === "converted" ? <p className="text-sm text-muted">Converted; no more rows can be added.</p> : <ProspectUpload auditId={a.id} today={londonToday()} />) : <AggregateForm auditId={a.id} initial={a.aggregateInputs} />}
        </Section>
        {a.summary ? (
          <>
            <Section title="Analysis" description={`Generated ${dt(a.summary.generated_at)}.`}><ProspectSummaryView summary={a.summary} /></Section>
            {scenarios !== "not_ready" && (
              <Section title="Revenue potential calculator">
                <ScenarioCalculator owner={{ prospectAuditId: a.id }} saved={scenarios} canEdit showCommission
                  defaults={{ databaseSize: m.total ?? null, eligible: m.with_neither === null || m.with_neither === undefined ? null : Number(m.total) - Number(m.with_neither), averageValuePence: m.average_value_pence ?? null, commissionBps: null }} />
              </Section>
            )}
          </>
        ) : <Section title="Analysis"><p className="text-sm text-muted">Add the data to see the analysis.</p></Section>}
        <Section title="Activity log" description="Recorded without any of the data.">
          <Timeline items={log.map((l, i) => ({ id: i, title: l.action.replace(/_/g, " "), note: l.details?.rows !== undefined ? `${l.details.rows} rows` : null, at: dt(l.occurredAt) }))} />
        </Section>
      </div>
    </>
  );
}
