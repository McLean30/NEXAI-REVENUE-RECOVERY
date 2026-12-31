# Production corrections and final commissioning (31 December 2026)

Migration: `20261231120000_nrr_production_corrections` (rollback in `supabase/rollbacks/`).
SQL suite: `scripts/db/nrr-production-corrections-test.sql` (36 checks).

This document is the hand-off to ChatGPT for the Make.com changes and provider tests. Claude did not
change any Make scenario, send any message, or switch on any sending.

---

## 1. What was wrong, and why

| # | Symptom | Root cause (confirmed) | Fixed in |
|---|---------|------------------------|----------|
| 1 | Two Outlook test replies stored with body `undefined`, classified "unclear" | NRR 06 module 3 mapped a body field that doesn't exist; Make turned the missing value into the text `undefined`. The dashboard accepted any non-empty text. | App + migration (placeholder rejection, `capture_warning`, repair). **Make fix still needed (§3).** |
| 2 | No Microsoft message or conversation ID was ever stored | `nrr_inbound_set_provider_ids` checked IDs with the regex `{8,300}`. PostgreSQL allows at most 255 repetitions, so every call raised "invalid regular expression" (2201B, confirmed on Production) and the app ignored the error. | Migration (length checked separately). The Internet Message-ID alone is now accepted. |
| 3 | Replies show "Simulation mode" | Production `reply_send_config` is `enabled=false, email_enabled=false`. Separately, no conversation has an original Graph ID (cause 2), and NRR 13 refuses a reply with no original (`original_missing`), so a reply can never go out as a standalone email. | Nothing to fix: this is a deliberate switch. See §5 for activation. |
| 4 | "This draft changed in another tab (version 1 now)" when nothing else was open | The autosave timer and the Save button both sent the version they had captured earlier (0 for a new draft). The second save conflicted with the first. | `composer.tsx`: saves are serialised and always use the latest saved version. |
| 5 | Atlas: "Dashboard data unavailable" or errors | 3 of 4 recent runs ended `uncertain: execution_not_found`. The dashboard checked the run status straight away, before Make had registered it (Make answers 404 for a moment). | `make-run.ts` and `atlas/provider.ts`: a 404 within 120 s of starting means "still starting". This applies to NRR 09C, 10, 13 and 14. |
| 6 | Fill My Diary: 59 of 60 suggestions scored 0 | There was no literal-alias bug. The slot's service ("TEST - Annual boiler service") was matched one way only (customer service ILIKE %slot%). No contact has `next_service_due`, so the "due" signals never fired, and the catalogue's 12-month interval was not used. | Migration: two-way match (both strings at least 5 characters); due date = `next_service_due`, otherwise last service + catalogue interval; honest "no matching history" reason; "Postcode missing — location unknown". No distances are calculated or invented. |
| 7 | Every campaign "Not sent: can't be followed up" | This is correct: no campaign has been sent through NRR yet (the provider tests bypassed NRR). Real gap: personalised sends never marked the campaign as sent. | Migration: the follow-up origin also counts accepted or reconciled personalised sends. |
| 8 | A legitimate handover summary was rejected | The filter `(commission\|internal note\|…)` matched "commissioning". | Migration: only Nexai commission or fee wording, internal notes and prompt-injection phrases are refused, with a clear message. |
| 9 | Segment counts differ from Customer Intelligence | Saved segments are membership lists taken on 6 December, before the 215-contact import (2–7 members each). Customer Intelligence counts live. Every contact has changed since. | The stale-segment note now says this and offers Recalculate. No data was changed. |
| 10 | "leads passed over in the period in this period" | The denominator label repeated "in the period". | `report-metrics.ts`. |
| 11 | Integration statuses looked "Ready" from settings alone | Cards were green from variables or manual checks only. | Cards now merge real outcomes (captured email with text, M365 dispatch, Brevo send, SMS, Atlas run, follow-up worker). A newer failure shows "Failed". Labels: Not configured / Disabled / Simulation / Paused / Configured, not verified / Live and verified / Failed. |
| 12 | Replies on a phone: the message was about 3,548 px below the fold | The thread page put the customer header, details, actions and all the panels above the messages. | Replies & Leads opens on Conversations. The thread shows the latest 4 messages first (older ones one tap away), the composer directly below, and five collapsed panels. Desktop shows list, thread and panels (third column from 1536 px). Leads moved to `/replies-leads/leads`, and old links redirect. |

---

## 2. Inbound email: the exact NRR 06 contract

Endpoint (unchanged):
- Direct: `POST https://nexai-revenue-recovery.vercel.app/api/inbound/reply`, signed with `x-nrr-timestamp` (Unix seconds) and `x-nrr-signature: v1=<hex HMAC-SHA256 of "<timestamp>.<raw body>">` using `NRR_INBOUND_SIGNING_SECRET`.
- Through the relay: `POST /api/inbound/relay/reply` with header `x-nrr-relay-key`.

Body (JSON):

| Field | Required | Source in Outlook / Graph | Notes |
|-------|----------|---------------------------|-------|
| `provider` | yes | constant `make-microsoft365` (what Production NRR 06 sends today) | Part of the duplicate key. **Keep exactly this value.** Changing it would stop duplicate detection matching earlier emails. |
| `message_id` | yes | `internetMessageId` (e.g. `<abc@mail.example>`) | The Internet Message-ID. A placeholder (`undefined`, `null`, empty) is refused with 400. |
| `internet_message_id` | optional | `internetMessageId` | The same value. Accepted for clarity. |
| `provider_message_id` | **add** | Graph `id` (immutable ID preferred) | Needed for threaded live replies (NRR 13 `reply_to_message_id`). |
| `provider_conversation_id` | **add** | Graph `conversationId` | |
| `received_at` | yes | `receivedDateTime` (ISO 8601) | |
| `from` | yes | `from.emailAddress.address` | Bare address is fine. |
| `subject` | yes | `subject` | |
| `recipients` | yes | `toRecipients[].emailAddress.address` plus the capture address | The routing token comes from the capture address. |
| `text` | one of text/html | `body.content` when `body.contentType = "text"` | **Never send a missing value. Leave the field out instead.** |
| `html` | one of text/html | `body.content` when `body.contentType = "html"` | The dashboard converts it to text. |
| `body_status` | optional | `"unavailable"` when Make knows it has no body | The message is stored as "text not captured" and isn't analysed. |
| `headers` | optional | `internetMessageHeaders` as `{name: value}` | Used for `In-Reply-To` / `References` and the `NRR-` reference. |
| `route_token`, `campaign_ref` | optional | | Only when Make already has them. |

The headers `X-NRR-Microsoft-Message-Id` and `X-NRR-Microsoft-Conversation-Id` are still read. Body fields win, because request headers are not covered by the signature.

**Do not use `body.preview` / `bodyPreview` as the body.** It is cut to 255 characters.

Responses (HTTP 200 unless noted):

```json
{ "status": "captured",  "id": "<uuid>", "client_matched": true, "needs_analysis": true, "analysis_input": { … }, "provider_ids_recorded": true }
{ "status": "captured",  "id": "<uuid>", "needs_analysis": false, "capture_warning": "body_unavailable", "provider_ids_recorded": true }
{ "status": "duplicate", "id": "<uuid>", "provider_ids_recorded": true }
{ "status": "repaired",  "id": "<uuid>", "needs_analysis": true, "analysis_input": { … } }
{ "status": "ignored",   "reason": "empty" | "automated" | "not_a_tracked_reply" }
```

- 400: `bad_request` (missing or placeholder `message_id`, bad JSON).
- 401: bad signature or relay key.
- 503: `not_configured` (secrets missing) or `refused_by_database` (capture switched off).

NRR 06 must pass `analysis_input` to NRR 04 **only when `needs_analysis` is true**. A message with `capture_warning: "body_unavailable"` must never go to NRR 04. The database also refuses its classification (`message text unavailable`).

---

## 3. Make changes for ChatGPT (by scenario and module)

### NRR 06 Automatic Campaign Reply Capture (9016610) — required

1. **Module 3 (the mapping that produced `undefined`):**
   - Map `text` from `{{body.content}}` only when `{{body.contentType}}` = `text`.
   - Map `html` from `{{body.content}}` when it is `html`.
   - Use `ifempty()` / omit-if-empty so a missing value is left out, never the text `undefined`.
   - If the trigger module returns no body, fetch the message with *Microsoft 365 Email → Get an email* (by ID) and map from its output.
2. Add body fields:
   - `provider_message_id` = Graph `id`;
   - `provider_conversation_id` = `conversationId`;
   - `internet_message_id` = `internetMessageId`.
   - Keep `message_id` = `internetMessageId`.
3. Add `headers` = `internetMessageHeaders` mapped to `{name: value}` (Outlook may need `$select=internetMessageHeaders` on the Get call).
4. Router after the HTTP module: continue to NRR 04 only when `{{needs_analysis}} = true`.
5. **Test** with an internal sender only. Expect `status: captured`, `provider_ids_recorded: true` and real text in Replies & Leads.

### NRR 04 Reply Analyser (8801983)

No change. It must never receive a message whose text is unavailable; NRR 06 step 4 ensures that, and the database also refuses it.

### NRR 10 Atlas (9299508) and NRR 10A–10D

No change for the `execution_not_found` fault: that was dashboard timing.

If "Dashboard data unavailable" still appears after deployment, check the NRR 10A–10D HTTP modules:
- URL: `https://nexai-revenue-recovery.vercel.app/api/atlas/<endpoint>`;
- `Authorization: Bearer {{tool_token}}`, taken from the run input (not a fixed value).

A 401 there means the token wasn't passed through. A 404 means the URL is wrong.

### NRR 13 M365 Customer Reply (9340458)

No change in this build. Before the live test, confirm it:
- (a) replies with *Reply to an email* using `reply_to_message_id`, not *Send an email*;
- (b) returns `provider_message_id`, `internet_message_id` and `status: sent`.

### NRR 11 / 11B / 12

No change. They stay advisory and are not scheduled.

---

## 4. Recovery of the two 31 December test messages

Production rows `a92811fd…` and `8b94d14d…`:
- The migration flags them `capture_warning = 'body_unavailable'`, so the dashboard shows "text not captured" instead of "undefined".
- Their leads stay `awaiting_review`.
- No campaign is linked. Correct: they replied to "Internal NRR launch draft validation - do not send", which no NRR campaign sent.

After NRR 06 is fixed (§3):

1. In Make, re-run NRR 06 for those two Outlook messages only (*Run once* with the two message IDs, or move them back to unread in the capture folder).
2. Each re-send is matched to the stored message, by Message-ID, or else by mailbox, sender, received time and subject (legacy match, only for rows flagged `body_unavailable`). It is then **updated in place**:
   - excerpt, reply text and conversation message get the real text;
   - `capture_warning` becomes `body_repaired`;
   - provider IDs are filled in;
   - the response is `status: repaired`.
3. No new message, lead, conversation or phone alert is created. NRR 04 re-analyses because both leads are still `awaiting_review`. A lead that someone has already decided keeps that decision.
4. Check in Replies & Leads → Conversations that both show their real text and a new classification.

If NRR 06 can't be re-run, dismiss the two messages in the Leads view. They were internal tests.

---

## 5. Activation list: what is still missing

Values are never shown. Names only.

**Live email replies (NRR 13) and handovers.**
- Vercel: `NRR_M365_REPLIES_ENABLED=true`, `NRR_M365_MAILBOX`, `NRR_INTEGRATION_DB_SECRET`, `MAKE_API_ZONE`, `MAKE_API_TOKEN`, `NRR13_SCENARIO_ID=9340458`.
- For handovers also `NRR_HANDOVER_DELIVERY_ENABLED=true`.
- Database: `nrr_private.reply_send_config` → `enabled = true, email_enabled = true`.
- Do this only for the controlled test, then switch it off.
- Make: NRR 06 fix (§3) so conversations get an original Graph ID.

**Campaign sending (Brevo).**
- `NRR_CAMPAIGN_SENDING_ENABLED=true` (temporary, for the internal test campaign).
- `BREVO_API_KEY` (set).

**Personalised campaign emails.**
- `NRR_PERSONALISED_CAMPAIGN_EMAIL_ENABLED=true`, `NRR_PUBLIC_BASE_URL`, `NRR_UNSUBSCRIBE_SECRET`.
- Database: `personal_email_config.enabled`.

**Atlas.**
- `NRR_ATLAS_MAKE_ENABLED=true`, `NRR_ATLAS_ASSIST_MAKE_ENABLED=true`, `NRR_ATLAS_ENDPOINTS_ENABLED=true`, `NRR_ATLAS_TOOLS_DB_SECRET`.
- Database: `atlas_tool_config.enabled` (set on Production).

**Follow-ups.**
- `NRR_FOLLOWUP_DISPATCH_ENABLED=true` and `followup_config.dispatch_enabled`.
- **No scheduler.** Run the dispatch by hand for the test.

**Email capture.**
- `NRR_INBOUND_REPLIES_ENABLED`, `NRR_INBOUND_SIGNING_SECRET`, `NRR_INBOUND_DB_SECRET`, `NRR_RELAY_API_KEY` (set on Production).

Global sending stays off. Nothing in this build switches anything on.

---

## 6. Controlled retest checklist (internal recipients only)

1. **Capture.** From the owner's Gmail, reply to an internal NRR email.
   - Replies & Leads → Conversations shows the real text.
   - The Integration Control Centre "Email reply capture" card shows "Live and verified".
2. **Malformed capture.** Have Make send one internal message with no body.
   - It shows "The text of this email wasn't captured". It is not analysed and there is no lead classification.
3. **Repair.** Re-run NRR 06 for the message from step 2: `status: repaired`, text appears, no duplicate.
4. **Live reply (NRR 13).**
   - Switch on per §5, on the conversation from step 1 only.
   - Draft, save, approve, send.
   - Gmail receives it **in the same thread**.
   - The dashboard shows "Sent" only after NRR 13 returns `provider_message_id`.
   - Edit after approval: approval is withdrawn.
   - A new customer message: approval is withdrawn.
   - Switch off again.
5. **Follow-up.**
   - Internal test client, two internal recipients with verified history.
   - NRR 03 draft, approve, send with `NRR_CAMPAIGN_SENDING_ENABLED` on temporarily.
   - The campaign becomes "Sent".
   - One recipient replies, which stops their follow-up. The other doesn't reply and becomes eligible.
   - Run one dispatch by hand. No scheduler.
6. **Atlas.**
   - Ask for a briefing, leads and commission. Answers come back, or "unavailable" with a reason. Never a made-up figure.
   - The recent runs table shows `completed`, not `execution_not_found`.
7. **Fill My Diary.** Open the "TEST - Annual boiler service" slot.
   - Customers with that last service are scored and explained.
   - Missing postcodes say so. No distances.
8. **Handover (no live send).** A summary that mentions "commissioning" saves. One that mentions "our commission" is refused, with the message.

---

## 7. Remaining risks

- Live provider behaviour (Graph threading, Brevo, Textbee) is **not** verified by this build. Only the steps in §6 can verify it.
- Fill My Diary text matching is heuristic (substring both ways, at least 5 characters). It explains every score, and an operator still chooses.
- The Atlas grace period assumes Make registers an execution within 120 s. A longer delay ends "pending" and is checked later. It is never re-run.
- Saved segments stay stale until someone presses Recalculate. That is deliberate: recalculation changes membership and records the change.
