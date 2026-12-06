import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";

/*
 * Phase 3 · NRR 01 analysis display. Fictional fixtures only; no live AI
 * webhook is ever called (fetch is mocked where a handler runs).
 */

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), useSearchParams: () => new URLSearchParams() }));

import { buildAnalysisView, matchSegment, segmentFactsFromPayload, toPoints, type AnalysisFacts, type SegmentFact } from "@/lib/campaigns/analysis-view";
import { AnalysisResults } from "@/components/contacts/analysis-results";
import { LiveAnalysisPanel } from "@/components/contacts/live-analysis-panel";
import { asAnalysis, parseNrr01Response, type Nrr01Analysis } from "@/lib/integrations/nrr01-response";
import { buildCustomerAnalysisPayload } from "@/lib/contacts/analysis";
import { handleLiveAnalyse } from "@/lib/integrations/live-handlers";
import { createAnalysisGuard } from "@/lib/integrations/analysis-guard";

const SEGMENTS: SegmentFact[] = [
  { name: "Recent boiler customers", category: "Boiler", period: "0-6 months", customers: 30, eligible: 12 },
  { name: "Dormant boiler customers", category: "Boiler", period: "12-24 months", customers: 48, eligible: 9 },
  { name: "Long-dormant boiler customers", category: "Boiler", period: "24+ months", customers: 22, eligible: 0 },
  { name: "Dormant bathroom customers", category: "Bathroom", period: "12-24 months", customers: 15, eligible: 6 },
];
const ANALYSIS: Nrr01Analysis = {
  recommended_segment: "Dormant boiler customers (12-24 months)",
  reasoning: "These customers had a boiler service one to two years ago. Annual servicing means most are now overdue. Winter is approaching, which makes a reminder timely. They know the business already. A friendly note is likely to be welcome.",
  campaign_strategy: "Send a short, friendly reminder.\nOffer to book a convenient time.\nFollow up once after a week.",
  subject_lines: ["Is your boiler ready for winter?", "Time for your boiler service?", "A quick check-in from us"],
  email_draft: "Hello [[NRR_FIRSTNAME]],\n\nIt's been a while.",
  follow_up_draft: null,
  call_to_action: "Reply to this email to book",
  warnings: ["Check marketing eligibility before sending."],
};
const facts = (over: Partial<AnalysisFacts> = {}): AnalysisFacts => ({
  totalContacts: 115, eligibleContacts: 27, purchaseDateKnown: 115, segments: SEGMENTS, segmentsAsOf: "analysis", approvedOffer: null, ...over,
});

describe("segment matching never invents a count", () => {
  it("matches one segment by exact name", () => {
    expect(matchSegment("Dormant bathroom customers", SEGMENTS)).toEqual({ kind: "one", segment: SEGMENTS[3] });
  });
  it("matches by category and recency words", () => {
    const m = matchSegment("Boiler customers who are dormant (12–24 months)", SEGMENTS);
    expect(m).toEqual({ kind: "one", segment: SEGMENTS[1] });
  });
  it("doesn't confuse long-dormant with dormant", () => {
    expect(matchSegment("Long dormant boiler customers", SEGMENTS)).toEqual({ kind: "one", segment: SEGMENTS[2] });
  });
  it("lists the real candidates when ambiguous, instead of picking one", () => {
    const m = matchSegment("Past boiler customers", SEGMENTS.map((s) => ({ ...s, period: null })));
    expect(m.kind).toBe("several");
  });
  it("returns none for an unrelated segment, or no segment figures", () => {
    expect(matchSegment("Commercial landlords", SEGMENTS)).toEqual({ kind: "none" });
    expect(matchSegment("Dormant boiler customers", [])).toEqual({ kind: "none" });
  });
});

describe("analysis view", () => {
  it("shortens AI text into points without rewriting it", () => {
    const { points, more } = toPoints(ANALYSIS.reasoning, 4);
    expect(points).toHaveLength(4);
    expect(more).toBe(true);
    for (const p of points) expect(ANALYSIS.reasoning).toContain(p);
    expect(toPoints(ANALYSIS.campaign_strategy).points).toEqual(["Send a short, friendly reminder.", "Offer to book a convenient time.", "Follow up once after a week."]);
  });
  it("separates database facts from AI warnings and recommends the right next step", () => {
    const v = buildAnalysisView(ANALYSIS, facts({ eligibleContacts: 0, purchaseDateKnown: 100 }));
    expect(v.notices.filter((n) => n.source === "ai").map((n) => n.text)).toEqual(["Check marketing eligibility before sending."]);
    const db = v.notices.filter((n) => n.source === "database").map((n) => n.text).join(" | ");
    expect(db).toMatch(/None of the 115 contacts are verified eligible/);
    expect(db).toMatch(/15 contacts have no last purchase date/);
    expect(db).toMatch(/No approved offer/);
    expect(v.next.kind).toBe("review_eligibility");
    expect(buildAnalysisView(ANALYSIS, facts()).next.kind).toBe("create_draft");
    expect(buildAnalysisView(ANALYSIS, facts({ totalContacts: 0, eligibleContacts: 0 })).next.kind).toBe("import");
  });
  it("orders opportunities by verified-eligible customers and makes no revenue estimate", () => {
    const v = buildAnalysisView(ANALYSIS, facts());
    expect(v.opportunities.map((s) => s.name)).toEqual(["Recent boiler customers", "Dormant boiler customers", "Dormant bathroom customers"]);
    expect(JSON.stringify(v)).not.toMatch(/£|revenue of|worth/i);
  });
  it("reads segment figures from the stored aggregate payload, ignoring junk", () => {
    const payload = buildCustomerAnalysisPayload(
      { businessName: "Placeholder", industry: "Plumbing", businessDescription: "", servicesOffered: [] },
      { total: 40, eligible: 12, by_period: [{ period: "12-24 months", total: 40, eligible: 12 }], by_category_period: [{ category: "Boiler", period: "12-24 months", total: 40, eligible: 12 }] },
    );
    expect(segmentFactsFromPayload(payload.customer_segments)).toEqual([{ name: "Dormant boiler customers", category: "Boiler", period: "12-24 months", customers: 40, eligible: 12 }]);
    expect(segmentFactsFromPayload([null, 3, { segment_name: 5 }, { segment_name: "x" }])).toEqual([]);
    expect(segmentFactsFromPayload("nope")).toEqual([]);
  });
});

const META = { completed_at: "2026-12-03T10:00:00Z", duration_ms: 12000, segments_sent: 4, contacts_summarised: 115 };

describe("analysis screen", () => {
  it("shows a summary, verified facts, AI reasoning, risks, next step and the preserved NRR 01 fields", () => {
    render(<AnalysisResults analysis={ANALYSIS} meta={META} totalContacts={115} verifiedEligible={27} live clientId="c1" facts={{ segments: SEGMENTS, segmentsAsOf: "analysis", purchaseDateKnown: 115 }} />);
    expect(screen.getByTestId("result-segment")).toHaveTextContent(ANALYSIS.recommended_segment);
    expect(within(screen.getByTestId("result-summary")).getByText("AI-generated")).toBeInTheDocument();
    expect(within(screen.getByTestId("result-facts")).getByText("From your database")).toBeInTheDocument();
    expect(screen.getByTestId("fact-total")).toHaveTextContent("115");
    expect(screen.getByTestId("fact-eligible")).toHaveTextContent("27");
    expect(screen.getByTestId("fact-segment")).toHaveTextContent("48");
    expect(screen.getByTestId("fact-segment")).toHaveTextContent("9 verified eligible");
    expect(screen.getByTestId("result-facts")).toHaveTextContent("Figures at the time of this analysis");
    expect(screen.getByTestId("result-warnings")).toHaveTextContent("Check marketing eligibility before sending.");
    expect(screen.getByTestId("result-next")).toHaveTextContent("Create a campaign draft");
    // Every NRR 01 output field is still available, in the expandable sections.
    for (const id of ["result-reasoning", "result-strategy", "result-subjects", "result-email", "result-followup", "result-cta", "result-details", "result-draft-ideas"]) expect(screen.getByTestId(id)).toBeInTheDocument();
    for (const s of ANALYSIS.subject_lines) expect(screen.getByText(s)).toBeInTheDocument();
    expect(screen.getByTestId("result-details")).toHaveTextContent("Winter is approaching");
  });

  it("shows no segment count when it can't match one, and links to the eligibility review when nobody is eligible", () => {
    render(<AnalysisResults analysis={{ ...ANALYSIS, recommended_segment: "Commercial landlords" }} meta={META} totalContacts={115} verifiedEligible={0} live clientId="c1" facts={{ segments: SEGMENTS }} />);
    expect(screen.getByTestId("fact-segment")).toHaveTextContent("Not matched");
    expect(screen.getByTestId("fact-segment").textContent).not.toMatch(/\d/);
    expect(screen.getByRole("link", { name: /Marketing eligibility/ })).toHaveAttribute("href", "/customer-databases/review?client=c1");
  });

  it("copes with an analysis saved before segment figures were stored", () => {
    render(<AnalysisResults analysis={ANALYSIS} meta={META} totalContacts={115} verifiedEligible={27} live />);
    expect(screen.getByTestId("fact-segment")).toHaveTextContent("Segment figures aren't available");
  });

  it("handles empty AI text without crashing", () => {
    render(<AnalysisResults analysis={{ ...ANALYSIS, reasoning: "", campaign_strategy: "", warnings: [] }} meta={META} totalContacts={10} verifiedEligible={0} />);
    expect(screen.getByText("The AI gave no reasoning.")).toBeInTheDocument();
    expect(screen.getByText("The AI gave no strategy.")).toBeInTheDocument();
  });
});

describe("malformed NRR 01 data", () => {
  it("rejects incomplete or malformed responses with a clear code", () => {
    expect(parseNrr01Response("")).toMatchObject({ ok: false });
    expect(parseNrr01Response("not json at all")).toMatchObject({ ok: false, code: "invalid_json" });
    const missing = parseNrr01Response(JSON.stringify({ recommended_segment: "x" }));
    expect(missing).toMatchObject({ ok: false, code: "missing_fields" });
    expect(asAnalysis({ ...ANALYSIS, subject_lines: "one" })).toBeNull();
    expect(asAnalysis(ANALYSIS)).toEqual(ANALYSIS);
  });

  it("says when a saved analysis can't be displayed, without touching it", () => {
    render(<LiveAnalysisPanel clientId="c1" clientName="Client" totalContacts={40} verifiedEligible={0} latest={null} canEdit savedUnreadable />);
    expect(screen.getByTestId("analysis-unreadable")).toHaveTextContent("hasn’t been changed or deleted");
  });
});

describe("live NRR 01 handler stores aggregate segment figures with the analysis", () => {
  it("keeps the webhook request unchanged and saves only counts", async () => {
    const calls: { table: string; payload?: unknown }[] = [];
    const chain = (table: string) => {
      const c: { table: string; payload?: unknown } = { table };
      const b = {
        select: () => b, eq: () => b, order: () => b, limit: () => b,
        insert: (p: unknown) => ((c.payload = p), b),
        maybeSingle: async () => (calls.push(c), { data: { id: "11111111-1111-4111-8111-111111111111", business_name: "Placeholder Ltd", industry: "Plumbing", business_description: "", services_offered: [], status: "active" }, error: null }),
        single: async () => (calls.push(c), { data: { id: "22222222-2222-4222-8222-222222222222" }, error: null }),
      };
      return b;
    };
    const AGG = { total: 40, eligible: 12, by_period: [{ period: "12-24 months", total: 40, eligible: 12 }], by_category_period: [{ category: "Boiler", period: "12-24 months", total: 40, eligible: 12 }] };
    const db = { from: chain, rpc: async () => ({ data: AGG, error: null }) };
    const f = vi.fn(async () => new Response(JSON.stringify({ ...ANALYSIS, follow_up_draft: null })));
    const r = await handleLiveAnalyse(
      new Request("https://dash.test/api/nrr01/analyse", { method: "POST", headers: { "content-type": "application/json", origin: "https://dash.test" }, body: JSON.stringify({ client_id: "11111111-1111-4111-8111-111111111111", target_customer: "Homeowners", campaign_goal: "Book services", approved_offer: null }) }),
      { auth: async () => ({ ok: true as const, ctx: { userId: "u", role: "operator", db } }) as never, fetchImpl: f as unknown as typeof fetch, env: { MAKE_NRR01_WEBHOOK_URL: "https://hook.eu1.make.com/n1" }, guard: createAnalysisGuard() },
    );
    const body = await r.json();
    expect(body.meta.customer_segments).toEqual([expect.objectContaining({ segment_name: "Dormant boiler customers", customer_count: 40, marketing_eligible_count: 12 })]);
    expect(body.meta.purchase_date_known_contacts).toBe(40);
    const sent = JSON.parse((f.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(Object.keys(sent).sort()).toEqual(["approved_offer", "business_description", "business_name", "campaign_goal", "customer_segments", "services", "target_customer", "test_mode"]);
    const saved = calls.find((c) => c.table === "nrr_campaign_analyses")!.payload as { input_summary: Record<string, unknown> };
    expect(Object.keys(saved.input_summary).sort()).toEqual(["customer_segments", "database_summary", "segments_sent"]);
    expect(JSON.stringify(saved.input_summary)).not.toMatch(/@|first_name|email|phone/i);
  });
});
