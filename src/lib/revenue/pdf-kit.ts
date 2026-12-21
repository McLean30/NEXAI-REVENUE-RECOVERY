import "server-only";
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage, type RGB } from "pdf-lib";

/* Shared drawing helpers for the server-side report PDFs (pdf-lib, standard fonts). */

export const A4: [number, number] = [595.28, 841.89];
export const M = 48; // page margin
export const NAVY = rgb(0.06, 0.13, 0.27);
export const TEAL = rgb(0.05, 0.55, 0.53);
export const SLATE = rgb(0.35, 0.4, 0.47);
export const LIGHT = rgb(0.93, 0.95, 0.97);
export const INK = rgb(0.1, 0.12, 0.16);
export const AMBER = rgb(0.72, 0.45, 0.04);

/** Keep to characters the standard PDF fonts can encode (WinAnsi). */
export function pdfSafe(text: string): string {
  return text
    .replace(/[→⇒]/g, "to")
    .replace(/[≈]/g, "~")
    .replace(/[\u2010-\u2012]/g, "-")
    .replace(/[^\x20-\x7E\u00A0-\u00FF\u2013\u2014\u2018\u2019\u201C\u201D\u2022\u2026\u20AC]/g, "?");
}

export interface Ctx {
  doc: PDFDocument;
  page: PDFPage;
  y: number;
  font: PDFFont;
  bold: PDFFont;
  pages: PDFPage[];
  header: string;
}

export function newPage(ctx: Ctx) {
  ctx.page = ctx.doc.addPage(A4);
  ctx.pages.push(ctx.page);
  ctx.page.drawRectangle({ x: 0, y: A4[1] - 28, width: A4[0], height: 28, color: NAVY });
  ctx.page.drawText(pdfSafe(ctx.header), { x: M, y: A4[1] - 18, size: 9, font: ctx.bold, color: rgb(1, 1, 1) });
  ctx.y = A4[1] - 60;
}

export function ensure(ctx: Ctx, height: number) {
  if (ctx.y - height < M + 30) newPage(ctx);
}

export function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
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

export function para(ctx: Ctx, text: string, opts: { size?: number; color?: RGB; bold?: boolean; indent?: number; gap?: number } = {}) {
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

export function heading(ctx: Ctx, text: string) {
  ensure(ctx, 40);
  ctx.y -= 6;
  ctx.page.drawText(pdfSafe(text), { x: M, y: ctx.y, size: 13, font: ctx.bold, color: NAVY });
  ctx.y -= 6;
  ctx.page.drawLine({ start: { x: M, y: ctx.y }, end: { x: A4[0] - M, y: ctx.y }, thickness: 1, color: TEAL });
  ctx.y -= 16;
}

export function tiles(ctx: Ctx, items: { label: string; value: string; note?: string }[]) {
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

export function table(ctx: Ctx, headers: string[], rows: string[][], widths: number[], rightAligned: number[] = widths.map((_, i) => i).filter((i) => i > 0)) {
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

export function barChart(ctx: Ctx, title: string, bars: { label: string; value: number; display: string }[]) {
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


/** Start a deterministic A4 document (fixed metadata dates, standard fonts). */
export async function startPdf(title: string, header: string, generatedAt: string): Promise<Ctx> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const fixed = new Date(generatedAt);
  doc.setTitle(pdfSafe(title));
  doc.setAuthor("Nexai Revenue Recovery");
  doc.setCreator("Nexai Revenue Recovery");
  doc.setProducer("Nexai Revenue Recovery");
  doc.setCreationDate(fixed);
  doc.setModificationDate(fixed);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  return { doc, page: undefined as unknown as PDFPage, y: 0, font, bold, pages: [], header };
}

/** Page numbers and a footer note on every page; returns the bytes. */
export async function finishPdf(ctx: Ctx, note: string): Promise<Uint8Array> {
  const total = ctx.pages.length;
  ctx.pages.forEach((pg, i) => {
    const label = `Page ${i + 1} of ${total}`;
    pg.drawText(label, { x: A4[0] - M - ctx.font.widthOfTextAtSize(label, 8), y: 24, size: 8, font: ctx.font, color: SLATE });
    pg.drawText(pdfSafe(note), { x: M, y: 24, size: 8, font: ctx.font, color: SLATE });
  });
  return ctx.doc.save({ useObjectStreams: false });
}
