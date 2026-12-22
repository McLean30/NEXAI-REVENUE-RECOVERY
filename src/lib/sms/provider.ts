import "server-only";
/**
 * SMS provider abstraction. Server-only: webhook URLs, device ids and keys
 * never reach the browser.
 *
 *  - SimulationProvider: no network at all. Used whenever SMS isn't fully
 *    enabled, in tests and in Preview.
 *  - MakeTextbeeProvider: calls the existing Make NRR 07 scenario. Even then
 *    the request carries simulation:true unless every live switch is on.
 *
 * Transport errors after a request may have reached Make (timeouts, 5xx,
 * unreadable answers) are "uncertain" and are never retried automatically.
 */

import { callMakeWebhook, getMakeWebhookUrl } from "@/lib/integrations/make-webhook";
import type { SmsConfig } from "./config";
import { parseNrr07Response, type Nrr07Request, type ParsedNrr07Response } from "./nrr07";

export interface SmsProvider {
  readonly name: "simulation" | "make_textbee";
  submit(request: Nrr07Request): Promise<ParsedNrr07Response>;
}

export const SMS_WEBHOOK_ENV = "NRR_MAKE_SMS_SEND_WEBHOOK_URL";

export class SimulationProvider implements SmsProvider {
  readonly name = "simulation" as const;
  async submit(request: Nrr07Request): Promise<ParsedNrr07Response> {
    return {
      outcome: "simulated",
      simulation: true,
      acceptedCount: request.messages.length,
      perMessage: request.messages.map((m) => ({ customer_id: m.customer_id, status: "simulated" })),
    };
  }
}

/** How long NRR waits for NRR 07 (pages calling it allow 90 s: export const maxDuration = 90). */
export const NRR07_TIMEOUT_MS = 55_000;

export class MakeTextbeeProvider implements SmsProvider {
  readonly name = "make_textbee" as const;
  constructor(private readonly url: URL, private readonly env: Record<string, string | undefined>, private readonly fetchImpl?: typeof fetch) {}

  async submit(request: Nrr07Request): Promise<ParsedNrr07Response> {
    let parsed = null as ParsedNrr07Response | null;
    const res = await callMakeWebhook<ParsedNrr07Response>(request, {
      url: this.url,
      env: this.env,
      fetchImpl: this.fetchImpl,
      // NRR 07 now looks up each Textbee message id before answering; a late answer is recorded as uncertain (never resent).
      timeoutMs: NRR07_TIMEOUT_MS,
      parse: (text) => {
        parsed = parseNrr07Response(text, { requestId: request.request_id, simulation: request.simulation });
        return { ok: true, value: parsed };
      },
      parseClientError: (status, text) => {
        // A 4xx means Make refused before sending: safe to fix and resubmit.
        const p = parseNrr07Response(text, { requestId: request.request_id, simulation: request.simulation });
        return p.outcome === "uncertain" ? { ...p, outcome: "rejected", note: `http_${status}` } : p;
      },
    });
    if (res.ok) return res.data;
    if (parsed) return parsed;
    const certainNotSent = res.code === "not_configured" || res.code === "rejected" || res.code === "rate_limited";
    return {
      outcome: certainNotSent ? (res.code === "not_configured" ? "disabled" : "rejected") : "uncertain",
      simulation: request.simulation,
      acceptedCount: null,
      perMessage: [],
      note: res.code,
    };
  }
}

/** The provider for the current configuration. Anything short of fully configured gets the simulator. */
export function providerFor(config: SmsConfig, env: Record<string, string | undefined> = process.env, fetchImpl?: typeof fetch): SmsProvider {
  if (!config.enabled || !config.makeEnabled) return new SimulationProvider();
  const url = getMakeWebhookUrl(SMS_WEBHOOK_ENV, env);
  if (!url) return new SimulationProvider();
  return new MakeTextbeeProvider(url, env, fetchImpl);
}
