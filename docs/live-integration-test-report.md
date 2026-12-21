# Live integration build: test report

Run on 21 December 2026, locally only, with fictional data and fictional provider responses. Production, the shared Supabase project, Make and live sending were not touched.

## What is real, what is simulated

| Area | Built and exercised | Still simulated or not yet possible |
| --- | --- | --- |
| Microsoft 365 replies (NRR 13) | Adapter, threading ids, dispatch records, duplicate prevention, uncertain + reconciliation, against the local database with a fictional Make API | NRR 13 doesn't exist in Make yet; no Graph call has been made |
| SMS replies (NRR 07) | Single-recipient adapter, 09C freshness rule, plan limits, quiet hours, opt-outs, shared-number holds | No live text sent; Textbee per-message ids unproven in Make |
| NRR 09C (9339212) | Run adapter, output parsing, database freshness/consistency rule, Recheck phone | Not run against the real scenario |
| Follow-ups | Live claim → final recheck → Brevo transactional / NRR 07 → outcome; worker lease; cancellation on reply, opt-out and booking; emergency stop | Dispatch and automatic mode are off; no scheduler entry exists |
| Atlas (NRR 10) | conversation_assist adapter, 10-minute context token endpoint, answer validation, fallback, usage history | NRR 10 doesn't route conversation_assist yet |
| NRR 04 | Bracketed tag and structured field parsing; deterministic opt-out/emergency override in the database | Structured field not yet sent by Make |
| Web push | Outbox, quiet hours, daily summary, privacy, push dispatch with gone-endpoint handling | Live push is off |
| Handover delivery | Verified destinations, whitelisted payload, no duplicates, uncertain handling | Not sent (NRR 13 missing) |
| Integration Control Centre | All 11 cards, read-only connection tests, pauses, emergency stop, limits, destinations, history | Tests of external services fail cleanly locally (no credentials) |

**Zero external sends:**
- The browser made no requests off the machine.
- The provider calls in the tests went to fake fetch handlers and fake providers.
- The local demo loads no provider credentials.

## Results

| Check | Result |
| --- | --- |
| Database suites (`verify-migrations.sh`) | **29/29** pass (table below) |
| Rollback rehearsal | 19 rollbacks OK; Build 3 suites pass after the live-integration rollback; earlier suites pass after each stage |
| Concurrency rehearsal | 6/6 (including duplicate reply clicks) |
| Unit tests | 1,206 passed (76 files) |
| Local integration (adapters → local PostgREST → Postgres) | 3/3, including two simultaneous dispatches → one provider call |
| Typecheck | clean |
| Lint | clean except one pre-existing warning |
| Production build | succeeds |
| Browser: Integration Control Centre + composer (production build, desktop + iPhone 13) | **18/18** |
| Browser: Build 3 regression flows (production build, desktop + mobile) | **39/39** |

### Defects found and fixed during testing
- A type error in a new test broke the production build, and would have broken the Vercel Preview.
- The new secret-gated service functions were open to the anon role. The Phase 5 rule keeps them closed until activation, so the migration now grants nothing and `scripts/db/live-integration-grant-service-functions.sql` is the activation step.
- The new plan-limit guard (correctly) refused live texts in the older SMS suites. Those suites now configure fictional limits for their own run.
- Two pre-send checks recorded at the same instant were ordered ambiguously. A tie-break was added.
- The Atlas token hash column was readable by operators. Column privileges now exclude it.

### Browser checks (live layer)

| Check | Result |
| --- | --- |
| control centre lists all 11 integrations | pass |
| nothing shows a past success before any check ran | pass |
| NRR 13 shown as not created yet | pass |
| 09C scenario id shown | pass |
| unknown plan limits block live SMS | pass |
| no secret values on the page | pass |
| connection test recorded | pass |
| plan limits saved | pass |
| handover destination verified | pass |
| emergency stop pauses all | pass |
| emergency stop released | pass |
| composer offers Simulate only, with reasons | pass |
| reasons name what is missing | pass |
| no Atlas AI button while NRR 10 assist is off | pass |
| quiet hours and daily summary saved | pass |
| mobile: no horizontal scroll | pass |
| no browser request left the machine | pass |
| no page errors | pass |

### Database suites

| Suite | Passed |
| --- | --- |
| `nrr-rls-test.sql passed=34 failed=0` | 34 |
| `nrr-contacts-rls-test.sql passed=51 failed=0` | 51 |
| `nrr-workflow-rls-test.sql passed=40 failed=0` | 40 |
| `nrr-owner-access-test.sql passed=33 failed=0` | 33 |
| `nrr-push-rls-test.sql passed=25 failed=0` | 25 |
| `nrr-phase2-test.sql passed=46 failed=0` | 46 |
| `nrr-phase3-test.sql passed=16 failed=0` | 16 |
| `nrr-phase4-test.sql passed=40 failed=0` | 40 |
| `nrr-phase5-test.sql passed=25 failed=0` | 25 |
| `nrr-phase6-test.sql passed=45 failed=0` | 45 |
| `nrr-client-deletion-test.sql passed=36 failed=0` | 36 |
| `nrr-simple-eligibility-test.sql passed=29 failed=0` | 29 |
| `nrr-reply-routing-test.sql passed=30 failed=0` | 30 |
| `nrr-campaign-delivery-test.sql passed=16 failed=0` | 16 |
| `nrr-reply-push-test.sql passed=12 failed=0` | 12 |
| `nrr-multichannel-contacts-test.sql passed=27 failed=0` | 27 |
| `nrr-sms-foundations-test.sql passed=37 failed=0` | 37 |
| `nrr-unified-inbox-test.sql passed=14 failed=0` | 14 |
| `nrr-atlas-test.sql passed=11 failed=0` | 11 |
| `nrr-sms-controls-test.sql passed=30 failed=0` | 30 |
| `nrr-revenue-intelligence-test.sql passed=81 failed=0` | 81 |
| `nrr-migration-review-test.sql passed=28 failed=0` | 28 |
| `nrr-customer-intelligence-test.sql passed=124 failed=0` | 124 |
| `nrr-send-boundary-test.sql passed=20 failed=0` | 20 |
| `nrr-scheduled-jobs-test.sql passed=38 failed=0` | 38 |
| `nrr-conversations-test.sql passed=46 failed=0` | 46 |
| `nrr-assist-handover-test.sql passed=26 failed=0` | 26 |
| `nrr-followups-test.sql passed=30 failed=0` | 30 |
| `nrr-live-integration-test.sql passed=55 failed=0` | 55 |

Screenshots: `docs/screenshots/live-integration/` (this build) and `docs/screenshots/stage4-build3/` (regression flows).
