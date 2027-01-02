"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { canEditClients, getStaffAccess } from "@/lib/auth/staff";
import { IS_LIVE_MODE } from "@/lib/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/data/supabase-clients";
import { localAssist, type AssistInput, type AssistOutput } from "@/lib/conversations/assist";
import { mockAgent, parseAgentAnswer } from "@/lib/conversations/agent";
import { CLASSIFICATIONS } from "@/lib/conversations/classification";
import { buildHandover } from "@/lib/conversations/handover";
import { runFollowupWorker, type WorkerReport } from "@/lib/followups/worker";

/*
 * Conversation, reply, assistance, knowledge, handover and follow-up actions.
 * Each re-checks the session and role; the database functions re-check client
 * access, recipient ownership, contact restrictions, the latest customer
 * message and the exact approved version on every final action.
 *
 * "Simulate reply" and simulated follow-up claims are recorded as SIMULATED.
 * Real sends (sendReplyLiveAction, sendFollowupStepLiveAction) happen only when
 * every server and database switch is on; otherwise they refuse and send nothing.
 */

type Fail = { ok: false; code: string; message: string };
type Result<T = undefined> = { ok: true; data: T } | Fail;
const fail = (code: string, message: string): Fail => ({ ok: false, code, message });
const ok = <T,>(data: T): { ok: true; data: T } => ({ ok: true, data });
const uuid = z.string().refine(isUuid, "Invalid id");

async function authorise(level: "view" | "edit" | "admin"): Promise<{ ok: true; role: string; userId: string } | Fail> {
  if (!IS_LIVE_MODE) return fail("error", "Supabase is not configured.");
  const access = await getStaffAccess();
  if (access.status === "unauthenticated") return fail("unauthenticated", "Your session has expired. Please sign in again.");
  if (access.status === "not_staff") return fail("forbidden", "Your account doesn't have access to Revenue Recovery.");
  const role = access.staff.role;
  if (level !== "view" && !canEditClients(role)) return fail("forbidden", "Your role is read-only.");
  if (level === "admin" && role !== "owner" && role !== "admin") return fail("forbidden", "Only an owner or admin can do that.");
  return { ok: true, role, userId: access.staff.userId };
}

function dbFail(error: { code?: string; message?: string; details?: string } | null, fallback: string): Fail {
  const msg = error?.message ?? "";
  if (error?.code === "42501") return fail("forbidden", msg && !msg.includes("row-level security") ? msg : "You don't have permission to do that.");
  if ((error?.code === "P0001" || error?.code === "P0002" || error?.code === "22023") && msg) return fail(error?.details === "stale" ? "stale" : error?.details === "duplicate" ? "duplicate" : "invalid", msg);
  // One approved, active or paused follow-up per original campaign: explain it rather than "already done".
  if (error?.code === "23505" && msg.includes("nrr_followup_sequences_origin_idx")) return fail("duplicate", "This original campaign already has an approved, active or paused follow-up. Cancel that one first: each original campaign can have only one live follow-up sequence.");
  if (error?.code === "23505") return fail("duplicate", "That has already been done.");
  if (error?.code === "42P01" || error?.code === "PGRST205" || error?.code === "PGRST202" || error?.code === "42883") return fail("not_ready", "Conversations aren't set up in this database yet.");
  return fail("error", fallback);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function db(): Promise<any> { return createSupabaseServerClient(); }
const refresh = (id?: string) => { revalidatePath("/replies-leads/conversations"); if (id) revalidatePath(`/replies-leads/conversations/${id}`); revalidatePath("/"); };

async function rpc<T>(fn: string, args: Record<string, unknown>, fallback: string): Promise<Result<T>> {
  const { data, error } = await (await db()).rpc(fn, args);
  if (error) return dbFail(error, fallback);
  return ok(data as T);
}

// ============================================================ thread actions
export async function markConversationAction(input: unknown): Promise<Result> {
  const p = z.object({ id: uuid, read: z.boolean() }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Invalid request.");
  const a = await authorise("view"); if (!a.ok) return a;
  const r = await rpc("nrr_conversation_mark", { p_conversation_id: p.data.id, p_read: p.data.read }, "Couldn't update the conversation.");
  if (!r.ok) return r;
  refresh(p.data.id); return ok(undefined);
}

export async function updateConversationAction(input: unknown): Promise<Result> {
  const p = z.object({ id: uuid, patch: z.object({
    owner_id: uuid.nullable().optional(), priority: z.enum(["urgent", "high", "normal", "low"]).optional(),
    next_action: z.string().max(300).optional(), next_action_due: z.string().datetime({ offset: true }).nullable().optional(),
    status: z.enum(["open", "snoozed", "closed"]).optional(), qualification_status: z.enum(["unqualified", "qualifying", "qualified", "disqualified"]).optional(),
  }).strict() }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Check the details.");
  const a = await authorise("edit"); if (!a.ok) return a;
  const r = await rpc("nrr_conversation_update", { p_conversation_id: p.data.id, p_patch: p.data.patch }, "Couldn't update the conversation.");
  if (!r.ok) return r;
  refresh(p.data.id); return ok(undefined);
}

export async function addNoteAction(input: unknown): Promise<Result> {
  const p = z.object({ id: uuid, body: z.string().trim().min(1).max(2000) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Write a note (up to 2,000 characters).");
  const a = await authorise("edit"); if (!a.ok) return a;
  const r = await rpc("nrr_conversation_note_add", { p_conversation_id: p.data.id, p_body: p.data.body }, "Couldn't save the note.");
  if (!r.ok) return r;
  refresh(p.data.id); return ok(undefined);
}

export async function reminderAction(input: unknown): Promise<Result> {
  const p = z.object({ id: uuid, reminderId: uuid.nullable(), dueAt: z.string().datetime({ offset: true }).nullable(), note: z.string().trim().max(300), done: z.boolean().default(false) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Choose when and say what.");
  const a = await authorise("edit"); if (!a.ok) return a;
  const r = await rpc("nrr_conversation_reminder", { p_conversation_id: p.data.id, p_reminder_id: p.data.reminderId, p_due_at: p.data.dueAt, p_note: p.data.note || "Reminder", p_done: p.data.done }, "Couldn't save the reminder.");
  if (!r.ok) return r;
  refresh(p.data.id); return ok(undefined);
}

export async function clearReviewAction(input: unknown): Promise<Result> {
  const p = z.object({ id: uuid, note: z.string().trim().min(3).max(500) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Say how it was handled.");
  const a = await authorise("admin"); if (!a.ok) return a;
  const r = await rpc("nrr_conversation_clear_review", { p_conversation_id: p.data.id, p_note: p.data.note }, "Couldn't clear the review.");
  if (!r.ok) return r;
  refresh(p.data.id); return ok(undefined);
}

// ============================================================ replies
export interface DraftState { id: string; version: number; status: string; channel: "email" | "sms"; toAddress: string; senderIdentity: string; updatedAt: string }
const toDraft = (d: { id: string; version: number; status: string; channel: "email" | "sms"; to_address: string; sender_identity: string; updated_at: string }): DraftState =>
  ({ id: d.id, version: d.version, status: d.status, channel: d.channel, toAddress: d.to_address, senderIdentity: d.sender_identity, updatedAt: d.updated_at });

export async function saveDraftAction(input: unknown): Promise<Result<DraftState>> {
  const p = z.object({ conversationId: uuid, expectedVersion: z.number().int().min(0), channel: z.enum(["email", "sms"]), subject: z.string().max(200).nullable(),
    body: z.string().max(5000), source: z.enum(["operator", "atlas_suggestion", "template"]).default("operator"), confirmChannelChange: z.boolean().default(false) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Check the reply.");
  const a = await authorise("edit"); if (!a.ok) return a;
  const r = await rpc<Parameters<typeof toDraft>[0]>("nrr_reply_draft_save", { p_conversation_id: p.data.conversationId, p_expected_version: p.data.expectedVersion, p_channel: p.data.channel,
    p_subject: p.data.subject, p_body: p.data.body, p_source: p.data.source, p_confirm_channel_change: p.data.confirmChannelChange }, "Couldn't save the draft.");
  if (!r.ok) return r;
  return ok(toDraft(r.data));
}

export async function discardDraftAction(input: unknown): Promise<Result> {
  const p = z.object({ draftId: uuid, conversationId: uuid }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Invalid request.");
  const a = await authorise("edit"); if (!a.ok) return a;
  const r = await rpc("nrr_reply_draft_discard", { p_draft_id: p.data.draftId }, "Couldn't discard the draft.");
  if (!r.ok) return r;
  refresh(p.data.conversationId); return ok(undefined);
}

export async function approveReplyAction(input: unknown): Promise<Result<DraftState>> {
  const p = z.object({ draftId: uuid, version: z.number().int().min(1), conversationId: uuid }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Invalid request.");
  const a = await authorise("edit"); if (!a.ok) return a;
  const r = await rpc<Parameters<typeof toDraft>[0]>("nrr_reply_approve", { p_draft_id: p.data.draftId, p_version: p.data.version }, "Couldn't approve the reply.");
  if (!r.ok) return r;
  refresh(p.data.conversationId); return ok(toDraft(r.data));
}

/** "Simulate reply": records the reply as simulated. Nothing is sent. The key makes double clicks harmless. */
export async function simulateReplyAction(input: unknown): Promise<Result<{ status: string; duplicate: boolean }>> {
  const p = z.object({ draftId: uuid, version: z.number().int().min(1), conversationId: uuid, idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{8,100}$/) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Invalid request.");
  const a = await authorise("edit"); if (!a.ok) return a;
  const r = await rpc<{ status: string; duplicate: boolean; message?: string; reason?: string }>("nrr_reply_send",
    { p_draft_id: p.data.draftId, p_version: p.data.version, p_idempotency_key: p.data.idempotencyKey, p_simulate: true }, "Couldn't record the reply.");
  if (!r.ok) return r;
  if (r.data.status === "blocked") { refresh(p.data.conversationId); return fail("stale", r.data.message ?? "The reply needs approving again."); }
  refresh(p.data.conversationId); return ok({ status: r.data.status, duplicate: !!r.data.duplicate });
}

// ============================================================ Personalisation
/** The database's verified facts for one customer of one client (staff function; other clients' customers never come back). */
async function verifiedContext(clientId: string, contactId: string, basis: "first_name" | "completed_service" | "quote") {
  const { parseContext } = await import("@/lib/personalisation/render");
  const { data, error } = await (await db()).rpc("nrr_personalisation_contexts", { p_client_id: clientId, p_contact_ids: [contactId], p_basis: basis });
  if (error || !Array.isArray(data) || !data[0]) return null;
  return parseContext(data[0]);
}

/**
 * A personalised draft for review from the person's core text: deterministic by
 * default, NRR 14 when enabled. It only fills the composer; saving, approval and
 * sending go through the normal draft flow (and are re-checked there).
 */
export async function personalisedDraftAction(input: unknown): Promise<Result<{ status: string; draft: string; reason?: string; provider: string; sourceId?: string }>> {
  const p = z.object({ conversationId: uuid, channel: z.enum(["email", "sms"]), core: z.string().trim().min(1).max(4000) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Write the core message first.");
  const a = await authorise("edit"); if (!a.ok) return a;
  const { getThread } = await import("@/lib/data/conversations");
  const t = await getThread(p.data.conversationId);
  if (!t || t === "not_ready") return fail("not_ready", "Conversation not available.");
  const ctx = await verifiedContext(t.clientId, t.contactId, "first_name");
  const { liveConfig } = await import("@/lib/live/config");
  const { makeApiConfig } = await import("@/lib/integrations/make-api");
  const { personalisedDraft } = await import("@/lib/live/nrr14");
  const cfg = liveConfig(); const make = makeApiConfig();
  const r = await personalisedDraft({ ctx, expectedClientId: t.clientId, expectedCustomerId: t.contactId, channel: p.data.channel, kind: "reply", core: p.data.core,
    classification: t.lead?.classification ?? null, now: new Date() }, cfg.nrr14.enabled && make ? { cfg: make, scenarioId: cfg.nrr14.scenarioId } : null);
  return ok(r.status === "draft_for_review" ? { status: r.status, draft: r.draft, provider: r.provider, sourceId: r.source_id } : { status: r.status, draft: "", reason: r.reason, provider: r.provider });
}

// ============================================================ Atlas assistance
export async function runAssistAction(input: unknown): Promise<Result<AssistOutput>> {
  const p = z.object({ conversationId: uuid, mode: z.enum(["local", "mock_agent", "make"]) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Invalid request.");
  const a = await authorise("view"); if (!a.ok) return a;
  const { getThread } = await import("@/lib/data/conversations");
  const t = await getThread(p.data.conversationId);
  if (!t || t === "not_ready") return fail("not_ready", "Conversation not available.");
  const tpl = t.templates.find((x) => x.id === t.templateId) ?? null;
  const assistInput: AssistInput = {
    clientName: t.clientName, customerFirstName: t.customer.firstName, classification: t.lead?.classification ?? null,
    messages: t.messages.filter((m) => m.status !== "failed").map((m) => ({ id: m.id, direction: m.direction, channel: m.channel, text: m.body, at: m.occurredAt })),
    facts: t.facts.map((f) => ({ key: f.key, value: f.value, source: f.source })), templateFields: tpl?.fields ?? null,
    knowledge: t.knowledge, needsReview: t.needsReview, optedOut: t.optedOut,
  };
  let out: AssistOutput;
  if (p.data.mode === "make") {
    const { liveConfig } = await import("@/lib/live/config");
    if (!liveConfig().atlasAssist) return fail("disabled", "Atlas AI (NRR 10) isn't enabled on this server. Use the local rules.");
    const { makeAssist } = await import("@/lib/live/atlas-assist");
    const ctx = await verifiedContext(t.clientId, t.contactId, "first_name");
    const { personalisationJson } = await import("@/lib/personalisation/render");
    out = await makeAssist(await db(), assistInput, { conversationId: t.id, clientId: t.clientId, operatorId: a.userId, customerId: t.contactId,
      personalisation: ctx ? personalisationJson(ctx) : null });
  } else {
    out = p.data.mode === "mock_agent" ? parseAgentAnswer(mockAgent(assistInput), assistInput) : localAssist(assistInput);
  }
  const rec = await rpc("nrr_atlas_assist_record", { p_conversation_id: t.id, p_source: out.source, p_output: out, p_knowledge_ids: out.sources.map((s) => s.id) }, "Couldn't save the assistance.");
  if (!rec.ok) return rec;
  refresh(t.id); return ok(out);
}

export async function correctClassificationAction(input: unknown): Promise<Result> {
  const p = z.object({ replyId: uuid, conversationId: uuid, to: z.enum(CLASSIFICATIONS), reason: z.string().trim().min(3).max(500), fromSuggestion: z.boolean().default(false) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Choose a classification and give a reason.");
  const a = await authorise("edit"); if (!a.ok) return a;
  const r = await rpc("nrr_reply_classification_correct", { p_reply_id: p.data.replyId, p_to: p.data.to, p_reason: p.data.reason, p_source: p.data.fromSuggestion ? "accepted_suggestion" : "operator" }, "Couldn't change the classification.");
  if (!r.ok) return r;
  refresh(p.data.conversationId); return ok(undefined);
}

// ============================================================ qualification
export async function setTemplateAction(input: unknown): Promise<Result> {
  const p = z.object({ conversationId: uuid, templateId: uuid }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Choose a checklist.");
  const a = await authorise("edit"); if (!a.ok) return a;
  const r = await rpc("nrr_conversation_set_template", { p_conversation_id: p.data.conversationId, p_template_id: p.data.templateId }, "Couldn't set the checklist.");
  if (!r.ok) return r;
  refresh(p.data.conversationId); return ok(undefined);
}

export async function recordFactAction(input: unknown): Promise<Result> {
  const p = z.object({ conversationId: uuid, key: z.string().regex(/^[a-z0-9_]{2,40}$/), value: z.string().max(500), valueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().default(null),
    source: z.enum(["customer_statement", "operator_verified"]), messageId: uuid.nullable().default(null) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Check the detail.");
  const a = await authorise("edit"); if (!a.ok) return a;
  const r = await rpc("nrr_fact_record", { p_conversation_id: p.data.conversationId, p_field_key: p.data.key, p_value_text: p.data.value, p_value_date: p.data.valueDate,
    p_source: p.data.source, p_message_id: p.data.messageId }, "Couldn't save the detail.");
  if (!r.ok) return r;
  refresh(p.data.conversationId); return ok(undefined);
}

// ============================================================ handover
export async function prepareHandoverAction(input: unknown): Promise<Result> {
  const p = z.object({ conversationId: uuid, summary: z.string().trim().min(10).max(2000), details: z.record(z.string(), z.string().max(500)), callback: z.boolean(), caveats: z.string().max(1000) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Write a short client-facing summary.");
  const a = await authorise("edit"); if (!a.ok) return a;
  const r = await rpc("nrr_handover_prepare", { p_conversation_id: p.data.conversationId, p_summary: p.data.summary, p_details: p.data.details, p_callback: p.data.callback, p_caveats: p.data.caveats }, "Couldn't prepare the handover.");
  if (!r.ok) return r;
  refresh(p.data.conversationId); return ok(undefined);
}

export async function suggestHandoverAction(input: unknown): Promise<Result<ReturnType<typeof buildHandover>>> {
  const p = z.object({ conversationId: uuid }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Invalid request.");
  const a = await authorise("view"); if (!a.ok) return a;
  const { getThread } = await import("@/lib/data/conversations");
  const t = await getThread(p.data.conversationId);
  if (!t || t === "not_ready") return fail("not_ready", "Conversation not available.");
  const pref = t.facts.find((f) => f.key === "preferred_contact")?.value ?? "";
  const method = /phone|call/i.test(pref) ? "phone" : /text/i.test(pref) ? "sms" : /email/i.test(pref) ? "email" : null;
  return ok(buildHandover({ customerFirstName: t.customer.firstName, contactMethod: method, contactValue: method === "email" ? t.customer.email : method ? t.customer.mobile : null,
    facts: t.facts.map((f) => ({ key: f.key, value: f.value, source: f.source })) }));
}

export async function confirmHandoverAction(input: unknown): Promise<Result> {
  const p = z.object({ handoverId: uuid, conversationId: uuid, confirm: z.literal(true) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Tick the confirmation first.");
  const a = await authorise("edit"); if (!a.ok) return a;
  const r = await rpc("nrr_handover_confirm", { p_handover_id: p.data.handoverId, p_confirm: true }, "Couldn't hand over.");
  if (!r.ok) return r;
  refresh(p.data.conversationId); return ok(undefined);
}

export async function handoverEventAction(input: unknown): Promise<Result> {
  const p = z.object({ handoverId: uuid, conversationId: uuid, event: z.enum(["acknowledged", "assigned", "quoted", "booked", "job_created", "completed", "lost", "cancel", "redispatch"]),
    payload: z.record(z.string(), z.string().max(500)).default({}) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Invalid request.");
  const a = await authorise("edit"); if (!a.ok) return a;
  const r = await rpc("nrr_handover_event", { p_handover_id: p.data.handoverId, p_event: p.data.event, p_payload: p.data.payload }, "Couldn't record that.");
  if (!r.ok) return r;
  refresh(p.data.conversationId); revalidatePath("/revenue-intelligence/jobs"); return ok(undefined);
}

// ============================================================ review queue
export async function resolveReviewAction(input: unknown): Promise<Result> {
  const p = z.object({ itemId: uuid, action: z.enum(["assign", "dismiss"]), clientId: uuid.nullable(), note: z.string().trim().min(3).max(500) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Choose an action and give a reason.");
  const a = await authorise("admin"); if (!a.ok) return a;
  const r = await rpc("nrr_review_resolve", { p_item_id: p.data.itemId, p_action: p.data.action, p_client_id: p.data.clientId, p_note: p.data.note }, "Couldn't resolve the item.");
  if (!r.ok) return r;
  revalidatePath("/replies-leads/review"); refresh(); return ok(undefined);
}

// ============================================================ knowledge
export async function saveKnowledgeAction(input: unknown): Promise<Result<string>> {
  const p = z.object({ id: uuid.nullable(), clientId: uuid, kind: z.enum(["service", "coverage_area", "hours", "price", "faq", "tone", "exclusion", "escalation"]),
    serviceKey: z.string().regex(/^[a-z0-9_]{0,40}$/).nullable(), title: z.string().trim().min(2).max(120), body: z.string().trim().min(2).max(2000),
    priceMinPence: z.number().int().min(0).safe().nullable(), priceMaxPence: z.number().int().min(0).safe().nullable() }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Check the record: title, text and (for prices) a range in pounds.");
  const a = await authorise("edit"); if (!a.ok) return a;
  const r = await rpc<{ id: string }>("nrr_knowledge_save", { p_id: p.data.id, p_client_id: p.data.clientId, p_kind: p.data.kind, p_service_key: p.data.serviceKey, p_title: p.data.title,
    p_body: p.data.body, p_price_min_pence: p.data.kind === "price" ? p.data.priceMinPence : null, p_price_max_pence: p.data.kind === "price" ? p.data.priceMaxPence : null }, "Couldn't save.");
  if (!r.ok) return r;
  revalidatePath("/atlas/knowledge"); return ok(r.data.id);
}

export async function knowledgeTransitionAction(input: unknown): Promise<Result> {
  const p = z.object({ id: uuid, action: z.enum(["submit", "publish", "retire", "return"]) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Invalid request.");
  const a = await authorise(p.data.action === "publish" || p.data.action === "retire" ? "admin" : "edit"); if (!a.ok) return a;
  const r = await rpc("nrr_knowledge_transition", { p_id: p.data.id, p_action: p.data.action }, "Couldn't update the record.");
  if (!r.ok) return r;
  revalidatePath("/atlas/knowledge"); return ok(undefined);
}

// ============================================================ follow-ups
const stepSchema = z.object({ step_no: z.number().int().min(1).max(5), channel: z.enum(["email", "sms"]), delay_days: z.number().int().min(1).max(60),
  subject: z.string().max(200).nullable(), body: z.string().trim().min(10).max(3000), sender_identity: z.string().trim().min(2).max(254) }).strict();

export async function saveSequenceAction(input: unknown): Promise<Result<string>> {
  const p = z.object({ id: uuid.nullable(), clientId: uuid, name: z.string().trim().min(2).max(80), originKind: z.enum(["email_campaign", "sms_campaign"]), originId: uuid,
    settings: z.object({ expiry_days: z.number().int().min(1).max(120), quiet_start_hour: z.number().int().min(0).max(23), quiet_end_hour: z.number().int().min(0).max(23),
      max_attempts: z.number().int().min(1).max(5), min_gap_hours: z.number().int().min(24).max(720), timing: z.enum(["from_original", "after_previous"]).optional(),
      strategy: z.enum(["email", "combined", "sms"]).optional() }).strict(),
    steps: z.array(stepSchema).min(1).max(5) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Check the sequence: 1–5 steps, each with a delay, text and sender.");
  if (p.data.settings.timing === "from_original" && p.data.steps.some((st, i) => i > 0 && st.delay_days <= p.data.steps[i - 1].delay_days))
    return fail("invalid", "Each step must be due later than the one before (days after the original send, e.g. Day 4 then Day 8).");
  if (p.data.steps.length > p.data.settings.max_attempts) return fail("invalid", `This sequence allows at most ${p.data.settings.max_attempts} follow-up${p.data.settings.max_attempts === 1 ? "" : "s"}. Remove a step or raise "Maximum follow-ups".`);
  const a = await authorise("edit"); if (!a.ok) return a;
  const r = await rpc<{ id: string }>("nrr_followup_sequence_save", { p_id: p.data.id, p_client_id: p.data.clientId, p_name: p.data.name, p_origin_kind: p.data.originKind,
    p_origin_id: p.data.originId, p_settings: p.data.settings, p_steps: p.data.steps }, "Couldn't save the sequence.");
  if (!r.ok) return r;
  revalidatePath("/campaign-studio/follow-ups"); return ok(r.data.id);
}

export async function approveSequenceAction(input: unknown): Promise<Result> {
  const p = z.object({ id: uuid, version: z.number().int().min(1), fingerprint: z.string().regex(/^[0-9a-f]{64}$/), crossChannel: z.boolean() }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Review the sequence first.");
  const a = await authorise("edit"); if (!a.ok) return a;
  // Follow-ups keep the original campaign's personalisation: if it used service or quotation history, every step must
  // say so (otherwise each step would be held at dispatch). Checked here so the problem is fixed before approval.
  const supabase = await db();
  const { data: seq } = await supabase.from("nrr_followup_sequences").select("nrr_campaigns(personalisation_basis), nrr_sms_campaigns(personalisation_basis), nrr_clients(business_name), nrr_followup_steps(step_no, channel, subject, body)").eq("id", p.data.id).maybeSingle();
  if (seq) {
    const basis = seq.nrr_campaigns?.personalisation_basis ?? seq.nrr_sms_campaigns?.personalisation_basis ?? null;
    const { historyUseProblem } = await import("@/lib/personalisation/render");
    const { checkSmsBody } = await import("@/lib/sms/compose");
    for (const st of ((seq.nrr_followup_steps ?? []) as { step_no: number; channel: string; subject: string | null; body: string }[]).sort((x, y) => x.step_no - y.step_no)) {
      const hp = historyUseProblem(`${st.subject ?? ""}\n${st.body}`, basis);
      if (hp) return fail("invalid", `Step ${st.step_no}: ${hp}`);
      // A text must say who it is from, carry STOP wording and stay within the segment limit once personalised.
      if (st.channel === "sms") {
        const block = checkSmsBody(st.body, seq.nrr_clients?.business_name ?? "").problems.find((x) => x.severity === "block");
        if (block) return fail("invalid", `Step ${st.step_no} (SMS): ${block.message}`);
      }
    }
  }
  const r = await rpc("nrr_followup_approve", { p_sequence_id: p.data.id, p_version: p.data.version, p_fingerprint: p.data.fingerprint, p_cross_channel_ack: p.data.crossChannel }, "Couldn't approve.");
  if (!r.ok) return r;
  revalidatePath("/campaign-studio/follow-ups"); revalidatePath(`/campaign-studio/follow-ups/${p.data.id}`); return ok(undefined);
}

/** Manual (a person sends each due step) or automatic (the daily scheduler sends due steps). Drafts only; the change withdraws any review. */
export async function sequenceModeAction(input: unknown): Promise<Result> {
  const p = z.object({ id: uuid, mode: z.enum(["manual", "auto"]) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Invalid request.");
  const a = await authorise("edit"); if (!a.ok) return a;
  const r = await rpc("nrr_followup_set_mode", { p_sequence_id: p.data.id, p_mode: p.data.mode }, "Couldn't change the mode.");
  if (!r.ok) return r;
  revalidatePath(`/campaign-studio/follow-ups/${p.data.id}`); return ok(undefined);
}

export async function sequenceStatusAction(input: unknown): Promise<Result> {
  const p = z.object({ id: uuid, action: z.enum(["activate", "pause", "resume", "cancel"]) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Invalid request.");
  const a = await authorise("edit"); if (!a.ok) return a;
  const r = await rpc("nrr_followup_set_status", { p_sequence_id: p.data.id, p_action: p.data.action }, "Couldn't change the sequence.");
  if (!r.ok) return r;
  revalidatePath("/campaign-studio/follow-ups"); revalidatePath(`/campaign-studio/follow-ups/${p.data.id}`); return ok(undefined);
}

export async function evaluateSequenceAction(input: unknown): Promise<Result<{ counts: Record<string, number>; items: { enrolment_id: string; step: number; from: string; to: string; reason: string | null; due_at: string | null }[] }>> {
  const p = z.object({ id: uuid, dryRun: z.boolean(), at: z.string().datetime({ offset: true }).nullable().default(null) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Invalid request.");
  const a = await authorise(p.data.dryRun ? "view" : "edit"); if (!a.ok) return a;
  const r = await rpc<{ counts: Record<string, number>; items: never[] }>("nrr_followup_evaluate",
    { p_sequence_id: p.data.id, p_dry_run: p.data.dryRun, ...(p.data.dryRun && p.data.at ? { p_now: p.data.at } : {}) }, "Couldn't evaluate.");
  if (!r.ok) return r;
  if (!p.data.dryRun) revalidatePath(`/campaign-studio/follow-ups/${p.data.id}`);
  return ok(r.data);
}

/** Manual approval of ONE due step for ONE customer (simulated). */
export async function claimStepAction(input: unknown): Promise<Result<{ status: string; reason?: string }>> {
  const p = z.object({ sequenceId: uuid, enrolmentId: uuid, stepNo: z.number().int().min(1).max(5), claimKey: z.string().regex(/^[A-Za-z0-9_-]{8,100}$/) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Invalid request.");
  const a = await authorise("edit"); if (!a.ok) return a;
  const r = await rpc<{ status: string; reason?: string }>("nrr_followup_claim", { p_enrolment_id: p.data.enrolmentId, p_step_no: p.data.stepNo, p_claim_key: p.data.claimKey, p_simulate: true }, "Couldn't claim the step.");
  if (!r.ok) return r;
  revalidatePath(`/campaign-studio/follow-ups/${p.data.sequenceId}`); revalidatePath("/"); return ok(r.data);
}

/**
 * Send ONE due step to ONE customer now (manual mode), for real: the user claims it (every database check, the
 * dispatch switch, the approved version, duplicates), then the server sends it through Brevo from the client's
 * registered sender. Refused, with nothing sent, unless follow-up dispatch is enabled on the server and in the database.
 */
export async function sendFollowupStepLiveAction(input: unknown): Promise<Result<{ status: string; reason?: string }>> {
  const p = z.object({ sequenceId: uuid, enrolmentId: uuid, stepNo: z.number().int().min(1).max(5), claimKey: z.string().regex(/^[A-Za-z0-9_-]{8,100}$/) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Invalid request.");
  const a = await authorise("edit"); if (!a.ok) return a;
  const { liveConfig } = await import("@/lib/live/config");
  if (!liveConfig().followups) return fail("disabled", "Follow-up sending isn't switched on for this server. Nothing was sent.");
  const claim = await rpc<{ status: string; attempt_id?: string; duplicate?: boolean; reason?: string }>("nrr_followup_claim",
    { p_enrolment_id: p.data.enrolmentId, p_step_no: p.data.stepNo, p_claim_key: p.data.claimKey, p_simulate: false }, "Couldn't claim the step. Nothing was sent.");
  if (!claim.ok) return claim;
  revalidatePath(`/campaign-studio/follow-ups/${p.data.sequenceId}`); revalidatePath("/");
  if (claim.data.duplicate || claim.data.status !== "claimed" || !claim.data.attempt_id) return ok({ status: claim.data.status, reason: claim.data.reason });
  const { dispatchFollowupAttempt } = await import("@/lib/live/dispatch");
  const { serviceDb } = await import("@/lib/live/service-db");
  const out = await dispatchFollowupAttempt(claim.data.attempt_id, { db: serviceDb() });
  return ok({ status: out.status, reason: out.reason });
}

/** Run the local worker once for one client (simulation only). */
export async function runWorkerAction(input: unknown): Promise<Result<WorkerReport>> {
  const p = z.object({ clientId: uuid }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Invalid request.");
  const a = await authorise("edit"); if (!a.ok) return a;
  const report = await runFollowupWorker(await db(), { clientId: p.data.clientId, maxClaims: 200 });
  revalidatePath("/campaign-studio/follow-ups"); revalidatePath("/");
  return ok(report);
}

// ============================================================ alert preferences
export async function saveAlertPreferencesAction(input: unknown): Promise<Result> {
  const p = z.object({ sms_reply: z.boolean(), high_intent: z.boolean(), callback: z.boolean(), urgent_review: z.boolean(), handover_issue: z.boolean(), send_failed: z.boolean(),
    device_problem: z.boolean().optional(), campaign_failed: z.boolean().optional(), daily_summary: z.boolean().optional(),
    quiet_start_hour: z.number().int().min(0).max(23).nullable().optional(), quiet_end_hour: z.number().int().min(0).max(23).nullable().optional() }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Invalid preferences.");
  const a = await authorise("view"); if (!a.ok) return a;
  const { error } = await (await db()).from("nrr_alert_preferences").upsert({ user_id: a.userId, ...p.data, updated_at: new Date().toISOString() });
  if (error) return dbFail(error, "Couldn't save your alert settings.");
  revalidatePath("/settings"); return ok(undefined);
}

// ============================================================ live (disabled unless every switch is on)
/** Send an approved reply for real: the user claims it (database checks), then the server dispatches it. */
export async function sendReplyLiveAction(input: unknown): Promise<Result<{ status: string; reason?: string }>> {
  const p = z.object({ draftId: uuid, version: z.number().int().min(1), conversationId: uuid, channel: z.enum(["email", "sms"]), idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{8,100}$/) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Invalid request.");
  const a = await authorise("edit"); if (!a.ok) return a;
  const { liveConfig, emailReadiness, smsReadiness } = await import("@/lib/live/config");
  const cfg = liveConfig();
  const missing = p.data.channel === "email" ? emailReadiness(cfg) : smsReadiness(cfg);
  if (missing.length) return fail("disabled", `Live ${p.data.channel === "email" ? "email" : "SMS"} replies aren't available: ${missing[0]}`);
  const claim = await rpc<{ status: string; duplicate?: boolean; message?: string }>("nrr_reply_send",
    { p_draft_id: p.data.draftId, p_version: p.data.version, p_idempotency_key: p.data.idempotencyKey, p_simulate: false }, "Couldn't claim the reply.");
  if (!claim.ok) return claim;
  if (claim.data.status === "blocked") { refresh(p.data.conversationId); return fail("stale", claim.data.message ?? "Approve the reply again."); }
  if (claim.data.duplicate) { refresh(p.data.conversationId); return ok({ status: claim.data.status }); }
  const { dispatchReply } = await import("@/lib/live/dispatch");
  const { serviceDb } = await import("@/lib/live/service-db");
  const out = await dispatchReply(p.data.draftId, { db: serviceDb() });
  refresh(p.data.conversationId);
  return ok({ status: out.status, reason: out.reason });
}

/** Run NRR 09C for the configured phone and record the result (a check, not a send). */
export async function recheckPhoneAction(): Promise<Result<{ ok: boolean; reason?: string; state?: import("@/lib/sms/gateway-state").GatewayState }>> {
  const a = await authorise("edit"); if (!a.ok) return a;
  const { runPresendCheck } = await import("@/lib/live/dispatch");
  const { serviceDb } = await import("@/lib/live/service-db");
  const r = await runPresendCheck({ db: serviceDb() });
  revalidatePath("/settings/integrations");
  return ok(r);
}

export async function reconcileReplyAction(input: unknown): Promise<Result> {
  const p = z.object({ draftId: uuid, conversationId: uuid, result: z.enum(["sent", "not_sent"]), note: z.string().trim().min(5).max(500) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Choose sent or not sent and say how you checked.");
  const a = await authorise("admin"); if (!a.ok) return a;
  const r = await rpc("nrr_reply_reconcile", { p_draft_id: p.data.draftId, p_result: p.data.result, p_note: p.data.note }, "Couldn't reconcile.");
  if (!r.ok) return r;
  refresh(p.data.conversationId); return ok(undefined);
}

/**
 * Owner/admin: re-read the ORIGINAL Make execution of an uncertain email reply now
 * (read-only; never runs NRR 13 again, never resends; counts toward the bound).
 */
export async function recheckReplyAction(input: unknown): Promise<Result<{ confirmed: boolean; message: string }>> {
  const p = z.object({ draftId: uuid, conversationId: uuid }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Invalid request.");
  const a = await authorise("admin"); if (!a.ok) return a;
  // Row Level Security: only a reply of a client this person can see is found.
  const { data: x } = await (await db()).from("nrr_reply_dispatches").select("id").eq("draft_id", p.data.draftId).eq("status", "uncertain").eq("provider", "m365").maybeSingle();
  if (!x) return fail("not_found", "There's no uncertain email reply to recheck.");
  const { runReplyRecheck } = await import("@/lib/live/reply-recheck");
  const { serviceDb } = await import("@/lib/live/service-db");
  const r = await runReplyRecheck(serviceDb(), { dispatchId: x.id, trigger: "manual" });
  refresh(p.data.conversationId);
  if (!r.acquired) return fail("busy", r.errors[0] ?? "Another recheck is running. Try again in a minute.");
  if (r.checked === 0) return ok({ confirmed: false, message: "Nothing to recheck: paused, no Make execution recorded, or the six checks are used up. Check Sent Items and reconcile." });
  return ok(r.confirmed ? { confirmed: true, message: "Confirmed as sent from the original Make execution." }
    : { confirmed: false, message: r.notSentReported ? "Make reports nothing was sent; please confirm in Sent Items and reconcile." : "Still not confirmed. It stays uncertain." });
}

/** Deliver a confirmed handover to the client's VERIFIED address through NRR 13. */
export async function deliverHandoverAction(input: unknown): Promise<Result<{ status: string; reason?: string }>> {
  const p = z.object({ handoverId: uuid, conversationId: uuid }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Invalid request.");
  const a = await authorise("edit"); if (!a.ok) return a;
  const { liveConfig } = await import("@/lib/live/config");
  if (!liveConfig().handover) return fail("disabled", "Handover delivery isn't enabled on this server. The handover stays recorded as simulated.");
  const { randomUUID } = await import("node:crypto");
  const begin = await rpc<Parameters<typeof import("@/lib/live/dispatch").deliverHandover>[0]>("nrr_handover_delivery_begin", { p_handover_id: p.data.handoverId, p_request_id: randomUUID() }, "Couldn't start delivery.");
  if (!begin.ok) return begin;
  const { deliverHandover } = await import("@/lib/live/dispatch");
  const { serviceDb } = await import("@/lib/live/service-db");
  const out = await deliverHandover(begin.data, { db: serviceDb() });
  refresh(p.data.conversationId);
  return ok({ status: out.status, reason: out.reason });
}
