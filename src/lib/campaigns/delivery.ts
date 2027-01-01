import "server-only";
/**
 * Live campaign delivery rules (server only, pure and unit-tested).
 *
 * Draft -> Review -> Sync Audience -> Create Brevo Draft -> Final Approval -> Send -> Track Results
 *
 * Every fact used to approve or send is derived on the server from stored
 * records, never taken from the browser:
 *   - the campaign's OWN Brevo list (recorded by NRR 05) and a fingerprint of
 *     exactly who was synced, re-checked against today's eligible audience;
 *   - the client's own registered sender;
 *   - the tagged Reply-To built from the client's registered reply mailbox and
 *     the campaign's reply reference (never a hard-coded or invented address).
 */

import { createHash } from "node:crypto";
import type { BrevoCampaign } from "@/lib/brevo/api";
import type { AudienceRow } from "@/lib/segmentation/audience";

export const LIVE_DRAFT_CONFIRMATION = "create-live-brevo-draft";
export const SEND_CONFIRMATION = "send-approved-campaign";

const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

/** Who exactly is in the audience: sorted, de-duplicated, lower-cased addresses. No address is stored, only this hash. */
export function audienceFingerprint(recipients: readonly Pick<AudienceRow, "email">[]): string {
  return sha256([...new Set(recipients.map((r) => r.email.trim().toLowerCase()))].sort().join("\n"));
}

export interface ReplyMailboxRow { reply_address: string; route_token: string; status: string }

/**
 * The campaign's tagged Reply-To.
 *  - The client's mailbox forwards to NRR (normal case): <local>+nrr-<ref>@<domain>.
 *    The forwarding rule carries the route token; the tag carries the campaign.
 *  - The client's mailbox IS the watched capture inbox (no forwarding, e.g. Nexai
 *    Digital's own info@ address): <local>+<route token>-nrr-<ref>@<domain>, so
 *    replies carry the client's route token as well as the campaign reference.
 */
export function replyToFor(mailboxes: readonly ReplyMailboxRow[], replyRef: string | null, captureAddress: string | undefined):
  { ok: true; replyTo: string; direct: boolean } | { ok: false; problem: string } {
  if (!replyRef || !/^[0-9a-f]{12}$/.test(replyRef)) return { ok: false, problem: "This campaign has no reply reference yet." };
  const active = mailboxes.filter((m) => m.status === "active");
  if (active.length === 0) return { ok: false, problem: "Register this client's reply mailbox first (client page → Campaign reply mailboxes)." };
  if (active.length > 1) return { ok: false, problem: "This client has more than one active reply mailbox. Pause or retire all but one so replies can't be split." };
  const m = active[0];
  const address = m.reply_address.trim().toLowerCase();
  const [local, domain] = address.split("@");
  if (!local || !domain || local.includes("+") || !/^[0-9a-f]{32}$/.test(m.route_token)) return { ok: false, problem: "The registered reply mailbox isn't valid." };
  const direct = !!captureAddress && address === captureAddress.trim().toLowerCase();
  const replyTo = direct ? `${local}+${m.route_token}-nrr-${replyRef}@${domain}` : `${local}+nrr-${replyRef}@${domain}`;
  if (replyTo.length > 254 || replyTo.split("@")[0].length > 64) return { ok: false, problem: "The tagged reply address would be too long for email." };
  return { ok: true, replyTo, direct };
}

/**
 * Routing for ONE outgoing email of a client, from its single active reply
 * mailbox (works for every client; no per-client mapping anywhere):
 *  - replyTo: where the customer's next reply goes. When the client's mailbox is
 *    the capture inbox (direct mode) it carries the client's route token, and the
 *    campaign reference when there is one; otherwise the client's own mailbox
 *    (tagged +nrr-<ref> for campaigns), which forwards to the capture inbox.
 *  - clientReplyAddress: the client's registered mailbox, untagged.
 *  - expectedRecipients: the addresses a genuine reply can arrive at, for Make's
 *    recipient check (compare after removing "+..." from the local part).
 */
export function replyRouting(mailbox: { reply_address: string; route_token: string } | null, replyRef: string | null, captureAddress: string | undefined):
  { ok: true; replyTo: string; clientReplyAddress: string; expectedRecipients: string[]; direct: boolean } | { ok: false; problem: string } {
  if (!mailbox) return { ok: false, problem: "This client has no single active reply mailbox (client page → Campaign reply mailboxes)." };
  const address = mailbox.reply_address.trim().toLowerCase();
  const [local, domain] = address.split("@");
  if (!local || !domain || local.includes("+") || !/^[0-9a-f]{32}$/.test(mailbox.route_token)) return { ok: false, problem: "The registered reply mailbox isn't valid." };
  const ref = replyRef && /^[0-9a-f]{12}$/.test(replyRef) ? replyRef : null;
  const direct = !!captureAddress && address === captureAddress.trim().toLowerCase();
  const replyTo = direct ? `${local}+${mailbox.route_token}${ref ? `-nrr-${ref}` : ""}@${domain}` : ref ? `${local}+nrr-${ref}@${domain}` : address;
  if (replyTo.length > 254 || replyTo.split("@")[0].length > 64) return { ok: false, problem: "The tagged reply address would be too long for email." };
  return { ok: true, replyTo, clientReplyAddress: address, expectedRecipients: [...new Set([address, replyTo])], direct };
}

/** What the owner approves. Any change to any of these withdraws the approval. */
export interface ApprovalFacts {
  campaignId: string; brevoCampaignId: string; listId: number; recipients: number; audienceSha256: string;
  senderEmail: string; senderName: string; replyTo: string; contentFingerprint: string; subject: string;
}

export function approvalFingerprint(f: ApprovalFacts): string {
  return sha256(JSON.stringify([f.campaignId, f.brevoCampaignId, f.listId, f.recipients, f.audienceSha256, f.senderEmail.toLowerCase(),
    f.senderName, f.replyTo.toLowerCase(), f.contentFingerprint, f.subject]));
}

/** Differences between the draft in Brevo and what was reviewed. Empty = matches. */
export function brevoDraftProblems(b: BrevoCampaign, expected: { listId: number; senderEmail: string; replyTo: string; subject: string }): string[] {
  const p: string[] = [];
  if (b.status !== "draft") p.push(`Brevo status is "${b.status}", not draft`);
  if (b.listIds.length !== 1 || b.listIds[0] !== expected.listId) p.push(`Brevo recipients are list(s) ${b.listIds.join(", ") || "none"}, not only list ${expected.listId}`);
  if (b.senderEmail !== expected.senderEmail.toLowerCase()) p.push("Brevo sender differs from the client's registered sender");
  if (b.replyTo !== expected.replyTo.toLowerCase()) p.push("Brevo Reply-To differs from the campaign's tagged reply address");
  if (b.subject.trim() !== expected.subject.trim()) p.push("Brevo subject differs from the approved subject");
  // Promotional email must carry a working unsubscribe link (Brevo's {{ unsubscribe }} tag, added by NRR 03).
  if (b.hasUnsubscribeTag === false) p.push("The Brevo draft has no unsubscribe link ({{ unsubscribe }}); NRR 03 must add one");
  else if (b.hasUnsubscribeTag === null) p.push("Brevo returned no email HTML, so the unsubscribe link couldn't be confirmed");
  return p;
}

export type StepState = "done" | "current" | "blocked" | "todo";
export interface DeliveryStep { key: "draft" | "review" | "sync" | "brevo" | "approval" | "send" | "results"; label: string; state: StepState; detail: string }

export interface DeliveryView {
  campaignId: string; campaignName: string; clientName: string; subject: string; archived: boolean;
  canManage: boolean; sendingEnabled: boolean; brevoApiConfigured: boolean; nrr03Configured: boolean; captureDirect: boolean;
  sender: { name: string; email: string } | null;
  replyTo: string | null; replyToProblem: string | null;
  audience: null | {
    listId: number; listName: string; syncedAt: string; recipients: number; currentRecipients: number | null; matches: boolean; problem: string | null;
    excluded: { suppressed: number; ineligible: number; unverified: number; excluded: number; leftOutOverlap: number };
  };
  contentFingerprint: string; contentChangedSinceDraft: boolean;
  draft: null | { brevoCampaignId: string; live: boolean; createdAt: string | null; verifiedAt: string | null; brevoStatus: string | null;
    listId: number | null; senderEmail: string | null; replyTo: string | null; recipients: number | null };
  approval: null | { approvedAt: string; current: boolean };
  send: null | { status: "sending" | "sent" | "failed" | "uncertain"; requestedAt: string | null; sentAt: string | null };
  brevoError: { code?: string; message?: string; status?: number; at?: string } | null;
  stats: Record<string, number | null> | null; checkedAt: string | null;
  /** Present only when everything checks out and the campaign can be approved as it is now. */
  approvalFingerprint: string | null;
  steps: DeliveryStep[];
}

export interface StepInputs {
  contentSaved: boolean; contentValid: boolean; segmentLinked: boolean; synced: boolean; audienceMatches: boolean; senderOk: boolean; replyToOk: boolean;
  draftLive: boolean; draftVerified: boolean; contentChangedSinceDraft: boolean; approvedCurrent: boolean;
  sendStatus: "sending" | "sent" | "failed" | "uncertain" | null;
  sendingEnabled: boolean;
}

/** The workflow as the operator sees it. Exactly one step is "current" until the campaign is sent. */
export function deliverySteps(s: StepInputs): DeliveryStep[] {
  const sent = s.sendStatus === "sent";
  const steps: DeliveryStep[] = [
    { key: "draft", label: "Draft", state: s.contentValid ? "done" : "current", detail: s.contentValid ? "Content saved." : "Finish the campaign content (subject and body)." },
    { key: "review", label: "Review", state: !s.contentValid ? "todo" : s.segmentLinked ? "done" : "blocked",
      detail: s.segmentLinked ? "Linked to a reviewed segment." : "Live campaigns must be created from a segment (Customer databases → Segments)." },
    { key: "sync", label: "Sync audience", state: !s.segmentLinked ? "todo" : s.synced && s.audienceMatches ? "done" : "current",
      detail: !s.synced ? "Sync the reviewed audience to this campaign's own Brevo list." : s.audienceMatches ? "Brevo list matches today's eligible audience." : "The eligible audience has changed since the last sync: sync again." },
    { key: "brevo", label: "Create Brevo draft", state: !(s.synced && s.audienceMatches) ? "todo" : !s.senderOk || !s.replyToOk ? "blocked"
      : s.draftLive && s.draftVerified && !s.contentChangedSinceDraft ? "done" : "current",
      detail: !s.senderOk ? "Set the client's verified Brevo sender (client page)." : !s.replyToOk ? "Register the client's reply mailbox (client page)."
        : s.draftLive && s.contentChangedSinceDraft ? "The content changed after the Brevo draft was made: create it again."
        : s.draftLive && !s.draftVerified ? "The Brevo draft hasn't been verified in Brevo yet: check Brevo status." : s.draftLive ? "Live Brevo draft created and verified." : "Create the live Brevo draft (nothing is sent)." },
    { key: "approval", label: "Final approval", state: sent ? "done" : !(s.draftLive && s.draftVerified && !s.contentChangedSinceDraft && s.audienceMatches) ? "todo" : s.approvedCurrent ? "done" : "current",
      detail: s.approvedCurrent || sent ? "Approved as it is now." : "An owner or admin reviews and approves the exact campaign, audience, sender and Reply-To." },
    { key: "send", label: "Send", state: sent ? "done" : s.sendStatus === "sending" || s.sendStatus === "uncertain" ? "blocked" : !s.approvedCurrent ? "todo" : s.sendingEnabled ? "current" : "blocked",
      detail: sent ? "Sent by Brevo." : s.sendStatus === "sending" ? "Sending…" : s.sendStatus === "uncertain" ? "The send couldn't be confirmed: check Brevo status before anything else."
        : s.sendStatus === "failed" ? "Brevo refused the last send attempt; nothing was sent." : !s.sendingEnabled ? "Sending is switched off on this server (NRR_CAMPAIGN_SENDING_ENABLED)." : "Ready to send." },
    { key: "results", label: "Track results", state: sent ? "current" : "todo", detail: sent ? "Brevo statistics and captured replies." : "After sending." },
  ];
  return steps;
}
