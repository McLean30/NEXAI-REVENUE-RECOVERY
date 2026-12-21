# Stage 4 · Build 2 progress log: Customer Intelligence & Revenue Opportunity Engine

- **Working branch:** `claude/nrr-multichannel-foundations` (Preview only), continued from `bfa5a57`.
- **Production branch:** `claude/happy-johnson-sl6po5` is untouched.
- **Shared database:** nothing is applied to the shared Supabase project (which Preview also uses).
- **Unchanged:** Make.com is unchanged, sending stays disabled, and no schedules are enabled.

## Milestones

| # | Milestone | State |
| --- | --- | --- |
| A | Migration `20261221120000_nrr_customer_intelligence` (settings, catalogue, rules, notes, opportunities, scanner, protections, segments, audit, profile, overview) | Done, applies locally |
| B | Migration `20261221130000_nrr_prospect_audits` (prospect audits, log, scenarios, the `database_audit` report kind) | Done, applies locally |
| C | Rollbacks for A and B, added to `scripts/db/rehearse-rollbacks.sh` | Done, rehearsed |
| D | SQL suite `scripts/db/nrr-customer-intelligence-test.sql`, registered in `verify-migrations.sh` | Done, 124 checks |
| E | 10,000-customer benchmark `scripts/db/benchmark-customer-intelligence.sql` | Done (results below) |
| F | Data layer, server actions, libraries (scenario, rules, labels, prospect import, PDFs) | Done |
| G | Pages: overview, audit and prospects, reactivation, cross-selling, Opportunity Centre and detail, segments, catalogue | Done |
| H | Customer profile extension, home dashboard section, navigation group | Done |
| I | Atlas advisory actions and facts; future NRR 10A–D and 12 contracts | Done (documented in customer-intelligence.md) |
| J | Demo seed: catalogues, rules, a third fictional business, scans, reviews, segments, scenarios, prospect audits, report | Done |
| K | Screenshots (desktop and mobile), fictional PDFs, docs, verification, push | Done |

## Design decisions

- **One set-based definition of contact protections**, used by the scanner, approval, drafts, segment previews and the SMS send trigger.
- **Stable opportunity identities** include the real-world instance (due month, dormancy start, season year), so next year's reminder is a new row and dismissals are never revived.
- **Estimated opportunity** comes only from each customer's primary opportunity. **Confirmed recovery** credits each paying job to exactly one opportunity, using Build 1 recognised payments only.
- **Priority** is a weighted average over only the factors that apply, measured against the client's own high-value threshold. It is a ranking, never a probability.
- **Dynamic segments** are compiled once into a SQL condition (whitelisted fields, quoted literals); the evaluator is kept for explaining sample rows. Both are tested to agree.
- **The audit report** reuses Build 1's `nrr_reports` versioning, approval and PDF fingerprinting. The generic generator refuses this kind.
- **Prospect data** is isolated, stored as derived facts only by default, expires, is deleted permanently, and is logged without content.
- **Performance fixes found by the benchmark:**
  - Duplicate detection had been quadratic; it now uses window counts.
  - Pure helpers had `SET search_path`, which blocked inlining; it was removed from those pure, invoker helpers only.
  - JIT compilation took about 5 s of a 5 s query; JIT is now off on the analytical functions.
  - Function-scan row estimates were poor; working sets are now materialised into analysed temporary tables.
  - Segments were evaluated row by row in PL/pgSQL; they are now compiled to SQL.

## Bugs found and fixed during verification

- The guard triggers were `SECURITY DEFINER`, so their role checks never fired. They are now invoker functions, covered by tests.
- The overdue-service contact window could end before it began. Fixed, with a test.
- Customers blocked by protections could be counted as "email allowed now" in segments and facts. Fixed, with a test.
- Priorities saturated at 100. Recorded value is now a factor; distribution checked (demo: 46 distinct values, 2 of 119 at 100).
- A new private helper could be executed by `anon`, which the phase 5 security suite caught. All new private helpers are now revoked.

## Verification (executed)

| Check | Result |
| --- | --- |
| Unit tests (`npx vitest run`) | 73 files, 1,165 tests passed (36 new for Build 2) |
| Typecheck (`npx tsc --noEmit`) | Passed |
| Lint (`npx eslint .`) | 0 errors; 1 warning, already present (`scripts/generate-phase2-samples.mjs`) |
| Production build (`npx next build`) | Passed |
| DB suites (`verify-migrations.sh`) | 23 suites, all failed=0; Customer Intelligence 124/124 |
| Rollback rehearsal | All 13 rollbacks OK; Build 1 and earlier suites pass after each stage |
| Concurrency rehearsal | 3/3 pass |
| Populated demo (production build of the committed code, fictional data) | 16 pages × desktop and mobile with no page errors and no horizontal overflow |
| E2E interactions | Scan, bulk approve, draft (capacity opportunity correctly left out), dismiss, approve a service, save a segment, prospect CSV upload with 6 validation flags, analysis, PDF download, presentation mode, audit report PDF |

### Benchmark (local, fictional, 10,000 customers)

**Environment:** 4 vCPU, 15 GB RAM, PostgreSQL 16.15 (Ubuntu), default settings, a single client with 2,486 jobs, 821 payments and 386 quotations. Each step runs inside one transaction with fresh statistics.

| Step | ms |
| --- | --- |
| Contact protections (all customers) | 316 |
| Full scan (first) | 4,943 (9,454 opportunities) |
| Full scan (repeat) | 3,789 (0 new, 9,454 updated) |
| Incremental scan (50 changed) | 443 |
| Database audit | 163 |
| Overview | 499 |
| Dynamic segment preview (nested AND/OR) | 740 |
| Customer profile | 351 |
| Opportunity page (50 rows) | 13 |

**Priority spread:** 10–100 with 82 distinct values; high 4,231, medium 5,003, low 220.

**Limitations of the benchmark:**
- one client only;
- no concurrent load;
- Supabase-hosted latency and RLS for the API roles are not measured;
- the seed's values make many customers "high value".

## Not verified / known gaps

- **Not tested against Supabase or any hosted database.** By instruction, the migrations are not applied anywhere shared.
- **Email send boundary:** the cooldowns and frequency limits are applied at draft creation and in the SMS send trigger, but are not yet rechecked inside the Brevo email send function. The existing eligibility and suppression recheck still applies.
- **Daily scan:** implemented but disabled. No scheduler is created, and enabling it needs a scheduler that calls `nrr_private.run_scheduled_scans()`.
- **Atlas:** answers come from the built-in provider. Make NRR 10A–D and 12 are documented contracts only.
- **Local dev-mode demo:** the `next dev` demo does not hydrate through the local setup (Build 1 pages too). The demo was therefore run as a production build (`NRR_DEMO_PROD=1`).
- **Prospect cleanup:** runs when a new prospect audit is created. A schedule for it is not set up.
