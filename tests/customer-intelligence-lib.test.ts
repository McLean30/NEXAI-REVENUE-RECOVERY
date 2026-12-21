import { describe, expect, it } from "vitest";
import { calcScenario, ILLUSTRATIVE_PRESETS } from "@/lib/customer-intelligence/scenario";
import { describeRule, validateRule, STARTER_RULES, type Rule } from "@/lib/customer-intelligence/rules";
import { nextStages, priorityBand, OPPORTUNITY_TYPES, TYPE_LABELS, STAGES, STAGE_LABELS } from "@/lib/customer-intelligence/labels";
import { normaliseUkMobile, parseUkDate, prepareProspectRows, suggestProspectMapping, toProspectPayload } from "@/lib/customer-intelligence/prospect-import";

describe("revenue potential calculator (mirrors nrr_private.calc_scenario)", () => {
  const base = {
    database_size: 12000, eligible_audience: 10000, response_rate_bps: 500, qualification_rate_bps: 4000, conversion_rate_bps: 2500,
    average_job_value_pence: 30000, refund_rate_bps: 200, commission_bps: 1000, running_costs_pence: 50000, campaign_costs_pence: 23000,
  };
  it("applies rates sequentially to the eligible audience", () => {
    const r = calcScenario(base);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect([r.responses, r.qualified_leads, r.paying_jobs]).toEqual([500, 200, 50]);
    expect(r.gross_revenue_pence).toBe(1_500_000);
    expect(r.refunds_pence).toBe(30_000);
    expect(r.net_revenue_pence).toBe(1_470_000);
    expect(r.commission_pence).toBe(147_000);
    expect(r.costs_total_pence).toBe(220_000);
    expect(r.client_revenue_after_fees_pence).toBe(1_250_000);
    expect(r.return_multiple).toBe(6.68);
    expect(r.roi_percent).toBe(568.2);
  });
  it("rounds people down at each step", () => {
    const r = calcScenario({ eligible_audience: 33, response_rate_bps: 1000, qualification_rate_bps: 5000, conversion_rate_bps: 5000, average_job_value_pence: 10000 });
    expect(r.ok && [r.responses, r.qualified_leads, r.paying_jobs]).toEqual([3, 1, 0]);
  });
  it("has no return multiple when there are no costs (zero denominator)", () => {
    const r = calcScenario({ eligible_audience: 100, response_rate_bps: 1000, qualification_rate_bps: 10000, conversion_rate_bps: 10000, average_job_value_pence: 100 });
    expect(r.ok && r.return_multiple).toBeNull();
    expect(r.ok && r.roi_percent).toBeNull();
  });
  it("rounds commission and refunds half up to the penny", () => {
    const r = calcScenario({ eligible_audience: 1, response_rate_bps: 10000, qualification_rate_bps: 10000, conversion_rate_bps: 10000, average_job_value_pence: 5, commission_bps: 1000, refund_rate_bps: 1000 });
    expect(r.ok && r.refunds_pence).toBe(1); // 0.5p → 1p
    expect(r.ok && r.commission_pence).toBe(0); // 4p × 10% = 0.4p → 0p
  });
  it("reports missing and invalid inputs instead of guessing", () => {
    const missing = calcScenario({ eligible_audience: null, response_rate_bps: 100, qualification_rate_bps: 100, conversion_rate_bps: 100, average_job_value_pence: null });
    expect(missing.ok).toBe(false);
    expect(!missing.ok && missing.missing).toEqual(["eligible_audience", "average_job_value_pence"]);
    const bad = calcScenario({ ...base, response_rate_bps: 12000, average_job_value_pence: -1 });
    expect(!bad.ok && bad.invalid).toContain("average_job_value_pence");
    const over = calcScenario({ ...base, eligible_audience: 20000 });
    expect(!over.ok && over.invalid).toContain("eligible_audience");
    const frac = calcScenario({ ...base, eligible_audience: 10.5 });
    expect(frac.ok).toBe(false);
  });
  it("presets are clearly illustrative and valid", () => {
    for (const p of Object.values(ILLUSTRATIVE_PRESETS)) expect(calcScenario({ ...base, ...p }).ok).toBe(true);
  });
});

describe("segment rules", () => {
  it("validates fields, comparisons and depth", () => {
    expect(validateRule({ op: "and", rules: [{ field: "dormancy_months", cmp: "gte", value: 12 }] })).toBeNull();
    expect(validateRule({ field: "password", cmp: "eq", value: 1 } as Rule)).toMatch(/Unknown field/);
    expect(validateRule({ field: "dormancy_months", cmp: "gte", value: "12" } as Rule)).toMatch(/number/);
    expect(validateRule({ field: "high_value", cmp: "gt", value: 1 } as Rule)).toMatch(/can't be compared/);
    expect(validateRule({ field: "tags", cmp: "in", value: [] } as Rule)).toMatch(/at least one/);
    let deep: Rule = { field: "replied", cmp: "eq", value: true };
    for (let i = 0; i < 6; i++) deep = { op: "and", rules: [deep] };
    expect(validateRule(deep)).toMatch(/nested/);
    const many: Rule = { op: "or", rules: Array.from({ length: 51 }, () => ({ field: "replied", cmp: "eq", value: true }) as Rule) };
    expect(validateRule(many)).toMatch(/50/);
  });
  it("describes rules in plain English", () => {
    expect(describeRule({ op: "and", rules: [{ field: "dormancy_months", cmp: "gte", value: 12 }, { op: "or", rules: [{ field: "value_pence", cmp: "gte", value: 100000 }, { field: "high_value", cmp: "eq", value: true }] }] }))
      .toBe("Months since last activity is at least 12 months and (Historical value is at least £1,000 or High-value customer is yes)");
    expect(describeRule({ field: "next_service_days", cmp: "is_null" })).toBe("Days until next service due is unknown");
  });
  it("starter rules are valid", () => {
    for (const s of STARTER_RULES) expect(validateRule(s.rule)).toBeNull();
  });
});

describe("opportunity labels and transitions", () => {
  it("labels every type and stage", () => {
    for (const t of OPPORTUNITY_TYPES) expect(TYPE_LABELS[t]).toBeTruthy();
    for (const s of STAGES) expect(STAGE_LABELS[s]).toBeTruthy();
  });
  it("mirrors the database transitions (outcomes come from records)", () => {
    expect(nextStages("new")).toEqual(["under_review", "approved", "dismissed", "snoozed"]);
    expect(nextStages("paid")).toEqual([]);
    expect(nextStages("contacted")).toEqual(["lost"]);
    expect(nextStages("dismissed")).toEqual(["under_review"]);
  });
  it("bands priority without implying probability", () => {
    expect(priorityBand(70).label).toBe("High");
    expect(priorityBand(69).label).toBe("Medium");
    expect(priorityBand(39).label).toBe("Low");
  });
});

describe("prospect import", () => {
  it("suggests a mapping", () => {
    expect(suggestProspectMapping(["First Name", "Surname", "Email Address", "Mobile", "Post Code", "Last Service Date", "Total Spend", "Service"]))
      .toEqual(["first_name", "last_name", "email", "mobile", "postcode", "last_date", "value", "service"]);
  });
  it("parses UK dates and rejects impossible ones", () => {
    expect(parseUkDate("31/12/2023")).toBe("2023-12-31");
    expect(parseUkDate("1/2/24")).toBe("2024-02-01");
    expect(parseUkDate("2024-02-30")).toBeNull();
    expect(parseUkDate("12/31/2023")).toBeNull();
  });
  it("normalises UK mobiles", () => {
    expect(normaliseUkMobile("07700 900123")).toBe("+447700900123");
    expect(normaliseUkMobile("+44 7700 900123")).toBe("+447700900123");
    expect(normaliseUkMobile("0141 496 0000")).toBeNull();
  });
  it("flags issues and duplicates without dropping rows", () => {
    const mapping = suggestProspectMapping(["Name", "Email", "Mobile", "Last Date", "Spend"]);
    const { rows, issues } = prepareProspectRows([
      ["Ann Smith", "ann@x.test", "07700900001", "10/01/2023", "£450.00"],
      ["Ben", "ANN@x.test", "", "2099-01-01", ""],
      ["", "bad-email", "123", "31/02/2020", "abc"],
    ], mapping, "2026-12-21");
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ first_name: "Ann", last_name: "Smith", value_pence: "45000", last_date: "2023-01-10", mobile: "+447700900001", issues: [] });
    expect(rows[1].issues).toEqual(expect.arrayContaining(["future_date", "duplicate"]));
    expect(rows[2].issues).toEqual(expect.arrayContaining(["invalid_email", "invalid_mobile", "invalid_date", "invalid_value", "missing_name", "no_contact"]));
    expect(issues.duplicate).toBe(1);
    expect(toProspectPayload(rows)[0]).not.toHaveProperty("issues");
  });
});
