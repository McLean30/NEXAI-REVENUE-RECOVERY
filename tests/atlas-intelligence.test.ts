import { describe, expect, it } from "vitest";
import { pickBoundary } from "@/lib/atlas/boundaries";
import { parseAtlasResponse, type AtlasRequest } from "@/lib/atlas/contract";
import { buildMetrics, fitSnapshot, type AtlasFacts } from "@/lib/atlas/facts";
import { factLinks, verifiedLink } from "@/lib/atlas/links";
import { mockAtlas } from "@/lib/atlas/mock-provider";
import { tidyResponse } from "@/lib/atlas/provider";
import { gatherWorklists, type AtlasWorklists, type LeadItem } from "@/lib/atlas/worklists";

const CLIENT = "11111111-1111-4111-8111-111111111111";
const CONV = "22222222-2222-4222-8222-222222222222";

const lead = (over: Partial<LeadItem> = {}): LeadItem => ({
  conversation_id: CONV, customer: "Morag Fictional", client: null, interest: "Quotation Q-1 (Boiler)", channel: "email",
  latest_reply: { received_at: "2026-12-30T10:00:00Z", classification: "quotation_requested", summary: "Wants a price for a new boiler", text_captured: true },
  priority: "high", lead_status: "awaiting_review", qualification_status: "unqualified", handover_status: "not_ready", follow_up_due: null,
  history: null, attention_score: 80, reasons: ["Asked for a quotation", "Waiting 2 days for an answer"], next_action: "Draft the quotation reply in the conversation for approval.",
  value: { amount_minor: 250000, unit: "GBP_minor", basis: "potential", label: "Outstanding quotation (not yet won)" }, link: `/replies-leads/conversations/${CONV}`, ...over,
});

const worklists = (over: Partial<AtlasWorklists> = {}): AtlasWorklists => ({
  generated_at: "2027-01-01T08:00:00Z", limit_per_list: 8, scope: "client", leads_total: 1, leads: [lead()], quotations: [], dormant: [], service_reminders: [],
  lost_quotations: [], high_value: [], cross_sell: [], diary: [], unpaid_jobs: [], follow_ups: [], ...over,
});

const facts = (over: Partial<AtlasFacts> = {}): AtlasFacts => {
  const f: AtlasFacts = {
    scope: { clientId: CLIENT, clientName: "Fictional Heating", clientCount: 1 }, generatedAt: "2027-01-01T08:00:00Z",
    customers: { total: 215, emailEligible: 205, smsEligible: 0, withMobile: 200, dormant: 109, unknownLastPurchase: 200, serviceDueSoon: 21, serviceOverdue: 45 },
    quotations: { outstanding: 21, withValue: 21, valueMinor: 3210000, expiringSoon: 1 },
    replies: { unread: 1, urgent: 0, interested: 1, callbacks: 0, awaitingHandover: 0, followUpDue: 0 },
    campaigns: { emailDrafts: 0, smsCampaigns: 0 }, revenue: null,
    sms: { devices: 1, authorised: 0, reporting: 0, criticalOrOffline: null, lastHeartbeatAt: null }, topServices: [],
    worklists: worklists(), ...over,
  };
  f.metrics = buildMetrics(f, { dormant: 109, longDormant: 48, highValueDormant: 3, historyUnknown: 19, thresholdMonths: 12, longThresholdMonths: 24, clients: 1 }, { pending: 180, ineligible: 20, unknown: 15 });
  return f;
};

const req = (t: AtlasRequest["request_type"]): AtlasRequest => ({
  request_id: "33333333-3333-4333-8333-333333333333", conversation_id: "44444444-4444-4444-8444-444444444444", operator_id: "55555555-5555-4555-8555-555555555555",
  client_id: CLIENT, campaign_id: null, customer_id: null, request_type: t, message: "x", simulation_mode: true,
});

describe("Atlas metrics (31 December 2026 reconciliation)", () => {
  it("labels outstanding quotations and the scanner's subset separately", () => {
    const m = facts().metrics!;
    expect(m.outstanding_quotations).toMatchObject({ count: 21, value_minor: 3210000, basis: "potential" });
    expect(m.quotation_follow_up_opportunities.definition).toMatch(/NOT the outstanding quotation total/);
  });
  it("one dormant figure with its threshold and the unknown-history count kept apart", () => {
    expect(facts().metrics!.dormant_customers).toMatchObject({ value: 109, threshold_months: 12, long_dormant: 48, history_unknown: 19 });
  });
  it("a phone that has never reported is 'not checked', not offline", () => {
    expect(facts().metrics!.sms_phones).toMatchObject({ registered: 1, authorised: 0, reporting: 0, status: "not_checked" });
    const bad = facts({ sms: { devices: 1, authorised: 1, reporting: 1, criticalOrOffline: true, lastHeartbeatAt: "2026-12-31T10:00:00Z" } });
    expect(bad.metrics!.sms_phones.status).toBe("needs_attention");
  });
  it("SMS eligibility is broken down, and having a mobile isn't permission", () => {
    expect(facts().metrics!.sms).toMatchObject({ with_mobile: 200, approved_for_sms: 0, awaiting_review: 180, ineligible: 20, not_assessed: 15 });
  });
  it("every specialist gets identical metrics; the customer slice drops the ambiguous quotation subset", () => {
    const f = facts({ customerIntelligence: { quotation: 1, quotationValueMinor: 150000 } as unknown as AtlasFacts["customerIntelligence"] });
    const m = (b: "customer" | "campaign" | "revenue" | "operational" | "briefing") => JSON.stringify(pickBoundary(b, f).metrics);
    expect(new Set([m("customer"), m("campaign"), m("revenue"), m("operational"), m("briefing")]).size).toBe(1);
    const ci = pickBoundary("customer", f).customer_intelligence as Record<string, unknown>;
    expect(ci.quotationValueMinor).toBeUndefined();
    expect(ci.quotation).toBeUndefined();
  });
  it("each specialist gets its own worklists; the briefing gets them all", () => {
    const f = facts();
    expect(Object.keys(pickBoundary("campaign", f).worklists as object)).toEqual(expect.arrayContaining(["leads", "follow_ups"]));
    expect(Object.keys(pickBoundary("revenue", f).worklists as object)).toEqual(expect.arrayContaining(["quotations", "unpaid_jobs"]));
    expect(pickBoundary("briefing", f).worklists).toEqual(f.worklists);
  });
});

describe("Atlas answers: links, warnings and money panels", () => {
  it("keeps only links to records Atlas was given, or fixed section pages", () => {
    const allowed = factLinks(facts());
    expect(verifiedLink(`/replies-leads/conversations/${CONV}`, allowed)).toBe(`/replies-leads/conversations/${CONV}`);
    expect(verifiedLink("/replies-leads/conversations/99999999-9999-4999-8999-999999999999", allowed)).toBeNull();
    expect(verifiedLink("https://evil.example/x", allowed)).toBeNull();
    expect(verifiedLink("/revenue-intelligence/quotations", allowed)).toBe("/revenue-intelligence/quotations");
  });
  it("a provider answer is accepted with links, and unknown ones are removed; repeated warnings appear once", () => {
    const r = req("priority_leads");
    const parsed = parseAtlasResponse({
      request_id: r.request_id, conversation_id: r.conversation_id, client_id: CLIENT, summary: "Three leads need you.",
      recommendations: [
        { title: "Morag", detail: "Call", priority: "high", confidence: "high", link: `/replies-leads/conversations/${CONV}` },
        { title: "Other", detail: "x", priority: "low", confidence: "low", link: "/replies-leads/conversations/99999999-9999-4999-8999-999999999999" },
      ],
      warnings: ["The SMS phone needs attention.", "the SMS phone needs attention", "Another"],
    }, r);
    expect(parsed.ok).toBe(true);
    const t = tidyResponse((parsed as { response: Parameters<typeof tidyResponse>[0] }).response, facts());
    expect(t.recommendations.map((x) => x.link)).toEqual([`/replies-leads/conversations/${CONV}`, null]);
    expect(t.warnings).toEqual(["The SMS phone needs attention.", "Another"]);
  });
  it("'Which leads need attention first?' names the person, why, the next step and the link", () => {
    const a = tidyResponse(mockAtlas(req("priority_leads"), facts()), facts());
    expect(a.recommendations[0].title).toBe("Morag Fictional — Quotation Q-1 (Boiler)");
    expect(a.recommendations[0].detail).toContain("Asked for a quotation");
    expect(a.recommendations[0].detail).toContain("Next step: Draft the quotation reply");
    expect(a.recommendations[0].link).toBe(`/replies-leads/conversations/${CONV}`);
    expect(a.recommendations[0].value).toMatchObject({ kind: "outstanding_quotation_value", amount_minor: 250000 });
  });
  it("no financial panel on a non-financial question; the briefing has one", () => {
    expect(mockAtlas(req("priority_leads"), facts()).financials).toEqual([]);
    expect(mockAtlas(req("dormant_customers"), facts()).financials).toEqual([]);
    expect(mockAtlas(req("morning_briefing"), facts()).financials.length).toBeGreaterThan(0);
  });
  it("the briefing leads with people and money, and mentions an unreported phone once as evidence, not a warning", () => {
    const b = mockAtlas(req("morning_briefing"), facts());
    expect(b.summary).toMatch(/^Good morning\. 1 lead need attention — start with Morag Fictional\. 21 outstanding quotations worth £32,100 \(potential, not yet won\)\./);
    expect(b.warnings.join(" ")).not.toMatch(/SMS phone/);
    expect(b.supporting_evidence.filter((e) => /SMS phone/.test(e))).toHaveLength(1);
  });
  it("dormant answers use the authoritative definition", () => {
    expect(mockAtlas(req("dormant_customers"), facts()).summary).toMatch(/^109 customers have had no purchase, service or completed job for 12 months or more/);
  });
});

describe("Atlas snapshot size", () => {
  it("trims lists (never figures) to fit the stored snapshot", () => {
    const many = Array.from({ length: 8 }, (_, i) => lead({ conversation_id: `${i}`, reasons: ["x".repeat(400)] }));
    const big = facts({ worklists: worklists({ leads: many, quotations: [], follow_ups: [] }) });
    const limit = JSON.stringify({ ...big, worklists: worklists({ leads: many.slice(0, 1), quotations: [], follow_ups: [] }) }).length;
    const out = fitSnapshot(big, limit);
    expect(JSON.stringify(out).length).toBeLessThanOrEqual(limit);
    expect(out.worklists!.leads!.length).toBe(1);
    expect(out.metrics).toEqual(big.metrics);
  });
});

describe("Atlas worklists stay inside the requested client", () => {
  it("every table read is filtered to the client (Row Level Security also applies)", async () => {
    const reads: { table: string; clientFiltered: boolean }[] = [];
    const builder = (table: string) => {
      const rec = { table, clientFiltered: false };
      reads.push(rec);
      const q: Record<string, unknown> = {};
      const chain = () => q;
      for (const m of ["select", "in", "not", "lte", "gte", "lt", "order", "limit", "is", "neq"]) q[m] = chain;
      q.eq = (col: string, v: unknown) => { if (col === "client_id" && v === CLIENT) rec.clientFiltered = true; return q; };
      q.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(res);
      return q;
    };
    const sb = { from: builder, rpc: async () => ({ data: [], error: null }) };
    await gatherWorklists(sb, CLIENT, new Map(), new Date("2027-01-01T08:00:00Z"));
    // Contact name look-ups are by id lists taken from already client-filtered rows.
    const primary = reads.filter((r) => r.table !== "nrr_contacts" && r.table !== "nrr_replies" && r.table !== "nrr_inbound_messages");
    expect(primary.length).toBeGreaterThan(8);
    expect(primary.filter((r) => !r.clientFiltered)).toEqual([]);
  });
});

describe("Combined briefing endpoint", async () => {
  const { handleAtlasBoundary } = await import("@/lib/atlas/boundaries");
  const { readFileSync, existsSync } = await import("node:fs");
  const RID = "66666666-6666-4666-8666-666666666666";
  const ON = { NRR_ATLAS_ENDPOINTS_ENABLED: "true", NRR_ATLAS_TOOLS_DB_SECRET: "s".repeat(40) };
  const post = (token: string) => new Request("http://x/api/atlas/briefing-context", { method: "POST", body: JSON.stringify({ request_id: RID }), headers: { authorization: `Bearer ${token}` } });
  it("serves the whole snapshot with the request token; refuses a bad token; closed when disabled", async () => {
    const f = facts();
    const ok = { rpc: async () => ({ data: { request_id: RID, client_id: CLIENT, facts: f }, error: null }) };
    const res = await handleAtlasBoundary("briefing", post("t".repeat(43)), { env: ON, toolDb: ok });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.metrics.outstanding_quotations.value_minor).toBe(3210000);
    expect(body.worklists.leads[0].customer).toBe("Morag Fictional");
    const bad = { rpc: async () => ({ data: null, error: { code: "42501" } }) };
    expect((await handleAtlasBoundary("briefing", post("t".repeat(43)), { env: ON, toolDb: bad })).status).toBe(401);
    expect((await handleAtlasBoundary("briefing", post("t".repeat(43)), { env: {}, toolDb: ok })).status).toBe(404);
  });
  it("is reachable through the proxy like the other tools, and every record link points at a real page", () => {
    expect(readFileSync("src/proxy.ts", "utf8")).toContain('"/api/atlas/briefing-context"');
    expect(existsSync("src/app/api/atlas/briefing-context/route.ts")).toBe(true);
    for (const dir of ["replies-leads/conversations", "revenue-intelligence/quotations", "revenue-intelligence/diary", "revenue-intelligence/jobs", "customer-intelligence/opportunities", "campaign-studio/follow-ups"]) {
      expect(existsSync(`src/app/(app)/${dir}/[id]/page.tsx`), dir).toBe(true);
    }
  });
});
