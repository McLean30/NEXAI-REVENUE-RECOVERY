import "server-only";
import { createHash } from "node:crypto";
import { IS_LIVE_MODE } from "@/lib/config";
import { authoriseLiveRequest, type LiveAuth } from "@/lib/integrations/live-auth";
import { getVapidConfig } from "./config";
import { dispatchNotification, loadPreferences } from "./dispatch";
import { BASE64URL_KEY, isAllowedPushEndpoint } from "./endpoints";
import { sendWebPush, type PushSender } from "./sender";
import { NOTIFICATION_TYPES, type NotificationPreferences } from "./types";

/*
 * Push notification API (live mode, owner only). Every endpoint:
 *  - is POST and same-origin, needs a valid owner session within its limits
 *    (authoriseLiveRequest: the same checks as every other live API route);
 *  - runs database work AS THE OWNER, so Row Level Security has the final say;
 *  - never returns or logs a push endpoint or key (devices are identified by id
 *    and by a one-way hash of the endpoint, so a browser can find "this device").
 */

export interface PushDeps {
  auth?: (req: Request) => Promise<LiveAuth>;
  env?: Record<string, string | undefined>;
  send?: PushSender;
  liveMode?: boolean;
}

const NO_STORE = { "cache-control": "no-store" };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });
const fail = (status: number, code: string, message: string, extra: object = {}) => json({ ok: false, code, message, ...extra }, status);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const TEST_LIMIT = 5;
export const TEST_WINDOW_MINUTES = 10;

export function endpointHash(endpoint: string): string {
  return createHash("sha256").update(endpoint).digest("hex");
}

async function begin(req: Request, deps: PushDeps) {
  if (!(deps.liveMode ?? IS_LIVE_MODE)) return { error: fail(404, "live_only", "Push notifications are only available in the live dashboard.") };
  const auth = await (deps.auth ?? authoriseLiveRequest)(req);
  if (!auth.ok) {
    const map = {
      unauthenticated: [401, "Your session has ended. Please sign in again."],
      forbidden: [403, "This account can't manage notifications."],
      read_only: [403, "This account can't manage notifications."],
    } as const;
    const [status, message] = map[auth.reason];
    return { error: fail(status, auth.reason, message) };
  }
  let body: Record<string, unknown> = {};
  try {
    const text = await req.text();
    if (text.length > 8_000) return { error: fail(413, "too_large", "Request too large.") };
    body = text ? JSON.parse(text) : {};
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
  } catch {
    return { error: fail(400, "bad_request", "Invalid request.") };
  }
  return { db: auth.ctx.db, body };
}

function cleanLabel(v: unknown): string {
  const s = typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f<>]/g, "").trim().slice(0, 100) : "";
  return s || "This device";
}

/** Register (or re-register) this browser. A changed subscription for the same endpoint replaces the old keys. */
export async function handleSubscribe(req: Request, deps: PushDeps = {}): Promise<Response> {
  const b = await begin(req, deps);
  if ("error" in b) return b.error!;
  const sub = b.body.subscription as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | undefined;
  const endpoint = sub?.endpoint;
  const p256dh = sub?.keys?.p256dh;
  const auth = sub?.keys?.auth;
  if (!isAllowedPushEndpoint(endpoint)) return fail(400, "unsupported_endpoint", "This browser's push service isn't supported.");
  if (typeof p256dh !== "string" || !BASE64URL_KEY.p256dh.test(p256dh) || typeof auth !== "string" || !BASE64URL_KEY.auth.test(auth)) {
    return fail(400, "bad_request", "Invalid subscription.");
  }
  const { data, error } = await b.db.from("nrr_push_subscriptions").upsert(
    { endpoint, p256dh, auth_secret: auth, device_label: cleanLabel(b.body.device_label), enabled: true, failure_count: 0, disabled_reason: null },
    { onConflict: "endpoint" },
  ).select("id, device_label").single();
  if (error || !data) return fail(500, "not_saved", "This device couldn't be registered. Please try again.");
  return json({ ok: true, device: { id: data.id, label: data.device_label, endpoint_hash: endpointHash(endpoint) } });
}

/** Remove a device: this browser (by its endpoint) or any of the owner's devices (by id). */
export async function handleUnsubscribe(req: Request, deps: PushDeps = {}): Promise<Response> {
  const b = await begin(req, deps);
  if ("error" in b) return b.error!;
  const id = b.body.subscription_id;
  const endpoint = b.body.endpoint;
  let q = b.db.from("nrr_push_subscriptions").delete();
  if (typeof id === "string" && UUID.test(id)) q = q.eq("id", id);
  else if (isAllowedPushEndpoint(endpoint)) q = q.eq("endpoint", endpoint);
  else return fail(400, "bad_request", "Invalid request.");
  const { error } = await q;
  if (error) return fail(500, "not_saved", "The device couldn't be removed. Please try again.");
  return json({ ok: true });
}

/** List devices, or switch one on/off. */
export async function handleDevices(req: Request, deps: PushDeps = {}): Promise<Response> {
  const b = await begin(req, deps);
  if ("error" in b) return b.error!;
  const action = b.body.action ?? "list";
  if (action === "enable" || action === "disable") {
    const id = b.body.subscription_id;
    if (typeof id !== "string" || !UUID.test(id)) return fail(400, "bad_request", "Invalid request.");
    const { error } = await b.db.from("nrr_push_subscriptions").update(
      action === "enable" ? { enabled: true, failure_count: 0, disabled_reason: null } : { enabled: false, disabled_reason: "Turned off in Settings" },
    ).eq("id", id);
    if (error) return fail(500, "not_saved", "The device couldn't be updated.");
  } else if (action !== "list") return fail(400, "bad_request", "Invalid request.");
  const { data, error } = await b.db.from("nrr_push_subscriptions")
    .select("id, endpoint, device_label, enabled, failure_count, disabled_reason, last_success_at, created_at")
    .order("created_at", { ascending: false });
  if (error) return fail(500, "unavailable", "Devices couldn't be loaded.");
  const vapid = getVapidConfig(deps.env);
  return json({
    ok: true,
    configured: vapid.ok,
    devices: (data ?? []).map((d: { id: string; endpoint: string; device_label: string; enabled: boolean; failure_count: number; disabled_reason: string | null; last_success_at: string | null; created_at: string }) => ({
      id: d.id, label: d.device_label, enabled: d.enabled, failure_count: d.failure_count, disabled_reason: d.disabled_reason,
      last_success_at: d.last_success_at, created_at: d.created_at, endpoint_hash: endpointHash(d.endpoint),
    })),
  });
}

/** Read or save the owner's notification preferences. */
export async function handlePreferences(req: Request, deps: PushDeps = {}): Promise<Response> {
  const b = await begin(req, deps);
  if ("error" in b) return b.error!;
  if (b.body.action === "set") {
    const input = b.body.preferences as Record<string, unknown> | undefined;
    if (!input || typeof input !== "object") return fail(400, "bad_request", "Invalid request.");
    const keys = Object.keys(input);
    if (keys.some((k) => !(NOTIFICATION_TYPES as readonly string[]).includes(k)) || keys.some((k) => typeof input[k] !== "boolean")) {
      return fail(400, "bad_request", "Invalid preferences.");
    }
    const current = await loadPreferences(b.db);
    const next: NotificationPreferences = { ...current, ...(input as Partial<NotificationPreferences>) };
    const { error } = await b.db.from("nrr_notification_preferences").upsert(next, { onConflict: "user_id" });
    if (error) return fail(500, "not_saved", "Preferences couldn't be saved.");
    return json({ ok: true, preferences: next });
  }
  return json({ ok: true, preferences: await loadPreferences(b.db) });
}

/** Send a REAL Web Push test notification to one of the owner's devices. */
export async function handleTest(req: Request, deps: PushDeps = {}): Promise<Response> {
  const b = await begin(req, deps);
  if ("error" in b) return b.error!;
  const id = b.body.subscription_id;
  if (typeof id !== "string" || !UUID.test(id)) return fail(400, "no_device", "Choose a subscribed device first.");
  const vapid = getVapidConfig(deps.env);
  if (!vapid.ok) return fail(503, "not_configured", "Push notifications aren't configured on the server yet.", { missing: vapid.missing });

  const { data: device } = await b.db.from("nrr_push_subscriptions").select("id, enabled").eq("id", id).maybeSingle();
  if (!device) return fail(404, "no_device", "That device isn't subscribed any more. Enable notifications on it again.");
  if (!device.enabled) return fail(409, "device_disabled", "Notifications are turned off for that device.");

  // Rate limit, shared by every server instance: count recent test events in the database.
  const since = new Date(Date.now() - TEST_WINDOW_MINUTES * 60_000).toISOString();
  const { count, error: countError } = await b.db.from("nrr_notification_events")
    .select("id", { count: "exact", head: true }).eq("type", "test").gte("created_at", since);
  if (countError) return fail(503, "unavailable", "Couldn't check the test limit. Please try again.");
  if ((count ?? 0) >= TEST_LIMIT) {
    return fail(429, "too_many_requests", `Test limit reached (${TEST_LIMIT} every ${TEST_WINDOW_MINUTES} minutes). Please wait and try again.`);
  }

  const result = await dispatchNotification(
    b.db, { eventKey: `test:${crypto.randomUUID()}`, types: ["test"], url: "/", subscriptionId: id }, vapid.config, deps.send ?? sendWebPush,
  );
  if (result.status === "sent") {
    return json({ ok: true, outcome: "accepted", message: "The push service accepted the notification for delivery." });
  }
  if (result.status === "no_devices") return fail(404, "no_device", "That device isn't subscribed any more. Enable notifications on it again.");
  if (result.status === "failed" && result.removed > 0) {
    return fail(410, "expired", "This device's subscription has expired and was removed. Enable notifications on it again.");
  }
  return fail(502, "push_failed", "The push service didn't accept the notification. Please try again shortly.");
}
