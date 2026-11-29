# NRR 02 – AI Campaign Creator: webhook contract (demo)

**Status: provisional until confirmed by a real Make.com run.** The adapters are
`src/lib/demo/nrr02-payload.ts` (input) and `src/lib/integrations/nrr02-response.ts`
(output). If the live scenario uses other names, change only those two files.

## Request (dashboard server → Make.com)

`POST MAKE_NRR02_WEBHOOK_URL`, `Content-Type: application/json`

| Field | Type | Notes |
| --- | --- | --- |
| `business_name` | string | Fictional: ABC Plumbing & Heating |
| `business_description` | string | |
| `services` | string[] | |
| `target_customer` | string | |
| `campaign_goal` | string | |
| `recommended_segment` | string | From NRR 01, mapped to the segment label (e.g. "Past boiler service customers") |
| `segment_summary` | object \| null | Aggregate only: `segment`, `segment_name`, `previous_service_category`, `customer_count`, `verified_eligible_count` (0), `median_months_since_last_service`, `recency[]`, `recency_withheld_small_groups` |
| `reasoning` | string | From NRR 01 |
| `campaign_strategy` | string | From NRR 01 |
| `warnings` | string[] | From NRR 01 |
| `approved_offer` | string \| null | Only if the operator entered an approved offer |
| `call_to_action_url` | string \| null | Only if the operator entered a real https booking page |
| `test_mode` | `true` | Always the boolean `true` |

Never included: names, email addresses, phone numbers, contact IDs or individual dates.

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
HTTP 400 responses are shown with any field names they list
(`{"missing_fields": [...]}` or "Missing required field: x").

## Recommended prompt rules for the Make.com OpenAI module

- Write natural, professional British English for a UK homeowner; avoid generic marketing clichés.
- Return only the JSON object above. Put internal notes and risks in `warnings`, never in the email copy.
- If `approved_offer` is null, don't mention offers, discounts, prices, promotions or free services.
- If `call_to_action_url` is null, don't include any link; use a CTA such as "Reply to this email to arrange a convenient time".
- Never invent phone numbers, links, services, testimonials, guarantees or customer permissions.
- Don't write lines such as "There is no approved offer associated with this message."

The dashboard also runs automatic copy checks on every draft (offers, links,
phone numbers, guarantees, internal notes, placeholders) and flags them for review.
