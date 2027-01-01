/**
 * Individually personalised campaign emails (one email per recipient).
 *
 * Why: a Brevo campaign can only personalise per recipient through CONTACT
 * ATTRIBUTES, and a Brevo account has one contact per email address. Nexai
 * clients share one Brevo account, and the same person can be a customer of
 * two clients, so a shared attribute such as "LAST_SERVICE" would be
 * overwritten by, or leak into, another client's campaign. Instead the
 * dashboard renders each email from that client's verified facts and sends it
 * as one Brevo transactional email with the full text: nothing is stored on the
 * Brevo contact, so nothing can leak between clients.
 *
 * The preview and the send use exactly this function, so what was approved is
 * what is sent (the send records the SHA-256 of the rendered text).
 */
import { createHash } from "node:crypto";
import { renderPersonalised, type VerifiedContext } from "@/lib/personalisation/render";
import { textToSafeHtml } from "@/lib/live/nrr13";

export const INDIVIDUAL_BATCH = 10;

/**
 * What the approval covers: template, subject, personalisation basis, sender and
 * Reply-To of THIS campaign (recipients are the database snapshot). Changing any
 * of them (including the client's sender or reply mailbox) withdraws the approval.
 */
export function individualFingerprint(c: { id: string; subject: string; template: string; basis: string; senderEmail: string | null; senderName: string | null; replyTo: string | null }): string {
  return createHash("sha256").update(JSON.stringify(["nrr-individual-v2", c.id, c.subject, c.template, c.basis,
    (c.senderEmail ?? "").toLowerCase(), c.senderName ?? "", (c.replyTo ?? "").toLowerCase()])).digest("hex");
}

export interface SenderIdentity { senderEmail: string; senderName: string; replyTo: string }

/**
 * Who an individually personalised email comes from, and where replies go:
 * the client's registered sender (set by an owner/admin) and the campaign's
 * tagged Reply-To built from the client's registered reply mailbox. Never typed
 * in, never a default address. (The campaign's own sender_email/reply_to
 * columns belong to the Brevo-campaign path and are empty in this mode.)
 */
export function individualIdentity(i: {
  client: { sender_email?: string | null; sender_name?: string | null } | null;
  replyTo: { ok: true; replyTo: string } | { ok: false; problem: string };
}): { ok: true; identity: SenderIdentity } | { ok: false; problems: string[] } {
  const problems: string[] = [];
  const email = i.client?.sender_email?.trim().toLowerCase() ?? "";
  const name = i.client?.sender_name?.trim() ?? "";
  if (!email || !name) problems.push("This client has no registered sender. Set it on the client page (Campaign sender) before sending.");
  if (!i.replyTo.ok) problems.push(i.replyTo.problem);
  if (problems.length) return { ok: false, problems };
  return { ok: true, identity: { senderEmail: email, senderName: name, replyTo: (i.replyTo as { replyTo: string }).replyTo } };
}

/** Where a preview shows the per-recipient link (each real email gets its own signed link). */
export const UNSUBSCRIBE_PLACEHOLDER = "[personal unsubscribe link]";

/** Unsubscribe wording every individual email carries: a working link plus the reply option. */
export function unsubscribeFooter(businessName: string, unsubscribeUrl: string | null): string {
  return `\n\n--\nYou're receiving this because you're a customer of ${businessName}. To stop these emails, unsubscribe here: ${unsubscribeUrl ?? UNSUBSCRIBE_PLACEHOLDER} (or reply with UNSUBSCRIBE).`;
}

export type IndividualRender = { ok: true; subject: string; text: string; html: string; sha256: string; sourceId: string } | { ok: false; reason: string };

/** Escaped HTML with the unsubscribe URL as a real link (the URL is NRR's own: https + signed token only). */
export function htmlWithUnsubscribeLink(text: string, unsubscribeUrl: string | null): string {
  const html = textToSafeHtml(text);
  if (!unsubscribeUrl || !/^https?:\/\/[A-Za-z0-9.:/_-]+$/.test(unsubscribeUrl)) return html;
  return html.split(unsubscribeUrl).join(`<a href="${unsubscribeUrl}">${unsubscribeUrl}</a>`);
}

export function renderIndividualEmail(i: { subject: string; template: string; ctx: VerifiedContext | null; clientId: string; contactId: string; now: Date; unsubscribeUrl?: string | null }): IndividualRender {
  const opts = { expectedClientId: i.clientId, expectedCustomerId: i.contactId, kind: "campaign" as const, now: i.now };
  const body = renderPersonalised(i.template, i.ctx, opts);
  if (!body.ok) return { ok: false, reason: body.reason };
  const subject = renderPersonalised(i.subject, i.ctx, { ...opts, partOfMessage: true });
  if (!subject.ok) return { ok: false, reason: `Subject: ${subject.reason}` };
  if (/[\r\n]/.test(subject.text) || subject.text.length > 200) return { ok: false, reason: "The subject must be one line of at most 200 characters." };
  const text = body.text + unsubscribeFooter(i.ctx!.business_name!, i.unsubscribeUrl ?? null);
  return { ok: true, subject: subject.text, text, html: htmlWithUnsubscribeLink(text, i.unsubscribeUrl ?? null), sha256: createHash("sha256").update(text).digest("hex"), sourceId: body.sourceId };
}

export function listUnsubscribeFor(replyTo: string | null): string | null {
  return replyTo && /^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/.test(replyTo) ? `<mailto:${replyTo}?subject=unsubscribe>` : null;
}
