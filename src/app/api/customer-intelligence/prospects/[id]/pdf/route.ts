/* eslint-disable @typescript-eslint/no-explicit-any */
import { getStaffAccess } from "@/lib/auth/staff";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/data/supabase-clients";
import { renderProspectPdf } from "@/lib/customer-intelligence/audit-pdf";
import { safeFileName } from "@/lib/revenue/csv";

/**
 * Prospect audit PDF (owner/admin only; RLS enforces it too). Built from the
 * stored analysis and scenarios, never from row data. Each download is logged
 * as an export, without content.
 */
export async function GET(_request: Request, ctx: RouteContext<"/api/customer-intelligence/prospects/[id]/pdf">): Promise<Response> {
  const { id } = await ctx.params;
  const access = await getStaffAccess();
  if (access.status !== "staff") return new Response("Not signed in", { status: 401 });
  if (access.staff.role !== "owner" && access.staff.role !== "admin") return new Response("Not permitted", { status: 403 });
  if (!isUuid(id)) return new Response("Not found", { status: 404 });
  const supabase: any = await createSupabaseServerClient();
  const { data: audit } = await supabase.from("nrr_prospect_audits").select("id, label, summary, analysed_at").eq("id", id).maybeSingle();
  if (!audit) return new Response("Not found", { status: 404 });
  if (!audit.summary) return new Response("Analyse the audit first.", { status: 409 });
  const { data: scenarios } = await supabase.from("nrr_revenue_scenarios").select("name, kind, inputs, results").eq("prospect_audit_id", id).order("created_at");
  const bytes = await renderProspectPdf({ label: audit.label, summary: audit.summary, generatedAt: audit.summary.generated_at ?? audit.analysed_at }, scenarios ?? []);
  await supabase.rpc("nrr_prospect_audit_log_event", { p_audit_id: id, p_action: "exported" });
  return new Response(Buffer.from(bytes), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${safeFileName(`audit-${audit.label}`, "pdf")}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
