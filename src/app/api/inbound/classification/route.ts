import { handleInboundClassification } from "@/lib/inbound/handler";

/**
 * NRR 04 saves its classification of a captured reply (prepared, NOT active).
 * Signed like /api/inbound/reply; 404 unless NRR_INBOUND_REPLIES_ENABLED=true.
 * See docs/reply-tracking.md.
 */
export function POST(request: Request): Promise<Response> {
  return handleInboundClassification(request);
}
