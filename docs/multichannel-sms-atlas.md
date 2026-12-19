# Multichannel customers, SMS, unified inbox and Atlas

**Branch:** `claude/nrr-multichannel-foundations`

**Status:** built and tested locally. **Nothing is deployed to Production, no migration is applied to the shared database, no Make scenario is changed, and no email or SMS can be sent.**

Every new integration is **off** by default.

## 1. What was built

| Area | What exists now |
|---|---|
| **Customer database** | Email and/or mobile per customer. UK E.164 normalisation (07…, +44, 0044, missing leading 0, (0)…). Only 071–075, 077–079 and 07624 count as mobiles. International numbers are kept. SMS eligibility is separate from email eligibility and needs its own evidence. Owner/admin only can verify it. Suppressions per channel (email, SMS, all). Preferred channel. Last contact and last response per channel. Postcode. Service history (last completed service, next service due). Historical value in pence (null = unknown). Quotation references and a quotations table. |
| **Import** | Recognises mobile, phone and SMS headings. A file with both a mobile and a landline column keeps each in its own field. Parses SMS consent and opt-outs (STOP, END, QUIT…), postcode, next service due, customer value (£ → pence) and quotation references. Mobile-only rows are supported. Duplicates are detected within the file and within the same client only. The same number under two clients is never merged. |
| **SMS Campaign Studio** | `/campaign-studio/sms`. Channel choice: SMS only, or Email and SMS linked to an email draft. Composer with a live phone preview, GSM-7/Unicode part estimate (worst-case personalised length), client-identification and opt-out checks, and placeholders. Audience with eligible and excluded counts by reason. Test mode (test numbers only). Workflow states. Owner/admin approval with a typed recipient count. Any change clears the approval. Batches run as simulations. Pause and cancel. |
| **SMS back end** | Provider abstraction (simulation provider by default; Make/Textbee adapter). NRR 07 request builder and response parser. Idempotent batches (unique `request_id`). One message per customer and per number per campaign. Configurable batch size, daily limits and quiet hours (Europe/London). A fresh device check (≤10 min) is required before any live batch. |
| **Delivery and device health** | `POST /api/sms/delivery`, `/api/sms/device-health` and `/api/sms/inbound`. All are signed, and return 404 unless enabled. Delivery status only moves forward, so out-of-order and duplicate events are safe. A heartbeat older than 13 h counts as **unknown**. `/sms-health` (owners/admins) shows device state, battery, connectivity, warnings, critical issues, pause recommendation and history. |
| **Unified inbox** | `/replies-leads` now covers email and SMS: channel badges, unread markers, the 14 classifications, priority, qualification, conversation stage, assignee, follow-up and handover. Views: unread, urgent, follow-up due, ready to hand over, mine, email, SMS. Each lead shows the customer's other replies across channels, and a safety banner with emergency guidance where needed. Owners/admins also see an unmatched SMS queue. |
| **Atlas** | `/atlas`: client selector (all clients for owners/admins), history, new conversation, 12 quick actions, and structured answers (recommendations, opportunities, evidence, confidence, suggested wording, financial summary, missing information, warnings). Uses a deterministic built-in provider over real aggregate data; a Make NRR 10 adapter is prepared. Atlas is advisory only. Intelligence boundaries `/api/atlas/*` are prepared and disabled. |
| **Dashboard** | Cross-client "Needs attention" queue with client filter chips. Shows urgent and unread replies, callbacks, follow-ups due, leads ready to hand over, quotations expiring, overdue services, uncertain SMS campaigns and critical SMS devices. Also shows Atlas suggestions, plus tiles for customers, interested replies, recovered revenue/commission outstanding and SMS. Only recorded data is shown; unknown money reads "Not known". |

## 2. Safety rules (enforced in the database, not only the UI)

**SMS sending and eligibility**
- A mobile number never makes a customer eligible for SMS marketing. SMS eligibility starts "unknown", can never be verified on insert or import, and verifying it needs an owner/admin plus consent evidence and a mobile number.
- Changing the mobile resets an SMS verification.
- SMS approval is owner/admin only, and the recipient count is re-checked against the live audience. Editing the message, audience, test mode/numbers, schedule or batch size clears the approval and returns the campaign to Review.
- Batch preparation re-checks all of the following:
  - approval fingerprint, client scope and audience;
  - eligibility, suppression and duplicates;
  - daily limit, device authorisation, per-client SMS switch and unresolved earlier batches.
- An **uncertain** submission (timeout, 5xx, unreadable answer, live answer to a simulation) sets the campaign to `uncertain`. No further batch can be prepared until a person reconciles it. Nothing is ever resent automatically.

**Inbound SMS and replies**
- An inbound SMS is attributed only when exactly one client texted that number from that device in the last 30 days. Otherwise it goes to the unmatched queue, which only owners/admins can see. It can only be assigned to one of the candidate clients.
- Personal messages are never stored: one-time codes, short codes and courier notices are dropped before the database is called, and so are messages from numbers NRR hasn't texted.
- Any reply stops non-responder follow-ups.
- A clear STOP, or the "Opt-out" classification, suppresses that channel immediately. Ambiguous opt-outs set SMS eligibility to "needs review", and the customer is excluded from SMS audiences until a person reviews it.
- Possible safety emergencies are always urgent and need a person. They can't be un-flagged and never enter automation. So do complaints, opt-outs, unclear and unclassified replies.

**Atlas**
- Atlas conversations belong to one operator and one client. Access disappears when client access is revoked, and messages are append-only.

## 3. Migrations (provided, NOT applied)

| File | Purpose | Rollback |
|---|---|---|
| `20261219120000_nrr_multichannel_contacts.sql` | contact channels, SMS eligibility, channel suppressions, quotations, import functions | `supabase/rollbacks/…_nrr_multichannel_contacts.rollback.sql` |
| `20261219130000_nrr_sms_foundations.sql` | SMS campaigns, devices, checks, batches, messages, delivery events, inbound SMS, secret-gated machine functions, audit entity list | `…_nrr_sms_foundations.rollback.sql` |
| `20261219140000_nrr_unified_inbox.sql` | lead triage columns and rules, SMS → lead, inbox counts | `…_nrr_unified_inbox.rollback.sql` |
| `20261219150000_nrr_atlas.sql` | Atlas conversations/messages; `nrr_delete_client` extended to the new tables | `…_nrr_atlas.rollback.sql` |

**Local verification (all suites pass):**

```
su postgres -c "cd $(pwd) && PGDATABASE_ADMIN_URL=postgresql:///postgres bash scripts/db/verify-migrations.sh"
```

New suites: `nrr-multichannel-contacts-test.sql`, `nrr-sms-foundations-test.sql`, `nrr-unified-inbox-test.sql`, `nrr-atlas-test.sql`.

**Activation scripts (NOT run):** `scripts/db/activate-sms-ingest.sql` / `deactivate-sms-ingest.sql`.

## 4. Environment variables (names only — see `.env.example`)

**SMS** (all unset):
- `NRR_SMS_ENABLED`, `NRR_SMS_MAKE_ENABLED`, `NRR_SMS_SEND_ENABLED`
- `NRR_MAKE_SMS_SEND_WEBHOOK_URL`, `NRR_SMS_DEVICE_ID`
- `NRR_SMS_BATCH_SIZE`, `NRR_SMS_DAILY_LIMIT`, `NRR_SMS_DEVICE_DAILY_LIMIT`, `NRR_SMS_QUIET_START`, `NRR_SMS_QUIET_END`
- `NRR_SMS_INBOUND_ENABLED`, `NRR_SMS_SIGNING_SECRET`, `NRR_SMS_DB_SECRET`

**Atlas** (all unset): `NRR_ATLAS_MAKE_ENABLED`, `NRR_MAKE_ATLAS_WEBHOOK_URL`, `NRR_ATLAS_ENDPOINTS_ENABLED`.

**Unchanged:** `NRR_CAMPAIGN_SENDING_ENABLED` stays unset/false.

## 5. Make scenario requirements (scenarios NOT modified)

**NRR 07 SMS Campaign Sender (9285739)**

Receives the request below:

```json
{
  "request_id": "...",
  "batch_id": "...",
  "client_id": "...",
  "campaign_id": "...",
  "provider": "textbee",
  "approved": true,
  "send_enabled": false,
  "simulation": true,
  "device_id": "...",
  "recipient_count": 1,
  "messages": [{ "customer_id": "...", "phone_number": "+447700900123", "message": "..." }]
}
```

It must answer with JSON echoing `request_id`, a `status` and `simulation`:
- `status` is one of `simulated`, `accepted`, `rejected`, `disabled` or `failed`. Anything else is treated as uncertain.
- Optionally include `accepted_count` and `messages[{customer_id, status, provider_message_id}]`.
- It must **not** send when `simulation` is true or `send_enabled` is false.
- A response with `simulation:false` to a simulation request is recorded as uncertain.

**NRR 08 Incoming SMS Replies (9285766)**
- POST signed JSON `{message_id, device_id, sender, body, received_at}` to `/api/sms/inbound`.
- **This shape is provisional and must be confirmed before live capture.**
- Source-side filtering on the phone or in Make is required before activation, so that personal messages and OTPs never leave the device.

**NRR 09 SMS Delivery Monitoring (9285792)**
- POST `{event_id, provider_message_id | message_id, status, occurred_at}` to `/api/sms/delivery`.

**NRR 09B Device Health (9292507)**
- POST `{check_id, device_id, observed_at, online, battery_percent, charging, connectivity, signal_bars, sending_available, pending_messages, failed_last_hour, check_kind}` to `/api/sms/device-health`.
- Send one every 12 h, plus a `pre_send` check before live batches.

**Signing for all three:** header `x-nrr-signature: v1=<hmac-sha256 hex of "<ts>.<raw body>">` with `NRR_SMS_SIGNING_SECRET`, plus header `x-nrr-timestamp` (unix seconds, ±5 min).

**NRR 10 Atlas (9299508; 10A 9299656, 10B 9300234, 10C 9300568, 10D 9300759)**
- Receives the Atlas input contract: `request_id`, `conversation_id`, `operator_id`, `client_id`, `campaign_id`, `customer_id`, `request_type`, `message`, `simulation_mode`.
- Must return the output contract: `request_id`, `conversation_id`, `client_id`, `summary`, `analysis`, `recommendations`, `opportunities`, `suggested_actions`, `suggested_message`, `priority`, `supporting_evidence`, `missing_information`, `requires_human_review`, `warnings`, `financials`.
- Money is given as `{kind, amount_minor (int|null), unit:"GBP_minor"}`.
- Invalid answers fall back to the built-in rules.
- Sub-scenarios 10A–10D are expected to read `/api/atlas/*`, which still needs a signed machine-access mode before they can.

**Naming note:** `docs/nrr07-brevo-cleanup-contract.md` describes an earlier, never-built "NRR 07 Brevo clean-up" idea (`MAKE_NRR07_WEBHOOK_URL`). The live Make NRR 07 is the SMS sender. The clean-up contract should be renumbered if it is ever built.

## 6. Deployment sequence (when the owner approves — not done)

1. Back up the live database. Supabase Free has no platform backups, so use the restore-rehearsal method used before.
2. Apply the four migrations in order to Production. Verify them with the advisors and the SQL suites against a local copy first.
3. Merge the branch into the Production branch. Vercel deploys. All switches stay unset, so behaviour is unchanged apart from the new screens.
4. Register the Textbee device on `/sms-health`. Leave it unauthorised.
5. Confirm the NRR 08 payload. Add source-side filtering. Set `NRR_SMS_SIGNING_SECRET` and `NRR_SMS_DB_SECRET`. Run `activate-sms-ingest.sql`. Set `NRR_SMS_INBOUND_ENABLED=true`. Verify device health arrives.
6. Simulation end-to-end:
   - Set `NRR_SMS_ENABLED=true`, then `NRR_SMS_MAKE_ENABLED=true` with the NRR 07 URL.
   - Run test-mode campaigns to the team's own numbers (recorded as customers with consent evidence) while NRR 07 stays in simulation.
7. Live SMS only after written authorisation:
   - Turn on the per-client SMS switch and authorise the device.
   - Set `NRR_SMS_SEND_ENABLED=true`, starting with a test-mode campaign.
8. Atlas Make adapter: set `NRR_ATLAS_MAKE_ENABLED=true` and the URL once NRR 10 returns the contract.

## 7. Remaining work and limitations

**SMS**
- **No live SMS has been sent or received.** The Make adapters are tested against mocked responses only.
- Per-message delivery needs NRR 07 to return `provider_message_id`s. Until then, delivery events can only match by NRR `message_id`.
- `NRR_SMS_DEVICE_DAILY_LIMIT` is read but not yet enforced across clients in the database: the per-client daily limit is. Scheduled sending is stored (`scheduled_for`) and respected (a batch can't run early), but there is no automatic scheduler — a person runs each batch.
- Device health shows only what NRR 09B reports. Battery and connectivity stay "Unknown" until it does.
- Per-client SMS settings (enable, limits, sender label) exist in the database but have no settings screen yet.

**Inbox**
- Outbound replies from the inbox are not available (interface notes only).
- Automatic AI classification into the 14 classes needs NRR 04 to return `classification`. Today the classification is set by a person, or by the SMS rules (STOP, ambiguous opt-out, safety).

**Atlas**
- Free-text questions get a generic built-in answer until NRR 10 is connected.
- Machine (signed) access to `/api/atlas/*` for Make isn't implemented yet.

**Phase 8 (architecture only, no screens):**
- Lost-quote recovery: the `nrr_quotations` table and Atlas quotation facts exist.
- Fill My Diary: next-service facts and the Atlas quick action exist.
- Revenue/commission: existing, with the seven Atlas money kinds.
- Predictive reactivation, audits, cross-selling (Atlas rule-based groups only) and AI conversations: nothing beyond what's listed.
- None of these has a production screen showing fictional results.
