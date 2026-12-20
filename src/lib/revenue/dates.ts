/*
 * Europe/London business dates. Reporting periods are whole London calendar
 * days; the database converts them to instants (BST/GMT handled there).
 */

const londonDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" });

/** YYYY-MM-DD for an instant, in London. */
export function londonIsoDate(instant: Date): string {
  return londonDate.format(instant);
}

function parts(iso: string): [number, number, number] {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) throw new Error(`Invalid date ${iso}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function fmt(y: number, m: number, d: number): string {
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export function addDays(iso: string, days: number): string {
  const [y, m, d] = parts(iso);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return fmt(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

export function daysBetweenInclusive(from: string, to: string): number {
  const [y1, m1, d1] = parts(from);
  const [y2, m2, d2] = parts(to);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86_400_000) + 1;
}

export function monthBounds(iso: string): { from: string; to: string } {
  const [y, m] = parts(iso);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: fmt(y, m, 1), to: fmt(y, m, last) };
}

export function isWholeMonths(from: string, to: string): boolean {
  return monthBounds(from).from === from && monthBounds(to).to === to;
}

/** The comparison period: previous whole months for month ranges, otherwise the same number of days immediately before. Mirrors the database. */
export function previousPeriod(from: string, to: string): { from: string; to: string } {
  if (isWholeMonths(from, to)) {
    const [y1, m1] = parts(from);
    const [y2, m2] = parts(to);
    const months = (y2 - y1) * 12 + (m2 - m1) + 1;
    const start = new Date(Date.UTC(y1, m1 - 1 - months, 1));
    return { from: fmt(start.getUTCFullYear(), start.getUTCMonth() + 1, 1), to: addDays(from, -1) };
  }
  const days = daysBetweenInclusive(from, to);
  return { from: addDays(from, -days), to: addDays(from, -1) };
}

export type PeriodPreset = "this_month" | "last_month" | "last_30" | "last_90" | "this_quarter" | "year_to_date";

export function presetRange(preset: PeriodPreset, today: string): { from: string; to: string } {
  const [y, m] = parts(today);
  switch (preset) {
    case "this_month": return { from: fmt(y, m, 1), to: today };
    case "last_month": return monthBounds(fmt(m === 1 ? y - 1 : y, m === 1 ? 12 : m - 1, 1));
    case "last_30": return { from: addDays(today, -29), to: today };
    case "last_90": return { from: addDays(today, -89), to: today };
    case "this_quarter": return { from: fmt(y, Math.floor((m - 1) / 3) * 3 + 1, 1), to: today };
    case "year_to_date": return { from: fmt(y, 1, 1), to: today };
  }
}

export function isIsoDate(v: unknown): v is string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const [y, m, d] = parts(v);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

const longDate = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const monthYear = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });

export function formatBusinessDate(iso: string): string {
  const [y, m, d] = parts(iso);
  return longDate.format(new Date(Date.UTC(y, m - 1, d)));
}

export function formatPeriod(from: string, to: string): string {
  if (isWholeMonths(from, to) && from.slice(0, 7) === to.slice(0, 7)) {
    const [y, m] = parts(from);
    return monthYear.format(new Date(Date.UTC(y, m - 1, 1)));
  }
  return `${formatBusinessDate(from)} to ${formatBusinessDate(to)}`;
}

/** Today's London business date (server-side helper). */
export function londonToday(): string {
  return londonIsoDate(new Date());
}

/** Resolve page filters from search params with safe defaults. */
export function resolvePeriod(params: { from?: string | string[]; to?: string | string[]; period?: string | string[] }, today: string, fallback: PeriodPreset = "this_month"): { from: string; to: string; preset: PeriodPreset | "custom" } {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const from = one(params.from);
  const to = one(params.to);
  if (isIsoDate(from) && isIsoDate(to) && from <= to && daysBetweenInclusive(from, to) <= 400) return { from, to, preset: "custom" };
  const preset = one(params.period);
  const p: PeriodPreset = (["this_month", "last_month", "last_30", "last_90", "this_quarter", "year_to_date"] as const).find((x) => x === preset) ?? fallback;
  return { ...presetRange(p, today), preset: p };
}

export const PERIOD_LABELS: Record<PeriodPreset, string> = {
  this_month: "This month", last_month: "Last month", last_30: "Last 30 days", last_90: "Last 90 days", this_quarter: "This quarter", year_to_date: "Year to date",
};
