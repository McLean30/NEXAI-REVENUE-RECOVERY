# NRR 03 – Brevo Campaign Manager: TEST MODE contract (demo)

**Status: provisional until confirmed by one live run.** NRR 03 validates
required campaign information, `test_mode`, human approval and marketing
eligibility. If its validation response lists different required fields,
change only `src/lib/demo/nrr03-payload.ts` (input) and, if needed,
`src/lib/integrations/nrr03-response.ts` (output).

This milestone stops **before** any real Brevo action: the app never reads
`BREVO_API_KEY`, never calls Brevo, and cannot send, schedule, import or approve.

## Request (dashboard server → `MAKE_NRR03_WEBHOOK_URL`)

| Field | Type | Source |
| --- | --- | --- |
| `business_name` | string | Fictional profile (server) |
| `campaign_name` | string | Saved demo draft |
| `subject_line` | string | Saved demo draft (chosen subject) |
| `email_body` | string | Saved demo draft |
| `follow_up_email` | string \| null | Saved demo draft |
| `call_to_action` | string | Saved demo draft |
| `target_segment` | string | Saved demo draft |
| `segment_contact_count` | number \| null | Server: aggregate count for the matched segment (30 for boiler service) |
| `verified_eligible_contacts` | number | Server: currently **0** |
| `human_approved` | `false` | Server: **always false**. The app has no approval step; editing or reviewing is not approval |
| `marketing_eligibility_verified` | boolean | Server: true only if every contact in the segment is verified; currently **false** |
| `test_mode` | `true` | Always |

The browser can't override approval, eligibility, counts or `test_mode`; it
only supplies the draft text. Drafts containing email addresses or telephone
numbers are refused. No names, email addresses, contact IDs or dates are sent.

## Responses

| Make.com response | Dashboard shows |
| --- | --- |
| 4xx mentioning approval/eligibility (and no other missing fields), or 200 with `status: "blocked"` / `blocked: true` / `approved: false` / `success: false` + approval wording | **Expected safety block:** "Campaign preparation blocked: Marketing eligibility and final approval must be completed before progressing." Not treated as an error |
| 200 with a draft (`simulated: true`, `status` containing "simulated", or other fields) | **SIMULATED DRAFT — NOT CREATED IN BREVO**, with the returned fields (secrets/links hidden). If not explicitly marked simulated, a note says so |
| Other 4xx, or 200 with `status: "error"` | **Invalid request**, with the scenario's message (links removed) and any field names it lists |
| 429 / 5xx / network / timeout / invalid JSON / empty | Friendly error with a manual **Try again** (never automatic) |

With today's fictional data (0 verified eligible, no approval), the expected
live outcome is the safety block.

## Milestone 7 — Create Unsent Brevo Draft (TEST MODE)

`POST /api/nrr03/create-draft`. The browser must send
`confirmation: "create-unsent-brevo-draft"`, which only the confirmation screen
sends. The server sends the same body as above plus two fields:

| Field | Value |
| --- | --- |
| `draft_only` | `true` (server) |
| `human_draft_approved` | `true` (server; only on this explicit, authenticated, confirmed action) |

`human_approved` stays `false`, `marketing_eligibility_verified` stays truthful
(`false`), and `test_mode` is `true`. Browser-supplied values for any of these
are ignored. No recipients, contact lists, names, emails, phone numbers or
contact IDs are sent. `email_body` keeps `{{ contact.FIRSTNAME|default:"there" }}`.
A draft containing `[[NRR_FIRSTNAME]]` or contact details is refused. The
preparation (safety-block) request above is unchanged: it doesn't send
`draft_only` or `human_draft_approved`.

**Success requires every one of these** (otherwise the outcome is *uncertain*):

```json
{ "ok": true, "campaign_id": "<Brevo ID>", "campaign_name": "…", "campaign_status": "draft",
  "provider": "brevo", "test_mode": true, "sent": false, "scheduled": false, "recipients_attached": false }
```

| Outcome | Dashboard |
| --- | --- |
| Valid draft response | **Brevo draft created successfully**. The ID, name, status, sender, date and test-mode label are saved against the local demo draft. The Create button is then locked, and creating another needs a deliberate tick-box. |
| Safety block (approval/eligibility) | Shown as the expected safety block. No draft created. |
| 400 invalid request, 401, 403, 429, simulated route | "No Brevo draft was created". Manual retry allowed. |
| 5xx, timeout, network failure, unreadable or incomplete response, missing/invalid `campaign_id` | **Outcome uncertain: a draft may already exist in Brevo.** Saved on the draft. Retrying needs a tick-box confirming Brevo was checked. If `sent`, `scheduled` or `recipients_attached` is ever `true`, a critical "check Brevo now" alert is shown instead. |

Limits: 3 draft creations per session and 5 per IP every 10 minutes, 10 per
hour overall, one at a time, never retried automatically. `BREVO_API_KEY` is
never read; Brevo is reached only through NRR 03. The sender/reply-to
`info@nexai-digital.com` is configured in Make.com and shown for information.

**Webhook authentication is deferred** by the owner for controlled fictional
tests only. It is required before routine or real-client use.
