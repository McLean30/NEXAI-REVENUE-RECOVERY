# Live campaign delivery (Brevo draft → approval → send)

Campaign Studio → a segment campaign → **Live campaign: prepare and send**.

**Draft → Review → Sync audience → Create Brevo draft → Final approval → Send → Track results**

Owner/admin only for every action (the database enforces it again); other staff see the status. Test mode is unchanged: the existing **Create Brevo Draft (test mode)** card still uses NRR 03's test-only route.

## What each step checks (server side, never from the browser)

| Step | Checked before it runs |
|---|---|
| Review | The campaign is linked to a reviewed segment, so it has its own audience; the content is valid (no contact details, no temporary markers). |
| Sync audience (NRR 05) | Unchanged. Only verified-eligible, non-excluded, non-suppressed contacts, one per address, never test inboxes mixed with customers. The campaign's own Brevo list id is saved, and no two campaigns can share a list (unique index). The sync now also records a SHA-256 of exactly who was synced (no addresses are stored), plus the overlapping campaigns left out. |
| Create Brevo draft (NRR 03 live route) | Today's eligible audience must equal the synced list (fingerprint and count): anyone suppressed, unsubscribed or made ineligible since the sync blocks it until you sync again. The client's sender must be set and be an active verified sender in Brevo. The client must have exactly one active reply mailbox. Three review confirmations are required. |
| (after NRR 03 answers) | The answer counts only with a numeric Brevo id, status `draft`, not sent, not scheduled, not test mode, and the same list. Otherwise the outcome is "uncertain" and nothing is retried. The draft is then read back from Brevo (sender, Reply-To, list, subject, status) and recorded. The database checks list, audience fingerprint, sender and Reply-To once more. |
| Final approval | The recorded draft must be verified in Brevo. Content, audience, sender and Reply-To must be unchanged since the draft was created. The approval covers a fingerprint of all of those plus the Brevo id and recipient count; **any later change withdraws it** (database trigger). |
| Send | `NRR_CAMPAIGN_SENDING_ENABLED=true` and `BREVO_API_KEY` on the server; the approval still matches; the operator types the recipient count. Brevo is checked again: sender active, draft untouched, only the campaign's list, and the list not larger than the reviewed count. The send is **claimed atomically** (`nrr_begin_campaign_send`), so a second click, tab or retry is refused. Then exactly one Brevo `sendNow` call. |
| Track results | Status, sent time, recipient count, Brevo errors, and Brevo statistics ("Check Brevo status"). Replies arrive in Replies & Leads through NRR 06. |

**Send outcomes:**
- **Brevo accepts (204):** recorded as *sent*.
- **Definite refusal (4xx):** recorded as *failed* with Brevo's message. Nothing was sent and the approval is withdrawn.
- **Timeout, network error or 5xx:** recorded as *uncertain*. Nothing can be sent until **Check Brevo status** resolves it from Brevo: `draft` means it wasn't sent, while `queued`, `in_process` or `sent` means it was.

## Sender and reply routing

- **Sender:** client page → **Campaign sender**. It must be the client's own address, verified in Brevo, and one address can belong to one client only. Changing it withdraws the approvals of that client's unsent campaigns.
- **Reply-To** comes from the client's registered reply mailbox and the campaign's reply reference. It is never typed or invented.
  - **The client's mailbox forwards to NRR:** `replies+nrr-<ref>@clientdomain`. The forwarding rule carries the route token.
  - **The client's mailbox *is* the watched capture inbox** (Nexai Digital's own `info@`): `info+<route token>-nrr-<ref>@nexai-digital.com`, so replies carry the client token and the campaign. In this case the token is visible to every recipient of the campaign. Rotate the mailbox's address if that is ever a concern.
- **Captured replies** are routed to that client and campaign, and matched to the customer by the sender's address.

## Release and activation (owner approval at each step)

1. **Back up**, then apply `supabase/migrations/20261211120000_nrr_campaign_delivery.sql`. It only adds columns and functions and is compatible with the current Production code. Rollback: `supabase/rollbacks/20261211120000_nrr_campaign_delivery.rollback.sql` (it refuses once any live send history exists).
2. **Deploy the code to Production.** Vercel's production branch is `claude/happy-johnson-sl6po5`; a push there deploys Production. `BREVO_API_KEY` and `MAKE_NRR03_WEBHOOK_URL` already exist for Production. Leave `NRR_CAMPAIGN_SENDING_ENABLED` **unset**.
3. **Prepare the client:** set its sender (verified in Brevo) and register its reply mailbox.
4. **Prepare the campaign:** sync the audience again (older syncs have no fingerprint), create the live Brevo draft, and check it in Brevo.
5. **Final approval** by an owner or admin.
6. **Only when a real send is authorised:** set `NRR_CAMPAIGN_SENDING_ENABLED=true` (Production), redeploy, send, then set it back.

**Emergency stop:** remove `NRR_CAMPAIGN_SENDING_ENABLED` (sending is refused at once after the redeploy), or withdraw the approval.
