import { loadReportForDownload } from "@/lib/data/report-download";
import { reportCsv } from "@/lib/revenue/report-csv";
import { safeFileName } from "@/lib/revenue/csv";

/** Report figures as CSV, from the stored snapshot. Formula-safe; authorised by RLS. */
export async function GET(_request: Request, ctx: RouteContext<"/api/revenue-intelligence/reports/[id]/csv">): Promise<Response> {
  const { id } = await ctx.params;
  const loaded = await loadReportForDownload(id);
  if (!loaded.ok) return new Response(loaded.message, { status: loaded.status });
  const r = loaded.report;
  if (r.kind === "database_audit") return new Response("Database audit reports are available as PDF only.", { status: 409 });
  return new Response(reportCsv(r.snapshot, { kind: r.kind, version: r.version, status: r.status }), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${safeFileName(`${r.clientName ?? "internal"}-${r.kind}-${r.periodStart}-v${r.version}`, "csv")}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
