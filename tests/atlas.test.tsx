import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("server-only", () => ({}));

const { parseAtlasResponse, formatMinor, moneyFigure, QUICK_ACTIONS, ATLAS_REQUEST_TYPES } = await import("@/lib/atlas/contract");
const { mockAtlas } = await import("@/lib/atlas/mock-provider");
const { atlasMakeEnabled, atlasScenarioInput, awaitAtlasExecution, extractAtlasOutput, interpretExecution, startAtlasExecution } = await import("@/lib/atlas/provider");
const { runScenario, getExecution, makeApiConfig } = await import("@/lib/integrations/make-api");
const { AtlasAnswer } = await import("@/components/atlas/atlas-answer");
type Facts = import("@/lib/atlas/facts").AtlasFacts;

const req = (type: (typeof ATLAS_REQUEST_TYPES)[number] = "morning_briefing") => ({
  request_id: "11111111-1111-4111-8111-111111111111", conversation_id: "22222222-2222-4222-8222-222222222222",
  operator_id: "33333333-3333-4333-8333-333333333333", client_id: "44444444-4444-4444-8444-444444444444",
  campaign_id: null, customer_id: null, request_type: type, message: "Hi", simulation_mode: true,
});

const facts = (over: Partial<Facts> = {}): Facts => ({
  scope: { clientId: req().client_id, clientName: "ABC Heating", clientCount: 1 },
  generatedAt: "2026-12-19T09:00:00Z",
  customers: { total: 120, emailEligible: 40, smsEligible: 10, withMobile: 80, dormant: 30, unknownLastPurchase: 12, serviceDueSoon: 8, serviceOverdue: 5 },
  quotations: { outstanding: 4, withValue: 3, valueMinor: 450000, expiringSoon: 1 },
  replies: { unread: 3, urgent: 1, interested: 5, callbacks: 2, awaitingHandover: 1, followUpDue: 2 },
  campaigns: { emailDrafts: 2, smsCampaigns: 1 },
  revenue: { entries: 0, confirmedMinor: null, commissionEarnedMinor: null, commissionReceivedMinor: null, commissionOutstandingMinor: null, historicalMinor: null, historicalKnownCustomers: 0 },
  sms: { devices: 1, authorised: 1, reporting: 1, criticalOrOffline: true, lastHeartbeatAt: null },
  topServices: [{ label: "Boiler service", count: 60 }],
  ...over,
});

describe("Atlas contract", () => {
  it("has the requested quick actions", () => {
    expect(QUICK_ACTIONS.map((q) => q.type)).toEqual([
      "morning_briefing", "losing_revenue", "dormant_customers", "outstanding_quotations", "fill_diary", "priority_leads",
      "next_campaign", "campaign_performance", "recovered_revenue", "outstanding_commission", "system_health", "cross_selling",
      "top_actions", "explain_month", "highest_value_quotes", "price_review", "fill_tomorrow", "awaiting_client_updates",
      "unpaid_completed_jobs", "commission_this_month", "overdue_settlements", "campaigns_by_revenue", "attribution_discrepancies",
      "database_audit", "top_opportunities", "service_reminders", "high_value_dormant", "overdue_quotes", "spare_appointments",
      "weekly_priorities", "contact_conflicts", "database_health",
    ]);
  });

  it("rejects answers for another request, conversation or client", () => {
    const r = mockAtlas(req(), facts());
    expect(parseAtlasResponse(r, req()).ok).toBe(true);
    expect(parseAtlasResponse({ ...r, request_id: "x" }, req())).toEqual({ ok: false, reason: "id_mismatch" });
    expect(parseAtlasResponse({ ...r, client_id: "55555555-5555-4555-8555-555555555555" }, req())).toEqual({ ok: false, reason: "client_mismatch" });
    expect(parseAtlasResponse({ nope: true }, req())).toEqual({ ok: false, reason: "invalid_shape" });
  });

  it("strips anything that would act, and always requires human review for messages and actions", () => {
    const base = mockAtlas(req(), facts());
    const p = parseAtlasResponse({
      ...base, requires_human_review: false,
      suggested_actions: [
        { label: "Send the SMS campaign now", kind: "send_campaign", requires_human_review: false },
        { label: "Remove the suppression for this customer", kind: "review_leads" },
        { label: "Mark job paid", kind: "mark_paid" },
        { label: "Review urgent leads", kind: "review_leads", requires_human_review: false },
        { label: "Draft a reminder", kind: "draft_message" },
      ],
      suggested_message: { channel: "sms", text: "Hi" },
    }, req());
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(p.response.suggested_actions.map((a) => a.label)).toEqual(["Review urgent leads", "Draft a reminder"]);
    expect(p.response.suggested_actions.every((a) => a.requires_human_review)).toBe(true);
    expect(p.response.requires_human_review).toBe(true);
    expect(p.response.warnings.filter((w) => /Atlas can only advise/.test(w))).toHaveLength(3);
  });

  it("never shows unknown money as £0, and money must be integer pence", () => {
    expect(formatMinor({ amount_minor: null })).toBe("Not known");
    expect(formatMinor({ amount_minor: 0 })).toBe("£0.00");
    expect(formatMinor({ amount_minor: 123456 })).toBe("£1,234.56");
    const r = mockAtlas(req(), facts());
    expect(parseAtlasResponse({ ...r, financials: [{ kind: "commission_earned", amount_minor: 12.5, unit: "GBP_minor" }] }, req()).ok).toBe(false);
    expect(parseAtlasResponse({ ...r, financials: [{ kind: "commission_earned", amount_minor: 100, unit: "GBP" }] }, req()).ok).toBe(false);
  });
});

describe("mock provider", () => {
  it("answers every request type from the facts, keeping the trusted ids", () => {
    for (const t of ATLAS_REQUEST_TYPES) {
      const r = mockAtlas(req(t), facts());
      expect(parseAtlasResponse(r, req(t)).ok).toBe(true);
      expect(r.summary.length).toBeGreaterThan(0);
    }
  });

  it("keeps the seven money kinds distinct and null when unknown", () => {
    const r = mockAtlas(req("recovered_revenue"), facts());
    expect(r.financials.map((f) => f.kind)).toEqual([
      "historical_revenue", "outstanding_quotation_value", "estimated_opportunity_value", "confirmed_recovered_revenue",
      "commission_earned", "commission_received", "commission_outstanding",
    ]);
    expect(r.financials.find((f) => f.kind === "confirmed_recovered_revenue")!.amount_minor).toBeNull();
    expect(r.financials.find((f) => f.kind === "outstanding_quotation_value")!.amount_minor).toBe(450000);
    expect(r.financials.find((f) => f.kind === "estimated_opportunity_value")!.amount_minor).toBeNull();
    expect(r.missing_information).toContain("No recovered sales have been recorded yet.");
  });

  it("puts urgent replies first in the morning briefing and flags the SMS phone", () => {
    const r = mockAtlas(req("morning_briefing"), facts());
    expect(r.priority).toBe("urgent");
    expect(r.recommendations[0].title).toMatch(/urgent/i);
    expect(r.warnings.join()).toMatch(/SMS phone/);
  });

  it("reports missing data instead of inventing it", () => {
    const r = mockAtlas(req("outstanding_quotations"), facts({ quotations: null, replies: null, customers: null, revenue: null }));
    expect(r.summary).toMatch(/aren't recorded/);
    expect(r.financials.every((f) => f.amount_minor === null)).toBe(true);
    expect(r.missing_information.length).toBeGreaterThanOrEqual(3);
  });

  it("any suggested customer message includes opt-out wording", () => {
    const r = mockAtlas(req("fill_diary"), facts());
    expect(r.suggested_message?.text).toMatch(/STOP/);
  });
});

const ENV = { NRR_ATLAS_MAKE_ENABLED: "true", MAKE_API_ZONE: "eu2.make.com", MAKE_API_TOKEN: "test-token-not-real-0123456789" };
const cfg = makeApiConfig(ENV)!;

describe("Make scenario-run API client", () => {
  it("is configured only with a known zone and a token, and never sends the token anywhere else", () => {
    expect(makeApiConfig({})).toBeNull();
    expect(makeApiConfig({ MAKE_API_ZONE: "evil.example", MAKE_API_TOKEN: "x".repeat(30) })).toBeNull();
    expect(cfg.zone).toBe("eu2.make.com");
    expect(atlasMakeEnabled({})).toBe(false);
    expect(atlasMakeEnabled({ ...ENV, NRR_ATLAS_MAKE_ENABLED: "" })).toBe(false);
    expect(atlasMakeEnabled(ENV)).toBe(true);
  });

  it("runs the scenario once with responsive=false and the input contract as scenario inputs", async () => {
    const f = vi.fn(async () => Response.json({ executionId: "exec_0123456789" }));
    const r = await runScenario(cfg, 9299508, atlasScenarioInput(req()), { fetchImpl: f as unknown as typeof fetch });
    expect(r).toEqual({ kind: "started", executionId: "exec_0123456789" });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit & { headers: Record<string, string> }];
    expect(url).toBe("https://eu2.make.com/api/v2/scenarios/9299508/run");
    expect(init.headers.authorization).toBe("Token test-token-not-real-0123456789");
    const body = JSON.parse(String(init.body));
    expect(body.responsive).toBe(false);
    expect(Object.keys(body.data).sort()).toEqual(["campaign_id", "client_id", "conversation_id", "customer_id", "message", "operator_id", "personalisation_json", "request_id", "request_type", "simulation_mode"]);
  });

  it("classifies refusals, and treats timeouts/5xx/unreadable answers as uncertain (never retried)", async () => {
    const one = (res: () => Promise<Response>) => vi.fn(res) as unknown as typeof fetch;
    expect(await runScenario(cfg, 1, {}, { fetchImpl: one(async () => Response.json({ message: "Scenario is already being executed." }, { status: 400 })) })).toMatchObject({ kind: "not_started", reason: "already_running" });
    expect(await runScenario(cfg, 1, {}, { fetchImpl: one(async () => Response.json({ message: "Scenario is not activated" }, { status: 400 })) })).toMatchObject({ kind: "not_started", reason: "inactive" });
    expect(await runScenario(cfg, 1, {}, { fetchImpl: one(async () => Response.json({ message: "Invalid token" }, { status: 401 })) })).toMatchObject({ kind: "not_started", reason: "unauthorised" });
    expect(await runScenario(cfg, 1, {}, { fetchImpl: one(async () => new Response("x", { status: 502 })) })).toEqual({ kind: "uncertain", reason: "server_error", status: 502 });
    expect(await runScenario(cfg, 1, {}, { fetchImpl: one(async () => new Response("not json", { status: 200 })) })).toMatchObject({ kind: "uncertain", reason: "unreadable" });
    const timeout = vi.fn(async () => { throw Object.assign(new Error("t"), { name: "TimeoutError" }); });
    expect(await runScenario(cfg, 1, {}, { fetchImpl: timeout as unknown as typeof fetch })).toEqual({ kind: "uncertain", reason: "timeout" });
    expect(timeout).toHaveBeenCalledTimes(1);
  });

  it("reads execution status: running, finished, error, not found, unavailable", async () => {
    const g = (res: Response) => getExecution(cfg, 1, "exec_0123456789", { fetchImpl: (async () => res) as unknown as typeof fetch });
    expect(await g(Response.json({ status: "RUNNING" }))).toEqual({ kind: "running" });
    expect(await g(Response.json({ status: "SUCCESS", outputs: { atlas_response: "{}" } }))).toEqual({ kind: "finished", status: "SUCCESS", outputs: { atlas_response: "{}" } });
    expect(await g(Response.json({ status: "ERROR", error: { name: "DataError", message: "bad" } }))).toEqual({ kind: "failed", error: { name: "DataError", message: "bad" } });
    expect(await g(new Response("", { status: 404 }))).toEqual({ kind: "not_found" });
    expect(await g(new Response("", { status: 503 }))).toEqual({ kind: "unavailable", status: 503 });
  });
});

describe("Atlas over Make", () => {
  it("polls an existing execution until it finishes — and never calls run again", async () => {
    const answer = mockAtlas(req(), facts());
    let n = 0;
    const f = vi.fn(async (url: string) => {
      if (String(url).endsWith("/run")) throw new Error("must not re-run");
      n++;
      return Response.json(n < 3 ? { status: "RUNNING" } : { status: "SUCCESS", outputs: { atlas_response: JSON.stringify(answer) } });
    });
    const step = await awaitAtlasExecution("exec_0123456789", req(), facts(), { env: ENV, fetchImpl: f as unknown as typeof fetch, sleep: async () => {}, waitMs: 60_000 });
    expect(step.state).toBe("answered");
    expect(f).toHaveBeenCalledTimes(3);
  });

  it("hands back 'pending' when the wait runs out, without starting anything", async () => {
    const f = vi.fn(async () => Response.json({ status: "RUNNING" }));
    const step = await awaitAtlasExecution("exec_0123456789", req(), facts(), { env: ENV, fetchImpl: f as unknown as typeof fetch, sleep: async () => {}, waitMs: 0 });
    expect(step).toEqual({ state: "pending" });
  });

  it("falls back to built-in rules with a warning when the answer is unusable", () => {
    const step = interpretExecution({ kind: "finished", status: "SUCCESS", outputs: { atlas_response: { request_id: "other" } } }, req(), facts());
    expect(step.state).toBe("fallback");
    if (step.state === "fallback") expect(step.response.warnings[0]).toMatch(/didn't give a usable answer/);
    expect(interpretExecution({ kind: "not_found" }, req(), facts())).toEqual({ state: "uncertain", reason: "execution_not_found" });
  });

  it("isn't attempted without configuration", async () => {
    const f = vi.fn();
    expect((await startAtlasExecution(req(), { env: {}, fetchImpl: f as unknown as typeof fetch })).kind).toBe("not_started");
    expect(f).not.toHaveBeenCalled();
  });

  it("takes amounts in integer pence exactly as Atlas sends them: £3,300 = 330000, £1,000 = 100000, unknown = null", () => {
    const base = mockAtlas(req(), facts());
    const out = extractAtlasOutput({ atlas_response: JSON.stringify({
      ...base,
      recommendations: [{ title: "Follow up quotes", detail: "x", priority: "high", confidence: "medium", amount_pence: 330000 }],
      opportunities: [
        { title: "Dormant", description: "x", priority: "medium", confidence: "low", estimated_value_pence: 100000 },
        { title: "Unknown", description: "x", priority: "low", confidence: "low", amount_pence: null },
      ],
    }) });
    const p = parseAtlasResponse(out, req());
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(p.response.recommendations[0].value).toMatchObject({ amount_minor: 330000, unit: "GBP_minor" });
    expect(formatMinor(p.response.recommendations[0].value!)).toBe("£3,300.00");
    expect(p.response.opportunities[0].value?.amount_minor).toBe(100000);
    expect(formatMinor(p.response.opportunities[0].value!)).toBe("£1,000.00");
    expect(p.response.opportunities[1].value?.amount_minor).toBeNull();
    expect(formatMinor(p.response.opportunities[1].value!)).toBe("Not known");
    // Pounds with decimals are refused rather than "fixed".
    expect(parseAtlasResponse({ ...base, opportunities: [{ title: "x", description: "x", priority: "low", confidence: "low", amount_pence: 3300.5 }] }, req()).ok).toBe(false);
  });
});

describe("answer card", () => {
  it("shows 'Not known' for unknown money and the advisory notice", () => {
    render(<AtlasAnswer r={mockAtlas(req("recovered_revenue"), facts())} provider="mock" />);
    expect(screen.getAllByText("Not known").length).toBeGreaterThanOrEqual(5);
    expect(screen.queryByText("£0.00")).toBeNull();
    expect(screen.getByText(/Atlas advises only/)).toBeInTheDocument();
    expect(screen.getByText("Built-in rules")).toBeInTheDocument();
    expect(moneyFigure("commission_earned", 5).unit).toBe("GBP_minor");
  });
});
