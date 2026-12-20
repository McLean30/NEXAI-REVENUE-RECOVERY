import "server-only";
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage, type RGB } from "pdf-lib";
import { formatMoney } from "./money";
import { formatBusinessDate, formatPeriod } from "./dates";
import {
  REPORT_KIND_LABELS, SOURCE_LABELS, compare, executiveSummary, formatMultiple, formatRate, rateExplanation, type ReportSnapshot,
} from "./report-metrics";

/*
 * Server-side, deterministic PDF for a report snapshot. The same snapshot
 * always produces the same bytes (fixed metadata dates taken from the
 * snapshot), so an approved report's PDF fingerprint can be recorded and
 * checked. Client reports never include internal costs, margins,
 * discrepancies or other clients' data: those parts of the snapshot are not
 * read for audience "client".
 */

const A4: [number, number] = [595.28, 841.89];
const M = 48; // page margin
const NAVY = rgb(0.06, 0.13, 0.27);
const TEAL = rgb(0.05, 0.55, 0.53);
const SLATE = rgb(0.35, 0.4, 0.47);
const LIGHT = rgb(0.93, 0.95, 0.97);
const INK = rgb(0.1, 0.12, 0.16);
const AMBER = rgb(0.72, 0.45, 0.04);

/** Keep to characters the standard PDF fonts can encode (WinAnsi). */
export function pdfSafe(text: string): string {
  return text
    .replace(/[→⇒]/g, "to")
    .replace(/[≈]/g, "~")
    .replace(/[\u2010-\u2012]/g, "-")
    .replace(/[^\x20-\x7E\u00A0-\u00FF\u2013\u2014\u2018\u2019\u201C\u201D\u2022\u2026\u20AC]/g, "?");
}

interface Ctx {
  doc: PDFDocument;
  page: PDFPage;
  y: number;
  font: PDFFont;
  bold: PDFFont;
  pages: PDFPage[];
  header: string;
}

function newPage(ctx: Ctx) {
  ctx.page = ctx.doc.addPage(A4);
  ctx.pages.push(ctx.page);
  ctx.page.drawRectangle({ x: 0, y: A4[1] - 28, width: A4[0], height: 28, color: NAVY });
  ctx.page.drawText(pdfSafe(ctx.header), { x: M, y: A4[1] - 18, size: 9, font: ctx.bold, color: rgb(1, 1, 1) });
  ctx.y = A4[1] - 60;
}

function ensure(ctx: Ctx, height: number) {
  if (ctx.y - height < M + 30) newPage(ctx);
}

function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const words = pdfSafe(text).split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const w of words) {
    const next = line ? `${line} ${w}` : w;
    if (font.widthOfTextAtSize(next, size) <= width) line = next;
    else { if (line) lines.push(line); line = w; }
  }
  if (line) lines.push(line);
  return lines.length ? lines : [""];
}

function para(ctx: Ctx, text: string, opts: { size?: number; color?: RGB; bold?: boolean; indent?: number; gap?: number } = {}) {
  const size = opts.size ?? 10;
  const font = opts.bold ? ctx.bold : ctx.font;
  const width = A4[0] - 2 * M - (opts.indent ?? 0);
  for (const line of wrap(text, font, size, width)) {
    ensure(ctx, size + 4);
    ctx.page.drawText(line, { x: M + (opts.indent ?? 0), y: ctx.y, size, font, color: opts.color ?? INK });
    ctx.y -= size + 4;
  }
  ctx.y -= opts.gap ?? 4;
}

function heading(ctx: Ctx, text: string) {
  ensure(ctx, 40);
  ctx.y -= 6;
  ctx.page.drawText(pdfSafe(text), { x: M, y: ctx.y, size: 13, font: ctx.bold, color: NAVY });
  ctx.y -= 6;
  ctx.page.drawLine({ start: { x: M, y: ctx.y }, end: { x: A4[0] - M, y: ctx.y }, thickness: 1, color: TEAL });
  ctx.y -= 16;
}

function tiles(ctx: Ctx, items: { label: string; value: string; note?: string }[]) {
  const cols = 3;
  const gap = 10;
  const w = (A4[0] - 2 * M - gap * (cols - 1)) / cols;
  const h = 58;
  for (let i = 0; i < items.length; i += cols) {
    ensure(ctx, h + gap);
    items.slice(i, i + cols).forEach((t, j) => {
      const x = M + j * (w + gap);
      ctx.page.drawRectangle({ x, y: ctx.y - h, width: w, height: h, color: LIGHT });
      ctx.page.drawText(pdfSafe(t.label), { x: x + 10, y: ctx.y - 16, size: 8, font: ctx.font, color: SLATE });
      ctx.page.drawText(pdfSafe(t.value), { x: x + 10, y: ctx.y - 36, size: 16, font: ctx.bold, color: NAVY });
      if (t.note) ctx.page.drawText(pdfSafe(t.note).slice(0, 48), { x: x + 10, y: ctx.y - 50, size: 7, font: ctx.font, color: SLATE });
    });
    ctx.y -= h + gap;
  }
  ctx.y -= 4;
}

function table(ctx: Ctx, headers: string[], rows: string[][], widths: number[], rightAligned: number[] = widths.map((_, i) => i).filter((i) => i > 0)) {
  const total = A4[0] - 2 * M;
  const ws = widths.map((w) => w * total);
  const rowH = 18;
  const drawRow = (cells: string[], isHeader: boolean, shade: boolean) => {
    ensure(ctx, rowH);
    if (shade || isHeader) ctx.page.drawRectangle({ x: M, y: ctx.y - rowH + 5, width: total, height: rowH, color: isHeader ? NAVY : LIGHT });
    let x = M;
    cells.forEach((c, i) => {
      const font = isHeader ? ctx.bold : ctx.font;
      let t = pdfSafe(c);
      while (t.length > 1 && font.widthOfTextAtSize(t, 9) > ws[i] - 10) t = `${t.slice(0, -2)}…`;
      const right = rightAligned.includes(i) && !isHeader;
      const tx = right ? x + ws[i] - 6 - font.widthOfTextAtSize(t, 9) : x + 6;
      ctx.page.drawText(t, { x: tx, y: ctx.y - 8, size: 9, font, color: isHeader ? rgb(1, 1, 1) : INK });
      x += ws[i];
    });
    ctx.y -= rowH;
  };
  drawRow(headers, true, false);
  rows.forEach((r, i) => drawRow(r, false, i % 2 === 1));
  ctx.y -= 10;
}

function barChart(ctx: Ctx, title: string, bars: { label: string; value: number; display: string }[]) {
  const h = 18 * bars.length + 30;
  ensure(ctx, h);
  ctx.page.drawText(pdfSafe(title), { x: M, y: ctx.y, size: 10, font: ctx.bold, color: INK });
  ctx.y -= 18;
  const max = Math.max(1, ...bars.map((b) => b.value));
  const labelW = 170;
  const barMax = A4[0] - 2 * M - labelW - 80;
  for (const b of bars) {
    ctx.page.drawText(pdfSafe(b.label).slice(0, 34), { x: M, y: ctx.y - 2, size: 9, font: ctx.font, color: INK });
    const w = Math.max(2, (b.value / max) * barMax);
    ctx.page.drawRectangle({ x: M + labelW, y: ctx.y - 5, width: w, height: 11, color: TEAL });
    ctx.page.drawText(pdfSafe(b.display), { x: M + labelW + w + 6, y: ctx.y - 2, size: 9, font: ctx.bold, color: INK });
    ctx.y -= 18;
  }
  ctx.y -= 10;
}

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
  table(ctx, ["Measure", "Rate", "How it's worked out"], [
    ["Reply rate", formatRate(s.rates.reply_rate), rateExplanation(s.rates.reply_rate, "replied", "customers contacted")],
    ["Interest rate", formatRate(s.rates.interest_rate), rateExplanation(s.rates.interest_rate, "interested", "customers who replied")],
    ["Text delivery rate", formatRate(s.rates.sms_delivery_rate), rateExplanation(s.rates.sms_delivery_rate, "delivered", "texts with a final status")],
    ["Leads that became paying jobs", formatRate(s.rates.handover_to_paying), rateExplanation(s.rates.handover_to_paying, "paying jobs", "leads passed over")],
  ], [0.28, 0.14, 0.58], [1]);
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
