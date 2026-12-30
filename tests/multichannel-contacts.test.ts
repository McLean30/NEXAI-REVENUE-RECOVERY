import { describe, expect, it } from "vitest";
import { analyseColumns, analyseDateFormats, targetsFrom } from "@/lib/contacts/mapping";
import { checkMapping, suggestMapping } from "@/lib/contacts/fields";
import { isUkMobileE164, normalisePhone, parseMoneyToPence, smsNumberFor } from "@/lib/contacts/normalise";
import { contactImportRowSchema, normalisePostcode, validateRows } from "@/lib/contacts/validate";

const TODAY = new Date("2026-12-19T12:00:00Z");

describe("UK phone normalisation", () => {
  it("normalises the common ways a UK mobile is written to E.164", () => {
    for (const raw of ["07700 900123", "+44 7700 900123", "0044 7700 900123", "447700900123", "7700900123", "(07700) 900-123", "+44 (0)7700 900123"]) {
      expect(normalisePhone(raw)).toEqual({ ok: true, value: "+447700900123", kind: "uk_mobile" });
    }
  });

  it("does not treat 070 personal numbers or 076 pagers as mobiles", () => {
    expect(normalisePhone("07012 345678")).toMatchObject({ ok: true, kind: "uk_landline" });
    expect(normalisePhone("07600 123456")).toMatchObject({ ok: true, kind: "uk_landline" });
    expect(normalisePhone("07624 123456")).toMatchObject({ ok: true, kind: "uk_mobile" });
    expect(isUkMobileE164("+447012345678")).toBe(false);
  });

  it("keeps international numbers and rejects nonsense", () => {
    expect(normalisePhone("+353 87 123 4567")).toEqual({ ok: true, value: "+353871234567", kind: "international" });
    expect(normalisePhone("call me")).toEqual({ ok: false, reason: "invalid_phone" });
    expect(normalisePhone("0770")).toEqual({ ok: false, reason: "invalid_phone" });
  });

  it("finds the SMS number: the explicit mobile, else a UK mobile in the telephone field", () => {
    expect(smsNumberFor({ mobile_e164: "+447700900999", phone: "+442079460000" })).toBe("+447700900999");
    expect(smsNumberFor({ mobile_e164: null, phone: "+447700900123" })).toBe("+447700900123");
    expect(smsNumberFor({ mobile_e164: null, phone: "+442079460000" })).toBeNull();
  });
});

describe("money and postcodes", () => {
  it("parses spreadsheet money into pence, null when unknown (never 0)", () => {
    expect(parseMoneyToPence("£1,250.50")).toBe(125050);
    expect(parseMoneyToPence("99")).toBe(9900);
    expect(parseMoneyToPence("0")).toBe(0);
    expect(parseMoneyToPence("")).toBeNull();
    expect(parseMoneyToPence("about £200")).toBeNull();
  });

  it("formats UK postcodes and refuses junk", () => {
    expect(normalisePostcode("sw1a1aa")).toBe("SW1A 1AA");
    expect(normalisePostcode(" ls1  4ap ")).toBe("LS1 4AP");
    expect(normalisePostcode("D02 X285")).toBe("D02 X285");
    expect(normalisePostcode("!!!")).toBeNull();
  });
});

describe("column recognition for phone and mobile headings", () => {
  it.each([
    ["Mobile"], ["Mobile Number"], ["mobile_phone"], ["Phone"], ["Telephone"], ["Tel No"], ["Contact Number"], ["Cell"],
  ])("recognises %s as a number column", (header) => {
    const t = suggestMapping(["Email", header])[1];
    expect(["phone", "mobile"]).toContain(t);
  });

  it("recognises SMS-specific headings as the SMS mobile", () => {
    expect(suggestMapping(["Email", "SMS Number"])[1]).toBe("mobile");
    expect(suggestMapping(["Email", "Cell Phone"])[1]).toBe("mobile");
    expect(suggestMapping(["Email", "SMS Consent"])[1]).toBe("sms_marketing_consent");
  });

  it("splits a mobile column and a landline column instead of dropping one", () => {
    const rows = Array.from({ length: 10 }, (_, i) => [`a${i}@x.example`, `07700 9001${10 + i}`, `0113 496 01${10 + i}`]);
    const m = targetsFrom(analyseColumns(["Email", "Mobile", "Home Phone"], rows));
    expect(m).toEqual(["email", "mobile", "phone"]);
  });

  it("suggests a single column of UK mobiles as the SMS mobile, not the telephone", () => {
    const rows = [["a@x.example", "07700 900111"], ["b@x.example", "07700 900112"]];
    expect(targetsFrom(analyseColumns(["Email", "Mobile"], rows))).toEqual(["email", "mobile"]);
    expect(targetsFrom(analyseColumns(["Email", "Mobile number"], rows))).toEqual(["email", "mobile"]);
    expect(targetsFrom(analyseColumns(["Email", "Phone"], rows))).toEqual(["email", "mobile"]);
    expect(targetsFrom(analyseColumns(["Email", "Contact number"], rows))).toEqual(["email", "mobile"]);
  });

  it("keeps landlines, and numbers named as a landline or telephone, as the telephone", () => {
    const landlines = [["a@x.example", "0141 496 0001"], ["b@x.example", "020 7946 0112"]];
    expect(targetsFrom(analyseColumns(["Email", "Phone"], landlines))).toEqual(["email", "phone"]);
    const mobiles = [["a@x.example", "07700 900111"], ["b@x.example", "07700 900112"]];
    expect(targetsFrom(analyseColumns(["Email", "Telephone"], mobiles))).toEqual(["email", "phone"]);
    expect(targetsFrom(analyseColumns(["Email", "Landline"], mobiles))).toEqual(["email", "phone"]);
    const both = [["a@x.example", "07700 900111", "0141 496 0001"], ["b@x.example", "07700 900112", "020 7946 0112"]];
    expect(targetsFrom(analyseColumns(["Email", "Mobile", "Telephone"], both))).toEqual(["email", "mobile", "phone"]);
  });

  it("suggests service dates as the last service date, not the last purchase date", () => {
    const rows = [["a@x.example", "Boiler service", "14/02/2024"], ["b@x.example", "Repair", "03/11/2023"]];
    for (const header of ["Last service date", "Last Service Date", "Service date", "Date of last service", "Last serviced", "Service completed"]) {
      expect(targetsFrom(analyseColumns(["Email", "Last completed service", header], rows))).toEqual(["email", "last_completed_service", "last_service_date"]);
    }
    const both = [["a@x.example", "10/01/2024", "14/02/2024"], ["b@x.example", "09/09/2023", "03/11/2023"]];
    expect(targetsFrom(analyseColumns(["Email", "Last purchase date", "Last service date"], both))).toEqual(["email", "last_purchase_date", "last_service_date"]);
    // Purchases, visits and invoices are still the last purchase date; "next service" is the due date.
    expect(targetsFrom(analyseColumns(["Email", "Last visit"], rows.map((r) => [r[0], r[2]])))).toEqual(["email", "last_purchase_date"]);
    expect(targetsFrom(analyseColumns(["Email", "Next service due"], rows.map((r) => [r[0], r[2]])))).toEqual(["email", "next_service_due"]);
  });

  it("checks service dates for ambiguous day/month order", () => {
    const rows = [["a@x.example", "03/04/2024"], ["b@x.example", "05/06/2023"]];
    const mapping = targetsFrom(analyseColumns(["Email", "Last service date"], rows));
    expect(analyseDateFormats(["Email", "Last service date"], rows, mapping)).toMatchObject({ columns: ["Last service date"], needsDecision: true });
  });

  it("accepts a file whose only contact column is a mobile", () => {
    expect(checkMapping(["full_name", "mobile"])).toEqual([]);
  });
});

describe("validation of multichannel rows", () => {
  const headers = ["Name", "Email", "Mobile", "Telephone", "SMS Consent", "SMS Consent Date", "Postcode", "Next Service Due", "Total Spend", "Quote Ref"];
  const map = ["full_name", "email", "mobile", "phone", "sms_marketing_consent", "sms_consent_date", "postcode", "next_service_due", "customer_value", "quote_reference"] as const;
  const run = (rows: string[][]) => validateRows(headers, rows, [...map], TODAY);

  it("supports email-only, mobile-only and both", () => {
    const v = run([
      ["Email Only", "e@x.example", "", "", "", "", "", "", "", ""],
      ["Mobile Only", "", "07700 900201", "", "", "", "", "", "", ""],
      ["Both", "b@x.example", "07700 900202", "", "", "", "", "", "", ""],
    ]);
    expect(v.rows.map((r) => r.record && [r.record.email, r.record.mobile])).toEqual([
      ["e@x.example", null], [null, "+447700900201"], ["b@x.example", "+447700900202"],
    ]);
    expect(v.rows[1].issues.map((i) => i.code)).toContain("mobile_only");
    expect(v.summary.mobileOnly).toBe(1);
    expect(v.summary.withMobile).toBe(2);
  });

  it("never treats a mobile number as SMS permission", () => {
    const v = run([["Mo", "", "07700 900203", "", "", "", "", "", "", ""]]);
    expect(v.rows[0].record?.sms_eligibility_status).toBe("unknown");
  });

  it("records SMS consent only with a date; otherwise it needs review", () => {
    const v = run([
      ["Dated", "", "07700 900204", "", "Yes", "01/11/2026", "", "", "", ""],
      ["Undated", "", "07700 900205", "", "Yes", "", "", "", "", ""],
    ]);
    expect(v.rows[0].record?.sms_eligibility_status).toBe("consent_recorded");
    expect(v.rows[1].record?.sms_eligibility_status).toBe("pending_review");
    expect(v.rows[1].issues.map((i) => i.code)).toContain("sms_consent_without_evidence");
  });

  it("turns an SMS opt-out into an SMS suppression without touching email eligibility", () => {
    const v = run([["Stop", "s@x.example", "07700 900206", "", "STOP", "", "", "", "", ""]]);
    const r = v.rows[0].record!;
    expect(r).toMatchObject({ sms_opt_out: true, sms_eligibility_status: "ineligible", suppress_reason: null, eligibility_status: "unknown" });
    expect(v.summary.smsOptOuts).toBe(1);
  });

  it("keeps a landline in the mobile column as the telephone, flagged", () => {
    const v = run([["Land", "l@x.example", "0113 496 0000", "", "", "", "", "", "", ""]]);
    expect(v.rows[0].record).toMatchObject({ mobile: null, phone: "+441134960000" });
    expect(v.rows[0].issues.map((i) => i.code)).toContain("not_a_mobile");
  });

  it("reports invalid and missing details instead of guessing", () => {
    const v = run([
      ["Bad", "", "07700", "", "", "", "", "", "", ""],
      ["Bad bits", "x@x.example", "nope", "", "", "", "!!!", "soon", "lots", ""],
    ]);
    expect(v.rows[0].status).toBe("rejected");
    expect(v.rows[0].issues[0].code).toBe("missing_contact_details");
    const codes = v.rows[1].issues.map((i) => i.code);
    expect(codes).toEqual(expect.arrayContaining(["invalid_mobile", "invalid_postcode", "invalid_date", "invalid_value"]));
    expect(v.rows[1].record).toMatchObject({ mobile: null, postcode: null, next_service_due: null, historical_value_pence: null });
  });

  it("detects mobile-only duplicates within the file", () => {
    const v = run([
      ["Mo", "", "07700 900207", "", "", "", "", "", "", ""],
      ["Mo again", "", "+44 7700 900207", "", "", "", "", "", "", ""],
    ]);
    expect(v.rows[1]).toMatchObject({ status: "duplicate", duplicateOf: 2 });
  });

  it("parses service history, value and quotation references", () => {
    const v = run([["Svc", "v@x.example", "", "", "", "", "ls1 4ap", "01/03/2027", "£1,200.00", "Q-1; Q-2, Q-1"]]);
    expect(v.rows[0].record).toMatchObject({ postcode: "LS1 4AP", next_service_due: "2027-03-01", historical_value_pence: 120000, quote_refs: ["Q-1", "Q-2"] });
  });

  it("the server schema re-applies SMS evidence rules and accepts older rows without the new fields", () => {
    const base = {
      row_number: 2, email: "a@x.example", first_name: null, last_name: null, customer_reference: null, phone: null, previous_service: null,
      previous_category: null, customer_type: null, last_purchase_date: null, notes: null, additional_fields: {}, eligibility_status: "unknown",
      permission_basis: "not_recorded", consent_date: null, consent_source: null, marketing_preference: null, opt_out_exercised: null,
      last_marketing_contact_at: null, suppress_reason: null,
    };
    const legacy = contactImportRowSchema.parse(base);
    expect(legacy).toMatchObject({ mobile: null, sms_eligibility_status: "unknown", sms_opt_out: false, quote_refs: [] });
    const forged = contactImportRowSchema.parse({ ...base, mobile: "+447700900300", sms_eligibility_status: "consent_recorded" });
    expect(forged.sms_eligibility_status).toBe("pending_review");
    expect(contactImportRowSchema.safeParse({ ...base, sms_eligibility_status: "verified_eligible" }).success).toBe(false);
    expect(contactImportRowSchema.safeParse({ ...base, email: null }).success).toBe(false);
    expect(contactImportRowSchema.safeParse({ ...base, email: null, mobile: "+447700900301" }).success).toBe(true);
  });
});
