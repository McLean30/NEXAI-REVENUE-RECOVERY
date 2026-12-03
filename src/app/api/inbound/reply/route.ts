import { handleInboundReply } from "@/lib/inbound/handler";

/**
 * Automatic reply capture (prepared, NOT active). Answers 404 unless
 * NRR_INBOUND_REPLIES_ENABLED=true, and the database refuses capture until the
 * owner enables it. See docs/phase4-replies-leads-revenue.md.
 */
export function POST(request: Request): Promise<Response> {
  return handleInboundReply(request);
}
