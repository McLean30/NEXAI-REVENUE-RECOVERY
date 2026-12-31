/**
 * Atlas — AI Revenue Manager — request/response contract (Make NRR 10 family:
 * 10, 10A–10D; NOT modified or activated here).
 *
 * Atlas is ADVISORY ONLY. It never sends email/SMS, launches or approves
 * campaigns, removes suppressions, confirms appointments, changes financial
 * records, marks jobs paid or changes permissions. Anything in a response
 * that looks like an instruction to do so is dropped and reported as a warning.
 *
 * Money crosses this boundary as integer GBP minor units (pence) with an
 * explicit unit. Unknown is null — never 0.
 */

import { z } from "zod";

export const ATLAS_REQUEST_TYPES = [
  "chat", "morning_briefing", "losing_revenue", "dormant_customers", "outstanding_quotations", "fill_diary", "priority_leads",
  "next_campaign", "campaign_performance", "recovered_revenue", "outstanding_commission", "system_health", "cross_selling",
  "highest_value_quotes", "price_review", "fill_tomorrow", "awaiting_client_updates", "unpaid_completed_jobs", "commission_this_month",
  "overdue_settlements", "campaigns_by_revenue", "attribution_discrepancies", "explain_month", "top_actions",
  // Customer Intelligence (Stage 4 Build 2) — advisory only.
  "database_audit", "top_opportunities", "service_reminders", "high_value_dormant", "overdue_quotes", "spare_appointments",
  "explain_opportunity", "explain_customer", "weekly_priorities", "contact_conflicts", "database_health",
] as const;
export type AtlasRequestType = (typeof ATLAS_REQUEST_TYPES)[number];

export const QUICK_ACTIONS: { type: Exclude<AtlasRequestType, "chat">; label: string; prompt: string }[] = [
  { type: "morning_briefing", label: "Morning briefing", prompt: "Give me this morning's briefing." },
  { type: "losing_revenue", label: "Where am I losing revenue?", prompt: "Where is revenue being lost?" },
  { type: "dormant_customers", label: "Dormant customers", prompt: "Which customers have gone quiet?" },
  { type: "outstanding_quotations", label: "Outstanding quotations", prompt: "What quotations are still outstanding?" },
  { type: "fill_diary", label: "Fill the diary", prompt: "How could we fill the diary in the next few weeks?" },
  { type: "priority_leads", label: "Priority leads", prompt: "Which leads need attention first?" },
  { type: "next_campaign", label: "Next campaign", prompt: "What campaign should we run next?" },
  { type: "campaign_performance", label: "Campaign performance", prompt: "How are campaigns performing?" },
  { type: "recovered_revenue", label: "Recovered revenue", prompt: "How much revenue has been recovered?" },
  { type: "outstanding_commission", label: "Outstanding commission", prompt: "What commission is outstanding?" },
  { type: "system_health", label: "System health", prompt: "Is everything working?" },
  { type: "cross_selling", label: "Cross-selling", prompt: "What cross-selling opportunities are there?" },
  { type: "top_actions", label: "Top 5 actions", prompt: "What are the five most important things to do now?" },
  { type: "explain_month", label: "Explain this month", prompt: "Explain this month's performance." },
  { type: "highest_value_quotes", label: "Highest-value quotations", prompt: "Which outstanding quotations are worth the most?" },
  { type: "price_review", label: "Quotations needing a price check", prompt: "Which quotations need a price review?" },
  { type: "fill_tomorrow", label: "Fill tomorrow", prompt: "How can we fill tomorrow's free appointments?" },
  { type: "awaiting_client_updates", label: "Awaiting client updates", prompt: "Which handed-over leads are waiting for a client update?" },
  { type: "unpaid_completed_jobs", label: "Completed but unpaid", prompt: "Which completed jobs haven't been paid?" },
  { type: "commission_this_month", label: "Commission this month", prompt: "How much commission has been earned this month?" },
  { type: "overdue_settlements", label: "Overdue settlements", prompt: "Which clients are overdue on settlements?" },
  { type: "campaigns_by_revenue", label: "Campaigns by confirmed revenue", prompt: "Which campaigns produced the most confirmed revenue?" },
  { type: "attribution_discrepancies", label: "Attribution discrepancies", prompt: "What attribution discrepancies need resolving?" },
  { type: "database_audit", label: "Audit the database", prompt: "Audit this customer database." },
  { type: "top_opportunities", label: "Top opportunities", prompt: "What are the top opportunities right now?" },
  { type: "service_reminders", label: "Service reminders", prompt: "Which customers are due or overdue a service?" },
  { type: "high_value_dormant", label: "High-value dormant", prompt: "Which high-value customers have gone quiet?" },
  { type: "overdue_quotes", label: "Overdue quotations", prompt: "Which quotations are overdue for follow-up or a price review?" },
  { type: "spare_appointments", label: "Spare appointments", prompt: "Which spare appointments could be filled?" },
  { type: "weekly_priorities", label: "This week's priorities", prompt: "What should we focus on this week?" },
  { type: "contact_conflicts", label: "Contact conflicts", prompt: "Which customers can't be contacted, and why?" },
  { type: "database_health", label: "Database health", prompt: "How healthy is the customer database?" },
];

/** Request types that need a record id in the message (asked from that record's page, not the quick action list). */
export const FOCUS_REQUEST_TYPES = ["explain_opportunity", "explain_customer"] as const;

/** Input contract. IDs are set by the server from the session and the conversation, never by the browser. */
export interface AtlasRequest {
  request_id: string;
  conversation_id: string;
  operator_id: string;
  client_id: string | null;
  campaign_id: string | null;
  customer_id: string | null;
  request_type: AtlasRequestType;
  message: string;
  simulation_mode: boolean;
}

export const MONEY_KINDS = [
  "historical_revenue", "outstanding_quotation_value", "estimated_opportunity_value", "confirmed_recovered_revenue",
  "commission_earned", "commission_received", "commission_outstanding",
] as const;
/** Money that is possible, not received: shown apart from confirmed figures. */
export const POTENTIAL_MONEY_KINDS = new Set<string>(["outstanding_quotation_value", "estimated_opportunity_value"]);
/** Questions about money: the only answers that show the financial summary panel (plus the morning briefing). */
export const FINANCIAL_REQUEST_TYPES = new Set<string>([
  "morning_briefing", "losing_revenue", "outstanding_quotations", "recovered_revenue", "outstanding_commission", "highest_value_quotes",
  "unpaid_completed_jobs", "commission_this_month", "overdue_settlements", "campaigns_by_revenue", "explain_month", "top_opportunities", "overdue_quotes",
]);
export type MoneyKind = (typeof MONEY_KINDS)[number];
export const MONEY_KIND_LABELS: Record<MoneyKind, string> = {
  historical_revenue: "Historical revenue",
  outstanding_quotation_value: "Outstanding quotation value",
  estimated_opportunity_value: "Estimated opportunity value (estimate)",
  confirmed_recovered_revenue: "Confirmed recovered revenue",
  commission_earned: "Commission earned",
  commission_received: "Commission received",
  commission_outstanding: "Commission outstanding",
};

export interface MoneyFigure {
  kind: MoneyKind;
  /** Integer pence, or null when not known. */
  amount_minor: number | null;
  unit: "GBP_minor";
  /** How the figure was obtained, e.g. "Sum of 3 verified sales". */
  basis?: string;
}

const money = z.object({
  kind: z.enum(MONEY_KINDS),
  amount_minor: z.number().int().min(0).max(1e13).nullable(),
  unit: z.literal("GBP_minor"),
  basis: z.string().max(300).optional(),
});

const priority = z.enum(["urgent", "high", "medium", "low"]);
const confidence = z.enum(["high", "medium", "low"]);

/**
 * NRR 10 returns recommendation/opportunity amounts as integer GBP pence
 * (verified: £3,300 → 330000, £1,000 → 100000, unknown → null) in
 * `amount_pence` or `estimated_value_pence`. They are used AS IS — never
 * multiplied or divided again. A non-integer is rejected, not rounded.
 */
const withPence = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess((raw) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
    const o = { ...(raw as Record<string, unknown>) };
    const key = "amount_pence" in o ? "amount_pence" : "estimated_value_pence" in o ? "estimated_value_pence" : null;
    if (key && (o.value === undefined || o.value === null)) {
      const v = o[key];
      o.value = v === null ? { kind: "estimated_opportunity_value", amount_minor: null, unit: "GBP_minor" }
        : { kind: "estimated_opportunity_value", amount_minor: v, unit: "GBP_minor", basis: "Atlas estimate" };
    }
    delete o.amount_pence;
    delete o.estimated_value_pence;
    return o;
  }, schema);

/** A dashboard path for the record this item is about (checked against the facts before it is shown). */
const link = z.string().max(200).nullable().default(null);

const recommendation = z.object({
  title: z.string().min(1).max(200),
  detail: z.string().max(2000),
  priority,
  confidence,
  evidence: z.array(z.string().max(400)).max(10).default([]),
  requires_human_review: z.boolean().default(true),
  value: money.nullable().default(null),
  link,
});

const opportunity = z.object({
  title: z.string().min(1).max(200),
  description: z.string().max(2000),
  priority,
  confidence,
  customer_count: z.number().int().min(0).nullable().default(null),
  value: money.nullable().default(null),
  evidence: z.array(z.string().max(400)).max(10).default([]),
  link,
});

const suggestedAction = z.object({
  label: z.string().min(1).max(200),
  kind: z.string().max(60),
  requires_human_review: z.boolean().default(true),
});

export const atlasResponseSchema = z.object({
  request_id: z.string().max(100),
  conversation_id: z.string().max(100),
  client_id: z.string().max(100).nullable(),
  summary: z.string().min(1).max(4000),
  analysis: z.string().max(8000).default(""),
  recommendations: z.array(withPence(recommendation)).max(20).default([]),
  opportunities: z.array(withPence(opportunity)).max(20).default([]),
  suggested_actions: z.array(suggestedAction).max(20).default([]),
  suggested_message: z.object({ channel: z.enum(["email", "sms"]), text: z.string().max(2000) }).nullable().default(null),
  priority: priority.default("medium"),
  supporting_evidence: z.array(z.string().max(400)).max(30).default([]),
  missing_information: z.array(z.string().max(300)).max(30).default([]),
  requires_human_review: z.boolean().default(true),
  warnings: z.array(z.string().max(400)).max(20).default([]),
  financials: z.array(money).max(14).default([]),
});
export type AtlasResponse = z.infer<typeof atlasResponseSchema>;

/** Action kinds Atlas may only ever suggest for a person to consider. */
export const ADVISORY_ACTION_KINDS = new Set([
  "review_leads", "review_segment", "draft_campaign", "draft_message", "call_customer", "check_device", "review_quotations",
  "record_information", "review_revenue", "contact_client", "open_page", "review_diary", "review_jobs", "review_reports",
]);
/** Anything that would act on the world — always refused. */
const FORBIDDEN_PATTERNS = [
  /\b(send|launch|approve|schedule|publish|dispatch)\b/i,
  /\b(remove|lift|delete|clear|undo|override)\b.*\b(suppression|opt[- ]?out|unsubscribe)/i,
  /\bunsuppress|resubscribe\b/i,
  /\bconfirm\b.*\b(appointment|booking)/i,
  /\b(mark|set|record)\b.*\b(paid|payment|invoice)/i,
  /\b(refund|charge|delete|grant|revoke)\b/i,
  /\b(change|edit|update)\b.*\b(permission|role|access|commission|revenue|sale)/i,
];
const forbidden = (text: string) => FORBIDDEN_PATTERNS.some((r) => r.test(text));

export type ParseResult = { ok: true; response: AtlasResponse } | { ok: false; reason: string };

/**
 * Validate a provider response against the request it answers, enforce the
 * advisory boundary, and make sure the IDs echo the trusted request.
 */
export function parseAtlasResponse(raw: unknown, req: Pick<AtlasRequest, "request_id" | "conversation_id" | "client_id">): ParseResult {
  const p = atlasResponseSchema.safeParse(raw);
  if (!p.success) return { ok: false, reason: "invalid_shape" };
  const r = p.data;
  if (r.request_id !== req.request_id || r.conversation_id !== req.conversation_id) return { ok: false, reason: "id_mismatch" };
  if (r.client_id !== req.client_id) return { ok: false, reason: "client_mismatch" };
  const warnings = [...r.warnings];
  const actions = r.suggested_actions.filter((a) => {
    const allowed = ADVISORY_ACTION_KINDS.has(a.kind) && !forbidden(`${a.kind.replace(/_/g, " ")} ${a.label}`);
    if (!allowed) warnings.push(`A suggested action ("${a.label.slice(0, 80)}") was removed: Atlas can only advise.`);
    return allowed;
  }).map((a) => ({ ...a, requires_human_review: true }));
  return {
    ok: true,
    response: {
      ...r,
      suggested_actions: actions,
      // Anything Atlas proposes to say to a customer always needs a person.
      requires_human_review: r.requires_human_review || r.suggested_message !== null || actions.length > 0,
      recommendations: r.recommendations.map((x) => ({ ...x, requires_human_review: true })),
      warnings: warnings.slice(0, 20),
    },
  };
}

/** £ display that never turns "unknown" into £0. */
export function formatMinor(m: { amount_minor: number | null }): string {
  if (m.amount_minor === null) return "Not known";
  return new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" }).format(m.amount_minor / 100);
}

export const moneyFigure = (kind: MoneyKind, amount_minor: number | null, basis?: string): MoneyFigure => ({ kind, amount_minor, unit: "GBP_minor", ...(basis ? { basis } : {}) });
