import { z } from "zod";
import { CONTACT_FIELDS, FIELD_BY_KEY, MAX_ADDITIONAL_FIELDS, type ColumnTarget, type ContactFieldKey } from "./fields";
import {
  isValidEmail, nameKey, normaliseEmail, normalisePhone, parseConsentSignal, parseMoneyToPence, parseUkDate, splitFullName, type DateOrder,
} from "./normalise";

/** A validated, normalised row as sent to the database import function. */
export interface ContactImportRow {
  row_number: number;
  /** Null for phone-only customers. */
  email: string | null;
  first_name: string | null;
  last_name: string | null;
  customer_reference: string | null;
  /** International format, e.g. +447700900123. */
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
  /** SMS-capable mobile (E.164) from a dedicated mobile column. */
  mobile: string | null;
  /** SMS marketing eligibility: never verified from a file. */
  sms_eligibility_status: "unknown" | "pending_review" | "consent_recorded" | "ineligible";
  sms_consent_date: string | null;
  sms_opt_out: boolean;
  postcode: string | null;
  next_service_due: string | null;
  /** Completed-service history (verified source for personalised messages). */
  last_completed_service: string | null;
  last_service_date: string | null;
  /** Known historical value in pence; null = unknown (never 0 for unknown). */
  historical_value_pence: number | null;
  quote_refs: string[];
}

export type IssueCode =
  | "missing_email"
  | "missing_contact_details"
  | "invalid_email"
  | "phone_only"
  | "invalid_phone"
  | "missing_name"
  | "duplicate_in_file"
  | "duplicate_conflict"
  | "duplicate_reference"
  | "suspected_duplicate"
  | "invalid_date"
  | "future_date"
  | "value_too_long"
  | "formula_text"
  | "unrecognised_consent"
  | "consent_without_evidence"
  | "soft_opt_in_needs_review"
  | "opt_out_recorded"
  | "opt_out_without_email"
  | "additional_fields_limit"
  | "invalid_mobile"
  | "not_a_mobile"
  | "mobile_only"
  | "sms_consent_without_evidence"
  | "sms_consent_needs_review"
  | "sms_opt_out_recorded"
  | "sms_opt_out_without_mobile"
  | "invalid_postcode"
  | "invalid_value";

export const ISSUE_LABELS: Record<IssueCode, string> = {
  missing_email: "No email address",
  missing_contact_details: "No email address or telephone number",
  invalid_email: "Email address is not valid (left blank)",
  phone_only: "No email address: stored with telephone only, can't be emailed",
  invalid_phone: "Telephone number not recognised (left blank)",
  missing_name: "No customer name",
  duplicate_in_file: "Same customer appears earlier in this file",
  duplicate_conflict: "Repeated customer has different details from the earlier row (earlier row kept)",
  duplicate_reference: "Customer reference is also used by another row with a different email",
  suspected_duplicate: "Possibly the same person as an earlier row (same name and phone or reference)",
  invalid_date: "Date not recognised (left blank)",
  future_date: "Date is in the future (left blank)",
  value_too_long: "Value too long (left blank)",
  formula_text: "Looks like a spreadsheet formula (left blank)",
  unrecognised_consent: "Consent value not recognised: treated as unknown, needs review",
  consent_without_evidence: "Consent stated but no consent date or source: needs review",
  soft_opt_in_needs_review: "Soft opt-in stated: needs review of opt-out and similar-products evidence",
  opt_out_recorded: "Customer has opted out: will be suppressed",
  opt_out_without_email: "Opted out but has no email to suppress: marked ineligible",
  additional_fields_limit: "Too many additional columns: extras not kept",
  invalid_mobile: "Mobile number not recognised (left blank)",
  not_a_mobile: "Number in the mobile column is not a mobile: kept as the telephone number, can't receive SMS",
  mobile_only: "No email address: stored with a mobile only, can't be emailed",
  sms_consent_without_evidence: "SMS consent stated but no SMS consent date: needs review",
  sms_consent_needs_review: "SMS permission value needs review before any text is sent",
  sms_opt_out_recorded: "Customer has opted out of SMS: the mobile will be suppressed for SMS",
  sms_opt_out_without_mobile: "Opted out of SMS but has no mobile to suppress: marked not eligible for SMS",
  invalid_postcode: "Postcode not recognised (left blank)",
  invalid_value: "Customer value not recognised (left blank, shown as unknown)",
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
  /** Row number of the earlier row this one may duplicate (suspected duplicates only). */
  duplicateOf?: number;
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
  // Database health report (actual counts from the validated rows)
  missingEmail: number;
  missingPhone: number;
  missingName: number;
  phoneOnly: number;
  invalidEmail: number;
  invalidPhone: number;
  withPurchaseHistory: number;
  withMobile: number;
  invalidMobile: number;
  mobileOnly: number;
  smsOptOuts: number;
  suspectedDuplicates: number;
  duplicateReferences: number;
  conflictingDuplicates: number;
  formulaValues: number;
  segments: { label: string; count: number }[];
}

export interface ValidateOptions {
  /** How to read numeric dates like 03/04/2025. Required by the wizard when a file has ambiguous dates. */
  dateOrder?: DateOrder;
}

/** Issues that make a row need human review (the row can still be imported). */
const REVIEW_CODES = new Set<IssueCode>([
  "invalid_date", "future_date", "value_too_long", "unrecognised_consent", "consent_without_evidence",
  "soft_opt_in_needs_review", "additional_fields_limit", "invalid_email", "phone_only", "invalid_phone",
  "duplicate_reference", "suspected_duplicate", "formula_text", "opt_out_without_email",
  "invalid_mobile", "not_a_mobile", "mobile_only", "sms_consent_without_evidence", "sms_consent_needs_review", "sms_opt_out_without_mobile",
  "invalid_postcode", "invalid_value",
]);

const FAR_FUTURE = new Date(Date.UTC(9999, 0, 1));
const UK_POSTCODE = /^([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})$/;

/** Upper-case a postcode; UK postcodes get their standard single space. */
export function normalisePostcode(raw: string): string | null {
  const s = raw.trim().toUpperCase().replace(/\s+/g, " ");
  if (!s) return null;
  const uk = s.match(UK_POSTCODE);
  if (uk) return `${uk[1]} ${uk[2]}`;
  return /^[A-Z0-9][A-Z0-9 -]{1,9}$/.test(s) ? s : null;
}

/** A cell starting with "=" is formula text exported as a value; never stored. */
const looksLikeFormula = (v: string) => /^=/.test(v);

/**
 * Validate parsed rows against the confirmed column mapping. Nothing is
 * guessed or invented: unreadable values are left blank and flagged.
 * `dataRows` excludes the header row; row numbers are reported as spreadsheet
 * rows (header = row 1, or `headerRow + 1` when the header isn't the first row).
 */
export function validateRows(
  headers: string[],
  dataRows: string[][],
  mapping: ColumnTarget[],
  today = new Date(),
  options: ValidateOptions & { firstDataRow?: number } = {},
) {
  const order = options.dateOrder ?? "dmy";
  const firstRow = options.firstDataRow ?? 2;
  const seenEmail = new Map<string, number>();
  const seenPhoneOnly = new Map<string, number>();
  const seenMobileOnly = new Map<string, number>();
  const refOwner = new Map<string, { row: number; email: string | null }>();
  const nameIndex = new Map<string, { row: number; phone: string | null; mobile: string | null; ref: string | null }[]>();
  const firstRecord = new Map<number, ContactImportRow>();
  const segmentCounts = new Map<string, number>();
  const out: ValidatedRow[] = [];
  const summary: ValidationSummary = {
    totalRows: 0, valid: 0, review: 0, duplicate: 0, rejected: 0, blankRowsSkipped: 0, optOuts: 0, consentRecorded: 0, unknownEligibility: 0,
    missingEmail: 0, missingPhone: 0, missingName: 0, phoneOnly: 0, invalidEmail: 0, invalidPhone: 0, withPurchaseHistory: 0,
    withMobile: 0, invalidMobile: 0, mobileOnly: 0, smsOptOuts: 0,
    suspectedDuplicates: 0, duplicateReferences: 0, conflictingDuplicates: 0, formulaValues: 0, segments: [],
  };
  const colFor = (key: ContactFieldKey) => mapping.indexOf(key);
  const cols = Object.fromEntries(CONTACT_FIELDS.map((f) => [f.key, colFor(f.key)])) as Record<ContactFieldKey, number>;
  const additionalCols = mapping.map((t, i) => (t === "__additional" ? i : -1)).filter((i) => i >= 0);

  dataRows.forEach((cells, idx) => {
    const rowNumber = idx + firstRow;
    if (cells.every((c) => !c || !String(c).trim())) {
      summary.blankRowsSkipped++;
      return;
    }
    summary.totalRows++;
    const issues: RowIssue[] = [];
    const cell = (key: ContactFieldKey) => (cols[key] >= 0 ? String(cells[cols[key]] ?? "").trim() : "");
    const text = (key: ContactFieldKey, max = FIELD_BY_KEY[key].maxLength ?? 300): string | null => {
      const v = cell(key);
      if (!v) return null;
      if (looksLikeFormula(v)) {
        issues.push({ row: rowNumber, field: key, code: "formula_text" });
        summary.formulaValues++;
        return null;
      }
      if (v.length > max) {
        issues.push({ row: rowNumber, field: key, code: "value_too_long" });
        return null;
      }
      return v;
    };
    const date = (key: ContactFieldKey): string | null => {
      const parsed = parseUkDate(cell(key), today, order);
      if (parsed.ok) return parsed.value;
      issues.push({ row: rowNumber, field: key, code: parsed.reason });
      return null;
    };
    const reject = (code: IssueCode) => {
      out.push({ rowNumber, status: "rejected", record: null, issues: [{ row: rowNumber, field: "email", code }] });
      summary.rejected++;
    };

    // Contact details: an email, or failing that a telephone number.
    const rawEmail = cell("email");
    const email = rawEmail ? normaliseEmail(rawEmail) : "";
    const emailOk = Boolean(email) && isValidEmail(email);
    const phoneRaw = cell("phone");
    const phoneParsed = normalisePhone(phoneRaw);
    let phone = phoneParsed.ok ? phoneParsed.value : null;
    // A dedicated mobile column: only real mobiles are kept as the SMS number.
    const mobileRaw = cell("mobile");
    const mobileParsed = normalisePhone(mobileRaw);
    let mobile: string | null = null;
    let mobileIssue: IssueCode | null = null;
    if (mobileRaw) {
      if (!mobileParsed.ok) mobileIssue = "invalid_mobile";
      else if (mobileParsed.kind === "uk_mobile" || mobileParsed.kind === "international") mobile = mobileParsed.value;
      else if (mobileParsed.kind === "uk_landline") {
        mobileIssue = "not_a_mobile";
        if (!phone) phone = mobileParsed.value;
      }
    }
    if (!emailOk && !phone && !mobile) {
      if (rawEmail) summary.invalidEmail++;
      return reject(rawEmail ? "invalid_email" : cols.phone >= 0 || cols.mobile >= 0 ? "missing_contact_details" : "missing_email");
    }
    if (mobileIssue) {
      issues.push({ row: rowNumber, field: "mobile", code: mobileIssue });
      if (mobileIssue === "invalid_mobile") summary.invalidMobile++;
    }
    if (rawEmail && !emailOk) {
      issues.push({ row: rowNumber, field: "email", code: "invalid_email" });
      summary.invalidEmail++;
    }
    if (phoneRaw && !phoneParsed.ok) {
      issues.push({ row: rowNumber, field: "phone", code: "invalid_phone" });
      summary.invalidPhone++;
    }

    // Repeats within the file: the first row wins; later rows are never merged.
    if (emailOk && seenEmail.has(email)) {
      const first = firstRecord.get(seenEmail.get(email)!);
      const dupIssues: RowIssue[] = [{ row: rowNumber, field: "email", code: "duplicate_in_file" }];
      if (first && conflicts(first, cells, cols, splitFullName)) {
        dupIssues.push({ row: rowNumber, field: "row", code: "duplicate_conflict" });
        summary.conflictingDuplicates++;
      }
      out.push({ rowNumber, status: "duplicate", record: null, issues: dupIssues, duplicateOf: seenEmail.get(email) });
      summary.duplicate++;
      return;
    }
    if (!emailOk && phone && seenPhoneOnly.has(phone)) {
      out.push({ rowNumber, status: "duplicate", record: null, issues: [{ row: rowNumber, field: "phone", code: "duplicate_in_file" }], duplicateOf: seenPhoneOnly.get(phone) });
      summary.duplicate++;
      return;
    }
    if (!emailOk && !phone && mobile && seenMobileOnly.has(mobile)) {
      out.push({ rowNumber, status: "duplicate", record: null, issues: [{ row: rowNumber, field: "mobile", code: "duplicate_in_file" }], duplicateOf: seenMobileOnly.get(mobile) });
      summary.duplicate++;
      return;
    }
    if (emailOk) seenEmail.set(email, rowNumber);
    else if (phone) {
      seenPhoneOnly.set(phone, rowNumber);
      issues.push({ row: rowNumber, field: "email", code: "phone_only" });
      summary.phoneOnly++;
    } else {
      seenMobileOnly.set(mobile!, rowNumber);
      issues.push({ row: rowNumber, field: "email", code: "mobile_only" });
      summary.mobileOnly++;
    }
    if (mobile) summary.withMobile++;

    // Names
    let first = text("first_name");
    let last = text("last_name");
    if (cols.full_name >= 0) {
      const full = text("full_name");
      if (full) ({ first, last } = splitFullName(full));
      if (first && first.length > 100) { issues.push({ row: rowNumber, field: "full_name", code: "value_too_long" }); first = null; }
      if (last && last.length > 100) { issues.push({ row: rowNumber, field: "full_name", code: "value_too_long" }); last = null; }
    }
    if (!first && !last) summary.missingName++;
    if (!phone && !mobile) summary.missingPhone++;
    if (!emailOk) summary.missingEmail++;

    // Same reference, different customer; or same name with the same phone/reference.
    const ref = text("customer_reference");
    let duplicateOf: number | undefined;
    if (ref) {
      const owner = refOwner.get(ref.toLowerCase());
      if (owner && owner.email !== (emailOk ? email : null)) {
        issues.push({ row: rowNumber, field: "customer_reference", code: "duplicate_reference" });
        summary.duplicateReferences++;
        duplicateOf = owner.row;
      } else if (!owner) refOwner.set(ref.toLowerCase(), { row: rowNumber, email: emailOk ? email : null });
    }
    const key = nameKey(first, last);
    if (key) {
      const prior = nameIndex.get(key) ?? [];
      const match = prior.find((p) => (phone && p.phone === phone) || (mobile && p.mobile === mobile) || (ref && p.ref && p.ref.toLowerCase() === ref.toLowerCase()));
      if (match && !issues.some((i) => i.code === "duplicate_reference")) {
        issues.push({ row: rowNumber, field: "row", code: "suspected_duplicate" });
        summary.suspectedDuplicates++;
        duplicateOf = match.row;
      }
      prior.push({ row: rowNumber, phone, mobile, ref });
      nameIndex.set(key, prior);
    }

    // Marketing eligibility: conservative, never "verified" from a file.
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
        if (emailOk) {
          suppress = signal === "unsubscribed" ? "unsubscribed" : "marketing_objection";
          issues.push({ row: rowNumber, field: "marketing_consent", code: "opt_out_recorded" });
        } else {
          issues.push({ row: rowNumber, field: "marketing_consent", code: "opt_out_without_email" });
        }
        break;
      case "unrecognised":
        eligibility = "pending_review";
        issues.push({ row: rowNumber, field: "marketing_consent", code: "unrecognised_consent" });
        break;
    }

    // SMS marketing eligibility: its own evidence, never verified from a file,
    // and never implied by having a mobile number.
    const smsConsentDate = date("sms_consent_date");
    const smsNumber = mobile ?? (phoneParsed.ok && phoneParsed.kind === "uk_mobile" ? phone : null);
    const smsSignal = parseConsentSignal(cell("sms_marketing_consent"));
    let smsStatus: ContactImportRow["sms_eligibility_status"] = "unknown";
    let smsOptOut = false;
    switch (smsSignal) {
      case "consent":
        if (smsConsentDate && smsNumber) smsStatus = "consent_recorded";
        else {
          smsStatus = "pending_review";
          issues.push({ row: rowNumber, field: "sms_marketing_consent", code: "sms_consent_without_evidence" });
        }
        break;
      case "soft_opt_in":
      case "unrecognised":
        smsStatus = "pending_review";
        issues.push({ row: rowNumber, field: "sms_marketing_consent", code: "sms_consent_needs_review" });
        break;
      case "unsubscribed":
      case "objected":
        smsStatus = "ineligible";
        smsOptOut = true;
        summary.smsOptOuts++;
        issues.push({ row: rowNumber, field: "sms_marketing_consent", code: smsNumber ? "sms_opt_out_recorded" : "sms_opt_out_without_mobile" });
        break;
    }

    const postcodeRaw = cell("postcode");
    const postcode = postcodeRaw ? normalisePostcode(postcodeRaw) : null;
    if (postcodeRaw && !postcode) issues.push({ row: rowNumber, field: "postcode", code: "invalid_postcode" });
    const dueRaw = cell("next_service_due");
    let nextServiceDue: string | null = null;
    if (dueRaw) {
      const parsed = parseUkDate(dueRaw, FAR_FUTURE, order);
      if (parsed.ok) nextServiceDue = parsed.value;
      else issues.push({ row: rowNumber, field: "next_service_due", code: "invalid_date" });
    }
    const valueRaw = cell("customer_value");
    const historicalValue = valueRaw ? parseMoneyToPence(valueRaw) : null;
    if (valueRaw && historicalValue === null) issues.push({ row: rowNumber, field: "customer_value", code: "invalid_value" });
    const quoteText = text("quote_reference");
    const quoteRefs = quoteText ? [...new Set(quoteText.split(/[;,|]/).map((q) => q.trim()).filter((q) => q && q.length <= 100))].slice(0, 20) : [];

    const additional: Record<string, string> = {};
    let kept = 0;
    for (const i of additionalCols) {
      const v = String(cells[i] ?? "").trim();
      if (!v) continue;
      if (kept >= MAX_ADDITIONAL_FIELDS) {
        issues.push({ row: rowNumber, field: "row", code: "additional_fields_limit" });
        break;
      }
      if (looksLikeFormula(v)) {
        issues.push({ row: rowNumber, field: "row", code: "formula_text" });
        summary.formulaValues++;
        continue;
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
      email: emailOk ? email : null,
      first_name: first,
      last_name: last,
      customer_reference: ref,
      phone,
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
      mobile,
      sms_eligibility_status: smsStatus,
      sms_consent_date: smsConsentDate,
      sms_opt_out: smsOptOut,
      postcode,
      next_service_due: nextServiceDue,
      last_completed_service: text("last_completed_service"),
      last_service_date: date("last_service_date"),
      historical_value_pence: historicalValue,
      quote_refs: quoteRefs,
    };
    if (record.last_purchase_date || record.previous_service || record.previous_category || record.last_completed_service) summary.withPurchaseHistory++;
    const seg = record.previous_category ?? record.previous_service;
    if (seg) segmentCounts.set(seg, (segmentCounts.get(seg) ?? 0) + 1);
    const status: RowStatus = issues.some((i) => REVIEW_CODES.has(i.code)) ? "review" : "valid";
    if (status === "review") summary.review++;
    else summary.valid++;
    if (suppress) summary.optOuts++;
    if (eligibility === "consent_recorded") summary.consentRecorded++;
    if (eligibility === "unknown") summary.unknownEligibility++;
    firstRecord.set(rowNumber, record);
    out.push({ rowNumber, status, record, issues, ...(duplicateOf ? { duplicateOf } : {}) });
  });

  summary.segments = [...segmentCounts.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
    .slice(0, 12);
  return { rows: out, summary };
}

/** Does a repeated row carry different non-blank details from the first one? */
function conflicts(
  first: ContactImportRow,
  cells: string[],
  cols: Record<ContactFieldKey, number>,
  split: typeof splitFullName,
): boolean {
  const v = (k: ContactFieldKey) => (cols[k] >= 0 ? String(cells[cols[k]] ?? "").trim() : "");
  const differs = (a: string | null, b: string) => Boolean(a && b && a.toLowerCase() !== b.toLowerCase());
  const full = v("full_name") ? split(v("full_name")) : { first: v("first_name") || null, last: v("last_name") || null };
  const phone = normalisePhone(v("phone"));
  return (
    differs(first.first_name, full.first ?? "") ||
    differs(first.last_name, full.last ?? "") ||
    differs(first.customer_reference, v("customer_reference")) ||
    (phone.ok && Boolean(phone.value) && differs(first.phone, phone.value!)) ||
    differs(first.previous_service, v("previous_service"))
  );
}

/* ------------------------------------------------------------------------- */
/* Server-side re-validation: the browser's output is never trusted.         */
/* ------------------------------------------------------------------------- */

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((v) => parseUkDate(v).ok, "Invalid or future date")
  .nullable();
const optText = (max: number) =>
  z.string().trim().min(1).max(max).refine((v) => !looksLikeFormula(v), "Formula text is not stored").nullable();

const rowObject = z
  .object({
    row_number: z.number().int().min(2).max(20_001),
    email: z.string().max(254).refine((e) => e === normaliseEmail(e) && isValidEmail(e), "Invalid email").nullable(),
    first_name: optText(100),
    last_name: optText(100),
    customer_reference: optText(100),
    phone: z.string().regex(/^\+[1-9]\d{7,14}$/, "Phone must be normalised").nullable(),
    previous_service: optText(200),
    previous_category: optText(120),
    customer_type: optText(60),
    last_purchase_date: isoDate,
    notes: optText(2000),
    additional_fields: z
      .record(z.string().max(80), z.string().max(500).refine((v) => !looksLikeFormula(v)))
      .refine((o) => Object.keys(o).length <= MAX_ADDITIONAL_FIELDS),
    eligibility_status: z.enum(["unknown", "pending_review", "consent_recorded", "soft_opt_in_recorded", "ineligible"]),
    permission_basis: z.enum(["not_recorded", "consent", "soft_opt_in"]),
    consent_date: isoDate,
    consent_source: optText(300),
    marketing_preference: optText(300),
    opt_out_exercised: z.boolean().nullable(),
    last_marketing_contact_at: isoDate,
    suppress_reason: z.enum(["unsubscribed", "marketing_objection"]).nullable(),
    // Multichannel fields are optional so older clients (and the legacy batch import) keep working.
    mobile: z.string().regex(/^\+[1-9]\d{7,14}$/, "Mobile must be normalised").nullable().default(null),
    sms_eligibility_status: z.enum(["unknown", "pending_review", "consent_recorded", "ineligible"]).default("unknown"),
    sms_consent_date: isoDate.default(null),
    sms_opt_out: z.boolean().default(false),
    postcode: z.string().trim().min(2).max(10).regex(/^[A-Z0-9][A-Z0-9 -]{1,9}$/).nullable().default(null),
    next_service_due: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().default(null),
    last_completed_service: optText(200).default(null),
    last_service_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().default(null),
    historical_value_pence: z.number().int().min(0).max(100_000_000_000).nullable().default(null),
    quote_refs: z.array(optText(100).unwrap()).max(20).default([]),
  })
  .strict();

// Evidence rules re-applied on the server: "recorded" states need evidence,
// and an opt-out always means ineligible.
const enforceEvidence = <T extends z.infer<typeof rowObject>>(r: T): T => {
  if (r.eligibility_status === "consent_recorded" && !(r.consent_date || r.consent_source)) r.eligibility_status = "pending_review";
  if (r.eligibility_status === "soft_opt_in_recorded") r.eligibility_status = "pending_review";
  if (r.suppress_reason || r.opt_out_exercised) {
    r.eligibility_status = "ineligible";
    r.opt_out_exercised = true;
  }
  if (!r.email) r.suppress_reason = null;
  // SMS: "recorded" needs a date and a mobile; an SMS opt-out is always ineligible.
  if (r.sms_eligibility_status === "consent_recorded" && (!r.sms_consent_date || !(r.mobile || (r.phone && /^\+447/.test(r.phone))))) r.sms_eligibility_status = "pending_review";
  if (r.sms_opt_out) r.sms_eligibility_status = "ineligible";
  return r;
};

/** A row for the staged (all-or-nothing) import: an email or a phone number is required. */
export const contactImportRowSchema = rowObject
  .refine((r) => r.email !== null || r.phone !== null || r.mobile !== null, "An email, telephone or mobile number is required")
  .transform(enforceEvidence);

/** Up to 500 rows per staging request. */
export const stageBatchSchema = z.array(contactImportRowSchema).min(1).max(500);

/** Legacy batch import (Milestone 2B function): email required. Kept for compatibility. */
export const importBatchSchema = z
  .array(rowObject.refine((r) => r.email !== null, "Email required").transform(enforceEvidence))
  .min(1)
  .max(500);
