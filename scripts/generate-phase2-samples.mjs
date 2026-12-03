#!/usr/bin/env node
/**
 * Generates the Phase 2 synthetic customer spreadsheets in samples/phase2/.
 * FICTIONAL DATA ONLY: invented names, reserved ".example" email domains
 * (RFC 2606) and Ofcom drama-reserved phone numbers (07700 900000–900999,
 * 020 7946 0000–0999), so nothing can reach a real person.
 * Deterministic: the same files are produced on every run.
 *
 *   node scripts/generate-phase2-samples.mjs
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { deflateRawSync, crc32 } from "node:zlib";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "samples", "phase2");
mkdirSync(OUT, { recursive: true });

let seed = 20261203;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = (a) => a[Math.floor(rnd() * a.length)];
const FIRST = ["Ava", "Ben", "Chloe", "Dev", "Ella", "Finn", "Grace", "Harry", "Isla", "Jack", "Katie", "Leo", "Maya", "Noah", "Olivia", "Priya", "Quinn", "Ruby", "Sam", "Tom", "Uma", "Vik", "Will", "Zara"];
const LAST = ["Ahmed", "Brown", "Clarke", "Davies", "Evans", "Fraser", "Green", "Hughes", "Iqbal", "Jones", "Khan", "Lewis", "Morgan", "Nolan", "O'Brien", "Patel", "Quigley", "Roberts", "Smith", "Taylor", "Walsh", "Young"];
const SERVICES = ["Boiler service", "Boiler installation", "Bathroom repair", "Power flush", "Radiator repair", "Emergency call-out"];
const CATEGORY = { "Boiler service": "Servicing", "Boiler installation": "Installation", "Bathroom repair": "Repairs", "Power flush": "Servicing", "Radiator repair": "Repairs", "Emergency call-out": "Emergency" };
const pad = (n) => String(n).padStart(2, "0");
const ukDate = (d) => `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`;
const isoDate = (d) => d.toISOString().slice(0, 10);
const pastDate = () => new Date(Date.UTC(2021, 0, 1) + Math.floor(rnd() * 1400) * 86_400_000);
const mobile = (i) => `07700 900${String(i % 1000).padStart(3, "0")}`;
const csvCell = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
const writeCsv = (name, rows) => writeFileSync(join(OUT, name), rows.map((r) => r.map(csvCell).join(",")).join("\n") + "\n");

/* ------------------------------------------------------------- minimal XLSX writer */
const xmlEsc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const colName = (i) => { let s = ""; i++; while (i) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };
/** cell: string | number | { date: Date } | { formula: string, value: string|number } */
function sheetXml(rows) {
  const out = rows.map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => {
    const ref = `${colName(ci)}${ri + 1}`;
    if (v === "" || v == null) return "";
    if (typeof v === "number") return `<c r="${ref}"><v>${v}</v></c>`;
    if (v.date) return `<c r="${ref}" s="1"><v>${Math.round(v.date.getTime() / 86_400_000) + 25569}</v></c>`;
    if (v.formula) return typeof v.value === "number" ? `<c r="${ref}"><f>${xmlEsc(v.formula)}</f><v>${v.value}</v></c>` : `<c r="${ref}" t="str"><f>${xmlEsc(v.formula)}</f><v>${xmlEsc(v.value)}</v></c>`;
    return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xmlEsc(v)}</t></is></c>`;
  }).join("")}</row>`).join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${out}</sheetData></worksheet>`;
}
function zip(files) {
  const local = []; const central = []; let offset = 0;
  for (const [name, text] of files) {
    const data = Buffer.from(text, "utf8"); const comp = deflateRawSync(data); const nameBuf = Buffer.from(name);
    const crc = crc32(data);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nameBuf.length, 26);
    local.push(lh, nameBuf, comp);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(nameBuf.length, 28); ch.writeUInt32LE(offset, 42);
    central.push(ch, nameBuf);
    offset += 30 + nameBuf.length + comp.length;
  }
  const cd = Buffer.concat(central); const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, cd, end]);
}
function writeXlsx(name, sheets) {
  const files = [
    ["[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>`],
    ["_rels/.rels", `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ["xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${xmlEsc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`],
    ["xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
    ["xl/styles.xml", `<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/></numFmts><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="164" applyNumberFormat="1"/></cellXfs></styleSheet>`],
    ...sheets.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s.rows)]),
  ];
  writeFileSync(join(OUT, name), zip(files));
}

/* ------------------------------------------------------------- 1. clean 100 (CSV) */
{
  const rows = [["Customer ID", "First Name", "Surname", "Email Address", "Mobile", "Service", "Last Job Date", "Marketing Consent", "Consent Date", "Consent Source"]];
  for (let i = 1; i <= 100; i++) {
    const f = FIRST[i % FIRST.length], l = LAST[(i * 7) % LAST.length], s = SERVICES[i % SERVICES.length];
    const consent = i % 4 === 0;
    rows.push([`C${1000 + i}`, f, l, `${f}.${l}.${i}@clean-customers.example`.toLowerCase().replace("'", ""), mobile(i), s, ukDate(new Date(Date.UTC(2024, i % 12, 13 + (i % 15)))), consent ? "Yes" : "", consent ? "13/02/2023" : "", consent ? "Website booking form" : ""]);
  }
  writeCsv("01-clean-100.csv", rows);
}

/* ------------------------------------------------------------- 2. messy 1,000 (XLSX, two sheets) */
{
  const cust = [["ABC Plumbing customer export (fictional)"], [], ["Customer", "Contact Email", "Telephone", "Previous Work", "Last Invoice", "Total Spend", "Opt In", "Notes"]];
  for (let i = 1; i <= 1000; i++) {
    const f = pick(FIRST), l = pick(LAST);
    const name = i % 9 === 0 ? `${l.toUpperCase()}, ${f}` : i % 13 === 0 ? `  ${f}   ${l} ` : `${f} ${l}`;
    let email = `${f}.${l}${i}@messy-customers.example`.toLowerCase().replace("'", "");
    if (i % 17 === 0) email = email.toUpperCase();
    if (i % 41 === 0) email = `mailto:${email}`;
    if (i % 53 === 0) email = "n/a";
    if (i % 29 === 0) email = "";
    const phone = [mobile(i), `+44 7700 900${String(i % 1000).padStart(3, "0")}`, `(020) 7946 0${String(i % 1000).padStart(3, "0")}`, `7700900${String(i % 1000).padStart(3, "0")}`, "", "ask office"][i % 6];
    const d = pastDate();
    const invoice = i % 7 === 0 ? isoDate(d) : i % 11 === 0 ? "" : { date: d };
    const spend = i % 5 === 0 ? { formula: `SUM(F${i}:F${i})`, value: Number((rnd() * 900).toFixed(2)) } : `£${(rnd() * 900).toFixed(2)}`;
    const opt = ["Yes", "No", "", "unsubscribed", "maybe", "Soft opt-in", ""][i % 7];
    const notes = i % 97 === 0 ? "=HYPERLINK(\"http://example.invalid\")" : i % 10 === 0 ? "Prefers mornings" : "";
    cust.push([name, email, phone, pick(SERVICES), invoice, spend, opt, notes]);
  }
  cust.push([], []);
  writeXlsx("02-messy-1000.xlsx", [
    { name: "Read me", rows: [["This workbook is fictional test data."], ["Customers are on the next sheet."]] },
    { name: "Customers", rows: cust },
  ]);
}

/* ------------------------------------------------------------- 3. 5,000 contacts (CSV) */
{
  const rows = [["Client Name", "Email", "Phone", "Service", "Last Service Date", "Customer Type"]];
  for (let i = 1; i <= 5000; i++) {
    const f = FIRST[i % FIRST.length], l = LAST[(i * 3) % LAST.length];
    rows.push([`${f} ${l}`, `cust${i}@bulk-customers.example`, i % 3 === 0 ? "" : mobile(i), SERVICES[i % SERVICES.length], ukDate(pastDate()).replace(/^(\d{2})\/(\d{2})/, (m, d) => (Number(d) <= 12 ? `${pad(Math.max(13, Number(d)))}/` : `${d}/`) + m.slice(3)), i % 10 === 0 ? "Commercial" : "Residential"]);
  }
  writeCsv("03-contacts-5000.csv", rows);
}

/* ------------------------------------------------------------- 4. missing and inconsistent columns */
writeCsv("04-missing-inconsistent.csv", [
  ["Name", "E-mail", "Tel", "Job", "Date"],
  ["Ava Ahmed", "ava@gaps.example", "07700 900101", "Boiler service", "14/03/2024"],
  ["Ben Brown", "", "07700900102", "Radiator repair", "2024-05-01"],
  ["", "nameless@gaps.example", "", "", ""],
  ["Chloe Clarke", "chloe@gaps", "+44 (0)7700 900103", "Power flush", "1st June 2023"],
  ["Dev Davies", "", "", "Bathroom repair", "15/06/2024"],
  ["", "", "", "", ""],
  ["Ella Evans", "ella@gaps.example", "01632 960 104", "", "31/02/2024"],
  ["Finn Fraser", "finn@gaps.example", "12345", "Boiler installation", "next week"],
  ["Grace Green", "grace@gaps.example", "", "", "25/12/2099"],
  ["Harry Hughes", "", "+33 1 23 45 67 89", "Emergency call-out", ""],
]);

/* ------------------------------------------------------------- 5. repeated customers, conflicting values */
writeCsv("05-repeated-conflicting.csv", [
  ["Account No", "First", "Surname", "Email Address", "Mobile", "Service", "Last Visit"],
  ["A-100", "Isla", "Iqbal", "isla@repeats.example", "07700 900201", "Boiler service", "14/01/2024"],
  ["A-101", "Jack", "Jones", "jack@repeats.example", "07700 900202", "Power flush", "15/02/2024"],
  ["A-100", "Isla", "Iqbal", "ISLA@repeats.example", "07700 900201", "Boiler service", "14/01/2024"],
  ["A-102", "Katie", "Khan", "katie@repeats.example", "07700 900203", "Bathroom repair", "16/03/2024"],
  ["A-102", "Katherine", "Khan", "katie@repeats.example", "07700 900299", "Boiler installation", "17/04/2024"],
  ["A-103", "Leo", "Lewis", "leo.lewis@repeats.example", "07700 900204", "Radiator repair", "18/05/2024"],
  ["A-104", "Leo", "Lewis", "leo.work@repeats.example", "07700 900204", "Radiator repair", "18/05/2024"],
  ["A-101", "Maya", "Morgan", "maya@repeats.example", "07700 900205", "Boiler service", "19/06/2024"],
  ["", "Noah", "Nolan", "", "07700 900206", "Emergency call-out", "20/07/2024"],
  ["", "Noah", "Nolan", "", "07700900206", "Emergency call-out", "20/07/2024"],
]);

/* ------------------------------------------------------------- 6. ambiguous UK/US dates */
writeCsv("06-ambiguous-dates.csv", [
  ["Customer Name", "Email", "Last Purchase", "Consent Date", "Opt In"],
  ["Olivia Owen", "olivia@dates.example", "03/04/2025", "01/02/2023", "Yes"],
  ["Priya Patel", "priya@dates.example", "05/06/2024", "", ""],
  ["Quinn Quigley", "quinn@dates.example", "11/10/2024", "", ""],
  ["Ruby Roberts", "ruby@dates.example", "07/08/2023", "", ""],
  ["Sam Smith", "sam@dates.example", "2024-09-30", "", ""],
]);
writeCsv("06b-conflicting-date-formats.csv", [
  ["Customer Name", "Email", "Last Purchase"],
  ["Tom Taylor", "tom@dates.example", "25/04/2024"],
  ["Uma Underwood", "uma@dates.example", "04/25/2024"],
  ["Vik Vance", "vik@dates.example", "03/04/2024"],
]);

/* ------------------------------------------------------------- 7. additional custom fields (XLSX) */
{
  const rows = [["Customer", "Email Address", "Mobile", "Telephone", "Service", "Last Job", "Customer Since", "Total Spend", "Branch", "Preferred Engineer", "Password", "Referral Source"]];
  for (let i = 1; i <= 60; i++) {
    const f = FIRST[i % FIRST.length], l = LAST[(i * 5) % LAST.length];
    rows.push([`${f} ${l}`, `${f}${i}@custom.example`.toLowerCase(), mobile(300 + i), `020 7946 0${String(i).padStart(3, "0")}`, SERVICES[i % SERVICES.length], { date: pastDate() }, { date: new Date(Date.UTC(2015 + (i % 6), i % 12, 1)) }, `£${(i * 37.5).toFixed(2)}`, ["North", "South", "East"][i % 3], ["Alex", "Jo", "Sam"][i % 3], "hunter2", ["Leaflet", "Google", "Friend"][i % 3]]);
  }
  writeXlsx("07-custom-fields.xlsx", [{ name: "Customers", rows }]);
}

/* ------------------------------------------------------------- 8. unknown, suppressed and mixed evidence */
writeCsv("08-eligibility-mixed.csv", [
  ["Customer Name", "Email", "Mobile", "Service", "Last Service Date", "Marketing Consent", "Consent Date", "Consent Source", "Customer Type"],
  ["Will Walsh", "will@mixed.example", "07700 900401", "Boiler service", "10/01/2024", "Yes", "10/01/2024", "Booking form tick box v2", "Residential"],
  ["Zara Young", "zara@mixed.example", "07700 900402", "Power flush", "11/02/2024", "Yes", "", "", "Residential"],
  ["Ava Ahmed", "ava@mixed.example", "", "Bathroom repair", "12/03/2024", "Soft opt-in", "", "Invoice footer", "Residential"],
  ["Ben Brown", "ben@mixed.example", "", "Radiator repair", "13/04/2024", "Unsubscribed", "", "", "Residential"],
  ["Chloe Clarke", "chloe@mixed.example", "", "Boiler service", "14/05/2024", "No", "", "", "Residential"],
  ["Dev Davies", "dev@mixed.example", "", "", "", "", "", "", "Residential"],
  ["Ella Evans", "accounts@evans-holdings.example", "", "Boiler installation", "15/06/2024", "", "", "", "Commercial"],
  ["Finn Fraser", "finn@mixed.example", "", "Boiler service", "16/07/2024", "maybe", "", "", "Residential"],
  ["Grace Green", "", "07700 900409", "Emergency call-out", "17/08/2024", "Unsubscribed", "", "", "Residential"],
]);

console.log(`Wrote fictional samples to ${OUT}`);
