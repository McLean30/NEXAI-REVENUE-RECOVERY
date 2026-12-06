import "server-only";
import { requireStaff } from "@/lib/auth/staff";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isUuid } from "./supabase-clients";
import { MARKETING_STATUSES, type MarketingStatus, type MarketingStatusCounts, type MarketingStatusRow } from "@/lib/contacts/marketing-status";

/** Customers per page on the Marketing eligibility screen. */
export const STATUS_PAGE_SIZE = 50;
/** Most customers one change can cover (matches the database limit). */
export const MAX_STATUS_SELECTION = 5000;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function db(): Promise<any> {
  await requireStaff();
  return createSupabaseServerClient();
}

const missing = (e: { code?: string } | null) => ["PGRST202", "PGRST204", "42883", "42703"].includes(e?.code ?? "");

export const parseStatus = (v: string): MarketingStatus | null => ((MARKETING_STATUSES as readonly string[]).includes(v) ? (v as MarketingStatus) : null);

/** "not_ready" until the simple-eligibility database update is applied. */
export async function getMarketingStatusPage(clientId: string, opts: { status: MarketingStatus | null; search: string; page: number }):
  Promise<{ rows: MarketingStatusRow[]; total: number; counts: MarketingStatusCounts } | "not_ready"> {
  const empty = { total: 0, eligible: 0, not_eligible: 0, needs_review: 0, suppressed: 0, test_inboxes: 0 };
  if (!isUuid(clientId)) return { rows: [], total: 0, counts: empty };
  const supabase = await db();
  const from = (opts.page - 1) * STATUS_PAGE_SIZE;
  const [list, counts] = await Promise.all([
    supabase.rpc("nrr_marketing_status_list", { p_client_id: clientId, p_status: opts.status, p_search: opts.search || null }, { count: "exact" })
      .range(from, from + STATUS_PAGE_SIZE - 1),
    supabase.rpc("nrr_marketing_status_counts", { p_client_id: clientId }),
  ]);
  if (missing(list.error) || missing(counts.error)) return "not_ready";
  if (list.error || counts.error) throw new Error("Unable to load marketing eligibility.");
  return { rows: (list.data ?? []) as MarketingStatusRow[], total: list.count ?? 0, counts: { ...empty, ...(counts.data as object) } };
}
