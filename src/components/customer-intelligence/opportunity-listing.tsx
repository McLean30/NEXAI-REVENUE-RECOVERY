import "server-only";
import Link from "next/link";
import { canEditClients, requireStaff } from "@/lib/auth/staff";
import { listAssignableStaff, listOpportunities, type OpportunityRow } from "@/lib/data/customer-intelligence";
import { CATEGORY_LABELS, OPEN_STAGES, STAGES, STAGE_LABELS, TYPE_LABELS, type OpportunityType } from "@/lib/customer-intelligence/labels";
import { londonToday } from "@/lib/revenue/dates";
import { Pager } from "@/components/revenue-intelligence/shared";
import { RiNotReady } from "@/components/revenue-intelligence/shared";
import { OpportunityTable, type OppItem } from "./opportunity-table";
import { controlClass } from "./shared";
import { one } from "./page-utils";

type Params = Record<string, string | string[] | undefined>;
const PAGE_SIZE = 50;

export function toItem(o: OpportunityRow, staff: { id: string; name: string }[]): OppItem {
  return {
    id: o.id, clientId: o.clientId, clientName: o.clientName, contactId: o.contactId, customerName: o.customerName, postcode: o.postcode, type: o.type,
    serviceLabel: o.serviceLabel, stage: o.stage, priority: o.priority, rationale: o.rationale, estimatedValuePence: o.estimatedValuePence, windowFrom: o.windowFrom,
    windowTo: o.windowTo, eligibleChannels: o.eligibleChannels, contactBlocked: o.contactBlocked, blockedCount: o.blockedReasons.length, isPrimary: o.isPrimary,
    contactRank: o.contactRank, assignedName: o.assignedTo ? staff.find((s) => s.id === o.assignedTo)?.name ?? "Assigned" : null, nextAction: o.nextAction,
    lastContactAt: o.lastContactAt, confirmedRevenuePence: o.confirmedRevenuePence, evidenceQuality: o.evidenceQuality,
  };
}

/**
 * Filters (GET form), table or board, and server pagination. Totals shown come
 * from an exact count, so they don't depend on the page being viewed.
 */
export async function OpportunityListing({ basePath, params, clientId, clients, fixedTypes, allowedTypes, showCategory = false, showClientFilter = false }: {
  basePath: string;
  params: Params;
  clientId: string | null;
  clients: { id: string; name: string }[];
  fixedTypes?: OpportunityType[];
  allowedTypes?: OpportunityType[];
  showCategory?: boolean;
  showClientFilter?: boolean;
}) {
  const staff = await requireStaff();
  const page = Math.max(0, Number(one(params.page) ?? 0) || 0);
  const typeParam = one(params.type);
  const types = typeParam && (allowedTypes ?? (Object.keys(TYPE_LABELS) as OpportunityType[])).includes(typeParam as OpportunityType) ? [typeParam] : fixedTypes ?? [];
  const stageParam = one(params.stage) ?? "open";
  const stages = stageParam === "open" ? OPEN_STAGES : stageParam === "all" ? [] : (STAGES as readonly string[]).includes(stageParam) ? [stageParam] : OPEN_STAGES;
  const band = (["high", "medium", "low"] as const).find((b) => b === one(params.band)) ?? null;
  const category = showCategory && one(params.category) && CATEGORY_LABELS[one(params.category)!] ? one(params.category) : null;
  const sort = (["priority", "value", "recent", "window"] as const).find((s) => s === one(params.sort)) ?? "priority";
  const search = one(params.q);
  const view = one(params.view) === "board" ? "board" : "table";
  const blocked = one(params.blocked) === "only" ? "only" : one(params.blocked) === "exclude" ? "exclude" : null;
  const primaryOnly = one(params.primary) === "1";
  const mine = one(params.mine) === "1";
  const today = londonToday();
  const dueBefore = one(params.due) === "30" ? addDays(today, 30) : null;

  const [result, people] = await Promise.all([
    listOpportunities({ clientId, contactId: one(params.contact), types, category, stages: view === "board" ? [] : stages, band, search, sort, blocked, primaryOnly, assignedTo: mine ? staff.userId : null, dueBefore, page, pageSize: view === "board" ? 200 : PAGE_SIZE }),
    listAssignableStaff(),
  ]);
  if (result === "not_ready") return <RiNotReady what="Customer Intelligence" />;

  const keep = (extra: Record<string, string | null>) => {
    const sp = new URLSearchParams();
    const base: Record<string, string | null> = { client: clientId, type: typeParam, stage: stageParam === "open" ? null : stageParam, band, category, sort: sort === "priority" ? null : sort, q: search, view: view === "board" ? "board" : null, blocked, contact: one(params.contact), primary: primaryOnly ? "1" : null, mine: mine ? "1" : null, due: dueBefore ? "30" : null };
    for (const [k, v] of Object.entries({ ...base, ...extra })) if (v) sp.set(k, v);
    const s = sp.toString();
    return s ? `${basePath}?${s}` : basePath;
  };
  const typeOptions = allowedTypes ?? (Object.keys(TYPE_LABELS) as OpportunityType[]);
  const c = controlClass();

  return (
    <div className="space-y-4">
      <form method="get" action={basePath} className="grid grid-cols-1 gap-3 rounded-2xl border border-line bg-surface p-4 shadow-card sm:grid-cols-2 lg:grid-cols-6" aria-label="Filters">
        {showClientFilter ? (
          <label className="flex flex-col gap-1 text-xs font-semibold text-muted lg:col-span-2">Client
            <select name="client" defaultValue={clientId ?? ""} className={c}><option value="">All clients you can see</option>{clients.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
          </label>
        ) : clientId ? <input type="hidden" name="client" value={clientId} /> : null}
        {one(params.contact) && <input type="hidden" name="contact" value={one(params.contact)!} />}
        <label className="flex flex-col gap-1 text-xs font-semibold text-muted lg:col-span-2">Search
          <input name="q" defaultValue={search ?? ""} placeholder="Name, email, postcode or reason" className={c} />
        </label>
        <label className="flex flex-col gap-1 text-xs font-semibold text-muted">Type
          <select name="type" defaultValue={typeParam ?? ""} className={c}><option value="">{fixedTypes ? "All shown here" : "All types"}</option>{typeOptions.map((t) => <option key={t} value={t}>{TYPE_LABELS[t]}</option>)}</select>
        </label>
        {showCategory && (
          <label className="flex flex-col gap-1 text-xs font-semibold text-muted">Category
            <select name="category" defaultValue={category ?? ""} className={c}><option value="">All</option>{Object.entries(CATEGORY_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
          </label>
        )}
        <label className="flex flex-col gap-1 text-xs font-semibold text-muted">Stage
          <select name="stage" defaultValue={stageParam} className={c}><option value="open">Open (needs action)</option><option value="all">Every stage</option>{STAGES.map((s) => <option key={s} value={s}>{STAGE_LABELS[s]}</option>)}</select>
        </label>
        <label className="flex flex-col gap-1 text-xs font-semibold text-muted">Priority
          <select name="band" defaultValue={band ?? ""} className={c}><option value="">Any</option><option value="high">High (70–100)</option><option value="medium">Medium (40–69)</option><option value="low">Low (0–39)</option></select>
        </label>
        <label className="flex flex-col gap-1 text-xs font-semibold text-muted">Contact
          <select name="blocked" defaultValue={blocked ?? ""} className={c}><option value="">Any</option><option value="exclude">Contact allowed</option><option value="only">Blocked by protections</option></select>
        </label>
        <label className="flex flex-col gap-1 text-xs font-semibold text-muted">Sort
          <select name="sort" defaultValue={sort} className={c}><option value="priority">Priority</option><option value="value">Estimated value</option><option value="window">Contact window</option><option value="recent">Newest</option></select>
        </label>
        <div className="flex flex-wrap items-center gap-3 text-sm sm:col-span-2 lg:col-span-6">
          <label className="flex items-center gap-2"><input type="checkbox" name="primary" value="1" defaultChecked={primaryOnly} /> Primary per customer only</label>
          <label className="flex items-center gap-2"><input type="checkbox" name="mine" value="1" defaultChecked={mine} /> Assigned to me</label>
          <label className="flex items-center gap-2"><input type="checkbox" name="due" value="30" defaultChecked={Boolean(dueBefore)} /> Contact window within 30 days</label>
          <input type="hidden" name="view" value={view === "board" ? "board" : ""} />
          <button type="submit" className="ml-auto min-h-10 rounded-xl bg-navy px-4 py-2 text-sm font-semibold text-white hover:bg-navy/90">Apply</button>
        </div>
      </form>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted"><strong className="text-navy">{result.total.toLocaleString("en-GB")}</strong> {result.total === 1 ? "opportunity" : "opportunities"}{view === "board" ? " (board shows up to 200, all stages)" : ""}</p>
        <div className="flex gap-1 rounded-xl border border-line p-1 text-sm">
          <Link href={keep({ view: null, page: null })} aria-current={view === "table" ? "page" : undefined} className={`rounded-lg px-3 py-1 font-semibold ${view === "table" ? "bg-navy text-white" : "text-muted hover:bg-ice"}`}>Table</Link>
          <Link href={keep({ view: "board", page: null })} aria-current={view === "board" ? "page" : undefined} className={`rounded-lg px-3 py-1 font-semibold ${view === "board" ? "bg-navy text-white" : "text-muted hover:bg-ice"}`}>Board</Link>
        </div>
      </div>
      <OpportunityTable items={result.rows.map((r) => toItem(r, people))} staff={people} canEdit={canEditClients(staff.role)} showClient={!clientId} today={today} view={view} />
      {view === "table" && <Pager page={page} pageSize={PAGE_SIZE} total={result.total} hrefFor={(p) => keep({ page: String(p) })} />}
    </div>
  );
}

function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
