import "server-only";
/**
 * Make (make.com) API v2 client for on-demand scenarios. Server-only.
 *
 * Verified against Make's official TypeScript SDK (@makehq/sdk 1.23.0, the
 * code Make publishes for its own API), because developers.make.com isn't
 * reachable from this build environment:
 *
 *   Run:     POST https://{zone}/api/v2/scenarios/{scenarioId}/run
 *            body { data: {...scenario inputs}, responsive: boolean, callbackUrl? }
 *            → { executionId, status?: 1 | 2 | 3, outputs? }
 *            (status 1 = success, 2 = success with warnings, 3 = failed; status
 *            and outputs only when responsive). The scenario must be active,
 *            and a scenario can't run twice concurrently ("Scenario is already
 *            being executed").
 *   Result:  GET https://{zone}/api/v2/scenarios/{scenarioId}/executions/{executionId}?maxBytes=
 *            → { status: "RUNNING" | "SUCCESS" | "WARNING" | "ERROR", outputs?, error?: { name, message, causeModule? } }
 *   Auth:    Authorization: Token <API token>   (scopes: scenarios:run, scenarios:read)
 *   Errors:  JSON { message, detail?, suberrors?: [{ message }] } with the HTTP status.
 *
 * We always run with responsive=false: Make returns the executionId
 * immediately and we poll for the result, so a slow scenario never looks like
 * a failure. If the run request's outcome is unknown (network error, timeout,
 * 5xx, unreadable 2xx) it is "uncertain" and is NEVER retried automatically —
 * a retry could start a second, billable execution.
 *
 * The token is read from the server environment only and never logged or returned.
 */

export const MAKE_API_TOKEN_ENV = "MAKE_API_TOKEN";
export const MAKE_API_ZONE_ENV = "MAKE_API_ZONE";

const ZONE = /^(eu1|eu2|us1|us2)\.make\.com$/;

export interface MakeApiConfig {
  zone: string;
  token: string;
}

/** Null unless both a valid zone and a plausible token are configured. */
import { stagingBlocksAlways } from "@/lib/environment";

export function makeApiConfig(env: Record<string, string | undefined> = process.env): MakeApiConfig | null {
  if (stagingBlocksAlways(env)) return null; // staging: the Make API (NRR 09C, 10, 13 runs) is never used
  const zone = env[MAKE_API_ZONE_ENV]?.trim().toLowerCase() ?? "";
  const token = env[MAKE_API_TOKEN_ENV]?.trim() ?? "";
  if (!ZONE.test(zone) || !/^[\x21-\x7e]{20,200}$/.test(token)) return null;
  return { zone, token };
}

export type RunOutcome =
  | { kind: "started"; executionId: string }
  /** Make refused before starting (4xx it documents); safe to fix and ask again. */
  | { kind: "not_started"; status: number; reason: "already_running" | "inactive" | "unauthorised" | "not_found" | "rate_limited" | "rejected"; message: string }
  /** We can't tell whether an execution started. Never retry automatically. */
  | { kind: "uncertain"; reason: "timeout" | "network" | "server_error" | "unreadable"; status?: number };

export type ExecutionOutcome =
  | { kind: "running" }
  | { kind: "finished"; status: "SUCCESS" | "WARNING"; outputs: Record<string, unknown> | null }
  | { kind: "failed"; error: { name: string; message: string } }
  /** Couldn't read the result right now (network, 5xx, 429). Ask again later; nothing is re-run. */
  | { kind: "unavailable"; status?: number }
  | { kind: "not_found" };

const EXEC_ID = /^[A-Za-z0-9_-]{8,100}$/;
const short = (s: unknown) => (typeof s === "string" ? s.replace(/\s+/g, " ").slice(0, 200) : "");

async function errorMessage(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { message?: unknown; detail?: unknown };
    return short(body.detail) || short(body.message) || res.statusText;
  } catch {
    return res.statusText;
  }
}

export async function runScenario(
  cfg: MakeApiConfig,
  scenarioId: number,
  data: Record<string, unknown>,
  opts: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<RunOutcome> {
  let res: Response;
  try {
    res = await (opts.fetchImpl ?? fetch)(`https://${cfg.zone}/api/v2/scenarios/${scenarioId}/run`, {
      method: "POST",
      headers: { authorization: `Token ${cfg.token}`, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ data, responsive: false }),
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000),
    });
  } catch (e) {
    const name = (e as { name?: string })?.name ?? "";
    return { kind: "uncertain", reason: name === "TimeoutError" || name === "AbortError" ? "timeout" : "network" };
  }
  if (res.ok) {
    try {
      const body = (await res.json()) as { executionId?: unknown };
      if (typeof body.executionId === "string" && EXEC_ID.test(body.executionId)) return { kind: "started", executionId: body.executionId };
    } catch { /* fall through */ }
    return { kind: "uncertain", reason: "unreadable", status: res.status };
  }
  // Only these documented client errors are definite refusals (the SDK treats the same set as "not started").
  if ([400, 401, 403, 404, 409, 422, 429].includes(res.status)) {
    const message = await errorMessage(res);
    const reason: Extract<RunOutcome, { kind: "not_started" }>["reason"] =
      /already being executed/i.test(message) ? "already_running"
      : /not activated|inactive/i.test(message) ? "inactive"
      : res.status === 401 || res.status === 403 ? "unauthorised"
      : res.status === 404 ? "not_found"
      : res.status === 429 ? "rate_limited" : "rejected";
    return { kind: "not_started", status: res.status, reason, message };
  }
  await res.body?.cancel().catch(() => {});
  return { kind: "uncertain", reason: "server_error", status: res.status };
}

export async function getExecution(
  cfg: MakeApiConfig,
  scenarioId: number,
  executionId: string,
  opts: { fetchImpl?: typeof fetch; timeoutMs?: number; maxBytes?: number } = {},
): Promise<ExecutionOutcome> {
  if (!EXEC_ID.test(executionId)) return { kind: "not_found" };
  let res: Response;
  try {
    res = await (opts.fetchImpl ?? fetch)(
      `https://${cfg.zone}/api/v2/scenarios/${scenarioId}/executions/${encodeURIComponent(executionId)}?maxBytes=${opts.maxBytes ?? 200_000}`,
      { headers: { authorization: `Token ${cfg.token}`, accept: "application/json" }, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000) },
    );
  } catch {
    return { kind: "unavailable" };
  }
  if (res.status === 404) return { kind: "not_found" };
  if (!res.ok) { await res.body?.cancel().catch(() => {}); return { kind: "unavailable", status: res.status }; }
  let body: { status?: unknown; outputs?: unknown; error?: { name?: unknown; message?: unknown } };
  try { body = await res.json(); } catch { return { kind: "unavailable", status: res.status }; }
  switch (body.status) {
    case "RUNNING": return { kind: "running" };
    case "SUCCESS":
    case "WARNING":
      return { kind: "finished", status: body.status, outputs: body.outputs && typeof body.outputs === "object" && !Array.isArray(body.outputs) ? (body.outputs as Record<string, unknown>) : null };
    case "ERROR":
      return { kind: "failed", error: { name: short(body.error?.name) || "Error", message: short(body.error?.message) || "The scenario failed." } };
    default:
      return { kind: "unavailable", status: res.status };
  }
}
