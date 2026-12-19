"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { canEditClients, getStaffAccess } from "@/lib/auth/staff";
import { IS_LIVE_MODE } from "@/lib/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/data/supabase-clients";
import { normalisePhone } from "@/lib/contacts/normalise";
import { checkSmsBody, personalise } from "@/lib/sms/compose";
import { inQuietHours, readSmsConfig } from "@/lib/sms/config";
import { freshAvailability, type DeviceHeartbeat } from "@/lib/sms/device-health";
import { buildNrr07Request } from "@/lib/sms/nrr07";
import { providerFor } from "@/lib/sms/provider";
import { approvalFingerprint } from "@/lib/sms/workflow";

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

interface AudienceRow { contact_id: string; phone_e164: string; first_name: string | null; previous_service: string | null; next_service_due: string | null; reason: string }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function loadForApproval(supabase: any, id: string) {
  const { data: c } = await supabase.from("nrr_sms_campaigns").select("*, nrr_clients(business_name)").eq("id", id).maybeSingle();
  if (!c) return null;
  const { data: rows, error } = await supabase.rpc("nrr_sms_audience", { p_sms_campaign_id: id });
  if (error) return null;
  const eligible = ((rows ?? []) as AudienceRow[]).filter((r) => r.reason === "eligible" && (!c.test_mode || (c.test_numbers ?? []).includes(r.phone_e164)));
  const fingerprint = approvalFingerprint({
    body: c.body, segmentId: c.segment_id, recipientIds: eligible.map((r) => r.contact_id), scheduledFor: c.scheduled_for, batchSize: c.batch_size, testMode: c.test_mode,
  });
  return { c, eligible, fingerprint };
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
  if (loaded.eligible.length !== confirmedCount) return fail("invalid", `The audience changed (now ${loaded.eligible.length}). Review it again.`);
  const { data, error } = await supabase.rpc("nrr_sms_approve", { p_sms_campaign_id: id, p_fingerprint: loaded.fingerprint, p_confirmed_count: confirmedCount });
  if (error) return dbFail(error, "Couldn't approve the SMS campaign.");
  refresh(id);
  return { ok: true, data: { count: (data as { count: number }).count } };
}

export interface BatchRunResult {
  outcome: "simulated" | "accepted" | "rejected" | "disabled" | "failed" | "uncertain" | "done";
  simulation: boolean;
  recipients: number;
  repeat: boolean;
}

/**
 * Prepare and submit the next batch. With the current switches this is always
 * a simulation. An "uncertain" outcome pauses the campaign and is never retried.
 */
export async function runSmsBatchAction(id: unknown): Promise<Result<BatchRunResult>> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  if (typeof id !== "string" || !isUuid(id)) return fail("invalid", "Invalid SMS campaign.");
  const config = readSmsConfig();
  const live = config.sendEnabled;
  const supabase = await db();
  const loaded = await loadForApproval(supabase, id);
  if (!loaded) return fail("not_found", "SMS campaign not found.");
  const { c, eligible, fingerprint } = loaded;
  if (!c.approved_fingerprint) return fail("invalid", "Approve the campaign first.");
  if (c.approved_fingerprint !== fingerprint) return fail("invalid", "The message, audience or settings changed since approval. Review and approve again.");
  if (c.scheduled_for && Date.parse(c.scheduled_for) > Date.now()) return fail("invalid", "This campaign is scheduled for later.");
  const now = new Date();
  if (live) {
    if (inQuietHours(now, config.quietStartHour, config.quietEndHour)) return fail("invalid", `No texts are sent between ${config.quietStartHour}:00 and ${config.quietEndHour}:00 (UK time).`);
    if (!config.deviceId) return fail("invalid", "No SMS device is configured.");
    const { data: dev } = await supabase.from("nrr_sms_devices").select("id").eq("device_ref", config.deviceId).maybeSingle();
    const { data: chk } = dev ? await supabase.from("nrr_sms_device_checks").select("*").eq("device_id", dev.id).order("observed_at", { ascending: false }).limit(1) : { data: [] };
    const k = chk?.[0];
    const hb: DeviceHeartbeat | null = k ? { device_id: config.deviceId, observed_at: k.observed_at, online: k.online, battery_percent: k.battery_percent, charging: k.charging, connectivity: k.connectivity, signal_bars: k.signal_bars, sending_available: k.sending_available, pending_messages: k.pending_messages, failed_last_hour: k.failed_last_hour } : null;
    const fresh = freshAvailability(hb, now);
    if (!fresh.ok) return fail("invalid", fresh.reason!);
  }
  const clientName = c.nrr_clients?.business_name ?? "";
  const bodies: Record<string, string> = {};
  for (const r of eligible) {
    bodies[r.contact_id] = personalise(c.body, { first_name: r.first_name, business_name: clientName, previous_service: r.previous_service, next_service_due: r.next_service_due });
  }
  const requestId = randomUUID();
  const { data: prep, error: prepErr } = await supabase.rpc("nrr_sms_prepare_batch", {
    p_sms_campaign_id: id, p_request_id: requestId, p_fingerprint: fingerprint, p_bodies: bodies,
    p_batch_size: config.batchSize, p_daily_limit: config.dailyLimit, p_device_ref: config.deviceId ?? "simulation", p_simulation: !live,
  });
  if (prepErr) return dbFail(prepErr, "Couldn't prepare the batch.");
  const p = prep as { batch_id: string | null; done?: boolean; repeat?: boolean; messages?: { customer_id: string; phone_number: string; message: string }[] };
  if (!p.batch_id) { refresh(id); return { ok: true, data: { outcome: "done", simulation: !live, recipients: 0, repeat: false } }; }
  const built = buildNrr07Request({
    requestId, batchId: p.batch_id, clientId: c.client_id, campaignId: id, deviceId: config.deviceId ?? "simulation", approved: true,
    sendEnabled: live, messages: p.messages ?? [], maxBatch: 100,
  });
  if (!built.ok) {
    await supabase.rpc("nrr_sms_record_submission", { p_batch_id: p.batch_id, p_outcome: "rejected", p_note: `local:${built.reason}`, p_accepted: 0 });
    refresh(id);
    return fail("invalid", "The batch failed a final check and was not submitted.");
  }
  const provider = providerFor(config);
  const res = await provider.submit(built.request);
  // A live answer to a simulation request, or anything unexpected, is recorded as uncertain.
  const outcome = !live && res.outcome === "accepted" ? "uncertain" : res.outcome;
  await supabase.rpc("nrr_sms_record_submission", { p_batch_id: p.batch_id, p_outcome: outcome, p_note: res.note ?? provider.name, p_accepted: res.acceptedCount });
  refresh(id);
  return { ok: true, data: { outcome, simulation: !live, recipients: built.request.recipient_count, repeat: p.repeat === true } };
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
  const p = z.object({ authorised: z.boolean().optional(), paused: z.boolean().optional(), pausedReason: z.string().trim().max(300).optional() }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Invalid change.");
  const patch: Record<string, unknown> = {};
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
  revalidatePath("/replies-leads");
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
  revalidatePath("/replies-leads");
  return { ok: true, data: undefined };
}
