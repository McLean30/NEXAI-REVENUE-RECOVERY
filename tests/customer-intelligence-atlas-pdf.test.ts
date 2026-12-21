import { inflateSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { parseAtlasResponse, QUICK_ACTIONS, ADVISORY_ACTION_KINDS } = await import("@/lib/atlas/contract");
type RequestType = import("@/lib/atlas/contract").AtlasRequestType;
const { mockAtlas } = await import("@/lib/atlas/mock-provider");
const { pickBoundary } = await import("@/lib/atlas/boundaries");
const { renderAuditReportPdf, renderProspectPdf } = await import("@/lib/customer-intelligence/audit-pdf");
type Facts = import("@/lib/atlas/facts").AtlasFacts;
type CiFacts = import("@/lib/atlas/facts").CustomerIntelligenceFacts;
type AuditSnapshot = import("@/lib/customer-intelligence/audit-pdf").AuditSnapshot;

const req = (type: RequestType, message = "Hi") => ({
  request_id: "11111111-1111-4111-8111-111111111111", conversation_id: "22222222-2222-4222-8222-222222222222",
  operator_id: "33333333-3333-4333-8333-333333333333", client_id: "44444444-4444-4444-8444-444444444444",
  campaign_id: null, customer_id: null, request_type: type, message, simulation_mode: true,
});

const ci = (over: Partial<CiFacts> = {}): CiFacts => ({
  scope: "client", open: 40, newToday: 3, pendingReview: 12, approved: 2, blocked: 5, serviceDue: 4, serviceOverdue: 6, crossSell: 7, highValueDormant: 3, repeat: 2,
  quotation: 4, capacity: 1, byType: { service_overdue: 6, cross_sell: 7, high_value_dormant: 3, expired_quote_review: 1 }, healthScore: 71,
  estimatedOpportunityMinor: 1_234_500, quotationValueMinor: 900_000, capacityValueMinor: 18_000, confirmedRecoveredMinor: 95_000,
  customers: { total: 1200, dormant: 300, historyUnknown: 80, anyEligible: 700, needsReview: 12 },
  improvements: [{ key: "missing_history", count: 80, action: "Import last purchase or service dates." }], servicesApproved: 5,
  conflicts: { unresolved_complaint: 2, campaign_conflict: 3 },
  top: [{ id: "o1", type: "high_value_dormant", stage: "new", priority: 88, rationale: "No recorded activity since 01 Jan 2024 (35 months).", estimatedMinor: 50_000, blocked: false, isPrimary: true },
        { id: "o2", type: "cross_sell", stage: "new", priority: 61, rationale: "Had Boiler installation (Mar 2026). Clean system helps.", estimatedMinor: null, blocked: true, isPrimary: true }],
  lastScanAt: "2026-12-21T08:00:00Z",
  ...over,
});

const facts = (over: Partial<Facts> = {}): Facts => ({
  scope: { clientId: req("chat").client_id, clientName: "Glasgow Heating (fictional)", clientCount: 1 },
  generatedAt: "2026-12-21T09:00:00Z",
  customers: { total: 1200, emailEligible: 600, smsEligible: 200, withMobile: 800, dormant: 300, unknownLastPurchase: 80, serviceDueSoon: 4, serviceOverdue: 6 },
  quotations: null, replies: null, campaigns: { emailDrafts: 0, smsCampaigns: 0 }, revenue: null, sms: null, topServices: [],
  customerIntelligence: ci(),
  ...over,
});

const CI_TYPES = ["database_audit", "top_opportunities", "service_reminders", "high_value_dormant", "overdue_quotes", "spare_appointments", "explain_opportunity", "explain_customer", "weekly_priorities", "contact_conflicts", "database_health", "cross_selling"] as const;

describe("Atlas Customer Intelligence (advisory only)", () => {
  it("adds the requested quick actions", () => {
    for (const t of ["database_audit", "top_opportunities", "service_reminders", "high_value_dormant", "overdue_quotes", "spare_appointments", "weekly_priorities", "contact_conflicts", "database_health", "cross_selling", "morning_briefing"])
      expect(QUICK_ACTIONS.some((q) => q.type === t)).toBe(true);
  });
  it.each(CI_TYPES)("%s answers parse, suggest only advisory actions and need human review", (t) => {
    const r = mockAtlas(req(t), facts());
    const parsed = parseAtlasResponse(r, req(t));
    expect(parsed.ok).toBe(true);
    expect(r.requires_human_review).toBe(true);
    for (const a of r.suggested_actions) { expect(ADVISORY_ACTION_KINDS.has(a.kind)).toBe(true); expect(a.requires_human_review).toBe(true); }
    expect(r.summary).not.toMatch(/\b(has been|have been|was|were) (sent|approved|launched)\b/i);
  });
  it("explains an opportunity's priority as a ranking, with factors and restrictions", () => {
    const f = facts({ customerIntelligence: ci({ focus: { opportunity: { id: "o9", type: "service_overdue", stage: "new", priority: 74, rationale: "Boiler service last recorded 01 Oct 2025; due 01 Oct 2026.", estimatedMinor: 10_000, valueBasis: "Typical price from the service catalogue", blocked: true, reasons: [{ factor: "urgency", points: 40, max: 50 }], protections: ["unresolved_complaint"], evidence: "strong", confidence: "high", missing: ["postcode"] } } }) });
    const r = mockAtlas(req("explain_opportunity", "Explain opportunity o9"), f);
    expect(r.summary).toMatch(/priority 74 of 100 \(a ranking, not a probability\)/);
    expect(r.supporting_evidence.join(" ")).toMatch(/urgency: 40 of 50 points/);
    expect(r.warnings.join(" ")).toMatch(/unresolved complaint/);
    expect(r.warnings.join(" ")).toMatch(/Missing: postcode/);
  });
  it("says so when Customer Intelligence isn't available", () => {
    const r = mockAtlas(req("top_opportunities"), facts({ customerIntelligence: null }));
    expect(r.summary).toMatch(/isn't set up/);
  });
  it("database audit needs a single client", () => {
    const r = mockAtlas(req("database_audit"), facts({ customerIntelligence: ci({ scope: "all", customers: null }) }));
    expect(r.summary).toMatch(/single client/);
  });
  it("estimates are labelled as estimates, never revenue", () => {
    const r = mockAtlas(req("top_opportunities"), facts());
    const v = r.opportunities.find((o) => o.value)?.value;
    expect(v?.kind).toBe("estimated_opportunity_value");
    expect(v?.amount_minor).toBe(50_000);
    expect(r.opportunities.find((o) => o.title.startsWith("cross-selling"))?.value).toBeNull();
  });
  it("the NRR 10A customer boundary carries Customer Intelligence aggregates only", () => {
    const b = pickBoundary("customer", facts()) as Record<string, unknown>;
    expect(b.customer_intelligence).toBeTruthy();
    expect(JSON.stringify(b)).not.toMatch(/@|\+44/);
  });
});

const snapshot = (over: Partial<AuditSnapshot> = {}): AuditSnapshot => ({
  report: "database_audit", business: "Glasgow Heating Solutions (fictional)", industry: "Heating", as_of: "2026-12-21", generated_at: "2026-12-21T10:00:00Z",
  health: { score: 72, components: [{ key: "contactability", weight: 25, value: 0.9, denominator: 1200, explain: "Valid email or mobile." }, { key: "eligibility", weight: 20, value: 0.6, denominator: 1200, explain: "Verified." }] },
  measures: { total: 1200, unique_identities: 1180, duplicates: 40, any_eligible: 700, dormant: 300, high_value_dormant: 25, band_unknown: 80, neither_channel: 120, valid_email: 900, valid_mobile: 700, both_channels: 520, email_eligible: 600, sms_eligible: 200, suppressed: 20, band_0_6: 300, band_6_12: 200, band_12_24: 320, band_24_plus: 300, value_total: 54_000_000, value_known: 900, value_avg: 60_000, repeat_customers: 150, retained_12m: 500, history_known: 1120 },
  geography: [{ area: "G12", customers: 200 }], improvements: [{ key: "missing_history", count: 80, action: "Import last purchase or service dates." }],
  settings: { emerging_dormant_months: 12, long_dormant_months: 24, high_value_pence: 100000 }, quotations: { outstanding: 12, value_pence: 2_400_000, unknown_value: 1 },
  opportunities: { by_type: { service_overdue: 60, cross_sell: 20 }, service_due: 10, service_overdue: 60, cross_sell: 20, repeat: 5 },
  values: { estimated_opportunity_pence: 3_000_000, quotation_value_pence: 2_400_000, capacity_value_pence: 0, confirmed_recovered_pence: 150_000 },
  scenarios: [{ name: "Conservative", kind: "conservative", inputs: { response_rate_bps: 200, qualification_rate_bps: 3000, conversion_rate_bps: 2000, average_job_value_pence: 30000 }, results: { ok: true, eligible_audience: 700, responses: 14, qualified_leads: 4, paying_jobs: 0, gross_revenue_pence: 0, net_revenue_pence: 0 } }],
  includes_commission: false,
  limitations: ["Scenarios are illustrative and are not a forecast or a guarantee."],
  ...over,
});

describe("audit PDFs", () => {
  it("renders a deterministic client audit PDF", async () => {
    const a = await renderAuditReportPdf(snapshot(), { version: 1, status: "awaiting_review" });
    const b = await renderAuditReportPdf(snapshot(), { version: 1, status: "awaiting_review" });
    expect(Buffer.from(a).subarray(0, 5).toString()).toBe("%PDF-");
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
  });
  // Text is drawn as hex strings in the content streams.
  const hex = (t: string) => Buffer.from(t, "latin1").toString("hex").toUpperCase();
  const contents = (bytes: Uint8Array) => {
    const raw = Buffer.from(bytes);
    const out: string[] = [];
    let i = 0;
    while ((i = raw.indexOf("stream", i)) !== -1) {
      const start = raw[i + 6] === 0x0d ? i + 8 : i + 7;
      const end = raw.indexOf("endstream", start);
      if (end === -1) break;
      try { out.push(inflateSync(raw.subarray(start, end)).toString("latin1")); } catch { out.push(raw.subarray(start, end).toString("latin1")); }
      i = end + 9;
    }
    return out.join("\n");
  };
  it("omits commission rows unless included, and never shows individuals", async () => {
    const without = contents(await renderAuditReportPdf(snapshot(), { version: 1, status: "approved", approvedAt: "2026-12-21T11:00:00Z" }));
    const withFees = contents(await renderAuditReportPdf(snapshot({ includes_commission: true, scenarios: [{ ...snapshot().scenarios[0], results: { ...snapshot().scenarios[0].results, commission_pence: 0, client_revenue_after_fees_pence: 0, return_multiple: null } }] }), { version: 1, status: "approved" }));
    expect(without).toContain(hex("Database health"));
    expect(without).toContain(hex("Limitations"));
    expect(without).not.toContain(hex("Commission"));
    expect(withFees).toContain(hex("Commission"));
    const draft = contents(await renderAuditReportPdf(snapshot(), { version: 2, status: "awaiting_review" }));
    expect(draft).toContain(hex("DRAFT FOR REVIEW"));
  });
  it("renders a prospect PDF from the summary only", async () => {
    const bytes = await renderProspectPdf({ label: "Prospect Plumbing (fictional)", generatedAt: "2026-12-21T10:00:00Z", summary: {
      measures: { total: 500, unique: 480, duplicates: 20, with_neither: 50, with_both: 200, dormant: 120, dormant_12_24m: 70, dormant_24m_plus: 50, active_12m: 250, history_unknown: 30, issues: { invalid_email: 4 } },
      health: { score: 68, components: [{ key: "eligibility", weight: 20, value: null, explain: "Not assessed." }], note: "Out of assessed parts." }, dormant_months: 12,
    } }, []);
    expect(Buffer.from(bytes).subarray(0, 5).toString()).toBe("%PDF-");
  });
});
