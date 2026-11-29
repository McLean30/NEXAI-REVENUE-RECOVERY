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
  const t = recommended.toLowerCase();
  const direct = DEMO_SEGMENT_KEYS.find((k) => t === k || t.includes(k));
  if (direct) return direct;
  const byLabel = DEMO_SEGMENT_KEYS.find((k) => t.includes(DEMO_SEGMENTS[k].label.toLowerCase()) || t.includes(DEMO_SEGMENTS[k].category.toLowerCase()));
  if (byLabel) return byLabel;
  const words: [RegExp, DemoSegment][] = [[/boiler serv/, "boiler_service"], [/bathroom/, "bathroom_repair"], [/heating install|installation/, "heating_installation"], [/other|general/, "other"]];
  return words.find(([re]) => re.test(t))?.[1] ?? null;
}

/** The segment name sent as target_segment: the demo label when recognised, otherwise NRR 01's own text. */
export function targetSegmentFor(analysis: Nrr01Analysis): string {
  const seg = matchSegment(analysis.recommended_segment);
  return seg ? DEMO_SEGMENTS[seg].label : analysis.recommended_segment.slice(0, 200);
}

export function buildNrr02DemoBody(analysis: Nrr01Analysis): Nrr02WebhookBody {
  return {
    business_name: DEMO_BUSINESS.businessName,
    business_description: DEMO_BUSINESS.businessDescription,
    services: [...DEMO_BUSINESS.services],
    target_segment: targetSegmentFor(analysis),
    campaign_goal: DEMO_BUSINESS.campaignGoal,
    campaign_strategy: analysis.campaign_strategy,
    brand_tone: DEMO_BUSINESS.brandTone,
    test_mode: true,
  };
}
