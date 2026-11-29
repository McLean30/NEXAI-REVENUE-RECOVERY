import "server-only";
/**
 * NRR 02 INPUT ADAPTER (AI Campaign Creator), demo only.
 *
 * Built on the server from (a) the fictional business profile, (b) the
 * aggregate summary of the recommended segment and (c) the signed NRR 01
 * analysis. Aggregate data only: no names, emails, phone numbers, contact IDs
 * or individual dates. test_mode is always true.
 *
 * Provisional contract (confirm against the live scenario):
 *   business_name, business_description, services[], target_customer,
 *   campaign_goal, recommended_segment, segment_summary{…} | null,
 *   reasoning, campaign_strategy, warnings[], approved_offer | null,
 *   call_to_action_url | null, test_mode: true
 */

import { DEMO_BUSINESS, DEMO_SEGMENTS, DEMO_SEGMENT_KEYS, type DemoContact, type DemoSegment } from "./customer-database";
import { buildNrr01DemoPayload, cleanOffer, type Nrr01DemoPayload } from "./nrr01-payload";
import type { Nrr01Analysis } from "@/lib/integrations/nrr01-response";

export interface Nrr02WebhookBody {
  business_name: string;
  business_description: string;
  services: string[];
  target_customer: string;
  campaign_goal: string;
  recommended_segment: string;
  segment_summary: Nrr01DemoPayload["customer_segments"][number] | null;
  reasoning: string;
  campaign_strategy: string;
  warnings: string[];
  approved_offer: string | null;
  call_to_action_url: string | null;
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

/** https only, no credentials, at most 300 characters; anything else → null. */
export function cleanCtaUrl(v: unknown): string | null {
  if (typeof v !== "string" || !v.trim() || v.length > 300) return null;
  try {
    const u = new URL(v.trim());
    return u.protocol === "https:" && !u.username && !u.password ? u.href : null;
  } catch {
    return null;
  }
}

export function buildNrr02DemoBody(
  contacts: readonly DemoContact[],
  analysis: Nrr01Analysis,
  opts: { approvedOffer?: unknown; ctaUrl?: unknown } = {},
): Nrr02WebhookBody {
  const aggregate = buildNrr01DemoPayload(contacts);
  const seg = matchSegment(analysis.recommended_segment);
  const summary = seg ? aggregate.customer_segments.find((s) => s.segment === seg) ?? null : null;
  return {
    business_name: DEMO_BUSINESS.businessName,
    business_description: DEMO_BUSINESS.businessDescription,
    services: [...DEMO_BUSINESS.services],
    target_customer: DEMO_BUSINESS.targetCustomer,
    campaign_goal: DEMO_BUSINESS.campaignGoal,
    recommended_segment: seg ? DEMO_SEGMENTS[seg].label : analysis.recommended_segment.slice(0, 200),
    segment_summary: summary ? { ...summary, recency: summary.recency.map((r) => ({ ...r })) } : null,
    reasoning: analysis.reasoning,
    campaign_strategy: analysis.campaign_strategy,
    warnings: [...analysis.warnings],
    approved_offer: cleanOffer(opts.approvedOffer),
    call_to_action_url: cleanCtaUrl(opts.ctaUrl),
    test_mode: true,
  };
}
