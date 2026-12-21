# Stage 4 Build 3: test report

Run locally on 21 December 2026 against an isolated Postgres with fictional data only. Nothing touched Production, the shared Supabase project or Make.

## What was mocked, inspected, executed or blocked

| Thing | How it was treated |
| --- | --- |
| Brevo, Make, Textbee, Microsoft 365, web push | **Mocked/not called.** The local demo loads no provider keys; the Brevo send path is covered by unit tests with a fake API. |
| Atlas agent | **Mocked** (`mockAgent`), including deliberately misbehaving answers (invented price, booking claim, garbage). |
| Inbound email/SMS | **Simulated** by inserting fictional rows as the capture would (seed and E2E). |
| Replies, handovers, follow-up steps | **Executed as simulations** in the database (status `simulated`); real paths are refused while their switches are off. |
| Production / shared Supabase / Make | **Inspected only in earlier builds; not touched here.** Migrations are unapplied. |
| Scheduling | **Prepared, disabled.** No pg_cron job exists; activation SQL is not run. |

## Zero external sends
- The browser made **no request to any host other than 127.0.0.1** during the flows.
- In the database after the flows: **0** reply drafts in queued/accepted/sent/delivered/failed/uncertain, **0** follow-up attempts other than `simulated`, **0** outbound conversation messages other than `simulated`.
- `nrr_private.reply_send_config.enabled` and `nrr_private.followup_config.dispatch_enabled`/`auto_mode_enabled` are false; no app code can change them.

## Browser flows (production build, desktop 1440px and iPhone 13): 39/39 passed

| Check | Result |
| --- | --- |
| list shows conversations | pass |
| needs attention strip | pass |
| search filters to one | pass |
| Atlas quotes the published range with source | pass |
| Atlas: nothing booked | pass |
| autosaved draft | pass |
| approved exact version | pass |
| one simulated reply after a double click | pass |
| reply status simulated | pass |
| not ready: missing details listed | pass |
| ready once complete | pass |
| handover summary drafted from facts | pass |
| handed over (simulated dispatch) | pass |
| destination = client approved address | pass |
| job linked to handover | pass |
| unverified payment is not yet revenue | pass |
| job attributed to NRR | pass |
| verified payment on the handed-over job | pass |
| quoted history collapsed | pass |
| mock agent labelled | pass |
| emergency advice suggested | pass |
| approval blocked by review | pass |
| review cleared with audit note | pass |
| number on hold before review | pass |
| STOP assigned: Heating suppressed, Electrical not, hold released | pass |
| SMS reply blocked after STOP | pass |
| sequence active | pass |
| responders excluded from enrolment | pass |
| dry run shows due | pass |
| non-responders became due | pass |
| SMS reply cancels the pending email step | pass |
| step simulated for a non-responder | pass |
| no attempt for the customer who replied | pass |
| alert outbox: generic wording only | pass |
| mobile jump navigation | pass |
| mobile: no horizontal scroll | pass |
| no browser requests left the machine | pass |
| no real reply or follow-up was ever queued or sent | pass |
| no page errors | pass |

Screenshots: `docs/screenshots/stage4-build3/` (`d*` desktop, `m*` mobile; JPEG).

## Database suites: all passing

| Suite | Passed / failed |
| --- | --- |
| `nrr-rls-test.sql passed=34 failed=0` | 34 / 0 |
| `nrr-contacts-rls-test.sql passed=51 failed=0` | 51 / 0 |
| `nrr-workflow-rls-test.sql passed=40 failed=0` | 40 / 0 |
| `nrr-owner-access-test.sql passed=33 failed=0` | 33 / 0 |
| `nrr-push-rls-test.sql passed=25 failed=0` | 25 / 0 |
| `nrr-phase2-test.sql passed=46 failed=0` | 46 / 0 |
| `nrr-phase3-test.sql passed=16 failed=0` | 16 / 0 |
| `nrr-phase4-test.sql passed=40 failed=0` | 40 / 0 |
| `nrr-phase5-test.sql passed=25 failed=0` | 25 / 0 |
| `nrr-phase6-test.sql passed=45 failed=0` | 45 / 0 |
| `nrr-client-deletion-test.sql passed=36 failed=0` | 36 / 0 |
| `nrr-simple-eligibility-test.sql passed=29 failed=0` | 29 / 0 |
| `nrr-reply-routing-test.sql passed=30 failed=0` | 30 / 0 |
| `nrr-campaign-delivery-test.sql passed=16 failed=0` | 16 / 0 |
| `nrr-reply-push-test.sql passed=12 failed=0` | 12 / 0 |
| `nrr-multichannel-contacts-test.sql passed=27 failed=0` | 27 / 0 |
| `nrr-sms-foundations-test.sql passed=37 failed=0` | 37 / 0 |
| `nrr-unified-inbox-test.sql passed=14 failed=0` | 14 / 0 |
| `nrr-atlas-test.sql passed=11 failed=0` | 11 / 0 |
| `nrr-sms-controls-test.sql passed=30 failed=0` | 30 / 0 |
| `nrr-revenue-intelligence-test.sql passed=81 failed=0` | 81 / 0 |
| `nrr-migration-review-test.sql passed=28 failed=0` | 28 / 0 |
| `nrr-customer-intelligence-test.sql passed=124 failed=0` | 124 / 0 |
| `nrr-send-boundary-test.sql passed=20 failed=0` | 20 / 0 |
| `nrr-scheduled-jobs-test.sql passed=38 failed=0` | 38 / 0 |
| `nrr-conversations-test.sql passed=46 failed=0` | 46 / 0 |
| `nrr-assist-handover-test.sql passed=26 failed=0` | 26 / 0 |
| `nrr-followups-test.sql passed=30 failed=0` | 30 / 0 |

Rollback rehearsal: all 18 rollbacks apply in reverse order, and the earlier suites pass after each stage. Concurrency rehearsal: last capacity place, duplicate payment, simultaneous commission, shared email/SMS cap, overlapping job runs, duplicate reply clicks: all pass.

## App checks
Unit tests 1,187/1,187 (74 files); typecheck clean; lint clean except one pre-existing warning in `scripts/generate-phase2-samples.mjs`; production build succeeds.

## Covered edge cases (where)
Two clients sharing one phone number (SQL + E2E), concurrent claims (concurrency + SQL), spoofed scope (SQL: other client's thread/knowledge/sequence), unsafe links and HTML (unit), prompt injection (unit), stale drafts and tabs (SQL + E2E), duplicate clicks/callbacks (SQL, races, E2E), out-of-order delivery and inbound (SQL), partial failures (scheduled jobs SQL), unknown money (null, never 0; unit), DST (scheduled jobs SQL, date unit tests), device outages/quiet hours (SQL permission checks), revocation after approval (SQL).

## Known gaps
- The dev server shows a pre-existing `Date.now()` prerender warning on every page (also on Build 1 and 2 pages); production builds aren't affected.
- Device health in reply/follow-up checks is recorded as "simulated check"; the real pre-send NRR 09B request isn't wired (Make change needed).
- Microsoft 365 one-to-one sending is designed only (no code calls Graph).
