/**
 * NRR 13 — Microsoft 365 Customer Reply (Make 9340458, on-demand scenario run).
 * One email from the Nexai Microsoft 365 mailbox, either:
 *   kind "customer_reply":  a reply IN THE SAME THREAD to the customer's original
 *                           message (Graph reply on message_id).
 *   kind "client_handover": a new email to the client's VERIFIED handover address.
 *
 * Request: the scenario's EXISTING inputs (confirmed by the Make owner)
 *   request_id, client_id, customer_id, conversation_id, draft_id, draft_version,
 *   message_id, internet_message_id, provider_conversation_id, recipient_email,
 *   reply_to, body_text, approved, simulation_mode, personalisation_json (JSON text),
 *   body_core
 * plus fields the dashboard adds (Make may ignore them): kind, mailbox,
 *   client_name, subject, body_html, and the older names to, reply_to_message_id.
 *
 * Response: the scenario's EXISTING outputs (flat, or inside "nrr13_response")
 *   request_id, status, simulation, sent_count, retry, error
 * plus provider_message_id and internet_message_id (the SENT message's ids).
 * Statuses: sent | simulated | pending_verification (uncertain) | duplicate_request
 * (uncertain) | original_not_found and the other pre-send refusals | failed | error.
 *
 * Rules: a customer reply without the original message id is never requested;
 * if Make can't find the original it must answer original_not_found and send
 * nothing (no fallback to a new email). A send is "accepted" only with a
 * provider message id, sent_count 1 and simulation false. Anything we can't
 * interpret is "uncertain" and is never retried automatically, whatever
 * Make's "retry" says.
 */
import type { MakeApiConfig } from "@/lib/integrations/make-api";
import { splitCore } from "@/lib/personalisation/render";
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
  /** Existing NRR 13 input names. */
  message_id: string | null;
  recipient_email: string;
  reply_to: string | null;
  approved: true;
  simulation_mode: boolean;
  personalisation_json: string;
  body_core: string;
  /** Older dashboard names, kept for compatibility. */
  to: string;
  reply_to_message_id: string | null;
  subject: string;
  body_text: string;
  body_html: string;
  internet_message_id: string | null;
  provider_conversation_id: string | null;
  /** Per-client routing from the dashboard (every client; Make needs no per-client mapping). */
  client_reply_address: string | null;
  /** Addresses this client's customers reply to; Make compares recipients after removing "+..." from the local part. */
  expected_recipients: string[];
}

export interface Nrr13Input {
  request_id: string;
  kind: Nrr13Request["kind"];
  mailbox: string;
  client_id: string;
  client_name: string;
  conversation_id: string | null;
  customer_id: string | null;
  draft_id: string | null;
  draft_version: number | null;
  to: string;
  subject: string;
  /** The exact text a person approved (it may differ from any generated draft). */
  body_text: string;
  reply_to_message_id: string | null;
  internet_message_id: string | null;
  provider_conversation_id: string | null;
  /** Address the customer's next reply should go to (Reply-To); null keeps the mailbox. */
  reply_to?: string | null;
  /** The client's registered reply mailbox and the addresses its replies arrive at. */
  client_reply_address?: string | null;
  expected_recipients?: string[];
  /** Verified facts from the database (nrr_service_personalisation), sent as JSON text. */
  personalisation?: Record<string, unknown> | null;
  /** Live requests are never simulations; tests and dry runs pass true. */
  simulation_mode?: boolean;
}

export type Nrr13Outcome =
  | { outcome: "accepted"; providerMessageId: string; internetMessageId: string | null; executionId: string }
  | { outcome: "failed"; errorCode: string; error: string; executionId?: string }
  | { outcome: "uncertain"; errorCode: string; error: string; executionId?: string;
      /** Ids an uncertain answer carried (e.g. pending_verification). Kept for a read-only check; never proof of sending. */
      candidate?: { providerMessageId: string | null; internetMessageId: string | null } };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** Plain text to safe HTML: everything escaped, paragraphs and line breaks only. No links, scripts or styles from the text. */
export function textToSafeHtml(text: string): string {
  return text.trim().split(/\n{2,}/).map((p) => `<p>${esc(p).replace(/\n/g, "<br>")}</p>`).join("\n");
}

/** The approved text without its greeting line and sign-off (NRR 13's body_core). */
export function bodyCore(text: string, clientName: string): string {
  return splitCore(text, clientName || null).core || text.trim();
}

export function buildNrr13Request(i: Nrr13Input): { ok: true; request: Nrr13Request } | { ok: false; reason: string } {
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
  if (!UUID.test(i.request_id) || !UUID.test(i.client_id)) return { ok: false, reason: "invalid_id" };
  if (!EMAIL.test(i.to) || !EMAIL.test(i.mailbox)) return { ok: false, reason: "invalid_address" };
  if (i.reply_to && !EMAIL.test(i.reply_to)) return { ok: false, reason: "invalid_reply_to" };
  if (i.client_reply_address && !EMAIL.test(i.client_reply_address)) return { ok: false, reason: "invalid_reply_to" };
  if ((i.expected_recipients ?? []).some((a) => !EMAIL.test(a))) return { ok: false, reason: "invalid_reply_to" };
  if (!i.subject.trim() || i.subject.length > 200 || /[\r\n]/.test(i.subject)) return { ok: false, reason: "invalid_subject" };
  if (!i.body_text.trim() || i.body_text.length > 10_000) return { ok: false, reason: "invalid_body" };
  if (/\{\{|\}\}|\[\[|\]\]/.test(i.body_text)) return { ok: false, reason: "unresolved_placeholder" };
  if (i.kind === "customer_reply" && !i.reply_to_message_id) return { ok: false, reason: "original_missing" };
  if (i.kind === "client_handover" && i.reply_to_message_id) return { ok: false, reason: "handover_is_not_a_reply" };
  const p = i.personalisation ?? null;
  if (i.kind === "customer_reply" && p && (p.client_id !== i.client_id || (i.customer_id && p.customer_id !== i.customer_id))) return { ok: false, reason: "identity_mismatch" };
  return { ok: true, request: {
    request_id: i.request_id, kind: i.kind, mailbox: i.mailbox, client_id: i.client_id, client_name: i.client_name, conversation_id: i.conversation_id, customer_id: i.customer_id,
    draft_id: i.draft_id, draft_version: i.draft_version,
    message_id: i.reply_to_message_id, recipient_email: i.to, reply_to: i.reply_to ?? null, approved: true, simulation_mode: i.simulation_mode ?? false,
    personalisation_json: JSON.stringify(p ?? {}), body_core: bodyCore(i.body_text, i.client_name),
    to: i.to, reply_to_message_id: i.reply_to_message_id, subject: i.subject, body_text: i.body_text, body_html: textToSafeHtml(i.body_text),
    internet_message_id: i.internet_message_id, provider_conversation_id: i.provider_conversation_id,
    client_reply_address: i.client_reply_address ?? null, expected_recipients: [...new Set((i.expected_recipients ?? []).map((a) => a.toLowerCase()))].slice(0, 10),
  } };
}

/** Statuses that, by their meaning, are decided before anything is sent. */
const PRE_SEND = new Set(["original_not_found", "not_approved", "live_disabled", "live_locked", "validation_failed", "sender_mismatch", "conversation_mismatch",
  "recipient_mismatch", "blocked", "missing_fields"]);

export function interpretNrr13(run: RunResult, requestId: string): Nrr13Outcome {
  if (run.kind === "not_started") return { outcome: "failed", errorCode: `make_${run.reason}`, error: run.message.slice(0, 300) };
  if (run.kind === "uncertain") return { outcome: "uncertain", errorCode: `make_${run.reason}`, error: "Make may or may not have run NRR 13.", executionId: run.executionId };
  if (run.kind === "pending") return { outcome: "uncertain", errorCode: "still_running", error: "NRR 13 was still running when we stopped waiting.", executionId: run.executionId };
  // A scenario error can happen after Graph accepted the email: uncertain, never "failed".
  if (run.kind === "failed") return { outcome: "uncertain", errorCode: "scenario_error", error: run.message.slice(0, 300), executionId: run.executionId };
  const o = outputObject(run.outputs, "nrr13_response");
  const x = run.executionId;
  if (!o) return { outcome: "uncertain", errorCode: "unreadable_response", error: "NRR 13 returned no readable response.", executionId: x };
  if (o.request_id !== requestId) return { outcome: "uncertain", errorCode: "request_id_mismatch", error: "NRR 13 answered for a different request.", executionId: x };
  const status = String(o.status ?? "").toLowerCase().trim();
  const pid = typeof o.provider_message_id === "string" ? o.provider_message_id.trim().slice(0, 300) : "";
  const err = (typeof o.error === "string" ? o.error : typeof o.error === "object" && o.error ? JSON.stringify(o.error) : "").slice(0, 280);
  const sentCount = typeof o.sent_count === "number" ? o.sent_count : typeof o.sent_count === "string" && /^\d+$/.test(o.sent_count) ? Number(o.sent_count) : null;
  const simulated = o.simulation === true || o.simulation === "true" || status === "simulated";
  const retryNote = o.retry === true || o.retry === "true" ? " (Make suggested a retry; NRR never retries automatically.)" : "";
  if (simulated) {
    // Nothing was sent, but only claim that when Make also says so.
    return sentCount === 0 || sentCount === null ? { outcome: "failed", errorCode: "simulation_only", error: "NRR 13 ran in simulation: nothing was sent.", executionId: x }
      : { outcome: "uncertain", errorCode: "simulation_with_sends", error: "NRR 13 said simulation but reported a send.", executionId: x };
  }
  // A repeated request id means an earlier run may have sent: never "definitely not sent" (Make should replay the first run's stored result).
  if (status === "duplicate_request") return { outcome: "uncertain", errorCode: "duplicate_request", error: "NRR 13 saw this request before and didn't return the first result. Check Sent Items, then reconcile.", executionId: x };
  if (status === "pending_verification") {
    return { outcome: "uncertain", errorCode: "pending_verification", error: "Microsoft 365 accepted the send but it wasn't yet visible in Sent Items. NRR rechecks automatically (read-only); otherwise check Sent Items and reconcile.",
      executionId: x, candidate: { providerMessageId: pid || null, internetMessageId: typeof o.internet_message_id === "string" ? o.internet_message_id.slice(0, 300) : null } };
  }
  if (status === "original_not_found") return { outcome: "failed", errorCode: "original_not_found", error: "Microsoft 365 couldn't find the original message, so nothing was sent.", executionId: x };
  if (PRE_SEND.has(status)) {
    if (sentCount && sentCount > 0) return { outcome: "uncertain", errorCode: `contradictory_${status}`, error: "NRR 13 refused the send but reported one.", executionId: x };
    return { outcome: "failed", errorCode: status, error: (err || `NRR 13 refused the send (${status}).`) + retryNote, executionId: x };
  }
  if (status === "failed" || status === "rejected" || status === "error") {
    // Only "definitely not sent" when Make says sent_count 0; otherwise it may have gone.
    return sentCount === 0 ? { outcome: "failed", errorCode: String(o.error_code ?? status).slice(0, 80), error: (err || "Microsoft 365 refused the email.") + retryNote, executionId: x }
      : { outcome: "uncertain", errorCode: `${status}_without_sent_count`, error: (err || "NRR 13 reported a failure without saying whether anything was sent.") + retryNote, executionId: x };
  }
  if (status === "sent" || status === "accepted") {
    if (sentCount !== null && sentCount !== 1) return { outcome: "uncertain", errorCode: `sent_count_${sentCount}`, error: "NRR 13 reported an unexpected number of emails.", executionId: x };
    if (!pid) return { outcome: "uncertain", errorCode: "missing_provider_id", error: "NRR 13 said sent but returned no Microsoft 365 message id. Check Sent Items, then reconcile.", executionId: x };
    return { outcome: "accepted", providerMessageId: pid, internetMessageId: typeof o.internet_message_id === "string" ? o.internet_message_id.slice(0, 300) : null, executionId: x };
  }
  return { outcome: "uncertain", errorCode: `unknown_status_${status || "none"}`.slice(0, 80), error: "NRR 13's answer was incomplete." + retryNote, executionId: x };
}

export async function sendViaNrr13(cfg: MakeApiConfig, scenarioId: number, request: Nrr13Request, opts: { fetchImpl?: typeof fetch; waitMs?: number; sleep?: (ms: number) => Promise<void> } = {}): Promise<Nrr13Outcome> {
  return interpretNrr13(await runAndWait(cfg, scenarioId, request as unknown as Record<string, unknown>, opts), request.request_id);
}
