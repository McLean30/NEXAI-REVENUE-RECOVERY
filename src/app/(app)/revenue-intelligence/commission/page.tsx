import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Download } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { PageHeader, Skeleton } from "@/components/ui/misc";
import { BarList, Kpi, KpiGrid, RiNotReady, RiRestricted, RiTabs, Section } from "@/components/revenue-intelligence/shared";
import { FilterBar } from "@/components/revenue-intelligence/filters";
import { AgreementForm, EndAgreementButton, OperatingCostForm, PrintButton, SettlementForm, SyncCommissionButton } from "@/components/revenue-intelligence/commission-client";
import { requireStaff } from "@/lib/auth/staff";
import { IS_DEMO_MODE } from "@/lib/config";
import { isUuid, listClients } from "@/lib/data/supabase-clients";
import { commissionStatement, listAgreements, listOperatingCosts, ownerFinance, settlementQueue } from "@/lib/data/revenue-intelligence";
import { formatBps, formatMoney } from "@/lib/revenue/money";
import { addDays, formatBusinessDate, formatPeriod, londonToday, monthBounds, resolvePeriod } from "@/lib/revenue/dates";
import { COMMISSION_KIND_LABELS, COST_CATEGORY_LABELS } from "@/lib/revenue/labels";
import { SOURCE_LABELS } from "@/lib/revenue/report-metrics";

export const metadata: Metadata = { title: "Revenue & Commission" };

export default function CommissionPage({ searchParams }: PageProps<"/revenue-intelligence/commission">) {
  return (
    <>
      <PageHeader eyebrow="Revenue intelligence" title="Revenue & Commission"
        description="Versioned agreements, a commission ledger calculated by the database in whole pence, statements and what each client owes. Nothing here creates an invoice or moves money." />
      <RiTabs active="/revenue-intelligence/commission" />
      {IS_DEMO_MODE ? <RiRestricted title="Not available in demo mode" description="Commission works from real records." /> : (
        <Suspense fallback={<Skeleton className="h-[32rem] rounded-2xl" />}><Live searchParams={searchParams} /></Suspense>
      )}
    </>
  );
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;

async function Live({ searchParams }: { searchParams: PageProps<"/revenue-intelligence/commission">["searchParams"] }) {
  const staff = await requireStaff();
  if (staff.role !== "owner" && staff.role !== "admin") {
    return <RiRestricted title="Owners and admins only" description="Commission agreements, statements and settlements are restricted to owners and admins. Operators can still record jobs and payments." />;
  }
  const isOwner = staff.role === "owner";
  const p = await searchParams;
  const today = londonToday();
  const period = resolvePeriod(p, today, "last_month");
  const clientParam = one(p.client);
  const clients = (await listClients()).filter((c) => c.status !== "archived");
  const clientId = clientParam && isUuid(clientParam) ? clientParam : clients[0]?.id ?? null;
  const [queue, agreements, statement, finance, costs] = await Promise.all([
    settlementQueue(),
    clientId ? listAgreements(clientId) : Promise.resolve([]),
    clientId ? commissionStatement(clientId, period.from, period.to) : Promise.resolve(null),
    isOwner ? ownerFinance(period.from, period.to) : Promise.resolve(null),
    isOwner ? listOperatingCosts(period.from, period.to) : Promise.resolve([]),
  ]);
  if (queue === "not_ready" || agreements === "not_ready" || statement === "not_ready" || finance === "not_ready") return <RiNotReady what="Commission" />;
  const clientName = clients.find((c) => c.id === clientId)?.businessName ?? "";
  const current = agreements.find((a) => a.effectiveFrom <= today && (!a.effectiveTo || a.effectiveTo >= today));
  const lastEnd = agreements.reduce<string | null>((m, a) => (a.effectiveTo && (!m || a.effectiveTo > m) ? a.effectiveTo : m), null);
  const suggestedFrom = current ? addDays(today, 1) : lastEnd ? addDays(lastEnd, 1) : monthBounds(today).from;
  const st = statement as Record<string, number> & { entries: { id: number; kind: string; amount_pence: number; effective_on: string; due_on: string | null; bps: number | null; base_pence: number | null; reference: string | null; note: string | null }[] } | null;
  const csvHref = clientId ? `/api/revenue-intelligence/statements?client=${clientId}&from=${period.from}&to=${period.to}` : null;

  return (
    <div className="space-y-6">
      <Section title="Settlement queue" description="What each client owes, oldest charges paid first. Overdue means past its due date.">
        {queue.length === 0 ? <p className="text-sm text-muted">Nothing outstanding.</p> : (
          <ul className="divide-y divide-line">
            {queue.map((q) => (
              <li key={q.client_id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                <Link className="font-semibold text-brand hover:underline" href={`/revenue-intelligence/commission?client=${q.client_id}`}>{q.client_name}</Link>
                <span className="flex flex-wrap items-center gap-2"><span className="tabular-nums font-semibold">{formatMoney(q.outstanding_pence)}</span>
                  {q.overdue ? <Badge tone="rose">{formatMoney(q.overdue_pence)} overdue</Badge> : <Badge tone="slate">Not yet due</Badge>}
                  {q.oldest_due_on && <span className="text-xs text-muted">oldest due {formatBusinessDate(q.oldest_due_on)}</span>}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <FilterBar action="/revenue-intelligence/commission" values={{ clientId, preset: period.preset, from: period.from, to: period.to }} clients={clients.map((c) => ({ id: c.id, name: c.businessName }))} />

      {clientId && st && (
        <>
          <Section title={`Statement: ${clientName}`} description={`${formatPeriod(period.from, period.to)}. Opening balance + charges − receipts and credits = closing balance.`}
            action={<div className="flex flex-wrap gap-2 print:hidden"><SyncCommissionButton clientId={clientId} month={monthBounds(period.to).from} />{csvHref && <a href={csvHref} className="inline-flex items-center gap-1.5 rounded-xl border border-line px-3 py-1.5 text-sm font-semibold text-navy hover:bg-ice"><Download className="size-4" aria-hidden />CSV</a>}<PrintButton /></div>}>
            <KpiGrid>
              <Kpi label="Opening balance" value={formatMoney(st.opening_balance_pence)} />
              <Kpi label="Commission earned" value={formatMoney(st.commission_earned_pence)} note={`On ${formatMoney(st.commissionable_revenue_pence)} of qualifying revenue`} />
              <Kpi label="Refunds and corrections" value={formatMoney(st.refund_adjustments_pence + st.corrections_pence)} />
              <Kpi label="Running and setup charges" value={formatMoney(st.running_charges_pence + st.setup_charges_pence)} />
              <Kpi label="Received" value={formatMoney(st.received_pence)} />
              <Kpi label="Credits and write-offs" value={formatMoney(st.credits_pence)} />
              <Kpi label="Closing balance (total due)" value={formatMoney(st.closing_balance_pence)} tone={st.closing_balance_pence > 0 ? "warn" : "good"} />
              <Kpi label="Invoiced (memo)" value={formatMoney(st.invoiced_memo_pence)} note="Recorded for reference; doesn't change the balance" />
            </KpiGrid>
            <ul className="mt-5 divide-y divide-line rounded-2xl border border-line md:hidden">
              {st.entries.length === 0 ? <li className="px-3 py-4 text-center text-sm text-muted">No ledger entries in this period.</li> : st.entries.map((e) => (
                <li key={e.id} className="px-3 py-2.5 text-sm">
                  <div className="flex items-baseline justify-between gap-2"><span className="font-semibold text-navy">{COMMISSION_KIND_LABELS[e.kind] ?? e.kind}</span><span className="tabular-nums font-semibold">{formatMoney(e.amount_pence)}</span></div>
                  <div className="text-xs text-muted">{formatBusinessDate(e.effective_on)}{e.bps !== null ? ` · ${formatBps(e.bps)} of ${formatMoney(e.base_pence)}` : ""}{e.due_on ? ` · due ${formatBusinessDate(e.due_on)}` : ""}</div>
                  {(e.reference || e.note) && <div className="text-xs text-muted">{[e.reference, e.note].filter(Boolean).join(" — ")}</div>}
                </li>
              ))}
            </ul>
            <div className="mt-5 hidden overflow-x-auto rounded-2xl border border-line md:block">
              <table className="w-full min-w-[44rem] text-sm">
                <thead className="bg-canvas text-left text-xs uppercase tracking-wide text-muted"><tr><th className="px-3 py-2">Date</th><th className="px-3 py-2">Entry</th><th className="px-3 py-2 text-right">Amount</th><th className="px-3 py-2">Rate</th><th className="px-3 py-2 text-right">On revenue</th><th className="px-3 py-2">Due</th><th className="px-3 py-2">Reference / note</th></tr></thead>
                <tbody className="divide-y divide-line">
                  {st.entries.length === 0 ? <tr><td colSpan={7} className="px-3 py-4 text-center text-muted">No ledger entries in this period.</td></tr> : st.entries.map((e) => (
                    <tr key={e.id}>
                      <td className="px-3 py-2">{formatBusinessDate(e.effective_on)}</td>
                      <td className="px-3 py-2">{COMMISSION_KIND_LABELS[e.kind] ?? e.kind}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{formatMoney(e.amount_pence)}</td>
                      <td className="px-3 py-2">{e.bps === null ? "—" : formatBps(e.bps)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{e.base_pence === null ? "—" : formatMoney(e.base_pence)}</td>
                      <td className="px-3 py-2">{e.due_on ? formatBusinessDate(e.due_on) : "—"}</td>
                      <td className="px-3 py-2 text-xs text-muted">{[e.reference, e.note].filter(Boolean).join(" — ") || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-xs text-muted">Commission is worked out per payment: verified amount, less verified refunds and corrections, × the agreed rate, rounded to the nearest penny. Changes add new entries; earlier periods are never rewritten.</p>
          </Section>

          <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-2 print:hidden">
            <Section title="Record a receipt, credit or correction"><SettlementForm clientId={clientId} today={today} /></Section>
            <Section title="Agreement versions" description={current ? `In force today: version ${current.version}, ${formatBps(current.commissionBps)}.` : "No agreement in force today: commission can't be calculated."}>
              {agreements.length === 0 ? <p className="text-sm text-muted">No agreements yet.</p> : (
                <ul className="divide-y divide-line">
                  {agreements.map((a) => (
                    <li key={a.id} className="flex flex-wrap items-start justify-between gap-2 py-2 text-sm">
                      <span className="min-w-0">
                        <span className="font-semibold text-navy">Version {a.version}</span> · {formatBps(a.commissionBps)}{a.monthlyChargePence ? ` + ${formatMoney(a.monthlyChargePence)}/month` : ""}{a.setupChargePence ? ` + ${formatMoney(a.setupChargePence)} setup` : ""}
                        {a.used && <Badge tone="slate">In use — terms fixed</Badge>}
                        <span className="block text-xs text-muted">{formatBusinessDate(a.effectiveFrom)} to {a.effectiveTo ? formatBusinessDate(a.effectiveTo) : "open-ended"} · {a.commissionBasis === "net_of_vat" ? `excluding VAT at ${formatBps(a.vatRateBps)}` : "on amount received"} · {a.attributionWindowDays}-day window · {a.paymentTermsDays}-day terms{a.excludedServices.length ? ` · excludes ${a.excludedServices.join(", ")}` : ""}</span>
                      </span>
                      {!a.effectiveTo && <EndAgreementButton id={a.id} today={today} />}
                    </li>
                  ))}
                </ul>
              )}
              <div className="mt-4 border-t border-line pt-4"><h3 className="mb-3 text-sm font-semibold text-navy">New version</h3><AgreementForm clientId={clientId} today={today} suggestedFrom={suggestedFrom} /></div>
            </Section>
          </div>
        </>
      )}

      {isOwner && finance && (
        <Section title="Owner finance" description={`${formatPeriod(period.from, period.to)}, all clients. Visible to the owner only. Contribution is shown only when costs have been recorded; it isn't profit.`}>
          <KpiGrid>
            <Kpi label="Confirmed recovered revenue" value={formatMoney(finance.recovered_revenue_pence)} />
            <Kpi label="Commission earned" value={formatMoney(finance.commission_earned_pence)} />
            <Kpi label="Running charges" value={formatMoney(finance.running_charges_pence)} />
            <Kpi label="Received from clients" value={formatMoney(finance.received_pence)} />
            <Kpi label="Outstanding (all time)" value={formatMoney(finance.outstanding_pence)} />
            <Kpi label="Recorded operating costs" value={finance.costs_recorded ? formatMoney(finance.costs_pence) : "None recorded"} note={finance.costs_estimated_pence ? `${formatMoney(finance.costs_estimated_pence)} estimated` : undefined} />
            <Kpi label="Contribution after recorded costs" value={finance.contribution_pence === null ? "Unavailable" : formatMoney(finance.contribution_pence)} note={finance.contribution_pence === null ? "Record costs to see this" : "Fees less recorded costs"} tone={finance.contribution_pence === null ? "muted" : "default"} />
          </KpiGrid>
          <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-3">
            <div><h3 className="mb-2 text-sm font-semibold text-navy">Revenue by client</h3><BarList items={(finance.by_client as { name: string; pence: number }[]).map((c) => ({ label: c.name, value: c.pence }))} format={(v) => formatMoney(v, { whole: true })} /></div>
            <div><h3 className="mb-2 text-sm font-semibold text-navy">Revenue by source</h3><BarList items={Object.entries(finance.by_source as Record<string, number>).map(([k, v]) => ({ label: SOURCE_LABELS[k] ?? k, value: v }))} format={(v) => formatMoney(v, { whole: true })} /></div>
            <div><h3 className="mb-2 text-sm font-semibold text-navy">Costs by category</h3><BarList items={Object.entries(finance.costs_by_category as Record<string, number>).map(([k, v]) => ({ label: COST_CATEGORY_LABELS[k] ?? k, value: v }))} format={(v) => formatMoney(v, { whole: true })} empty="No costs recorded." /></div>
          </div>
          <div className="mt-6 border-t border-line pt-5">
            <h3 className="mb-3 text-sm font-semibold text-navy">Record an operating cost</h3>
            <OperatingCostForm clients={clients.map((c) => ({ id: c.id, name: c.businessName }))} today={today} />
            {costs.length > 0 && (
              <ul className="mt-4 divide-y divide-line text-sm">{costs.map((c) => <li key={c.id} className="flex justify-between gap-2 py-1.5"><span>{COST_CATEGORY_LABELS[c.category]} · {c.description}{c.estimated && " (estimate)"}</span><span className="tabular-nums">{formatMoney(c.amountPence)} · {formatBusinessDate(c.incurredOn)}</span></li>)}</ul>
            )}
          </div>
        </Section>
      )}
    </div>
  );
}
