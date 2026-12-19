import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("server-only", () => ({}));

const { parseAtlasResponse, formatMinor, moneyFigure, QUICK_ACTIONS, ATLAS_REQUEST_TYPES } = await import("@/lib/atlas/contract");
const { mockAtlas } = await import("@/lib/atlas/mock-provider");
const { askAtlasProvider, atlasMakeEnabled } = await import("@/lib/atlas/provider");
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
  sms: { devices: 1, criticalOrOffline: true, lastHeartbeatAt: null },
  topServices: [{ label: "Boiler service", count: 60 }],
  ...over,
});

describe("Atlas contract", () => {
  it("has the requested quick actions", () => {
    expect(QUICK_ACTIONS.map((q) => q.type)).toEqual([
      "morning_briefing", "losing_revenue", "dormant_customers", "outstanding_quotations", "fill_diary", "priority_leads",
      "next_campaign", "campaign_performance", "recovered_revenue", "outstanding_commission", "system_health", "cross_selling",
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

describe("provider selection", () => {
  it("uses the mock unless Make is explicitly enabled with a make.com URL", async () => {
    expect(atlasMakeEnabled({})).toBe(false);
    expect(atlasMakeEnabled({ NRR_ATLAS_MAKE_ENABLED: "true", NRR_MAKE_ATLAS_WEBHOOK_URL: "https://evil.example/x" })).toBe(false);
    const f = vi.fn();
    const r = await askAtlasProvider(req(), facts(), { env: {}, fetchImpl: f as unknown as typeof fetch });
    expect(r.provider).toBe("mock");
    expect(f).not.toHaveBeenCalled();
  });

  it("falls back to the mock with a warning when Make answers badly", async () => {
    const env = { NRR_ATLAS_MAKE_ENABLED: "true", NRR_MAKE_ATLAS_WEBHOOK_URL: "https://hook.eu1.make.com/atlas" };
    const bad = vi.fn(async () => Response.json({ request_id: "other", summary: "x" }));
    const r = await askAtlasProvider(req(), facts(), { env, fetchImpl: bad as unknown as typeof fetch });
    expect(r.provider).toBe("mock");
    expect(r.response.warnings[0]).toMatch(/didn't give a usable answer/);
    const good = vi.fn(async () => Response.json(mockAtlas(req(), facts())));
    expect((await askAtlasProvider(req(), facts(), { env, fetchImpl: good as unknown as typeof fetch })).provider).toBe("make");
    const sent = JSON.parse((good.mock.calls[0] as unknown as [string, { body: string }])[1].body);
    expect(Object.keys(sent).sort()).toEqual(["campaign_id", "client_id", "conversation_id", "customer_id", "message", "operator_id", "request_id", "request_type", "simulation_mode"]);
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
