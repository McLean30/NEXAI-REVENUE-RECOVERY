/*
 * CSV export with spreadsheet formula-injection protection: a cell that
 * starts with = + - @ tab or carriage return is prefixed with an apostrophe
 * so a spreadsheet shows it as text instead of running it.
 */

export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  let t = typeof value === "string" ? value : String(value);
  t = t.replace(/\r\n|\r|\n/g, " ");
  if (/^[=+\-@\t\r]/.test(t) && !(typeof value === "number")) t = `'${t}`;
  return /[",;]|^\s|\s$/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
}

export function toCsv(headers: string[], rows: unknown[][]): string {
  return [headers, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

/** Pence as a plain decimal for spreadsheets ("1234.50"); unknown stays blank. */
export function penceForCsv(pence: number | null | undefined): string {
  if (pence === null || pence === undefined) return "";
  const sign = pence < 0 ? "-" : "";
  const abs = Math.abs(pence);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

/** Safe download name: letters, digits, dash and underscore only. */
export function safeFileName(base: string, ext: string): string {
  const clean = base.normalize("NFKD").replace(/[^A-Za-z0-9_-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 80) || "export";
  return `${clean}.${ext}`;
}
