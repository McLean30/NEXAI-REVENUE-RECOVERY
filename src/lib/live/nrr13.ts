/**
 * NRR 13 — Microsoft 365 Customer Reply (Make, on-demand scenario run).
 * One email from the Nexai Microsoft 365 mailbox, either:
 *   kind "customer_reply":  a reply IN THE SAME THREAD to the customer's original
 *                           message (Graph createReply on reply_to_message_id).
 *   kind "client_handover": a new email to the client's VERIFIED handover address.
 *
 * Request (scenario inputs):
 *   { request_id, kind, mailbox, client_id, client_name, conversation_id, customer_id,
 *     draft_id, draft_version, to, subject, body_text, body_html,
 *     reply_to_message_id, internet_message_id, provider_conversation_id }
 * Response (scenario output "nrr13_response", object or JSON text):
 *   { request_id, status: "sent"|"accepted"|"failed"|"rejected"|"original_not_found",
 *     provider_message_id, internet_message_id, conversation_id, error_code, error }
 *
 * Rules: a customer reply without reply_to_message_id is never requested; if
 * Make can't find the original it must answer "original_not_found" and send
 * nothing (it must not fall back to sendMail). Anything we can't interpret is
 * "uncertain" and is never retried automatically.
 */
import type { MakeApiConfig } from "@/lib/integrations/make-api";
import { outputObject, runAndWait, type RunResult } from "./make-run";

export interface Nrr13Request {
  request_id: string;
  kind: "customer_reply" | "client_handover";
  mailbox: string;
  client_id: string;
  client_name: string;
  conversation_id: string | null;
  customer_id: string | null;
  draft_id: string | null;
  draft_version: number | null;
  to: string;
  subject: string;
  body_text: string;
  body_html: string;
  reply_to_message_id: string | null;
  internet_message_id: string | null;
  provider_conversation_id: string | null;
}

export type Nrr13Outcome =
  | { outcome: "accepted"; providerMessageId: string; internetMessageId: string | null; executionId: string }
  | { outcome: "failed"; errorCode: string; error: string; executionId?: string }
  | { outcome: "uncertain"; errorCode: string; error: string; executionId?: string };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** Plain text to safe HTML: everything escaped, paragraphs and line breaks only. No links, scripts or styles from the text. */
export function textToSafeHtml(text: string): string {
  return text.trim().split(/\n{2,}/).map((p) => `<p>${esc(p).replace(/\n/g, "<br>")}</p>`).join("\n");
}

export function buildNrr13Request(i: Omit<Nrr13Request, "body_html"> & { body_html?: string }): { ok: true; request: Nrr13Request } | { ok: false; reason: string } {
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!UUID.test(i.request_id) || !UUID.test(i.client_id)) return { ok: false, reason: "invalid_id" };
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(i.to) || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(i.mailbox)) return { ok: false, reason: "invalid_address" };
  if (!i.subject.trim() || i.subject.length > 200 || /[\r\n]/.test(i.subject)) return { ok: false, reason: "invalid_subject" };
  if (!i.body_text.trim() || i.body_text.length > 10_000) return { ok: false, reason: "invalid_body" };
  if (i.kind === "customer_reply" && !i.reply_to_message_id) return { ok: false, reason: "original_missing" };
  if (i.kind === "client_handover" && i.reply_to_message_id) return { ok: false, reason: "handover_is_not_a_reply" };
  return { ok: true, request: { ...i, body_html: textToSafeHtml(i.body_text) } };
}

export function interpretNrr13(run: RunResult, requestId: string): Nrr13Outcome {
  if (run.kind === "not_started") return { outcome: "failed", errorCode: `make_${run.reason}`, error: run.message.slice(0, 300) };
  if (run.kind === "uncertain") return { outcome: "uncertain", errorCode: `make_${run.reason}`, error: "Make may or may not have run NRR 13.", executionId: run.executionId };
  if (run.kind === "pending") return { outcome: "uncertain", errorCode: "still_running", error: "NRR 13 was still running when we stopped waiting.", executionId: run.executionId };
  // A scenario error can happen after Graph accepted the email: uncertain, never "failed".
  if (run.kind === "failed") return { outcome: "uncertain", errorCode: "scenario_error", error: run.message.slice(0, 300), executionId: run.executionId };
  const o = outputObject(run.outputs, "nrr13_response");
  if (!o) return { outcome: "uncertain", errorCode: "unreadable_response", error: "NRR 13 returned no readable nrr13_response.", executionId: run.executionId };
  if (o.request_id !== requestId) return { outcome: "uncertain", errorCode: "request_id_mismatch", error: "NRR 13 answered for a different request.", executionId: run.executionId };
  const status = String(o.status ?? "").toLowerCase();
  const pid = typeof o.provider_message_id === "string" ? o.provider_message_id.trim().slice(0, 300) : "";
  const err = typeof o.error === "string" ? o.error.slice(0, 300) : "";
  if (status === "original_not_found") return { outcome: "failed", errorCode: "original_not_found", error: "Microsoft 365 couldn't find the original message, so nothing was sent.", executionId: run.executionId };
  if (status === "failed" || status === "rejected") return { outcome: "failed", errorCode: String(o.error_code ?? status).slice(0, 80), error: err || "Microsoft 365 refused the email.", executionId: run.executionId };
  if ((status === "sent" || status === "accepted") && pid) {
    return { outcome: "accepted", providerMessageId: pid, internetMessageId: typeof o.internet_message_id === "string" ? o.internet_message_id.slice(0, 300) : null, executionId: run.executionId };
  }
  return { outcome: "uncertain", errorCode: pid ? `unknown_status_${status || "none"}` : "missing_provider_id", error: "NRR 13's answer was incomplete.", executionId: run.executionId };
}

export async function sendViaNrr13(cfg: MakeApiConfig, scenarioId: number, request: Nrr13Request, opts: { fetchImpl?: typeof fetch; waitMs?: number; sleep?: (ms: number) => Promise<void> } = {}): Promise<Nrr13Outcome> {
  return interpretNrr13(await runAndWait(cfg, scenarioId, request as unknown as Record<string, unknown>, opts), request.request_id);
}
