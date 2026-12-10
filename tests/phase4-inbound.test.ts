// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { handleInboundReply, messageKey, signInbound, verifyInboundSignature } from "@/lib/inbound/handler";
import { htmlToText, isAutomatedMessage, minimiseReplyText } from "@/lib/inbound/minimise";
import { containsContactDetails } from "@/lib/integrations/contact-details";

/*
 * Automatic reply capture (prepared, not active). Mocked database, fictional
 * messages only: no mailbox, no network, no live data.
 */

const SIGNING = "s".repeat(40);
const DB_SECRET = "d".repeat(40);
const ENV = { NRR_INBOUND_REPLIES_ENABLED: "true", NRR_INBOUND_SIGNING_SECRET: SIGNING, NRR_INBOUND_DB_SECRET: DB_SECRET, NRR_REPLY_CAPTURE_ADDRESS: "info@capture.nexai.test" };
const NOW = Date.parse("2026-12-01T12:00:00Z");
const TS = String(Math.floor(NOW / 1000));

const message = (over: Record<string, unknown> = {}) => ({
  provider: "make-gmail", message_id: "<abc123@mail.example.test>", received_at: "2026-12-01T11:58:00Z",
  // Sent to a registered mailbox's forwarding address (only those are tracked replies).
  recipients: ["info+0123456789abcdef0123456789abcdef@capture.nexai.test"],
  from: "Alex@Example.test", subject: "Re: Winter Service", text: "Yes please, book me in for January.\n\nOn Mon, 1 Dec 2026 Nexai wrote:\n> Hi there", ...over,
});

function request(body: unknown, opts: { ts?: string; sig?: string; raw?: string } = {}) {
  const raw = opts.raw ?? JSON.stringify(body);
  const ts = opts.ts ?? TS;
  return new Request("http://localhost/api/inbound/reply", {
    method: "POST",
    headers: { "content-type": "application/json", "x-nrr-timestamp": ts, "x-nrr-signature": opts.sig ?? signInbound(SIGNING, ts, raw) },
    body: raw,
  });
}

function mockDb(result: { data?: unknown; error?: { code?: string } | null } = { data: { status: "captured", id: "m1" }, error: null }) {
  const rpc = vi.fn(async () => ({ data: result.data ?? null, error: result.error ?? null }));
  return { db: { rpc }, rpc };
}

describe("reply minimisation", () => {
  it("keeps only the customer's new words", () => {
    const m = minimiseReplyText("Yes please, January works.\n\nKind regards\nAlex\n\nOn Mon 1 Dec, Nexai <info@example.test> wrote:\n> Our winter offer");
    expect(m.text).toBe("Yes please, January works.");
    expect(m.trimmed).toBe(true);
  });

  it("redacts emails, phone numbers and postcodes", () => {
    const m = minimiseReplyText("Ring me on 07700 900123 or +44 20 7946 0000, email alex@example.test. I'm at SW1A 1AA.", { keepSignOff: true });
    expect(m.text).not.toMatch(/07700|7946|example\.test|SW1A/);
    expect(m.redactions).toBeGreaterThanOrEqual(4);
    expect(containsContactDetails(m.text)).toBe(false);
  });

  it("drops quoted lines and device footers, and truncates long text", () => {
    expect(minimiseReplyText("Sounds good\n> quoted\nSent from my iPhone").text).toBe("Sounds good");
    const long = minimiseReplyText("word ".repeat(1000));
    expect(long.truncated).toBe(true);
    expect(long.text.length).toBeLessThanOrEqual(3000);
  });

  it("turns HTML into text without quoted blocks or scripts", () => {
    expect(htmlToText("<p>Yes&nbsp;please</p><blockquote>old</blockquote><script>x()</script>").trim()).toBe("Yes please");
  });

  it("recognises auto-replies and bounces", () => {
    expect(isAutomatedMessage({ subject: "Automatic reply: away", from: "a@b.test" })).toBe(true);
    expect(isAutomatedMessage({ subject: "Re: hi", from: "mailer-daemon@b.test" })).toBe(true);
    expect(isAutomatedMessage({ subject: "Re: hi", from: "a@b.test", headers: { "Auto-Submitted": "auto-replied" } })).toBe(true);
    expect(isAutomatedMessage({ subject: "Re: Winter Service", from: "a@b.test", headers: { "Auto-Submitted": "no" } })).toBe(false);
  });
});

describe("signature and replay protection", () => {
  it("accepts a fresh, correct signature only", () => {
    const sig = signInbound(SIGNING, TS, "{}");
    expect(verifyInboundSignature(SIGNING, TS, sig, "{}", NOW)).toBe(true);
    expect(verifyInboundSignature(SIGNING, TS, sig, "{ }", NOW)).toBe(false);
    expect(verifyInboundSignature("x".repeat(40), TS, sig, "{}", NOW)).toBe(false);
    expect(verifyInboundSignature(SIGNING, TS, sig, "{}", NOW + 301_000)).toBe(false);
    expect(verifyInboundSignature(SIGNING, null, sig, "{}", NOW)).toBe(false);
    expect(verifyInboundSignature(SIGNING, "abc", sig, "{}", NOW)).toBe(false);
  });

  it("derives a stable idempotency key from provider and Message-ID", () => {
    expect(messageKey("p", " <ABC@x> ")).toBe(messageKey("p", "<abc@x>"));
    expect(messageKey("p", "<abc@x>")).not.toBe(messageKey("q", "<abc@x>"));
    expect(messageKey("p", "<abc@x>")).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("POST /api/inbound/reply", () => {
  it("is disabled unless explicitly enabled (default)", async () => {
    const { db, rpc } = mockDb();
    const res = await handleInboundReply(request(message()), { env: {}, db, now: () => NOW });
    expect(res.status).toBe(404);
    expect((await res.json()).status).toBe("disabled");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("refuses to run without both secrets", async () => {
    const { db, rpc } = mockDb();
    const res = await handleInboundReply(request(message()), { env: { ...ENV, NRR_INBOUND_DB_SECRET: "short" }, db, now: () => NOW });
    expect(res.status).toBe(503);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("rejects bad signatures and stale timestamps", async () => {
    const { db, rpc } = mockDb();
    expect((await handleInboundReply(request(message(), { sig: "v1=00" }), { env: ENV, db, now: () => NOW })).status).toBe(401);
    expect((await handleInboundReply(request(message()), { env: ENV, db, now: () => NOW + 10 * 60_000 })).status).toBe(401);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("rejects oversized and malformed bodies", async () => {
    const { db } = mockDb();
    expect((await handleInboundReply(request(null, { raw: "x".repeat(300 * 1024) }), { env: ENV, db, now: () => NOW })).status).toBe(413);
    expect((await handleInboundReply(request(null, { raw: "not json" }), { env: ENV, db, now: () => NOW })).status).toBe(400);
    expect((await handleInboundReply(request(message({ message_id: "" })), { env: ENV, db, now: () => NOW })).status).toBe(400);
  });

  it("ignores auto-replies and empty messages without storing anything", async () => {
    const { db, rpc } = mockDb();
    const auto = await handleInboundReply(request(message({ subject: "Out of office" })), { env: ENV, db, now: () => NOW });
    expect(auto.status).toBe(202);
    const empty = await handleInboundReply(request(message({ text: "> only quoted" })), { env: ENV, db, now: () => NOW });
    expect((await empty.json()).reason).toBe("empty");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("sends only minimised text to the database and returns no personal data", async () => {
    const { db, rpc } = mockDb();
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    const res = await handleInboundReply(request(message({ text: "Yes please. Call 07700 900123.\n-- \nAlex Example" })), { env: ENV, db, now: () => NOW });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ ok: true, status: "captured", id: "m1" }); // a routed capture also returns analysis_input and routing (see reply-tracking tests)
    const [name, args] = rpc.mock.calls[0] as unknown as [string, { p_secret: string; p_message: Record<string, unknown> }];
    expect(name).toBe("nrr_capture_inbound_reply");
    expect(args.p_secret).toBe(DB_SECRET);
    expect(args.p_message.excerpt).toBe("Yes please. Call [phone removed].");
    expect(args.p_message.sender_email).toBe("alex@example.test");
    expect(args.p_message.message_key).toBe(messageKey("make-gmail", "<abc123@mail.example.test>"));
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/alex|07700|Yes please/i);
    log.mockRestore();
  });

  it("reports duplicates as a no-op", async () => {
    const { db } = mockDb({ data: { status: "duplicate", id: "m1" } });
    expect((await (await handleInboundReply(request(message()), { env: ENV, db, now: () => NOW })).json()).status).toBe("duplicate");
  });

  it("maps database refusals to codes without echoing the message", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const [code, status] of [["42501", 503], ["23514", 422], ["22023", 400], ["XX000", 500]] as const) {
      const { db } = mockDb({ error: { code } });
      expect((await handleInboundReply(request(message()), { env: ENV, db, now: () => NOW })).status).toBe(status);
    }
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/alex|Yes please/i);
    warn.mockRestore();
  });
});
