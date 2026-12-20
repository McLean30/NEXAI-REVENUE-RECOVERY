/* Plain-English labels shared by server pages and client components. */

export const QUOTATION_STAGE_LABELS: Record<string, string> = {
  imported: "Imported", awaiting_review: "Awaiting review", eligible: "Eligible", price_review_required: "Price review required",
  campaign_prepared: "Campaign prepared", contacted: "Contacted", customer_replied: "Customer replied", interested: "Interested",
  revised_quote_requested: "Revised quote requested", appointment_requested: "Appointment requested", accepted: "Accepted",
  job_booked: "Job booked", completed: "Completed", paid: "Paid", lost: "Lost", declined: "Declined", expired: "Expired", suppressed: "Suppressed",
};

/** Moves a person may choose from each stage (mirrors nrr_private.quotation_transition_allowed; the database decides). */
export const QUOTATION_NEXT: Record<string, string[]> = {
  imported: ["awaiting_review", "eligible", "price_review_required", "suppressed", "lost", "declined", "expired"],
  awaiting_review: ["eligible", "price_review_required", "suppressed", "lost", "declined", "expired"],
  eligible: ["campaign_prepared", "contacted", "price_review_required", "awaiting_review", "suppressed", "lost", "declined", "expired"],
  price_review_required: ["eligible", "awaiting_review", "suppressed", "lost", "declined", "expired"],
  campaign_prepared: ["contacted", "eligible", "suppressed", "customer_replied"],
  contacted: ["customer_replied", "interested", "declined", "lost", "suppressed", "expired"],
  customer_replied: ["interested", "revised_quote_requested", "appointment_requested", "declined", "lost", "suppressed"],
  interested: ["revised_quote_requested", "appointment_requested", "accepted", "declined", "lost"],
  revised_quote_requested: ["accepted", "appointment_requested", "declined", "lost"],
  appointment_requested: ["accepted", "job_booked", "declined", "lost"],
  accepted: ["job_booked", "lost"],
  job_booked: ["completed", "lost"],
  completed: ["paid"],
  paid: [],
  lost: ["awaiting_review"], declined: ["awaiting_review"], expired: ["awaiting_review"], suppressed: ["awaiting_review"],
};

export const QUOTATION_STATUS_LABELS: Record<string, string> = {
  outstanding: "Outstanding", accepted: "Accepted", declined: "Declined", lost: "Lost", expired: "Expired", withdrawn: "Withdrawn", unknown: "Unknown",
};

export function scoreBand(score: number | null): { label: string; tone: "teal" | "blue" | "amber" | "slate" } {
  if (score === null) return { label: "Not scored", tone: "slate" };
  if (score >= 80) return { label: "Very high", tone: "teal" };
  if (score >= 60) return { label: "High", tone: "blue" };
  if (score >= 40) return { label: "Medium", tone: "amber" };
  return { label: "Low", tone: "slate" };
}

export const SCORE_FACTOR_LABELS: Record<string, string> = {
  value: "Quotation value", age: "Age of quotation", interest: "Previous interest", historical_value: "Customer's historical value",
  repeat_customer: "Repeat customer", service_history: "Service history", seasonal: "Seasonal relevance", last_contact: "Time since last contact",
  eligibility: "Contact eligibility", completeness: "Data completeness", attempt_penalty: "Previous follow-ups",
};

export const JOB_STAGE_LABELS: Record<string, string> = {
  lead_received: "Lead received", qualified: "Qualified", handed_to_client: "Handed to client", appointment_arranged: "Appointment arranged",
  quotation_issued: "Quotation issued", accepted: "Accepted", job_booked: "Job booked", in_progress: "In progress", completed: "Completed",
  invoiced: "Invoiced", partially_paid: "Partially paid", paid: "Paid", cancelled: "Cancelled", refunded: "Refunded", disputed: "Disputed", lost: "Lost",
};

const JOB_ORDER = ["lead_received", "qualified", "handed_to_client", "appointment_arranged", "quotation_issued", "accepted", "job_booked", "in_progress", "completed", "invoiced", "partially_paid", "paid"];

/** Moves offered from a job stage (mirrors nrr_private.job_transition_allowed; the database decides). */
export function jobNextStages(from: string): string[] {
  if (from === "refunded") return [];
  const out = new Set<string>();
  const i = JOB_ORDER.indexOf(from);
  if (i >= 0) JOB_ORDER.slice(i + 1).forEach((s) => out.add(s));
  if (from === "disputed") ["completed", "invoiced", "partially_paid", "paid", "refunded"].forEach((s) => out.add(s));
  if (from === "cancelled" || from === "lost") out.add("lead_received");
  if (["paid", "partially_paid", "disputed"].includes(from)) out.add("refunded");
  if (from === "paid") out.add("partially_paid");
  ["cancelled", "lost", "disputed"].forEach((s) => s !== from && out.add(s));
  return [...out];
}

export const OUTCOME_LABELS: Record<string, string> = {
  awaiting_client_update: "Awaiting client update", customer_contacted: "Customer contacted", appointment_arranged: "Appointment arranged",
  quote_provided: "Quote provided", job_accepted: "Job accepted", job_completed: "Job completed", payment_received: "Payment received",
  customer_declined: "Customer declined", unable_to_contact: "Unable to contact", job_lost: "Job lost",
};

export const PAYMENT_KIND_LABELS: Record<string, string> = {
  deposit: "Deposit", part: "Part payment", final: "Final payment", refund: "Refund", credit_note: "Credit note", correction: "Correction",
};

export const ATTRIBUTION_LABELS: Record<string, string> = {
  unreviewed: "Not reviewed", attributed: "Attributed to NRR", not_attributed: "Not from NRR", disputed: "Disputed",
};

export const ISSUE_LABELS: Record<string, string> = {
  unreviewed_with_payment: "Payment recorded, attribution not reviewed", no_nrr_link: "Attributed without an NRR link",
  paid_before_lead: "Paid before the lead arrived", possible_duplicate: "Possible duplicate payment", customer_has_other_job: "Customer has another attributed job",
};

export const COMMISSION_KIND_LABELS: Record<string, string> = {
  commission: "Commission", refund_adjustment: "Refund adjustment", correction: "Correction", running_charge: "Running charge", setup_charge: "Setup charge",
  received: "Received", credit: "Credit", write_off: "Write-off", invoiced: "Invoiced (memo)",
};

export const COST_CATEGORY_LABELS: Record<string, string> = { make: "Make.com", brevo: "Brevo", sms: "SMS", ai: "AI", hosting: "Hosting", other: "Other" };
