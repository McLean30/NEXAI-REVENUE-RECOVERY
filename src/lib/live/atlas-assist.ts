import "server-only";
/**
 * conversation_assist through NRR 10 (Make scenario 9299508), advisory only.
 * The scenario gets ids and a single-request token; it reads ONE conversation's
 * context (this client's messages, recorded facts, checklist and PUBLISHED
 * knowledge) from /api/atlas/conversation-context while the token is valid
 * (10 minutes). No integration tokens, other clients' data or review-queue
 * content are included. The answer (`atlas_response`) is validated by the same
 * guards as the mock agent; on any problem the local rules answer instead, and
 * the source label says which produced it.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { extractAtlasOutput } from "@/lib/atlas/provider";
import { makeApiConfig } from "@/lib/integrations/make-api";
import { agentRequest, parseAgentAnswer } from "@/lib/conversations/agent";
import { localAssist, type AssistInput, type AssistOutput } from "@/lib/conversations/assist";
import { NRR10_SCENARIO_ID } from "./config";
import { runAndWait } from "./make-run";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export async function makeAssist(db: Db, input: AssistInput,
  ids: { conversationId: string; clientId: string; operatorId: string; customerId?: string | null; campaignId?: string | null; personalisation?: Record<string, unknown> | null },
  deps: { env?: Record<string, string | undefined>; fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void>; waitMs?: number } = {}): Promise<AssistOutput> {
  const env = deps.env ?? process.env;
  const make = makeApiConfig(env);
  const local = (why: string) => { const o = localAssist(input); o.warnings = [`Atlas AI (NRR 10) didn't give a usable answer (${why}). This answer comes from the local rules.`, ...o.warnings]; return o; };
  if (!make) return local("not configured");
  const requestId = randomUUID();
  const token = randomBytes(32).toString("base64url");
  const scenarioId = Number(env.NRR_ATLAS_SCENARIO_ID ?? NRR10_SCENARIO_ID) || NRR10_SCENARIO_ID;
  // Verified facts (database) go into the context the tool endpoint serves, never anything the browser sent.
  const context = { client_id: ids.clientId, conversation_id: ids.conversationId, ...agentRequest(input), personalisation: ids.personalisation ?? null };
  const { error } = await db.rpc("nrr_atlas_assist_begin", { p_conversation_id: ids.conversationId, p_request_id: requestId, p_context: context,
    p_token_sha256: createHash("sha256").update(token).digest("hex"), p_scenario_id: scenarioId });
  if (error) return local(error.code === "23505" ? "another request is still running for this conversation" : error.details === "paused" ? "paused" : "couldn't start");
  const run = await runAndWait(make, scenarioId, { request_id: requestId, request_type: "conversation_assist", client_id: ids.clientId, conversation_id: ids.conversationId,
    operator_id: ids.operatorId, campaign_id: ids.campaignId ?? null, customer_id: ids.customerId ?? null, personalisation_json: JSON.stringify(ids.personalisation ?? {}),
    intelligence_token: token, message: "Assist with this customer conversation.", simulation_mode: true }, { fetchImpl: deps.fetchImpl, sleep: deps.sleep, waitMs: deps.waitMs ?? 25_000 });
  const update = (status: string, extra: Record<string, unknown> = {}) => db.rpc("nrr_atlas_assist_update", { p_request_id: requestId, p_status: status,
    p_execution_id: "executionId" in run ? run.executionId ?? null : null, p_error: Object.keys(extra).length ? extra : null });
  if (run.kind !== "finished") {
    await update(run.kind === "uncertain" || run.kind === "pending" ? "uncertain" : "failed", { reason: run.kind });
    return local(run.kind === "pending" ? "still running" : run.kind.replace("_", " "));
  }
  const raw = extractAtlasOutput(run.outputs);
  if (!raw) { await update("fallback", { reason: "no atlas_response" }); return local("no atlas_response"); }
  const out = parseAgentAnswer({ atlas_response: typeof raw === "string" ? raw : JSON.stringify(raw) }, input, "make_agent");
  await update(out.source === "make_agent" ? "completed" : "fallback");
  return out;
}
