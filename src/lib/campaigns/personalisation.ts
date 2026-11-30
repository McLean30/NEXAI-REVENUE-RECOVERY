/**
 * Brevo first-name personalisation (demo).
 *
 * NRR 02 starts emails with Brevo's official placeholder. It is stored, edited,
 * saved and sent to NRR 03 exactly as written; Brevo fills it in at send time.
 * The dashboard only substitutes it in a fictional, display-only preview.
 */

export const BREVO_FIRSTNAME_TOKEN = '{{ contact.FIRSTNAME|default:"there" }}';

/** Text with the approved Brevo token removed, so checks don't flag it. Other placeholders remain. */
export function withoutApprovedTokens(text: string): string {
  return text.split(BREVO_FIRSTNAME_TOKEN).join("");
}

/** Display-only: how the token would render for a contact (null/empty name → Brevo's default "there"). */
export function previewPersonalisation(text: string, firstName: string | null): string {
  const name = firstName?.trim() ? firstName.trim() : "there";
  return text.split(BREVO_FIRSTNAME_TOKEN).join(name);
}

export const containsBrevoToken = (text: string) => text.includes(BREVO_FIRSTNAME_TOKEN);
