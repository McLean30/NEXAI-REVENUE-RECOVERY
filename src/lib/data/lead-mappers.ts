/**
 * Pure mappers for the Phase 4 tables (lead actions, customer records shown on
 * a lead, captured inbound replies). Browser-safe and unit-tested.
 */

import { LEAD_ACTIVITY_KINDS, type LeadActivity, type LeadActivityKind, type LeadContact, type LeadMarketingState } from "@/lib/replies/lead-types";

export interface LeadActivityRow {
  id: string; reply_id: string; kind: string; occurred_at: string; scheduled_for: string | null; summary: string;
  voided_at: string | null; void_reason: string | null; created_at: string;
}

export function leadActivityFromRow(row: LeadActivityRow): LeadActivity | null {
  if (!(LEAD_ACTIVITY_KINDS as readonly string[]).includes(row.kind)) return null;
  return {
    id: row.id, replyId: row.reply_id, kind: row.kind as LeadActivityKind, occurredAt: row.occurred_at, scheduledFor: row.scheduled_for,
    summary: row.summary, voidedAt: row.voided_at, voidReason: row.void_reason, createdAt: row.created_at,
  };
}

export interface LeadContactRow {
  id: string; client_id: string; email: string | null; phone: string | null; first_name: string | null; last_name: string | null;
  customer_reference: string | null; customer_type: string | null; previous_service: string | null; previous_category: string | null;
  last_purchase_date: string | null; eligibility_status: string; followups_stopped: boolean; opt_out_exercised: boolean | null;
}

/** Suppression always wins over any eligibility status. */
export function marketingState(eligibility: string, suppressionReason: string | null, optOutExercised: boolean | null): LeadMarketingState {
  if (suppressionReason === "unsubscribed") return "unsubscribed";
  if (suppressionReason) return "suppressed";
  if (optOutExercised) return "not_eligible";
  if (eligibility === "verified_eligible") return "eligible";
  if (eligibility === "unknown") return "unknown";
  return "not_eligible";
}

export function leadContactFromRow(row: LeadContactRow, suppressionReason: string | null): LeadContact {
  const name = [row.first_name, row.last_name].filter((s) => s && s.trim()).join(" ").trim();
  return {
    id: row.id, clientId: row.client_id, name: name || null, email: row.email, phone: row.phone,
    customerReference: row.customer_reference, customerType: row.customer_type, previousService: row.previous_service,
    previousCategory: row.previous_category, lastPurchaseDate: row.last_purchase_date,
    marketing: marketingState(row.eligibility_status, suppressionReason, row.opt_out_exercised),
    suppressionReason, followupsStopped: row.followups_stopped,
  };
}

export type InboundMatch = "sender_email" | "none" | "ambiguous";
export type InboundCampaignMatch = "reference" | "subject" | "none" | "ambiguous";

export interface InboundRow {
  id: string; client_id: string | null; received_at: string; subject: string | null; excerpt: string | null; redactions: number;
  contact_id: string | null; campaign_id: string | null; contact_match: string; campaign_match: string; status: string; purge_after: string;
  /** Reply tracking: why a message couldn't be routed (absent before that database update). */
  routing_warning?: string | null;
  captured_at?: string | null;
  /** 'body_unavailable' when the email's text wasn't captured; 'body_repaired' once it was recovered. */
  capture_warning?: string | null;
}

export interface InboundItem {
  id: string; clientId: string | null; receivedAt: string; subject: string | null; excerpt: string | null; redactions: number;
  contactId: string | null; campaignId: string | null; contactMatch: InboundMatch; campaignMatch: InboundCampaignMatch;
  status: "pending_review" | "unmatched"; purgeAfter: string;
  routingWarning?: string | null;
  /** When NRR stored it (used to tell "still being classified" from "classification didn't complete"). */
  capturedAt?: string | null;
  /** The email's text wasn't captured (never shown as the customer's words, never analysed). */
  textUnavailable?: boolean;
}

export function inboundFromRow(r: InboundRow): InboundItem {
  return {
    id: r.id, clientId: r.client_id, receivedAt: r.received_at, subject: r.subject, excerpt: r.excerpt, redactions: r.redactions,
    contactId: r.contact_id, campaignId: r.campaign_id,
    contactMatch: (["sender_email", "none", "ambiguous"].includes(r.contact_match) ? r.contact_match : "none") as InboundMatch,
    campaignMatch: (["reference", "subject", "none", "ambiguous"].includes(r.campaign_match) ? r.campaign_match : "none") as InboundCampaignMatch,
    status: r.status === "unmatched" ? "unmatched" : "pending_review", purgeAfter: r.purge_after,
    routingWarning: r.routing_warning ?? null,
    capturedAt: r.captured_at ?? null,
    textUnavailable: r.capture_warning === "body_unavailable",
  };
}
