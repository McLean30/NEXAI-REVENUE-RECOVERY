"use server";

import { z } from "zod";
import { canEditClients, getStaffAccess } from "@/lib/auth/staff";
import { IS_LIVE_MODE, LIVE_CONFIGURATION_MISSING } from "@/lib/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/data/supabase-clients";
import { campaignFromRow, PAYMENT_STATUSES, replyFromRow, revenueFromRow, type CampaignRow, type ReplyRow, type RevenueEntry, type RevenueRow } from "@/lib/data/workflow-mappers";
import type { DemoCampaignDraft } from "@/lib/data/demo-campaign-store";
import type { DemoReplyRecord } from "@/lib/data/demo-reply-store";
import { LEAD_STATUS_KEYS } from "@/lib/replies/categories";
import { LEAD_ACTIVITY_KINDS, validateLeadActivity, type LeadContact } from "@/lib/replies/lead-types";
import { loadLeadContacts, withLeadDetails } from "@/lib/data/lead-loaders";
import { MAX_COMMISSION_RATE } from "@/lib/commission";

/*
 * LIVE-mode Server Actions for campaigns, replies/leads and revenue.
 * Each: verified session + active staff, read-only roles refused for writes,
 * input re-validated, and run AS THE USER so Row Level Security and the
 * database triggers have the final say. None of them sends, schedules or
 * approves anything, contacts a customer, or changes marketing eligibility.
 */

export type WorkflowResult<T = undefined> = { ok: true; data: T } | { ok: false; code: string; message: string };
const fail = (code: string, message: string) => ({ ok: false as const, code, message });

async function authorise(): Promise<{ ok: true } | { ok: false; code: string; message: string }> {
  if (!IS_LIVE_MODE || LIVE_CONFIGURATION_MISSING) return fail("error", "The database isn't configured.");
  const access = await getStaffAccess();
  if (access.status === "unauthenticated") return fail("unauthenticated", "Your session has expired. Please sign in again.");
  if (access.status === "not_staff") return fail("forbidden", "Your account doesn't have access to Revenue Recovery.");
  if (!canEditClients(access.staff.role)) return fail("forbidden", "Your role is read-only.");
  return { ok: true };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = async (): Promise<any> => createSupabaseServerClient();

const NEEDS_UPDATE_MESSAGE = "This needs the Phase 4 database update, which hasn't been applied yet. Nothing was changed.";

function dbFail(error: { code?: string; message?: string } | null, fallback: string) {
  // Column or table missing: the Phase 4 migration isn't applied.
  if (error?.code === "PGRST204" || error?.code === "PGRST205" || error?.code === "42P01" || error?.code === "42703") return fail("needs_update", NEEDS_UPDATE_MESSAGE);
  if (error?.code === "23503") return fail("invalid", "That record belongs to a different client or no longer exists.");
  if (error?.code === "42501") return fail("forbidden", "You don't have permission to do that.");
  if (error?.code === "P0001" && error.message) return fail("invalid", error.message);
  if (error?.code === "23514") return fail("invalid", "That value isn't allowed.");
  return fail("error", fallback);
}

const id = z.string().refine(isUuid, "Invalid id");

/* ------------------------------------------------------------------ campaigns */

const contentSchema = z.object({
  campaignName: z.string().trim().min(1).max(200),
  subject: z.string().max(200),
  emailBody: z.string().trim().min(1).max(10000),
  followUpEmail: z.string().max(10000),
  callToAction: z.string().max(500),
}).strict();

async function readCampaign(supabase: Awaited<ReturnType<typeof db>>, campaignId: string): Promise<DemoCampaignDraft | null> {
  const { data } = await supabase.from("nrr_campaigns").select("*, nrr_clients(business_name)").eq("id", campaignId).maybeSingle();
  if (!data) return null;
  const { nrr_clients: client, ...row } = data as CampaignRow & { nrr_clients: { business_name: string } | null };
  return campaignFromRow(row as CampaignRow, client?.business_name ?? "");
}

/** Save edited content. An old preparation result no longer applies, so it's cleared. The Brevo draft record is kept. */
export async function updateCampaignContentAction(campaignId: unknown, input: unknown): Promise<WorkflowResult<DemoCampaignDraft>> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  const parsed = z.object({ campaignId: id, input: contentSchema }).safeParse({ campaignId, input });
  if (!parsed.success) return fail("invalid", "Check the campaign content and try again.");
  const c = parsed.data.input;
  const supabase = await db();
  const { error } = await supabase.from("nrr_campaigns").update({
    name: c.campaignName, subject: c.subject, email_body: c.emailBody, follow_up_email: c.followUpEmail, call_to_action: c.callToAction, preparation: null,
  }).eq("id", parsed.data.campaignId).eq("status", "draft");
  if (error) return dbFail(error, "The campaign couldn't be saved.");
  const saved = await readCampaign(supabase, parsed.data.campaignId);
  return saved ? { ok: true, data: saved } : fail("not_found", "The campaign wasn't found.");
}

/** Archive (the live equivalent of "Discard draft"). Nothing is deleted. */
export async function archiveCampaignAction(campaignId: unknown): Promise<WorkflowResult> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  if (!id.safeParse(campaignId).success) return fail("invalid", "Invalid request.");
  const supabase = await db();
  const { error } = await supabase.from("nrr_campaigns").update({ status: "archived" }).eq("id", campaignId);
  return error ? dbFail(error, "The campaign couldn't be archived.") : { ok: true, data: undefined };
}

/** The browser lost contact mid-request: record that a Brevo draft may exist, so retries need confirmation. */
export async function recordBrevoAttemptAction(campaignId: unknown, message: unknown): Promise<WorkflowResult> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  const parsed = z.object({ campaignId: id, message: z.string().max(500) }).safeParse({ campaignId, message });
  if (!parsed.success) return fail("invalid", "Invalid request.");
  const supabase = await db();
  const { data: current } = await supabase.from("nrr_campaigns").select("brevo_campaign_id, brevo_attempt").eq("id", parsed.data.campaignId).maybeSingle();
  if (current?.brevo_attempt) return { ok: true, data: undefined }; // the server already recorded it
  const { error } = await supabase.from("nrr_campaigns").update({
    brevo_attempt: { state: "uncertain", at: new Date().toISOString(), message: parsed.data.message, possibleCampaignId: null },
  }).eq("id", parsed.data.campaignId);
  return error ? dbFail(error, "Couldn't record the attempt.") : { ok: true, data: undefined };
}

/* ------------------------------------------------------------------ replies & leads */

async function readReply(supabase: Awaited<ReturnType<typeof db>>, replyId: string): Promise<DemoReplyRecord | null> {
  const { data } = await supabase.from("nrr_replies").select("*, nrr_clients(business_name)").eq("id", replyId).maybeSingle();
  if (!data) return null;
  const { nrr_clients: client, ...row } = data as ReplyRow & { nrr_clients: { business_name: string } | null };
  const { data: lastNote } = await supabase.from("nrr_audit_events").select("occurred_at")
    .eq("entity", "reply").eq("action", "reply_updated").eq("entity_id", replyId).order("occurred_at", { ascending: false }).limit(1).maybeSingle();
  const base = replyFromRow(row as ReplyRow, client?.business_name ?? "", lastNote?.occurred_at ?? null);
  return (await withLeadDetails(supabase, [base], { single: true })).replies[0];
}

/** Manual lead status: records history only. Triggers no email, contact update or automation. */
export async function setReplyStatusAction(replyId: unknown, status: unknown): Promise<WorkflowResult<DemoReplyRecord>> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  const parsed = z.object({ replyId: id, status: z.enum(LEAD_STATUS_KEYS) }).safeParse({ replyId, status });
  if (!parsed.success) return fail("invalid", "Invalid status.");
  const supabase = await db();
  const current = await readReply(supabase, parsed.data.replyId);
  if (!current) return fail("not_found", "The reply wasn't found.");
  if (current.status !== parsed.data.status) {
    const history = [...current.history, { status: parsed.data.status, at: new Date().toISOString() }].slice(-200);
    const { error } = await supabase.from("nrr_replies").update({ lead_status: parsed.data.status, status_history: history }).eq("id", parsed.data.replyId);
    if (error) return dbFail(error, "The status couldn't be saved.");
  }
  const saved = await readReply(supabase, parsed.data.replyId);
  return saved ? { ok: true, data: saved } : fail("not_found", "The reply wasn't found.");
}

export async function setReplyNoteAction(replyId: unknown, note: unknown): Promise<WorkflowResult<DemoReplyRecord>> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  const parsed = z.object({ replyId: id, note: z.string().max(2000) }).safeParse({ replyId, note });
  if (!parsed.success) return fail("invalid", "The note is too long.");
  const supabase = await db();
  const { error } = await supabase.from("nrr_replies").update({ note: parsed.data.note }).eq("id", parsed.data.replyId);
  if (error) return dbFail(error, "The note couldn't be saved.");
  const saved = await readReply(supabase, parsed.data.replyId);
  return saved ? { ok: true, data: saved } : fail("not_found", "The reply wasn't found.");
}

/** Archive a reply record (nothing is deleted). */
export async function archiveReplyAction(replyId: unknown): Promise<WorkflowResult> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  if (!id.safeParse(replyId).success) return fail("invalid", "Invalid request.");
  const supabase = await db();
  const { error } = await supabase.from("nrr_replies").update({ archived_at: new Date().toISOString() }).eq("id", replyId);
  return error ? dbFail(error, "The reply couldn't be archived.") : { ok: true, data: undefined };
}

/* ------------------------------------------------------------------ lead attribution and actions (Phase 4) */

const linkSchema = z.object({ contactId: id.nullable().optional(), campaignId: id.nullable().optional() }).strict()
  .refine((v) => v.contactId !== undefined || v.campaignId !== undefined, "Nothing to change");

/**
 * Link (or unlink) a reply's customer and/or campaign. A person chooses the
 * records; nothing is matched automatically. Records history only: the
 * customer's eligibility, suppression and follow-up settings are never changed.
 */
export async function linkReplyAction(replyId: unknown, links: unknown): Promise<WorkflowResult<DemoReplyRecord>> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  if (!id.safeParse(replyId).success) return fail("invalid", "Invalid request.");
  const parsed = linkSchema.safeParse(links);
  if (!parsed.success) return fail("invalid", "Choose a customer or campaign.");
  const patch: Record<string, string | null> = {};
  if (parsed.data.contactId !== undefined) patch.contact_id = parsed.data.contactId;
  if (parsed.data.campaignId !== undefined) patch.campaign_id = parsed.data.campaignId;
  const supabase = await db();
  const { data, error } = await supabase.from("nrr_replies").update(patch).eq("id", replyId).select("id");
  if (error) return dbFail(error, "The link couldn't be saved.");
  if (!data?.length) return fail("not_found", "The reply wasn't found.");
  const saved = await readReply(supabase, replyId as string);
  return saved ? { ok: true, data: saved } : fail("not_found", "The reply wasn't found.");
}

const activitySchema = z.object({
  kind: z.enum(LEAD_ACTIVITY_KINDS),
  occurredAt: z.string().max(40),
  scheduledFor: z.string().max(40).nullable(),
  summary: z.string().max(1000),
}).strict();

/** Record something a PERSON did (a call, a personal email, an appointment). It contacts nobody. */
export async function recordLeadActivityAction(replyId: unknown, input: unknown): Promise<WorkflowResult<DemoReplyRecord>> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  if (!id.safeParse(replyId).success) return fail("invalid", "Invalid request.");
  const parsed = activitySchema.safeParse(input);
  if (!parsed.success) return fail("invalid", "Check the action details.");
  const problem = validateLeadActivity(parsed.data);
  if (problem) return fail("invalid", problem);
  const supabase = await db();
  const { data: reply } = await supabase.from("nrr_replies").select("id, client_id").eq("id", replyId).maybeSingle();
  if (!reply) return fail("not_found", "The reply wasn't found.");
  const { error } = await supabase.from("nrr_lead_activities").insert({
    client_id: reply.client_id, reply_id: reply.id, kind: parsed.data.kind, occurred_at: new Date(parsed.data.occurredAt).toISOString(),
    scheduled_for: parsed.data.scheduledFor ? new Date(parsed.data.scheduledFor).toISOString() : null, summary: parsed.data.summary.trim(),
  });
  if (error) return dbFail(error, "The action couldn't be recorded.");
  const saved = await readReply(supabase, reply.id);
  return saved ? { ok: true, data: saved } : fail("not_found", "The reply wasn't found.");
}

/** Void a recorded action (mistakes are corrected by voiding with a reason; nothing is edited or deleted). */
export async function voidLeadActivityAction(activityId: unknown, reason: unknown): Promise<WorkflowResult<DemoReplyRecord>> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  const parsed = z.object({ activityId: id, reason: z.string().trim().min(5, "Give a reason of at least 5 characters.").max(500) }).safeParse({ activityId, reason });
  if (!parsed.success) return fail("invalid", parsed.error.issues[0]?.message ?? "Invalid request.");
  const supabase = await db();
  const { data, error } = await supabase.from("nrr_lead_activities").update({ void_reason: parsed.data.reason }).eq("id", parsed.data.activityId).is("voided_at", null).select("reply_id");
  if (error) return dbFail(error, "The action couldn't be voided.");
  if (!data?.length) return fail("not_found", "The action wasn't found or was already voided.");
  const saved = await readReply(supabase, data[0].reply_id);
  return saved ? { ok: true, data: saved } : fail("not_found", "The reply wasn't found.");
}

/** Customers of one client matching a search (name, email, phone or reference), to link by hand. */
export async function searchLeadContactsAction(clientId: unknown, query: unknown): Promise<WorkflowResult<LeadContact[]>> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  const parsed = z.object({ clientId: id, query: z.string().trim().min(2).max(120) }).safeParse({ clientId, query });
  if (!parsed.success) return fail("invalid", "Type at least two characters.");
  const supabase = await db();
  const { data, error } = await supabase.rpc("nrr_list_contacts", { p_client_id: parsed.data.clientId, p_filters: {}, p_search: parsed.data.query }).range(0, 9);
  if (error) return dbFail(error, "Customers couldn't be searched.");
  const ids = ((data ?? []) as { id: string }[]).map((r) => r.id);
  const contacts = await loadLeadContacts(supabase, ids);
  return { ok: true, data: ids.map((i) => contacts.get(i)).filter((c): c is LeadContact => !!c) };
}

/** Re-read one reply (e.g. after recording a suppression on its customer). Read-only roles may use it. */
export async function getReplyAction(replyId: unknown): Promise<WorkflowResult<DemoReplyRecord>> {
  if (!IS_LIVE_MODE || LIVE_CONFIGURATION_MISSING) return fail("error", "The database isn't configured.");
  const access = await getStaffAccess();
  if (access.status !== "staff") return fail("unauthenticated", "Please sign in again.");
  if (!id.safeParse(replyId).success) return fail("invalid", "Invalid request.");
  const saved = await readReply(await db(), replyId as string);
  return saved ? { ok: true, data: saved } : fail("not_found", "The reply wasn't found.");
}

/** Dismiss a captured reply without analysing it (with a reason). Nothing is sent to anyone. */
export async function dismissInboundAction(inboundId: unknown, reason: unknown): Promise<WorkflowResult> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  const parsed = z.object({ inboundId: id, reason: z.string().trim().min(3, "Give a short reason.").max(300) }).safeParse({ inboundId, reason });
  if (!parsed.success) return fail("invalid", parsed.error.issues[0]?.message ?? "Invalid request.");
  const supabase = await db();
  const { data, error } = await supabase.from("nrr_inbound_messages").update({ status: "dismissed", dismissed_reason: parsed.data.reason })
    .eq("id", parsed.data.inboundId).select("id");
  if (error) return dbFail(error, "The message couldn't be dismissed.");
  return data?.length ? { ok: true, data: undefined } : fail("not_found", "The message wasn't found.");
}

/**
 * Owner/admin: assign a captured reply that couldn't be routed (unknown or
 * retired mailbox, wrong recipient) to a client after checking it. It then
 * waits for analysis like any other captured reply. Nothing is sent.
 */
export async function assignInboundAction(inboundId: unknown, clientId: unknown): Promise<WorkflowResult> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  const parsed = z.object({ inboundId: id, clientId: id }).safeParse({ inboundId, clientId });
  if (!parsed.success) return fail("invalid", "Invalid request.");
  const supabase = await db();
  // The database allows this only for an owner/admin and only while the message has no client.
  const { data, error } = await supabase.from("nrr_inbound_messages").update({ client_id: parsed.data.clientId })
    .eq("id", parsed.data.inboundId).is("client_id", null).select("id");
  if (error) return dbFail(error, "The message couldn't be assigned.");
  return data?.length ? { ok: true, data: undefined } : fail("not_found", "The message wasn't found or is already assigned.");
}

/* ------------------------------------------------------------------ revenue */

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const revenueSchema = z.object({
  clientId: id,
  replyId: id.nullable(),
  description: z.string().trim().min(1).max(300),
  saleDate: dateStr,
  saleAmountPence: z.number().int().min(0).max(100_000_000_000),
  commissionRate: z.number().min(0).max(MAX_COMMISSION_RATE).refine((v) => Math.abs(Math.round(v * 100) - v * 100) < 1e-6, "At most two decimal places"),
  paymentStatus: z.enum(PAYMENT_STATUSES),
  dueDate: dateStr.nullable(),
  notes: z.string().max(2000),
  /** Phase 4: optional manual attribution. */
  contactId: id.nullable().optional(),
  campaignId: id.nullable().optional(),
}).strict();

async function readRevenue(supabase: Awaited<ReturnType<typeof db>>, entryId: string): Promise<RevenueEntry | null> {
  const { data } = await supabase.from("nrr_revenue_entries").select("*, nrr_clients(business_name)").eq("id", entryId).maybeSingle();
  if (!data) return null;
  const { nrr_clients: client, ...row } = data as RevenueRow & { nrr_clients: { business_name: string } | null };
  return revenueFromRow(row as RevenueRow, client?.business_name ?? "");
}

/** Record a sale manually. Commission is calculated by the database (round half up), never by AI. */
export async function createRevenueEntryAction(input: unknown): Promise<WorkflowResult<RevenueEntry>> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  const parsed = revenueSchema.safeParse(input);
  if (!parsed.success) return fail("invalid", "Check the sale details and try again.");
  const v = parsed.data;
  const supabase = await db();
  const { data, error } = await supabase.from("nrr_revenue_entries").insert({
    client_id: v.clientId, reply_id: v.replyId, description: v.description, sale_date: v.saleDate, sale_amount_pence: v.saleAmountPence,
    commission_rate: v.commissionRate, payment_status: v.paymentStatus, due_date: v.dueDate, notes: v.notes,
    paid_at: v.paymentStatus === "paid" ? new Date().toISOString().slice(0, 10) : null,
    // Only sent when chosen, so recording a sale keeps working before the Phase 4 update.
    ...(v.contactId ? { contact_id: v.contactId } : {}),
    ...(v.campaignId ? { campaign_id: v.campaignId } : {}),
  }).select("id").single();
  if (error || !data) return dbFail(error, "The sale couldn't be recorded.");
  const saved = await readRevenue(supabase, data.id);
  return saved ? { ok: true, data: saved } : fail("not_found", "The sale wasn't found.");
}

export async function updateRevenueStatusAction(entryId: unknown, paymentStatus: unknown): Promise<WorkflowResult<RevenueEntry>> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  const parsed = z.object({ entryId: id, paymentStatus: z.enum(PAYMENT_STATUSES) }).safeParse({ entryId, paymentStatus });
  if (!parsed.success) return fail("invalid", "Invalid status.");
  const supabase = await db();
  const { error } = await supabase.from("nrr_revenue_entries").update({
    payment_status: parsed.data.paymentStatus,
    paid_at: parsed.data.paymentStatus === "paid" ? new Date().toISOString().slice(0, 10) : null,
  }).eq("id", parsed.data.entryId);
  if (error) return dbFail(error, "The status couldn't be saved.");
  const saved = await readRevenue(supabase, parsed.data.entryId);
  return saved ? { ok: true, data: saved } : fail("not_found", "The sale wasn't found.");
}

export async function archiveRevenueEntryAction(entryId: unknown): Promise<WorkflowResult> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  if (!id.safeParse(entryId).success) return fail("invalid", "Invalid request.");
  const supabase = await db();
  const { error } = await supabase.from("nrr_revenue_entries").update({ archived_at: new Date().toISOString() }).eq("id", entryId);
  return error ? dbFail(error, "The sale record couldn't be archived.") : { ok: true, data: undefined };
}

const saleLinkSchema = z.object({ contactId: id.nullable(), campaignId: id.nullable(), replyId: id.nullable() }).strict();

/**
 * Change who and what a sale is attributed to. Only the three link columns
 * are written: the amount, rate, commission and payment status are untouched.
 * The database refuses links that disagree with the linked reply.
 */
export async function linkSaleAction(entryId: unknown, links: unknown): Promise<WorkflowResult<RevenueEntry>> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  if (!id.safeParse(entryId).success) return fail("invalid", "Invalid request.");
  const parsed = saleLinkSchema.safeParse(links);
  if (!parsed.success) return fail("invalid", "Choose the customer, campaign or reply.");
  const supabase = await db();
  const { data, error } = await supabase.from("nrr_revenue_entries").update({
    contact_id: parsed.data.contactId, campaign_id: parsed.data.campaignId, reply_id: parsed.data.replyId,
  }).eq("id", entryId).select("id");
  if (error) return dbFail(error, "The attribution couldn't be saved.");
  if (!data?.length) return fail("not_found", "The sale wasn't found.");
  const saved = await readRevenue(supabase, entryId as string);
  return saved ? { ok: true, data: saved } : fail("not_found", "The sale wasn't found.");
}
