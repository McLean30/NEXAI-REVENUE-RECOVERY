// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { handleInboundReply, messageKey, verifyInboundSignature, signInbound } from "@/lib/inbound/handler";
import { RELAY_KEY_HEADER, handleRelay, relayKeyMatches } from "@/lib/inbound/relay";

/*
 * Make.com relay for NRR 06 (capture) and NRR 04 results (classification).
 * Mocked database, fictional messages, no network: nothing real is called.
 */

const RELAY_KEY = "r".repeat(43);
const SIGNING = "s".repeat(40);
const DB_SECRET = "d".repeat(40);
const CAPTURE = "replies@capture.nexai.test";
const TOKEN = "0123456789abcdef0123456789abcdef";
const REF = "a1b2c3d4e5f6";
const MSG_ID = "11111111-2222-4333-8444-555555555555";
const KEY = messageKey("make-gmail", "<reply-1@mail.example.test>");
const NOW = Date.parse("2026-12-10T12:00:00Z");
const ENV = {
  NRR_INBOUND_REPLIES_ENABLED: "true", NRR_INBOUND_SIGNING_SECRET: SIGNING, NRR_INBOUND_DB_SECRET: DB_SECRET,
  NRR_REPLY_CAPTURE_ADDRESS: CAPTURE, NRR_RELAY_API_KEY: RELAY_KEY,
};
const CUSTOMER_TEXT = "Yes please, can you quote for the boiler at 12 Fictional Road?";

const capture = (over: Record<string, unknown> = {}) => ({
  provider: "make-gmail", message_id: "<reply-1@mail.example.test>", received_at: "2026-12-10T11:58:00Z",
  from: "Customer <alex@customer.test>", subject: "Re: Winter service",
  recipients: ["Example Plumbing <replies@exampleplumbing.test>", CAPTURE.replace("@", `+${TOKEN}@`)],
  text: `${CUSTOMER_TEXT}\n\nOn Mon, 1 Dec 2026 Example Plumbing wrote:\n> Ref: NRR-${REF}`,
  ...over,
});
const SAFE = { category: "interested", summary: "Wants a quote.", recommended_action: "Call back.", requires_human: true, stop_followups: true, warnings: [] };

function relayReq(body: unknown, key: string | null = RELAY_KEY, extra: Record<string, string> = {}) {
  const raw = typeof body === "string" ? body : JSON.stringify(body);
  return new Request("https://app.test/api/inbound/relay/x", {
    method: "POST", headers: { "content-type": "application/json", ...(key === null ? {} : { [RELAY_KEY_HEADER]: key }), ...extra }, body: raw,
  });
}
function mockDb(result: { data?: unknown; error?: { code?: string; details?: string } | null }) {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const rpc = vi.fn(async (..._args: [string, Record<string, unknown>]) => ({ data: result.data ?? null, error: result.error ?? null }));
  return { db: { rpc }, rpc };
}
const deps = (db: unknown, env: Record<string, string> = ENV) => ({ env, db: db as never, now: () => NOW });

afterEach(() => vi.restoreAllMocks());

describe("relay credential", () => {
  it("missing, wrong, near-miss or differently sized keys are refused before anything is read or called", async () => {
    for (const key of [null, "", "wrong", RELAY_KEY.slice(0, -1), RELAY_KEY + "r", RELAY_KEY.toUpperCase(), "r".repeat(42) + "s"]) {
      const { db, rpc } = mockDb({ data: {} });
      const res = await handleRelay("reply", relayReq(capture(), key), deps(db));
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ ok: false, status: "unauthenticated" });
      expect(rpc).not.toHaveBeenCalled();
    }
  });
  it("the key can't be sent another way (Authorization, query string)", async () => {
    const { db, rpc } = mockDb({ data: {} });
    expect((await handleRelay("reply", relayReq(capture(), null, { authorization: `Bearer ${RELAY_KEY}` }), deps(db))).status).toBe(401);
    const q = new Request(`https://app.test/api/inbound/relay/reply?key=${RELAY_KEY}`, { method: "POST", body: JSON.stringify(capture()) });
    expect((await handleRelay("reply", q, deps(db))).status).toBe(401);
    expect(rpc).not.toHaveBeenCalled();
  });
  it("is not configured (503) without a long enough key, or if it reuses a server secret", async () => {
    const { db, rpc } = mockDb({ data: {} });
    for (const env of [
      { ...ENV, NRR_RELAY_API_KEY: "" }, { ...ENV, NRR_RELAY_API_KEY: "short-key" },
      { ...ENV, NRR_RELAY_API_KEY: SIGNING + "xxx", NRR_INBOUND_SIGNING_SECRET: SIGNING + "xxx" },
      { ...ENV, NRR_RELAY_API_KEY: DB_SECRET + "xxx", NRR_INBOUND_DB_SECRET: DB_SECRET + "xxx" },
      { ...ENV, NRR_INBOUND_SIGNING_SECRET: "" },
    ]) {
      expect((await handleRelay("reply", relayReq(capture(), env.NRR_RELAY_API_KEY), deps(db, env))).status).toBe(503);
    }
    expect(rpc).not.toHaveBeenCalled();
  });
  it("compares in constant time over equal-length digests", () => {
    expect(relayKeyMatches(RELAY_KEY, RELAY_KEY)).toBe(true);
    expect(relayKeyMatches(RELAY_KEY, null)).toBe(false);
    expect(relayKeyMatches(RELAY_KEY, "x")).toBe(false);
  });
});

describe("authenticated capture through the relay", () => {
  it("signs the exact bytes received and runs the existing handler (database gets the DB secret, never the relay key)", async () => {
    const { db, rpc } = mockDb({ data: { status: "captured", id: MSG_ID, message_key: KEY, needs_analysis: true, client_matched: true, campaign_match: "reference", customer_match: "email",
      analysis_input: { business_name: "Example Plumbing", campaign_name: "Winter service", reply_text: CUSTOMER_TEXT } } });
    const res = await handleRelay("reply", relayReq(capture()), deps(db));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toMatchObject({ ok: true, status: "captured", id: MSG_ID, message_key: KEY, needs_analysis: true,
      analysis_input: { business_name: "Example Plumbing", campaign_name: "Winter service", reply_text: CUSTOMER_TEXT, test_mode: true },
      routing: { client_matched: true, campaign_match: "reference", customer_match: "email", warning: null } });
    // Capture, then the email's Internet Message-ID is stored (it is needed to reply in the same thread).
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc.mock.calls[1][0]).toBe("nrr_inbound_set_provider_ids");
    expect(JSON.stringify(rpc.mock.calls[1][1])).not.toContain(RELAY_KEY);
    const [fn, args] = rpc.mock.calls[0];
    expect(fn).toBe("nrr_capture_inbound_reply");
    expect(args.p_secret).toBe(DB_SECRET);
    expect(JSON.stringify(args)).not.toContain(RELAY_KEY);
    expect(JSON.stringify(args)).not.toContain(SIGNING);
    expect(args.p_message).toMatchObject({ message_key: KEY, route_token: TOKEN, campaign_ref: REF });
  });
  it("is not re-serialised: unusual spacing, key order and Unicode still verify", async () => {
    const raw = `{  "text":"Oui merci ✓ café — ${CUSTOMER_TEXT}",\n "subject" : "Re: Winter service", "provider":"make-gmail","message_id":"<reply-2@mail.example.test>",
      "received_at":"2026-12-10T11:58:00Z","from":"alex@customer.test","recipients":["${CAPTURE.replace("@", `+${TOKEN}@`)}"]}`;
    const { db, rpc } = mockDb({ data: { status: "captured", id: MSG_ID, message_key: KEY } });
    expect((await handleRelay("reply", relayReq(raw), deps(db))).status).toBe(200);
    expect((rpc.mock.calls[0][1].p_message as { excerpt: string }).excerpt).toContain("café");
  });
  it("produces a signature the existing verifier accepts, only over the body it was given", () => {
    const ts = String(Math.floor(NOW / 1000));
    const raw = JSON.stringify(capture());
    const sig = signInbound(SIGNING, ts, raw);
    expect(sig).toMatch(/^v1=[0-9a-f]{64}$/);
    expect(verifyInboundSignature(SIGNING, ts, sig, raw, NOW)).toBe(true);
    expect(verifyInboundSignature(SIGNING, ts, sig, raw + " ", NOW)).toBe(false);
    expect(verifyInboundSignature(SIGNING, ts, sig, raw, NOW + 301_000)).toBe(false);
  });
  it("the direct endpoint still needs its HMAC signature: the relay key alone is refused there", async () => {
    const { db, rpc } = mockDb({ data: {} });
    expect((await handleInboundReply(relayReq(capture()), deps(db))).status).toBe(401);
    expect(rpc).not.toHaveBeenCalled();
  });
  it("Make's own signature or timestamp headers are ignored (the relay signs itself)", async () => {
    const { db, rpc } = mockDb({ data: { status: "captured", id: MSG_ID, message_key: KEY } });
    const res = await handleRelay("reply", relayReq(capture(), RELAY_KEY, { "x-nrr-signature": "v1=00", "x-nrr-timestamp": "1" }), deps(db));
    expect(res.status).toBe(200);
    expect(rpc.mock.calls.map((c) => c[0])).toEqual(["nrr_capture_inbound_reply", "nrr_inbound_set_provider_ids"]);
  });
  it("stays closed (404 disabled, nothing written) while NRR_INBOUND_REPLIES_ENABLED isn't true, even with a valid key", async () => {
    const { db, rpc } = mockDb({ data: {} });
    const res = await handleRelay("reply", relayReq(capture()), deps(db, { ...ENV, NRR_INBOUND_REPLIES_ENABLED: "" }));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ ok: false, status: "disabled" });
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("input limits and validation", () => {
  it("malformed JSON, arrays and missing fields are 400 with nothing written", async () => {
    for (const body of ["{not json", "[]", "null", JSON.stringify({ ...capture(), message_id: "" }), JSON.stringify({ ...capture(), provider: "Bad Provider!" }), ""]) {
      const { db, rpc } = mockDb({ data: {} });
      const res = await handleRelay("reply", relayReq(body), deps(db));
      expect(res.status).toBe(400);
      expect(rpc).not.toHaveBeenCalled();
    }
  });
  it("oversized bodies are 413, by declared length or by actual size", async () => {
    const { db, rpc } = mockDb({ data: {} });
    expect((await handleRelay("reply", relayReq(capture(), RELAY_KEY, { "content-length": String(300 * 1024) }), deps(db))).status).toBe(413);
    const big = JSON.stringify(capture({ text: "x".repeat(260 * 1024) }));
    const stream = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(big)); c.close(); } });
    const req = new Request("https://app.test/r", { method: "POST", headers: { [RELAY_KEY_HEADER]: RELAY_KEY }, body: stream, duplex: "half" } as RequestInit);
    expect((await handleRelay("reply", req, deps(db))).status).toBe(413);
    expect(rpc).not.toHaveBeenCalled();
  });
  it("a body just under the limit is accepted", async () => {
    const { db } = mockDb({ data: { status: "captured", id: MSG_ID, message_key: KEY } });
    expect((await handleRelay("reply", relayReq(capture({ text: `${CUSTOMER_TEXT}\n` + "a ".repeat(90_000) })), deps(db))).status).toBe(200);
  });
});

describe("idempotency and message identity", () => {
  it("a repeated capture returns duplicate with the original id and key", async () => {
    const { db } = mockDb({ data: { status: "duplicate", id: MSG_ID, message_key: KEY, needs_analysis: false } });
    const res = await handleRelay("reply", relayReq(capture({ message_id: "reply-1@mail.example.test" })), deps(db));
    expect(await res.json()).toEqual({ ok: true, status: "duplicate", id: MSG_ID, message_key: KEY, needs_analysis: false, provider_ids_recorded: true });
  });
  it("a repeated classification returns duplicate with the existing lead", async () => {
    const { db } = mockDb({ data: { status: "duplicate", reply_id: "99999999-2222-4333-8444-555555555555" } });
    const res = await handleRelay("classification", relayReq({ inbound_message_id: MSG_ID, message_key: KEY, analysis: SAFE }), deps(db));
    expect(await res.json()).toEqual({ ok: true, status: "duplicate", reply_id: "99999999-2222-4333-8444-555555555555" });
  });
  it("an id and key that don't belong together are 404 unknown_message; malformed ones never reach the database", async () => {
    const { db, rpc } = mockDb({ error: { code: "P0002" } });
    expect(await (await handleRelay("classification", relayReq({ inbound_message_id: MSG_ID, message_key: "0".repeat(64), analysis: SAFE }), deps(db))).json())
      .toEqual({ ok: false, status: "unknown_message" });
    rpc.mockClear();
    for (const body of [
      { inbound_message_id: "not-a-uuid", message_key: KEY, analysis: SAFE },
      { inbound_message_id: MSG_ID, message_key: "abc", analysis: SAFE },
      { inbound_message_id: MSG_ID, message_key: KEY },
    ]) expect((await handleRelay("classification", relayReq(body), deps(db))).status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("routing can't be steered by the caller", () => {
  it("client, campaign or contact ids in the body are ignored; only the route token and reference are passed", async () => {
    const { db, rpc } = mockDb({ data: { status: "captured", id: MSG_ID, message_key: KEY, client_matched: true } });
    await handleRelay("reply", relayReq(capture({ client_id: "fb821ff1-cf58-4a79-879e-ac7554fd042c", client_name: "Other Client", campaign_id: MSG_ID, contact_id: MSG_ID })), deps(db));
    const msg = rpc.mock.calls[0][1].p_message as Record<string, unknown>;
    for (const k of ["client_id", "client_name", "campaign_id", "contact_id"]) expect(msg).not.toHaveProperty(k);
  });
  it("another client's campaign reference is reported, not followed (database decides)", async () => {
    const { db } = mockDb({ data: { status: "captured", id: MSG_ID, message_key: KEY, client_matched: true, campaign_match: "none", customer_match: "none", routing_warning: "campaign_other_client" } });
    const body = await (await handleRelay("reply", relayReq(capture()), deps(db))).json();
    expect(body.routing).toEqual({ client_matched: true, campaign_match: "none", customer_match: "none", warning: "campaign_other_client" });
  });
});

describe("classification safety", () => {
  it("unsubscribe and complaint are saved for human review only (suppression_review), with no other database call", async () => {
    for (const category of ["unsubscribe", "complaint"]) {
      const { db, rpc } = mockDb({ data: { status: "saved", reply_id: MSG_ID, category, contact_linked: true, campaign_linked: true, suppression_review: true } });
      const res = await handleRelay("classification", relayReq({ inbound_message_id: MSG_ID, message_key: KEY, analysis: { ...SAFE, category } }), deps(db));
      expect(await res.json()).toMatchObject({ ok: true, status: "saved", category, suppression_review: true });
      expect(rpc.mock.calls.map((c) => c[0])).toEqual(["nrr_record_inbound_classification"]);
      expect(rpc.mock.calls[0][1].p_analysis).toMatchObject({ category, requires_human: true, stop_followups: true });
    }
  });
  it("an analysis that doesn't require a human or stop follow-ups is refused (422) and not saved", async () => {
    for (const bad of [{ ...SAFE, requires_human: false }, { ...SAFE, stop_followups: "true" }, { ...SAFE, category: "send_reply" }]) {
      const { db, rpc } = mockDb({ data: {} });
      expect((await handleRelay("classification", relayReq({ inbound_message_id: MSG_ID, message_key: KEY, analysis: bad }), deps(db))).status).toBe(422);
      expect(rpc).not.toHaveBeenCalled();
    }
  });
});

describe("no automatic replies, no leaks", () => {
  it("never makes a network call (no email, no reply, no webhook) and only calls the fixed database functions", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const calls: string[] = [];
    const db = { rpc: vi.fn(async (fn: string) => { calls.push(fn); return fn === "nrr_capture_inbound_reply"
      ? { data: { status: "captured", id: MSG_ID, message_key: KEY, needs_analysis: true }, error: null }
      : { data: { status: "saved", reply_id: MSG_ID, category: "interested", suppression_review: false }, error: null }; }) };
    await handleRelay("reply", relayReq(capture()), deps(db));
    await handleRelay("classification", relayReq({ inbound_message_id: MSG_ID, message_key: KEY, analysis: SAFE }), deps(db));
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(calls).toEqual(["nrr_capture_inbound_reply", "nrr_inbound_set_provider_ids", "nrr_record_inbound_classification"]);
  });
  it("logs carry no credentials, sender, headers or message text, including on refusals", async () => {
    const lines: string[] = [];
    for (const m of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { lines.push(JSON.stringify(a)); });
    const ok = mockDb({ data: { status: "captured", id: MSG_ID, message_key: KEY } });
    await handleRelay("reply", relayReq(capture()), deps(ok.db));
    await handleRelay("reply", relayReq(capture(), "wrong-key"), deps(ok.db));
    const refused = mockDb({ error: { code: "42501", details: "secret" } });
    await handleRelay("reply", relayReq(capture()), deps(refused.db));
    const all = lines.join("\n");
    for (const s of [RELAY_KEY, "wrong-key", SIGNING, DB_SECRET, "alex@customer.test", CUSTOMER_TEXT, TOKEN, "Winter service"]) expect(all).not.toContain(s);
  });
  it("a database refusal is reported as a code only", async () => {
    const { db } = mockDb({ error: { code: "42501", details: "internal detail" } });
    const body = await (await handleRelay("reply", relayReq(capture()), deps(db))).json();
    expect(body).toEqual({ ok: false, status: "refused_by_database" });
  });
});
