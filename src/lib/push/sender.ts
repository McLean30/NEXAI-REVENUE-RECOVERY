import "server-only";
import type { Agent } from "node:https";
import webpush from "web-push";
import type { VapidConfig } from "./config";
import type { PushPayload } from "./types";

/**
 * Sends ONE Web Push message to a browser push service (Apple, Google, Mozilla,
 * Microsoft) using the standard protocol: the payload is encrypted for the
 * device (RFC 8291) and the request is signed with our VAPID key (RFC 8292).
 * Never logs the endpoint or keys.
 */

export interface StoredSubscription { id: string; endpoint: string; p256dh: string; auth_secret: string }

export type SendResult =
  | { ok: true; status: number }
  | { ok: false; status: number | null; gone: boolean; transient: boolean };

export type PushSender = (sub: StoredSubscription, payload: PushPayload, vapid: VapidConfig) => Promise<SendResult>;

/** `transport.agent` exists for tests against a local stand-in push service; production never passes it. */
export const sendWebPush = async (sub: StoredSubscription, payload: PushPayload, vapid: VapidConfig, transport: { agent?: Agent } = {}): Promise<SendResult> => {
  try {
    const res = await webpush.sendNotification(
      { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth_secret } },
      JSON.stringify(payload),
      {
        vapidDetails: { subject: vapid.subject, publicKey: vapid.publicKey, privateKey: vapid.privateKey },
        TTL: 60 * 60 * 24, // keep for up to a day if the device is offline
        urgency: "high",
        topic: payload.tag.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32) || undefined,
        timeout: 10_000,
        ...(transport.agent ? { agent: transport.agent } : {}),
      },
    );
    return { ok: true, status: res.statusCode };
  } catch (e) {
    const status = typeof (e as { statusCode?: unknown }).statusCode === "number" ? (e as { statusCode: number }).statusCode : null;
    // 404/410: the subscription no longer exists. 429/5xx/network: try again later.
    return { ok: false, status, gone: status === 404 || status === 410, transient: status === null || status === 429 || status >= 500 };
  }
};
