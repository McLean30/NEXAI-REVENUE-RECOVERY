import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Bot, CircleAlert, Sparkles } from "lucide-react";
import { Card, CardBody } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { PageHeader, Skeleton } from "@/components/ui/misc";
import { BarList, ColumnChart, Kpi, KpiGrid, RiNotReady, RiRestricted, RiTabs, Section } from "@/components/revenue-intelligence/shared";
import { FilterBar } from "@/components/revenue-intelligence/filters";
import { requireStaff } from "@/lib/auth/staff";
import { IS_DEMO_MODE } from "@/lib/config";
import { listClients } from "@/lib/data/supabase-clients";
import { getOverview, getServiceCategories } from "@/lib/data/revenue-intelligence";
import { formatMoney } from "@/lib/revenue/money";
import { formatPeriod, londonToday, previousPeriod, resolvePeriod } from "@/lib/revenue/dates";
import { compare, SOURCE_LABELS } from "@/lib/revenue/report-metrics";
import { isUuid } from "@/lib/data/supabase-clients";

export const metadata: Metadata = { title: "Revenue Overview" };

export default function RevenueOverviewPage({ searchParams }: PageProps<"/revenue-intelligence">) {
  return (
    <>
      <PageHeader
        eyebrow="Revenue intelligence"
        title="Revenue Overview"
        description="Opportunities, capacity, jobs, confirmed revenue and commission in one place. Every figure is calculated by the database from recorded facts; outstanding quotations are never counted as revenue."
      />
      <RiTabs active="/revenue-intelligence" />
      {IS_DEMO_MODE ? (
        <RiRestricted title="Not available in demo mode" description="Revenue Intelligence works from real records. Connect the app to its database to use it." />
      ) : (
        <Suspense fallback={<Skeleton className="h-[36rem] rounded-2xl" />}>
          <Live searchParams={searchParams} />
        </Suspense>
      )}
    </>
  );
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
const CHANNEL_LABELS: Record<string, string> = { email: "Email", sms: "Text message", both: "Email and text", phone: "Phone", other: "Other", unknown: "Not recorded" };

async function Live({ searchParams }: { searchParams: PageProps<"/revenue-intelligence">["searchParams"] }) {
  const staff = await requireStaff();
  const params = await searchParams;
  const today = londonToday();
  const period = resolvePeriod(params, today);
  const clientParam = one(params.client);
  const clientId = clientParam && isUuid(clientParam) ? clientParam : null;
  const channel = one(params.channel);
  const service = one(params.service);
  const [clients, services, overview] = await Promise.all([
    listClients(),
    getServiceCategories(),
    getOverview({ clientId, from: period.from, to: period.to, channel: channel && CHANNEL_LABELS[channel] ? channel : null, service: service || null, campaignId: null }),
  ]);
  if (overview === "not_ready") return <RiNotReady what="Revenue Intelligence" />;
  const o = overview;
  const prev = previousPeriod(period.from, period.to);
  const q = (path: string, extra: Record<string, string> = {}) => {
    const sp = new URLSearchParams({ ...(clientId ? { client: clientId } : {}), ...extra });
    const s = sp.toString();
    return s ? `${path}?${s}` : path;
  };
  const isAdmin = staff.role === "owner" || staff.role === "admin";

  const priorities: { title: string; detail: string; href: string; tone: "amber" | "rose" | "blue" }[] = [];
  if (o.awaiting_price_review > 0) priorities.push({ title: `${o.awaiting_price_review} quotations need a price check`, detail: "Expired or changed prices must be reviewed before any customer is contacted.", href: q("/revenue-intelligence/quotations", { stage: "price_review_required" }), tone: "amber" });
  if (o.jobs_awaiting_payment > 0) priorities.push({ title: `${o.jobs_awaiting_payment} completed jobs awaiting payment`, detail: "Confirm payment with the client so revenue can be verified.", href: q("/revenue-intelligence/jobs", { stage: "completed" }), tone: "amber" });
  if (o.outcomes_overdue > 0) priorities.push({ title: `${o.outcomes_overdue} handed-over leads need a client update`, detail: "Ask the client what happened with each lead.", href: q("/revenue-intelligence/jobs", { tab: "outcomes" }), tone: "blue" });
  if (o.discrepancies > 0) priorities.push({ title: `${o.discrepancies} attribution or payment discrepancies`, detail: "Resolve these before approving reports or statements.", href: q("/revenue-intelligence/jobs", { tab: "attribution" }), tone: "rose" });
  if (o.qualified_leads_awaiting > 0) priorities.push({ title: `${o.qualified_leads_awaiting} qualified leads awaiting handover`, detail: "Pass them to the client's team promptly.", href: "/replies-leads", tone: "blue" });
  if (o.eligible_opportunities > 0) priorities.push({ title: `${o.eligible_opportunities} quotations ready for a recovery campaign`, detail: "Eligible after safety and consent checks.", href: q("/revenue-intelligence/quotations", { stage: "eligible" }), tone: "blue" });

  return (
    <div className="space-y-6">
      <FilterBar
        action="/revenue-intelligence"
        values={{ clientId, preset: period.preset, from: period.from, to: period.to, channel, service }}
        clients={clients.filter((c) => c.status !== "archived").map((c) => ({ id: c.id, name: c.businessName }))}
        services={services}
        showChannel
      />
      <p className="text-sm text-muted">
        Showing <strong className="text-navy">{formatPeriod(period.from, period.to)}</strong>, compared with {formatPeriod(prev.from, prev.to)}.
        {(channel || service) && " Channel and service filters apply to jobs and revenue."}
      </p>

      <section aria-labelledby="ri-revenue">
        <h2 id="ri-revenue" className="mb-3 text-sm font-semibold uppercase tracking-wide text-muted">Revenue</h2>
        <KpiGrid>
          <Kpi label="Confirmed recovered revenue" value={formatMoney(o.recovered_revenue_pence, { whole: true })} trend={compare(o.recovered_revenue_pence, o.previous_recovered_revenue_pence, "money")} note="Verified, attributed payments only" href={q("/revenue-intelligence/jobs", { stage: "paid" })} tone="good" />
          <Kpi label="Commission earned" value={o.commission_earned_pence === null ? "Owners and admins" : formatMoney(o.commission_earned_pence, { whole: true })} tone={o.commission_earned_pence === null ? "muted" : "default"} href={isAdmin ? q("/revenue-intelligence/commission") : undefined} note={o.commission_earned_pence === null ? "Commission is visible to owners and admins" : "Net of refunds and corrections"} />
          <Kpi label="Commission outstanding" value={o.commission_outstanding_pence === null ? "Owners and admins" : formatMoney(o.commission_outstanding_pence, { whole: true })} tone={o.commission_outstanding_pence === null ? "muted" : (o.commission_outstanding_pence > 0 ? "warn" : "default")} href={isAdmin ? "/revenue-intelligence/commission" : undefined} note="Balance at the end of the period" />
          <Kpi label="Running charges" value={o.running_charges_pence === null ? "Owners and admins" : formatMoney(o.running_charges_pence, { whole: true })} tone={o.running_charges_pence === null ? "muted" : "default"} href={isAdmin ? "/revenue-intelligence/commission" : undefined} note="Monthly and setup charges in the period" />
        </KpiGrid>
      </section>

      <section aria-labelledby="ri-pipeline">
        <h2 id="ri-pipeline" className="mb-3 text-sm font-semibold uppercase tracking-wide text-muted">Opportunities and capacity (as of today)</h2>
        <KpiGrid>
          <Kpi label="Outstanding quotation value" value={formatMoney(o.outstanding_quotation_value_pence, { whole: true, unknown: "No values recorded" })} note={`${o.outstanding_quotations} outstanding quotations — not revenue`} href={q("/revenue-intelligence/quotations")} />
          <Kpi label="Eligible opportunities" value={String(o.eligible_opportunities)} note="Passed safety, consent and contact checks" href={q("/revenue-intelligence/quotations", { stage: "eligible" })} />
          <Kpi label="Awaiting price review" value={String(o.awaiting_price_review)} tone={o.awaiting_price_review > 0 ? "warn" : "default"} href={q("/revenue-intelligence/quotations", { stage: "price_review_required" })} />
          <Kpi label="Available appointments" value={String(o.available_capacity)} note="Open places from today onwards" href={q("/revenue-intelligence/diary")} />
          <Kpi label="Qualified leads awaiting action" value={String(o.qualified_leads_awaiting)} href="/replies-leads" />
          <Kpi label="Jobs awaiting confirmation" value={String(o.jobs_awaiting_confirmation)} href={q("/revenue-intelligence/jobs")} />
          <Kpi label="Jobs completed in period" value={String(o.jobs_completed)} href={q("/revenue-intelligence/jobs", { stage: "completed" })} />
          <Kpi label="Jobs awaiting payment" value={String(o.jobs_awaiting_payment)} tone={o.jobs_awaiting_payment > 0 ? "warn" : "default"} href={q("/revenue-intelligence/jobs", { stage: "completed" })} />
        </KpiGrid>
      </section>

      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-3">
        <Section title="Confirmed revenue by month" description="The 12 months to the end of the selected period." className="xl:col-span-2">
          <ColumnChart
            label="Confirmed recovered revenue by month"
            series={o.trend.map((t) => ({ label: new Date(`${t.month.slice(0, 10)}T12:00:00Z`).toLocaleString("en-GB", { month: "short", timeZone: "UTC" }), value: t.pence }))}
            format={(v) => formatMoney(v, { whole: true })}
          />
        </Section>
        <Section title="Priority actions" description="From the figures on this page.">
          {priorities.length === 0 ? (
            <p className="text-sm text-muted">Nothing needs attention right now.</p>
          ) : (
            <ul className="space-y-3">
              {priorities.slice(0, 6).map((p) => (
                <li key={p.title}>
                  <Link href={p.href} className="block rounded-xl border border-line p-3 hover:border-brand/40 hover:bg-brand-50">
                    <span className="flex items-start gap-2 text-sm font-semibold text-navy"><CircleAlert className={`mt-0.5 size-4 shrink-0 ${p.tone === "rose" ? "text-[#b42318]" : p.tone === "amber" ? "text-[#b45309]" : "text-brand"}`} aria-hidden />{p.title}</span>
                    <span className="mt-0.5 block text-xs text-muted">{p.detail}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-3">
        <Section title="Revenue by source">
          <BarList items={Object.entries(o.by_source).map(([k, v]) => ({ label: SOURCE_LABELS[k] ?? k, value: v }))} format={(v) => formatMoney(v, { whole: true })} />
        </Section>
        <Section title="Revenue by channel">
          <BarList items={Object.entries(o.by_channel).map(([k, v]) => ({ label: CHANNEL_LABELS[k] ?? k, value: v }))} format={(v) => formatMoney(v, { whole: true })} />
        </Section>
        <Section title="Revenue by service">
          <BarList items={Object.entries(o.by_service).map(([k, v]) => ({ label: k, value: v }))} format={(v) => formatMoney(v, { whole: true })} />
        </Section>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card>
          <CardBody className="flex flex-wrap items-start gap-4">
            <span className="grid size-10 place-items-center rounded-xl bg-ice text-brand" aria-hidden><Bot className="size-5" /></span>
            <div className="min-w-0 flex-[1_1_16rem]">
              <h2 className="text-[15px] font-semibold text-navy">Ask Atlas</h2>
              <p className="mt-0.5 text-sm text-muted">Atlas reads these same figures and suggests what to do next. It is advisory: it can&apos;t send messages, approve anything, confirm bookings or change financial records.</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Link className="rounded-full border border-line px-3 py-1.5 text-sm font-semibold text-navy hover:bg-ice" href="/atlas?ask=top_actions">Top 5 actions</Link>
                <Link className="rounded-full border border-line px-3 py-1.5 text-sm font-semibold text-navy hover:bg-ice" href="/atlas?ask=explain_month">Explain this month</Link>
                <Link className="rounded-full border border-line px-3 py-1.5 text-sm font-semibold text-navy hover:bg-ice" href="/atlas?ask=highest_value_quotes">Highest-value quotations</Link>
              </div>
            </div>
          </CardBody>
        </Card>
        <Card>
          <CardBody className="flex flex-wrap items-start gap-4">
            <span className="grid size-10 place-items-center rounded-xl bg-ice text-brand" aria-hidden><Sparkles className="size-5" /></span>
            <div className="min-w-0 flex-[1_1_16rem]">
              <h2 className="text-[15px] font-semibold text-navy">Planned</h2>
              <p className="mt-0.5 text-sm text-muted">Prepared for later builds and not active yet:</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {["Opportunity audit", "Predictive reactivation", "Cross-selling", "Opportunity scanner", "AI conversations"].map((f) => <Badge key={f} tone="slate">{f}</Badge>)}
              </div>
            </div>
          </CardBody>
        </Card>
      </div>
    </div>
  );
}
