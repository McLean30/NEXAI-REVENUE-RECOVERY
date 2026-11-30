/**
 * Automatic copy checks for AI-generated campaign drafts (demo).
 *
 * They never change the text; they flag things a reviewer must look at:
 * offers or prices that weren't approved, links or phone numbers that weren't
 * supplied, guarantees, internal notes leaking into customer copy, and
 * leftover placeholders. Brevo's approved first-name placeholder
 * {{ contact.FIRSTNAME|default:"there" }} is allowed; any other {{…}} or
 * [..] placeholder is still flagged. Customer-facing copy and internal
 * warnings stay separate.
 */

import { withoutApprovedTokens } from "./personalisation";

export interface CopyFields {
  subject: string;
  emailBody: string;
  followUpEmail: string;
  callToAction: string;
}

export interface ReviewFlag {
  part: "Subject line" | "Main email" | "Follow-up email" | "Call to action";
  message: string;
}

interface Ctx { offer: boolean; url: string | null }

const CHECKS: { re: RegExp; message: string; when?: (c: Ctx) => boolean }[] = [
  { re: /\b(?:no|without an?) approved offer\b|\bapproved offer (?:is|was) (?:not|absent)|\binternal note\b|\bnote to (?:self|reviewer)\b/i, message: "Contains an internal note. Remove it from customer-facing copy." },
  { re: /\[[^\]]{2,40}\]|\{\{[^}]*\}\}|\binsert [a-z]+ here\b|\blorem ipsum\b/i, message: "Contains a placeholder that needs replacing." },
  { re: /(?:£|\$|€)\s?\d|\b\d{1,3}\s?% (?:off|discount)|\bdiscount|\bspecial offer|\bpromo(?:tion|code)?\b|\bvoucher|\bfree (?:of charge|service|check|quote)/i, message: "Mentions a price, discount or offer, but no offer was approved.", when: (c) => !c.offer },
  { re: /\b(?:https?:\/\/|www\.)\S+/i, message: "Contains a web link that wasn't supplied. Don't add booking links that don't exist.", when: (c) => !c.url },
  { re: /(?:\+44\s?\(?0?\)?|\b0)\d{2,4}[\s-]?\d{3,4}[\s-]?\d{3,4}\b/, message: "Contains a telephone number. Only use numbers the business has supplied." },
  { re: /\bguarantee(?:d|s)?\b|\bpromise you\b|\b100% (?:satisfaction|safe)\b/i, message: "Makes a guarantee or promise. Check the business can stand behind it." },
  { re: /\b(?:testimonial|rated \d|five[- ]star|5[- ]star)\b/i, message: "Refers to reviews or testimonials. Don't include unverified claims." },
];

export function reviewFlags(f: CopyFields, ctx: { approvedOffer: string | null; ctaUrl: string | null }): ReviewFlag[] {
  const c: Ctx = { offer: Boolean(ctx.approvedOffer), url: ctx.ctaUrl };
  const parts: [ReviewFlag["part"], string][] = [["Subject line", f.subject], ["Main email", f.emailBody], ["Follow-up email", f.followUpEmail], ["Call to action", f.callToAction]];
  const flags: ReviewFlag[] = [];
  for (const [part, original] of parts) {
    if (!original) continue;
    const text = withoutApprovedTokens(original);
    for (const check of CHECKS) if ((!check.when || check.when(c)) && check.re.test(text)) flags.push({ part, message: check.message });
    if (c.url) {
      const allowed = new URL(c.url).host;
      for (const m of text.matchAll(/\bhttps?:\/\/[^\s)]+/gi)) {
        try {
          if (new URL(m[0]).host !== allowed) flags.push({ part, message: "Contains a link to a different website from the one supplied." });
        } catch {
          /* not a URL */
        }
      }
    }
  }
  if (!f.subject.trim()) flags.push({ part: "Subject line", message: "Choose or write a subject line." });
  if (!f.emailBody.trim()) flags.push({ part: "Main email", message: "The main email is empty." });
  return flags;
}
