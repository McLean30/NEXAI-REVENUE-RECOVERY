# One financial system: Revenue & Commissions → Revenue Intelligence

## The problem

The app has two places that record revenue and commission:

| | Legacy **Revenue & Commissions** | **Revenue Intelligence** (Stage 4) |
|---|---|---|
| Table | `nrr_revenue_entries` (live in Production, may hold real records) | `nrr_payments` + `nrr_commission_entries` (not yet applied) |
| Model | One row per sale: amount × the client's rate, status from pending to paid | Jobs with an append-only payment ledger, versioned agreements, a delta-only commission ledger |
| Commission | Stored per sale (generated column) | Calculated per payment net of refunds; settlement queue; statements |
| Visible to | All staff who can see the client | Commission: owners and admins only |

Left as they are, the same sale could be entered twice and charged commission twice, and the dashboard would show one set of totals while Revenue Intelligence showed another.

## Decision

**Revenue Intelligence becomes the only system for new work.** The legacy ledger is kept unchanged as read-only, clearly labelled history. Nothing is deleted or migrated, and no Production record is changed by this plan.

## What happens when the migrations are applied

Migration `20261220170000_nrr_review_fixes.sql` plus the app changes on this branch do the following.

1. **New legacy sales are blocked for app users.**
   - The `nrr_revenue_entries_history_only` trigger refuses inserts from the API roles ("New sales are recorded in Revenue Intelligence → Jobs & Payments").
   - Amounts, rates, dates, descriptions and links can't be edited.
   - Existing rows are untouched.
2. **Owed commission can still be closed out.** Owners and admins can move an older sale's payment status on (for example *verified → paid*) or archive it, so money already owed under the old process can be settled where it was recorded.
3. **The old page becomes "Revenue history".**
   - It is listed last in the Revenue intelligence menu.
   - Its banner points to Jobs & Payments and Revenue & Commission.
   - "Record a sale" and link editing are hidden; the footer says the figures are never added to Revenue Intelligence.
   - Before the migrations are applied, the page behaves exactly as today.
4. **Every headline figure comes from the new ledger:**
   - the home dashboard tiles (recovered revenue, outstanding commission);
   - client cards and the client detail page;
   - the attention-queue revenue tile;
   - Atlas's money figures.
   For people without financial access, commission shows "Owners and admins", never £0.
5. **"Record a sale" on a lead becomes "Record a job".** It opens Jobs & Payments with the job pre-linked to that lead, so it can be attributed and checked for duplicates.
6. **Double counting is prevented in the database:**
   - A job whose lead already has an active legacy sale appears in the attribution review as *"Recorded on the legacy page"*.
   - That job earns **no** new commission (`commission_on_legacy_page`).
   - If the team decides the sale belongs in the new ledger, an owner/admin archives the legacy entry; the next commission calculation then picks the job up, exactly once.
   - This is tested in `scripts/db/nrr-migration-review-test.sql`.

## What we don't do

- No legacy rows are deleted, rewritten or copied into the new tables.
- Legacy totals are never added to Revenue Intelligence totals, reports or statements.
- No automatic matching of legacy sales to jobs: a person decides, with the attribution review showing each possible duplicate.

## Operating guidance after go-live

1. Finish any legacy sales still awaiting verification or payment on the Revenue history page.
2. Record all new work as jobs in Jobs & Payments, linked to the lead, quotation or appointment.
3. Set up a commission agreement for each client before calculating commission.
4. Check the attribution review weekly. A "Recorded on the legacy page" item means the sale was already handled the old way.

## Rollback

Rolling back `20261220170000` removes the history-only trigger, so the old page works as before; it changes no data. The app code checks whether the new ledger exists, so with the Revenue Intelligence migrations rolled back the dashboard returns to the legacy figures automatically.
