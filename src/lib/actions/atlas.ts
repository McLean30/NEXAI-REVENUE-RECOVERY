"use server";

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getStaffAccess } from "@/lib/auth/staff";
import { IS_LIVE_MODE } from "@/lib/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/data/supabase-clients";
import { ATLAS_REQUEST_TYPES, type AtlasRequest, type AtlasResponse } from "@/lib/atlas/contract";
import { fitSnapshot, gatherAtlasFacts } from "@/lib/atlas/facts";
import { EXECUTION_REGISTRATION_GRACE_MS, askAtlasMock, atlasFallback, atlasMakeEnabled, atlasScenarioId, awaitAtlasExecution, startAtlasExecution, type AtlasRunStep } from "@/lib/atlas/provider";

/*
 * Atlas actions. The server sets every trusted ID: the operator from the
 * session, the client from the conversation (never from the browser). Atlas
 * only advises — nothing here sends, approves, suppresses or changes records
 * other than storing the conversation itself.
 */

type Result<T> = { ok: true; data: T } | { ok: false; code: string; message: string };
const fail = (code: string, message: string): { ok: false; code: string; message: string } => ({ ok: false, code, message });

async function session() {
  if (!IS_LIVE_MODE) return fail("error", "Supabase is not configured.");
  const access = await getStaffAccess();
  if (access.status === "unauthenticated") return fail("unauthenticated", "Your session has expired. Please sign in again.");
  if (access.status === "not_staff") return fail("forbidden", "Your account doesn't have access to Revenue Recovery.");
  return { ok: true as const, staff: access.staff };
}

const notReady = (e: { code?: string } | null) => e?.code === "42P01" || e?.code === "PGRST205";

export async function startAtlasConversationAction(clientId: unknown): Promise<Result<{ id: string }>> {
  const s = await session();
  if (!s.ok) return s;
  if (clientId !== null && (typeof clientId !== "string" || !isUuid(clientId))) return fail("invalid", "Choose a client.");
  const isAdmin = s.staff.role === "owner" || s.staff.role === "admin";
  if (clientId === null && !isAdmin) return fail("forbidden", "Only owners and admins can ask about all clients at once.");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const supabase = (await createSupabaseServerClient()) as any;
  const { data, error } = await supabase.from("nrr_atlas_conversations").insert({ client_id: clientId, operator_id: s.staff.userId }).select("id").single();
  if (error) {
    if (notReady(error)) return fail("not_ready", "Atlas isn't set up in this database yet.");
    if (error.code === "42501") return fail("forbidden", "You can't start a conversation for that client.");
    return fail("error", "Couldn't start a conversation.");
  }
  revalidatePath("/atlas");
  return { ok: true, data: { id: data.id } };
}

const askSchema = z.object({
  conversationId: z.string().refine(isUuid),
  message: z.string().trim().min(1).max(2000),
  requestType: z.enum(ATLAS_REQUEST_TYPES),
  campaignId: z.string().refine(isUuid).nullable().optional(),
  customerId: z.string().refine(isUuid).nullable().optional(),
}).strict();

export type AskResult =
  | { status: "answered"; response: AtlasResponse; provider: "mock" | "make" }
  /** Atlas is still working: check again with checkAtlasRunAction(requestId). Nothing is re-run. */
  | { status: "pending"; requestId: string };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function saveAnswer(supabase: any, req: AtlasRequest, response: AtlasResponse, provider: "mock" | "make") {
  const { error } = await supabase.from("nrr_atlas_messages").insert({
    conversation_id: req.conversation_id, role: "atlas", request_id: req.request_id, request_type: req.request_type,
    content: response.summary.slice(0, 4000), response, provider, simulation: req.simulation_mode,
  });
  return !error || error.code === "23505"; // already saved by an earlier check
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function settle(supabase: any, req: AtlasRequest, step: AtlasRunStep): Promise<Result<AskResult>> {
  if (step.state === "pending") {
    await supabase.from("nrr_atlas_runs").update({ last_polled_at: new Date().toISOString() }).eq("request_id", req.request_id);
    return { ok: true, data: { status: "pending", requestId: req.request_id } };
  }
  if (step.state === "uncertain") {
    await supabase.from("nrr_atlas_runs").update({ status: "uncertain", error: { reason: step.reason } }).eq("request_id", req.request_id);
    return fail("uncertain", "Atlas may or may not have started. It won't be run again automatically — ask again in a minute if no answer appears.");
  }
  if (!(await saveAnswer(supabase, req, step.response, step.provider))) return fail("error", "Atlas answered but the answer couldn't be saved.");
  await supabase.from("nrr_atlas_runs").update({ status: step.state === "answered" ? "completed" : "failed", ...(step.state === "fallback" ? { error: { reason: step.reason } } : {}) }).eq("request_id", req.request_id);
  revalidatePath("/atlas");
  return { ok: true, data: { status: "answered", response: step.response, provider: step.provider } };
}

/** How long one "check for the answer" call keeps checking Make before returning (the page checks again automatically). */
const CHECK_WAIT_MS = 12_000;

export async function askAtlasAction(input: unknown): Promise<Result<AskResult>> {
  const s = await session();
  if (!s.ok) return s;
  const p = askSchema.safeParse(input);
  if (!p.success) return fail("invalid", "Type a question or choose a quick action.");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const supabase = (await createSupabaseServerClient()) as any;
  // RLS: only the operator's own conversation, for a client they can still see.
  const { data: conv, error: convErr } = await supabase.from("nrr_atlas_conversations").select("id, client_id, title").eq("id", p.data.conversationId).maybeSingle();
  if (convErr && notReady(convErr)) return fail("not_ready", "Atlas isn't set up in this database yet.");
  if (!conv) return fail("not_found", "Conversation not found.");
  const useMake = atlasMakeEnabled();
  const requestId = randomUUID();
  const req: AtlasRequest = {
    request_id: requestId,
    conversation_id: conv.id,
    operator_id: s.staff.userId,
    client_id: conv.client_id,
    campaign_id: p.data.campaignId ?? null,
    customer_id: p.data.customerId ?? null,
    request_type: p.data.requestType,
    message: p.data.message,
    simulation_mode: true,
  };
  // Facts are read as this operator (Row Level Security), before anything is started.
  // Explaining one record: the id travels in the message; it is read through RLS like everything else.
  const focusId = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.exec(p.data.message)?.[0] ?? null;
  const facts = fitSnapshot(await gatherAtlasFacts(supabase, conv.client_id, new Date(), {
    opportunityId: p.data.requestType === "explain_opportunity" ? focusId : null,
    contactId: p.data.requestType === "explain_customer" ? (p.data.customerId ?? focusId) : null,
  }));
  const toolToken = useMake ? randomBytes(32).toString("base64url") : undefined;
  if (useMake) {
    // Record the run BEFORE starting it: one active run per conversation, so a double click or a retry can't start a second execution.
    // The specialist tools can read this request's facts snapshot with the token (only its hash is stored).
    const { error: runErr } = await supabase.from("nrr_atlas_runs").insert({
      request_id: requestId, conversation_id: conv.id, operator_id: s.staff.userId, scenario_id: atlasScenarioId(),
      facts, tool_token_sha256: createHash("sha256").update(toolToken!).digest("hex"),
    });
    if (runErr) return fail(runErr.code === "23505" ? "busy" : "error", runErr.code === "23505" ? "Atlas is still working on your previous question in this conversation." : "Couldn't start Atlas.");
  }
  const { error: qErr } = await supabase.from("nrr_atlas_messages").insert({
    conversation_id: conv.id, role: "operator", request_id: requestId, request_type: req.request_type, content: req.message,
  });
  if (qErr) return fail("error", "Couldn't save your question.");
  if (conv.title === "New conversation") {
    await supabase.from("nrr_atlas_conversations").update({ title: req.message.slice(0, 80) }).eq("id", conv.id);
  }
  if (!useMake) {
    const { provider, response } = askAtlasMock(req, facts);
    if (!(await saveAnswer(supabase, req, response, provider))) return fail("error", "Atlas answered but the answer couldn't be saved.");
    revalidatePath("/atlas");
    return { ok: true, data: { status: "answered", response, provider } };
  }
  const run = await startAtlasExecution(req, { toolToken });
  if (run.kind === "uncertain") return settle(supabase, req, { state: "uncertain", reason: run.reason });
  if (run.kind === "not_started") {
    if (run.reason === "already_running") {
      await supabase.from("nrr_atlas_runs").update({ status: "failed", error: { reason: run.reason } }).eq("request_id", requestId);
      return fail("busy", "Atlas is busy with another request. Please ask again in a moment.");
    }
    return settle(supabase, req, atlasFallback(req, facts, run.reason));
  }
  await supabase.from("nrr_atlas_runs").update({ status: "pending", execution_id: run.executionId }).eq("request_id", requestId);
  return settle(supabase, req, await awaitAtlasExecution(run.executionId, req, facts, { notFoundGraceUntil: Date.now() + EXECUTION_REGISTRATION_GRACE_MS }));
}

/** Fetch the result of a slow Atlas run. Only reads the existing execution; never starts another. */
export async function checkAtlasRunAction(requestId: unknown): Promise<Result<AskResult>> {
  const s = await session();
  if (!s.ok) return s;
  if (typeof requestId !== "string" || !isUuid(requestId)) return fail("invalid", "Invalid request.");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const supabase = (await createSupabaseServerClient()) as any;
  const { data: run } = await supabase.from("nrr_atlas_runs").select("request_id, conversation_id, client_id, execution_id, status, started_at, facts").eq("request_id", requestId).maybeSingle();
  if (!run) return fail("not_found", "That request wasn't found.");
  if (run.status === "completed" || run.status === "failed") return fail("finished", "This answer is already in the conversation.");
  if (!run.execution_id) return fail("uncertain", "Atlas may or may not have started this request, so there's nothing to check. Ask again if no answer appears.");
  const { data: q } = await supabase.from("nrr_atlas_messages").select("request_type, content").eq("request_id", requestId).eq("role", "operator").maybeSingle();
  if (!q) return fail("not_found", "That request wasn't found.");
  const req: AtlasRequest = {
    request_id: run.request_id, conversation_id: run.conversation_id, operator_id: s.staff.userId, client_id: run.client_id,
    campaign_id: null, customer_id: null, request_type: q.request_type, message: q.content, simulation_mode: true,
  };
  // The facts snapshot taken when the question was asked: the same figures Atlas was given,
  // and no second round of database reads on every check. Gathered again only if missing.
  const facts = (run.facts && typeof run.facts === "object" && run.facts.scope ? run.facts : null) ?? await gatherAtlasFacts(supabase, run.client_id);
  const startedMs = run.started_at ? Date.parse(run.started_at) : NaN;
  return settle(supabase, req, await awaitAtlasExecution(run.execution_id, req, facts, { waitMs: CHECK_WAIT_MS,
    notFoundGraceUntil: Number.isFinite(startedMs) ? startedMs + EXECUTION_REGISTRATION_GRACE_MS : undefined }));
}

export async function archiveAtlasConversationAction(id: unknown): Promise<Result<null>> {
  const s = await session();
  if (!s.ok) return s;
  if (typeof id !== "string" || !isUuid(id)) return fail("invalid", "Invalid conversation.");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const supabase = (await createSupabaseServerClient()) as any;
  const { error } = await supabase.from("nrr_atlas_conversations").update({ archived_at: new Date().toISOString() }).eq("id", id);
  if (error) return fail("error", "Couldn't archive the conversation.");
  revalidatePath("/atlas");
  return { ok: true, data: null };
}
