# NRR 02 – AI Campaign Creator: webhook contract (demo)

**Input contract: taken from the live scenario.** On 29 Nov 2026 the scenario's
HTTP 400 response listed exactly these required fields, so only these are sent.
Value types are confirmed once a live run succeeds. The output contract below is
still provisional. The adapters are `src/lib/demo/nrr02-payload.ts` (input) and
`src/lib/integrations/nrr02-response.ts` (output); if the scenario changes,
change only those two files.

## Request (dashboard server → Make.com)

`POST MAKE_NRR02_WEBHOOK_URL`, `Content-Type: application/json`

| Field | Type sent | Source |
| --- | --- | --- |
| `business_name` | string | Fictional profile: ABC Plumbing & Heating |
| `business_description` | string | Fictional profile |
| `services` | string[] | Fictional profile |
| `target_segment` | string | NRR 01's `recommended_segment`, mapped to the segment label (e.g. "Past boiler service customers"); NRR 01's own text if it doesn't match a known segment |
| `campaign_goal` | string | Fictional profile |
| `campaign_strategy` | string | NRR 01 |
| `brand_tone` | string | Approved fictional brand tone: "Friendly, professional and reassuring. Use clear, natural British English with a helpful, trustworthy local-business feel. Avoid jargon, pushy sales language, exaggerated claims and unapproved offers." |
| `test_mode` | boolean `true` | Always |

Not sent (the scenario doesn't accept them): target customer description,
segment counts, NRR 01 reasoning and warnings, approved offer, booking URL.
Never sent: names, email addresses, phone numbers, contact IDs or individual dates.

**Phase 6 (per-segment campaigns).** The fields and their types are unchanged. When the owner creates a campaign for a saved segment:
- `target_segment` is that segment's name;
- `campaign_strategy` is the owner-reviewed strategy for that segment. It is checked for contact details, and it contains no counts or PII.

One request is sent per selected segment, at most 3 per run. The owner reviews each response before it is saved. See `phase6-segments-and-campaigns.md`.

## Response (Make.com → dashboard server)

HTTP 200 with a JSON object, JSON text, or ```json fenced JSON:

| Field | Required | Accepted alternatives |
| --- | --- | --- |
| `campaign_name` | yes | `name`, `campaign_title`, `title` |
| `target_segment` | no (falls back to NRR 01's segment, labelled as such) | `target_customer_segment`, `recommended_segment`, `segment`, `audience` |
| `subject_lines` | yes (array, 3 expected) | `email_subject_lines`, `subjects` |
| `email_body` | yes | `main_email`, `email`, `email_draft`, `reactivation_email` |
| `follow_up_email` | no | `follow_up`, `follow_up_draft`, `followup_email` |
| `call_to_action` | yes | `cta` |
| `warnings` | no (array preferred) | `campaign_warnings`, `considerations`, `risks` |

A missing required field shows an error with the field names; nothing is invented.

**First-name personalisation.** Make.com interprets `{{…}}`, so the AI writes the
temporary marker `[[NRR_FIRSTNAME]]` (e.g. `Hello [[NRR_FIRSTNAME]],`). After the
JSON is validated, the server converts every exact marker in `email_body` and
`follow_up_email` to Brevo's placeholder `{{ contact.FIRSTNAME|default:"there" }}`.
Drafts only ever store the Brevo placeholder.

- `email_body`, and `follow_up_email` when present, must contain the marker. The exact Brevo placeholder is also accepted. Otherwise the request fails with a clear "not personalised correctly" error and no draft is created.
- The marker anywhere else (subject lines, CTA, name, segment), marker variants such as `[[ NRR_FIRSTNAME ]]`, and any other `[[…]]` or `{{…}}` placeholder are rejected.
- Existing saved drafts are not modified.
HTTP 400 responses are shown with any field names they list
(`{"missing_fields": [...]}` or "Missing required field: x").

## Recommended prompt rules for the Make.com OpenAI module

- Write natural, professional British English for a UK homeowner; avoid generic marketing clichés.
- Return only the JSON object above. Put internal notes and risks in `warnings`, never in the email copy.
- The request has no offer and no booking link: don't mention offers, discounts, prices, promotions or free services, and don't include links; use a CTA such as "Reply to this email to arrange a convenient time".
- Follow `brand_tone`.
- Never invent phone numbers, links, services, testimonials, guarantees or customer permissions.
- Don't write lines such as "There is no approved offer associated with this message."

The dashboard also runs automatic copy checks on every draft (offers, links,
phone numbers, guarantees, internal notes, placeholders) and flags them for review.
