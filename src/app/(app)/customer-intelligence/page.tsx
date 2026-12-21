import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Bot, CircleAlert, Users } from "lucide-react";
import { Card, CardBody } from "@/components/ui/card";
import { EmptyState, PageHeader, Skeleton } from "@/components/ui/misc";
import { BarList, ColumnChart, Kpi, KpiGrid, RiNotReady, RiRestricted, Section } from "@/components/revenue-intelligence/shared";
import { CiTabs, ClientPicker, PriorityPill, TypeBadge, num } from "@/components/customer-intelligence/shared";
import { ScanPanel } from "@/components/customer-intelligence/scan-panel";
import { resolveClient } from "@/components/customer-intelligence/page-utils";
import { requireStaff, canEditClients } from "@/lib/auth/staff";
import { IS_DEMO_MODE } from "@/lib/config";
import { getCiOverview } from "@/lib/data/customer-intelligence";
import { CATEGORY_LABELS, TYPE_LABELS, type OpportunityType } from "@/lib/customer-intelligence/labels";
import { formatMoney } from "@/lib/revenue/money";
import { formatBusinessDate } from "@/lib/revenue/dates";

export const metadata: Metadata = { title: "Customer Intelligence" };

export default function CustomerIntelligencePage({ searchParams }: PageProps<"/customer-intelligence">) {
  return (
    <>
      <PageHeader
        eyebrow="Customer intelligence"
        title="Customer Intelligence"
        description="What's in each customer database, who is due, dormant or ready for something new, and what it could be worth. Every figure is worked out by the database from recorded facts; estimates are never counted as revenue."
      />
      {IS_DEMO_MODE ? (
        <RiRestricted title="Not available in demo mode" description="Customer Intelligence works from real records. Connect the app to its database to use it." />
      ) : (
        <Suspense fallback={<Skeleton className="h-[36rem] rounded-2xl" />}>
          <Live searchParams={searchParams} />
        </Suspense>
      )}
    </>
  );
}

async function Live({ searchParams }: { searchParams: PageProps<"/customer-intelligence">["searchParams"] }) {
  const staff = await requireStaff();
  const params = await searchParams;
  const { clients, client } = await resolveClient(params.client);
  if (!client) return (<><CiTabs active="/customer-intelligence" /><Card><EmptyState icon={<Users className="size-6" />} title="No clients yet" description="Add a client and import their customers to see Customer Intelligence." /></Card></>);
  const o = await getCiOverview(client.id);
  if (o === "not_ready") return (<><CiTabs active="/customer-intelligence" /><RiNotReady what="Customer Intelligence" /></>);
  const q = (path: string, extra: Record<string, string> = {}) => `${path}?${new URLSearchParams({ client: client.id, ...extra })}`;
  const isAdmin = staff.role === "owner" || staff.role === "admin";
  const c = o.customers;

  const actions: { title: string; detail: string; href: string; tone: "amber" | "rose" | "blue" }[] = [];
  if (o.services_approved === 0) actions.push({ title: "No approved services yet", detail: "Service reminders, seasonal and cross-selling checks need an approved catalogue.", href: q("/customer-intelligence/catalogue"), tone: "amber" });
  if (o.opportunities.service_overdue > 0) actions.push({ title: `${o.opportunities.service_overdue} services overdue`, detail: "Customers past their usual service interval.", href: q("/customer-intelligence/reactivation", { type: "service_overdue" }), tone: "rose" });
  if (o.opportunities.pending_review > 0) actions.push({ title: `${o.opportunities.pending_review} opportunities to review`, detail: "Approve, snooze or dismiss. Approval doesn't send anything.", href: q("/customer-intelligence/opportunities", { stage: "new" }), tone: "blue" });
  if (c.needs_review > 0) actions.push({ title: `${c.needs_review} customers need a check`, detail: "Possible duplicates, unanswered questions or stopped follow-ups.", href: q("/customer-intelligence/audit"), tone: "amber" });
  if (o.opportunities.blocked > 0) actions.push({ title: `${o.opportunities.blocked} opportunities blocked by contact protections`, detail: "Complaints, opt-outs, recent declines or upcoming appointments.", href: q("/customer-intelligence/opportunities", { blocked: "only" }), tone: "blue" });

  return (
    <div className="space-y-6">
      <CiTabs active="/customer-intelligence" clientId={client.id} />
      <ClientPicker action="/customer-intelligence" clients={clients} clientId={client.id} />

      <section aria-labelledby="ci-customers">
        <h2 id="ci-customers" className="mb-3 text-sm font-semibold uppercase tracking-wide text-muted">Customers</h2>
        <KpiGrid>
          <Kpi label="Unique customers" value={num(c.unique)} note={`${num(c.total)} records`} href={q("/customer-intelligence/audit")} />
          <Kpi label="Active (last 12 months)" value={num(c.active)} note={`${num(c.history_unknown)} with no history recorded (not counted as inactive)`} />
          <Kpi label="Dormant" value={num(c.dormant)} href={q("/customer-intelligence/reactivation", { type: "dormant_long" })} note="By the client's dormancy setting" />
          <Kpi label="High-value dormant" value={num(c.high_value_dormant)} tone={c.high_value_dormant > 0 ? "warn" : "default"} href={q("/customer-intelligence/reactivation", { type: "high_value_dormant" })} />
          <Kpi label="Email allowed" value={num(c.email_eligible)} note="Verified, not suppressed" />
          <Kpi label="Text allowed" value={num(c.sms_eligible)} note="Verified, not suppressed" />
          <Kpi label="Database health" value={o.health_score === null ? "—" : `${o.health_score}/100`} href={q("/customer-intelligence/audit")} note="See how it's worked out" tone={o.health_score !== null && o.health_score < 50 ? "warn" : "default"} />
          <Kpi label="Needs a data check" value={num(c.needs_review)} href={q("/customer-intelligence/audit")} />
        </KpiGrid>
      </section>

      <section aria-labelledby="ci-opps">
        <h2 id="ci-opps" className="mb-3 text-sm font-semibold uppercase tracking-wide text-muted">Opportunities (open)</h2>
        <KpiGrid>
          <Kpi label="Service due soon" value={num(o.opportunities.service_due)} href={q("/customer-intelligence/reactivation", { type: "service_due" })} />
          <Kpi label="Service overdue" value={num(o.opportunities.service_overdue)} tone={o.opportunities.service_overdue > 0 ? "warn" : "default"} href={q("/customer-intelligence/reactivation", { type: "service_overdue" })} />
          <Kpi label="Cross-selling" value={num(o.opportunities.cross_sell)} href={q("/customer-intelligence/cross-selling")} />
          <Kpi label="Repeat business" value={num(o.opportunities.repeat)} href={q("/customer-intelligence/reactivation", { type: "repeat_business" })} />
          <Kpi label="Quotations to recover" value={num(o.opportunities.quotation)} href={q("/customer-intelligence/opportunities", { category: "quotation" })} />
          <Kpi label="New today" value={num(o.opportunities.new_today)} href={q("/customer-intelligence/opportunities", { sort: "recent" })} />
          <Kpi label="Awaiting review" value={num(o.opportunities.pending_review)} href={q("/customer-intelligence/opportunities", { stage: "new" })} />
          <Kpi label="Approved, no draft yet" value={num(o.opportunities.approved)} href={q("/customer-intelligence/opportunities", { stage: "approved" })} />
        </KpiGrid>
      </section>

      <section aria-labelledby="ci-values">
        <h2 id="ci-values" className="mb-3 text-sm font-semibold uppercase tracking-wide text-muted">Value (kept separate, never added together)</h2>
        <KpiGrid>
          <Kpi label="Estimated opportunity" value={formatMoney(o.values.estimated_opportunity_pence, { whole: true })} note={`Primary opportunity per customer only${o.values.estimated_opportunity_unknown ? `; ${o.values.estimated_opportunity_unknown} with no value basis` : ""}. An estimate, not revenue.`} href={q("/customer-intelligence/opportunities", { primary: "1" })} />
          <Kpi label="Outstanding quotation value" value={formatMoney(o.values.quotation_value_pence, { whole: true })} note="Quoted amounts, not revenue" href={q("/revenue-intelligence/quotations")} />
          <Kpi label="Spare capacity value" value={formatMoney(o.values.capacity_value_pence, { whole: true })} note="Free places × estimated job value" href={q("/revenue-intelligence/diary")} />
          <Kpi label="Confirmed recovered revenue" value={formatMoney(o.values.confirmed_recovered_pence, { whole: true })} tone="good" note="Verified, attributed payments after an opportunity was found; each job counted once" href={q("/revenue-intelligence/jobs", { stage: "paid" })} />
        </KpiGrid>
      </section>

      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-3">
        <Section title="Top opportunities" description="Primary opportunity per customer, highest priority first. Priority ranks work; it isn't a probability." className="xl:col-span-2"
          action={<Link className="text-sm font-semibold text-brand" href={q("/customer-intelligence/opportunities")}>Opportunity Centre</Link>}>
          {o.top.length === 0 ? <p className="text-sm text-muted">No open opportunities. Run a scan to look for some.</p> : (
            <ul className="divide-y divide-line">
              {o.top.map((t) => (
                <li key={t.id} className="flex flex-wrap items-start gap-3 py-3">
                  <PriorityPill priority={t.priority} />
                  <div className="min-w-0 flex-[1_1_14rem]">
                    <Link href={`/customer-intelligence/opportunities/${t.id}`} className="font-semibold text-navy hover:text-brand">{t.name ?? t.service ?? "Opportunity"}</Link>
                    <p className="text-xs text-muted">{t.rationale}</p>
                  </div>
                  <div className="flex flex-col items-end gap-1"><TypeBadge type={t.type} /><span className="text-xs tabular-nums text-ink">{formatMoney(t.estimated_value_pence, { whole: true, unknown: "Value not recorded" })}</span></div>
                </li>
              ))}
            </ul>
          )}
        </Section>
        <Section title="Morning briefing" description="From the figures on this page.">
          {actions.length === 0 ? <p className="text-sm text-muted">Nothing needs attention right now.</p> : (
            <ul className="space-y-3">
              {actions.map((p) => (
                <li key={p.title}>
                  <Link href={p.href} className="block rounded-xl border border-line p-3 hover:border-brand/40 hover:bg-brand-50">
                    <span className="flex items-start gap-2 text-sm font-semibold text-navy"><CircleAlert className={`mt-0.5 size-4 shrink-0 ${p.tone === "rose" ? "text-[#b42318]" : p.tone === "amber" ? "text-[#b45309]" : "text-brand"}`} aria-hidden />{p.title}</span>
                    <span className="mt-0.5 block text-xs text-muted">{p.detail}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <Link href="/atlas?ask=morning_briefing" className="mt-4 inline-flex items-center gap-2 text-sm font-semibold text-brand"><Bot className="size-4" aria-hidden />Ask Atlas for the full briefing</Link>
        </Section>
      </div>

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-3">
        <Section title="Open opportunities by type">
          <BarList items={Object.entries(o.opportunities.by_type).sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ label: TYPE_LABELS[k as OpportunityType] ?? k, value: v, href: q("/customer-intelligence/opportunities", { type: k }) }))} format={(v) => v.toLocaleString("en-GB")} empty="No open opportunities." />
        </Section>
        <Section title="Estimated value by category" description="Primary opportunities only">
          <BarList items={Object.entries(o.values.estimated_by_category).filter(([, v]) => v !== null).map(([k, v]) => ({ label: CATEGORY_LABELS[k] ?? k, value: v ?? 0 }))} format={(v) => formatMoney(v, { whole: true })} empty="No values recorded." />
        </Section>
        <Section title="Priority">
          <BarList items={[
            { label: "High (70–100)", value: o.opportunities.priority_bands.high, href: q("/customer-intelligence/opportunities", { band: "high" }) },
            { label: "Medium (40–69)", value: o.opportunities.priority_bands.medium, href: q("/customer-intelligence/opportunities", { band: "medium" }) },
            { label: "Low (0–39)", value: o.opportunities.priority_bands.low, href: q("/customer-intelligence/opportunities", { band: "low" }) },
          ]} format={(v) => v.toLocaleString("en-GB")} />
        </Section>
      </div>

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-2">
        <Section title="Found and recovered" description="Opportunities found each month, and confirmed revenue from customers with an opportunity.">
          <ColumnChart label="Confirmed revenue from opportunities by month" series={o.detected_by_month.map((m) => ({ label: new Date(`${m.month}-15T12:00:00Z`).toLocaleString("en-GB", { month: "short", timeZone: "UTC" }), value: m.recovered_pence }))} format={(v) => formatMoney(v, { whole: true })} />
          <p className="mt-2 text-xs text-muted">Found: {o.detected_by_month.map((m) => `${new Date(`${m.month}-15T12:00:00Z`).toLocaleString("en-GB", { month: "short", timeZone: "UTC" })} ${m.found}`).join(" · ")}</p>
        </Section>
        <Section title="Opportunity scanner" description={o.last_success ? `Last successful scan ${formatBusinessDate(o.last_success.slice(0, 10))}.` : "No successful scan yet."}>
          {o.last_scan && <p className="mb-3 text-sm text-muted">Latest: {o.last_scan.kind} scan, {o.last_scan.status}. {o.last_scan.discovered} discovered, {o.last_scan.updated} updated, {o.last_scan.expired} expired.</p>}
          <ScanPanel clientId={client.id} clientName={client.name} isAdmin={isAdmin} canEdit={canEditClients(staff.role)} />
        </Section>
      </div>

      <Card>
        <CardBody className="flex flex-wrap items-start gap-4">
          <span className="grid size-10 place-items-center rounded-xl bg-ice text-brand" aria-hidden><Bot className="size-5" /></span>
          <div className="min-w-0 flex-[1_1_16rem]">
            <h2 className="text-[15px] font-semibold text-navy">Ask Atlas</h2>
            <p className="mt-0.5 text-sm text-muted">Advisory only: Atlas can&apos;t send messages, approve, change suppressions, book appointments or edit financial records.</p>
            <div className="mt-3 flex flex-wrap gap-2">
              {[["top_opportunities", "Top opportunities"], ["service_reminders", "Service reminders"], ["high_value_dormant", "High-value dormant"], ["cross_selling", "Cross-selling"], ["database_health", "Database health"], ["contact_conflicts", "Contact conflicts"]].map(([k, l]) => (
                <Link key={k} className="rounded-full border border-line px-3 py-1.5 text-sm font-semibold text-navy hover:bg-ice" href={`/atlas?ask=${k}`}>{l}</Link>
              ))}
            </div>
          </div>
        </CardBody>
      </Card>
    </div>
  );
}
