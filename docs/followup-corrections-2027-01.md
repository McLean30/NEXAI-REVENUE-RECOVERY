# Follow-up corrections and deployment (January 2027)

Migration `20270103120000_nrr_followup_corrections`. Applied to Production on 1 January 2027 after a backup to `nrr_backup_20270102`.

Follow-up dispatch and automatic mode are still **off**, and so is individual campaign sending. Nothing was sent to anyone.

## 1. Root cause: "0 eligible" straight after the original send

The follow-up audience ran the customer through the normal contact protections. Those protections read the customer's "last emailed" date, and the **original campaign itself** had just set that date. So every recipient hit:

- the 14-day email cooldown (`email_cooldown`); and
- the 3-day any-channel rule (`recent_contact`).

A follow-up could therefore never have an audience inside its own window. The same check ran again at evaluation, claim and dispatch, so fixing the audience alone would not have been enough.

## 2. What changed

### Cooldowns (narrow, not a bypass)

`nrr_private.contact_protections` takes an optional 4th argument: the follow-up sequence. When it is given:

- The original campaign's own send does **not** start a cooldown against that sequence.
- The sequence's own steps don't start one either.
- **Every other message still does.** That means other campaigns, other sequences, other SMS, and dates imported or recorded more than 5 minutes away from the sequence's own send.
- The client's frequency limits (30 and 90 days) count the **whole sequence, original included**.

Every other caller still passes 3 arguments, so their rules are exactly as before.

- The same 4-argument check runs at all five points: audience review, enrolment (approval), evaluation, claim and final dispatch.
- Suppressions, consent, opt-outs, complaints, safety, declines, appointments, campaign conflicts, duplicates, emergency stops, quiet hours and the 48-hour gap are unchanged.

A customer blocked only by **another** message's cooldown is enrolled but **held**. The dashboard says "Temporarily held: Emailed by another campaign or message in the last 14 days (until …)". The customer is rechecked at every step, and the step goes out once the cooldown ends.

### Timing

New sequences time each step **from the original send**:

- Day 0 is the original, Day 4 is the first follow-up and Day 8 is the final one.
- At most 2 follow-ups by default, all configurable.
- Each step must be due later than the one before.

Existing sequences keep their old timing ("after the previous step") until someone edits them and picks the new one. Nothing was changed silently.

A step due in UK quiet hours (20:00–09:00) waits for the next permitted time. The customer list shows that time.

### Contact policy before approval

`nrr_private.followup_policy` counts the original plus each step against the client's 30- and 90-day limits, and checks every step falls inside "Stop after".

- If the sequence doesn't fit, the page explains why and **approval is refused**. It is never overridden.
- The fix is to remove a step or change the client's policy first.

Nexai Digital currently has no monthly limit, so a 3-message sequence fits.

### Stopping

Each of these stops the remaining steps, checked again at claim and at dispatch:

- an email or SMS reply;
- an unsubscribe or SMS STOP;
- a suppression;
- the customer becoming ineligible;
- "Stop follow-ups" on the customer.

**Race:** if a reply or stop is recorded while an email is with Brevo, recording Brevo's answer no longer restarts the sequence. The stop stays.

**Limitation:** if Brevo had already accepted that email, it may still arrive. Nothing can recall it.

A failed or uncertain send is held for review and never retried automatically.

### Sending (email)

Follow-up email goes by Brevo transactional send, one message per customer. It is never a bulk Brevo campaign.

The server sends only from the client's **registered sender** (`nrr_clients.sender_email`), and holds the step without sending if:

- no sender is registered;
- the step's sender differs from it;
- Brevo doesn't list the sender as active;
- Brevo has the recipient blacklisted (unsubscribed).

Each message has the client-tagged Reply-To, the unsubscribe link and the Brevo message ID. No Nexai address is hard-coded.

### Personalisation

Follow-ups use the **same personalisation basis as the original campaign** (completed service, quotation, service due…).

Available placeholders:

- `{{first_name}}`, `{{business_name}}`;
- `{{history_sentence}}`, `{{history_description}}`, `{{history_when}}`;
- `{{previous_service}}`, `{{next_service_due}}`, `{{next_service_when}}`;
- `{{quote_reference}}`.

- Approval is refused if a step doesn't use the history placeholder that basis needs.
- A customer whose verified facts can't fill the text is held. Nothing is invented.
- New sequences start with better default Day 4 and Day 8 templates for each basis.
- The preview shows the exact text each customer would receive.

### Dashboard (desktop and mobile)

The sequence page has a **Where everyone stands** grid:

- originally sent, responded, opted out, excluded (other reasons);
- eligible, waiting (not due), due now, held;
- first follow-up sent, final follow-up sent;
- failed or uncertain, completed, stopped;
- next scheduled, and simulated.

Each figure has a short explanation.

- The policy check sits above **Approve**.
- In manual mode, once live dispatch is switched on, each due customer has **Send step N now**. The button is disabled during quiet hours.
- Sent individual campaigns now show **SENT** with the time, not "draft". The same applies to SENDING, SEND OUTCOME TO CHECK and SEND FAILED — NOTHING SENT.

## 3. Files and functions

**Database** (`supabase/migrations/20270103120000_nrr_followup_corrections.sql`; rollback `supabase/rollbacks/20270103120000_nrr_followup_corrections.rollback.sql`):

- New:
  - `nrr_private.contact_protections(uuid, uuid, uuid, uuid)`, which replaces the 3-argument version;
  - `nrr_private.followup_step_due`;
  - `nrr_private.followup_policy`.
- Replaced:
  - `nrr_private.followup_audience`, `nrr_private.followup_check`;
  - `nrr_followup_audience`, which adds `held` and `policy`;
  - `nrr_followup_sequence_save`, `nrr_followup_approve`, `nrr_followup_claim`;
  - `nrr_followup_service_due`, which also rechecks held customers;
  - `nrr_followup_dispatch_begin`, which returns the registered sender;
  - `nrr_followup_dispatch_finish`.
- The old definitions are kept in `nrr_private.replaced_functions`. No rows were changed, and RLS and grants are as before.

**App:**

- `src/lib/live/dispatch.ts`: `followupSender` and `senderAddress`; dispatch holds on sender or opt-out problems.
- `src/lib/followups/templates.ts` (new): defaults, templates, quiet-hours time and the breakdown.
- `src/lib/actions/conversations.ts`:
  - timing and order checks;
  - the history-placeholder check at approval;
  - `sendFollowupStepLiveAction`.
- `src/lib/data/conversations.ts`.
- `src/components/followups/sequence-editor.tsx`, `src/components/followups/sequence-detail.tsx`.
- `src/app/(app)/campaign-studio/follow-ups/page.tsx` and `[id]/page.tsx`.
- `src/components/campaigns/demo-campaign-studio.tsx`: `campaignStatusLabel`.
- `src/lib/data/workflow-mappers.ts`, `src/lib/data/demo-campaign-store.ts`.

**Tests:**

- `scripts/db/nrr-followup-timing-test.sql` (new, 40 checks).
- `tests/followup-strategy.test.ts` (new).
- `tests/live-integration.test.ts`: simulated Brevo; sender and opt-out holds; failed and uncertain.
- `scripts/db/nrr-followup-e2e-test.sql`: step 2 is now timed from the original.
- `scripts/db/nrr-followups-test.sql`: pinned to the old timing so it is still covered.

## 4. Tests run (local, simulated providers, fictional data)

| Check | Result |
|---|---|
| All database suites (`scripts/db/verify-migrations.sh`, 36 suites incl. new timing suite 40/40) | pass, 0 failed |
| Rollback rehearsal (`scripts/db/rehearse-rollbacks.sh`) | pass, 78 checks |
| Unit tests (vitest) | 1341 passed, 16 skipped (need a local DB) |
| Typecheck, lint, production build | pass |
| Browser: follow-ups desktop + iPhone (26 checks), routes (20), main journey (27/29; the 2 misses are `/dashboard` and `/follow-ups`, which are not real routes) | pass |

The timing suite covers:

- Day 0, 3, 4 and 8;
- a reply by email or SMS, unsubscribe, SMS STOP, ineligibility and manual stop;
- a reply during dispatch, and an unsubscribe between claim and dispatch;
- timeout leading to an uncertain outcome and a hold;
- quiet hours;
- the unrelated cooldown still applying, and client isolation;
- the policy limit refusing approval, expiry, and step order;
- legacy sequences unchanged;
- the emergency stop;
- a held customer rechecked, repeated runs, and no duplicate sends.

## 5. Production deployment

- Backup: `nrr_backup_20270102`, with RLS on and no access for app roles. It holds function definitions and the follow-up, campaign, send, contact-date and touch tables.
- Migration applied verbatim in one transaction and recorded in `supabase_migrations.schema_migrations`.
- The fingerprints (md5 of `pg_get_functiondef`) of all 12 new or replaced functions on Production equal a fresh local build.
- 10 replaced definitions were saved, and the 3-argument function is gone.
- Row counts are unchanged: 1 sequence, 1 step, 0 enrolments, 0 attempts, 4 campaigns, 1 recipient send, 2 touches.
- `followup_config`: `dispatch_enabled = false`, `auto_mode_enabled = false`.
- Test sequence `fbd61d08-…`:
  - audience is **1 eligible** (it was 0);
  - policy is OK;
  - still a draft with its old timing and one Day 1 step, and no history placeholder, so approval will ask for one.

## 6. What ChatGPT needs to do

### Make: NRR 11S (scenario 9550809), leave inactive

The HTTP module should be exactly this:

- `POST https://nexai-revenue-recovery.vercel.app/api/internal/followups/dispatch`
- Header `Authorization: Bearer <NRR_INTERNAL_API_SECRET>`; header `Content-Type: application/json`
- Body `{}`; timeout 90 s; **no retries**; schedule every 15 minutes.

Expected reply while the switches are off: 200, with the worker reporting it did nothing.

Switch the scenario on **only** after the manual retest below has passed and automatic mode is wanted. No other Make scenario changes.

### Vercel (both projects: nexai-revenue-recovery and nexairr)

- `NRR_FOLLOWUP_DISPATCH_ENABLED`: leave off until the retest, set it to `true` for the retest, then redeploy.
- `NRR_INTERNAL_API_SECRET`, `BREVO_API_KEY`, `NRR_PUBLIC_BASE_URL`, `NRR_UNSUBSCRIBE_SECRET` and `NRR_REPLY_CAPTURE_ADDRESS`: existing, no change.

### Database switches (Supabase SQL editor)

- On for the retest: `update nrr_private.followup_config set dispatch_enabled = true;` Leave `auto_mode_enabled` false, because the retest is manual.
- Off again afterwards: `update nrr_private.followup_config set dispatch_enabled = false, auto_mode_enabled = false;`

## 7. Live retest (recipient `k99676023@gmail.com` only)

1. Open **Campaign Studio → Follow-ups → NRR internal follow-up delivery test**. It is still a draft, so it can be edited. Nothing is re-sent, and the original's delivery record stays as it is.
2. Edit it:
   - Timing: **Days after the original send**. Maximum follow-ups: **2**.
   - Step 1 on Day 4 and step 2 on Day 8, or the defaults. Both must include `{{history_sentence}}` (the original's basis is *completed service*).
   - Save.

   The original was sent at 20:20 UK on 1 January. So Day 4 falls in quiet hours and is sendable from **09:00 on 6 January**. Day 8 is sendable from **09:00 on 10 January**.
3. Check the preview. It should show:
   - **From:** Nexai Digital <info@nexai-digital.com>;
   - the tagged Reply-To;
   - real history text.

   The audience should be 1 eligible, with a policy line such as "3 messages in 30 days".
4. **Approve**, then **Activate**. The mode stays **manual**.
5. Turn on `NRR_FOLLOWUP_DISPATCH_ENABLED` (Vercel, then redeploy) and `followup_config.dispatch_enabled` (database).
6. On or after the due time, press **Send step 1 now** on the customer. Then confirm:
   - the attempt shows *accepted* with a Brevo message ID;
   - Gmail receives it from the registered sender, with Reply-To and an unsubscribe link;
   - the customer's next step shows Day 8.
7. **Stop test:** reply to that email from Gmail. Once NRR 04/06 records the reply:
   - the customer shows **Stopped: Customer responded**;
   - step 2 can't be sent.
8. Switch both dispatch settings off again.

Note: a direct reply sent to the same customer in the previous 72 hours holds the follow-up ("A direct reply is in progress or was sent recently"). That is intended.

## 8. Verified where

| | Local | Production |
|---|---|---|
| Cooldown fix, timing, policy, stops, races | yes (DB suites) | functions match byte-for-byte; audience 0 → 1 eligible (read-only check) |
| Dispatch sender and opt-out checks | yes (simulated Brevo) | not run (dispatch off) |
| Dashboard, desktop and mobile | yes (browser tests) | deploy checked (status and page load) |
| Real Brevo send, Gmail delivery, reply stop | no | **needs the provider retest above (ChatGPT)** |

## 9. Limitations

- An email Brevo has already accepted can't be recalled if the customer replies a moment later.
- In this version the sequence's own steps are exempt from the email cooldown between each other. That is what the client approves, and the 48-hour gap and frequency limits still apply.
- Follow-up timing is in whole days. Quiet hours are whole UK hours.
- Automatic mode needs both `auto_mode_enabled` and the NRR 11S schedule. Both are off.

## 10. Rollback

1. Switch dispatch off.
2. Run `supabase/rollbacks/20270103120000_nrr_followup_corrections.rollback.sql`. It restores the 10 saved definitions and drops the two helpers.
3. Delete the `schema_migrations` row `20270103120000`.
4. Redeploy the previous commit (`6be463a`).
