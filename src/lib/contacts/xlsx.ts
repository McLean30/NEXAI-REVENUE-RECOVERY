/**
 * A small, dependency-free reader for Excel .xlsx files (Office Open XML).
 *
 * Why not a library: the widely used npm "xlsx" package is no longer updated on
 * npm and has published advisories, and the alternatives are large. An .xlsx
 * file is a ZIP of XML documents; this reads only what an import needs (sheet
 * names, cell text, cached formula results, date cells) and nothing else.
 *
 * Safety:
 * - Runs in the browser; the file never leaves the device unparsed.
 * - Formulas are NEVER evaluated. Only the value Excel cached is read, and
 *   formula cells are counted so the user can be told.
 * - Bounded: total and per-entry uncompressed size limits stop "zip bombs";
 *   XML with a DOCTYPE is refused (no entity expansion); sheet, row and column
 *   counts are capped.
 * - Macros, external links, images, comments and hidden data are ignored.
 */

export const XLSX_LIMITS = {
  maxEntries: 2_000,
  maxEntryBytes: 60 * 1024 * 1024,
  maxTotalBytes: 120 * 1024 * 1024,
  maxSheets: 50,
  maxRows: 20_000,
  maxColumns: 200,
} as const;

export class XlsxError extends Error {}

export interface XlsxSheet {
  name: string;
  /** Rows as text, with blank trailing cells trimmed. Row 0 is the first sheet row. */
  rows: string[][];
  /** Cells containing a formula (their cached value is used). */
  formulaCells: number;
  /** True when the sheet had more rows/columns than the limits. */
  truncated: boolean;
  hidden: boolean;
}

/* ------------------------------------------------------------------ ZIP */

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  offset: number;
}

function readEntries(buf: Uint8Array): ZipEntry[] {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  // End of central directory: search the last 64 KiB + 22 bytes.
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new XlsxError("This isn't a valid Excel (.xlsx) file.");
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  if (count > XLSX_LIMITS.maxEntries) throw new XlsxError("This Excel file has too many parts to read safely.");
  const entries: ZipEntry[] = [];
  const dec = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || dv.getUint32(p, true) !== 0x02014b50) throw new XlsxError("This Excel file is damaged.");
    const method = dv.getUint16(p + 10, true);
    const compressedSize = dv.getUint32(p + 20, true);
    const uncompressedSize = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const offset = dv.getUint32(p + 42, true);
    const name = dec.decode(buf.subarray(p + 46, p + 46 + nameLen));
    entries.push({ name, method, compressedSize, uncompressedSize, offset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

async function inflateRaw(data: Uint8Array, limit: number): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") throw new XlsxError("This browser can't open Excel files. Save the sheet as CSV instead.");
  const source = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(data); c.close(); } });
  const stream = source.pipeThrough(new DecompressionStream("deflate-raw") as unknown as TransformStream<Uint8Array, Uint8Array>);
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limit) {
      await reader.cancel();
      throw new XlsxError("This Excel file expands to more data than can be read safely.");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

class Zip {
  private budget = XLSX_LIMITS.maxTotalBytes;
  private byName: Map<string, ZipEntry>;
  constructor(private buf: Uint8Array) {
    this.byName = new Map(readEntries(buf).map((e) => [e.name.replace(/^\//, ""), e]));
  }
  has(name: string) { return this.byName.has(name); }
  async text(name: string): Promise<string | null> {
    const e = this.byName.get(name);
    if (!e) return null;
    const dv = new DataView(this.buf.buffer, this.buf.byteOffset, this.buf.byteLength);
    if (e.offset + 30 > this.buf.length || dv.getUint32(e.offset, true) !== 0x04034b50) throw new XlsxError("This Excel file is damaged.");
    const start = e.offset + 30 + dv.getUint16(e.offset + 26, true) + dv.getUint16(e.offset + 28, true);
    const raw = this.buf.subarray(start, start + e.compressedSize);
    const limit = Math.min(XLSX_LIMITS.maxEntryBytes, this.budget);
    let bytes: Uint8Array;
    if (e.method === 0) bytes = raw;
    else if (e.method === 8) bytes = await inflateRaw(raw, limit);
    else throw new XlsxError("This Excel file uses an unsupported compression method.");
    if (bytes.length > limit) throw new XlsxError("This Excel file expands to more data than can be read safely.");
    this.budget -= bytes.length;
    return new TextDecoder().decode(bytes);
  }
}

/* ------------------------------------------------------------------ XML */

function parseXml(text: string): Document {
  if (/<!DOCTYPE/i.test(text.slice(0, 2_000))) throw new XlsxError("This Excel file contains unsupported content.");
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.getElementsByTagName("parsererror").length) throw new XlsxError("This Excel file is damaged.");
  return doc;
}

/** Elements by local name, ignoring namespace prefixes. */
function els(root: Document | Element, local: string): Element[] {
  return Array.from(root.getElementsByTagNameNS("*", local));
}

function textOf(el: Element): string {
  // Shared strings may be split into rich-text runs (<r><t>); phonetic hints (<rPh>) are skipped.
  const ts = els(el, "t").filter((t) => !t.parentElement || t.parentElement.localName !== "rPh");
  return ts.map((t) => t.textContent ?? "").join("");
}

/* ------------------------------------------------------------------ dates */

const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 30, 36, 45, 46, 47, 50, 57]);

function isDateFormatCode(code: string): boolean {
  // Remove quoted text, escaped chars and [colour]/[locale] blocks before looking for date tokens.
  const c = code.replace(/"[^"]*"/g, "").replace(/\\./g, "").replace(/\[[^\]]*\]/g, "").toLowerCase();
  // Day or year tokens mean a date; time-only formats (h:mm:ss) don't contain them.
  return /[dy]/.test(c);
}

/** Excel serial date → YYYY-MM-DD (or null). Times of day are dropped. */
export function excelSerialToIso(serial: number, date1904 = false): string | null {
  if (!Number.isFinite(serial) || serial < 1 || serial > 2_958_465) return null;
  const whole = Math.floor(serial);
  // 1900 system: Excel treats 1900 as a leap year; serial 60 (29 Feb 1900) doesn't exist.
  const days = date1904 ? whole - 24_107 : whole < 60 ? whole - 25_568 : whole - 25_569;
  const d = new Date(days * 86_400_000);
  return d.toISOString().slice(0, 10);
}

/* ------------------------------------------------------------------ cells */

function colIndex(ref: string): number {
  let n = 0;
  for (const ch of ref) {
    const code = ch.charCodeAt(0);
    if (code < 65 || code > 90) break;
    n = n * 26 + (code - 64);
  }
  return n - 1;
}

function numberText(v: string): string {
  const n = Number(v);
  if (!Number.isFinite(n)) return v;
  // Avoid binary float artefacts like 0.30000000000000004 and scientific notation for long numbers.
  if (Number.isInteger(n)) return Math.abs(n) < 1e21 ? BigInt(Math.round(n)).toString() : v;
  return String(Number(n.toPrecision(15)));
}

/* ------------------------------------------------------------------ workbook */

export async function readXlsx(data: ArrayBuffer): Promise<XlsxSheet[]> {
  const zip = new Zip(new Uint8Array(data));
  const wbText = await zip.text("xl/workbook.xml");
  if (!wbText) throw new XlsxError("This isn't a valid Excel (.xlsx) file.");
  const wb = parseXml(wbText);
  const date1904 = els(wb, "workbookPr").some((e) => /^(1|true)$/i.test(e.getAttribute("date1904") ?? ""));

  const rels = new Map<string, string>();
  const relText = await zip.text("xl/_rels/workbook.xml.rels");
  if (relText) {
    for (const r of els(parseXml(relText), "Relationship")) {
      const target = r.getAttribute("Target") ?? "";
      rels.set(r.getAttribute("Id") ?? "", target.startsWith("/") ? target.slice(1) : `xl/${target}`.replace(/xl\/\.\.\//, ""));
    }
  }

  const shared: string[] = [];
  const sst = await zip.text("xl/sharedStrings.xml");
  if (sst) for (const si of els(parseXml(sst), "si")) shared.push(textOf(si));

  // Which cell styles are dates.
  const dateStyles = new Set<number>();
  const stylesText = await zip.text("xl/styles.xml");
  if (stylesText) {
    const styles = parseXml(stylesText);
    const custom = new Map<number, string>();
    for (const f of els(styles, "numFmt")) custom.set(Number(f.getAttribute("numFmtId")), f.getAttribute("formatCode") ?? "");
    const cellXfs = els(styles, "cellXfs")[0];
    if (cellXfs) {
      Array.from(cellXfs.children).filter((x) => x.localName === "xf").forEach((xf, i) => {
        const id = Number(xf.getAttribute("numFmtId") ?? 0);
        if (BUILTIN_DATE_FORMATS.has(id) || (custom.has(id) && isDateFormatCode(custom.get(id)!))) dateStyles.add(i);
      });
    }
  }

  const sheetEls = els(wb, "sheet");
  if (sheetEls.length === 0) throw new XlsxError("This Excel file has no worksheets.");
  if (sheetEls.length > XLSX_LIMITS.maxSheets) throw new XlsxError(`This Excel file has more than ${XLSX_LIMITS.maxSheets} worksheets.`);

  const sheets: XlsxSheet[] = [];
  for (const s of sheetEls) {
    const name = (s.getAttribute("name") ?? "Sheet").slice(0, 100);
    const rid = s.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id") ?? s.getAttribute("r:id") ?? "";
    const path = rels.get(rid);
    const hidden = /hidden/i.test(s.getAttribute("state") ?? "");
    if (!path || !zip.has(path)) continue; // chart sheets etc.
    const xml = await zip.text(path);
    if (!xml) continue;
    const doc = parseXml(xml);
    const rows: string[][] = [];
    let formulaCells = 0;
    let truncated = false;
    let nextRow = 0;
    for (const row of els(doc, "row")) {
      const r = Number(row.getAttribute("r") ?? nextRow + 1) - 1;
      nextRow = r + 1;
      if (r >= XLSX_LIMITS.maxRows) { truncated = true; break; }
      const cells: string[] = [];
      let nextCol = 0;
      for (const c of Array.from(row.children).filter((x) => x.localName === "c")) {
        const ref = c.getAttribute("r");
        const ci = ref ? colIndex(ref) : nextCol;
        nextCol = ci + 1;
        if (ci >= XLSX_LIMITS.maxColumns) { truncated = true; continue; }
        const t = c.getAttribute("t") ?? "n";
        const vEl = Array.from(c.children).find((x) => x.localName === "v");
        if (Array.from(c.children).some((x) => x.localName === "f")) formulaCells++;
        const v = vEl?.textContent ?? "";
        let out = "";
        if (t === "s") out = shared[Number(v)] ?? "";
        else if (t === "inlineStr") out = textOf(c);
        else if (t === "str") out = v;
        else if (t === "b") out = v === "1" ? "TRUE" : v === "0" ? "FALSE" : "";
        else if (t === "e") out = ""; // #N/A, #REF! etc. are treated as blank
        else if (t === "d") out = v.slice(0, 10);
        else if (v !== "") {
          const style = Number(c.getAttribute("s") ?? 0);
          out = dateStyles.has(style) ? excelSerialToIso(Number(v), date1904) ?? numberText(v) : numberText(v);
        }
        while (cells.length < ci) cells.push("");
        cells[ci] = out;
      }
      while (rows.length < r) rows.push([]);
      while (cells.length && !cells[cells.length - 1]?.trim()) cells.pop();
      rows[r] = cells;
    }
    while (rows.length && rows[rows.length - 1].every((v) => !v?.trim())) rows.pop();
    sheets.push({ name, rows, formulaCells, truncated, hidden });
  }
  if (sheets.length === 0) throw new XlsxError("This Excel file has no readable worksheets.");
  return sheets;
}

/** First row that looks like a header (the first row with at least two non-blank cells). */
export function findHeaderRow(rows: string[][]): number {
  const i = rows.findIndex((r) => r.filter((v) => v && v.trim()).length >= 2);
  return i < 0 ? 0 : Math.min(i, 20);
}
