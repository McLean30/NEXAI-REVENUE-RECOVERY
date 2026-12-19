"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getStaffAccess } from "@/lib/auth/staff";
import { IS_LIVE_MODE } from "@/lib/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/data/supabase-clients";
import { ATLAS_REQUEST_TYPES, type AtlasRequest, type AtlasResponse } from "@/lib/atlas/contract";
import { gatherAtlasFacts } from "@/lib/atlas/facts";
import { askAtlasProvider } from "@/lib/atlas/provider";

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

export async function askAtlasAction(input: unknown): Promise<Result<{ response: AtlasResponse; provider: "mock" | "make" }>> {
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
  const { error: qErr } = await supabase.from("nrr_atlas_messages").insert({
    conversation_id: conv.id, role: "operator", request_id: requestId, request_type: req.request_type, content: req.message,
  });
  if (qErr) return fail("error", "Couldn't save your question.");
  const facts = await gatherAtlasFacts(supabase, conv.client_id);
  const { provider, response } = await askAtlasProvider(req, facts);
  const { error: aErr } = await supabase.from("nrr_atlas_messages").insert({
    conversation_id: conv.id, role: "atlas", request_id: requestId, request_type: req.request_type, content: response.summary.slice(0, 4000),
    response, provider, simulation: true,
  });
  if (aErr) return fail("error", "Atlas answered but the answer couldn't be saved.");
  if (conv.title === "New conversation") {
    await supabase.from("nrr_atlas_conversations").update({ title: req.message.slice(0, 80) }).eq("id", conv.id);
  }
  revalidatePath("/atlas");
  return { ok: true, data: { response, provider } };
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
