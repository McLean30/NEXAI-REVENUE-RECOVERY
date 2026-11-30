# NRR 04 – AI Reply Analyser: contract (demo)

Confirmed in Make.com with four fictional tests (invalid → 400; interested,
unsubscribe, complaint → 200). Adapters: `src/lib/demo/nrr04-payload.ts`
(input) and `src/lib/integrations/nrr04-response.ts` (output).

## Request (dashboard server → `MAKE_NRR04_WEBHOOK_URL`)

| Field | Required | Source |
| --- | --- | --- |
| `business_name` | yes | Server: fictional client profile (ABC Plumbing & Heating) |
| `campaign_name` | yes | Form (max 200 chars) |
| `reply_text` | yes | Form: fictional reply (max 3,000 chars; email addresses and phone numbers refused) |
| `target_segment` | no | Form (omitted when not chosen) |
| `test_mode` | yes | Server: always boolean `true` |

The browser must also send `fictional_confirmed: true` (never forwarded).
Approval, sending-permission or test-mode values from the browser are ignored.

## Response

```json
{ "category": "interested", "summary": "…", "recommended_action": "…",
  "requires_human": true, "stop_followups": true, "warnings": [] }
```

- `category` must be one of: `interested`, `question`, `not_interested`, `unsubscribe`, `complaint`, `other`. Spelling and case are normalised, e.g. "Not Interested". Anything else is rejected.
- `summary`, `recommended_action`, `requires_human` and `stop_followups` are required. `warnings` is optional.
- `requires_human` and `stop_followups` must both be the boolean `true`. Otherwise the analysis is refused as unsafe and never shown or saved.
- 400 → "invalid request" with the scenario's message. 429/5xx, network errors, timeouts, malformed JSON or missing fields → a safe error with manual retry and nothing saved.

The dashboard never acts on the analysis: no replies to customers,
bookings, follow-ups, Brevo/contact updates, eligibility changes or automations.
