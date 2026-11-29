import "server-only";
/**
 * Server-only client for the Make.com NRR 01 webhook.
 *
 * - The URL comes only from MAKE_NRR01_WEBHOOK_URL (never NEXT_PUBLIC_, never
 *   sent to the browser, never logged).
 * - Only https://*.make.com URLs are accepted, so a mistyped variable can't
 *   send data elsewhere. (Local mock servers are allowed only when
 *   NRR_TEST_ALLOW_LOCAL_WEBHOOK=1, for automated tests.)
 * - Redirects are refused; responses are size-limited and time-limited.
 */

import { MAX_RESPONSE_BYTES, parseNrr01Response, type Nrr01Analysis } from "./nrr01-response";
import type { Nrr01WebhookBody } from "@/lib/demo/nrr01-payload";

/** Our Route Handler allows 60s; leave headroom for everything else. */
export const NRR01_TIMEOUT_MS = 50_000;

export type Nrr01ErrorCode =
  | "not_configured" | "rejected" | "rate_limited" | "unavailable" | "timeout"
  | "invalid_response" | "incomplete_response" | "no_ai_response";

export type Nrr01CallResult =
  | { ok: true; analysis: Nrr01Analysis; durationMs: number }
  | { ok: false; code: Nrr01ErrorCode; status?: number; missing?: string[]; durationMs: number };

export function getNrr01WebhookUrl(env: Record<string, string | undefined> = process.env): URL | null {
  const raw = env.MAKE_NRR01_WEBHOOK_URL?.trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol === "https:" && (host === "make.com" || host.endsWith(".make.com")) && !url.username && !url.password) return url;
  if (env.NRR_TEST_ALLOW_LOCAL_WEBHOOK === "1" && url.protocol === "http:" && (host === "127.0.0.1" || host === "localhost")) return url;
  return null;
}

export async function callNrr01Webhook(
  body: Nrr01WebhookBody,
  opts: { url: URL; fetchImpl?: typeof fetch; timeoutMs?: number; now?: () => number },
): Promise<Nrr01CallResult> {
  const now = opts.now ?? Date.now;
  const started = now();
  const done = <T extends object>(r: T) => ({ ...r, durationMs: now() - started });
  let res: Response;
  try {
    res = await (opts.fetchImpl ?? fetch)(opts.url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/plain;q=0.9" },
      body: JSON.stringify(body),
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(opts.timeoutMs ?? NRR01_TIMEOUT_MS),
    });
  } catch (e) {
    const name = (e as { name?: string })?.name;
    return done({ ok: false as const, code: name === "TimeoutError" || name === "AbortError" ? ("timeout" as const) : ("unavailable" as const) });
  }

  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    const code: Nrr01ErrorCode = res.status === 429 ? "rate_limited" : res.status >= 400 && res.status < 500 ? "rejected" : "unavailable";
    return done({ ok: false as const, code, status: res.status });
  }

  const declared = Number(res.headers.get("content-length") ?? 0);
  if (declared > MAX_RESPONSE_BYTES) {
    await res.body?.cancel().catch(() => {});
    return done({ ok: false as const, code: "invalid_response" as const, status: res.status });
  }
  let text: string;
  try {
    text = await res.text();
  } catch (e) {
    const name = (e as { name?: string })?.name;
    return done({ ok: false as const, code: name === "TimeoutError" || name === "AbortError" ? ("timeout" as const) : ("unavailable" as const) });
  }
  if (text.length > MAX_RESPONSE_BYTES) return done({ ok: false as const, code: "invalid_response" as const, status: res.status });

  const parsed = parseNrr01Response(text);
  if (parsed.ok) return done({ ok: true as const, analysis: parsed.analysis });
  if (parsed.code === "missing_fields") return done({ ok: false as const, code: "incomplete_response" as const, status: res.status, missing: parsed.missing });
  if (parsed.code === "no_ai_response") return done({ ok: false as const, code: "no_ai_response" as const, status: res.status });
  return done({ ok: false as const, code: "invalid_response" as const, status: res.status });
}
