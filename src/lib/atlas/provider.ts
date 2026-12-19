import "server-only";
/**
 * Atlas providers. Server-only.
 *
 *  - mock (default): deterministic answers from the facts; no network.
 *  - make: the existing Make NRR 10 scenario, only when
 *    NRR_ATLAS_MAKE_ENABLED=true and NRR_MAKE_ATLAS_WEBHOOK_URL is a
 *    https://*.make.com URL. It receives only the input contract; the 10A–10D
 *    sub-scenarios are expected to read intelligence from the
 *    /api/atlas/* boundaries (prepared, disabled). Any invalid answer falls
 *    back to the mock with a warning — Atlas never fails silently.
 */

import { callMakeWebhook, getMakeWebhookUrl } from "@/lib/integrations/make-webhook";
import { parseAtlasResponse, type AtlasRequest, type AtlasResponse } from "./contract";
import type { AtlasFacts } from "./facts";
import { mockAtlas } from "./mock-provider";

export const ATLAS_WEBHOOK_ENV = "NRR_MAKE_ATLAS_WEBHOOK_URL";

export function atlasMakeEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.NRR_ATLAS_MAKE_ENABLED === "true" && getMakeWebhookUrl(ATLAS_WEBHOOK_ENV, env) !== null;
}

export async function askAtlasProvider(
  req: AtlasRequest,
  facts: AtlasFacts,
  opts: { env?: Record<string, string | undefined>; fetchImpl?: typeof fetch } = {},
): Promise<{ provider: "mock" | "make"; response: AtlasResponse }> {
  const env = opts.env ?? process.env;
  if (!atlasMakeEnabled(env)) return { provider: "mock", response: mockAtlas(req, facts) };
  const url = getMakeWebhookUrl(ATLAS_WEBHOOK_ENV, env)!;
  const res = await callMakeWebhook<AtlasResponse>(req, {
    url, env, fetchImpl: opts.fetchImpl, timeoutMs: 45_000,
    parse: (text) => {
      let json: unknown;
      try { json = JSON.parse(text); } catch { return { ok: false, code: "invalid_json" }; }
      const p = parseAtlasResponse(json, req);
      return p.ok ? { ok: true, value: p.response } : { ok: false, code: "missing_fields", missing: [p.reason] };
    },
  });
  if (res.ok) return { provider: "make", response: res.data };
  const fallback = mockAtlas(req, facts);
  fallback.warnings = [`The Atlas AI service didn't give a usable answer (${res.code}). This answer comes from the built-in rules.`, ...fallback.warnings].slice(0, 20);
  return { provider: "mock", response: fallback };
}
