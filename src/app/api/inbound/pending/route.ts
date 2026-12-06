import { handleInboundPending } from "@/lib/inbound/handler";

/**
 * Retry list for NRR 04: routed captured replies still without a classification
 * (prepared, NOT active). Signed like /api/inbound/reply; 404 unless enabled.
 * See docs/reply-tracking.md.
 */
export function POST(request: Request): Promise<Response> {
  return handleInboundPending(request);
}
