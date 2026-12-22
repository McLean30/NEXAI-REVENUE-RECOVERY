# Environment variable checklist, by integration (names only, never values)

**How this was audited:** every `process.env` name the code reads (64), checked against the definitive reference (`docs/live-integration.md` §1).

**Where values are set:** Vercel → Project → Settings → Environment Variables. Values are never committed, pasted into chat or written into Make notes.

**What "exists" means here:** the dashboard can't read Vercel's settings from this environment, so "exists" is inferred from features that already work in Production. **Confirm each in Vercel.** ChatGPT reports `BREVO_API_KEY` missing from **Preview**.

**Column key:**
- **Have:** should already exist in Production because the feature works there.
- **Generate:** a random secret, created once. Use `openssl rand -base64 48 | tr -d '/+=' | cut -c1-64`; never reuse one value for two names.
- **Owner:** a value from a provider account or a business decision.
- **Switch:** `true` only at that integration's commissioning step. Leave it unset until then.

**Scope rule:**
- Production values stay as they are.
- The Preview gets only what the test option in `01-safe-testing.md` needs.
- **Never put the capture settings in Preview.**

## 1. Core (dashboard, sign-in)

| Variable | Status | Notes |
| --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Have | Point at the staging project for Preview only, if option B is used. |
| `NRR_OWNER_EMAIL` | Have | |
| `NRR_LOGIN_THROTTLE_SECRET` | Have | |
| `NRR_DEMO_MODE`, `NRR_DEMO_ACCESS_PASSWORD` | must be **unset** | demo only |
| `NRR_TEST_ALLOW_LOCAL_WEBHOOK` | must be **unset** | local tests only |

## 2. Email capture and replies (NRR 06 capture, NRR 04 classification, NRR 13 Microsoft 365 replies)

| Variable | Status | Notes |
| --- | --- | --- |
| `NRR_INBOUND_REPLIES_ENABLED`, `NRR_INBOUND_DB_SECRET`, `NRR_INBOUND_SIGNING_SECRET`, `NRR_RELAY_API_KEY`, `NRR_REPLY_CAPTURE_ADDRESS` | Have (Production) | **Leave exactly as they are. Never copy them to Preview.** |
| `MAKE_NRR04_WEBHOOK_URL` | Have | classification |
| `NRR_M365_MAILBOX`, `NRR_M365_REPLY_TO` | Owner | the existing Nexai mailbox |
| `NRR13_SCENARIO_ID` | default `9340458` | set only if different |
| `NRR_M365_REPLIES_ENABLED` | Switch | |

## 3. Shared service identity (every live adapter)

| Variable | Status | Notes |
| --- | --- | --- |
| `NRR_INTEGRATION_DB_SECRET` | **Generate** | Its sha256 goes in `nrr_private.integration_config` (procedure, step 4). It also powers the unsubscribe page, so it is needed before any promotional email. |
| `NRR_INTERNAL_API_SECRET` | **Generate** | bearer for `/api/internal/*` (follow-up and alert workers, recheck) |
| `MAKE_API_ZONE`, `MAKE_API_TOKEN` | **Owner** (Make) | token scopes `scenarios:run`, `scenarios:read` only |

## 4. Personalised campaigns and bulk campaigns (Brevo)

| Variable | Status | Notes |
| --- | --- | --- |
| `BREVO_API_KEY` | Have (Production). **Missing in Preview** | Add to Preview only if Preview tests use the staging database (option B); otherwise a Preview could send from the shared data. |
| `MAKE_NRR01_WEBHOOK_URL` … `MAKE_NRR05_WEBHOOK_URL`, `MAKE_WEBHOOK_API_KEY`, `MAKE_BREVO_CLEANUP_WEBHOOK_URL` | Have | existing analysis, draft and sync scenarios |
| `NRR_CAMPAIGN_SENDING_ENABLED` | Switch (as today) | bulk sends |
| **`NRR_PUBLIC_BASE_URL`** | **Owner decision: new** | `https://nexai-revenue-recovery.vercel.app`, the **Production** URL. Recipients must be able to open it, and Preview URLs are behind Vercel protection. The `/u/` page must be deployed to Production before the first personalised send. |
| **`NRR_UNSUBSCRIBE_SECRET`** | **Generate: new** | at least 32 characters. Changing it invalidates links already sent; the reply option still works. |
| `NRR_PERSONALISED_CAMPAIGN_EMAIL_ENABLED` | Switch | |

## 5. SMS (NRR 07 send, NRR 08 inbound, NRR 09 receipts, NRR 09C pre-send)

| Variable | Status | Notes |
| --- | --- | --- |
| `NRR_MAKE_SMS_SEND_WEBHOOK_URL` | **Owner** (Make) | NRR 07 webhook, `https://*.make.com` |
| `NRR_SMS_DEVICE_ID` | **Owner** (Textbee) | the authorised device |
| `NRR_SMS_DB_SECRET`, `NRR_SMS_SIGNING_SECRET`, `NRR_SMS_RELAY_API_KEY` | **Generate** | inbound SMS and receipts; the same values go in Make's NRR 08 and NRR 09 |
| `NRR_SMS_BATCH_SIZE` | leave **unset** (= 10) | pilot: at most 10 |
| `NRR_SMS_DAILY_LIMIT`, `NRR_SMS_QUIET_START`, `NRR_SMS_QUIET_END` | optional | defaults apply |
| `NRR_SMS_DEVICE_HEALTH_SCENARIO_ID`, `NRR09C_SCENARIO_ID` | defaults | |
| `NRR_SMS_ENABLED`, `NRR_SMS_MAKE_ENABLED`, `NRR_SMS_SEND_ENABLED`, `NRR_SMS_REPLIES_ENABLED`, `NRR_SMS_INBOUND_ENABLED`, `NRR_PRESEND_CHECK_ENABLED`, `NRR_SMS_AVAILABILITY_CHECK_ENABLED` | Switch | all of the first three are needed for any live text |

## 6. Atlas (NRR 10, assist, tool endpoints)

| Variable | Status | Notes |
| --- | --- | --- |
| `NRR_ATLAS_SCENARIO_ID` | default `9299508` | |
| `NRR_ATLAS_TOOLS_DB_SECRET` | **Generate** | plus its hash, via `scripts/db/activate-atlas-tools.sql` |
| `NRR_ATLAS_MAKE_ENABLED`, `NRR_ATLAS_ASSIST_MAKE_ENABLED`, `NRR_ATLAS_ENDPOINTS_ENABLED` | Switch | |
| `NRR14_DRAFTS_ENABLED`, `NRR14_SCENARIO_ID`, `NRR11B_REVIEW_ENABLED`, `NRR11B_SCENARIO_ID` | Switch, defaults | optional draft helpers |

## 7. Follow-ups, client handovers, notifications

| Variable | Status | Notes |
| --- | --- | --- |
| `NRR_FOLLOWUP_DISPATCH_ENABLED` | Switch | follow-up emails also need §4's unsubscribe settings |
| `NRR_HANDOVER_DELIVERY_ENABLED` | Switch | through NRR 13; needs §2 |
| `NEXT_PUBLIC_VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Have (reply push is live) | |
| `NRR_CONVERSATION_PUSH_ENABLED` | Switch | |

## 8. Opportunity scanning and revenue tracking

No environment variables. These run in the database, and the dashboard's scanner is the source of truth.

The daily jobs are activated only by `scripts/db/scheduling/activate-scheduled-jobs.sql`, which is **not run**, so nothing is scheduled. NRR 12 is advisory and doesn't write records.

## Summary of what is needed before the first live pilot step

- **Generate (7):** `NRR_INTEGRATION_DB_SECRET`, `NRR_INTERNAL_API_SECRET`, `NRR_UNSUBSCRIBE_SECRET`, `NRR_SMS_DB_SECRET`, `NRR_SMS_SIGNING_SECRET`, `NRR_SMS_RELAY_API_KEY`, `NRR_ATLAS_TOOLS_DB_SECRET`.
- **From the owner or providers (6):** `MAKE_API_ZONE`, `MAKE_API_TOKEN`, `NRR_MAKE_SMS_SEND_WEBHOOK_URL`, `NRR_SMS_DEVICE_ID`, `NRR_M365_MAILBOX` (and optionally `NRR_M365_REPLY_TO`), `NRR_PUBLIC_BASE_URL`.
- **Confirm they exist (Production):** core, capture, Brevo, Make NRR 01–05 webhooks, VAPID.
- **Switches:** all stay unset in this stage.
