/**
 * Value normalisation for imported customer data. Nothing here guesses or
 * invents information: unparseable values are reported, never "fixed up".
 */

const EMAIL_RE =
  /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.[A-Za-z]{2,}$/;

/** Trim, strip "mailto:" and angle brackets, lower-case. */
export function normaliseEmail(raw: string): string {
  return raw
    .trim()
    .replace(/^mailto:/i, "")
    .replace(/^<(.*)>$/, "$1")
    .trim()
    .toLowerCase();
}

export function isValidEmail(email: string): boolean {
  if (email.length > 254) return false;
  const [local] = email.split("@");
  return Boolean(local) && local.length <= 64 && EMAIL_RE.test(email);
}

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6,
  jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11,
  dec: 12, december: 12,
};

export type DateParse = { ok: true; value: string | null } | { ok: false; reason: "invalid_date" | "future_date" };

function iso(y: number, m: number, d: number): string | null {
  if (y < 1900 || m < 1 || m > 12 || d < 1) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function expandYear(y: number, today: Date): number {
  if (y >= 100) return y;
  const yy = today.getUTCFullYear() % 100;
  return y <= yy ? 2000 + y : 1900 + y;
}

export type DateOrder = "dmy" | "mdy";

/**
 * Parse a date as written in business exports. Numeric dates like 03/04/2025
 * are read in the given order: day-month-year (UK, the default) or
 * month-day-year. The importer asks the user to choose whenever a file has
 * dates that could be read either way. Returns `{ ok: true, value: null }`
 * for blank. Dates in the future are rejected (these fields record past events).
 */
export function parseUkDate(raw: string, today: Date = new Date(), order: DateOrder = "dmy"): DateParse {
  const s = raw.trim();
  if (!s) return { ok: true, value: null };
  let out: string | null = null;
  let m: RegExpMatchArray | null;

  if ((m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/))) {
    out = iso(+m[1], +m[2], +m[3]);
  } else if ((m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?$/))) {
    out = order === "dmy" ? iso(expandYear(+m[3], today), +m[2], +m[1]) : iso(expandYear(+m[3], today), +m[1], +m[2]);
  } else if ((m = s.match(/^(\d{1,2})(?:st|nd|rd|th)?[\s-]+([A-Za-z]{3,9})\.?,?[\s-]+(\d{2}|\d{4})$/))) {
    const month = MONTHS[m[2].toLowerCase()];
    out = month ? iso(expandYear(+m[3], today), month, +m[1]) : null;
  } else if ((m = s.match(/^([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/))) {
    const month = MONTHS[m[1].toLowerCase()];
    out = month ? iso(+m[3], month, +m[2]) : null;
  }
  if (!out) return { ok: false, reason: "invalid_date" };
  const todayIso = today.toISOString().slice(0, 10);
  if (out > todayIso) return { ok: false, reason: "future_date" };
  return { ok: true, value: out };
}

export type ConsentSignal = "none" | "consent" | "soft_opt_in" | "unsubscribed" | "objected" | "unrecognised";

/** Interpret a marketing-consent cell. Unknown wording is never treated as consent. */
export function parseConsentSignal(raw: string): ConsentSignal {
  const v = raw.trim().toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
  if (!v) return "none";
  if (/^(soft opt in|soft optin|soft)$/.test(v)) return "soft_opt_in";
  if (/^(unsubscribed|unsubscribe|opted out|opt out|optout|withdrawn|consent withdrawn|stop|stop all|stopall|end|quit|cancel)$/.test(v)) return "unsubscribed";
  if (/^(no|n|false|0|declined|refused|objected|do not contact|dnc|do not email|no marketing)$/.test(v)) return "objected";
  if (/^(yes|y|true|1|consented|consent|opted in|opt in|optin|subscribed|granted|agreed|consent given)$/.test(v)) return "consent";
  return "unrecognised";
}

/**
 * Split "Jane Smith" into first/last. A single word becomes the first name.
 * "Smith, Jane" (surname first) is understood, and a leading title such as
 * "Mr" or "Dr" is dropped. Spelling and capitalisation are kept as written.
 */
export function splitFullName(full: string): { first: string | null; last: string | null } {
  let s = full.trim().replace(/\s+/g, " ");
  const comma = s.match(/^([^,]+),\s*(.+)$/);
  if (comma) {
    const given = comma[2].replace(/^(mr|mrs|ms|miss|mx|dr|prof|rev)\.?\s+/i, "").trim();
    return { first: given.split(" ")[0] || null, last: comma[1].trim() || null };
  }
  s = s.replace(/^(mr|mrs|ms|miss|mx|dr|prof|rev)\.?\s+(?=\S)/i, "");
  const parts = s.split(" ").filter(Boolean);
  if (parts.length === 0) return { first: null, last: null };
  if (parts.length === 1) return { first: parts[0], last: null };
  return { first: parts[0], last: parts.slice(1).join(" ") };
}

export type NumericDateKind = "blank" | "unambiguous" | "dmy_only" | "mdy_only" | "ambiguous" | "unreadable";

/**
 * How a date cell could be read: "ambiguous" means both day-month and
 * month-day give a real date (03/04/2025); "dmy_only" / "mdy_only" mean only
 * one order is possible (25/04/2025, 04/25/2025). ISO and written-month dates
 * are "unambiguous".
 */
export function classifyDate(raw: string): NumericDateKind {
  const s = raw.trim();
  if (!s) return "blank";
  const m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?$/);
  if (!m) {
    const far = new Date(Date.UTC(9999, 0, 1));
    return parseUkDate(s, far).ok ? "unambiguous" : "unreadable";
  }
  const a = +m[1], b = +m[2];
  const y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
  const dmy = iso(y, b, a) !== null;
  const mdy = iso(y, a, b) !== null;
  if (dmy && mdy) return a === b ? "unambiguous" : "ambiguous";
  if (dmy) return "dmy_only";
  if (mdy) return "mdy_only";
  return "unreadable";
}

export type PhoneParse =
  | { ok: true; value: string | null; kind: "uk_mobile" | "uk_landline" | "international" | "blank" }
  | { ok: false; reason: "invalid_phone" };

/**
 * Normalise a telephone number. UK numbers (07…, +44 7…, 0044…, (01234) 567 890)
 * become international format, e.g. +447700900123, so the same number written
 * differently is recognised as the same. Other international numbers keep
 * their +country code. Anything else is reported, never guessed.
 */
export function normalisePhone(raw: string): PhoneParse {
  const s = raw.trim();
  if (!s) return { ok: true, value: null, kind: "blank" };
  // Drop extensions and labels such as "ext 12" or "(mobile)".
  const main = s.replace(/\s*(ext\.?|extension|x)\s*\d+\s*$/i, "").replace(/\((mobile|home|work|office)\)/gi, "");
  if (/[a-wyz]/i.test(main)) return { ok: false, reason: "invalid_phone" };
  let digits = main.replace(/[^\d+]/g, "");
  if (digits.indexOf("+") > 0 || (digits.match(/\+/g) ?? []).length > 1) return { ok: false, reason: "invalid_phone" };
  if (digits.startsWith("00")) digits = "+" + digits.slice(2);
  // Spreadsheets often drop the leading 0 of UK mobiles (7700900123).
  if (/^7\d{9}$/.test(digits)) digits = "0" + digits;
  if (digits.startsWith("+44")) digits = "0" + digits.slice(3).replace(/^0/, "");
  else if (/^44\d{10}$/.test(digits)) digits = "0" + digits.slice(2);
  if (digits.startsWith("+")) {
    return /^\+[1-9]\d{7,14}$/.test(digits) ? { ok: true, value: digits, kind: "international" } : { ok: false, reason: "invalid_phone" };
  }
  if (!/^0\d{9,10}$/.test(digits)) return { ok: false, reason: "invalid_phone" };
  const national = digits.slice(1);
  return { ok: true, value: "+44" + national, kind: UK_MOBILE_NATIONAL.test(national) ? "uk_mobile" : "uk_landline" };
}

/**
 * UK mobile ranges (071–075, 077–079 and 07624). 070 personal numbers and 076
 * pagers are not mobiles and can't be used for SMS.
 */
const UK_MOBILE_NATIONAL = /^7(?:[1-57-9]\d{8}|624\d{6})$/;

/** True for an E.164 UK mobile, e.g. +447700900123. */
export function isUkMobileE164(e164: string | null | undefined): boolean {
  return Boolean(e164 && e164.startsWith("+44") && UK_MOBILE_NATIONAL.test(e164.slice(3)));
}

/**
 * The number SMS may use for a customer: the explicit mobile, else a UK
 * mobile held in the telephone field. Mirrors nrr_private.contact_sms_number.
 * Having a number NEVER means the customer may be sent marketing texts.
 */
export function smsNumberFor(contact: { mobile_e164?: string | null; phone?: string | null }): string | null {
  if (contact.mobile_e164) return contact.mobile_e164;
  return isUkMobileE164(contact.phone) ? contact.phone! : null;
}

/** Money as written in a spreadsheet ("£1,250.00", "1250") to pence. Null when blank or unreadable: never 0 for unknown. */
export function parseMoneyToPence(raw: string): number | null {
  const s = raw.trim().replace(/^(GBP|£)\s*/i, "").replace(/,/g, "");
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(s)) return null;
  const [whole, frac = ""] = s.split(".");
  return Number(whole) * 100 + Number((frac + "00").slice(0, 2));
}

/** Lower-case letters only, for comparing names ("O'Brien, Ann" ~ "ann obrien"). */
export function nameKey(first: string | null, last: string | null): string {
  return [first, last].filter(Boolean).join(" ").toLowerCase().normalize("NFKD").replace(/[^a-z ]/g, "").split(/\s+/).filter(Boolean).sort().join(" ");
}
