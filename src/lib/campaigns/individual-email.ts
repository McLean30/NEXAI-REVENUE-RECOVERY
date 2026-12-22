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

export const INDIVIDUAL_BATCH = 10;

/** What the approval covers: template, subject and personalisation basis of THIS campaign (recipients are the database snapshot). */
export function individualFingerprint(c: { id: string; subject: string; template: string; basis: string }): string {
  return createHash("sha256").update(JSON.stringify(["nrr-individual-v1", c.id, c.subject, c.template, c.basis])).digest("hex");
}

/** Unsubscribe wording every individual email carries (Brevo adds no unsubscribe link to transactional mail). */
export function unsubscribeFooter(businessName: string): string {
  return `\n\n--\nYou're receiving this because you're a customer of ${businessName}. To stop these emails, reply with UNSUBSCRIBE.`;
}

export type IndividualRender = { ok: true; subject: string; text: string; sha256: string; sourceId: string } | { ok: false; reason: string };

export function renderIndividualEmail(i: { subject: string; template: string; ctx: VerifiedContext | null; clientId: string; contactId: string; now: Date }): IndividualRender {
  const opts = { expectedClientId: i.clientId, expectedCustomerId: i.contactId, kind: "campaign" as const, now: i.now };
  const body = renderPersonalised(i.template, i.ctx, opts);
  if (!body.ok) return { ok: false, reason: body.reason };
  const subject = renderPersonalised(i.subject, i.ctx, opts);
  if (!subject.ok) return { ok: false, reason: `Subject: ${subject.reason}` };
  if (/[\r\n]/.test(subject.text) || subject.text.length > 200) return { ok: false, reason: "The subject must be one line of at most 200 characters." };
  const text = body.text + unsubscribeFooter(i.ctx!.business_name!);
  return { ok: true, subject: subject.text, text, sha256: createHash("sha256").update(text).digest("hex"), sourceId: body.sourceId };
}

export function listUnsubscribeFor(replyTo: string | null): string | null {
  return replyTo && /^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/.test(replyTo) ? `<mailto:${replyTo}?subject=unsubscribe>` : null;
}
