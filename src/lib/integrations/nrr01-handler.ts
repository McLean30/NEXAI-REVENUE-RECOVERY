import "server-only";
/**
 * POST /api/nrr01/analyse — the only way the dashboard reaches NRR 01.
 *
 * 1. Demo mode only; valid demo session cookie required (checked here, in
 *    addition to the proxy). Same-origin requests only.
 * 2. Cost control: per-session/IP/global limits; one analysis at a time.
 * 3. Builds the AGGREGATE payload on the server from the fictional database
 *    (the browser only sends the client id and an optional offer).
 * 4. Calls Make.com server-side, validates the AI JSON, and returns only the
 *    validated analysis or a friendly error. Webhook URL, raw responses and
 *    internal details are never returned or logged.
 *
 * Nothing here can send, schedule or approve email, or change eligibility.
 */

import { IS_DEMO_MODE } from "@/lib/config";
import { DEMO_SESSION_COOKIE, getDemoAccessPassword, verifyDemoSessionToken } from "@/lib/auth/demo-session";
import { DEMO_BUSINESS, getDemoContacts } from "@/lib/demo/customer-database";
import { buildNrr01DemoPayload, cleanOffer, toNrr01WebhookBody } from "@/lib/demo/nrr01-payload";
import { analysisGuard as defaultGuard, createAnalysisGuard } from "./analysis-guard";
import { callNrr01Webhook, getNrr01WebhookUrl, NRR01_TIMEOUT_MS, type Nrr01ErrorCode } from "./nrr01-client";
import type { Nrr01Analysis } from "./nrr01-response";

export type AnalyseErrorCode =
  | Nrr01ErrorCode | "unauthenticated" | "forbidden" | "demo_only" | "bad_request" | "unknown_client" | "in_progress" | "busy"
  | "too_many_requests";

export type AnalyseResponse =
  | { ok: true; analysis: Nrr01Analysis; meta: { test_mode: true; segments_sent: number; contacts_summarised: number; verified_eligible_contacts: number; duration_ms: number; completed_at: string } }
  | { ok: false; code: AnalyseErrorCode; message: string; retryable: boolean; retry_after_seconds?: number };

const MESSAGES: Record<AnalyseErrorCode, [status: number, message: string, retryable: boolean]> = {
  unauthenticated: [401, "Your demo session has ended. Please sign in again.", false],
  forbidden: [403, "This request was blocked. Please use the dashboard to run the analysis.", false],
  demo_only: [403, "AI analysis is only available for the fictional demo database.", false],
  bad_request: [400, "The analysis request was not valid. Please refresh the page and try again.", false],
  unknown_client: [404, "Only ABC Plumbing & Heating has a fictional database to analyse.", false],
  in_progress: [409, "An analysis is already running. Please wait for it to finish.", false],
  busy: [503, "The analyser is busy with other requests. Please try again shortly.", true],
  too_many_requests: [429, "Analysis limit reached for now. Please wait before trying again.", true],
  not_configured: [503, "The AI analyser isn't configured on the server yet. Ask an administrator to set it up.", false],
  rejected: [502, "The AI analyser rejected the request. Please try again; if it keeps happening, the scenario needs checking.", true],
  rate_limited: [503, "The AI service is rate limiting requests. Please wait a minute and try again.", true],
  unavailable: [502, "The AI analyser couldn't be reached or had an error. Please try again.", true],
  timeout: [504, "The AI analysis took too long and was stopped. Please try again.", true],
  invalid_response: [502, "The AI returned a response that couldn't be read. Please try again.", true],
  incomplete_response: [502, "The AI response was missing required sections. Please try again.", true],
  no_ai_response: [502, "The analyser accepted the request but returned no AI result. Please try again.", true],
};

function errorResponse(code: AnalyseErrorCode, retryAfterMs?: number): Response {
  const [status, message, retryable] = MESSAGES[code];
  const body: AnalyseResponse = { ok: false, code, message, retryable };
  const headers: Record<string, string> = { "cache-control": "no-store" };
  if (retryAfterMs) {
    body.retry_after_seconds = Math.ceil(retryAfterMs / 1000);
    headers["retry-after"] = String(body.retry_after_seconds);
  }
  return Response.json(body, { status, headers });
}

function readCookie(header: string | null, name: string): string | null {
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

function sameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  if (!origin || !host) return false;
  try {
    if (new URL(origin).host !== host.split(",")[0].trim()) return false;
  } catch {
    return false;
  }
  const site = req.headers.get("sec-fetch-site");
  return !site || site === "same-origin";
}

export interface AnalyseDeps {
  fetchImpl?: typeof fetch;
  env?: Record<string, string | undefined>;
  guard?: ReturnType<typeof createAnalysisGuard>;
  demoMode?: boolean;
  timeoutMs?: number;
}

export async function handleAnalyseRequest(req: Request, deps: AnalyseDeps = {}): Promise<Response> {
  if (!(deps.demoMode ?? IS_DEMO_MODE)) return errorResponse("demo_only");

  // 1. Session (independently of the proxy).
  const env = deps.env ?? process.env;
  const secret = env === process.env ? getDemoAccessPassword() : env.NRR_DEMO_ACCESS_PASSWORD || null;
  const session = await verifyDemoSessionToken(readCookie(req.headers.get("cookie"), DEMO_SESSION_COOKIE), secret);
  if (!session.valid) return errorResponse("unauthenticated");
  if (!sameOrigin(req)) return errorResponse("forbidden");

  // 2. Input: only a client id and an optional offer.
  if (!(req.headers.get("content-type") ?? "").includes("application/json")) return errorResponse("bad_request");
  const raw = await req.text().catch(() => "");
  if (raw.length > 2_000) return errorResponse("bad_request");
  let input: unknown;
  try {
    input = JSON.parse(raw);
  } catch {
    return errorResponse("bad_request");
  }
  if (typeof input !== "object" || input === null || Array.isArray(input)) return errorResponse("bad_request");
  const { client_id: clientId, approved_offer: offer } = input as Record<string, unknown>;
  if (typeof clientId !== "string" || (offer !== undefined && offer !== null && typeof offer !== "string")) return errorResponse("bad_request");
  if (clientId !== DEMO_BUSINESS.clientId) return errorResponse("unknown_client");

  const url = getNrr01WebhookUrl(env);
  if (!url) return errorResponse("not_configured");

  // 3. Cost control and duplicate prevention.
  const ip = (req.headers.get("x-forwarded-for")?.split(",")[0] ?? req.headers.get("x-real-ip") ?? "unknown").trim().slice(0, 64);
  const decision = (deps.guard ?? defaultGuard).acquire(session.sessionId, ip);
  if (!decision.allowed) {
    return errorResponse(decision.reason === "rate_limited" ? "too_many_requests" : decision.reason, decision.retryAfterMs);
  }

  try {
    // 4. Aggregate payload from the fictional database (existing 2B builder).
    const contacts = getDemoContacts(clientId);
    const payload = buildNrr01DemoPayload(contacts, { approvedOffer: cleanOffer(offer) });
    const body = toNrr01WebhookBody(payload);

    const result = await callNrr01Webhook(body, { url, fetchImpl: deps.fetchImpl, timeoutMs: deps.timeoutMs ?? NRR01_TIMEOUT_MS });
    if (!result.ok) {
      console.warn("[nrr01] analysis failed", { code: result.code, status: result.status ?? null, missing: result.missing ?? null, ms: result.durationMs });
      return errorResponse(result.code);
    }
    console.info("[nrr01] analysis completed", { ms: result.durationMs, segments: body.customer_segments.length });
    const ok: AnalyseResponse = {
      ok: true,
      analysis: result.analysis,
      meta: {
        test_mode: true,
        segments_sent: body.customer_segments.length,
        contacts_summarised: payload.database_summary.total_contacts,
        verified_eligible_contacts: payload.database_summary.marketing_eligibility.verified_eligible,
        duration_ms: result.durationMs,
        completed_at: new Date().toISOString(),
      },
    };
    return Response.json(ok, { headers: { "cache-control": "no-store" } });
  } finally {
    decision.release();
  }
}
