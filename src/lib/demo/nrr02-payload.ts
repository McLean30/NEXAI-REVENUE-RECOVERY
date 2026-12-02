import "server-only";
/**
 * NRR 02 INPUT ADAPTER (AI Campaign Creator), demo only.
 *
 * Contract taken from the live scenario's own HTTP 400 response
 * (29 Nov 2026), which listed exactly these required fields:
 *   business_name, business_description, services, target_segment,
 *   campaign_goal, campaign_strategy, brand_tone, test_mode
 * Only these fields are sent. Value types (services as an array, test_mode as
 * the boolean true) are confirmed only once a live run succeeds.
 *
 * Built on the server from the fictional business profile and the signed
 * NRR 01 analysis. No names, emails, phone numbers, contact IDs or
 * individual dates, and no customer counts.
 */

import { DEMO_BUSINESS, DEMO_SEGMENTS, DEMO_SEGMENT_KEYS, type DemoSegment } from "./customer-database";
import type { Nrr01Analysis } from "@/lib/integrations/nrr01-response";
import { matchSegmentIn } from "./segment-match";

export const NRR02_INPUT_FIELDS = [
  "business_name", "business_description", "services", "target_segment", "campaign_goal", "campaign_strategy", "brand_tone", "test_mode",
] as const;

export interface Nrr02WebhookBody {
  business_name: string;
  business_description: string;
  services: string[];
  target_segment: string;
  campaign_goal: string;
  campaign_strategy: string;
  brand_tone: string;
  test_mode: true;
}

/** Match NRR 01's recommendation ("boiler_service", a label, or prose) to one demo segment. */
export function matchSegment(recommended: string): DemoSegment | null {
  const refs = DEMO_SEGMENT_KEYS.map((k) => ({ key: k, label: DEMO_SEGMENTS[k].label, category: DEMO_SEGMENTS[k].category }));
  return (matchSegmentIn(refs, recommended)?.key as DemoSegment | undefined) ?? null;
}

/** The segment name sent as target_segment: the demo label when recognised, otherwise NRR 01's own text. */
export function targetSegmentFor(analysis: Nrr01Analysis): string {
  const seg = matchSegment(analysis.recommended_segment);
  return seg ? DEMO_SEGMENTS[seg].label : analysis.recommended_segment.slice(0, 200);
}

export interface Nrr02BodyInput {
  businessName: string;
  businessDescription: string;
  services: readonly string[];
  targetSegment: string;
  campaignGoal: string;
  campaignStrategy: string;
  brandTone: string;
}

/** The scenario's 8 required fields (shared by demo and live). */
export function buildNrr02Body(i: Nrr02BodyInput): Nrr02WebhookBody {
  return {
    business_name: i.businessName,
    business_description: i.businessDescription,
    services: [...i.services],
    target_segment: i.targetSegment.slice(0, 300),
    campaign_goal: i.campaignGoal,
    campaign_strategy: i.campaignStrategy,
    brand_tone: i.brandTone,
    test_mode: true,
  };
}

export function buildNrr02DemoBody(analysis: Nrr01Analysis): Nrr02WebhookBody {
  return buildNrr02Body({
    businessName: DEMO_BUSINESS.businessName,
    businessDescription: DEMO_BUSINESS.businessDescription,
    services: DEMO_BUSINESS.services,
    targetSegment: targetSegmentFor(analysis),
    campaignGoal: DEMO_BUSINESS.campaignGoal,
    campaignStrategy: analysis.campaign_strategy,
    brandTone: DEMO_BUSINESS.brandTone,
  });
}
