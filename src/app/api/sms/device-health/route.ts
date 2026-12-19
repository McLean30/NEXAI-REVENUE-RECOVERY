import { handleSmsDeviceHealth } from "@/lib/sms/endpoints";

/** SMS gateway health checks from Make NRR 09B (prepared, NOT active: 404 unless NRR_SMS_INBOUND_ENABLED=true). See docs/sms.md. */
export function POST(request: Request): Promise<Response> {
  return handleSmsDeviceHealth(request);
}
