/**
 * Brevo transactional email for ONE approved follow-up step to ONE customer.
 * POST /v3/smtp/email → 201 { messageId }. Campaign emails still go through
 * Brevo campaigns (sendNow); one-to-one conversation replies go through
 * Microsoft 365 (NRR 13), never through Brevo.
 *
 * A timeout, network error, 5xx or an answer without messageId is "uncertain"
 * (Brevo may have queued it) and is never retried automatically.
 */
import { BREVO_API_BASE, brevoApiKey } from "@/lib/brevo/api";
import { textToSafeHtml } from "./nrr13";

export interface TransactionalEmail {
  requestId: string; to: string; toName: string | null; senderEmail: string; senderName: string; replyTo: string | null; subject: string; text: string; tags: string[];
  /** Optional List-Unsubscribe value (e.g. "<mailto:replies@…?subject=unsubscribe>"). */
  listUnsubscribe?: string | null;
  /** Extra headers (e.g. List-Unsubscribe + List-Unsubscribe-Post for one-click). They win over listUnsubscribe. */
  headers?: Record<string, string>;
  /** HTML body; defaults to the escaped text. */
  html?: string;
}
import { stagingAllowsEmailTo } from "@/lib/environment";

export type TransactionalOutcome = { outcome: "accepted"; messageId: string } | { outcome: "failed" | "uncertain"; errorCode: string; error: string };

export async function sendTransactional(m: TransactionalEmail, opts: { env?: Record<string, string | undefined>; fetchImpl?: typeof fetch; timeoutMs?: number } = {}): Promise<TransactionalOutcome> {
  const key = brevoApiKey(opts.env);
  if (!key) return { outcome: "failed", errorCode: "not_configured", error: "BREVO_API_KEY isn't configured." };
  if (!stagingAllowsEmailTo(m.to, opts.env)) return { outcome: "failed", errorCode: "staging_blocked", error: "Staging: this address isn't an allow-listed internal test address. Not sent." };
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(m.to) || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(m.senderEmail)) return { outcome: "failed", errorCode: "invalid_address", error: "Invalid address." };
  if (!m.subject.trim() || /[\r\n]/.test(m.subject)) return { outcome: "failed", errorCode: "invalid_subject", error: "Invalid subject." };
  let res: Response;
  try {
    res = await (opts.fetchImpl ?? fetch)(`${BREVO_API_BASE}/smtp/email`, {
      method: "POST",
      headers: { "api-key": key, accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({
        sender: { email: m.senderEmail, name: m.senderName.slice(0, 70) },
        to: [{ email: m.to, ...(m.toName ? { name: m.toName.slice(0, 70) } : {}) }],
        ...(m.replyTo ? { replyTo: { email: m.replyTo } } : {}),
        subject: m.subject.slice(0, 200), textContent: m.text, htmlContent: m.html ?? textToSafeHtml(m.text),
        tags: m.tags.slice(0, 5), headers: { "X-NRR-Request-Id": m.requestId, ...(m.listUnsubscribe ? { "List-Unsubscribe": m.listUnsubscribe.slice(0, 500) } : {}), ...(m.headers ?? {}) },
      }),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000), cache: "no-store", redirect: "error",
    });
  } catch (e) {
    const t = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
    return { outcome: "uncertain", errorCode: t ? "timeout" : "network", error: t ? "Brevo didn't answer in time." : "Brevo couldn't be reached." };
  }
  let body: Record<string, unknown> = {};
  try { body = (await res.json()) as Record<string, unknown>; } catch { /* empty */ }
  if (res.status >= 200 && res.status < 300) {
    const id = typeof body.messageId === "string" ? body.messageId.slice(0, 300) : "";
    return id ? { outcome: "accepted", messageId: id } : { outcome: "uncertain", errorCode: "missing_message_id", error: "Brevo accepted the request but returned no messageId." };
  }
  if (res.status >= 500) return { outcome: "uncertain", errorCode: `http_${res.status}`, error: "Brevo had a server error." };
  return { outcome: "failed", errorCode: `http_${res.status}`, error: typeof body.message === "string" ? body.message.slice(0, 300) : `Brevo refused (HTTP ${res.status}).` };
}
