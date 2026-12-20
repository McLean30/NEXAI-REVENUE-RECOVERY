"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { canEditClients, getStaffAccess } from "@/lib/auth/staff";
import { IS_LIVE_MODE } from "@/lib/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/data/supabase-clients";
import { isIsoDate } from "@/lib/revenue/dates";

/*
 * Revenue Intelligence actions. Each one re-checks the session and role and
 * runs as the signed-in user; the database functions re-check client access,
 * transitions, locking, duplicates and financial permissions independently.
 *
 * Nothing here sends a message, creates an invoice, moves money or contacts a
 * customer. Recovery campaigns are created as Campaign Studio drafts that
 * still need the normal approval; holds and interest are never bookings.
 */

type Fail = { ok: false; code: string; message: string };
type Result<T = undefined> = { ok: true; data: T } | Fail;
const fail = (code: string, message: string): Fail => ({ ok: false, code, message });
const ok = <T,>(data: T): { ok: true; data: T } => ({ ok: true, data });
const uuid = z.string().refine(isUuid, "Invalid id");
const isoDate = z.string().refine(isIsoDate, "Invalid date");
const pence = z.number().int().safe();

async function authorise(level: "edit" | "admin" | "owner"): Promise<{ ok: true; role: string } | Fail> {
  if (!IS_LIVE_MODE) return fail("error", "Supabase is not configured.");
  const access = await getStaffAccess();
  if (access.status === "unauthenticated") return fail("unauthenticated", "Your session has expired. Please sign in again.");
  if (access.status === "not_staff") return fail("forbidden", "Your account doesn't have access to Revenue Recovery.");
  const role = access.staff.role;
  if (!canEditClients(role)) return fail("forbidden", "Your role is read-only.");
  if (level === "admin" && role !== "owner" && role !== "admin") return fail("forbidden", "Only an owner or admin can do that.");
  if (level === "owner" && role !== "owner") return fail("forbidden", "Only the owner can do that.");
  return { ok: true, role };
}

function dbFail(error: { code?: string; message?: string } | null, fallback: string): Fail {
  const msg = error?.message ?? "";
  if (error?.code === "42501") return fail("forbidden", msg && !msg.includes("row-level security") ? msg : "You don't have permission to do that.");
  if ((error?.code === "P0001" || error?.code === "P0002" || error?.code === "22023") && msg) return fail("invalid", msg);
  if (error?.code === "23505") return fail("invalid", "That has already been recorded.");
  if (error?.code === "23503") return fail("invalid", "That record belongs to a different client or no longer exists.");
  if (error?.code === "23514") return fail("invalid", "Some details are outside the allowed range.");
  if (error?.code === "42P01" || error?.code === "PGRST205" || error?.code === "PGRST202") return fail("not_ready", "Revenue Intelligence isn't set up in this database yet.");
  return fail("error", fallback);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function db(): Promise<any> {
  return createSupabaseServerClient();
}

const refresh = (...paths: string[]) => {
  revalidatePath("/revenue-intelligence");
  for (const p of paths) revalidatePath(p);
};

// ============================================================== quotations
const importRow = z.object({ row_number: z.number().int().min(1) }).catchall(z.union([z.string().max(4000), z.number(), z.null()]));

export async function importQuotationsAction(input: unknown): Promise<Result<{ importId: string; created: number; updated: number; skipped: number; invalid: number; unmatched: number; ambiguous: number; results: { row: number; outcome: string; reference?: string }[] }>> {
  const auth = await authorise("edit");
  if (!auth.ok) return auth;
  const p = z.object({
    clientId: uuid, fileName: z.string().trim().min(1).max(255), sha256: z.string().regex(/^[0-9a-f]{64}$/),
    rows: z.array(importRow).min(1).max(5000), updateExisting: z.boolean(),
  }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "The file couldn't be prepared for import. Check the mapping and try again.");
  const supabase = await db();
  const { data, error } = await supabase.rpc("nrr_import_quotations", {
    p_client_id: p.data.clientId, p_file_name: p.data.fileName, p_file_sha256: p.data.sha256, p_rows: p.data.rows, p_update_existing: p.data.updateExisting,
  });
  if (error) return dbFail(error, "The import didn't complete. Nothing was saved.");
  refresh("/revenue-intelligence/quotations");
  return ok({
    importId: data.import_id, created: data.created, updated: data.updated, skipped: data.skipped, invalid: data.invalid, unmatched: data.unmatched,
    ambiguous: data.ambiguous, results: data.results ?? [],
  });
}

export async function createQuotationAction(input: unknown): Promise<Result<{ id: string }>> {
  const auth = await authorise("edit");
  if (!auth.ok) return auth;
  const p = z.object({
    clientId: uuid, reference: z.string().trim().min(1).max(100), contactId: uuid.nullable(), amountPence: pence.min(0).nullable(),
    issuedOn: isoDate.nullable(), expiresOn: isoDate.nullable(), serviceCategory: z.string().trim().max(120).nullable(), description: z.string().trim().max(500).nullable(),
    vatTreatment: z.enum(["inc_vat", "ex_vat", "no_vat", "unknown"]),
  }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Give the quotation a reference and check the amounts and dates.");
  const d = p.data;
  const supabase = await db();
  const { data, error } = await supabase.from("nrr_quotations").insert({
    client_id: d.clientId, reference: d.reference, contact_id: d.contactId, amount_pence: d.amountPence, issued_on: d.issuedOn, expires_on: d.expiresOn,
    service_category: d.serviceCategory || null, description: d.description || null, vat_treatment: d.vatTreatment, source: "manual", match_status: d.contactId ? "matched" : "manual",
  }).select("id").single();
  if (error) return dbFail(error, "The quotation wasn't saved.");
  await supabase.rpc("nrr_rescore_quotations", { p_client_id: d.clientId, p_ids: [data.id] });
  refresh("/revenue-intelligence/quotations");
  return ok({ id: data.id });
}

export async function moveQuotationsAction(input: unknown): Promise<Result<{ moved: number; refused: { id: string; reason: string }[] }>> {
  const auth = await authorise("edit");
  if (!auth.ok) return auth;
  const p = z.object({ ids: z.array(uuid).min(1).max(500), to: z.string().regex(/^[a-z_]{3,40}$/), note: z.string().trim().max(1000).nullable() }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Choose up to 500 quotations and a stage.");
  const supabase = await db();
  const { data, error } = await supabase.rpc("nrr_quotation_move", { p_ids: p.data.ids, p_to: p.data.to, p_note: p.data.note || null });
  if (error) return dbFail(error, "The quotations weren't moved.");
  refresh("/revenue-intelligence/quotations", ...p.data.ids.map((id) => `/revenue-intelligence/quotations/${id}`));
  return ok({ moved: data.moved, refused: data.refused ?? [] });
}

export async function rescoreQuotationsAction(input: unknown): Promise<Result<{ scored: number }>> {
  const auth = await authorise("edit");
  if (!auth.ok) return auth;
  const p = z.object({ clientId: uuid, ids: z.array(uuid).max(5000).nullable() }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Choose a client.");
  const supabase = await db();
  const { data, error } = await supabase.rpc("nrr_rescore_quotations", { p_client_id: p.data.clientId, p_ids: p.data.ids });
  if (error) return dbFail(error, "Scores weren't recalculated.");
  refresh("/revenue-intelligence/quotations");
  return ok({ scored: typeof data === "number" ? data : (data?.scored ?? 0) });
}

export async function priceReviewAction(input: unknown): Promise<Result> {
  const auth = await authorise("edit");
  if (!auth.ok) return auth;
  const p = z.object({ id: uuid, revisedAmountPence: pence.min(0).nullable(), note: z.string().trim().min(1).max(500) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Record what was checked.");
  const supabase = await db();
  const { error } = await supabase.rpc("nrr_quotation_price_review", { p_id: p.data.id, p_revised_amount_pence: p.data.revisedAmountPence, p_note: p.data.note });
  if (error) return dbFail(error, "The price review wasn't saved.");
  refresh("/revenue-intelligence/quotations", `/revenue-intelligence/quotations/${p.data.id}`);
  return ok(undefined);
}

export async function setQuotationCustomerAction(input: unknown): Promise<Result> {
  const auth = await authorise("edit");
  if (!auth.ok) return auth;
  const p = z.object({ id: uuid, contactId: uuid }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Choose a customer.");
  const supabase = await db();
  const { error } = await supabase.rpc("nrr_quotation_set_customer", { p_id: p.data.id, p_contact_id: p.data.contactId });
  if (error) return dbFail(error, "The customer wasn't linked.");
  refresh(`/revenue-intelligence/quotations/${p.data.id}`, "/revenue-intelligence/quotations");
  return ok(undefined);
}

export async function addQuotationNoteAction(input: unknown): Promise<Result> {
  const auth = await authorise("edit");
  if (!auth.ok) return auth;
  const p = z.object({ id: uuid, clientId: uuid, note: z.string().trim().min(1).max(1000) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Write a note.");
  const access = await getStaffAccess();
  const supabase = await db();
  const { error } = await supabase.from("nrr_quotation_events").insert({
    quotation_id: p.data.id, client_id: p.data.clientId, kind: "note", note: p.data.note, actor_id: access.status === "staff" ? access.staff.userId : null,
  });
  if (error) return dbFail(error, "The note wasn't saved.");
  refresh(`/revenue-intelligence/quotations/${p.data.id}`);
  return ok(undefined);
}

export async function createRecoveryCampaignAction(input: unknown): Promise<Result<{ created: boolean; included: number; excluded: { id: string; reason: string }[]; emailCampaignId: string | null; smsCampaignId: string | null }>> {
  const auth = await authorise("edit");
  if (!auth.ok) return auth;
  const p = z.object({
    clientId: uuid, ids: z.array(uuid).min(1).max(2000), channel: z.enum(["email", "sms", "both"]), name: z.string().trim().min(1).max(200),
    subject: z.string().trim().max(200).nullable(), emailBody: z.string().trim().max(20000).nullable(), smsBody: z.string().trim().max(1000).nullable(),
  }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Give the campaign a name and write the message for each channel.");
  const d = p.data;
  if ((d.channel === "email" || d.channel === "both") && (!d.subject || !d.emailBody)) return fail("invalid", "Write the email subject and message.");
  if ((d.channel === "sms" || d.channel === "both") && !d.smsBody) return fail("invalid", "Write the text message.");
  // No automatic discounts: a draft that offers money off must be written deliberately by a person and approved in Campaign Studio.
  const supabase = await db();
  const { data, error } = await supabase.rpc("nrr_create_quotation_recovery_campaign", {
    p_client_id: d.clientId, p_ids: d.ids, p_channel: d.channel, p_name: d.name, p_email_subject: d.subject, p_email_body: d.emailBody, p_sms_body: d.smsBody,
  });
  if (error) return dbFail(error, "The recovery campaign wasn't created.");
  refresh("/revenue-intelligence/quotations", "/campaign-studio");
  return ok({
    created: !!data.created, included: data.included ?? 0, excluded: data.excluded ?? [], emailCampaignId: data.email_campaign_id ?? null, smsCampaignId: data.sms_campaign_id ?? null,
  });
}

// ============================================================== Fill My Diary
const slotInput = z.object({
  service_category: z.string().trim().min(1).max(120), slot_date: isoDate, start_time: z.string().regex(/^\d{2}:\d{2}$/), end_time: z.string().regex(/^\d{2}:\d{2}$/),
  duration_minutes: z.number().int().min(5).max(1440), slots_total: z.number().int().min(1).max(100), engineer: z.string().trim().max(120).optional(),
  qualifications: z.array(z.string().trim().min(1).max(60)).max(20).optional(), service_area: z.array(z.string().trim().min(1).max(8)).max(100).optional(),
  postcode: z.string().trim().max(10).optional(), min_notice_hours: z.number().int().min(0).max(720), hold_minutes: z.number().int().min(5).max(10080),
  estimated_value_pence: pence.min(0).nullable().optional(), notes: z.string().trim().max(2000).optional(),
}).strict();

export async function createSlotsAction(input: unknown): Promise<Result<{ ids: string[] }>> {
  const auth = await authorise("edit");
  if (!auth.ok) return auth;
  const p = z.object({ clientId: uuid, slot: slotInput, repeat: z.enum(["none", "daily", "weekly", "fortnightly"]), occurrences: z.number().int().min(1).max(26) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Check the date, times and number of appointments.");
  if (p.data.slot.end_time <= p.data.slot.start_time) return fail("invalid", "The end time must be after the start time.");
  const supabase = await db();
  const { data, error } = await supabase.rpc("nrr_capacity_create", { p_client_id: p.data.clientId, p_slot: p.data.slot, p_repeat: p.data.repeat, p_occurrences: p.data.occurrences });
  if (error) return dbFail(error, "The availability wasn't saved.");
  refresh("/revenue-intelligence/diary");
  return ok({ ids: data ?? [] });
}

export async function cancelSlotAction(input: unknown): Promise<Result> {
  const auth = await authorise("edit");
  if (!auth.ok) return auth;
  const p = z.object({ slotId: uuid, reason: z.string().trim().min(1).max(300) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Give a reason.");
  const supabase = await db();
  const { error } = await supabase.rpc("nrr_capacity_cancel", { p_slot_id: p.data.slotId, p_reason: p.data.reason });
  if (error) return dbFail(error, "The availability wasn't cancelled.");
  refresh("/revenue-intelligence/diary", `/revenue-intelligence/diary/${p.data.slotId}`);
  return ok(undefined);
}

export async function claimSlotAction(input: unknown): Promise<Result<{ claimId: string; status: string; remaining: number }>> {
  const auth = await authorise("edit");
  if (!auth.ok) return auth;
  const p = z.object({ slotId: uuid, contactId: uuid, kind: z.enum(["hold", "booking"]), note: z.string().trim().max(500).nullable() }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Choose a customer.");
  const supabase = await db();
  const { data, error } = await supabase.rpc("nrr_capacity_claim", { p_slot_id: p.data.slotId, p_contact_id: p.data.contactId, p_kind: p.data.kind, p_note: p.data.note });
  if (error) return dbFail(error, "The appointment wasn't saved.");
  refresh("/revenue-intelligence/diary", `/revenue-intelligence/diary/${p.data.slotId}`);
  return ok({ claimId: data.claim_id, status: data.status, remaining: data.remaining });
}

export async function updateClaimAction(input: unknown): Promise<Result> {
  const auth = await authorise("edit");
  if (!auth.ok) return auth;
  const p = z.object({ claimId: uuid, slotId: uuid, status: z.enum(["released", "cancelled", "completed", "no_show"]), note: z.string().trim().max(500).nullable() }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Choose what happened.");
  const supabase = await db();
  const { error } = await supabase.rpc("nrr_capacity_update_claim", { p_claim_id: p.data.claimId, p_status: p.data.status, p_note: p.data.note });
  if (error) return dbFail(error, "The appointment wasn't updated.");
  refresh("/revenue-intelligence/diary", `/revenue-intelligence/diary/${p.data.slotId}`);
  return ok(undefined);
}

export async function reopenSlotAction(input: unknown): Promise<Result> {
  const auth = await authorise("edit");
  if (!auth.ok) return auth;
  const p = z.object({ slotId: uuid, note: z.string().trim().min(1).max(300) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Give a reason.");
  const supabase = await db();
  const { error } = await supabase.rpc("nrr_capacity_reopen", { p_slot_id: p.data.slotId, p_note: p.data.note });
  if (error) return dbFail(error, "The availability wasn't re-opened.");
  refresh("/revenue-intelligence/diary", `/revenue-intelligence/diary/${p.data.slotId}`);
  return ok(undefined);
}

export async function waitlistAddAction(input: unknown): Promise<Result> {
  const auth = await authorise("edit");
  if (!auth.ok) return auth;
  const p = z.object({ slotId: uuid, contactId: uuid }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Choose a customer.");
  const supabase = await db();
  const { error } = await supabase.rpc("nrr_capacity_waitlist_add", { p_slot_id: p.data.slotId, p_contact_id: p.data.contactId });
  if (error) return dbFail(error, "The customer wasn't added to the waiting list.");
  refresh(`/revenue-intelligence/diary/${p.data.slotId}`);
  return ok(undefined);
}

export async function queueReleaseAction(input: unknown): Promise<Result<{ queued: number; skipped: number; cap?: number }>> {
  const auth = await authorise("edit");
  if (!auth.ok) return auth;
  const p = z.object({ slotId: uuid, contactIds: z.array(uuid).min(1).max(200), multiplier: z.number().int().min(1).max(10) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Choose up to 200 customers.");
  const supabase = await db();
  const { data, error } = await supabase.rpc("nrr_capacity_queue_release", { p_slot_id: p.data.slotId, p_contact_ids: p.data.contactIds, p_multiplier: p.data.multiplier });
  if (error) return dbFail(error, "The group wasn't queued.");
  refresh(`/revenue-intelligence/diary/${p.data.slotId}`);
  return ok({ queued: data.queued, skipped: data.skipped, cap: data.cap });
}

export async function markReleasedAction(input: unknown): Promise<Result> {
  const auth = await authorise("edit");
  if (!auth.ok) return auth;
  const p = z.object({ releaseId: uuid, slotId: uuid }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Choose a group.");
  const supabase = await db();
  const { error } = await supabase.rpc("nrr_capacity_mark_released", { p_release_id: p.data.releaseId });
  if (error) return dbFail(error, "The group wasn't marked as released.");
  refresh(`/revenue-intelligence/diary/${p.data.slotId}`);
  return ok(undefined);
}

// ============================================================== jobs, payments, outcomes
export async function createJobAction(input: unknown): Promise<Result<{ id: string }>> {
  const auth = await authorise("edit");
  if (!auth.ok) return auth;
  const p = z.object({
    clientId: uuid, contactId: uuid.nullable(), description: z.string().trim().min(1).max(500), serviceCategory: z.string().trim().max(120).nullable(),
    attributionSource: z.enum(["quotation_recovery", "fill_my_diary", "reply", "reactivation", "manual"]), channel: z.enum(["email", "sms", "both", "phone", "other", "unknown"]),
    leadReceivedOn: isoDate, estimatedValuePence: pence.min(0).nullable(), externalRef: z.string().trim().max(100).nullable(),
    quotationId: uuid.nullable(), replyId: uuid.nullable(), campaignId: uuid.nullable(), capacityClaimId: uuid.nullable(),
  }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Describe the job and check the dates and amounts.");
  const d = p.data;
  const supabase = await db();
  const { data, error } = await supabase.from("nrr_jobs").insert({
    client_id: d.clientId, contact_id: d.contactId, description: d.description, service_category: d.serviceCategory || null, attribution_source: d.attributionSource,
    channel: d.channel, lead_received_on: d.leadReceivedOn, estimated_value_pence: d.estimatedValuePence, external_ref: d.externalRef || null,
    quotation_id: d.quotationId, reply_id: d.replyId, campaign_id: d.campaignId, capacity_claim_id: d.capacityClaimId,
  }).select("id").single();
  if (error) return dbFail(error, "The job wasn't saved.");
  refresh("/revenue-intelligence/jobs");
  return ok({ id: data.id });
}

export async function moveJobAction(input: unknown): Promise<Result> {
  const auth = await authorise("edit");
  if (!auth.ok) return auth;
  const p = z.object({ jobId: uuid, to: z.string().regex(/^[a-z_]{3,40}$/), note: z.string().trim().max(1000).nullable() }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Choose a stage.");
  const supabase = await db();
  const { error } = await supabase.rpc("nrr_job_move", { p_job_id: p.data.jobId, p_to: p.data.to, p_note: p.data.note });
  if (error) return dbFail(error, "The job wasn't moved.");
  refresh("/revenue-intelligence/jobs", `/revenue-intelligence/jobs/${p.data.jobId}`);
  return ok(undefined);
}

export async function attributionAction(input: unknown): Promise<Result> {
  const auth = await authorise("admin");
  if (!auth.ok) return auth;
  const p = z.object({ jobId: uuid, status: z.enum(["attributed", "not_attributed", "disputed", "unreviewed"]), note: z.string().trim().min(1).max(1000) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Record the evidence for this decision.");
  const supabase = await db();
  const { error } = await supabase.rpc("nrr_job_attribution", { p_job_id: p.data.jobId, p_status: p.data.status, p_note: p.data.note });
  if (error) return dbFail(error, "The attribution wasn't saved.");
  refresh("/revenue-intelligence/jobs", `/revenue-intelligence/jobs/${p.data.jobId}`);
  return ok(undefined);
}

export async function recordPaymentAction(input: unknown): Promise<Result<{ paymentId: string; duplicate: boolean }>> {
  const auth = await authorise("edit");
  if (!auth.ok) return auth;
  const p = z.object({
    jobId: uuid, kind: z.enum(["deposit", "part", "final", "refund", "credit_note", "correction"]), amountPence: pence.refine((v) => v !== 0, "Amount can't be zero"),
    receivedOn: isoDate, vatTreatment: z.enum(["inc_vat", "ex_vat", "no_vat", "unknown"]), refundOf: uuid.nullable(), corrects: uuid.nullable(),
    externalRef: z.string().trim().max(120).nullable(), evidence: z.string().trim().max(2000).nullable(), notes: z.string().trim().max(2000).nullable(),
    idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{8,100}$/),
  }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Check the payment type, amount and date.");
  const d = p.data;
  const signed = d.kind === "refund" || d.kind === "credit_note" ? -Math.abs(d.amountPence) : d.kind === "correction" ? d.amountPence : Math.abs(d.amountPence);
  const supabase = await db();
  const { data, error } = await supabase.rpc("nrr_record_payment", {
    p_payment: {
      job_id: d.jobId, kind: d.kind, amount_pence: signed, received_on: d.receivedOn, vat_treatment: d.vatTreatment, refund_of: d.refundOf, corrects: d.corrects,
      external_ref: d.externalRef, evidence: d.evidence, notes: d.notes, idempotency_key: d.idempotencyKey,
    },
  });
  if (error) return dbFail(error, "The payment wasn't recorded.");
  refresh("/revenue-intelligence/jobs", `/revenue-intelligence/jobs/${d.jobId}`);
  return ok({ paymentId: data.payment_id, duplicate: !!data.duplicate });
}

export async function verifyPaymentAction(input: unknown): Promise<Result> {
  const auth = await authorise("admin");
  if (!auth.ok) return auth;
  const p = z.object({ paymentId: uuid, jobId: uuid, status: z.enum(["verified", "rejected", "unverified"]) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Choose a status.");
  const supabase = await db();
  const { data, error } = await supabase.from("nrr_payments").update({ verification_status: p.data.status }).eq("id", p.data.paymentId).select("id");
  if (error) return dbFail(error, "The payment wasn't updated.");
  if (!data?.length) return fail("forbidden", "Only an owner or admin can verify payments.");
  refresh(`/revenue-intelligence/jobs/${p.data.jobId}`, "/revenue-intelligence/commission");
  return ok(undefined);
}

export async function disputePaymentAction(input: unknown): Promise<Result> {
  const auth = await authorise("admin");
  if (!auth.ok) return auth;
  const p = z.object({ paymentId: uuid, jobId: uuid, disputed: z.boolean(), note: z.string().trim().max(1000).nullable() }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Explain the dispute.");
  if (p.data.disputed && !p.data.note) return fail("invalid", "Explain the dispute.");
  const supabase = await db();
  const { data, error } = await supabase.from("nrr_payments").update({ disputed: p.data.disputed, dispute_note: p.data.note }).eq("id", p.data.paymentId).select("id");
  if (error) return dbFail(error, "The payment wasn't updated.");
  if (!data?.length) return fail("forbidden", "Only an owner or admin can change disputes.");
  refresh(`/revenue-intelligence/jobs/${p.data.jobId}`);
  return ok(undefined);
}

export async function outcomeUpdateAction(input: unknown): Promise<Result> {
  const auth = await authorise("edit");
  if (!auth.ok) return auth;
  const p = z.object({
    id: uuid, status: z.enum(["awaiting_client_update", "customer_contacted", "appointment_arranged", "quote_provided", "job_accepted", "job_completed", "payment_received", "customer_declined", "unable_to_contact", "job_lost"]),
    note: z.string().trim().max(2000).nullable(), clientConfirmed: z.boolean(), paymentEvidence: z.string().trim().max(1000).nullable(), jobId: uuid.nullable(),
  }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Choose the outcome.");
  const supabase = await db();
  const { error } = await supabase.rpc("nrr_outcome_update", {
    p_id: p.data.id, p_status: p.data.status, p_note: p.data.note, p_client_confirmed: p.data.clientConfirmed, p_payment_evidence: p.data.paymentEvidence, p_job_id: p.data.jobId,
  });
  if (error) return dbFail(error, "The outcome wasn't saved.");
  refresh("/revenue-intelligence/jobs");
  return ok(undefined);
}

// ============================================================== commission (owner/admin)
export async function createAgreementAction(input: unknown): Promise<Result<{ id: string }>> {
  const auth = await authorise("admin");
  if (!auth.ok) return auth;
  const p = z.object({
    clientId: uuid, effectiveFrom: isoDate, effectiveTo: isoDate.nullable(), commissionBps: z.number().int().min(0).max(5000), monthlyChargePence: pence.min(0),
    setupChargePence: pence.min(0), commissionBasis: z.enum(["amount_received", "net_of_vat"]), vatRateBps: z.number().int().min(0).max(5000),
    excludedServices: z.array(z.string().trim().min(1).max(120)).max(50), minQualifyingPaymentPence: pence.min(0), attributionWindowDays: z.number().int().min(1).max(1825),
    refundPolicy: z.enum(["proportional", "none"]), paymentTermsDays: z.number().int().min(0).max(180), reference: z.string().trim().max(100).nullable(), notes: z.string().trim().max(2000).nullable(),
  }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Check the agreement terms.");
  const d = p.data;
  const supabase = await db();
  const { data, error } = await supabase.from("nrr_commission_agreements").insert({
    client_id: d.clientId, version: 1, effective_from: d.effectiveFrom, effective_to: d.effectiveTo, commission_bps: d.commissionBps, monthly_charge_pence: d.monthlyChargePence,
    setup_charge_pence: d.setupChargePence, commission_basis: d.commissionBasis, vat_rate_bps: d.vatRateBps, excluded_services: d.excludedServices,
    min_qualifying_payment_pence: d.minQualifyingPaymentPence, attribution_window_days: d.attributionWindowDays, refund_policy: d.refundPolicy,
    payment_terms_days: d.paymentTermsDays, reference: d.reference, notes: d.notes,
  }).select("id").single();
  if (error) return dbFail(error, "The agreement wasn't saved.");
  refresh("/revenue-intelligence/commission");
  return ok({ id: data.id });
}

export async function endAgreementAction(input: unknown): Promise<Result> {
  const auth = await authorise("admin");
  if (!auth.ok) return auth;
  const p = z.object({ id: uuid, effectiveTo: isoDate }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Choose an end date.");
  const supabase = await db();
  const { data, error } = await supabase.from("nrr_commission_agreements").update({ effective_to: p.data.effectiveTo }).eq("id", p.data.id).select("id");
  if (error) return dbFail(error, "The agreement wasn't changed.");
  if (!data?.length) return fail("forbidden", "Only an owner or admin can change agreements.");
  refresh("/revenue-intelligence/commission");
  return ok(undefined);
}

export async function syncCommissionAction(input: unknown): Promise<Result<{ added: number }>> {
  const auth = await authorise("admin");
  if (!auth.ok) return auth;
  const p = z.object({ clientId: uuid, month: isoDate.nullable() }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Choose a client.");
  const supabase = await db();
  const { data, error } = await supabase.rpc("nrr_commission_sync", { p_client_id: p.data.clientId });
  if (error) return dbFail(error, "Commission wasn't calculated.");
  let added = data?.entries_added ?? 0;
  if (p.data.month) {
    const r = await supabase.rpc("nrr_accrue_running_charges", { p_client_id: p.data.clientId, p_month: p.data.month });
    if (r.error) return dbFail(r.error, "Running charges weren't added.");
    added += r.data?.added ?? 0;
  }
  refresh("/revenue-intelligence/commission");
  return ok({ added });
}

export async function recordSettlementAction(input: unknown): Promise<Result<{ id: number }>> {
  const auth = await authorise("admin");
  if (!auth.ok) return auth;
  const p = z.object({
    clientId: uuid, kind: z.enum(["received", "credit", "write_off", "invoiced", "correction"]), amountPence: pence.refine((v) => v !== 0), on: isoDate,
    reference: z.string().trim().max(120).nullable(), note: z.string().trim().max(1000).nullable(),
  }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Check the amount and date.");
  const d = p.data;
  if (d.kind !== "correction" && d.kind !== "invoiced" && d.amountPence < 0) return fail("invalid", "Enter a positive amount.");
  const supabase = await db();
  const { data, error } = await supabase.rpc("nrr_commission_record", { p_client_id: d.clientId, p_kind: d.kind, p_amount_pence: d.amountPence, p_on: d.on, p_reference: d.reference, p_note: d.note });
  if (error) return dbFail(error, "The entry wasn't recorded.");
  refresh("/revenue-intelligence/commission");
  return ok({ id: data });
}

export async function addOperatingCostAction(input: unknown): Promise<Result> {
  const auth = await authorise("owner");
  if (!auth.ok) return auth;
  const p = z.object({
    category: z.enum(["make", "brevo", "sms", "ai", "hosting", "other"]), description: z.string().trim().min(1).max(200), amountPence: pence.min(0),
    incurredOn: isoDate, estimated: z.boolean(), clientId: uuid.nullable(),
  }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Describe the cost and check the amount and date.");
  const d = p.data;
  const access = await getStaffAccess();
  const supabase = await db();
  const { error } = await supabase.from("nrr_operating_costs").insert({
    category: d.category, description: d.description, amount_pence: d.amountPence, incurred_on: d.incurredOn, estimated: d.estimated, client_id: d.clientId,
    created_by: access.status === "staff" ? access.staff.userId : null,
  });
  if (error) return dbFail(error, "The cost wasn't recorded.");
  refresh("/revenue-intelligence/commission");
  return ok(undefined);
}

// ============================================================== reports
const REPORT_KINDS = ["monthly", "weekly", "quarterly", "annual", "custom", "campaign", "quotation", "appointment", "revenue", "commission_statement", "reconciliation", "internal"] as const;

export async function generateReportAction(input: unknown): Promise<Result<{ id: string }>> {
  const auth = await authorise("edit");
  if (!auth.ok) return auth;
  const p = z.object({ clientId: uuid.nullable(), kind: z.enum(REPORT_KINDS), from: isoDate, to: isoDate }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Choose a report type and period.");
  if (p.data.to < p.data.from) return fail("invalid", "The period ends before it starts.");
  if (p.data.kind !== "internal" && !p.data.clientId) return fail("invalid", "Choose a client.");
  const supabase = await db();
  const { data, error } = await supabase.rpc("nrr_generate_report", { p_client_id: p.data.kind === "internal" ? null : p.data.clientId, p_kind: p.data.kind, p_from: p.data.from, p_to: p.data.to });
  if (error) return dbFail(error, "The report wasn't generated.");
  refresh("/revenue-intelligence/reports");
  return ok({ id: data });
}

export async function approveReportAction(input: unknown): Promise<Result> {
  const auth = await authorise("admin");
  if (!auth.ok) return auth;
  const p = z.object({ id: uuid, note: z.string().trim().max(500).nullable() }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Choose a report.");
  const supabase = await db();
  const { error } = await supabase.rpc("nrr_report_approve", { p_report_id: p.data.id, p_note: p.data.note });
  if (error) return dbFail(error, "The report wasn't approved.");
  refresh("/revenue-intelligence/reports", `/revenue-intelligence/reports/${p.data.id}`);
  return ok(undefined);
}

export async function recordDistributionAction(input: unknown): Promise<Result> {
  const auth = await authorise("admin");
  if (!auth.ok) return auth;
  const p = z.object({ id: uuid, note: z.string().trim().min(1).max(500) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Say how the report was shared.");
  const supabase = await db();
  const { error } = await supabase.rpc("nrr_report_record_distribution", { p_report_id: p.data.id, p_note: p.data.note });
  if (error) return dbFail(error, "The distribution wasn't recorded.");
  refresh("/revenue-intelligence/reports", `/revenue-intelligence/reports/${p.data.id}`);
  return ok(undefined);
}

export async function saveReportSettingsAction(input: unknown): Promise<Result> {
  const auth = await authorise("admin");
  if (!auth.ok) return auth;
  const p = z.object({ clientId: uuid, monthlyEnabled: z.boolean(), generateDay: z.number().int().min(1).max(28) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Choose a day between 1 and 28.");
  const supabase = await db();
  const { error } = await supabase.from("nrr_report_settings").upsert({ client_id: p.data.clientId, monthly_enabled: p.data.monthlyEnabled, generate_day: p.data.generateDay, updated_at: new Date().toISOString() });
  if (error) return dbFail(error, "The settings weren't saved.");
  refresh("/revenue-intelligence/reports");
  return ok(undefined);
}

export async function prepareMonthlyReportsAction(input: unknown): Promise<Result<{ generated: number; skipped: number }>> {
  const auth = await authorise("admin");
  if (!auth.ok) return auth;
  const p = z.object({ month: isoDate }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Choose a month.");
  const supabase = await db();
  const { data, error } = await supabase.rpc("nrr_prepare_monthly_reports", { p_month: p.data.month });
  if (error) return dbFail(error, "Monthly reports weren't prepared.");
  refresh("/revenue-intelligence/reports");
  return ok({ generated: data.generated, skipped: data.skipped_existing });
}

export async function searchCustomersAction(input: unknown): Promise<Result<{ id: string; name: string; email: string | null; postcode: string | null }[]>> {
  const auth = await authorise("edit");
  if (!auth.ok) return auth;
  const p = z.object({ clientId: uuid, term: z.string().max(60) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Search for a customer.");
  const { searchCustomers } = await import("@/lib/data/revenue-intelligence");
  return ok(await searchCustomers(p.data.clientId, p.data.term));
}
