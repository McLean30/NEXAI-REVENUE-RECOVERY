import type { Tone } from "@/components/ui/badge";

/** Stored evidence states (nrr_eligibility_status). */
export const ELIGIBILITY_STATUSES = [
  "unknown", "pending_review", "consent_recorded", "soft_opt_in_recorded", "verified_eligible", "ineligible",
] as const;
export type EligibilityStatus = (typeof ELIGIBILITY_STATUSES)[number];

/** What the UI shows: suppression always takes priority. */
export const EFFECTIVE_ELIGIBILITY = [...ELIGIBILITY_STATUSES, "unsubscribed", "suppressed"] as const;
export type EffectiveEligibility = (typeof EFFECTIVE_ELIGIBILITY)[number];

export const ELIGIBILITY_LABELS: Record<EffectiveEligibility, string> = {
  unknown: "Unknown",
  pending_review: "Pending review",
  consent_recorded: "Consent evidence recorded",
  soft_opt_in_recorded: "Soft opt-in evidence recorded",
  verified_eligible: "Verified eligible",
  ineligible: "Ineligible",
  unsubscribed: "Unsubscribed",
  suppressed: "Suppressed",
};

export const ELIGIBILITY_TONES: Record<EffectiveEligibility, Tone> = {
  unknown: "slate",
  pending_review: "amber",
  consent_recorded: "sky",
  soft_opt_in_recorded: "violet",
  verified_eligible: "teal",
  ineligible: "rose",
  unsubscribed: "navy",
  suppressed: "rose",
};

export const PERMISSION_BASES = ["not_recorded", "consent", "soft_opt_in", "corporate_subscriber"] as const;
export type PermissionBasis = (typeof PERMISSION_BASES)[number];
export const PERMISSION_BASIS_LABELS: Record<PermissionBasis, string> = {
  not_recorded: "Not recorded",
  consent: "Consent",
  soft_opt_in: "Soft opt-in (existing customer)",
  corporate_subscriber: "Corporate subscriber (business email)",
};

/** PECR subscriber type. Sole traders and some partnerships are individual subscribers. */
export const SUBSCRIBER_TYPES = ["unknown", "individual", "corporate"] as const;
export type SubscriberType = (typeof SUBSCRIBER_TYPES)[number];
export const SUBSCRIBER_TYPE_LABELS: Record<SubscriberType, string> = {
  unknown: "Not known (treated as an individual)",
  individual: "Individual (including sole traders and most partnerships)",
  corporate: "Corporate (company, LLP, Scottish partnership, public body)",
};

/** UK GDPR lawful basis for using the person's data for marketing. */
export const LAWFUL_BASES = ["not_recorded", "consent", "legitimate_interests"] as const;
export type LawfulBasis = (typeof LAWFUL_BASES)[number];
export const LAWFUL_BASIS_LABELS: Record<LawfulBasis, string> = {
  not_recorded: "Not recorded",
  consent: "Consent",
  legitimate_interests: "Legitimate interests",
};

export const SUPPRESSION_REASONS = [
  "unsubscribed", "marketing_objection", "hard_bounce", "spam_complaint", "manual", "unclear_permission", "other",
] as const;
export type SuppressionReason = (typeof SUPPRESSION_REASONS)[number];
export const SUPPRESSION_REASON_LABELS: Record<SuppressionReason, string> = {
  unsubscribed: "Unsubscribed",
  marketing_objection: "Marketing objection",
  hard_bounce: "Hard bounce",
  spam_complaint: "Spam complaint",
  manual: "Manual suppression",
  unclear_permission: "Unclear permission",
  other: "Other",
};

export interface EvidenceInput {
  eligibility_status: EligibilityStatus;
  permission_basis: PermissionBasis;
  subscriber_type?: SubscriberType;
  lawful_basis?: LawfulBasis;
  consent_date: string | null;
  consent_source: string | null;
  evidence_reference: string | null;
  opt_out_offered: boolean | null;
  opt_out_exercised: boolean | null;
  similar_products: boolean | null;
}

/**
 * Mirrors the database rule for 'verified_eligible' so the UI can explain
 * what's missing before saving. The database enforces it regardless.
 */
export function verificationProblems(e: EvidenceInput, opts: { suppressed: boolean; isAdmin: boolean; hasEmail?: boolean }): string[] {
  if (e.eligibility_status !== "verified_eligible") return [];
  const problems: string[] = [];
  if (!opts.isAdmin) problems.push("Only an owner or admin can verify marketing eligibility.");
  if (opts.hasEmail === false) problems.push("This customer has no email address, so they can't be verified for email marketing.");
  if (opts.suppressed) problems.push("This contact is suppressed. Suppression always takes priority.");
  if (e.opt_out_exercised) problems.push("The customer has exercised an opt-out.");
  const hasSource = Boolean(e.consent_source || e.evidence_reference);
  if (e.permission_basis === "consent") {
    if (!e.consent_date) problems.push("Add the consent date.");
    if (!hasSource) problems.push("Add the consent source or an evidence reference.");
  } else if (e.permission_basis === "soft_opt_in") {
    if (e.opt_out_offered !== true) problems.push("Confirm an opt-out was offered when the details were collected.");
    if (e.opt_out_exercised !== false) problems.push("Confirm the customer did not opt out.");
    if (e.similar_products !== true) problems.push("Confirm campaigns will only concern similar products or services.");
    if (!hasSource) problems.push("Add where the details were collected (source) or an evidence reference.");
  } else if (e.permission_basis === "corporate_subscriber") {
    if (e.subscriber_type !== "corporate") problems.push("Classify the contact as a corporate subscriber (not a sole trader or partnership).");
    if (!e.lawful_basis || e.lawful_basis === "not_recorded") problems.push("Record the UK GDPR lawful basis (usually legitimate interests).");
    if (!hasSource) problems.push("Add where the business details came from (source) or an evidence reference.");
  } else {
    problems.push("Choose a permission basis.");
  }
  return problems;
}
