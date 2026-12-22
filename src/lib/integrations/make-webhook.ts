import "server-only";
/**
 * Shared server-only client for Make.com webhooks (NRR 01, NRR 02).
 *
 * - URLs come only from server environment variables (never NEXT_PUBLIC_,
 *   never sent to the browser, never logged).
 * - Only https://*.make.com URLs are accepted, so a mistyped variable can't
 *   send data elsewhere. Local mock servers are allowed only when
 *   NRR_TEST_ALLOW_LOCAL_WEBHOOK=1 (automated tests).
 * - Redirects are refused; responses are size- and time-limited.
 * - Optional request authentication: when MAKE_WEBHOOK_API_KEY is set, every
 *   call carries it in the `x-make-apikey` header, which Make.com checks when
 *   the webhook has "API key authentication" turned on. Unset = unchanged
 *   behaviour. A set but malformed key fails closed (nothing is sent). The key
 *   is never logged or returned.
 */

import { MAX_RESPONSE_BYTES } from "./parse-ai-json";
import { missingFieldsFrom400, safeErrorDetail } from "./make-text";

export { missingFieldsFrom400, safeErrorDetail } from "./make-text";

/** Route Handlers allow 60s; leave headroom for everything else. */
export const MAKE_TIMEOUT_MS = 50_000;

export type MakeErrorCode =
  | "not_configured" | "rejected" | "rate_limited" | "unavailable" | "timeout"
  | "invalid_response" | "incomplete_response" | "no_ai_response" | "invalid_personalisation" | "unsafe_response";

export type MakeCallResult<T> =
  | { ok: true; data: T; status: number; durationMs: number }
  | { ok: false; code: MakeErrorCode; status?: number; missing?: string[]; detail?: string; durationMs: number };

/** What a response parser may return. */
export type ParseOutcome<T> =
  | { ok: true; value: T }
  | { ok: false; code: "empty_response" | "no_ai_response" | "invalid_json" | "missing_fields" | "invalid_personalisation" | "unsafe_response"; missing?: string[] };

import { stagingAllowsWebhook } from "@/lib/environment";

export function getMakeWebhookUrl(name: string, env: Record<string, string | undefined> = process.env): URL | null {
  const raw = env[name]?.trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  // Staging: only exact allow-listed test-scenario webhooks (lib/environment.ts).
  if (url.protocol === "https:" && (host === "make.com" || host.endsWith(".make.com")) && !url.username && !url.password) return stagingAllowsWebhook(url, env) ? url : null;
  if (env.NRR_TEST_ALLOW_LOCAL_WEBHOOK === "1" && url.protocol === "http:" && (host === "127.0.0.1" || host === "localhost")) return url;
  return null;
}

/** Header Make.com reads for webhook API-key authentication. */
export const MAKE_API_KEY_HEADER = "x-make-apikey";

/**
 * The optional webhook API key. `null` = not configured (no header sent);
 * `false` = configured but unusable, so the caller must not send the request.
 */
export function getMakeApiKey(env: Record<string, string | undefined> = process.env): string | null | false {
  const raw = env.MAKE_WEBHOOK_API_KEY?.trim();
  if (!raw) return null;
  return /^[\x21-\x7e]{16,256}$/.test(raw) ? raw : false;
}

export async function callMakeWebhook<T>(
  body: unknown,
  opts: {
    url: URL;
    parse: (text: string) => ParseOutcome<T>;
    /** Optionally treat a 4xx body as an expected outcome (e.g. a safety block) instead of an error. */
    parseClientError?: (status: number, text: string) => T | null;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    now?: () => number;
    /** Environment to read MAKE_WEBHOOK_API_KEY from (tests); defaults to process.env. */
    env?: Record<string, string | undefined>;
  },
): Promise<MakeCallResult<T>> {
  const now = opts.now ?? Date.now;
  const started = now();
  const done = <R extends object>(r: R) => ({ ...r, durationMs: now() - started });
  const apiKey = getMakeApiKey(opts.env);
  if (apiKey === false) return done({ ok: false as const, code: "not_configured" as const });
  const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json, text/plain;q=0.9" };
  if (apiKey) headers[MAKE_API_KEY_HEADER] = apiKey;
  const isTimeout = (e: unknown) => ["TimeoutError", "AbortError"].includes((e as { name?: string })?.name ?? "");
  let res: Response;
  try {
    res = await (opts.fetchImpl ?? fetch)(opts.url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(opts.timeoutMs ?? MAKE_TIMEOUT_MS),
    });
  } catch (e) {
    return done({ ok: false as const, code: isTimeout(e) ? ("timeout" as const) : ("unavailable" as const) });
  }

  if (!res.ok) {
    if (res.status >= 400 && res.status < 500 && res.status !== 429 && opts.parseClientError) {
      const text = (await res.text().catch(() => "")).slice(0, 5000);
      const expected = opts.parseClientError(res.status, text);
      if (expected !== null) return done({ ok: true as const, data: expected, status: res.status });
      const missing = missingFieldsFrom400(text);
      const detail = safeErrorDetail(text);
      return done({ ok: false as const, code: "rejected" as const, status: res.status, ...(missing.length ? { missing } : {}), ...(detail ? { detail } : {}) });
    }
    if (res.status === 400) {
      const text = await res.text().catch(() => "");
      const missing = missingFieldsFrom400(text.slice(0, 5000));
      return done({ ok: false as const, code: "rejected" as const, status: 400, ...(missing.length ? { missing } : {}) });
    }
    await res.body?.cancel().catch(() => {});
    const code: MakeErrorCode = res.status === 429 ? "rate_limited" : res.status >= 400 && res.status < 500 ? "rejected" : "unavailable";
    return done({ ok: false as const, code, status: res.status });
  }

  if (Number(res.headers.get("content-length") ?? 0) > MAX_RESPONSE_BYTES) {
    await res.body?.cancel().catch(() => {});
    return done({ ok: false as const, code: "invalid_response" as const, status: res.status });
  }
  let text: string;
  try {
    text = await res.text();
  } catch (e) {
    return done({ ok: false as const, code: isTimeout(e) ? ("timeout" as const) : ("unavailable" as const) });
  }
  if (text.length > MAX_RESPONSE_BYTES) return done({ ok: false as const, code: "invalid_response" as const, status: res.status });

  const parsed = opts.parse(text);
  if (parsed.ok) return done({ ok: true as const, data: parsed.value, status: res.status });
  if (parsed.code === "missing_fields") return done({ ok: false as const, code: "incomplete_response" as const, status: res.status, missing: parsed.missing });
  if (parsed.code === "no_ai_response") return done({ ok: false as const, code: "no_ai_response" as const, status: res.status });
  if (parsed.code === "invalid_personalisation") return done({ ok: false as const, code: "invalid_personalisation" as const, status: res.status, missing: parsed.missing });
  if (parsed.code === "unsafe_response") return done({ ok: false as const, code: "unsafe_response" as const, status: res.status, missing: parsed.missing });
  return done({ ok: false as const, code: "invalid_response" as const, status: res.status });
}
