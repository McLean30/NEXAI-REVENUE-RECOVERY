import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowDownRight, ArrowUpRight, Database, Lock, Minus } from "lucide-react";
import { Card, CardBody } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/misc";
import { cn } from "@/lib/utils";

/* Server-safe building blocks for the Revenue Intelligence workspaces. */

export const RI_TABS = [
  { href: "/revenue-intelligence", label: "Overview" },
  { href: "/revenue-intelligence/quotations", label: "Lost Quotations" },
  { href: "/revenue-intelligence/diary", label: "Fill My Diary" },
  { href: "/revenue-intelligence/jobs", label: "Jobs & Payments" },
  { href: "/revenue-intelligence/commission", label: "Revenue & Commission" },
  { href: "/revenue-intelligence/reports", label: "Client Reports" },
] as const;

export function RiTabs({ active }: { active: (typeof RI_TABS)[number]["href"] }) {
  return (
    <nav aria-label="Revenue intelligence" className="-mx-4 mb-6 overflow-x-auto px-4 sm:mx-0 sm:px-0">
      <ul className="flex min-w-max gap-1 rounded-2xl border border-line bg-surface p-1 shadow-card">
        {RI_TABS.map((t) => (
          <li key={t.href}>
            <Link
              href={t.href}
              aria-current={t.href === active ? "page" : undefined}
              className={cn(
                "block rounded-xl px-3 py-2 text-sm font-semibold transition-colors",
                t.href === active ? "bg-navy text-white" : "text-muted hover:bg-ice hover:text-navy",
              )}
            >
              {t.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export function RiNotReady({ what }: { what: string }) {
  return (
    <Card>
      <EmptyState
        icon={<Database className="size-6" />}
        title={`${what} isn't set up in this database yet`}
        description="The Revenue Intelligence database changes are prepared and tested but haven't been applied here. Nothing is lost; everything else works as before."
      />
    </Card>
  );
}

export function RiRestricted({ title, description }: { title: string; description: string }) {
  return (
    <Card>
      <EmptyState icon={<Lock className="size-6" />} title={title} description={description} />
    </Card>
  );
}

export interface KpiProps {
  label: string;
  value: string;
  note?: ReactNode;
  href?: string;
  tone?: "default" | "good" | "warn" | "muted";
  trend?: { direction: "up" | "down" | "flat" | "new" | "none"; label: string };
}

/** A headline figure. Every tile that has a source links to the records behind it. */
export function Kpi({ label, value, note, href, tone = "default", trend }: KpiProps) {
  const body = (
    <div className="flex h-full flex-col gap-1">
      <span className="text-[11px] font-semibold uppercase tracking-wide text-muted sm:text-xs">{label}</span>
      <span className={cn("text-xl font-semibold tabular-nums [overflow-wrap:anywhere] sm:text-2xl", tone === "warn" ? "text-[#b45309]" : tone === "good" ? "text-teal-700" : tone === "muted" ? "text-muted" : "text-navy")}>
        {value}
      </span>
      {trend && trend.direction !== "none" && (
        <span className="flex items-center gap-1 text-xs text-muted">
          {trend.direction === "up" ? <ArrowUpRight className="size-3.5 text-teal-700" aria-hidden /> : trend.direction === "down" ? <ArrowDownRight className="size-3.5 text-[#b42318]" aria-hidden /> : <Minus className="size-3.5" aria-hidden />}
          {trend.label}
        </span>
      )}
      {note && <span className="text-xs text-muted">{note}</span>}
    </div>
  );
  const cls = "min-w-0 rounded-2xl border border-line bg-surface p-3 shadow-card sm:p-4";
  return href ? (
    <Link href={href} className={cn(cls, "transition-colors hover:border-brand/40 hover:bg-brand-50 focus-visible:outline-2 focus-visible:outline-brand")}>{body}</Link>
  ) : (
    <div className={cls}>{body}</div>
  );
}

export function KpiGrid({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">{children}</div>;
}

/** Horizontal bars (accessible: each bar is a labelled row with its value). */
export function BarList({ items, format, empty = "Nothing recorded for this period." }: { items: { label: string; value: number; href?: string }[]; format: (v: number) => string; empty?: string }) {
  const max = Math.max(1, ...items.map((i) => Math.abs(i.value)));
  if (items.length === 0) return <p className="text-sm text-muted">{empty}</p>;
  return (
    <ul className="space-y-2.5">
      {items.map((i) => {
        const row = (
          <>
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span className="truncate text-ink">{i.label}</span>
              <span className="shrink-0 font-semibold tabular-nums text-navy">{format(i.value)}</span>
            </div>
            <div className="mt-1 h-2 rounded-full bg-ice" aria-hidden>
              <div className="h-2 rounded-full bg-teal-700" style={{ width: `${Math.max(2, (Math.abs(i.value) / max) * 100)}%` }} />
            </div>
          </>
        );
        return <li key={i.label}>{i.href ? <Link href={i.href} className="block rounded-lg hover:bg-brand-50">{row}</Link> : row}</li>;
      })}
    </ul>
  );
}

/** Column chart for a monthly series, drawn as SVG with a table fallback for screen readers. */
export function ColumnChart({ series, format, label }: { series: { label: string; value: number }[]; format: (v: number) => string; label: string }) {
  const max = Math.max(1, ...series.map((s) => s.value));
  const w = 600;
  const h = 180;
  const gap = 6;
  const bw = series.length ? (w - gap * (series.length - 1)) / series.length : 0;
  const allZero = series.every((s) => s.value === 0);
  const shown = series.filter((s) => s.value !== 0);
  return (
    <figure>
      {/* Phones: a readable list instead of a chart whose labels would be too small. */}
      <div className="sm:hidden">
        <BarList items={shown.map((s) => ({ label: s.label, value: s.value }))} format={format} empty="No confirmed revenue in these months." />
      </div>
      <svg className="hidden h-auto w-full sm:block" viewBox={`0 0 ${w} ${h + 24}`} role="img" aria-label={label}>
        <line x1={0} x2={w} y1={h} y2={h} stroke="currentColor" className="text-line" />
        {series.map((s, i) => {
          const bh = allZero ? 0 : Math.max(s.value > 0 ? 2 : 0, (s.value / max) * (h - 16));
          const x = i * (bw + gap);
          return (
            <g key={s.label}>
              <title>{`${s.label}: ${format(s.value)}`}</title>
              <rect x={x} y={h - bh} width={bw} height={bh} rx={3} className="fill-teal-700" />
              <text x={x + bw / 2} y={h + 16} textAnchor="middle" className="fill-muted text-[11px]">{s.label}</text>
            </g>
          );
        })}
        {allZero && <text x={w / 2} y={h / 2} textAnchor="middle" className="fill-muted text-[13px]">No confirmed revenue in these months</text>}
      </svg>
      <table className="sr-only">
        <caption>{label}</caption>
        <tbody>{series.map((s) => <tr key={s.label}><th scope="row">{s.label}</th><td>{format(s.value)}</td></tr>)}</tbody>
      </table>
    </figure>
  );
}

export function Section({ title, description, action, children, className }: { title: string; description?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <Card className={className}>
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-line px-5 py-4 sm:px-6">
        <div className="min-w-0 flex-[1_1_14rem]">
          <h2 className="text-[15px] font-semibold text-navy">{title}</h2>
          {description && <p className="mt-0.5 text-sm text-muted">{description}</p>}
        </div>
        {action}
      </div>
      <CardBody>{children}</CardBody>
    </Card>
  );
}

export function Pager({ page, pageSize, total, hrefFor }: { page: number; pageSize: number; total: number; hrefFor: (page: number) => string }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages <= 1) return <p className="text-xs text-muted">{total} in total</p>;
  return (
    <nav aria-label="Pages" className="flex flex-wrap items-center justify-between gap-2 text-sm">
      <span className="text-muted">Showing {page * pageSize + 1}–{Math.min(total, (page + 1) * pageSize)} of {total} (totals above include every record)</span>
      <span className="flex gap-2">
        {page > 0 && <Link className="rounded-lg border border-line px-3 py-1.5 font-semibold text-navy hover:bg-ice" href={hrefFor(page - 1)}>Previous</Link>}
        {page < pages - 1 && <Link className="rounded-lg border border-line px-3 py-1.5 font-semibold text-navy hover:bg-ice" href={hrefFor(page + 1)}>Next</Link>}
      </span>
    </nav>
  );
}

export function DefinitionList({ items }: { items: { term: string; value: ReactNode }[] }) {
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
      {items.map((i) => (
        <div key={i.term} className="min-w-0">
          <dt className="text-xs font-semibold uppercase tracking-wide text-muted">{i.term}</dt>
          <dd className="mt-0.5 break-words text-sm text-ink">{i.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Timeline({ items, empty = "No history yet." }: { items: { id: string | number; title: string; note?: string | null; at: string }[]; empty?: string }) {
  if (items.length === 0) return <p className="text-sm text-muted">{empty}</p>;
  return (
    <ol className="space-y-3 border-l border-line pl-4">
      {items.map((i) => (
        <li key={i.id} className="relative">
          <span className="absolute -left-[21px] top-1.5 size-2.5 rounded-full bg-brand" aria-hidden />
          <p className="text-sm font-semibold text-navy">{i.title}</p>
          {i.note && <p className="text-sm text-ink">{i.note}</p>}
          <p className="text-xs text-muted">{i.at}</p>
        </li>
      ))}
    </ol>
  );
}

export function humanise(code: string): string {
  const s = code.replace(/_/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}
