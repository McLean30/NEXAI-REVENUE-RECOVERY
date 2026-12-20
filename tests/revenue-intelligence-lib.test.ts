import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { formatBps, formatMoney, parseGbpToPence, parsePercentToBps, pctOfBps, sumKnown } from "@/lib/revenue/money";
import { addDays, daysBetweenInclusive, isIsoDate, londonIsoDate, monthBounds, presetRange, previousPeriod } from "@/lib/revenue/dates";
import { csvCell, penceForCsv, safeFileName, toCsv } from "@/lib/revenue/csv";
import { prepareQuotationRows, quotationErrorReport, sha256Hex, suggestQuotationMapping, toImportPayload } from "@/lib/revenue/quotation-import";
import { commercialReturn, compare, executiveSummary, formatMultiple, formatRate, type ReportSnapshot } from "@/lib/revenue/report-metrics";
import { pdfSafe, renderReportPdf } from "@/lib/revenue/report-pdf";

describe("money", () => {
  it("parses UK currency strings to pence", () => {
    expect(parseGbpToPence("£1,234.56")).toEqual({ ok: true, pence: 123456 });
    expect(parseGbpToPence("1234.5")).toEqual({ ok: true, pence: 123450 });
    expect(parseGbpToPence("1 250")).toEqual({ ok: true, pence: 125000 });
    expect(parseGbpToPence("GBP 99")).toEqual({ ok: true, pence: 9900 });
    expect(parseGbpToPence("")).toEqual({ ok: true, pence: null });
    expect(parseGbpToPence("TBC")).toEqual({ ok: true, pence: null });
    expect(parseGbpToPence("12.345").ok).toBe(false);
    expect(parseGbpToPence("£1.2k").ok).toBe(false);
    expect(parseGbpToPence("(250.00)")).toEqual({ ok: false, reason: "negative_amount" });
    expect(parseGbpToPence("(250.00)", { allowNegative: true })).toEqual({ ok: true, pence: -25000 });
    expect(parseGbpToPence("99999999999999").ok).toBe(false);
  });

  it("matches the required commission arithmetic", () => {
    expect(pctOfBps(100000, 1000)).toBe(10000); // £1000 @ 10% = £100
    expect(pctOfBps(100000, 1200)).toBe(12000); // £1000 @ 12% = £120
    expect(pctOfBps(100000 - 20000, 1000)).toBe(8000); // £1000 − £200 refund @ 10% = £80
    expect(pctOfBps(0, 1000)).toBe(0); // unpaid quotation: no revenue, no commission
    expect(pctOfBps(5, 1000)).toBe(1); // half-up, as the database
    expect(pctOfBps(-5, 1000)).toBe(-1);
    expect(() => pctOfBps(1.5, 1000)).toThrow();
  });

  it("formats basis points and parses percentages", () => {
    expect(formatBps(1000)).toBe("10%");
    expect(formatBps(1250)).toBe("12.5%");
    expect(parsePercentToBps("12.5%")).toBe(1250);
    expect(parsePercentToBps("10")).toBe(1000);
    expect(parsePercentToBps("75")).toBeNull();
  });

  it("keeps unknown distinct from zero", () => {
    expect(formatMoney(null)).toBe("Not recorded");
    expect(formatMoney(0)).toBe("£0.00");
    expect(formatMoney(110000, { whole: true })).toBe("£1,100");
    expect(sumKnown([100, null])).toBeNull();
    expect(sumKnown([100, 200])).toBe(300);
  });
});

describe("London business dates", () => {
  it("uses London dates across the clock changes", () => {
    expect(londonIsoDate(new Date("2026-09-30T23:30:00Z"))).toBe("2026-10-01"); // BST
    expect(londonIsoDate(new Date("2026-10-31T23:30:00Z"))).toBe("2026-10-31"); // GMT
    expect(londonIsoDate(new Date("2026-03-28T23:30:00Z"))).toBe("2026-03-28");
    expect(londonIsoDate(new Date("2026-03-29T23:30:00Z"))).toBe("2026-03-30");
  });

  it("works out periods and comparisons like the database", () => {
    expect(monthBounds("2028-02-10")).toEqual({ from: "2028-02-01", to: "2028-02-29" });
    expect(previousPeriod("2026-10-01", "2026-10-31")).toEqual({ from: "2026-09-01", to: "2026-09-30" });
    expect(previousPeriod("2026-01-01", "2026-03-31")).toEqual({ from: "2025-10-01", to: "2025-12-31" });
    expect(previousPeriod("2026-10-10", "2026-10-19")).toEqual({ from: "2026-09-30", to: "2026-10-09" });
    expect(daysBetweenInclusive("2026-03-28", "2026-03-30")).toBe(3);
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(presetRange("last_month", "2026-01-15")).toEqual({ from: "2025-12-01", to: "2025-12-31" });
    expect(isIsoDate("2026-02-30")).toBe(false);
    expect(isIsoDate("2026-02-28")).toBe(true);
  });
});

describe("CSV export", () => {
  it("neutralises spreadsheet formulas", () => {
    expect(csvCell("=HYPERLINK(\"x\")")).toBe("\"'=HYPERLINK(\"\"x\"\")\"");
    expect(csvCell("+44 7700")).toBe("'+44 7700");
    expect(csvCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(csvCell("-cmd")).toBe("'-cmd");
    expect(csvCell(-12)).toBe("-12");
    expect(csvCell("a\nb")).toBe("a b");
    expect(csvCell(null)).toBe("");
  });

  it("writes pence as decimal pounds and safe file names", () => {
    expect(penceForCsv(123450)).toBe("1234.50");
    expect(penceForCsv(-2000)).toBe("-20.00");
    expect(penceForCsv(null)).toBe("");
    expect(toCsv(["A", "B"], [[1, "x,y"]])).toBe("A,B\r\n1,\"x,y\"\r\n");
    expect(safeFileName("RI Heating / Oct 2026", "csv")).toBe("RI-Heating-Oct-2026.csv");
  });
});

describe("quotation import", () => {
  const headers = ["Quote No", "Customer Email", "Mobile", "Quote Value", "Date Issued", "Valid Until", "Status", "VAT", "Customer Name"];
  const rows = [
    ["Q-1", "Kay@Example.com", "07700 900123", "£1,250.00", "01/10/2026", "31/12/2026", "Open", "inc VAT", "Kay"],
    ["Q-1", "", "", "10", "", "", "", "", ""],
    ["", "x@example.com", "", "10", "", "", "", "", ""],
    ["Q-2", "", "", "abc", "32/13/2026", "01/01/2026", "Weird", "maybe", ""],
    ["Q-3", "=cmd|' /C calc'!A0", "", "", "05/11/2026", "01/11/2026", "expired", "", ""],
  ];

  it("recognises headings", () => {
    expect(suggestQuotationMapping(headers)).toEqual(["reference", "email", "mobile", "amount", "issued_on", "expires_on", "status", "vat_treatment", "customer_name"]);
  });

  it("parses UK dates and currency and reports issues without guessing", () => {
    const prepared = prepareQuotationRows(headers, rows, suggestQuotationMapping(headers), { today: "2026-12-20" });
    const [first, dup, noRef, bad, formula] = prepared.rows;
    expect(first.data).toMatchObject({ reference: "Q-1", email: "kay@example.com", mobile: "+447700900123", amount_pence: "125000", issued_on: "2026-10-01", expires_on: "2026-12-31", status: "outstanding", vat_treatment: "inc_vat" });
    expect(first.issues).toEqual([]);
    expect(dup.blocked && dup.issues.includes("duplicate_in_file")).toBe(true);
    expect(noRef.blocked && noRef.issues.includes("missing_reference")).toBe(true);
    expect(bad.data.amount_pence).toBeNull();
    expect(bad.issues).toEqual(expect.arrayContaining(["invalid_amount", "invalid_issue_date", "unknown_status", "unknown_vat", "no_customer_identifier", "price_expired"]));
    expect(formula.issues).toEqual(expect.arrayContaining(["formula_text", "expiry_before_issue", "price_expired"]));
    expect(formula.data.email).toBeNull();
    expect(prepared.counts).toMatchObject({ total: 5, importable: 3, blocked: 2, totalValuePence: 125000, unknownValue: 2 });
  });

  it("never sends the customer's name for matching and writes an error report", async () => {
    const prepared = prepareQuotationRows(headers, rows, suggestQuotationMapping(headers), { today: "2026-12-20" });
    expect(toImportPayload(prepared.importable)[0]).not.toHaveProperty("customer_name");
    const report = quotationErrorReport(prepared, [{ row: 5, outcome: "invalid" }]);
    expect(report.split("\r\n")[0]).toBe("Row,Reference,Outcome,Issues");
    expect(report).toContain("Same reference appears earlier");
    expect(await sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

const snapshot = (over: Partial<ReportSnapshot["current"]> = {}): ReportSnapshot => {
  const figures = {
    customers_contacted: 0, emails_submitted: null, email_campaigns_sent: 0, sms_submitted: 0, sms_delivered: 0, sms_failed: 0, email_delivered: null,
    unique_replies: 1, interested: 1, qualified: 0, handovers: 0, appointments_arranged: 0, quotations_recovered: 0, jobs_won: 1, jobs_completed: 1,
    paying_jobs: 1, recovered_revenue_pence: 1000000, revenue_by_source: { reply: 1000000 }, commission_pence: 100000, running_charges_pence: 10000,
    other_client_costs_pence: null, ...over,
  };
  return {
    schema: 1, audience: "client", client: { id: "c", name: "Fictional Heating Ltd" },
    period: { from: "2026-10-01", to: "2026-10-31", previous_from: "2026-09-01", previous_to: "2026-09-30", timezone: "Europe/London" },
    current: figures, previous: { ...figures, recovered_revenue_pence: 0, revenue_by_source: {}, unique_replies: 0 },
    rates: {
      sms_reply_rate: { numerator: 1, denominator: 0, value: null }, email_reply_rate: { numerator: 0, denominator: 0, value: null }, interest_rate: { numerator: 1, denominator: 1, value: 1 },
      sms_delivery_rate: { numerator: 0, denominator: 0, value: null }, handover_to_paying: { numerator: 1, denominator: 0, value: null },
    },
    commercial: { recovered_revenue_pence: 1000000, commission_pence: 100000, running_charges_pence: 10000, total_fees_pence: 110000, revenue_after_fees_pence: 890000, revenue_to_fee_multiple: 9.09, roi: null, roi_note: "ROI is not shown." },
    outstanding_actions: { awaiting_client_update: 2, completed_unpaid: 0, quotations_price_review: 0 },
    recommendations: [{ title: "Follow up interested customers", evidence: "1 interested reply, 0 handed over" }],
    discrepancies: { attribution_issues: 7, unverified_payments: 0, disputed_payments: 0, commission_out_of_sync: 0 },
    internal: null, generated_at: "2026-11-03T09:00:00.000Z",
  };
};

describe("report metrics", () => {
  it("gives the commercial return example", () => {
    expect(commercialReturn(1000000, 100000, 10000)).toEqual({ totalFeesPence: 110000, revenueAfterFeesPence: 890000, multiple: 9.09 });
    expect(commercialReturn(1000000, 0, 0).multiple).toBeNull();
    expect(formatMultiple(9.09)).toBe("9.09x");
    expect(formatMultiple(null)).toBe("Unavailable");
  });

  it("shows unavailable for zero denominators and avoids percentages from zero", () => {
    expect(formatRate({ numerator: 0, denominator: 0, value: null })).toBe("Unavailable");
    expect(formatRate({ numerator: 1, denominator: 3, value: 0.3333 })).toBe("33.3%");
    expect(compare(5, 0).direction).toBe("new");
    expect(compare(0, 0).label).toBe("No change");
    expect(compare(150, 100).label).toBe("Up 50 (50%) on the previous period");
  });

  it("summarises from snapshot figures only", () => {
    const lines = executiveSummary(snapshot());
    expect(lines[0]).toContain("£10,000");
    expect(lines.join(" ")).toContain("9.09x");
    expect(executiveSummary(snapshot({ recovered_revenue_pence: 0, paying_jobs: 0 }))[0]).toContain("No confirmed recovered revenue");
  });
});

describe("report PDF", () => {
  it("is deterministic, multi-page with page numbers, and omits internal details for clients", async () => {
    const a = await renderReportPdf(snapshot(), { kind: "monthly", version: 1, status: "approved", approvedAt: "2026-11-04T10:00:00Z" });
    const b = await renderReportPdf(snapshot(), { kind: "monthly", version: 1, status: "approved", approvedAt: "2026-11-04T10:00:00Z" });
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
    const text = Buffer.from(a).toString("latin1");
    expect(text.startsWith("%PDF")).toBe(true);
    const { PDFDocument } = await import("pdf-lib");
    const doc = await PDFDocument.load(a);
    expect(doc.getPageCount()).toBeGreaterThanOrEqual(2);
    expect(doc.getTitle()).toContain("Fictional Heating Ltd");
    // Text is drawn as hex strings in uncompressed content streams.
    const hex = (t: string) => Buffer.from(t, "latin1").toString("hex").toUpperCase();
    const contents = (bytes: Uint8Array) => {
      const raw = Buffer.from(bytes);
      const out: string[] = [];
      let i = 0;
      while ((i = raw.indexOf("stream", i)) !== -1) {
        const start = raw[i + 6] === 0x0d ? i + 8 : i + 7;
        const end = raw.indexOf("endstream", start);
        if (end === -1) break;
        try { out.push(inflateSync(raw.subarray(start, end)).toString("latin1")); } catch { out.push(raw.subarray(start, end).toString("latin1")); }
        i = end + 9;
      }
      return out.join("\n");
    };
    const body = contents(a);
    expect(body).toContain(hex("Confirmed recovered revenue"));
    expect(body).not.toContain(hex("Internal only"));
    expect(body).not.toContain(hex("Attribution issues"));
    const internal = await renderReportPdf({ ...snapshot(), audience: "internal", internal: { operating_costs_pence: 5000, operating_costs_recorded: 1 } }, { kind: "internal", version: 1, status: "awaiting_review" });
    const itext = contents(internal);
    expect(itext).toContain(hex("Internal only"));
    expect(itext).toContain(hex("DRAFT FOR REVIEW"));
  });

  it("keeps text within the standard font's characters", () => {
    expect(pdfSafe("£10 → £20 – done ✓")).toBe("£10 to £20 – done ?");
  });
});
