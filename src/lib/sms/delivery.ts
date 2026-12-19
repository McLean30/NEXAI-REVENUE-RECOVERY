/**
 * SMS delivery statuses and how events combine.
 *
 * Events arrive late, twice, or out of order (a "sent" after a "delivered").
 * The stored status only ever moves forward through the ranking below, and a
 * final status (delivered, failed, expired, rejected) is never replaced by a
 * lower one. Acceptance by the gateway is NOT delivery.
 */

export const SMS_DELIVERY_STATUSES = [
  "queued", "accepted", "sent", "delivered", "failed", "expired", "rejected", "unknown", "uncertain",
] as const;
export type SmsDeliveryStatus = (typeof SMS_DELIVERY_STATUSES)[number];

export const DELIVERY_LABELS: Record<SmsDeliveryStatus, string> = {
  queued: "Queued",
  accepted: "Accepted by the phone gateway (not yet delivered)",
  sent: "Sent from the phone",
  delivered: "Delivered",
  failed: "Failed",
  expired: "Expired",
  rejected: "Rejected",
  unknown: "Unknown",
  uncertain: "Uncertain — do not resend automatically",
};

/** Higher = further along. Final statuses share the top rank so one never overrides another. */
const RANK: Record<SmsDeliveryStatus, number> = {
  unknown: 0, uncertain: 1, queued: 2, accepted: 3, sent: 4, delivered: 10, failed: 10, expired: 10, rejected: 10,
};

export const FINAL_STATUSES: ReadonlySet<SmsDeliveryStatus> = new Set(["delivered", "failed", "expired", "rejected"]);

/** Map a gateway's wording onto our statuses. Anything unrecognised is "unknown", never guessed. */
export function normaliseDeliveryStatus(raw: unknown): SmsDeliveryStatus {
  const v = String(raw ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if ((SMS_DELIVERY_STATUSES as readonly string[]).includes(v)) return v as SmsDeliveryStatus;
  if (["pending", "scheduled", "waiting"].includes(v)) return "queued";
  if (["received", "submitted", "accepted_by_gateway"].includes(v)) return "accepted";
  if (["dispatched", "sending", "sent_to_carrier"].includes(v)) return "sent";
  if (["delivered_to_handset", "success", "succeeded"].includes(v)) return "delivered";
  if (["error", "undelivered", "undeliverable", "send_failed"].includes(v)) return "failed";
  if (["timeout", "timed_out", "ttl_expired"].includes(v)) return "expired";
  if (["blocked", "refused", "denied", "invalid_number"].includes(v)) return "rejected";
  return "unknown";
}

/**
 * Combine the current stored status with an incoming event.
 * Returns the status to store and whether the event changed anything.
 */
export function mergeDeliveryStatus(current: SmsDeliveryStatus, incoming: SmsDeliveryStatus): { status: SmsDeliveryStatus; changed: boolean } {
  if (current === incoming) return { status: current, changed: false };
  if (FINAL_STATUSES.has(current)) return { status: current, changed: false };
  if (RANK[incoming] > RANK[current]) return { status: incoming, changed: true };
  // "uncertain" can only be cleared by real evidence (a higher-ranked status), never by "unknown".
  return { status: current, changed: false };
}

export interface DeliveryEvent {
  event_id: string;
  status: SmsDeliveryStatus;
  occurred_at: string;
}

/** Apply events in any order, ignoring repeats of the same event id. */
export function applyDeliveryEvents(initial: SmsDeliveryStatus, events: DeliveryEvent[]): { status: SmsDeliveryStatus; applied: string[]; ignored: string[] } {
  const seen = new Set<string>();
  let status = initial;
  const applied: string[] = [];
  const ignored: string[] = [];
  for (const e of events) {
    if (seen.has(e.event_id)) { ignored.push(e.event_id); continue; }
    seen.add(e.event_id);
    const r = mergeDeliveryStatus(status, e.status);
    if (r.changed) { status = r.status; applied.push(e.event_id); } else ignored.push(e.event_id);
  }
  return { status, applied, ignored };
}

export interface DeliveryCounts {
  total: number;
  delivered: number;
  failed: number;
  pending: number;
  uncertain: number;
  /** Delivered / (delivered + failed + expired + rejected); null when nothing has a final status. */
  deliveryRate: number | null;
}

export function summariseDelivery(statuses: SmsDeliveryStatus[]): DeliveryCounts {
  const c = { total: statuses.length, delivered: 0, failed: 0, pending: 0, uncertain: 0 };
  let finals = 0;
  for (const s of statuses) {
    if (s === "delivered") c.delivered++;
    else if (s === "failed" || s === "expired" || s === "rejected") c.failed++;
    else if (s === "uncertain" || s === "unknown") c.uncertain++;
    else c.pending++;
    if (FINAL_STATUSES.has(s)) finals++;
  }
  return { ...c, deliveryRate: finals === 0 ? null : c.delivered / finals };
}
