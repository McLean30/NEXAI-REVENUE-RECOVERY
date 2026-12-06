import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import {
  BadgeCheck, CalendarClock, ChevronRight, ClipboardCheck, ClipboardList, Filter, History, ShieldOff, Upload, UserPlus, Users,
} from "lucide-react";
import { ButtonLink } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { EmptyState, PageHeader, Skeleton } from "@/components/ui/misc";
import { StatCard } from "@/components/dashboard/stat-card";
import { ClientPicker } from "@/components/contacts/client-picker";
import { ContactFilters } from "@/components/contacts/contact-filters";
import { EligibilityBadge } from "@/components/contacts/eligibility-badge";
import { ImportStatusBadge } from "@/components/contacts/import-status-badge";
import { Pagination } from "@/components/contacts/pagination";
import { DemoCustomerDatabase } from "@/components/contacts/demo/demo-customer-database";
import { LiveAnalysisPanel, type ShownAnalysis } from "@/components/contacts/live-analysis-panel";
import { SegmentCampaignPlanner } from "@/components/segments/segment-campaign-planner";
import { getSegmentWorkspace } from "@/lib/data/segments";
import { IS_LIVE_MODE } from "@/lib/config";
import { getLatestAnalysis } from "@/lib/data/workflow";
import { segmentFactsFromPayload } from "@/lib/campaigns/analysis-view";
import { asAnalysis } from "@/lib/integrations/nrr01-response";
import { canEditClients, requireStaff } from "@/lib/auth/staff";
import { getContactStats, listClientOptions, listContacts, listImports, getAnalysisPayload, PAGE_SIZE } from "@/lib/data/contacts";
import { EFFECTIVE_ELIGIBILITY } from "@/lib/contacts/eligibility";
import { ACTIVITY_OPTIONS, type SegmentFilters } from "@/lib/contacts/segments";
import { formatDate, formatDateTime, formatNumber } from "@/lib/format";

export const metadata: Metadata = { title: "Customer Databases" };

type SP = PageProps<"/customer-databases">["searchParams"];
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

export default function CustomerDatabasesPage({ searchParams }: { searchParams: SP }) {
  if (!IS_LIVE_MODE) {
    return (
      <>
        <PageHeader
          title="Customer Databases"
          description="A fictional, read-only customer database for demonstration. No real customer data, and nothing here sends emails."
        />
        <Suspense fallback={<PageSkeleton />}>
          <DemoDatabase searchParams={searchParams} />
        </Suspense>
      </>
    );
  }
  return (
    <>
      <PageHeader
        title="Customer Databases"
        description="Each client's past customers, their marketing eligibility evidence and suppressions. Nothing here sends emails."
      />
      <Suspense fallback={<PageSkeleton />}>
        <CustomerDatabases searchParams={searchParams} />
      </Suspense>
    </>
  );
}

async function DemoDatabase({ searchParams }: { searchParams: SP }) {
  return <DemoCustomerDatabase params={await searchParams} />;
}

async function CustomerDatabases({ searchParams }: { searchParams: SP }) {
  const staff = await requireStaff();
  const canEdit = canEditClients(staff.role);
  const params = await searchParams;
  const clients = await listClientOptions();
  if (clients.length === 0) {
    return (
      <Card>
        <EmptyState
          icon={<Users className="size-6" />}
          title="No clients yet"
          description="Add a client business first. Its customer database will live in that client's own separate space."
          action={canEdit ? <ButtonLink href="/clients/new" icon={<UserPlus className="size-4" aria-hidden />}>Add client</ButtonLink> : undefined}
        />
      </Card>
    );
  }
  const requested = one(params.client);
  const client = clients.find((c) => c.id === requested) ?? clients.find((c) => !c.archived) ?? clients[0];
  const q = one(params.q).slice(0, 100);
  const eligibilityParam = one(params.eligibility);
  const activity = one(params.activity);
  const page = Math.max(1, Math.min(1000, Number.parseInt(one(params.page) || "1", 10) || 1));

  const filters: SegmentFilters = {};
  if (eligibilityParam === "marketing_eligible") {
    filters.eligibility = ["verified_eligible"];
    filters.followups = "active";
  } else if ((EFFECTIVE_ELIGIBILITY as readonly string[]).includes(eligibilityParam)) {
    filters.eligibility = [eligibilityParam as (typeof EFFECTIVE_ELIGIBILITY)[number]];
  }
  if (activity in ACTIVITY_OPTIONS && activity !== "any") filters.activity = activity as SegmentFilters["activity"];

  const [stats, list, imports, saved, segWorkspace] = await Promise.all([
    getContactStats(client.id),
    listContacts(client.id, { filters, search: q, page }),
    listImports(client.id, 10),
    getLatestAnalysis(client.id),
    getSegmentWorkspace(client.id),
  ]);
  const preselected = one(params.segments).split(",").filter(Boolean).slice(0, 10);
  const savedResult = saved ? asAnalysis(saved.result) : null;
  // Older analyses didn't store their segment figures: show today's aggregate figures instead, labelled as current.
  const current = saved && savedResult && !saved.segments ? await getAnalysisPayload(client.id) : null;
  const latest: ShownAnalysis | null = saved && savedResult
    ? {
        id: saved.id, analysis: savedResult, targetCustomer: saved.targetCustomer, campaignGoal: saved.campaignGoal, approvedOffer: saved.approvedOffer,
        meta: { completed_at: saved.createdAt, duration_ms: saved.durationMs, segments_sent: saved.segmentsSent, contacts_summarised: saved.contactsSummarised },
        segments: saved.segments ?? segmentFactsFromPayload(current?.customer_segments ?? []),
        segmentsAsOf: saved.segments ? "analysis" : "current",
        purchaseDateKnown: saved.purchaseDateKnown ?? current?.database_summary.purchase_date_known_contacts ?? null,
      }
    : null;
  const query = (p: number) => {
    const s = new URLSearchParams({ client: client.id });
    if (q) s.set("q", q);
    if (eligibilityParam) s.set("eligibility", eligibilityParam);
    if (activity) s.set("activity", activity);
    if (p > 1) s.set("page", String(p));
    return `/customer-databases?${s.toString()}`;
  };
  const filtered = Boolean(q || eligibilityParam || activity);

  return (
    <div className="space-y-6 lg:space-y-8">
      <Card className="p-4 sm:p-5">
        <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <ClientPicker clients={clients} value={client.id} basePath="/customer-databases" />
          <div className="grid grid-cols-2 gap-2 sm:flex">
            <ButtonLink href={`/customer-databases/segments?client=${client.id}`} variant="secondary" icon={<Filter className="size-4" aria-hidden />}>
              Segments
            </ButtonLink>
            <ButtonLink href={`/customer-databases/review?client=${client.id}`} variant="secondary" icon={<ClipboardCheck className="size-4" aria-hidden />}>
              Marketing eligibility
            </ButtonLink>
            {canEdit && !client.archived && (
              <ButtonLink href={`/customer-databases/import?client=${client.id}`} icon={<Upload className="size-4" aria-hidden />}>
                Upload database
              </ButtonLink>
            )}
          </div>
        </div>
        {client.archived && <p className="mt-3 text-sm text-muted">This client is archived, so new imports are disabled. Existing records remain available.</p>}
      </Card>

      <section aria-labelledby="db-stats" className="space-y-3">
        <h2 id="db-stats" className="sr-only">Customer database figures</h2>
        <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3 2xl:grid-cols-6">
          <StatCard label="Total contacts" value={formatNumber(stats?.total ?? 0)} icon={Users} accent="navy" />
          <StatCard label="Awaiting review" value={formatNumber(stats?.awaiting_review ?? 0)} icon={ClipboardList} accent="amber" footnote="Eligibility not yet verified" />
          <StatCard label="Eligible for marketing" value={formatNumber(stats?.marketing_eligible ?? 0)} icon={BadgeCheck} accent="teal" footnote="Verified, not suppressed" />
          <StatCard label="Suppressed" value={formatNumber(stats?.suppressed_contacts ?? 0)} icon={ShieldOff} accent="violet" footnote={`${formatNumber(stats?.suppressions_total ?? 0)} active suppression entries`} />
          <StatCard label="Segments" value={formatNumber(stats?.segments ?? 0)} icon={Filter} accent="blue" />
          <StatCard label="Last import" value={stats?.last_import_at ? formatDate(stats.last_import_at) : "—"} icon={CalendarClock} accent="blue" />
        </div>
        <p className="text-xs text-muted">
          Figures are calculated from the records stored for this client. “Eligible for marketing” means verified evidence and no suppression;
          a separate provider-policy check is required before any sending. Nothing here sends email.
        </p>
      </section>

      <LiveAnalysisPanel
        key={client.id}
        clientId={client.id}
        clientName={client.businessName}
        totalContacts={stats?.total ?? 0}
        verifiedEligible={stats?.marketing_eligible ?? 0}
        latest={latest}
        savedUnreadable={Boolean(saved && !savedResult)}
        canEdit={canEdit && !client.archived}
      />

      {segWorkspace.ready && segWorkspace.result && (
        <SegmentCampaignPlanner
          key={`planner-${client.id}-${latest?.id ?? "none"}`}
          clientId={client.id}
          analysis={latest ? { id: latest.id, recommendedSegment: latest.analysis.recommended_segment, reasoning: latest.analysis.reasoning, strategy: latest.analysis.campaign_strategy, campaignGoal: latest.campaignGoal } : null}
          segments={segWorkspace.saved}
          labels={segWorkspace.result.labels}
          limitations={segWorkspace.result.limitations}
          preselected={preselected}
          canEdit={canEdit && !client.archived}
        />
      )}

      <Card>
        <CardHeader title="Contacts" description={`${client.businessName} · ${formatNumber(list.total)} ${filtered ? "matching" : "in total"}`} icon={<Users className="size-[18px]" />} />
        <div className="border-b border-line p-4 sm:p-5">
          <ContactFilters />
        </div>
        {list.rows.length === 0 ? (
          <EmptyState
            className="py-10"
            icon={<Users className="size-6" />}
            title={filtered ? "No contacts match" : "No contacts yet"}
            description={filtered ? "Try a different search or clear the filters." : "Upload this client's customer list (CSV or Excel) to start."}
            action={!filtered && canEdit && !client.archived ? <ButtonLink href={`/customer-databases/import?client=${client.id}`} icon={<Upload className="size-4" aria-hidden />}>Upload database</ButtonLink> : undefined}
          />
        ) : (
          <>
            <ul className="divide-y divide-line lg:hidden">
              {list.rows.map((c) => (
                <li key={c.id}>
                  <Link href={`/customer-databases/contacts/${c.id}`} className="flex items-start justify-between gap-3 px-4 py-3.5 transition-colors hover:bg-canvas/70 sm:px-5">
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-navy">{[c.first_name, c.last_name].filter(Boolean).join(" ") || c.email || c.phone || "Name not recorded"}</p>
                      <p className="truncate text-sm text-muted">{c.email ?? (c.phone ? `${c.phone} · no email` : "No email")}</p>
                      <p className="mt-1 text-xs text-muted">
                        {c.previous_service ?? "No service recorded"} · Last purchase {c.last_purchase_date ? formatDate(c.last_purchase_date) : "unknown"}
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1.5">
                      <EligibilityBadge value={c.effective_eligibility} />
                      <ChevronRight className="size-4 text-muted" aria-hidden />
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
            <div className="hidden lg:block">
              <table className="w-full text-left text-sm">
                <caption className="sr-only">Contacts for {client.businessName}</caption>
                <thead>
                  <tr className="border-b border-line bg-canvas/60 text-xs tracking-wide text-muted uppercase">
                    <th scope="col" className="py-3 pr-3 pl-5 font-semibold">Customer</th>
                    <th scope="col" className="px-3 py-3 font-semibold">Previous service</th>
                    <th scope="col" className="px-3 py-3 font-semibold">Last purchase</th>
                    <th scope="col" className="px-3 py-3 font-semibold">Eligibility</th>
                    <th scope="col" className="py-3 pr-5 pl-3 font-semibold">Last marketing contact</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {list.rows.map((c) => (
                    <tr key={c.id} className="transition-colors hover:bg-canvas/70">
                      <td className="max-w-80 py-3 pr-3 pl-5">
                        <Link href={`/customer-databases/contacts/${c.id}`} className="block truncate font-semibold text-navy hover:text-brand">
                          {[c.first_name, c.last_name].filter(Boolean).join(" ") || "Name not recorded"}
                        </Link>
                        <span className="block truncate text-xs text-muted">{c.email ?? (c.phone ? `${c.phone} · no email` : "No email")}{c.customer_reference ? ` · ${c.customer_reference}` : ""}</span>
                      </td>
                      <td className="max-w-56 truncate px-3 py-3 text-ink">{c.previous_service ?? <span className="text-muted">—</span>}</td>
                      <td className="px-3 py-3 whitespace-nowrap text-ink">{c.last_purchase_date ? formatDate(c.last_purchase_date) : <span className="text-muted">Unknown</span>}</td>
                      <td className="px-3 py-3"><EligibilityBadge value={c.effective_eligibility} /></td>
                      <td className="py-3 pr-5 pl-3 whitespace-nowrap text-muted">
                        {c.last_marketing_contact_at ? formatDate(c.last_marketing_contact_at) : "None recorded"}
                        {c.followups_stopped && <span className="ml-2 rounded bg-[#fdeeee] px-1.5 py-0.5 text-xs font-semibold text-[#a3261d]">Follow-ups stopped</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination page={page} pageSize={PAGE_SIZE} total={list.total} hrefFor={query} />
          </>
        )}
      </Card>

      <Card>
        <CardHeader title="Import history" description="Every import for this client" icon={<History className="size-[18px]" />} />
        {imports.length === 0 ? (
          <p className="px-5 py-6 text-sm text-muted sm:px-6">No imports yet.</p>
        ) : (
          <ul className="divide-y divide-line">
            {imports.map((imp) => (
              <li key={imp.id}>
                <Link href={`/customer-databases/imports/${imp.id}`} className="flex flex-col gap-2 px-5 py-3.5 transition-colors hover:bg-canvas/70 sm:flex-row sm:items-center sm:justify-between sm:px-6">
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-navy">{imp.file_name}</p>
                    <p className="text-xs text-muted">{formatDateTime(imp.created_at)} · {formatNumber(imp.total_rows)} rows</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
                    <span><strong className="text-navy">{formatNumber(imp.created_count)}</strong> added</span>
                    <span><strong className="text-navy">{formatNumber(imp.existing_skipped_count + imp.updated_count)}</strong> existing</span>
                    <span><strong className="text-navy">{formatNumber(imp.rejected_rows)}</strong> rejected</span>
                    <ImportStatusBadge status={imp.status} createdAt={imp.created_at} />
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

function PageSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading customer database">
      <Skeleton className="h-20 rounded-2xl" />
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-3 2xl:grid-cols-6">
        {Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-32 rounded-2xl" />)}
      </div>
      <Skeleton className="h-96 rounded-2xl" />
    </div>
  );
}
