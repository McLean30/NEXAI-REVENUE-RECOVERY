// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { alertCapturedReply } from "@/lib/push/reply-alerts";
import { handleInboundReply, messageKey, signInbound } from "@/lib/inbound/handler";
import type { PushSender } from "@/lib/push/sender";

/*
 * Phone alerts for automatically captured replies (NRR 06 → capture → push).
 * Mocked database and push services; fictional data. The real database rules
 * (who is alerted, once per message, fresh routed replies only) are tested in
 * scripts/db/nrr-reply-push-test.sql; real Web Push encryption in push-protocol.test.ts.
 */

const VAPID_ENV = {
  NEXT_PUBLIC_VAPID_PUBLIC_KEY: "B" + "A".repeat(86), VAPID_PRIVATE_KEY: "a".repeat(43), VAPID_SUBJECT: "mailto:alerts@nexai.test",
};
const MSG = { id: "11111111-2222-4333-8444-555555555555", key: "a".repeat(64) };
const target = (n: number) => ({ event_id: `e${n}`, subscription_id: `s${n}`, endpoint: `https://fcm.googleapis.com/fcm/send/device-${n}`, p256dh: "P".repeat(87), auth_secret: "q".repeat(22) });
const TARGETS = {
  status: "ok", title: "Nexai Revenue Recovery — New Reply", body: "A customer has replied to a campaign for Example Plumbing. Tap to view.",
  url: `/replies-leads?inbound=${MSG.id}`, tag: `reply-${MSG.id}`, recipients: 1, targets: [target(1), target(2), target(3), target(4)],
};
function fakeDb(targets: unknown = TARGETS, error: { code: string } | null = null) {
  const rpc = vi.fn(async (fn: string, _args: Record<string, unknown>) => {
    void _args;
    if (fn === "nrr_inbound_push_targets") return { data: error ? null : targets, error };
    return { data: { recorded: 1 }, error: null };
  });
  return { db: { rpc }, rpc };
}

afterEach(() => vi.restoreAllMocks());

describe("alert for a captured reply", () => {
  it("sends the agreed lock-screen text to every returned device and records each outcome", async () => {
    const { db, rpc } = fakeDb();
    const outcomes = [{ ok: true, status: 201 }, { ok: false, status: 410, gone: true, transient: false }, { ok: false, status: 503, gone: false, transient: true }, { ok: false, status: 400, gone: false, transient: false }];
    const send = vi.fn(async (sub) => outcomes[Number(String(sub.id).slice(1)) - 1]) as unknown as PushSender;
    const r = await alertCapturedReply(db, "d".repeat(40), MSG, { env: VAPID_ENV, send });
    expect(r).toEqual({ status: "done", recipients: 1, attempted: 4, accepted: 1, removed: 1, failed: 2 });
    expect(rpc.mock.calls[0]).toEqual(["nrr_inbound_push_targets", { p_secret: "d".repeat(40), p_message_id: MSG.id, p_message_key: MSG.key }]);
    const [, payload] = (send as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(payload).toEqual({ title: "Nexai Revenue Recovery — New Reply", body: "A customer has replied to a campaign for Example Plumbing. Tap to view.", url: `/replies-leads?inbound=${MSG.id}`, tag: `reply-${MSG.id}` });
    expect(rpc.mock.calls[1]).toEqual(["nrr_inbound_push_results", { p_secret: "d".repeat(40), p_results: [
      { event_id: "e1", subscription_id: "s1", outcome: "accepted" }, { event_id: "e2", subscription_id: "s2", outcome: "gone" },
      { event_id: "e3", subscription_id: "s3", outcome: "transient" }, { event_id: "e4", subscription_id: "s4", outcome: "failed" },
    ] }]);
  });
  it("a push service that throws counts as a temporary failure; nothing escapes", async () => {
    const { db, rpc } = fakeDb({ ...TARGETS, targets: [target(1)] });
    const send = vi.fn(async () => { throw new Error("socket hang up"); }) as unknown as PushSender;
    expect(await alertCapturedReply(db, "d".repeat(40), MSG, { env: VAPID_ENV, send })).toMatchObject({ status: "done", accepted: 0, failed: 1 });
    expect((rpc.mock.calls[1][1] as { p_results: unknown[] }).p_results).toEqual([{ event_id: "e1", subscription_id: "s1", outcome: "transient" }]);
  });
  it("duplicates and ineligible messages: the database returns no devices, so nothing is sent", async () => {
    for (const data of [{ ...TARGETS, recipients: 0, targets: [] }, { status: "not_eligible", targets: [] }]) {
      const { db, rpc } = fakeDb(data);
      const send = vi.fn() as unknown as PushSender;
      await alertCapturedReply(db, "d".repeat(40), MSG, { env: VAPID_ENV, send });
      expect(send).not.toHaveBeenCalled();
      expect(rpc).toHaveBeenCalledTimes(1);
    }
  });
  it("without VAPID keys nothing is called; a database refusal is logged as a code only", async () => {
    const a = fakeDb();
    expect(await alertCapturedReply(a.db, "d".repeat(40), MSG, { env: {} })).toEqual({ status: "not_configured" });
    expect(a.rpc).not.toHaveBeenCalled();
    const lines: string[] = [];
    for (const m of ["info", "warn", "error", "log"] as const) vi.spyOn(console, m).mockImplementation((...x: unknown[]) => { lines.push(JSON.stringify(x)); });
    const b = fakeDb(TARGETS, { code: "42501" });
    expect(await alertCapturedReply(b.db, "d".repeat(40), MSG, { env: VAPID_ENV })).toEqual({ status: "error" });
    const ok = fakeDb({ ...TARGETS, targets: [target(1)] });
    await alertCapturedReply(ok.db, "d".repeat(40), MSG, { env: VAPID_ENV, send: (async () => ({ ok: true, status: 201 })) as PushSender });
    const all = lines.join("\n");
    for (const secret of ["fcm.googleapis.com", "P".repeat(20), "q".repeat(22), "d".repeat(40), "Example Plumbing", MSG.key]) expect(all).not.toContain(secret);
  });
});

// ------------------------------------------------------------- the capture pipeline triggers it
describe("capture → alert (never blocks or loses a reply)", () => {
  const SIGNING = "s".repeat(40);
  const ENV = { NRR_INBOUND_REPLIES_ENABLED: "true", NRR_INBOUND_SIGNING_SECRET: SIGNING, NRR_INBOUND_DB_SECRET: "d".repeat(40), NRR_REPLY_CAPTURE_ADDRESS: "info@capture.test" };
  const NOW = Date.parse("2026-12-11T12:00:00Z");
  const TOKEN = "0123456789abcdef0123456789abcdef";
  const body = { provider: "make-outlook", message_id: "<r1@mail.test>", received_at: "2026-12-11T11:59:00Z", from: "Alex <alex@customer.test>",
    subject: "Re: Winter service", recipients: [`info+${TOKEN}@capture.test`], text: "Yes please, call me." };
  const req = (b: unknown) => { const raw = JSON.stringify(b); const ts = String(Math.floor(NOW / 1000)); return new Request("http://x/api/inbound/reply", { method: "POST", headers: { "x-nrr-timestamp": ts, "x-nrr-signature": signInbound(SIGNING, ts, raw) }, body: raw }); };
  const db = (data: unknown) => ({ rpc: vi.fn(async () => ({ data, error: null })) });
  const KEY = messageKey("make-outlook", "<r1@mail.test>");

  it("a newly captured routed reply schedules exactly one alert, after the response", async () => {
    const alert = vi.fn(async () => undefined);
    const deferred: (() => Promise<unknown>)[] = [];
    const res = await handleInboundReply(req(body), { env: ENV, now: () => NOW, db: db({ status: "captured", id: MSG.id, message_key: KEY, client_matched: true }) as never, alert, defer: (t) => deferred.push(t) });
    expect(res.status).toBe(200);
    expect(alert).not.toHaveBeenCalled(); // not before the response
    expect(deferred).toHaveLength(1);
    await deferred[0]();
    expect(alert).toHaveBeenCalledTimes(1);
    expect((alert.mock.calls[0] as unknown[])[2]).toEqual({ id: MSG.id, key: KEY });
  });
  it("duplicates, unrouted mail and ignored mail never alert", async () => {
    for (const [data, b] of [
      [{ status: "duplicate", id: MSG.id, message_key: KEY, needs_analysis: false }, body],
      [{ status: "captured", id: MSG.id, message_key: KEY, client_matched: false, routing_warning: "unknown_mailbox" }, body],
      [{}, { ...body, recipients: ["info@capture.test"] }],                // ordinary inbox mail: ignored, nothing stored
      [{}, { ...body, subject: "Automatic reply: Out of office" }],        // auto-reply
    ] as const) {
      const alert = vi.fn(async () => undefined);
      const deferred: (() => Promise<unknown>)[] = [];
      await handleInboundReply(req(b), { env: ENV, now: () => NOW, db: db(data) as never, alert, defer: (t) => deferred.push(t) });
      expect(deferred).toHaveLength(0);
      expect(alert).not.toHaveBeenCalled();
    }
  });
  it("an alert that fails or throws doesn't change the capture result", async () => {
    const alert = vi.fn(async () => { throw new Error("push down"); });
    let run: Promise<unknown> | null = null;
    const res = await handleInboundReply(req(body), { env: ENV, now: () => NOW, db: db({ status: "captured", id: MSG.id, message_key: KEY, client_matched: true }) as never, alert, defer: (t) => { run = t(); } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, status: "captured", id: MSG.id });
    await expect(run).resolves.toBeUndefined();
  });
});

// ------------------------------------------------------------- tapping the notification (the real service worker)
function loadServiceWorker() {
  const listeners: Record<string, (e: unknown) => void> = {};
  const shown: { title: string; options: Record<string, unknown> }[] = [];
  const windows: { url: string; focus: ReturnType<typeof vi.fn>; navigate: ReturnType<typeof vi.fn> }[] = [];
  const openWindow = vi.fn(async () => null);
  const self = {
    addEventListener: (type: string, fn: (e: unknown) => void) => { listeners[type] = fn; },
    location: { origin: "https://nexai-revenue-recovery.vercel.app" },
    registration: { showNotification: vi.fn(async (title: string, options: Record<string, unknown>) => { shown.push({ title, options }); }) },
    clients: { matchAll: vi.fn(async () => windows), openWindow, claim: vi.fn() },
    skipWaiting: vi.fn(),
  };
  runInNewContext(readFileSync("public/sw.js", "utf8"), { self, caches: {}, fetch, URL, console });
  const fire = async (type: string, event: Record<string, unknown>) => {
    let pending: Promise<unknown> = Promise.resolve();
    listeners[type]({ ...event, waitUntil: (p: Promise<unknown>) => { pending = p; } });
    await pending;
  };
  return { fire, shown, windows, openWindow };
}

describe("notification display and tap navigation (Android / installed app)", () => {
  it("shows the title and body with the app icon and Android badge, carrying the reply's path", async () => {
    const sw = loadServiceWorker();
    await sw.fire("push", { data: { json: () => ({ title: TARGETS.title, body: TARGETS.body, url: TARGETS.url, tag: TARGETS.tag }) } });
    expect(sw.shown[0].title).toBe("Nexai Revenue Recovery — New Reply");
    expect(sw.shown[0].options).toMatchObject({ body: TARGETS.body, icon: "/icons/icon-192.png", badge: "/icons/notification-badge-96.png", tag: TARGETS.tag, data: { url: TARGETS.url } });
  });
  it("tapping opens that reply (new window, or the open app navigated to it)", async () => {
    const sw = loadServiceWorker();
    const close = vi.fn();
    await sw.fire("notificationclick", { notification: { close, data: { url: TARGETS.url } } });
    expect(close).toHaveBeenCalled();
    expect(sw.openWindow).toHaveBeenCalledWith(`https://nexai-revenue-recovery.vercel.app${TARGETS.url}`);
    const open = loadServiceWorker();
    const navigate = vi.fn(async () => null);
    const focused = { url: "https://nexai-revenue-recovery.vercel.app/settings", navigate };
    open.windows.push({ url: focused.url, focus: vi.fn(async () => focused), navigate });
    await open.fire("notificationclick", { notification: { close: vi.fn(), data: { url: TARGETS.url } } });
    expect(navigate).toHaveBeenCalledWith(`https://nexai-revenue-recovery.vercel.app${TARGETS.url}`);
    expect(open.openWindow).not.toHaveBeenCalled();
  });
  it("never opens another site from a notification", async () => {
    for (const url of ["https://evil.test/", "//evil.test/x", "javascript:alert(1)", "/\\evil.test"]) {
      const sw = loadServiceWorker();
      await sw.fire("notificationclick", { notification: { close: vi.fn(), data: { url } } });
      expect(sw.openWindow).toHaveBeenCalledWith("https://nexai-revenue-recovery.vercel.app/");
    }
  });
  it("signed out: the tap goes through sign-in and comes back to the same reply", async () => {
    const { safeNextPath } = await import("@/lib/auth/paths");
    expect(safeNextPath(TARGETS.url)).toBe(TARGETS.url);
  });
});

describe("Android / mobile compatibility", () => {
  it("installable standalone app with maskable icons and a monochrome notification badge", async () => {
    const manifest = (await import("@/app/manifest")).default();
    expect(manifest).toMatchObject({ display: "standalone", start_url: "/", scope: "/" });
    expect(manifest.icons?.some((i) => i.purpose === "maskable")).toBe(true);
    expect(readFileSync("public/icons/notification-badge-96.png").length).toBeGreaterThan(0);
  });
  it("names Samsung and Chrome devices sensibly and treats Android Chrome as supported", async () => {
    const { deviceLabel } = await import("@/lib/push/client");
    expect(deviceLabel("Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36")).toBe("Android phone · Samsung Internet");
    expect(deviceLabel("Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36")).toBe("Android phone · Chrome");
  });
});
