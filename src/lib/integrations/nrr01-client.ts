import "server-only";
/** NRR 01 webhook wrapper over the shared Make.com client. */

import { callMakeWebhook, getMakeWebhookUrl, MAKE_TIMEOUT_MS, type MakeErrorCode } from "./make-webhook";
import { parseNrr01Response, type Nrr01Analysis } from "./nrr01-response";
import type { Nrr01WebhookBody } from "@/lib/demo/nrr01-payload";

export const NRR01_TIMEOUT_MS = MAKE_TIMEOUT_MS;
export type Nrr01ErrorCode = MakeErrorCode;
export type Nrr01CallResult =
  | { ok: true; analysis: Nrr01Analysis; durationMs: number }
  | { ok: false; code: Nrr01ErrorCode; status?: number; missing?: string[]; durationMs: number };

export const getNrr01WebhookUrl = (env: Record<string, string | undefined> = process.env) => getMakeWebhookUrl("MAKE_NRR01_WEBHOOK_URL", env);

export async function callNrr01Webhook(
  body: Nrr01WebhookBody,
  opts: { url: URL; fetchImpl?: typeof fetch; timeoutMs?: number; now?: () => number },
): Promise<Nrr01CallResult> {
  const r = await callMakeWebhook(body, {
    ...opts,
    parse: (text) => {
      const p = parseNrr01Response(text);
      return p.ok ? { ok: true, value: p.analysis } : p;
    },
  });
  return r.ok ? { ok: true, analysis: r.data, durationMs: r.durationMs } : r;
}
