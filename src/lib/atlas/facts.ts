/**
 * The facts Atlas may reason over, read as the signed-in user so Row Level
 * Security limits them to clients that user can see. Unknown = null.
 *
 *  - Aggregate counts and sums, plus `metrics`: ONE authoritative, labelled
 *    definition of each headline figure, so every specialist (and the
 *    built-in rules) report the same number for the same thing.
 *  - `worklists` (see worklists.ts): bounded lists of the specific people and
 *    records that need attention — names only, never emails or numbers.
 */

import { addDays, londonIsoDate, monthBounds } from "@/lib/revenue/dates";
import { gatherWorklists, type AtlasWorklists } from "./worklists";

export interface AtlasFacts {
  scope: { clientId: string | null; clientName: string | null; clientCount: number };
  generatedAt: string;
  /** Each count is null when it couldn't be read (e.g. a column not in this database) — never 0 for unknown. */
  customers: {
    total: number;
    emailEligible: number | null;
    smsEligible: number | null;
    withMobile: number | null;
    /** Last purchase more than 18 months ago (known dates only). */
    dormant: number | null;
    unknownLastPurchase: number | null;
    serviceDueSoon: number | null;
    serviceOverdue: number | null;
  } | null;
  quotations: { outstanding: number; withValue: number; valueMinor: number | null; expiringSoon: number } | null;
  replies: { unread: number; urgent: number; interested: number; callbacks: number; awaitingHandover: number; followUpDue: number } | null;
  campaigns: { emailDrafts: number | null; smsCampaigns: number | null };
  revenue: {
    entries: number;
    confirmedMinor: number | null;
    commissionEarnedMinor: number | null;
    commissionReceivedMinor: number | null;
    commissionOutstandingMinor: number | null;
    historicalMinor: number | null;
    historicalKnownCustomers: number;
  } | null;
  /** criticalOrOffline is null when no phone has ever reported (unknown, not "offline"). */
  sms: { devices: number; authorised: number; reporting: number; criticalOrOffline: boolean | null; lastHeartbeatAt: string | null } | null;
  topServices: { label: string; count: number }[];
  /** Revenue Intelligence (Stage 4). Absent/null when those tables aren't in this database. Aggregates only. */
  intelligence?: IntelligenceFacts | null;
  /** Customer Intelligence (Stage 4 Build 2). Null when not in this database. No names or contact details. */
  customerIntelligence?: CustomerIntelligenceFacts | null;
  /** The authoritative headline figures, each with its definition. Use these in preference to any other count. */
  metrics?: AtlasMetrics;
  /** The specific people and records needing attention (bounded; names only). */
  worklists?: AtlasWorklists | null;
}

export interface Metric { value: number | null; definition: string }
export interface MoneyMetric { count: number | null; value_minor: number | null; unit: "GBP_minor"; basis: "potential" | "confirmed"; definition: string }

/**
 * Authoritative figures. Where two numbers measure different things they are
 * separate, clearly named entries — never two values for one label.
 */
export interface AtlasMetrics {
  customers_total: Metric;
  /** Customers whose most recent purchase, service or completed job is at least `threshold_months` old. */
  dormant_customers: Metric & { threshold_months: number | null; long_dormant: number | null; long_threshold_months: number | null; history_unknown: number | null };
  high_value_dormant_customers: Metric;
  service_reminders_due: Metric;
  service_reminders_overdue: Metric;
  /** Every quotation still open with the customer. THE outstanding quotation figure. */
  outstanding_quotations: MoneyMetric & { expiring_30_days: number | null };
  /** The subset of quotations the Customer Intelligence scan has flagged for follow-up. Never "outstanding quotations". */
  quotation_follow_up_opportunities: MoneyMetric;
  /** Scanner estimates for reactivation, cross-sell and leads. Potential only. */
  estimated_opportunities: MoneyMetric;
  confirmed_revenue_this_month: MoneyMetric;
  commission_this_month: MoneyMetric;
  commission_outstanding: MoneyMetric;
  email_eligible_customers: Metric;
  sms: { with_mobile: number | null; approved_for_sms: number | null; awaiting_review: number | null; ineligible: number | null; not_assessed: number | null; definition: string };
  sms_phones: { registered: number | null; authorised: number | null; reporting: number | null; status: "no_phone" | "not_checked" | "healthy" | "needs_attention" | "unknown"; last_heartbeat_at: string | null; definition: string };
  leads_needing_attention: Metric;
}

export interface CiOpportunityFact {
  id: string;
  type: string;
  stage: string;
  priority: number;
  rationale: string;
  estimatedMinor: number | null;
  valueBasis?: string | null;
  blocked: boolean;
  isPrimary?: boolean;
  reasons?: { factor: string; points: number; max: number }[];
  protections?: string[];
  evidence?: string;
  confidence?: string;
  missing?: string[];
}

export interface CustomerIntelligenceFacts {
  scope: "client" | "all";
  open: number;
  newToday: number;
  pendingReview: number;
  approved: number;
  blocked: number;
  serviceDue: number;
  serviceOverdue: number;
  crossSell: number;
  highValueDormant: number;
  repeat: number;
  quotation: number;
  capacity: number;
  byType: Record<string, number>;
  /** Client scope only (from the database overview); null for all clients. */
  healthScore: number | null;
  estimatedOpportunityMinor: number | null;
  quotationValueMinor: number | null;
  capacityValueMinor: number | null;
  confirmedRecoveredMinor: number | null;
  customers: { total: number; dormant: number; historyUnknown: number; anyEligible: number; needsReview: number } | null;
  improvements: { key: string; count: number; action: string }[];
  servicesApproved: number | null;
  /** Counts of contact-protection reasons on open opportunities. */
  conflicts: Record<string, number>;
  top: CiOpportunityFact[];
  lastScanAt: string | null;
  focus?: { opportunity?: CiOpportunityFact | null; customer?: { openOpportunities: CiOpportunityFact[]; protections: string[]; services: { name: string; lastDate: string | null; nextDue: string | null }[]; completedJobs: number; dormancyMonths: number | null } | null };
}

export interface IntelligenceFacts {
  month: { from: string; to: string; previousFrom: string; previousTo: string };
  /** Confirmed (verified, attributed) revenue — never includes outstanding quotations. */
  revenueThisMonthMinor: number;
  revenueLastMonthMinor: number;
  /** Owner/admin only; null for other roles. */
  commissionThisMonthMinor: number | null;
  commissionOutstandingMinor: number | null;
  runningChargesThisMonthMinor: number | null;
  /** Quotation references only (no customer details), highest value first. */
  topQuotations: { reference: string; valueMinor: number | null; score: number | null; stage: string; expired: boolean }[];
  priceReview: number;
  eligibleQuotations: number;
  tomorrow: { date: string; slots: number; freePlaces: number; services: string[] };
  freePlacesNext7: number;
  awaitingClientUpdates: number;
  completedUnpaid: number;
  attributionIssues: number;
  /** Owner/admin only; null otherwise. */
  overdueSettlements: { clients: number; overdueMinor: number } | null;
  campaignsByRevenue: { name: string; channel: string; revenueMinor: number; payingJobs: number }[];
  jobsCompletedThisMonth: number;
  jobsCompletedLastMonth: number;
}

export const DORMANT_MONTHS = 18;

/* eslint-disable @typescript-eslint/no-explicit-any */
type Sb = any;

async function count(q: Sb): Promise<number | null> {
  const { count: n, error } = await q;
  if (error) return null;
  return n ?? 0;
}

/** Gather facts for one client (or every visible client when clientId is null). Independent reads run in parallel. */
export async function gatherAtlasFacts(supabase: Sb, clientId: string | null, now = new Date(), focus: { opportunityId?: string | null; contactId?: string | null } = {}): Promise<AtlasFacts> {
  const scoped = (q: Sb) => (clientId ? q.eq("client_id", clientId) : q);
  const head = (table: string) => scoped(supabase.from(table).select("id", { count: "exact", head: true }));
  const cutoff = new Date(now);
  cutoff.setMonth(cutoff.getMonth() - DORMANT_MONTHS);
  const today = now.toISOString().slice(0, 10);
  const in30 = new Date(now.getTime() + 30 * 86_400_000).toISOString().slice(0, 10);

  const clientsQ = clientId ? supabase.from("nrr_clients").select("id, business_name").eq("id", clientId) : supabase.from("nrr_clients").select("id, business_name").neq("status", "archived");
  const { data: clients } = await clientsQ;
  const clientNames = new Map<string, string>(((clients ?? []) as { id: string; business_name: string }[]).map((c) => [c.id, c.business_name]));

  const [
    [total, emailEligible, dormantByPurchase, unknownLast, smsEligible, withMobile, dueSoon, overdue, smsPending, smsIneligible, smsUnknown],
    quotations, replies, emailDrafts, smsCampaigns, revenue, sms, topServices, intelligence, customerIntelligence, worklists, audits,
  ] = await Promise.all([
    Promise.all([
      count(head("nrr_contacts")),
      count(head("nrr_contacts").eq("eligibility_status", "verified_eligible")),
      count(head("nrr_contacts").lt("last_purchase_date", cutoff.toISOString().slice(0, 10))),
      count(head("nrr_contacts").is("last_purchase_date", null)),
      count(head("nrr_contacts").eq("sms_eligibility_status", "verified_eligible")),
      count(head("nrr_contacts").not("mobile_e164", "is", null)),
      count(head("nrr_contacts").gte("next_service_due", today).lte("next_service_due", in30)),
      count(head("nrr_contacts").lt("next_service_due", today)),
      count(head("nrr_contacts").eq("sms_eligibility_status", "pending_review")),
      count(head("nrr_contacts").eq("sms_eligibility_status", "ineligible")),
      count(head("nrr_contacts").eq("sms_eligibility_status", "unknown")),
    ]),
    gatherQuotationTotals(supabase, clientId, today, in30),
    gatherReplyCounts(supabase, clientId),
    count(head("nrr_campaigns").eq("status", "draft")),
    count(head("nrr_sms_campaigns").not("state", "in", "(completed,cancelled)")),
    gatherLegacyRevenue(supabase, clientId),
    gatherSmsPhones(supabase),
    gatherTopServices(supabase, clientId),
    gatherIntelligence(supabase, clientId, now).catch(() => null),
    gatherCustomerIntelligence(supabase, clientId, now, focus).catch(() => null),
    gatherWorklists(supabase, clientId, clientNames, now).catch(() => null),
    gatherAudits(supabase, clientId, [...clientNames.keys()]),
  ]);

  // Dormancy and service reminders: Customer Intelligence's definitions (all of each customer's
  // history and the client's own settings) are authoritative. The older per-field counts
  // (last purchase date only; a next-service date that imports rarely fill in) are used only
  // when Customer Intelligence isn't available in this database.
  const ci = customerIntelligence;
  const customers = total === null ? null : {
    total, emailEligible, smsEligible, withMobile,
    dormant: audits ? audits.dormant : dormantByPurchase,
    unknownLastPurchase: unknownLast,
    serviceDueSoon: ci ? ci.serviceDue : dueSoon,
    serviceOverdue: ci ? ci.serviceOverdue : overdue,
  };
  const facts: AtlasFacts = {
    scope: { clientId, clientName: clientId ? (clients?.[0]?.business_name ?? null) : null, clientCount: clients?.length ?? 0 },
    generatedAt: now.toISOString(),
    customers, quotations, replies,
    campaigns: { emailDrafts, smsCampaigns },
    revenue, sms, topServices,
    intelligence,
    customerIntelligence,
    worklists,
  };
  facts.metrics = buildMetrics(facts, audits, { pending: smsPending, ineligible: smsIneligible, unknown: smsUnknown });
  return facts;
}

async function gatherQuotationTotals(supabase: Sb, clientId: string | null, today: string, in30: string): Promise<AtlasFacts["quotations"]> {
  const q = supabase.from("nrr_quotations").select("amount_pence, revised_amount_pence, expires_on").eq("status", "outstanding").limit(5000);
  const { data, error } = await (clientId ? q.eq("client_id", clientId) : q);
  if (error) return null;
  const rows = (data ?? []) as { amount_pence: number | null; revised_amount_pence: number | null; expires_on: string | null }[];
  // A revised price replaces the original one (the same rule as the quotation pages).
  const val = (r: (typeof rows)[number]) => r.revised_amount_pence ?? r.amount_pence;
  const known = rows.filter((r) => val(r) !== null);
  return {
    outstanding: rows.length,
    withValue: known.length,
    valueMinor: known.length ? known.reduce((s, r) => s + Number(val(r)), 0) : null,
    expiringSoon: rows.filter((r) => r.expires_on && r.expires_on >= today && r.expires_on <= in30).length,
  };
}

async function gatherReplyCounts(supabase: Sb, clientId: string | null): Promise<AtlasFacts["replies"]> {
  const { data, error } = await supabase.rpc("nrr_inbox_counts", { p_client_id: clientId });
  if (error || !data) return null;
  const d = data as Record<string, number>;
  return { unread: d.unread ?? 0, urgent: d.urgent ?? 0, interested: d.interested ?? 0, callbacks: d.callbacks ?? 0, awaitingHandover: d.awaiting_handover ?? 0, followUpDue: d.follow_up_due ?? 0 };
}

async function gatherLegacyRevenue(supabase: Sb, clientId: string | null): Promise<AtlasFacts["revenue"]> {
  const scoped = (q: Sb) => (clientId ? q.eq("client_id", clientId) : q);
  const [{ data, error }, { data: hist }] = await Promise.all([
    scoped(supabase.from("nrr_revenue_entries").select("sale_amount_pence, commission_pence, payment_status").is("archived_at", null).limit(5000)),
    scoped(supabase.from("nrr_contacts").select("historical_value_pence").not("historical_value_pence", "is", null).limit(10000)),
  ]);
  if (error) return null;
  const rows = (data ?? []) as { sale_amount_pence: number; commission_pence: number; payment_status: string }[];
  const confirmed = rows.filter((r) => ["verified", "invoiced", "paid"].includes(r.payment_status));
  const paid = rows.filter((r) => r.payment_status === "paid");
  const sum = (xs: typeof rows, k: "sale_amount_pence" | "commission_pence") => xs.reduce((s, r) => s + Number(r[k]), 0);
  const h = ((hist ?? []) as { historical_value_pence: number }[]);
  return {
    entries: rows.length,
    confirmedMinor: confirmed.length ? sum(confirmed, "sale_amount_pence") : rows.length ? 0 : null,
    commissionEarnedMinor: confirmed.length ? sum(confirmed, "commission_pence") : rows.length ? 0 : null,
    commissionReceivedMinor: paid.length ? sum(paid, "commission_pence") : rows.length ? 0 : null,
    commissionOutstandingMinor: confirmed.length ? sum(confirmed, "commission_pence") - sum(paid, "commission_pence") : rows.length ? 0 : null,
    historicalMinor: h.length ? h.reduce((s, r) => s + Number(r.historical_value_pence), 0) : null,
    historicalKnownCustomers: h.length,
  };
}

/**
 * SMS phones. A phone that has never reported a heartbeat is "not checked"
 * (criticalOrOffline null), not "offline": nothing is known about it yet.
 */
async function gatherSmsPhones(supabase: Sb): Promise<AtlasFacts["sms"]> {
  const { data: devices, error } = await supabase.from("nrr_sms_devices").select("id, paused, authorised").limit(10);
  if (error || !devices) return null;
  const list = devices as { id: string; paused: boolean; authorised?: boolean | null }[];
  const checks = await Promise.all(list.map(async (d) => {
    const { data: chk } = await supabase.from("nrr_sms_device_checks").select("observed_at, online, sending_available").eq("device_id", d.id).order("observed_at", { ascending: false }).limit(1);
    return chk?.[0] as { observed_at: string; online: boolean | null; sending_available: boolean | null } | undefined;
  }));
  let last: string | null = null;
  let reporting = 0;
  let bad = false;
  list.forEach((d, i) => {
    const k = checks[i];
    if (k) {
      reporting++;
      if (!last || k.observed_at > last) last = k.observed_at;
      if (d.paused || k.online === false || k.sending_available === false) bad = true;
    } else if (d.paused) bad = true;
  });
  return {
    devices: list.length, authorised: list.filter((d) => d.authorised === true).length, reporting,
    criticalOrOffline: list.length === 0 ? null : bad ? true : reporting === 0 ? null : false,
    lastHeartbeatAt: last,
  };
}

async function gatherTopServices(supabase: Sb, clientId: string | null): Promise<AtlasFacts["topServices"]> {
  const q = supabase.from("nrr_contacts").select("previous_service").not("previous_service", "is", null).limit(5000);
  const { data } = await (clientId ? q.eq("client_id", clientId) : q);
  const m = new Map<string, number>();
  for (const r of (data ?? []) as { previous_service: string }[]) m.set(r.previous_service, (m.get(r.previous_service) ?? 0) + 1);
  return [...m.entries()].map(([label, n]) => ({ label, count: n })).sort((a, b) => b.count - a.count).slice(0, 8);
}

interface AuditTotals { dormant: number; longDormant: number; highValueDormant: number; historyUnknown: number; thresholdMonths: number | null; longThresholdMonths: number | null; clients: number }

/** The database audit's dormancy measures, summed over the clients in scope (at most 25 for "all clients"). */
async function gatherAudits(supabase: Sb, clientId: string | null, visible: string[]): Promise<AuditTotals | null> {
  const ids = clientId ? [clientId] : visible;
  if (!ids.length || ids.length > 25) return null;
  const results = await Promise.all(ids.map(async (id) => {
    const { data, error } = await supabase.rpc("nrr_database_audit", { p_client_id: id });
    return error || !data ? null : data as { measures?: Record<string, number>; settings?: Record<string, number> };
  }));
  if (results.some((r) => !r?.measures)) return null;
  const sum = (k: string) => results.reduce((n, r) => n + Number(r!.measures![k] ?? 0), 0);
  const same = (k: string) => { const v = new Set(results.map((r) => r!.settings?.[k] ?? null)); return v.size === 1 ? [...v][0] : null; };
  return {
    dormant: sum("dormant"), longDormant: sum("band_24_plus"), highValueDormant: sum("high_value_dormant"), historyUnknown: sum("band_unknown"),
    thresholdMonths: same("emerging_dormant_months"), longThresholdMonths: same("long_dormant_months"), clients: ids.length,
  };
}

export function buildMetrics(f: AtlasFacts, audits: AuditTotals | null, smsStatus: { pending: number | null; ineligible: number | null; unknown: number | null }): AtlasMetrics {
  const c = f.customers;
  const ci = f.customerIntelligence ?? null;
  const ri = f.intelligence ?? null;
  const q = f.quotations;
  const months = audits?.thresholdMonths ?? null;
  const potential = (count: number | null, value: number | null, definition: string): MoneyMetric => ({ count, value_minor: value, unit: "GBP_minor", basis: "potential", definition });
  const confirmed = (value: number | null, definition: string): MoneyMetric => ({ count: null, value_minor: value, unit: "GBP_minor", basis: "confirmed", definition });
  const phones = f.sms;
  return {
    customers_total: { value: c?.total ?? null, definition: "Customer records in the database." },
    dormant_customers: {
      value: audits ? audits.dormant : null,
      threshold_months: months, long_dormant: audits ? audits.longDormant : null, long_threshold_months: audits?.longThresholdMonths ?? null,
      history_unknown: audits ? audits.historyUnknown : null,
      definition: audits
        ? `Customers whose most recent purchase, service or completed job was ${months ?? "the client's setting of"} months ago or more (the client's dormancy setting). Customers with no recorded history are counted separately as history unknown, not as dormant.`
        : "Not available: the database audit couldn't be read for this scope.",
    },
    high_value_dormant_customers: { value: audits ? audits.highValueDormant : null, definition: "Dormant customers whose recorded historical spend is at or above the client's high-value threshold." },
    service_reminders_due: { value: ci ? ci.serviceDue : null, definition: "Open service-due opportunities found by the Customer Intelligence scan (from service history and the catalogue's service intervals)." },
    service_reminders_overdue: { value: ci ? ci.serviceOverdue : null, definition: "Open service-overdue opportunities found by the Customer Intelligence scan." },
    outstanding_quotations: {
      ...potential(q?.outstanding ?? null, q?.valueMinor ?? null, "Every quotation still marked outstanding (not accepted, declined, lost, expired or withdrawn). Value uses the revised price where one is recorded. Potential revenue only — not won."),
      expiring_30_days: q?.expiringSoon ?? null,
    },
    quotation_follow_up_opportunities: potential(ci ? ci.quotation : null, ci?.quotationValueMinor ?? null,
      "The subset of quotations the Customer Intelligence scan has flagged for a follow-up (lost or expired quotations worth reviewing). This is NOT the outstanding quotation total."),
    estimated_opportunities: potential(ci ? ci.open : null, ci?.estimatedOpportunityMinor ?? null, "Scanner estimates for reactivation, cross-sell and lead opportunities. Estimates only — potential, not confirmed."),
    confirmed_revenue_this_month: confirmed(ri ? ri.revenueThisMonthMinor : null, "Verified, attributed payments received this calendar month (Jobs & Payments)."),
    commission_this_month: confirmed(ri ? ri.commissionThisMonthMinor : null, "Commission earned this month on confirmed revenue (owners and admins only; otherwise not known)."),
    commission_outstanding: confirmed(ri ? ri.commissionOutstandingMinor : null, "Commission earned but not yet received (owners and admins only)."),
    email_eligible_customers: { value: c?.emailEligible ?? null, definition: "Customers verified as eligible for marketing email." },
    sms: {
      with_mobile: c?.withMobile ?? null, approved_for_sms: c?.smsEligible ?? null, awaiting_review: smsStatus.pending, ineligible: smsStatus.ineligible, not_assessed: smsStatus.unknown,
      definition: "Having a mobile number is not permission: only customers approved for SMS (verified eligible) can be sent SMS. The rest are awaiting review, ineligible or not assessed.",
    },
    sms_phones: {
      registered: phones?.devices ?? null, authorised: phones?.authorised ?? null, reporting: phones?.reporting ?? null,
      status: !phones ? "unknown" : phones.devices === 0 ? "no_phone" : phones.criticalOrOffline === true ? "needs_attention" : phones.reporting === 0 ? "not_checked" : "healthy",
      last_heartbeat_at: phones?.lastHeartbeatAt ?? null,
      definition: "SMS phones registered for sending. A phone that has never reported a heartbeat is 'not checked' — its state is unknown, not offline.",
    },
    leads_needing_attention: { value: f.worklists?.leads_total ?? null, definition: `Open conversations that need a person (urgent, unread, waiting for an answer, follow-up or handover due), out of the 60 most recent; the top ${f.worklists?.limit_per_list ?? 8} are named in worklists.leads.` },
  };
}

/** Revenue Intelligence facts, all calculated by database functions (London business dates). */
export async function gatherIntelligence(supabase: Sb, clientId: string | null, now = new Date()): Promise<IntelligenceFacts | null> {
  const today = londonIsoDate(now);
  const month = monthBounds(today);
  const prev = monthBounds(addDays(month.from, -1));
  const tomorrow = addDays(today, 1);
  const ov = (from: string, to: string) => supabase.rpc("nrr_revenue_overview", { p_client_id: clientId, p_from: from, p_to: to, p_channel: null, p_service: null, p_campaign: null });
  const [cur, last] = await Promise.all([ov(month.from, month.to), ov(prev.from, prev.to)]);
  if (cur.error || !cur.data) return null;
  const o = cur.data as Record<string, number | null>;
  const l = (last.data ?? {}) as Record<string, number | null>;
  const scoped = (q: Sb) => (clientId ? q.eq("client_id", clientId) : q);

  const [top, slotsTomorrow, slots7, byCampaign, settlements] = await Promise.all([
    scoped(supabase.from("nrr_quotations").select("reference, amount_pence, revised_amount_pence, score, recovery_stage, expires_on").eq("status", "outstanding")
      .not("recovery_stage", "in", "(accepted,job_booked,completed,paid,lost,declined,suppressed)").order("amount_pence", { ascending: false, nullsFirst: false }).limit(5)),
    scoped(supabase.from("nrr_capacity_slots").select("service_category, slots_total, nrr_capacity_claims(status)").eq("slot_date", tomorrow).eq("status", "open")),
    scoped(supabase.from("nrr_capacity_slots").select("slots_total, nrr_capacity_claims(status)").gte("slot_date", today).lte("slot_date", addDays(today, 7)).eq("status", "open")),
    supabase.rpc("nrr_revenue_by_campaign", { p_client_id: clientId, p_from: month.from, p_to: month.to }),
    supabase.rpc("nrr_settlement_queue"),
  ]);
  const free = (rows: { slots_total: number; nrr_capacity_claims: { status: string }[] | null }[]) =>
    rows.reduce((n, r) => n + Math.max(0, r.slots_total - (r.nrr_capacity_claims ?? []).filter((c) => c.status === "held" || c.status === "confirmed").length), 0);
  const tRows = (slotsTomorrow.data ?? []) as { service_category: string; slots_total: number; nrr_capacity_claims: { status: string }[] | null }[];
  const settle = settlements.error ? null : ((settlements.data ?? []) as { client_id: string; overdue: boolean; overdue_pence: number }[]).filter((r) => !clientId || r.client_id === clientId);
  const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
  return {
    month: { from: month.from, to: month.to, previousFrom: prev.from, previousTo: prev.to },
    revenueThisMonthMinor: num(o.recovered_revenue_pence),
    revenueLastMonthMinor: num(l.recovered_revenue_pence),
    commissionThisMonthMinor: o.commission_earned_pence === null || o.commission_earned_pence === undefined ? null : Number(o.commission_earned_pence),
    commissionOutstandingMinor: o.commission_outstanding_pence === null || o.commission_outstanding_pence === undefined ? null : Number(o.commission_outstanding_pence),
    runningChargesThisMonthMinor: o.running_charges_pence === null || o.running_charges_pence === undefined ? null : Number(o.running_charges_pence),
    topQuotations: ((top.data ?? []) as { reference: string; amount_pence: number | null; revised_amount_pence: number | null; score: number | null; recovery_stage: string; expires_on: string | null }[]).map((q) => ({
      reference: q.reference, valueMinor: q.revised_amount_pence ?? q.amount_pence ?? null, score: q.score, stage: q.recovery_stage, expired: !!q.expires_on && q.expires_on < today,
    })),
    priceReview: num(o.awaiting_price_review),
    eligibleQuotations: num(o.eligible_opportunities),
    tomorrow: { date: tomorrow, slots: tRows.length, freePlaces: free(tRows), services: [...new Set(tRows.map((r) => r.service_category))].slice(0, 5) },
    freePlacesNext7: free((slots7.data ?? []) as { slots_total: number; nrr_capacity_claims: { status: string }[] | null }[]),
    awaitingClientUpdates: num(o.outcomes_overdue),
    completedUnpaid: num(o.jobs_awaiting_payment),
    attributionIssues: num(o.discrepancies),
    overdueSettlements: settle === null ? null : { clients: settle.filter((r) => r.overdue).length, overdueMinor: settle.reduce((n, r) => n + Number(r.overdue_pence), 0) },
    campaignsByRevenue: byCampaign.error ? [] : ((byCampaign.data ?? []) as { campaign_name: string; channel: string; revenue_pence: number; paying_jobs: number }[]).slice(0, 5).map((c) => ({ name: c.campaign_name, channel: c.channel, revenueMinor: Number(c.revenue_pence), payingJobs: Number(c.paying_jobs) })),
    jobsCompletedThisMonth: num(o.jobs_completed),
    jobsCompletedLastMonth: num(l.jobs_completed),
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const OPEN = ["new", "under_review", "approved", "scheduled", "draft_created"];

/** Customer Intelligence facts, read as the operator (RLS). Opportunities carry no customer names or contact details. */
export async function gatherCustomerIntelligence(supabase: Sb, clientId: string | null, now = new Date(), focus: { opportunityId?: string | null; contactId?: string | null } = {}): Promise<CustomerIntelligenceFacts | null> {
  const today = londonIsoDate(now);
  const scoped = (q: Sb) => (clientId ? q.eq("client_id", clientId) : q);
  const head = () => scoped(supabase.from("nrr_opportunities").select("id", { count: "exact", head: true }));
  const probe = await head().limit(1);
  if (probe.error) return null;
  const mapOpp = (o: any, detail = false): CiOpportunityFact => ({
    id: o.id, type: o.type, stage: o.stage, priority: o.priority, rationale: o.rationale, estimatedMinor: o.estimated_value_pence === null ? null : Number(o.estimated_value_pence),
    blocked: o.contact_blocked, isPrimary: o.is_primary,
    ...(detail ? { valueBasis: o.value_basis, reasons: o.priority_reasons ?? [], protections: (o.blocked_reasons ?? []).map((r: { code: string }) => r.code), evidence: o.evidence_quality, confidence: o.confidence, missing: o.missing_data ?? [] } : {}),
  });
  const cols = "id, type, stage, priority, rationale, estimated_value_pence, value_basis, contact_blocked, is_primary, priority_reasons, blocked_reasons, evidence_quality, confidence, missing_data, contact_id";
  const [open, newToday, pending, approved, blocked, top, blockedRows, scans] = await Promise.all([
    count(head().in("stage", OPEN)),
    count(head().in("stage", OPEN).gte("first_detected_at", `${today}T00:00:00Z`)),
    count(head().in("stage", ["new", "under_review"])),
    count(head().eq("stage", "approved")),
    count(head().in("stage", OPEN).eq("contact_blocked", true)),
    scoped(supabase.from("nrr_opportunities").select(cols)).in("stage", OPEN).or("is_primary.eq.true,contact_id.is.null").order("priority", { ascending: false }).limit(8),
    scoped(supabase.from("nrr_opportunities").select("blocked_reasons")).in("stage", OPEN).eq("contact_blocked", true).limit(2000),
    scoped(supabase.from("nrr_opportunity_scans").select("finished_at")).in("status", ["succeeded", "partial"]).order("finished_at", { ascending: false }).limit(1),
  ]);
  const byTypeRows = await Promise.all(["service_due", "service_overdue", "cross_sell", "high_value_dormant", "repeat_business", "dormant_long", "dormant_emerging", "lost_quote", "expired_quote_review", "spare_capacity", "seasonal", "unconverted_interest", "stalled_lead", "missed_followup", "later_contact", "cancelled_appointment", "unconverted_enquiry"]
    .map(async (t) => [t, await count(head().in("stage", OPEN).eq("type", t))] as const));
  const byType = Object.fromEntries(byTypeRows.filter(([, v]) => (v ?? 0) > 0)) as Record<string, number>;
  const conflicts: Record<string, number> = {};
  for (const r of (blockedRows.data ?? []) as { blocked_reasons: { code: string }[] }[]) for (const x of r.blocked_reasons ?? []) conflicts[x.code] = (conflicts[x.code] ?? 0) + 1;
  let ov: any = null;
  if (clientId) {
    const { data } = await supabase.rpc("nrr_customer_intel_overview", { p_client_id: clientId });
    ov = data ?? null;
  }
  let audit: any = null;
  if (clientId) {
    const { data } = await supabase.rpc("nrr_database_audit", { p_client_id: clientId });
    audit = data ?? null;
  }
  const facts: CustomerIntelligenceFacts = {
    scope: clientId ? "client" : "all",
    open: open ?? 0, newToday: newToday ?? 0, pendingReview: pending ?? 0, approved: approved ?? 0, blocked: blocked ?? 0,
    serviceDue: byType.service_due ?? 0, serviceOverdue: byType.service_overdue ?? 0, crossSell: byType.cross_sell ?? 0, highValueDormant: byType.high_value_dormant ?? 0,
    repeat: byType.repeat_business ?? 0, quotation: (byType.lost_quote ?? 0) + (byType.expired_quote_review ?? 0), capacity: byType.spare_capacity ?? 0, byType,
    healthScore: ov?.health_score ?? null,
    estimatedOpportunityMinor: ov ? Number(ov.values.estimated_opportunity_pence) : null,
    quotationValueMinor: ov ? Number(ov.values.quotation_value_pence) : null,
    capacityValueMinor: ov ? Number(ov.values.capacity_value_pence) : null,
    confirmedRecoveredMinor: ov ? Number(ov.values.confirmed_recovered_pence) : null,
    customers: ov ? { total: Number(ov.customers.total ?? 0), dormant: Number(ov.customers.dormant ?? 0), historyUnknown: Number(ov.customers.history_unknown ?? 0), anyEligible: Number(ov.customers.any_eligible ?? 0), needsReview: Number(ov.customers.needs_review ?? 0) } : null,
    improvements: audit?.improvements ?? [],
    servicesApproved: ov ? Number(ov.services_approved) : null,
    conflicts,
    top: ((top.data ?? []) as any[]).map((o) => mapOpp(o)),
    lastScanAt: (scans.data ?? [])[0]?.finished_at ?? null,
  };
  if (focus.opportunityId && UUID.test(focus.opportunityId)) {
    const { data } = await supabase.from("nrr_opportunities").select(cols).eq("id", focus.opportunityId).maybeSingle();
    facts.focus = { ...(facts.focus ?? {}), opportunity: data ? mapOpp(data, true) : null };
  }
  if (focus.contactId && UUID.test(focus.contactId)) {
    const { data } = await supabase.rpc("nrr_customer_profile", { p_contact_id: focus.contactId });
    facts.focus = { ...(facts.focus ?? {}), customer: data ? {
      openOpportunities: ((data.opportunities ?? []) as any[]).filter((o) => OPEN.includes(o.stage)).map((o) => mapOpp(o, true)),
      protections: ((data.protections?.reasons ?? []) as { code: string }[]).map((r) => r.code),
      services: ((data.services ?? []) as any[]).map((x) => ({ name: x.name, lastDate: x.last_date, nextDue: x.next_due })),
      completedJobs: Number(data.facts?.completed_jobs ?? 0), dormancyMonths: data.facts?.dormancy_months ?? null,
    } : null };
  }
  return facts;
}

/** The stored snapshot must fit the database's 64 KB limit; this keeps it well under, trimming lists (never figures) if needed. */
export const SNAPSHOT_MAX_CHARS = 56_000;
export function fitSnapshot(f: AtlasFacts, max = SNAPSHOT_MAX_CHARS): AtlasFacts {
  const size = (x: unknown) => JSON.stringify(x).length;
  if (size(f) <= max || !f.worklists) return f;
  const w = { ...f.worklists } as Record<string, unknown>;
  const listKeys = Object.keys(w).filter((k) => Array.isArray(w[k]));
  for (const keep of [5, 3, 1, 0]) {
    for (const k of listKeys) w[k] = (f.worklists as unknown as Record<string, unknown[]>)[k]?.slice(0, keep) ?? null;
    w.limit_per_list = keep;
    const out = { ...f, worklists: w as unknown as AtlasWorklists };
    if (size(out) <= max) return out;
  }
  return { ...f, worklists: null };
}
