import { describe, expect, it } from "vitest";
import { checkMapping, suggestMapping } from "@/lib/contacts/fields";
import { isValidEmail, normaliseEmail, parseConsentSignal, parseUkDate, splitFullName } from "@/lib/contacts/normalise";
import { contactImportRowSchema, validateRows } from "@/lib/contacts/validate";
import { verificationProblems } from "@/lib/contacts/eligibility";
import { compactFilters, segmentFiltersSchema } from "@/lib/contacts/segments";
import { buildCustomerAnalysisPayload, MIN_GROUP_SIZE } from "@/lib/contacts/analysis";

const TODAY = new Date("2026-11-25T12:00:00Z");

describe("column mapping suggestions", () => {
  it("maps a trades-style export", () => {
    // A service date is the last service date, not the last purchase date.
    expect(suggestMapping(["Customer Name", "Email", "Last Job", "Service Date"])).toEqual([
      "full_name", "email", "previous_service", "last_service_date",
    ]);
  });
  it("maps a retail-style export", () => {
    expect(suggestMapping(["First Name", "Surname", "Email Address", "Last Purchase"])).toEqual([
      "first_name", "last_name", "email", "last_purchase_date",
    ]);
  });
  it("ignores unknown columns by default and never maps a field twice", () => {
    expect(suggestMapping(["Email", "E-mail", "Favourite Colour"])).toEqual(["email", "__ignore", "__ignore"]);
  });
  it("uses loose matches for wordy headers", () => {
    expect(suggestMapping(["Customer Email Address", "Date of last visit"])).toEqual(["email", "last_purchase_date"]);
  });
  it("flags missing email, duplicate targets and name conflicts", () => {
    expect(checkMapping(["first_name", "__ignore"]).map((p) => p.code)).toEqual(["no_email"]);
    expect(checkMapping(["email", "phone", "phone"]).map((p) => p.code)).toEqual(["duplicate_target"]);
    expect(checkMapping(["email", "full_name", "first_name"]).map((p) => p.code)).toEqual(["name_conflict"]);
    expect(checkMapping(["email", "__additional", "__additional", "__ignore", "__ignore"])).toEqual([]);
  });
});

describe("normalisation", () => {
  it.each([
    [" Jane.Doe@Example.TEST ", "jane.doe@example.test"],
    ["mailto:sam@shop.example", "sam@shop.example"],
    ["<pat@site.example>", "pat@site.example"],
  ])("normaliseEmail(%j)", (raw, expected) => expect(normaliseEmail(raw)).toBe(expected));

  it.each([
    ["jane@example.test", true],
    ["first.last+tag@sub.example.co.uk", true],
    ["no-at-sign.example", false],
    ["two@@example.test", false],
    ["jane@localhost", false],
    ["jane@example", false],
    ["jane..doe@example.test", false],
    ["jane doe@example.test", false],
    [`${"a".repeat(65)}@example.test`, false],
  ])("isValidEmail(%j) = %s", (email, ok) => expect(isValidEmail(email)).toBe(ok));

  it.each([
    ["2024-01-10", "2024-01-10"],
    ["10/01/2024", "2024-01-10"],
    ["10-01-2024", "2024-01-10"],
    ["10.01.24", "2024-01-10"],
    ["1 March 2023", "2023-03-01"],
    ["3rd Mar 2023", "2023-03-03"],
    ["March 3, 2023", "2023-03-03"],
    ["2024-01-10T09:30:00Z", "2024-01-10"],
    ["10/01/2024 14:30", "2024-01-10"],
    ["", null],
  ])("parseUkDate(%j) = %j", (raw, expected) => expect(parseUkDate(raw, TODAY)).toEqual({ ok: true, value: expected }));

  it.each([["31/02/2024"], ["13/13/2024"], ["yesterday"], ["2024"], ["45123"]])("rejects %j", (raw) => {
    expect(parseUkDate(raw, TODAY)).toEqual({ ok: false, reason: "invalid_date" });
  });
  it("rejects future dates", () => expect(parseUkDate("01/01/2030", TODAY)).toEqual({ ok: false, reason: "future_date" }));

  it.each([
    ["Yes", "consent"], ["opted-in", "consent"], ["Soft opt-in", "soft_opt_in"], ["Unsubscribed", "unsubscribed"],
    ["No", "objected"], ["DNC", "objected"], ["", "none"], ["maybe", "unrecognised"], ["Prefers phone", "unrecognised"],
  ])("parseConsentSignal(%j) = %s", (raw, expected) => expect(parseConsentSignal(raw)).toBe(expected));

  it("splits full names without inventing parts", () => {
    expect(splitFullName("Jane Smith")).toEqual({ first: "Jane", last: "Smith" });
    expect(splitFullName("Mary Ann Van Dyke")).toEqual({ first: "Mary", last: "Ann Van Dyke" });
    expect(splitFullName("Cher")).toEqual({ first: "Cher", last: null });
  });
});

describe("row validation", () => {
  const headers = ["Name", "Email", "Last Job", "Service Date", "Marketing", "Consent Date", "Consent Source", "Branch"];
  const mapping = ["full_name", "email", "previous_service", "last_purchase_date", "marketing_consent", "consent_date", "consent_source", "__additional"] as const;
  const run = (rows: string[][]) => validateRows(headers, rows, [...mapping], TODAY);

  it("classifies valid, review, duplicate and rejected rows", () => {
    const { rows, summary } = run([
      ["Jane Smith", "jane@example.test", "Boiler service", "10/01/2024", "", "", "", "North"],
      ["Bad Date", "bd@example.test", "Repair", "31/02/2024", "", "", "", ""],
      ["Jane Again", "JANE@example.test", "", "", "", "", "", ""],
      ["No Email", "", "", "", "", "", "", ""],
      ["Broken", "not-an-email", "", "", "", "", "", ""],
      ["", "", "", "", "", "", "", ""],
    ]);
    expect(rows.map((r) => r.status)).toEqual(["valid", "review", "duplicate", "rejected", "rejected"]);
    expect(summary).toMatchObject({ totalRows: 5, valid: 1, review: 1, duplicate: 1, rejected: 2, blankRowsSkipped: 1 });
    expect(rows[0].record).toMatchObject({
      first_name: "Jane", last_name: "Smith", email: "jane@example.test", last_purchase_date: "2024-01-10",
      eligibility_status: "unknown", additional_fields: { Branch: "North" },
    });
    expect(rows[1].record?.last_purchase_date).toBeNull();
    expect(rows[1].issues.map((i) => i.code)).toEqual(["invalid_date"]);
  });

  it("never assumes consent: blank means unknown", () => {
    const { rows } = run([["A B", "a@example.test", "", "", "", "", "", ""]]);
    expect(rows[0].record).toMatchObject({ eligibility_status: "unknown", permission_basis: "not_recorded", suppress_reason: null });
  });

  it("records consent only with evidence; otherwise flags it for review", () => {
    const { rows } = run([
      ["A B", "a@example.test", "", "", "Yes", "01/05/2022", "Booking form", ""],
      ["C D", "c@example.test", "", "", "Yes", "", "", ""],
      ["E F", "e@example.test", "", "", "Soft opt-in", "", "Invoice", ""],
    ]);
    expect(rows[0].record).toMatchObject({ eligibility_status: "consent_recorded", permission_basis: "consent", consent_date: "2022-05-01" });
    expect(rows[1].status).toBe("review");
    expect(rows[1].record).toMatchObject({ eligibility_status: "pending_review", permission_basis: "consent" });
    expect(rows[2].record).toMatchObject({ eligibility_status: "pending_review", permission_basis: "soft_opt_in" });
    for (const r of rows) expect(r.record?.eligibility_status).not.toBe("verified_eligible");
  });

  it("turns opt-outs into suppressions", () => {
    const { rows, summary } = run([
      ["A B", "a@example.test", "", "", "Unsubscribed", "", "", ""],
      ["C D", "c@example.test", "", "", "No", "", "", ""],
    ]);
    expect(rows[0].record).toMatchObject({ eligibility_status: "ineligible", opt_out_exercised: true, suppress_reason: "unsubscribed" });
    expect(rows[1].record).toMatchObject({ suppress_reason: "marketing_objection" });
    expect(summary.optOuts).toBe(2);
  });

  it("handles 5,000 rows quickly", () => {
    const many = Array.from({ length: 5000 }, (_, i) => [`Customer ${i}`, `c${i}@example.test`, "Service", "01/02/2024", "", "", "", ""]);
    const t = performance.now();
    const { summary } = run(many);
    expect(summary.valid).toBe(5000);
    expect(performance.now() - t).toBeLessThan(1500);
  });
});

describe("server-side row schema", () => {
  const base = {
    row_number: 2, email: "a@example.test", first_name: null, last_name: null, customer_reference: null, phone: null,
    previous_service: null, previous_category: null, customer_type: null, last_purchase_date: null, notes: null,
    additional_fields: {}, eligibility_status: "unknown", permission_basis: "not_recorded", consent_date: null,
    consent_source: null, marketing_preference: null, opt_out_exercised: null, last_marketing_contact_at: null, suppress_reason: null,
  };
  it("accepts a clean row", () => expect(contactImportRowSchema.safeParse(base).success).toBe(true));
  it("rejects un-normalised or invalid emails, bad dates and unknown keys", () => {
    expect(contactImportRowSchema.safeParse({ ...base, email: "A@Example.test" }).success).toBe(false);
    expect(contactImportRowSchema.safeParse({ ...base, last_purchase_date: "2030-01-01" }).success).toBe(false);
    expect(contactImportRowSchema.safeParse({ ...base, last_purchase_date: "10/01/2024" }).success).toBe(false);
    expect(contactImportRowSchema.safeParse({ ...base, client_id: "someone-else" }).success).toBe(false);
  });
  it("refuses 'verified_eligible' from an import", () => {
    expect(contactImportRowSchema.safeParse({ ...base, eligibility_status: "verified_eligible" }).success).toBe(false);
  });
  it("downgrades unsupported evidence claims and enforces opt-outs", () => {
    const r1 = contactImportRowSchema.parse({ ...base, eligibility_status: "consent_recorded" });
    expect(r1.eligibility_status).toBe("pending_review");
    const r2 = contactImportRowSchema.parse({ ...base, eligibility_status: "consent_recorded", consent_date: "2022-01-01", suppress_reason: "unsubscribed" });
    expect(r2).toMatchObject({ eligibility_status: "ineligible", opt_out_exercised: true });
  });
});

describe("eligibility verification rules", () => {
  const ev = {
    eligibility_status: "verified_eligible" as const, permission_basis: "consent" as const, consent_date: "2023-01-01",
    consent_source: "Booking form", evidence_reference: null, opt_out_offered: null, opt_out_exercised: null, similar_products: null,
  };
  it("accepts complete consent evidence from an admin", () => {
    expect(verificationProblems(ev, { suppressed: false, isAdmin: true })).toEqual([]);
  });
  it("blocks operators, suppressed contacts and missing evidence", () => {
    expect(verificationProblems(ev, { suppressed: false, isAdmin: false })).toHaveLength(1);
    expect(verificationProblems(ev, { suppressed: true, isAdmin: true })).toHaveLength(1);
    expect(verificationProblems({ ...ev, consent_date: null, consent_source: null }, { suppressed: false, isAdmin: true })).toHaveLength(2);
    expect(verificationProblems({ ...ev, permission_basis: "soft_opt_in" }, { suppressed: false, isAdmin: true }).length).toBe(3);
  });
});

describe("segment filters", () => {
  it("validates and compacts filters", () => {
    const parsed = segmentFiltersSchema.parse({ activity: "over_12m", service: " boiler ", eligibility: [], last_contact: "any" });
    expect(compactFilters(parsed)).toEqual({ activity: "over_12m", service: "boiler" });
  });
  it("rejects unknown keys and values", () => {
    expect(segmentFiltersSchema.safeParse({ activity: "over_99m" }).success).toBe(false);
    expect(segmentFiltersSchema.safeParse({ sql: "1=1" }).success).toBe(false);
    expect(segmentFiltersSchema.safeParse({ eligibility: ["approved_by_ai"] }).success).toBe(false);
  });
});

describe("AI analysis payload", () => {
  const business = { businessName: "ABC Plumbing & Heating", industry: "Plumbing & Heating", businessDescription: "Family firm.", servicesOffered: ["Boiler servicing"] };
  const agg = {
    total: 1000,
    eligible: 300,
    by_period: [{ period: "12-24 months", total: 860, eligible: 250 }, { period: "unknown", total: 140, eligible: 50 }],
    by_category_period: [
      { category: "Boiler service", period: "12-24 months", total: 850, eligible: 248 },
      { category: "Rare item", period: "12-24 months", total: 3, eligible: 1 },
      { category: "Another rare", period: "12-24 months", total: 4, eligible: 1 },
      { category: null, period: "unknown", total: 140, eligible: 50 },
      { category: "Tiny", period: "0-6 months", total: 2, eligible: 0 },
    ],
  };
  const payload = buildCustomerAnalysisPayload(business, agg);

  it("matches the NRR 01 example shape", () => {
    expect(payload).toMatchObject({ business_name: "ABC Plumbing & Heating", campaign_goal: "Identify reactivation opportunities" });
    expect(payload.customer_segments[0]).toMatchObject({
      segment_name: "Dormant boiler service customers", customer_count: 850, last_purchase_period: "12-24 months",
    });
  });

  it("merges or drops groups below the minimum size", () => {
    expect(payload.customer_segments.every((s) => s.customer_count >= MIN_GROUP_SIZE)).toBe(true);
    expect(payload.customer_segments.find((s) => s.previous_service_category === "Other")?.customer_count).toBe(7);
    expect(payload.customer_segments.some((s) => s.previous_service_category === "Tiny")).toBe(false);
    expect(payload.customer_segments.find((s) => s.previous_service_category === "Other")?.marketing_eligible_count).toBe(0);
  });

  it("contains no personal data", () => {
    const text = JSON.stringify(payload);
    expect(text).not.toMatch(/@/);
    expect(payload.privacy.contains_personal_data).toBe(false);
  });
});
