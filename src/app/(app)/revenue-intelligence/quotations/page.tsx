import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Kanban, Plus, Table2, Upload } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { ButtonLink } from "@/components/ui/button";
import { PageHeader, Skeleton } from "@/components/ui/misc";
import { Kpi, KpiGrid, Pager, RiNotReady, RiRestricted, RiTabs, Section } from "@/components/revenue-intelligence/shared";
import { NewQuotationForm, QuotationTable } from "@/components/revenue-intelligence/quotation-client";
import { canEditClients, requireStaff } from "@/lib/auth/staff";
import { IS_DEMO_MODE } from "@/lib/config";
import { isUuid, listClients } from "@/lib/data/supabase-clients";
import { QUOTATION_STAGES, listQuotations, quotationBoard, quotationReport, type QuotationStage } from "@/lib/data/revenue-intelligence";
import { formatMoney } from "@/lib/revenue/money";
import { londonToday } from "@/lib/revenue/dates";
import { QUOTATION_STAGE_LABELS, scoreBand } from "@/lib/revenue/labels";

export const metadata: Metadata = { title: "Lost Quotations" };

export default function QuotationsPage({ searchParams }: PageProps<"/revenue-intelligence/quotations">) {
  return (
    <>
      <PageHeader
        eyebrow="Revenue intelligence"
        title="Lost Quotations"
        description="Recover quotations that went quiet. Each is scored 0–100 from recorded facts (a priority guide, not a probability) and checked for safety and consent before any follow-up."
        actions={<div className="flex flex-wrap gap-2"><ButtonLink href="/revenue-intelligence/quotations/import" variant="secondary" icon={<Upload className="size-4" />}>Import CSV</ButtonLink><ButtonLink href="#new-quotation" icon={<Plus className="size-4" />}>Add quotation</ButtonLink></div>}
      />
      <RiTabs active="/revenue-intelligence/quotations" />
      {IS_DEMO_MODE ? <RiRestricted title="Not available in demo mode" description="Quotation recovery works from real records." /> : (
        <Suspense fallback={<Skeleton className="h-[32rem] rounded-2xl" />}><Live searchParams={searchParams} /></Suspense>
      )}
    </>
  );
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
const PAGE_SIZE = 25;

async function Live({ searchParams }: { searchParams: PageProps<"/revenue-intelligence/quotations">["searchParams"] }) {
  const staff = await requireStaff();
  const p = await searchParams;
  const clientParam = one(p.client);
  const clientId = clientParam && isUuid(clientParam) ? clientParam : null;
  const stageParam = one(p.stage);
  const stage = (QUOTATION_STAGES as readonly string[]).includes(stageParam ?? "") ? (stageParam as QuotationStage) : null;
  const view = one(p.view) === "board" ? "board" : "table";
  const search = one(p.q);
  const sortParam = one(p.sort);
  const sort = (["score", "value", "expiry", "updated"] as const).find((s) => s === sortParam) ?? "score";
  const page = Math.max(0, Number.parseInt(one(p.page) ?? "0", 10) || 0);
  const today = londonToday();
  const [clients, report, data] = await Promise.all([
    listClients(),
    quotationReport(clientId),
    view === "table" ? listQuotations({ clientId, stage, search, sort, page, pageSize: PAGE_SIZE }) : quotationBoard(clientId),
  ]);
  if (report === "not_ready" || data === "not_ready") return <RiNotReady what="Quotation recovery" />;
  const canEdit = canEditClients(staff.role);
  const activeClients = clients.filter((c) => c.status !== "archived").map((c) => ({ id: c.id, name: c.businessName }));
  const href = (extra: Record<string, string | null>) => {
    const sp = new URLSearchParams();
    const base: Record<string, string | null> = { client: clientId, stage, view, q: search, sort, ...extra };
    for (const [k, v] of Object.entries(base)) if (v) sp.set(k, v);
    return `/revenue-intelligence/quotations?${sp.toString()}`;
  };

  return (
    <div className="space-y-6">
      <KpiGrid>
        <Kpi label="Outstanding value" value={formatMoney(report.outstanding_value_pence ?? null, { whole: true, unknown: "No values recorded" })} note={`${report.outstanding_count ?? 0} outstanding — not revenue`} />
        <Kpi label="Eligible for recovery" value={String(report.eligible_count ?? 0)} note={(report.eligible_count ?? 0) === 0 ? "None at the moment" : formatMoney(report.eligible_value_pence ?? null, { whole: true, unknown: "Value not recorded" })} href={href({ stage: "eligible", page: null })} />
        <Kpi label="Need a price check" value={String(report.price_review_count ?? 0)} tone={(report.price_review_count ?? 0) > 0 ? "warn" : "default"} href={href({ stage: "price_review_required", page: null })} />
        <Kpi label="Recovered (accepted)" value={String(report.accepted_count ?? 0)} note="Accepted after follow-up" href={href({ stage: "accepted", page: null })} tone="good" />
      </KpiGrid>

      <form method="get" action="/revenue-intelligence/quotations" className="grid grid-cols-1 gap-3 rounded-2xl border border-line bg-surface p-4 shadow-card sm:grid-cols-2 lg:grid-cols-5" aria-label="Filter quotations">
        <input type="hidden" name="view" value={view} />
        <label className="flex flex-col gap-1 text-xs font-semibold text-muted">Client
          <select name="client" defaultValue={clientId ?? ""} className="rounded-xl border border-line bg-surface px-3 py-2 text-sm text-ink"><option value="">All clients</option>{activeClients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        </label>
        <label className="flex flex-col gap-1 text-xs font-semibold text-muted">Stage
          <select name="stage" defaultValue={stage ?? ""} className="rounded-xl border border-line bg-surface px-3 py-2 text-sm text-ink"><option value="">All stages</option>{QUOTATION_STAGES.map((s) => <option key={s} value={s}>{QUOTATION_STAGE_LABELS[s]}</option>)}</select>
        </label>
        <label className="flex flex-col gap-1 text-xs font-semibold text-muted">Search
          <input name="q" defaultValue={search ?? ""} placeholder="Reference, description, service" className="rounded-xl border border-line bg-surface px-3 py-2 text-sm text-ink" />
        </label>
        <label className="flex flex-col gap-1 text-xs font-semibold text-muted">Sort by
          <select name="sort" defaultValue={sort} className="rounded-xl border border-line bg-surface px-3 py-2 text-sm text-ink"><option value="score">Score</option><option value="value">Value</option><option value="expiry">Expiry date</option><option value="updated">Recently moved</option></select>
        </label>
        <div className="flex items-end gap-2"><button type="submit" className="w-full rounded-xl bg-brand px-4 py-2 text-sm font-semibold text-white hover:bg-brand-600">Apply</button></div>
      </form>

      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="View">
        <Link href={href({ view: "table", page: null })} aria-current={view === "table" ? "page" : undefined} className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-sm font-semibold ${view === "table" ? "bg-navy text-white" : "border border-line text-navy hover:bg-ice"}`}><Table2 className="size-4" aria-hidden />Table</Link>
        <Link href={href({ view: "board", page: null })} aria-current={view === "board" ? "page" : undefined} className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-sm font-semibold ${view === "board" ? "bg-navy text-white" : "border border-line text-navy hover:bg-ice"}`}><Kanban className="size-4" aria-hidden />Board</Link>
      </div>

      {view === "table" && !Array.isArray(data) && (
        <Section title="Quotations" description={`${data.total} matching${stage ? ` in “${QUOTATION_STAGE_LABELS[stage]}”` : ""}. Original status from the client is kept separately from the recovery stage.`}>
          {data.rows.length === 0 ? <p className="text-sm text-muted">No quotations match. Import a CSV or add one below.</p> : (
            <div className="space-y-4">
              <QuotationTable rows={data.rows} canEdit={canEdit} today={today} />
              <Pager page={page} pageSize={PAGE_SIZE} total={data.total} hrefFor={(n) => href({ page: String(n) })} />
            </div>
          )}
        </Section>
      )}

      {view === "board" && Array.isArray(data) && (
        <div className="-mx-4 overflow-x-auto px-4 pb-2 sm:mx-0 sm:px-0">
          <div className="flex min-w-max gap-3">
            {data.map((col) => (
              <section key={col.stage} className="w-72 shrink-0 rounded-2xl border border-line bg-canvas p-3" aria-label={QUOTATION_STAGE_LABELS[col.stage]}>
                <header className="mb-2 flex items-center justify-between">
                  <Link href={href({ view: "table", stage: col.stage, page: null })} className="text-sm font-semibold text-navy hover:underline">{QUOTATION_STAGE_LABELS[col.stage]}</Link>
                  <Badge tone="slate" dot={false}>{col.count}</Badge>
                </header>
                <ul className="space-y-2">
                  {col.rows.map((r) => (
                    <li key={r.id}>
                      <Link href={`/revenue-intelligence/quotations/${r.id}`} className="block rounded-xl border border-line bg-surface p-2.5 shadow-card hover:border-brand/40">
                        <div className="flex items-baseline justify-between gap-2 text-sm"><span className="truncate font-semibold text-brand">{r.reference}</span><span className="shrink-0 tabular-nums">{formatMoney(r.revisedAmountPence ?? r.amountPence, { whole: true, unknown: "—" })}</span></div>
                        <div className="truncate text-xs text-muted">{r.customerName ?? "Customer not matched"}</div>
                        {r.score !== null && <div className="mt-1"><Badge tone={scoreBand(r.score).tone} dot={false}>Score {r.score}</Badge></div>}
                      </Link>
                    </li>
                  ))}
                  {col.count > col.rows.length && <li><Link className="block text-center text-xs font-semibold text-brand hover:underline" href={href({ view: "table", stage: col.stage, page: null })}>View all {col.count}</Link></li>}
                  {col.count === 0 && <li className="text-xs text-muted">None</li>}
                </ul>
              </section>
            ))}
          </div>
          <p className="mt-2 text-xs text-muted">Open a quotation to move it: only allowed moves are offered, and each move is recorded in its history.</p>
        </div>
      )}

      {canEdit && activeClients.length > 0 && (
        <Section title="Add a quotation" description="For a single quotation. Use Import CSV for many." className="scroll-mt-24">
          <div id="new-quotation"><NewQuotationForm clients={activeClients} /></div>
        </Section>
      )}
    </div>
  );
}
