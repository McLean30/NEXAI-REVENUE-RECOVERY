import "server-only";
/**
 * NRR 03 INPUT ADAPTER (Brevo Campaign Manager, TEST MODE), demo only.
 *
 * PROVISIONAL contract. Confirm it against the live scenario: its validation
 * response lists the fields it requires. Change only this file if it differs.
 *
 * Truthfulness rules (never overridable by the browser):
 *  - human_approved is always false: this app has no approval step yet, and
 *    editing or reviewing a draft is NOT approval.
 *  - marketing_eligibility_verified is computed from the fictional database
 *    (0 verified eligible contacts → false).
 *  - test_mode is always true.
 * Aggregate counts only: no names, emails, phone numbers, IDs or dates.
 */

import { DEMO_BUSINESS, DEMO_SEGMENTS, demoDatabaseStats, eligibilityIndicator, getDemoContacts } from "./customer-database";
import { matchSegment } from "./nrr02-payload";

export interface Nrr03DraftInput {
  campaign_name: string;
  subject_line: string;
  email_body: string;
  follow_up_email: string | null;
  call_to_action: string;
  target_segment: string;
}

export interface Nrr03WebhookBody extends Nrr03DraftInput {
  business_name: string;
  segment_contact_count: number | null;
  verified_eligible_contacts: number;
  human_approved: false;
  marketing_eligibility_verified: boolean;
  test_mode: true;
}

export interface EligibilityFacts {
  total: number;
  verifiedEligible: number;
  unverified: number;
  ineligible: number;
  segmentKey: string | null;
  segmentLabel: string | null;
  segmentCount: number | null;
  segmentVerifiedEligible: number;
}

/** Truthful eligibility figures from the fictional database (server-side). */
export function eligibilityFacts(targetSegment: string): EligibilityFacts {
  const contacts = getDemoContacts(DEMO_BUSINESS.clientId);
  const stats = demoDatabaseStats(contacts);
  const seg = matchSegment(targetSegment);
  const members = seg ? contacts.filter((c) => c.segment === seg) : [];
  return {
    total: stats.total,
    verifiedEligible: stats.byIndicator.eligible,
    unverified: stats.byIndicator.unverified,
    ineligible: stats.byIndicator.ineligible,
    segmentKey: seg,
    segmentLabel: seg ? DEMO_SEGMENTS[seg].label : null,
    segmentCount: seg ? members.length : null,
    segmentVerifiedEligible: members.filter((c) => eligibilityIndicator(c) === "eligible").length,
  };
}

/** Server-derived, truthful facts about who the campaign would target. */
export interface Nrr03Facts {
  businessName: string;
  segmentContactCount: number | null;
  verifiedEligibleContacts: number;
  /** True only if every targeted contact has verified eligibility. */
  eligibilityVerified: boolean;
}

/** Shared by demo and live. human_approved is always false; test_mode always true. */
export function buildNrr03Body(draft: Nrr03DraftInput, f: Nrr03Facts): Nrr03WebhookBody {
  return {
    business_name: f.businessName,
    campaign_name: draft.campaign_name,
    subject_line: draft.subject_line,
    email_body: draft.email_body,
    follow_up_email: draft.follow_up_email,
    call_to_action: draft.call_to_action,
    target_segment: draft.target_segment,
    segment_contact_count: f.segmentContactCount,
    verified_eligible_contacts: f.verifiedEligibleContacts,
    // There is no approval step in this app. Never true here.
    human_approved: false,
    marketing_eligibility_verified: f.eligibilityVerified,
    test_mode: true,
  };
}

export function buildNrr03DemoBody(draft: Nrr03DraftInput): Nrr03WebhookBody {
  const facts = eligibilityFacts(draft.target_segment);
  return buildNrr03Body(draft, {
    businessName: DEMO_BUSINESS.businessName,
    segmentContactCount: facts.segmentCount,
    verifiedEligibleContacts: facts.segmentKey ? facts.segmentVerifiedEligible : facts.verifiedEligible,
    eligibilityVerified: facts.segmentCount !== null && facts.segmentCount > 0 && facts.segmentVerifiedEligible === facts.segmentCount,
  });
}

/**
 * Milestone 7: the same body plus the draft-route flags, used ONLY by the
 * explicit, authenticated, confirmed "Create Unsent Brevo Draft" action.
 * human_approved stays false and eligibility stays truthful: a Brevo draft is
 * not approval to send.
 */
export interface Nrr03DraftCreationBody extends Nrr03WebhookBody {
  draft_only: true;
  human_draft_approved: true;
}

export function buildNrr03DraftCreationBody(draft: Nrr03DraftInput, facts?: Nrr03Facts): Nrr03DraftCreationBody {
  const base = facts ? buildNrr03Body(draft, facts) : buildNrr03DemoBody(draft);
  return { ...base, draft_only: true, human_draft_approved: true };
}
