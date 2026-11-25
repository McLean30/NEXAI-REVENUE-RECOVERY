import { z } from "zod";
import { CONTACT_FIELDS, FIELD_BY_KEY, MAX_ADDITIONAL_FIELDS, type ColumnTarget, type ContactFieldKey } from "./fields";
import { isValidEmail, normaliseEmail, parseConsentSignal, parseUkDate, splitFullName } from "./normalise";

/** A validated, normalised row as sent to the database import function. */
export interface ContactImportRow {
  row_number: number;
  email: string;
  first_name: string | null;
  last_name: string | null;
  customer_reference: string | null;
  phone: string | null;
  previous_service: string | null;
  previous_category: string | null;
  customer_type: string | null;
  last_purchase_date: string | null;
  notes: string | null;
  additional_fields: Record<string, string>;
  eligibility_status: "unknown" | "pending_review" | "consent_recorded" | "soft_opt_in_recorded" | "ineligible";
  permission_basis: "not_recorded" | "consent" | "soft_opt_in";
  consent_date: string | null;
  consent_source: string | null;
  marketing_preference: string | null;
  opt_out_exercised: boolean | null;
  last_marketing_contact_at: string | null;
  suppress_reason: "unsubscribed" | "marketing_objection" | null;
}

export type IssueCode =
  | "missing_email"
  | "invalid_email"
  | "duplicate_in_file"
  | "invalid_date"
  | "future_date"
  | "value_too_long"
  | "unrecognised_consent"
  | "consent_without_evidence"
  | "soft_opt_in_needs_review"
  | "opt_out_recorded"
  | "additional_fields_limit";

export const ISSUE_LABELS: Record<IssueCode, string> = {
  missing_email: "No email address",
  invalid_email: "Email address is not valid",
  duplicate_in_file: "Same email appears earlier in this file",
  invalid_date: "Date not recognised (left blank)",
  future_date: "Date is in the future (left blank)",
  value_too_long: "Value too long (left blank)",
  unrecognised_consent: "Consent value not recognised — treated as unknown, needs review",
  consent_without_evidence: "Consent stated but no consent date or source — needs review",
  soft_opt_in_needs_review: "Soft opt-in stated — needs review of opt-out and similar-products evidence",
  opt_out_recorded: "Customer has opted out — will be suppressed",
  additional_fields_limit: "Too many additional columns — extras not kept",
};

export type RowStatus = "valid" | "review" | "duplicate" | "rejected";

export interface RowIssue {
  row: number;
  field: ContactFieldKey | "row";
  code: IssueCode;
}

export interface ValidatedRow {
  rowNumber: number;
  status: RowStatus;
  record: ContactImportRow | null;
  issues: RowIssue[];
}

export interface ValidationSummary {
  totalRows: number;
  valid: number;
  review: number;
  duplicate: number;
  rejected: number;
  blankRowsSkipped: number;
  optOuts: number;
  consentRecorded: number;
  unknownEligibility: number;
}

/** Issues that make a row need human review (the row can still be imported). */
const REVIEW_CODES = new Set<IssueCode>([
  "invalid_date", "future_date", "value_too_long", "unrecognised_consent", "consent_without_evidence",
  "soft_opt_in_needs_review", "additional_fields_limit",
]);

/**
 * Validate parsed CSV rows against the confirmed column mapping.
 * `dataRows` excludes the header row; row numbers are reported as spreadsheet
 * rows (header = row 1).
 */
export function validateRows(headers: string[], dataRows: string[][], mapping: ColumnTarget[], today = new Date()) {
  const seen = new Set<string>();
  const out: ValidatedRow[] = [];
  const summary: ValidationSummary = {
    totalRows: 0, valid: 0, review: 0, duplicate: 0, rejected: 0, blankRowsSkipped: 0, optOuts: 0, consentRecorded: 0, unknownEligibility: 0,
  };
  const colFor = (key: ContactFieldKey) => mapping.indexOf(key);
  const cols = Object.fromEntries(CONTACT_FIELDS.map((f) => [f.key, colFor(f.key)])) as Record<ContactFieldKey, number>;
  const additionalCols = mapping.map((t, i) => (t === "__additional" ? i : -1)).filter((i) => i >= 0);

  dataRows.forEach((cells, idx) => {
    const rowNumber = idx + 2;
    if (cells.every((c) => !c || !c.trim())) {
      summary.blankRowsSkipped++;
      return;
    }
    summary.totalRows++;
    const issues: RowIssue[] = [];
    const cell = (key: ContactFieldKey) => (cols[key] >= 0 ? (cells[cols[key]] ?? "").trim() : "");
    const text = (key: ContactFieldKey, max = FIELD_BY_KEY[key].maxLength ?? 300): string | null => {
      const v = cell(key);
      if (!v) return null;
      if (v.length > max) {
        issues.push({ row: rowNumber, field: key, code: "value_too_long" });
        return null;
      }
      return v;
    };
    const date = (key: ContactFieldKey): string | null => {
      const parsed = parseUkDate(cell(key), today);
      if (parsed.ok) return parsed.value;
      issues.push({ row: rowNumber, field: key, code: parsed.reason });
      return null;
    };

    // Email (required)
    const rawEmail = cell("email");
    if (!rawEmail) {
      out.push({ rowNumber, status: "rejected", record: null, issues: [{ row: rowNumber, field: "email", code: "missing_email" }] });
      summary.rejected++;
      return;
    }
    const email = normaliseEmail(rawEmail);
    if (!isValidEmail(email)) {
      out.push({ rowNumber, status: "rejected", record: null, issues: [{ row: rowNumber, field: "email", code: "invalid_email" }] });
      summary.rejected++;
      return;
    }
    if (seen.has(email)) {
      out.push({ rowNumber, status: "duplicate", record: null, issues: [{ row: rowNumber, field: "email", code: "duplicate_in_file" }] });
      summary.duplicate++;
      return;
    }
    seen.add(email);

    // Names
    let first = text("first_name");
    let last = text("last_name");
    if (cols.full_name >= 0) {
      const full = text("full_name");
      if (full) ({ first, last } = splitFullName(full));
      if (first && first.length > 100) { issues.push({ row: rowNumber, field: "full_name", code: "value_too_long" }); first = null; }
      if (last && last.length > 100) { issues.push({ row: rowNumber, field: "full_name", code: "value_too_long" }); last = null; }
    }

    // Marketing eligibility — conservative, never "verified" from a file.
    const consentDate = date("consent_date");
    const consentSource = text("consent_source");
    const signal = parseConsentSignal(cell("marketing_consent"));
    let eligibility: ContactImportRow["eligibility_status"] = "unknown";
    let basis: ContactImportRow["permission_basis"] = "not_recorded";
    let optOut: boolean | null = null;
    let suppress: ContactImportRow["suppress_reason"] = null;
    switch (signal) {
      case "consent":
        basis = "consent";
        if (consentDate || consentSource) {
          eligibility = "consent_recorded";
        } else {
          eligibility = "pending_review";
          issues.push({ row: rowNumber, field: "marketing_consent", code: "consent_without_evidence" });
        }
        break;
      case "soft_opt_in":
        basis = "soft_opt_in";
        eligibility = "pending_review";
        issues.push({ row: rowNumber, field: "marketing_consent", code: "soft_opt_in_needs_review" });
        break;
      case "unsubscribed":
      case "objected":
        eligibility = "ineligible";
        optOut = true;
        suppress = signal === "unsubscribed" ? "unsubscribed" : "marketing_objection";
        issues.push({ row: rowNumber, field: "marketing_consent", code: "opt_out_recorded" });
        break;
      case "unrecognised":
        eligibility = "pending_review";
        issues.push({ row: rowNumber, field: "marketing_consent", code: "unrecognised_consent" });
        break;
    }

    const additional: Record<string, string> = {};
    let kept = 0;
    for (const i of additionalCols) {
      const v = (cells[i] ?? "").trim();
      if (!v) continue;
      if (kept >= MAX_ADDITIONAL_FIELDS) {
        issues.push({ row: rowNumber, field: "row", code: "additional_fields_limit" });
        break;
      }
      if (v.length > 500) {
        issues.push({ row: rowNumber, field: "row", code: "value_too_long" });
        continue;
      }
      additional[(headers[i] ?? `Column ${i + 1}`).trim().slice(0, 80)] = v;
      kept++;
    }

    const record: ContactImportRow = {
      row_number: rowNumber,
      email,
      first_name: first,
      last_name: last,
      customer_reference: text("customer_reference"),
      phone: text("phone"),
      previous_service: text("previous_service"),
      previous_category: text("previous_category"),
      customer_type: text("customer_type"),
      last_purchase_date: date("last_purchase_date"),
      notes: text("notes"),
      additional_fields: additional,
      eligibility_status: eligibility,
      permission_basis: basis,
      consent_date: consentDate,
      consent_source: consentSource,
      marketing_preference: text("marketing_preference"),
      opt_out_exercised: optOut,
      last_marketing_contact_at: date("last_marketing_contact_date"),
      suppress_reason: suppress,
    };
    const status: RowStatus = issues.some((i) => REVIEW_CODES.has(i.code)) ? "review" : "valid";
    if (status === "review") summary.review++;
    else summary.valid++;
    if (suppress) summary.optOuts++;
    if (eligibility === "consent_recorded") summary.consentRecorded++;
    if (eligibility === "unknown") summary.unknownEligibility++;
    out.push({ rowNumber, status, record, issues });
  });

  return { rows: out, summary };
}

/* ------------------------------------------------------------------------- */
/* Server-side re-validation: the browser's output is never trusted.         */
/* ------------------------------------------------------------------------- */

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((v) => parseUkDate(v).ok, "Invalid or future date")
  .nullable();
const optText = (max: number) => z.string().trim().min(1).max(max).nullable();

export const contactImportRowSchema = z
  .object({
    row_number: z.number().int().min(2).max(10_001),
    email: z.string().max(254).refine((e) => e === normaliseEmail(e) && isValidEmail(e), "Invalid email"),
    first_name: optText(100),
    last_name: optText(100),
    customer_reference: optText(100),
    phone: optText(40),
    previous_service: optText(200),
    previous_category: optText(120),
    customer_type: optText(60),
    last_purchase_date: isoDate,
    notes: optText(2000),
    additional_fields: z.record(z.string().max(80), z.string().max(500)).refine((o) => Object.keys(o).length <= MAX_ADDITIONAL_FIELDS),
    eligibility_status: z.enum(["unknown", "pending_review", "consent_recorded", "soft_opt_in_recorded", "ineligible"]),
    permission_basis: z.enum(["not_recorded", "consent", "soft_opt_in"]),
    consent_date: isoDate,
    consent_source: optText(300),
    marketing_preference: optText(300),
    opt_out_exercised: z.boolean().nullable(),
    last_marketing_contact_at: isoDate,
    suppress_reason: z.enum(["unsubscribed", "marketing_objection"]).nullable(),
  })
  .strict()
  // Evidence rules re-applied on the server: "recorded" states need evidence,
  // and an opt-out always means ineligible.
  .transform((r) => {
    if (r.eligibility_status === "consent_recorded" && !(r.consent_date || r.consent_source)) r.eligibility_status = "pending_review";
    if (r.eligibility_status === "soft_opt_in_recorded") r.eligibility_status = "pending_review";
    if (r.suppress_reason || r.opt_out_exercised) {
      r.eligibility_status = "ineligible";
      r.opt_out_exercised = true;
    }
    return r;
  });

export const importBatchSchema = z.array(contactImportRowSchema).min(1).max(500);
