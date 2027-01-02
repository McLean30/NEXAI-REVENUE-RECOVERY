# NRR live integration: the definitive reference

> **22 December 2026: see `docs/make-dashboard-alignment.md`** for the per-scenario alignment with the Make scenarios as they now exist (NRR 13 = 9340458, NRR 14 = 9340655, NRR 11B = 9340728), mandatory personalisation (migration `20261224120000`) and the exact Make changes. Where the two documents differ, the alignment document wins.

**Status (21 December 2026).** The integration layer is built and tested locally with fictional data. Nothing live is switched on.
- Migration `20261223120000_nrr_live_integration` and the five Build 3 migrations before it are **not applied** to the shared database.
- Make is unchanged. No scheduler entry exists. No real email, text, push or handover has been sent.

Rule of thumb: every live action needs **all** of the following, so any one of them stops it:
1. its server environment switch;
2. its database switch (only a database owner can change one);
3. no emergency pause in the Integration Control Centre (`/settings/integrations`).

All decisions are made by the NRR database: eligibility, permission, limits, duplicate prevention and the final check immediately before dispatch. Make is a transport.

---

## 1. Environment variables (names only; never commit values)

| Variable | Where | Purpose | Default |
| --- | --- | --- | --- |
| `NRR_INTEGRATION_DB_SECRET` | server | Service identity for the server-only adapters. Its sha256 goes in `nrr_private.integration_config.secret_sha256`. | unset = every service function refuses |
| `NRR_INTERNAL_API_SECRET` | server | Bearer for `/api/internal/*`. | unset = the endpoints return 404 |
| `MAKE_API_ZONE`, `MAKE_API_TOKEN` | server | Make scenario-run API. Scopes: `scenarios:run`, `scenarios:read`. | unset |
| `NRR_M365_REPLIES_ENABLED` | server | Real one-to-one email replies through NRR 13. | off |
| `NRR13_SCENARIO_ID` | server | "NRR 13 — Microsoft 365 Customer Reply" (exists in Make, inactive). | `9340458` |
| `NRR_M365_REPLY_TO` | server | Optional Reply-To for customer replies. | mailbox |
| `NRR14_DRAFTS_ENABLED`, `NRR14_SCENARIO_ID` | server | Personalised drafts through NRR 14 (default: deterministic, no Make credits). | off, `9340655` |
| `NRR11B_REVIEW_ENABLED`, `NRR11B_SCENARIO_ID` | server | Advisory follow-up drafts from NRR 11B (never dispatch). | off, `9340728` |
| `NRR_M365_MAILBOX` | server | The existing Nexai Microsoft 365 mailbox that sends replies and handovers. | unset |
| `NRR_SMS_ENABLED`, `NRR_SMS_MAKE_ENABLED`, `NRR_SMS_SEND_ENABLED` | server | Existing SMS switches; all three are needed for any live text. | off |
| `NRR_MAKE_SMS_SEND_WEBHOOK_URL` | server | NRR 07 webhook (`https://*.make.com`). | unset |
| `NRR_SMS_DEVICE_ID` | server | The authorised Textbee device id. | unset |
| `NRR_SMS_REPLIES_ENABLED` | server | Real one-to-one SMS replies. | off |
| `NRR_PRESEND_CHECK_ENABLED` | server | May run NRR 09C. | off |
| `NRR09C_SCENARIO_ID` | server | NRR 09C. | `9339212` |
| `NRR_FOLLOWUP_DISPATCH_ENABLED` | server | Real follow-up dispatch (Brevo email, NRR 07 SMS). | off |
| `NRR_ATLAS_MAKE_ENABLED`, `NRR_ATLAS_ASSIST_MAKE_ENABLED` | server | Atlas through NRR 10 (chat), and conversation_assist. | off |
| `NRR_ATLAS_SCENARIO_ID` | server | NRR 10. | `9299508` |
| `NRR_ATLAS_ENDPOINTS_ENABLED`, `NRR_ATLAS_TOOLS_DB_SECRET` | server | Atlas tool endpoints and their database secret. | off |
| `NRR_CONVERSATION_PUSH_ENABLED` | server | Real web push for conversation alerts. | off |
| `NEXT_PUBLIC_VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | public / server / server | Web push keys (existing). | unset |
| `NRR_HANDOVER_DELIVERY_ENABLED` | server | Real handover emails through NRR 13. | off |
| `BREVO_API_KEY`, `NRR_CAMPAIGN_SENDING_ENABLED` | server | Existing Brevo campaigns. The key is reused for transactional follow-ups. | off |
| `NRR_PUBLIC_BASE_URL`, `NRR_UNSUBSCRIBE_SECRET` | server | Recipient-specific unsubscribe links (`/u/<token>`, one-click `/api/unsubscribe/<token>`) in personalised campaign and follow-up emails. Base URL = the Production URL (https). Without both, those emails are never sent. See `docs/commissioning/03-unsubscribe-and-nrr07.md`. | unset = no promotional email |
| `NRR_INBOUND_REPLIES_ENABLED`, `NRR_INBOUND_DB_SECRET`, `NRR_RELAY_API_KEY` | server | Existing email reply capture (NRR 06). **Leave as they are in Production.** | as now |
| `NRR_SMS_INBOUND_ENABLED`, `NRR_SMS_DB_SECRET` | server | SMS reply capture (NRR 08). | off |

The browser never receives any of these, except the public VAPID key.

## 2. Make scenarios

| Scenario | ID | How NRR calls it | Status |
| --- | --- | --- | --- |
| NRR 03 Brevo draft | (existing) | webhook | unchanged |
| NRR 04 AI reply analyser | (existing) | webhook / inbound relay | unchanged; detailed class read from a tag (§5) |
| NRR 06 inbound email relay | (existing) | posts to `/api/inbound/reply` | unchanged; may add provider ids (§4.1) |
| NRR 07 SMS sender (Textbee) | 9285739 | webhook `NRR_MAKE_SMS_SEND_WEBHOOK_URL` | needs the single-recipient fields (§4.2) |
| NRR 08 incoming SMS | 9285766 | posts to `/api/sms/inbound` | keep off |
| NRR 09 SMS delivery | 9285792 | posts to `/api/sms/delivery`; for replies, `/api/internal/reply-delivery` | add the reply events |
| NRR 09B device health (12-hour) | 9292507 | posts heartbeats | never authorises a send |
| **NRR 09C pre-send check** | **9339212** | scenario-run API, on demand | adapter built (§4.3) |
| NRR 10 Atlas | 9299508 | scenario-run API + tool endpoints | add `conversation_assist` (§4.4) |
| NRR 11 | (existing) | none | advisory simulation reference only |
| **NRR 13 Microsoft 365 Customer Reply** | **to be created** | scenario-run API | contract below (§4.1) |

## 3. Dashboard endpoints

| Endpoint | Auth | Purpose |
| --- | --- | --- |
| `POST /api/inbound/reply` | existing relay key + DB secret | NRR 06 capture. Optional new fields: `provider_message_id`, `provider_conversation_id`. |
| `POST /api/inbound/classification` | existing | NRR 04 result. Optional `classification` field, or a `[tag]` at the start of the summary. |
| `POST /api/atlas/conversation-context` | Bearer `intelligence_token`, plus the run's `request_id` | Returns ONE conversation's context for 10 minutes. |
| `POST /api/atlas/{campaign,customer,operational}-intelligence`, `/revenue-performance` | existing | The four specialist tools. |
| `POST /api/internal/followups/dispatch` | Bearer `NRR_INTERNAL_API_SECRET` | Runs the follow-up worker once (a lease allows one worker at a time). |
| `POST /api/internal/alerts/dispatch` | same | Pushes queued alerts. `{ "daily_summary": true }` first queues the morning summary. |
| `POST /api/internal/reply-delivery` | same | `{ provider: "textbee", provider_message_id, status }` for one-to-one SMS replies. |

## 4. Contracts

### 4.1 NRR 13 — Microsoft 365 Customer Reply (to be created in Make)

**Inputs** (Start Scenario, from `src/lib/live/nrr13.ts`):

```json
{ "request_id": "uuid", "kind": "customer_reply | client_handover", "mailbox": "the Nexai mailbox",
  "client_id": "uuid", "client_name": "text", "conversation_id": "uuid|null", "customer_id": "uuid|null",
  "draft_id": "uuid|null", "draft_version": 3, "to": "address", "subject": "single line",
  "body_text": "plain text", "body_html": "escaped HTML (paragraphs and <br> only)",
  "reply_to_message_id": "Graph message id (required for customer_reply, null for client_handover)",
  "internet_message_id": "<...>", "provider_conversation_id": "Graph conversationId" }
```

**Output** (scenario output named `nrr13_response`, an object or JSON text):

```json
{ "request_id": "same uuid", "status": "sent | accepted | failed | rejected | original_not_found",
  "provider_message_id": "Graph id of the sent message", "internet_message_id": "<...>",
  "conversation_id": "...", "error_code": "...", "error": "..." }
```

**What the scenario must do:**
- `customer_reply`: Graph `POST /users/{mailbox}/messages/{reply_to_message_id}/createReply`, then set the body and send. The reply keeps the thread, subject continuity and the customer's Reply-To.
- If the original can't be found, return `original_not_found` and **send nothing**. Never fall back to `sendMail`.
- `client_handover`: `sendMail` to `to` only.
- Answer with the same `request_id`.

**Authentication:** a Make Microsoft 365 connection limited to the Nexai mailbox, with `Mail.Send` and `Mail.ReadWrite` on that mailbox only (an application access policy), not tenant-wide.

**How NRR reads the answer:**

| Answer | NRR records |
| --- | --- |
| Accepted, with `provider_message_id` | `accepted` |
| `original_not_found`, `failed`, `rejected` | `failed` (definitely not sent) |
| Make refused to start the run | `failed` |
| Anything else (timeout, still running, scenario error after start, missing id, wrong `request_id`) | `uncertain`: never retried; an owner reconciles it |

### 4.2 NRR 07 — single recipient (existing scenario; fields to add)

NRR sends the existing request with one message, `send_enabled: true`, `simulation: false`, plus these fields:
- `kind`: `"direct_reply"` or `"followup"`;
- `conversation_id`;
- `reference_id` (equal to `request_id`).

`batch_id` equals `request_id`. `campaign_id` is the SMS campaign, or otherwise the conversation or sequence id.

NRR 07 must return the existing response with one entry in `messages[]`, echoing `customer_id` and `phone_number`, plus `provider_message_id`.

| Answer | NRR records |
| --- | --- |
| Accepted, with that recipient's provider id | `accepted` |
| Make reports `simulation: true` | `failed`: nothing was sent |
| Missing per-message id, or an unknown outcome | `uncertain`, never resent |

### 4.3 NRR 09C — pre-send device check (9339212, exists)

- **Input:** `{ request_id, device_id, check_kind: "pre_send" }`.
- **Outputs used:** `health_json`, `check_kind`, `health_status`, `device_id`, `checked_at`, `last_seen`, `online`, `sending_available`, `simulation_mode`, plus Textbee's device fields (flat, or the raw `GET /gateway/devices/:id` body in `health_json`): `heartbeat_interval_minutes`, `heartbeat_enabled`, `gateway_enabled`, `sms_permission`, `delivery_mode`, `account_connected`, `provider_offline`, `power_save`, `battery_percent`, `charging`, `connectivity`. Top-level fields win; `health_json` fills gaps.
- **The rule (since 20270105120000):** one classifier, `nrr_private.sms_gateway_state`, used by campaigns, replies and follow-ups. It answers **ready**, **restricted**, **offline** or **unknown**; only ready sends. The check must be from the last 10 minutes, for this device, `pre_send`, and `simulation_mode: false`. The phone must have been seen within its reported heartbeat interval + 15 minutes (Textbee's own grace; 30 → 45 minutes). With no interval reported, the old strict 10 minutes applies. Independent evidence counts too: a text the phone forwarded, or a delivery report for one it sent.
- **Before every SMS** the server reads this state, and runs NRR 09C once only if the check is missing, stale or not live (at most one run per 5 minutes). Full details: `docs/sms-gateway-availability-2027-01.md`.

### 4.4 NRR 10 — Atlas (9299508)

- **Existing request types, unchanged:** the four specialist tools plus chat and briefing types.
- **New `request_type: "conversation_assist"`.** Inputs:
  - `request_id`, `client_id`, `conversation_id`, `operator_id`;
  - `intelligence_token`;
  - `message`;
  - `simulation_mode: true` (advisory).
- **Context:** the scenario calls `POST /api/atlas/conversation-context` with `Authorization: Bearer <intelligence_token>` and `{ request_id }`, while the run is active (10 minutes). The context holds:
  - this client's messages (as `text_untrusted`);
  - the recorded facts and the checklist;
  - **published** knowledge (integer pence; unknown = null).

  It holds no integration tokens, other clients' data or review-queue content.
- **Output:** one `atlas_response` JSON text field with these keys:
  - `summary`, `buying_intent`, `urgency`, `classification`;
  - `missing_facts`, `next_question`, `suggested_reply`, `objections`;
  - `handover_ready`, `next_step`, `knowledge_ids`, `uncertainty`.
- **How NRR checks it** (`src/lib/conversations/agent.ts`):
  - every £ figure must be a published range end;
  - bookings, discounts, payments, promises and diagnoses are removed;
  - safety, complaint and opt-out classes can't be downgraded;
  - cited knowledge must be this client's published records.

  Any failure falls back to the local rules. Each answer shows its source: local rules, mock agent or Atlas AI (NRR 10).
- **Usage history:** `nrr_atlas_runs` (chat) and `nrr_atlas_assist_runs` (conversation_assist).

### 4.5 Brevo transactional (approved follow-up emails)

- **Request:** `POST https://api.brevo.com/v3/smtp/email` with sender, a single `to`, subject, text and escaped HTML, the tag `nrr-followup` and the header `X-NRR-Request-Id`.
- **Answer:** `201 { messageId }` is `accepted`. A 2xx without a `messageId`, a timeout or a 5xx is `uncertain`. A 4xx is `failed`.
- Campaigns still use `sendNow`; one-to-one replies never use Brevo.

### 4.6 Web push

- Alerts are queued in `nrr_alert_outbox`, one per person per event (`event_key`). The text is generic: no names, numbers, message text or money.
- Per-person preferences cover each alert kind, quiet hours (UK time; urgent reviews still come through) and the morning summary.
- `/api/internal/alerts/dispatch` sends queued alerts to each person's enabled devices. Endpoints that are gone are disabled.
- Kinds:
  - new reply, SMS reply, high intent, callback, urgent review (emergency, complaint, opt-out);
  - handover update, failed or uncertain send;
  - SMS device problem, failed campaign, daily summary.

## 5. NRR 04 classification

**Current contract:**
- NRR 04 returns its six broad categories.
- It puts the detailed class as a bracketed tag at the start of `summary`, for example `"[quotation_requested] Wants a price"`.

**What NRR does:**
- **Accepted:** the 14 names (`src/lib/conversations/classification.ts`) and a few aliases (`quote`, `callback`, `emergency`, …).
- **Unrecognised tag:** recorded as `manual_review_required`.
- **Deterministic first:** the database (`nrr_inbound_set_detailed_classification`) applies text rules for STOP/unsubscribe and possible emergencies, which win over the AI. It never overrides a person's correction.
- **Unchanged:** suppression and contact permission are still decided by the existing rules.

**Preferred structured contract (Make change):**
- Add `"classification": "<one of the 14>"` next to `category`.
- Keep `requires_human: true` and `stop_followups: true`.
- The field wins over the tag.

## 6. Differences from the earlier Make contracts

- **NRR 09B pre-send:** `docs/make-integration-contracts.md` §4 described running 09B on demand. Live sends now use the **separate NRR 09C** (9339212), and 09B remains the 12-hour monitor. `src/lib/sms/availability.ts` (09B on demand) is no longer called: SMS Health's **Check availability now** runs NRR 09C, the same check every SMS path uses.
- **NRR 07:** adds the `kind`, `conversation_id` and `reference_id` fields, and single-recipient use.
- **NRR 10:** adds `conversation_assist` and the conversation-context tool.
- **Microsoft 365 replies:** were described as a future scenario; the backend for NRR 13 now exists, with the contract above.
- **NRR 04:** detailed class via tag or field (§5).

## 7. Database activation (each step separately approved, after a backup)

1. Apply migrations `20261222120000` → `20261223120000` in order. Then run the SQL suites (`scripts/db/verify-migrations.sh` against a copy first).
2. Set `nrr_private.integration_config.secret_sha256 = encode(sha256('<NRR_INTEGRATION_DB_SECRET>'),'hex')` (database owner).
   Then open the secret-gated service functions to the adapters' API role: `scripts/db/live-integration-grant-service-functions.sql`. They are closed to every API role until this step, the same pattern as reply capture.
3. Set the Textbee plan limits in the control centre, from the Textbee account. NRR assumes none.
4. Set and verify each client's handover address in the control centre.
5. Per channel, when ready:

```sql
update nrr_private.reply_send_config set enabled = true, email_enabled = true;
update nrr_private.reply_send_config set sms_enabled = true;
update nrr_private.followup_config set dispatch_enabled = true;
-- automatic follow-up mode: last, if ever
update nrr_private.followup_config set auto_mode_enabled = true;
```

## 8. Deployment and feature activation order

1. Deploy the code with every switch off. Preview first, then Production once approved.
2. Apply the migrations (§7.1). Confirm that email capture (NRR 06) still works.
3. Make: create NRR 13; add the fields to NRR 07, NRR 10 and NRR 04 (§9). Test each in Make with fictional data.
4. Set `MAKE_API_*`, `NRR_INTEGRATION_DB_SECRET` and the hash, `NRR_INTERNAL_API_SECRET`.
5. Control centre: run each connection test (they are read-only).
6. **Pilot step 1: email replies.** Set `NRR13_SCENARIO_ID`, `NRR_M365_MAILBOX` and `NRR_M365_REPLIES_ENABLED`. Turn on the database email switch. Send one approved reply to an internal test customer and reconcile it in Sent Items.
7. **Pilot step 2: SMS replies.** Set the plan limits, `NRR_PRESEND_CHECK_ENABLED`, `NRR_SMS_*` and `NRR_SMS_REPLIES_ENABLED`, and turn on the database SMS switch. Recheck the phone, then send one reply to an internal number.
8. Atlas: `NRR_ATLAS_MAKE_ENABLED`, `NRR_ATLAS_ASSIST_MAKE_ENABLED`, `NRR_ATLAS_ENDPOINTS_ENABLED`, and the tools secret.
9. Handover delivery: `NRR_HANDOVER_DELIVERY_ENABLED`.
10. Web push: VAPID keys, `NRR_CONVERSATION_PUSH_ENABLED`, and a scheduler calling `/api/internal/alerts/dispatch`.
11. Follow-ups:
    1. `NRR_FOLLOWUP_DISPATCH_ENABLED` and the database dispatch switch, starting with manual step approval only;
    2. then a scheduler calling `/api/internal/followups/dispatch` every 15 minutes;
    3. automatic mode last.
12. Database jobs (daily scan, prospect clean-up): `scripts/db/scheduling/activate-scheduled-jobs.sql`.

Only one scheduler entry per worker: the database lease refuses a second worker. NRR 11 must never send.

## 9. Remaining Make changes (exact)

1. **Create NRR 13** with the §4.1 inputs and output, the Graph `createReply` path, the `original_not_found` behaviour and a mailbox-scoped connection.
2. **NRR 07:** accept `kind`, `conversation_id` and `reference_id`. Return `provider_message_id` per recipient. Never retry on timeout.
3. **NRR 09:** post delivery events for reply provider ids to `/api/internal/reply-delivery` (bearer).
4. **NRR 10:** route `request_type: "conversation_assist"`. Call `/api/atlas/conversation-context` with the token. Return `atlas_response` with the keys in §4.4.
5. **NRR 04:** add the structured `classification` field (§5).
6. **NRR 06:** include `provider_message_id` (Graph id) and `provider_conversation_id` with each captured email.
7. **NRR 08:** keep inbound off until the shared phone's forwarding filter is verified.

## 10. Emergency shutdown

Use whichever is fastest; each works on its own:
1. **Control centre → Pause everything.** This pauses every send integration at once; incoming capture continues.
2. **Per integration:** the Pause button on that card.
3. **Database:**

```sql
update nrr_private.reply_send_config set enabled = false;
update nrr_private.followup_config set dispatch_enabled = false, auto_mode_enabled = false;
update nrr_private.integration_config set secret_sha256 = null;  -- every service function refuses
```

4. **Environment:** unset `NRR_*_ENABLED` and redeploy.
5. **Make:** deactivate NRR 13 or NRR 07.

**After a stop:** uncertain replies, deliveries and attempts stay uncertain until an owner reconciles them. Nothing is resent.

## 11. Rollback

- **Code:** redeploy the previous commit.
- **Database:** run the rollbacks in reverse order:
  1. `supabase/rollbacks/20261223120000_nrr_live_integration.rollback.sql`, which restores the five replaced functions exactly;
  2. then the Build 3 rollbacks, `…160000` → `…120000`.

All rollbacks are rehearsed by `scripts/db/rehearse-rollbacks.sh`; the Build 3 suites pass after the live-integration rollback.
- **What is lost:** dispatch history, pre-send evidence, plan limits, pauses, worker runs, Atlas assist runs, handover deliveries and alert preferences. Leads and messages are kept.

## 12. Tests

| Test | Covers | Result |
| --- | --- | --- |
| `scripts/db/nrr-live-integration-test.sql` | Service identity, pauses, threading ids, dispatch, duplicates, uncertain/reconcile, NRR 09C freshness, plan limits, follow-up claim → recheck → dispatch, cancellation, leases, Atlas tokens, handover delivery, alerts | 55 checks |
| `tests/live-integration.test.ts` | Adapters with fictional provider responses | 19 tests |
| `tests/live-local-integration.test.ts` | Real adapters → local PostgREST → Postgres | 3 tests |
| `scripts/db/rehearse-concurrency.sh` | Duplicate reply clicks | Passes |

Run the local test with `NRR_LOCAL_INTEGRATION=1` while the local demo is up. It includes two dispatches started at once, which produce exactly one provider call.
