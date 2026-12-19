import { handleSmsInbound } from "@/lib/sms/endpoints";

/** Incoming SMS from Make NRR 08 (prepared, NOT active: 404 unless NRR_SMS_INBOUND_ENABLED=true). See docs/sms.md. */
export function POST(request: Request): Promise<Response> {
  return handleSmsInbound(request);
}
