import "server-only";
/**
 * Live campaign delivery (server only): the context every step is checked
 * against, the dashboard view, and the four guarded operations:
 *
 *   createLiveDraft   NRR 03 live route -> ONE unsent Brevo draft on the campaign's own list
 *   approve / revoke  owner/admin final approval of the exact campaign as it is now
 *   send              Brevo sendNow, once, after re-checking everything (switched off by default)
 *   refreshStatus     read Brevo's status and statistics (also resolves an uncertain send)
 *
 * Owner/admin only for every change (the database enforces it again). All
 * facts come from stored records and Brevo, never from the browser. Real
 * sending needs NRR_CAMPAIGN_SENDING_ENABLED=true and BREVO_API_KEY.
 */

import { campaignFromRow, type CampaignRow } from "@/lib/data/workflow-mappers";
import { contentFingerprint } from "@/lib/campaigns/preparation";
import { NRR_FIRSTNAME_MARKER } from "@/lib/campaigns/personalisation";
import { readAudienceState, uniqueRecipients, type AudienceRow } from "@/lib/segmentation/audience";
import { brevoApiKey, getCampaign, getList, listContactEmails, listSenders, sendCampaignNow, type BrevoOptions, type BrevoCampaign } from "@/lib/brevo/api";
import { callMakeWebhook, getMakeWebhookUrl, MAKE_TIMEOUT_MS } from "@/lib/integrations/make-webhook";
import { readDraft } from "@/lib/integrations/nrr03-handler";
import { buildNrr03LiveDraftBody, classifyLiveDraftBody, classifyLiveDraftClientError, type LiveDraftOutcome } from "@/lib/integrations/nrr03-live";
import {
  approvalFingerprint, audienceFingerprint, brevoDraftProblems, deliverySteps, replyToFor,
  type ApprovalFacts, type DeliveryView, type ReplyMailboxRow,
} from "./delivery";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Db = any;
export type Env = Record<string, string | undefined>;
export interface DeliveryDeps { env?: Env; fetchImpl?: typeof fetch; makeFetchImpl?: typeof fetch; timeoutMs?: number }

export interface DeliveryRow extends CampaignRow {
  live_draft?: boolean; brevo_list_id?: number | null; sender_email?: string | null; sender_name?: string | null; reply_to?: string | null;
  recipient_count?: number | null; audience_sha256?: string | null; brevo_verified_at?: string | null; approved_at?: string | null;
  approval_fingerprint?: string | null; send_status?: "sending" | "sent" | "failed" | "uncertain" | null; send_requested_at?: string | null;
  sent_at?: string | null; brevo_error?: unknown; brevo_stats?: unknown; brevo_checked_at?: string | null;
}

export type DeliveryFailure = { ok: false; code: string; message: string; status: number; detail?: string[] };
const fail = (status: number, code: string, message: string, detail?: string[]): DeliveryFailure => ({ ok: false, code, message, status, ...(detail?.length ? { detail } : {}) });

export const sendingEnabled = (env: Env = process.env) => env.NRR_CAMPAIGN_SENDING_ENABLED === "true";

export interface DeliveryContext {
  row: DeliveryRow; clientName: string; sender: { name: string; email: string } | null; mailboxes: ReplyMailboxRow[];
  replyTo: ReturnType<typeof replyToFor>; recipients: AudienceRow[] | null; audienceProblem: string | null; audienceMatches: boolean;
  counts: { suppressed: number; ineligible: number; unverified: number; excluded: number } | null;
  contentFingerprint: string; contentValid: boolean; contentProblem: string | null; env: Env;
}

/** Everything the steps are checked against, read under the signed-in user's access rules. */
export async function loadDeliveryContext(db: Db, campaignId: string, env: Env = process.env): Promise<DeliveryContext | null> {
  const { data, error } = await db.from("nrr_campaigns").select("*, nrr_clients(business_name, sender_name, sender_email)").eq("id", campaignId).maybeSingle();
  if (error) throw new Error(error.code === "42703" ? "not_ready" : "lookup_failed");
  if (!data) return null;
  const { nrr_clients: client, ...rest } = data as DeliveryRow & { nrr_clients: { business_name: string; sender_name?: string | null; sender_email?: string | null } | null };
  const row = rest as DeliveryRow;
  const clientName = client?.business_name ?? "";
  const sender = client?.sender_email && client.sender_name ? { name: client.sender_name, email: client.sender_email } : null;
  const { data: mbs } = await db.from("nrr_reply_mailboxes").select("reply_address, route_token, status").eq("client_id", row.client_id);
  const mailboxes = (mbs ?? []) as ReplyMailboxRow[];
  const replyTo = replyToFor(mailboxes, row.reply_ref ?? null, env.NRR_REPLY_CAPTURE_ADDRESS);

  const draft = readDraft({ campaign_name: row.name, subject_line: row.subject, email_body: row.email_body, follow_up_email: row.follow_up_email || null,
    call_to_action: row.call_to_action, target_segment: row.target_segment });
  const contentProblem = draft === "invalid" ? "The campaign needs a name, subject and body." : draft === "contact_details" ? "Remove email addresses and telephone numbers from the content."
    : [row.subject, row.email_body].some((t) => t.includes(NRR_FIRSTNAME_MARKER)) ? "Replace the temporary [[NRR_FIRSTNAME]] marker with the Brevo placeholder." : !row.subject.trim() ? "Choose a subject line." : null;

  const sync = readAudienceState(row.audience).brevoSync;
  let recipients: AudienceRow[] | null = null;
  let audienceProblem: string | null = null;
  let counts: DeliveryContext["counts"] = null;
  if (row.segment_id && sync) {
    const [exp, aud] = await Promise.all([
      db.rpc("nrr_campaign_audience_export", { p_campaign_id: row.id, p_skip_campaign_ids: sync.skip_campaign_ids ?? [] }),
      db.rpc("nrr_campaign_audience", { p_campaign_id: row.id }),
    ]);
    if (exp.error) audienceProblem = "Today's eligible audience couldn't be read.";
    else recipients = uniqueRecipients((exp.data ?? []) as AudienceRow[]).recipients;
    if (!aud.error && aud.data) counts = { suppressed: Number(aud.data.suppressed) || 0, ineligible: Number(aud.data.ineligible) || 0, unverified: Number(aud.data.unverified) || 0, excluded: Number(aud.data.excluded) || 0 };
  }
  let audienceMatches = false;
  if (sync && recipients) {
    if (!sync.recipients_sha256) audienceProblem = "This list was synced before live sending existed. Sync the audience again so it can be checked.";
    else if (audienceFingerprint(recipients) !== sync.recipients_sha256 || recipients.length !== sync.recipients) {
      audienceProblem = `Today's eligible audience (${recipients.length}) differs from the synced Brevo list (${sync.recipients}): someone was added, suppressed or changed eligibility. Sync again.`;
    } else audienceMatches = true;
  }
  return {
    row, clientName, sender, mailboxes, replyTo, recipients, audienceProblem, audienceMatches, counts,
    contentFingerprint: contentFingerprint(campaignFromRow(row, clientName)), contentValid: contentProblem === null, contentProblem, env,
  };
}

function facts(ctx: DeliveryContext): ApprovalFacts | null {
  const r = ctx.row;
  if (!r.live_draft || !r.brevo_campaign_id || !r.brevo_list_id || !r.sender_email || !r.reply_to || r.recipient_count == null || !r.audience_sha256) return null;
  return { campaignId: r.id, brevoCampaignId: r.brevo_campaign_id, listId: Number(r.brevo_list_id), recipients: r.recipient_count, audienceSha256: r.audience_sha256,
    senderEmail: r.sender_email, senderName: r.sender_name ?? "", replyTo: r.reply_to, contentFingerprint: r.brevo_content_fingerprint ?? "", subject: r.subject };
}

/** Problems that stop approval or sending of the recorded draft as it is now (empty = ready). */
export function readinessProblems(ctx: DeliveryContext): string[] {
  const r = ctx.row;
  const p: string[] = [];
  if (r.status !== "draft") p.push("The campaign is archived.");
  if (!r.live_draft) p.push("Create the live Brevo draft first.");
  else {
    if (!r.brevo_verified_at) p.push("The Brevo draft hasn't been verified in Brevo.");
    if (r.brevo_campaign_status !== "draft") p.push(`Brevo reports this campaign as ${r.brevo_campaign_status}.`);
    if (r.brevo_content_fingerprint !== ctx.contentFingerprint) p.push("The content changed after the Brevo draft was created.");
    if (!ctx.sender || ctx.sender.email !== r.sender_email || ctx.sender.name !== r.sender_name) p.push("The client's sender changed after the Brevo draft was created.");
    if (!ctx.replyTo.ok || ctx.replyTo.replyTo !== r.reply_to) p.push("The campaign's reply address no longer matches the client's reply mailbox.");
    const sync = readAudienceState(r.audience).brevoSync;
    if (!sync || sync.list_id !== Number(r.brevo_list_id) || sync.recipients_sha256 !== r.audience_sha256) p.push("The Brevo list changed after the Brevo draft was created.");
  }
  if (!ctx.audienceMatches) p.push(ctx.audienceProblem ?? "The audience hasn't been synced.");
  if (!ctx.contentValid) p.push(ctx.contentProblem!);
  return p;
}

export function buildDeliveryView(ctx: DeliveryContext, opts: { canManage: boolean }): DeliveryView {
  const r = ctx.row;
  const sync = readAudienceState(r.audience).brevoSync;
  const f = facts(ctx);
  const ready = readinessProblems(ctx).length === 0 && f !== null;
  const approvalNow = ready ? approvalFingerprint(f!) : null;
  const sendStatus = r.send_status ?? null;
  const approvedCurrent = !!r.approved_at && !!approvalNow && r.approval_fingerprint === approvalNow;
  const err = r.brevo_error && typeof r.brevo_error === "object" ? (r.brevo_error as DeliveryView["brevoError"]) : null;
  const showReplyTo = opts.canManage || (ctx.replyTo.ok && !ctx.replyTo.direct);
  return {
    campaignId: r.id, campaignName: r.name, clientName: ctx.clientName, subject: r.subject, archived: r.status !== "draft",
    canManage: opts.canManage, sendingEnabled: sendingEnabled(ctx.env), brevoApiConfigured: brevoApiKey(ctx.env) !== null,
    nrr03Configured: getMakeWebhookUrl("MAKE_NRR03_WEBHOOK_URL", ctx.env) !== null, captureDirect: ctx.replyTo.ok && ctx.replyTo.direct,
    sender: ctx.sender,
    replyTo: ctx.replyTo.ok && showReplyTo ? ctx.replyTo.replyTo : null, replyToProblem: ctx.replyTo.ok ? null : ctx.replyTo.problem,
    audience: sync ? {
      listId: sync.list_id, listName: sync.list_name, syncedAt: sync.synced_at, recipients: sync.recipients, currentRecipients: ctx.recipients?.length ?? null,
      matches: ctx.audienceMatches, problem: ctx.audienceProblem,
      excluded: { ...(ctx.counts ?? { suppressed: 0, ineligible: 0, unverified: 0, excluded: 0 }), leftOutOverlap: sync.left_out_overlap ?? 0 },
    } : null,
    contentFingerprint: ctx.contentFingerprint, contentChangedSinceDraft: !!r.live_draft && r.brevo_content_fingerprint !== ctx.contentFingerprint,
    draft: r.brevo_campaign_id ? {
      brevoCampaignId: r.brevo_campaign_id, live: !!r.live_draft, createdAt: r.brevo_created_at, verifiedAt: r.brevo_verified_at ?? null, brevoStatus: r.brevo_campaign_status,
      listId: r.brevo_list_id ?? null, senderEmail: r.sender_email ?? null, replyTo: showReplyTo ? r.reply_to ?? null : null, recipients: r.recipient_count ?? null,
    } : null,
    approval: r.approved_at ? { approvedAt: r.approved_at, current: approvedCurrent } : null,
    send: sendStatus ? { status: sendStatus, requestedAt: r.send_requested_at ?? null, sentAt: r.sent_at ?? null } : null,
    brevoError: err, stats: r.brevo_stats && typeof r.brevo_stats === "object" ? (r.brevo_stats as Record<string, number | null>) : null, checkedAt: r.brevo_checked_at ?? null,
    approvalFingerprint: opts.canManage && ready && sendStatus !== "sent" ? approvalNow : null,
    steps: deliverySteps({
      contentSaved: true, contentValid: ctx.contentValid, segmentLinked: !!r.segment_id, synced: !!sync, audienceMatches: ctx.audienceMatches,
      senderOk: !!ctx.sender, replyToOk: ctx.replyTo.ok, draftLive: !!r.live_draft, draftVerified: !!r.brevo_verified_at,
      contentChangedSinceDraft: !!r.live_draft && r.brevo_content_fingerprint !== ctx.contentFingerprint, approvedCurrent, sendStatus, sendingEnabled: sendingEnabled(ctx.env),
    }),
  };
}

/** Brevo's own checks: the sender is an active verified sender, and (for a draft) it matches what was reviewed. */
async function verifyInBrevo(ctx: DeliveryContext, brevoCampaignId: string, b: BrevoOptions, expected: { listId: number; senderEmail: string; replyTo: string; recipients: number }):
  Promise<{ ok: true; campaign: BrevoCampaign } | { ok: false; reason: "unavailable" | "mismatch"; problems: string[] }> {
  const [senders, campaign, list] = await Promise.all([listSenders(b), getCampaign(brevoCampaignId, b), getList(expected.listId, b)]);
  if (!senders.ok) return { ok: false, reason: "unavailable", problems: [`Brevo senders: ${senders.message}`] };
  if (!campaign.ok) return { ok: false, reason: campaign.code === "not_found" ? "mismatch" : "unavailable", problems: [`Brevo campaign ${brevoCampaignId}: ${campaign.message}`] };
  const problems: string[] = [];
  const s = senders.data.find((x) => x.email === expected.senderEmail.toLowerCase());
  if (!s) problems.push("The sender isn't a sender in Brevo");
  else if (!s.active) problems.push("The sender isn't verified/active in Brevo");
  problems.push(...brevoDraftProblems(campaign.data, { listId: expected.listId, senderEmail: expected.senderEmail, replyTo: expected.replyTo, subject: ctx.row.subject }));
  if (!list.ok) problems.push(`Brevo list ${expected.listId}: ${list.message}`);
  else if (list.data.totalSubscribers !== null && list.data.totalSubscribers > expected.recipients) {
    problems.push(`Brevo list ${expected.listId} has ${list.data.totalSubscribers} subscribers, more than the ${expected.recipients} reviewed recipients`);
  }
  return problems.length ? { ok: false, reason: "mismatch", problems } : { ok: true, campaign: campaign.data };
}

const brevoOpts = (deps: DeliveryDeps, env: Env): BrevoOptions => ({ env, fetchImpl: deps.fetchImpl, timeoutMs: deps.timeoutMs });

// --- Create the live Brevo draft (NRR 03 live route) -------------------------------

export type LiveDraftResult =
  | { ok: true; outcome: "created"; brevoCampaignId: string; verified: boolean; problems: string[] }
  | { ok: true; outcome: "blocked"; reasons: string[] }
  | DeliveryFailure & { draftMayExist?: boolean; possibleCampaignId?: string | null };

export async function createLiveDraft(db: Db, campaignId: string, input: { acknowledgeExisting: boolean }, deps: DeliveryDeps = {}): Promise<LiveDraftResult> {
  const env = deps.env ?? process.env;
  const ctx = await loadDeliveryContext(db, campaignId, env);
  if (!ctx) return fail(404, "unknown_campaign", "That campaign wasn't found.");
  const r = ctx.row;
  if (r.status !== "draft") return fail(409, "archived", "Only a draft campaign can be prepared.");
  if (r.send_status === "sent" || r.send_status === "sending" || r.send_status === "uncertain") return fail(409, "already_sent", "This campaign has already been sent (or a send is being checked).");
  if (!r.segment_id) return fail(422, "no_segment", "Live campaigns must be created from a reviewed segment, so they have their own audience.");
  if (!ctx.contentValid) return fail(422, "content", ctx.contentProblem!);
  const sync = readAudienceState(r.audience).brevoSync;
  if (!sync) return fail(422, "not_synced", "Sync the reviewed audience to this campaign's own Brevo list first.");
  if (!ctx.audienceMatches) return fail(422, "audience_changed", ctx.audienceProblem ?? "The audience doesn't match the synced list.");
  if (!ctx.sender) return fail(422, "no_sender", "Set this client's verified Brevo sender first (client page → Campaign sender).");
  if (!ctx.replyTo.ok) return fail(422, "reply_routing", ctx.replyTo.problem);
  if (r.brevo_campaign_id && !input.acknowledgeExisting) return fail(409, "already_created", `Brevo draft ${r.brevo_campaign_id} already exists for this campaign. Confirm to create a new one (delete the old draft in Brevo).`);
  if (r.brevo_attempt && !input.acknowledgeExisting) return fail(409, "attempt_uncertain", "An earlier attempt may have created a draft in Brevo. Check Brevo, then confirm to try again.");
  const url = getMakeWebhookUrl("MAKE_NRR03_WEBHOOK_URL", env);
  if (!url) return fail(503, "not_configured", "NRR 03 isn't configured on the server.");

  const b = brevoOpts(deps, env);
  // Verified sender, checked with Brevo itself before anything is created (when the server has Brevo access).
  if (brevoApiKey(env)) {
    const senders = await listSenders(b);
    if (!senders.ok) return fail(502, "brevo_unavailable", `Brevo couldn't confirm the sender (${senders.message}). Nothing was created.`);
    const s = senders.data.find((x) => x.email === ctx.sender!.email);
    if (!s || !s.active) return fail(422, "sender_unverified", `${ctx.sender.email} isn't a verified, active sender in Brevo. Verify it in Brevo first. Nothing was created.`);
  }

  const body = buildNrr03LiveDraftBody({
    businessName: ctx.clientName, campaignName: r.name, subject: r.subject, emailBody: r.email_body, targetSegment: r.target_segment,
    senderEmail: ctx.sender.email, replyTo: ctx.replyTo.replyTo, brevoListId: sync.list_id,
  });
  const result = await callMakeWebhook<LiveDraftOutcome>(body, {
    url, env, fetchImpl: deps.makeFetchImpl ?? deps.fetchImpl, timeoutMs: MAKE_TIMEOUT_MS,
    parse: (t) => classifyLiveDraftBody(t, { brevoListId: sync.list_id }), parseClientError: classifyLiveDraftClientError as never,
  });
  const markUncertain = async (message: string, possibleCampaignId: string | null, critical: boolean) => {
    await db.from("nrr_campaigns").update({ brevo_attempt: { state: critical ? "critical" : "uncertain", at: new Date().toISOString(), message, possibleCampaignId, live: true } }).eq("id", r.id);
  };
  if (!result.ok) {
    console.warn("[live-draft] NRR 03 failed", { code: result.code, status: result.status ?? null });
    const mayExist = ["timeout", "unavailable", "invalid_response", "incomplete_response", "no_ai_response"].includes(result.code);
    if (mayExist) {
      const message = "NRR 03 didn't confirm the outcome: a draft may exist in Brevo. Check Brevo before trying again.";
      await markUncertain(message, null, false);
      return { ...fail(502, "uncertain", message), draftMayExist: true, possibleCampaignId: null };
    }
    return fail(result.code === "not_configured" ? 503 : 502, result.code, result.code === "rejected" ? `NRR 03 rejected the request${result.detail ? `: ${result.detail}` : ""}. No draft was created.` : "No Brevo draft was created.", result.missing);
  }
  const o = result.data;
  if (o.kind === "blocked") return { ok: true, outcome: "blocked", reasons: o.reasons };
  if (o.kind === "not_created") return fail(502, "not_created", `No Brevo draft was created: ${o.reason}`);
  if (o.kind === "uncertain") {
    const message = `NRR 03's answer couldn't be trusted (${o.problems.join("; ")}). A draft may exist in Brevo${o.possible_campaign_id ? ` (campaign ${o.possible_campaign_id})` : ""}: check it before doing anything else.`;
    await markUncertain(message, o.possible_campaign_id, o.critical);
    return { ...fail(502, o.critical ? "critical" : "uncertain", message), draftMayExist: true, possibleCampaignId: o.possible_campaign_id };
  }

  // Created: verify it in Brevo itself, then record it (the database checks list, audience, sender and Reply-To again).
  const id = o.draft.campaign_id;
  let verified = false;
  let problems: string[] = [];
  if (brevoApiKey(env)) {
    const v = await verifyInBrevo(ctx, id, b, { listId: sync.list_id, senderEmail: ctx.sender.email, replyTo: ctx.replyTo.replyTo, recipients: sync.recipients });
    verified = v.ok;
    problems = v.ok ? [] : v.problems;
  } else {
    problems = ["The server has no Brevo API access, so the draft can't be verified here yet."];
  }
  const { error } = await db.rpc("nrr_record_live_brevo_draft", {
    p_campaign_id: r.id, p_brevo_campaign_id: id, p_list_id: sync.list_id, p_sender_email: ctx.sender.email, p_sender_name: ctx.sender.name,
    p_reply_to: ctx.replyTo.replyTo, p_recipient_count: sync.recipients, p_audience_sha256: sync.recipients_sha256, p_content_fingerprint: ctx.contentFingerprint, p_verified: verified,
  });
  if (error) {
    console.warn("[live-draft] record failed", { code: error.code ?? "unknown" });
    return fail(500, "not_recorded", `Brevo draft ${id} was created but couldn't be recorded here (${error.message ?? "database error"}). Note this id and check it in Brevo.`);
  }
  return { ok: true, outcome: "created", brevoCampaignId: id, verified, problems };
}

// --- Final approval ---------------------------------------------------------------

export async function approveSend(db: Db, campaignId: string, fingerprint: string, env: Env = process.env): Promise<{ ok: true } | DeliveryFailure> {
  const ctx = await loadDeliveryContext(db, campaignId, env);
  if (!ctx) return fail(404, "unknown_campaign", "That campaign wasn't found.");
  const problems = readinessProblems(ctx);
  if (problems.length) return fail(422, "not_ready", "The campaign can't be approved yet.", problems);
  const f = facts(ctx)!;
  if (approvalFingerprint(f) !== fingerprint) return fail(409, "changed", "The campaign changed while you were reviewing it. Review it again.");
  const { error } = await db.rpc("nrr_approve_campaign_send", { p_campaign_id: campaignId, p_approval_fingerprint: fingerprint });
  if (error) return fail(error.code === "42501" ? 403 : 409, error.code === "42501" ? "forbidden" : "refused", error.message ?? "Approval was refused.");
  return { ok: true };
}

export async function revokeApproval(db: Db, campaignId: string): Promise<{ ok: true } | DeliveryFailure> {
  const { error } = await db.rpc("nrr_revoke_campaign_approval", { p_campaign_id: campaignId });
  if (error) return fail(error.code === "42501" ? 403 : 409, error.code === "42501" ? "forbidden" : "refused", error.message ?? "Couldn't withdraw the approval.");
  return { ok: true };
}

// --- Send ------------------------------------------------------------------------------

export type SendResult = { ok: true; outcome: "sent"; brevoCampaignId: string; recipients: number } | DeliveryFailure & { outcome?: "failed" | "uncertain" };

export async function sendApproved(db: Db, campaignId: string, input: { fingerprint: string; confirmRecipients: number }, deps: DeliveryDeps = {}): Promise<SendResult> {
  const env = deps.env ?? process.env;
  if (!sendingEnabled(env)) return fail(403, "sending_disabled", "Sending is switched off on this server (NRR_CAMPAIGN_SENDING_ENABLED). Nothing was sent.");
  if (!brevoApiKey(env)) return fail(503, "brevo_not_configured", "BREVO_API_KEY isn't configured on this server. Nothing was sent.");
  const ctx = await loadDeliveryContext(db, campaignId, env);
  if (!ctx) return fail(404, "unknown_campaign", "That campaign wasn't found.");
  const r = ctx.row;
  if (r.send_status === "sent" || r.send_status === "sending" || r.send_status === "uncertain") return fail(409, "duplicate", "This campaign has already been sent or is being sent. Nothing was sent again.");
  const problems = readinessProblems(ctx);
  if (problems.length) return fail(422, "not_ready", "The campaign can't be sent as it is.", problems);
  const f = facts(ctx)!;
  const now = approvalFingerprint(f);
  if (!r.approved_at || r.approval_fingerprint !== now || input.fingerprint !== now) return fail(409, "not_approved", "The campaign hasn't been approved as it is now. Review and approve it again.");
  if (input.confirmRecipients !== f.recipients) return fail(400, "not_confirmed", `Type the number of recipients (${f.recipients}) to confirm the send.`);

  // Last look in Brevo: verified sender, untouched draft, the right list.
  const b = brevoOpts(deps, env);
  const v = await verifyInBrevo(ctx, f.brevoCampaignId, b, { listId: f.listId, senderEmail: f.senderEmail, replyTo: f.replyTo, recipients: f.recipients });
  if (!v.ok) {
    if (v.reason === "mismatch") {
      await db.rpc("nrr_record_campaign_brevo_check", { p_campaign_id: r.id, p_brevo_status: r.brevo_campaign_status ?? "draft", p_verified: false, p_stats: null,
        p_error: { code: "brevo_mismatch", message: v.problems.join("; ").slice(0, 900), at: new Date().toISOString() }, p_sent_at: null });
    }
    return fail(v.reason === "mismatch" ? 409 : 502, v.reason === "mismatch" ? "brevo_mismatch" : "brevo_unavailable",
      v.reason === "mismatch" ? "The draft in Brevo doesn't match what was approved. Nothing was sent; the approval was withdrawn." : "Brevo couldn't be checked. Nothing was sent.", v.problems);
  }

  // The exact people Brevo would send to must be today's checked recipients: never an
  // unverified provider audience, and never a list that silently grew or shrank.
  const listed = await listContactEmails(f.listId, b, f.recipients + 1000);
  if (!listed.ok) return fail(502, "brevo_unavailable", "The Brevo list's recipients couldn't be checked in full. Nothing was sent.", [listed.message]);
  const providerSet = new Set(listed.data.filter((c) => !c.blacklisted).map((c) => c.email));
  const ourSet = new Set((ctx.recipients ?? []).map((x) => x.email.trim().toLowerCase()));
  const extra = [...providerSet].filter((e) => !ourSet.has(e)).length;
  const missing = [...ourSet].filter((e) => !providerSet.has(e)).length;
  if (extra || missing || ourSet.size !== f.recipients) {
    await db.rpc("nrr_record_campaign_brevo_check", { p_campaign_id: r.id, p_brevo_status: r.brevo_campaign_status ?? "draft", p_verified: false, p_stats: null,
      p_error: { code: "provider_list_mismatch", message: `Brevo list differs: ${extra} extra, ${missing} missing.`, at: new Date().toISOString() }, p_sent_at: null });
    return fail(409, "provider_list_mismatch", "The Brevo list doesn't contain exactly the checked recipients. Nothing was sent; sync the audience and approve again.",
      [`${extra} on the Brevo list but not allowed now`, `${missing} allowed now but missing from the Brevo list`]);
  }

  // Claim the one send atomically; a second click, tab or retry is refused here. The database
  // rechecks every contact protection and the shared contact limits under a per-client lock.
  const claim = await db.rpc("nrr_begin_campaign_send", { p_campaign_id: r.id, p_approval_fingerprint: now });
  if (claim.error) {
    const dup = /already/.test(claim.error.message ?? "");
    return fail(dup ? 409 : claim.error.code === "42501" ? 403 : 409, dup ? "duplicate" : claim.error.code === "42501" ? "forbidden" : "refused", claim.error.message ?? "The send couldn't start. Nothing was sent.");
  }
  if (claim.data?.status === "blocked") {
    return fail(409, "audience_changed", "Contact protections or eligibility changed since approval. Nothing was sent and the approval was withdrawn: sync the audience and approve again.",
      [`${claim.data.eligible_now} recipients pass every check now; ${claim.data.approved} were approved`]);
  }
  const sent = await sendCampaignNow(f.brevoCampaignId, b);
  const at = new Date().toISOString();
  if (sent.ok) {
    await db.rpc("nrr_finish_campaign_send", { p_campaign_id: r.id, p_outcome: "sent", p_error: null });
    console.info("[campaign-send] sent", { campaign: r.id, brevo: f.brevoCampaignId, recipients: f.recipients });
    return { ok: true, outcome: "sent", brevoCampaignId: f.brevoCampaignId, recipients: f.recipients };
  }
  // A definite refusal (4xx): nothing was sent. Anything else: the outcome is unknown until Brevo is checked.
  const definite = sent.code === "rejected" || sent.code === "unauthorised" || sent.code === "not_found" || sent.code === "rate_limited";
  const outcome = definite ? "failed" : "uncertain";
  await db.rpc("nrr_finish_campaign_send", { p_campaign_id: r.id, p_outcome: outcome, p_error: { code: sent.code, status: sent.status, message: sent.message, at } });
  console.warn("[campaign-send] not confirmed", { campaign: r.id, code: sent.code, status: sent.status });
  return { ...fail(definite ? 502 : 504, outcome === "failed" ? "brevo_refused" : "uncertain",
    definite ? `Brevo refused to send: ${sent.message} Nothing was sent; approve again after fixing it.` : `Brevo didn't confirm the send (${sent.message}). Use "Check Brevo status" before doing anything else.`), outcome };
}

// --- Track results ------------------------------------------------------------------------

export async function refreshStatus(db: Db, campaignId: string, deps: DeliveryDeps = {}): Promise<{ ok: true; brevoStatus: string; sendStatus: string | null } | DeliveryFailure> {
  const env = deps.env ?? process.env;
  if (!brevoApiKey(env)) return fail(503, "brevo_not_configured", "BREVO_API_KEY isn't configured on this server, so Brevo can't be checked here.");
  const ctx = await loadDeliveryContext(db, campaignId, env);
  if (!ctx) return fail(404, "unknown_campaign", "That campaign wasn't found.");
  const r = ctx.row;
  if (!r.live_draft || !r.brevo_campaign_id) return fail(409, "no_live_draft", "There's no live Brevo draft to check.");
  const b = brevoOpts(deps, env);
  const c = await getCampaign(r.brevo_campaign_id, b);
  if (!c.ok) return fail(502, "brevo_unavailable", `Brevo couldn't be checked: ${c.message}`);
  let verified = false;
  let error: Record<string, unknown> | null = null;
  if (c.data.status === "draft") {
    const v = await verifyInBrevo(ctx, r.brevo_campaign_id, b, { listId: Number(r.brevo_list_id), senderEmail: r.sender_email!, replyTo: r.reply_to!, recipients: r.recipient_count ?? 0 });
    verified = v.ok;
    if (!v.ok) error = { code: v.reason === "mismatch" ? "brevo_mismatch" : "brevo_unavailable", message: v.problems.join("; ").slice(0, 900), at: new Date().toISOString() };
  } else {
    verified = !!r.brevo_verified_at; // a sent campaign stays as it was verified
  }
  const stats = c.data.stats ? { ...c.data.stats } : null;
  const { data, error: dbError } = await db.rpc("nrr_record_campaign_brevo_check", {
    p_campaign_id: r.id, p_brevo_status: c.data.status, p_verified: verified, p_stats: stats, p_error: error, p_sent_at: c.data.sentDate,
  });
  if (dbError) return fail(dbError.code === "42501" ? 403 : 500, dbError.code === "42501" ? "forbidden" : "not_recorded", dbError.message ?? "Couldn't record Brevo's status.");
  return { ok: true, brevoStatus: c.data.status, sendStatus: (data as { send_status?: string | null } | null)?.send_status ?? null };
}
