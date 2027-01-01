/**
 * Pure mappers from the live workflow tables (nrr_campaigns, nrr_replies,
 * nrr_revenue_entries) to the shapes the dashboard components use.
 */

import { triageFromRow } from "@/lib/replies/triage";
import { readAudienceState } from "@/lib/segmentation/audience";
import type { DemoCampaignDraft, PreparationRecord, BrevoDraftAttempt } from "./demo-campaign-store";
import type { DemoReplyRecord } from "./demo-reply-store";
import { BREVO_DRAFT_SENDER } from "@/lib/campaigns/preparation";
import { LEAD_STATUS_KEYS, REPLY_CATEGORY_KEYS, type LeadStatus, type ReplyCategory } from "@/lib/replies/categories";

const strList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

export interface CampaignRow {
  id: string; client_id: string; analysis_id: string | null; name: string; target_segment: string; campaign_goal: string; brand_tone: string;
  subject_lines: unknown; subject: string; email_body: string; follow_up_email: string; call_to_action: string; warnings: unknown;
  status: "draft" | "archived"; preparation: unknown; brevo_campaign_id: string | null; brevo_campaign_status: string | null;
  brevo_created_at: string | null; brevo_content_fingerprint: string | null; brevo_attempt: unknown; created_at: string; updated_at: string;
  /** Phase 3 column (set by a database trigger when content changes). Absent until that migration is applied. */
  content_edited_at?: string | null;
  /** Phase 6 columns. Absent until that migration is applied. */
  segment_id?: string | null;
  campaign_strategy?: string;
  audience?: unknown;
  /** Reply tracking: random campaign reply reference (NRR-<ref>). */
  reply_ref?: string | null;
  /** The real send state (status stays "draft" in this table even after sending). */
  send_status?: string | null;
  sent_at?: string | null;
}

export function campaignFromRow(row: CampaignRow, clientName: string): DemoCampaignDraft {
  const prep = obj(row.preparation);
  const attempt = obj(row.brevo_attempt);
  return {
    id: row.id,
    status: "draft",
    clientId: row.client_id,
    clientName,
    campaignGoal: row.campaign_goal,
    campaignName: row.name,
    targetSegment: row.target_segment,
    targetSegmentSource: "nrr02",
    subjectLines: strList(row.subject_lines),
    subject: row.subject,
    emailBody: row.email_body,
    followUpEmail: row.follow_up_email,
    callToAction: row.call_to_action,
    warnings: strList(row.warnings),
    approvedOffer: null,
    ctaUrl: null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.content_edited_at !== undefined ? { editedAt: row.content_edited_at } : {}),
    segmentId: row.segment_id ?? null,
    ...(row.campaign_strategy ? { campaignStrategy: row.campaign_strategy } : {}),
    audienceExport: readAudienceState(row.audience).csvExport,
    audienceSync: readAudienceState(row.audience).brevoSync,
    replyRef: row.reply_ref ?? null,
    sendStatus: row.send_status ?? null,
    sentAt: row.sent_at ?? null,
    source: { nrr02CompletedAt: row.created_at, nrr02DurationMs: 0, responseFields: [] },
    preparation: prep && (prep.outcome === "blocked" || prep.outcome === "simulated") ? (prep as unknown as PreparationRecord) : null,
    brevoDraft: row.brevo_campaign_id && row.brevo_created_at
      ? {
          campaignId: row.brevo_campaign_id, campaignName: row.name, status: "draft", sender: BREVO_DRAFT_SENDER, createdAt: row.brevo_created_at,
          contentFingerprint: row.brevo_content_fingerprint ?? "", testMode: true, recipientsAttached: false, sent: false, scheduled: false,
        }
      : null,
    brevoDraftAttempt: attempt && (attempt.state === "uncertain" || attempt.state === "critical") ? (attempt as unknown as BrevoDraftAttempt) : null,
  };
}

export interface ReplyRow {
  id: string; client_id: string; campaign_id: string | null; campaign_name: string; target_segment: string | null; reply_text: string;
  category: string; summary: string; recommended_action: string; warnings: unknown; lead_status: string; note: string;
  status_history: unknown; created_at: string; updated_at: string;
  /** Phase 4 columns: absent until that migration is applied. */
  contact_id?: string | null; source?: string; received_at?: string | null; contact_linked_at?: string | null; campaign_linked_at?: string | null;
  inbound_message_id?: string | null;
}

/**
 * `noteSavedAt`: when the private note was last saved. There's no column for it;
 * it comes from the audit log ('reply_updated' events, the only reply update
 * that isn't a status change or archive).
 */
export function replyFromRow(row: ReplyRow, clientName: string, noteSavedAt: string | null = null): DemoReplyRecord {
  const category = ((REPLY_CATEGORY_KEYS as readonly string[]).includes(row.category) ? row.category : "other") as ReplyCategory;
  const status = ((LEAD_STATUS_KEYS as readonly string[]).includes(row.lead_status) ? row.lead_status : "awaiting_review") as LeadStatus;
  const history = Array.isArray(row.status_history)
    ? (row.status_history as unknown[]).filter((h): h is { status: LeadStatus; at: string } => !!obj(h) && typeof (h as { at?: unknown }).at === "string")
    : [];
  return {
    id: row.id,
    clientId: row.client_id,
    clientName,
    campaignName: row.campaign_name,
    targetSegment: row.target_segment,
    replyText: row.reply_text,
    analysis: { category, summary: row.summary, recommended_action: row.recommended_action, requires_human: true, stop_followups: true, warnings: strList(row.warnings) },
    status,
    note: row.note,
    noteSavedAt: row.note ? noteSavedAt : null,
    history: history.length ? history : [{ status: "awaiting_review", at: row.created_at }],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    meta: { durationMs: 0, completedAt: row.created_at },
    campaignId: row.campaign_id,
    campaignLinkedAt: row.campaign_linked_at ?? null,
    triage: triageFromRow(row as unknown as Record<string, unknown>),
    ...(row.source !== undefined
      ? {
          contactId: row.contact_id ?? null,
          source: row.source === "inbox" ? "inbox" as const : "manual" as const,
          receivedAt: row.received_at ?? null,
          contactLinkedAt: row.contact_linked_at ?? null,
          inboundMessageId: row.inbound_message_id ?? null,
        }
      : {}),
  };
}

/** True when the row came from a database with the Phase 4 update (customer links, lead actions). */
export const hasPhase4Columns = (row: object) => Object.hasOwn(row, "source") && Object.hasOwn(row, "contact_id");

export const PAYMENT_STATUSES = ["pending_verification", "verified", "invoiced", "paid", "cancelled"] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];
export const PAYMENT_STATUS_LABELS: Record<PaymentStatus, string> = {
  pending_verification: "Pending verification",
  verified: "Verified with client",
  invoiced: "Invoiced",
  paid: "Paid",
  cancelled: "Cancelled",
};

export interface RevenueEntry {
  id: string; clientId: string; clientName: string; replyId: string | null; description: string; saleDate: string;
  saleAmountPence: number; commissionRate: number; commissionPence: number; paymentStatus: PaymentStatus;
  dueDate: string | null; paidAt: string | null; notes: string; createdAt: string;
  /** Phase 4 (null before the database update, and for sales recorded without these links). */
  contactId?: string | null; campaignId?: string | null;
  /** When the sale was first counted as verified (set by the database; null for older sales: "not recorded"). */
  verifiedAt?: string | null;
  attributionUpdatedAt?: string | null;
}

export interface RevenueRow {
  id: string; client_id: string; reply_id: string | null; description: string; sale_date: string; sale_amount_pence: number | string;
  commission_rate: number | string; commission_pence: number | string; payment_status: string; due_date: string | null; paid_at: string | null;
  notes: string; created_at: string;
  contact_id?: string | null; campaign_id?: string | null; verified_at?: string | null; attribution_updated_at?: string | null;
}

export function revenueFromRow(row: RevenueRow, clientName: string): RevenueEntry {
  return {
    id: row.id, clientId: row.client_id, clientName, replyId: row.reply_id, description: row.description, saleDate: row.sale_date,
    saleAmountPence: Number(row.sale_amount_pence), commissionRate: Number(row.commission_rate), commissionPence: Number(row.commission_pence),
    paymentStatus: ((PAYMENT_STATUSES as readonly string[]).includes(row.payment_status) ? row.payment_status : "pending_verification") as PaymentStatus,
    dueDate: row.due_date, paidAt: row.paid_at, notes: row.notes, createdAt: row.created_at,
    ...(row.contact_id !== undefined
      ? { contactId: row.contact_id, campaignId: row.campaign_id ?? null, verifiedAt: row.verified_at ?? null, attributionUpdatedAt: row.attribution_updated_at ?? null }
      : {}),
  };
}
