import "server-only";
import type { VapidConfig } from "./config";
import { sendWebPush, type PushSender, type StoredSubscription } from "./sender";
import {
  APP_TITLE, DEFAULT_PREFERENCES, GENERIC_BODIES, NOTIFICATION_TYPES, TEST_MESSAGE, chooseAlertType, safeAppPath,
  type EventType, type NotificationPreferences, type NotificationType,
} from "./types";

/*
 * Creates a notification event and delivers it to the owner's devices.
 * Runs AS THE SIGNED-IN OWNER (RLS: owner-only rows). Steps:
 *  1. decide the alert type from the owner's preferences (test alerts always allowed);
 *  2. insert the event; the unique (user_id, event_key) refuses duplicates, so
 *     the same event never alerts twice, even across server instances;
 *  3. send to each enabled device (or the one chosen for a test);
 *  4. remove devices whose subscription has expired (404/410), count failures,
 *     and disable a device after 5 failures in a row.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export interface DispatchInput {
  eventKey: string;
  /** Types this event matches (e.g. a reply that is both new and interested). Use ["test"] for a test. */
  types: EventType[];
  url: string;
  clientId?: string | null;
  entityId?: string | null;
  /** Test only: deliver to this device. */
  subscriptionId?: string;
}

export type DispatchResult =
  | { status: "duplicate" }
  | { status: "disabled_by_preferences" }
  | { status: "no_devices"; eventId: string }
  | { status: "sent" | "failed"; eventId: string; attempted: number; accepted: number; removed: number; failed: number };

export const MAX_CONSECUTIVE_FAILURES = 5;

export async function loadPreferences(db: Db): Promise<NotificationPreferences> {
  const { data } = await db.from("nrr_notification_preferences").select("*").maybeSingle();
  const prefs = { ...DEFAULT_PREFERENCES };
  if (data) for (const t of NOTIFICATION_TYPES) if (typeof data[t] === "boolean") prefs[t] = data[t];
  return prefs;
}

export async function dispatchNotification(
  db: Db, input: DispatchInput, vapid: VapidConfig, send: PushSender = sendWebPush,
): Promise<DispatchResult> {
  const isTest = input.types.includes("test");
  let type: EventType;
  if (isTest) type = "test";
  else {
    const chosen = chooseAlertType(input.types.filter((t): t is NotificationType => t !== "test"), await loadPreferences(db));
    if (!chosen) return { status: "disabled_by_preferences" };
    type = chosen;
  }
  const body = type === "test" ? TEST_MESSAGE : GENERIC_BODIES[type];
  const url = safeAppPath(input.url);

  const { data: event, error: insertError } = await db.from("nrr_notification_events").insert({
    event_key: input.eventKey, type, title: APP_TITLE, body, url, client_id: input.clientId ?? null, entity_id: input.entityId ?? null,
  }).select("id").single();
  if (insertError?.code === "23505") return { status: "duplicate" };
  if (insertError || !event) throw new Error("Couldn't record the notification event.");

  let query = db.from("nrr_push_subscriptions").select("id, endpoint, p256dh, auth_secret, failure_count").eq("enabled", true);
  if (input.subscriptionId) query = query.eq("id", input.subscriptionId);
  const { data: subs, error: subsError } = await query;
  if (subsError) throw new Error("Couldn't load devices.");
  const devices = (subs ?? []) as (StoredSubscription & { failure_count: number })[];
  if (devices.length === 0) {
    await db.from("nrr_notification_events").update({ status: "skipped" }).eq("id", event.id);
    return { status: "no_devices", eventId: event.id };
  }

  const payload = { title: APP_TITLE, body, url, tag: `${type}-${event.id}` };
  let accepted = 0, removed = 0, failed = 0;
  const now = () => new Date().toISOString();
  await Promise.all(devices.map(async (d) => {
    const r = await send(d, payload, vapid);
    if (r.ok) {
      accepted++;
      await db.from("nrr_push_subscriptions").update({ last_success_at: now(), failure_count: 0 }).eq("id", d.id);
    } else if (r.gone) {
      removed++;
      await db.from("nrr_push_subscriptions").delete().eq("id", d.id);
    } else {
      failed++;
      const count = d.failure_count + 1;
      await db.from("nrr_push_subscriptions").update({
        last_failure_at: now(), failure_count: count,
        ...(count >= MAX_CONSECUTIVE_FAILURES && !r.transient ? { enabled: false, disabled_reason: "Push service kept refusing this device" } : {}),
      }).eq("id", d.id);
    }
  }));
  const status = accepted > 0 ? "sent" : "failed";
  await db.from("nrr_notification_events").update({ status, delivered_count: accepted, failed_count: failed + removed }).eq("id", event.id);
  return { status, eventId: event.id, attempted: devices.length, accepted, removed, failed };
}
