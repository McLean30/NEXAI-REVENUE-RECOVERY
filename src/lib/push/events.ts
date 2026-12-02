import "server-only";
import { getVapidConfig } from "./config";
import { dispatchNotification, type DispatchResult } from "./dispatch";
import { replyEventTypes } from "./types";

/*
 * Notification events (Milestone 9 groundwork for customer-reply alerts).
 *
 * Planned flow: customer replies → an authorised inbox integration captures the
 * reply (NOT BUILT YET) → the reply is stored against client/campaign/contact →
 * NRR 04 analyses it → notifyReplyAnalysed(…, "inbox") → push to the owner's
 * devices → tapping opens /replies-leads?reply=<id> (sign-in still required).
 *
 * Today replies only arrive by the owner pasting them in (source "manual"),
 * so no alert is sent for them: the owner is already looking at the reply.
 * The inbox integration will need a server-side context for the owner; that
 * is a separate, reviewed change.
 *
 * Alerts never contain the reply text, names or email addresses: only the
 * generic texts in types.ts. Failures here never break the calling request.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;
export type ReplySource = "manual" | "inbox";
export type EventOutcome = DispatchResult | { status: "skipped_manual" } | { status: "not_configured" } | { status: "error" };

export async function notifyReplyAnalysed(
  db: Db, reply: { id: string; clientId: string; category: string; replyText: string }, source: ReplySource,
  env: Record<string, string | undefined> = process.env,
): Promise<EventOutcome> {
  if (source === "manual") return { status: "skipped_manual" };
  const vapid = getVapidConfig(env);
  if (!vapid.ok) return { status: "not_configured" };
  try {
    return await dispatchNotification(db, {
      eventKey: `reply:${reply.id}`, types: replyEventTypes(reply), url: `/replies-leads?reply=${encodeURIComponent(reply.id)}`,
      clientId: reply.clientId, entityId: reply.id,
    }, vapid.config);
  } catch {
    return { status: "error" };
  }
}

/** An important campaign error (e.g. an uncertain Brevo draft outcome). One alert per campaign attempt. */
export async function notifyCampaignError(
  db: Db, e: { campaignId: string; clientId: string; attemptAt: string },
  env: Record<string, string | undefined> = process.env,
): Promise<EventOutcome> {
  const vapid = getVapidConfig(env);
  if (!vapid.ok) return { status: "not_configured" };
  try {
    return await dispatchNotification(db, {
      eventKey: `campaign_error:${e.campaignId}:${e.attemptAt.replace(/[^0-9A-Za-z]/g, "")}`, types: ["campaign_error"],
      url: `/campaign-studio?draft=${encodeURIComponent(e.campaignId)}`, clientId: e.clientId, entityId: e.campaignId,
    }, vapid.config);
  } catch {
    return { status: "error" };
  }
}
