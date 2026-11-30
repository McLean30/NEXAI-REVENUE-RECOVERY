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

/** Sender and reply-to configured in the NRR 03 Brevo module (display only; not sent by the dashboard). */
export const BREVO_DRAFT_SENDER = "info@nexai-digital.com";
export const DRAFT_TEST_MODE_WARNING =
  "TEST MODE — Creates an unsent draft in Brevo. No recipients will be attached and no emails will be sent.";
export const DRAFT_CONFIRM_LABEL = "Confirm — Create Unsent Brevo Draft";
/** The literal the browser must send to prove the confirmation screen was used. */
export const DRAFT_CONFIRMATION_TOKEN = "create-unsent-brevo-draft";

/** Stable fingerprint of the content sent to Brevo, to notice later edits (not security-sensitive). */
export function contentFingerprint(f: { campaignName: string; subject: string; emailBody: string; followUpEmail: string; callToAction: string; targetSegment: string }): string {
  const text = [f.campaignName, f.subject, f.emailBody, f.followUpEmail, f.callToAction, f.targetSegment].join("\u0000");
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) >>> 0;
  return `${text.length}-${h.toString(36)}`;
}
