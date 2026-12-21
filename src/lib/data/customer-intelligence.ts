import "server-only";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { requireStaff } from "@/lib/auth/staff";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isUuid } from "./supabase-clients";
import type { OpportunityStage, OpportunityType } from "@/lib/customer-intelligence/labels";
import type { Rule } from "@/lib/customer-intelligence/rules";
import type { ScenarioInputs, ScenarioResult } from "@/lib/customer-intelligence/scenario";

/*
 * Server-side reads for Customer Intelligence. Every query runs as the
 * signed-in user: Row Level Security and the definer functions re-check
 * client access. Totals come from database functions or exact counts, never
 * from a page of rows. "not_ready" means the Build 2 migrations haven't been
 * applied to this database (everything else keeps working).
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

// ------------------------------------------------------------------ overview
export interface CiOverview {
  as_of: string;
  customers: { total: number; unique: number; active: number; dormant: number; high_value_dormant: number; history_unknown: number; email_eligible: number; sms_eligible: number; any_eligible: number; needs_review: number };
  health_score: number | null;
  opportunities: {
    open: number; new_today: number; pending_review: number; approved: number; drafts: number; blocked: number; snoozed: number; service_due: number; service_overdue: number;
    reactivation: number; cross_sell: number; repeat: number; quotation: number; capacity: number; lead: number;
    by_type: Record<string, number>; by_stage: Record<string, number>; priority_bands: { high: number; medium: number; low: number };
  };
  values: {
    estimated_opportunity_pence: number; estimated_opportunity_unknown: number; estimated_by_category: Record<string, number | null>;
    quotation_value_pence: number; capacity_value_pence: number; confirmed_recovered_pence: number; historical_value_pence: number | null;
  };
  top: { id: string; type: OpportunityType; priority: number; contact_id: string | null; name: string | null; service: string | null; rationale: string; estimated_value_pence: number | null; stage: OpportunityStage; blocked: boolean }[];
  detected_by_month: { month: string; found: number; recovered_pence: number }[];
  last_scan: ScanRow | null;
  last_success: string | null;
  services_approved: number;
  rules_approved: number;
  can_manage: boolean;
  is_admin: boolean;
}

export async function getCiOverview(clientId: string): Promise<CiOverview | NotReady> {
  const supabase = await db();
  const { data, error } = await supabase.rpc("nrr_customer_intel_overview", { p_client_id: clientId });
  if (missing(error)) return "not_ready";
  if (error) fail(error, "Customer Intelligence");
  return data as CiOverview;
}

/** Whether the Build 2 schema exists (cheap probe for navigation and the home dashboard). */
export async function customerIntelligenceReady(): Promise<boolean> {
  const supabase = await db();
  const { error } = await supabase.from("nrr_opportunities").select("id", { head: true, count: "exact" }).limit(1);
  return !missing(error) && !error;
}

// ------------------------------------------------------------------ audit
export interface AuditComponent { key: string; weight: number; value: number | null; points: number; denominator: number; explain: string }
export interface DatabaseAudit {
  generated_at: string;
  as_of: string;
  settings: { emerging_dormant_months: number; long_dormant_months: number; high_value_pence: number };
  measures: Record<string, number | null>;
  health: { score: number | null; components: AuditComponent[]; note?: string };
  geography: { area: string; customers: number }[];
  opportunities: Record<string, { count: number; estimated_value_pence: number | null }>;
  quotations: { outstanding: number; value_pence: number | null; unknown_value: number };
  improvements: { key: string; count: number; action: string }[];
}

export async function getDatabaseAudit(clientId: string): Promise<DatabaseAudit | NotReady> {
  const supabase = await db();
  const { data, error } = await supabase.rpc("nrr_database_audit", { p_client_id: clientId });
  if (missing(error)) return "not_ready";
  if (error) fail(error, "the database audit");
  return data as DatabaseAudit;
}

// ------------------------------------------------------------- opportunities
export interface OpportunityRow {
  id: string;
  clientId: string;
  clientName: string;
  contactId: string | null;
  customerName: string | null;
  postcode: string | null;
  type: OpportunityType;
  category: string;
  serviceLabel: string | null;
  stage: OpportunityStage;
  priority: number;
  priorityReasons: { factor: string; points: number; max: number }[];
  evidenceQuality: "strong" | "moderate" | "weak";
  confidence: "high" | "medium" | "low";
  missingData: string[];
  rationale: string;
  estimatedValuePence: number | null;
  valueBasis: string | null;
  windowFrom: string | null;
  windowTo: string | null;
  eligibleChannels: { email: boolean; sms: boolean };
  blockedReasons: { code: string; level: string; detail: string }[];
  contactBlocked: boolean;
  isPrimary: boolean;
  contactRank: number | null;
  assignedTo: string | null;
  nextAction: string | null;
  nextActionOn: string | null;
  snoozedUntil: string | null;
  dismissalReason: string | null;
  confirmedRevenuePence: number;
  quotationId: string | null;
  slotId: string | null;
  replyId: string | null;
  jobId: string | null;
  campaignId: string | null;
  smsCampaignId: string | null;
  lastContactAt: string | null;
  firstDetectedAt: string;
  lastDetectedAt: string;
  stageChangedAt: string;
}

const OPP_COLUMNS = "id, client_id, contact_id, type, category, service_label, stage, priority, priority_reasons, evidence_quality, confidence, missing_data, rationale, estimated_value_pence, value_basis, window_from, window_to, eligible_channels, blocked_reasons, contact_blocked, is_primary, contact_rank, assigned_to, next_action, next_action_on, snoozed_until, dismissal_reason, confirmed_revenue_pence, quotation_id, slot_id, reply_id, job_id, campaign_id, sms_campaign_id, last_contact_at, first_detected_at, last_detected_at, stage_changed_at, nrr_clients(business_name), nrr_contacts(first_name, last_name, postcode, last_email_contact_at, last_sms_contact_at)";

function mapOpp(r: any): OpportunityRow {
  const name = [r.nrr_contacts?.first_name, r.nrr_contacts?.last_name].filter(Boolean).join(" ") || null;
  const lastContact = [r.last_contact_at, r.nrr_contacts?.last_email_contact_at, r.nrr_contacts?.last_sms_contact_at].filter(Boolean).sort().pop() ?? null;
  return {
    id: r.id, clientId: r.client_id, clientName: r.nrr_clients?.business_name ?? "", contactId: r.contact_id, customerName: name, postcode: r.nrr_contacts?.postcode ?? null,
    type: r.type, category: r.category, serviceLabel: r.service_label, stage: r.stage, priority: r.priority, priorityReasons: r.priority_reasons ?? [],
    evidenceQuality: r.evidence_quality, confidence: r.confidence, missingData: r.missing_data ?? [], rationale: r.rationale,
    estimatedValuePence: r.estimated_value_pence === null ? null : Number(r.estimated_value_pence), valueBasis: r.value_basis,
    windowFrom: r.window_from, windowTo: r.window_to, eligibleChannels: r.eligible_channels ?? { email: false, sms: false }, blockedReasons: r.blocked_reasons ?? [],
    contactBlocked: r.contact_blocked, isPrimary: r.is_primary, contactRank: r.contact_rank, assignedTo: r.assigned_to, nextAction: r.next_action,
    nextActionOn: r.next_action_on, snoozedUntil: r.snoozed_until, dismissalReason: r.dismissal_reason, confirmedRevenuePence: Number(r.confirmed_revenue_pence ?? 0),
    quotationId: r.quotation_id, slotId: r.slot_id, replyId: r.reply_id, jobId: r.job_id, campaignId: r.campaign_id, smsCampaignId: r.sms_campaign_id,
    lastContactAt: lastContact, firstDetectedAt: r.first_detected_at, lastDetectedAt: r.last_detected_at, stageChangedAt: r.stage_changed_at,
  };
}

export interface OpportunityFilters {
  clientId: string | null;
  contactId?: string | null;
  types?: string[];
  category?: string | null;
  stages?: string[];
  band?: "high" | "medium" | "low" | null;
  search?: string | null;
  assignedTo?: string | null;
  primaryOnly?: boolean;
  blocked?: "only" | "exclude" | null;
  serviceId?: string | null;
  dueBefore?: string | null;
  sort?: "priority" | "value" | "recent" | "window";
  page: number;
  pageSize: number;
}

export async function listOpportunities(f: OpportunityFilters): Promise<{ rows: OpportunityRow[]; total: number } | NotReady> {
  const supabase = await db();
  let q = supabase.from("nrr_opportunities").select(OPP_COLUMNS, { count: "exact" });
  if (f.clientId) q = q.eq("client_id", f.clientId);
  if (f.contactId && isUuid(f.contactId)) q = q.eq("contact_id", f.contactId);
  if (f.types && f.types.length) q = q.in("type", f.types);
  if (f.category) q = q.eq("category", f.category);
  if (f.stages && f.stages.length) q = q.in("stage", f.stages);
  if (f.band === "high") q = q.gte("priority", 70);
  if (f.band === "medium") q = q.gte("priority", 40).lt("priority", 70);
  if (f.band === "low") q = q.lt("priority", 40);
  if (f.assignedTo && isUuid(f.assignedTo)) q = q.eq("assigned_to", f.assignedTo);
  if (f.primaryOnly) q = q.eq("is_primary", true);
  if (f.blocked === "only") q = q.eq("contact_blocked", true);
  if (f.blocked === "exclude") q = q.eq("contact_blocked", false);
  if (f.serviceId && isUuid(f.serviceId)) q = q.eq("service_id", f.serviceId);
  if (f.dueBefore) q = q.lte("window_from", f.dueBefore);
  if (f.search && f.search.trim()) {
    // Customer names are looked up first (indexed by client), then matched by id.
    const term = f.search.trim().replace(/[%_,()]/g, " ").slice(0, 60);
    let cq = supabase.from("nrr_contacts").select("id").or(`first_name.ilike.%${term}%,last_name.ilike.%${term}%,email.ilike.%${term}%,postcode.ilike.%${term}%`).limit(500);
    if (f.clientId) cq = cq.eq("client_id", f.clientId);
    const { data: ids } = await cq;
    const list = (ids ?? []).map((r: any) => r.id);
    q = list.length ? q.or(`contact_id.in.(${list.join(",")}),rationale.ilike.%${term}%,service_label.ilike.%${term}%`) : q.or(`rationale.ilike.%${term}%,service_label.ilike.%${term}%`);
  }
  const order = f.sort ?? "priority";
  if (order === "value") q = q.order("estimated_value_pence", { ascending: false, nullsFirst: false });
  else if (order === "recent") q = q.order("first_detected_at", { ascending: false });
  else if (order === "window") q = q.order("window_from", { ascending: true, nullsFirst: false });
  q = q.order("priority", { ascending: false }).order("id");
  const { data, error, count } = await q.range(f.page * f.pageSize, f.page * f.pageSize + f.pageSize - 1);
  if (missing(error)) return "not_ready";
  if (error) fail(error, "opportunities");
  return { rows: (data ?? []).map(mapOpp), total: count ?? 0 };
}

export interface OpportunityEvent { id: number; kind: string; fromStage: string | null; toStage: string | null; note: string | null; details: any; actorId: string | null; occurredAt: string }

export async function getOpportunity(id: string): Promise<{ opp: OpportunityRow; events: OpportunityEvent[]; siblings: OpportunityRow[] } | null | NotReady> {
  if (!isUuid(id)) return null;
  const supabase = await db();
  const { data, error } = await supabase.from("nrr_opportunities").select(OPP_COLUMNS).eq("id", id).maybeSingle();
  if (missing(error)) return "not_ready";
  if (error) fail(error, "the opportunity");
  if (!data) return null;
  const opp = mapOpp(data);
  const [{ data: ev }, sib] = await Promise.all([
    supabase.from("nrr_opportunity_events").select("id, kind, from_stage, to_stage, note, details, actor_id, occurred_at").eq("opportunity_id", id).order("occurred_at", { ascending: false }).limit(100),
    opp.contactId ? supabase.from("nrr_opportunities").select(OPP_COLUMNS).eq("contact_id", opp.contactId).neq("id", id).order("priority", { ascending: false }).limit(20) : Promise.resolve({ data: [] }),
  ]);
  return {
    opp,
    events: (ev ?? []).map((e: any) => ({ id: e.id, kind: e.kind, fromStage: e.from_stage, toStage: e.to_stage, note: e.note, details: e.details, actorId: e.actor_id, occurredAt: e.occurred_at })),
    siblings: ((sib as any).data ?? []).map(mapOpp),
  };
}

// ------------------------------------------------------------- catalogue etc.
export interface ServiceRow {
  id: string; clientId: string; name: string; category: string; description: string | null; matchTerms: string[]; repeatIntervalMonths: number | null;
  reminderWindowDays: number; priceMinPence: number | null; priceMaxPence: number | null; relatedServiceIds: string[]; incompatibleServiceIds: string[];
  minReactivationDelayDays: number; seasons: number[]; serviceAreas: string[]; qualification: string | null; active: boolean; approvedAt: string | null; templateKey: string | null;
}

export async function listServices(clientId: string): Promise<ServiceRow[] | NotReady> {
  const supabase = await db();
  const { data, error } = await supabase.from("nrr_service_catalogue").select("*").eq("client_id", clientId).order("category").order("name");
  if (missing(error)) return "not_ready";
  if (error) fail(error, "the service catalogue");
  return (data ?? []).map((r: any) => ({
    id: r.id, clientId: r.client_id, name: r.name, category: r.category, description: r.description, matchTerms: r.match_terms ?? [], repeatIntervalMonths: r.repeat_interval_months,
    reminderWindowDays: r.reminder_window_days, priceMinPence: r.price_min_pence === null ? null : Number(r.price_min_pence), priceMaxPence: r.price_max_pence === null ? null : Number(r.price_max_pence),
    relatedServiceIds: r.related_service_ids ?? [], incompatibleServiceIds: r.incompatible_service_ids ?? [], minReactivationDelayDays: r.min_reactivation_delay_days,
    seasons: r.seasons ?? [], serviceAreas: r.service_areas ?? [], qualification: r.qualification, active: r.active, approvedAt: r.approved_at, templateKey: r.template_key,
  }));
}

export interface CrossSellRuleRow {
  id: string; sourceServiceId: string; targetServiceId: string; requiredEvidence: "completed_job" | "customer_record" | "either"; minMonths: number; maxMonths: number | null;
  excludeIfOwned: boolean; seasons: number[]; serviceAreas: string[]; minDaysBetween: number; weight: number; rationale: string; active: boolean; approvedAt: string | null;
}

export async function listCrossSellRules(clientId: string): Promise<CrossSellRuleRow[] | NotReady> {
  const supabase = await db();
  const { data, error } = await supabase.from("nrr_cross_sell_rules").select("*").eq("client_id", clientId).order("created_at");
  if (missing(error)) return "not_ready";
  if (error) fail(error, "cross-selling rules");
  return (data ?? []).map((r: any) => ({
    id: r.id, sourceServiceId: r.source_service_id, targetServiceId: r.target_service_id, requiredEvidence: r.required_evidence, minMonths: r.min_months, maxMonths: r.max_months,
    excludeIfOwned: r.exclude_if_owned, seasons: r.seasons ?? [], serviceAreas: r.service_areas ?? [], minDaysBetween: r.min_days_between, weight: r.weight,
    rationale: r.rationale, active: r.active, approvedAt: r.approved_at,
  }));
}

export interface IntelSettings {
  emerging_dormant_months: number; long_dormant_months: number; high_value_pence: number; service_due_window_days: number; email_cooldown_days: number;
  sms_cooldown_days: number; cross_channel_cooldown_days: number; max_contacts_30_days: number | null; max_contacts_90_days: number | null;
  score_weights: Record<string, number>; daily_scan_enabled: boolean; saved: boolean;
}

export const DEFAULT_SETTINGS: IntelSettings = {
  emerging_dormant_months: 12, long_dormant_months: 24, high_value_pence: 100000, service_due_window_days: 30, email_cooldown_days: 14, sms_cooldown_days: 14,
  cross_channel_cooldown_days: 3, max_contacts_30_days: null, max_contacts_90_days: null,
  score_weights: { urgency: 25, quote_age: 10, recorded_value: 15, engagement: 15, historical_value: 10, geography: 5, capacity: 5, timing: 10, completeness: 5 },
  daily_scan_enabled: false, saved: false,
};

export async function getIntelSettings(clientId: string): Promise<IntelSettings | NotReady> {
  const supabase = await db();
  const { data, error } = await supabase.from("nrr_intel_settings").select("*").eq("client_id", clientId).maybeSingle();
  if (missing(error)) return "not_ready";
  if (error) fail(error, "settings");
  if (!data) return DEFAULT_SETTINGS;
  return { ...DEFAULT_SETTINGS, ...data, high_value_pence: Number(data.high_value_pence), saved: true };
}

// ------------------------------------------------------------------- scans
export interface ScanRow {
  id: string; client_id: string | null; kind: "full" | "incremental"; types: string[]; triggered_by: "manual" | "schedule";
  status: "running" | "succeeded" | "partial" | "failed" | "skipped"; clients_total: number; analysed: number; discovered: number; updated: number;
  excluded: number; expired: number; warnings: { client_id?: string; code: string; detail: string }[]; error: string | null; started_at: string; finished_at: string | null; duration_ms: number | null;
}

export async function listScans(clientId: string | null, limit = 10): Promise<ScanRow[] | NotReady> {
  const supabase = await db();
  let q = supabase.from("nrr_opportunity_scans").select("id, client_id, kind, types, triggered_by, status, clients_total, analysed, discovered, updated, excluded, expired, warnings, error, started_at, finished_at, duration_ms").order("started_at", { ascending: false }).limit(limit);
  if (clientId) q = q.eq("client_id", clientId);
  const { data, error } = await q;
  if (missing(error)) return "not_ready";
  if (error) fail(error, "scan history");
  return data as ScanRow[];
}

export async function getScanSchedule(): Promise<{ enabled: boolean; local_time: string; last_run_on: string | null } | null> {
  const supabase = await db();
  const { data } = await supabase.from("nrr_scan_schedule").select("enabled, local_time, last_run_on").eq("id", 1).maybeSingle();
  if (!data) return null;
  // With the scheduled-jobs migration, the job registry decides whether the scan runs.
  const { data: job, error } = await supabase.from("nrr_job_schedules").select("enabled, local_time").eq("job", "daily_opportunity_scan").maybeSingle();
  if (error || !job) return data;
  return { enabled: job.enabled, local_time: job.local_time ?? data.local_time, last_run_on: data.last_run_on };
}

// ---------------------------------------------------------- scheduled jobs
export interface JobRun { id: string; job: string; trigger: "schedule" | "manual"; status: "running" | "succeeded" | "partial" | "failed" | "skipped"; result: Record<string, unknown>; error: string | null; startedAt: string; finishedAt: string | null; durationMs: number | null }
export interface ScheduledJob { job: "daily_opportunity_scan" | "prospect_cleanup"; enabled: boolean; cadence: "daily" | "hourly"; localTime: string | null; description: string; lastRun: JobRun | null; lastSuccessAt: string | null }

/** Owner/admin view of the job registry and recent runs (RLS returns nothing to anyone else). */
export async function getScheduledJobs(): Promise<{ jobs: ScheduledJob[]; runs: JobRun[] } | NotReady> {
  const supabase = await db();
  const [{ data: jobs, error }, { data: runs, error: re }] = await Promise.all([
    supabase.from("nrr_job_schedules").select("job, enabled, cadence, local_time, description").order("job"),
    supabase.from("nrr_job_runs").select("id, job, trigger, status, result, error, started_at, finished_at, duration_ms").order("started_at", { ascending: false }).limit(20),
  ]);
  if (missing(error) || missing(re)) return "not_ready";
  if (error) fail(error, "scheduled jobs");
  if (re) fail(re, "job runs");
  const mapped: JobRun[] = (runs ?? []).map((r: any) => ({ id: r.id, job: r.job, trigger: r.trigger, status: r.status, result: r.result ?? {}, error: r.error, startedAt: r.started_at, finishedAt: r.finished_at, durationMs: r.duration_ms }));
  return {
    runs: mapped,
    jobs: (jobs ?? []).map((j: any) => ({
      job: j.job, enabled: j.enabled, cadence: j.cadence, localTime: j.local_time, description: j.description,
      lastRun: mapped.find((r) => r.job === j.job && r.status !== "skipped") ?? null,
      lastSuccessAt: mapped.find((r) => r.job === j.job && r.status === "succeeded")?.finishedAt ?? null,
    })),
  };
}

// ---------------------------------------------------------------- segments
export interface DynamicSegmentRow { id: string; clientId: string; name: string; description: string | null; rule: Rule; members: number; recalculatedAt: string | null; archivedAt: string | null; createdAt: string }

export async function listDynamicSegments(clientId: string, includeArchived = false): Promise<DynamicSegmentRow[] | NotReady> {
  const supabase = await db();
  let q = supabase.from("nrr_segments").select("id, client_id, name, description, rule, recalculated_at, archived_at, created_at, nrr_segment_members(count)").eq("client_id", clientId).eq("kind", "dynamic").order("created_at", { ascending: false });
  if (!includeArchived) q = q.is("archived_at", null);
  const { data, error } = await q;
  if (missing(error)) return "not_ready";
  if (error) {
    // The kind check (dynamic) doesn't exist before the migration; treat as not ready.
    if (error.code === "22P02" || error.code === "23514") return "not_ready";
    fail(error, "segments");
  }
  return (data ?? []).map((r: any) => ({
    id: r.id, clientId: r.client_id, name: r.name, description: r.description, rule: r.rule, members: r.nrr_segment_members?.[0]?.count ?? 0,
    recalculatedAt: r.recalculated_at, archivedAt: r.archived_at, createdAt: r.created_at,
  }));
}

// ----------------------------------------------------------------- profile
export interface CustomerProfile {
  contact_id: string;
  client_id: string;
  facts: Record<string, any>;
  protections: { allowed: boolean; blocked: boolean; review: boolean; channels: { email: boolean; sms: boolean }; reasons: { code: string; level: string; detail: string }[] };
  intel: { tags: string[]; assigned_to: string | null; next_action: string | null; next_action_on: string | null; notes: string | null; updated_at: string } | null;
  services: { service_id: string; name: string; category: string; last_date: string | null; times: number; evidence: string; next_due: string | null }[];
  opportunities: any[];
  quotations: { id: string; reference: string; status: string; stage: string; service: string | null; amount_pence: number | null; issued_on: string | null; expires_on: string | null }[];
  jobs: { id: string; service: string | null; stage: string; completed_on: string | null; value_pence: number | null; recognised_pence: number }[];
  appointments: { id: string; status: string; date: string; start: string; service: string; upcoming: boolean }[];
  campaigns: { id: string; channel: "email" | "sms"; name: string; status: string; at: string }[];
  conversations: { id: string; channel: string | null; classification: string | null; stage: string | null; summary: string; at: string; safety: boolean }[];
  sms_sent: number;
  timeline: { at: string; kind: string; title: string; ref: string }[];
  can_manage: boolean;
}

export async function getCustomerProfile(contactId: string): Promise<CustomerProfile | null | NotReady> {
  if (!isUuid(contactId)) return null;
  const supabase = await db();
  const { data, error } = await supabase.rpc("nrr_customer_profile", { p_contact_id: contactId });
  if (missing(error)) return "not_ready";
  if (error?.code === "P0002") return null;
  if (error) fail(error, "the customer profile");
  return data as CustomerProfile;
}

// --------------------------------------------------------------- scenarios
export interface ScenarioRow { id: string; name: string; kind: "conservative" | "moderate" | "optimistic" | "custom"; inputs: ScenarioInputs; results: ScenarioResult; includeInReport: boolean; updatedAt: string }

export async function listScenarios(owner: { clientId?: string; prospectAuditId?: string }): Promise<ScenarioRow[] | NotReady> {
  const supabase = await db();
  let q = supabase.from("nrr_revenue_scenarios").select("id, name, kind, inputs, results, include_in_report, updated_at").order("created_at");
  q = owner.clientId ? q.eq("client_id", owner.clientId) : q.eq("prospect_audit_id", owner.prospectAuditId);
  const { data, error } = await q;
  if (missing(error)) return "not_ready";
  if (error) fail(error, "scenarios");
  return (data ?? []).map((r: any) => ({ id: r.id, name: r.name, kind: r.kind, inputs: r.inputs, results: r.results, includeInReport: r.include_in_report, updatedAt: r.updated_at }));
}

// ---------------------------------------------------------------- prospects
export interface ProspectAuditRow {
  id: string; label: string; trade: string | null; inputKind: "records" | "aggregate"; authorityStatement: string; retainContactDetails: boolean; expiresAt: string;
  status: "draft" | "analysed" | "converted"; summary: any; aggregateInputs: Record<string, number> | null; analysedAt: string | null; convertedClientId: string | null; createdAt: string;
  rows?: number;
}

function mapProspect(r: any): ProspectAuditRow {
  return {
    id: r.id, label: r.label, trade: r.trade, inputKind: r.input_kind, authorityStatement: r.authority_statement, retainContactDetails: r.retain_contact_details,
    expiresAt: r.expires_at, status: r.status, summary: r.summary, aggregateInputs: r.aggregate_inputs, analysedAt: r.analysed_at, convertedClientId: r.converted_client_id,
    createdAt: r.created_at, rows: r.nrr_prospect_rows?.[0]?.count,
  };
}

export async function listProspectAudits(): Promise<ProspectAuditRow[] | NotReady> {
  const supabase = await db();
  const { data, error } = await supabase.from("nrr_prospect_audits").select("*, nrr_prospect_rows(count)").order("created_at", { ascending: false }).limit(50);
  if (missing(error)) return "not_ready";
  if (error) fail(error, "prospect audits");
  return (data ?? []).map(mapProspect);
}

export async function getProspectAudit(id: string): Promise<{ audit: ProspectAuditRow; log: { action: string; details: any; occurredAt: string }[] } | null | NotReady> {
  if (!isUuid(id)) return null;
  const supabase = await db();
  const { data, error } = await supabase.from("nrr_prospect_audits").select("*, nrr_prospect_rows(count)").eq("id", id).maybeSingle();
  if (missing(error)) return "not_ready";
  if (error) fail(error, "the prospect audit");
  if (!data) return null;
  const { data: log } = await supabase.from("nrr_prospect_audit_log").select("action, details, occurred_at").eq("audit_id", id).order("occurred_at", { ascending: false }).limit(50);
  return { audit: mapProspect(data), log: (log ?? []).map((l: any) => ({ action: l.action, details: l.details, occurredAt: l.occurred_at })) };
}

// ----------------------------------------------------------- audit reports
export async function listAuditReports(clientId: string): Promise<{ id: string; version: number; status: string; generatedAt: string; approvedAt: string | null; includesCommission: boolean }[]> {
  const supabase = await db();
  const { data, error } = await supabase.from("nrr_reports").select("id, version, status, generated_at, approved_at, snapshot").eq("client_id", clientId).eq("kind", "database_audit").order("generated_at", { ascending: false }).limit(10);
  if (error) return [];
  return (data ?? []).map((r: any) => ({ id: r.id, version: r.version, status: r.status, generatedAt: r.generated_at, approvedAt: r.approved_at, includesCommission: Boolean(r.snapshot?.includes_commission) }));
}

// ------------------------------------------------------------------- staff
export async function listAssignableStaff(): Promise<{ id: string; name: string }[]> {
  const supabase = await db();
  const { data } = await supabase.from("nrr_staff").select("user_id, full_name, is_active").eq("is_active", true).order("full_name").limit(200);
  return (data ?? []).map((s: any) => ({ id: s.user_id, name: s.full_name }));
}

// ------------------------------------------------------- home dashboard
export interface OpportunitySummary { open: number; newToday: number; pendingReview: number; approved: number; overdue: number; due: number; crossSell: number; reactivation: number; blocked: number }

/** Exact counts across every client the user can see (RLS), for the home dashboard. */
export async function getOpportunitySummary(today: string): Promise<OpportunitySummary | null> {
  const supabase = await db();
  const open = ["new", "under_review", "approved", "scheduled", "draft_created"];
  const count = async (build: (q: any) => any) => {
    const { count: n, error } = await build(supabase.from("nrr_opportunities").select("id", { head: true, count: "exact" }));
    if (error) throw error;
    return n ?? 0;
  };
  try {
    const [o, t, p, a, ov, du, xs, re, bl] = await Promise.all([
      count((q) => q.in("stage", open)),
      count((q) => q.in("stage", open).gte("first_detected_at", `${today}T00:00:00Z`)),
      count((q) => q.in("stage", ["new", "under_review"])),
      count((q) => q.eq("stage", "approved")),
      count((q) => q.in("stage", open).eq("type", "service_overdue")),
      count((q) => q.in("stage", open).eq("type", "service_due")),
      count((q) => q.in("stage", open).eq("type", "cross_sell")),
      count((q) => q.in("stage", open).eq("category", "reactivation")),
      count((q) => q.in("stage", open).eq("contact_blocked", true)),
    ]);
    return { open: o, newToday: t, pendingReview: p, approved: a, overdue: ov, due: du, crossSell: xs, reactivation: re, blocked: bl };
  } catch {
    return null;
  }
}
