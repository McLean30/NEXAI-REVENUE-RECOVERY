/**
 * Shared wording and statuses for NRR 03 campaign preparation (demo, test mode).
 * No status here implies approval or readiness to send: there is no such state.
 */

export const BLOCKED_MESSAGE =
  "Campaign preparation blocked: Marketing eligibility and final approval must be completed before progressing.";
export const SIMULATED_LABEL = "SIMULATED DRAFT — NOT CREATED IN BREVO";
export const NO_EMAILS_LABEL = "DEMO MODE — NO EMAILS WILL BE SENT";

export const PREPARATION_STATUSES = {
  draft: "Draft",
  ready_for_review: "Ready for review",
  blocked_eligibility: "Blocked — eligibility unverified",
  awaiting_brevo: "Awaiting Brevo setup",
} as const;
export type PreparationStatus = keyof typeof PREPARATION_STATUSES;

export interface SegmentFacts {
  key: string;
  label: string;
  category: string;
  count: number;
  verifiedEligible: number;
  unverified: number;
  ineligible: number;
}

export interface DatabaseFacts {
  total: number;
  verifiedEligible: number;
  unverified: number;
  ineligible: number;
}

/** Content review is separate from approval: "Ready for review" never means approved. */
export function contentStatus(opts: { dirty: boolean; flagCount: number }): PreparationStatus {
  return opts.dirty || opts.flagCount > 0 ? "draft" : "ready_for_review";
}
