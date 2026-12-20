import { getStaffAccess } from "@/lib/auth/staff";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/data/supabase-clients";
import { isIsoDate } from "@/lib/revenue/dates";
import { penceForCsv, safeFileName, toCsv } from "@/lib/revenue/csv";
import { COMMISSION_KIND_LABELS } from "@/lib/revenue/labels";

/**
 * Commission statement as CSV (owner/admin). Runs as the signed-in user; the
 * database function refuses anyone else. Cells are formula-safe. Nothing is
 * stored or sent: the file is generated for this download only.
 */
export async function GET(request: Request): Promise<Response> {
  const access = await getStaffAccess();
  if (access.status !== "staff") return new Response("Not signed in", { status: 401 });
  if (access.staff.role !== "owner" && access.staff.role !== "admin") return new Response("Owners and admins only", { status: 403 });
  const url = new URL(request.url);
  const client = url.searchParams.get("client") ?? "";
  const from = url.searchParams.get("from") ?? "";
  const to = url.searchParams.get("to") ?? "";
  if (!isUuid(client) || !isIsoDate(from) || !isIsoDate(to) || to < from) return new Response("Invalid request", { status: 400 });
  const supabase = await createSupabaseServerClient();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabase as any).rpc("nrr_commission_statement", { p_client_id: client, p_from: from, p_to: to });
  if (error) return new Response(error.code === "42501" ? "Not permitted" : "Unable to build the statement", { status: error.code === "42501" ? 403 : 500 });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: cl } = await (supabase as any).from("nrr_clients").select("business_name").eq("id", client).maybeSingle();
  const s = data as Record<string, number> & { entries: { effective_on: string; due_on: string | null; kind: string; amount_pence: number; bps: number | null; base_pence: number | null; reference: string | null; note: string | null }[] };
  const summary: [string, string][] = [
    ["Opening balance", penceForCsv(s.opening_balance_pence)], ["Commission earned", penceForCsv(s.commission_earned_pence)],
    ["Refund adjustments", penceForCsv(s.refund_adjustments_pence)], ["Corrections", penceForCsv(s.corrections_pence)],
    ["Running charges", penceForCsv(s.running_charges_pence)], ["Setup charges", penceForCsv(s.setup_charges_pence)],
    ["Received", penceForCsv(s.received_pence)], ["Credits and write-offs", penceForCsv(s.credits_pence)], ["Closing balance", penceForCsv(s.closing_balance_pence)],
  ];
  const rows: unknown[][] = [
    ["Client", cl?.business_name ?? "", "", "", "", "", ""], ["Period", `${from} to ${to}`, "", "", "", "", ""], ["Amounts", "GBP", "", "", "", "", ""],
    ...summary.map(([k, v]) => [k, v, "", "", "", "", ""]),
    ["", "", "", "", "", "", ""],
    ["Date", "Due", "Entry", "Amount (GBP)", "Rate", "On revenue (GBP)", "Reference / note"],
    ...(s.entries ?? []).map((e) => [e.effective_on, e.due_on ?? "", COMMISSION_KIND_LABELS[e.kind] ?? e.kind, penceForCsv(e.amount_pence), e.bps === null ? "" : `${e.bps / 100}%`, penceForCsv(e.base_pence), [e.reference, e.note].filter(Boolean).join(" — ")]),
  ];
  const csv = toCsv(["Commission statement", "", "", "", "", "", ""], rows);
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${safeFileName(`statement-${cl?.business_name ?? "client"}-${from}-${to}`, "csv")}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
