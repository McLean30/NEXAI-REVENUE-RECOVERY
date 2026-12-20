# Revenue Intelligence (Stage 4, Build 1)

Four database-backed features, plus a Revenue Overview, native client reporting (NRR 13) and Atlas extensions:

1. Lost Quotation Recovery
2. Fill My Diary
3. Jobs, Payments, Revenue and Commission
4. Automated Client Reporting

Every business-critical figure (revenue, commission, balances, rates, capacity) is calculated deterministically by PostgreSQL functions. The browser and Atlas only display the results.

- **Money** is integer GBP pence. `null` means unknown and is never shown or summed as £0.
- **Commission rates** are integer basis points (1,000 = 10%).
- **Business dates** and reporting boundaries use Europe/London.

> **Status:** the five migrations are written and tested on a local database only. They are **not applied** to the shared Supabase project. Until they are, every new page shows "isn't set up in this database yet" and nothing else changes.

## What is implemented, simulated, disabled, outstanding or future

| Area | Status |
|---|---|
| Quotations: stages, versions, CSV import, matching, scoring, eligibility, Kanban/table, record view, bulk moves | **Implemented** |
| Quotation recovery campaigns | **Implemented as drafts.** They go through the existing Campaign Studio approval and simulation; nothing is sent here. |
| Fill My Diary: availability (manual, repeats, CSV), calendar views, matching, holds, bookings, waiting list, staged groups, analytics | **Implemented** |
| Sending to a released group | **Not automatic.** "Mark as released" records the group; messages go only through an approved campaign. |
| Jobs: 16 stages, pipeline, record view, timeline, attribution review, client outcome queue | **Implemented** |
| Payment ledger: deposits, part/final payments, refunds, credit notes, corrections, verification, disputes, idempotent recording | **Implemented** |
| Client update links (expiring, revocable, scoped tokens) | **Built, disabled.** `nrr_private.outcome_link_config` is off and the view/submit functions are not granted. No links are sent. |
| Commission: versioned agreements, delta-only ledger, running/setup charges, statements, settlement queue, CSV, print | **Implemented** |
| Invoices and money movement | **Not built (by design).** "Invoiced" is a memo entry only. |
| Owner finance (operating costs, contribution after recorded costs) | **Implemented, owner only** |
| Client reports: snapshot, versions, review, approval, recorded distribution, PDF and CSV | **Implemented** |
| Monthly report preparation | **Implemented as a button** (`nrr_prepare_monthly_reports`). **Scheduling disabled** (see below). |
| Report email distribution | **Disabled.** The PDF is downloaded and shared by a person, then recorded. |
| Revenue Overview with filters, comparison, drill-downs and charts | **Implemented** |
| Atlas: 11 new quick actions, facts and boundary slices | **Implemented.** Built-in answers are rules over database facts. The Make AI scenario is unchanged and still disabled. |
| Opportunity audit, predictive reactivation, cross-selling, opportunity scanner, AI conversations | **Future.** Shown as "Planned" only. |

## Routes

| Route | Who | Purpose |
|---|---|---|
| `/revenue-intelligence` | Staff (finance tiles: owner/admin) | Revenue Overview |
| `/revenue-intelligence/quotations` | Staff | Table and board, filters, bulk actions, add a quotation |
| `/revenue-intelligence/quotations/import` | Editors | CSV import wizard |
| `/revenue-intelligence/quotations/[id]` | Staff | Record view: score reasons, eligibility, versions, history, actions |
| `/revenue-intelligence/diary` | Staff | Calendar views (day/week/month/list, plus mobile agenda), add availability, CSV import |
| `/revenue-intelligence/diary/[id]` | Staff | Shortlist, holds/bookings, waiting list, staged groups |
| `/revenue-intelligence/jobs` | Staff | Jobs (table/pipeline), client updates, attribution review |
| `/revenue-intelligence/jobs/[id]` | Staff (verification/attribution: owner/admin) | Ledger, payments, timeline |
| `/revenue-intelligence/commission` | Owner/admin (finance section: owner) | Settlements, statements, agreements, receipts, costs |
| `/revenue-intelligence/reports` | Staff (internal reports, approval: owner/admin) | Generate, list, monthly settings |
| `/revenue-intelligence/reports/[id]` | Staff who can see the client | Review, approve, record sharing |
| `GET /api/revenue-intelligence/reports/[id]/pdf` | As above | Server-rendered PDF from the snapshot |
| `GET /api/revenue-intelligence/reports/[id]/csv` | As above | Formula-safe CSV |
| `GET /api/revenue-intelligence/statements?client=&from=&to=` | Owner/admin | Commission statement CSV |
| `/atlas?ask=<quick action>` | Staff | Atlas with the suggested quick action highlighted (never run automatically) |

## Migrations and rollbacks

The migrations run in this order, after the five earlier unapplied multichannel migrations (`20261219…`):

| Migration | Rollback |
|---|---|
| `20261220120000_nrr_quotation_recovery.sql` | `supabase/rollbacks/20261220120000_nrr_quotation_recovery.rollback.sql` |
| `20261220130000_nrr_fill_my_diary.sql` | `…130000_nrr_fill_my_diary.rollback.sql` |
| `20261220140000_nrr_jobs_payments.sql` | `…140000_nrr_jobs_payments.rollback.sql` |
| `20261220150000_nrr_commission.sql` | `…150000_nrr_commission.rollback.sql` |
| `20261220160000_nrr_reports_overview.sql` | `…160000_nrr_reports_overview.rollback.sql` |
| `20261220170000_nrr_review_fixes.sql` | `…170000_nrr_review_fixes.rollback.sql` |

Roll back in reverse order. The rollbacks drop the new tables, so **export payments and commission entries first** if any real data exists. The quotation rollback maps `declined` back to `lost` and `unknown` back to `outstanding`. Rollback E restores `nrr_delete_client` and the notification type check.

### Local verification (never against Supabase)

```bash
su postgres -c "cd $(pwd) && PGDATABASE_ADMIN_URL=postgresql:///postgres bash scripts/db/verify-migrations.sh"
```

```bash
su postgres -c "cd $(pwd) && bash scripts/db/rehearse-rollbacks.sh"
```

```bash
su postgres -c "cd $(pwd) && bash scripts/db/rehearse-concurrency.sh"
```

The new suite is `scripts/db/nrr-revenue-intelligence-test.sql`.

## Key rules, as enforced by the database

### Quotations
- `status` (the client's original status) is separate from `recovery_stage` (the 18 recovery stages).
- Stages move only through `nrr_quotation_move`. Allowed transitions are listed in `quotation_transition_allowed`, and every move is written to `nrr_quotation_events`.
- Content changes write the previous version to `nrr_quotation_versions`.
- Import is all-or-nothing and refuses a file already imported for that client (SHA-256).
- Customer matching uses the internal reference, external reference, email or mobile, within the same client only. Several candidates are recorded as `ambiguous` and never merged.
- Scoring is 0–100 from fixed weights, with bands 80/60/40, and every factor's evidence is stored. It is a priority, not a probability.
- **Eligibility** excludes:
  - accepted, completed, withdrawn and declined quotations;
  - suppressed customers, or those without marketing eligibility;
  - safety flags and unresolved complaints;
  - customers contacted recently.
  An expired price forces "needs review".

### Fill My Diary
- `nrr_capacity_claim` locks the slot row. Simultaneous claims queue behind it, so the number of active holds and bookings can never exceed the places available (rehearsed with two real sessions).
- Holds expire.
- Cancelled, filled, expired or past-notice availability can't be claimed.
- Confirming a hold converts it rather than taking a second place.
- When a slot fills, pending groups are cancelled, the waiting list is kept, and nothing resumes until a person re-opens the slot.
- Group size is capped at free places × multiplier (maximum 10).
- Matching never invents distances: an unknown postcode is labelled "manual review".
- Analytics never multiply estimated value by the shortlist.

### Payments and revenue
- Payments are immutable. Only verification and dispute fields change, and verification is owner/admin only.
- Payments are never deleted, and refunds can't exceed the original payment.
- Recording is idempotent per key or reference.
- **Revenue counts a payment only when all of these hold:**
  - it is verified and not disputed;
  - the job is attributed and not in the disputed stage;
  - for a refund, the payment it refunds is verified.
- An outstanding quotation is never revenue.

### Commission
- **Agreements:**
  - Versions never overlap, and only owners and admins can change them.
  - An agreement's terms are frozen once it has been used.
  - It can't be end-dated before its last use.
- **Commission per original payment** = round half-up of (verified net amount × bps ÷ 10,000).
  - The verified net amount is the payment less verified refunds (with the proportional policy) and corrections.
  - The ledger stores only the difference from what is already recorded, so re-running is safe and history is never rewritten. A per-client advisory lock serialises calculation.
- **Required arithmetic (tested in SQL and TypeScript):**
  - £1,000 at 10% = £100.
  - £1,000 at 12% = £120.
  - £1,000 with a £200 refund at 10% = £80.
  - An unpaid quotation = £0 revenue and £0 commission.
  - Opening £100 + £300 − £150 = £250.
  - Commercial return: £10,000 revenue, £1,000 commission and £100 running charges give fees of £1,100, £8,900 remaining and a multiple of 9.09x.

### Reports
- `nrr_build_report_snapshot` computes every metric for whole London days. The previous period is the previous whole months, or the same number of days before.
- Rates (text reply, email reply, interest, text delivery, leads that became paid work) carry their numerator and denominator; each numerator is a subset of its denominator, and are `null` ("Unavailable") when the denominator is 0.
- Replies: automatic replies, bounces and out-of-office messages are never captured (`isAutomatedMessage` in `src/lib/inbound/minimise.ts`), and archived replies are excluded. Opens are never counted as interest.
- Client snapshots contain no operating costs, margins, discrepancies or other clients' data.
- **Workflow:**
  - Status moves `awaiting_review → approved → distributed`. A new version supersedes the old one, and generation can be marked `failed`.
  - There is one open version per period.
  - Approved snapshots are immutable, and reports are never deleted.
  - Approving with commission discrepancies requires a note.
- PDFs are rendered on demand from the snapshot, deterministically. The SHA-256 is recorded on the first approved render, and the snapshot SHA-256 is stored at generation.
- Generating a report creates an in-app review record for owners and admins (`nrr_notification_events`, type `report_review`, status `skipped`). No push or email is sent.

### Client deletion and retention
- `nrr_delete_client` now **refuses** when the client has payments, commission entries, commission agreements or approved/distributed/superseded reports: archive the client instead.
- Clients without financial history are deleted together with their quotations, diary, jobs, outcomes and draft reports.
- Financial and report records are kept for as long as the business needs them for accounting (UK businesses normally keep financial records for 6 years). Deleting retained financial data needs a deliberate, documented process, not the client-deletion button.

## Scheduling monthly reports (disabled)

`nrr_prepare_monthly_reports(month)` can run as the database scheduler: `auth.uid()` is null and the session user is `postgres`. It is idempotent per client and month. **Do not enable it until the migrations are applied and reviewed.** The command to enable it later, on the Supabase project with pg_cron, is:

```sql
-- NOT RUN. Prepares last month's reports at 06:15 UK time on the 3rd.
select cron.schedule('nrr-monthly-reports', '15 6 3 * *', $$select public.nrr_prepare_monthly_reports(null)$$);
```

## Make.com

- **No Make.com scenarios were changed.** Reports are generated natively in the app; NRR 13 in Make is not used.
- Atlas still uses the existing NRR 10 scenario contract when it is enabled.
- The new request types are additive: the scenario may answer them, or the built-in rules do.
- The boundary endpoints (disabled by `NRR_ATLAS_ENDPOINTS_ENABLED`) now include `revenue_intelligence` and capacity/follow-up slices.

## Environment variables

**None added.** Existing switches stay off: `NRR_CAMPAIGN_SENDING_ENABLED`, the SMS switches, `NRR_ATLAS_ENDPOINTS_ENABLED` and the Atlas Make switches.

## Known limitations

- **Personalisation:** recovery campaign drafts use the existing personalisation (first name). A per-recipient quotation reference in SMS isn't supported yet.
- **Email delivery** isn't measured: delivery confirmations aren't recorded, so it is not shown rather than estimated.
- **Client update links:** only the database side exists. A public page and the sending of links are not built.
- **Legacy revenue:** the old Revenue & Commissions page becomes read-only "Revenue history" once these migrations are applied. See [revenue-consolidation.md](revenue-consolidation.md).
- **Browser checks** run against the populated local demo (`scripts/local-demo`), with fictional Glasgow data.

## Steps before Production

1. Review and approve these migrations together with the five earlier multichannel migrations.
2. Back up the database (schema `nrr_backup_<date>`, as before) and keep the rollbacks ready.
3. Apply the ten migrations in order, then run Supabase's security and performance advisors.
4. Create commission agreements for each client (owner/admin). Do **not** import fictional financial data.
5. Try the workspaces on the Preview with real, non-financial data first (quotations, availability).
6. Decide whether to enable monthly report scheduling; it stays off until then.
7. Merge to the Production branch only after sign-off.
