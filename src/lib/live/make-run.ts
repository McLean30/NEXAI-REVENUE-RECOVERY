/**
 * Run an on-demand Make scenario and wait (briefly) for its outputs. Builds on
 * make-api.ts: a start whose outcome is unknown is "uncertain" and is NEVER
 * retried here. A run that is still going when we stop waiting is "pending"
 * with its execution id, so it can be checked later without re-running.
 */
import { getExecution, runScenario, type MakeApiConfig } from "@/lib/integrations/make-api";

export type RunResult =
  | { kind: "finished"; executionId: string; outputs: Record<string, unknown> | null; warning: boolean }
  | { kind: "failed"; executionId: string; message: string }
  | { kind: "not_started"; reason: string; message: string }
  | { kind: "uncertain"; reason: string; executionId?: string }
  | { kind: "pending"; executionId: string };

export async function runAndWait(cfg: MakeApiConfig, scenarioId: number, data: Record<string, unknown>,
  opts: { fetchImpl?: typeof fetch; waitMs?: number; sleep?: (ms: number) => Promise<void> } = {}): Promise<RunResult> {
  const run = await runScenario(cfg, scenarioId, data, { fetchImpl: opts.fetchImpl });
  if (run.kind === "uncertain") return { kind: "uncertain", reason: run.reason };
  if (run.kind === "not_started") return { kind: "not_started", reason: run.reason, message: run.message };
  // Just started: Make can answer "not found" until it has registered the execution.
  return awaitExecution(cfg, scenarioId, run.executionId, { ...opts, notFoundGraceUntil: Date.now() + REGISTRATION_GRACE_MS });
}

/** How long after starting a run a "not found" execution still counts as starting (see awaitExecution). */
export const REGISTRATION_GRACE_MS = 120_000;

export async function awaitExecution(cfg: MakeApiConfig, scenarioId: number, executionId: string,
  opts: { fetchImpl?: typeof fetch; waitMs?: number; sleep?: (ms: number) => Promise<void>; notFoundGraceUntil?: number } = {}): Promise<RunResult> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const deadline = Date.now() + (opts.waitMs ?? 25_000);
  let delay = 1000;
  for (;;) {
    const ex = await getExecution(cfg, scenarioId, executionId, { fetchImpl: opts.fetchImpl });
    if (ex.kind === "finished") return { kind: "finished", executionId, outputs: ex.outputs, warning: ex.status === "WARNING" };
    if (ex.kind === "failed") return { kind: "failed", executionId, message: ex.error.message };
    // A 404 straight after starting means "not registered yet"; after the grace period it is uncertain (never re-run).
    if (ex.kind === "not_found" && !(opts.notFoundGraceUntil && Date.now() < opts.notFoundGraceUntil)) return { kind: "uncertain", reason: "execution_not_found", executionId };
    if (Date.now() + delay > deadline) return { kind: "pending", executionId };
    await sleep(delay);
    delay = Math.min(delay * 1.5, 4000);
  }
}

/** A scenario output that may be an object or JSON text. */
export function outputObject(outputs: Record<string, unknown> | null, name: string): Record<string, unknown> | null {
  if (!outputs) return null;
  const v = outputs[name] ?? outputs;
  if (typeof v === "string") { try { const p = JSON.parse(v); return p && typeof p === "object" && !Array.isArray(p) ? p : null; } catch { return null; } }
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}
