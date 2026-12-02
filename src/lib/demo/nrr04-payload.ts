import "server-only";
/**
 * NRR 04 INPUT ADAPTER (AI Reply Analyser), demo only.
 *
 * Contract confirmed in Make.com (four fictional tests):
 *   required: business_name, campaign_name, reply_text, test_mode
 *   optional: target_segment
 * business_name comes from the server's fictional client profile and
 * test_mode is always the boolean true. The browser supplies only the
 * campaign name, an optional segment and the fictional reply text; it can't
 * supply approvals, permissions or test-mode values.
 */

import { DEMO_BUSINESS } from "./customer-database";

export interface Nrr04WebhookBody {
  business_name: string;
  campaign_name: string;
  reply_text: string;
  target_segment?: string;
  test_mode: true;
}

export function buildNrr04DemoBody(input: { campaignName: string; replyText: string; targetSegment: string | null }): Nrr04WebhookBody {
  return buildNrr04Body({ ...input, businessName: DEMO_BUSINESS.businessName });
}

/** Shared by demo and live: business_name comes from the server; test_mode is always true. */
export function buildNrr04Body(input: { businessName: string; campaignName: string; replyText: string; targetSegment: string | null }): Nrr04WebhookBody {
  return {
    business_name: input.businessName,
    campaign_name: input.campaignName,
    reply_text: input.replyText,
    ...(input.targetSegment ? { target_segment: input.targetSegment } : {}),
    test_mode: true,
  };
}
