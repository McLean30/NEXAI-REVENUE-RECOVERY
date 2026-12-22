/**
 * One approved SMS (a direct reply or a follow-up step) through NRR 07, using
 * the existing request/response contract with one recipient plus references:
 *   kind: "direct_reply" | "followup", conversation_id, reference_id (top level AND on the
 *   message), plus the per-message personalisation_json and body_core NRR 07 validates.
 * The request is LIVE (send_enabled true, simulation false). If Make answers in
 * simulation, nothing was sent: "failed", never "accepted".
 */
import { buildNrr07Request } from "@/lib/sms/nrr07";
import type { SmsProvider } from "@/lib/sms/provider";

export interface SingleSms {
  requestId: string; clientId: string; campaignRef: string; conversationId: string | null; customerId: string; phone: string; message: string; deviceRef: string;
  kind: "direct_reply" | "followup";
  /** Verified facts (database) and the core text, as NRR 07's per-message personalisation_json / body_core. */
  personalisation?: Record<string, unknown> | null; bodyCore?: string;
}
export type SingleSmsOutcome = { outcome: "accepted"; providerMessageId: string } | { outcome: "failed" | "uncertain"; errorCode: string; error: string };

export async function sendSingleSms(s: SingleSms, provider: SmsProvider): Promise<SingleSmsOutcome> {
  if (provider.name !== "make_textbee") return { outcome: "failed", errorCode: "not_configured", error: "The live NRR 07 provider isn't configured." };
  const built = buildNrr07Request({ requestId: s.requestId, batchId: s.requestId, clientId: s.clientId, campaignId: s.campaignRef, deviceId: s.deviceRef, approved: true, sendEnabled: true,
    messages: [{ customer_id: s.customerId, phone_number: s.phone, message: s.message, personalisation_json: JSON.stringify(s.personalisation ?? {}),
      body_core: s.bodyCore ?? s.message, kind: s.kind, conversation_id: s.conversationId, reference_id: s.requestId }], maxBatch: 1 });
  if (!built.ok) return { outcome: "failed", errorCode: `local_${built.reason}`, error: "The text failed a final local check." };
  const req = { ...built.request, kind: s.kind, conversation_id: s.conversationId, reference_id: s.requestId };
  const res = await provider.submit(req);
  if (res.outcome === "uncertain") return { outcome: "uncertain", errorCode: res.note ?? "uncertain", error: "NRR 07's outcome is unknown." };
  if (res.outcome === "simulated" || res.simulation) return { outcome: "failed", errorCode: "make_in_simulation", error: "NRR 07 ran in simulation, so nothing was sent." };
  if (res.outcome === "accepted" || res.outcome === "partially_accepted") {
    const m = res.perMessage.find((x) => x.customer_id === s.customerId && (!x.phone_number || x.phone_number === s.phone));
    if (m && m.status.toLowerCase() === "accepted" && m.provider_message_id) return { outcome: "accepted", providerMessageId: m.provider_message_id };
    if (m && ["rejected", "failed"].includes(m.status.toLowerCase())) return { outcome: "failed", errorCode: `recipient_${m.status}`, error: "Textbee refused this recipient." };
    return { outcome: "uncertain", errorCode: "missing_provider_id", error: "NRR 07 accepted but gave no per-message id." };
  }
  return { outcome: "failed", errorCode: res.outcome, error: res.note ?? `NRR 07: ${res.outcome}` };
}
