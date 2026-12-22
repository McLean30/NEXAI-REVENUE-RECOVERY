# Make–dashboard alignment: test report

**Run:** 22 December 2026, locally, with fictional data and fictional provider responses.

**Not touched:** Production, the shared Supabase project and Make. Nothing was sent.

## Results

| Check | Result |
|---|---|
| Database suites (`verify-migrations.sh`) | **30/30** pass, including the new `nrr-personalisation-test.sql` (43 checks) and `nrr-live-integration-test.sql` (55) |
| Rollback rehearsal | **20** rollbacks OK |
| Concurrency rehearsal | **6/6** (one booking, one payment, one commission, shared cap, overlapping job, duplicate reply clicks) |
| Unit tests | **1,241** passed (77 files), including 32 new alignment tests and 2 new follow-up dispatch tests |
| Typecheck / lint | clean (one lint warning that was already there) |
| Production build | succeeds |
| Browser: personalisation, composer, scenario registry (production build, desktop + iPhone 13) | **28/28** |
| Browser: Integration Control Centre and live controls (production build) | **18/18** |
| Browser: Build 3 regression flows (production build, desktop + mobile) | **39/39** |
| Local integration (real adapters → local PostgREST → Postgres) | **3/3**: email dispatched once despite two concurrent calls; timeout → uncertain, not resendable; SMS blocked until NRR 09C clears it |

The rollback rehearsal restores the personalisation migration first. After that, the live-integration (55), follow-up (30) and send-boundary (20) suites pass on the restored functions, and the earlier stages still pass after their own rollbacks.

## Coverage of the requested test areas

| Area | Where |
|---|---|
| Personalisation | `nrr-personalisation-test.sql` §1–2; `tests/personalisation-alignment.test.ts` (renderer, composeDraft) |
| Incorrect customer identity | SQL: another client's ids are ignored, the service context rejects a mismatch. Unit: `identity_mismatch` in the renderer, NRR 13 builder and composeDraft |
| Missing history | SQL: `no_quote`, `no_completed_service`, unusable descriptions. Unit: missing fact → held. Browser: exclusions listed with reasons |
| Quote versus completed service | SQL: an accepted quote isn't a quote to chase, and a quote never counts as completed work. Unit: `quote_described_as_completed`. Browser: the SMS preview never says "we completed" for quoted work |
| Human-edited drafts | Unit: the NRR 13 request carries the edited approved text, and `body_core` strips one greeting and sign-off. Unit and browser: Personalise twice gives no duplicate greeting or signature |
| Follow-up cancellation | SQL (existing follow-up suite): a reply, opt-out or booking stops it. New: personalisation hold → attempt withdrawn, enrolment held, nothing sent |
| Duplicate prevention | SQL: hold is one-shot, dispatch begin is one-shot. Concurrency: duplicate reply clicks. Local integration: two simultaneous dispatches → one provider call |
| Atlas fallback | Unit (existing): unusable answer → local rules. New: leftover placeholder in `suggested_reply` → refused |
| Cross-client isolation | SQL: contexts, preview and the SMS audience reason helper refuse other clients. Unit: NRR 11B results for customers outside the audience are rejected |
| NRR 06 Microsoft ids | Unit: request headers, body precedence, forwarded headers, junk ignored |
| NRR 13 outcomes | Unit: sent, missing id, `sent_count` ≠ 1, simulation, pre-send refusals, failure with and without `sent_count`, `retry` never acted on |
| NRR 14 | Unit: verified-only request, re-checks (source, price, needs_review), no Make run for unverified customers, fallback to the checked local draft |
| NRR 11B / NRR 12 | Unit: parsing, the dashboard state always wins, advisory labels, integer pence |
| Scenario states | Unit: all 21 scenarios. An id alone is never healthy; each of the 8 states is reached |
| Import | Unit: last completed service and date mapped, validated and kept; a bad date is reported |

## Defects found and fixed

1. **NRR 06 Microsoft ids were not read from the `X-NRR-Microsoft-*` headers.** Only body fields were read, so replies captured through NRR 06 had no Graph id and couldn't be threaded. Fixed (`microsoftIds`).
2. **Follow-ups and SMS campaigns fell back to "Hi there"** when a first name was missing. Now they are excluded, or held for review.
3. **Contact import couldn't map "Last completed service" or "Last service date"**, although the database stored them. Added.
4. **`Date.now()` during prerender** on the control centre (this predates the build) and on the new preview page. Fixed with `connection()`.
5. **Test fixtures that the new rules rightly reject:**
   - a Build 1 suite used first names such as "Person 1";
   - an existing live test expected the old payload, which carried the step body with "there" substituted for a missing first name.

   Updated the fixtures. No safeguard was weakened.

## Screenshots

`docs/screenshots/make-alignment/`:
- the email quotation preview;
- the SMS service preview;
- the Personalise button in the composer;
- the scenario registry (desktop and mobile);
- the mobile preview.
