import { createHash } from "node:crypto";
import { loadReportForDownload, recordPdfFingerprint } from "@/lib/data/report-download";
import { renderReportPdf } from "@/lib/revenue/report-pdf";
import { renderAuditReportPdf, type AuditSnapshot } from "@/lib/customer-intelligence/audit-pdf";
import { safeFileName } from "@/lib/revenue/csv";

/**
 * Report PDF, rendered on the server from the stored snapshot. Only people
 * who can see the report (RLS) can download it. Approved reports record the
 * PDF's SHA-256 the first time it is produced; because rendering is
 * deterministic, later downloads produce the same file.
 */
export async function GET(_request: Request, ctx: RouteContext<"/api/revenue-intelligence/reports/[id]/pdf">): Promise<Response> {
  const { id } = await ctx.params;
  const loaded = await loadReportForDownload(id);
  if (!loaded.ok) return new Response(loaded.message, { status: loaded.status });
  const r = loaded.report;
  const bytes = r.kind === "database_audit"
    ? await renderAuditReportPdf(r.snapshot as unknown as AuditSnapshot, { version: r.version, status: r.status, approvedAt: r.approvedAt })
    : await renderReportPdf(r.snapshot, { kind: r.kind, version: r.version, status: r.status, approvedAt: r.approvedAt });
  const sha = createHash("sha256").update(bytes).digest("hex");
  if ((r.status === "approved" || r.status === "distributed") && !r.pdfSha256) await recordPdfFingerprint(r.id, sha);
  const name = safeFileName(`${r.clientName ?? "internal"}-${r.kind}-${r.periodStart}-v${r.version}${r.status === "approved" || r.status === "distributed" ? "" : "-draft"}`, "pdf");
  return new Response(Buffer.from(bytes), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${name}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Report-Sha256": sha,
      ...(r.pdfSha256 && r.pdfSha256 !== sha ? { "X-Report-Fingerprint-Mismatch": "true" } : {}),
    },
  });
}
