import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { parseAtlasResponse } = await import("@/lib/atlas/contract");
type RequestType = import("@/lib/atlas/contract").AtlasRequestType;
const { mockAtlas } = await import("@/lib/atlas/mock-provider");
const { pickBoundary } = await import("@/lib/atlas/boundaries");
type Facts = import("@/lib/atlas/facts").AtlasFacts;
type Intel = import("@/lib/atlas/facts").IntelligenceFacts;

const req = (type: RequestType) => ({
  request_id: "11111111-1111-4111-8111-111111111111", conversation_id: "22222222-2222-4222-8222-222222222222",
  operator_id: "33333333-3333-4333-8333-333333333333", client_id: "44444444-4444-4444-8444-444444444444",
  campaign_id: null, customer_id: null, request_type: type, message: "Hi", simulation_mode: true,
});

const intel = (over: Partial<Intel> = {}): Intel => ({
  month: { from: "2026-12-01", to: "2026-12-31", previousFrom: "2026-11-01", previousTo: "2026-11-30" },
  revenueThisMonthMinor: 1_000_000, revenueLastMonthMinor: 600_000, commissionThisMonthMinor: 100_000, commissionOutstandingMinor: 250_000,
  runningChargesThisMonthMinor: 10_000,
  topQuotations: [{ reference: "Q-9", valueMinor: 450_000, score: 82, stage: "eligible", expired: false }, { reference: "Q-3", valueMinor: null, score: 40, stage: "imported", expired: true }],
  priceReview: 2, eligibleQuotations: 4, tomorrow: { date: "2026-12-21", slots: 2, freePlaces: 3, services: ["Boiler service"] }, freePlacesNext7: 9,
  awaitingClientUpdates: 5, completedUnpaid: 2, attributionIssues: 1, overdueSettlements: { clients: 1, overdueMinor: 30_000 },
  campaignsByRevenue: [{ name: "Winter service", channel: "email", revenueMinor: 800_000, payingJobs: 3 }], jobsCompletedThisMonth: 4, jobsCompletedLastMonth: 2,
  ...over,
});

const facts = (i: Intel | null = intel()): Facts => ({
  scope: { clientId: req("top_actions").client_id, clientName: "Fictional Heating", clientCount: 1 }, generatedAt: "2026-12-20T09:00:00Z",
  customers: null, quotations: null, replies: { unread: 0, urgent: 0, interested: 0, callbacks: 0, awaitingHandover: 0, followUpDue: 0 },
  campaigns: { emailDrafts: 0, smsCampaigns: 0 }, revenue: null, sms: null, topServices: [], intelligence: i,
});

const NEW = ["highest_value_quotes", "price_review", "fill_tomorrow", "awaiting_client_updates", "unpaid_completed_jobs", "commission_this_month",
  "overdue_settlements", "campaigns_by_revenue", "attribution_discrepancies", "explain_month", "top_actions"] as const;

describe("Atlas revenue intelligence answers", () => {
  it("answers every new quick action within the advisory boundary", () => {
    for (const t of NEW) {
      const r = mockAtlas(req(t), facts());
      const parsed = parseAtlasResponse(r, req(t));
      expect(parsed.ok, t).toBe(true);
      if (!parsed.ok) continue;
      expect(parsed.response.requires_human_review).toBe(true);
      expect(parsed.response.suggested_actions.length).toBe(r.suggested_actions.length); // nothing had to be stripped
      expect(parsed.response.warnings.join(" ")).not.toMatch(/removed/);
      expect(r.summary.length).toBeGreaterThan(10);
    }
  });

  it("limits top actions to five and uses only recorded figures", () => {
    const r = mockAtlas(req("top_actions"), facts());
    expect(r.recommendations.length).toBeLessThanOrEqual(5);
    expect(r.recommendations[0].title).toMatch(/attribution/i);
  });

  it("never treats an expired price as valid and never counts quotations as revenue", () => {
    const r = mockAtlas(req("highest_value_quotes"), facts());
    expect(r.opportunities.find((o) => o.title.includes("Q-3"))?.description).toMatch(/expired/);
    expect(r.opportunities.find((o) => o.title.includes("Q-3"))?.value?.amount_minor).toBeNull();
    expect(r.supporting_evidence.join(" ")).toMatch(/Outstanding quotations are not revenue/);
  });

  it("explains the month from database figures", () => {
    const r = mockAtlas(req("explain_month"), facts());
    expect(r.summary).toContain("£10,000");
    expect(r.summary).toContain("£4,000 more than");
  });

  it("hides commission and settlements from roles without financial access", () => {
    const f = facts(intel({ commissionThisMonthMinor: null, commissionOutstandingMinor: null, runningChargesThisMonthMinor: null, overdueSettlements: null }));
    expect(mockAtlas(req("commission_this_month"), f).summary).toMatch(/owners and admins only/);
    expect(mockAtlas(req("overdue_settlements"), f).summary).toMatch(/owners and admins only/);
  });

  it("says so when Revenue Intelligence isn't available", () => {
    expect(mockAtlas(req("fill_tomorrow"), facts(null)).summary).toMatch(/isn't set up/);
  });

  it("adds capacity and follow-up queues to the operational slice without personal data", () => {
    const b = pickBoundary("operational", facts()) as Record<string, unknown>;
    expect(b.capacity).toEqual({ tomorrow: intel().tomorrow, free_places_next_7_days: 9 });
    expect(JSON.stringify(b)).not.toMatch(/@|\+44/);
    const r = pickBoundary("revenue", facts()) as Record<string, unknown>;
    expect((r.revenue_intelligence as Intel).revenueThisMonthMinor).toBe(1_000_000);
  });
});
