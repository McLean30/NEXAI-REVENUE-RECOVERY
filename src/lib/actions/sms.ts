"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { canEditClients, getStaffAccess } from "@/lib/auth/staff";
import { IS_LIVE_MODE } from "@/lib/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/data/supabase-clients";
import { normalisePhone } from "@/lib/contacts/normalise";
import { checkSmsBody } from "@/lib/sms/compose";
import { runDueSchedule, type ScheduleRun } from "@/lib/sms/scheduler";
import { loadForApproval, runBatch, type BatchRunResult } from "@/lib/sms/run-batch";

/*
 * SMS campaign actions. Every action re-checks the session and role, runs as
 * the signed-in user (Row Level Security + database guards decide), and the
 * database independently re-checks approval, client scope, audience,
 * eligibility, suppression, duplicates, limits and idempotency.
 *
 * Sending: NRR_SMS_ENABLED, NRR_SMS_MAKE_ENABLED and NRR_SMS_SEND_ENABLED are
 * all off, so every batch is a SIMULATION — no SMS is sent and, unless Make is
 * enabled, no network call is made at all.
 */

type Result<T = undefined> = { ok: true; data: T } | { ok: false; code: string; message: string };
const fail = (code: string, message: string): { ok: false; code: string; message: string } => ({ ok: false, code, message });

async function authorise(): Promise<{ ok: true; isAdmin: boolean } | { ok: false; code: string; message: string }> {
  if (!IS_LIVE_MODE) return fail("error", "Supabase is not configured.");
  const access = await getStaffAccess();
  if (access.status === "unauthenticated") return fail("unauthenticated", "Your session has expired. Please sign in again.");
  if (access.status === "not_staff") return fail("forbidden", "Your account doesn't have access to Revenue Recovery.");
  if (!canEditClients(access.staff.role)) return fail("forbidden", "Your role is read-only.");
  return { ok: true, isAdmin: access.staff.role === "owner" || access.staff.role === "admin" };
}

function dbFail(error: { code?: string; message?: string } | null, fallback: string): { ok: false; code: string; message: string } {
  if (error?.code === "42501") return fail("forbidden", error.message && !error.message.includes("row-level security") ? error.message : "You don't have permission to do that.");
  if ((error?.code === "P0001" || error?.code === "P0002") && error.message) return fail("invalid", error.message);
  if (error?.code === "23505") return fail("invalid", "That has already been done.");
  if (error?.code === "42P01" || error?.code === "PGRST205" || error?.code === "PGRST202") return fail("not_ready", "SMS isn't set up in this database yet.");
  return fail("error", fallback);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function db(): Promise<any> {
  return createSupabaseServerClient();
}

const refresh = (id?: string) => {
  revalidatePath("/campaign-studio/sms");
  if (id) revalidatePath(`/campaign-studio/sms/${id}`);
};

export async function createSmsCampaignAction(input: unknown): Promise<Result<{ id: string }>> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  const p = z.object({ clientId: z.string().refine(isUuid), name: z.string().trim().min(1).max(200), linkedCampaignId: z.string().refine(isUuid).nullable().optional() }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Choose a client and give the SMS campaign a name.");
  const { data, error } = await (await db())
    .from("nrr_sms_campaigns")
    .insert({ client_id: p.data.clientId, name: p.data.name, campaign_id: p.data.linkedCampaignId ?? null })
    .select("id").single();
  if (error) return dbFail(error, "Couldn't create the SMS campaign.");
  refresh();
  return { ok: true, data: { id: data.id } };
}

const updateSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    body: z.string().max(1000).optional(),
    segmentId: z.string().refine(isUuid).nullable().optional(),
    testMode: z.boolean().optional(),
    testNumbers: z.array(z.string().max(40)).max(5).optional(),
    batchSize: z.number().int().min(1).max(100).optional(),
    scheduledFor: z.string().datetime({ offset: true }).nullable().optional(),
  })
  .strict();

/** Save edits. Any change after approval clears the approval (database trigger). */
export async function updateSmsCampaignAction(id: unknown, input: unknown): Promise<Result> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  if (typeof id !== "string" || !isUuid(id)) return fail("invalid", "Invalid SMS campaign.");
  const p = updateSchema.safeParse(input);
  if (!p.success) return fail("invalid", "Check the details and try again.");
  const d = p.data;
  const patch: Record<string, unknown> = {};
  if (d.name !== undefined) patch.name = d.name;
  if (d.body !== undefined) patch.body = d.body.replace(/\r\n/g, "\n");
  if (d.segmentId !== undefined) patch.segment_id = d.segmentId;
  if (d.testMode !== undefined) patch.test_mode = d.testMode;
  if (d.batchSize !== undefined) patch.batch_size = d.batchSize;
  if (d.scheduledFor !== undefined) patch.scheduled_for = d.scheduledFor;
  if (d.testNumbers !== undefined) {
    const nums: string[] = [];
    for (const raw of d.testNumbers.filter((x) => x.trim())) {
      const n = normalisePhone(raw);
      if (!n.ok || !n.value || n.kind === "uk_landline") return fail("invalid", `"${raw}" isn't a mobile number.`);
      if (!nums.includes(n.value)) nums.push(n.value);
    }
    patch.test_numbers = nums;
  }
  const { data, error } = await (await db()).from("nrr_sms_campaigns").update(patch).eq("id", id).select("id");
  if (error) return dbFail(error, "Couldn't save the SMS campaign.");
  if (!data?.length) return fail("not_found", "SMS campaign not found.");
  refresh(id);
  return { ok: true, data: undefined };
}

/** Move between the states a person controls. Submitting for approval re-checks the message on the server. */
export async function moveSmsCampaignAction(id: unknown, to: unknown): Promise<Result> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  if (typeof id !== "string" || !isUuid(id)) return fail("invalid", "Invalid SMS campaign.");
  const target = z.enum(["draft", "audience", "review", "approval", "paused", "cancelled"]).safeParse(to);
  if (!target.success) return fail("invalid", "Invalid step.");
  const supabase = await db();
  if (target.data === "approval") {
    const { data: c } = await supabase.from("nrr_sms_campaigns").select("body, client_id, nrr_clients(business_name)").eq("id", id).maybeSingle();
    if (!c) return fail("not_found", "SMS campaign not found.");
    const check = checkSmsBody(c.body, c.nrr_clients?.business_name ?? "");
    if (!check.canSubmit) return fail("invalid", check.problems.find((x) => x.severity === "block")!.message);
  }
  const { data, error } = await supabase.from("nrr_sms_campaigns").update({ state: target.data }).eq("id", id).select("id");
  if (error) return dbFail(error, "Couldn't change the campaign step.");
  if (!data?.length) return fail("not_found", "SMS campaign not found.");
  refresh(id);
  return { ok: true, data: undefined };
}

/** Owner/admin approval for exactly the recipients shown (count re-checked in the database). */
export async function approveSmsCampaignAction(id: unknown, confirmedCount: unknown): Promise<Result<{ count: number }>> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  if (!auth.isAdmin) return fail("forbidden", "Only an owner or admin can approve an SMS campaign.");
  if (typeof id !== "string" || !isUuid(id)) return fail("invalid", "Invalid SMS campaign.");
  if (typeof confirmedCount !== "number" || !Number.isInteger(confirmedCount) || confirmedCount < 1) return fail("invalid", "Confirm the number of recipients.");
  const supabase = await db();
  const loaded = await loadForApproval(supabase, id);
  if (!loaded) return fail("not_found", "SMS campaign not found.");
  const check = checkSmsBody(loaded.c.body, loaded.c.nrr_clients?.business_name ?? "");
  if (!check.canSubmit) return fail("invalid", check.problems.find((x) => x.severity === "block")!.message);
  // The database already excludes customers without verified facts; anything still unrenderable is a message problem.
  if (loaded.excluded.length) return fail("invalid", `${loaded.excluded.length} customer(s) can't be personalised safely: ${loaded.excluded[0].reason} Fix the message (or the customer records), then approve.`);
  if (loaded.eligible.length !== confirmedCount) return fail("invalid", `The audience changed (now ${loaded.eligible.length}). Review it again.`);
  const { data, error } = await supabase.rpc("nrr_sms_approve", { p_sms_campaign_id: id, p_fingerprint: loaded.fingerprint, p_confirmed_count: confirmedCount });
  if (error) return dbFail(error, "Couldn't approve the SMS campaign.");
  refresh(id);
  return { ok: true, data: { count: (data as { count: number }).count } };
}

/**
 * Prepare and submit the next batch. With the current switches this is always
 * a simulation. An "uncertain" outcome pauses the campaign and is never retried.
 */
export async function runSmsBatchAction(id: unknown): Promise<Result<BatchRunResult>> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  if (typeof id !== "string" || !isUuid(id)) return fail("invalid", "Invalid SMS campaign.");
  const r = await runBatch(await db(), id);
  refresh(id);
  if (!r.ok) return r.dbError ? dbFail(r.dbError, r.message) : fail(r.code, r.message);
  return { ok: true, data: r.data };
}

/* ------------------------------------------------------------- devices */

export async function registerSmsDeviceAction(input: unknown): Promise<Result> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  if (!auth.isAdmin) return fail("forbidden", "Only an owner or admin can manage SMS devices.");
  const p = z.object({ deviceRef: z.string().trim().regex(/^[A-Za-z0-9_-]{4,100}$/), label: z.string().trim().min(2).max(80) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Enter the Textbee device id (letters, numbers, - or _) and a name.");
  const { error } = await (await db()).from("nrr_sms_devices").insert({ device_ref: p.data.deviceRef, label: p.data.label, authorised: false });
  if (error) return dbFail(error, "Couldn't add the device.");
  revalidatePath("/sms-health");
  return { ok: true, data: undefined };
}

/** Authorise or pause a device. Nothing resumes automatically. */
export async function updateSmsDeviceAction(id: unknown, input: unknown): Promise<Result> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  if (!auth.isAdmin) return fail("forbidden", "Only an owner or admin can manage SMS devices.");
  if (typeof id !== "string" || !isUuid(id)) return fail("invalid", "Invalid device.");
  const p = z.object({ authorised: z.boolean().optional(), paused: z.boolean().optional(), pausedReason: z.string().trim().max(300).optional(), dailyLimit: z.number().int().min(1).max(2000).optional() }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Invalid change (device daily limit 1–2000).");
  const patch: Record<string, unknown> = {};
  if (p.data.dailyLimit !== undefined) patch.daily_limit = p.data.dailyLimit;
  if (p.data.authorised !== undefined) patch.authorised = p.data.authorised;
  if (p.data.paused !== undefined) { patch.paused = p.data.paused; patch.paused_reason = p.data.paused ? p.data.pausedReason || "Paused by an administrator." : null; }
  const { error } = await (await db()).from("nrr_sms_devices").update(patch).eq("id", id);
  if (error) return dbFail(error, "Couldn't update the device.");
  revalidatePath("/sms-health");
  return { ok: true, data: undefined };
}

/** Owner/admin: give an unmatched SMS to ONE of the clients that texted that number (database re-checks). */
export async function assignInboundSmsAction(id: unknown, clientId: unknown): Promise<Result> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  if (!auth.isAdmin) return fail("forbidden", "Only an owner or admin can assign an unmatched SMS.");
  if (typeof id !== "string" || !isUuid(id) || typeof clientId !== "string" || !isUuid(clientId)) return fail("invalid", "Invalid request.");
  const { data, error } = await (await db()).from("nrr_inbound_sms").update({ client_id: clientId }).eq("id", id).is("client_id", null).select("id");
  if (error) return dbFail(error, "Couldn't assign the SMS.");
  if (!data?.length) return fail("not_found", "This SMS has already been handled.");
  revalidatePath("/replies-leads", "layout");
  return { ok: true, data: undefined };
}

/** Owner/admin: mark an unmatched SMS as reviewed without assigning it (e.g. not a customer). */
export async function dismissInboundSmsAction(id: unknown): Promise<Result> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  if (!auth.isAdmin) return fail("forbidden", "Only an owner or admin can review unmatched SMS.");
  if (typeof id !== "string" || !isUuid(id)) return fail("invalid", "Invalid request.");
  const { error } = await (await db()).from("nrr_inbound_sms").update({ reviewed_at: new Date().toISOString() }).eq("id", id);
  if (error) return dbFail(error, "Couldn't update the SMS.");
  revalidatePath("/replies-leads", "layout");
  return { ok: true, data: undefined };
}

/* ------------------------------------------------------------- controls (owner/admin) */

const controlsSchema = z.object({
  sendingPaused: z.boolean(),
  pausedReason: z.string().trim().max(300).optional(),
  emergencyShutdown: z.boolean(),
  shutdownReason: z.string().trim().max(300).optional(),
}).strict();

/** Global sending pause and emergency shutdown. A reason is required to turn either on. */
export async function updateSmsControlsAction(input: unknown): Promise<Result> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  if (!auth.isAdmin) return fail("forbidden", "Only an owner or admin can change SMS controls.");
  const p = controlsSchema.safeParse(input);
  if (!p.success) return fail("invalid", "Invalid change.");
  const d = p.data;
  if (d.sendingPaused && !d.pausedReason) return fail("invalid", "Give a reason for pausing.");
  if (d.emergencyShutdown && !d.shutdownReason) return fail("invalid", "Give a reason for the emergency shutdown.");
  const { error } = await (await db()).from("nrr_sms_controls").update({
    sending_paused: d.sendingPaused, paused_reason: d.sendingPaused ? d.pausedReason : null,
    emergency_shutdown: d.emergencyShutdown, shutdown_reason: d.emergencyShutdown ? d.shutdownReason : null,
  }).eq("id", 1);
  if (error) return dbFail(error, "Couldn't change the SMS controls.");
  revalidatePath("/sms-health");
  return { ok: true, data: undefined };
}

const clientSettingsSchema = z.object({
  clientId: z.string().refine(isUuid),
  smsEnabled: z.boolean(),
  dailyLimit: z.number().int().min(1).max(1000),
  batchSize: z.number().int().min(1).max(100),
  quietStartHour: z.number().int().min(0).max(23),
  quietEndHour: z.number().int().min(0).max(23),
  senderLabel: z.string().trim().max(40).optional(),
}).strict();

/** Per-client SMS settings: on/off, daily limit, maximum batch size, quiet hours (UK time). */
export async function saveClientSmsSettingsAction(input: unknown): Promise<Result> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  if (!auth.isAdmin) return fail("forbidden", "Only an owner or admin can change SMS settings.");
  const p = clientSettingsSchema.safeParse(input);
  if (!p.success) return fail("invalid", "Check the limits: daily 1–1000, batch 1–100, hours 0–23.");
  const d = p.data;
  const { error } = await (await db()).from("nrr_sms_settings").upsert({
    client_id: d.clientId, sms_enabled: d.smsEnabled, daily_limit: d.dailyLimit, batch_size: d.batchSize,
    quiet_start_hour: d.quietStartHour, quiet_end_hour: d.quietEndHour, sender_label: d.senderLabel || null, updated_at: new Date().toISOString(),
  });
  if (error) return dbFail(error, "Couldn't save the client's SMS settings.");
  revalidatePath("/sms-health");
  return { ok: true, data: undefined };
}

/**
 * Check the SMS phone now: runs NRR 09C once, the same check SMS campaigns, replies and follow-ups use, and records
 * the answer. (NRR 09B stays the 12-hourly health check; it never authorises a send.) Sends nothing.
 */
export async function requestAvailabilityCheckAction(deviceId: unknown): Promise<Result<{ ready: boolean; summary: string }>> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  if (!auth.isAdmin) return fail("forbidden", "Only an owner or admin can run an availability check.");
  if (typeof deviceId !== "string" || !isUuid(deviceId)) return fail("invalid", "Invalid device.");
  const { data: dev } = await (await db()).from("nrr_sms_devices").select("device_ref").eq("id", deviceId).maybeSingle();
  if (!dev) return fail("not_found", "Device not found.");
  const [{ liveConfig }, { runPresendCheck }, { serviceDb }, { gatewaySummary }] = await Promise.all([
    import("@/lib/live/config"), import("@/lib/live/dispatch"), import("@/lib/live/service-db"), import("@/lib/sms/gateway-state")]);
  if (liveConfig().sms.deviceRef !== dev.device_ref) return fail("invalid", "This isn't the phone this server sends from (NRR_SMS_DEVICE_ID).");
  const r = await runPresendCheck({ db: serviceDb() });
  revalidatePath("/sms-health");
  revalidatePath("/settings/integrations");
  if (!r.state) return fail("unavailable", r.reason ?? "The check couldn't be run.");
  return { ok: true, data: { ready: r.ok, summary: gatewaySummary(r.state) } };
}

/* ------------------------------------------------------------- schedules */

export async function scheduleSmsCampaignAction(id: unknown, runAt: unknown): Promise<Result<{ scheduleId: string }>> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  if (typeof id !== "string" || !isUuid(id)) return fail("invalid", "Invalid SMS campaign.");
  const at = typeof runAt === "string" ? Date.parse(runAt) : NaN;
  if (!Number.isFinite(at)) return fail("invalid", "Choose a date and time.");
  const { data, error } = await (await db()).rpc("nrr_sms_schedule_campaign", { p_sms_campaign_id: id, p_run_at: new Date(at).toISOString() });
  if (error) return dbFail(error, "Couldn't schedule the campaign.");
  refresh(id);
  return { ok: true, data: { scheduleId: data as string } };
}

export async function setSmsScheduleStatusAction(scheduleId: unknown, action: unknown, campaignId: unknown): Promise<Result> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  if (typeof scheduleId !== "string" || !isUuid(scheduleId)) return fail("invalid", "Invalid schedule.");
  const a = z.enum(["cancel", "pause", "resume"]).safeParse(action);
  if (!a.success) return fail("invalid", "Invalid action.");
  const { error } = await (await db()).rpc("nrr_sms_set_schedule_status", { p_schedule_id: scheduleId, p_action: a.data });
  if (error) return dbFail(error, "Couldn't change the schedule.");
  refresh(typeof campaignId === "string" && isUuid(campaignId) ? campaignId : undefined);
  return { ok: true, data: undefined };
}

/** Owner/admin: run a due scheduled job now (one batch, all checks re-run). There is no automatic executor. */
export async function runDueScheduleAction(scheduleId: unknown, campaignId: unknown): Promise<Result<ScheduleRun>> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  if (!auth.isAdmin) return fail("forbidden", "Only an owner or admin can run a scheduled job.");
  if (typeof scheduleId !== "string" || !isUuid(scheduleId)) return fail("invalid", "Invalid schedule.");
  const r = await runDueSchedule(await db(), scheduleId);
  refresh(typeof campaignId === "string" && isUuid(campaignId) ? campaignId : undefined);
  return { ok: true, data: r };
}

/* ------------------------------------------------------------- reconciliation */

/** Owner/admin: after checking the phone, record which uncertain recipients were really sent. */
export async function resolveUncertainBatchAction(batchId: unknown, resolution: unknown, note: unknown, campaignId: unknown): Promise<Result<{ remaining: number }>> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  if (!auth.isAdmin) return fail("forbidden", "Only an owner or admin can reconcile a batch.");
  if (typeof batchId !== "string" || !isUuid(batchId)) return fail("invalid", "Invalid batch.");
  const p = z.array(z.object({ messageId: z.string().refine(isUuid), status: z.enum(["sent_confirmed", "not_sent"]) })).min(1).max(100).safeParse(resolution);
  if (!p.success) return fail("invalid", "Mark each recipient as sent or not sent.");
  const n = z.string().trim().min(10).max(300).safeParse(note);
  if (!n.success) return fail("invalid", "Explain how you checked (at least 10 characters).");
  const { data, error } = await (await db()).rpc("nrr_sms_resolve_uncertain", {
    p_batch_id: batchId, p_resolution: p.data.map((x) => ({ message_id: x.messageId, status: x.status })), p_note: n.data,
  });
  if (error) return dbFail(error, "Couldn't reconcile the batch.");
  refresh(typeof campaignId === "string" && isUuid(campaignId) ? campaignId : undefined);
  return { ok: true, data: { remaining: (data as { remaining_uncertain: number }).remaining_uncertain } };
}
