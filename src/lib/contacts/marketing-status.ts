/** Simple marketing eligibility: shared statuses, reasons and labels (browser and server). */

export const MARKETING_STATUSES = ["eligible", "not_eligible", "needs_review", "suppressed"] as const;
export type MarketingStatus = (typeof MARKETING_STATUSES)[number];

export const MARKETING_STATUS_LABELS: Record<MarketingStatus, string> = {
  eligible: "Eligible for marketing",
  not_eligible: "Not eligible",
  needs_review: "Needs review",
  suppressed: "Suppressed / Unsubscribed",
};

export const MARKETING_STATUS_TONES: Record<MarketingStatus, "teal" | "slate" | "amber" | "rose"> = {
  eligible: "teal",
  not_eligible: "slate",
  needs_review: "amber",
  suppressed: "rose",
};

export const ELIGIBLE_REASONS = ["controlled_test_inbox", "documented_consent", "existing_customer_soft_opt_in", "corporate_business_contact"] as const;
export type EligibleReason = (typeof ELIGIBLE_REASONS)[number];
export const ELIGIBLE_REASON_LABELS: Record<EligibleReason, string> = {
  controlled_test_inbox: "Controlled test inbox I own (test only)",
  documented_consent: "Documented consent",
  existing_customer_soft_opt_in: "Existing customer — soft opt-in",
  corporate_business_contact: "Corporate business contact",
};
export const ELIGIBLE_REASON_SHORT: Record<EligibleReason, string> = {
  controlled_test_inbox: "Test inbox (test only)",
  documented_consent: "Documented consent",
  existing_customer_soft_opt_in: "Soft opt-in",
  corporate_business_contact: "Corporate contact",
};

export const SUPPRESS_REASONS = ["unsubscribed", "marketing_objection", "manual"] as const;
export type SuppressReason = (typeof SUPPRESS_REASONS)[number];
export const SUPPRESS_REASON_LABELS: Record<SuppressReason, string> = {
  unsubscribed: "Unsubscribed",
  marketing_objection: "Asked not to be contacted",
  manual: "Other reason (see note)",
};

export const STATUS_ACTIONS = ["eligible", "not_eligible", "needs_review", "suppress", "note"] as const;
export type StatusAction = (typeof STATUS_ACTIONS)[number];
export const STATUS_ACTION_LABELS: Record<StatusAction, { button: string; title: string; done: string }> = {
  eligible: { button: "Mark eligible", title: "Mark eligible for marketing", done: "marked eligible" },
  not_eligible: { button: "Mark not eligible", title: "Mark not eligible", done: "marked not eligible" },
  needs_review: { button: "Needs review", title: "Mark as needing review", done: "marked as needing review" },
  suppress: { button: "Suppress / unsubscribed", title: "Suppress / mark unsubscribed", done: "suppressed" },
  note: { button: "Add note", title: "Add a note", done: "given a note" },
};

export interface MarketingStatusRow {
  id: string;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  previous_service: string | null;
  status: MarketingStatus;
  eligibility_status: string;
  eligibility_reason: EligibleReason | null;
  suppression_reason: string | null;
  opt_out_exercised: boolean;
  followups_stopped: boolean;
  has_earlier_evidence: boolean;
  last_changed_at: string | null;
  last_changed_by: string | null;
  notes: string | null;
}

export interface MarketingStatusCounts {
  total: number; eligible: number; not_eligible: number; needs_review: number; suppressed: number; test_inboxes: number;
}

export interface StatusChangeResult {
  updated: number; unchanged: number;
  skipped_suppressed: number; skipped_no_email: number; skipped_opted_out: number; skipped_followups_stopped: number;
}

/** "3 customers marked eligible. 1 suppressed customer was skipped." */
export function describeResult(action: StatusAction, r: StatusChangeResult): string {
  const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
  const parts = [`${n(r.updated, "customer")} ${STATUS_ACTION_LABELS[action].done}.`];
  if (r.unchanged) parts.push(`${n(r.unchanged, "customer")} already had that status.`);
  const skipped = [
    r.skipped_suppressed && `${r.skipped_suppressed} suppressed or unsubscribed`,
    r.skipped_opted_out && `${r.skipped_opted_out} opted out`,
    r.skipped_followups_stopped && `${r.skipped_followups_stopped} with follow-ups stopped`,
    r.skipped_no_email && `${r.skipped_no_email} without an email address`,
  ].filter(Boolean);
  if (skipped.length) parts.push(`Skipped (never overridden): ${skipped.join(", ")}.`);
  return parts.join(" ");
}

/** Why a row says what it says, in plain words. */
export function statusDetail(r: MarketingStatusRow): string | null {
  if (r.status === "eligible") return r.eligibility_reason ? ELIGIBLE_REASON_SHORT[r.eligibility_reason] : "Verified with recorded evidence";
  if (r.status === "suppressed") return r.suppression_reason ? r.suppression_reason.replaceAll("_", " ") : null;
  if (r.opt_out_exercised) return "Opted out";
  if (r.followups_stopped) return "Follow-ups stopped";
  if (!r.email) return "No email address";
  if (r.status === "needs_review" && (r.eligibility_status === "consent_recorded" || r.eligibility_status === "soft_opt_in_recorded")) return "Earlier evidence recorded";
  return null;
}
