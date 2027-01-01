# NRR: dashboard ↔ Make.com alignment

> **Updated by `docs/pilot-corrections.md` (pre-pilot build):** NRR 13 late confirmation and `duplicate_request` = uncertain, NRR 07 50-message batches and campaign personalisation fields, NRR 12 flat outputs, individually personalised campaign emails, migration 8 (`20261225120000_nrr_pilot_corrections`).

Updated 22 December 2026, branch `claude/nrr-multichannel-foundations`.

## How to read this document

- **Confirmed** means the Make owner told us this about the scenario (the scenario list, ids, fields and statuses in the 22 December brief). **NRR has not inspected Make**: there is no Make access from the build environment, so nothing here claims Make is configured a particular way.
- **Assumed** marks anything we inferred and need confirmed.
- **Dashboard** describes what the code on this branch does. It is tested locally with fictional data only.
- Make zone: `eu1.make.com`. NRR 01–06 are active in Make; every newer scenario is inactive.

## Rules that apply to every scenario

1. **The dashboard decides.** Eligibility, permission, personalisation, limits, approval, claims, scheduling, final checks, dispatch, delivery reconciliation and cancellation all happen in the NRR database. Make is a transport or an adviser.
2. **Identity is never taken from Make.** `client_id`, `customer_id` or a `verified` flag sent *to* NRR is checked against NRR's records and never trusted on its own.
3. **Mandatory personalisation.** Every customer-facing marketing message is rendered by the dashboard from **verified facts**:
   - the first name;
   - the client's business name;
   - and, when the campaign requires it, one completed service or one quotation, with its source id.

   A customer without those facts is excluded and listed for review. Nobody gets "Hi there".
4. **Money** is integer GBP pence. Unknown is `null`, never `0`. Estimated, quoted, historical and confirmed revenue are separate kinds.
5. **Unknown outcomes** are recorded as `uncertain` and **never retried automatically**, whatever Make's `retry` says. An owner reconciles them.
6. **On-demand runs** use the Make API: `POST https://eu1.make.com/api/v2/scenarios/{id}/run` with `{ "data": {…}, "responsive": false }`, then poll `GET /scenarios/{id}/executions/{executionId}`. Header: `Authorization: Token <MAKE_API_TOKEN>`. Scopes: `scenarios:run` and `scenarios:read`.
7. **Webhooks into NRR** use the existing authentication:
   - NRR 06: the relay signature;
   - SMS: the HMAC (`x-nrr-timestamp`, `x-nrr-signature`) or the relay key;
   - `/api/internal/*`: `Authorization: Bearer <NRR_INTERNAL_API_SECRET>`;
   - Atlas tools: `Authorization: Bearer <intelligence_token>`.
8. **Switches.** Every live path needs its server env switch, plus its database switch, plus no pause in the control centre. All are off.

## Compatibility matrix

| Scenario | ID | Trigger | Dashboard side | Make side (as reported) | Mismatch | State today |
|---|---|---|---|---|---|---|
| NRR 01 Analyser | 8801073 | webhook from NRR | unchanged | active | none | production flow |
| NRR 02 Campaign Creator | 8801383 | webhook from NRR | unchanged; personalisation enforced after | active | prompt guidance only (§NRR 02) | production flow |
| NRR 03 Brevo Campaign Manager | 8801767 | webhook from NRR | send boundary now excludes unpersonalisable recipients | active | none | production flow (sending switch off) |
| NRR 04 Reply Analyser | 8801983 | webhook from NRR | reads `[tag]`, or a `classification` field when present | active | structured field recommended | production flow |
| NRR 05 Audience Sync | 9002466 | webhook from NRR | audience already excludes unpersonalisable recipients | active | none | production flow |
| NRR 06 Reply Capture | 9016610 | posts to NRR | **reads `X-NRR-Microsoft-Message-Id` / `-Conversation-Id` (fixed in this build)** | active | none | production flow |
| NRR 07 SMS Sender | 9285739 | webhook from NRR | sends `personalisation_json`, `body_core`, `kind`, `conversation_id`, `reference_id` | per-recipient + personalisation validation (confirmed) | per-recipient `provider_message_id`; `reference_id` echo | inactive |
| NRR 08 SMS Capture | 9285766 | posts to NRR | unchanged | inactive | phone filtering | inactive |
| NRR 09 Delivery | 9285792 | posts to NRR | unchanged; reply receipts via `/api/internal/reply-delivery` | inactive | route reply ids | inactive |
| NRR 09B Health | 9292507 | Make schedule → NRR | never authorises a send | inactive | none | inactive |
| NRR 09C Pre-send | 9339212 | API run | adapter built | outputs confirmed | none known | inactive |
| NRR 10 Atlas | 9299508 | API run | sends `campaign_id`, `customer_id`, `personalisation_json` | inputs and `conversation_assist` → 10B confirmed | `conversation_assist` must call the context endpoint | inactive |
| NRR 10A–10D | 9299656 / 9300234 / 9300568 / 9300759 | called by NRR 10 | four read-only endpoints | simulation-only (confirmed) | point HTTP modules at the endpoints | inactive |
| NRR 11 | 9302081 | called by NRR 11B | none (dashboard schedules) | 86 offline tests (confirmed) | none: must never send | inactive |
| NRR 11B | 9340728 | API run (optional) | advisory adapter + reconciliation | `request_json` → `result_json` (confirmed) | request/response envelope (§NRR 11B) | inactive |
| NRR 12 Scanner | 9302287 | API run (optional) | advisory parser only | 137 assertions (confirmed) | `report_json` envelope | inactive |
| NRR 13 M365 Reply | 9340458 | API run | adapter sends the existing inputs | live locked off (confirmed) | **must return `provider_message_id`; status words; `sent_count`** | inactive |
| NRR 14 Drafts | 9340655 | API run (optional) | adapter + re-checks; deterministic by default | inputs and outputs confirmed | none blocking | inactive |

"Production flow" means the scenario is active in Make and used today. The control centre shows these as "ready for controlled testing" until a check is recorded, because NRR doesn't verify Make itself.

## Database migrations (none applied to the shared database)

Apply in this order, after a backup. Each has a rehearsed rollback.

1. `20261222120000_nrr_send_boundary`
2. `20261222130000_nrr_scheduled_jobs`
3. `20261222140000_nrr_conversations`
4. `20261222150000_nrr_assist_handover`
5. `20261222160000_nrr_followups_alerts`
6. `20261223120000_nrr_live_integration`
7. **`20261224120000_nrr_personalisation_alignment`** (new). It adds:
   - verified personalisation context;
   - a campaign `personalisation_basis`;
   - exclusions at the email send boundary, the SMS audience and the follow-up audience;
   - follow-up dispatch payloads that carry the raw template plus the verified context;
   - `nrr_followup_dispatch_hold`.

Then run the activation grant `scripts/db/live-integration-grant-service-functions.sql`. It now also opens `nrr_service_personalisation` and `nrr_followup_dispatch_hold`.

---

## NRR 01 — AI Customer & Campaign Analyser (8801073)

- **Purpose:** analyse a client's customer database summary and recommend segments and campaigns.
- **Trigger:** NRR server → webhook `MAKE_NRR01_WEBHOOK_URL`, header `x-make-apikey: <MAKE_WEBHOOK_API_KEY>`.
- **Dashboard endpoint:** none (NRR calls Make).
- **Request (exact, unchanged):**

```json
{ "business_name": "text", "business_description": "text", "services": ["text"], "target_customer": "text", "campaign_goal": "text",
  "customer_segments": [{ "segment": "text", "count": 30, "basis": "text" }], "approved_offer": null, "test_mode": true }
```

- **Response:** the analysis contract in `src/lib/demo/nrr01-response.ts`. Segments and strategy are aggregate only.
- **Required fields:** as above; `test_mode` is the boolean `true`.
- **Simulation:** always `test_mode: true`. **Live:** advisory analysis only; nothing is sent.
- **Errors:** a 4xx shows "invalid request". A 5xx, timeout or unreadable body shows a manual retry; nothing is saved.
- **Duplicate prevention:** an owner action; nothing is sent to customers.
- **Env:** `MAKE_NRR01_WEBHOOK_URL`, `MAKE_WEBHOOK_API_KEY`.
- **Make changes:** none.
- **Status:** implemented, unchanged.
- **Remaining activation:** none.
- **Fictional test payload:** the "ABC Plumbing & Heating" demo profile (Customer Databases → Analyse).

## NRR 02 — AI Campaign Creator (8801383)

- **Purpose:** write campaign drafts for a segment. They are reviewed and edited by a person.
- **Trigger:** webhook `MAKE_NRR02_WEBHOOK_URL` (`x-make-apikey`).
- **Request and response (exact):** see `docs/nrr02-contract.md`:
  - request fields `business_name`, `business_description`, `services`, `target_segment`, `campaign_goal`, `campaign_strategy`, `brand_tone`, `test_mode: true`;
  - the response holds subject lines, body, follow-up and call to action.
- **Personalisation:**
  - The only per-recipient token a Brevo campaign body may contain is `{{ contact.FIRSTNAME|default:"there" }}`; NRR 02 writes the marker `[[NRR_FIRSTNAME]]` and the server converts it.
  - Every other `{{…}}` or `[[…]]` placeholder blocks the draft.
  - At send time, recipients without a usable first name are **excluded**, so Brevo's `default:"there"` is never used.
- **Make changes (recommended, not blocking):** see "MAKE.COM CHANGES" item 9.
- **Status:** implemented, unchanged.
- **Activation:** none.

## NRR 03 — Brevo Campaign Manager (8801767)

- **Purpose:** create the unsent Brevo draft for an approved campaign. Sending happens through the dashboard's guarded send boundary.
- **Trigger:** webhook `MAKE_NRR03_WEBHOOK_URL`.
- **Request and response (exact):** see `docs/nrr03-contract.md` and `docs/live-campaign-delivery.md`.
- **What changed in this build (dashboard only):**
  - The final recipient set excludes every segment member who can't be personalised from verified facts (`missing_personalisation`).
  - For a campaign with `personalisation_basis` `completed_service` or `quote`, members without that verified history are excluded too.
  - The approval snapshot uses the same rule, so the send boundary can't grow or shrink silently.
- **Env:** `MAKE_NRR03_WEBHOOK_URL`, `BREVO_API_KEY`, `NRR_CAMPAIGN_SENDING_ENABLED` (off).
- **Make changes:** none.
- **Activation:** migration 7.

## NRR 04 — AI Reply Analyser (8801983)

- **Purpose:** classify captured replies.
- **Trigger:** NRR 06 relay, or the webhook `MAKE_NRR04_WEBHOOK_URL`. The result is posted to `POST /api/inbound/classification` (existing relay authentication).
- **Response (confirmed, unchanged):**

```json
{ "category": "interested|question|not_interested|unsubscribe|complaint|other",
  "summary": "[quotation_requested] Wants a price for a new boiler", "recommended_action": "…", "requires_human": true, "stop_followups": true, "warnings": [] }
```

- **Detailed class:**
  - **Today:** the bracketed tag at the start of `summary` (one of the 14 names, or an alias). An unknown tag becomes `manual_review_required`.
  - **Recommended:** add a `"classification": "<one of the 14>"` field; it wins over the tag.
- **Safety:** opt-outs, emergencies, suppression and permissions never rely on AI alone. Deterministic database rules win, and a person's correction is never overridden.
- **Make change (recommended):** item 8 in "MAKE.COM CHANGES".
- **Status:** implemented.

## NRR 05 — Brevo Audience Sync (9002466)

- **Purpose:** put a campaign's reviewed audience into a Brevo list.
- **Trigger:** webhook `MAKE_NRR05_WEBHOOK_URL`.
- **Request and response (exact):** see `docs/nrr05-audience-sync-contract.md`:
  - request `contract: "nrr05.audience_sync.v1"`, `sync_id`, `list_action`, `contacts[{email, attributes{FIRSTNAME, LASTNAME}}]`, `send_emails: false`, …;
  - response `{ ok, sync_id, brevo_list_id, list_name, contacts_received }`.
- **This build:** the audience export already excludes customers without verified personalisation, so `FIRSTNAME` is never blank in a list that is sent.
- **Make changes:** none.
- **Status:** implemented.

## NRR 06 — Automatic Campaign Reply Capture (9016610)

- **Purpose:** capture customer replies from Microsoft 365 into Replies & Leads.
- **Trigger:** Make → `POST /api/inbound/reply`. Signed (`x-nrr-timestamp`, `x-nrr-signature` with `NRR_INBOUND_SIGNING_SECRET`); the database secret is `NRR_INBOUND_DB_SECRET`.
- **Microsoft ids (confirmed: sent as headers):**
  - `X-NRR-Microsoft-Message-Id`;
  - `X-NRR-Microsoft-Conversation-Id`.
- **Dashboard (fixed in this build):**
  - Reads them from the HTTP request headers, from body fields `provider_message_id` / `provider_conversation_id` (which win when both are present), or from the forwarded email headers map.
  - Ids must look like Graph ids (`[A-Za-z0-9+/=_-]{8,300}`).
  - Stored with `nrr_inbound_set_provider_ids`, which fills blanks only, so a later one-to-one reply threads to that exact message. The `message_id` body field remains the internet message id.
- **Note:** request headers are not covered by the body signature. That is why body fields take precedence and ids only fill blanks.
- **Duplicate prevention:** `message_key` = sha256 of the provider and message id; duplicates answer `duplicate`.
- **Env:** `NRR_INBOUND_REPLIES_ENABLED` (as in Production), `NRR_INBOUND_SIGNING_SECRET`, `NRR_INBOUND_DB_SECRET`, `NRR_RELAY_API_KEY`.
- **Make changes:** none.
- **Status:** implemented and tested (`tests/personalisation-alignment.test.ts` → "NRR 06 Microsoft ids").
- **Fictional test payload:** header `X-NRR-Microsoft-Message-Id: AAMkAGI2ZmQ3-fictional-0001`, with the existing signed body.

## NRR 07 — SMS Campaign Sender (9285739)

- **Purpose:** send approved texts through Textbee. Used for campaigns, one-to-one replies and follow-up steps.
- **Trigger:** NRR → webhook `NRR_MAKE_SMS_SEND_WEBHOOK_URL`.
- **Request (exact, as the dashboard now sends it):**

```json
{
  "request_id": "uuid", "batch_id": "uuid", "client_id": "uuid", "campaign_id": "uuid",
  "provider": "textbee", "approved": true, "send_enabled": true, "simulation": false,
  "device_id": "textbee-device-id", "recipient_count": 1,
  "kind": "direct_reply", "conversation_id": "uuid|null", "reference_id": "uuid",
  "messages": [{
    "customer_id": "uuid", "phone_number": "+447700900123",
    "message": "Hi Sarah, we sent you a quote for your new boiler installation in September. Still keen? - Example Heating Reply STOP to opt out.",
    "personalisation_json": "{\"client_id\":\"uuid\",\"customer_id\":\"uuid\",\"verified\":true,\"source_id\":\"quotation:uuid\",\"business_name\":\"Example Heating\",\"first_name\":\"Sarah\",\"type\":\"quote\",\"description\":\"a new boiler installation\",\"date\":\"2026-09-12\"}",
    "body_core": "Still keen?",
    "kind": "direct_reply", "conversation_id": "uuid|null", "reference_id": "uuid"
  }]
}
```

- **Field notes:**
  - `kind`: `campaign`, `direct_reply` or `followup`. Campaign batches carry up to 100 messages; replies and follow-ups carry exactly one.
  - For campaigns, `personalisation_json` and `body_core` are not yet sent per message, because the message is already rendered and checked by the dashboard. Make must not re-personalise `message`.
- **Response (required):**

```json
{ "request_id": "same", "batch_id": "same", "reference_id": "same", "status": "accepted|partially_accepted|rejected|disabled|failed|simulated",
  "simulation": false, "accepted_count": 1, "rejected_count": 0,
  "messages": [{ "customer_id": "same", "phone_number": "same", "status": "accepted|rejected|failed|unknown", "provider_message_id": "textbee-id", "error": null }] }
```

- **Simulation:** `simulation: true` or `send_enabled: false` means Make sends nothing and answers `status: "simulated"`. A simulated answer to a live request is recorded as **failed (nothing sent)**.
- **Live:** one text per recipient.
- **How NRR reads the answer:**
  - An accepted recipient without `provider_message_id` is **uncertain**.
  - Timeouts, 5xx and unreadable bodies are **uncertain**, never resent.
  - Results are matched by `customer_id` + `phone_number`, never by position.
- **Duplicate prevention:** one live dispatch per draft or attempt (database unique index), a reservation per recipient, and a lease for workers.
- **Protections kept:**
  - Textbee plan limits (unknown = blocked);
  - a fresh NRR 09C check (≤10 minutes);
  - quiet hours, shared-number holds, suppression and opt-outs;
  - the cap on live texts.
- **Env:**
  - `NRR_MAKE_SMS_SEND_WEBHOOK_URL`, `NRR_SMS_DEVICE_ID`, `NRR_INTEGRATION_DB_SECRET`;
  - `NRR_SMS_ENABLED`, `NRR_SMS_MAKE_ENABLED`, `NRR_SMS_SEND_ENABLED` (all three for any live text);
  - `NRR_SMS_REPLIES_ENABLED` for replies, `NRR_FOLLOWUP_DISPATCH_ENABLED` for follow-ups.
- **Make changes:** items 3–4.
- **Assumed:** that the per-recipient personalisation validation already in NRR 07 accepts the dashboard's `personalisation_json` (JSON text) and `body_core` as above. **Please confirm the exact key names.**
- **Status:** implemented (unit + local integration tests).
- **Activation:** plan limits, device id, switches, Make changes, controlled test to an internal number.

## NRR 08 — Automatic SMS Reply Capture (9285766)

- **Endpoint:** `POST /api/sms/inbound`.
- **Contract:** unchanged; see `docs/make-integration-contracts.md` §2.
- **Status:** implemented and off (`NRR_SMS_INBOUND_ENABLED`).
- **Make change:** item 6, phone-side filtering so personal messages and one-time codes never leave the device.
- **Activation:** after that filter is verified.

## NRR 09 — SMS Delivery & Device Monitoring (9285792)

- **Campaign receipts:** `POST /api/sms/delivery` (contract unchanged; §3 of `make-integration-contracts.md`).
- **One-to-one reply and follow-up receipts:** `POST /api/internal/reply-delivery` with `Authorization: Bearer <NRR_INTERNAL_API_SECRET>` and body:

```json
{ "provider": "textbee", "provider_message_id": "textbee-id", "status": "sent|delivered|failed" }
```

  The status only moves forward. Unknown ids answer `{ status: "unknown" }`.
- **Make change:** item 5.
- **Status:** implemented.

## NRR 09B — SMS Device Health Monitoring (9292507)

- **Purpose:** a heartbeat every 12 hours, posted to `/api/sms/device-health`. It is shown on SMS Health and **never authorises a send**.
- **Make changes:** none.
- **Status:** implemented.

## NRR 09C — Pre-send Device Check (9339212)

- **Trigger:** API run from the dashboard ("Recheck phone" in the composer and the control centre, and before live SMS).
- **Request:** `{ "request_id": "uuid", "device_id": "textbee-device-id", "check_kind": "pre_send" }`.
- **Response outputs (confirmed):** `health_json`, `check_kind`, `health_status`, `device_id`, `checked_at`, `last_seen`, `online`, `sending_available`, `simulation_mode`. Top-level fields win; `health_json` fills gaps.
- **Rule** (database). All must hold, and anything else blocks live SMS:
  - the check is ≤10 minutes old;
  - same device, and `pre_send`;
  - `online` and `sending_available` are true;
  - `health_status` is `healthy`, `ok` or `online`;
  - not a simulation;
  - `last_seen` is within 10 minutes of the check.

  The phone's own heartbeat is every 30 minutes, so the dashboard explains the gap and offers "Recheck phone".
- **Env:** `MAKE_API_ZONE`, `MAKE_API_TOKEN`, `NRR_PRESEND_CHECK_ENABLED`, `NRR09C_SCENARIO_ID` (default 9339212), `NRR_SMS_DEVICE_ID`, `NRR_INTEGRATION_DB_SECRET`.
- **Make changes:** none known.
- **Status:** implemented.
- **Fictional test:** `{ "request_id": "8b0d7a52-4c1e-4f7a-9d6e-2f3b1a0c9e11", "device_id": "demo-phone-01", "check_kind": "pre_send" }`.

## NRR 10 — Atlas AI Campaign Manager (9299508)

- **Trigger:** API run.
- **Inputs (confirmed; the dashboard sends exactly these):** `request_id`, `conversation_id`, `operator_id`, `client_id`, `campaign_id`, `customer_id`, `request_type`, `message`, `simulation_mode` (always `true`: advisory), `intelligence_token`, `personalisation_json` (JSON text).
  - `"{}"` for general requests.
  - For `conversation_assist`, the customer's **verified** facts from the database.
- **Output (confirmed):** `atlas_response`, a JSON string.
  - For chat and briefings: the contract in `docs/make-integration-contracts.md` §5.
  - For `conversation_assist`: `{ summary, buying_intent, urgency, classification, missing_facts, next_question, suggested_reply, objections, handover_ready, next_step, knowledge_ids, uncertainty }`.
- **conversation_assist (confirmed routed to NRR 10B):** NRR 10B must fetch the context from `POST /api/atlas/conversation-context`:
  - header `Authorization: Bearer {{intelligence_token}}`, body `{ "request_id": "{{request_id}}" }`;
  - valid for 10 minutes, one conversation only;
  - the context includes `personalisation` (verified facts) and published knowledge only.
- **Dashboard checks:**
  - prices must be published range ends;
  - no bookings, discounts, payments, promises, diagnoses or leftover placeholders;
  - safety, complaint and opt-out classes are never downgraded;
  - cited knowledge must be this client's.

  Any problem means the local rules answer, labelled.
- **Env:** `NRR_ATLAS_MAKE_ENABLED`, `NRR_ATLAS_ASSIST_MAKE_ENABLED`, `NRR_ATLAS_SCENARIO_ID` (default 9299508), `MAKE_API_*`.
- **Make change:** item 7.
- **Status:** implemented.

## NRR 10A / 10B / 10C / 10D — specialists (9299656 / 9300234 / 9300568 / 9300759)

- **Endpoints (read-only).** Each is called with `Authorization: Bearer {{intelligence_token}}` and body `{ "request_id": "{{request_id}}" }`; a token is valid for one unfinished run, ≤15 minutes.

| Specialist | Endpoint | Returns |
|---|---|---|
| 10A Customer & Opportunity | `POST /api/atlas/customer-intelligence` | customers, eligibility, dormancy, services due, opportunities (aggregates) |
| 10B Campaign & Lead | `POST /api/atlas/campaign-intelligence` (+ `/api/atlas/conversation-context` for `conversation_assist`) | campaign counts, reply triage, lead stages |
| 10C Revenue & Performance | `POST /api/atlas/revenue-performance` | quotations, confirmed recovered revenue, commission, each labelled with its money kind, in integer pence |
| 10D Operational | `POST /api/atlas/operational-intelligence` | SMS phone health, inbox workload, worker runs |

- **Response (HTTP 200):** `{ "ok": true, "request_id": "same", …that specialist's slice of the facts… }`. Unknown = `null`; aggregates only; these are the facts gathered for the operator who asked.
- **Refusals:** 401 `{ ok: false, status: "unauthenticated" }` (bad or expired token), 404 when `NRR_ATLAS_ENDPOINTS_ENABLED` is off, 429 rate-limited, 503 not configured.
- **Simulation (confirmed):** the specialists currently use fictional data. **They must be switched to these endpoints before live use.**
- **Env:** `NRR_ATLAS_ENDPOINTS_ENABLED`, `NRR_ATLAS_TOOLS_DB_SECRET`.
- **Make change:** item 7.

## NRR 11 — Automated Follow-up Manager (9302081)

- **Role:** eligibility reference called by NRR 11B (86 offline tests, confirmed). **Must never send and must not be scheduled.** The dashboard is the only scheduler (`/api/internal/followups/dispatch`, one worker at a time).
- **Make changes:** none, other than confirming it has no send modules.

## NRR 11B — Personalised Follow-up Review (9340728)

- **Role:** optional, advisory drafts for customers the dashboard already considers due. **Never dispatches**, never scheduled.
- **Request (dashboard → input `request_json`, JSON text):**

```json
{ "request_id": "uuid", "client_id": "uuid", "sequence_id": "uuid", "step_no": 2, "channel": "email|sms", "kind": "follow_up",
  "body": "core step text without greeting or signature",
  "customers": [{ "customer_id": "uuid", "personalisation_json": "{…verified facts…}" }] }
```

- **Response (output `result_json`):**

```json
{ "request_id": "same", "results": [{ "customer_id": "uuid", "status": "draft_for_review|needs_review|stopped_reply_received|suppressed|not_due|duplicate",
  "draft": "text or empty", "reason": "text or null", "source_id": "same as personalisation_json.source_id" }] }
```

- **Reconciliation** (`src/lib/live/nrr11b.ts`). The dashboard state always wins:
  - customers not in the sequence audience are rejected;
  - if the dashboard says a customer is not eligible, NRR 11B's draft is discarded and the dashboard reason is shown (cancelled or held);
  - `stopped_reply_received` or `suppressed` that the dashboard can't confirm is **held** for a person to check;
  - `draft_for_review` is re-checked (source id, prices, dates, bookings, name, quote vs completed) and becomes "awaiting review" or "rejected".
- **Assumed:** the `request_json` and `result_json` envelopes above (the brief confirms the names, not the inner structure). **Please confirm or send the current structure.**
- **Env:** `NRR11B_REVIEW_ENABLED`, `NRR11B_SCENARIO_ID` (default 9340728).
- **Status:** adapter and reconciliation implemented and tested. It is not wired to any button yet: the deterministic renderer covers drafts without Make credits.

## NRR 12 — Revenue Opportunity Scanner (9302287)

- **Role:** optional, advisory comparison. The dashboard's own scanner (Customer Intelligence → Opportunity centre) is authoritative and already covers:
  - opportunities, history, recommended campaign, reason, priority;
  - eligibility and exclusions, financial evidence, manual review, audience size;
  - "create campaign draft from opportunity" (never sends).
- **Output expected (`report_json`):**

```json
{ "request_id": "same", "simulation": true, "generated_at": "ISO",
  "categories": [{ "category": "lost_quotations|service_reminders|dormant_customers|cross_selling|appointment_capacity|predictive_reactivation|stalled_leads|incomplete_bookings|data_quality|campaign_recommendations",
                   "customers": 12, "recommended_campaign": "text", "priority": "high|medium|low", "reason": "text", "estimated_value_pence": 1840000, "needs_review": 2 }] }
```

- **Rules:** one line per category; integer pence or `null`. Parsed by `src/lib/live/nrr12.ts`; **never written to opportunity, campaign or revenue records**; labelled "simulation" when `simulation` isn't `false`.
- **Assumed:** the envelope above. **Please confirm.**
- **Status:** parser implemented and tested; not displayed (nothing to compare against until it runs on real data).

## NRR 13 — Microsoft 365 Customer Reply (9340458)

- **Purpose:** an approved one-to-one email reply in the customer's original thread, from the Nexai mailbox. Also used for client handovers.
- **Trigger:** API run from the dashboard after the database's final checks (`nrr_reply_dispatch_begin`).
- **Request (exact; existing inputs are confirmed, others added):**

```json
{
  "request_id": "uuid", "client_id": "uuid", "customer_id": "uuid", "conversation_id": "uuid",
  "draft_id": "uuid", "draft_version": 4,
  "message_id": "AAMkAGI2-original-graph-id",
  "internet_message_id": "<original@customer.test>",
  "provider_conversation_id": "AAQkAGI2-conversation-id",
  "recipient_email": "sarah@customer.test",
  "reply_to": null,
  "body_text": "Hi Sarah,\n\nYes, Tuesday works.\n\nKind regards,\nExample Heating",
  "approved": true,
  "simulation_mode": false,
  "personalisation_json": "{\"client_id\":\"uuid\",\"customer_id\":\"uuid\",\"verified\":true,\"source_id\":\"contact:uuid\",\"business_name\":\"Example Heating\",\"first_name\":\"Sarah\",\"type\":null,\"description\":null,\"date\":null}",
  "body_core": "Yes, Tuesday works.",
  "kind": "customer_reply", "mailbox": "replies@nexai.example", "client_name": "Example Heating", "subject": "Re: your quote",
  "body_html": "<p>Hi Sarah,</p>\n<p>Yes, Tuesday works.</p>\n<p>Kind regards,<br>Example Heating</p>",
  "to": "sarah@customer.test", "reply_to_message_id": "AAMkAGI2-original-graph-id"
}
```

- **Request field notes:**
  - `body_text` is the exact text a person approved. It may differ from any generated draft, and Make must not compare it to one.
  - `body_core` is the same text without its greeting line and sign-off.
  - `reply_to` is the **client's** tagged reply address from `nrr_service_reply_routing` (January 2027); `client_reply_address` and `expected_recipients` are also sent so Make can verify recipients for every client without a per-client mapping. See `docs/final-commissioning-2027-01.md` §6.
  - Handovers use `kind: "client_handover"`, `message_id: null`, and the client's verified address.
- **Response (outputs, flat or inside `nrr13_response`):**

```json
{ "request_id": "same", "status": "sent", "simulation": false, "sent_count": 1, "retry": false, "error": null,
  "provider_message_id": "AAMkAGI2-sent-graph-id", "internet_message_id": "<sent@nexai.example>" }
```

  `provider_message_id` and `internet_message_id` are **required before live use** (Make change 1).
- **How the dashboard reads it:**

| Make answer | Recorded |
|---|---|
| `status` `sent`/`accepted`, `simulation` false, `sent_count` 1 (or absent), `provider_message_id` present | **accepted** |
| Same without `provider_message_id` | **uncertain** (check Sent Items, reconcile) |
| `simulation: true` (or `status: "simulated"`) with `sent_count` 0/absent | **failed: nothing sent** |
| `original_not_found`, `not_approved`, `live_disabled`, `live_locked`, `validation_failed`, `sender_mismatch`, `conversation_mismatch`, `recipient_mismatch`, `blocked`, `duplicate_request`, `missing_fields` (and `sent_count` 0/absent) | **failed: nothing sent** |
| `failed`/`rejected`/`error` **with `sent_count: 0`** | **failed** |
| `failed`/`rejected`/`error` without `sent_count` | **uncertain** |
| `sent_count` not 1 on a send, wrong `request_id`, unknown status, scenario error, still running, timeout | **uncertain** |

  `retry: true` is noted, but NRR never retries automatically.
- **Never a new email:** if the original can't be found, Make must answer `original_not_found` with `sent_count: 0` and send nothing.
- **Human-edited drafts:**
  - Every edit creates a new draft version and withdraws approval.
  - Approval is of that exact version (`draft_version`).
  - Before dispatch the dashboard re-checks the approved text: no leftover placeholder, double greeting or signature, and identity matching the verified facts.
  - Make must treat `approved: true` plus `draft_version` as the approval, and must not require `body_text` to match a generated draft.
- **Duplicate prevention:**
  - one live dispatch per draft (unique index);
  - `request_id` is unique per attempt;
  - an uncertain outcome is never resent;
  - two clicks or two tabs give one send (tested).
- **Env:**
  - `MAKE_API_ZONE`, `MAKE_API_TOKEN`, `NRR_INTEGRATION_DB_SECRET`;
  - `NRR_M365_REPLIES_ENABLED`, `NRR13_SCENARIO_ID` (default 9340458), `NRR_M365_MAILBOX`, `NRR_M365_REPLY_TO` (optional);
  - `NRR_HANDOVER_DELIVERY_ENABLED` for handovers.
- **Make changes:** items 1–2.
- **Status:** implemented; unit and local integration tests pass.
- **Activation:** Make changes, then migrations 6–7, the secret and grant, env, database switch, and one controlled reply to an internal test customer.

## NRR 14 — Personalised Message Drafts (9340655)

- **Purpose:** review-only personalised drafts.
- **Default:** the dashboard renders drafts **deterministically** (no Make credits). NRR 14 is used only when `NRR14_DRAFTS_ENABLED=true`, and **only for customers whose facts the database has verified**: unverified customers never cost a run.
- **Request (confirmed inputs):**

```json
{ "client_id": "uuid", "customer_id": "uuid", "channel": "email|sms", "kind": "campaign|follow_up|reply", "body": "core message",
  "personalisation_json": "{\"client_id\":\"uuid\",\"customer_id\":\"uuid\",\"verified\":true,\"source_id\":\"quotation:uuid\",\"business_name\":\"Example Heating\",\"description\":\"a boiler installation\",\"first_name\":\"Sarah\",\"type\":\"quote\",\"date\":\"2026-03-12\"}" }
```

  `verified` is the dashboard's decision, from the database, never Make's. `type` is `quote` or `completed_service` (or `null` for first-name-only); `date` is optional.
- **Response (confirmed):** `result_json`, either `{ status: "draft_for_review", requires_human_review: true, draft, source_id }` or `{ status: "needs_review", reason, draft: "", requires_human_review: true }`.
- **Dashboard re-checks:**
  - `source_id` must equal the verified source;
  - no leftover placeholders, double greetings or signatures, or repeated history;
  - a quotation is never described as completed work;
  - no prices, discounts, booking claims, dates or months that aren't in the verified facts;
  - the greeting uses the verified first name.

  A failure means `needs_review`, and the checked deterministic draft is offered instead (labelled). Drafts only fill the composer; saving, approval and sending are the normal flow.
- **Env:** `NRR14_DRAFTS_ENABLED`, `NRR14_SCENARIO_ID` (default 9340655), `MAKE_API_*`.
- **Make change:** item 10 (prevent duplicates inside NRR 14).
- **Status:** implemented and tested.

---

## Personalisation (dashboard implementation summary)

- **Verified facts:** `nrr_private.personalisation_context(contact, basis)`, from NRR's own tables only.

| Fact | Source, most reliable first | Source id |
|---|---|---|
| First name | the customer record, normalised: `SARAH` becomes `Sarah`; titles and placeholders such as "Mr" or "Customer" are refused | — |
| Business name | the client record | — |
| Completed service | a completed job, then the record's last completed service and date, then imported purchase history | `job:`, `contact:…:last_completed_service`, `contact:…:previous_service` |
| Quotation | an outstanding, expired or lost quotation (never an accepted one) | `quotation:` |

  Descriptions containing a price, date or link are unusable.
- **Basis:**
  - each email and SMS campaign has `personalisation_basis` (`first_name`, `completed_service` or `quote`);
  - follow-ups inherit it from the campaign they follow;
  - changing it withdraws approval and is audited.
- **Renderer:** `src/lib/personalisation/render.ts`, one for every channel.
- **Tokens:** `{{first_name}}`, `{{business_name}}`, `{{history_sentence}}`, `{{history_description}}`, `{{history_when}}`, `{{previous_service}}`, `{{next_service_due}}`, `{{quote_reference}}`, plus Brevo's own `{{ contact.FIRSTNAME… }}` in campaign emails.
- **`history_sentence` wording:**
  - a quotation: "we sent you a quote for your new boiler installation in September";
  - a completed service: "we completed your boiler service last March".
  - Dates are relative ("in March", "last March", "in March 2024") and never invented.
- **Where it applies:**
  - email campaigns: the send boundary and Brevo audience export;
  - SMS campaigns: the database audience (`missing_personalisation`) and per-recipient rendering in the batch builder;
  - follow-ups: the audience ("Needs personalisation review: …") and rendering at the final dispatch check, with a hold if rendering fails;
  - replies: the Personalise button and a re-check before NRR 13/07;
  - Atlas: verified facts in the context, and placeholder guards.
- **Replies stay natural:** no marketing history is added to replies, and never to safety, complaint, opt-out or administrative ones.
- **Preview:** Campaign Studio → "Preview personalised messages and exclusions", for email campaigns, SMS campaigns and follow-ups. It shows up to six rendered recipients, the counts, and every excluded customer with the reason.
- **Import:** contact imports now map, validate and keep **Last completed service** and **Last service date** (the database already stored them). Quotation history comes in through the Lost Quotations import (reference, description, amount in pence, issue date, status).
- **Brevo campaign bodies** can personalise only the first name per recipient. History-based marketing emails go out as follow-up steps (one rendered email each), or need item 11.

---

## MAKE.COM CHANGES FOR CHATGPT TO IMPLEMENT

> Copy everything from here to the end of the section into ChatGPT.
>
> **Context for ChatGPT.** You manage the Nexai Make.com account (zone eu1.make.com). The Nexai Revenue Recovery (NRR) dashboard is the source of truth: it decides eligibility, personalisation, approval, limits and dispatch. Make scenarios are transports and advisers.
>
> - Do NOT activate any scenario, turn on live sending or schedules, or send to real customers.
> - Test every change with the scenario in simulation and the fictional payloads given.
> - Keep every existing safeguard.
> - Where this list says "confirm", reply with what the scenario actually does instead of changing it.
> - The dashboard base URL for Preview testing is the Vercel Preview of branch `claude/nrr-multichannel-foundations`; for Production later, https://nexai-revenue-recovery.vercel.app.

### 1. NRR 13 — Microsoft 365 Customer Reply (9340458): return the sent message ids

In the final "set outputs" step, keep the existing outputs (`request_id`, `status`, `simulation`, `sent_count`, `retry`, `error`) and ADD:
- `provider_message_id` (text): the Microsoft Graph id of the message that was sent.
  - With **Create reply** + **Send**: use the id of the draft created by Create reply, read back after sending, or the id from Sent Items found by `internetMessageId`.
  - If the Graph module used doesn't return it, add a **List messages** on `SentItems` with `$filter=conversationId eq '{{provider_conversation_id}}'`, `$orderby=sentDateTime desc`, `$top=1`, and map its `id`.
- `internet_message_id` (text): that message's `internetMessageId`.

Rules:
- On a successful live send: `status = "sent"`, `simulation = false`, `sent_count = 1`, both ids filled.
- While live sending is locked or `simulation_mode` is true: `status = "simulated"`, `simulation = true`, `sent_count = 0`, ids empty.
- Always echo `request_id` exactly.

### 2. NRR 13: exact status words, sent_count on every path, and no fallback

Use exactly these `status` values. On every refusal path, set `sent_count = 0` explicitly.

| Situation | status | sent_count |
|---|---|---|
| Sent | `sent` | 1 |
| Simulation / live lock on | `simulated` (with `simulation: true`) | 0 |
| Original message not found by `message_id` | `original_not_found` | 0 |
| `approved` not true | `not_approved` | 0 |
| Live sending switched off in the scenario | `live_disabled` | 0 |
| Required field missing or invalid | `validation_failed` (name the field in `error`) | 0 |
| Original's sender ≠ `recipient_email` | `sender_mismatch` | 0 |
| Original's conversationId ≠ `provider_conversation_id` (when given) | `conversation_mismatch` | 0 |
| Same `request_id` seen before | `duplicate_request` | 0 |
| Graph refused the send (definitely not sent) | `failed` | 0 |
| Anything after the Send module that errors | `error` (do NOT set `sent_count`, or set it to what actually happened) | as known |

Further rules:
- **Never** fall back to "Send an email" or a new message when the original can't be found.
- Treat `approved: true` and `draft_version` as the approval. Do **not** compare `body_text` with any earlier generated draft: people edit drafts, and the dashboard re-checks the approved text before calling NRR 13.
- Send `body_text` as the text body, or `body_html` as the HTML body if the module needs HTML. Do not re-personalise it.
- Reply-To: if `reply_to` is not empty, set it as the reply's Reply-To; otherwise leave the mailbox default.
- Duplicate guard: keep a Data Store keyed by `request_id`. If the key exists, return `duplicate_request` and stop before Create reply.
- For `kind: "client_handover"`: `message_id` is empty. Use **Send an email** to `recipient_email` only, with the same outputs.

Fictional test (simulation):

```json
{ "request_id": "8b0d7a52-4c1e-4f7a-9d6e-2f3b1a0c9e11", "client_id": "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f", "customer_id": "33333333-3333-4333-8333-333333333333",
  "conversation_id": "44444444-4444-4444-8444-444444444444", "draft_id": "55555555-5555-4555-8555-555555555555", "draft_version": 2,
  "message_id": "AAMkAGI2-fictional-original", "internet_message_id": "<fictional-original@customer.test>", "provider_conversation_id": "AAQkAGI2-fictional-conv",
  "recipient_email": "sarah.fictional@customer.test", "reply_to": null, "body_text": "Hi Sarah,\n\nYes, Tuesday works.\n\nKind regards,\nExample Heating",
  "approved": true, "simulation_mode": true, "personalisation_json": "{\"verified\":true,\"first_name\":\"Sarah\"}", "body_core": "Yes, Tuesday works." }
```

Expected outputs: `{ "request_id": "8b0d7a52-4c1e-4f7a-9d6e-2f3b1a0c9e11", "status": "simulated", "simulation": true, "sent_count": 0, "retry": false, "error": null }`.

### 3. NRR 07 — SMS Campaign Sender (9285739): references and per-message ids

1. Accept these top-level fields and echo them in the response: `kind` (`campaign|direct_reply|followup`), `conversation_id` (may be null), `reference_id`.
2. For every message, accept `personalisation_json` (JSON **text**: parse it with "Parse JSON"), `body_core`, `kind`, `conversation_id` and `reference_id`.
3. Send `message` **exactly as given**. The dashboard already personalised and checked it. Do not insert names or history yourself.
4. If the existing personalisation validation runs, it may only **refuse** a message (`status: "rejected"`, `error: "personalisation_check_failed: <reason>"`). It must never rewrite one.
5. Response: one entry per message, echoing `customer_id` and `phone_number` exactly, with `status` (`accepted|rejected|failed|unknown`) and **`provider_message_id`** for every accepted message (Textbee's id for that SMS).
6. On a Textbee timeout, return `status: "unknown"` for that message. **Do not retry** in Make.
7. `simulation: true` or `send_enabled: false` means no Textbee call: `status: "simulated"`, `simulation: true`.

**Confirm:** the exact key names your per-message personalisation validation expects. The dashboard sends `personalisation_json` and `body_core`.

### 4. NRR 07: shared limits, quiet hours

**Confirm:** NRR 07 has no daily limit or quiet-hours logic of its own that could send outside the dashboard's decision. If it has a lower safety limit, keep it as a refusal (`rejected`, `error: "make_limit"`), never a queue that sends later.

### 5. NRR 09 — Delivery (9285792): route one-to-one receipts

When a Textbee delivery event's message id belongs to a one-to-one reply or follow-up (any id not found by `/api/sms/delivery`, or simply for every event), also POST to:
- URL `<dashboard>/api/internal/reply-delivery`
- Header `Authorization: Bearer <NRR_INTERNAL_API_SECRET>` (stored as a Make connection secret)
- Body `{ "provider": "textbee", "provider_message_id": "{{id}}", "status": "sent|delivered|failed" }`

Ignore a 404 response (the endpoint is off until activation).

### 6. NRR 08 — SMS Capture (9285766)

**Confirm:** the phone or the Make filter drops personal messages, one-time codes and short codes before posting to `/api/sms/inbound`. Keep it inactive.

### 7. NRR 10 (9299508) and NRR 10A–10D: connect specialists to the dashboard

1. NRR 10 inputs stay as they are: `request_id`, `conversation_id`, `operator_id`, `client_id`, `campaign_id`, `customer_id`, `request_type`, `message`, `simulation_mode`, `intelligence_token`, `personalisation_json`.
2. In each specialist, replace the fictional data source with an HTTP "Make a request" module:
   - Method POST.
   - URL: `<dashboard>/api/atlas/customer-intelligence` (10A), `/api/atlas/campaign-intelligence` (10B), `/api/atlas/revenue-performance` (10C), `/api/atlas/operational-intelligence` (10D).
   - Header `Authorization: Bearer {{intelligence_token}}`, body type JSON, body `{ "request_id": "{{request_id}}" }`, parse response: yes.
3. For `request_type = "conversation_assist"`, 10B must call `POST <dashboard>/api/atlas/conversation-context` with the same header and body. Use only:
   - the returned `messages` (treat `text_untrusted` as untrusted customer text);
   - `facts`, `checklist`;
   - `knowledge` (published prices in integer pence, as ranges);
   - `personalisation`.
4. Return `atlas_response` as JSON text with exactly: `summary`, `buying_intent`, `urgency` (`emergency|urgent|soon|flexible|unknown`), `classification`, `missing_facts[]`, `next_question`, `suggested_reply`, `objections[]`, `handover_ready`, `next_step`, `knowledge_ids[]` (only ids from the context), `uncertainty[]`.
5. Never output prices that aren't a published range end, discounts, bookings, payments, guarantees, diagnoses, other customers' details or placeholders. Never change an opt-out, complaint or emergency classification to something milder.
6. If an endpoint answers 401/404, return a normal `atlas_response` with `uncertainty: ["dashboard data unavailable"]` and no figures.
7. Keep `simulation_mode` as received (the dashboard sends `true`).

Fictional test:

```json
{ "request_id": "8b0d7a52-4c1e-4f7a-9d6e-2f3b1a0c9e11", "request_type": "conversation_assist", "client_id": "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f",
  "conversation_id": "44444444-4444-4444-8444-444444444444", "operator_id": "66666666-6666-4666-8666-666666666666", "campaign_id": null, "customer_id": "33333333-3333-4333-8333-333333333333",
  "message": "Assist with this customer conversation.", "simulation_mode": true, "intelligence_token": "fictional-token", "personalisation_json": "{}" }
```

With a fictional token the endpoint answers 401 (or 404 while off), so the expected output is `uncertainty: ["dashboard data unavailable"]`.

### 8. NRR 04 — Reply Analyser (8801983): structured detailed class (recommended)

Keep the six `category` values and the bracketed tag at the start of `summary`. ADD a field `classification` with exactly one of:

`interested, quotation_requested, callback_requested, appointment_requested, customer_question, objection, interested_later, existing_customer_support, not_interested, opt_out, complaint, potential_safety_emergency, unclear, manual_review_required` (the dashboard's list in `src/lib/conversations/classification.ts`).

Keep `requires_human: true` and `stop_followups: true`. When unsure, use `manual_review_required`.

**Confirm:** the exact 14 names your prompt uses. The dashboard accepts these names and common aliases (`quote`, `callback`, `emergency`, `unsubscribe`, …).

### 9. NRR 02 — Campaign Creator (8801383): personalisation-safe copy (recommended)

In the prompt:
- Start emails with `Hi [[NRR_FIRSTNAME]],` (the dashboard converts it to Brevo's token). Never write "Hi there", "Dear customer" or any other placeholder.
- Don't mention specific past jobs, quotes, dates, prices or discounts unless they appear in the request. History-specific wording is added per customer by the dashboard.
- One greeting and one sign-off only.

### 10. NRR 14 — Personalised Message Drafts (9340655)

1. Keep the inputs and `result_json` exactly as now.
2. Use only `personalisation_json` for facts. If `verified` is not true, or a needed field is missing, return `needs_review` with a reason.
3. Never call a `quote` completed work (no "we serviced/installed/fitted/completed" for `type: "quote"`).
4. If `body` already starts with a greeting or ends with a sign-off, don't add another. Mention the history at most once.
5. Always echo `source_id` from `personalisation_json`.
6. Never add prices, discounts, dates (other than the month and year of `date`) or booking claims.

### 11. (Optional, later) NRR 05 — Brevo attributes for history-based campaign emails

Only if history-specific wording is wanted inside Brevo campaigns. The alternative is follow-up steps, which already work.

Accept extra contact attributes `NRR_HISTORY_SENTENCE` and `NRR_SOURCE_ID` and import them with the list. The dashboard would then allow `{{ contact.NRR_HISTORY_SENTENCE }}` in campaign bodies. **Not implemented on the dashboard yet: don't add this until asked.**

### 12. NRR 11B (9340728) and NRR 12 (9302287): confirm envelopes

**Confirm (or adjust to):**
- NRR 11B `request_json` = `{ request_id, client_id, sequence_id, step_no, channel, kind: "follow_up", body, customers: [{ customer_id, personalisation_json }] }` and `result_json` = `{ request_id, results: [{ customer_id, status, draft, reason, source_id }] }`.
- NRR 12 output `report_json` = `{ request_id, simulation, generated_at, categories: [{ category, customers, recommended_campaign, priority, reason, estimated_value_pence, needs_review }] }`, with integer pence or null.

Neither scenario may send, schedule or write to the dashboard. NRR 11 must not be scheduled.

### What NOT to change

- NRR 01, NRR 03, NRR 05, NRR 06, NRR 09B, NRR 09C: no changes needed.
- Don't activate scenarios, turn on schedules, or remove a simulation lock.

*(End of the section to copy.)*

---

## Remaining activation requirements (overall)

1. The Make changes above, each tested in simulation with fictional payloads.
2. Back up the shared database, then apply migrations 1–7 in order. Confirm NRR 06 capture still works.
3. Set the integration secret's hash; run the grant script.
4. Set Textbee plan limits from the Textbee account, the SMS device id, and verified handover addresses.
5. Controlled pilot, one channel at a time (see `docs/live-integration.md` §8):
   1. a single NRR 13 reply to an internal test customer;
   2. a single NRR 07 reply to an internal number after "Recheck phone";
   3. then Atlas, handovers, push, and follow-ups (manual approval first; automatic mode last).

## Emergency shutdown and rollback

These are unchanged; see `docs/live-integration.md` §10–11. The new rollback, `supabase/rollbacks/20261224120000_nrr_personalisation_alignment.rollback.sql`, restores the four replaced functions exactly and drops the basis columns. It is rehearsed by `scripts/db/rehearse-rollbacks.sh`.
