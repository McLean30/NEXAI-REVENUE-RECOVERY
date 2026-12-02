import { describe, expect, it, vi } from "vitest";

/*
 * Web Push: VAPID config, endpoint allowlist, alert choice, the dispatcher
 * (preferences, duplicates, expired devices), the sender's protocol options,
 * and the API handlers (auth, validation, rate limit). Push services and the
 * database are mocked; nothing is sent anywhere. Placeholder values only.
 */

const sendNotification = vi.hoisted(() => vi.fn());
vi.mock("web-push", () => ({ default: { sendNotification } }));

import { getVapidConfig } from "@/lib/push/config";
import { isAllowedPushEndpoint } from "@/lib/push/endpoints";
import { chooseAlertType, replyEventTypes, safeAppPath, DEFAULT_PREFERENCES, GENERIC_BODIES, TEST_MESSAGE } from "@/lib/push/types";
import { dispatchNotification, MAX_CONSECUTIVE_FAILURES } from "@/lib/push/dispatch";
import { sendWebPush, type PushSender } from "@/lib/push/sender";
import { notifyCampaignError, notifyReplyAnalysed } from "@/lib/push/events";
import { endpointHash, handleDevices, handlePreferences, handleSubscribe, handleTest, handleUnsubscribe, type PushDeps } from "@/lib/push/handlers";

const PUB = "B".repeat(87);
const PRIV = "p".repeat(43);
const ENV = { NEXT_PUBLIC_VAPID_PUBLIC_KEY: PUB, VAPID_PRIVATE_KEY: PRIV, VAPID_SUBJECT: "mailto:alerts@example.test" };
const VAPID = { publicKey: PUB, privateKey: PRIV, subject: "mailto:alerts@example.test" };
const EP = "https://fcm.googleapis.com/fcm/send/placeholder-token";
const P256 = "B" + "x".repeat(86);
const AUTH = "a".repeat(22);
const DEV = "77777777-7777-4777-8777-777777777777";
const DEV2 = "88888888-8888-4888-8888-888888888888";

// --------------------------------------------------------------------------- fake database
type Row = Record<string, unknown>;
interface Call { table: string; op: string; payload?: unknown; filters: [string, unknown][]; opts?: unknown }
function fakeDb(state: { prefs?: Row | null; subs?: Row[]; insertError?: { code: string } | null; testCount?: number; device?: Row | null } = {}) {
  const calls: Call[] = [];
  const from = (table: string) => {
    const call: Call = { table, op: "select", filters: [] };
    const result = () => {
      calls.push(call);
      if (table === "nrr_notification_preferences" && call.op === "select") return { data: state.prefs ?? null, error: null };
      if (table === "nrr_notification_events" && call.op === "insert") return { data: state.insertError ? null : { id: "event-1" }, error: state.insertError ?? null };
      if (table === "nrr_notification_events" && call.op === "count") return { count: state.testCount ?? 0, error: null };
      if (table === "nrr_push_subscriptions" && call.op === "select") {
        const idFilter = call.filters.find(([k]) => k === "id");
        if (call.opts === "single") return { data: state.device === undefined ? (state.subs ?? [])[0] ?? null : state.device, error: null };
        return { data: (state.subs ?? []).filter((s) => !idFilter || s.id === idFilter[1]), error: null };
      }
      if (table === "nrr_push_subscriptions" && call.op === "upsert") return { data: { id: DEV, device_label: (call.payload as Row).device_label }, error: null };
      return { data: null, error: null };
    };
    const b: Record<string, unknown> = {
      select: (_c?: string, o?: { head?: boolean }) => { if (o?.head) call.op = "count"; return b; },
      insert: (p: unknown) => { call.op = "insert"; call.payload = p; return b; },
      upsert: (p: unknown, o: unknown) => { call.op = "upsert"; call.payload = p; call.opts = o; return b; },
      update: (p: unknown) => { call.op = "update"; call.payload = p; return b; },
      delete: () => { call.op = "delete"; return b; },
      eq: (k: string, v: unknown) => { call.filters.push([k, v]); return b; },
      gte: (k: string, v: unknown) => { call.filters.push([k, v]); return b; },
      order: () => b,
      maybeSingle: async () => { call.opts = "single"; return result(); },
      single: async () => result(),
      then: (res: (r: unknown) => unknown) => Promise.resolve(result()).then(res),
    };
    return b;
  };
  return { db: { from }, calls };
}
const sub = (over: Row = {}) => ({ id: DEV, endpoint: EP, p256dh: P256, auth_secret: AUTH, failure_count: 0, enabled: true, ...over });

// --------------------------------------------------------------------------- config & validation
describe("VAPID configuration", () => {
  it("accepts a complete, well-formed configuration", () => {
    expect(getVapidConfig(ENV)).toEqual({ ok: true, config: VAPID });
  });
  it("reports every missing or malformed value by name (never the value)", () => {
    expect(getVapidConfig({})).toEqual({ ok: false, missing: ["NEXT_PUBLIC_VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"] });
    expect(getVapidConfig({ ...ENV, VAPID_PRIVATE_KEY: "short", VAPID_SUBJECT: "not-a-contact" })).toEqual({ ok: false, missing: ["VAPID_PRIVATE_KEY", "VAPID_SUBJECT"] });
  });
});

describe("push endpoint allowlist (prevents server-side request forgery)", () => {
  it.each([
    "https://fcm.googleapis.com/fcm/send/abc", "https://web.push.apple.com/QH4x", "https://api.push.apple.com/x",
    "https://updates.push.services.mozilla.com/wpush/v2/x", "https://wns2-db5p.notify.windows.com/w/?token=x",
  ])("accepts %s", (u) => expect(isAllowedPushEndpoint(u)).toBe(true));
  it.each([
    "http://fcm.googleapis.com/fcm/send/abc", "https://fcm.googleapis.com.evil.example/x", "https://evil.example/fcm.googleapis.com",
    "https://user:pw@fcm.googleapis.com/x", "https://fcm.googleapis.com:8443/x", "https://127.0.0.1/x", "https://localhost/x", "not a url", 42,
  ])("refuses %s", (u) => expect(isAllowedPushEndpoint(u)).toBe(false));
});

describe("alert choice and privacy", () => {
  it("picks the most specific enabled type, and respects disabled types", () => {
    expect(chooseAlertType(["new_reply", "interested_lead"], DEFAULT_PREFERENCES)).toBe("interested_lead");
    expect(chooseAlertType(["new_reply", "interested_lead"], { ...DEFAULT_PREFERENCES, interested_lead: false })).toBe("new_reply");
    expect(chooseAlertType(["new_reply", "interested_lead"], { ...DEFAULT_PREFERENCES, interested_lead: false, new_reply: false })).toBeNull();
    expect(chooseAlertType(["campaign_error"], { ...DEFAULT_PREFERENCES, campaign_error: false })).toBeNull();
  });
  it("classifies replies by category, and detects callback requests", () => {
    expect(replyEventTypes({ category: "interested", replyText: "Yes please" })).toEqual(["new_reply", "interested_lead"]);
    expect(replyEventTypes({ category: "complaint", replyText: "Not happy" })).toEqual(["new_reply", "unsubscribe_complaint"]);
    expect(replyEventTypes({ category: "question", replyText: "Could you call me back tomorrow?" })).toContain("callback_request");
    expect(replyEventTypes({ category: "other", replyText: "Recall the last visit" })).toEqual(["new_reply"]);
  });
  it("only allows in-app paths to be opened", () => {
    expect(safeAppPath("/replies-leads?reply=1")).toBe("/replies-leads?reply=1");
    for (const bad of ["https://evil.example", "//evil.example", "/\\evil", "javascript:alert(1)", "/x\ny", 5]) expect(safeAppPath(bad)).toBe("/");
  });
});

// --------------------------------------------------------------------------- dispatcher
describe("dispatchNotification", () => {
  const ok: PushSender = vi.fn(async () => ({ ok: true as const, status: 201 }));

  it("sends the generic text to every enabled device and records success", async () => {
    const send = vi.fn(ok);
    const { db, calls } = fakeDb({ subs: [sub(), sub({ id: DEV2, endpoint: EP + "2" })] });
    const r = await dispatchNotification(db, { eventKey: "reply:abc", types: ["new_reply", "interested_lead"], url: "/replies-leads?reply=abc" }, VAPID, send);
    expect(r).toMatchObject({ status: "sent", attempted: 2, accepted: 2 });
    const payload = send.mock.calls[0][1];
    expect(payload).toMatchObject({ title: "Nexai Revenue Recovery", body: GENERIC_BODIES.interested_lead, url: "/replies-leads?reply=abc" });
    expect(calls.find((c) => c.op === "insert")!.payload).toMatchObject({ event_key: "reply:abc", type: "interested_lead" });
    expect(calls.filter((c) => c.op === "update" && c.table === "nrr_push_subscriptions")).toHaveLength(2);
  });

  it("sends nothing (and records nothing) when the owner disabled every matching type", async () => {
    const send = vi.fn(ok);
    const { db, calls } = fakeDb({ prefs: { ...DEFAULT_PREFERENCES, new_reply: false, interested_lead: false }, subs: [sub()] });
    expect(await dispatchNotification(db, { eventKey: "reply:abc", types: ["new_reply", "interested_lead"], url: "/" }, VAPID, send)).toEqual({ status: "disabled_by_preferences" });
    expect(send).not.toHaveBeenCalled();
    expect(calls.some((c) => c.op === "insert")).toBe(false);
  });

  it("never sends the same event twice (database duplicate key)", async () => {
    const send = vi.fn(ok);
    const { db } = fakeDb({ insertError: { code: "23505" }, subs: [sub()] });
    expect(await dispatchNotification(db, { eventKey: "reply:abc", types: ["new_reply"], url: "/" }, VAPID, send)).toEqual({ status: "duplicate" });
    expect(send).not.toHaveBeenCalled();
  });

  it("removes a device whose subscription has expired (404/410)", async () => {
    const { db, calls } = fakeDb({ subs: [sub()] });
    const r = await dispatchNotification(db, { eventKey: "test:x", types: ["test"], url: "/" }, VAPID, async () => ({ ok: false, status: 410, gone: true, transient: false }));
    expect(r).toMatchObject({ status: "failed", removed: 1 });
    expect(calls.some((c) => c.op === "delete" && c.table === "nrr_push_subscriptions")).toBe(true);
  });

  it("counts failures and turns a device off after repeated permanent failures", async () => {
    const { db, calls } = fakeDb({ subs: [sub({ failure_count: MAX_CONSECUTIVE_FAILURES - 1 })] });
    await dispatchNotification(db, { eventKey: "test:y", types: ["test"], url: "/" }, VAPID, async () => ({ ok: false, status: 403, gone: false, transient: false }));
    expect(calls.find((c) => c.op === "update" && c.table === "nrr_push_subscriptions")!.payload).toMatchObject({ failure_count: MAX_CONSECUTIVE_FAILURES, enabled: false });
  });

  it("keeps a device through temporary push-service problems", async () => {
    const { db, calls } = fakeDb({ subs: [sub({ failure_count: 10 })] });
    await dispatchNotification(db, { eventKey: "test:z", types: ["test"], url: "/" }, VAPID, async () => ({ ok: false, status: 503, gone: false, transient: true }));
    expect(calls.find((c) => c.op === "update" && c.table === "nrr_push_subscriptions")!.payload).not.toHaveProperty("enabled");
  });

  it("marks the event skipped when no device is subscribed", async () => {
    const send = vi.fn(ok);
    const { db } = fakeDb({ subs: [] });
    expect(await dispatchNotification(db, { eventKey: "test:n", types: ["test"], url: "/" }, VAPID, send)).toMatchObject({ status: "no_devices" });
    expect(send).not.toHaveBeenCalled();
  });
});

// --------------------------------------------------------------------------- sender (real web-push call shape)
describe("sendWebPush", () => {
  it("encrypts for the device and signs with VAPID via web-push", async () => {
    sendNotification.mockResolvedValueOnce({ statusCode: 201 });
    const r = await sendWebPush({ id: DEV, endpoint: EP, p256dh: P256, auth_secret: AUTH }, { title: "T", body: TEST_MESSAGE, url: "/", tag: "test-1" }, VAPID);
    expect(r).toEqual({ ok: true, status: 201 });
    const [subscription, payload, options] = sendNotification.mock.calls[0];
    expect(subscription).toEqual({ endpoint: EP, keys: { p256dh: P256, auth: AUTH } });
    expect(JSON.parse(payload)).toEqual({ title: "T", body: TEST_MESSAGE, url: "/", tag: "test-1" });
    expect(options).toMatchObject({ vapidDetails: VAPID, urgency: "high", TTL: 86400 });
  });
  it.each([[410, true, false], [404, true, false], [500, false, true], [429, false, true], [400, false, false]])(
    "maps push-service status %i (gone=%s, transient=%s)", async (statusCode, gone, transient) => {
      sendNotification.mockRejectedValueOnce(Object.assign(new Error("push failed"), { statusCode }));
      expect(await sendWebPush(sub(), { title: "T", body: "B", url: "/", tag: "t" }, VAPID)).toEqual({ ok: false, status: statusCode, gone, transient });
    });
  it("treats a network failure as temporary", async () => {
    sendNotification.mockRejectedValueOnce(new Error("ECONNRESET"));
    expect(await sendWebPush(sub(), { title: "T", body: "B", url: "/", tag: "t" }, VAPID)).toEqual({ ok: false, status: null, gone: false, transient: true });
  });
});

// --------------------------------------------------------------------------- events (Part 6)
describe("notification events", () => {
  it("records no alert for replies the owner pasted in", async () => {
    const { db, calls } = fakeDb({ subs: [sub()] });
    expect(await notifyReplyAnalysed(db, { id: "r1", clientId: "c1", category: "interested", replyText: "Yes" }, "manual", ENV)).toEqual({ status: "skipped_manual" });
    expect(calls).toHaveLength(0);
  });
  it("inbox replies: one event per reply, generic text, deep link to the reply, never the reply text", async () => {
    sendNotification.mockResolvedValue({ statusCode: 201 });
    const { db, calls } = fakeDb({ subs: [sub()] });
    const r = await notifyReplyAnalysed(db, { id: "11111111-1111-4111-8111-111111111111", clientId: "c1", category: "interested", replyText: "Please call me on Tuesday, Jo" }, "inbox", ENV);
    expect(r).toMatchObject({ status: "sent" });
    const event = calls.find((c) => c.op === "insert")!.payload as Row;
    expect(event).toMatchObject({ event_key: "reply:11111111-1111-4111-8111-111111111111", url: "/replies-leads?reply=11111111-1111-4111-8111-111111111111" });
    expect(JSON.stringify(sendNotification.mock.calls.at(-1)![1])).not.toMatch(/Tuesday|Jo\b/);
    sendNotification.mockReset();
  });
  it("does nothing when push isn't configured", async () => {
    const { db, calls } = fakeDb();
    expect(await notifyCampaignError(db, { campaignId: "c", clientId: "x", attemptAt: "2026-12-02T10:00:00Z" }, {})).toEqual({ status: "not_configured" });
    expect(calls).toHaveLength(0);
  });
});

// --------------------------------------------------------------------------- API handlers
const authOk = (db: unknown): PushDeps["auth"] => async () => ({ ok: true, ctx: { userId: "owner", role: "owner", db } });
const req = (body: unknown) => new Request("https://dash.test/api/push/x", { method: "POST", headers: { "content-type": "application/json", origin: "https://dash.test" }, body: JSON.stringify(body) });
const deps = (db: unknown, extra: Partial<PushDeps> = {}): PushDeps => ({ auth: authOk(db), env: ENV, liveMode: true, ...extra });

describe("push API: access", () => {
  it.each([["unauthenticated", 401], ["forbidden", 403], ["read_only", 403]] as const)("refuses %s requests before touching the database", async (reason, status) => {
    const { db, calls } = fakeDb({ subs: [sub()] });
    for (const h of [handleSubscribe, handleUnsubscribe, handleDevices, handlePreferences, handleTest]) {
      const r = await h(req({ subscription_id: DEV }), { ...deps(db), auth: async () => ({ ok: false, reason }) });
      expect(r.status).toBe(status);
    }
    expect(calls).toHaveLength(0);
  });
  it("is unavailable in demo mode", async () => {
    const r = await handleTest(req({}), { ...deps(fakeDb().db), liveMode: false });
    expect(r.status).toBe(404);
  });
});

describe("push API: devices", () => {
  it("registers a device, replacing any older subscription for the same endpoint", async () => {
    const { db, calls } = fakeDb();
    const r = await handleSubscribe(req({ subscription: { endpoint: EP, keys: { p256dh: P256, auth: AUTH } }, device_label: "iPhone · Safari<script>" }), deps(db));
    expect(await r.json()).toMatchObject({ ok: true, device: { id: DEV, endpoint_hash: endpointHash(EP) } });
    const up = calls.find((c) => c.op === "upsert")!;
    expect(up.opts).toEqual({ onConflict: "endpoint" });
    expect(up.payload).toMatchObject({ endpoint: EP, p256dh: P256, auth_secret: AUTH, device_label: "iPhone · Safariscript", enabled: true });
  });
  it("refuses endpoints that aren't real push services, and malformed keys", async () => {
    const { db, calls } = fakeDb();
    expect((await handleSubscribe(req({ subscription: { endpoint: "https://evil.example/x", keys: { p256dh: P256, auth: AUTH } } }), deps(db))).status).toBe(400);
    expect((await handleSubscribe(req({ subscription: { endpoint: EP, keys: { p256dh: "short", auth: AUTH } } }), deps(db))).status).toBe(400);
    expect(calls).toHaveLength(0);
  });
  it("lists devices with an endpoint hash, never the endpoint or keys", async () => {
    const { db } = fakeDb({ subs: [sub({ device_label: "iPhone", created_at: "2026-12-02T10:00:00Z" })] });
    const text = await (await handleDevices(req({ action: "list" }), deps(db))).text();
    expect(text).toContain(endpointHash(EP));
    expect(text).not.toContain(EP);
    expect(text).not.toContain(AUTH);
    expect(JSON.parse(text)).toMatchObject({ ok: true, configured: true });
  });
  it("removes this device by its endpoint, or any device by id", async () => {
    const a = fakeDb();
    expect((await handleUnsubscribe(req({ endpoint: EP }), deps(a.db))).status).toBe(200);
    expect(a.calls[0]).toMatchObject({ op: "delete", filters: [["endpoint", EP]] });
    const b = fakeDb();
    expect((await handleUnsubscribe(req({ subscription_id: DEV }), deps(b.db))).status).toBe(200);
    expect(b.calls[0]).toMatchObject({ op: "delete", filters: [["id", DEV]] });
    expect((await handleUnsubscribe(req({ endpoint: "https://evil.example/x" }), deps(fakeDb().db))).status).toBe(400);
  });
});

describe("push API: preferences", () => {
  it("saves known on/off preferences only", async () => {
    const { db, calls } = fakeDb();
    const r = await handlePreferences(req({ action: "set", preferences: { interested_lead: false } }), deps(db));
    expect(await r.json()).toMatchObject({ ok: true, preferences: { interested_lead: false, new_reply: true } });
    expect(calls.find((c) => c.op === "upsert")!.opts).toEqual({ onConflict: "user_id" });
    expect((await handlePreferences(req({ action: "set", preferences: { send_emails: true } }), deps(fakeDb().db))).status).toBe(400);
    expect((await handlePreferences(req({ action: "set", preferences: { new_reply: "yes" } }), deps(fakeDb().db))).status).toBe(400);
  });
});

describe("push API: Send Test Notification", () => {
  it("sends a real Web Push message with the agreed text and dashboard link", async () => {
    const send = vi.fn<PushSender>(async () => ({ ok: true, status: 201 }));
    const { db } = fakeDb({ subs: [sub()] });
    const r = await handleTest(req({ subscription_id: DEV }), deps(db, { send }));
    expect(await r.json()).toMatchObject({ ok: true, outcome: "accepted" });
    expect(send.mock.calls[0][1]).toMatchObject({ title: "Nexai Revenue Recovery", body: "Test notification successful! Your Nexai app is ready to receive alerts.", url: "/" });
    expect(send.mock.calls[0][2]).toEqual(VAPID);
  });
  it("explains a missing VAPID configuration, naming only the variables", async () => {
    const r = await handleTest(req({ subscription_id: DEV }), deps(fakeDb({ subs: [sub()] }).db, { env: { VAPID_SUBJECT: "mailto:a@example.test" } }));
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ code: "not_configured", missing: ["NEXT_PUBLIC_VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY"] });
  });
  it("needs a subscribed, enabled device", async () => {
    expect((await handleTest(req({}), deps(fakeDb().db))).status).toBe(400);
    expect((await handleTest(req({ subscription_id: DEV }), deps(fakeDb({ device: null }).db))).status).toBe(404);
    expect((await handleTest(req({ subscription_id: DEV }), deps(fakeDb({ device: sub({ enabled: false }) }).db))).status).toBe(409);
  });
  it("is rate limited using the shared database count (5 per 10 minutes)", async () => {
    const send = vi.fn<PushSender>();
    const r = await handleTest(req({ subscription_id: DEV }), deps(fakeDb({ subs: [sub()], testCount: 5 }).db, { send }));
    expect(r.status).toBe(429);
    expect(send).not.toHaveBeenCalled();
  });
  it("reports an expired subscription and removes it", async () => {
    const r = await handleTest(req({ subscription_id: DEV }), deps(fakeDb({ subs: [sub()] }).db, { send: async () => ({ ok: false, status: 410, gone: true, transient: false }) }));
    expect(r.status).toBe(410);
    expect(await r.json()).toMatchObject({ code: "expired" });
  });
  it("reports a push-service refusal honestly", async () => {
    const r = await handleTest(req({ subscription_id: DEV }), deps(fakeDb({ subs: [sub()] }).db, { send: async () => ({ ok: false, status: 503, gone: false, transient: true }) }));
    expect(r.status).toBe(502);
  });
});
