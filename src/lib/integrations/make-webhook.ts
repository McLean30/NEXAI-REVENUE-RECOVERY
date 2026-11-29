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
 */

import { MAX_RESPONSE_BYTES } from "./parse-ai-json";

/** Route Handlers allow 60s; leave headroom for everything else. */
export const MAKE_TIMEOUT_MS = 50_000;

export type MakeErrorCode =
  | "not_configured" | "rejected" | "rate_limited" | "unavailable" | "timeout"
  | "invalid_response" | "incomplete_response" | "no_ai_response";

export type MakeCallResult<T> =
  | { ok: true; data: T; durationMs: number }
  | { ok: false; code: MakeErrorCode; status?: number; missing?: string[]; durationMs: number };

/** What a response parser may return. */
export type ParseOutcome<T> =
  | { ok: true; value: T }
  | { ok: false; code: "empty_response" | "no_ai_response" | "invalid_json" | "missing_fields"; missing?: string[] };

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
  if (url.protocol === "https:" && (host === "make.com" || host.endsWith(".make.com")) && !url.username && !url.password) return url;
  if (env.NRR_TEST_ALLOW_LOCAL_WEBHOOK === "1" && url.protocol === "http:" && (host === "127.0.0.1" || host === "localhost")) return url;
  return null;
}

/**
 * Field names from a Make.com 400 response, when it lists them (e.g.
 * {"missing_fields":["x"]} or {"error":"Missing required field: x"}).
 * Only identifier-like names are returned; anything else is dropped.
 */
export function missingFieldsFrom400(text: string): string[] {
  const names = new Set<string>();
  const ident = /^[A-Za-z_][A-Za-z0-9_.]{0,60}$/;
  let obj: unknown;
  try {
    obj = JSON.parse(text);
  } catch {
    obj = null;
  }
  if (obj && typeof obj === "object") {
    for (const key of ["missing_fields", "missing", "required_fields", "fields", "errors"]) {
      const v = (obj as Record<string, unknown>)[key];
      if (Array.isArray(v)) for (const x of v) if (typeof x === "string" && ident.test(x)) names.add(x);
    }
  }
  if (names.size) return [...names].slice(0, 20);
  // Otherwise look for "missing/required field: x" in the error message text only.
  const sources = obj && typeof obj === "object" ? Object.values(obj as Record<string, unknown>).filter((v): v is string => typeof v === "string") : [text];
  for (const src of sources) {
    for (const m of src.slice(0, 2000).matchAll(/\b(?:missing|required)\b[^:\n]{0,30}?\b(?:field|parameter|property|key)s?\b\s*[:=]?\s*["'`]?([A-Za-z_][A-Za-z0-9_.]{1,60})/gi)) names.add(m[1]);
  }
  return [...names].slice(0, 20);
}

export async function callMakeWebhook<T>(
  body: unknown,
  opts: { url: URL; parse: (text: string) => ParseOutcome<T>; fetchImpl?: typeof fetch; timeoutMs?: number; now?: () => number },
): Promise<MakeCallResult<T>> {
  const now = opts.now ?? Date.now;
  const started = now();
  const done = <R extends object>(r: R) => ({ ...r, durationMs: now() - started });
  const isTimeout = (e: unknown) => ["TimeoutError", "AbortError"].includes((e as { name?: string })?.name ?? "");
  let res: Response;
  try {
    res = await (opts.fetchImpl ?? fetch)(opts.url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/plain;q=0.9" },
      body: JSON.stringify(body),
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(opts.timeoutMs ?? MAKE_TIMEOUT_MS),
    });
  } catch (e) {
    return done({ ok: false as const, code: isTimeout(e) ? ("timeout" as const) : ("unavailable" as const) });
  }

  if (!res.ok) {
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
  if (parsed.ok) return done({ ok: true as const, data: parsed.value });
  if (parsed.code === "missing_fields") return done({ ok: false as const, code: "incomplete_response" as const, status: res.status, missing: parsed.missing });
  if (parsed.code === "no_ai_response") return done({ ok: false as const, code: "no_ai_response" as const, status: res.status });
  return done({ ok: false as const, code: "invalid_response" as const, status: res.status });
}
