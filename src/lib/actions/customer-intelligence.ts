"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { canEditClients, getStaffAccess } from "@/lib/auth/staff";
import { IS_LIVE_MODE } from "@/lib/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/data/supabase-clients";
import { isIsoDate } from "@/lib/revenue/dates";
import { OPPORTUNITY_TYPES, STAGES } from "@/lib/customer-intelligence/labels";
import { validateRule, type Rule } from "@/lib/customer-intelligence/rules";

/*
 * Customer Intelligence actions. Each re-checks the session and role and runs
 * as the signed-in user; the database functions re-check client access,
 * transitions, contact protections and admin-only settings independently.
 *
 * Nothing here sends a message, schedules a send, changes consent or
 * suppressions, or moves money. Approving an opportunity grants no send
 * authority: drafts still go through Campaign Studio's normal approval, and
 * eligibility is rechecked at the existing send boundary.
 */

type Fail = { ok: false; code: string; message: string };
type Result<T = undefined> = { ok: true; data: T } | Fail;
const fail = (code: string, message: string): Fail => ({ ok: false, code, message });
const ok = <T,>(data: T): { ok: true; data: T } => ({ ok: true, data });
const uuid = z.string().refine(isUuid, "Invalid id");
const isoDate = z.string().refine(isIsoDate, "Invalid date");
const nonNegInt = z.number().int().min(0).safe();

async function authorise(level: "edit" | "admin"): Promise<{ ok: true; role: string } | Fail> {
  if (!IS_LIVE_MODE) return fail("error", "Supabase is not configured.");
  const access = await getStaffAccess();
  if (access.status === "unauthenticated") return fail("unauthenticated", "Your session has expired. Please sign in again.");
  if (access.status === "not_staff") return fail("forbidden", "Your account doesn't have access to Revenue Recovery.");
  const role = access.staff.role;
  if (!canEditClients(role)) return fail("forbidden", "Your role is read-only.");
  if (level === "admin" && role !== "owner" && role !== "admin") return fail("forbidden", "Only an owner or admin can do that.");
  return { ok: true, role };
}

function dbFail(error: { code?: string; message?: string } | null, fallback: string): Fail {
  const msg = error?.message ?? "";
  if (error?.code === "42501") return fail("forbidden", msg && !msg.includes("row-level security") ? msg : "You don't have permission to do that.");
  if ((error?.code === "P0001" || error?.code === "P0002" || error?.code === "22023") && msg) return fail("invalid", msg);
  if (error?.code === "23505") return fail("invalid", "That already exists.");
  if (error?.code === "23503") return fail("invalid", "That record belongs to a different client or no longer exists.");
  if (error?.code === "23514") return fail("invalid", "Some details are outside the allowed range.");
  if (error?.code === "42P01" || error?.code === "PGRST205" || error?.code === "PGRST202" || error?.code === "42883") return fail("not_ready", "Customer Intelligence isn't set up in this database yet.");
  return fail("error", fallback);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function db(): Promise<any> {
  return createSupabaseServerClient();
}

const refresh = (...paths: string[]) => {
  revalidatePath("/customer-intelligence", "layout");
  for (const p of paths) revalidatePath(p);
};

// =================================================================== scans
export interface ScanSummary { scanId: string; status: string; clients: number; analysed: number; discovered: number; updated: number; excluded: number; expired: number; warnings: { code: string; detail: string }[]; durationMs: number | null }

/**
 * Run a scan. One client: a single call. Every client (admins): one database
 * call per client, each its own transaction, so a failure part-way leaves
 * finished clients saved and the scan can be resumed.
 */
export async function runScanAction(input: unknown): Promise<Result<ScanSummary>> {
  const p = z.object({
    clientId: uuid.nullable(), kind: z.enum(["full", "incremental"]), types: z.array(z.enum(OPPORTUNITY_TYPES)).max(OPPORTUNITY_TYPES.length).default([]),
  }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Choose what to scan.");
  const auth = await authorise(p.data.clientId ? "edit" : "admin");
  if (!auth.ok) return auth;
  const supabase = await db();
  const { data: start, error } = await supabase.rpc("nrr_start_opportunity_scan", { p_client_id: p.data.clientId, p_kind: p.data.kind, p_types: p.data.types });
  if (error) return dbFail(error, "The scan couldn't start.");
  let failure: string | null = null;
  for (const clientId of (start.clients as string[]) ?? []) {
    const { error: e } = await supabase.rpc("nrr_run_opportunity_scan_client", { p_scan_id: start.scan_id, p_client_id: clientId });
    if (e) { failure = e.message?.slice(0, 300) ?? "A client could not be scanned"; break; }
  }
  const { data: done, error: fe } = await supabase.rpc("nrr_finish_opportunity_scan", { p_scan_id: start.scan_id, p_error: failure });
  if (fe) return dbFail(fe, "The scan finished but its summary couldn't be saved.");
  refresh("/");
  return ok({
    scanId: done.id, status: done.status, clients: done.clients_total, analysed: done.analysed, discovered: done.discovered, updated: done.updated,
    excluded: done.excluded, expired: done.expired, warnings: done.warnings ?? [], durationMs: done.duration_ms,
  });
}

// ========================================================== scheduled jobs
/** Owner/admin manual run of a scheduled job. Works while the schedule is off; one run at a time. */
export async function runJobNowAction(input: unknown): Promise<Result<{ status: string; result: Record<string, unknown> }>> {
  const p = z.object({ job: z.enum(["daily_opportunity_scan", "prospect_cleanup"]) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Choose a job.");
  const auth = await authorise("admin");
  if (!auth.ok) return auth;
  const { data, error } = await (await db()).rpc("nrr_run_job_now", { p_job: p.data.job });
  if (error) return dbFail(error, "The job couldn't run.");
  refresh("/customer-intelligence/catalogue");
  if (data?.status === "failed") return fail("error", "The job ran and failed. The error is in the run history.");
  return ok({ status: String(data?.status ?? "unknown"), result: (data?.result ?? {}) as Record<string, unknown> });
}

// =========================================================== opportunities
export async function moveOpportunitiesAction(input: unknown): Promise<Result<{ moved: number; refused: { id: string; reason: string }[] }>> {
  const auth = await authorise("edit");
  if (!auth.ok) return auth;
  const p = z.object({
    ids: z.array(uuid).min(1).max(500), to: z.enum(STAGES), note: z.string().trim().max(1000).nullable().default(null),
    snoozeUntil: isoDate.nullable().default(null), dismissalReason: z.string().trim().max(500).nullable().default(null),
  }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Check the selection and try again.");
  const supabase = await db();
  const { data, error } = await supabase.rpc("nrr_opportunity_move", {
    p_ids: p.data.ids, p_to: p.data.to, p_note: p.data.note, p_snooze_until: p.data.snoozeUntil, p_dismissal_reason: p.data.dismissalReason,
  });
  if (error) return dbFail(error, "The opportunities couldn't be updated.");
  refresh();
  return ok({ moved: data.moved, refused: data.refused ?? [] });
}

export async function updateOpportunitiesAction(input: unknown): Promise<Result<number>> {
  const auth = await authorise("edit");
  if (!auth.ok) return auth;
  const p = z.object({
    ids: z.array(uuid).min(1).max(500), assign: z.boolean().default(false), assignedTo: uuid.nullable().default(null),
    nextAction: z.string().trim().max(300).nullable().default(null), nextActionOn: isoDate.nullable().default(null), note: z.string().trim().max(1000).nullable().default(null),
  }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Check the details and try again.");
  const supabase = await db();
  const { data, error } = await supabase.rpc("nrr_opportunity_update", {
    p_ids: p.data.ids, p_assign: p.data.assign, p_assigned_to: p.data.assignedTo, p_next_action: p.data.nextAction, p_next_action_on: p.data.nextActionOn, p_note: p.data.note,
  });
  if (error) return dbFail(error, "The opportunities couldn't be updated.");
  refresh();
  return ok(data as number);
}

const draftSchema = {
  channel: z.enum(["email", "sms", "both"]), name: z.string().trim().min(2).max(200), emailSubject: z.string().trim().max(200).nullable().default(null),
  emailBody: z.string().max(10000).nullable().default(null), smsBody: z.string().max(1000).nullable().default(null),
};

export async function createOpportunityDraftAction(input: unknown): Promise<Result<{ created: boolean; emailCampaignId: string | null; smsCampaignId: string | null; included: number; excluded: { id: string; reason: string }[] }>> {
  const auth = await authorise("edit");
  if (!auth.ok) return auth;
  const p = z.object({ clientId: uuid, ids: z.array(uuid).min(1).max(2000), ...draftSchema }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Name the campaign and write the message.");
  const supabase = await db();
  const { data, error } = await supabase.rpc("nrr_opportunity_create_draft", {
    p_client_id: p.data.clientId, p_ids: p.data.ids, p_channel: p.data.channel, p_name: p.data.name, p_email_subject: p.data.emailSubject,
    p_email_body: p.data.emailBody, p_sms_body: p.data.smsBody,
  });
  if (error) return dbFail(error, "The draft couldn't be created.");
  refresh("/campaign-studio");
  return ok({ created: data.created, emailCampaignId: data.email_campaign_id ?? null, smsCampaignId: data.sms_campaign_id ?? null, included: data.included, excluded: data.excluded ?? [] });
}

// =============================================================== catalogue
export async function addTemplatesAction(input: unknown): Promise<Result<number>> {
  const auth = await authorise("edit");
  if (!auth.ok) return auth;
  const p = z.object({ clientId: uuid, trade: z.enum(["heating", "plumbing", "electrical"]) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Choose a trade.");
  const supabase = await db();
  const { data, error } = await supabase.rpc("nrr_service_catalogue_add_templates", { p_client_id: p.data.clientId, p_trade: p.data.trade });
  if (error) return dbFail(error, "The templates couldn't be added.");
  refresh();
  return ok(data as number);
}

const pence = z.number().int().min(0).safe().nullable();
const serviceSchema = z.object({
  id: uuid.nullable(), clientId: uuid, name: z.string().trim().min(2).max(120), category: z.string().trim().min(2).max(60), description: z.string().trim().max(1000).nullable(),
  matchTerms: z.array(z.string().trim().min(2).max(60)).max(20), repeatIntervalMonths: z.number().int().min(1).max(120).nullable(),
  reminderWindowDays: z.number().int().min(0).max(365), priceMinPence: pence, priceMaxPence: pence, relatedServiceIds: z.array(uuid).max(20),
  incompatibleServiceIds: z.array(uuid).max(20), minReactivationDelayDays: z.number().int().min(0).max(3650), seasons: z.array(z.number().int().min(1).max(12)).max(12),
  serviceAreas: z.array(z.string().trim().min(1).max(8)).max(100), qualification: z.string().trim().max(500).nullable(), active: z.boolean(),
}).strict();

export async function saveServiceAction(input: unknown): Promise<Result<string>> {
  const auth = await authorise("edit");
  if (!auth.ok) return auth;
  const p = serviceSchema.safeParse(input);
  if (!p.success) return fail("invalid", p.error.issues[0]?.message ?? "Check the service details.");
  const s = p.data;
  if (s.priceMinPence !== null && s.priceMaxPence !== null && s.priceMaxPence < s.priceMinPence) return fail("invalid", "The highest price must be at least the lowest.");
  const row = {
    client_id: s.clientId, name: s.name, category: s.category, description: s.description || null, match_terms: s.matchTerms.map((t) => t.toLowerCase()),
    repeat_interval_months: s.repeatIntervalMonths, reminder_window_days: s.reminderWindowDays, price_min_pence: s.priceMinPence, price_max_pence: s.priceMaxPence,
    related_service_ids: s.relatedServiceIds, incompatible_service_ids: s.incompatibleServiceIds, min_reactivation_delay_days: s.minReactivationDelayDays,
    seasons: [...new Set(s.seasons)].sort((a, b) => a - b), service_areas: s.serviceAreas.map((a) => a.toUpperCase()), qualification: s.qualification || null, active: s.active,
  };
  const supabase = await db();
  const q = s.id ? supabase.from("nrr_service_catalogue").update(row).eq("id", s.id).eq("client_id", s.clientId).select("id").single() : supabase.from("nrr_service_catalogue").insert(row).select("id").single();
  const { data, error } = await q;
  if (error) return dbFail(error, "The service couldn't be saved.");
  refresh();
  return ok(data.id as string);
}

export async function deleteServiceAction(input: unknown): Promise<Result<undefined>> {
  const auth = await authorise("edit");
  if (!auth.ok) return auth;
  const p = z.object({ id: uuid }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Invalid service.");
  const supabase = await db();
  const { data, error } = await supabase.from("nrr_service_catalogue").delete().eq("id", p.data.id).select("id");
  if (error) return dbFail(error, "The service couldn't be removed.");
  if (!data || data.length === 0) return fail("invalid", "Approved services can't be removed; withdraw the approval or make the service inactive instead.");
  refresh();
  return ok(undefined);
}

export async function approveAction(input: unknown): Promise<Result<undefined>> {
  const auth = await authorise("admin");
  if (!auth.ok) return auth;
  const p = z.object({ kind: z.enum(["service", "cross_sell_rule"]), id: uuid, approve: z.boolean() }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Invalid request.");
  const supabase = await db();
  const { error } = await supabase.rpc("nrr_intel_approve", { p_kind: p.data.kind, p_id: p.data.id, p_approve: p.data.approve });
  if (error) return dbFail(error, "The approval couldn't be saved.");
  refresh();
  return ok(undefined);
}

const ruleSchema = z.object({
  id: uuid.nullable(), clientId: uuid, sourceServiceId: uuid, targetServiceId: uuid, requiredEvidence: z.enum(["completed_job", "customer_record", "either"]),
  minMonths: z.number().int().min(0).max(240), maxMonths: z.number().int().min(1).max(240).nullable(), excludeIfOwned: z.boolean(),
  seasons: z.array(z.number().int().min(1).max(12)).max(12), serviceAreas: z.array(z.string().trim().min(1).max(8)).max(100),
  minDaysBetween: z.number().int().min(0).max(3650), weight: z.number().int().min(1).max(100), rationale: z.string().trim().min(5).max(500), active: z.boolean(),
}).strict();

export async function saveCrossSellRuleAction(input: unknown): Promise<Result<string>> {
  const auth = await authorise("admin");
  if (!auth.ok) return auth;
  const p = ruleSchema.safeParse(input);
  if (!p.success) return fail("invalid", p.error.issues[0]?.message ?? "Check the rule.");
  const r = p.data;
  if (r.sourceServiceId === r.targetServiceId) return fail("invalid", "Choose two different services.");
  if (r.maxMonths !== null && r.maxMonths < r.minMonths) return fail("invalid", "The latest time must be after the earliest.");
  const row = {
    client_id: r.clientId, source_service_id: r.sourceServiceId, target_service_id: r.targetServiceId, required_evidence: r.requiredEvidence, min_months: r.minMonths,
    max_months: r.maxMonths, exclude_if_owned: r.excludeIfOwned, seasons: [...new Set(r.seasons)].sort((a, b) => a - b), service_areas: r.serviceAreas.map((a) => a.toUpperCase()),
    min_days_between: r.minDaysBetween, weight: r.weight, rationale: r.rationale, active: r.active,
  };
  const supabase = await db();
  // Any change to a rule's meaning needs re-approval.
  const q = r.id ? supabase.from("nrr_cross_sell_rules").update({ ...row, approved_at: null, approved_by: null }).eq("id", r.id).select("id").single() : supabase.from("nrr_cross_sell_rules").insert(row).select("id").single();
  const { data, error } = await q;
  if (error) return dbFail(error, "The rule couldn't be saved.");
  refresh();
  return ok(data.id as string);
}

export async function deleteCrossSellRuleAction(input: unknown): Promise<Result<undefined>> {
  const auth = await authorise("admin");
  if (!auth.ok) return auth;
  const p = z.object({ id: uuid }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Invalid rule.");
  const supabase = await db();
  const { error } = await supabase.from("nrr_cross_sell_rules").delete().eq("id", p.data.id);
  if (error) return dbFail(error, "The rule couldn't be removed.");
  refresh();
  return ok(undefined);
}

export async function saveIntelSettingsAction(input: unknown): Promise<Result<undefined>> {
  const auth = await authorise("edit");
  if (!auth.ok) return auth;
  const p = z.object({
    clientId: uuid,
    settings: z.object({
      emerging_dormant_months: z.number().int().min(1).max(120), long_dormant_months: z.number().int().min(2).max(240), high_value_pence: z.number().int().min(1).safe(),
      service_due_window_days: z.number().int().min(1).max(365), email_cooldown_days: z.number().int().min(0).max(365), sms_cooldown_days: z.number().int().min(0).max(365),
      cross_channel_cooldown_days: z.number().int().min(0).max(365), max_contacts_30_days: z.number().int().min(1).max(60).nullable(),
      max_contacts_90_days: z.number().int().min(1).max(180).nullable(), score_weights: z.record(z.string(), z.number().min(0).max(100)), daily_scan_enabled: z.boolean(),
    }).strict(),
  }).strict().safeParse(input);
  if (!p.success) return fail("invalid", p.error.issues[0]?.message ?? "Check the settings.");
  if (p.data.settings.long_dormant_months <= p.data.settings.emerging_dormant_months) return fail("invalid", "Long-term dormancy must be longer than recent dormancy.");
  const supabase = await db();
  const { error } = await supabase.rpc("nrr_intel_settings_save", { p_client_id: p.data.clientId, p: p.data.settings });
  if (error) return dbFail(error, "The settings couldn't be saved.");
  refresh();
  return ok(undefined);
}

export async function saveContactIntelAction(input: unknown): Promise<Result<undefined>> {
  const auth = await authorise("edit");
  if (!auth.ok) return auth;
  const p = z.object({
    contactId: uuid, tags: z.array(z.string().trim().min(1).max(40)).max(30), assignedTo: uuid.nullable(), nextAction: z.string().trim().max(300).nullable(),
    nextActionOn: isoDate.nullable(), notes: z.string().max(4000).nullable(),
  }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Check the details.");
  const supabase = await db();
  const { error } = await supabase.rpc("nrr_contact_intel_save", {
    p_contact_id: p.data.contactId, p_tags: p.data.tags, p_assigned_to: p.data.assignedTo, p_next_action: p.data.nextAction, p_next_action_on: p.data.nextActionOn, p_notes: p.data.notes,
  });
  if (error) return dbFail(error, "The customer notes couldn't be saved.");
  revalidatePath(`/customer-databases/contacts/${p.data.contactId}`);
  return ok(undefined);
}

// ================================================================ segments
const ruleInput = z.custom<Rule>((v) => typeof v === "object" && v !== null && JSON.stringify(v).length <= 16000);

export interface SegmentPreview {
  total_customers: number; matched: number; email_allowed: number; sms_allowed: number; blocked: number; exclusion_reasons: Record<string, number>;
  sample: { contact_id: string; name: string | null; area: string | null; value_pence: number | null; matched: { field: string; cmp: string; value: unknown; actual: unknown }[]; protections: string[]; email_allowed: boolean; sms_allowed: boolean }[];
}

export async function previewSegmentAction(input: unknown): Promise<Result<SegmentPreview>> {
  const auth = await authorise("edit");
  if (!auth.ok) return auth;
  const p = z.object({ clientId: uuid, rule: ruleInput }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "The rule is incomplete.");
  const err = validateRule(p.data.rule);
  if (err) return fail("invalid", err);
  const supabase = await db();
  const { data, error } = await supabase.rpc("nrr_dynamic_segment_preview", { p_client_id: p.data.clientId, p_rule: p.data.rule, p_sample: 10 });
  if (error) return dbFail(error, "The estimate couldn't be worked out.");
  return ok(data as SegmentPreview);
}

export async function saveSegmentAction(input: unknown): Promise<Result<{ segmentId: string; members: number }>> {
  const auth = await authorise("edit");
  if (!auth.ok) return auth;
  const p = z.object({ clientId: uuid, segmentId: uuid.nullable(), name: z.string().trim().min(2).max(80), description: z.string().trim().max(500).nullable(), rule: ruleInput }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Name the segment (2 to 80 characters).");
  const err = validateRule(p.data.rule);
  if (err) return fail("invalid", err);
  const supabase = await db();
  const { data, error } = await supabase.rpc("nrr_dynamic_segment_save", { p_client_id: p.data.clientId, p_segment_id: p.data.segmentId, p_name: p.data.name, p_description: p.data.description, p_rule: p.data.rule });
  if (error) return dbFail(error, "The segment couldn't be saved.");
  refresh("/customer-databases/segments");
  return ok({ segmentId: data.segment_id, members: data.members });
}

export async function segmentCommandAction(input: unknown): Promise<Result<{ id?: string; members?: number }>> {
  const auth = await authorise("edit");
  if (!auth.ok) return auth;
  const p = z.object({ segmentId: uuid, command: z.enum(["recalculate", "duplicate", "archive", "restore"]) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Invalid request.");
  const supabase = await db();
  const call = p.data.command === "recalculate" ? supabase.rpc("nrr_dynamic_segment_recalculate", { p_segment_id: p.data.segmentId })
    : p.data.command === "duplicate" ? supabase.rpc("nrr_dynamic_segment_duplicate", { p_segment_id: p.data.segmentId })
    : supabase.rpc("nrr_dynamic_segment_archive", { p_segment_id: p.data.segmentId, p_archive: p.data.command === "archive" });
  const { data, error } = await call;
  if (error) return dbFail(error, "That didn't work. Try again.");
  refresh("/customer-databases/segments");
  return ok(p.data.command === "recalculate" ? { members: data as number } : p.data.command === "duplicate" ? { id: data as string } : {});
}

export async function segmentDraftAction(input: unknown): Promise<Result<{ created: boolean; emailCampaignId: string | null; smsCampaignId: string | null; included: number; excluded: number; exclusionReasons: Record<string, number> }>> {
  const auth = await authorise("edit");
  if (!auth.ok) return auth;
  const p = z.object({ segmentId: uuid, ...draftSchema }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Name the campaign and write the message.");
  const supabase = await db();
  const { data, error } = await supabase.rpc("nrr_dynamic_segment_create_draft", {
    p_segment_id: p.data.segmentId, p_channel: p.data.channel, p_name: p.data.name, p_email_subject: p.data.emailSubject, p_email_body: p.data.emailBody, p_sms_body: p.data.smsBody,
  });
  if (error) return dbFail(error, "The draft couldn't be created.");
  refresh("/campaign-studio");
  return ok({ created: data.created, emailCampaignId: data.email_campaign_id ?? null, smsCampaignId: data.sms_campaign_id ?? null, included: data.included, excluded: data.excluded, exclusionReasons: data.exclusion_reasons ?? {} });
}

// =============================================================== scenarios
const scenarioInputs = z.object({
  database_size: nonNegInt.nullable().optional(), eligible_audience: nonNegInt, response_rate_bps: z.number().int().min(0).max(10000),
  qualification_rate_bps: z.number().int().min(0).max(10000), conversion_rate_bps: z.number().int().min(0).max(10000), average_job_value_pence: nonNegInt,
  refund_rate_bps: z.number().int().min(0).max(10000).nullable().optional(), commission_bps: z.number().int().min(0).max(10000).nullable().optional(),
  running_costs_pence: nonNegInt.nullable().optional(), campaign_costs_pence: nonNegInt.nullable().optional(),
}).strict();

export async function saveScenarioAction(input: unknown): Promise<Result<string>> {
  const p = z.object({
    id: uuid.nullable(), clientId: uuid.nullable(), prospectAuditId: uuid.nullable(), name: z.string().trim().min(2).max(80),
    kind: z.enum(["conservative", "moderate", "optimistic", "custom"]), inputs: scenarioInputs, includeInReport: z.boolean(),
  }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Check the scenario: every rate must be 0–100% and amounts can't be negative.");
  const auth = await authorise(p.data.prospectAuditId ? "admin" : "edit");
  if (!auth.ok) return auth;
  const supabase = await db();
  const { data, error } = await supabase.rpc("nrr_scenario_save", {
    p_id: p.data.id, p_client_id: p.data.clientId, p_prospect_audit_id: p.data.prospectAuditId, p_name: p.data.name, p_kind: p.data.kind, p_inputs: p.data.inputs, p_include: p.data.includeInReport,
  });
  if (error) return dbFail(error, "The scenario couldn't be saved.");
  refresh();
  return ok(data.id as string);
}

export async function deleteScenarioAction(input: unknown): Promise<Result<undefined>> {
  const auth = await authorise("edit");
  if (!auth.ok) return auth;
  const p = z.object({ id: uuid }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Invalid scenario.");
  const supabase = await db();
  const { error } = await supabase.rpc("nrr_scenario_delete", { p_id: p.data.id });
  if (error) return dbFail(error, "The scenario couldn't be removed.");
  refresh();
  return ok(undefined);
}

// ============================================================ audit report
export async function generateAuditReportAction(input: unknown): Promise<Result<string>> {
  const p = z.object({ clientId: uuid, includeCommission: z.boolean() }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Choose a client.");
  const auth = await authorise(p.data.includeCommission ? "admin" : "edit");
  if (!auth.ok) return auth;
  const supabase = await db();
  const { data, error } = await supabase.rpc("nrr_generate_audit_report", { p_client_id: p.data.clientId, p_include_commission: p.data.includeCommission });
  if (error) return dbFail(error, "The report couldn't be generated.");
  refresh("/revenue-intelligence/reports");
  return ok(data as string);
}

// ================================================================ prospects
export async function createProspectAuditAction(input: unknown): Promise<Result<string>> {
  const auth = await authorise("admin");
  if (!auth.ok) return auth;
  const p = z.object({
    label: z.string().trim().min(2).max(120), trade: z.enum(["heating", "plumbing", "electrical", "other"]).nullable(), inputKind: z.enum(["records", "aggregate"]),
    authorityStatement: z.string().trim().min(10).max(1000), confirmAuthority: z.literal(true), retainContactDetails: z.boolean(), expiryDays: z.number().int().min(1).max(90),
  }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Describe your authority to process the data and confirm it.");
  const supabase = await db();
  const { data, error } = await supabase.rpc("nrr_prospect_audit_create", {
    p_label: p.data.label, p_trade: p.data.trade, p_input_kind: p.data.inputKind, p_authority_statement: p.data.authorityStatement, p_confirm_authority: true,
    p_retain_contact_details: p.data.retainContactDetails, p_expiry_days: p.data.expiryDays,
  });
  if (error) return dbFail(error, "The prospect audit couldn't be created.");
  revalidatePath("/customer-intelligence/audit");
  return ok(data as string);
}

const prospectRow = z.object({
  row_number: z.number().int().min(1), first_name: z.string().max(200).optional(), last_name: z.string().max(200).optional(), email: z.string().max(320).optional(),
  mobile: z.string().max(40).optional(), postcode: z.string().max(20).optional(), last_date: z.string().max(20).optional(), value_pence: z.string().max(20).optional(),
  service: z.string().max(200).optional(),
}).strict();

export async function addProspectRowsAction(input: unknown): Promise<Result<{ added: number; skipped: number; total: number }>> {
  const auth = await authorise("admin");
  if (!auth.ok) return auth;
  const p = z.object({ auditId: uuid, rows: z.array(prospectRow).min(1).max(2000) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "The rows couldn't be prepared. Check the column mapping.");
  const supabase = await db();
  const { data, error } = await supabase.rpc("nrr_prospect_audit_add_rows", { p_audit_id: p.data.auditId, p_rows: p.data.rows });
  if (error) return dbFail(error, "The rows couldn't be added.");
  return ok({ added: data.added, skipped: data.skipped, total: data.total });
}

export async function setProspectAggregateAction(input: unknown): Promise<Result<undefined>> {
  const auth = await authorise("admin");
  if (!auth.ok) return auth;
  const p = z.object({ auditId: uuid, inputs: z.record(z.string(), nonNegInt) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Figures must be whole numbers, zero or more.");
  const supabase = await db();
  const { error } = await supabase.rpc("nrr_prospect_audit_set_aggregate", { p_audit_id: p.data.auditId, p_inputs: p.data.inputs });
  if (error) return dbFail(error, "The figures couldn't be saved.");
  return ok(undefined);
}

export async function analyseProspectAction(input: unknown): Promise<Result<undefined>> {
  const auth = await authorise("admin");
  if (!auth.ok) return auth;
  const p = z.object({ auditId: uuid, dormantMonths: z.number().int().min(1).max(120) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Invalid request.");
  const supabase = await db();
  const { error } = await supabase.rpc("nrr_prospect_analyse", { p_audit_id: p.data.auditId, p_dormant_months: p.data.dormantMonths });
  if (error) return dbFail(error, "The analysis couldn't run.");
  revalidatePath(`/customer-intelligence/audit/prospects/${p.data.auditId}`);
  return ok(undefined);
}

export async function logProspectEventAction(input: unknown): Promise<Result<undefined>> {
  const auth = await authorise("admin");
  if (!auth.ok) return auth;
  const p = z.object({ auditId: uuid, action: z.enum(["viewed", "presented", "exported"]) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Invalid request.");
  const supabase = await db();
  const { error } = await supabase.rpc("nrr_prospect_audit_log_event", { p_audit_id: p.data.auditId, p_action: p.data.action });
  if (error) return dbFail(error, "Couldn't record that.");
  return ok(undefined);
}

export async function deleteProspectAuditAction(input: unknown): Promise<Result<undefined>> {
  const auth = await authorise("admin");
  if (!auth.ok) return auth;
  const p = z.object({ auditId: uuid }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Invalid request.");
  const supabase = await db();
  const { error } = await supabase.rpc("nrr_prospect_audit_delete", { p_audit_id: p.data.auditId });
  if (error) return dbFail(error, "The prospect audit couldn't be deleted.");
  revalidatePath("/customer-intelligence/audit");
  return ok(undefined);
}

export async function convertProspectAuditAction(input: unknown): Promise<Result<{ created: number; skipped: number }>> {
  const auth = await authorise("admin");
  if (!auth.ok) return auth;
  const p = z.object({ auditId: uuid, clientId: uuid, confirm: z.literal(true) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Choose a client and confirm the conversion.");
  const supabase = await db();
  const { data, error } = await supabase.rpc("nrr_prospect_audit_convert", { p_audit_id: p.data.auditId, p_client_id: p.data.clientId, p_confirm: true });
  if (error) return dbFail(error, "The conversion didn't complete. Nothing was added.");
  refresh("/customer-databases");
  return ok({ created: data.created, skipped: data.skipped });
}
