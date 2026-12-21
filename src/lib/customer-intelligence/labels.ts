/* Labels and shared constants for Customer Intelligence (safe on server and client). */

export const OPPORTUNITY_TYPES = [
  "service_due", "service_overdue", "dormant_emerging", "dormant_long", "high_value_dormant", "repeat_business", "unconverted_interest", "seasonal",
  "cross_sell", "lost_quote", "expired_quote_review", "spare_capacity", "cancelled_appointment", "stalled_lead", "unconverted_enquiry", "later_contact",
  "missed_followup",
] as const;
export type OpportunityType = (typeof OPPORTUNITY_TYPES)[number];

export const TYPE_LABELS: Record<OpportunityType, string> = {
  service_due: "Service due soon",
  service_overdue: "Service overdue",
  dormant_emerging: "Recently dormant",
  dormant_long: "Long-term dormant",
  high_value_dormant: "High-value dormant",
  repeat_business: "Repeat business",
  unconverted_interest: "Interest not followed up",
  seasonal: "Seasonal",
  cross_sell: "Cross-selling",
  lost_quote: "Lost quotation",
  expired_quote_review: "Quotation needs price review",
  spare_capacity: "Spare appointments",
  cancelled_appointment: "Cancelled appointment",
  stalled_lead: "Stalled lead",
  unconverted_enquiry: "Enquiry not converted",
  later_contact: "Asked to be contacted later",
  missed_followup: "Missed follow-up",
};

export const REACTIVATION_TYPES: OpportunityType[] = ["service_due", "service_overdue", "dormant_emerging", "dormant_long", "high_value_dormant", "repeat_business", "unconverted_interest", "seasonal"];

export const CATEGORY_LABELS: Record<string, string> = {
  reactivation: "Reactivation", cross_sell: "Cross-selling", quotation: "Quotations", capacity: "Capacity", lead: "Leads",
};

export const STAGES = [
  "new", "under_review", "approved", "scheduled", "draft_created", "contacted", "replied", "qualified", "handed_over", "quoted", "booked", "completed",
  "paid", "lost", "dismissed", "snoozed", "expired",
] as const;
export type OpportunityStage = (typeof STAGES)[number];

export const STAGE_LABELS: Record<OpportunityStage, string> = {
  new: "New", under_review: "Under review", approved: "Approved", scheduled: "Scheduled", draft_created: "Draft created", contacted: "Contacted",
  replied: "Replied", qualified: "Qualified", handed_over: "Handed over", quoted: "Quoted", booked: "Booked", completed: "Completed", paid: "Paid",
  lost: "Lost", dismissed: "Dismissed", snoozed: "Snoozed", expired: "Expired",
};

export const OPEN_STAGES: OpportunityStage[] = ["new", "under_review", "approved", "scheduled", "draft_created"];
/** Board columns (in order); outcome stages come from linked records. */
export const BOARD_STAGES: OpportunityStage[] = ["new", "under_review", "approved", "draft_created", "contacted", "replied", "booked", "paid"];

/** Manual transitions — mirrors nrr_private.opportunity_transition_ok. */
const TRANSITIONS: Partial<Record<OpportunityStage, OpportunityStage[]>> = {
  new: ["under_review", "approved", "dismissed", "snoozed"],
  under_review: ["new", "approved", "dismissed", "snoozed"],
  approved: ["under_review", "scheduled", "dismissed", "snoozed"],
  scheduled: ["approved", "dismissed", "snoozed"],
  draft_created: ["approved", "dismissed", "lost"],
  snoozed: ["new", "under_review", "dismissed"],
  expired: ["under_review", "dismissed"],
  dismissed: ["under_review"],
  contacted: ["lost"], replied: ["lost"], qualified: ["lost"], handed_over: ["lost"], quoted: ["lost"], booked: ["lost"],
};
export function nextStages(stage: string): OpportunityStage[] {
  return TRANSITIONS[stage as OpportunityStage] ?? [];
}

export const STAGE_TONES: Record<string, "blue" | "teal" | "amber" | "slate" | "violet" | "rose" | "navy" | "sky"> = {
  new: "blue", under_review: "amber", approved: "teal", scheduled: "teal", draft_created: "violet", contacted: "sky", replied: "sky", qualified: "sky",
  handed_over: "sky", quoted: "navy", booked: "navy", completed: "teal", paid: "teal", lost: "rose", dismissed: "slate", snoozed: "slate", expired: "slate",
};

export function priorityBand(priority: number): { label: "High" | "Medium" | "Low"; tone: "rose" | "amber" | "slate" } {
  if (priority >= 70) return { label: "High", tone: "rose" };
  if (priority >= 40) return { label: "Medium", tone: "amber" };
  return { label: "Low", tone: "slate" };
}

export const FACTOR_LABELS: Record<string, string> = {
  urgency: "Urgency", quote_age: "Quotation age", recorded_value: "Recorded value", engagement: "Engagement", historical_value: "Historical value",
  geography: "Service area", capacity: "Spare capacity", timing: "Timing", completeness: "Data completeness",
};

export const PROTECTION_LABELS: Record<string, string> = {
  not_eligible: "Not eligible or suppressed", unresolved_complaint: "Unresolved complaint", safety: "Possible safety emergency", declined_recently: "Declined recently",
  asked_for_later: "Asked to be contacted later", upcoming_appointment: "Upcoming appointment", uncertain_send: "Uncertain text outcome",
  frequency_limit: "Contact limit reached", campaign_conflict: "Already in a prepared campaign", email_cooldown: "Emailed recently", sms_cooldown: "Texted recently",
  recent_contact: "Contacted recently", unanswered_question: "Unanswered question", possible_duplicate: "Possible duplicate record", followups_stopped: "Follow-ups stopped",
};

export const TRADES = [
  { value: "heating", label: "Heating and gas" },
  { value: "plumbing", label: "Plumbing" },
  { value: "electrical", label: "Electrical" },
] as const;

export const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
