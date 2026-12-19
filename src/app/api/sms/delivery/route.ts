import { handleSmsDelivery } from "@/lib/sms/endpoints";

/** SMS delivery events from Make NRR 09 (prepared, NOT active: 404 unless NRR_SMS_INBOUND_ENABLED=true). See docs/sms.md. */
export function POST(request: Request): Promise<Response> {
  return handleSmsDelivery(request);
}
