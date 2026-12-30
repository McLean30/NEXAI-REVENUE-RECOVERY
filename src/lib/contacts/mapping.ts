/**
 * Column analysis for messy customer spreadsheets.
 *
 * This is a deterministic rules engine, NOT an AI model: it combines what a
 * column is called (header aliases and keywords) with what it contains
 * (emails, phone numbers, dates, amounts, names, codes). Every suggestion
 * carries a confidence level and the reasons behind it, ambiguous columns are
 * flagged, and the owner confirms or changes every mapping before anything is
 * validated or imported. Nothing here leaves the browser.
 */

import { CONTACT_FIELDS, FIELD_BY_KEY, normaliseHeader, type ColumnTarget, type ContactFieldKey } from "./fields";
import { classifyDate, isValidEmail, normaliseEmail, normalisePhone, parseConsentSignal, type DateOrder } from "./normalise";

export type ContentKind = "empty" | "email" | "phone" | "date" | "money" | "consent" | "full_name" | "name" | "code" | "number" | "text";
export type Confidence = "high" | "medium" | "low";

export interface ColumnAnalysis {
  index: number;
  header: string;
  target: ColumnTarget;
  confidence: Confidence;
  kind: ContentKind;
  /** Share of rows with a value (0–1). */
  filled: number;
  /** Up to three example values, as written in the file. */
  samples: string[];
  /** Plain-English reasons and warnings shown to the owner. */
  notes: string[];
  /** True when the column could reasonably mean more than one thing. */
  ambiguous: boolean;
  /** Other reasonable targets, best first. */
  alternatives: ColumnTarget[];
}

export const KIND_LABELS: Record<ContentKind, string> = {
  empty: "Empty", email: "Email addresses", phone: "Telephone numbers", date: "Dates", money: "Amounts of money",
  consent: "Yes/no marketing answers", full_name: "Full names", name: "Single names", code: "Codes or references",
  number: "Numbers", text: "Text",
};

/** Headers that suggest data we shouldn't import by default. */
const SENSITIVE = /(password|passcode|pin$|card(number|no)?$|cardnumber|cvv|cvc|iban|sortcode|bankaccount|accountnumberbank|nationalinsurance|^ni(number|no)$|passport|dateofbirth|^dob$|birthday|medical|health|diagnosis|allerg|ethnic|religio|disab)/;
/** Dates that describe when someone became a customer, not their last purchase. */
const START_DATE = /(since|joined|created|first|signup|registered|opened|start)/;
const MONEY_HEADER = /(spend|spent|total|value|revenue|amount|price|cost|balance|owed|paid|invoice(total|amount|value)|ltv)/;

const MONEY_RE = /^-?[£$€]?\s?-?\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?$|^-?[£$€]?\s?\d+\.\d{2}$/;
const CODE_RE = /^(?=.*\d)[A-Za-z0-9][A-Za-z0-9\-_/.#]{1,24}$/;
const NAME_WORD = /^[A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ'’.-]*$/;

function profile(values: string[]): { kind: ContentKind; share: number } {
  const v = values.filter((x) => x.trim()).slice(0, 400);
  if (v.length === 0) return { kind: "empty", share: 1 };
  const share = (pred: (s: string) => boolean) => v.filter(pred).length / v.length;
  const scores: [ContentKind, number][] = [
    ["email", share((s) => isValidEmail(normaliseEmail(s)))],
    ["phone", share((s) => { const p = normalisePhone(s); return p.ok && p.value !== null && s.replace(/\D/g, "").length >= 9 && !/^\d{4}-\d{2}-\d{2}/.test(s); })],
    ["date", share((s) => { const k = classifyDate(s); return k !== "unreadable" && k !== "blank" && /\d/.test(s) && !/^\d+(\.\d+)?$/.test(s); })],
    ["money", share((s) => MONEY_RE.test(s.trim()) && (/[£$€]/.test(s) || /\.\d{2}$/.test(s.trim())))],
    ["consent", share((s) => { const c = parseConsentSignal(s); return c !== "unrecognised" && c !== "none"; })],
    ["full_name", share((s) => { const w = s.trim().split(/\s+/); return w.length >= 2 && w.length <= 4 && w.every((x) => NAME_WORD.test(x.replace(/,$/, ""))); })],
    ["name", share((s) => NAME_WORD.test(s.trim()) && s.trim().length <= 30)],
    ["code", share((s) => CODE_RE.test(s.trim()))],
    ["number", share((s) => /^-?\d+(\.\d+)?$/.test(s.trim()))],
  ];
  // Order of precedence among strong matches: specific kinds first.
  for (const [kind, s] of scores) if (s >= 0.8) return { kind, share: s };
  const best = scores.reduce((a, b) => (b[1] > a[1] ? b : a));
  return best[1] >= 0.5 ? { kind: best[0], share: best[1] } : { kind: "text", share: 1 - best[1] };
}

/** Which content kinds fit each field. */
const FITS: Record<ContactFieldKey, ContentKind[]> = {
  email: ["email"],
  first_name: ["name", "full_name"],
  last_name: ["name", "full_name"],
  full_name: ["full_name", "name"],
  customer_reference: ["code", "number", "name", "text"],
  phone: ["phone", "number"],
  previous_service: ["text", "name", "full_name"],
  previous_category: ["text", "name", "full_name"],
  customer_type: ["text", "name", "full_name"],
  last_purchase_date: ["date"],
  notes: ["text", "full_name", "name"],
  marketing_consent: ["consent", "text", "name"],
  consent_date: ["date"],
  consent_source: ["text", "name", "full_name"],
  marketing_preference: ["text", "name", "consent", "full_name"],
  last_marketing_contact_date: ["date"],
  mobile: ["phone", "number"],
  sms_marketing_consent: ["consent", "text", "name"],
  sms_consent_date: ["date"],
  postcode: ["code", "text", "name"],
  next_service_due: ["date"],
  last_completed_service: ["text", "name", "full_name"],
  last_service_date: ["date"],
  customer_value: ["money", "number"],
  quote_reference: ["code", "text", "number"],
};

function headerCandidates(header: string): { field: ContactFieldKey; strength: "exact" | "partial" }[] {
  const n = normaliseHeader(header);
  const out: { field: ContactFieldKey; strength: "exact" | "partial" }[] = [];
  for (const f of CONTACT_FIELDS) if (f.aliases.includes(n)) out.push({ field: f.key, strength: "exact" });
  // Keyword matches for wordy headers ("Customer Email Address", "Date of last visit").
  const partial = (field: ContactFieldKey, re: RegExp) => {
    if (re.test(n) && !out.some((o) => o.field === field)) out.push({ field, strength: "partial" });
  };
  partial("email", /e?mail/);
  partial("sms_marketing_consent", /(sms|text).*(consent|optin|optout|permission|marketing)/);
  partial("postcode", /(postcode|postalcode|zip)/);
  partial("next_service_due", /(next|due).*(service|visit|due|renewal|inspection)|(service|renewal|inspection)due/);
  partial("quote_reference", /(quote|quotation|estimate)/);
  partial("mobile", /(mobile|cell|^mob|sms|textnumber)/);
  partial("phone", /(phone|tel(?!l)|landline)/);
  partial("last_marketing_contact_date", /(last|recent).*(email|marketing|contact|campaign)/);
  partial("consent_date", /(consent|optin|subscri).*(date|on|when)/);
  // A completed service has its own field; "next service"/"service due" is the next due date (above).
  partial("last_service_date", /^(?!.*(next|due)).*(service.*(date|on|when|completed)|(last|previous|latest|recent).*service|serviced)/);
  partial("last_purchase_date", /^(?!.*service).*((last|previous|latest|recent).*(date|visit|purchase|job|order|invoice|booking|appointment|work)|(visit|purchase|job|order|invoice|booking|appointment)date)/);
  partial("marketing_consent", /(consent|optin|optout|subscri|gdpr|permission|marketing)/);
  partial("previous_service", /(service|product|job|work|treatment|purchase|item)/);
  partial("previous_category", /(category|division|department|trade)/);
  partial("customer_type", /(type|segment|tier|class)/);
  partial("customer_reference", /(^ref(no|number|id)?$|ref$|reference|account|customerno|custno|code$|number$|id$)/);
  partial("full_name", /name/);
  partial("notes", /(note|comment|remark)/);
  return out;
}

/**
 * Suggest a target for every column, using its header and its values.
 * `rows` are data rows (header excluded).
 */
export function analyseColumns(headers: string[], rows: string[][]): ColumnAnalysis[] {
  const sample = rows.slice(0, 2000);
  const cols: ColumnAnalysis[] = headers.map((header, index) => {
    const values = sample.map((r) => String(r[index] ?? "").trim());
    const nonBlank = values.filter(Boolean);
    const { kind } = profile(values);
    return {
      index, header, kind, target: "__ignore", confidence: "low", ambiguous: false, alternatives: [],
      filled: sample.length ? nonBlank.length / sample.length : 0,
      samples: [...new Set(nonBlank)].slice(0, 3).map((s) => (s.length > 60 ? s.slice(0, 57) + "…" : s)),
      notes: [],
    };
  });

  // Score every (column, field) pair, then assign greedily, best first, each field once.
  type Cand = { col: number; field: ContactFieldKey; score: number; reason: string };
  const cands: Cand[] = [];
  for (const c of cols) {
    const n = normaliseHeader(c.header);
    if (c.kind === "empty") continue;
    if (SENSITIVE.test(n)) continue;
    for (const h of headerCandidates(c.header)) {
      const fits = FITS[h.field].includes(c.kind);
      let score = h.strength === "exact" ? 90 : 60;
      if (fits) score += 15;
      else score -= 45;
      if (h.field === "last_purchase_date" && START_DATE.test(n)) score -= 60;
      if (h.field === "customer_reference" && c.kind === "full_name") score -= 40;
      if (h.field === "full_name" && c.kind === "code") score -= 40;
      cands.push({ col: c.index, field: h.field, score, reason: h.strength === "exact" ? "column name" : "words in the column name" });
    }
    // Content alone can identify a few fields.
    const byContent: Partial<Record<ContentKind, ContactFieldKey>> = { email: "email", phone: "phone" };
    const f = byContent[c.kind];
    if (f && !cands.some((x) => x.col === c.index && x.field === f)) cands.push({ col: c.index, field: f, score: 70, reason: "the values" });
    if (c.kind === "date" && !START_DATE.test(n) && !MONEY_HEADER.test(n) && /service/.test(n) && !/(next|due)/.test(n)
        && !cands.some((x) => x.col === c.index && x.field === "last_service_date")) {
      cands.push({ col: c.index, field: "last_service_date", score: 72, reason: "the values are dates and the name says service" });
    }
    if (c.kind === "date" && !START_DATE.test(n) && !MONEY_HEADER.test(n) && !/service/.test(n) && /(last|job|work|visit|purchase|order|invoice|booking)/.test(n)
        && !cands.some((x) => x.col === c.index && x.field === "last_purchase_date")) {
      cands.push({ col: c.index, field: "last_purchase_date", score: 72, reason: "the values are dates and the name suggests past work" });
    }
    if (c.kind === "date" && /^(date|dates|when|lastdate)$/.test(n) && !cands.some((x) => x.col === c.index && x.field === "last_purchase_date")) {
      cands.push({ col: c.index, field: "last_purchase_date", score: 55, reason: "the values are dates (the column name doesn't say which date)" });
    }
  }
  cands.sort((a, b) => b.score - a.score || a.col - b.col);
  const usedField = new Set<ContactFieldKey>();
  const usedCol = new Set<number>();
  for (const k of cands) {
    if (k.score < 50 || usedField.has(k.field) || usedCol.has(k.col)) continue;
    usedField.add(k.field);
    usedCol.add(k.col);
    const c = cols[k.col];
    c.target = k.field;
    c.confidence = k.score >= 100 ? "high" : k.score >= 70 ? "medium" : "low";
    c.notes.push(`Suggested from ${k.reason}${FITS[k.field].includes(c.kind) ? ` and the values look like ${KIND_LABELS[c.kind].toLowerCase()}` : ""}.`);
  }
  // A full-name column alongside first/last name columns is kept as additional information.
  if (usedField.has("full_name") && (usedField.has("first_name") || usedField.has("last_name"))) {
    const c = cols.find((x) => x.target === "full_name")!;
    c.target = "__additional";
    c.confidence = "low";
    c.notes = ["There are separate first and last name columns, so this one is kept as additional information."];
    c.ambiguous = true;
  }

  splitMobileAndLandline(cols, sample);

  for (const c of cols) {
    const n = normaliseHeader(c.header);
    const others = cands.filter((k) => k.col === c.index && k.field !== c.target && k.score >= 40).map((k) => k.field as ColumnTarget);
    c.alternatives = [...new Set(others)].slice(0, 3);
    if (c.target === "__ignore") {
      if (c.kind === "empty") c.notes.push("The column is empty, so it isn't imported.");
      else if (SENSITIVE.test(n)) c.notes.push("This looks like sensitive information, so it isn't imported unless you choose to keep it.");
      else if (c.filled < 0.02) c.notes.push("Almost every row is blank, so it isn't imported by default.");
      else {
        c.target = "__additional";
        c.confidence = "low";
        if (c.kind === "date" && START_DATE.test(n)) c.notes.push("These dates look like when the customer joined, not their last purchase, so they're kept as additional information.");
        else if (c.kind === "money" || MONEY_HEADER.test(n)) c.notes.push("These look like amounts of money. They're kept as additional information; choose \"Historical customer value\" if this is the customer's total spend.");
        else if (c.kind === "phone") c.notes.push("A second telephone column. The first one is used as the main number; this one is kept as additional information.");
        else if (c.kind === "email") c.notes.push("A second email column. Only one email per customer is used; this one is kept as additional information.");
        else c.notes.push("Not a standard customer field, so it's kept as additional information. Exclude it if you don't need it.");
      }
    }
    // Ambiguity: a strong alternative, or a header that fights the content.
    const header = headerCandidates(c.header);
    if (c.target !== "__ignore" && c.target !== "__additional") {
      const fits = FITS[c.target].includes(c.kind);
      if (!fits) {
        c.ambiguous = true;
        c.confidence = "low";
        c.notes.push(`The values look like ${KIND_LABELS[c.kind].toLowerCase()}, which isn't what "${FIELD_BY_KEY[c.target].label}" usually holds. Please check.`);
      }
      if (header.length > 1 && header[0].field !== c.target) c.ambiguous = true;
      if (c.target === "full_name" && c.kind === "name") {
        c.ambiguous = true;
        c.notes.push("Most values are a single word, so they may be first names only or company names.");
      }
      if (c.target === "previous_service" && /^lastjob$|^job$/.test(n)) {
        c.ambiguous = true;
        c.notes.push("\"Job\" columns sometimes hold dates instead of descriptions. The values here are text, so this is treated as the work done.");
      }
    }
    if (c.target === "mobile" && !c.notes.some((x) => /SMS/.test(x))) {
      c.notes.push("Stored as the SMS mobile number. Having a mobile never means the customer can be sent texts: SMS permission is recorded separately.");
    }
    if (c.ambiguous && c.confidence === "high") c.confidence = "medium";
  }
  return cols;
}

const MOBILE_HEADER = /(mobile|cell|sms|text|^mob)/;

/** Share of non-blank values that are UK or international mobiles. */
function mobileShare(values: string[]): number {
  const v = values.filter(Boolean);
  if (v.length === 0) return 0;
  return v.filter((s) => { const p = normalisePhone(s); return p.ok && (p.kind === "uk_mobile" || p.kind === "international"); }).length / v.length;
}

/**
 * A file with both a mobile column and a landline column: the mobile goes to
 * "Mobile number (SMS)" and the landline to "Telephone", so neither is lost.
 * A single generic number column whose values are mobiles goes to "Mobile
 * number (SMS)". A mobile never means the customer can be sent texts: SMS
 * eligibility is recorded separately.
 */
function splitMobileAndLandline(cols: ColumnAnalysis[], sample: string[][]) {
  if (cols.some((c) => c.target === "mobile")) return;
  const phoneCols = cols.filter((c) => c.kind === "phone" && (c.target === "phone" || c.target === "__ignore"));
  if (phoneCols.length === 1 && phoneCols[0].target === "phone") {
    // One number column that holds mobiles (and isn't named as a landline): it's the SMS mobile.
    const only = phoneCols[0];
    const n = normaliseHeader(only.header);
    if (!/(landline|home|work|office|tel(?!l))/.test(n) && mobileShare(sample.map((r) => String(r[only.index] ?? "").trim())) >= 0.8) {
      only.target = "mobile";
      only.confidence = "medium";
      only.notes = ["Suggested as the SMS mobile number: the values are mobile numbers. Choose \"Telephone\" if this isn't the number for texts."];
    }
    return;
  }
  if (phoneCols.length < 2) return;
  const shares = phoneCols.map((c) => ({ c, share: mobileShare(sample.map((r) => String(r[c.index] ?? "").trim())), mobileName: MOBILE_HEADER.test(normaliseHeader(c.header)) }));
  const mobile = shares.filter((x) => x.share >= 0.8).sort((a, b) => Number(b.mobileName) - Number(a.mobileName) || b.share - a.share)[0];
  const landline = shares.find((x) => x !== mobile && x.share < 0.5);
  if (!mobile || !landline) return;
  mobile.c.target = "mobile";
  mobile.c.confidence = mobile.mobileName ? "high" : "medium";
  mobile.c.notes = [`Suggested as the SMS mobile number: the values are mobile numbers${mobile.mobileName ? " and the column name says mobile" : ""}.`];
  landline.c.target = "phone";
  landline.c.confidence = "medium";
  landline.c.notes = ["Suggested as the telephone number: the values look like landlines, and the mobile column is kept separately for SMS."];
}

/** Back-compatible: header-only suggestions (no values). */
export function targetsFrom(analysis: ColumnAnalysis[]): ColumnTarget[] {
  return analysis.map((a) => a.target);
}

/* ------------------------------------------------------------------ dates */

export interface DateFormatAnalysis {
  /** Date columns checked (by header). */
  columns: string[];
  ambiguous: number;
  dmyOnly: number;
  mdyOnly: number;
  /** A safe suggestion, or null when the owner has to choose. */
  suggested: DateOrder | null;
  /** True when the owner must choose before validating. */
  needsDecision: boolean;
  /** True when some dates only work day-first and others only month-first. */
  conflicting: boolean;
  examples: string[];
}

const DATE_FIELDS: ContactFieldKey[] = ["last_purchase_date", "consent_date", "last_marketing_contact_date", "sms_consent_date", "next_service_due", "last_service_date"];

/** Look at every mapped date column: are dates like 03/04/2025 present, and which reading do other dates support? */
export function analyseDateFormats(headers: string[], rows: string[][], mapping: ColumnTarget[]): DateFormatAnalysis {
  const idx = mapping.map((t, i) => (DATE_FIELDS.includes(t as ContactFieldKey) ? i : -1)).filter((i) => i >= 0);
  const out: DateFormatAnalysis = { columns: idx.map((i) => headers[i]), ambiguous: 0, dmyOnly: 0, mdyOnly: 0, suggested: null, needsDecision: false, conflicting: false, examples: [] };
  for (const r of rows) {
    for (const i of idx) {
      const v = String(r[i] ?? "").trim();
      const k = classifyDate(v);
      if (k === "ambiguous") {
        out.ambiguous++;
        if (out.examples.length < 3 && !out.examples.includes(v)) out.examples.push(v);
      } else if (k === "dmy_only") out.dmyOnly++;
      else if (k === "mdy_only") out.mdyOnly++;
    }
  }
  out.conflicting = out.dmyOnly > 0 && out.mdyOnly > 0;
  out.suggested = out.conflicting ? null : out.dmyOnly > 0 ? "dmy" : out.mdyOnly > 0 ? "mdy" : null;
  out.needsDecision = out.ambiguous > 0 || out.conflicting;
  return out;
}
