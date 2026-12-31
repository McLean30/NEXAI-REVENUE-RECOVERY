// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  campaignRefFrom, normaliseMessageId, handleInboundClassification, handleInboundPending, handleInboundReply, messageKey, recipientAddresses, routeTokenFrom, signInbound,
} from "@/lib/inbound/handler";
import { forwardingAddressFor, replyReference } from "@/lib/replies/mailboxes";

/*
 * Automatic reply tracking (NRR 06 capture, NRR 04 classification and retry).
 * Mocked database, fictional messages only: no mailbox, no network, no live data.
 */

const SIGNING = "s".repeat(40);
const DB_SECRET = "d".repeat(40);
const CAPTURE = "replies@capture.nexai.test";
const ENV = { NRR_INBOUND_REPLIES_ENABLED: "true", NRR_INBOUND_SIGNING_SECRET: SIGNING, NRR_INBOUND_DB_SECRET: DB_SECRET, NRR_REPLY_CAPTURE_ADDRESS: CAPTURE };
const NOW = Date.parse("2026-12-06T12:00:00Z");
const TS = String(Math.floor(NOW / 1000));
const TOKEN = "0123456789abcdef0123456789abcdef";
const REF = "a1b2c3d4e5f6";
const MSG_ID = "11111111-2222-4333-8444-555555555555";
const KEY = messageKey("make-gmail", "<reply-1@mail.example.test>");
const ANALYSIS_INPUT = { business_name: "Example Plumbing", campaign_name: "Winter service", target_segment: "Boiler customers", reply_text: "Yes please, can you quote?" };

function signed(path: string, body: unknown, opts: { ts?: string; sig?: string } = {}) {
  const raw = JSON.stringify(body);
  const ts = opts.ts ?? TS;
  return new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-nrr-timestamp": ts, "x-nrr-signature": opts.sig ?? signInbound(SIGNING, ts, raw) },
    body: raw,
  });
}
function mockDb(...results: { data?: unknown; error?: { code?: string; details?: string; message?: string } | null }[]) {
  const queue = [...results];
  const rpc = vi.fn(async () => { const r = queue.length > 1 ? queue.shift()! : queue[0]; return { data: r.data ?? null, error: r.error ?? null }; });
  return { db: { rpc }, rpc };
}
const deps = (db: unknown, env: Record<string, string> = ENV) => ({ env, db: db as never, now: () => NOW });

const capture = (over: Record<string, unknown> = {}) => ({
  provider: "make-gmail", message_id: "<reply-1@mail.example.test>", received_at: "2026-12-06T11:58:00Z",
  from: "Customer <alex@customer.test>", subject: "Re: Winter service",
  recipients: ["Example Plumbing <replies@exampleplumbing.test>", `${CAPTURE.replace("@", `+${TOKEN}@`)}`],
  text: `Yes please, can you quote?\n\nOn Mon, 1 Dec 2026 Example Plumbing wrote:\n> Book your winter service.\n> Ref: NRR-${REF}`,
  ...over,
});

afterEach(() => vi.restoreAllMocks());

describe("routing helpers", () => {
  it("finds the route token in the forwarded copy's recipients, only for the configured capture address", () => {
    expect(routeTokenFrom(capture(), ENV)).toBe(TOKEN);
    expect(routeTokenFrom(capture({ recipients: [`replies+${TOKEN}@other-capture.test`] }), ENV)).toBeNull();
    expect(routeTokenFrom(capture({ recipients: ["replies@exampleplumbing.test"] }), ENV)).toBeNull();
    expect(routeTokenFrom({ route_token: TOKEN.toUpperCase() }, {})).toBe(TOKEN);
    expect(routeTokenFrom({ route_token: "client-name" }, ENV)).toBeNull();
  });
  it("finds the campaign reference in the subject, references or quoted original; never a client name or id", () => {
    expect(campaignRefFrom({}, [`Re: Winter [NRR-${REF.toUpperCase()}]`])).toBe(REF);
    expect(campaignRefFrom({ campaign_ref: `NRR-${REF}` }, [])).toBe(REF);
    expect(campaignRefFrom({ campaign_ref: "Example Plumbing" }, ["no ref here"])).toBeNull();
  });
  it("prefers a plus-addressed Reply-To reference when the customer removed the quoted text", async () => {
    const { db, rpc } = mockDb({ data: { status: "captured", id: "m9", needs_analysis: false } });
    await handleInboundReply(signed("/api/inbound/reply", capture({
      recipients: [`replies+nrr-${REF}@exampleplumbing.test`, `${CAPTURE.replace("@", `+${TOKEN}@`)}`], subject: "Re: hello", text: "Interested, call me.",
    })), deps(db));
    const args = (rpc.mock.calls[0] as unknown as [string, { p_message: Record<string, unknown> }])[1].p_message;
    expect(args).toMatchObject({ campaign_ref: REF, route_token: TOKEN });
  });
  it("extracts plain recipient addresses", () => {
    expect(recipientAddresses({ recipients: ["A <Replies@Example.test>, b@x.test", 7] })).toEqual(["replies@example.test", "b@x.test"]);
  });
  it("builds the forwarding address and reply reference", () => {
    expect(forwardingAddressFor(CAPTURE, TOKEN)).toBe(`replies+${TOKEN}@capture.nexai.test`);
    expect(forwardingAddressFor(undefined, TOKEN)).toBeNull();
    expect(forwardingAddressFor("x+y@capture.test", TOKEN)).toBeNull();
    expect(replyReference(REF)).toBe(`NRR-${REF}`);
    expect(replyReference("bad")).toBeNull();
  });
});

describe("authentication (all three endpoints)", () => {
  const endpoints = [
    ["/api/inbound/reply", handleInboundReply, capture()],
    ["/api/inbound/classification", handleInboundClassification, { inbound_message_id: MSG_ID, message_key: KEY, analysis: {} }],
    ["/api/inbound/pending", handleInboundPending, {}],
  ] as const;
  it("is disabled (404) unless explicitly enabled, and needs both secrets", async () => {
    for (const [path, handler, body] of endpoints) {
      const { db, rpc } = mockDb({ data: {} });
      expect((await handler(signed(path, body), deps(db, {} as Record<string, string>))).status).toBe(404);
      expect((await handler(signed(path, body), deps(db, { ...ENV, NRR_INBOUND_DB_SECRET: "short" }))).status).toBe(503);
      // The database secret must never be the one shared with Make.com.
      expect((await handler(signed(path, body), deps(db, { ...ENV, NRR_INBOUND_DB_SECRET: SIGNING }))).status).toBe(503);
      expect(rpc).not.toHaveBeenCalled();
    }
  });
  it("rejects missing or wrong signatures, stale timestamps and other bodies' signatures", async () => {
    for (const [path, handler, body] of endpoints) {
      const { db, rpc } = mockDb({ data: {} });
      expect((await handler(signed(path, body, { sig: "v1=00" }), deps(db))).status).toBe(401);
      expect((await handler(signed(path, body, { sig: signInbound("w".repeat(40), TS, JSON.stringify(body)) }), deps(db))).status).toBe(401);
      expect((await handler(signed(path, body, { ts: String(Number(TS) - 600) }), deps(db))).status).toBe(401);
      const other = signed(path, { tampered: true });
      const tampered = new Request(other.url, { method: "POST", headers: other.headers, body: JSON.stringify(body) });
      expect((await handler(tampered, deps(db))).status).toBe(401);
      expect(rpc).not.toHaveBeenCalled();
    }
  });
});

describe("POST /api/inbound/reply (NRR 06)", () => {
  it("stores the original (minimised) reply first, routed by mailbox token and campaign reference, and returns NRR 04's input", async () => {
    const { db, rpc } = mockDb({ data: { status: "captured", id: "m1", message_key: KEY, client_matched: true, campaign_match: "reference", customer_match: "sender_email", routing_warning: null, needs_analysis: true, analysis_input: ANALYSIS_INPUT } });
    const res = await handleInboundReply(signed("/api/inbound/reply", capture()), deps(db));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true, status: "captured", id: "m1", message_key: KEY, needs_analysis: true, provider_ids_recorded: true,
      analysis_input: { ...ANALYSIS_INPUT, test_mode: true },
      routing: { client_matched: true, campaign_match: "reference", customer_match: "sender_email", warning: null },
    });
    const args = (rpc.mock.calls[0] as unknown as [string, { p_message: Record<string, unknown> }])[1].p_message;
    expect(args).toMatchObject({ route_token: TOKEN, campaign_ref: REF, sender_email: "alex@customer.test", excerpt: "Yes please, can you quote?" });
    expect(args.recipients).toEqual(["replies@exampleplumbing.test", `replies+${TOKEN}@capture.nexai.test`]);
    expect(args.excerpt).not.toMatch(/NRR-|Book your winter/);
    expect(args).not.toHaveProperty("client_id");
  });

  it("ignores client names/ids and old campaign UUID references in the payload", async () => {
    const { db, rpc } = mockDb({ data: { status: "captured", id: "m2", needs_analysis: true, client_matched: true } });
    await handleInboundReply(signed("/api/inbound/reply", capture({
      text: "Interested", client_id: "fb821ff1-cf58-4a79-879e-ac7554fd042c", client_name: "Example Plumbing",
      campaign_reference: "3006fec2-d32b-4775-bb92-176f356f1e2d",
    })), deps(db));
    const args = (rpc.mock.calls[0] as unknown as [string, { p_message: Record<string, unknown> }])[1].p_message;
    expect(args.route_token).toBe(TOKEN);
    expect(args).not.toHaveProperty("campaign_ref");
    expect(JSON.stringify(args)).not.toMatch(/fb821ff1|Example Plumbing|3006fec2/);
  });

  it("never stores ordinary mail in the watched inbox: no route token means ignored, nothing written", async () => {
    for (const recipients of [["replies@exampleplumbing.test"], [CAPTURE], ["Info <" + CAPTURE + ">"], []]) {
      const { db, rpc } = mockDb({ data: {} });
      const res = await handleInboundReply(signed("/api/inbound/reply", capture({ recipients, headers: { "Delivered-To": CAPTURE } })), deps(db));
      expect(res.status).toBe(202);
      expect(await res.json()).toEqual({ ok: true, status: "ignored", reason: "not_a_tracked_reply" });
      expect(rpc).not.toHaveBeenCalled();
    }
  });

  it("returns duplicates (Message-ID) with the analysis input still pending, and reports paused mailboxes", async () => {
    const dup = mockDb({ data: { status: "duplicate", id: "m1", message_key: KEY, needs_analysis: true, analysis_input: ANALYSIS_INPUT } });
    expect(await (await handleInboundReply(signed("/api/inbound/reply", capture()), deps(dup.db))).json())
      .toMatchObject({ status: "duplicate", id: "m1", needs_analysis: true, analysis_input: { test_mode: true } });
    const paused = mockDb({ data: { status: "mailbox_paused" } });
    const res = await handleInboundReply(signed("/api/inbound/reply", capture()), deps(paused.db));
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ ok: true, status: "mailbox_paused" });
  });

  it("unrouted replies are stored without analysis input (admins review them)", async () => {
    const { db } = mockDb({ data: { status: "captured", id: "m3", client_matched: false, campaign_match: "none", customer_match: "none", routing_warning: "unknown_mailbox", needs_analysis: false, analysis_input: null } });
    expect(await (await handleInboundReply(signed("/api/inbound/reply", capture()), deps(db))).json())
      .toEqual({ ok: true, status: "captured", id: "m3", needs_analysis: false, routing: { client_matched: false, campaign_match: "none", customer_match: "none", warning: "unknown_mailbox" } });
  });
});

describe("POST /api/inbound/classification (NRR 04)", () => {
  const analysis = { category: "Interested", summary: "Wants a quote", recommended_action: "Call them back", requires_human: true, stop_followups: true, warnings: [] };
  const body = { inbound_message_id: MSG_ID, message_key: KEY, analysis };

  it("validates like the dashboard and saves the lead against the original message", async () => {
    const { db, rpc } = mockDb({ data: { status: "saved", reply_id: "r1", category: "interested", contact_linked: true, campaign_linked: true, suppression_review: false } });
    const res = await handleInboundClassification(signed("/api/inbound/classification", body), deps(db));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, status: "saved", reply_id: "r1", category: "interested", contact_linked: true, campaign_linked: true, suppression_review: false });
    expect(rpc).toHaveBeenCalledWith("nrr_record_inbound_classification", {
      p_secret: DB_SECRET, p_message_id: MSG_ID, p_message_key: KEY,
      p_analysis: { category: "interested", summary: "Wants a quote", recommended_action: "Call them back", requires_human: true, stop_followups: true, warnings: [] },
    });
  });

  it("refuses unsafe or invalid results before touching the database (the message stays for retry)", async () => {
    const { db, rpc } = mockDb({ data: {} });
    for (const a of [{ ...analysis, requires_human: false }, { ...analysis, stop_followups: false }, { ...analysis, category: "buy now" }, { ...analysis, summary: "" }]) {
      expect((await handleInboundClassification(signed("/api/inbound/classification", { ...body, analysis: a }), deps(db))).status).toBe(422);
    }
    expect((await handleInboundClassification(signed("/api/inbound/classification", { ...body, inbound_message_id: "m1" }), deps(db))).status).toBe(400);
    expect((await handleInboundClassification(signed("/api/inbound/classification", { ...body, message_key: "abc" }), deps(db))).status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("is idempotent and maps every database refusal to a clear status", async () => {
    const dup = mockDb({ data: { status: "duplicate", reply_id: "r1" } });
    expect(await (await handleInboundClassification(signed("/api/inbound/classification", body), deps(dup.db))).json()).toEqual({ ok: true, status: "duplicate", reply_id: "r1" });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const [error, status, outcome] of [
      [{ code: "P0002" }, 404, "unknown_message"], [{ code: "P0001", details: "unmatched" }, 409, "not_routed"],
      [{ code: "P0001", details: "dismissed" }, 409, "dismissed"], [{ code: "P0001", details: "purged" }, 409, "text_deleted"],
      [{ code: "22023", details: "unsafe" }, 422, "invalid_classification"], [{ code: "42501" }, 503, "refused_by_database"], [{ code: "XX000" }, 500, "error"],
    ] as const) {
      const { db } = mockDb({ error });
      const res = await handleInboundClassification(signed("/api/inbound/classification", body), deps(db));
      expect(res.status).toBe(status);
      expect((await res.json()).status).toBe(outcome);
    }
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/quote|Call them/);
  });
});

describe("POST /api/inbound/pending (retry after failures)", () => {
  it("lists routed messages still awaiting classification, ready for NRR 04", async () => {
    const { db, rpc } = mockDb({ data: [{ id: MSG_ID, message_key: KEY, received_at: "2026-12-06T11:00:00Z", analysis_input: ANALYSIS_INPUT }, { id: "x", message_key: KEY, analysis_input: null }] });
    const res = await handleInboundPending(signed("/api/inbound/pending", { limit: 10 }), deps(db));
    expect(await res.json()).toEqual({ ok: true, status: "ok", messages: [{ inbound_message_id: MSG_ID, message_key: KEY, received_at: "2026-12-06T11:00:00Z", analysis_input: { ...ANALYSIS_INPUT, test_mode: true } }] });
    expect(rpc).toHaveBeenCalledWith("nrr_inbound_awaiting_analysis", { p_secret: DB_SECRET, p_limit: 10, p_min_age_seconds: 300 });
    for (const bad of [{ limit: 0 }, { limit: 101 }, { min_age_seconds: -1 }, { limit: "x" }]) {
      expect((await handleInboundPending(signed("/api/inbound/pending", bad), deps(db))).status).toBe(400);
    }
  });

  it("failure recovery: after a failed classification the message is offered again, and a retry saves it once", async () => {
    // 1. NRR 04 failed (Make.com timeout) so nothing was posted; 2. the retry list offers the message; 3. the retry saves; 4. a late duplicate post is a no-op.
    const { db } = mockDb(
      { data: [{ id: MSG_ID, message_key: KEY, received_at: "2026-12-06T11:00:00Z", analysis_input: ANALYSIS_INPUT }] },
      { data: { status: "saved", reply_id: "r1", category: "question", contact_linked: false, campaign_linked: true, suppression_review: false } },
      { data: { status: "duplicate", reply_id: "r1" } },
    );
    const list = await (await handleInboundPending(signed("/api/inbound/pending", {}), deps(db))).json();
    const item = list.messages[0];
    const analysis = { category: "question", summary: "Asks about price", recommended_action: "Reply with a quote", requires_human: true, stop_followups: true };
    const first = await (await handleInboundClassification(signed("/api/inbound/classification", { inbound_message_id: item.inbound_message_id, message_key: item.message_key, analysis }), deps(db))).json();
    const again = await (await handleInboundClassification(signed("/api/inbound/classification", { inbound_message_id: item.inbound_message_id, message_key: item.message_key, analysis }), deps(db))).json();
    expect(first).toMatchObject({ status: "saved", reply_id: "r1" });
    expect(again).toEqual({ ok: true, status: "duplicate", reply_id: "r1" });
  });
});

describe("message identifiers", () => {
  it("the same Message-ID with or without angle brackets, spacing or case gives one key", () => {
    expect(normaliseMessageId("  <Reply-1@Mail.Example.test>  ")).toBe("reply-1@mail.example.test");
    expect(messageKey("make-gmail", "reply-1@mail.example.test")).toBe(KEY);
    expect(messageKey("make-gmail", " < REPLY-1@mail.example.test > ")).toBe(KEY);
    expect(messageKey("make-imap", "<reply-1@mail.example.test>")).not.toBe(KEY);
  });
  it("capture deduplicates on the normalised Message-ID", async () => {
    const { db, rpc } = mockDb({ data: { status: "captured", id: MSG_ID, message_key: KEY } });
    const body = capture({ message_id: "reply-1@mail.example.test", subject: "Re: hi", text: "Yes please" });
    expect((await handleInboundReply(signed("/api/inbound/reply", body), deps(db))).status).toBe(200);
    expect((rpc.mock.calls[0] as unknown as [string, { p_message: { message_key: string } }])[1].p_message.message_key).toBe(KEY);
  });
});

describe("route token from a Microsoft 365 redirected copy", () => {
  const env = { NRR_REPLY_CAPTURE_ADDRESS: "info@nexai-digital.test" };
  const tok = "0123456789abcdef0123456789abcdef";
  const redirected = { recipients: ["Example Plumbing <replies@exampleplumbing.test>"] }; // To still shows the client's address
  it("reads the envelope recipient from Graph internetMessageHeaders (name/value list)", () => {
    expect(routeTokenFrom({ ...redirected, headers: [
      { name: "Received", value: "from EX1.example (10.0.0.1) by EX2.example with SMTP; Thu, 10 Dec 2026 12:00:00 +0000" },
      { name: "X-MS-Exchange-Organization-OriginalEnvelopeRecipients", value: `info+${tok}@nexai-digital.test` },
    ] }, env)).toBe(tok);
    expect(routeTokenFrom({ ...redirected, headers: [{ name: "Received", value: `from mx.example by EX2 for <info+${tok}@nexai-digital.test>; Thu, 10 Dec 2026` }] }, env)).toBe(tok);
  });
  it("reads Delivered-To / X-Original-To given as an object, case-insensitively", () => {
    expect(routeTokenFrom({ ...redirected, headers: { "Delivered-To": `INFO+${tok.toUpperCase()}@Nexai-Digital.test` } }, env)).toBe(tok);
    expect(routeTokenFrom({ ...redirected, headers: { "x-original-to": `info+${tok}@nexai-digital.test` } }, env)).toBe(tok);
  });
  it("ignores other headers, the body, look-alike domains and non-token tags", () => {
    expect(routeTokenFrom({ ...redirected, headers: { Subject: `info+${tok}@nexai-digital.test`, "Reply-To": `info+${tok}@nexai-digital.test` } }, env)).toBeNull();
    expect(routeTokenFrom({ ...redirected, text: `info+${tok}@nexai-digital.test`, headers: {} }, env)).toBeNull();
    expect(routeTokenFrom({ ...redirected, headers: { "Delivered-To": `info+${tok}@nexai-digital.test.evil.test` } }, env)).toBeNull();
    expect(routeTokenFrom({ ...redirected, headers: { "Delivered-To": `info+nrr-a1b2c3d4e5f6@nexai-digital.test` } }, env)).toBeNull();
    expect(routeTokenFrom({ ...redirected, headers: { "Delivered-To": `info@nexai-digital.test` } }, env)).toBeNull();
  });
  it("Graph header lists also drive auto-reply detection and threading references", async () => {
    const { db, rpc } = mockDb({ data: {} });
    const res = await handleInboundReply(signed("/api/inbound/reply", capture({ headers: [{ name: "Auto-Submitted", value: "auto-replied" }] })), deps(db));
    expect(await res.json()).toMatchObject({ status: "ignored", reason: "automated" });
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("campaign Reply-To straight to the capture inbox (client mailbox = capture inbox)", () => {
  const env = { NRR_REPLY_CAPTURE_ADDRESS: "info@nexai-digital.test" };
  const tok = "0123456789abcdef0123456789abcdef";
  it("info+<token>-nrr-<ref>@ gives both the route token and the campaign reference", () => {
    const body = { recipients: [`Nexai <info+${tok}-nrr-a1b2c3d4e5f6@nexai-digital.test>`] };
    expect(routeTokenFrom(body, env)).toBe(tok);
    expect(campaignRefFrom(body, [recipientAddresses(body).join(" ")])).toBe("a1b2c3d4e5f6");
  });
  it("rejects malformed combinations and other domains", () => {
    for (const r of [`info+${tok}-nrr-xyz@nexai-digital.test`, `info+${tok}-other@nexai-digital.test`, `info+${tok}-nrr-a1b2c3d4e5f6@evil.test`, `info+nrr-a1b2c3d4e5f6@nexai-digital.test`]) {
      expect(routeTokenFrom({ recipients: [r] }, env)).toBeNull();
    }
  });
});

describe("31 December 2026 fault: placeholder bodies and missing Microsoft ids", () => {
  it("never treats a placeholder body as the customer's reply: stores it as text unavailable, not analysed", async () => {
    for (const text of ["undefined", "null", " Undefined ", '"undefined"', "[object Object]", ""]) {
      const { db, rpc } = mockDb({ data: { status: "captured", id: "m1", message_key: KEY, client_matched: true, needs_analysis: false, capture_warning: "body_unavailable" } });
      const res = await handleInboundReply(signed("/api/inbound/reply", capture({ text })), deps(db));
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toMatchObject({ status: "captured", capture_warning: "body_unavailable", needs_analysis: false });
      expect(body).not.toHaveProperty("analysis_input");
      const args = (rpc.mock.calls[0] as unknown as [string, { p_message: Record<string, unknown> }])[1].p_message;
      expect(args).toMatchObject({ excerpt: "", body_status: "unavailable" });
    }
  });
  it("uses the HTML body when the plain-text body is a placeholder", async () => {
    const { db, rpc } = mockDb({ data: { status: "captured", id: "m1", message_key: KEY } });
    await handleInboundReply(signed("/api/inbound/reply", capture({ text: "undefined", html: "<div>Yes please, <b>call me</b> tomorrow.</div>" })), deps(db));
    const args = (rpc.mock.calls[0] as unknown as [string, { p_message: Record<string, unknown> }])[1].p_message;
    expect(args.excerpt).toBe("Yes please, call me tomorrow.");
    expect(args).not.toHaveProperty("body_status");
  });
  it("stores the Graph id, Internet Message-ID and conversation id, and never a placeholder as an id", async () => {
    const { db, rpc } = mockDb({ data: { status: "captured", id: "m1", message_key: KEY } });
    await handleInboundReply(signed("/api/inbound/reply", capture({ provider_message_id: "AAMkAGraphImmutable0001=", provider_conversation_id: "AAQkADconversation=" })), deps(db));
    expect(rpc.mock.calls[1]).toEqual(["nrr_inbound_set_provider_ids", expect.objectContaining({
      p_message_id: "m1", p_message_key: KEY, p_provider_message_id: "AAMkAGraphImmutable0001=", p_internet_message_id: "<reply-1@mail.example.test>", p_provider_conversation_id: "AAQkADconversation=" })]);
    const p2 = mockDb({ data: { status: "captured", id: "m1", message_key: KEY } });
    await handleInboundReply(signed("/api/inbound/reply", capture({ provider_message_id: "undefined", provider_conversation_id: "null" })), deps(p2.db));
    expect(p2.rpc.mock.calls[1]).toEqual(["nrr_inbound_set_provider_ids", expect.objectContaining({ p_provider_message_id: null, p_provider_conversation_id: null, p_internet_message_id: "<reply-1@mail.example.test>" })]);
  });
  it("a repaired message (same email, now with its text) is reported as repaired, with no new phone alert", async () => {
    const alert = vi.fn(async () => ({}));
    const { db } = mockDb({ data: { status: "repaired", id: "m1", message_key: KEY, client_matched: true, needs_analysis: true, analysis_input: { business_name: "B", campaign_name: "C", reply_text: "Yes please" } } });
    const res = await handleInboundReply(signed("/api/inbound/reply", capture()), { ...deps(db), alert, defer: (t) => { void t(); } });
    expect(await res.json()).toMatchObject({ status: "repaired", needs_analysis: true, analysis_input: { reply_text: "Yes please" } });
    expect(alert).not.toHaveBeenCalled();
  });
  it("refuses a placeholder Message-ID (it would merge unrelated emails)", async () => {
    const { db, rpc } = mockDb({ data: {} });
    expect((await handleInboundReply(signed("/api/inbound/reply", capture({ message_id: "undefined" })), deps(db))).status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });
});
