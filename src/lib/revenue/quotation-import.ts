/*
 * Quotation CSV import: heading recognition, mapping, UK date and currency
 * parsing, per-row issues and a downloadable error report. The browser only
 * prepares and previews rows; nrr_import_quotations() in the database does the
 * customer matching (same client only), duplicate handling and writes, all in
 * one transaction, and refuses a file it has already imported.
 */
import { normaliseEmail, isValidEmail, normalisePhone, parseUkDate, type DateOrder } from "@/lib/contacts/normalise";
import { parseGbpToPence } from "./money";
import { toCsv } from "./csv";

export const QUOTATION_FIELDS = [
  "reference", "customer_reference", "external_customer_ref", "enquiry_ref", "email", "mobile", "customer_name", "postcode",
  "service_category", "description", "proposed_work", "amount", "revised_amount", "vat_treatment", "issued_on", "expires_on",
  "status", "loss_reason", "objections", "previous_contact", "followup_attempts", "salesperson",
] as const;
export type QuotationField = (typeof QUOTATION_FIELDS)[number];

export const QUOTATION_FIELD_LABELS: Record<QuotationField, string> = {
  reference: "Quotation reference", customer_reference: "Customer reference (internal)", external_customer_ref: "Customer reference (external)",
  enquiry_ref: "Enquiry reference", email: "Email", mobile: "Mobile", customer_name: "Customer name (shown only, not matched)", postcode: "Postcode",
  service_category: "Service category", description: "Description", proposed_work: "Proposed work", amount: "Quoted amount (£)",
  revised_amount: "Revised amount (£)", vat_treatment: "VAT", issued_on: "Date issued", expires_on: "Expiry date", status: "Original status",
  loss_reason: "Loss reason", objections: "Objections", previous_contact: "Previous contact", followup_attempts: "Follow-up attempts", salesperson: "Salesperson",
};

const ALIASES: Record<QuotationField, string[]> = {
  reference: ["quote ref", "quote reference", "quotation ref", "quotation reference", "quote number", "quote no", "quotation number", "quote id", "estimate number", "estimate ref", "reference", "ref"],
  customer_reference: ["customer ref", "customer reference", "customer id", "customer number", "account number", "account ref", "client ref"],
  external_customer_ref: ["external ref", "external customer ref", "crm id", "crm ref", "external id"],
  enquiry_ref: ["enquiry ref", "enquiry reference", "enquiry id", "lead ref", "job ref"],
  email: ["email", "email address", "e-mail", "customer email"],
  mobile: ["mobile", "mobile number", "mobile phone", "phone", "telephone", "tel", "contact number", "phone number"],
  customer_name: ["customer", "customer name", "name", "full name", "client name"],
  postcode: ["postcode", "post code", "postal code", "zip"],
  service_category: ["service", "service category", "category", "job type", "work type", "trade"],
  description: ["description", "summary", "title", "quote description"],
  proposed_work: ["proposed work", "scope", "scope of work", "work details", "details"],
  amount: ["amount", "quote amount", "quoted amount", "value", "quote value", "total", "price", "quoted price", "total inc vat", "total ex vat"],
  revised_amount: ["revised amount", "revised price", "new price", "updated price", "revised value"],
  vat_treatment: ["vat", "vat treatment", "vat status", "inc vat", "includes vat"],
  issued_on: ["date issued", "issued", "issue date", "quote date", "date", "created", "sent date", "date sent"],
  expires_on: ["expiry", "expiry date", "expires", "valid until", "valid to", "expiration date"],
  status: ["status", "quote status", "outcome", "stage"],
  loss_reason: ["loss reason", "lost reason", "reason lost", "reason"],
  objections: ["objections", "objection", "concerns"],
  previous_contact: ["previous contact", "last contact", "contact history", "notes"],
  followup_attempts: ["follow ups", "follow-ups", "followups", "follow up attempts", "chases", "chase count"],
  salesperson: ["salesperson", "sales person", "estimator", "surveyor", "quoted by", "owner", "rep"],
};

const norm = (h: string) => h.toLowerCase().replace(/[_\-./()]+/g, " ").replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim();

/** Suggest a field for each heading. Exact alias matches first; each field is used once. */
export function suggestQuotationMapping(headers: string[]): (QuotationField | null)[] {
  const used = new Set<QuotationField>();
  const out: (QuotationField | null)[] = headers.map(() => null);
  // Pass 1: exact alias; pass 2: heading contains an alias of 4+ characters.
  for (const pass of [1, 2] as const) {
    headers.forEach((h, i) => {
      if (out[i]) return;
      const n = norm(h);
      for (const field of QUOTATION_FIELDS) {
        if (used.has(field)) continue;
        const hit = ALIASES[field].some((a) => (pass === 1 ? n === a : a.length >= 4 && (n.startsWith(`${a} `) || n.endsWith(` ${a}`) || n.includes(` ${a} `))));
        if (hit) { out[i] = field; used.add(field); return; }
      }
    });
  }
  return out;
}

export type QuotationIssue =
  | "missing_reference" | "invalid_amount" | "negative_amount" | "invalid_revised_amount" | "invalid_issue_date" | "future_issue_date"
  | "invalid_expiry_date" | "expiry_before_issue" | "invalid_email" | "invalid_mobile" | "unknown_status" | "unknown_vat" | "no_customer_identifier"
  | "duplicate_in_file" | "formula_text" | "price_expired";

export const QUOTATION_ISSUE_LABELS: Record<QuotationIssue, string> = {
  missing_reference: "No quotation reference (row skipped)",
  invalid_amount: "Amount isn't a valid £ value (kept as unknown)",
  negative_amount: "Amount is negative (kept as unknown)",
  invalid_revised_amount: "Revised amount isn't a valid £ value (ignored)",
  invalid_issue_date: "Issue date not recognised (left blank)",
  future_issue_date: "Issue date is in the future (left blank)",
  invalid_expiry_date: "Expiry date not recognised (left blank)",
  expiry_before_issue: "Expiry is before the issue date (left blank)",
  invalid_email: "Email address isn't valid (not used for matching)",
  invalid_mobile: "Phone number not recognised (not used for matching)",
  unknown_status: "Status not recognised (treated as outstanding)",
  unknown_vat: "VAT not recognised (treated as unknown)",
  no_customer_identifier: "No customer reference, email or mobile: needs manual matching",
  duplicate_in_file: "Same reference appears earlier in the file (row skipped)",
  formula_text: "A cell looks like a spreadsheet formula (left blank)",
  price_expired: "The price has expired: it must be reviewed before it's mentioned",
};

/** Issues that stop a row being imported at all. */
export const BLOCKING_ISSUES: QuotationIssue[] = ["missing_reference", "duplicate_in_file"];

export interface PreparedQuotationRow {
  row_number: number;
  reference: string | null;
  amount_pence: string | null;
  revised_amount_pence: string | null;
  issued_on: string | null;
  expires_on: string | null;
  email: string | null;
  mobile: string | null;
  customer_reference: string | null;
  external_customer_ref: string | null;
  enquiry_ref: string | null;
  postcode: string | null;
  service_category: string | null;
  description: string | null;
  proposed_work: string | null;
  vat_treatment: "inc_vat" | "ex_vat" | "no_vat" | null;
  status: "outstanding" | "accepted" | "declined" | "lost" | "expired" | "withdrawn" | "unknown" | null;
  loss_reason: string | null;
  objections: string | null;
  previous_contact: string | null;
  followup_attempts: string | null;
  salesperson: string | null;
  /** Display only: names are never used to match customers. */
  customer_name: string | null;
}

export interface PreparedRow {
  data: PreparedQuotationRow;
  issues: QuotationIssue[];
  blocked: boolean;
}

export interface PreparedImport {
  rows: PreparedRow[];
  importable: PreparedQuotationRow[];
  counts: { total: number; importable: number; blocked: number; withIssues: number; noIdentifier: number; expired: number; totalValuePence: number; unknownValue: number };
}

const STATUS_MAP: Record<string, PreparedQuotationRow["status"]> = {
  open: "outstanding", outstanding: "outstanding", pending: "outstanding", sent: "outstanding", quoted: "outstanding", awaiting: "outstanding", "awaiting response": "outstanding", "no response": "outstanding",
  accepted: "accepted", won: "accepted", approved: "accepted", booked: "accepted",
  declined: "declined", rejected: "declined", refused: "declined",
  lost: "lost", "went elsewhere": "lost", "lost to competitor": "lost",
  expired: "expired", lapsed: "expired",
  withdrawn: "withdrawn", cancelled: "withdrawn", canceled: "withdrawn",
  unknown: "unknown",
};

function parseVat(raw: string): PreparedQuotationRow["vat_treatment"] | "invalid" | null {
  const n = norm(raw);
  if (!n) return null;
  if (["inc", "inc vat", "including vat", "incl vat", "yes", "y", "gross", "inclusive"].includes(n)) return "inc_vat";
  if (["ex", "ex vat", "excluding vat", "excl vat", "plus vat", "net", "exclusive", "+vat", "vat"].includes(n)) return "ex_vat";
  if (["no vat", "none", "zero", "exempt", "not vat registered", "n/a", "na", "no", "n"].includes(n)) return "no_vat";
  return "invalid";
}

const isFormula = (v: string) => /^[=+@]/.test(v.trim()) || /^-[A-Za-z(]/.test(v.trim());
const text = (v: string | undefined, max: number) => {
  const t = (v ?? "").trim();
  return t ? t.slice(0, max) : null;
};

/**
 * Prepare rows for the database import. `today` is the London business date
 * (YYYY-MM-DD); dates are read day-first unless `dateOrder` says otherwise.
 */
export function prepareQuotationRows(
  headers: string[],
  rows: string[][],
  mapping: (QuotationField | null)[],
  options: { today: string; dateOrder?: DateOrder },
): PreparedImport {
  const col = new Map<QuotationField, number>();
  mapping.forEach((f, i) => { if (f && !col.has(f)) col.set(f, i); });
  const todayDate = new Date(`${options.today}T12:00:00Z`);
  const farFuture = new Date("2199-12-31T00:00:00Z");
  const seen = new Set<string>();
  const out: PreparedRow[] = [];

  rows.forEach((raw, index) => {
    const issues: QuotationIssue[] = [];
    const get = (f: QuotationField): string => {
      const i = col.get(f);
      if (i === undefined) return "";
      const v = (raw[i] ?? "").trim();
      if (v && isFormula(v) && f !== "mobile" && f !== "amount" && f !== "revised_amount") {
        if (!issues.includes("formula_text")) issues.push("formula_text");
        return "";
      }
      return v;
    };
    const reference = text(get("reference"), 100);
    if (!reference) issues.push("missing_reference");
    else if (seen.has(reference.toLowerCase())) issues.push("duplicate_in_file");
    else seen.add(reference.toLowerCase());

    const amount = parseGbpToPence(get("amount"));
    if (!amount.ok) issues.push(amount.reason === "negative_amount" ? "negative_amount" : "invalid_amount");
    const revised = parseGbpToPence(get("revised_amount"));
    if (!revised.ok) issues.push("invalid_revised_amount");

    let issued: string | null = null;
    const issuedRaw = get("issued_on");
    if (issuedRaw) {
      const p = parseUkDate(issuedRaw, todayDate, options.dateOrder ?? "dmy");
      if (p.ok) issued = p.value;
      else issues.push(p.reason === "future_date" ? "future_issue_date" : "invalid_issue_date");
    }
    let expires: string | null = null;
    const expiresRaw = get("expires_on");
    if (expiresRaw) {
      const p = parseUkDate(expiresRaw, farFuture, options.dateOrder ?? "dmy");
      if (p.ok) expires = p.value;
      else issues.push("invalid_expiry_date");
    }
    if (issued && expires && expires < issued) { issues.push("expiry_before_issue"); expires = null; }

    let email: string | null = null;
    const emailRaw = get("email");
    if (emailRaw) {
      const e = normaliseEmail(emailRaw);
      if (isValidEmail(e)) email = e; else issues.push("invalid_email");
    }
    let mobile: string | null = null;
    const mobileRaw = get("mobile");
    if (mobileRaw) {
      const p = normalisePhone(mobileRaw);
      if (p.ok && p.value) mobile = p.value; else issues.push("invalid_mobile");
    }
    const customerRef = text(get("customer_reference"), 100);
    const externalRef = text(get("external_customer_ref"), 100);
    if (!customerRef && !externalRef && !email && !mobile) issues.push("no_customer_identifier");

    const statusRaw = norm(get("status"));
    let status: PreparedQuotationRow["status"] = null;
    if (statusRaw) {
      status = STATUS_MAP[statusRaw] ?? null;
      if (!status) issues.push("unknown_status");
    }
    const vat = parseVat(get("vat_treatment"));
    if (vat === "invalid") issues.push("unknown_vat");
    if (status === "expired" || (expires && expires < options.today)) issues.push("price_expired");

    const attempts = get("followup_attempts");
    const postcode = get("postcode").toUpperCase().replace(/\s+/g, " ").trim();
    const data: PreparedQuotationRow = {
      row_number: index + 2,
      reference,
      amount_pence: amount.ok && amount.pence !== null ? String(amount.pence) : null,
      revised_amount_pence: revised.ok && revised.pence !== null ? String(revised.pence) : null,
      issued_on: issued,
      expires_on: expires,
      email,
      mobile,
      customer_reference: customerRef,
      external_customer_ref: externalRef,
      enquiry_ref: text(get("enquiry_ref"), 100),
      postcode: postcode.length >= 2 && postcode.length <= 10 ? postcode : null,
      service_category: text(get("service_category"), 120),
      description: text(get("description"), 500),
      proposed_work: text(get("proposed_work"), 2000),
      vat_treatment: vat === "invalid" ? null : vat,
      status,
      loss_reason: text(get("loss_reason"), 500),
      objections: text(get("objections"), 1000),
      previous_contact: text(get("previous_contact"), 1000),
      followup_attempts: /^\d{1,2}$/.test(attempts) ? attempts : null,
      salesperson: text(get("salesperson"), 120),
      customer_name: text(get("customer_name"), 200),
    };
    out.push({ data, issues, blocked: issues.some((i) => BLOCKING_ISSUES.includes(i)) });
  });

  const importable = out.filter((r) => !r.blocked).map((r) => r.data);
  return {
    rows: out,
    importable,
    counts: {
      total: out.length,
      importable: importable.length,
      blocked: out.filter((r) => r.blocked).length,
      withIssues: out.filter((r) => r.issues.length > 0).length,
      noIdentifier: out.filter((r) => r.issues.includes("no_customer_identifier")).length,
      expired: out.filter((r) => r.issues.includes("price_expired")).length,
      totalValuePence: importable.reduce((s, r) => s + (r.amount_pence ? Number(r.amount_pence) : 0), 0),
      unknownValue: importable.filter((r) => r.amount_pence === null).length,
    },
  };
}

/** The payload for nrr_import_quotations (customer name is display only and is not sent). */
export function toImportPayload(rows: PreparedQuotationRow[]): Omit<PreparedQuotationRow, "customer_name">[] {
  return rows.map((row) => {
    const rest: Partial<PreparedQuotationRow> = { ...row };
    delete rest.customer_name;
    return rest as Omit<PreparedQuotationRow, "customer_name">;
  });
}

/** Downloadable report of every row with an issue, plus the database's outcome when known. */
export function quotationErrorReport(prepared: PreparedImport, outcomes: { row: number; outcome: string }[] = []): string {
  const byRow = new Map(outcomes.map((o) => [o.row, o.outcome]));
  const rows = prepared.rows
    .filter((r) => r.issues.length > 0 || (byRow.get(r.data.row_number) ?? "created") !== "created")
    .map((r) => [r.data.row_number, r.data.reference ?? "", byRow.get(r.data.row_number) ?? (r.blocked ? "skipped" : "imported"),
      r.issues.map((i) => QUOTATION_ISSUE_LABELS[i]).join("; ")]);
  return toCsv(["Row", "Reference", "Outcome", "Issues"], rows);
}

/** SHA-256 of the file text (hex), used by the database to refuse a repeat import of the same file. */
export async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
