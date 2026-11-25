import "server-only";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { requireStaff } from "@/lib/auth/staff";
import type { ActivityEvent, Client } from "@/lib/types/domain";
import { activityFromAuditRow, clientFromRow } from "./client-mapper";

/**
 * Server-side reads of Revenue Recovery client data. Every call re-checks
 * staff membership and runs as the signed-in user, so Row Level Security
 * decides which clients are returned. Ids from the URL are only ever used as
 * filters — never as proof of access.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value: string) => UUID_RE.test(value);

export async function listClients(): Promise<Client[]> {
  await requireStaff();
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.from("nrr_clients").select("*").order("created_at", { ascending: false });
  if (error) throw new Error("Unable to load clients.");
  return data.map(clientFromRow);
}

/** Returns null when the client doesn't exist OR the user may not see it. */
export async function getClient(id: string): Promise<Client | null> {
  await requireStaff();
  if (!isUuid(id)) return null;
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.from("nrr_clients").select("*").eq("id", id).maybeSingle();
  if (error) throw new Error("Unable to load this client.");
  return data ? clientFromRow(data) : null;
}

export async function listClientActivity(clientId: string, limit = 25): Promise<ActivityEvent[]> {
  await requireStaff();
  if (!isUuid(clientId)) return [];
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from("nrr_audit_events")
    .select("*")
    .eq("client_id", clientId)
    .eq("entity", "client")
    .order("occurred_at", { ascending: false })
    .limit(limit);
  if (error) throw new Error("Unable to load client activity.");
  return data.map(activityFromAuditRow);
}
