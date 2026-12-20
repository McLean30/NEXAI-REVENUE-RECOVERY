# Stage 4 · Build 1 progress log

Working branch: `claude/nrr-multichannel-foundations` (Preview only). Production branch untouched.
Nothing here is applied to the shared Supabase project.

## Milestones

| # | Milestone | State |
|---|-----------|-------|
| A | Migration 20261220120000 quotation recovery (stages, versions, import, scoring, eligibility, campaign) | written, applies locally |
| B | Migration 20261220130000 Fill My Diary (slots, holds/bookings, waitlist, matching, releases) | written, applies locally |
| C | Migration 20261220140000 jobs, payment ledger, attribution, outcomes, client links (disabled) | written, applies locally |
| D | Migration 20261220150000 commission agreements, ledger, statements, settlements, owner finance | written, applies locally |
| E | Migration 20261220160000 reports, snapshots, approval, Revenue Overview, deletion retention | written, applies locally |
| F | Rollbacks for A–E + rehearsal | done (rehearsed locally, all suites pass after rollback) |
| G | SQL suite `scripts/db/nrr-revenue-intelligence-test.sql` | done (79 checks; 21 suites pass) |
| R | Migration review, consolidation, populated demo | done — see docs/migration-review.md, docs/revenue-consolidation.md, scripts/local-demo |
| H | TS libraries (CSV import/export, money, report metrics, PDF) + unit tests | done |
| I | UI: Revenue Intelligence workspaces | done |
| J | Atlas quick actions/facts | done |
| K | Docs, verification, commit, push, completion report | done — see docs/revenue-intelligence.md |

## Design decisions
- Legacy `nrr_revenue_entries` (old Revenue & Commissions page) stays; the new payment + commission ledgers are authoritative for Revenue Intelligence. The two are never summed together.
- Commission per original payment = pct_of(net of verified refunds/corrections, bps) with half-up rounding; ledger stores deltas only.
- Report PDFs are rendered on demand from immutable snapshots; pdf sha256 recorded on first approved render.
- Monthly preparation is a SQL function; pg_cron scheduling is documented but not enabled.
- Client deletion refuses when payments, commission entries/agreements or approved reports exist (archive instead).

## Verification
- Unit tests, typecheck, lint, build: passing.
- 21 SQL suites passing locally; rollback rehearsal clean; two-session concurrency rehearsal passing.
