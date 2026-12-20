import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { PageHeader, Skeleton } from "@/components/ui/misc";
import { Kpi, KpiGrid, RiNotReady, RiRestricted, RiTabs, Section } from "@/components/revenue-intelligence/shared";
import { NewSlotForm, SlotCsvImport } from "@/components/revenue-intelligence/diary-client";
import { canEditClients, requireStaff } from "@/lib/auth/staff";
import { IS_DEMO_MODE } from "@/lib/config";
import { isUuid, listClients } from "@/lib/data/supabase-clients";
import { diaryReport, listSlots, type SlotRow } from "@/lib/data/revenue-intelligence";
import { addDays, formatBusinessDate, isIsoDate, londonToday, monthBounds } from "@/lib/revenue/dates";
import { formatMoney } from "@/lib/revenue/money";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Fill My Diary" };

export default function DiaryPage({ searchParams }: PageProps<"/revenue-intelligence/diary">) {
  return (
    <>
      <PageHeader eyebrow="Revenue intelligence" title="Fill My Diary"
        description="Record spare appointments, find the right customers for each one and offer them in small, controlled groups. Holds and interest are never bookings: a person confirms every booking." />
      <RiTabs active="/revenue-intelligence/diary" />
      {IS_DEMO_MODE ? <RiRestricted title="Not available in demo mode" description="Fill My Diary works from real records." /> : (
        <Suspense fallback={<Skeleton className="h-[32rem] rounded-2xl" />}><Live searchParams={searchParams} /></Suspense>
      )}
    </>
  );
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
const VIEWS = ["day", "week", "month", "list"] as const;
type View = (typeof VIEWS)[number];

function mondayOf(iso: string): string {
  const d = new Date(`${iso}T12:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7;
  return addDays(iso, -dow);
}
const dayName = (iso: string, style: "short" | "long" = "short") => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: style, day: "numeric", month: "short", timeZone: "UTC" });

async function Live({ searchParams }: { searchParams: PageProps<"/revenue-intelligence/diary">["searchParams"] }) {
  const staff = await requireStaff();
  const p = await searchParams;
  const today = londonToday();
  const view: View = (VIEWS as readonly string[]).includes(one(p.view) ?? "") ? (one(p.view) as View) : "list";
  const dateParam = one(p.date);
  const date = isIsoDate(dateParam) ? dateParam : today;
  const clientParam = one(p.client);
  const clientId = clientParam && isUuid(clientParam) ? clientParam : null;
  const service = one(p.service);
  let from = date;
  let to = date;
  if (view === "week") { from = mondayOf(date); to = addDays(from, 6); }
  if (view === "month") { const m = monthBounds(date); from = mondayOf(m.from); to = addDays(mondayOf(m.to), 6); }
  if (view === "list") { from = date; to = addDays(date, 30); }
  const step = view === "day" ? 1 : view === "week" ? 7 : view === "list" ? 31 : 0;
  const prevDate = view === "month" ? addDays(monthBounds(date).from, -1) : addDays(date, -step);
  const nextDate = view === "month" ? addDays(monthBounds(date).to, 1) : addDays(date, step);

  const [clients, slots, report] = await Promise.all([
    listClients(),
    listSlots(clientId, from, to, service),
    clientId ? diaryReport(clientId, monthBounds(today).from, monthBounds(today).to) : Promise.resolve(null),
  ]);
  if (slots === "not_ready" || report === "not_ready") return <RiNotReady what="Fill My Diary" />;
  const canEdit = canEditClients(staff.role);
  const active = clients.filter((c) => c.status !== "archived").map((c) => ({ id: c.id, name: c.businessName }));
  const href = (extra: Record<string, string | null>) => {
    const sp = new URLSearchParams();
    const base: Record<string, string | null> = { view, date, client: clientId, service, ...extra };
    for (const [k, v] of Object.entries(base)) if (v) sp.set(k, v);
    return `/revenue-intelligence/diary?${sp.toString()}`;
  };
  const byDay = new Map<string, SlotRow[]>();
  for (const s of slots) byDay.set(s.date, [...(byDay.get(s.date) ?? []), s]);
  const openPlaces = slots.filter((s) => s.status === "open" && s.date >= today).reduce((n, s) => n + Math.max(0, s.total - s.held - s.confirmed), 0);
  const days: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);
  const title = view === "day" ? formatBusinessDate(date) : view === "month" ? new Date(`${date}T12:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }) : `${formatBusinessDate(from)} – ${formatBusinessDate(to)}`;

  return (
    <div className="space-y-6">
      <KpiGrid>
        <Kpi label="Free places in view" value={String(openPlaces)} note="From today onwards" />
        <Kpi label="Booked in view" value={String(slots.reduce((n, s) => n + s.confirmed, 0))} />
        <Kpi label="On hold in view" value={String(slots.reduce((n, s) => n + s.held, 0))} note="Holds are not bookings" />
        {report ? (
          <Kpi label="Fill rate this month" value={report.fill_rate === null || report.fill_rate === undefined ? "Unavailable" : `${Math.round(Number(report.fill_rate) * 100)}%`} note={`${report.confirmed ?? 0} confirmed of ${report.capacity ?? 0} places`} />
        ) : <Kpi label="Fill rate" value="Choose a client" tone="muted" note="Analytics are per client" />}
      </KpiGrid>

      <form method="get" action="/revenue-intelligence/diary" className="flex flex-wrap items-end gap-3 rounded-2xl border border-line bg-surface p-4 shadow-card" aria-label="Filter the diary">
        <input type="hidden" name="view" value={view} /><input type="hidden" name="date" value={date} />
        <label className="flex min-w-[12rem] flex-1 flex-col gap-1 text-xs font-semibold text-muted">Client
          <select name="client" defaultValue={clientId ?? ""} className="rounded-xl border border-line bg-surface px-3 py-2 text-sm text-ink"><option value="">All clients</option>{active.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        </label>
        <label className="flex min-w-[10rem] flex-1 flex-col gap-1 text-xs font-semibold text-muted">Service
          <input name="service" defaultValue={service ?? ""} placeholder="Any service" className="rounded-xl border border-line bg-surface px-3 py-2 text-sm text-ink" />
        </label>
        <button type="submit" className="rounded-xl bg-brand px-4 py-2 text-sm font-semibold text-white hover:bg-brand-600">Apply</button>
      </form>

      <Section title={title} action={
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-xl border border-line p-0.5" role="group" aria-label="Calendar view">
            {VIEWS.map((v) => <Link key={v} href={href({ view: v })} aria-current={v === view ? "page" : undefined} className={cn("rounded-lg px-2.5 py-1 text-sm font-semibold capitalize", v === view ? "bg-navy text-white" : "text-navy hover:bg-ice")}>{v}</Link>)}
          </div>
          <Link href={href({ date: prevDate })} className="grid size-9 place-items-center rounded-xl border border-line hover:bg-ice" aria-label="Previous"><ChevronLeft className="size-4" /></Link>
          <Link href={href({ date: today })} className="rounded-xl border border-line px-3 py-1.5 text-sm font-semibold text-navy hover:bg-ice">Today</Link>
          <Link href={href({ date: nextDate })} className="grid size-9 place-items-center rounded-xl border border-line hover:bg-ice" aria-label="Next"><ChevronRight className="size-4" /></Link>
        </div>
      }>
        {(view === "week" || view === "month") && (
          <div className="hidden md:block">
            <div className="grid grid-cols-7 gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted">{["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => <div key={d} className="px-1">{d}</div>)}</div>
            <div className="mt-1 grid grid-cols-7 gap-1.5">
              {days.map((d) => {
                const inMonth = view === "week" || d.slice(0, 7) === date.slice(0, 7);
                return (
                  <div key={d} className={cn("min-h-28 rounded-xl border p-1.5", d === today ? "border-brand" : "border-line", inMonth ? "bg-surface" : "bg-canvas opacity-60")}>
                    <Link href={href({ view: "day", date: d })} className="text-xs font-semibold text-navy hover:underline">{Number(d.slice(8))}</Link>
                    <ul className="mt-1 space-y-1">{(byDay.get(d) ?? []).slice(0, view === "month" ? 3 : 8).map((s) => <li key={s.id}><SlotChip s={s} compact /></li>)}</ul>
                    {(byDay.get(d)?.length ?? 0) > (view === "month" ? 3 : 8) && <Link className="text-[11px] font-semibold text-brand" href={href({ view: "day", date: d })}>+{(byDay.get(d)?.length ?? 0) - (view === "month" ? 3 : 8)} more</Link>}
                  </div>
                );
              })}
            </div>
          </div>
        )}
        {/* Agenda: the list and day views everywhere, and the mobile form of week and month. */}
        <div className={cn(view === "week" || view === "month" ? "md:hidden" : "")}>
          {days.filter((d) => (byDay.get(d)?.length ?? 0) > 0).length === 0 ? <p className="text-sm text-muted">No availability recorded in this period.</p> : (
            <ol className="space-y-4">
              {days.filter((d) => (byDay.get(d)?.length ?? 0) > 0).map((d) => (
                <li key={d}>
                  <h3 className={cn("mb-1.5 text-sm font-semibold", d === today ? "text-brand" : "text-navy")}>{dayName(d, "long")}{d === today ? " · Today" : ""}</h3>
                  <ul className="space-y-1.5">{(byDay.get(d) ?? []).map((s) => <li key={s.id}><SlotChip s={s} /></li>)}</ul>
                </li>
              ))}
            </ol>
          )}
        </div>
      </Section>

      {canEdit && active.length > 0 && (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
          <Section title="Add availability" description="One-off, several places, or a repeating series." className="xl:col-span-2"><NewSlotForm clients={active} today={today} /></Section>
          <Section title="Import availability from CSV"><SlotCsvImport clients={active} today={today} /></Section>
        </div>
      )}
    </div>
  );
}

function SlotChip({ s, compact = false }: { s: SlotRow; compact?: boolean }) {
  const free = Math.max(0, s.total - s.held - s.confirmed);
  const tone = s.status === "cancelled" ? "slate" : s.status === "filled" || free === 0 ? "teal" : s.status === "expired" ? "slate" : "amber";
  return (
    <Link href={`/revenue-intelligence/diary/${s.id}`} className={cn("block rounded-lg border border-line bg-surface hover:border-brand/40 hover:bg-brand-50", compact ? "px-1.5 py-1 text-[11px]" : "px-3 py-2 text-sm")}>
      <span className={cn("font-semibold tabular-nums text-navy", s.status === "cancelled" && "line-through")}>{s.start}–{s.end}</span>{" "}
      <span className="text-ink">{s.serviceCategory}</span>
      {!compact && <span className="text-muted"> · {s.clientName}{s.engineer ? ` · ${s.engineer}` : ""}</span>}
      <span className="ml-1 inline-block"><Badge tone={tone} dot={false}>{s.status === "cancelled" ? "Cancelled" : s.status === "expired" ? "Expired" : free === 0 ? "Full" : `${free} free`}</Badge></span>
      {!compact && s.estimatedValuePence !== null && <span className="ml-1 text-xs text-muted">est. {formatMoney(s.estimatedValuePence, { whole: true })} per job</span>}
    </Link>
  );
}
