/**
 * Automatic copy checks for AI-generated campaign drafts.
 *
 * They never change the text, approve anything or affect marketing
 * eligibility; they flag things a person must look at before a campaign can go
 * any further: offers or prices that weren't approved, links or phone numbers
 * that weren't supplied, guarantees, internal notes, leftover or unsupported
 * placeholders, missing sender details, generic or pushy wording, unsupported
 * claims about customers, excessive length, and wording that wrongly presents
 * a re-engagement email as non-marketing.
 *
 * Brevo's approved first-name placeholder {{ contact.FIRSTNAME|default:"there" }}
 * is allowed exactly as written; any other placeholder is flagged. Content
 * review stays separate from eligibility, Brevo draft creation and sending.
 */

import { BREVO_FIRSTNAME_TOKEN, withoutApprovedTokens } from "./personalisation";

export interface CopyFields {
  subject: string;
  emailBody: string;
  followUpEmail: string;
  callToAction: string;
}

export type ReviewPart = "Subject line" | "Main email" | "Follow-up email" | "Call to action";

/**
 * fix: must be corrected before the copy is used (placeholders, invented offers or links, false permission claims).
 * review: a person should check it's true and appropriate.
 * tip: style only. Never blocks anything and isn't counted as an issue to resolve.
 */
export type FlagSeverity = "fix" | "review" | "tip";

export interface ReviewFlag {
  part: ReviewPart;
  message: string;
  severity: FlagSeverity;
  /** Stable identifier for the kind of check (for tests and grouping). */
  code: string;
  /** A concrete way to fix it, where the message doesn't already say. */
  suggestion?: string;
}

export const SEVERITY_LABELS: Record<FlagSeverity, string> = { fix: "Must fix", review: "Check this", tip: "Style suggestion" };

/** Issues a person should resolve or check. Style tips are excluded: they never block anything. */
export const issueCount = (flags: ReviewFlag[]) => flags.filter((f) => f.severity !== "tip").length;

export interface ReviewContext {
  approvedOffer: string | null;
  ctaUrl: string | null;
  /** The client's business name, to check the email says who it's from. */
  businessName?: string | null;
}

/** Word limits for a short, human re-engagement email. */
export const MAX_WORDS = { "Main email": 200, "Follow-up email": 120 } as const;
export const MAX_SUBJECT_CHARS = 60;

interface Ctx { offer: boolean; url: string | null }

/** First-name placeholders from other tools, or Brevo's own without its fallback. Brevo would print these literally. */
const WRONG_FIRST_NAME =
  /\{\{\s*contact\.FIRSTNAME\s*\}\}|\{\{\s*contact\.FIRSTNAME\s*\|\s*default\s*:\s*(?!"there"\s*\}\})[^}]*\}\}|\{\{\s*(?:first_?name|firstname|name)\s*\}\}|\{\s*(?:first_?name|firstname|name|customer_name)\s*\}|\[\[?\s*(?:first ?name|firstname|name|NRR_FIRSTNAME)\s*\]?\]|\*\|FNAME\|\*|%FIRSTNAME%|<first ?name>/gi;

/** Any leftover placeholder: {word}, {{…}}, [Word], [[…]], %WORD%, *|…|*, "insert … here". */
const PLACEHOLDER = /\{\{[^}\n]{1,80}\}\}|\{[A-Za-z_][\w .-]{1,60}\}|\[\[[^\]\n]{1,60}\]\]|\[[A-Za-z][^\]\n]{1,40}\]|%[A-Z_]{3,30}%|\*\|[A-Z_]{2,20}\|\*|\binsert [a-z ]{2,20} here\b|\blorem ipsum\b/g;

const GENERIC = [
  "valued customer", "dear customer", "hope this email finds you well", "hope this finds you well", "don't miss out", "do not miss out",
  "exclusive", "act now", "limited time", "reach out", "touch base", "at your earliest convenience", "we would love to", "we'd love to",
  "look no further", "game-changer", "game changer", "unbeatable", "second to none", "world-class", "cutting-edge", "best-in-class",
  "hassle-free", "seamless", "solutions", "leverage", "take advantage", "click here",
];

const CHECKS: { code: string; severity: FlagSeverity; re: RegExp; message: string; suggestion?: string; when?: (c: Ctx) => boolean }[] = [
  { code: "internal_note", severity: "fix", re: /\b(?:no|without an?) approved offer\b|\bapproved offer (?:is|was) (?:not|absent)|\binternal note\b|\bnote to (?:self|reviewer)\b/i, message: "Contains an internal note. Remove it from customer-facing copy." },
  { code: "unapproved_offer", severity: "fix", suggestion: "Describe the service instead of a price or deal, or add the offer when running the analysis if the business has approved one.", re: /(?:£|\$|€)\s?\d|\b\d{1,3}\s?% (?:off|discount)|\bdiscount|\bspecial offer|\bpromo(?:tion|code)?\b|\bvoucher|\bfree (?:of charge|service|check|quote|gift|inspection)|\bsave (?:£|up to|money)|\bhalf price|\bbook now and (?:get|save)/i, message: "Mentions a price, discount or offer, but no offer was approved. Remove it unless the business has agreed it.", when: (c) => !c.offer },
  { code: "invented_link", severity: "fix", suggestion: "Ask people to reply to the email instead.", re: /\b(?:https?:\/\/|www\.)\S+/i, message: "Contains a web link that wasn't supplied. Don't add booking links that don't exist.", when: (c) => !c.url },
  { code: "phone_number", severity: "review", re: /(?:\+44\s?\(?0?\)?|\b0)\d{2,4}[\s-]?\d{3,4}[\s-]?\d{3,4}\b/, message: "Contains a telephone number. Only use numbers the business has supplied." },
  { code: "guarantee", severity: "review", re: /\bguarantee(?:d|s)?\b|\bpromise you\b|\b100% (?:satisfaction|safe)\b/i, message: "Makes a guarantee or promise. Check the business can stand behind it." },
  { code: "testimonials", severity: "review", re: /\b(?:testimonial|rated \d|five[- ]star|5[- ]star)\b/i, message: "Refers to reviews or testimonials. Don't include unverified claims." },
  {
    code: "customer_history_claim", severity: "review",
    suggestion: "For example: \"It's been a while since we last looked after your boiler\" works for everyone in a lapsed-customer segment.",
    re: /\bwe (?:noticed|can see|have noticed|saw) (?:that )?you\b|\bour records show\b|\byou (?:recently|told us|mentioned|asked us)\b|\bon your last visit\b|\blast time we (?:visited|came|spoke)\b|\byour last (?:visit|service|appointment) (?:was|on) \w/i,
    message: "Makes a claim about the customer's own history. Only say what is true for everyone in this segment (for example, that they used the business before).",
  },
  {
    code: "non_marketing_claim", severity: "fix",
    re: /\bnot an? (?:sales|marketing|promotional|advertising) (?:email|message)\b|\bthis is not (?:a )?(?:marketing|sales|an advert)\b|\bisn'?t an? (?:sales|marketing) (?:email|message)\b|\bno sales pitch\b|\bservice (?:message|notice|announcement)\b|\bjust a courtesy (?:email|message|reminder)\b/i,
    message: "Describes the email as non-marketing. A friendly re-engagement email is still direct marketing, so marketing eligibility and consent rules apply whatever the wording. Remove this claim.",
  },
  {
    code: "permission_claim", severity: "fix",
    re: /\byou (?:have )?(?:agreed|signed up|opted[- ]in|subscribed|consented|asked us) to (?:receive|hear|get|be contacted)|\byou (?:gave|have given) (?:us )?(?:your )?(?:permission|consent)\b|\b(?:because|as) you(?:'re| are) (?:subscribed|on our (?:mailing )?list)\b|\bas (?:you )?requested,? (?:we|here)/i,
    message: "Says the customer gave permission to be contacted. Only state this if verified consent is recorded for every recipient; otherwise remove it.",
    suggestion: "Leave permission out of the copy. Eligibility is checked separately for each contact before anything can be sent.",
  },
  {
    code: "loyalty_claim", severity: "review",
    re: /\bas (?:one of )?our (?:most )?(?:loyal|valued|best|regular|favourite) customers?\b|\byou(?:'ve| have) been (?:with us|a customer) for \d+|\bour (?:top|vip) customers?\b/i,
    message: "Describes the customer as loyal, regular or long-standing. That may not be true for everyone in the segment.",
    suggestion: "Stick to what's true for the whole segment, such as having used the business before.",
  },
];

/** Every placeholder Brevo would print literally (anything except its exact first-name token). */
export function unresolvedPlaceholders(text: string): string[] {
  const rest = withoutApprovedTokens(text);
  return [...new Set([...(rest.match(WRONG_FIRST_NAME) ?? []), ...(rest.match(PLACEHOLDER) ?? [])])].slice(0, 5);
}

export const wordCount = (text: string) => (text.trim().match(/[A-Za-z0-9£€$%'’-]+/g) ?? []).length;

export function reviewFlags(f: CopyFields, ctx: ReviewContext): ReviewFlag[] {
  const c: Ctx = { offer: Boolean(ctx.approvedOffer), url: ctx.ctaUrl };
  const parts: [ReviewPart, string][] = [["Subject line", f.subject], ["Main email", f.emailBody], ["Follow-up email", f.followUpEmail], ["Call to action", f.callToAction]];
  const flags: ReviewFlag[] = [];
  const add = (part: ReviewPart, message: string, severity: FlagSeverity, code: string, suggestion?: string) => {
    if (!flags.some((x) => x.part === part && x.message === message)) flags.push({ part, message, severity, code, ...(suggestion ? { suggestion } : {}) });
  };

  for (const [part, original] of parts) {
    if (!original) continue;
    const text = withoutApprovedTokens(original);

    // Placeholders: first-name ones get a specific fix; anything else must be replaced by real content.
    const wrongNames = [...new Set(text.match(WRONG_FIRST_NAME) ?? [])];
    if (wrongNames.length) add(part, `Uses an unsupported first-name placeholder (${wrongNames.slice(0, 3).join(", ")}). Use Brevo's placeholder exactly: ${BREVO_FIRSTNAME_TOKEN}`, "fix", "wrong_personalisation");
    const others = [...new Set((text.match(PLACEHOLDER) ?? []).filter((p) => !wrongNames.includes(p)))];
    if (others.length) add(part, `Contains an unresolved placeholder (${others.slice(0, 3).join(", ")}). Replace it with real text or remove it.`, "fix", "unresolved_placeholder");
    if ((part === "Subject line" || part === "Call to action") && original.includes(BREVO_FIRSTNAME_TOKEN)) {
      add(part, "Uses the first-name placeholder outside the email bodies, where it isn't supported here.", "fix", "personalisation_outside_body", "Use the customer's first name only in the main or follow-up email.");
    }

    for (const check of CHECKS) if ((!check.when || check.when(c)) && check.re.test(text)) add(part, check.message, check.severity, check.code, check.suggestion);

    const lower = text.toLowerCase();
    const generic = GENERIC.filter((g) => lower.includes(g));
    if (generic.length) add(part, `Sounds generic or salesy ("${generic.slice(0, 3).join('", "')}"). Say it the way the business owner would.`, "tip", "generic_language");

    if (c.url) {
      const allowed = new URL(c.url).host;
      for (const m of text.matchAll(/\bhttps?:\/\/[^\s)]+/gi)) {
        try {
          if (new URL(m[0]).host !== allowed) add(part, "Contains a link to a different website from the one supplied.", "fix", "other_site_link");
        } catch {
          /* not a URL */
        }
      }
    }
  }

  // Length
  for (const part of ["Main email", "Follow-up email"] as const) {
    const text = part === "Main email" ? f.emailBody : f.followUpEmail;
    const n = wordCount(withoutApprovedTokens(text));
    if (n > MAX_WORDS[part]) add(part, `Long for a re-engagement email (${n} words). Aim for under ${MAX_WORDS[part]}: short, plain paragraphs read better.`, "tip", "too_long");
    const repeated = repeatedPhrase(text);
    if (repeated) add(part, `Repeats the phrase "${repeated}". Saying it once reads more naturally.`, "tip", "repetitive");
  }
  if (f.subject.trim().length > MAX_SUBJECT_CHARS) add("Subject line", `Long subject line (${f.subject.trim().length} characters). Keep it under ${MAX_SUBJECT_CHARS} so it isn't cut off on phones.`, "tip", "subject_too_long");
  if (f.followUpEmail.trim() && f.emailBody.trim() && followUpRepeats(f.emailBody, f.followUpEmail)) {
    add("Follow-up email", "Repeats much of the main email. A follow-up works best as a short, different nudge.", "tip", "followup_repeats",
      "Keep it to two or three sentences, for example a brief reminder that they can reply any time.");
  }

  // Sender: the email should say who it's from.
  const business = ctx.businessName?.trim();
  if (business && f.emailBody.trim() && !f.emailBody.toLowerCase().includes(business.toLowerCase())) {
    add("Main email", `Doesn't mention ${business}. Sign off with the business name so the customer knows who it's from.`, "review", "missing_business");
  }
  if (business && f.followUpEmail.trim() && !f.followUpEmail.toLowerCase().includes(business.toLowerCase())) {
    add("Follow-up email", `Doesn't mention ${business}. A short sign-off with the business name helps.`, "tip", "missing_business_followup");
  }

  if (!f.subject.trim()) add("Subject line", "Choose or write a subject line.", "fix", "empty_subject");
  if (!f.emailBody.trim()) add("Main email", "The main email is empty.", "fix", "empty_body");
  if (f.emailBody.trim() && !f.callToAction.trim()) add("Call to action", "There's no call to action, so the customer may not know what to do next.", "review", "missing_cta", "For example: \"Reply to this email to arrange a time.\"");
  return flags;
}

const STOP = new Set(["the", "a", "an", "and", "or", "to", "of", "in", "on", "for", "with", "at", "by", "is", "it", "be", "we", "you", "your", "our", "us", "i", "if", "this", "that", "so", "as", "are", "was", "just", "any", "all", "can", "will", "would", "have", "has", "do"]);
const words = (t: string) => (withoutApprovedTokens(t).toLowerCase().match(/[a-z0-9£'’-]+/g) ?? []).map((w) => w.replace(/’/g, "'"));

/** A four-word phrase used more than once (not just common words), or null. */
export function repeatedPhrase(text: string): string | null {
  const w = words(text);
  const seen = new Map<string, number>();
  for (let i = 0; i + 4 <= w.length; i++) {
    const gram = w.slice(i, i + 4);
    if (gram.filter((x) => !STOP.has(x)).length < 2) continue;
    const key = gram.join(" ");
    const prev = seen.get(key);
    if (prev !== undefined && i - prev >= 4) return key; // not an overlapping run like "very very very very"
    if (prev === undefined) seen.set(key, i);
  }
  return null;
}

/** True when the follow-up reuses a large share of the main email's wording. */
export function followUpRepeats(main: string, followUp: string): boolean {
  const grams = (t: string) => {
    const w = words(t);
    const out = new Set<string>();
    for (let i = 0; i + 5 <= w.length; i++) out.add(w.slice(i, i + 5).join(" "));
    return out;
  };
  const a = grams(main);
  const b = grams(followUp);
  if (b.size < 4) return false;
  let shared = 0;
  for (const g of b) if (a.has(g)) shared++;
  return shared / b.size >= 0.35;
}
