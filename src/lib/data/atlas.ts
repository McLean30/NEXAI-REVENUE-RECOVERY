import "server-only";
import { requireStaff } from "@/lib/auth/staff";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isUuid } from "./supabase-clients";
import { atlasResponseSchema, type AtlasResponse } from "@/lib/atlas/contract";

export interface AtlasConversationSummary { id: string; clientId: string | null; title: string; updatedAt: string }
export interface AtlasMessageView {
  id: string;
  role: "operator" | "atlas";
  content: string;
  createdAt: string;
  provider: "mock" | "make" | null;
  response: AtlasResponse | null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function db(): Promise<any> {
  await requireStaff();
  return createSupabaseServerClient();
}
const missing = (e: { code?: string } | null) => e?.code === "42P01" || e?.code === "PGRST205";

/** The signed-in operator's own conversations (RLS). */
export async function listAtlasConversations(): Promise<AtlasConversationSummary[] | "not_ready"> {
  const supabase = await db();
  const { data, error } = await supabase.from("nrr_atlas_conversations").select("id, client_id, title, updated_at").is("archived_at", null).order("updated_at", { ascending: false }).limit(50);
  if (missing(error)) return "not_ready";
  if (error) throw new Error("Unable to load Atlas conversations.");
  return (data ?? []).map((c: { id: string; client_id: string | null; title: string; updated_at: string }) => ({ id: c.id, clientId: c.client_id, title: c.title, updatedAt: c.updated_at }));
}

export async function getAtlasMessages(conversationId: string): Promise<AtlasMessageView[]> {
  if (!isUuid(conversationId)) return [];
  const supabase = await db();
  const { data, error } = await supabase.from("nrr_atlas_messages").select("id, role, content, created_at, provider, response").eq("conversation_id", conversationId).order("created_at").limit(200);
  if (error) return [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (data ?? []).map((m: any) => {
    const parsed = m.response ? atlasResponseSchema.safeParse(m.response) : null;
    return { id: m.id, role: m.role, content: m.content, createdAt: m.created_at, provider: m.provider, response: parsed?.success ? parsed.data : null };
  });
}

/**
 * A request in this conversation that Atlas is still working on (started in the last
 * 15 minutes, no answer yet), so the page can keep checking for it after a reload or
 * after navigating away. Only ever read; the request is never started again.
 */
export async function getPendingAtlasRun(conversationId: string): Promise<string | null> {
  if (!isUuid(conversationId)) return null;
  await requireStaff();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const supabase = (await createSupabaseServerClient()) as any;
  const since = new Date(Date.now() - 15 * 60_000).toISOString();
  const { data, error } = await supabase.from("nrr_atlas_runs").select("request_id").eq("conversation_id", conversationId)
    .eq("status", "pending").not("execution_id", "is", null).gte("started_at", since).order("started_at", { ascending: false }).limit(1);
  if (error) return null;
  return (data?.[0]?.request_id as string | undefined) ?? null;
}
