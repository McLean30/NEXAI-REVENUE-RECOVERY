import "server-only";
/**
 * NRR 01 preparation (demo): converts the fictional customer database into an
 * AGGREGATE payload for the future "AI Customer & Campaign Analyser".
 *
 * - Counts only. No names, emails, phone numbers, IDs or individual dates.
 * - Any count below MIN_GROUP_SIZE is withheld (folded into a remainder), so
 *   no figure can single out one customer.
 * - test_mode is always true. Nothing here sends data anywhere: Make.com is
 *   not connected until Milestone 3.
 */

import {
  DEMO_AS_OF, DEMO_BUSINESS, DEMO_SEGMENTS, DEMO_SEGMENT_KEYS, RECENCY_BUCKETS, daysBetween, eligibilityIndicator,
  recencyBucket, type DemoContact, type RecencyBucket,
} from "./customer-database";

export const NRR01_SCHEMA_VERSION = "nrr01.customer-analysis.demo.v1";
export const MIN_GROUP_SIZE = 5;

export interface Nrr01DemoPayload {
  schema_version: typeof NRR01_SCHEMA_VERSION;
  test_mode: true;
  data_source: "fictional_demo";
  business_name: string;
  business_description: string;
  industry: string;
  location: string;
  services: string[];
  target_customer: string;
  campaign_goal: string;
  approved_offer: string | null;
  recency_as_of: string;
  database_summary: {
    total_contacts: number;
    contactable_after_suppression: number;
    suppressed_contacts: number;
    marketing_eligibility: { verified_eligible: number; not_verified: number; ineligible: number };
  };
  customer_segments: {
    segment: string;
    segment_name: string;
    previous_service_category: string;
    customer_count: number;
    verified_eligible_count: number;
    median_months_since_last_service: number;
    recency: { period: string; customer_count: number }[];
    recency_withheld_small_groups: number;
  }[];
  privacy: { contains_personal_data: false; minimum_group_size: number; note: string };
}

/** Single line, no control characters, at most 200 characters; empty → null. */
export function cleanOffer(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
  return t ? t : null;
}

const safeCount = (n: number) => (n >= MIN_GROUP_SIZE ? n : 0);

function median(values: number[]): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function buildNrr01DemoPayload(contacts: readonly DemoContact[], opts: { approvedOffer?: string | null } = {}): Nrr01DemoPayload {
  const indicators = { eligible: 0, ineligible: 0, unverified: 0 };
  for (const c of contacts) indicators[eligibilityIndicator(c)]++;
  const suppressed = contacts.filter((c) => c.suppressionStatus !== "not_suppressed").length;

  const customer_segments = DEMO_SEGMENT_KEYS.map((segment) => {
    const members = contacts.filter((c) => c.segment === segment);
    const counts = new Map<RecencyBucket, number>();
    for (const c of members) counts.set(recencyBucket(c.lastServiceDate), (counts.get(recencyBucket(c.lastServiceDate)) ?? 0) + 1);
    const recency = (Object.keys(RECENCY_BUCKETS) as RecencyBucket[])
      .map((k) => ({ period: RECENCY_BUCKETS[k].label, customer_count: counts.get(k) ?? 0 }))
      .filter((r) => r.customer_count >= MIN_GROUP_SIZE);
    const shown = recency.reduce((t, r) => t + r.customer_count, 0);
    const months = members.map((c) => Math.round(daysBetween(c.lastServiceDate, DEMO_AS_OF) / 30.44));
    return {
      segment,
      segment_name: DEMO_SEGMENTS[segment].label,
      previous_service_category: DEMO_SEGMENTS[segment].category,
      customer_count: members.length,
      verified_eligible_count: safeCount(members.filter((c) => eligibilityIndicator(c) === "eligible").length),
      median_months_since_last_service: Math.round(median(months)),
      recency,
      recency_withheld_small_groups: members.length - shown,
    };
  }).filter((s) => s.customer_count >= MIN_GROUP_SIZE);

  return {
    schema_version: NRR01_SCHEMA_VERSION,
    test_mode: true,
    data_source: "fictional_demo",
    business_name: DEMO_BUSINESS.businessName,
    business_description: DEMO_BUSINESS.businessDescription,
    industry: DEMO_BUSINESS.industry,
    location: DEMO_BUSINESS.location,
    services: [...DEMO_BUSINESS.services],
    target_customer: DEMO_BUSINESS.targetCustomer,
    campaign_goal: DEMO_BUSINESS.campaignGoal,
    approved_offer: cleanOffer(opts.approvedOffer),
    recency_as_of: DEMO_AS_OF,
    database_summary: {
      total_contacts: contacts.length,
      contactable_after_suppression: contacts.length - suppressed,
      suppressed_contacts: safeCount(suppressed),
      marketing_eligibility: {
        verified_eligible: safeCount(indicators.eligible),
        not_verified: safeCount(indicators.unverified),
        ineligible: safeCount(indicators.ineligible),
      },
    },
    customer_segments,
    privacy: {
      contains_personal_data: false,
      minimum_group_size: MIN_GROUP_SIZE,
      note: "Aggregated counts from fictional demo data only. Counts under the minimum group size are withheld.",
    },
  };
}

/** The exact body the Make.com NRR 01 webhook expects (a projection of the payload above). */
export interface Nrr01WebhookBody {
  business_name: string;
  business_description: string;
  services: string[];
  target_customer: string;
  campaign_goal: string;
  customer_segments: Nrr01DemoPayload["customer_segments"];
  approved_offer: string | null;
  test_mode: true;
}

export function toNrr01WebhookBody(p: Nrr01DemoPayload): Nrr01WebhookBody {
  return {
    business_name: p.business_name,
    business_description: p.business_description,
    services: [...p.services],
    target_customer: p.target_customer,
    campaign_goal: p.campaign_goal,
    customer_segments: p.customer_segments.map((s) => ({ ...s, recency: s.recency.map((r) => ({ ...r })) })),
    approved_offer: p.approved_offer,
    test_mode: true,
  };
}
