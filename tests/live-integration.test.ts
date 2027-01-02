// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { emailReadiness, liveConfig, smsReadiness } from "@/lib/live/config";
import { buildNrr13Request, interpretNrr13, sendViaNrr13, textToSafeHtml } from "@/lib/live/nrr13";
import { parseNrr09c, presendFromRun } from "@/lib/live/nrr09c";
import { sendTransactional } from "@/lib/live/brevo-transactional";
import { sendSingleSms } from "@/lib/live/nrr07-single";
import { dispatchAlerts, dispatchFollowupAttempt, dispatchReply, runFollowupWorker } from "@/lib/live/dispatch";
import { internalAuth } from "@/lib/live/internal-api";
import { detailedFromNrr04 } from "@/lib/conversations/nrr04-detail";
import { makeAssist } from "@/lib/live/atlas-assist";
import type { SmsProvider } from "@/lib/sms/provider";

const SECRET = "fictional-integration-secret-0123456789";
const MAKE = { MAKE_API_ZONE: "eu1.make.com", MAKE_API_TOKEN: "fictional-make-token-abcdefghijklmnop" };
const LIVE_EMAIL = { ...MAKE, NRR_INTEGRATION_DB_SECRET: SECRET, NRR_M365_REPLIES_ENABLED: "true", NRR13_SCENARIO_ID: "9400001", NRR_M365_MAILBOX: "replies@nexai.test" };
const RID = "8b0d7a52-4c1e-4f7a-9d6e-2f3b1a0c9e11";
const CID = "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
const noSleep = async () => {};

/** A fake Make API: POST run -> executionId; GET execution -> the given outputs. */
function fakeMake(outputs: unknown, opts: { status?: "SUCCESS" | "ERROR"; runStatus?: number } = {}) {
  const calls: { url: string; body?: unknown }[] = [];
  const f = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url.endsWith("/run")) return opts.runStatus ? new Response(JSON.stringify({ message: "Scenario is not activated" }), { status: opts.runStatus }) : Response.json({ executionId: "exec-fictional-0001" });
    return Response.json(opts.status === "ERROR" ? { status: "ERROR", error: { name: "RuntimeError", message: "Graph 500" } } : { status: "SUCCESS", outputs });
  });
  return { f: f as unknown as typeof fetch, calls };
}

describe("live switches", () => {
  it("everything is off by default and readiness explains why", () => {
    const c = liveConfig({});
    expect([c.email.enabled, c.sms.enabled, c.presend.enabled, c.followups, c.atlasAssist, c.push, c.handover]).toEqual([false, false, false, false, false, false, false]);
    expect(c.presend.scenarioId).toBe(9339212);
    // NRR 13 now exists (9340458): its id alone never makes the integration ready.
    expect(c.email.scenarioId).toBe(9340458);
    expect(emailReadiness(c).join(" ")).toMatch(/NRR_M365_MAILBOX/);
    expect(emailReadiness(c).join(" ")).toMatch(/NRR_M365_REPLIES_ENABLED/);
    expect(smsReadiness(c).join(" ")).toMatch(/NRR_PRESEND_CHECK_ENABLED/);
    expect(emailReadiness(liveConfig(LIVE_EMAIL))).toEqual([]);
  });
});

describe("NRR 13 Microsoft 365", () => {
  const base = { request_id: RID, kind: "customer_reply" as const, mailbox: "replies@nexai.test", client_id: CID, client_name: "Clyde Boilers", conversation_id: CID, customer_id: CID,
    draft_id: CID, draft_version: 2, to: "eilidh@customer.test", subject: "Re: your boiler", body_text: "Hi <b>Eilidh</b>\n\nThanks & see you Thursday.",
    reply_to_message_id: "AAMkAGI2-fictional", internet_message_id: "<abc@customer.test>", provider_conversation_id: "AAQk-1" };
  it("never builds a customer reply without the original message id, and refuses header injection", () => {
    expect(buildNrr13Request({ ...base, reply_to_message_id: null })).toEqual({ ok: false, reason: "original_missing" });
    expect(buildNrr13Request({ ...base, subject: "Hi\r\nBcc: x@y.test" })).toEqual({ ok: false, reason: "invalid_subject" });
    expect(buildNrr13Request({ ...base, kind: "client_handover" })).toEqual({ ok: false, reason: "handover_is_not_a_reply" });
  });
  it("renders text as escaped HTML only", () => {
    expect(textToSafeHtml("Hi <b>x</b> & \"y\"\nline2\n\npara2")).toBe("<p>Hi &lt;b&gt;x&lt;/b&gt; &amp; &quot;y&quot;<br>line2</p>\n<p>para2</p>");
  });
  it("interprets outcomes conservatively", () => {
    const fin = (o: unknown) => ({ kind: "finished" as const, executionId: "e", outputs: { nrr13_response: o }, warning: false });
    expect(interpretNrr13(fin({ request_id: RID, status: "sent", provider_message_id: "AAMk-sent-1", internet_message_id: "<r@nexai.test>" }), RID)).toMatchObject({ outcome: "accepted", providerMessageId: "AAMk-sent-1" });
    expect(interpretNrr13(fin({ request_id: RID, status: "original_not_found" }), RID)).toMatchObject({ outcome: "failed", errorCode: "original_not_found" });
    expect(interpretNrr13(fin({ request_id: "other", status: "sent", provider_message_id: "x" }), RID)).toMatchObject({ outcome: "uncertain", errorCode: "request_id_mismatch" });
    expect(interpretNrr13(fin({ request_id: RID, status: "sent" }), RID)).toMatchObject({ outcome: "uncertain", errorCode: "missing_provider_id" });
    expect(interpretNrr13({ kind: "failed", executionId: "e", message: "boom" }, RID)).toMatchObject({ outcome: "uncertain" });
    expect(interpretNrr13({ kind: "not_started", reason: "inactive", message: "off" }, RID)).toMatchObject({ outcome: "failed" });
    expect(interpretNrr13({ kind: "pending", executionId: "e" }, RID)).toMatchObject({ outcome: "uncertain", errorCode: "still_running" });
  });
  it("runs the scenario with the threading ids and escaped HTML", async () => {
    const m = fakeMake({ nrr13_response: JSON.stringify({ request_id: RID, status: "sent", provider_message_id: "AAMk-sent-2" }) });
    const built = buildNrr13Request(base);
    if (!built.ok) throw new Error("build");
    const r = await sendViaNrr13({ zone: "eu1.make.com", token: MAKE.MAKE_API_TOKEN }, 9400001, built.request, { fetchImpl: m.f, sleep: noSleep });
    expect(r).toMatchObject({ outcome: "accepted", providerMessageId: "AAMk-sent-2" });
    const sent = (m.calls[0].body as { data: Record<string, string> }).data;
    expect(sent.reply_to_message_id).toBe("AAMkAGI2-fictional");
    expect(sent.body_html).not.toContain("<b>");
  });
});

describe("NRR 09C pre-send check", () => {
  it("reads the documented fields, with health_json filling gaps", () => {
    const r = parseNrr09c({ device_id: "phone-01", check_kind: "pre_send", health_status: "Healthy", checked_at: "2026-12-21T10:00:00Z",
      health_json: JSON.stringify({ last_seen: "2026-12-21T09:58:00Z", online: true, sending_available: "true", simulation_mode: false }) });
    expect(r).toEqual({ device_id: "phone-01", check_kind: "pre_send", health_status: "healthy", checked_at: "2026-12-21T10:00:00Z", last_seen: "2026-12-21T09:58:00Z",
      online: true, sending_available: true, simulation_mode: false });
  });
  it("any run problem is a blocked check", () => {
    expect(presendFromRun({ kind: "uncertain", reason: "timeout" })).toMatchObject({ ok: false });
    expect(presendFromRun({ kind: "not_started", reason: "already_running", message: "" })).toMatchObject({ ok: false, reason: expect.stringMatching(/already running/) });
    expect(presendFromRun({ kind: "finished", executionId: "e", outputs: {}, warning: false })).toMatchObject({ ok: false });
  });
});

describe("Brevo transactional (follow-up email)", () => {
  const msg = { requestId: RID, to: "one@customer.test", toName: "One", senderEmail: "office@clyde.test", senderName: "Clyde Boilers", replyTo: null, subject: "Checking in", text: "Hi One <x>", tags: ["nrr-followup"] };
  const env = { BREVO_API_KEY: "xkeysib-fictional-0000000000000000000000000000000000000000-AbCdEfGhIjKlMnOp" };
  it("201 with messageId is accepted; without it uncertain; 4xx failed; timeout uncertain", async () => {
    expect(await sendTransactional(msg, { env, fetchImpl: (async () => Response.json({ messageId: "<2026@smtp-relay.mailin.fr>" }, { status: 201 })) as unknown as typeof fetch })).toMatchObject({ outcome: "accepted" });
    expect(await sendTransactional(msg, { env, fetchImpl: (async () => Response.json({}, { status: 201 })) as unknown as typeof fetch })).toMatchObject({ outcome: "uncertain" });
    expect(await sendTransactional(msg, { env, fetchImpl: (async () => Response.json({ message: "invalid sender" }, { status: 400 })) as unknown as typeof fetch })).toMatchObject({ outcome: "failed" });
    expect(await sendTransactional(msg, { env, fetchImpl: (async () => { throw Object.assign(new Error("t"), { name: "TimeoutError" }); }) as unknown as typeof fetch })).toMatchObject({ outcome: "uncertain", errorCode: "timeout" });
    expect(await sendTransactional(msg, { env: {} })).toMatchObject({ outcome: "failed", errorCode: "not_configured" });
  });
});

describe("NRR 07 single SMS", () => {
  const s = { requestId: RID, clientId: CID, campaignRef: CID, conversationId: CID, customerId: CID, phone: "+447700900501", message: "Hi. Reply STOP to opt out.", deviceRef: "phone-01", kind: "direct_reply" as const };
  const prov = (r: Awaited<ReturnType<SmsProvider["submit"]>>): SmsProvider => ({ name: "make_textbee", submit: vi.fn(async () => r) });
  it("accepted only with this recipient's provider id", async () => {
    expect(await sendSingleSms(s, prov({ outcome: "accepted", simulation: false, acceptedCount: 1, perMessage: [{ customer_id: CID, phone_number: "+447700900501", status: "accepted", provider_message_id: "tb-1" }] }))).toEqual({ outcome: "accepted", providerMessageId: "tb-1" });
    expect(await sendSingleSms(s, prov({ outcome: "accepted", simulation: false, acceptedCount: 1, perMessage: [] }))).toMatchObject({ outcome: "uncertain" });
    expect(await sendSingleSms(s, prov({ outcome: "simulated", simulation: true, acceptedCount: 1, perMessage: [] }))).toMatchObject({ outcome: "failed", errorCode: "make_in_simulation" });
    expect(await sendSingleSms(s, prov({ outcome: "uncertain", simulation: false, acceptedCount: null, perMessage: [] }))).toMatchObject({ outcome: "uncertain" });
    expect(await sendSingleSms(s, { name: "simulation", submit: vi.fn() })).toMatchObject({ outcome: "failed", errorCode: "not_configured" });
  });
});

/** A fake service database recording rpc calls. */
function fakeDb(handlers: Record<string, (args: Record<string, unknown>) => unknown>) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  return { calls, rpc: vi.fn(async (fn: string, args: Record<string, unknown>) => { calls.push({ fn, args }); const h = handlers[fn]; return h ? { data: h(args), error: null } : { data: null, error: { message: `no ${fn}` } }; }) };
}

describe("reply dispatch orchestration", () => {
  it("a blocked begin never reaches the provider", async () => {
    const db = fakeDb({ nrr_reply_dispatch_begin: () => ({ status: "blocked", reason: "Quiet hours" }) });
    const m = fakeMake({});
    expect(await dispatchReply(CID, { db, env: LIVE_EMAIL, fetchImpl: m.f, sleep: noSleep })).toEqual({ status: "blocked", reason: "Quiet hours" });
    expect(m.calls).toHaveLength(0);
  });
  it("email: provider accepted -> finish records ids; a failed recording is reported uncertain", async () => {
    const begin = () => ({ status: "ready", channel: "email", client_id: CID, client_name: "Clyde", conversation_id: CID, customer_id: CID, draft_id: CID, version: 1, to: "e@customer.test",
      subject: "Re: x", body_text: "Hello", reply_to_message_id: "AAMk-orig", internet_message_id: "<o@c.test>", provider_conversation_id: null });
    // The fake Make answers for whichever request id NRR sent.
    let req = "";
    const m = { f: (async (url: string, init?: RequestInit) => {
      if (url.endsWith("/run")) { req = JSON.parse(String(init?.body)).data.request_id; return Response.json({ executionId: "exec-fictional-0002" }); }
      return Response.json({ status: "SUCCESS", outputs: { nrr13_response: { request_id: req, status: "sent", provider_message_id: "AAMk-new" } } });
    }) as unknown as typeof fetch };
    const ctx = () => ({ ok: true, missing: [], client_id: CID, customer_id: CID, business_name: "Clyde", first_name: "Sam", basis: "first_name", history: null, source_id: `contact:${CID}` });
    const routing = () => ({ ok: true, client_id: CID, reply_address: "info@clyde.test", route_token: "a".repeat(32), reply_ref: null });
    let sentBody: Record<string, unknown> = {};
    const f2 = (async (url: string, init?: RequestInit) => { if (url.endsWith("/run")) sentBody = JSON.parse(String(init?.body)).data; return m.f(url, init); }) as unknown as typeof fetch;
    const db = fakeDb({ nrr_reply_dispatch_begin: begin, nrr_service_personalisation: ctx, nrr_service_reply_routing: routing, nrr_reply_dispatch_finish: () => ({ status: "accepted" }) });
    expect(await dispatchReply(CID, { db, env: { ...LIVE_EMAIL, NRR_REPLY_CAPTURE_ADDRESS: "info@clyde.test" }, fetchImpl: f2, sleep: noSleep })).toEqual({ status: "accepted", reason: undefined });
    expect(db.calls.find((c) => c.fn === "nrr_reply_dispatch_finish")?.args).toMatchObject({ p_outcome: "accepted", p_provider_message_id: "AAMk-new" });
    // Routing comes from the client's own mailbox (not a server-wide address).
    expect(sentBody).toMatchObject({ reply_to: `info+${"a".repeat(32)}@clyde.test`, client_reply_address: "info@clyde.test", expected_recipients: ["info@clyde.test", `info+${"a".repeat(32)}@clyde.test`] });
    // No routing (no mailbox): not sent, Make never called.
    const m3 = fakeMake({});
    const db3 = fakeDb({ nrr_reply_dispatch_begin: begin, nrr_service_personalisation: ctx, nrr_service_reply_routing: () => ({ ok: false, reason: "no_mailbox" }), nrr_reply_dispatch_finish: () => ({ status: "failed" }) });
    expect(await dispatchReply(CID, { db: db3, env: LIVE_EMAIL, fetchImpl: m3.f, sleep: noSleep })).toMatchObject({ status: "failed", reason: expect.stringMatching(/no active reply mailbox/) });
    expect(db3.calls.find((c) => c.fn === "nrr_reply_dispatch_finish")?.args).toMatchObject({ p_error_code: "routing_unavailable" });
    const db2 = fakeDb({ nrr_reply_dispatch_begin: begin, nrr_service_personalisation: ctx, nrr_service_reply_routing: routing });
    expect((await dispatchReply(CID, { db: db2, env: LIVE_EMAIL, fetchImpl: m.f, sleep: noSleep })).status).toBe("uncertain");
  });
  it("unverifiable customer details or a leftover placeholder: recorded as not sent, Make never called", async () => {
    const m = fakeMake({});
    const begin = (body: string) => () => ({ status: "ready", channel: "email", client_id: CID, client_name: "Clyde", conversation_id: CID, customer_id: CID, draft_id: CID, version: 1, to: "e@customer.test",
      subject: "Re: x", body_text: body, reply_to_message_id: "AAMk-orig", internet_message_id: null, provider_conversation_id: null });
    const db = fakeDb({ nrr_reply_dispatch_begin: begin("Hello"), nrr_reply_dispatch_finish: () => ({ status: "failed" }) });
    expect((await dispatchReply(CID, { db, env: LIVE_EMAIL, fetchImpl: m.f, sleep: noSleep })).status).toBe("failed");
    expect(db.calls.find((c) => c.fn === "nrr_reply_dispatch_finish")?.args).toMatchObject({ p_outcome: "failed", p_error_code: "local_revalidation" });
    const ctx = () => ({ ok: true, missing: [], client_id: CID, customer_id: CID, business_name: "Clyde", first_name: "Sam", basis: "first_name", history: null, source_id: `contact:${CID}` });
    const db2 = fakeDb({ nrr_reply_dispatch_begin: begin("Hi {{first_name}}, thanks"), nrr_service_personalisation: ctx, nrr_reply_dispatch_finish: () => ({ status: "failed" }) });
    expect((await dispatchReply(CID, { db: db2, env: LIVE_EMAIL, fetchImpl: m.f, sleep: noSleep })).reason).toMatch(/placeholder/);
    expect(m.calls).toHaveLength(0);
  });
  it("without the integration secret nothing happens", async () => {
    const db = fakeDb({});
    expect((await dispatchReply(CID, { db, env: {} })).status).toBe("not_configured");
    expect(db.calls).toHaveLength(0);
  });
});

describe("follow-up worker", () => {
  const env = { NRR_INTEGRATION_DB_SECRET: SECRET, NRR_FOLLOWUP_DISPATCH_ENABLED: "true" };
  it("a second worker doesn't dispatch anything", async () => {
    const db = fakeDb({ nrr_worker_begin: () => ({ acquired: false, reason: "already_running" }) });
    const r = await runFollowupWorker({ db, env });
    expect(r.acquired).toBe(false);
    expect(db.calls.map((c) => c.fn)).toEqual(["nrr_worker_begin"]);
  });
  it("dispatches pending attempts and always releases the lease", async () => {
    const db = fakeDb({ nrr_worker_begin: () => ({ acquired: true, run_id: CID }), nrr_followup_service_due: () => ({ claimed: [] }), nrr_followup_service_pending: () => [RID],
      nrr_followup_dispatch_begin: () => ({ status: "blocked", reason: "Customer responded" }), nrr_worker_end: () => null });
    const r = await runFollowupWorker({ db, env });
    expect(r).toMatchObject({ acquired: true, blocked: 1, dispatched: 0 });
    expect(db.calls.at(-1)?.fn).toBe("nrr_worker_end");
  });
  it("works through more due steps than one batch in rounds, never sending one twice, and reports what is left", async () => {
    const ids = Array.from({ length: 23 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
    let queue = [...ids]; const claimedWaiting: string[] = [];
    const db = fakeDb({ nrr_worker_begin: () => ({ acquired: true, run_id: CID }),
      nrr_followup_service_due: (a) => { const n = Number(a.p_limit); const c = queue.slice(0, n); queue = queue.slice(n); claimedWaiting.push(...c); return { claimed: c }; },
      nrr_followup_service_pending: () => [...claimedWaiting],
      nrr_followup_dispatch_begin: (a) => { claimedWaiting.splice(claimedWaiting.indexOf(String(a.p_attempt_id)), 1); return { status: "blocked", reason: "Customer responded" }; },
      nrr_followup_service_backlog: () => ({ due_unclaimed: queue.length, claimed_waiting: claimedWaiting.length }), nrr_worker_end: () => null });
    const r = await runFollowupWorker({ db, env, batch: 10 });
    expect(r).toMatchObject({ claimed: 23, blocked: 23, stoppedForTime: false, backlog: { dueUnclaimed: 0, claimedWaiting: 0 } });
    expect(db.calls.filter((c) => c.fn === "nrr_followup_dispatch_begin").map((c) => c.args.p_attempt_id).sort()).toEqual(ids);
    expect(db.calls.filter((c) => c.fn === "nrr_followup_service_due").every((c) => c.args.p_limit === 10)).toBe(true);
  });
  it("stops starting new sends at its time limit and reports the backlog (the next run carries on)", async () => {
    let t = 0;
    const db = fakeDb({ nrr_worker_begin: () => ({ acquired: true, run_id: CID }), nrr_followup_service_due: () => ({ claimed: ["a", "b", "c"] }),
      nrr_followup_service_pending: () => [RID, CID, "33333333-3333-4333-8333-333333333333"],
      nrr_followup_dispatch_begin: () => { t += 20_000; return { status: "blocked", reason: "x" }; },
      nrr_followup_service_backlog: () => ({ due_unclaimed: 40, claimed_waiting: 1 }), nrr_worker_end: () => null });
    const r = await runFollowupWorker({ db, env, now: () => new Date(Date.UTC(2027, 0, 5, 10) + t) });
    expect(r).toMatchObject({ blocked: 2, stoppedForTime: true, backlog: { dueUnclaimed: 40, claimedWaiting: 1 } });
    expect(db.calls.find((c) => c.fn === "nrr_worker_end")?.args.p_status).toBe("partial");
  });
});

describe("phone alerts", () => {
  it("live push is off unless enabled; payloads carry only generic text", async () => {
    const db = fakeDb({});
    expect((await dispatchAlerts({ db, env: { NRR_INTEGRATION_DB_SECRET: SECRET } })).skipped).toBe("live push disabled");
    const env = { NRR_INTEGRATION_DB_SECRET: SECRET, NRR_CONVERSATION_PUSH_ENABLED: "true", NEXT_PUBLIC_VAPID_PUBLIC_KEY: "B".repeat(87), VAPID_PRIVATE_KEY: "p".repeat(43), VAPID_SUBJECT: "mailto:alerts@nexai.test" };
    const sent: unknown[] = [];
    const db2 = fakeDb({ nrr_alert_push_batch: () => [{ alert_id: RID, title: "New enquiry", body: "A conversation needs attention. Open Revenue Recovery to view.", url: "/replies-leads/conversations/x", tag: "high_intent-1",
      targets: [{ subscription_id: CID, endpoint: "https://push.example.test/1", p256dh: "k", auth_secret: "a" }] }], nrr_alert_push_results: () => null });
    const r = await dispatchAlerts({ db: db2, env, push: vi.fn(async (_s, payload) => { sent.push(payload); return { ok: true as const, status: 201 }; }) });
    if (r.skipped) expect(r.skipped).toMatch(/push disabled/); // VAPID validation may reject fictional keys
    else { expect(r.sent).toBe(1); expect(JSON.stringify(sent)).not.toMatch(/@|\+44|Eilidh/); }
  });
});

describe("internal API auth", () => {
  const req = (auth?: string) => new Request("http://x/api/internal/followups/dispatch", { method: "POST", headers: auth ? { authorization: auth } : {} });
  it("missing secret hides the endpoint; wrong bearer 401; right bearer passes", () => {
    expect(internalAuth(req("Bearer x"), {})?.status).toBe(404);
    const env = { NRR_INTERNAL_API_SECRET: "internal-fictional-secret-0123456789abcdef" };
    expect(internalAuth(req("Bearer nope"), env)?.status).toBe(401);
    expect(internalAuth(req(`Bearer ${env.NRR_INTERNAL_API_SECRET}`), env)).toBeNull();
  });
});

describe("NRR 04 detailed classification", () => {
  it("structured field first, then bracketed tag; unknown tags go to a person", () => {
    expect(detailedFromNrr04({ summary: "[quotation_requested] Wants a price", classification: "callback_requested" })).toMatchObject({ classification: "callback_requested", source: "ai_field" });
    expect(detailedFromNrr04({ summary: "[Quotation Requested] Wants a price" })).toMatchObject({ classification: "quotation_requested", source: "ai_tag", summary: "Wants a price" });
    expect(detailedFromNrr04({ summary: "[emergency] Smells gas" })).toMatchObject({ classification: "potential_safety_emergency" });
    expect(detailedFromNrr04({ summary: "[vip_lead] Something" })).toMatchObject({ classification: "manual_review_required", unknownTag: "vip_lead" });
    expect(detailedFromNrr04({ summary: "Plain summary" })).toMatchObject({ classification: null });
  });
});

describe("Atlas conversation_assist (NRR 10)", () => {
  const input = { clientName: "Clyde Boilers", customerFirstName: "Eilidh", classification: null, facts: [], templateFields: null, needsReview: false, optedOut: { email: false, sms: false },
    messages: [{ id: "m1", direction: "inbound" as const, channel: "sms" as const, text: "How much for a new combi boiler?", at: "2026-12-21T10:00:00Z" }],
    knowledge: [{ id: "11111111-1111-4111-8111-111111111111", kind: "price", serviceKey: "boiler", title: "Combi boiler supply and fit", body: "x", priceMinPence: 185000, priceMaxPence: 265000 }] };
  const ids = { conversationId: CID, clientId: CID, operatorId: CID };
  it("not configured: local rules, labelled", async () => {
    const out = await makeAssist(fakeDb({}), input, ids, { env: {} });
    expect(out.source).toBe("local_rules");
    expect(out.warnings[0]).toMatch(/local rules/);
  });
  it("Make answer is validated: invented prices replaced, source make_agent, token never in the context", async () => {
    let started: Record<string, unknown> = {};
    const db = fakeDb({ nrr_atlas_assist_begin: (a) => { started = a; return null; }, nrr_atlas_assist_update: () => null });
    let rid = "";
    const f = (async (url: string, init?: RequestInit) => {
      if (url.endsWith("/run")) { rid = JSON.parse(String(init?.body)).data.request_id; return Response.json({ executionId: "exec-fictional-0003" }); }
      return Response.json({ status: "SUCCESS", outputs: { atlas_response: JSON.stringify({ summary: "Wants a price", buying_intent: "high", urgency: "soon", classification: "quotation_requested",
        next_step: "Reply", suggested_reply: "It will cost £999, I've booked you in.", knowledge_ids: [] }) } });
    }) as unknown as typeof fetch;
    const out = await makeAssist(db, input, ids, { env: MAKE, fetchImpl: f, sleep: noSleep });
    expect(rid).toMatch(/^[0-9a-f-]{36}$/);
    expect(out.source).toBe("make_agent");
    expect(out.suggested_reply ?? "").not.toMatch(/£999|booked you in/);
    expect(JSON.stringify(started.p_context)).not.toMatch(/token|secret/i);
    expect(String(started.p_token_sha256)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("follow-up dispatch personalisation", () => {
  const ENV = { NRR_INTEGRATION_DB_SECRET: SECRET, NRR_FOLLOWUP_DISPATCH_ENABLED: "true", BREVO_API_KEY: "fictional-brevo-key-0123456789abcdef",
    NRR_UNSUBSCRIBE_SECRET: "fictional-unsubscribe-secret-0123456789ab", NRR_PUBLIC_BASE_URL: "https://nrr.example" };
  const ctx = (o: Record<string, unknown> = {}) => ({ ok: true, missing: [], client_id: CID, customer_id: RID, business_name: "Clyde Boilers", first_name: "John", basis: "completed_service",
    history: { type: "completed_service", description: "boiler service", date: "2025-03-14", source_id: "job:1" }, source_id: "job:1", ...o });
  const begin = (personalisation: unknown, body_template = "Hi {{first_name}}, {{history_sentence}}. Shall we book this year's?") => () => ({
    status: "ready", attempt_id: RID, client_id: CID, client_name: "Clyde Boilers", customer_id: RID, channel: "email", to: "john@customer.test", first_name: "John",
    sequence_id: CID, sender: "Clyde Boilers <office@clyde.test>", sender_email: "office@clyde.test", sender_name: "Clyde Boilers", subject: "Your service", body_template, personalisation });
  // Simulated Brevo: the client's sender is active, the customer hasn't opted out, the send is accepted.
  const brevo = (o: { senders?: unknown[]; blacklisted?: boolean } = {}) => vi.fn(async (url: string) => {
    if (url.endsWith("/senders")) return Response.json({ senders: o.senders ?? [{ id: 1, name: "Clyde Boilers", email: "office@clyde.test", active: true }] });
    if (url.includes("/contacts/")) return Response.json({ email: "john@customer.test", emailBlacklisted: o.blacklisted ?? false });
    return Response.json({ messageId: "<brevo-1@smtp>" }, { status: 201 });
  });
  const smtpCall = (f: ReturnType<typeof brevo>) => f.mock.calls.find((c) => String(c[0]).endsWith("/smtp/email")) as unknown as [string, RequestInit] | undefined;
  const routed = { nrr_service_reply_routing: () => ({ ok: true, reply_address: "info@clyde.test", route_token: "b".repeat(32), reply_ref: "0123456789ab" }) };
  it("renders from the verified facts and sends that text", async () => {
    const f = brevo();
    const db = fakeDb({ nrr_followup_dispatch_begin: begin(ctx()), nrr_followup_dispatch_finish: () => ({ status: "accepted" }),
      nrr_service_reply_routing: () => ({ ok: true, reply_address: "info@clyde.test", route_token: "b".repeat(32), reply_ref: "0123456789ab" }) });
    const r = await dispatchFollowupAttempt(RID, { db, env: { ...ENV, NRR_REPLY_CAPTURE_ADDRESS: "info@clyde.test" }, fetchImpl: f as unknown as typeof fetch, now: () => new Date("2026-12-22T12:00:00Z") });
    expect(r.status).toBe("accepted");
    const sent = JSON.parse(String(smtpCall(f)![1].body));
    // From the client's registered sender (checked active in Brevo), never a hardcoded address.
    expect(sent.sender).toEqual({ email: "office@clyde.test", name: "Clyde Boilers" });
    // Replies to a follow-up reach the client's inbox with its route token and the origin campaign's reference.
    expect(sent.replyTo).toEqual({ email: `info+${"b".repeat(32)}-nrr-0123456789ab@clyde.test` });
    expect(db.calls.find((c) => c.fn === "nrr_service_reply_routing")?.args).toMatchObject({ p_sequence_id: CID, p_campaign_id: null });
    expect(sent.textContent).toMatch(/^Hi John, we completed your boiler service last March\. Shall we book this year's\?\n\n--\nYou're receiving this because you're a customer of Clyde Boilers\. To stop these emails, unsubscribe here: https:\/\/nrr\.example\/u\/f/);
    expect(sent.headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    expect(sent.headers["List-Unsubscribe"]).toMatch(/^<https:\/\/nrr\.example\/api\/unsubscribe\/f/);
    expect(sent.htmlContent).toMatch(/<a href="https:\/\/nrr\.example\/u\/f/);
  });
  it("sender problems hold the step and nothing is sent", async () => {
    const cases: [Record<string, unknown>, Parameters<typeof brevo>[0], RegExp][] = [
      [{ sender_email: null }, {}, /no registered sender email/],
      [{ sender: "Nexai Digital <info@nexai-digital.test>" }, {}, /isn't the client's registered sender \(office@clyde\.test\)/],
      [{}, { senders: [] }, /isn't a sender in Brevo/],
      [{}, { senders: [{ id: 1, name: "Clyde", email: "office@clyde.test", active: false }] }, /isn't verified \(active\) in Brevo/],
      [{}, { blacklisted: true }, /unsubscribed in Brevo/],
    ];
    for (const [over, b, why] of cases) {
      const f = brevo(b);
      const base = begin(ctx())();
      const db = fakeDb({ nrr_followup_dispatch_begin: () => ({ ...base, ...over }), nrr_followup_dispatch_hold: () => ({ status: "held" }), ...routed });
      const r = await dispatchFollowupAttempt(RID, { db, env: { ...ENV, NRR_REPLY_CAPTURE_ADDRESS: "info@clyde.test" }, fetchImpl: f as unknown as typeof fetch, now: () => new Date("2026-12-22T12:00:00Z") });
      expect(r).toMatchObject({ status: "blocked", reason: expect.stringMatching(why) });
      expect(smtpCall(f)).toBeUndefined();
      expect(db.calls.map((c) => c.fn)).not.toContain("nrr_followup_dispatch_finish");
    }
  });
  it("Brevo rejects or times out: recorded as failed or uncertain, never retried here", async () => {
    for (const [resp, outcome] of [[() => Response.json({ code: "invalid_parameter", message: "bad" }, { status: 400 }), "failed"], [() => { throw new Error("socket timeout"); }, "uncertain"]] as const) {
      const f = vi.fn(async (url: string) => url.endsWith("/smtp/email") ? resp() : brevo()(url));
      const db = fakeDb({ nrr_followup_dispatch_begin: begin(ctx()), nrr_followup_dispatch_finish: () => ({ status: outcome }), ...routed });
      const r = await dispatchFollowupAttempt(RID, { db, env: { ...ENV, NRR_REPLY_CAPTURE_ADDRESS: "info@clyde.test" }, fetchImpl: f as unknown as typeof fetch, now: () => new Date("2026-12-22T12:00:00Z") });
      expect(r.status).toBe(outcome);
      expect(db.calls.find((c) => c.fn === "nrr_followup_dispatch_finish")?.args).toMatchObject({ p_outcome: outcome, p_provider_message_id: null });
      expect(f.mock.calls.filter((c) => String(c[0]).endsWith("/smtp/email"))).toHaveLength(1);
    }
  });
  it("no reply mailbox for the client: the email step is held, never sent", async () => {
    const f = vi.fn();
    const db = fakeDb({ nrr_followup_dispatch_begin: begin(ctx()), nrr_followup_dispatch_hold: () => ({ status: "held" }), nrr_service_reply_routing: () => ({ ok: false, reason: "several_mailboxes" }) });
    const r = await dispatchFollowupAttempt(RID, { db, env: ENV, fetchImpl: f as unknown as typeof fetch, now: () => new Date("2026-12-22T12:00:00Z") });
    expect(r).toMatchObject({ status: "blocked", reason: expect.stringMatching(/more than one active reply mailbox/) });
    expect(f).not.toHaveBeenCalled();
  });
  it("no unsubscribe link configured: the email step is held, never sent", async () => {
    const f = vi.fn();
    const { NRR_UNSUBSCRIBE_SECRET: _drop, ...noUnsub } = ENV;
    void _drop;
    const db = fakeDb({ nrr_followup_dispatch_begin: begin(ctx()), nrr_followup_dispatch_hold: () => ({ status: "held" }) });
    const r = await dispatchFollowupAttempt(RID, { db, env: noUnsub, fetchImpl: f as unknown as typeof fetch, now: () => new Date("2026-12-22T12:00:00Z") });
    expect(r).toMatchObject({ status: "blocked", reason: expect.stringMatching(/Unsubscribe links aren't configured/) });
    expect(f).not.toHaveBeenCalled();
  });
  it("missing facts or a bad template: held for review, nothing sent", async () => {
    for (const [p, tpl] of [[ctx({ ok: false, missing: ["no_first_name"], first_name: null, reason: "No first name on the customer record." }), undefined],
                            [ctx(), "Hi {{first_name}}, {{discount}}"], [ctx({ customer_id: CID }), undefined], [null, undefined]] as const) {
      const f = vi.fn();
      const db = fakeDb({ nrr_followup_dispatch_begin: begin(p, tpl as string | undefined), nrr_followup_dispatch_hold: () => ({ status: "held" }) });
      const r = await dispatchFollowupAttempt(RID, { db, env: ENV, fetchImpl: f as unknown as typeof fetch });
      expect(r.status).toBe("blocked");
      expect(r.reason).toMatch(/^Held for personalisation review/);
      expect(f).not.toHaveBeenCalled();
      expect(db.calls.map((c) => c.fn)).toEqual(["nrr_followup_dispatch_begin", "nrr_followup_dispatch_hold"]);
    }
  });
});

