import "server-only";
import { PDFDocument, StandardFonts, type PDFPage } from "pdf-lib";
import { A4, AMBER, M, NAVY, SLATE, barChart, heading, newPage, para, pdfSafe, table, tiles, type Ctx } from "./pdf-kit";

export { pdfSafe } from "./pdf-kit";
import { formatMoney } from "./money";
import { formatBusinessDate, formatPeriod } from "./dates";
import {
  RATE_ROWS, REPORT_KIND_LABELS, SOURCE_LABELS, compare, rateOf, executiveSummary, formatMultiple, formatRate, rateExplanation, type ReportSnapshot,
} from "./report-metrics";

/*
 * Server-side, deterministic PDF for a report snapshot. The same snapshot
 * always produces the same bytes (fixed metadata dates taken from the
 * snapshot), so an approved report's PDF fingerprint can be recorded and
 * checked. Client reports never include internal costs, margins,
 * discrepancies or other clients' data: those parts of the snapshot are not
 * read for audience "client".
 */

const n = (v: number | null | undefined) => (v === null || v === undefined ? "Not recorded" : v.toLocaleString("en-GB"));

export interface RenderOptions {
  kind: string;
  version: number;
  status: string;
  approvedAt?: string | null;
}

/** Render the report. Returns the PDF bytes. */
export async function renderReportPdf(s: ReportSnapshot, opts: RenderOptions): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const fixed = new Date(s.generated_at);
  doc.setTitle(pdfSafe(`${REPORT_KIND_LABELS[opts.kind] ?? "Report"} - ${s.client?.name ?? "All clients"} - ${formatPeriod(s.period.from, s.period.to)}`));
  doc.setAuthor("Nexai Revenue Recovery");
  doc.setCreator("Nexai Revenue Recovery");
  doc.setProducer("Nexai Revenue Recovery");
  doc.setCreationDate(fixed);
  doc.setModificationDate(fixed);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const ctx: Ctx = { doc, page: undefined as unknown as PDFPage, y: 0, font, bold, pages: [], header: `Nexai Revenue Recovery  |  ${s.client?.name ?? "All clients"}` };
  const internal = s.audience === "internal";
  const c = s.current;
  const p = s.previous;

  // Cover block.
  newPage(ctx);
  para(ctx, REPORT_KIND_LABELS[opts.kind] ?? "Report", { size: 22, bold: true, color: NAVY, gap: 2 });
  para(ctx, `${s.client?.name ?? "All clients"}  ·  ${formatPeriod(s.period.from, s.period.to)}`, { size: 12, color: SLATE, gap: 2 });
  para(ctx, `Compared with ${formatPeriod(s.period.previous_from, s.period.previous_to)}. Dates are UK (Europe/London) business days.`, { size: 9, color: SLATE });
  if (opts.status !== "approved" && opts.status !== "distributed") {
    para(ctx, `DRAFT FOR REVIEW (version ${opts.version}) - not yet approved for sharing.`, { size: 10, bold: true, color: AMBER });
  } else {
    para(ctx, `Version ${opts.version}${opts.approvedAt ? `, approved ${formatBusinessDate(opts.approvedAt.slice(0, 10))}` : ""}.`, { size: 9, color: SLATE });
  }

  heading(ctx, "Executive summary");
  for (const line of executiveSummary(s)) para(ctx, `•  ${line}`, { indent: 4 });

  heading(ctx, "Headline results");
  tiles(ctx, [
    { label: "Confirmed recovered revenue", value: formatMoney(c.recovered_revenue_pence, { whole: true }), note: compare(c.recovered_revenue_pence, p.recovered_revenue_pence, "money").label },
    { label: "Paying jobs", value: n(c.paying_jobs), note: compare(c.paying_jobs, p.paying_jobs).label },
    { label: "Appointments confirmed", value: n(c.appointments_arranged), note: compare(c.appointments_arranged, p.appointments_arranged).label },
    { label: "Customers who replied", value: n(c.unique_replies), note: "Automated replies excluded" },
    { label: "Interested customers", value: n(c.interested), note: "Email opens are not counted as interest" },
    { label: "Quotations recovered", value: n(c.quotations_recovered), note: "Accepted after follow-up" },
  ]);

  heading(ctx, "From contact to paid work");
  table(ctx, ["Stage", "This period", "Previous period"], [
    ["Customers contacted by text", n(c.customers_contacted), n(p.customers_contacted)],
    ["Emails submitted for sending", n(c.emails_submitted), n(p.emails_submitted)],
    ["Customers who replied", n(c.unique_replies), n(p.unique_replies)],
    ["Interested", n(c.interested), n(p.interested)],
    ["Qualified leads", n(c.qualified), n(p.qualified)],
    ["Leads passed to your team", n(c.handovers), n(p.handovers)],
    ["Appointments confirmed", n(c.appointments_arranged), n(p.appointments_arranged)],
    ["Jobs won", n(c.jobs_won), n(p.jobs_won)],
    ["Jobs completed", n(c.jobs_completed), n(p.jobs_completed)],
    ["Paying jobs", n(c.paying_jobs), n(p.paying_jobs)],
  ], [0.5, 0.25, 0.25]);

  heading(ctx, "Rates");
  table(ctx, ["Measure", "Rate", "How it's worked out"], RATE_ROWS.map((r) => [r.label, formatRate(rateOf(s, r.key)), rateExplanation(rateOf(s, r.key), r.numerator, r.denominator)]), [0.28, 0.14, 0.58], [1]);
  para(ctx, "Email delivery is not shown: delivery confirmations aren't recorded, so it would be an estimate.", { size: 8, color: SLATE });

  const sources = Object.entries(c.revenue_by_source ?? {}).filter(([, v]) => v !== 0).sort((a, b) => b[1] - a[1]);
  if (sources.length > 0) {
    heading(ctx, "Where the revenue came from");
    barChart(ctx, "Confirmed revenue by source", sources.map(([k, v]) => ({ label: SOURCE_LABELS[k] ?? k, value: Math.max(v, 0), display: formatMoney(v, { whole: true }) })));
  }

  heading(ctx, "Commercial return");
  table(ctx, ["", "Amount"], [
    ["Confirmed recovered revenue", formatMoney(s.commercial.recovered_revenue_pence)],
    ["Commission", formatMoney(s.commercial.commission_pence)],
    ["Running charges", formatMoney(s.commercial.running_charges_pence)],
    ["Total Nexai fees", formatMoney(s.commercial.total_fees_pence)],
    ["Revenue remaining after fees", formatMoney(s.commercial.revenue_after_fees_pence)],
    ["Revenue for every £1 of fees", formatMultiple(s.commercial.revenue_to_fee_multiple)],
  ], [0.65, 0.35]);
  para(ctx, "Revenue remaining after fees is not profit: it doesn't include the cost of materials, labour or other running costs. " + s.commercial.roi_note, { size: 8, color: SLATE });

  const a = s.outstanding_actions;
  heading(ctx, "Actions for the next period");
  const actions: string[] = [];
  const many = (k: number, one: string, other: string) => `${k} ${k === 1 ? one : other}`;
  if (a.awaiting_client_update > 0) actions.push(`${many(a.awaiting_client_update, "lead passed to your team is", "leads passed to your team are")} waiting for an update on how ${a.awaiting_client_update === 1 ? "it" : "they"} went.`);
  if (a.completed_unpaid > 0) actions.push(`${many(a.completed_unpaid, "completed job doesn't", "completed jobs don't")} have full payment confirmed yet.`);
  if (a.quotations_price_review > 0) actions.push(`${many(a.quotations_price_review, "quotation needs", "quotations need")} a price check before customers are contacted.`);
  for (const r of s.recommendations) actions.push(`${r.title}: ${r.evidence}.`);
  if (actions.length === 0) actions.push("Nothing outstanding.");
  for (const line of actions) para(ctx, `•  ${line}`, { indent: 4 });

  if (internal && s.internal) {
    heading(ctx, "Internal only: operating costs and checks");
    table(ctx, ["", "Value"], [
      ["Operating costs recorded", s.internal.operating_costs_recorded > 0 ? formatMoney(s.internal.operating_costs_pence) : "None recorded"],
      ["Attribution issues", n(s.discrepancies.attribution_issues)],
      ["Unverified payments in period", n(s.discrepancies.unverified_payments)],
      ["Disputed payments", n(s.discrepancies.disputed_payments)],
      ["Commission out of sync", n(s.discrepancies.commission_out_of_sync)],
    ], [0.65, 0.35]);
  }

  heading(ctx, "About these figures");
  for (const line of [
    "Revenue counts only payments that are verified, not disputed and linked to work that came from this service. Outstanding quotations are never counted as revenue.",
    "Refunds and credit notes reduce revenue in the period they were verified; earlier statements are not rewritten.",
    "'Unavailable' means there was nothing to measure against (for example no customers contacted), not zero.",
    "'Not recorded' means the information hasn't been provided, not £0.",
    "Automated replies (such as out-of-office messages) are not counted as replies. Email opens are not counted as interest.",
  ]) para(ctx, `•  ${line}`, { size: 9, indent: 4, color: SLATE });

  // Footer with page numbers (after all pages exist).
  const total = ctx.pages.length;
  ctx.pages.forEach((pg, i) => {
    const label = `Page ${i + 1} of ${total}`;
    pg.drawText(label, { x: A4[0] - M - font.widthOfTextAtSize(label, 8), y: 24, size: 8, font, color: SLATE });
    pg.drawText(pdfSafe(`Prepared ${formatBusinessDate(s.generated_at.slice(0, 10))} from confirmed records. Amounts in GBP.`), { x: M, y: 24, size: 8, font, color: SLATE });
  });
  return doc.save({ useObjectStreams: false });
}
