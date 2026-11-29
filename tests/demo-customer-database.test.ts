// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  DEMO_BUSINESS, DEMO_SEGMENTS, DEMO_SEGMENT_KEYS, demoDatabaseStats, eligibilityIndicator, getDemoContact, getDemoContacts,
  queryDemoContacts,
} from "@/lib/demo/customer-database";
import { buildNrr01DemoPayload, MIN_GROUP_SIZE } from "@/lib/demo/nrr01-payload";
import { DEMO_CLIENT_IDS } from "@/lib/demo/seed";

const contacts = getDemoContacts();

describe("fictional ABC Plumbing & Heating database", () => {
  it("has the demo business profile", () => {
    expect(DEMO_BUSINESS).toMatchObject({
      businessName: "ABC Plumbing & Heating", industry: "Plumbing and Heating", location: "United Kingdom", status: "Demo Client",
    });
  });

  it("has exactly 100 contacts with unique IDs, names and emails", () => {
    expect(contacts).toHaveLength(100);
    expect(new Set(contacts.map((c) => c.id)).size).toBe(100);
    expect(new Set(contacts.map((c) => c.email)).size).toBe(100);
    expect(new Set(contacts.map((c) => `${c.firstName} ${c.lastName}`)).size).toBe(100);
  });

  it("has the required segment sizes, totalling 100", () => {
    const s = demoDatabaseStats(contacts).bySegment;
    expect(s).toEqual({ boiler_service: 30, bathroom_repair: 20, heating_installation: 15, other: 35 });
    expect(Object.values(s).reduce((a, b) => a + b, 0)).toBe(100);
  });

  it("uses only reserved .example emails, no phone numbers, and NOT VERIFIED eligibility", () => {
    for (const c of contacts) {
      expect(c.email).toMatch(/^[a-z]+\.[a-z]+\.\d{3}@[a-z-]+\.example$/);
      expect(c.marketingEligibility).toBe("not_verified");
      expect(c.lastServiceDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(Object.keys(c)).not.toContain("phone");
      expect(c.previousServiceCategory).toBe(DEMO_SEGMENTS[c.segment].category);
    }
  });

  it("treats suppressed contacts as ineligible and the rest as unverified", () => {
    const stats = demoDatabaseStats(contacts);
    expect(stats.byIndicator.eligible).toBe(0);
    expect(stats.byIndicator.ineligible).toBe(stats.suppressed);
    expect(stats.byIndicator.unverified).toBe(100 - stats.suppressed);
    expect(stats.suppressed).toBeGreaterThan(0);
    for (const c of contacts.filter((c) => c.suppressionStatus !== "not_suppressed")) expect(eligibilityIndicator(c)).toBe("ineligible");
  });

  it("is identical on every load (deterministic)", () => {
    expect(JSON.stringify(getDemoContacts())).toBe(JSON.stringify(contacts));
  });

  it("only ABC has a database", () => {
    expect(getDemoContacts(DEMO_CLIENT_IDS.brightside)).toHaveLength(0);
    expect(getDemoContact("abc-demo-001")?.id).toBe("abc-demo-001");
    expect(getDemoContact("nope")).toBeNull();
  });
});

describe("search and filters", () => {
  it("filters by each segment", () => {
    for (const k of DEMO_SEGMENT_KEYS) expect(queryDemoContacts(contacts, { segment: k })).toHaveLength(DEMO_SEGMENTS[k].count);
  });
  it("filters by eligibility indicator", () => {
    const stats = demoDatabaseStats(contacts);
    expect(queryDemoContacts(contacts, { eligibility: "ineligible" })).toHaveLength(stats.byIndicator.ineligible);
    expect(queryDemoContacts(contacts, { eligibility: "unverified" })).toHaveLength(stats.byIndicator.unverified);
    expect(queryDemoContacts(contacts, { eligibility: "eligible" })).toHaveLength(0);
  });
  it("filters by status and recency, combined filters intersect", () => {
    const stats = demoDatabaseStats(contacts);
    expect(queryDemoContacts(contacts, { status: "dormant" })).toHaveLength(stats.byStatus.dormant);
    const both = queryDemoContacts(contacts, { segment: "boiler_service", status: "active" });
    expect(both.every((c) => c.segment === "boiler_service" && c.customerStatus === "active")).toBe(true);
    const r = queryDemoContacts(contacts, { recency: "24m+" });
    expect(r.every((c) => c.customerStatus === "dormant")).toBe(true);
  });
  it("searches names, emails, IDs and services case-insensitively", () => {
    const c = contacts[42];
    expect(queryDemoContacts(contacts, { search: c.lastName.toUpperCase() }).map((x) => x.id)).toContain(c.id);
    expect(queryDemoContacts(contacts, { search: c.email })).toEqual([c]);
    expect(queryDemoContacts(contacts, { search: c.id })).toEqual([c]);
    expect(queryDemoContacts(contacts, { search: "zzzz-no-match" })).toHaveLength(0);
  });
  it("ignores unknown filter values", () => {
    expect(queryDemoContacts(contacts, { segment: "constructor", eligibility: "__proto__", status: "x" })).toHaveLength(100);
  });
});

describe("NRR 01 aggregate payload", () => {
  const payload = buildNrr01DemoPayload(contacts);
  const json = JSON.stringify(payload);

  it("includes the business context, aggregates and test_mode", () => {
    expect(payload.test_mode).toBe(true);
    expect(payload.business_name).toBe("ABC Plumbing & Heating");
    expect(payload.business_description.length).toBeGreaterThan(20);
    expect(payload.services.length).toBeGreaterThan(0);
    expect(payload.target_customer).toBeTruthy();
    expect(payload.campaign_goal).toBeTruthy();
    expect(payload.approved_offer).toBeNull();
    expect(payload.database_summary.total_contacts).toBe(100);
    expect(payload.customer_segments.map((s) => s.customer_count)).toEqual([30, 20, 15, 35]);
    expect(payload.customer_segments.reduce((t, s) => t + s.customer_count, 0)).toBe(100);
    for (const s of payload.customer_segments) {
      expect(s.recency.reduce((t, r) => t + r.customer_count, 0) + s.recency_withheld_small_groups).toBe(s.customer_count);
      for (const r of s.recency) expect(r.customer_count).toBeGreaterThanOrEqual(MIN_GROUP_SIZE);
    }
  });

  it("accepts an optional approved offer", () => {
    expect(buildNrr01DemoPayload(contacts, { approvedOffer: "  10% off a boiler service  " }).approved_offer).toBe("10% off a boiler service");
  });

  it("contains no personal data", () => {
    expect(json).not.toMatch(/@/);
    expect(json).not.toMatch(/abc-demo-\d/);
    for (const c of contacts) {
      expect(json).not.toContain(c.email);
      expect(json).not.toContain(`${c.firstName} ${c.lastName}`);
      expect(json).not.toContain(c.lastServiceDate);
    }
    for (const key of ["first_name", "last_name", "email", "phone", "firstName", "lastName"]) expect(json).not.toContain(`"${key}"`);
  });
});

describe("isolation", () => {
  it("the demo data layer never imports Supabase or sends anything", () => {
    for (const f of [
      "src/lib/demo/customer-database.ts", "src/lib/demo/nrr01-payload.ts",
      "src/components/contacts/demo/demo-customer-database.tsx", "src/components/contacts/demo/demo-contact-detail.tsx",
    ]) {
      const src = readFileSync(f, "utf8");
      expect(src).not.toMatch(/@\/lib\/supabase|@supabase\/|fetch\(|MAKE_NRR|BREVO_|process\.env/);
      expect(src).toContain('import "server-only"');
    }
  });
});
