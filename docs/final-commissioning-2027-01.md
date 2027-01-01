# Final production corrections and commissioning (January 2027)

This is the handover for the controlled live provider tests. It covers the
migration `20270102120000_nrr_final_corrections`, with rollback
`supabase/rollbacks/20270102120000_nrr_final_corrections.rollback.sql`.

Safety state:

- **No real email or SMS was sent while making these corrections.**
- Individual campaign sending and follow-up dispatch stay **switched off**.
- ChatGPT runs the live provider tests below.

## 1. Root cause: "Send next batch" did nothing

The test campaign was "Nexai internal follow-up test" (`fe27a985-…`):

- delivery: individually personalised;
- basis: completed service;
- approved for 1 recipient.

What happened:

1. `sendIndividualBatchAction` read the **campaign's** `sender_email` and `reply_to` columns.
2. Those columns belong to the *Brevo campaign* route. Only `nrr_record_live_brevo_draft` fills them, so in individual mode they are always empty. On Production both were `null`.
3. The action therefore returned "The campaign has no verified sender and reply-to address yet." **before claiming anyone**.
4. This matches what was observed: the send row stayed `approved`, with `claimed_at`, `finished_at` and `provider_message_id` all null.
5. The blocker list on the page didn't include this condition. So the button showed, and the only feedback was a short toast.

The client already had everything needed:

- a registered sender (`Nexai Digital <info@nexai-digital.com>`);
- an active reply mailbox with its route token;
- a campaign reply reference.

## 2. Corrections

### Individual personalised emails

- **Sender:**
  - comes from the **client's registered sender** (client page → Campaign sender);
  - is checked in Brevo (`GET /senders`) as an active, verified sender before anyone is claimed.
- **Reply-To:**
  - is built from the client's **single active reply mailbox** (`replyToFor`);
  - direct mode gives `local+<route token>-nrr-<campaign ref>@domain`, otherwise `local+nrr-<ref>@domain`.
- **The approval covers sender and Reply-To** (fingerprint `nrr-individual-v2`):
  - changing either withdraws the approval;
  - **the existing approval of the test campaign is no longer current**, so it must be approved again (checklist step 3).
- **The page shows the same checks the send applies:**
  - From and Replies go to;
  - every blocker in plain words;
  - each recipient's outcome and its reason.
- **Batch results say why:** accepted, to check, failed, not sent and returned to the queue, each with its reason.
- **Campaign status settles:** once every recipient has an outcome (`nrr_private.personal_email_settle`):
  - ≥1 accepted or confirmed sent → the campaign is **sent**:
    - `sent_at` is the first accepted email;
    - `recipient_count` is the number of emails sent;
    - reports, quotation recovery and follow-ups then see it;
  - only uncertain outcomes → the campaign is **uncertain**;
  - nothing sent → the campaign stays unsent. It is never marked "failed", so it can still be fixed and approved again.
- **Interrupted batches** (a claim older than 15 minutes with no result):
  - become **uncertain** with a reason and are never resent;
  - the owner checks Brevo's logs and clicks **It was sent / It wasn't sent**;
  - this reconcile control is new: before, nothing in the UI could reconcile.
- **Duplicates are prevented by the database:** each recipient is claimed once.
  - A second click, tab or batch claims nobody twice.
  - A late provider answer changes nothing.
- **Unchanged:** consent, suppressions, Brevo blocklist and opt-out, cooldowns, client isolation, the emergency stop and both switches.

### Personalisation from real history

- **A history-based campaign must use the history.** A completed-service or quotation campaign whose text has no history placeholder is refused, with the reason, at preview, approval and send. It is never silently sent as a first-name-only message.
- **Next service due:**
  - New `{{next_service_due}}` (for example "14 January 2027") and `{{next_service_when}}` ("is due this month", "was due in November 2026").
  - They come only from recorded facts:
    - the customer's recorded `next_service_due` for the same service; or
    - the recorded service date plus the client's **own approved** catalogue interval.
  - With no recorded date or interval there is no due date, and the customer is held with the reason.
- **Operators see every placeholder** on the preview page, with what it means and whether it works with the chosen requirement.
- **Unchanged:**
  - customers missing a fact are excluded and listed with the reason;
  - changing the message withdraws the approval;
  - client isolation (the catalogue used is always the client's own).

### Reply routing for every client

- New secret-gated lookup `nrr_service_reply_routing(secret, client, campaign, sequence)`. It returns the client's one active mailbox, its route token and the campaign's reply reference (for a follow-up, the reference of the campaign it follows).
- **NRR 13 replies:** `reply_to` is the client's tagged address from that lookup, instead of the one server-wide `NRR_M365_REPLY_TO`. New fields:
  - `client_reply_address`;
  - `expected_recipients`.
- **Follow-up emails** now carry the client's tagged Reply-To. It used to be `null`, so replies to follow-ups could not be routed.
- A client with no active mailbox, or more than one: the reply or follow-up is **not sent** (held with the reason). Replies can never be routed to the wrong client.

## 3. Tests

| Suite | Result |
|---|---|
| TypeScript, ESLint | pass |
| Unit (vitest) | 1330 passed, 16 skipped. New: `tests/final-corrections.test.ts` (15); updated dispatch and fingerprint tests |
| Database (local PostgreSQL 17, all migrations) | 35 suites pass, including the new `nrr-final-corrections-test.sql` (39 checks) and `nrr-followup-e2e-test.sql` (38 checks) |
| Rollback rehearsal | all 24 rollbacks apply; the suites pass again on the restored functions |
| Production build | pass |
| Browser, local demo (fictional data), desktop and iPhone 13 | 27/27 on the approval workflow, plus 20/20 page checks; no page errors, no horizontal overflow |

### What the browser tests show

1. No sender and no mailbox are named as blockers, and there is no approve or send button.
2. After registering them, the From and tagged Reply-To are shown.
3. Approving for the count shown works.
4. After approval, only the send switches remain as blockers.
5. Nothing was sent.
6. Changing the sender withdraws the approval.
7. A history campaign without history placeholders is explained and can't be approved.
8. Rendered samples use the recorded service.

### Follow-up scenarios (local database)

Covered, from an individually personalised campaign with dispatch switched on **inside the rolled-back test only**:

- initial send settled as sent;
- sequence created, approved and activated;
- responder excluded from the audience;
- no response: the step is dispatched, personalised, to a single recipient;
- a reply after the first follow-up stops the next step;
- unsubscribe stops;
- SMS STOP stops (`followups_stopped`, as set by inbound STOP capture, which `nrr-sms-foundations-test` covers);
- a customer who becomes ineligible is stopped;
- another campaign the same day holds the customer under cooldown;
- provider failure: held;
- provider timeout: uncertain, held, never retried;
- the same click is the same claim; a second claim is refused;
- the dispatch begin is one-shot; a late result changes nothing;
- emergency stop: the scheduler claims nothing and steps wait;
- quiet hours: wait;
- too soon after the previous follow-up: hold;
- manual sequences are never claimed by the scheduler;
- automatic mode claims once, and a repeated run claims nothing new;
- one worker holds the lease at a time;
- another client is untouched.

### Failures and limitations

- **Two older database checks started failing on 1 January 2027.** Their fixtures were pinned to December 2026, which is now a closed month. They failed identically without this migration. Both were made relative to today, with the same assertions.
- **Not tested: live Brevo, Microsoft 365 or Make calls.** No provider was called. Provider answers were simulated in unit tests only.
- **Test data size:** the demo has 114 fictional customers. The 200-customer fictional import dataset was not re-imported for this pass. Personalisation on it is covered by the existing import-performance suite.
- **Quotation recovery:** when a campaign is marked sent, quotations linked to it move to "contacted". This is the same rule as Brevo campaigns, including for a recipient whose email was withdrawn.

## 4. Commit and deploy

- Commit `2083cb6` and later, on `claude/nrr-multichannel-foundations`.
- Fast-forwarded to `claude/happy-johnson-sl6po5`, which Production deploys.
- The Vercel status and the Production migration verification are in the final report.

## 5. Database changes (20270102120000)

- `nrr_campaigns_send_complete` now also allows `sent`/`uncertain` for an **approved individually personalised** campaign.
- New `nrr_private.personal_email_settle(uuid)`: no API access.
- Replaced functions (previous definitions kept in `nrr_private.replaced_functions`, restored by the rollback):
  - `nrr_personal_email_claim`: stale claims → uncertain; reports `interrupted`;
  - `nrr_personal_email_finish`, `nrr_personal_email_reconcile`: campaign-then-recipient locking; call settle;
  - `nrr_private.personalisation_context`: `history.next_due` and `next_due_source`.
- New `public.nrr_service_reply_routing(text, uuid, uuid, uuid)`:
  - secret-gated;
  - granted to `anon` only where the other service functions already are;
  - not callable by signed-in staff.
- No table rows are changed by the migration. RLS is unchanged.

## 6. Make changes (ChatGPT)

### NRR 13: Microsoft 365 Customer Reply (9340458), modules 2 and 14

The dashboard now sends per-client routing with every request:

```json
{
  "mailbox": "info@nexai-digital.com",
  "reply_to": "info+<client route token>-nrr-<campaign ref>@nexai-digital.com",
  "client_reply_address": "info@nexai-digital.com",
  "expected_recipients": ["info@nexai-digital.com", "info+<client route token>-nrr-<campaign ref>@nexai-digital.com"]
}
```

- `reply_to` and `expected_recipients` can be the plain address when the client's mailbox isn't the capture inbox, or when the conversation has no campaign reference.
- `mailbox` is still `NRR_M365_MAILBOX`, the mailbox Microsoft 365 sends from, so nothing changes in the Graph connection.

**Module 2 (recipient/alias check):** replace the temporary Nexai-specific alias fallback with a rule that works for every client:

- Normalise an address by lower-casing it and removing everything from `+` to `@` in the local part.
- Accept the original message when the normalised address it was sent to equals the normalised `mailbox`, or the normalised `client_reply_address`.
- Or, equivalently, accept it when the address appears in `expected_recipients`.
- Remove any hard-coded `info+…@nexai-digital.com` value or Nexai-only branch.

**Module 14 (send/reply):**

- Set the reply's Reply-To from the request's `reply_to` when it is not null, instead of a fixed address.
- Keep replying in-thread to `message_id` (Graph `createReply`/`reply`).
- Keep answering `original_not_found` with `sent_count: 0` when the original is missing.

**Expected outputs (unchanged):**

- `request_id`, `status` (`sent`);
- `simulation: false`, `sent_count: 1`;
- `provider_message_id`, `internet_message_id`.

### NRR 04: inbound capture (unchanged contract)

- Keep sending the original **To, Cc, Delivered-To / X-Original-To** in `recipients`.
- The dashboard reads the route token from `+<token>` or `+<token>-nrr-<ref>`, and the campaign from `NRR-<ref>` or `+nrr-<ref>`.
- If NRR 04 has a Nexai-specific alias mapping that injects a fixed `route_token`, remove it once the module 2 and 14 changes are in. The token now arrives in the address the customer replies to.

### Scheduler for follow-ups (new scenario, e.g. "NRR 11S")

**No scheduler existed:** pg_cron is not installed, there is no Vercel cron, and nothing calls the worker endpoint.

Create a **scheduled** Make scenario, every 15 minutes, with one HTTP module:

- `POST https://nexai-revenue-recovery.vercel.app/api/internal/followups/dispatch`
- Header: `Authorization: Bearer <NRR_INTERNAL_API_SECRET>`
- Body: `{}`
- Timeout: 90 s.
- **No retries:** a retry could overlap. The worker's lease already skips overlapping runs.

Expected 200 JSON:

```json
{ "acquired": true, "claimed": 0, "dispatched": 0, "blocked": 0, "failed": 0, "uncertain": 0, "errors": [] }
```

- While the switches are off, the worker does nothing and reports that.
- **Leave this scenario OFF** until checklist step 9.
- Do not schedule NRR 11 (9302081).

No other Make scenario needs changes.

## 7. Environment variables and switches (names only)

| Setting | Where | Needed for | Now |
|---|---|---|---|
| `NRR_PERSONALISED_CAMPAIGN_EMAIL_ENABLED` | Vercel | individual sends | leave as is until the test |
| `nrr_private.personal_email_config.enabled` | database | individual sends | **false** |
| `BREVO_API_KEY`, `NRR_PUBLIC_BASE_URL`, `NRR_UNSUBSCRIBE_SECRET` | Vercel | individual sends, follow-up email | existing |
| `NRR_REPLY_CAPTURE_ADDRESS` | Vercel | the direct-mode tagged Reply-To (must equal the client's mailbox for the `+token` form) | existing |
| `NRR_M365_MAILBOX` | Vercel | NRR 13 sending mailbox | existing |
| `NRR_M365_REPLY_TO` | Vercel | **no longer used** for customer replies (kept for rollback) | existing |
| `NRR_FOLLOWUP_DISPATCH_ENABLED` | Vercel | follow-up dispatch | off |
| `nrr_private.followup_config.dispatch_enabled`, `.auto_mode_enabled` | database | follow-up dispatch or automatic mode | **false / false** |
| `NRR_INTERNAL_API_SECRET` | Vercel and Make (NRR 11S) | scheduler | existing |

## 8. Live test checklist (ChatGPT)

1. **Live replies first.** Reply from a conversation to an internal test customer. Confirm in Sent Items:
   - the email is in-thread;
   - Reply-To is `info+<token>…@nexai-digital.com`.
   Then reply from the customer mailbox and confirm it lands in **Replies & Leads** for Nexai Digital.
   If the Reply-To is missing or wrong, stop: apply the module 14 change.
2. Apply the NRR 13 module 2 and 14 changes, then repeat step 1.
3. Open **Campaign Studio → Nexai internal follow-up test → Personalised message preview**. Check:
   - **From:** Nexai Digital <info@nexai-digital.com>;
   - **Replies go to:** `info+…-nrr-962ead3ad4da@nexai-digital.com`.
4. The campaign's text uses no history placeholder while its requirement is *completed service*, so the page will say it can't be approved. Fix it one of two ways:
   - add `{{history_sentence}}` to the text; or
   - change the requirement to *First name only*.
   Then click **Approve 1 individual email**.
5. Set `personal_email_config.enabled = true`, with the Vercel switch on.
6. Click **Send next batch (1)**.
   - Expected: "Batch: 1 accepted by Brevo. The campaign is now marked as sent."
   - The recipient table shows **Accepted by Brevo**.
   - Confirm delivery in Brevo's transactional log and the test inbox.
7. Click **Send next batch** again: nothing is sent (no button, or "Nobody is waiting").
8. Reply to that email from the test inbox. It must appear in Replies & Leads, linked to the campaign.
9. Create a follow-up from the campaign and approve it. Activate it **manually** (no automatic mode). Then set:
   - `followup_config.dispatch_enabled = true`;
   - `NRR_FOLLOWUP_DISPATCH_ENABLED=true`.
   Claim one step manually and confirm the email's Reply-To carries the route token.
10. Switch everything back off:
    - `personal_email_config.enabled = false`;
    - `followup_config.dispatch_enabled = false`;
    - the Vercel switches.
    Enable NRR 11S only when unattended follow-ups are approved.

## 9. Risks

- **NRR 13 Reply-To shape:** `reply_to` now comes from the client's mailbox, not `NRR_M365_REPLY_TO`.
  - If `NRR_REPLY_CAPTURE_ADDRESS` isn't the same address as Nexai's registered mailbox, the Reply-To is the plain mailbox or `+nrr-<ref>`, without the route token.
  - Replies then rely on NRR 04's existing handling.
  - Checklist step 1 confirms this first.
- **The test campaign must be approved again** (checklist step 4). This is deliberate: the old approval didn't cover the sender or Reply-To.
- **Brevo sender check:** if `info@nexai-digital.com` isn't an active Brevo sender, the batch stops with that reason and nobody is claimed.
- **Follow-ups never run by themselves** until NRR 11S exists and is switched on.

## 10. Do future clients need manual Make changes?

**No, once the module 2 and 14 changes above are made.**

To onboard a client, in the dashboard only:

1. Register the client's sender (client page).
2. Verify that sender in Brevo.
3. Register **one** reply mailbox. Its route token is generated.
4. If the client's mailbox is not the capture inbox, forward it to the capture address.

Every request then carries that client's routing: `reply_to`, `client_reply_address` and `expected_recipients`. Inbound replies are routed by the token in the address.

Make needs no per-client mapping, alias or scenario copy. The only exception is a client that wants to send from **its own** Microsoft 365 mailbox rather than Nexai's. That needs a Microsoft 365 connection in Make, which is a separate onboarding decision.
