import "server-only";
import { canDeleteClients, requireStaff } from "@/lib/auth/staff";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isUuid } from "./supabase-clients";

/** The client's campaign sender (RLS: staff with access to the client). "not_ready" until the delivery database update. */
export async function getClientSender(clientId: string): Promise<{ name: string | null; email: string | null; canManage: boolean } | "not_ready" | null> {
  const staff = await requireStaff();
  if (!isUuid(clientId)) return null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const supabase = (await createSupabaseServerClient()) as any;
  const { data, error } = await supabase.from("nrr_clients").select("sender_name, sender_email").eq("id", clientId).maybeSingle();
  if (error) return ["42703", "PGRST204"].includes(error.code) ? "not_ready" : null;
  if (!data) return null;
  return { name: data.sender_name ?? null, email: data.sender_email ?? null, canManage: canDeleteClients(staff.role) };
}
