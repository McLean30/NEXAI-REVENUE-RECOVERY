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

/**
 * Parse a date as written in UK business exports. Numeric dates are read as
 * day-month-year (UK convention). Returns `{ ok: true, value: null }` for blank.
 * Dates in the future are rejected (these fields record past events).
 */
export function parseUkDate(raw: string, today: Date = new Date()): DateParse {
  const s = raw.trim();
  if (!s) return { ok: true, value: null };
  let out: string | null = null;
  let m: RegExpMatchArray | null;

  if ((m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/))) {
    out = iso(+m[1], +m[2], +m[3]);
  } else if ((m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?$/))) {
    out = iso(expandYear(+m[3], today), +m[2], +m[1]);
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
  if (/^(unsubscribed|unsubscribe|opted out|opt out|optout|withdrawn|consent withdrawn)$/.test(v)) return "unsubscribed";
  if (/^(no|n|false|0|declined|refused|objected|do not contact|dnc|do not email|no marketing)$/.test(v)) return "objected";
  if (/^(yes|y|true|1|consented|consent|opted in|opt in|optin|subscribed|granted|agreed|consent given)$/.test(v)) return "consent";
  return "unrecognised";
}

/** Split "Jane Smith" into first/last. A single word becomes the first name. */
export function splitFullName(full: string): { first: string | null; last: string | null } {
  const parts = full.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { first: null, last: null };
  if (parts.length === 1) return { first: parts[0], last: null };
  return { first: parts[0], last: parts.slice(1).join(" ") };
}
