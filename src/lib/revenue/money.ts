/*
 * Money helpers for Revenue Intelligence. All amounts are integer GBP pence;
 * null means "unknown" and is never shown or summed as £0. Percentages are
 * integer basis points (1000 = 10.00%). The database is authoritative for
 * every stored figure; these mirror its rules for previews and display.
 */

export type ParsedMoney = { ok: true; pence: number | null } | { ok: false; reason: "invalid_amount" | "negative_amount" | "too_large" };

const MAX_PENCE = 100_000_000_000; // £1bn: guards against pasted account numbers.

/**
 * Parse a GBP amount as written in spreadsheets: "£1,234.56", "1234.5",
 * "1 234", "GBP 99", "(250.00)" (negative), "£1.2k" is rejected. Returns
 * null for blank. Never rounds silently beyond pence: "12.345" is invalid.
 */
export function parseGbpToPence(raw: string | number | null | undefined, options: { allowNegative?: boolean } = {}): ParsedMoney {
  if (raw === null || raw === undefined) return { ok: true, pence: null };
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) return { ok: false, reason: "invalid_amount" };
    return parseGbpToPence(raw.toFixed(2), options);
  }
  let s = raw.trim();
  if (!s || s === "-" || /^(n\/?a|unknown|tbc)$/i.test(s)) return { ok: true, pence: null };
  let negative = false;
  if (/^\(.*\)$/.test(s)) { negative = true; s = s.slice(1, -1).trim(); }
  if (s.startsWith("-")) { negative = true; s = s.slice(1).trim(); }
  s = s.replace(/^(gbp|£)\s*/i, "").replace(/\s*(gbp)$/i, "");
  if (s.startsWith("-")) { negative = true; s = s.slice(1).trim(); }
  // Thousands separators: commas or spaces between groups of three digits.
  if (!/^\d{1,3}([, ]\d{3})*(\.\d{1,2})?$|^\d+(\.\d{1,2})?$/.test(s)) return { ok: false, reason: "invalid_amount" };
  const [pounds, pence = ""] = s.replace(/[, ]/g, "").split(".");
  const value = Number(pounds) * 100 + Number(pence.padEnd(2, "0"));
  if (!Number.isSafeInteger(value) || value > MAX_PENCE) return { ok: false, reason: "too_large" };
  if (negative && !options.allowNegative) return { ok: false, reason: "negative_amount" };
  return { ok: true, pence: negative ? -value : value };
}

/** Commission on an amount: sign × floor((|amount| × bps + 5000) / 10000) — round half up, as the database does. */
export function pctOfBps(amountPence: number, bps: number): number {
  if (!Number.isSafeInteger(amountPence) || !Number.isInteger(bps)) throw new Error("Integer pence and basis points only");
  const abs = Math.abs(amountPence);
  const result = Math.floor((abs * bps + 5000) / 10000);
  return amountPence < 0 ? -result : result;
}

/** "10%" / "12.5%" from basis points. */
export function formatBps(bps: number): string {
  return `${Number((bps / 100).toFixed(2))}%`;
}

/** Parse "10", "10%", "12.5 %" into basis points (integer). Returns null for invalid. */
export function parsePercentToBps(raw: string): number | null {
  const m = raw.trim().replace(/\s*%$/, "").match(/^(\d{1,2})(?:\.(\d{1,2}))?$/);
  if (!m) return null;
  const bps = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  return bps <= 5000 ? bps : null;
}

/** Sum that stays unknown if any part is unknown (for figures where a missing part would mislead). */
export function sumKnown(values: (number | null)[]): number | null {
  let total = 0;
  for (const v of values) {
    if (v === null) return null;
    total += v;
  }
  return total;
}

const gbp = new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const gbpWhole = new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP", maximumFractionDigits: 0 });

/** £ formatting that keeps "unknown" distinct from £0. */
export function formatMoney(pence: number | null | undefined, options: { whole?: boolean; unknown?: string } = {}): string {
  if (pence === null || pence === undefined) return options.unknown ?? "Not recorded";
  if (options.whole && pence % 100 === 0) return gbpWhole.format(pence / 100);
  return gbp.format(pence / 100);
}
