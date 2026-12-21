# Review of the unapplied migrations (before Stage 4 Build 2)

**Scope:** the ten unapplied migrations, plus the review-fixes migration added by this review. Nothing was applied to the shared database. Production was only read (schema fingerprints and function definitions).

| # | Migration | Purpose |
|---|---|---|
| 1 | `20261219120000_nrr_multichannel_contacts` | Mobiles, SMS eligibility, channel suppressions, quotations (base) |
| 2 | `20261219130000_nrr_sms_foundations` | SMS campaigns, batches, messages, device health, inbound SMS |
| 3 | `20261219140000_nrr_unified_inbox` | Reply channels, classifications, priority, safety, opt-outs |
| 4 | `20261219150000_nrr_atlas` | Atlas conversations and messages |
| 5 | `20261219160000_nrr_sms_controls_and_integrations` | SMS limits, reconciliation, schedules, Atlas runs |
| 6 | `20261220120000_nrr_quotation_recovery` | Quotation stages, versions, import, scoring, recovery campaigns |
| 7 | `20261220130000_nrr_fill_my_diary` | Availability, holds, bookings, releases |
| 8 | `20261220140000_nrr_jobs_payments` | Jobs, payment ledger, attribution, client outcomes |
| 9 | `20261220150000_nrr_commission` | Agreements, commission ledger, statements, owner finance |
| 10 | `20261220160000_nrr_reports_overview` | Reports, Revenue Overview, deletion retention |
| 11 | `20261220170000_nrr_review_fixes` (**new**) | Indexes, legacy ledger as history, ledger totals |

## Ordering and Production compatibility

- **Ordering:** Production's last applied migration is `20261212120000_nrr_reply_push` (read-only `list_migrations`). The eleven run strictly after it, in the order above, and each depends only on earlier ones.
- **Schema drift:** I fingerprinted every NRR column, constraint, index, policy, trigger and function in Production and in a local database rebuilt from the same 15 applied migrations.
  - Columns, constraints, indexes, policies and triggers are **identical**.
  - Two functions differ only by SQL comments, which Production's copy doesn't keep: `nrr_import_contacts_batch` and `nrr_private.guard_suppression`. They are identical with comments removed.
  - `hq_put` belongs to HQ and was not touched.
- **Text-replacement rewrites:** migrations 4 and 10 rewrite `nrr_delete_client` by text replacement. Because Production strips comments, the anchors had to be code, not comments. All three anchors are code and exist verbatim in Production's function (checked read-only).

## Findings and corrections

| Area | Finding | Fix |
|---|---|---|
| Report rates | The reply rate divided email + text replies by customers *texted*. The interest rate counted reply rows over distinct customers. "Leads that became paying jobs" compared two unrelated counts. Each could exceed 100%. | Migration 10: separate text and email reply rates; distinct customers for interest and qualified; a cohort rate (leads handed over in the period that produced confirmed revenue). Every numerator is now a subset of its denominator. |
| Emails submitted | Shown as "Not recorded" when nothing was sent. | 0 when no campaign was sent; unknown only if a sent campaign lacks a recipient count. |
| Two financial systems | Legacy `nrr_revenue_entries` and the new ledger could both carry the same sale and commission. | See [revenue-consolidation.md](revenue-consolidation.md). A job on a lead with an active legacy sale is flagged (`recorded_on_legacy_page`) and earns no new commission. The legacy ledger becomes read-only history (migration 11). |
| Indexes | 24 foreign keys had no supporting index. Report queries filtered replies by `coalesce(received_at, created_at)` without an index. | Migration 11 adds 19 indexes for the ones on query or delete paths. Owner/creator columns are left unindexed (low value). |
| Review notifications | `report_review` notification rows are written but nothing in the app reads them. | Pending reviews are shown on Client Reports. The rows stay as an audit record; nothing is pushed. |
| Deletion robustness | Migration 4's second text replacement (the replies anchor) had no existence check. | Verified the anchor exists in Production, and migration 4 now refuses to run if either anchor is missing. |

## Checked and found sound

- **RLS and client isolation:**
  - Every NRR table has RLS.
  - Every security-definer function fixes `search_path`.
  - The anonymous role has no table access and can execute only the existing sign-in throttle.
  - View-only access (viewer role, or an operator with *view* access) can read but not write anything new.
  - Commission data is owner/admin only; operating costs are owner only.
  - The SQL suites cover cross-client matching, other clients' jobs, reports and the overview.
- **Financial record protection:**
  - Payments and commission entries are append-only and never deleted.
  - Agreements are frozen once used and can't overlap.
  - Approved report snapshots are immutable.
  - Refunds can't exceed the payment refunded.
  - Duplicate payments are refused by key and reference, including under concurrency (two-session rehearsal).
- **Existing email, SMS and reply capture** (`nrr-migration-review-test.sql`):
  - Marking an unrelated campaign sent is unaffected.
  - Linked recovery campaigns move their quotations to *contacted*.
  - Replies still stop follow-ups and suppress on opt-out.
  - A genuine reply links to its quotation; a handover creates the client-outcome record.
  - Simulated SMS batches never mark anything contacted, while a real accepted text does (tested).
- **Existing customer import:** unchanged functions. The multichannel and phase suites pass, including import with mobiles and suppressions.
- **Archiving and deletion:**
  - Archived clients stay readable and are skipped by monthly report preparation.
  - Deletion refuses when payments, commission records, agreements or approved reports exist.
  - Otherwise it removes quotations (with versions and events), availability (with claims and events), jobs (with events), outcomes and draft reports; shared operating costs are kept but unlinked.
- **Rollbacks:** all eleven are rehearsed in reverse. The multichannel suites pass after rolling back Revenue Intelligence, and the original suites pass after rolling back everything.

## Verification

| Check | Result |
|---|---|
| Database suites (`verify-migrations.sh`) | 22 suites pass (including 81 Revenue Intelligence and 26 review checks) |
| Rollback rehearsal | 11 rollbacks OK; all suites pass afterwards |
| Concurrency rehearsal | Last place, duplicate payment, simultaneous commission: pass |
| Populated browser test | 19 views × desktop and mobile, no errors, no horizontal overflow |
| Reporting | Deterministic PDF, no private data in client PDF/CSV, formula-safe CSV, drafts marked, totals unchanged across pages |

## Gaps closed after Build 1

- **SMS simulation:** a dedicated test in `nrr-migration-review-test.sql`.
- **Deletion rewrite:** both anchors are now checked before rewriting `nrr_delete_client`.
- **Date fields:** date pickers follow the viewer's browser and operating-system locale; the app declares `lang="en-GB"`, so UK browsers show day/month/year. The US format seen in testing came from the headless test browser, not the app.

## Remaining recommendations before applying

1. Back up Production (schema copy, as before) and apply all eleven together, in order, then run the Supabase advisors.
2. Deploy the app from this branch at the same time, so the legacy page switches to history mode with the migrations.
3. Create commission agreements before calculating commission; don't import fictional data.
4. Finish any legacy sales still pending, on the Revenue history page.

## Stage 4 Build 2 additions

Two more unapplied migrations follow Build 1, each with a rollback:
- `20261221120000_nrr_customer_intelligence`
- `20261221130000_nrr_prospect_audits`

They re-declare the audit-entity list, and change `nrr_delete_client`, `guard_segment_member` and `nrr_generate_report`. Each of these text replacements first checks that its anchor is present and refuses if not.

Apply them after the eleven migrations above, in order. Verification: `scripts/db/nrr-customer-intelligence-test.sql` (124 checks). See docs/customer-intelligence.md and docs/stage4-build2-progress.md.
