# Internal commissioning checklist

Work top to bottom. Each step has a **pass condition** and a named **owner**:
- **O**: the owner (you);
- **C**: ChatGPT (Make and providers);
- **D**: the dashboard (this repository, already prepared).

Use fictional or internal contacts only until step 12. Stop at the first failure: engage the relevant emergency stop and record what happened.

## Phase 0. Foundations (no customer impact)

| # | Step | Owner | Pass condition |
| --- | --- | --- | --- |
| 0.1 | Decide the test option: B (staging project), or C (shared database with the internal test client) | O | written down |
| 0.2 | Confirm Production is on cd8ddff; no `*_ENABLED` switch set for the new channels | O | Vercel shows it |
| 0.3 | Backups: platform, `pg_dump`, `01-backup-before-migrations.sql` | O | three backups noted with times |
| 0.4 | Apply the 21 migrations in order (`02-migration-procedure.md`) | O (with D on hand) | no error |
| 0.5 | Run `02-verify-after-migrations.sql` (A and B) | O | 10/10 true; no row lost |
| 0.6 | **Email capture still works:** send one test reply to the capture address | O | it appears in Replies & Leads within minutes |
| 0.7 | Production pages load (clients, contacts, campaigns, replies) | O | no errors |
| 0.8 | Generate the 7 secrets; set the owner values (`05-environment-checklist.md`) | O | names present in Vercel, values never shared |
| 0.9 | Set the integration secret hash; run the grant script | O | verification check 04 reads false; the rest stay true |
| 0.10 | Control Centre: run every read-only connection test | O | each test is green, or blocked with a named missing value |

## Phase 1. Email (one channel at a time)

| # | Area | Step | Owner | Pass condition |
| --- | --- | --- | --- | --- |
| 1.1 | **Email capture** | Already live (NRR 06). Recheck after any change. | O | test reply captured; duplicate ids ignored |
| 1.2 | **Email replies** | C: NRR 13 tested in Make with fictional data. O: set the NRR 13 settings and `NRR_M365_REPLIES_ENABLED`, then turn on the database email switch. Approve one reply to an internal address. | C, O | the reply arrives in the same thread; Sent Items reconciled; provider id recorded; a second click is refused |
| 1.3 | Late confirmation | C: NRR 13's recheck path. Then let one reply time out deliberately (test mailbox). | C, O | the reply shows uncertain, then is confirmed by the recheck; never resent |
| 1.4 | **Personalised campaigns** | Deploy the `/u/` page to Production first (needs the owner's approval to change Production). Set `NRR_PUBLIC_BASE_URL` and `NRR_UNSUBSCRIBE_SECRET`. C: confirm Brevo's header handling. Send a batch of at most 10 to internal addresses. | O, C | each email has its own link; the link opens the confirmation page; the button suppresses that contact for that client only; one-click works from Gmail's "Unsubscribe"; the next batch excludes them |
| 1.5 | Bulk campaigns | C: NRR 03 adds `<a href="{{ unsubscribe }}">`. Create a draft for the internal test segment. | C, O | the dashboard verifies the draft, including the unsubscribe link; approval and send to internal addresses only |

## Phase 2. SMS

| # | Area | Step | Owner | Pass condition |
| --- | --- | --- | --- | --- |
| 2.1 | Device | Register the Textbee device; set the plan limits from the Textbee account; NRR 09C pre-send check | C, O | "Recheck phone" is green |
| 2.2 | Simulation | NRR 07 in simulation with 10 fictional recipients; C reports the duration | C | per-recipient results matched; time under 45 s |
| 2.3 | **SMS campaign** | Live batch of at most 10, to internal numbers only | O | each accepted text has its Textbee id; NRR 09 receipts reconcile; no duplicates on a second click |
| 2.4 | Uncertain | C: return one recipient without an id (test) | C | that recipient is uncertain, the campaign pauses, nothing is resent |
| 2.5 | Inbound and STOP | NRR 08: reply "STOP" from an internal phone | C, O | SMS suppression for that client; the conversation shows it |
| 2.6 | One-to-one SMS reply | Approve one reply | O | sent through NRR 07 single; provider id recorded |

## Phase 3. Atlas, follow-ups, handovers, notifications

| # | Area | Step | Owner | Pass condition |
| --- | --- | --- | --- | --- |
| 3.1 | **Atlas** | Activate the tool endpoints (tools secret); enable NRR 10; ask Atlas about the internal test client | C, O | answers cite only that client's data; a token for another run is refused |
| 3.2 | Atlas assist | Assist on an internal conversation | O | draft only; never sends |
| 3.3 | **Follow-ups** | `NRR_FOLLOWUP_DISPATCH_ENABLED` plus the database switch; manual step approval; one email step and one SMS step to internal contacts | O | sent once; the email carries its unsubscribe link; with the follow-ups stop engaged, nothing is dispatched |
| 3.4 | Follow-up worker | Only after 3.3: a scheduler calls `/api/internal/followups/dispatch` (bearer secret) | O | one worker lease; a second worker is refused |
| 3.5 | **Client handovers** | Verify the internal client's handover address; hand over one lead | O | the handover email arrives through NRR 13; audited |
| 3.6 | **Notifications** | Subscribe a phone; enable `NRR_CONVERSATION_PUSH_ENABLED`; scheduler calls `/api/internal/alerts/dispatch` | O | push arrives; a tap opens the conversation; the web-push stop silences it |

## Phase 4. Data features (no sending)

| # | Area | Step | Owner | Pass condition |
| --- | --- | --- | --- | --- |
| 4.1 | **Opportunity scanning** | Run the scan manually from Customer Intelligence for the internal client. Compare with NRR 12 (advisory). | O, C | opportunities appear; protections respected; NRR 12 writes nothing |
| 4.2 | Scheduled jobs | Only once 4.1 is right: `scripts/db/scheduling/activate-scheduled-jobs.sql` | O | the daily scan runs once a day; the scheduled-jobs stop skips it |
| 4.3 | **Revenue tracking** | Record a job and a payment against a campaign-attributed lead; produce a commission statement and a report | O | attribution correct; the ledger is immutable; the report snapshot needs approval |

## Phase 5. Emergency stop drill (before the first paying client)

| # | Step | Pass condition |
| --- | --- | --- |
| 5.1 | Engage "All" | personalised emails, bulk sends, SMS batches, replies, follow-ups, Atlas, handovers, push and scheduled jobs all refuse; **email capture still records** |
| 5.2 | Resume | each path works again; both actions audited |
| 5.3 | SMS emergency shutdown | even simulations refuse |

## Phase 6. First paying client

| # | Step | Owner |
| --- | --- | --- |
| 6.1 | Client created; sender verified in Brevo; reply address; handover address verified | O |
| 6.2 | Import with consent evidence; review eligibility; suppressions imported, including Brevo unsubscribes (see the known gap) | O |
| 6.3 | First campaign: batch of 10 or fewer, owner approval, then monitor replies and opt-outs for 24 h before the next batch | O |
