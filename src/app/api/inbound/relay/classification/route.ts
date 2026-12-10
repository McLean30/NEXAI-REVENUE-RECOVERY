import { handleRelay } from "@/lib/inbound/relay";

/**
 * Make.com relay for /api/inbound/classification: authenticated with the x-nrr-relay-key
 * header (NRR_RELAY_API_KEY), then signed on the server and passed to the
 * existing handler unchanged. Still 404 unless NRR_INBOUND_REPLIES_ENABLED=true.
 * See docs/reply-tracking.md ("Make.com relay").
 */
export function POST(request: Request): Promise<Response> {
  return handleRelay("classification", request);
}
