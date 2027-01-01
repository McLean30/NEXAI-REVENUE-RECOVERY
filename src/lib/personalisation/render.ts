/**
 * Mandatory personalisation: ONE renderer for every customer-facing message
 * (email and SMS campaigns, follow-ups, reply drafts, NRR 14 / Atlas drafts).
 *
 * The facts come only from the database's verified context
 * (nrr_private.personalisation_context): first name, client business name and,
 * where the campaign needs it, ONE completed service or quotation with its
 * source id. Nothing a browser or Make sends counts as verification.
 *
 * The renderer never invents anything: a token whose fact is missing, an
 * unknown token, a quotation described as completed work, a second greeting or
 * signature, or a leftover placeholder means the message is HELD for review.
 */

export type PersonalisationBasis = "first_name" | "completed_service" | "quote";
export type HistoryType = "quote" | "completed_service";
export type MessageKind = "campaign" | "follow_up" | "reply";
export type MessageChannel = "email" | "sms";

export interface VerifiedHistory {
  type: HistoryType; description: string; date: string | null; source_id: string; reference?: string | null;
  /** Completed services: the next service due, only when recorded or worked out from the client's own catalogue interval. */
  next_due?: string | null;
}

export interface VerifiedContext {
  ok: boolean;
  missing: string[];
  reason: string | null;
  client_id: string;
  customer_id: string;
  business_name: string | null;
  first_name: string | null;
  basis: PersonalisationBasis;
  history: VerifiedHistory | null;
  source_id: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (v: unknown, max = 200) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

/** Validate the shape of a context the database returned. Anything malformed is treated as unverified. */
export function parseContext(x: unknown): VerifiedContext | null {
  if (!x || typeof x !== "object") return null;
  const o = x as Record<string, unknown>;
  const client = str(o.client_id, 40), customer = str(o.customer_id, 40);
  if (!client || !customer || !UUID.test(client) || !UUID.test(customer)) return null;
  const basis = o.basis === "quote" || o.basis === "completed_service" ? o.basis : "first_name";
  let history: VerifiedHistory | null = null;
  if (o.history && typeof o.history === "object") {
    const h = o.history as Record<string, unknown>;
    const type = h.type === "quote" || h.type === "completed_service" ? h.type : null;
    const description = str(h.description, 120);
    const source = str(h.source_id, 120);
    const date = typeof h.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(h.date) ? h.date : null;
    const nextDue = type === "completed_service" && typeof h.next_due === "string" && /^\d{4}-\d{2}-\d{2}$/.test(h.next_due) ? h.next_due : null;
    if (type && description && source) history = { type, description, date, source_id: source, reference: str(h.reference, 100), next_due: nextDue };
  }
  const missing = Array.isArray(o.missing) ? o.missing.filter((m): m is string => typeof m === "string").slice(0, 10) : [];
  // "ok" must agree with the facts: a context claiming ok without a first name (or the needed history) is not trusted.
  const factsOk = !!str(o.first_name, 40) && !!str(o.business_name, 200) && (basis === "first_name" || history?.type === basis);
  return {
    ok: o.ok === true && missing.length === 0 && factsOk,
    missing: o.ok === true && !factsOk ? [...missing, "inconsistent_context"] : missing,
    reason: str(o.reason, 300) ?? (o.ok === true && !factsOk ? "The verified facts are incomplete." : null),
    client_id: client.toLowerCase(), customer_id: customer.toLowerCase(),
    business_name: str(o.business_name, 200), first_name: str(o.first_name, 40),
    basis, history, source_id: str(o.source_id, 120) ?? `contact:${customer}`,
  };
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "in March" (this year), "last March" (last year), "in March 2024" (older). Future or missing dates: null (never invented). */
export function historyWhen(date: string | null, now: Date): string | null {
  if (!date) return null;
  const [y, m] = date.split("-").map(Number);
  if (!y || !m || m < 1 || m > 12) return null;
  const ny = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", year: "numeric" }).format(now));
  const nm = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", month: "numeric" }).format(now));
  if (y > ny || (y === ny && m > nm)) return null;
  if (y === ny) return `in ${MONTHS[m - 1]}`;
  if (y === ny - 1) return `last ${MONTHS[m - 1]}`;
  return `in ${MONTHS[m - 1]} ${y}`;
}

/** "your new boiler installation" from "a new boiler installation" / "New boiler installation" (proper nouns kept). */
export function historyObject(description: string): string {
  let d = description.trim().replace(/^(a|an|the|your)\s+/i, "");
  if (/^[A-Z][a-z]/.test(d)) d = d[0].toLowerCase() + d.slice(1);
  return `your ${d}`;
}

/** The only sentence that may describe history, by type: a quote is never described as completed work. */
export function historySentence(h: VerifiedHistory, now: Date): string {
  const when = historyWhen(h.date, now);
  return h.type === "quote"
    ? `we sent you a quote for ${historyObject(h.description)}${when ? ` ${when}` : ""}`
    : `we completed ${historyObject(h.description)}${when ? ` ${when}` : ""}`;
}

/** "is due in March", "was due in November", "is due this month" (London time). Null without a recorded or derived date. */
export function dueWhen(date: string | null | undefined, now: Date): string | null {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const [y, m] = date.split("-").map(Number);
  if (m < 1 || m > 12) return null;
  const ny = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", year: "numeric" }).format(now));
  const nm = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", month: "numeric" }).format(now));
  const month = MONTHS[m - 1] + (y === ny ? "" : ` ${y}`);
  if (y === ny && m === nm) return "is due this month";
  return y < ny || (y === ny && m < nm) ? `was due in ${month}` : `is due in ${month}`;
}

export const PERSONALISATION_TOKENS = ["first_name", "business_name", "history_description", "history_when", "history_sentence", "previous_service", "next_service_due",
  "next_service_when", "quote_reference"] as const;

/** Tokens that use the customer's recorded history: a history-based campaign must use at least one of them. */
export const HISTORY_TOKENS: readonly PersonalisationToken[] = ["history_description", "history_when", "history_sentence", "previous_service", "next_service_due", "next_service_when", "quote_reference"];

/** What each token is, for the operator (shown next to the editor). */
export const TOKEN_HELP: Record<PersonalisationToken, { label: string; example: string; needs: "first_name" | "completed_service" | "quote" | "any_history" }> = {
  first_name: { label: "Customer's first name", example: "Sarah", needs: "first_name" },
  business_name: { label: "Your business name", example: "Example Heating", needs: "first_name" },
  history_sentence: { label: "What you did or quoted, and when", example: "we completed your annual boiler service last January", needs: "any_history" },
  history_description: { label: "The service or quotation", example: "Annual boiler service", needs: "any_history" },
  history_when: { label: "When it was", example: "last January", needs: "any_history" },
  previous_service: { label: "Last completed service", example: "Annual boiler service", needs: "completed_service" },
  next_service_due: { label: "Next service due date", example: "14 January 2027", needs: "completed_service" },
  next_service_when: { label: "When the next service is due", example: "is due this month", needs: "completed_service" },
  quote_reference: { label: "Quotation reference", example: "Q-1042", needs: "quote" },
};
export type PersonalisationToken = (typeof PERSONALISATION_TOKENS)[number];
/** Brevo's own first-name token (campaign emails): rendered in previews from the same verified first name. */
export const BREVO_FIRSTNAME = /\{\{\s*contact\.FIRSTNAME(?:\s*\|\s*default:\s*"[^"]*")?\s*\}\}/g;
const TOKEN = /\{\{\s*([a-z_]+)\s*\}\}/g;

export type RenderProblem =
  | "unverified" | "identity_mismatch" | "unknown_placeholder" | "missing_fact" | "unresolved_placeholder"
  | "quote_described_as_completed" | "duplicate_greeting" | "duplicate_signature" | "duplicate_history" | "empty" | "history_not_used";

export type RenderResult = { ok: true; text: string; sourceId: string } | { ok: false; problem: RenderProblem; reason: string };

const COMPLETED_CLAIM = /\b(we(?:'ve| have)?|i(?:'ve| have)?)\s+(?:recently\s+)?(serviced|installed|fitted|completed|carried out|repaired|replaced|upgraded|finished)\b/i;
const GREETING_LINE = /^\s*(hi|hello|dear|hey|good (?:morning|afternoon|evening))\b/i;
/** A line that is only a sign-off ("Kind regards,", "Thanks", "Best wishes!"). */
const SIGNOFF = /^\s*(kind regards|best regards|many thanks|thanks again|thanks so much|best wishes|warm regards|regards|thank you|thanks|cheers|all the best)\s*[,!.]?\s*$/i;

/** Problems in finished text that make it unsafe to send, whoever wrote it (template, NRR 14, Atlas or a person). */
export function textProblems(text: string, ctx: VerifiedContext | null): { problem: RenderProblem; reason: string } | null {
  const t = text.trim();
  if (!t) return { problem: "empty", reason: "The message is empty." };
  if (/\{\{|\}\}|\[\[|\]\]|\{%|%\}/.test(t)) return { problem: "unresolved_placeholder", reason: "A placeholder was left in the message." };
  const lines = t.split(/\n/).map((l) => l.trim()).filter(Boolean);
  const greetings = lines.filter((l) => GREETING_LINE.test(l)).length + (lines[0] && /^(hi|hello|dear)\b[^,\n]{0,40},\s*(hi|hello|dear)\b/i.test(lines[0]) ? 1 : 0);
  if (greetings > 1) return { problem: "duplicate_greeting", reason: "The message greets the customer twice." };
  const tail = lines.slice(-4);
  if (tail.filter((l) => SIGNOFF.test(l)).length > 1) return { problem: "duplicate_signature", reason: "The message signs off twice." };
  if (ctx?.business_name) {
    const esc = ctx.business_name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const inTail = tail.join("\n").match(new RegExp(`^\\s*[-–—]?\\s*(?:the\\s+)?${esc}\\s*$`, "gim"))?.length ?? 0;
    if (inTail > 1) return { problem: "duplicate_signature", reason: "The business name signs the message twice." };
  }
  if (ctx?.history) {
    const d = ctx.history.description.replace(/^(a|an|the|your)\s+/i, "").toLowerCase();
    if (d.length >= 6 && t.toLowerCase().split(d).length - 1 > 1) return { problem: "duplicate_history", reason: "The service or quotation is mentioned twice." };
  }
  if (ctx?.history?.type === "quote" && COMPLETED_CLAIM.test(t)) {
    return { problem: "quote_described_as_completed", reason: "This customer had a quotation, not completed work: the message can't say the work was done." };
  }
  if (ctx && ctx.basis === "quote" && !ctx.history && COMPLETED_CLAIM.test(t)) {
    return { problem: "quote_described_as_completed", reason: "No completed work is recorded for this customer." };
  }
  return null;
}

export interface RenderOptions {
  expectedClientId: string;
  expectedCustomerId: string;
  kind: MessageKind;
  now: Date;
  /** A subject line alone needn't mention the history (the body must): set for subjects only. */
  partOfMessage?: boolean;
  /** Other database facts for legacy SMS tokens (e.g. next_service_due), never from a browser. */
  extra?: { next_service_due?: string | null };
}

/**
 * A message whose personalisation is based on history (completed service or
 * quotation) must use at least one history placeholder. Null = fine.
 */
export function historyUseProblem(template: string, basis: PersonalisationBasis | string | null | undefined): string | null {
  if (basis !== "completed_service" && basis !== "quote") return null;
  const used = [...template.matchAll(TOKEN)].map((m) => m[1]);
  if (used.some((t) => (HISTORY_TOKENS as readonly string[]).includes(t))) return null;
  return `This message is set to use each customer's ${basis === "quote" ? "quotation" : "completed-service"} history, but the text doesn't mention it. `
    + "Add {{history_sentence}} (or another history placeholder), or change the personalisation to first name only.";
}

/** Fill a template from the verified context, or say exactly why it can't be sent. */
export function renderPersonalised(template: string, ctxIn: VerifiedContext | null, o: RenderOptions): RenderResult {
  const ctx = ctxIn;
  if (!ctx) return { ok: false, problem: "unverified", reason: "No verified customer information." };
  if (ctx.client_id !== o.expectedClientId.toLowerCase() || ctx.customer_id !== o.expectedCustomerId.toLowerCase()) {
    return { ok: false, problem: "identity_mismatch", reason: "The customer information belongs to a different customer or client." };
  }
  // Marketing messages need every mandatory fact; a reply only needs the right identity.
  if (o.kind !== "reply" && !ctx.ok) return { ok: false, problem: "unverified", reason: ctx.reason ?? "Mandatory personalisation is missing." };
  const h = ctx.history;
  const nextDue = h?.type === "completed_service" ? h.next_due ?? o.extra?.next_service_due ?? null : o.extra?.next_service_due ?? null;
  const facts: Record<PersonalisationToken, string | null> = {
    first_name: ctx.first_name,
    business_name: ctx.business_name,
    history_description: h ? h.description : null,
    history_when: h ? historyWhen(h.date, o.now) : null,
    history_sentence: h ? historySentence(h, o.now) : null,
    previous_service: h?.type === "completed_service" ? h.description : null,
    next_service_due: nextDue && /^\d{4}-\d{2}-\d{2}$/.test(nextDue)
      ? new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${nextDue}T00:00:00Z`)) : null,
    next_service_when: dueWhen(nextDue, o.now),
    quote_reference: h?.type === "quote" ? h.reference ?? null : null,
  };
  let problem: { problem: RenderProblem; reason: string } | null = null;
  const filled = template.replace(BREVO_FIRSTNAME, () => {
    if (!ctx.first_name) problem ??= { problem: "missing_fact", reason: "No verified first name." };
    return ctx.first_name ?? "";
  }).replace(TOKEN, (whole, key: string, offset: number, all: string) => {
    if (!(PERSONALISATION_TOKENS as readonly string[]).includes(key)) { problem ??= { problem: "unknown_placeholder", reason: `Unknown placeholder {{${key}}}.` }; return whole; }
    const v = facts[key as PersonalisationToken];
    if (!v) { problem ??= { problem: "missing_fact", reason: `{{${key}}} has no verified value for this customer.` }; return whole; }
    const before = all.slice(0, offset);
    const startsSentence = !before.trim() || /[.!?]\s*$/.test(before) || /\n\s*$/.test(before);
    return startsSentence ? v[0].toUpperCase() + v.slice(1) : v;
  });
  if (problem) return { ok: false, ...(problem as { problem: RenderProblem; reason: string }) };
  const text = filled.replace(/[ \t]{2,}/g, " ").replace(/ +([,.!?])/g, "$1").trim();
  const p = textProblems(text, ctx);
  if (p) return { ok: false, ...p };
  // A campaign or follow-up based on history must actually use it: never quietly sent as a first-name-only message.
  if (o.kind !== "reply" && !o.partOfMessage) {
    const reason = historyUseProblem(template, ctx.basis);
    if (reason) return { ok: false, problem: "history_not_used", reason };
  }
  return { ok: true, text, sourceId: h?.source_id ?? ctx.source_id };
}

/** Classes whose replies must never carry marketing history (safety, complaints, opt-outs, admin). */
export const NO_HISTORY_CLASSES = new Set([
  "opt_out", "opt_out_request", "complaint", "potential_safety_emergency", "safety_emergency", "unsubscribe", "wrong_number", "data_request", "administrative",
]);

export interface DraftInput {
  ctx: VerifiedContext | null;
  expectedClientId: string;
  expectedCustomerId: string;
  channel: MessageChannel;
  kind: MessageKind;
  /** The core message a person (or a template) wrote, without greeting or signature. */
  core: string;
  /** Conversation classification, for replies. */
  classification?: string | null;
  now: Date;
}

/** Same shape as NRR 14's result_json, so the deterministic path and NRR 14 are interchangeable. */
export type DraftResult =
  | { status: "draft_for_review"; requires_human_review: true; draft: string; source_id: string; provider: "deterministic" | "nrr14" }
  | { status: "needs_review"; requires_human_review: true; reason: string; draft: ""; provider: "deterministic" | "nrr14" };

const needs = (reason: string, provider: "deterministic" | "nrr14" = "deterministic"): DraftResult => ({ status: "needs_review", requires_human_review: true, reason, draft: "", provider });

/** Remove a greeting line and a sign-off the core already has, so they are never doubled. */
export function splitCore(text: string, businessName: string | null): { core: string; hadGreeting: boolean; hadSignoff: boolean } {
  let lines = text.trim().split(/\n/);
  let hadGreeting = false, hadSignoff = false;
  if (lines[0] && GREETING_LINE.test(lines[0])) {
    const rest = lines[0].replace(/^\s*(hi|hello|dear|hey|good (?:morning|afternoon|evening))\b[^,\n]{0,40},?\s*/i, "");
    lines = rest.trim() ? [rest, ...lines.slice(1)] : lines.slice(1);
    hadGreeting = true;
  }
  const esc = businessName ? businessName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : null;
  for (let i = 0; i < 3 && lines.length; i++) {
    const last = lines[lines.length - 1].trim();
    if (!last) { lines.pop(); continue; }
    if (SIGNOFF.test(last) || (esc && new RegExp(`^[-–—]?\\s*(?:the\\s+)?${esc}$`, "i").test(last))) { lines.pop(); hadSignoff = true; continue; }
    break;
  }
  return { core: lines.join("\n").trim(), hadGreeting, hadSignoff };
}

/**
 * Deterministic personalised draft (no Make credits). Campaigns and follow-ups:
 * greeting + the one verified history sentence (when the basis needs it) + core +
 * sign-off. Replies stay natural: greeting + core + sign-off, never marketing
 * history, and never for safety, complaint, opt-out or admin replies.
 */
export function composeDraft(i: DraftInput): DraftResult {
  const ctx = i.ctx;
  if (!ctx) return needs("No verified customer information.");
  if (ctx.client_id !== i.expectedClientId.toLowerCase() || ctx.customer_id !== i.expectedCustomerId.toLowerCase()) return needs("The customer information belongs to a different customer or client.");
  if (i.kind !== "reply" && !ctx.ok) return needs(ctx.reason ?? "Mandatory personalisation is missing.");
  const { core } = splitCore(i.core, ctx.business_name);
  if (!core) return needs("There is no message to personalise.");
  if (/\{\{|\[\[/.test(core)) return needs("The message still contains placeholders.");
  const sms = i.channel === "sms";
  const greeting = ctx.first_name ? `Hi ${ctx.first_name},` : "Hi,";
  const addHistory = i.kind !== "reply" && ctx.basis !== "first_name" && !!ctx.history && !NO_HISTORY_CLASSES.has(i.classification ?? "")
    && !core.toLowerCase().includes(ctx.history.description.replace(/^(a|an|the|your)\s+/i, "").toLowerCase());
  const history = addHistory ? historySentence(ctx.history!, i.now) : null;
  const opener = history ? `${history[0].toUpperCase()}${history.slice(1)}.` : null;
  const signoff = ctx.business_name ? (sms ? ctx.business_name : `Kind regards,\n${ctx.business_name}`) : null;
  const optOut = sms && i.kind !== "reply" && !/\bstop\b/i.test(core) ? "Reply STOP to opt out." : null;
  const draft = sms
    ? [greeting, opener, core, signoff ? `- ${signoff}` : null, optOut].filter(Boolean).join(" ")
    : [greeting, "", [opener, core].filter(Boolean).join(" "), "", signoff].filter((x) => x !== null).join("\n");
  const p = textProblems(draft, ctx);
  if (p) return needs(p.reason);
  return { status: "draft_for_review", requires_human_review: true, draft, source_id: ctx.history && addHistory ? ctx.history.source_id : ctx.source_id, provider: "deterministic" };
}

const MONEY_OR_OFFER = /£\s?\d|\b\d+(?:\.\d+)?\s?%|\b(discount|% off|free of charge|special offer|voucher|promo code|cashback|price match)\b/i;
const BOOKING_CLAIM = /\b(you(?:'re| are) booked|booking (?:is )?confirmed|confirmed your (?:appointment|booking)|we(?:'ve| have) booked|see you on)\b/i;

/**
 * Extra checks for text an AI wrote (NRR 14, NRR 11B, Atlas): no prices,
 * discounts, bookings or dates the verified facts don't support, and the
 * verified first name must be the one used.
 */
export function aiDraftProblems(draft: string, ctx: VerifiedContext, approvedCore?: string): string | null {
  const base = textProblems(draft, ctx);
  if (base) return base.reason;
  const allowed = (approvedCore ?? "");
  if (MONEY_OR_OFFER.test(draft) && !MONEY_OR_OFFER.test(allowed)) return "The draft mentions a price, discount or offer that isn't in the approved message.";
  if (BOOKING_CLAIM.test(draft)) return "The draft claims a booking that NRR hasn't recorded.";
  const dates = draft.match(/\b\d{1,2}(?:st|nd|rd|th)?\s+(January|February|March|April|May|June|July|August|September|October|November|December)\b|\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/gi) ?? [];
  if (dates.length && !dates.every((d) => allowed.includes(d))) return "The draft contains a date that isn't in the verified facts.";
  if (ctx.first_name && GREETING_LINE.test(draft) && !new RegExp(`^\\s*(hi|hello|dear|hey)\\s+${ctx.first_name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(draft)) {
    return "The draft greets a different name from the verified first name.";
  }
  if (ctx.history?.date) {
    const when = new Date(`${ctx.history.date}T00:00:00Z`);
    const month = MONTHS[when.getUTCMonth()];
    const mentioned = [...draft.matchAll(/\b(January|February|March|April|May|June|July|August|September|October|November|December)\b/g)].map((m) => m[1]);
    if (mentioned.some((m) => m !== month) && !mentioned.every((m) => allowed.includes(m))) return "The draft mentions a month that doesn't match the verified history.";
  } else if (/\b(January|February|March|April|May|June|July|August|September|October|November|December)\b/.test(draft) && !/\b(January|February|March|April|May|June|July|August|September|October|November|December)\b/.test(allowed)) {
    return "The draft mentions a date, but no date is recorded for this customer.";
  }
  return null;
}

/** NRR 14's personalisation_json, built ONLY from the verified context (Make's "verified" is our decision, not Make's). */
export function personalisationJson(ctx: VerifiedContext): Record<string, unknown> {
  return {
    client_id: ctx.client_id, customer_id: ctx.customer_id, verified: ctx.ok, source_id: ctx.history?.source_id ?? ctx.source_id,
    business_name: ctx.business_name, first_name: ctx.first_name,
    type: ctx.history?.type ?? null, description: ctx.history?.description ?? null, date: ctx.history?.date ?? null,
  };
}
