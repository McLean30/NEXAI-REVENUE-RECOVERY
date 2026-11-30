/**
 * NRR 04 reply categories and manual lead statuses (browser-safe).
 * Statuses are recorded by a person; none of them triggers anything.
 */

export const REPLY_CATEGORY_KEYS = ["interested", "question", "not_interested", "unsubscribe", "complaint", "other"] as const;
export type ReplyCategory = (typeof REPLY_CATEGORY_KEYS)[number];

export const REPLY_CATEGORY_LABELS: Record<ReplyCategory, string> = {
  interested: "Interested customer",
  question: "Question",
  not_interested: "Not interested",
  unsubscribe: "Unsubscribe request",
  complaint: "Complaint",
  other: "Other",
};

export const LEAD_STATUS_KEYS = ["awaiting_review", "contact_required", "customer_contacted", "appointment_booked", "not_interested", "closed"] as const;
export type LeadStatus = (typeof LEAD_STATUS_KEYS)[number];

export const LEAD_STATUS_LABELS: Record<LeadStatus, string> = {
  awaiting_review: "Awaiting review",
  contact_required: "Contact required",
  customer_contacted: "Customer contacted",
  appointment_booked: "Appointment booked (recorded manually)",
  not_interested: "Not interested",
  closed: "Closed",
};

/** "Not Interested", "not-interested", "NOT_INTERESTED" → not_interested; unknown → null. */
export function normaliseCategory(v: unknown): ReplyCategory | null {
  if (typeof v !== "string") return null;
  const k = v.trim().toLowerCase().replace(/[\s-]+/g, "_");
  return (REPLY_CATEGORY_KEYS as readonly string[]).includes(k) ? (k as ReplyCategory) : null;
}
