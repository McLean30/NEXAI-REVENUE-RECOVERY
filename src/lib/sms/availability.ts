import "server-only";
/**
 * On-demand device availability check before a real send.
 *
 * Runs the existing NRR 09B "Device Health" scenario (9292507) once through
 * Make's scenario-run API with inputs { request_id, device_id, check_kind:
 * "pre_send" }. NRR 09B then posts its result to /api/sms/device-health with
 * check_kind "pre_send"; only such a check from the last 10 minutes (online,
 * sending available) lets the database prepare a live batch.
 *
 * Disabled unless NRR_SMS_AVAILABILITY_CHECK_ENABLED=true and the Make API is
 * configured. NRR 09B must accept those inputs (see
 * docs/make-integration-contracts.md); its 12-hour schedule is unchanged.
 */

import { randomUUID } from "node:crypto";
import { makeApiConfig, runScenario, type RunOutcome } from "@/lib/integrations/make-api";

export const DEFAULT_DEVICE_HEALTH_SCENARIO_ID = 9292507;

export function availabilityCheckEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.NRR_SMS_AVAILABILITY_CHECK_ENABLED === "true" && makeApiConfig(env) !== null;
}

export async function requestAvailabilityCheck(
  deviceRef: string,
  opts: { env?: Record<string, string | undefined>; fetchImpl?: typeof fetch } = {},
): Promise<{ requested: false; reason: "disabled" | "invalid_device" } | { requested: true; requestId: string; run: RunOutcome }> {
  const env = opts.env ?? process.env;
  if (!availabilityCheckEnabled(env)) return { requested: false, reason: "disabled" };
  if (!/^[A-Za-z0-9_-]{4,100}$/.test(deviceRef)) return { requested: false, reason: "invalid_device" };
  const n = Number(env.NRR_SMS_DEVICE_HEALTH_SCENARIO_ID ?? DEFAULT_DEVICE_HEALTH_SCENARIO_ID);
  const scenarioId = Number.isInteger(n) && n > 0 ? n : DEFAULT_DEVICE_HEALTH_SCENARIO_ID;
  const requestId = randomUUID();
  const run = await runScenario(makeApiConfig(env)!, scenarioId, { request_id: requestId, device_id: deviceRef, check_kind: "pre_send" }, { fetchImpl: opts.fetchImpl });
  return { requested: true, requestId, run };
}
