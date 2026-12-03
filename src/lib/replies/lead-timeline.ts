/**
 * A lead's history in time order, built only from recorded facts: when the
 * customer replied (if known), when NRR 04 analysed it, each status change,
 * each link change, each action a person recorded, and the latest note save.
 * Pure and browser-safe.
 */

import type { DemoReplyRecord } from "@/lib/data/demo-reply-store";
import { formatDateTime } from "@/lib/format";
import { LEAD_STATUS_LABELS } from "./categories";
import { LEAD_ACTIVITY_LABELS, type LeadActivity } from "./lead-types";

export type TimelineKind = "received" | "analysed" | "status" | "contact_linked" | "campaign_linked" | "action" | "note";

export interface TimelineEntry {
  key: string;
  at: string;
  kind: TimelineKind;
  title: string;
  detail?: string;
  voided?: { at: string; reason: string };
}

export function buildLeadTimeline(r: DemoReplyRecord): TimelineEntry[] {
  const out: TimelineEntry[] = [];
  if (r.receivedAt) {
    out.push({ key: "received", at: r.receivedAt, kind: "received", title: r.source === "inbox" ? "Customer replied (captured from the inbox)" : "Customer replied (date entered by you)" });
  }
  out.push({ key: "analysed", at: r.createdAt, kind: "analysed", title: "Reply analysed by NRR 04", detail: `Lead status: ${LEAD_STATUS_LABELS[r.history[0]?.status ?? "awaiting_review"]}` });
  r.history.slice(1).forEach((h, i) => out.push({ key: `status-${i}`, at: h.at, kind: "status", title: `Status changed to ${LEAD_STATUS_LABELS[h.status]}` }));
  if (r.contactId && r.contactLinkedAt) out.push({ key: "contact", at: r.contactLinkedAt, kind: "contact_linked", title: "Linked to a customer record" });
  if (r.campaignId && r.campaignLinkedAt) out.push({ key: "campaign", at: r.campaignLinkedAt, kind: "campaign_linked", title: "Linked to a campaign" });
  for (const a of (r.activities ?? []) as LeadActivity[]) {
    out.push({
      key: `action-${a.id}`, at: a.occurredAt, kind: "action", title: LEAD_ACTIVITY_LABELS[a.kind],
      detail: a.summary + (a.scheduledFor ? ` (appointment ${formatDateTime(a.scheduledFor)})` : ""),
      ...(a.voidedAt ? { voided: { at: a.voidedAt, reason: a.voidReason ?? "" } } : {}),
    });
  }
  if (r.note && r.noteSavedAt) out.push({ key: "note", at: r.noteSavedAt, kind: "note", title: "Private note saved" });
  // Stable order: by time, then by the order above for identical times.
  return out.map((e, i) => ({ e, i })).sort((a, b) => a.e.at.localeCompare(b.e.at) || a.i - b.i).map(({ e }) => e);
}

/** Normalised reply text for duplicate detection (case, spacing and punctuation runs ignored). */
export function replyFingerprint(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").replace(/[^\p{L}\p{N} ]+/gu, "").trim();
}

/** An earlier reply for the same client with the same text, if any. */
export function findDuplicateReply<T extends Pick<DemoReplyRecord, "clientId" | "replyText">>(replies: T[], clientId: string, text: string): T | null {
  const fp = replyFingerprint(text);
  if (!fp) return null;
  return replies.find((r) => r.clientId === clientId && replyFingerprint(r.replyText) === fp) ?? null;
}
