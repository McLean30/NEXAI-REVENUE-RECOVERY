import "server-only";
/**
 * Server-only dispatch orchestration. Each step goes through the database with
 * the integration secret: begin (final checks, single in-flight record) →
 * provider → finish (acknowledgement, failure or uncertainty). An uncertain
 * outcome is recorded and never retried automatically; reconciliation is a
 * separate owner/admin action.
 */
import { randomUUID } from "node:crypto";
import { makeApiConfig } from "@/lib/integrations/make-api";
import { getVapidConfig } from "@/lib/push/config";
import { sendWebPush, type PushSender } from "@/lib/push/sender";
import { readSmsConfig } from "@/lib/sms/config";
import { providerFor, type SmsProvider } from "@/lib/sms/provider";
import { sendTransactional } from "./brevo-transactional";
import { getMarketingOptOut, listSenders } from "@/lib/brevo/api";
import { htmlWithUnsubscribeLink, unsubscribeFooter } from "@/lib/campaigns/individual-email";
import { listUnsubscribeHeaders, unsubscribeConfig, unsubscribeUrls } from "@/lib/campaigns/unsubscribe";
import { liveConfig } from "./config";
import { runAndWait } from "./make-run";
import { parseContext, personalisationJson, renderPersonalised, splitCore, textProblems, type VerifiedContext } from "@/lib/personalisation/render";
import { replyRouting } from "@/lib/campaigns/delivery";
import { buildNrr13Request, sendViaNrr13, type Nrr13Outcome } from "./nrr13";
import { presendFromRun } from "./nrr09c";
import { needsFreshCheck, type GatewayState } from "@/lib/sms/gateway-state";
import { sendSingleSms } from "./nrr07-single";
import type { ServiceDb } from "./service-db";

type Env = Record<string, string | undefined>;
export interface DispatchDeps { db: ServiceDb; env?: Env; fetchImpl?: typeof fetch; sms?: SmsProvider; sleep?: (ms: number) => Promise<void>; push?: PushSender; waitMs?: number; now?: () => Date }
export type DispatchOutcome = { status: "accepted" | "failed" | "uncertain" | "blocked" | "duplicate" | "not_configured" | "unchanged"; reason?: string };

const err = (e: { message?: string } | null) => (e?.message ?? "database error").slice(0, 200);

/**
 * The client's reply routing for one outgoing email, from the dashboard's own
 * records (nrr_service_reply_routing): never a server-wide address, so it is
 * right for every client. An error means the routing couldn't be checked.
 */
export async function serviceReplyRouting(d: DispatchDeps, secret: string, clientId: string, ref: { campaignId?: string | null; sequenceId?: string | null }, env: Env) {
  const { data, error } = await d.db.rpc("nrr_service_reply_routing", { p_secret: secret, p_client_id: clientId, p_campaign_id: ref.campaignId ?? null, p_sequence_id: ref.sequenceId ?? null });
  if (error) return { ok: false as const, problem: `The client's reply routing couldn't be checked (${err(error)}).` };
  if (!data?.ok) return { ok: false as const, problem: data?.reason === "several_mailboxes"
    ? "This client has more than one active reply mailbox. Pause or retire all but one so replies can't be split."
    : "This client has no active reply mailbox (client page → Campaign reply mailboxes)." };
  return replyRouting({ reply_address: String(data.reply_address ?? ""), route_token: String(data.route_token ?? "") }, data.reply_ref ?? null, env.NRR_REPLY_CAPTURE_ADDRESS);
}

// ------------------------------------------------------------------ replies
export async function dispatchReply(draftId: string, d: DispatchDeps): Promise<DispatchOutcome> {
  const env = d.env ?? process.env;
  const cfg = liveConfig(env);
  if (!cfg.secret) return { status: "not_configured", reason: "NRR_INTEGRATION_DB_SECRET isn't set." };
  const requestId = randomUUID();
  // A text needs a ready phone: refresh the check if that could help (the database decides in begin).
  if (cfg.sms.enabled && await sendChannel(d, cfg.secret, "reply", draftId) === "sms") await ensureGatewayReady(d);
  const { data: b, error } = await d.db.rpc("nrr_reply_dispatch_begin", { p_secret: cfg.secret, p_draft_id: draftId, p_request_id: requestId, p_device_ref: cfg.sms.deviceRef });
  if (error) return { status: "blocked", reason: err(error) };
  if (b.status === "blocked") return { status: "blocked", reason: b.reason };
  if (b.status === "duplicate") return { status: "duplicate" };
  let out: { outcome: "accepted"; providerMessageId: string; internetMessageId?: string | null; executionId?: string }
    | { outcome: "failed" | "uncertain"; errorCode: string; error: string; executionId?: string; candidate?: { providerMessageId: string | null; internetMessageId: string | null } };
  // Verified facts from the database for NRR 13 / NRR 07, and a last check of the approved text itself.
  const ctx = await serviceContext(d, cfg.secret, b.client_id, b.customer_id, "first_name");
  const problem = ctx ? textProblems(b.body_text ?? "", ctx) : { reason: "The customer's details couldn't be verified." };
  if (problem) out = { outcome: "failed", errorCode: "local_revalidation", error: `Not sent: ${problem.reason}` };
  else if (b.channel === "email") {
    const make = makeApiConfig(env);
    const routing = cfg.email.enabled && make ? await serviceReplyRouting(d, cfg.secret, b.client_id, { campaignId: b.campaign_id ?? null }, env) : null;
    if (!cfg.email.enabled || !make || !cfg.email.scenarioId || !cfg.email.mailbox) out = { outcome: "failed", errorCode: "not_configured", error: "Microsoft 365 replies aren't configured on this server." };
    else if (!routing?.ok) out = { outcome: "failed", errorCode: "routing_unavailable", error: `Not sent: ${routing?.problem ?? "reply routing unavailable"}` };
    else {
      const built = buildNrr13Request({ request_id: requestId, kind: "customer_reply", mailbox: cfg.email.mailbox, client_id: b.client_id, client_name: b.client_name, conversation_id: b.conversation_id,
        customer_id: b.customer_id, draft_id: b.draft_id, draft_version: b.version, to: b.to, subject: b.subject ?? "", body_text: b.body_text, reply_to_message_id: b.reply_to_message_id,
        internet_message_id: b.internet_message_id, provider_conversation_id: b.provider_conversation_id,
        reply_to: routing.replyTo, client_reply_address: routing.clientReplyAddress, expected_recipients: routing.expectedRecipients,
        personalisation: personalisationJson(ctx!), simulation_mode: false });
      out = !built.ok ? { outcome: "failed", errorCode: `local_${built.reason}`, error: "The reply failed a final local check." }
        : await sendViaNrr13(make, cfg.email.scenarioId, built.request, { fetchImpl: d.fetchImpl, sleep: d.sleep, waitMs: d.waitMs }) as Nrr13Outcome;
    }
  } else {
    const provider = d.sms ?? providerFor(readSmsConfig(env), env, d.fetchImpl);
    out = !cfg.sms.enabled ? { outcome: "failed", errorCode: "not_configured", error: "Live SMS replies aren't configured on this server." }
      : await sendSingleSms({ requestId, clientId: b.client_id, campaignRef: b.sms_campaign_id ?? b.conversation_id, conversationId: b.conversation_id, customerId: b.customer_id,
          phone: b.to, message: b.body_text, deviceRef: b.device_id, kind: "direct_reply", personalisation: personalisationJson(ctx!), bodyCore: splitCore(b.body_text, b.client_name ?? null).core }, provider);
  }
  const { error: fe } = await d.db.rpc("nrr_reply_dispatch_finish", {
    p_secret: cfg.secret, p_request_id: requestId, p_outcome: out.outcome,
    p_provider_message_id: out.outcome === "accepted" ? out.providerMessageId : null,
    p_internet_message_id: out.outcome === "accepted" ? out.internetMessageId ?? null : null,
    p_execution_id: out.executionId ?? null, p_error_code: out.outcome === "accepted" ? null : out.errorCode, p_error: out.outcome === "accepted" ? null : out.error,
  });
  // If even recording failed, the dispatch row stays "requested": visible and never retried.
  if (fe) return { status: "uncertain", reason: "The provider answered but the result couldn't be recorded. Check before doing anything else." };
  // Identifiers an uncertain answer carried are kept for the read-only late check (never treated as proof).
  if (out.outcome === "uncertain" && "candidate" in out && out.candidate && (out.candidate.providerMessageId || out.candidate.internetMessageId)) {
    await d.db.rpc("nrr_reply_dispatch_candidate", { p_secret: cfg.secret, p_request_id: requestId, p_provider_message_id: out.candidate.providerMessageId, p_internet_message_id: out.candidate.internetMessageId });
  }
  return { status: out.outcome, reason: out.outcome === "accepted" ? undefined : out.error };
}

/** The database's verified context for one customer (secret-gated service function). Null if it can't be read. */
async function serviceContext(d: DispatchDeps, secret: string, clientId: string, customerId: string | null, basis: string): Promise<VerifiedContext | null> {
  if (!customerId) return null;
  const { data, error } = await d.db.rpc("nrr_service_personalisation", { p_secret: secret, p_client_id: clientId, p_contact_id: customerId, p_basis: basis });
  return error ? null : parseContext(data);
}

// ------------------------------------------------------------------ NRR 09C
export async function runPresendCheck(d: DispatchDeps): Promise<{ ok: boolean; state?: GatewayState; reason?: string }> {
  const env = d.env ?? process.env;
  const cfg = liveConfig(env);
  const make = makeApiConfig(env);
  if (!cfg.presend.enabled || !make || !cfg.secret) return { ok: false, reason: "The pre-send check (NRR 09C) isn't enabled on this server." };
  if (!cfg.sms.deviceRef) return { ok: false, reason: "NRR_SMS_DEVICE_ID isn't set." };
  const requestId = randomUUID();
  const run = await runAndWait(make, cfg.presend.scenarioId, { request_id: requestId, device_id: cfg.sms.deviceRef, check_kind: "pre_send" }, { fetchImpl: d.fetchImpl, sleep: d.sleep, waitMs: d.waitMs ?? 30_000 });
  const p = presendFromRun(run);
  if (!p.ok) return { ok: false, reason: p.reason };
  const { data, error } = await d.db.rpc("nrr_sms_record_presend", { p_secret: cfg.secret, p_device_ref: cfg.sms.deviceRef, p_request_id: requestId, p_result: p.result });
  if (error) return { ok: false, reason: err(error) };
  return { ok: !!data?.ok, state: data, reason: data?.ok ? undefined : data?.reason };
}

/**
 * Before an SMS goes (campaign batch, reply or follow-up): is the phone ready? Reads the database's answer and runs
 * NRR 09C once only when a fresh check could change it (none, older than 10 minutes, or not a live run). A phone that
 * is offline or restricted is not checked again: that needs the phone or an owner. At most one NRR 09C per 5 minutes
 * from this server, so a batch of due texts never costs more than one Make run. The database re-checks at send time.
 */
let lastGatewayCheck = 0;
export async function ensureGatewayReady(d: DispatchDeps): Promise<GatewayState> {
  const env = d.env ?? process.env;
  const cfg = liveConfig(env);
  if (!cfg.secret) return { ok: false, state: "unknown", code: "not_configured", reason: "NRR_INTEGRATION_DB_SECRET isn't set." };
  if (!cfg.sms.deviceRef) return { ok: false, state: "unknown", code: "not_configured", reason: "No SMS phone is configured (NRR_SMS_DEVICE_ID)." };
  const read = async (): Promise<GatewayState> => {
    const { data, error } = await d.db.rpc("nrr_sms_service_gateway_state", { p_secret: cfg.secret, p_device_ref: cfg.sms.deviceRef });
    return error || !data ? { ok: false, state: "unknown", code: "state_unavailable", reason: `The phone's status couldn't be read (${err(error)}).` } : data as GatewayState;
  };
  const state = await read();
  if (!needsFreshCheck(state) || !cfg.presend.enabled || !makeApiConfig(env)) return state;
  const now = (d.now?.() ?? new Date()).getTime();
  if (now - lastGatewayCheck < 5 * 60_000) return state;
  lastGatewayCheck = now;
  const r = await runPresendCheck(d);
  return r.state ?? { ...state, reason: r.reason ?? state.reason };
}
/** Test hook: forget the last NRR 09C run time. */
export function resetGatewayThrottle() { lastGatewayCheck = 0; }

/** The channel of a reply draft or follow-up step, so a phone check runs only before a text. */
async function sendChannel(d: DispatchDeps, secret: string, kind: "reply" | "followup", id: string): Promise<string | null> {
  const { data, error } = await d.db.rpc("nrr_service_send_channel", { p_secret: secret, p_kind: kind, p_id: id });
  return error ? null : typeof data === "string" ? data : null;
}

// ------------------------------------------------------------------ follow-ups
/** The email address in a sender identity such as "Clyde Boilers <office@clyde.test>" (or a bare address). */
export function senderAddress(identity: unknown): string | null {
  if (typeof identity !== "string") return null;
  const m = identity.match(/<\s*([^<>\s]+@[^<>\s]+)\s*>/) ?? identity.match(/([^\s<>"]+@[^\s<>"]+)/);
  return m ? m[1].trim().toLowerCase() : null;
}

/**
 * Follow-up emails go only from the client's registered sender (the client page), and only when Brevo has it as an
 * active sender. A step written for another address, a client without a sender, or a Brevo check that can't be made
 * holds the step; nothing is sent from a guessed or hardcoded address.
 */
export async function followupSender(b: { sender?: unknown; sender_email?: unknown; sender_name?: unknown; client_name?: unknown; to?: unknown }, d: Pick<DispatchDeps, "env" | "fetchImpl">):
  Promise<{ ok: true; email: string; name: string | null } | { ok: false; problem: string }> {
  const email = typeof b.sender_email === "string" && b.sender_email.includes("@") ? b.sender_email.trim().toLowerCase() : null;
  if (!email) return { ok: false, problem: "The client has no registered sender email (add it on the client's page)." };
  const stepAddr = senderAddress(b.sender);
  if (stepAddr && stepAddr !== email) return { ok: false, problem: `This step's sender (${stepAddr}) isn't the client's registered sender (${email}). Edit the sequence and approve it again.` };
  const opts = { env: d.env, fetchImpl: d.fetchImpl };
  const senders = await listSenders(opts);
  if (!senders.ok) return { ok: false, problem: `Couldn't check the sender in Brevo (${senders.message}).` };
  const s = senders.data.find((x) => x.email === email);
  if (!s) return { ok: false, problem: `${email} isn't a sender in Brevo. Add and verify it in Brevo first.` };
  if (!s.active) return { ok: false, problem: `${email} isn't verified (active) in Brevo yet.` };
  // Someone who unsubscribed in Brevo itself isn't sent promotional follow-ups either.
  if (typeof b.to === "string") {
    const o = await getMarketingOptOut(b.to, opts);
    if (!o.ok) return { ok: false, problem: `Couldn't check the customer's opt-out in Brevo (${o.message}).` };
    if (o.data.blacklisted) return { ok: false, problem: "The customer has unsubscribed in Brevo." };
  }
  const name = typeof b.sender_name === "string" && b.sender_name.trim() ? b.sender_name.trim() : typeof b.client_name === "string" ? b.client_name : null;
  return { ok: true, email, name };
}

export async function dispatchFollowupAttempt(attemptId: string, d: DispatchDeps): Promise<DispatchOutcome> {
  const env = d.env ?? process.env;
  const cfg = liveConfig(env);
  if (!cfg.secret || !cfg.followups) return { status: "not_configured", reason: "Follow-up dispatch isn't enabled on this server." };
  if (cfg.sms.deviceRef && await sendChannel(d, cfg.secret, "followup", attemptId) === "sms") await ensureGatewayReady(d);
  const { data: b, error } = await d.db.rpc("nrr_followup_dispatch_begin", { p_secret: cfg.secret, p_attempt_id: attemptId, p_device_ref: cfg.sms.deviceRef });
  if (error) return { status: "blocked", reason: err(error) };
  if (b.status !== "ready") return { status: b.status === "blocked" ? "blocked" : "unchanged", reason: b.reason };
  let out: { outcome: "accepted"; id: string } | { outcome: "failed" | "uncertain"; error: string };
  // Render the step from the verified facts only; anything that can't be rendered safely is HELD (never sent generic).
  const ctx = parseContext(b.personalisation);
  const rendered = typeof b.body_template === "string"
    ? renderPersonalised(b.body_template, ctx, { expectedClientId: b.client_id, expectedCustomerId: b.customer_id, kind: "follow_up", now: d.now?.() ?? new Date() })
    : { ok: false as const, problem: "unverified" as const, reason: "The database didn't provide verified personalisation (apply 20261224120000)." };
  if (!rendered.ok) {
    const { error: he } = await d.db.rpc("nrr_followup_dispatch_hold", { p_secret: cfg.secret, p_attempt_id: attemptId, p_reason: rendered.reason });
    if (!he) return { status: "blocked", reason: `Held for personalisation review: ${rendered.reason}` };
    out = { outcome: "failed", error: `Not sent: ${rendered.reason}` };
  } else if (b.channel === "email") {
    // Follow-up emails are promotional: each carries its own unsubscribe link and one-click header, or isn't sent.
    const unsub = unsubscribeConfig(env);
    if (!unsub) {
      const reason = "Unsubscribe links aren't configured (NRR_PUBLIC_BASE_URL, NRR_UNSUBSCRIBE_SECRET).";
      const { error: he } = await d.db.rpc("nrr_followup_dispatch_hold", { p_secret: cfg.secret, p_attempt_id: attemptId, p_reason: reason });
      if (!he) return { status: "blocked", reason: `Held: ${reason}` };
      out = { outcome: "failed", error: `Not sent: ${reason}` };
    } else {
      // Replies must reach the client's own inbox with its route token (and the origin campaign's reference).
      const routing = await serviceReplyRouting(d, cfg.secret, b.client_id, { sequenceId: b.sequence_id ?? null }, env);
      const sender = routing.ok ? await followupSender(b, { env, fetchImpl: d.fetchImpl }) : null;
      if (sender && !sender.ok) {
        const { error: he } = await d.db.rpc("nrr_followup_dispatch_hold", { p_secret: cfg.secret, p_attempt_id: attemptId, p_reason: sender.problem });
        if (!he) return { status: "blocked", reason: `Held: ${sender.problem}` };
        out = { outcome: "failed", error: `Not sent: ${sender.problem}` };
      } else if (!routing.ok) {
        const { error: he } = await d.db.rpc("nrr_followup_dispatch_hold", { p_secret: cfg.secret, p_attempt_id: attemptId, p_reason: routing.problem });
        if (!he) return { status: "blocked", reason: `Held: ${routing.problem}` };
        out = { outcome: "failed", error: `Not sent: ${routing.problem}` };
      } else {
      const from = sender as { ok: true; email: string; name: string | null };
      const links = unsubscribeUrls(unsub, "followup", attemptId);
      const text = rendered.text + unsubscribeFooter(b.client_name ?? ctx!.business_name ?? "", links.page);
      const r = await sendTransactional({ requestId: attemptId, to: b.to, toName: ctx!.first_name, senderEmail: from.email, senderName: from.name ?? b.client_name ?? "", replyTo: routing.replyTo, subject: b.subject ?? "",
        text, html: htmlWithUnsubscribeLink(text, links.page), tags: ["nrr-followup"], headers: listUnsubscribeHeaders(links.oneClick, routing.replyTo) }, { env, fetchImpl: d.fetchImpl });
      out = r.outcome === "accepted" ? { outcome: "accepted", id: r.messageId } : { outcome: r.outcome, error: r.error };
      }
    }
  } else {
    const provider = d.sms ?? providerFor(readSmsConfig(env), env, d.fetchImpl);
    const r = await sendSingleSms({ requestId: attemptId, clientId: b.client_id, campaignRef: b.sms_campaign_id ?? b.sequence_id, conversationId: null, customerId: b.customer_id,
      phone: b.to, message: rendered.text, deviceRef: b.device_id, kind: "followup", personalisation: personalisationJson(ctx!), bodyCore: splitCore(rendered.text, b.client_name ?? null).core }, provider);
    out = r.outcome === "accepted" ? { outcome: "accepted", id: r.providerMessageId } : { outcome: r.outcome, error: r.error };
  }
  const { error: fe } = await d.db.rpc("nrr_followup_dispatch_finish", { p_secret: cfg.secret, p_attempt_id: attemptId, p_outcome: out.outcome,
    p_provider_message_id: out.outcome === "accepted" ? out.id : null, p_error: out.outcome === "accepted" ? null : out.error });
  if (fe) return { status: "uncertain", reason: "The provider answered but the result couldn't be recorded." };
  return { status: out.outcome, reason: out.outcome === "accepted" ? undefined : out.error };
}

export interface WorkerReport {
  acquired: boolean; claimed: number; dispatched: number; blocked: number; failed: number; uncertain: number; errors: string[];
  /** Claim-then-send rounds this run. */
  batches?: number;
  /** True when the run stopped starting new sends to stay inside its time limit (the rest wait, nothing is lost). */
  stoppedForTime?: boolean;
  /** What is still waiting after this run: due steps not yet claimed, and claimed steps not yet sent. Null if it couldn't be read. */
  backlog?: { dueUnclaimed: number; claimedWaiting: number } | null;
}

/** Steps claimed per round: small, so a reply or STOP that arrives during the run is seen before the next customer is claimed. */
export const FOLLOWUP_BATCH = 10;
/** New sends start only within this time (an SMS through NRR 07 can take up to 55 s to answer; the route allows 90 s). */
export const FOLLOWUP_TIME_BUDGET_MS = 25_000;

/**
 * The scheduled worker: one at a time (lease). In rounds of FOLLOWUP_BATCH it claims due steps (automatic mode only;
 * every database check, quiet hours, provider limits) and sends the claimed ones, until nothing is left or the time
 * budget is used. Anything left is reported as backlog and picked up by the next run; nothing is skipped or sent twice.
 */
export async function runFollowupWorker(d: DispatchDeps & { budgetMs?: number; batch?: number }, trigger: "schedule" | "manual" = "schedule"): Promise<WorkerReport> {
  const env = d.env ?? process.env;
  const cfg = liveConfig(env);
  const rep: WorkerReport = { acquired: false, claimed: 0, dispatched: 0, blocked: 0, failed: 0, uncertain: 0, errors: [], batches: 0, stoppedForTime: false, backlog: null };
  if (!cfg.secret || !cfg.followups) { rep.errors.push("Follow-up dispatch isn't enabled."); return rep; }
  const holder = randomUUID();
  const { data: lease, error } = await d.db.rpc("nrr_worker_begin", { p_secret: cfg.secret, p_worker: "followup_dispatch", p_holder: holder, p_trigger: trigger, p_ttl_seconds: 300 });
  if (error || !lease?.acquired) { if (error) rep.errors.push(err(error)); return rep; }
  rep.acquired = true;
  const clock = () => (d.now?.() ?? new Date()).getTime();
  const started = clock();
  const budget = d.budgetMs ?? FOLLOWUP_TIME_BUDGET_MS;
  const outOfTime = () => clock() - started >= budget;
  const seen = new Set<string>();
  let status = "succeeded";
  try {
    rounds: for (let round = 0; round < 50; round++) {
      if (outOfTime()) { rep.stoppedForTime = true; break; }
      const { data: due, error: de } = await d.db.rpc("nrr_followup_service_due", { p_secret: cfg.secret, p_limit: d.batch ?? FOLLOWUP_BATCH });
      if (de) { rep.errors.push(err(de)); break; }
      const claimedNow = ((due?.claimed ?? []) as unknown[]).length;
      rep.claimed += claimedNow;
      const { data: pending, error: pe } = await d.db.rpc("nrr_followup_service_pending", { p_secret: cfg.secret, p_limit: 50 });
      if (pe) { rep.errors.push(err(pe)); break; }
      const fresh = ((pending ?? []) as string[]).filter((id) => !seen.has(id));
      rep.batches = (rep.batches ?? 0) + 1;
      for (const id of fresh) {
        if (outOfTime()) { rep.stoppedForTime = true; break rounds; }
        seen.add(id);
        const r = await dispatchFollowupAttempt(id, d);
        if (r.status === "accepted") rep.dispatched++; else if (r.status === "blocked") rep.blocked++; else if (r.status === "failed") rep.failed++; else if (r.status === "uncertain") rep.uncertain++;
      }
      if (!claimedNow && !fresh.length) break;
    }
    const { data: bl, error: be } = await d.db.rpc("nrr_followup_service_backlog", { p_secret: cfg.secret });
    if (!be && bl) rep.backlog = { dueUnclaimed: Number(bl.due_unclaimed ?? 0), claimedWaiting: Number(bl.claimed_waiting ?? 0) };
    if (rep.failed || rep.uncertain || rep.stoppedForTime || (rep.backlog && (rep.backlog.dueUnclaimed || rep.backlog.claimedWaiting))) status = "partial";
  } catch (e) {
    status = "failed"; rep.errors.push(e instanceof Error ? e.message.slice(0, 200) : "worker error");
  } finally {
    await d.db.rpc("nrr_worker_end", { p_secret: cfg.secret, p_worker: "followup_dispatch", p_holder: holder, p_run_id: lease.run_id, p_status: status, p_result: { ...rep, errors: undefined }, p_error: rep.errors[0] ?? null });
  }
  return rep;
}

// ------------------------------------------------------------------ handover
export async function deliverHandover(payload: { request_id: string; client_id: string; client_name: string; to: string; summary: string; details: Record<string, string>; callback_requested: boolean; caveats: string | null; reference: string },
  d: DispatchDeps): Promise<DispatchOutcome> {
  const env = d.env ?? process.env;
  const cfg = liveConfig(env);
  const make = makeApiConfig(env);
  let out: Nrr13Outcome;
  if (!cfg.handover || !make || !cfg.email.scenarioId || !cfg.email.mailbox) out = { outcome: "failed", errorCode: "not_configured", error: "Handover delivery isn't configured on this server." };
  else {
    const LABELS: Record<string, string> = { customer_name: "Customer", contact_method: "Preferred contact", contact_value: "Contact", area: "Area", service: "Service", urgency: "Urgency", requested_time: "Preferred time", job_details: "Job details", quote_ref: "Quotation" };
    const lines = Object.entries(payload.details).filter(([k]) => k in LABELS).map(([k, v]) => `${LABELS[k]}: ${v}`);
    const text = [`New enquiry handed over by Nexai (ref ${payload.reference}).`, "", payload.summary, "", ...lines, ...(payload.callback_requested ? ["", "The customer asked for a call back."] : []),
      ...(payload.caveats ? ["", `Please note: ${payload.caveats}`] : [])].join("\n");
    const built = buildNrr13Request({ request_id: payload.request_id, kind: "client_handover", mailbox: cfg.email.mailbox, client_id: payload.client_id, client_name: payload.client_name,
      conversation_id: null, customer_id: null, draft_id: null, draft_version: null, to: payload.to, subject: `New enquiry from Nexai (ref ${payload.reference})`, body_text: text,
      reply_to_message_id: null, internet_message_id: null, provider_conversation_id: null });
    out = built.ok ? await sendViaNrr13(make, cfg.email.scenarioId, built.request, { fetchImpl: d.fetchImpl, sleep: d.sleep, waitMs: d.waitMs }) : { outcome: "failed", errorCode: built.reason, error: "Local check failed." };
  }
  if (!cfg.secret) return { status: "not_configured", reason: "NRR_INTEGRATION_DB_SECRET isn't set." };
  const { error } = await d.db.rpc("nrr_handover_delivery_finish", { p_secret: cfg.secret, p_request_id: payload.request_id, p_outcome: out.outcome,
    p_provider_message_id: out.outcome === "accepted" ? out.providerMessageId : null, p_error: out.outcome === "accepted" ? null : out.error });
  if (error) return { status: "uncertain", reason: "The result couldn't be recorded." };
  return { status: out.outcome, reason: out.outcome === "accepted" ? undefined : out.error };
}

// ------------------------------------------------------------------ alerts
export async function dispatchAlerts(d: DispatchDeps): Promise<{ sent: number; failed: number; skipped: string | null }> {
  const env = d.env ?? process.env;
  const cfg = liveConfig(env);
  if (!cfg.secret) return { sent: 0, failed: 0, skipped: "not_configured" };
  const vapid = getVapidConfig(env);
  if (!cfg.push || !vapid.ok) return { sent: 0, failed: 0, skipped: "live push disabled" };
  const { data: batch, error } = await d.db.rpc("nrr_alert_push_batch", { p_secret: cfg.secret, p_limit: 100 });
  if (error) return { sent: 0, failed: 0, skipped: err(error) };
  const send = d.push ?? sendWebPush;
  const results: { alert_id: string; accepted: number; gone: string[] }[] = [];
  for (const a of (batch ?? []) as { alert_id: string; title: string; body: string; url: string; tag: string; targets: { subscription_id: string; endpoint: string; p256dh: string; auth_secret: string }[] | null }[]) {
    let accepted = 0; const gone: string[] = [];
    for (const t of a.targets ?? []) {
      const r = await send({ id: t.subscription_id, endpoint: t.endpoint, p256dh: t.p256dh, auth_secret: t.auth_secret }, { title: a.title, body: a.body, url: a.url, tag: a.tag }, vapid.config)
        .catch(() => ({ ok: false as const, status: null, gone: false, transient: true }));
      if (r.ok) accepted++; else if (r.gone) gone.push(t.subscription_id);
    }
    results.push({ alert_id: a.alert_id, accepted, gone });
  }
  if (results.length) await d.db.rpc("nrr_alert_push_results", { p_secret: cfg.secret, p_results: results });
  return { sent: results.filter((r) => r.accepted > 0).length, failed: results.filter((r) => r.accepted === 0).length, skipped: null };
}
