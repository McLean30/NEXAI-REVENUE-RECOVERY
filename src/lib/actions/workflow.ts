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

function dbFail(error: { code?: string; message?: string } | null, fallback: string) {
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
  return replyFromRow(row as ReplyRow, client?.business_name ?? "", lastNote?.occurred_at ?? null);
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
