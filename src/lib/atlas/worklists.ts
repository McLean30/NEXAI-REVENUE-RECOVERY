/**
 * Atlas worklists: the specific people and records that need attention, read
 * as the signed-in operator (Row Level Security), so only records of clients
 * that person can see are ever included.
 *
 * Bounded and minimal by design:
 *  - at most WORKLIST_LIMIT entries per list, from bounded queries;
 *  - a customer is identified by name only — never an email address, phone
 *    number, postal address or the raw text of their message (a short
 *    summary of the latest reply is included, placeholders excluded);
 *  - every entry links to its own record in the dashboard (built from the
 *    record id that was read), with the reasons it is listed and a suggested
 *    next step for a person to take. Nothing here acts on anything.
 *
 * Money is integer GBP pence, labelled as potential (quotations, estimates)
 * or confirmed (verified payments). Unknown is null — never 0.
 */

import { isPlaceholderText } from "@/lib/conversations/placeholder";
import { addDays, londonIsoDate } from "@/lib/revenue/dates";

export const WORKLIST_LIMIT = 8;
const CANDIDATES = 60;

export type MoneyBasis = "potential" | "confirmed" | "historical";
export interface WorkMoney { amount_minor: number | null; unit: "GBP_minor"; basis: MoneyBasis; label: string }

export interface LeadItem {
  conversation_id: string;
  customer: string | null;
  client: string | null;
  interest: string | null;
  channel: "email" | "sms" | null;
  latest_reply: { received_at: string | null; classification: string | null; summary: string | null; text_captured: boolean } | null;
  priority: string;
  lead_status: string | null;
  qualification_status: string | null;
  handover_status: string | null;
  follow_up_due: string | null;
  history: CustomerHistory | null;
  attention_score: number;
  reasons: string[];
  next_action: string;
  /** Possible value of the interest (an outstanding quotation), when recorded. */
  value: WorkMoney | null;
  link: string;
}

export interface CustomerHistory { previous_service: string | null; last_activity_on: string | null; lifetime_value: WorkMoney | null; outstanding_quotations: number }

export interface QuotationItem {
  quotation_id: string; reference: string; customer: string | null; client: string | null; service: string | null;
  value: WorkMoney; issued_on: string | null; expires_on: string | null; stage: string; follow_ups: number;
  last_contacted_on: string | null; price_review_required: boolean; reasons: string[]; next_action: string; link: string;
}

export interface OpportunityItem {
  opportunity_id: string; type: string; customer: string | null; client: string | null; service: string | null;
  priority: number; rationale: string; value: WorkMoney | null; can_contact: boolean; protections: string[];
  next_action: string; link: string;
}

export interface DiaryItem {
  slot_id: string; date: string; start_time: string | null; service: string | null; free_places: number; client: string | null;
  value: WorkMoney | null;
  /** Best-matched customers by first name only, with the matching reasons. */
  suggested_customers: { first_name: string | null; score: number; reasons: string[] }[];
  next_action: string; link: string;
}

export interface JobItem {
  job_id: string; customer: string | null; client: string | null; service: string | null; stage: string;
  completed_on: string | null; value: WorkMoney | null; reasons: string[]; next_action: string; link: string;
}

export interface FollowUpItem {
  kind: "conversation" | "sequence" | "handover";
  customer: string | null; client: string | null; due: string | null; reason: string; next_action: string; link: string;
}

export interface AtlasWorklists {
  generated_at: string;
  limit_per_list: number;
  scope: "client" | "all";
  /** How many of the most recent open conversations (up to 60 read) need attention; the top ones are in `leads`. */
  leads_total: number | null;
  leads: LeadItem[] | null;
  quotations: QuotationItem[] | null;
  dormant: OpportunityItem[] | null;
  service_reminders: OpportunityItem[] | null;
  lost_quotations: OpportunityItem[] | null;
  high_value: OpportunityItem[] | null;
  cross_sell: OpportunityItem[] | null;
  diary: DiaryItem[] | null;
  unpaid_jobs: JobItem[] | null;
  follow_ups: FollowUpItem[] | null;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
type Sb = any;

const potential = (pence: unknown, label: string): WorkMoney | null =>
  pence === null || pence === undefined ? null : { amount_minor: Number(pence), unit: "GBP_minor", basis: "potential", label };
const pounds = (pence: number) => new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP", maximumFractionDigits: 0 }).format(pence / 100);
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to.slice(0, 10)}T00:00:00Z`) - Date.parse(`${from.slice(0, 10)}T00:00:00Z`)) / 86_400_000);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const fullName = (c: { first_name?: string | null; last_name?: string | null } | undefined) => {
  const s = [c?.first_name, c?.last_name].map((x) => (typeof x === "string" ? x.trim() : "")).filter(Boolean).join(" ");
  return s && !isPlaceholderText(s) ? s.slice(0, 80) : null;
};
const clip = (s: unknown, n = 200) => (typeof s === "string" && !isPlaceholderText(s) ? (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s) : null);

const OPEN_OPP = ["new", "under_review", "approved", "scheduled", "draft_created"];
const PROTECTION_LABELS: Record<string, string> = {
  opted_out: "opted out", suppressed: "on the suppression list", recent_contact: "contacted recently", complaint: "has an open complaint",
  open_conversation: "already in a conversation", no_channel: "no approved email or SMS channel", needs_review: "contact permission needs review",
};

const CLASS_WEIGHT: Record<string, [number, string]> = {
  potential_safety_emergency: [100, "Mentioned a possible safety emergency"],
  complaint: [60, "Made a complaint"],
  quotation_requested: [35, "Asked for a quotation"],
  appointment_requested: [35, "Asked for an appointment"],
  callback_requested: [35, "Asked to be called back"],
  interested: [25, "Said they're interested"],
  customer_question: [20, "Asked a question"],
  objection: [10, "Raised an objection"],
  interested_later: [5, "Interested, but later"],
  existing_customer_support: [10, "Needs help as an existing customer"],
  unclear: [5, "Reply needs reading to understand"],
};
const NOT_LEADS = new Set(["opt_out", "not_interested"]);
const CLOSED_LEAD = new Set(["closed", "not_interested", "appointment_booked"]);

function leadNextAction(cls: string | null, c: any, awaitingReply: boolean): string {
  if (cls === "potential_safety_emergency") return "Phone the customer now and follow the emergency guidance — don't wait for email.";
  if (cls === "complaint") return "Read the complaint and reply personally today.";
  if (c.next_action && !isPlaceholderText(c.next_action)) return `Your recorded next step: ${clip(c.next_action, 160)}`;
  if (c.handover_status === "ready") return "Complete the handover so the client can contact them.";
  if (cls === "callback_requested") return "Call them back.";
  if (cls === "quotation_requested") return "Draft the quotation reply in the conversation for approval.";
  if (cls === "appointment_requested") return "Offer appointment times — check Fill My Diary for free slots.";
  if (awaitingReply) return "Reply in the conversation.";
  return "Review the conversation and decide the next step.";
}

async function names(supabase: Sb, ids: (string | null | undefined)[]): Promise<Map<string, any>> {
  const uniq = [...new Set(ids.filter((x): x is string => typeof x === "string"))].slice(0, 200);
  if (!uniq.length) return new Map();
  const { data } = await supabase.from("nrr_contacts")
    .select("id, first_name, last_name, previous_service, last_purchase_date, last_service_date, historical_value_pence").in("id", uniq);
  return new Map(((data ?? []) as any[]).map((c) => [c.id, c]));
}

function history(c: any | undefined, openQuotes: number): CustomerHistory | null {
  if (!c) return null;
  const last = [c.last_purchase_date, c.last_service_date].filter(Boolean).sort().pop() ?? null;
  return {
    previous_service: clip(c.previous_service, 80), last_activity_on: last,
    lifetime_value: c.historical_value_pence === null || c.historical_value_pence === undefined ? null
      : { amount_minor: Number(c.historical_value_pence), unit: "GBP_minor", basis: "historical", label: "Historical spend (from the imported record)" },
    outstanding_quotations: openQuotes,
  };
}

export async function gatherLeads(supabase: Sb, clientId: string | null, clientNames: Map<string, string>, now: Date): Promise<LeadItem[] | null> {
  const today = londonIsoDate(now);
  const scoped = (q: Sb) => (clientId ? q.eq("client_id", clientId) : q);
  const { data: convs, error } = await scoped(supabase.from("nrr_conversations")
    .select("id, client_id, contact_id, subject, priority, unread, qualification_status, next_action, next_action_due, handover_status, needs_review, review_reason, last_inbound_at, last_outbound_at, latest_reply_id")
    .eq("status", "open")).order("last_inbound_at", { ascending: false, nullsFirst: false }).limit(CANDIDATES);
  if (error) return null;
  const rows = (convs ?? []) as any[];
  if (!rows.length) return [];
  const replyIds = rows.map((r) => r.latest_reply_id).filter(Boolean);
  const [{ data: replies }, contacts, { data: quotes }] = await Promise.all([
    replyIds.length ? supabase.from("nrr_replies").select("id, channel, classification, category, summary, received_at, lead_status, follow_up_required, follow_up_due, safety_emergency, campaign_name, inbound_message_id").in("id", replyIds) : Promise.resolve({ data: [] }),
    names(supabase, rows.map((r) => r.contact_id)),
    scoped(supabase.from("nrr_quotations").select("contact_id, reference, service_category, amount_pence, revised_amount_pence").eq("status", "outstanding")
      .in("contact_id", [...new Set(rows.map((r) => r.contact_id).filter(Boolean))].slice(0, 200))).limit(400),
  ]);
  const replyById = new Map(((replies ?? []) as any[]).map((r) => [r.id, r]));
  // Replies whose email text wasn't captured: their summary is not the customer's words.
  const inboundIds = ((replies ?? []) as any[]).map((r) => r.inbound_message_id).filter(Boolean);
  const { data: warn } = inboundIds.length
    ? await supabase.from("nrr_inbound_messages").select("id, capture_warning").in("id", inboundIds)
    : { data: [] };
  const missingText = new Set(((warn ?? []) as any[]).filter((w) => w.capture_warning === "body_unavailable").map((w) => w.id));
  const quotesByContact = new Map<string, any[]>();
  for (const q of (quotes ?? []) as any[]) quotesByContact.set(q.contact_id, [...(quotesByContact.get(q.contact_id) ?? []), q]);

  const items: LeadItem[] = [];
  for (const c of rows) {
    const r = c.latest_reply_id ? replyById.get(c.latest_reply_id) : undefined;
    const cls: string | null = r?.classification ?? (r?.category === "interested" ? "interested" : r?.category === "complaint" ? "complaint" : null);
    if (cls && NOT_LEADS.has(cls)) continue;
    if (r?.lead_status && CLOSED_LEAD.has(r.lead_status) && !c.unread) continue;
    const reasons: string[] = [];
    let score = 0;
    // Each reason once: a review note repeating a reason already given (e.g. "Possible safety emergency") is left out.
    const key = (x: string) => x.toLowerCase().replace(/[^a-z]+/g, " ").replace(/\b(mentioned|flagged as|a|an|the)\b/g, " ").replace(/\s+/g, " ").trim();
    const add = (pts: number, why: string) => { score += pts; if (!reasons.some((r) => key(r) === key(why) || key(r).includes(key(why)) || key(why).includes(key(r)))) reasons.push(why); };
    if (r?.safety_emergency && cls !== "potential_safety_emergency") add(100, "Flagged as a possible safety emergency");
    if (cls && CLASS_WEIGHT[cls]) add(...CLASS_WEIGHT[cls]);
    if (c.priority === "urgent") add(50, "Marked urgent");
    else if (c.priority === "high") add(30, "High priority");
    if (c.unread) add(15, "Not read yet");
    const awaitingReply = !!c.last_inbound_at && (!c.last_outbound_at || c.last_inbound_at > c.last_outbound_at);
    if (awaitingReply) {
      const d = daysBetween(c.last_inbound_at, today);
      add(20 + Math.min(d, 10), d <= 0 ? "Replied today and is waiting for an answer" : `Waiting ${plural(d, "day")} for an answer`);
    }
    if (c.next_action_due && c.next_action_due.slice(0, 10) <= today) add(20, `Next step was due ${c.next_action_due.slice(0, 10)}`);
    if (r?.follow_up_required && r.follow_up_due && r.follow_up_due <= today) add(15, `Follow-up due ${r.follow_up_due}`);
    if (c.handover_status === "ready") add(15, "Ready to hand over to the client");
    if (c.needs_review) add(10, clip(c.review_reason, 120) ?? "Needs review");
    if ((cls === "interested" || cls === "quotation_requested" || cls === "appointment_requested") && c.qualification_status === "unqualified") reasons.push("Not qualified yet");
    if (score === 0) continue;
    const textCaptured = !(r?.inbound_message_id && missingText.has(r.inbound_message_id));
    if (!textCaptured) reasons.push("The text of their email wasn't captured — open the conversation to read it in Outlook");
    const qs = c.contact_id ? quotesByContact.get(c.contact_id) ?? [] : [];
    const q = qs.sort((a, b) => Number(b.revised_amount_pence ?? b.amount_pence ?? 0) - Number(a.revised_amount_pence ?? a.amount_pence ?? 0))[0];
    const contact = c.contact_id ? contacts.get(c.contact_id) : undefined;
    items.push({
      conversation_id: c.id,
      customer: fullName(contact),
      client: clientId ? null : clientNames.get(c.client_id) ?? null,
      interest: q ? `Quotation ${clip(q.reference, 40)}${q.service_category ? ` (${clip(q.service_category, 60)})` : ""}` : clip(r?.campaign_name, 80) ?? clip(c.subject, 80),
      channel: r?.channel ?? null,
      latest_reply: r ? { received_at: r.received_at ?? null, classification: cls, summary: textCaptured ? clip(r.summary) : null, text_captured: textCaptured } : null,
      priority: c.priority,
      lead_status: r?.lead_status ?? null,
      qualification_status: c.qualification_status ?? null,
      handover_status: c.handover_status ?? null,
      follow_up_due: r?.follow_up_due ?? (c.next_action_due ? c.next_action_due.slice(0, 10) : null),
      history: history(contact, qs.length),
      attention_score: score,
      reasons,
      next_action: leadNextAction(cls, c, awaitingReply),
      value: q ? potential(q.revised_amount_pence ?? q.amount_pence, "Outstanding quotation (not yet won)") : null,
      link: `/replies-leads/conversations/${c.id}`,
    });
  }
  return items.sort((a, b) => b.attention_score - a.attention_score || (b.latest_reply?.received_at ?? "").localeCompare(a.latest_reply?.received_at ?? ""));
}

export async function gatherQuotations(supabase: Sb, clientId: string | null, clientNames: Map<string, string>, now: Date): Promise<QuotationItem[] | null> {
  const today = londonIsoDate(now);
  const scoped = (q: Sb) => (clientId ? q.eq("client_id", clientId) : q);
  const { data, error } = await scoped(supabase.from("nrr_quotations")
    .select("id, client_id, contact_id, reference, service_category, amount_pence, revised_amount_pence, issued_on, expires_on, recovery_stage, followup_attempts, last_contacted_at, price_review_required")
    .eq("status", "outstanding")).order("amount_pence", { ascending: false, nullsFirst: false }).limit(CANDIDATES);
  if (error) return null;
  const rows = (data ?? []) as any[];
  const contacts = await names(supabase, rows.map((r) => r.contact_id));
  const ranked = rows.map((q) => {
    const v = q.revised_amount_pence ?? q.amount_pence;
    const reasons: string[] = [];
    let urgency = 0;
    if (v !== null) reasons.push(`Worth ${pounds(Number(v))} if won`);
    if (q.expires_on) {
      const d = daysBetween(today, q.expires_on);
      if (d < 0) { reasons.push(`Expired ${plural(-d, "day")} ago — check the price before following up`); urgency += 1; }
      else if (d <= 14) { reasons.push(`Expires in ${plural(d, "day")}`); urgency += 3; }
    }
    if (q.issued_on) reasons.push(`Issued ${plural(Math.max(0, daysBetween(q.issued_on, today)), "day")} ago`);
    if (!q.followup_attempts) { reasons.push("No follow-up recorded yet"); urgency += 2; }
    if (q.price_review_required) reasons.push("Needs a price review first");
    const next = q.price_review_required ? "Review the price, then plan a follow-up."
      : q.recovery_stage === "imported" || q.recovery_stage === "awaiting_review" ? "Review the quotation and approve it for a follow-up."
      : !q.followup_attempts ? "Plan a personal follow-up (call or email for approval)."
      : "Check the customer's response and decide the next follow-up.";
    return { q, v, urgency, reasons, next };
  }).sort((a, b) => b.urgency - a.urgency || Number(b.v ?? -1) - Number(a.v ?? -1)).slice(0, WORKLIST_LIMIT);
  return ranked.map(({ q, v, reasons, next }) => ({
    quotation_id: q.id, reference: clip(q.reference, 60) ?? "—", customer: fullName(contacts.get(q.contact_id)), client: clientId ? null : clientNames.get(q.client_id) ?? null,
    service: clip(q.service_category, 80), value: { amount_minor: v === null ? null : Number(v), unit: "GBP_minor", basis: "potential", label: "Outstanding quotation (not yet won)" },
    issued_on: q.issued_on, expires_on: q.expires_on, stage: q.recovery_stage, follow_ups: q.followup_attempts ?? 0,
    last_contacted_on: q.last_contacted_at ? q.last_contacted_at.slice(0, 10) : null, price_review_required: !!q.price_review_required,
    reasons, next_action: next, link: `/revenue-intelligence/quotations/${q.id}`,
  }));
}

const OPP_NEXT: Record<string, string> = {
  dormant_long: "Review for a win-back message (needs approval in Campaign Studio).",
  dormant_emerging: "Consider a friendly check-in before they lapse further.",
  high_value_dormant: "Consider a personal call or message — a high-value customer has gone quiet.",
  service_due: "Add to a service-reminder campaign for approval.",
  service_overdue: "Prioritise a service reminder — they're past their usual interval.",
  lost_quote: "Review the quotation and plan a personal follow-up.",
  expired_quote_review: "Check the price, then plan a follow-up.",
  cross_sell: "Review the suggested related service before offering it.",
  spare_capacity: "Offer the free appointment to matched customers (for approval).",
};

export async function gatherOpportunityList(supabase: Sb, clientId: string | null, clientNames: Map<string, string>, types: string[], order: "priority" | "value" = "priority"): Promise<OpportunityItem[] | null> {
  const scoped = (q: Sb) => (clientId ? q.eq("client_id", clientId) : q);
  let q = scoped(supabase.from("nrr_opportunities")
    .select("id, client_id, contact_id, type, service_label, priority, rationale, estimated_value_pence, contact_blocked, blocked_reasons, value_basis"))
    .in("stage", OPEN_OPP).in("type", types);
  q = order === "value" ? q.not("estimated_value_pence", "is", null).order("estimated_value_pence", { ascending: false }) : q.order("priority", { ascending: false });
  const { data, error } = await q.limit(WORKLIST_LIMIT);
  if (error) return null;
  const rows = (data ?? []) as any[];
  const contacts = await names(supabase, rows.map((r) => r.contact_id));
  return rows.map((o) => {
    const protections = ((o.blocked_reasons ?? []) as { code: string }[]).map((r) => PROTECTION_LABELS[r.code] ?? r.code.replace(/_/g, " "));
    return {
      opportunity_id: o.id, type: o.type, customer: fullName(contacts.get(o.contact_id)), client: clientId ? null : clientNames.get(o.client_id) ?? null,
      service: clip(o.service_label, 80), priority: o.priority, rationale: clip(o.rationale, 300) ?? "",
      value: potential(o.estimated_value_pence, `Estimated opportunity (estimate${o.value_basis ? `: ${clip(o.value_basis, 60)}` : ""})`),
      can_contact: !o.contact_blocked, protections,
      next_action: o.contact_blocked ? `Don't contact: ${protections.join(", ") || "contact is protected"}.` : OPP_NEXT[o.type] ?? "Review the opportunity.",
      link: `/customer-intelligence/opportunities/${o.id}`,
    };
  });
}

export async function gatherDiary(supabase: Sb, clientId: string | null, clientNames: Map<string, string>, now: Date): Promise<DiaryItem[] | null> {
  const today = londonIsoDate(now);
  const scoped = (q: Sb) => (clientId ? q.eq("client_id", clientId) : q);
  const { data, error } = await scoped(supabase.from("nrr_capacity_slots")
    .select("id, client_id, slot_date, start_time, service_category, slots_total, estimated_value_pence, nrr_capacity_claims(status)")
    .eq("status", "open").gte("slot_date", today).lte("slot_date", addDays(today, 14))).order("slot_date").order("start_time").limit(CANDIDATES);
  if (error) return null;
  const open = ((data ?? []) as any[]).map((s) => ({ s, free: Math.max(0, s.slots_total - (s.nrr_capacity_claims ?? []).filter((c: { status: string }) => c.status === "held" || c.status === "confirmed").length) }))
    .filter((x) => x.free > 0).slice(0, WORKLIST_LIMIT);
  const matches = await Promise.all(open.slice(0, 3).map(async ({ s }) => {
    const { data: m, error: e } = await supabase.rpc("nrr_capacity_match", { p_slot_id: s.id, p_limit: 3 });
    if (e) return [];
    return ((m ?? []) as any[]).filter((x) => !x.excluded_reason).slice(0, 3).map((x) => ({
      first_name: clip(x.first_name, 40), score: Number(x.score ?? 0),
      reasons: Array.isArray(x.reasons) ? (x.reasons as any[]).map((r) => clip(typeof r === "string" ? r : r?.label ?? r?.reason, 120)).filter((r): r is string => !!r).slice(0, 4) : [],
    }));
  }));
  return open.map(({ s, free }, i) => ({
    slot_id: s.id, date: s.slot_date, start_time: s.start_time ? String(s.start_time).slice(0, 5) : null, service: clip(s.service_category, 80), free_places: free,
    client: clientId ? null : clientNames.get(s.client_id) ?? null,
    value: s.estimated_value_pence === null ? null : potential(Number(s.estimated_value_pence) * free, "Possible value if filled (estimate)"),
    suggested_customers: matches[i] ?? [],
    next_action: (matches[i] ?? []).length ? "Review the matched customers and approve an offer." : "Open the slot to see which customers could fill it.",
    link: `/revenue-intelligence/diary/${s.id}`,
  }));
}

export async function gatherUnpaidJobs(supabase: Sb, clientId: string | null, clientNames: Map<string, string>, now: Date): Promise<JobItem[] | null> {
  const today = londonIsoDate(now);
  const scoped = (q: Sb) => (clientId ? q.eq("client_id", clientId) : q);
  const { data, error } = await scoped(supabase.from("nrr_jobs")
    .select("id, client_id, contact_id, service_category, description, stage, completed_on, estimated_value_pence, accepted_value_pence, invoiced_value_pence")
    .in("stage", ["completed", "invoiced", "partially_paid"])).order("completed_on", { ascending: true, nullsFirst: false }).limit(WORKLIST_LIMIT);
  if (error) return null;
  const rows = (data ?? []) as any[];
  const contacts = await names(supabase, rows.map((r) => r.contact_id));
  return rows.map((j) => {
    const v = j.invoiced_value_pence ?? j.accepted_value_pence ?? j.estimated_value_pence;
    const label = j.invoiced_value_pence !== null ? "Invoiced, payment not yet verified" : j.accepted_value_pence !== null ? "Accepted value, not yet paid" : "Estimated value, not yet paid";
    const reasons = [j.stage === "partially_paid" ? "Partly paid" : j.stage === "invoiced" ? "Invoiced, not paid" : "Completed, no payment recorded"];
    if (j.completed_on) reasons.push(`Completed ${plural(Math.max(0, daysBetween(j.completed_on, today)), "day")} ago`);
    return {
      job_id: j.id, customer: fullName(contacts.get(j.contact_id)), client: clientId ? null : clientNames.get(j.client_id) ?? null,
      service: clip(j.service_category, 80) ?? clip(j.description, 80), stage: j.stage, completed_on: j.completed_on,
      value: potential(v, label), reasons, next_action: "Ask the client to confirm payment, then record it with evidence.",
      link: `/revenue-intelligence/jobs/${j.id}`,
    };
  });
}

export async function gatherFollowUps(supabase: Sb, clientId: string | null, clientNames: Map<string, string>, now: Date): Promise<FollowUpItem[] | null> {
  const today = londonIsoDate(now);
  const endOfToday = `${today}T23:59:59Z`;
  const scoped = (q: Sb) => (clientId ? q.eq("client_id", clientId) : q);
  const [convs, enrol, handovers] = await Promise.all([
    scoped(supabase.from("nrr_conversations").select("id, client_id, contact_id, next_action, next_action_due").eq("status", "open").not("next_action_due", "is", null).lte("next_action_due", endOfToday)).order("next_action_due").limit(WORKLIST_LIMIT),
    scoped(supabase.from("nrr_followup_enrolments").select("id, client_id, contact_id, sequence_id, status, next_due_at, held_reason").in("status", ["due", "held"])).order("next_due_at", { ascending: true, nullsFirst: false }).limit(WORKLIST_LIMIT),
    scoped(supabase.from("nrr_handovers").select("id, client_id, conversation_id, status, client_update_due_at").in("status", ["dispatched", "acknowledged", "assigned", "quoted"]).lte("client_update_due_at", now.toISOString())).order("client_update_due_at").limit(WORKLIST_LIMIT),
  ]);
  if (convs.error && enrol.error && handovers.error) return null;
  const hConvIds = ((handovers.data ?? []) as any[]).map((h) => h.conversation_id);
  const { data: hConvs } = hConvIds.length ? await supabase.from("nrr_conversations").select("id, contact_id").in("id", hConvIds) : { data: [] };
  const hContact = new Map(((hConvs ?? []) as any[]).map((c) => [c.id, c.contact_id]));
  const contacts = await names(supabase, [
    ...((convs.data ?? []) as any[]).map((c) => c.contact_id), ...((enrol.data ?? []) as any[]).map((e) => e.contact_id), ...hConvIds.map((id) => hContact.get(id)),
  ]);
  const out: FollowUpItem[] = [
    ...((convs.data ?? []) as any[]).map((c) => ({
      kind: "conversation" as const, customer: fullName(contacts.get(c.contact_id)), client: clientId ? null : clientNames.get(c.client_id) ?? null,
      due: c.next_action_due.slice(0, 10), reason: clip(c.next_action, 160) ?? "Next step due", next_action: "Do the recorded next step, or reschedule it.",
      link: `/replies-leads/conversations/${c.id}`,
    })),
    ...((handovers.data ?? []) as any[]).map((h) => ({
      kind: "handover" as const, customer: fullName(contacts.get(hContact.get(h.conversation_id))), client: clientId ? null : clientNames.get(h.client_id) ?? null,
      due: h.client_update_due_at ? h.client_update_due_at.slice(0, 10) : null, reason: "Handed to the client; their update is overdue",
      next_action: "Ask the client what happened with this lead.", link: `/replies-leads/conversations/${h.conversation_id}#handover`,
    })),
    ...((enrol.data ?? []) as any[]).map((e) => ({
      kind: "sequence" as const, customer: fullName(contacts.get(e.contact_id)), client: clientId ? null : clientNames.get(e.client_id) ?? null,
      due: e.next_due_at ? e.next_due_at.slice(0, 10) : null,
      reason: e.status === "held" ? `Follow-up on hold: ${clip(e.held_reason, 140) ?? "needs a decision"}` : "Follow-up step due",
      next_action: e.status === "held" ? "Review why it's on hold and decide." : "Review and approve the next follow-up step.",
      link: `/campaign-studio/follow-ups/${e.sequence_id}`,
    })),
  ];
  return out.sort((a, b) => (a.due ?? "9999").localeCompare(b.due ?? "9999")).slice(0, WORKLIST_LIMIT);
}

/** All worklists, in parallel. A list that couldn't be read is null (never an empty list). */
export async function gatherWorklists(supabase: Sb, clientId: string | null, clientNames: Map<string, string>, now = new Date()): Promise<AtlasWorklists> {
  const safe = <T,>(p: Promise<T | null>) => p.catch(() => null);
  const [leads, quotations, dormant, service, lostQ, highValue, cross, diary, jobs, follow] = await Promise.all([
    safe(gatherLeads(supabase, clientId, clientNames, now)),
    safe(gatherQuotations(supabase, clientId, clientNames, now)),
    safe(gatherOpportunityList(supabase, clientId, clientNames, ["high_value_dormant", "dormant_long", "dormant_emerging"])),
    safe(gatherOpportunityList(supabase, clientId, clientNames, ["service_overdue", "service_due"])),
    safe(gatherOpportunityList(supabase, clientId, clientNames, ["lost_quote", "expired_quote_review"])),
    safe(gatherOpportunityList(supabase, clientId, clientNames, ["high_value_dormant", "dormant_long", "dormant_emerging", "service_due", "service_overdue", "cross_sell", "repeat_business", "lost_quote", "expired_quote_review"], "value")),
    safe(gatherOpportunityList(supabase, clientId, clientNames, ["cross_sell"])),
    safe(gatherDiary(supabase, clientId, clientNames, now)),
    safe(gatherUnpaidJobs(supabase, clientId, clientNames, now)),
    safe(gatherFollowUps(supabase, clientId, clientNames, now)),
  ]);
  return {
    generated_at: now.toISOString(), limit_per_list: WORKLIST_LIMIT, scope: clientId ? "client" : "all",
    leads_total: leads ? leads.length : null, leads: leads ? leads.slice(0, WORKLIST_LIMIT) : null, quotations, dormant, service_reminders: service, lost_quotations: lostQ, high_value: highValue, cross_sell: cross,
    diary, unpaid_jobs: jobs, follow_ups: follow,
  };
}
