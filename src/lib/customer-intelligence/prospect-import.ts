/*
 * Prospect audit import: map a prospect's CSV columns to the few fields the
 * audit needs, and check them before anything is uploaded. The database
 * derives the stored fields again and discards contact details unless the
 * audit was created to keep them for an approved conversion.
 */

export const PROSPECT_FIELDS = ["first_name", "last_name", "full_name", "email", "mobile", "postcode", "last_date", "value", "service"] as const;
export type ProspectField = (typeof PROSPECT_FIELDS)[number];

export const PROSPECT_FIELD_LABELS: Record<ProspectField, string> = {
  first_name: "First name", last_name: "Last name", full_name: "Full name", email: "Email", mobile: "Mobile", postcode: "Postcode",
  last_date: "Last purchase or service date", value: "Total spend (£)", service: "Last service",
};

const HINTS: Record<ProspectField, RegExp> = {
  first_name: /^(first|fore|given)[ _-]?name$|^first$/i,
  last_name: /^(last|sur|family)[ _-]?name$|^surname$/i,
  full_name: /^(full[ _-]?)?name$|^customer([ _-]?name)?$|^contact$/i,
  email: /e-?mail/i,
  mobile: /mobile|cell|phone|tel/i,
  postcode: /post[ _-]?code|zip/i,
  last_date: /last.*(date|visit|service|purchase|job)|date/i,
  value: /spend|value|total|revenue|amount|lifetime/i,
  service: /service|job[ _-]?type|work|category/i,
};

/** Suggest a field for each header (each field used at most once). */
export function suggestProspectMapping(headers: string[]): (ProspectField | null)[] {
  const used = new Set<ProspectField>();
  return headers.map((h) => {
    const f = PROSPECT_FIELDS.find((k) => !used.has(k) && HINTS[k].test(h.trim()));
    if (f) used.add(f);
    return f ?? null;
  });
}

/** UK date (DD/MM/YYYY, D/M/YY) or ISO → ISO; null when it isn't a real date. */
export function parseUkDate(raw: string): string | null {
  const s = raw.trim();
  let y: number, m: number, d: number;
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  const uk = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(s);
  if (iso) { y = +iso[1]; m = +iso[2]; d = +iso[3]; }
  else if (uk) { d = +uk[1]; m = +uk[2]; y = uk[3].length === 2 ? 2000 + +uk[3] : +uk[3]; }
  else return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
}

export function normaliseUkMobile(raw: string): string | null {
  const s = raw.replace(/[^0-9+]/g, "");
  if (/^07\d{9}$/.test(s)) return `+44${s.slice(1)}`;
  if (/^\+447\d{9}$/.test(s)) return s;
  if (/^447\d{9}$/.test(s)) return `+${s}`;
  return null;
}

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export type ProspectIssue = "invalid_email" | "invalid_mobile" | "invalid_date" | "future_date" | "invalid_value" | "missing_name" | "no_contact" | "duplicate";

export const PROSPECT_ISSUE_LABELS: Record<ProspectIssue, string> = {
  invalid_email: "Email isn't valid", invalid_mobile: "Not a UK mobile", invalid_date: "Date not recognised", future_date: "Date is in the future",
  invalid_value: "Spend isn't an amount", missing_name: "No name", no_contact: "No email or mobile", duplicate: "Repeats an earlier row",
};

export interface PreparedProspectRow {
  row_number: number;
  first_name?: string;
  last_name?: string;
  email?: string;
  mobile?: string;
  postcode?: string;
  last_date?: string;
  value_pence?: string;
  service?: string;
  issues: ProspectIssue[];
}

/** Prepare rows for upload (and for the preview). Values the server would reject are sent as given so it records the issue. */
export function prepareProspectRows(rows: string[][], mapping: (ProspectField | null)[], today: string): { rows: PreparedProspectRow[]; issues: Record<ProspectIssue, number> } {
  const counts = Object.fromEntries(Object.keys(PROSPECT_ISSUE_LABELS).map((k) => [k, 0])) as Record<ProspectIssue, number>;
  const seen = new Set<string>();
  const out = rows.map((cells, i) => {
    const get = (f: ProspectField) => { const idx = mapping.indexOf(f); return idx >= 0 ? (cells[idx] ?? "").trim() : ""; };
    let first = get("first_name");
    let last = get("last_name");
    const full = get("full_name");
    if (!first && !last && full) { const parts = full.split(/\s+/); first = parts[0] ?? ""; last = parts.slice(1).join(" "); }
    const email = get("email").toLowerCase();
    const mobileRaw = get("mobile");
    const mobile = mobileRaw ? normaliseUkMobile(mobileRaw) : null;
    const dateRaw = get("last_date");
    const date = dateRaw ? parseUkDate(dateRaw) : null;
    const valueRaw = get("value").replace(/[£,\s]/g, "");
    const value = valueRaw === "" ? null : /^\d+(\.\d{1,2})?$/.test(valueRaw) ? String(Math.round(Number(valueRaw) * 100)) : "invalid";
    const issues: ProspectIssue[] = [];
    if (email && !EMAIL.test(email)) issues.push("invalid_email");
    if (mobileRaw && !mobile) issues.push("invalid_mobile");
    if (dateRaw && !date) issues.push("invalid_date");
    if (date && date > today) issues.push("future_date");
    if (value === "invalid") issues.push("invalid_value");
    if (!first && !last) issues.push("missing_name");
    const okEmail = email && EMAIL.test(email) ? email : null;
    if (!okEmail && !mobile) issues.push("no_contact");
    const key = okEmail ?? mobile;
    if (key) { if (seen.has(key)) issues.push("duplicate"); else seen.add(key); }
    for (const x of issues) counts[x] += 1;
    const row: PreparedProspectRow = { row_number: i + 1, issues };
    if (first) row.first_name = first.slice(0, 200);
    if (last) row.last_name = last.slice(0, 200);
    if (email) row.email = email.slice(0, 320);
    if (mobileRaw) row.mobile = (mobile ?? mobileRaw).slice(0, 40);
    const pc = get("postcode");
    if (pc) row.postcode = pc.toUpperCase().slice(0, 20);
    if (dateRaw) row.last_date = (date ?? dateRaw).slice(0, 20);
    if (value !== null) row.value_pence = value === "invalid" ? valueRaw.slice(0, 20) : value;
    const svc = get("service");
    if (svc) row.service = svc.slice(0, 200);
    return row;
  });
  return { rows: out, issues: counts };
}

/** Payload for the server (issues are recalculated there). */
export function toProspectPayload(rows: PreparedProspectRow[]) {
  return rows.map((row) => {
    const r: Partial<PreparedProspectRow> = { ...row };
    delete r.issues;
    return r as Omit<PreparedProspectRow, "issues">;
  });
}

export const AGGREGATE_FIELDS: { key: string; label: string; money?: boolean }[] = [
  { key: "total", label: "Customer records" },
  { key: "duplicates", label: "Known duplicates" },
  { key: "with_email", label: "With an email" },
  { key: "with_mobile", label: "With a mobile" },
  { key: "with_both", label: "With both" },
  { key: "with_postcode", label: "With a postcode" },
  { key: "with_history", label: "With a last purchase date" },
  { key: "active_12m", label: "Active in the last 12 months" },
  { key: "dormant_12_24m", label: "Dormant 12–24 months" },
  { key: "dormant_24m_plus", label: "Dormant over 24 months" },
  { key: "repeat_customers", label: "Repeat customers" },
  { key: "value_known", label: "With spend recorded" },
  { key: "average_value_pence", label: "Average spend (£)", money: true },
  { key: "outstanding_quotes", label: "Outstanding quotations" },
  { key: "outstanding_quote_value_pence", label: "Outstanding quotation value (£)", money: true },
];
