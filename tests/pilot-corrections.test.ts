// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { interpretNrr13 } = await import("@/lib/live/nrr13");
const { interpretLateExecution, runReplyRecheck } = await import("@/lib/live/reply-recheck");
const { buildNrr07Request, parseNrr07Response, smsBatchPlan, NRR07_MAX_BATCH } = await import("@/lib/sms/nrr07");
const { parseNrr12Any, parseNrr12Flat } = await import("@/lib/live/nrr12");
const { individualFingerprint, renderIndividualEmail, listUnsubscribeFor } = await import("@/lib/campaigns/individual-email");
const { parseContext } = await import("@/lib/personalisation/render");
const { handleAtlasBoundary } = await import("@/lib/atlas/boundaries");
import type { RunResult } from "@/lib/live/make-run";

const RID = "8b0d7a52-4c1e-4f7a-9d6e-2f3b1a0c9e11";
const CA = "11111111-1111-4111-8111-111111111111";
const CB = "22222222-2222-4222-8222-222222222222";
const K1 = "33333333-3333-4333-8333-333333333333";
const KB = "44444444-4444-4444-8444-444444444444";
const NOW = new Date("2026-12-22T12:00:00Z");
const fin = (outputs: Record<string, unknown>): RunResult => ({ kind: "finished", executionId: "exec-00000001", outputs, warning: false });

describe("NRR 13: duplicate and pending outcomes", () => {
  it("duplicate_request is uncertain, never 'definitely not sent'", () => {
    expect(interpretNrr13(fin({ request_id: RID, status: "duplicate_request", sent_count: 0 }), RID)).toMatchObject({ outcome: "uncertain", errorCode: "duplicate_request" });
  });
  it("pending_verification is uncertain and keeps the candidate ids for a read-only check", () => {
    expect(interpretNrr13(fin({ request_id: RID, status: "pending_verification", provider_message_id: "AAkALg-sent-1", internet_message_id: "<s1@nexai.test>" }), RID))
      .toMatchObject({ outcome: "uncertain", errorCode: "pending_verification", candidate: { providerMessageId: "AAkALg-sent-1", internetMessageId: "<s1@nexai.test>" } });
  });
  it("a replayed first result (stored outputs) is read like the original", () => {
    expect(interpretNrr13(fin({ request_id: RID, status: "sent", simulation: false, sent_count: 1, provider_message_id: "AAkALg-sent-1", internet_message_id: "<s1@nexai.test>" }), RID).outcome).toBe("accepted");
  });
});

describe("NRR 13 late confirmation: strict reading of the ORIGINAL execution", () => {
  const ok = { request_id: RID, status: "sent", simulation: false, sent_count: 1, provider_message_id: "AAkALg-sent-1", internet_message_id: "<s1@nexai.test>" };
  const finished = (o: Record<string, unknown>) => ({ kind: "finished" as const, status: "SUCCESS" as const, outputs: o });
  it("confirms only with request id, sent, simulation false, sent_count 1 and both ids", () => {
    expect(interpretLateExecution(finished(ok), RID)).toMatchObject({ outcome: "confirmed", providerMessageId: "AAkALg-sent-1", internetMessageId: "<s1@nexai.test>" });
    expect(interpretLateExecution(finished({ nrr13_response: JSON.stringify(ok) }), RID).outcome).toBe("confirmed");
    for (const bad of [{ ...ok, internet_message_id: undefined }, { ...ok, provider_message_id: "" }, { ...ok, sent_count: undefined }, { ...ok, sent_count: 2 },
      { ...ok, simulation: undefined }, { ...ok, simulation: true }, { ...ok, request_id: "other" }, { ...ok, status: "pending_verification" }]) {
      expect(interpretLateExecution(finished(bad), RID).outcome).toBe("still_unknown");
    }
  });
  it("running, unreadable, missing or errored executions stay unknown", () => {
    expect(interpretLateExecution({ kind: "running" }, RID).outcome).toBe("still_unknown");
    expect(interpretLateExecution({ kind: "unavailable", status: 503 }, RID).outcome).toBe("still_unknown");
    expect(interpretLateExecution({ kind: "not_found" }, RID).outcome).toBe("still_unknown");
    expect(interpretLateExecution({ kind: "failed", error: { name: "x", message: "Graph timeout after send" } }, RID).outcome).toBe("still_unknown");
  });
  it("'not sent' is only reported (for an owner), and only with sent_count 0", () => {
    expect(interpretLateExecution(finished({ request_id: RID, status: "original_not_found", sent_count: 0 }), RID).outcome).toBe("not_sent_reported");
    expect(interpretLateExecution(finished({ request_id: RID, status: "original_not_found" }), RID).outcome).toBe("still_unknown");
  });

  const ENV = { NRR_INTEGRATION_DB_SECRET: "fictional-integration-secret-0123456789", MAKE_API_ZONE: "eu1.make.com", MAKE_API_TOKEN: "fictional-make-token-abcdefghijklmnop" };
  const fakeDb = (due: unknown[], lease = true) => {
    const calls: { fn: string; args: Record<string, unknown> }[] = [];
    return { calls, rpc: vi.fn(async (fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args });
      if (fn === "nrr_worker_begin") return { data: lease ? { acquired: true, run_id: "run-1" } : { acquired: false }, error: null };
      if (fn === "nrr_reply_recheck_due") return { data: due, error: null };
      return { data: { status: "ok" }, error: null };
    }) };
  };
  it("reads the original execution only: never the run endpoint, never a resend", async () => {
    const urls: { url: string; method: string }[] = [];
    const f = vi.fn(async (url: string, init?: RequestInit) => { urls.push({ url, method: init?.method ?? "GET" }); return Response.json({ status: "SUCCESS", outputs: ok }); });
    const db = fakeDb([{ dispatch_id: "d-1", request_id: RID, execution_id: "exec-late-0001" }]);
    const rep = await runReplyRecheck(db as never, { env: ENV, fetchImpl: f as unknown as typeof fetch });
    expect(rep).toMatchObject({ acquired: true, checked: 1, confirmed: 1 });
    expect(urls).toHaveLength(1);
    expect(urls[0].method).toBe("GET");
    expect(urls[0].url).toMatch(/\/scenarios\/9340458\/executions\/exec-late-0001/);
    expect(urls.some((u) => u.url.endsWith("/run"))).toBe(false);
    expect(db.calls.find((c) => c.fn === "nrr_reply_recheck_result")?.args).toMatchObject({ p_outcome: "confirmed", p_request_id: RID, p_provider_message_id: "AAkALg-sent-1", p_internet_message_id: "<s1@nexai.test>" });
    expect(db.calls.at(-1)?.fn).toBe("nrr_worker_end");
  });
  it("a second worker does nothing; without configuration nothing happens", async () => {
    const f = vi.fn();
    expect((await runReplyRecheck(fakeDb([], false) as never, { env: ENV, fetchImpl: f as never })).acquired).toBe(false);
    expect((await runReplyRecheck(fakeDb([]) as never, { env: {}, fetchImpl: f as never })).errors[0]).toMatch(/NRR_INTEGRATION_DB_SECRET/);
    expect(f).not.toHaveBeenCalled();
  });
});

describe("NRR 07 batches (Make limit 50)", () => {
  it("splits 1, 50, 51, 100 and 101 recipients into batches of at most 50", () => {
    expect(smsBatchPlan(1, 50)).toEqual([1]);
    expect(smsBatchPlan(50, 50)).toEqual([50]);
    expect(smsBatchPlan(51, 50)).toEqual([50, 1]);
    expect(smsBatchPlan(100, 50)).toEqual([50, 50]);
    expect(smsBatchPlan(101, 50)).toEqual([50, 50, 1]);
    expect(smsBatchPlan(101, 80)).toEqual([50, 50, 1]);
    expect(smsBatchPlan(25, 10)).toEqual([10, 10, 5]);
    expect(smsBatchPlan(0, 10)).toEqual([]);
  });
  const msgs = (n: number) => Array.from({ length: n }, (_, i) => ({ customer_id: `5555555${String(i).padStart(1, "0")}`.slice(0, 8) + "-5555-4555-8555-" + String(i).padStart(12, "0"),
    phone_number: `+44770090${String(1000 + i).slice(-4)}`, message: "Hi Sam, your boiler service is due. - Example Heating Reply STOP to opt out.", personalisation_json: "{}", body_core: "your boiler service is due.",
    kind: "campaign" as const, conversation_id: null, reference_id: RID }));
  const base = { requestId: RID, batchId: RID, clientId: CA, campaignId: CA, deviceId: "demo-phone-01", approved: true, sendEnabled: false };
  it("refuses more than 50 in one request even if a larger maximum is passed", () => {
    expect(buildNrr07Request({ ...base, messages: msgs(50), maxBatch: 100 }).ok).toBe(true);
    expect(buildNrr07Request({ ...base, messages: msgs(51), maxBatch: 100 })).toEqual({ ok: false, reason: "batch_too_large" });
    expect(NRR07_MAX_BATCH).toBe(50);
  });
  it("campaign messages carry personalisation_json, body_core, kind and reference_id unchanged", () => {
    const b = buildNrr07Request({ ...base, messages: msgs(2), maxBatch: 50 });
    expect(b.ok && b.request.messages[0]).toMatchObject({ kind: "campaign", reference_id: RID, body_core: "your boiler service is due.", personalisation_json: "{}" });
  });
  it("make_limit is a refusal before sending, with a reason", () => {
    expect(parseNrr07Response(JSON.stringify({ request_id: RID, status: "make_limit", simulation: false }), { requestId: RID, simulation: false })).toMatchObject({ outcome: "rejected", note: "make_limit" });
    expect(parseNrr07Response(JSON.stringify({ request_id: RID, status: "rejected", message: "make_limit: 60 > 50" }), { requestId: RID, simulation: false })).toMatchObject({ outcome: "rejected", note: "make_limit" });
  });
  it("partial acceptance and missing per-message ids are reported per recipient", () => {
    const r = parseNrr07Response(JSON.stringify({ request_id: RID, status: "partially_accepted", simulation: false, accepted_count: 1, messages: [
      { customer_id: K1, phone_number: "+447700901000", status: "accepted", provider_message_id: "tb-1" },
      { customer_id: KB, phone_number: "+447700901001", status: "accepted", provider_message_id: null }] }), { requestId: RID, simulation: false });
    expect(r.outcome).toBe("partially_accepted");
    expect(r.perMessage.map((m) => m.provider_message_id ?? null)).toEqual(["tb-1", null]);
  });
});

describe("NRR 12 compatibility (flat outputs and report_json)", () => {
  const flat = {
    success: true, status: "completed", request_id: RID, client_id: CA, request_type: "full_scan", scan_date: "2026-12-22", simulation_mode: true,
    customer_records_scanned: 120, unique_customers_scanned: 110, eligible_customers: 80, excluded_customers: 30, opportunities_identified: 3,
    primary_opportunities: 2, secondary_opportunities: 1, high_priority_opportunities: 1,
    opportunities: [
      { opportunity_id: "opp-1", opportunity_type: "lost_quotation", customer_id: K1, source_record_id: "quotation:abc", service_type: "boiler", priority_score: 82.5, priority_category: "high",
        score_breakdown: {}, recommended_channel: "email", recommended_action: "Quote follow-up", supporting_evidence: ["Quote 3 months old"], missing_information: [], financial_value_minor: 235000,
        value_basis: "quoted value", contact_eligible: true, primary_opportunity: true, human_review_required: true },
      { opportunity_id: "opp-2", opportunity_type: "service_due", customer_id: "not-a-uuid", financial_value_minor: null },
    ],
    lost_quotations: [], appointment_capacity: [], service_due: [], dormant_customers: [], cross_sell_opportunities: [], predictive_opportunities: [], stalled_leads: [], incomplete_bookings: [],
    data_quality_issues: [], financial_summary: { estimated_opportunity_value_minor: 235000 }, priority_summary: {}, recommended_campaigns: [{ campaign_type: "quote_follow_up", audience_size: 12, requires_human_review: true }],
    supporting_evidence: [], missing_information: [], warnings: ["fictional fixtures"], pagination: {}, requires_human_review: true, automatic_action_allowed: false, sent_count: 0,
  };
  it("parses the current flat output strictly, labels simulation and drops invalid rows", () => {
    const r = parseNrr12Flat(flat, RID, CA);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.report).toMatchObject({ format: "flat", simulation: true, clientId: CA, counts: { opportunities_identified: 3 }, rejected: 1 });
    expect(r.report.label).toMatch(/simulation/);
    expect(r.report.opportunities[0]).toMatchObject({ opportunityId: "opp-1", customerId: K1, financialValuePence: 235000, priorityCategory: "high", humanReviewRequired: true });
    expect(r.report.campaigns).toEqual([{ campaignType: "quote_follow_up", audienceSize: 12, requiresHumanReview: true }]);
  });
  it("refuses unsafe or mismatched reports as a whole", () => {
    expect(parseNrr12Flat({ ...flat, automatic_action_allowed: true }, RID, CA).ok).toBe(false);
    expect(parseNrr12Flat({ ...flat, sent_count: 1 }, RID, CA).ok).toBe(false);
    expect(parseNrr12Flat({ ...flat, client_id: CB }, RID, CA).ok).toBe(false);
    expect(parseNrr12Flat({ ...flat, request_id: "other" }, RID, CA).ok).toBe(false);
    expect(parseNrr12Flat({ ...flat, opportunities: [{ ...flat.opportunities[0], financial_value_minor: 2350.5 }] }, RID, CA).ok).toBe(false);
    expect(parseNrr12Flat({ ...flat, financial_summary: { estimated_opportunity_value_minor: "lots" } }, RID, CA).ok).toBe(false);
    expect(parseNrr12Flat({ ...flat, eligible_customers: -1 }, RID, CA).ok).toBe(false);
  });
  it("still accepts the proposed report_json envelope", () => {
    const r = parseNrr12Any(fin({ report_json: { request_id: RID, simulation: true, categories: [{ category: "lost_quotations", customers: 12, estimated_value_pence: 1840000 }] } }), RID, CA);
    expect(r.ok && "lines" in r.report && r.report.lines[0].estimatedValuePence).toBe(1840000);
    expect(parseNrr12Any(fin(flat), RID, CA).ok).toBe(true);
  });
});

describe("Individually personalised campaign emails", () => {
  const ctxA = parseContext({ ok: true, missing: [], client_id: CA, customer_id: K1, business_name: "Example Heating", first_name: "Sarah", basis: "quote",
    history: { type: "quote", description: "a new boiler installation", date: "2026-03-12", source_id: "quotation:q-1" }, source_id: "quotation:q-1" });
  const ctxB = parseContext({ ok: true, missing: [], client_id: CB, customer_id: KB, business_name: "Other Electrical", first_name: "David", basis: "completed_service",
    history: { type: "completed_service", description: "electrical inspection", date: "2025-06-02", source_id: "job:j-9" }, source_id: "job:j-9" });
  const tpl = "Hi {{first_name}},\n\n{{history_sentence}}. Are you still looking to get the work done?\n\nKind regards,\n{{business_name}}";
  it("renders the verified history per recipient, with the unsubscribe line, and a hash of exactly what is sent", () => {
    const r = renderIndividualEmail({ subject: "Your quote from {{business_name}}", template: tpl, ctx: ctxA, clientId: CA, contactId: K1, now: NOW });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.subject).toBe("Your quote from Example Heating");
    expect(r.text).toMatch(/^Hi Sarah,\n\nWe sent you a quote for your new boiler installation in March\. Are you still looking/);
    expect(r.text).toMatch(/unsubscribe here: \[personal unsubscribe link\] \(or reply with UNSUBSCRIBE\)\.$/);
    expect(r.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(r.sourceId).toBe("quotation:q-1");
  });
  it("completed service reads as completed work for the other client", () => {
    const r = renderIndividualEmail({ subject: "Your inspection", template: "Hi {{first_name}}, {{history_sentence}}. Would you like us to check when your next one is due?", ctx: ctxB, clientId: CB, contactId: KB, now: NOW });
    expect(r.ok && r.text).toMatch(/^Hi David, we completed your electrical inspection last June\./);
  });
  it("same email at two clients: one client's facts can never render another client's email", () => {
    expect(renderIndividualEmail({ subject: "x", template: tpl, ctx: ctxB, clientId: CA, contactId: KB, now: NOW })).toMatchObject({ ok: false });
    expect(renderIndividualEmail({ subject: "x", template: tpl, ctx: ctxA, clientId: CA, contactId: KB, now: NOW })).toMatchObject({ ok: false });
  });
  it("missing personalisation, a quote described as completed, or a bad subject is never sent generic", () => {
    const missing = parseContext({ ok: false, missing: ["no_quote"], reason: "No quotation is recorded for this customer.", client_id: CA, customer_id: K1, business_name: "Example Heating", first_name: "Sam", basis: "quote", source_id: "s" });
    expect(renderIndividualEmail({ subject: "x", template: tpl, ctx: missing, clientId: CA, contactId: K1, now: NOW })).toMatchObject({ ok: false, reason: expect.stringMatching(/No quotation/) });
    expect(renderIndividualEmail({ subject: "x", template: "Hi {{first_name}}, we installed your {{history_description}}.", ctx: ctxA, clientId: CA, contactId: K1, now: NOW })).toMatchObject({ ok: false });
    expect(renderIndividualEmail({ subject: "Hi {{discount}}", template: tpl, ctx: ctxA, clientId: CA, contactId: K1, now: NOW })).toMatchObject({ ok: false, reason: expect.stringMatching(/^Subject/) });
  });
  it("approval fingerprint changes when the template, subject, basis, sender or Reply-To changes", () => {
    const f = (o = {}) => individualFingerprint({ id: CA, subject: "s", template: tpl, basis: "quote", senderEmail: "info@client.example", senderName: "Client", replyTo: "info+nrr-abc@client.example", ...o });
    expect(f({ senderEmail: "other@client.example" })).not.toBe(f());
    expect(f({ senderName: "Client Ltd" })).not.toBe(f());
    expect(f({ replyTo: "info+nrr-def@client.example" })).not.toBe(f());
    expect(f()).toBe(f());
    expect(f({ template: tpl + "!" })).not.toBe(f());
    expect(f({ subject: "t" })).not.toBe(f());
    expect(f({ basis: "first_name" })).not.toBe(f());
    expect(listUnsubscribeFor("replies+nrr-abc@client.example")).toBe("<mailto:replies+nrr-abc@client.example?subject=unsubscribe>");
  });
});

describe("Atlas: one token, several specialists, one run", () => {
  const ON = { NRR_ATLAS_ENDPOINTS_ENABLED: "true", NRR_ATLAS_TOOLS_DB_SECRET: "s".repeat(40) };
  const post = (path: string, token: string) => new Request(`http://x/api/atlas/${path}`, { method: "POST", body: JSON.stringify({ request_id: RID }), headers: { authorization: `Bearer ${token}` } });
  it("the same token serves all four specialists while the run is valid, then 401 once expired", async () => {
    let expired = false;
    const rpc = vi.fn(async () => expired ? { data: null, error: { code: "42501", message: "This Atlas request has expired" } }
      : { data: { request_id: RID, client_id: CA, facts: { scope: { clientId: CA, clientName: "X", clientCount: 1 } } }, error: null });
    const tok = "t".repeat(43);
    for (const [b, path] of [["customer", "customer-intelligence"], ["campaign", "campaign-intelligence"], ["revenue", "revenue-performance"], ["operational", "operational-intelligence"]] as const) {
      expect((await handleAtlasBoundary(b, post(path, tok), { env: ON, toolDb: { rpc } })).status).toBe(200);
    }
    expect(rpc).toHaveBeenCalledTimes(4);
    expired = true;
    expect((await handleAtlasBoundary("customer", post("customer-intelligence", tok), { env: ON, toolDb: { rpc } })).status).toBe(401);
  });
});

describe("Recipient-specific unsubscribe links", async () => {
  const { signUnsubscribe, verifyUnsubscribe, unsubscribeConfig, unsubscribeUrls, listUnsubscribeHeaders } = await import("@/lib/campaigns/unsubscribe");
  const SECRET = "u".repeat(40);
  it("signs one send; tampering, other ids, other kinds or other secrets fail", () => {
    const t = signUnsubscribe("campaign", K1, SECRET);
    expect(verifyUnsubscribe(t, SECRET)).toEqual({ kind: "campaign", id: K1 });
    expect(verifyUnsubscribe(t.replace(K1, KB), SECRET)).toBeNull();
    expect(verifyUnsubscribe("f" + t.slice(1), SECRET)).toBeNull();
    expect(verifyUnsubscribe(t, "x".repeat(40))).toBeNull();
    expect(verifyUnsubscribe(t.slice(0, -1) + (t.endsWith("A") ? "B" : "A"), SECRET)).toBeNull();
    expect(verifyUnsubscribe("not-a-token", SECRET)).toBeNull();
    expect(verifyUnsubscribe(signUnsubscribe("followup", K1, SECRET), SECRET)).toEqual({ kind: "followup", id: K1 });
  });
  it("needs an https base URL and a long secret (plain http only for a local test server)", () => {
    expect(unsubscribeConfig({})).toBeNull();
    expect(unsubscribeConfig({ NRR_UNSUBSCRIBE_SECRET: "short", NRR_PUBLIC_BASE_URL: "https://nrr.example" })).toBeNull();
    expect(unsubscribeConfig({ NRR_UNSUBSCRIBE_SECRET: SECRET, NRR_PUBLIC_BASE_URL: "http://nrr.example" })).toBeNull();
    expect(unsubscribeConfig({ NRR_UNSUBSCRIBE_SECRET: SECRET, NRR_PUBLIC_BASE_URL: "https://nrr.example/" })).toEqual({ secret: SECRET, baseUrl: "https://nrr.example" });
    expect(unsubscribeConfig({ NRR_UNSUBSCRIBE_SECRET: SECRET, NRR_PUBLIC_BASE_URL: "http://127.0.0.1:3200" })?.baseUrl).toBe("http://127.0.0.1:3200");
  });
  it("one-click headers (RFC 8058) and a working link in the email", () => {
    const cfg = unsubscribeConfig({ NRR_UNSUBSCRIBE_SECRET: SECRET, NRR_PUBLIC_BASE_URL: "https://nrr.example" })!;
    const u = unsubscribeUrls(cfg, "campaign", K1);
    expect(u.page).toMatch(/^https:\/\/nrr\.example\/u\/c[0-9a-f-]{36}\.[A-Za-z0-9_-]{32}$/);
    expect(u.oneClick).toBe(u.page.replace("/u/", "/api/unsubscribe/"));
    expect(listUnsubscribeHeaders(u.oneClick, "replies@client.example")).toEqual({ "List-Unsubscribe": `<${u.oneClick}>, <mailto:replies@client.example?subject=unsubscribe>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" });
    const ctx = parseContext({ ok: true, missing: [], client_id: CA, customer_id: K1, business_name: "Example Heating", first_name: "Sarah", basis: "first_name", history: null, source_id: `contact:${K1}` });
    const r = renderIndividualEmail({ subject: "Hello", template: "Hi {{first_name}}, a quick note.", ctx, clientId: CA, contactId: K1, now: NOW, unsubscribeUrl: u.page });
    expect(r.ok && r.text).toContain(`unsubscribe here: ${u.page} (or reply with UNSUBSCRIBE).`);
    expect(r.ok && r.html).toContain(`<a href="${u.page}">${u.page}</a>`);
  });
});

