import "server-only";
import { listClients, isUuid } from "@/lib/data/supabase-clients";

export const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;

/**
 * The client the page is about: the one in ?client= when the user can see
 * it, otherwise the first active client they can see (null when none).
 */
export async function resolveClient(param: string | string[] | undefined) {
  const clients = (await listClients()).filter((c) => c.status !== "archived").map((c) => ({ id: c.id, name: c.businessName }));
  clients.sort((a, b) => a.name.localeCompare(b.name));
  const wanted = one(param);
  const chosen = wanted && isUuid(wanted) ? clients.find((c) => c.id === wanted) ?? null : null;
  return { clients, client: chosen ?? clients[0] ?? null };
}
