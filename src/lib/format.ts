/**
 * Formatting helpers. Locale and time zone are fixed to en-GB / Europe/London
 * so that the server-rendered HTML and the browser render identical strings
 * (avoiding hydration mismatches) and so figures always read as UK business data.
 */

const LOCALE = "en-GB";
const TIME_ZONE = "Europe/London";

const gbpWhole = new Intl.NumberFormat(LOCALE, {
  style: "currency",
  currency: "GBP",
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});

const gbpPence = new Intl.NumberFormat(LOCALE, {
  style: "currency",
  currency: "GBP",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const integer = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 0 });

/**
 * Format an amount in pence as GBP. Whole-pound amounts are shown without
 * decimals (e.g. £12,450) unless `alwaysShowPence` is set; others show pence
 * (e.g. £517.50).
 */
export function formatPence(pence: number, options?: { alwaysShowPence?: boolean }): string {
  const pounds = pence / 100;
  if (!options?.alwaysShowPence && Number.isInteger(pounds)) return gbpWhole.format(pounds);
  return gbpPence.format(pounds);
}

export function formatNumber(value: number): string {
  return integer.format(value);
}

export function formatPercent(value: number): string {
  // Up to two decimal places, without trailing zeros: 10 -> "10%", 7.5 -> "7.5%".
  return `${Number(value.toFixed(2))}%`;
}

const dateFormatter = new Intl.DateTimeFormat(LOCALE, {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: TIME_ZONE,
});

const dateTimeFormatter = new Intl.DateTimeFormat(LOCALE, {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: TIME_ZONE,
});

/** "25 Nov 2026" */
export function formatDate(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "—" : dateFormatter.format(date);
}

/** "25 Nov 2026, 14:05" */
export function formatDateTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "—" : dateTimeFormatter.format(date);
}

/** Strip protocol and trailing slash for compact website display. */
export function displayUrl(url: string): string {
  return url.replace(/^https?:\/\//i, "").replace(/\/$/, "");
}
