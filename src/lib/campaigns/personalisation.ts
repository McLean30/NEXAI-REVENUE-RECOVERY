/**
 * Brevo first-name personalisation (demo).
 *
 * NRR 02 starts emails with Brevo's official placeholder. It is stored, edited,
 * saved and sent to NRR 03 exactly as written; Brevo fills it in at send time.
 * The dashboard only substitutes it in a fictional, display-only preview.
 */

export const BREVO_FIRSTNAME_TOKEN = '{{ contact.FIRSTNAME|default:"there" }}';

/**
 * Temporary marker NRR 02's AI writes instead of the Brevo token (Make.com
 * interprets {{…}} itself). Converted server-side; never stored.
 */
export const NRR_FIRSTNAME_MARKER = "[[NRR_FIRSTNAME]]";

/** Replace every exact marker with the Brevo token. Nothing else is changed. */
export function finaliseFirstNameMarker(text: string): string {
  return text.split(NRR_FIRSTNAME_MARKER).join(BREVO_FIRSTNAME_TOKEN);
}

/** Any [[…]] or {{…}} placeholder other than the exact Brevo token (unknown, not permitted). */
export function unknownPlaceholders(text: string): string[] {
  const rest = text.split(BREVO_FIRSTNAME_TOKEN).join("");
  return [...new Set(rest.match(/\[\[[^\]\n]{0,60}\]\]|\{\{[^}\n]{0,80}\}\}/g) ?? [])].slice(0, 5);
}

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
