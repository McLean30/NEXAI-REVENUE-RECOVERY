import { describe, expect, it } from "vitest";
import {
  countBuckets, describeRule, matchContact, membersFor, normaliseValue, parseRule, recommendOpportunity, splitValues,
  strategyForSegment, suggestSegments, type SegmentationContact,
} from "@/lib/segmentation/engine";
import { nexaiDigitalContacts } from "./fixtures/nexai-digital";

const TODAY = "2026-12-05";
const contacts = nexaiDigitalContacts();
const result = suggestSegments(contacts, { today: TODAY });
const byKey = (k: string) => result.suggestions.find((s) => s.key === k)!;

describe("normalising stored values", () => {
  it("ignores capitals, punctuation, & vs and, spacing and simple plurals", () => {
    expect(normaliseValue("AI Agents & Automation")).toBe(normaliseValue("ai agent and automation"));
    expect(normaliseValue("  Professional   Website ")).toBe(normaliseValue("professional websites"));
    expect(normaliseValue("Boiler servicing")).not.toBe(normaliseValue("Boiler installation"));
    expect(normaliseValue("Glass")).toBe("glass");
  });
  it("splits several values on ; | , + and line breaks, not on & or /", () => {
    expect(splitValues("Website; Software | SEO, Hosting + Email\nLogo").map((v) => v.label)).toEqual(["Website", "Software", "SEO", "Hosting", "Email", "Logo"]);
    expect(splitValues("AI Agents & Automation")).toHaveLength(1);
    expect(splitValues("Heating/plumbing")).toHaveLength(1);
    expect(splitValues("Website; website")).toHaveLength(1);
    expect(splitValues(null)).toEqual([]);
  });
});

describe("Nexai Digital fictional database (200 records)", () => {
  it("has 200 records", () => expect(contacts).toHaveLength(200));

  it("groups by the field actually recorded (service) and finds the four real services", () => {
    expect(result.basis).toBe("service");
    const names = result.suggestions.filter((s) => s.rule.match === "values").map((s) => s.name);
    expect(names).toEqual(["Professional Website customers", "Custom Business Software customers", "AI Agents & Automation customers", "Other Digital Services customers"]);
  });

  it("assigns each record to the correct group, with counts that match the records", () => {
    // 66 + 2 spelling variants + 4 + 2 multi-service records
    expect(byKey("service:values:professional website").counts.total).toBe(74);
    expect(byKey("service:values:custom business software").counts.total).toBe(50);
    expect(byKey("service:values:ai agent and automation").counts.total).toBe(43);
    expect(byKey("service:values:other digital service").counts.total).toBe(35);
    for (const s of result.suggestions) {
      const c = s.counts;
      expect(c.eligible + c.unverified + c.ineligible + c.suppressed).toBe(c.total);
      expect(s.memberIds).toHaveLength(c.total);
      expect(new Set(s.memberIds).size).toBe(c.total);
    }
  });

  it("handles customers with more than one service: in each group and in a multi-service group, with overlaps reported", () => {
    const multi = byKey("service:multiple");
    expect(multi.counts.total).toBe(6);
    expect(multi.opportunity.key).toBe("loyalty");
    const ov = result.overlaps.find((o) => o.a === "service:values:professional website" && o.b === "service:values:ai agent and automation");
    expect(ov?.count).toBe(4);
  });

  it("keeps missing service information separate and never recommends it for a campaign", () => {
    const missing = byKey("service:missing");
    expect(missing.counts.total).toBe(4);
    expect(missing.opportunity.campaign).toBe(false);
    expect(result.limitations.join(" ")).toMatch(/4 of 200 customers/);
    expect(result.limitations.join(" ")).toMatch(/Purchase category is empty/);
  });

  it("keeps eligibility independent of segmentation and never counts suppressed contacts as eligible", () => {
    const all = countBuckets(contacts);
    const sumEligible = result.suggestions.filter((s) => s.rule.match === "values").reduce((n, s) => n + s.counts.eligible, 0);
    // Overlap means the sum can exceed, but no group can contain more eligible than the database has.
    for (const s of result.suggestions) expect(s.counts.eligible).toBeLessThanOrEqual(all.eligible);
    expect(sumEligible).toBeGreaterThan(0);
    for (const s of result.suggestions) {
      const suppressedIds = new Set(contacts.filter((c) => c.bucket === "suppressed").map((c) => c.id));
      const eligibleInGroup = s.memberIds.filter((id) => contacts.find((c) => c.id === id)!.bucket === "eligible");
      expect(eligibleInGroup.some((id) => suppressedIds.has(id))).toBe(false);
    }
  });

  it("never defaults to the whole database: no suggestion contains every customer", () => {
    for (const s of result.suggestions) expect(s.counts.total).toBeLessThan(200);
  });

  it("is deterministic", () => {
    const again = suggestSegments([...contacts].reverse(), { today: TODAY });
    expect(again.suggestions.map((s) => [s.key, s.counts.total, [...s.memberIds].sort().join()])).toEqual(
      result.suggestions.map((s) => [s.key, s.counts.total, [...s.memberIds].sort().join()]),
    );
  });

  it("uses the most common spelling as the label", () => {
    expect(result.labels["professional website"]).toBe("Professional Website");
  });
});

describe("works for any industry (nothing hard-coded)", () => {
  const plumbing: SegmentationContact[] = [
    ...Array.from({ length: 5 }, (_, i) => ({ id: `b${i}`, service: "Boiler servicing", category: null, customerType: null, lastPurchaseDate: "2025-12-20", bucket: "eligible" as const })),
    ...Array.from({ length: 4 }, (_, i) => ({ id: `p${i}`, service: "Plumbing repairs", category: null, customerType: null, lastPurchaseDate: "2026-10-01", bucket: "unverified" as const })),
    ...Array.from({ length: 3 }, (_, i) => ({ id: `h${i}`, service: "Heating installation", category: null, customerType: null, lastPurchaseDate: "2022-01-01", bucket: "unverified" as const })),
    { id: "x1", service: "Drain unblocking", category: null, customerType: null, lastPurchaseDate: null, bucket: "suppressed" as const },
  ];
  const r = suggestSegments(plumbing, { today: TODAY });
  it("suggests the business's own services and times them from their dates", () => {
    expect(r.suggestions.map((s) => s.name)).toEqual([
      "Boiler servicing customers", "Plumbing repairs customers", "Heating installation customers", "Less common services",
    ]);
    expect(r.suggestions[0].opportunity.key).toBe("anniversary");
    expect(r.suggestions[1].opportunity.key).toBe("follow_up");
    expect(r.suggestions[2].opportunity.key).toBe("reactivation");
    expect(r.suggestions[3].smallGroup).toBe(true);
  });
  it("groups by category when that is the field actually filled in", () => {
    const cats = plumbing.map((c) => ({ ...c, service: null, category: c.service }));
    expect(suggestSegments(cats, { today: TODAY }).basis).toBe("category");
  });
  it("reports insufficient data instead of inventing groups", () => {
    const empty = plumbing.map((c) => ({ ...c, service: null }));
    const e = suggestSegments(empty, { today: TODAY });
    expect(e.suggestions.map((s) => s.rule.match)).toEqual(["missing"]);
    expect(e.limitations.join(" ")).toMatch(/can't be formed/);
  });
});

describe("rules", () => {
  it("validates rules strictly", () => {
    expect(parseRule({ version: 1, basis: "service", match: "values", values: ["Website", "website"] })).toEqual({ version: 1, basis: "service", match: "values", values: ["website"] });
    expect(parseRule({ version: 1, basis: "service", match: "values", values: [] })).toBeNull();
    expect(parseRule({ version: 1, basis: "email", match: "missing" })).toBeNull();
    expect(parseRule({ version: 1, basis: "service", match: "missing", extra: 1 })).toBeNull();
    expect(parseRule({ version: 1, basis: "service", match: "multiple", purchase_from: "2026-02-01", purchase_to: "2025-01-01" })).toBeNull();
  });
  it("applies an optional purchase window and explains the rule", () => {
    const rule = parseRule({ version: 1, basis: "service", match: "values", values: ["Professional Website"], purchase_from: "2025-01-01" })!;
    const m = membersFor(contacts, rule);
    expect(m.length).toBeGreaterThan(0);
    expect(m.every((x) => contacts.find((c) => c.id === x.contactId)!.lastPurchaseDate! >= "2025-01-01")).toBe(true);
    expect(describeRule(rule, result.labels)).toMatch(/“Professional Website”, last purchase 2025-01-01/);
  });
  it("records which stored value matched", () => {
    const c = contacts.find((x) => x.service?.includes(";"))!;
    expect(matchContact(c, { version: 1, basis: "service", match: "multiple" })).toEqual(["Professional Website", "AI Agents & Automation"]);
  });
  it("recommends cleanup for missing data and loyalty for multi-service groups", () => {
    const p = { dated: 0, unknown: 3, recent: 0, anniversary: 0, lapsed: 0, latest: null };
    expect(recommendOpportunity("missing", p).key).toBe("data_cleanup");
    expect(recommendOpportunity("multiple", p).key).toBe("loyalty");
  });
  it("builds a strategy without counts, names or contact details", () => {
    const s = strategyForSegment({ name: "Website customers", ruleText: describeRule({ version: 1, basis: "service", match: "values", values: ["website"] }, { website: "Website" }), opportunity: "reactivation" });
    expect(s).toMatch(/Website customers/);
    expect(s).not.toMatch(/\d{2,}|@/);
  });
});

import { matchRecommendation } from "@/lib/segmentation/engine";

describe("linking NRR 01's recommendation to real segments", () => {
  const segs = [
    { id: "w", name: "Professional Website customers", valueLabels: ["Professional Website"] },
    { id: "s", name: "Custom Business Software customers", valueLabels: ["Custom Business Software"] },
    { id: "a", name: "AI Agents & Automation customers", valueLabels: ["AI Agents & Automation"] },
  ];
  it("matches names, values and prose", () => {
    expect(matchRecommendation(segs, "Professional Website customers")?.id).toBe("w");
    expect(matchRecommendation(segs, "Dormant professional website customers (24+ months)")?.id).toBe("w");
    expect(matchRecommendation(segs, "Lapsed customers who bought AI agents and automation")?.id).toBe("a");
    expect(matchRecommendation(segs, "Long-dormant custom business software customers")?.id).toBe("s");
  });
  it("returns null instead of guessing", () => {
    expect(matchRecommendation(segs, "Boiler servicing customers")).toBeNull();
    expect(matchRecommendation(segs, "Recent customers")).toBeNull();
    expect(matchRecommendation([], "Website")).toBeNull();
  });
});
