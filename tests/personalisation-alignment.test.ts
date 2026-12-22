import { describe, expect, it, vi } from "vitest";
import {
  aiDraftProblems, composeDraft, historySentence, historyWhen, parseContext, personalisationJson, renderPersonalised, splitCore, type VerifiedContext,
} from "@/lib/personalisation/render";
import { buildNrr13Request, interpretNrr13 } from "@/lib/live/nrr13";
import { buildNrr14Request, interpretNrr14, personalisedDraft } from "@/lib/live/nrr14";
import { parseNrr11b, reconcileNrr11b, type DashboardFollowupState } from "@/lib/live/nrr11b";
import { parseNrr12 } from "@/lib/live/nrr12";
import { sendSingleSms } from "@/lib/live/nrr07-single";
import { microsoftIds } from "@/lib/inbound/handler";
import { validateRows } from "@/lib/contacts/validate";
import type { RunResult } from "@/lib/live/make-run";
import type { SmsProvider } from "@/lib/sms/provider";

const CA = "11111111-1111-4111-8111-111111111111";
const CB = "22222222-2222-4222-8222-222222222222";
const K1 = "33333333-3333-4333-8333-333333333333";
const K2 = "44444444-4444-4444-8444-444444444444";
const RID = "55555555-5555-4555-8555-555555555555";
const NOW = new Date("2026-12-22T12:00:00Z");

const ctx = (o: Partial<VerifiedContext> & { history?: VerifiedContext["history"] } = {}): VerifiedContext => parseContext({
  ok: true, missing: [], reason: null, client_id: CA, customer_id: K1, business_name: "Example Heating", first_name: "Sarah", basis: "first_name", history: null,
  source_id: `contact:${K1}`, ...o,
})!;
const quote = (o = {}) => ctx({ basis: "quote", history: { type: "quote", description: "a new boiler installation", date: "2026-09-12", source_id: "quotation:q-1" }, ...o });
const service = (o = {}) => ctx({ first_name: "John", basis: "completed_service", history: { type: "completed_service", description: "boiler service", date: "2025-03-14", source_id: "job:j-1" }, ...o });
const R = { expectedClientId: CA, expectedCustomerId: K1, now: NOW };
const fin = (outputs: Record<string, unknown>): RunResult => ({ kind: "finished", executionId: "exec-1", outputs, warning: false });

describe("verified context", () => {
  it("a context claiming ok without the facts is not trusted", () => {
    expect(parseContext({ ok: true, missing: [], client_id: CA, customer_id: K1, business_name: "X", first_name: null, basis: "first_name", source_id: "s" })!.ok).toBe(false);
    expect(parseContext({ ok: true, missing: [], client_id: CA, customer_id: K1, business_name: "X", first_name: "A", basis: "quote", history: null, source_id: "s" })!.ok).toBe(false);
    expect(parseContext({ client_id: "not-a-uuid", customer_id: K1 })).toBeNull();
  });
  it("Make's verified flag is our decision", () => {
    expect(personalisationJson(quote())).toEqual({ client_id: CA, customer_id: K1, verified: true, source_id: "quotation:q-1", business_name: "Example Heating",
      first_name: "Sarah", type: "quote", description: "a new boiler installation", date: "2026-09-12" });
    expect(personalisationJson(ctx({ ok: false, missing: ["no_first_name"], first_name: null })).verified).toBe(false);
  });
});

describe("history wording", () => {
  it("dates are relative and never invented", () => {
    expect(historyWhen("2026-03-12", NOW)).toBe("in March");
    expect(historyWhen("2025-03-12", NOW)).toBe("last March");
    expect(historyWhen("2023-03-12", NOW)).toBe("in March 2023");
    expect(historyWhen(null, NOW)).toBeNull();
    expect(historyWhen("2027-01-02", NOW)).toBeNull();
  });
  it("a quotation is a quote; a completed service is completed work", () => {
    expect(historySentence(quote().history!, NOW)).toBe("we sent you a quote for your new boiler installation in September");
    expect(historySentence(service().history!, NOW)).toBe("we completed your boiler service last March");
  });
});

describe("renderPersonalised", () => {
  it("renders the examples from verified facts", () => {
    const r = renderPersonalised("Hi {{first_name}},\n\n{{history_sentence}}. Are you still looking to get the work done?\n\n{{business_name}}", quote(), { ...R, kind: "campaign" });
    expect(r).toEqual({ ok: true, text: "Hi Sarah,\n\nWe sent you a quote for your new boiler installation in September. Are you still looking to get the work done?\n\nExample Heating", sourceId: "quotation:q-1" });
    const s = renderPersonalised("Hi {{first_name}}, {{history_sentence}} and wanted to check availability for this year's service.", service(), { ...R, kind: "campaign" });
    expect(s.ok && s.text).toBe("Hi John, we completed your boiler service last March and wanted to check availability for this year's service.");
  });
  it("missing mandatory facts hold the message (no \"Hi there\")", () => {
    const none = ctx({ ok: false, missing: ["no_first_name"], reason: "No first name on the customer record.", first_name: null });
    expect(renderPersonalised("Hi {{first_name}}", none, { ...R, kind: "campaign" })).toMatchObject({ ok: false, problem: "unverified" });
    expect(renderPersonalised("Hi {{first_name}}", null, { ...R, kind: "follow_up" })).toMatchObject({ ok: false, problem: "unverified" });
    expect(renderPersonalised('Hi {{ contact.FIRSTNAME|default:"there" }}', none, { ...R, kind: "reply" })).toMatchObject({ ok: false, problem: "missing_fact" });
  });
  it("never mixes customers or clients", () => {
    expect(renderPersonalised("Hi {{first_name}}", quote(), { ...R, expectedCustomerId: K2, kind: "campaign" })).toMatchObject({ ok: false, problem: "identity_mismatch" });
    expect(renderPersonalised("Hi {{first_name}}", quote(), { ...R, expectedClientId: CB, kind: "campaign" })).toMatchObject({ ok: false, problem: "identity_mismatch" });
  });
  it("unknown placeholders and facts that aren't recorded are refused", () => {
    expect(renderPersonalised("Hi {{first_name}}, {{discount_code}}", quote(), { ...R, kind: "campaign" })).toMatchObject({ ok: false, problem: "unknown_placeholder" });
    expect(renderPersonalised("Hi {{first_name}}, {{history_when}}", ctx(), { ...R, kind: "campaign" })).toMatchObject({ ok: false, problem: "missing_fact" });
    const noDate = quote({ history: { type: "quote", description: "rewire", date: null, source_id: "quotation:q-2" } });
    expect(renderPersonalised("Hi {{first_name}}, quoted {{history_when}}", noDate, { ...R, kind: "campaign" })).toMatchObject({ ok: false, problem: "missing_fact" });
    expect(renderPersonalised("Hi {{first_name}} [[NRR_FIRSTNAME]]", quote(), { ...R, kind: "campaign" })).toMatchObject({ ok: false, problem: "unresolved_placeholder" });
  });
  it("a quotation can't be described as completed work", () => {
    expect(renderPersonalised("Hi {{first_name}}, we installed your {{history_description}}.", quote(), { ...R, kind: "campaign" }))
      .toMatchObject({ ok: false, problem: "quote_described_as_completed" });
  });
  it("duplicate greetings, signatures and history references are refused", () => {
    expect(renderPersonalised("Hi {{first_name}},\nHello {{first_name}}, thanks", quote(), { ...R, kind: "campaign" })).toMatchObject({ problem: "duplicate_greeting" });
    expect(renderPersonalised("Hi {{first_name}}\nKind regards,\nThanks,\n{{business_name}}", quote(), { ...R, kind: "campaign" })).toMatchObject({ problem: "duplicate_signature" });
    expect(renderPersonalised("Hi {{first_name}}\n{{business_name}}\n{{business_name}}", quote(), { ...R, kind: "campaign" })).toMatchObject({ problem: "duplicate_signature" });
    expect(renderPersonalised("Hi {{first_name}}, {{history_sentence}}. About the {{history_description}}...", quote(), { ...R, kind: "campaign" })).toMatchObject({ problem: "duplicate_history" });
  });
});

describe("composeDraft (deterministic, NRR 14-compatible)", () => {
  it("campaign/follow-up: greeting + one history sentence + core + sign-off", () => {
    const r = composeDraft({ ctx: quote(), expectedClientId: CA, expectedCustomerId: K1, channel: "email", kind: "follow_up", core: "Would you still like us to take another look at this?", now: NOW });
    expect(r).toEqual({ status: "draft_for_review", requires_human_review: true, provider: "deterministic", source_id: "quotation:q-1",
      draft: "Hi Sarah,\n\nWe sent you a quote for your new boiler installation in September. Would you still like us to take another look at this?\n\nKind regards,\nExample Heating" });
  });
  it("a human-edited core with its own greeting and sign-off is not doubled", () => {
    const r = composeDraft({ ctx: quote(), expectedClientId: CA, expectedCustomerId: K1, channel: "email", kind: "follow_up",
      core: "Hi Sarah,\nJust checking in about the new boiler installation we quoted.\nKind regards,\nExample Heating", now: NOW });
    expect(r.status).toBe("draft_for_review");
    if (r.status === "draft_for_review") {
      expect(r.draft.match(/Hi Sarah/g)).toHaveLength(1);
      expect(r.draft.match(/Kind regards/g)).toHaveLength(1);
      expect(r.draft).not.toMatch(/we sent you a quote/i); // the core already mentions it
    }
  });
  it("replies stay natural: no marketing history, and never for complaints or emergencies", () => {
    for (const classification of [null, "complaint", "potential_safety_emergency", "opt_out"]) {
      const r = composeDraft({ ctx: quote(), expectedClientId: CA, expectedCustomerId: K1, channel: "email", kind: "reply", core: "Thanks for letting us know. We'll call you today.", classification, now: NOW });
      expect(r.status === "draft_for_review" && r.draft).toBe("Hi Sarah,\n\nThanks for letting us know. We'll call you today.\n\nKind regards,\nExample Heating");
    }
  });
  it("SMS: one line, business name and STOP wording for marketing", () => {
    const r = composeDraft({ ctx: service(), expectedClientId: CA, expectedCustomerId: K1, channel: "sms", kind: "campaign", core: "Shall we check availability for this year's service?", now: NOW });
    expect(r.status === "draft_for_review" && r.draft).toBe("Hi John, We completed your boiler service last March. Shall we check availability for this year's service? - Example Heating Reply STOP to opt out.");
  });
  it("incomplete records and identity mismatches need review", () => {
    expect(composeDraft({ ctx: ctx({ ok: false, missing: ["no_quote"], reason: "No quotation is recorded for this customer.", basis: "quote" }), expectedClientId: CA, expectedCustomerId: K1,
      channel: "email", kind: "campaign", core: "x", now: NOW })).toMatchObject({ status: "needs_review", reason: expect.stringMatching(/No quotation/) });
    expect(composeDraft({ ctx: quote(), expectedClientId: CB, expectedCustomerId: K1, channel: "email", kind: "reply", core: "x", now: NOW })).toMatchObject({ status: "needs_review" });
  });
  it("splitCore removes one greeting and sign-off", () => {
    expect(splitCore("Hello Sarah,\nThe engineer can come Tuesday.\nThanks again\nExample Heating", "Example Heating")).toEqual({ core: "The engineer can come Tuesday.", hadGreeting: true, hadSignoff: true });
  });
});

describe("AI draft checks (NRR 14, NRR 11B, Atlas)", () => {
  const q = quote();
  it("prices, discounts, bookings, wrong names and wrong months are refused", () => {
    expect(aiDraftProblems("Hi Sarah, the boiler is £2,400.", q)).toMatch(/price/);
    expect(aiDraftProblems("Hi Sarah, 10% off this week.", q)).toMatch(/price|discount/);
    expect(aiDraftProblems("Hi Sarah, you're booked for Tuesday.", q)).toMatch(/booking/);
    expect(aiDraftProblems("Hi Sam, about your quote.", q)).toMatch(/different name/);
    expect(aiDraftProblems("Hi Sarah, we quoted in March for your boiler.", q)).toMatch(/month/);
    expect(aiDraftProblems("Hi Sarah, we sent you a quote in September. Still interested?", q)).toBeNull();
    expect(aiDraftProblems("Hi Sarah, we installed your boiler.", q)).toMatch(/quotation, not completed work/);
  });
});

describe("NRR 14", () => {
  const q = quote();
  it("request carries the verified facts only", () => {
    const r = buildNrr14Request(q, "email", "follow_up", "Still interested?");
    expect(Object.keys(r).sort()).toEqual(["body", "channel", "client_id", "customer_id", "kind", "personalisation_json"]);
    expect(JSON.parse(r.personalisation_json)).toMatchObject({ verified: true, type: "quote", source_id: "quotation:q-1" });
  });
  it("draft_for_review is re-checked; failures need review", () => {
    const ok = interpretNrr14(fin({ result_json: JSON.stringify({ status: "draft_for_review", requires_human_review: true, draft: "Hi Sarah, we sent you a quote for a new boiler installation in September. Still keen?", source_id: "quotation:q-1" }) }), q, "Still keen?");
    expect(ok).toMatchObject({ status: "draft_for_review", provider: "nrr14" });
    expect(interpretNrr14(fin({ result_json: { status: "draft_for_review", requires_human_review: true, draft: "Hi Sarah", source_id: "quotation:other" } }), q, "x")).toMatchObject({ status: "needs_review", reason: expect.stringMatching(/different source/) });
    expect(interpretNrr14(fin({ result_json: { status: "draft_for_review", requires_human_review: true, draft: "Hi Sarah, £99 today", source_id: "quotation:q-1" } }), q, "x")).toMatchObject({ status: "needs_review" });
    expect(interpretNrr14(fin({ result_json: { status: "needs_review", reason: "history missing", draft: "", requires_human_review: true } }), q, "x")).toMatchObject({ status: "needs_review", reason: "NRR 14: history missing" });
    expect(interpretNrr14({ kind: "pending", executionId: "e" }, q, "x").status).toBe("needs_review");
  });
  it("unverified customers never cost a Make run; NRR 14 problems fall back to the checked local draft", async () => {
    const f = vi.fn();
    const cfg = { zone: "eu1.make.com", token: "t".repeat(36) } as never;
    const unverified = ctx({ ok: false, missing: ["no_quote"], basis: "quote" });
    expect((await personalisedDraft({ ctx: unverified, expectedClientId: CA, expectedCustomerId: K1, channel: "email", kind: "campaign", core: "x", now: NOW }, { cfg, scenarioId: 9340655 }, { fetchImpl: f as never })).status).toBe("needs_review");
    expect(f).not.toHaveBeenCalled();
    const failing = vi.fn(async () => Response.json({ message: "nope" }, { status: 500 }));
    const r = await personalisedDraft({ ctx: q, expectedClientId: CA, expectedCustomerId: K1, channel: "email", kind: "follow_up", core: "Still keen?", now: NOW }, { cfg, scenarioId: 9340655 },
      { fetchImpl: failing as never, sleep: async () => {} });
    expect(r).toMatchObject({ status: "draft_for_review", provider: "deterministic" });
  });
});

describe("NRR 13 alignment (existing Make fields)", () => {
  const base = { request_id: RID, kind: "customer_reply" as const, mailbox: "replies@nexai.test", client_id: CA, client_name: "Example Heating", conversation_id: K2, customer_id: K1,
    draft_id: K2, draft_version: 4, to: "sarah@customer.test", subject: "Re: your quote", body_text: "Hi Sarah,\n\nYes, Tuesday works. I've edited this myself.\n\nKind regards,\nExample Heating",
    reply_to_message_id: "AAMkAGI2-original", internet_message_id: "<o@c.test>", provider_conversation_id: "AAQk-conv", personalisation: personalisationJson(quote()), simulation_mode: false };
  it("sends the scenario's existing inputs; the approved (human-edited) text is authoritative", () => {
    const b = buildNrr13Request(base);
    expect(b.ok).toBe(true);
    if (!b.ok) return;
    expect(b.request).toMatchObject({ message_id: "AAMkAGI2-original", recipient_email: "sarah@customer.test", approved: true, simulation_mode: false, draft_version: 4,
      body_text: base.body_text, body_core: "Yes, Tuesday works. I've edited this myself.", reply_to: null });
    expect(JSON.parse(b.request.personalisation_json)).toMatchObject({ client_id: CA, customer_id: K1, verified: true });
  });
  it("refuses a missing original, leftover placeholders and another customer's facts", () => {
    expect(buildNrr13Request({ ...base, reply_to_message_id: null })).toEqual({ ok: false, reason: "original_missing" });
    expect(buildNrr13Request({ ...base, body_text: "Hi {{first_name}}" })).toEqual({ ok: false, reason: "unresolved_placeholder" });
    expect(buildNrr13Request({ ...base, personalisation: { ...personalisationJson(quote()), customer_id: K2 } })).toEqual({ ok: false, reason: "identity_mismatch" });
  });
  it("reads status / simulation / sent_count / retry / error (flat outputs)", () => {
    const ok = { request_id: RID, status: "sent", simulation: false, sent_count: 1, provider_message_id: "AAMk-sent", internet_message_id: "<s@n.test>" };
    expect(interpretNrr13(fin(ok), RID)).toMatchObject({ outcome: "accepted", providerMessageId: "AAMk-sent" });
    expect(interpretNrr13(fin({ ...ok, provider_message_id: undefined }), RID)).toMatchObject({ outcome: "uncertain", errorCode: "missing_provider_id" });
    expect(interpretNrr13(fin({ ...ok, sent_count: 2 }), RID)).toMatchObject({ outcome: "uncertain", errorCode: "sent_count_2" });
    expect(interpretNrr13(fin({ request_id: RID, status: "simulated", simulation: true, sent_count: 0 }), RID)).toMatchObject({ outcome: "failed", errorCode: "simulation_only" });
    expect(interpretNrr13(fin({ request_id: RID, status: "sent", simulation: true, sent_count: 1 }), RID)).toMatchObject({ outcome: "uncertain" });
    expect(interpretNrr13(fin({ request_id: RID, status: "failed", sent_count: 0, retry: true, error: "Graph 503" }), RID)).toMatchObject({ outcome: "failed", error: expect.stringMatching(/never retries/) });
    expect(interpretNrr13(fin({ request_id: RID, status: "failed", error: "timeout" }), RID)).toMatchObject({ outcome: "uncertain", errorCode: "failed_without_sent_count" });
    expect(interpretNrr13(fin({ request_id: RID, status: "original_not_found", sent_count: 0 }), RID)).toMatchObject({ outcome: "failed", errorCode: "original_not_found" });
    expect(interpretNrr13(fin({ request_id: RID, status: "sender_mismatch" }), RID)).toMatchObject({ outcome: "failed", errorCode: "sender_mismatch" });
    expect(interpretNrr13(fin({ request_id: RID, status: "not_approved", sent_count: 1 }), RID)).toMatchObject({ outcome: "uncertain" });
    expect(interpretNrr13(fin({ request_id: RID, status: "weird" }), RID)).toMatchObject({ outcome: "uncertain" });
  });
});

describe("NRR 07 single message fields", () => {
  it("per-message personalisation_json, body_core, kind, conversation and reference ids", async () => {
    const submit = vi.fn(async (r: Parameters<SmsProvider["submit"]>[0]) => ({ outcome: "accepted" as const, simulation: false, acceptedCount: 1,
      perMessage: [{ customer_id: r.messages[0].customer_id, phone_number: r.messages[0].phone_number, status: "accepted", provider_message_id: "tb-9" }] }));
    const provider = { name: "make_textbee", submit } as unknown as SmsProvider;
    const r = await sendSingleSms({ requestId: RID, clientId: CA, campaignRef: K2, conversationId: K2, customerId: K1, phone: "+447700900501", message: "Hi Sarah, yes. - Example Heating",
      deviceRef: "phone-01", kind: "direct_reply", personalisation: personalisationJson(quote()), bodyCore: "yes." }, provider);
    expect(r).toEqual({ outcome: "accepted", providerMessageId: "tb-9" });
    const req = submit.mock.calls[0][0] as unknown as Record<string, unknown> & { messages: Record<string, unknown>[] };
    expect(req).toMatchObject({ kind: "direct_reply", conversation_id: K2, reference_id: RID, send_enabled: true, simulation: false });
    expect(req.messages[0]).toMatchObject({ customer_id: K1, body_core: "yes.", kind: "direct_reply", conversation_id: K2, reference_id: RID });
    expect(JSON.parse(String(req.messages[0].personalisation_json))).toMatchObject({ verified: true, customer_id: K1 });
  });
});

describe("NRR 06 Microsoft ids", () => {
  it("reads X-NRR-Microsoft-Message-Id / Conversation-Id; body copies win; junk is ignored", () => {
    const h = new Headers({ "X-NRR-Microsoft-Message-Id": "AAMkAGI2ZmQ3-hdr", "X-NRR-Microsoft-Conversation-Id": "AAQkAGI2-conv-hdr" });
    expect(microsoftIds(h, {})).toEqual({ messageId: "AAMkAGI2ZmQ3-hdr", conversationId: "AAQkAGI2-conv-hdr" });
    expect(microsoftIds(h, { provider_message_id: "AAMkAGI2-body" })).toEqual({ messageId: "AAMkAGI2-body", conversationId: "AAQkAGI2-conv-hdr" });
    expect(microsoftIds(new Headers(), { headers: { "X-NRR-Microsoft-Message-Id": "AAMkAGI2-email-hdr" } }).messageId).toBe("AAMkAGI2-email-hdr");
    expect(microsoftIds(new Headers({ "X-NRR-Microsoft-Message-Id": "<script>x</script>" }), {}).messageId).toBeNull();
  });
});

describe("NRR 11B (advisory) reconciliation", () => {
  const q = quote();
  const out = (results: unknown[]) => fin({ result_json: JSON.stringify({ request_id: RID, results }) });
  it("parses statuses and refuses a different request", () => {
    expect(parseNrr11b(out([{ customer_id: K1, status: "not_due" }, { customer_id: K2, status: "invented" }]), RID)).toMatchObject({ ok: true, dropped: 1 });
    expect(parseNrr11b(fin({ result_json: { request_id: "other", results: [] } }), RID).ok).toBe(false);
  });
  it("the dashboard always wins and every reason is shown", () => {
    const p = parseNrr11b(out([
      { customer_id: K1, status: "draft_for_review", draft: "Hi Sarah, we sent you a quote in September. Still interested?", source_id: "quotation:q-1" },
      { customer_id: K2, status: "draft_for_review", draft: "Hi Tom", source_id: "x" },
      { customer_id: "66666666-6666-4666-8666-666666666666", status: "draft_for_review", draft: "Hi" },
    ]), RID);
    if (!p.ok) throw new Error("parse");
    const dash = new Map<string, DashboardFollowupState>([[K1, { eligible: true, reason: null, ctx: q }], [K2, { eligible: false, reason: "Responded (email or SMS)", ctx: null }]]);
    const r = reconcileNrr11b(p.items, dash, "Still interested?");
    expect(r.map((x) => x.display)).toEqual(["awaiting_review", "cancelled", "rejected"]);
    expect(r[1]).toMatchObject({ decidedBy: "dashboard", reason: "Responded (email or SMS)" });
  });
  it("NRR 11B claims the dashboard can't confirm are held, and bad drafts rejected", () => {
    const dash = new Map<string, DashboardFollowupState>([[K1, { eligible: true, reason: null, ctx: q }]]);
    expect(reconcileNrr11b([{ customer_id: K1, status: "stopped_reply_received", draft: null, reason: null, source_id: null }], dash, "x")[0]).toMatchObject({ display: "held" });
    expect(reconcileNrr11b([{ customer_id: K1, status: "draft_for_review", draft: "Hi Sarah, 20% discount!", reason: null, source_id: "quotation:q-1" }], dash, "x")[0]).toMatchObject({ display: "rejected" });
  });
});

describe("NRR 12 (advisory)", () => {
  it("parses categories with integer pence, rejects duplicates and bad money, labels simulation", () => {
    const p = parseNrr12(fin({ report_json: { request_id: RID, simulation: true, categories: [
      { category: "lost_quotations", customers: 12, recommended_campaign: "Quote follow-up", priority: "high", estimated_value_pence: 1840000, needs_review: 2 },
      { category: "lost_quotations", customers: 3 },
      { category: "service_reminders", customers: 30, estimated_value_pence: 12.5 },
      { category: "data_quality", customers: 4, estimated_value_pence: null },
      { category: "made_up", customers: 1 },
    ] } }), RID);
    expect(p.ok && p.report.lines.map((l) => [l.category, l.estimatedValuePence])).toEqual([["lost_quotations", 1840000], ["data_quality", null]]);
    expect(p.ok && p.report.rejected).toBe(3);
    expect(p.ok && p.report.label).toMatch(/simulation/);
  });
});

describe("import: completed-service history", () => {
  it("maps, validates and keeps last completed service and its date", () => {
    const v = validateRows(["First name", "Email", "Last completed service", "Last service date"], [["Sarah", "s@x.example", "annual boiler service", "14/03/2025"], ["Tom", "t@x.example", "rewire", "31/31/2025"]],
      ["first_name", "email", "last_completed_service", "last_service_date"], new Date("2026-12-22T12:00:00Z"));
    expect(v.rows[0].record).toMatchObject({ last_completed_service: "annual boiler service", last_service_date: "2025-03-14" });
    expect(v.rows[1].issues.map((i) => i.field)).toContain("last_service_date");
  });
});

describe("Make scenario registry states", async () => {
  const { SCENARIOS, scenarioState } = await import("@/lib/live/scenario-registry");
  const nrr13 = SCENARIOS.find((s) => s.code === "NRR 13")!;
  const nrr06 = SCENARIOS.find((s) => s.code === "NRR 06")!;
  const nrr12 = SCENARIOS.find((s) => s.code === "NRR 12")!;
  const base = { now: NOW, paused: () => false, checks: () => ({ lastOk: null, lastFail: null }) };
  const full = { MAKE_API_ZONE: "eu1.make.com", MAKE_API_TOKEN: "t", NRR_INTEGRATION_DB_SECRET: "s", NRR_M365_MAILBOX: "m@x.test" };
  it("all 21 scenarios are listed with their ids", () => {
    expect(SCENARIOS).toHaveLength(21);
    expect(new Set(SCENARIOS.map((s) => s.id)).size).toBe(21);
  });
  it("an id alone is never healthy; each state has a reason", () => {
    expect(scenarioState(nrr13, { ...base, env: {} }).state).toBe("not_configured");
    expect(scenarioState(nrr13, { ...base, env: full }).state).toBe("configured_disabled");
    expect(scenarioState(nrr13, { ...base, env: { ...full, NRR_M365_REPLIES_ENABLED: "true" } }).state).toBe("awaiting_provider_verification");
    expect(scenarioState(nrr13, { ...base, env: full, paused: (k) => k === "email_replies" }).state).toBe("paused");
    expect(scenarioState(nrr12, { ...base, env: full }).state).toBe("simulation_only");
    const env06 = { NRR_INBOUND_DB_SECRET: "a", NRR_INBOUND_SIGNING_SECRET: "b", NRR_INBOUND_REPLIES_ENABLED: "true" };
    expect(scenarioState(nrr06, { ...base, env: env06 }).state).toBe("ready_for_testing");
    expect(scenarioState(nrr06, { ...base, env: env06, checks: () => ({ lastOk: "2026-12-22T09:00:00Z", lastFail: null }) }).state).toBe("live_healthy");
    expect(scenarioState(nrr06, { ...base, env: env06, checks: () => ({ lastOk: "2026-12-20T09:00:00Z", lastFail: null }) }).state).toBe("ready_for_testing");
    expect(scenarioState(nrr06, { ...base, env: env06, checks: () => ({ lastOk: "2026-12-22T09:00:00Z", lastFail: "2026-12-22T10:00:00Z" }) }).state).toBe("failed");
  });
});
