import "server-only";
/**
 * Phone alerts for replies captured automatically (NRR 06 → relay → capture).
 *
 * Called AFTER a reply has been stored and routed to a client, outside the
 * capture response (see handleInboundReply), so an alert can never delay,
 * fail or lose a captured reply. There is no signed-in user here: the database
 * functions are gated by the capture secret and decide who is alerted
 * (active owners/admins who can view that client and haven't turned "new
 * customer replies" off) and create ONE event per person per message, so a
 * reprocessed email or a retry never alerts twice.
 *
 * The lock screen shows the client's name only: "A customer has replied to a
 * campaign for <client>. Tap to view." Tapping opens /replies-leads?inbound=<id>.
 * Logs contain counts and status codes only: no endpoints, keys or content.
 */

import { getVapidConfig } from "./config";
import { sendWebPush, type PushSender } from "./sender";
import { safeAppPath, type PushPayload } from "./types";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export interface ReplyAlertDeps { env?: Record<string, string | undefined>; send?: PushSender }

export type ReplyAlertOutcome =
  | { status: "not_configured" | "not_eligible" | "error" }
  | { status: "done"; recipients: number; attempted: number; accepted: number; removed: number; failed: number };

interface Target { event_id: string; subscription_id: string; endpoint: string; p256dh: string; auth_secret: string }

export async function alertCapturedReply(db: Db, dbSecret: string, message: { id: string; key: string }, deps: ReplyAlertDeps = {}): Promise<ReplyAlertOutcome> {
  const vapid = getVapidConfig(deps.env);
  if (!vapid.ok) return { status: "not_configured" };
  try {
    const { data, error } = await db.rpc("nrr_inbound_push_targets", { p_secret: dbSecret, p_message_id: message.id, p_message_key: message.key });
    if (error) {
      console.warn("[reply-alert] targets refused", { code: error.code ?? "unknown" });
      return { status: "error" };
    }
    const d = (data ?? {}) as { status?: string; title?: string; body?: string; url?: string; tag?: string; recipients?: number; targets?: Target[] };
    if (d.status !== "ok") return { status: "not_eligible" };
    const targets = Array.isArray(d.targets) ? d.targets : [];
    const payload: PushPayload = {
      title: String(d.title ?? "Nexai Revenue Recovery — New Reply").slice(0, 120),
      body: String(d.body ?? "A customer has replied to a campaign. Tap to view.").slice(0, 240),
      url: safeAppPath(d.url, "/replies-leads"),
      tag: String(d.tag ?? `reply-${message.id}`).slice(0, 64),
    };
    const send = deps.send ?? sendWebPush;
    const results = await Promise.all(targets.map(async (t) => {
      const r = await send({ id: t.subscription_id, endpoint: t.endpoint, p256dh: t.p256dh, auth_secret: t.auth_secret }, payload, vapid.config)
        .catch(() => ({ ok: false as const, status: null, gone: false, transient: true }));
      return { event_id: t.event_id, subscription_id: t.subscription_id, outcome: r.ok ? "accepted" : r.gone ? "gone" : r.transient ? "transient" : "failed" };
    }));
    if (results.length) {
      const { error: recordError } = await db.rpc("nrr_inbound_push_results", { p_secret: dbSecret, p_results: results });
      if (recordError) console.warn("[reply-alert] results not recorded", { code: recordError.code ?? "unknown" });
    }
    const count = (o: string) => results.filter((x) => x.outcome === o).length;
    const outcome = { status: "done" as const, recipients: Number(d.recipients) || 0, attempted: results.length, accepted: count("accepted"), removed: count("gone"), failed: count("failed") + count("transient") };
    console.info("[reply-alert] delivered", { recipients: outcome.recipients, attempted: outcome.attempted, accepted: outcome.accepted, removed: outcome.removed, failed: outcome.failed });
    return outcome;
  } catch {
    console.warn("[reply-alert] failed");
    return { status: "error" };
  }
}
