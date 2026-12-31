import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { handleAtlasBoundary, pickBoundary, rateLimited } = await import("@/lib/atlas/boundaries");
type Facts = import("@/lib/atlas/facts").AtlasFacts;

const C = "44444444-4444-4444-8444-444444444444";
const R = "11111111-1111-4111-8111-111111111111";
const facts = (over: Partial<Facts> = {}): Facts => ({
  scope: { clientId: C, clientName: "ABC Heating", clientCount: 1 }, generatedAt: "2026-12-19T09:00:00Z",
  customers: { total: 12, emailEligible: 4, smsEligible: null, withMobile: 6, dormant: 3, unknownLastPurchase: 1, serviceDueSoon: 2, serviceOverdue: 0 },
  quotations: { outstanding: 2, withValue: 1, valueMinor: 330000, expiringSoon: 0 },
  replies: null, campaigns: { emailDrafts: 1, smsCampaigns: null },
  revenue: { entries: 0, confirmedMinor: null, commissionEarnedMinor: null, commissionReceivedMinor: null, commissionOutstandingMinor: null, historicalMinor: null, historicalKnownCustomers: 0 },
  sms: null, topServices: Array.from({ length: 12 }, (_, i) => ({ label: `S${i}`, count: 12 - i })),
  ...over,
});
const post = (body: unknown, headers: Record<string, string> = {}) => new Request("http://x/api/atlas/customer-intelligence", { method: "POST", body: JSON.stringify(body), headers });
const ON = { NRR_ATLAS_ENDPOINTS_ENABLED: "true", NRR_ATLAS_TOOLS_DB_SECRET: "s".repeat(40) };
const op = (isAdmin = false) => async () => ({ userId: `u-${Math.random()}`, isAdmin });

describe("Atlas specialist endpoints", () => {
  it("are disabled (404) by default", async () => {
    expect((await handleAtlasBoundary("customer", post({ client_id: C }), { env: {} })).status).toBe(404);
  });

  it("need an operator session; all-clients needs owner/admin", async () => {
    expect((await handleAtlasBoundary("customer", post({ client_id: C }), { env: ON, session: async () => null })).status).toBe(401);
    expect((await handleAtlasBoundary("customer", post({ client_id: null }), { env: ON, session: op(false), facts: async () => facts() })).status).toBe(403);
    expect((await handleAtlasBoundary("customer", post({ client_id: null }), { env: ON, session: op(true), facts: async () => facts() })).status).toBe(200);
    expect((await handleAtlasBoundary("customer", post({ client_id: "nope" }), { env: ON, session: op(), facts: async () => facts() })).status).toBe(400);
  });

  it("treat a client the operator can't see as not found, never zeros", async () => {
    const res = await handleAtlasBoundary("customer", post({ client_id: C }), { env: ON, session: op(), facts: async () => facts({ scope: { clientId: C, clientName: null, clientCount: 0 } }) });
    expect(res.status).toBe(404);
  });

  it("return only the tool's slice, with nulls for unavailable values and pence for money", async () => {
    const res = await handleAtlasBoundary("revenue", post({ client_id: C }), { env: ON, session: op(), facts: async () => facts() });
    const b = await res.json();
    expect(Object.keys(b).sort()).toEqual(["generated_at", "metrics", "ok", "quotations", "revenue", "revenue_intelligence", "scope", "units", "worklists"]);
    expect(b.revenue_intelligence).toBeNull();
    expect(b.units).toEqual({ money: "GBP_minor" });
    expect(b.quotations.valueMinor).toBe(330000);
    expect(b.revenue.confirmedMinor).toBeNull();
    const cust = pickBoundary("customer", facts());
    expect((cust.customers as Facts["customers"])!.smsEligible).toBeNull();
    expect((cust.top_services as unknown[]).length).toBe(8);
    expect(JSON.stringify(pickBoundary("operational", facts()))).not.toMatch(/@|\+44/);
  });

  it("accept a Make tool call only with the request token, returning that request's snapshot", async () => {
    const rpc = vi.fn(async (_fn: string, args: Record<string, unknown>) =>
      args.p_token === "t".repeat(43) ? { data: { request_id: R, client_id: C, facts: facts() }, error: null } : { data: null, error: { code: "42501" } });
    const call = (token: string, body: unknown = { request_id: R }) => handleAtlasBoundary("customer", post(body, { authorization: `Bearer ${token}` }), { env: ON, toolDb: { rpc } });
    const good = await call("t".repeat(43));
    expect(good.status).toBe(200);
    expect((await good.json()).customers.total).toBe(12);
    expect((await call("x".repeat(43))).status).toBe(401);
    expect((await call("t".repeat(43), { request_id: "bad" })).status).toBe(401);
    expect((await handleAtlasBoundary("customer", post({ request_id: R }, { authorization: `Bearer ${"t".repeat(43)}` }), { env: { NRR_ATLAS_ENDPOINTS_ENABLED: "true" }, toolDb: { rpc } })).status).toBe(503);
  });

  it("rate-limits per caller", () => {
    for (let i = 0; i < 30; i++) expect(rateLimited("k", 1000 + i)).toBe(false);
    expect(rateLimited("k", 1100)).toBe(true);
    expect(rateLimited("k", 70_000)).toBe(false);
  });
});
