# Permanent client deletion

**Status (5 Dec 2026):**
- The database update `20261208120000_nrr_client_deletion` has been applied to the live project.
- The app is on Vercel Preview only. Not merged or deployed to Production.

## Using it

1. Client page → **Delete client**, the red button next to Edit and Archive. Only an owner or admin sees and can use it.
2. **The confirmation shows:**
   - the client's name;
   - counts of customer records, imports, segments, campaigns, replies and leads, lead actions, revenue records and analyses;
   - the sales and commission that will leave the portfolio totals;
   - any Brevo lists or drafts recorded for the client.
3. **Confirm:** type the exact business name. The delete button stays disabled until it matches.
4. **After deletion:**
   - every page is refreshed and you land on Clients;
   - a notice says what was removed and lists any Brevo items still to remove.

## What is deleted (inside Revenue Recovery)

Everything belonging to that client is deleted in **one database transaction** (`nrr_delete_client`): if any step fails, nothing is deleted.

| Area | Removed |
|---|---|
| Client | Profile, contact details, internal notes, staff access to that client |
| Customers | Customer records, imports and import rows, eligibility reviews and evidence, suppressions, customer history |
| Segments | Saved segments, memberships and exclusions |
| AI and campaigns | NRR 01 analyses, NRR 02 drafts (copy, strategies, edits), segment links, Brevo ids and audience records |
| Leads and revenue | Replies, captured messages, lead actions and notes, sales, recovered revenue and commission |
| History | The client's activity/audit history and notifications |

**Kept:**
- other clients' data;
- staff accounts;
- settings and push subscriptions;
- the Marketing HQ (`hq_*`) tables.

A single anonymous entry records that a deletion happened: counts and numeric Brevo ids only, with no name and no customer details.

**Safety:**
- **Permissions:** the database re-checks that you are an active owner or admin, and checks the typed name.
- **Simultaneous requests:** two at once are safe. The second finds nothing.
- **Cross-client protection:** if another client's records ever pointed at this client, the deletion is refused rather than touching them.
- **Security advisor:** it lists `nrr_delete_client` and `nrr_client_deletion_summary` as signed-in-callable definer functions. That is intentional: both refuse anyone who isn't an owner or admin, and anon can't call them.

## Brevo (outside Revenue Recovery)

Deleting a client in NRR **does not delete anything in Brevo.**

- The confirmation lists the client's NRR-created Brevo **contact lists** (from NRR 05) and **unsent drafts** (from NRR 03).
- **Manual (default):** after deletion, the Clients page lists those items. Remove them in Brevo yourself, in the folder `NRR | <client>`. Never delete contacts, which are shared across your Brevo account.
- **Automatic (optional, Brevo clean-up scenario):** once a Make.com scenario exists and `MAKE_BREVO_CLEANUP_WEBHOOK_URL` is set, the confirmation offers "Also ask Brevo clean-up…".
  - The scenario only ever gets list ids and draft ids. Contract: `docs/brevo-cleanup-contract.md`.
  - Only items Brevo **confirms** are shown as deleted; everything else is listed for you to check.
- Make.com and Brevo were not changed.

## Can't be deleted automatically

- **Brevo lists, drafts and the client folder:** manual until the Brevo clean-up scenario exists.
- **Brevo contacts:** never deleted by design. They may belong to other clients' lists.
- **Copies outside the database:**
  - CSV audience files you downloaded;
  - emails already sent from Brevo;
  - Make.com execution history (Make keeps request logs for its retention period);
  - Vercel/Supabase logs;
  - the in-database backup snapshots `nrr_backup_20261203` and `nrr_backup_20261205`. These contain copies of earlier data. Drop them once you approve.

## Tests

- **Local SQL (`scripts/db/nrr-client-deletion-test.sql`, 36 checks):**
  - Two fictional clients, with data in every table.
  - Access: operator, viewer and anon are refused; a wrong or missing name deletes nothing.
  - A forced failure part-way rolls everything back, and a cross-client reference blocks the deletion.
  - The owner deletion leaves 0 rows in all 18 tables, and the other client is byte-for-byte unchanged.
  - The anonymous record holds no name; a repeat request is refused cleanly.
  - Exclusion protection still applies elsewhere.
- **App (`tests/client-deletion.test.tsx`, 12 tests):**
  - role gating and error mapping;
  - one transactional call, then the refresh;
  - The Brevo clean-up scenario only when requested and configured, and only confirmed results shown as deleted;
  - the dialog's typed-name gate;
  - the Clients page notice.
- **Live (5 Dec 2026):**
  1. Created "NRR Deletion Test Ltd (fictional)" as the owner: 6 customers, 2 segments with 6 memberships (1 excluded), 1 analysis, 2 campaigns, 1 reply, 1 lead action, 1 sale.
  2. A wrong-name attempt was refused.
  3. The deletion removed everything: 0 rows left in every table, and no text mention.
  4. A repeat request was refused ("Client not found").
  5. Nexai Digital's data fingerprint was identical before and after.
