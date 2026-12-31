# Make integration contracts (SMS and Atlas)

> **Superseded for live sending:** the definitive, current contracts (NRR 07 single recipient, NRR 09C pre-send 9339212, NRR 10 conversation_assist, NRR 13 Microsoft 365, NRR 04 detailed class) are in `docs/live-integration.md`. Differences from this document are listed there in §6.

**Branch:** `claude/nrr-multichannel-foundations`

**Status:** NRR's side is built and tested against mocked Make responses only.

- No Make scenario has been modified.
- No real credentials exist in this project.
- Every switch below is off.

This document lists exactly what each existing scenario must send or return. Where a scenario needs a change before go-live, that change is marked **Required change in Make (not done)**.

## 0. Common rules

| Topic | Rule |
|---|---|
| **Make API (on-demand scenarios)** | Base URL `https://{zone}/api/v2` with zone `eu1.make.com`, `eu2.make.com`, `us1.make.com` or `us2.make.com` (`MAKE_API_ZONE`).<br>Header `Authorization: Token <MAKE_API_TOKEN>`. The token needs scopes `scenarios:run` and `scenarios:read`, is stored as a Sensitive server variable, and is never sent to the browser or logged. |
| **Source of the API shape** | Verified against Make's official TypeScript SDK (`@makehq/sdk` 1.23.0), because developers.make.com isn't reachable from the build environment. **Re-check against the live docs before go-live.** |
| **Run** | `POST /scenarios/{id}/run` with body `{ "data": {…inputs}, "responsive": false }` returns `{ "executionId": "…" }`.<br>The scenario must be **active**. A scenario can't run twice at once: Make answers `Scenario is already being executed`. |
| **Result** | `GET /scenarios/{id}/executions/{executionId}?maxBytes=200000` returns `{ "status": "RUNNING"\|"SUCCESS"\|"WARNING"\|"ERROR", "outputs": {…}, "error": { "name", "message" } }`. |
| **No duplicate execution** | NRR records each request before running it, allows one unfinished run per conversation, and only ever *reads* results afterwards.<br>Timeouts, 5xx responses and unreadable 2xx responses are **uncertain** and never retried automatically.<br>400, 401, 403, 404, 409, 422 and 429 mean "not started". |
| **Webhooks into NRR (SMS)** | `POST` with JSON, authenticated by **one** of:<br>(a) `x-nrr-timestamp: <unix seconds>` plus `x-nrr-signature: v1=<hex HMAC-SHA256 of "<timestamp>.<exact raw body>">` with `NRR_SMS_SIGNING_SECRET`, within ±5 minutes;<br>(b) `x-nrr-relay-key: <NRR_SMS_RELAY_API_KEY>` (43+ random characters, stored in a Make keychain or connection, never in a scenario note).<br>Prefer (a) if Make can sign the exact body string it sends; otherwise use (b). |
| **Money** | Always integer GBP pence. Unknown is `null`, never `0`. NRR never multiplies or divides an amount it receives. |
| **Identity** | NRR never trusts a client, customer or operator id sent *into* NRR by Make. The client is derived from NRR's own records. |

## 1. NRR 07 — SMS Campaign Sender (9285739)

**Trigger:** NRR calls the scenario's webhook (`NRR_MAKE_SMS_SEND_WEBHOOK_URL`) with this request:

```json
{
  "request_id": "uuid", "batch_id": "uuid", "client_id": "uuid", "campaign_id": "uuid",
  "provider": "textbee", "approved": true, "send_enabled": false, "simulation": true,
  "device_id": "textbee-device-id", "recipient_count": 2,
  "messages": [
    { "customer_id": "uuid", "phone_number": "+447700900123", "message": "…" },
    { "customer_id": "uuid", "phone_number": "+447700900456", "message": "…" }
  ]
}
```

**Must not send** when `simulation` is `true` or `send_enabled` is `false`.

**Required response** (HTTP 200, JSON). **Required change in Make (not done):** return one entry per recipient, as below.

```json
{
  "request_id": "same uuid",
  "batch_id": "same uuid",
  "status": "simulated | accepted | partially_accepted | rejected | disabled | failed",
  "simulation": true,
  "accepted_count": 1,
  "rejected_count": 1,
  "messages": [
    { "customer_id": "uuid", "phone_number": "+447700900456", "status": "accepted", "provider_message_id": "textbee-id", "error": null },
    { "customer_id": "uuid", "phone_number": "+447700900123", "status": "failed", "provider_message_id": null, "error": "Invalid number" }
  ]
}
```

**Per-recipient fields**
- `customer_id` and `phone_number` must be **echoed exactly** from the request. NRR matches results on both — **never by position** — so the order may differ.
- Per-recipient `status` is `accepted`, `rejected`, `failed` or `unknown`.
- `provider_message_id` is required for every accepted recipient. NRR 09 uses it to match delivery events.

**How NRR treats the response**
- A recipient with no matching entry, a duplicate entry, or a conflicting `provider_message_id` is **uncertain**. The batch and campaign pause for an owner/admin to reconcile it on the phone.
- Entries for recipients that weren't in the batch are stored as `unmatched` and ignored.
- `accepted` is **not** delivery. Delivery only comes from NRR 09.
- A 4xx with JSON echoing `request_id` means rejected before sending. A timeout, 5xx, unreadable body, mismatched `request_id`, or `simulation:false` returned for a simulation request is **uncertain**.

## 2. NRR 08 — Incoming SMS Replies (9285766)

**Endpoint:** `POST /api/sms/inbound`, authenticated as in §0. It returns 404 unless `NRR_SMS_INBOUND_ENABLED=true`.

**Body:** exactly the fields of the saved Make HTTP request.

| Field | Required | Notes |
|---|---|---|
| `event_id` | yes | ≤200 characters |
| `provider` | yes | must be `textbee` |
| `device_id` | yes | must be a device registered **and authorised** on SMS Health |
| `event_type` | yes | Outgoing or status types (anything containing sent, deliver, status, fail, outgoing or outbound) are ignored. |
| `received_at` | yes | ISO 8601 or unix seconds/ms |
| `message_body` | yes | 1–2000 characters |
| `sender_phone` | yes | UK or international; normalised to E.164 |
| `simulation_mode` | yes | boolean (or `"true"`/`"false"`). `true` is acknowledged and **never stored**. |
| `source_sms_id` | no | stored |
| `opt_out_detected`, `opt_out_ambiguous` | no | Stored as Make's view only. See the opt-out rule below. |
| `opt_out_priority` | no | stored |
| `source_event_type`, `provider_message_id`, `webhook_subscription_id` | no | stored |
| `source_idempotency_key` | no | Deduplication key (see below). |

**Deduplication:** first `source_idempotency_key`; if that is absent, `source_sms_id`; if that is absent too, `event_id`. Each is scoped to the device.

**What NRR does with each message**
- **Client attribution:** NRR derives it **only** from its own outbound history. A message is attributed when exactly one client texted that number from that device in the last 30 days. If more than one client did, it goes to the owner/admin-only unmatched queue. If none did, it is not stored. Any `client_id` or `customer_id` in the body is ignored.
- **Opt-out decision:** NRR's server makes it independently. A clear STOP suppresses SMS immediately. If NRR sees none but Make flags one, the reply is treated as **ambiguous** and held for human review. Make's flags can only make the outcome more cautious.
- **Privacy:** one-time codes, short codes and courier notices are dropped before the database is called.
- **Responses:** `200 {status:"captured"|"duplicate", matched}`, or `202 {status:"ignored", reason}`, or `400 {status:"bad_request", invalid:[fields]}`. Also `401`, `503`.

**Required before activation (not done)**
- Source-side filtering on the phone or in Make, so personal messages and OTPs never leave the device.
- Confirm that `event_type` values for received SMS don't match the ignore list above.

## 3. NRR 09 — SMS Delivery Monitoring (9285792)

**Endpoint:** `POST /api/sms/delivery`

**Body:**

```json
{ "event_id": "…", "provider_message_id": "…", "message_id": "nrr-uuid (optional)", "status": "…", "occurred_at": "ISO" }
```

**Status words:** queued, accepted, sent, delivered, failed, expired, rejected. Common synonyms are mapped; anything unrecognised becomes `unknown`.

**Handling:**
- Status only moves forward; final statuses never change.
- Duplicate `event_id`s are ignored.
- Events for unknown messages are recorded and not applied.

## 4. NRR 09B — Device Health (9292507)

**Endpoint:** `POST /api/sms/device-health`

**Body:**

```json
{ "check_id": "…", "device_id": "…", "observed_at": "ISO", "online": true, "battery_percent": 80, "charging": false,
  "connectivity": "wifi|mobile|none", "signal_bars": 3, "sending_available": true, "pending_messages": 0,
  "failed_last_hour": 0, "check_kind": "scheduled|pre_send|manual" }
```

**Scheduled checks**
- The schedule is every 12 hours (already corrected in Make).
- NRR treats a heartbeat older than **13 hours** as **unknown**.

**Pre-send availability check.** **Required change in Make (not done):**
- NRR can run NRR 09B once through the Make API (`NRR_SMS_AVAILABILITY_CHECK_ENABLED`) with inputs `{ request_id, device_id, check_kind: "pre_send" }`.
- The scenario must accept those inputs and post its result with `check_kind: "pre_send"`.
- Only a `pre_send` check from the last **10 minutes** reporting `online: true` and `sending_available: true`, with a connection and no critical battery or failure state, lets the database prepare a **live** batch.
- Scheduled heartbeats never authorise sending.

## 5. NRR 10 — Atlas (9299508) and tools 10A–10D

> **January 2027:** endpoint responses now carry authoritative `metrics` and named `worklists`, there is a combined `/api/atlas/briefing-context` endpoint, and answers may include `link`. Routing and agent changes: [atlas-intelligence-2027-01.md](atlas-intelligence-2027-01.md).

**Trigger:** NRR runs the on-demand scenario through the Make API (§0). There is no webhook.

**Start Scenario inputs.** **Required change in Make (not done):** these must exist as scenario inputs with these names.

| Input | Type |
|---|---|
| `request_id` | uuid text |
| `conversation_id` | uuid text |
| `operator_id` | uuid text |
| `client_id` | uuid text or empty for all clients |
| `campaign_id` | uuid text or empty |
| `customer_id` | uuid text or empty |
| `request_type` | text — one of `chat`, `morning_briefing`, `losing_revenue`, `dormant_customers`, `outstanding_quotations`, `fill_diary`, `priority_leads`, `next_campaign`, `campaign_performance`, `recovered_revenue`, `outstanding_commission`, `system_health`, `cross_selling` |
| `message` | text |
| `simulation_mode` | boolean (currently always `true`) |
| `intelligence_token` | text — only for the tools; see below |

**Scenario output.** **Required change in Make (not done) if the output differs:** one output named `atlas_response` containing the output contract, as an object or JSON text:

```json
{
  "request_id": "same", "conversation_id": "same", "client_id": "same or null",
  "summary": "…", "analysis": "…",
  "recommendations": [{ "title": "…", "detail": "…", "priority": "urgent|high|medium|low", "confidence": "high|medium|low",
                        "evidence": ["…"], "requires_human_review": true, "amount_pence": 330000 }],
  "opportunities":   [{ "title": "…", "description": "…", "priority": "…", "confidence": "…", "customer_count": 12,
                        "estimated_value_pence": 100000, "evidence": ["…"] }],
  "suggested_actions": [{ "label": "…", "kind": "review_leads|review_segment|draft_campaign|draft_message|call_customer|check_device|review_quotations|record_information|review_revenue|contact_client|open_page" }],
  "suggested_message": { "channel": "sms|email", "text": "…" },
  "priority": "medium", "supporting_evidence": ["…"], "missing_information": ["…"],
  "requires_human_review": true, "warnings": ["…"],
  "financials": [{ "kind": "historical_revenue|outstanding_quotation_value|estimated_opportunity_value|confirmed_recovered_revenue|commission_earned|commission_received|commission_outstanding",
                   "amount_minor": 330000, "unit": "GBP_minor", "basis": "…" }]
}
```

**Money**
- `amount_pence`, `estimated_value_pence` and `amount_minor` are **integer pence** and are used as sent: £3,300 = `330000`, £1,000 = `100000`, unknown = `null`.
- A non-integer is rejected rather than rounded.

**Validation and fallback**
- Mismatched `request_id`, `conversation_id` or `client_id` is rejected.
- Suggested actions that would send, approve, schedule, lift suppressions, confirm appointments, mark payments, or change permissions/financial records are removed, with a warning.
- Any unusable answer falls back to NRR's built-in rules, with a warning.

**Specialist tools 10A–10D** (optional, read-only)
- **Required change in Make (not done) if used:** each tool calls `POST https://<app>/api/atlas/<tool>` with header `Authorization: Bearer {{intelligence_token}}` and body `{ "request_id": "{{request_id}}" }`.
- **Endpoints:**
  - `customer-intelligence` — customers, eligibility, dormancy, services due, top services
  - `campaign-intelligence` — campaign counts, reply triage counts
  - `revenue-performance` — quotations, recovered revenue, commission (pence)
  - `operational-intelligence` — SMS phone health, inbox workload
- **Response:** the facts snapshot gathered for that request as the operator who asked. Aggregates only; unknown values are `null`. Each token is valid for that one request, for at most 15 minutes, while the run is unfinished.
- **Activation:** `NRR_ATLAS_ENDPOINTS_ENABLED=true`, `NRR_ATLAS_TOOLS_DB_SECRET`, and `scripts/db/activate-atlas-tools.sql`. None of these has been done.

## 6. Not NRR 07: Brevo clean-up

The optional Brevo clean-up after client deletion is documented in `docs/brevo-cleanup-contract.md`.
- It was previously labelled "NRR 07", which conflicted with the SMS sender.
- Its webhook variable is now `MAKE_BREVO_CLEANUP_WEBHOOK_URL`. The legacy `MAKE_NRR07_WEBHOOK_URL` is still read.

## 7. Build 3 changes needed in Make (NOT made; for a later, reviewed activation)

Conversations, one-to-one replies, handover and follow-ups are designed in NRR (see `docs/conversations-and-followups.md`). Make stays a transport. **Reporting stays native in NRR; no Make scenario computes revenue or eligibility.** Nothing below has been changed in Make.

| Scenario | Change needed | Why |
| --- | --- | --- |
| NRR 04 (classification) | Return one of the 14 classifications (mapping in `src/lib/conversations/classification.ts`) plus `summary`; never `send`/`book` fields. Keep `requires_human` true. | NRR derives the NRR 04 category itself; safety/opt-out are decided deterministically in NRR first. |
| NRR 06 (inbound email relay) | Also pass `message_id`, `in_reply_to` and `references` header values (as text) so threads link. Keep routing by the tagged Reply-To. Later replies to a Microsoft 365 one-to-one reply must arrive through NRR 06 as well. | Threading and deduplication (`provider_event_id`). |
| NRR 07 (SMS sender) | Accept `kind: "direct_reply" \| "followup"` with exactly one recipient, a `request_id` = NRR idempotency key, and the device NRR chose. Return per-recipient acceptance only; never retry after a timeout. | Single-recipient replies and follow-ups reuse the Textbee path; uncertain = reconcile, not resend. |
| NRR 08 (incoming SMS) | Keep inbound **off** until device filtering is proven (see field observations). When on: forward only messages from numbers NRR texted from that device; pass `event_id`. | Shared personal phones must not forward unrelated texts or one-time codes. |
| NRR 09 (delivery) | Per-recipient delivery events with `event_id`; out-of-order events are fine (NRR never moves a status backwards). | Acceptance ≠ delivery. |
| NRR 09B (device health) | Add a distinct authenticated **pre-send** check request returning a fresh result for the named device; the 12-hour heartbeat never authorises a send. | Fresh pre-send health for each reply/follow-up. |
| NRR 10 / 10A–D (Atlas) | Add request type `conversation_assist` (input shape: `agentRequest()` in `src/lib/conversations/agent.ts`); answer with ONE `atlas_response` JSON text field. Integer pence; unknown = null. No integration tokens in the prompt. | NRR validates the answer, keeps only published prices, and falls back to local rules. |
| NRR 11 | Advisory simulation reference only: it must not schedule or send follow-ups. NRR owns eligibility, approval, claims and stopping. | Never two competing schedulers. |
| NRR 12 | Unchanged. It can't write opportunities directly; handover outcomes are recorded in NRR. | |
| Microsoft 365 replies (new, not built) | A scenario that sends one email from the client's approved shared mailbox **only** when NRR passes a claimed draft id + idempotency key, sets `In-Reply-To`/`References` from NRR, and returns the Graph message id. | Separate from Brevo marketing. Needs `Mail.Send` on that one mailbox only (application access policy), not tenant-wide. |

**Field observations (to verify before any activation):**
- Textbee: dashboard-initiated live SMS, per-recipient reconciliation and inbound SMS are **unproven**. RCS did not arrive as SMS. A text sent outside NRR stays unmatched unless an operator resolves it.
- Textbee free plan: 50 messages/day and 300 per billing period, **incoming and outgoing combined**. NRR's limits (`nrr_sms_settings.daily_limit`, device `daily_limit`) must be set at or below these, and remaining usage is treated as uncertain.
- Simulation client ids differ from production ids; fictional data is never a live fallback.
