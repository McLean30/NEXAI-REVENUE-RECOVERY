import "server-only";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { cache } from "react";
import { requireStaff } from "@/lib/auth/staff";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/*
 * One financial system. Once the Revenue Intelligence ledger exists in the
 * database, every revenue and commission figure in the app comes from it
 * (verified, attributed payments and the commission ledger). The legacy
 * Revenue & Commissions entries are shown only as labelled, read-only
 * history and are never added to these totals.
 */

export interface LedgerTotals {
  clientId: string;
  recoveredPence: number;
  /** Owner/admin only; null for other roles. */
  commissionEarnedPence: number | null;
  commissionReceivedPence: number | null;
  commissionOutstandingPence: number | null;
}

const missing = (e: { code?: string } | null) => e?.code === "42P01" || e?.code === "PGRST205" || e?.code === "42883" || e?.code === "PGRST202";

/** Per-client ledger totals, or "not_ready" while the Revenue Intelligence migrations aren't applied (the legacy page stays in charge). */
export const getLedgerTotals = cache(async (): Promise<LedgerTotals[] | "not_ready"> => {
  await requireStaff();
  const supabase: any = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("nrr_revenue_ledger_totals");
  if (missing(error)) return "not_ready";
  if (error) throw new Error("Unable to load revenue totals.");
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  return (data ?? []).map((r: any) => ({
    clientId: r.client_id, recoveredPence: Number(r.recovered_pence ?? 0), commissionEarnedPence: num(r.commission_earned_pence),
    commissionReceivedPence: num(r.commission_received_pence), commissionOutstandingPence: num(r.commission_outstanding_pence),
  }));
});

export async function revenueLedgerActive(): Promise<boolean> {
  return (await getLedgerTotals().catch(() => "not_ready" as const)) !== "not_ready";
}
