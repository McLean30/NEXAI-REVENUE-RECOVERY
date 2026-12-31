import "server-only";
/**
 * Atlas providers. Server-only.
 *
 *  - mock (default): deterministic answers from the facts; no network.
 *  - make: the existing on-demand Make scenario NRR 10 (9299508:
 *    Start Scenario → Atlas Agent with four specialist tools → validated
 *    financial output → Return Data), run through Make's authenticated
 *    scenario-execution API (see src/lib/integrations/make-api.ts).
 *    Enabled only when NRR_ATLAS_MAKE_ENABLED=true AND MAKE_API_ZONE and
 *    MAKE_API_TOKEN are set (server-only). NOT enabled.
 *
 * One request = at most one execution: the caller records the run (unique per
 * request and one active per conversation) before starting it, and a result
 * is only ever fetched again — never re-run — when it is slow or uncertain.
 */

import { getExecution, makeApiConfig, runScenario, type ExecutionOutcome, type RunOutcome } from "@/lib/integrations/make-api";
import { parseAtlasResponse, type AtlasRequest, type AtlasResponse } from "./contract";
import type { AtlasFacts } from "./facts";
import { factLinks, verifiedLink } from "./links";
import { mockAtlas } from "./mock-provider";

export const DEFAULT_ATLAS_SCENARIO_ID = 9299508;

export function atlasScenarioId(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.NRR_ATLAS_SCENARIO_ID ?? DEFAULT_ATLAS_SCENARIO_ID);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_ATLAS_SCENARIO_ID;
}

export function atlasMakeEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.NRR_ATLAS_MAKE_ENABLED === "true" && makeApiConfig(env) !== null;
}

/** The scenario inputs: exactly the Atlas input contract (Start Scenario inputs of the same names). */
export function atlasScenarioInput(req: AtlasRequest, toolToken?: string): Record<string, unknown> {
  return {
    // Single-request token for the specialist tools (/api/atlas/*). Expires with the run (15 min max).
    ...(toolToken ? { intelligence_token: toolToken } : {}),
    request_id: req.request_id, conversation_id: req.conversation_id, operator_id: req.operator_id, client_id: req.client_id,
    campaign_id: req.campaign_id, customer_id: req.customer_id, request_type: req.request_type, message: req.message,
    simulation_mode: req.simulation_mode,
    // NRR 10 has this input; customer facts are only ever supplied by the server (conversation_assist), never from the browser.
    personalisation_json: "{}",
  };
}

/**
 * Find the Atlas answer in the scenario outputs. Expected: a scenario output
 * named `atlas_response` holding the output contract (object or JSON text).
 * Also accepts the contract directly as the outputs object.
 */
export function extractAtlasOutput(outputs: Record<string, unknown> | null): unknown {
  if (!outputs) return null;
  const v = outputs.atlas_response ?? outputs.response ?? (("request_id" in outputs) ? outputs : null);
  if (typeof v === "string") {
    try { return JSON.parse(v); } catch { return null; }
  }
  return v ?? null;
}

export type AtlasRunStep =
  | { state: "answered"; provider: "make"; response: AtlasResponse }
  | { state: "pending" }
  /** Make finished but the answer was unusable, or Make refused: a built-in answer with a warning. */
  | { state: "fallback"; provider: "mock"; response: AtlasResponse; reason: string }
  /** Unknown whether Atlas started; nothing is re-run. */
  | { state: "uncertain"; reason: string };

function fallback(req: AtlasRequest, facts: AtlasFacts, why: string): AtlasRunStep {
  const r = tidyResponse(mockAtlas(req, facts), facts);
  r.warnings = [`The Atlas AI scenario didn't give a usable answer (${why}). This answer comes from the built-in rules.`, ...r.warnings].slice(0, 20);
  return { state: "fallback", provider: "mock", response: r, reason: why };
}

/** Normalise a warning for duplicate detection (case, punctuation and spacing ignored). */
const warningKey = (w: string) => w.toLowerCase().replace(/[^a-z0-9£]+/g, " ").trim();

/**
 * Final checks on any answer before it is stored and shown: links only to
 * records Atlas was given (or fixed section pages), and each warning once.
 */
export function tidyResponse(r: AtlasResponse, facts: Pick<AtlasFacts, "worklists"> | null): AtlasResponse {
  const allowed = factLinks(facts);
  const seen = new Set<string>();
  const warnings = r.warnings.filter((w) => { const k = warningKey(w); if (!k || seen.has(k)) return false; seen.add(k); return true; });
  return {
    ...r,
    warnings,
    recommendations: r.recommendations.map((x) => ({ ...x, link: verifiedLink(x.link, allowed) })),
    opportunities: r.opportunities.map((x) => ({ ...x, link: verifiedLink(x.link, allowed) })),
  };
}

/** Interpret one execution result. */
export function interpretExecution(ex: ExecutionOutcome, req: AtlasRequest, facts: AtlasFacts): AtlasRunStep {
  switch (ex.kind) {
    case "running":
    case "unavailable":
      return { state: "pending" };
    case "not_found":
      return { state: "uncertain", reason: "execution_not_found" };
    case "failed":
      return fallback(req, facts, "scenario_error");
    case "finished": {
      const parsed = parseAtlasResponse(extractAtlasOutput(ex.outputs), req);
      if (!parsed.ok) return fallback(req, facts, parsed.reason);
      if (ex.status === "WARNING") parsed.response.warnings = ["The Atlas AI scenario finished with warnings.", ...parsed.response.warnings].slice(0, 20);
      return { state: "answered", provider: "make", response: tidyResponse(parsed.response, facts) };
    }
  }
}

export interface MakeDeps {
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** How long to keep checking in this request before handing back "pending". */
  waitMs?: number;
  /**
   * Until this time (ms since epoch) a "not found" from Make means "not registered yet", not
   * "doesn't exist": Make can answer 404 for an execution started a moment ago. Without this,
   * the first check straight after starting turned most Atlas requests into "uncertain".
   */
  notFoundGraceUntil?: number;
}

/** How long after starting a run a "not found" execution is still treated as starting. */
export const EXECUTION_REGISTRATION_GRACE_MS = 120_000;

/** Start the scenario. The caller must have recorded the run first. */
export async function startAtlasExecution(req: AtlasRequest, deps: MakeDeps & { toolToken?: string } = {}): Promise<RunOutcome> {
  const cfg = makeApiConfig(deps.env ?? process.env);
  if (!cfg) return { kind: "not_started", status: 0, reason: "unauthorised", message: "Make API isn't configured." };
  return runScenario(cfg, atlasScenarioId(deps.env ?? process.env), atlasScenarioInput(req, deps.toolToken), { fetchImpl: deps.fetchImpl });
}

/** Check (and, within waitMs, keep checking) an execution that has started. Never re-runs. */
export async function awaitAtlasExecution(executionId: string, req: AtlasRequest, facts: AtlasFacts, deps: MakeDeps = {}): Promise<AtlasRunStep> {
  const env = deps.env ?? process.env;
  const cfg = makeApiConfig(env);
  if (!cfg) return { state: "pending" };
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const deadline = Date.now() + (deps.waitMs ?? 30_000);
  // Check every 1–2.5 s: a finished answer is picked up within ~2 s instead of up to 5 s.
  let delay = 1000;
  for (;;) {
    let step = interpretExecution(await getExecution(cfg, atlasScenarioId(env), executionId, { fetchImpl: deps.fetchImpl }), req, facts);
    if (step.state === "uncertain" && step.reason === "execution_not_found" && deps.notFoundGraceUntil && Date.now() < deps.notFoundGraceUntil) step = { state: "pending" };
    if (step.state !== "pending" || Date.now() + delay > deadline) return step;
    await sleep(delay);
    delay = Math.min(delay * 1.5, 2500);
  }
}

/** Mock-only path (Make not enabled). */
export function askAtlasMock(req: AtlasRequest, facts: AtlasFacts): { provider: "mock"; response: AtlasResponse } {
  return { provider: "mock", response: tidyResponse(mockAtlas(req, facts), facts) };
}

export { fallback as atlasFallback };
