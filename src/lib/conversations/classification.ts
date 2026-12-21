/**
 * The 14 reply classifications (Build 1 unified inbox) and their mapping to the
 * six NRR 04 categories. This mirrors nrr_private.category_for in the database;
 * tests/conversations-classification.test.ts keeps the two in step.
 */
export const CLASSIFICATIONS = [
  "interested", "quotation_requested", "callback_requested", "appointment_requested", "customer_question",
  "objection", "interested_later", "existing_customer_support", "not_interested", "opt_out", "complaint",
  "potential_safety_emergency", "unclear", "manual_review_required",
] as const;
export type Classification = (typeof CLASSIFICATIONS)[number];

export type Nrr04Category = "interested" | "question" | "not_interested" | "unsubscribe" | "complaint" | "other";

export const NRR04_CATEGORY: Record<Classification, Nrr04Category> = {
  interested: "interested", quotation_requested: "interested", callback_requested: "interested", appointment_requested: "interested", interested_later: "interested",
  customer_question: "question", existing_customer_support: "question",
  not_interested: "not_interested", objection: "not_interested",
  opt_out: "unsubscribe", complaint: "complaint",
  potential_safety_emergency: "other", unclear: "other", manual_review_required: "other",
};

export const CLASSIFICATION_LABELS: Record<Classification, string> = {
  interested: "Interested", quotation_requested: "Wants a price", callback_requested: "Wants a call back", appointment_requested: "Wants an appointment",
  customer_question: "Question", objection: "Objection", interested_later: "Interested later", existing_customer_support: "Existing customer support",
  not_interested: "Not interested", opt_out: "Opt-out", complaint: "Complaint", potential_safety_emergency: "Possible emergency",
  unclear: "Unclear", manual_review_required: "Needs review",
};

/** Always handled by a person; never available to automation or to an Atlas suggestion. */
export const HUMAN_ONLY: ReadonlySet<Classification> = new Set(["opt_out", "complaint", "potential_safety_emergency", "manual_review_required"]);

export const HIGH_INTENT: ReadonlySet<Classification> = new Set(["interested", "quotation_requested", "callback_requested", "appointment_requested"]);

export function isClassification(v: unknown): v is Classification {
  return typeof v === "string" && (CLASSIFICATIONS as readonly string[]).includes(v);
}
