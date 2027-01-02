# Follow-up strategies: email, SMS and combined (January 2027)

Migration `20270104120000_nrr_followup_sms_strategies`. Applied to Production on 2 January 2027 (UTC), after a backup to `nrr_backup_20270104`.

Follow-up dispatch and automatic mode are still **off**. No email or SMS was sent, no Make scenario or schedule was changed, and the original internal test campaign was not resent.

## 1. What an operator can choose

When a follow-up is created, the editor offers presets that suit the original campaign. Each preset is only a starting point: every step's channel, day, subject and text can be edited before saving. The operator then reviews the result and approves it.

| Original | Preset | Steps (days after the original send) |
|---|---|---|
| Email campaign | **Email only** (default) | Day 4 email, Day 8 email |
| Email campaign | **Email, then SMS** | Day 4 email, Day 8 SMS |
| SMS campaign | **SMS only** | Day 4 SMS, then nothing more |

- The original (Day 0) remains its own separately approved send.
- The follow-up audience is always that original's confirmed recipients:
  - for email: recorded successful sends;
  - for SMS: non-simulated texts with a recorded sent or delivered status.
- Sequences that already exist are not changed. The preset is stored in `settings.strategy` for display only.
- A draft's mode (manual or automatic) can be changed on the sequence page. A change raises the version, so the draft must be approved again (`nrr_followup_set_mode`).
- Each original campaign can have only one approved, active or paused follow-up. Approving a second is refused, and the refusal now explains why.

## 2. Channel rules (database, checked at every stage)

Each step needs the customer's **own permission for that step's channel**. Email permission never counts as SMS permission, and SMS permission never counts as email permission.

- **Permanent reasons** (`nrr_private.followup_channel_state`):
  - no email address, opted out of email, email suppressed, no recorded email permission;
  - no valid mobile number, SMS suppressed (STOP or blocked), no recorded SMS permission.
  
  The sequence **ends for that customer**, with the reason shown: "Not eligible for SMS (…): the SMS step isn't sent, and nothing is sent in its place". No other message is sent instead.
- **Temporary reasons hold** and are rechecked each time:
  - another message's cooldown;
  - frequency limits, which count both channels;
  - a shared number on hold;
  - a recent direct reply;
  - quiet hours (the customer waits).
- **Stop conditions**:
  - A reply on **either** channel stops all remaining steps. An unclear reply holds until a person reviews it.
  - An unsubscribe, email suppression or SMS STOP stops every remaining step for that customer **of that client only**. The stop reason names the channel.
- **Before approval**, an SMS step must contain working STOP wording and name the business (or `{{business_name}}`). The database policy check and the app both enforce this.
- **Texts** go through the client's registered TextBee device (the existing NRR 07 single-SMS path). No contact list is uploaded to TextBee.
- **Provider IDs** are stored on the attempt.
  - "Accepted by the SMS gateway" is the attempt's outcome.
  - Handset delivery reports are recorded separately in `delivery_status`/`delivery_status_at`, via the existing `nrr_sms_record_delivery`. Out-of-order and duplicate reports are ignored.
- **No automatic retry.** A step given to a provider (sent, failed or uncertain) is never retried automatically. Only a step **withdrawn before any provider call** (for example, a provider allowance was reached) may be attempted again once its reason clears. This is enforced by the partial unique index `nrr_followup_attempts_one_live_idx`.
- **Recall.** A message a provider has accepted **cannot be recalled**. If a reply or STOP arrives after acceptance, only later steps are stopped.

## 3. Dashboard (existing editor and sequence page, mobile-first)

**Editor:**
- choice of strategy preset;
- read-only sender, which for SMS is the client's registered phone;
- default text that matches each step's channel;
- live SMS checks: characters, parts, GSM-7 or Unicode, the longest likely personalised length, and problems. Saving is blocked on problems that would stop approval.

**Sequence page:**
- the strategy;
- a timeline showing each step's channel and its due date;
- counts:
  - original recipients, eligible, can get email steps, can get SMS steps;
  - held, excluded (with reasons), waiting, due;
  - emails sent, texts sent (and how many were confirmed delivered), SMS step not sent;
  - responded, stopped, completed;
- a "By channel" panel giving the reason for each exclusion;
- "Exactly what customers receive": the fully rendered messages for up to 3 eligible customers, with SMS character, part and encoding counts. A customer with a missing fact is held. Generic text is never sent in its place;
- each customer's next step, its channel, and its due date, shown separately from the **next automatic run**. The run time comes from `NRR_FOLLOWUP_RUN_HOUR_UK` and defaults to 10:00 UK.

The default SMS texts were shortened so they fit in one part, even with a 30-character business name and service. Example:

> Hi Callum, Glasgow Heating Solutions here. Shall we book your next annual boiler service? Just reply to this text. Reply STOP to opt out.

## 4. Daily scheduler (NRR 11S, scenario 9550809)

- The endpoint is unchanged: `POST /api/internal/followups/dispatch`. One worker sends both Brevo emails and TextBee texts.
- The worker works in rounds:
  - it claims up to 10 due steps (`nrr_followup_service_due`, at most 200 per call, held customers last) and dispatches each one once;
  - it stops after about 25 seconds or when nothing new is due;
  - it reports `backlog: {due_unclaimed, claimed_waiting}` (`nrr_followup_service_backlog`). The status is `partial` if anything is left.
- Nothing is skipped: steps left over simply wait for the next run.
- **If a backlog remains after the 10:00 run**, schedule NRR 11S to run more often within permitted hours, for example hourly from 10:00 to 19:00 UK. The lease, claim keys and never-retry rules make repeat runs safe. This is a Make change for the owner to make; I did not make it.
- **Check the Make timezone** in the organisation or scenario settings. It must be Europe/London, so that "10:00" means 10:00 UK time.

## 5. Changes

- **Commits** (both branches at `54034b7`, deployed to both Vercel projects):
  - `0b74b4c`: database;
  - `f1847c1`: app;
  - `528982b`: SMS campaigns listed as originals (a column-name bug that hid them);
  - `54034b7`: one-part default texts, and an explained one-live-sequence refusal.
- **Database**:
  - `supabase/migrations/20270104120000_nrr_followup_sms_strategies.sql`;
  - rollback `supabase/rollbacks/20270104120000_nrr_followup_sms_strategies.rollback.sql`;
  - test suite `scripts/db/nrr-followup-sms-strategies-test.sql` (71 checks).
- **App**:
  - `src/lib/followups/templates.ts`: presets, SMS templates, next daily run;
  - `src/lib/live/dispatch.ts`: batching and backlog;
  - `src/lib/actions/conversations.ts`;
  - `src/lib/data/conversations.ts`;
  - `src/components/followups/sequence-editor.tsx` and `sequence-detail.tsx`;
  - follow-up pages.
- **Configuration**: `NRR_FOLLOWUP_RUN_HOUR_UK` (Vercel, optional, 0–23) is needed only if NRR 11S's schedule moves away from 10:00. No other configuration changed.

## 6. Verification

**Simulated: local databases and fictional data, no provider contacted.**

- **Migration suites**: `verify-migrations.sh` passed all 37 suites, including the new one (71/71). It covers:
  - the combined audience limited to the original's recipients, and per-channel counts;
  - replies, unsubscribes and STOP on either channel stopping both steps, with no effect on other clients;
  - missing SMS permission or mobile: the step stops and nothing replaces it;
  - allowance-withdrawn re-claim, the SMS dispatch payload, and delivery reports (out of order, duplicate, unknown);
  - frequency limits across both channels;
  - the SMS-only origin;
  - auto mode refused while off, and a mode change invalidating approval;
  - scheduler batches, backlog, lease exclusivity, no duplicates, provider failure never retried, uncertain outcomes left unchanged.
- **Rollback rehearsal**: `rehearse-rollbacks.sh` passed every rollback, with the suites re-run after each.
- **Unit tests**: vitest 1358 passed (16 skipped), including preset, SMS encoding, worker round and time-budget tests.
- **Static checks**: eslint, tsc and `next build` are clean.
- **Browser, local demo**: 34/34 on desktop and iPhone 13. This covers:
  - preset choice and the Day 4 email / Day 8 SMS steps;
  - SMS counts, including Unicode detection;
  - blocked saving without STOP or the business name;
  - the rendered SMS preview, channel counts and timeline;
  - cross-channel confirmation, approval and activation;
  - the SMS-only origin;
  - auto-mode refusal;
  - no horizontal overflow and no page errors.

**Production (database readback, no sending):**

- The backup schema `nrr_backup_20270104` holds:
  - the follow-up sequences, steps, enrolments and attempts;
  - the follow-up config, provider limits and suppressions;
  - the 7 replaced function definitions and the attempt constraints.
- The migration was applied in one transaction and recorded in `schema_migrations`.
- All 10 new or replaced functions match a fresh local build (md5 of `pg_get_functiondef`).
- The old unique constraint was replaced by the partial unique index, and RLS is on.
- **Grants:**
  - `set_mode`: authenticated only;
  - `followup_channel_state`: no API role;
  - `service_backlog`: checks the integration secret first, and anon may execute it only because `service_due` already allowed that.
- Counts are unchanged:
  - 1 sequence, 0 enrolments, 0 attempts;
  - 215 contacts, 30 suppressions, 0 SMS messages;
  - 1 original delivery record.
- `dispatch_enabled` and `auto_mode_enabled` are both **false**.
- Test sequence `fbd61d08…` is unchanged (draft, manual, v1, not modified since 1 January).
- Live site:
  - the sign-in page loads;
  - follow-up pages require sign-in;
  - the dispatch endpoint returns 401 without the secret.

**Not yet verified (real delivery):**

- No real email or SMS was sent by a follow-up.
- No Brevo or TextBee delivery was observed.
- The Make timezone has not been checked.
- These need the controlled live retest below.

## 7. Controlled live retest (for the owner or ChatGPT)

Use only the authorised test recipient `k99676023@gmail.com` and an authorised test mobile that belongs to the tester. Send nothing to real customers.

**Preparation**

1. In Production, create a **new** small original for the Nexai Digital client, with the test contact as the only recipient:
   - email: a new campaign sent to the test address;
   - SMS: a new SMS campaign sent to the test mobile. The test contact must have verified SMS permission with recorded consent evidence.
   
   Don't resend "Nexai internal follow-up test". Sequence `fbd61d08` can be used, or left alone, for the email test.
2. For a same-day test, change a draft's step days to 0 or 1 on a **test sequence only**. Note that timing counts from the original's send.

**Email, then SMS**

3. Create a follow-up for that original and choose **Email, then SMS**. On the sequence page, check the rendered email and SMS, the SMS part count, and "Can get the SMS steps: 1".
4. Tick the cross-channel confirmation, approve, and activate. Keep **manual** mode.
5. Switch on `dispatch_enabled` for the test only. Leave `auto_mode_enabled` off.
6. When step 1 is due, press **Send now (live)** for the test customer.
   - Expect "accepted by Brevo" and a Brevo message ID.
   - Check the inbox.
7. When step 2 is due, send it live.
   - Expect "accepted by the SMS gateway" and a TextBee ID.
   - After the delivery webhook, expect "delivered to the handset".
   - Check the phone.
8. **Stop tests:**
   - Reply to the email: the SMS step must stop ("Customer responded").
   - On a fresh test sequence, text STOP: every remaining step stops, and the number is suppressed for that client only.

**SMS only**

9. From an SMS original, choose **SMS only** (one Day 4 text), then approve, activate and send live as above.

**Automatic mode (optional, last)**

10. Set a test sequence to automatic and re-approve. With the owner's agreement, switch on `auto_mode_enabled`. Trigger NRR 11S once manually in Make and check:
    - its report (`claimed`, `sent`, `backlog`);
    - that nothing was sent twice.

**Afterwards**

11. Switch `dispatch_enabled` and `auto_mode_enabled` back off.
12. Record the outcomes, with message IDs, in the commissioning log.

## 8. Limitations

- An accepted email or text cannot be recalled.
- Texts sent from the TextBee device outside NRR are not counted towards frequency limits or allowances.
- Handset delivery depends on TextBee delivery webhooks reaching NRR. Without them, texts show only "accepted by the SMS gateway".
- SMS part counts on the editor are estimates for the longest likely personalisation. The sequence page shows each customer's exact count.
- A scheduler backlog waits for the next run: see section 4 for the recommended schedule.
