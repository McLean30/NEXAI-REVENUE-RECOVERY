import "server-only";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { getStaffAccess } from "@/lib/auth/staff";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isUuid } from "./supabase-clients";
import type { ReportSnapshot } from "@/lib/revenue/report-metrics";

export interface DownloadableReport {
  id: string;
  kind: string;
  version: number;
  status: string;
  approvedAt: string | null;
  pdfSha256: string | null;
  clientName: string | null;
  periodStart: string;
  periodEnd: string;
  snapshot: ReportSnapshot;
}

/** Load a report for download as the signed-in user (RLS decides visibility). */
export async function loadReportForDownload(id: string): Promise<{ ok: true; report: DownloadableReport } | { ok: false; status: number; message: string }> {
  const access = await getStaffAccess();
  if (access.status !== "staff") return { ok: false, status: 401, message: "Not signed in" };
  if (!isUuid(id)) return { ok: false, status: 404, message: "Not found" };
  const supabase: any = await createSupabaseServerClient();
  const { data, error } = await supabase.from("nrr_reports").select("id, kind, version, status, approved_at, pdf_sha256, period_start, period_end, snapshot, nrr_clients(business_name)").eq("id", id).maybeSingle();
  if (error || !data) return { ok: false, status: 404, message: "Not found" };
  if (!data.snapshot) return { ok: false, status: 409, message: "This report has no figures (generation failed)." };
  return {
    ok: true,
    report: {
      id: data.id, kind: data.kind, version: data.version, status: data.status, approvedAt: data.approved_at, pdfSha256: data.pdf_sha256,
      clientName: data.nrr_clients?.business_name ?? null, periodStart: data.period_start, periodEnd: data.period_end, snapshot: data.snapshot,
    },
  };
}

export async function recordPdfFingerprint(id: string, sha256: string): Promise<void> {
  const supabase: any = await createSupabaseServerClient();
  await supabase.rpc("nrr_report_set_pdf_hash", { p_report_id: id, p_sha256: sha256 });
}
