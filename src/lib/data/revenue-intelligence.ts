import "server-only";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { requireStaff } from "@/lib/auth/staff";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isUuid } from "./supabase-clients";
import type { ReportSnapshot } from "@/lib/revenue/report-metrics";

/*
 * Server-side reads for Revenue Intelligence. Every query runs as the
 * signed-in user (Row Level Security + definer functions that re-check
 * access). Totals always come from database functions or count queries,
 * never from a page of rows. Returns "not_ready" when the Revenue
 * Intelligence migrations haven't been applied to this database.
 */

export type NotReady = "not_ready";
const missing = (e: { code?: string } | null) => e?.code === "42P01" || e?.code === "PGRST205" || e?.code === "42883" || e?.code === "PGRST202" || e?.code === "42703";

async function db(): Promise<any> {
  await requireStaff();
  return createSupabaseServerClient();
}

function fail(error: { code?: string; message?: string } | null, what: string): never {
  throw new Error(`Unable to load ${what}${error?.code === "42501" ? ": not permitted" : ""}.`);
}

// ---------------------------------------------------------------- overview
export interface OverviewFilters {
  clientId: string | null;
  from: string;
  to: string;
  channel: string | null;
  service: string | null;
  campaignId: string | null;
}

export interface Overview {
  from: string;
  to: string;
  outstanding_quotation_value_pence: number | null;
  outstanding_quotations: number;
  eligible_opportunities: number;
  awaiting_price_review: number;
  available_capacity: number;
  qualified_leads_awaiting: number;
  jobs_awaiting_confirmation: number;
  jobs_completed: number;
  jobs_awaiting_payment: number;
  recovered_revenue_pence: number;
  previous_recovered_revenue_pence: number;
  commission_earned_pence: number | null;
  commission_outstanding_pence: number | null;
  running_charges_pence: number | null;
  discrepancies: number;
  outcomes_overdue: number;
  trend: { month: string; pence: number }[];
  by_channel: Record<string, number>;
  by_source: Record<string, number>;
  by_service: Record<string, number>;
  financial_access: boolean;
}

export async function getOverview(f: OverviewFilters): Promise<Overview | NotReady> {
  const supabase = await db();
  const { data, error } = await supabase.rpc("nrr_revenue_overview", {
    p_client_id: f.clientId, p_from: f.from, p_to: f.to, p_channel: f.channel, p_service: f.service, p_campaign: f.campaignId,
  });
  if (missing(error)) return "not_ready";
  if (error) fail(error, "the revenue overview");
  return data as Overview;
}

export async function getServiceCategories(): Promise<string[]> {
  const supabase = await db();
  const { data, error } = await supabase.from("nrr_jobs").select("service_category").not("service_category", "is", null).limit(1000);
  if (error) return [];
  const { data: q } = await supabase.from("nrr_quotations").select("service_category").not("service_category", "is", null).limit(1000);
  return [...new Set([...(data ?? []), ...(q ?? [])].map((r: any) => r.service_category as string))].sort((a, b) => a.localeCompare(b));
}

// ---------------------------------------------------------------- quotations
export const QUOTATION_STAGES = [
  "imported", "awaiting_review", "eligible", "price_review_required", "campaign_prepared", "contacted", "customer_replied", "interested",
  "revised_quote_requested", "appointment_requested", "accepted", "job_booked", "completed", "paid", "lost", "declined", "expired", "suppressed",
] as const;
export type QuotationStage = (typeof QUOTATION_STAGES)[number];

export interface QuotationRow {
  id: string;
  clientId: string;
  clientName: string;
  contactId: string | null;
  customerName: string | null;
  reference: string;
  description: string | null;
  serviceCategory: string | null;
  amountPence: number | null;
  revisedAmountPence: number | null;
  status: string;
  stage: QuotationStage;
  issuedOn: string | null;
  expiresOn: string | null;
  score: number | null;
  eligibility: { eligible: boolean; review: boolean; blocked: boolean; channels: { email: boolean; sms: boolean }; reasons: { code: string; detail: string }[] } | null;
  priceReviewRequired: boolean;
  priceReviewedAt: string | null;
  matchStatus: string;
  lastContactedAt: string | null;
  followupAttempts: number;
  stageChangedAt: string;
}

const QUOTATION_COLUMNS = "id, client_id, contact_id, reference, description, service_category, amount_pence, revised_amount_pence, status, recovery_stage, issued_on, expires_on, score, eligibility, price_review_required, price_reviewed_at, match_status, last_contacted_at, followup_attempts, stage_changed_at, nrr_clients(business_name), nrr_contacts(first_name, last_name)";

function mapQuotation(r: any): QuotationRow {
  const name = [r.nrr_contacts?.first_name, r.nrr_contacts?.last_name].filter(Boolean).join(" ") || null;
  return {
    id: r.id, clientId: r.client_id, clientName: r.nrr_clients?.business_name ?? "", contactId: r.contact_id, customerName: name, reference: r.reference,
    description: r.description, serviceCategory: r.service_category, amountPence: r.amount_pence === null ? null : Number(r.amount_pence),
    revisedAmountPence: r.revised_amount_pence === null ? null : Number(r.revised_amount_pence), status: r.status, stage: r.recovery_stage,
    issuedOn: r.issued_on, expiresOn: r.expires_on, score: r.score, eligibility: r.eligibility, priceReviewRequired: r.price_review_required,
    priceReviewedAt: r.price_reviewed_at, matchStatus: r.match_status, lastContactedAt: r.last_contacted_at, followupAttempts: r.followup_attempts,
    stageChangedAt: r.stage_changed_at,
  };
}

export interface QuotationQuery {
  clientId: string | null;
  stage: QuotationStage | null;
  search: string | null;
  sort: "score" | "value" | "expiry" | "updated";
  page: number;
  pageSize: number;
}

export async function listQuotations(q: QuotationQuery): Promise<{ rows: QuotationRow[]; total: number } | NotReady> {
  const supabase = await db();
  let query = supabase.from("nrr_quotations").select(QUOTATION_COLUMNS, { count: "exact" });
  if (q.clientId) query = query.eq("client_id", q.clientId);
  if (q.stage) query = query.eq("recovery_stage", q.stage);
  if (q.search) {
    const s = q.search.replace(/[%,()]/g, " ").trim().slice(0, 60);
    if (s) query = query.or(`reference.ilike.%${s}%,description.ilike.%${s}%,service_category.ilike.%${s}%`);
  }
  const order: Record<QuotationQuery["sort"], [string, boolean]> = {
    score: ["score", false], value: ["amount_pence", false], expiry: ["expires_on", true], updated: ["stage_changed_at", false],
  };
  const [col, asc] = order[q.sort];
  query = query.order(col, { ascending: asc, nullsFirst: false }).order("id").range(q.page * q.pageSize, q.page * q.pageSize + q.pageSize - 1);
  const { data, error, count } = await query;
  if (missing(error)) return "not_ready";
  if (error) fail(error, "quotations");
  return { rows: (data ?? []).map(mapQuotation), total: count ?? 0 };
}

/** Board columns: every stage with its true count and value (from the database), plus the first cards. */
export async function quotationBoard(clientId: string | null, perStage = 12): Promise<{ stage: QuotationStage; count: number; rows: QuotationRow[] }[] | NotReady> {
  const supabase = await db();
  const results = await Promise.all(QUOTATION_STAGES.map(async (stage) => {
    let query = supabase.from("nrr_quotations").select(QUOTATION_COLUMNS, { count: "exact" }).eq("recovery_stage", stage);
    if (clientId) query = query.eq("client_id", clientId);
    const { data, error, count } = await query.order("score", { ascending: false, nullsFirst: false }).order("id").limit(perStage);
    if (error) return { error };
    return { stage, count: count ?? 0, rows: (data ?? []).map(mapQuotation) };
  }));
  const bad = results.find((r: any) => r.error) as any;
  if (bad && missing(bad.error)) return "not_ready";
  if (bad) fail(bad.error, "quotations");
  return results as { stage: QuotationStage; count: number; rows: QuotationRow[] }[];
}

export async function quotationReport(clientId: string | null): Promise<Record<string, any> | NotReady> {
  const supabase = await db();
  const { data, error } = await supabase.rpc("nrr_quotation_report", { p_client_id: clientId });
  if (missing(error)) return "not_ready";
  if (error) fail(error, "the quotation summary");
  return data;
}

export interface QuotationDetail extends QuotationRow {
  raw: Record<string, any>;
  versions: { version: number; data: Record<string, any>; changedAt: string }[];
  events: { id: number; kind: string; fromStage: string | null; toStage: string | null; note: string | null; occurredAt: string }[];
  links: { kind: string; targetId: string; createdAt: string }[];
  scoreReasons: { factor: string; points: number; max: number; evidence: string }[];
  candidates: { id: string; name: string; email: string | null }[];
}

export async function getQuotation(id: string): Promise<QuotationDetail | null | NotReady> {
  if (!isUuid(id)) return null;
  const supabase = await db();
  const { data, error } = await supabase.from("nrr_quotations").select(`*, nrr_clients(business_name), nrr_contacts(first_name, last_name)`).eq("id", id).maybeSingle();
  if (missing(error)) return "not_ready";
  if (error) fail(error, "the quotation");
  if (!data) return null;
  const [versions, events, links] = await Promise.all([
    supabase.from("nrr_quotation_versions").select("version, data, changed_at").eq("quotation_id", id).order("version", { ascending: false }).limit(50),
    supabase.from("nrr_quotation_events").select("id, kind, from_stage, to_stage, note, occurred_at").eq("quotation_id", id).order("occurred_at", { ascending: false }).limit(100),
    supabase.from("nrr_quotation_links").select("kind, target_id, created_at").eq("quotation_id", id).order("created_at", { ascending: false }),
  ]);
  let candidates: QuotationDetail["candidates"] = [];
  if ((data.match_candidates ?? []).length > 0) {
    const { data: c } = await supabase.from("nrr_contacts").select("id, first_name, last_name, email").in("id", data.match_candidates);
    candidates = (c ?? []).map((k: any) => ({ id: k.id, name: [k.first_name, k.last_name].filter(Boolean).join(" ") || "Unnamed customer", email: k.email }));
  }
  return {
    ...mapQuotation(data), raw: data,
    versions: (versions.data ?? []).map((v: any) => ({ version: v.version, data: v.data, changedAt: v.changed_at })),
    events: (events.data ?? []).map((e: any) => ({ id: e.id, kind: e.kind, fromStage: e.from_stage, toStage: e.to_stage, note: e.note, occurredAt: e.occurred_at })),
    links: (links.data ?? []).map((l: any) => ({ kind: l.kind, targetId: l.target_id, createdAt: l.created_at })),
    scoreReasons: Array.isArray(data.score_reasons) ? data.score_reasons : [],
    candidates,
  };
}

export async function listQuotationImports(clientId: string | null): Promise<{ id: string; clientName: string; fileName: string; createdAt: string; total: number; created: number; updated: number; skipped: number; invalid: number; unmatched: number; ambiguous: number }[]> {
  const supabase = await db();
  let q = supabase.from("nrr_quotation_imports").select("id, file_name, created_at, total_rows, created_count, updated_count, skipped_count, invalid_count, unmatched_count, ambiguous_count, nrr_clients(business_name)").order("created_at", { ascending: false }).limit(20);
  if (clientId) q = q.eq("client_id", clientId);
  const { data, error } = await q;
  if (error) return [];
  return (data ?? []).map((r: any) => ({
    id: r.id, clientName: r.nrr_clients?.business_name ?? "", fileName: r.file_name, createdAt: r.created_at, total: r.total_rows, created: r.created_count,
    updated: r.updated_count, skipped: r.skipped_count, invalid: r.invalid_count, unmatched: r.unmatched_count, ambiguous: r.ambiguous_count,
  }));
}

// ---------------------------------------------------------------- diary
export interface SlotRow {
  id: string;
  clientId: string;
  clientName: string;
  seriesId: string | null;
  serviceCategory: string;
  date: string;
  start: string;
  end: string;
  durationMinutes: number;
  total: number;
  held: number;
  confirmed: number;
  engineer: string | null;
  serviceArea: string[];
  postcode: string | null;
  minNoticeHours: number;
  holdMinutes: number;
  estimatedValuePence: number | null;
  status: string;
  cancellationReason: string | null;
  notes: string | null;
  waitlist: number;
}

function mapSlot(r: any): SlotRow {
  const claims = (r.nrr_capacity_claims ?? []) as { status: string }[];
  return {
    id: r.id, clientId: r.client_id, clientName: r.nrr_clients?.business_name ?? "", seriesId: r.series_id, serviceCategory: r.service_category, date: r.slot_date,
    start: String(r.start_time).slice(0, 5), end: String(r.end_time).slice(0, 5), durationMinutes: r.duration_minutes, total: r.slots_total,
    held: claims.filter((c) => c.status === "held").length, confirmed: claims.filter((c) => c.status === "confirmed" || c.status === "completed").length,
    engineer: r.engineer, serviceArea: r.service_area ?? [], postcode: r.postcode, minNoticeHours: r.min_notice_hours, holdMinutes: r.hold_minutes,
    estimatedValuePence: r.estimated_value_pence === null ? null : Number(r.estimated_value_pence), status: r.status, cancellationReason: r.cancellation_reason, notes: r.notes,
    waitlist: (r.nrr_capacity_waitlist ?? []).filter((w: any) => w.status === "waiting").length,
  };
}

export async function listSlots(clientId: string | null, from: string, to: string, service: string | null): Promise<SlotRow[] | NotReady> {
  const supabase = await db();
  let q = supabase.from("nrr_capacity_slots")
    .select("*, nrr_clients(business_name), nrr_capacity_claims(status), nrr_capacity_waitlist(status)")
    .gte("slot_date", from).lte("slot_date", to).order("slot_date").order("start_time").limit(1000);
  if (clientId) q = q.eq("client_id", clientId);
  if (service) q = q.ilike("service_category", service);
  const { data, error } = await q;
  if (missing(error)) return "not_ready";
  if (error) fail(error, "availability");
  return (data ?? []).map(mapSlot);
}

export interface SlotDetail extends SlotRow {
  claims: { id: string; contactId: string; name: string; kind: string; status: string; expiresAt: string | null; confirmedAt: string | null; note: string | null; createdAt: string }[];
  waiting: { contactId: string; name: string; status: string; createdAt: string }[];
  releases: { id: string; releaseNo: number; size: number; status: string; releasedAt: string | null; createdAt: string }[];
  events: { kind: string; details: Record<string, any>; occurredAt: string }[];
  shortlist: { contactId: string; firstName: string | null; score: number; reasons: string[]; location: string; channels: { email: boolean; sms: boolean }; excludedReason: string | null }[];
}

export async function getSlot(id: string): Promise<SlotDetail | null | NotReady> {
  if (!isUuid(id)) return null;
  const supabase = await db();
  const { data, error } = await supabase.from("nrr_capacity_slots").select("*, nrr_clients(business_name), nrr_capacity_claims(status), nrr_capacity_waitlist(status)").eq("id", id).maybeSingle();
  if (missing(error)) return "not_ready";
  if (error) fail(error, "the availability");
  if (!data) return null;
  const [claims, waiting, releases, events, shortlist] = await Promise.all([
    supabase.from("nrr_capacity_claims").select("id, contact_id, kind, status, expires_at, confirmed_at, note, created_at, nrr_contacts(first_name, last_name)").eq("slot_id", id).order("created_at"),
    supabase.from("nrr_capacity_waitlist").select("contact_id, status, created_at, nrr_contacts(first_name, last_name)").eq("slot_id", id).order("created_at"),
    supabase.from("nrr_capacity_releases").select("id, release_no, contact_ids, status, released_at, created_at").eq("slot_id", id).order("release_no"),
    supabase.from("nrr_capacity_events").select("kind, details, occurred_at").eq("slot_id", id).order("occurred_at", { ascending: false }).limit(50),
    supabase.rpc("nrr_capacity_match", { p_slot_id: id, p_limit: 60 }),
  ]);
  const nm = (k: any) => [k?.first_name, k?.last_name].filter(Boolean).join(" ") || "Unnamed customer";
  return {
    ...mapSlot(data),
    claims: (claims.data ?? []).map((c: any) => ({ id: c.id, contactId: c.contact_id, name: nm(c.nrr_contacts), kind: c.kind, status: c.status, expiresAt: c.expires_at, confirmedAt: c.confirmed_at, note: c.note, createdAt: c.created_at })),
    waiting: (waiting.data ?? []).map((w: any) => ({ contactId: w.contact_id, name: nm(w.nrr_contacts), status: w.status, createdAt: w.created_at })),
    releases: (releases.data ?? []).map((r: any) => ({ id: r.id, releaseNo: r.release_no, size: (r.contact_ids ?? []).length, status: r.status, releasedAt: r.released_at, createdAt: r.created_at })),
    events: (events.data ?? []).map((e: any) => ({ kind: e.kind, details: e.details, occurredAt: e.occurred_at })),
    shortlist: (shortlist.data ?? []).map((m: any) => ({
      contactId: m.contact_id, firstName: m.first_name, score: m.score, reasons: Array.isArray(m.reasons) ? m.reasons.map(String) : [], location: m.location,
      channels: m.channels ?? { email: false, sms: false }, excludedReason: m.excluded_reason,
    })),
  };
}

export async function diaryReport(clientId: string, from: string, to: string): Promise<Record<string, any> | NotReady> {
  const supabase = await db();
  const { data, error } = await supabase.rpc("nrr_diary_report", { p_client_id: clientId, p_from: from, p_to: to });
  if (missing(error)) return "not_ready";
  if (error) fail(error, "diary analytics");
  return data;
}

// ---------------------------------------------------------------- jobs & payments
export const JOB_STAGES = [
  "lead_received", "qualified", "handed_to_client", "appointment_arranged", "quotation_issued", "accepted", "job_booked", "in_progress",
  "completed", "invoiced", "partially_paid", "paid", "cancelled", "refunded", "disputed", "lost",
] as const;
export type JobStage = (typeof JOB_STAGES)[number];

export interface JobRow {
  id: string;
  clientId: string;
  clientName: string;
  contactId: string | null;
  customerName: string | null;
  description: string;
  serviceCategory: string | null;
  stage: JobStage;
  attributionSource: string;
  attributionStatus: string;
  channel: string;
  leadReceivedOn: string;
  completedOn: string | null;
  estimatedValuePence: number | null;
  acceptedValuePence: number | null;
  externalRef: string | null;
  quotationId: string | null;
  replyId: string | null;
  campaignId: string | null;
  smsCampaignId: string | null;
  capacityClaimId: string | null;
  updatedAt: string;
}

const JOB_COLUMNS = "id, client_id, contact_id, description, service_category, stage, attribution_source, attribution_status, channel, lead_received_on, completed_on, estimated_value_pence, accepted_value_pence, external_ref, quotation_id, reply_id, campaign_id, sms_campaign_id, capacity_claim_id, updated_at, nrr_clients(business_name), nrr_contacts(first_name, last_name)";

function mapJob(r: any): JobRow {
  return {
    id: r.id, clientId: r.client_id, clientName: r.nrr_clients?.business_name ?? "", contactId: r.contact_id,
    customerName: [r.nrr_contacts?.first_name, r.nrr_contacts?.last_name].filter(Boolean).join(" ") || null, description: r.description,
    serviceCategory: r.service_category, stage: r.stage, attributionSource: r.attribution_source, attributionStatus: r.attribution_status, channel: r.channel,
    leadReceivedOn: r.lead_received_on, completedOn: r.completed_on, estimatedValuePence: r.estimated_value_pence === null ? null : Number(r.estimated_value_pence),
    acceptedValuePence: r.accepted_value_pence === null ? null : Number(r.accepted_value_pence), externalRef: r.external_ref, quotationId: r.quotation_id,
    replyId: r.reply_id, campaignId: r.campaign_id, smsCampaignId: r.sms_campaign_id, capacityClaimId: r.capacity_claim_id, updatedAt: r.updated_at,
  };
}

export async function listJobs(clientId: string | null, stage: JobStage | null, page: number, pageSize: number): Promise<{ rows: JobRow[]; total: number } | NotReady> {
  const supabase = await db();
  let q = supabase.from("nrr_jobs").select(JOB_COLUMNS, { count: "exact" });
  if (clientId) q = q.eq("client_id", clientId);
  if (stage) q = q.eq("stage", stage);
  const { data, error, count } = await q.order("updated_at", { ascending: false }).order("id").range(page * pageSize, page * pageSize + pageSize - 1);
  if (missing(error)) return "not_ready";
  if (error) fail(error, "jobs");
  return { rows: (data ?? []).map(mapJob), total: count ?? 0 };
}

export async function jobStageCounts(clientId: string | null): Promise<Record<string, number>> {
  const supabase = await db();
  const out: Record<string, number> = {};
  await Promise.all(JOB_STAGES.map(async (s) => {
    let q = supabase.from("nrr_jobs").select("id", { count: "exact", head: true }).eq("stage", s);
    if (clientId) q = q.eq("client_id", clientId);
    const { count } = await q;
    out[s] = count ?? 0;
  }));
  return out;
}

export interface PaymentRow {
  id: string;
  kind: string;
  amountPence: number;
  receivedOn: string;
  vatTreatment: string;
  verificationStatus: string;
  disputed: boolean;
  disputeNote: string | null;
  externalRef: string | null;
  refundOf: string | null;
  corrects: string | null;
  evidence: string | null;
  notes: string | null;
  createdAt: string;
}

export interface JobDetail extends JobRow {
  attributionNote: string | null;
  evidence: string | null;
  notes: string | null;
  events: { id: number; kind: string; fromStage: string | null; toStage: string | null; note: string | null; occurredAt: string }[];
  payments: PaymentRow[];
  issues: { issue: string; detail: string }[];
  outcome: { id: string; status: string; nextReviewOn: string | null; clientConfirmed: boolean; paymentEvidence: string | null; pending: Record<string, any> | null } | null;
}

export async function getJob(id: string): Promise<JobDetail | null | NotReady> {
  if (!isUuid(id)) return null;
  const supabase = await db();
  const { data, error } = await supabase.from("nrr_jobs").select(`${JOB_COLUMNS}, attribution_note, evidence, notes`).eq("id", id).maybeSingle();
  if (missing(error)) return "not_ready";
  if (error) fail(error, "the job");
  if (!data) return null;
  const [events, payments, issues, outcome] = await Promise.all([
    supabase.from("nrr_job_events").select("id, kind, from_stage, to_stage, note, occurred_at").eq("job_id", id).order("occurred_at", { ascending: false }).limit(200),
    supabase.from("nrr_payments").select("*").eq("job_id", id).order("received_on").order("created_at"),
    supabase.from("nrr_attribution_issues").select("issue, detail").eq("job_id", id),
    supabase.from("nrr_lead_outcomes").select("id, status, next_review_on, client_confirmed, payment_evidence, pending_submission").eq("job_id", id).maybeSingle(),
  ]);
  return {
    ...mapJob(data), attributionNote: data.attribution_note, evidence: data.evidence, notes: data.notes,
    events: (events.data ?? []).map((e: any) => ({ id: e.id, kind: e.kind, fromStage: e.from_stage, toStage: e.to_stage, note: e.note, occurredAt: e.occurred_at })),
    payments: (payments.data ?? []).map((p: any) => ({
      id: p.id, kind: p.kind, amountPence: Number(p.amount_pence), receivedOn: p.received_on, vatTreatment: p.vat_treatment, verificationStatus: p.verification_status,
      disputed: p.disputed, disputeNote: p.dispute_note, externalRef: p.external_ref, refundOf: p.refund_of, corrects: p.corrects, evidence: p.evidence, notes: p.notes, createdAt: p.created_at,
    })),
    issues: (issues.data ?? []) as { issue: string; detail: string }[],
    outcome: outcome.data ? { id: outcome.data.id, status: outcome.data.status, nextReviewOn: outcome.data.next_review_on, clientConfirmed: outcome.data.client_confirmed, paymentEvidence: outcome.data.payment_evidence, pending: outcome.data.pending_submission } : null,
  };
}

export interface OutcomeRow {
  id: string;
  clientId: string;
  clientName: string;
  replyId: string;
  customerName: string | null;
  jobId: string | null;
  status: string;
  handedOverAt: string;
  daysOutstanding: number;
  reviewDue: boolean;
  clientOverdue: boolean;
  nextReviewOn: string | null;
  pending: Record<string, any> | null;
  missingInfo: string[];
}

export async function listOutcomes(clientId: string | null): Promise<{ rows: OutcomeRow[]; total: number } | NotReady> {
  const supabase = await db();
  let q = supabase.from("nrr_outcomes_queue").select("*, nrr_clients(business_name)", { count: "exact" })
    .not("status", "in", "(payment_received,customer_declined,job_lost)");
  if (clientId) q = q.eq("client_id", clientId);
  const { data, error, count } = await q.order("handed_over_at").limit(200);
  if (missing(error)) return "not_ready";
  if (error) {
    // Some PostgREST setups can't follow the view's client relationship: retry without the name.
    let q2 = supabase.from("nrr_outcomes_queue").select("*", { count: "exact" }).not("status", "in", "(payment_received,customer_declined,job_lost)");
    if (clientId) q2 = q2.eq("client_id", clientId);
    const r2 = await q2.order("handed_over_at").limit(200);
    if (r2.error) fail(r2.error, "client outcomes");
    return { rows: (r2.data ?? []).map((r: any) => mapOutcome(r)), total: r2.count ?? 0 };
  }
  return { rows: (data ?? []).map(mapOutcome), total: count ?? 0 };
}

function mapOutcome(r: any): OutcomeRow {
  return {
    id: r.id, clientId: r.client_id, clientName: r.nrr_clients?.business_name ?? "", replyId: r.reply_id,
    customerName: [r.nrr_contacts?.first_name, r.nrr_contacts?.last_name].filter(Boolean).join(" ") || null, jobId: r.job_id, status: r.status,
    handedOverAt: r.handed_over_at, daysOutstanding: r.days_outstanding, reviewDue: r.review_due, clientOverdue: r.client_overdue, nextReviewOn: r.next_review_on,
    pending: r.pending_submission, missingInfo: r.missing_info ?? [],
  };
}

export async function listAttributionIssues(clientId: string | null): Promise<{ jobId: string; clientId: string; issue: string; detail: string; description: string; clientName: string }[] | NotReady> {
  const supabase = await db();
  let q = supabase.from("nrr_attribution_issues").select("job_id, client_id, issue, detail");
  if (clientId) q = q.eq("client_id", clientId);
  const { data, error } = await q.limit(500);
  if (missing(error)) return "not_ready";
  if (error) fail(error, "attribution issues");
  const ids = [...new Set((data ?? []).map((r: any) => r.job_id))];
  const jobs = ids.length ? (await supabase.from("nrr_jobs").select("id, description, nrr_clients(business_name)").in("id", ids)).data ?? [] : [];
  const byId = new Map(jobs.map((j: any) => [j.id, j]));
  return (data ?? []).map((r: any) => ({ jobId: r.job_id, clientId: r.client_id, issue: r.issue, detail: r.detail, description: (byId.get(r.job_id) as any)?.description ?? "", clientName: (byId.get(r.job_id) as any)?.nrr_clients?.business_name ?? "" }));
}

// ---------------------------------------------------------------- commission (owner/admin)
export interface AgreementRow {
  id: string;
  clientId: string;
  clientName: string;
  version: number;
  effectiveFrom: string;
  effectiveTo: string | null;
  commissionBps: number;
  monthlyChargePence: number;
  setupChargePence: number;
  commissionBasis: string;
  vatRateBps: number;
  excludedServices: string[];
  minQualifyingPaymentPence: number;
  attributionWindowDays: number;
  refundPolicy: string;
  paymentTermsDays: number;
  reference: string | null;
  notes: string | null;
  used: boolean;
}

export async function listAgreements(clientId: string | null): Promise<AgreementRow[] | NotReady> {
  const supabase = await db();
  let q = supabase.from("nrr_commission_agreements").select("*, nrr_clients(business_name)").order("client_id").order("version", { ascending: false });
  if (clientId) q = q.eq("client_id", clientId);
  const { data, error } = await q.limit(500);
  if (missing(error)) return "not_ready";
  if (error) fail(error, "commission agreements");
  const ids = (data ?? []).map((a: any) => a.id);
  const used = ids.length ? (await supabase.from("nrr_commission_entries").select("agreement_id").in("agreement_id", ids).limit(5000)).data ?? [] : [];
  const usedSet = new Set(used.map((u: any) => u.agreement_id));
  return (data ?? []).map((a: any) => ({
    id: a.id, clientId: a.client_id, clientName: a.nrr_clients?.business_name ?? "", version: a.version, effectiveFrom: a.effective_from, effectiveTo: a.effective_to,
    commissionBps: a.commission_bps, monthlyChargePence: Number(a.monthly_charge_pence), setupChargePence: Number(a.setup_charge_pence), commissionBasis: a.commission_basis,
    vatRateBps: a.vat_rate_bps, excludedServices: a.excluded_services ?? [], minQualifyingPaymentPence: Number(a.min_qualifying_payment_pence),
    attributionWindowDays: a.attribution_window_days, refundPolicy: a.refund_policy, paymentTermsDays: a.payment_terms_days, reference: a.reference, notes: a.notes, used: usedSet.has(a.id),
  }));
}

export async function commissionStatement(clientId: string, from: string, to: string): Promise<Record<string, any> | NotReady> {
  const supabase = await db();
  const { data, error } = await supabase.rpc("nrr_commission_statement", { p_client_id: clientId, p_from: from, p_to: to });
  if (missing(error)) return "not_ready";
  if (error) fail(error, "the statement");
  return data;
}

export async function settlementQueue(): Promise<{ client_id: string; client_name: string; outstanding_pence: number; oldest_due_on: string | null; overdue_pence: number; overdue: boolean }[] | NotReady> {
  const supabase = await db();
  const { data, error } = await supabase.rpc("nrr_settlement_queue");
  if (missing(error)) return "not_ready";
  if (error) fail(error, "settlements");
  return (data ?? []).map((r: any) => ({ ...r, outstanding_pence: Number(r.outstanding_pence), overdue_pence: Number(r.overdue_pence) }));
}

export async function ownerFinance(from: string, to: string): Promise<Record<string, any> | NotReady> {
  const supabase = await db();
  const { data, error } = await supabase.rpc("nrr_owner_finance", { p_from: from, p_to: to });
  if (missing(error)) return "not_ready";
  if (error) fail(error, "owner finance");
  return data;
}

export async function listOperatingCosts(from: string, to: string): Promise<{ id: string; category: string; description: string; amountPence: number; incurredOn: string; estimated: boolean }[]> {
  const supabase = await db();
  const { data, error } = await supabase.from("nrr_operating_costs").select("id, category, description, amount_pence, incurred_on, estimated").gte("incurred_on", from).lte("incurred_on", to).order("incurred_on", { ascending: false }).limit(500);
  if (error) return [];
  return (data ?? []).map((c: any) => ({ id: c.id, category: c.category, description: c.description, amountPence: Number(c.amount_pence), incurredOn: c.incurred_on, estimated: c.estimated }));
}

// ---------------------------------------------------------------- reports
export interface ReportRow {
  id: string;
  clientId: string | null;
  clientName: string | null;
  kind: string;
  periodStart: string;
  periodEnd: string;
  version: number;
  status: string;
  generatedAt: string;
  approvedAt: string | null;
  distributedAt: string | null;
  failureReason: string | null;
  snapshotSha256: string | null;
  pdfSha256: string | null;
}

function mapReport(r: any): ReportRow {
  return {
    id: r.id, clientId: r.client_id, clientName: r.nrr_clients?.business_name ?? null, kind: r.kind, periodStart: r.period_start, periodEnd: r.period_end,
    version: r.version, status: r.status, generatedAt: r.generated_at, approvedAt: r.approved_at, distributedAt: r.distributed_at, failureReason: r.failure_reason,
    snapshotSha256: r.snapshot_sha256, pdfSha256: r.pdf_sha256,
  };
}

export async function listReports(clientId: string | null, status: string | null): Promise<ReportRow[] | NotReady> {
  const supabase = await db();
  let q = supabase.from("nrr_reports").select("id, client_id, kind, period_start, period_end, version, status, generated_at, approved_at, distributed_at, failure_reason, snapshot_sha256, pdf_sha256, nrr_clients(business_name)")
    .order("period_start", { ascending: false }).order("version", { ascending: false }).limit(200);
  if (clientId) q = q.eq("client_id", clientId);
  if (status) q = q.eq("status", status);
  const { data, error } = await q;
  if (missing(error)) return "not_ready";
  if (error) fail(error, "reports");
  return (data ?? []).map(mapReport);
}

export async function getReport(id: string): Promise<(ReportRow & { snapshot: ReportSnapshot | null; events: { kind: string; note: string | null; occurredAt: string }[]; distributionNote: string | null }) | null | NotReady> {
  if (!isUuid(id)) return null;
  const supabase = await db();
  const { data, error } = await supabase.from("nrr_reports").select("*, nrr_clients(business_name)").eq("id", id).maybeSingle();
  if (missing(error)) return "not_ready";
  if (error) fail(error, "the report");
  if (!data) return null;
  const { data: events } = await supabase.from("nrr_report_events").select("kind, note, occurred_at").eq("report_id", id).order("occurred_at", { ascending: false });
  return {
    ...mapReport(data), snapshot: data.snapshot as ReportSnapshot | null, distributionNote: data.distribution_note,
    events: (events ?? []).map((e: any) => ({ kind: e.kind, note: e.note, occurredAt: e.occurred_at })),
  };
}

export async function listReportSettings(): Promise<{ clientId: string; monthlyEnabled: boolean; generateDay: number }[]> {
  const supabase = await db();
  const { data, error } = await supabase.from("nrr_report_settings").select("client_id, monthly_enabled, generate_day");
  if (error) return [];
  return (data ?? []).map((s: any) => ({ clientId: s.client_id, monthlyEnabled: s.monthly_enabled, generateDay: s.generate_day }));
}

// ---------------------------------------------------------------- customers for pickers
export async function searchCustomers(clientId: string, term: string): Promise<{ id: string; name: string; email: string | null; postcode: string | null }[]> {
  if (!isUuid(clientId)) return [];
  const supabase = await db();
  const s = term.replace(/[%,()]/g, " ").trim().slice(0, 60);
  let q = supabase.from("nrr_contacts").select("id, first_name, last_name, email, postcode").eq("client_id", clientId).limit(20);
  if (s) q = q.or(`first_name.ilike.%${s}%,last_name.ilike.%${s}%,email.ilike.%${s}%,customer_reference.ilike.%${s}%`);
  const { data } = await q;
  return (data ?? []).map((k: any) => ({ id: k.id, name: [k.first_name, k.last_name].filter(Boolean).join(" ") || "Unnamed customer", email: k.email, postcode: k.postcode }));
}

/** A lead, to pre-fill a new job from Replies & Leads (RLS decides visibility). */
export async function getReplyForJob(id: string): Promise<{ replyId: string; clientId: string; contactId: string | null; contactName: string | null; campaignId: string | null; channel: "email" | "sms"; summary: string } | null> {
  if (!isUuid(id)) return null;
  const supabase = await db();
  const { data } = await supabase.from("nrr_replies").select("id, client_id, contact_id, campaign_id, channel, summary, campaign_name, nrr_contacts(first_name, last_name)").eq("id", id).maybeSingle();
  if (!data) return null;
  const name = [data.nrr_contacts?.first_name, data.nrr_contacts?.last_name].filter(Boolean).join(" ") || null;
  return { replyId: data.id, clientId: data.client_id, contactId: data.contact_id, contactName: name, campaignId: data.campaign_id, channel: data.channel === "sms" ? "sms" : "email", summary: `${data.campaign_name ?? "Reply"}: ${data.summary ?? ""}`.slice(0, 200) };
}
