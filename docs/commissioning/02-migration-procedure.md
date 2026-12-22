# Database backup, migration, verification and rollback

**Scope:** the shared Supabase project (`owjllllafgxokjwuqjlr`), used by both Production and every Preview.

**Status:** prepared and rehearsed locally only. **Nothing has been applied.** Each step needs the owner's go-ahead on the day.

## How many migrations are outstanding: 21, not 8

The shared database's latest applied migration is `20261212120000_nrr_reply_push`, which matches ChatGPT's finding. The repository contains **21** migrations after it, not eight. They must all be applied, in this order:

| # | Migration | What it adds |
| --- | --- | --- |
| 1 | `20261219120000_nrr_multichannel_contacts` | mobile numbers, channel eligibility, SMS/all-channel suppressions |
| 2 | `20261219130000_nrr_sms_foundations` | SMS segments, campaigns, batches, messages, devices, inbound SMS |
| 3 | `20261219140000_nrr_unified_inbox` | unified inbox (channels, classification, priority, stages) |
| 4 | `20261219150000_nrr_atlas` | Atlas conversations and runs |
| 5 | `20261219160000_nrr_sms_controls_and_integrations` | SMS limits, controls, reconciliation, schedules |
| 6 | `20261220120000_nrr_quotation_recovery` | quotations |
| 7 | `20261220130000_nrr_fill_my_diary` | diary gaps and matching |
| 8 | `20261220140000_nrr_jobs_payments` | jobs, payments ledger, attribution |
| 9 | `20261220150000_nrr_commission` | commission agreements, ledger, statements |
| 10 | `20261220160000_nrr_reports_overview` | report snapshots, revenue overview |
| 11 | `20261220170000_nrr_review_fixes` | review corrections to 6–10 |
| 12 | `20261221120000_nrr_customer_intelligence` | catalogue, rules, opportunities, scanner |
| 13 | `20261221130000_nrr_prospect_audits` | prospect audits |
| 14 | `20261222120000_nrr_send_boundary` | stricter send boundary (replaces 2 RPCs used by Production, same signatures) |
| 15 | `20261222130000_nrr_scheduled_jobs` | scheduled job runner (nothing is scheduled) |
| 16 | `20261222140000_nrr_conversations` | conversations, reply drafts |
| 17 | `20261222150000_nrr_assist_handover` | Atlas assist, knowledge, handover |
| 18 | `20261222160000_nrr_followups_alerts` | follow-up sequences, alerts |
| 19 | `20261223120000_nrr_live_integration` | dispatch records, pre-send checks, emergency stops, plan limits |
| 20 | `20261224120000_nrr_personalisation_alignment` | verified personalisation context |
| 21 | `20261225120000_nrr_pilot_corrections` | late confirmation, individual sends, **unsubscribe**, NRR 07 ids, stop coverage |

After the migrations comes `scripts/db/live-integration-grant-service-functions.sql`. It is a separate, later step: it opens the secret-gated service functions to the API role.

### Effect on the live dashboard (Production, commit cd8ddff)

- cd8ddff calls 39 database functions. The migrations replace four of them, and keep each one's exact signature:
  - `nrr_commit_import` and `nrr_match_contacts_extended` (multichannel);
  - `nrr_begin_campaign_send` and `nrr_campaign_audience_export` (send boundary, plus the emergency stop).

  Every change only adds protection. Contacts that were eligible before stay eligible, unless they now have a suppression or a personalisation exclusion.
- **Email capture (NRR 06)** goes through `nrr_capture_inbound_reply`, which no migration touches. The SQL suites check that capture still works after every migration.
- Every new table has RLS on. Every new switch defaults to **off**. Every service function stays closed to the API roles until the grant script runs.

### Drift between Production and the repository (checked read-only)

For the migrations up to 20261212, Production matches the repository exactly on columns (368), policies (60) and function names (106).

Two function bodies have different checksums: `nrr_import_contacts_batch` and `nrr_private.guard_suppression`. With comments and whitespace removed, their checksums are **identical**. Only comment text differs, from the way they were applied, so this is harmless. Migration 1 replaces both functions anyway.

## Step 0. Before starting

1. Pick a quiet window. Email capture keeps working during the migration, but avoid importing contacts or sending a campaign at the same time.
2. Confirm that Production is still on `claude/happy-johnson-sl6po5` at cd8ddff, and that no live switch is set.
3. Announce a freeze: no Make scenario edits that write to NRR during the window.

## Step 1. Backups (two independent copies)

1. **Platform backup:** take one in the Supabase dashboard (Database → Backups), or check that today's daily backup exists. Note its time.
2. **Logical dump (recommended):** run this on the owner's machine with the database connection string. The password is never written into a file or into chat.

```bash
pg_dump "$SUPABASE_DB_URL" --schema=public --schema=nrr_private --schema=supabase_migrations --no-owner --format=custom --file nrr-before-commissioning.dump
```

3. **In-database copy:** run `scripts/db/commissioning/01-backup-before-migrations.sql` once.
   - It creates `nrr_backup_<YYYYMMDD>c` with a copy of every `nrr_*` table, the `nrr_private` config tables, every NRR function definition, the applied-migration list and a row-count manifest.
   - It is additive and closed to the API roles. It refuses to run twice on the same day.
   - It was tested locally: 116 tables and 405 function definitions copied, and a second run was refused.

## Step 2. Apply the 21 migrations, in order

Apply each file in the order above, one at a time. Use the Supabase SQL editor, the Supabase MCP `apply_migration` (name = file name without the timestamp), or `supabase db push`.

- Stop at the first error. Do not edit a migration on the fly.
- `apply_migration` and `supabase db push` run each file in one transaction, so a failed file leaves nothing half-applied.
- In the SQL editor, wrap each file in `begin;` … `commit;` yourself; the files don't contain one.
- Do not run the grant script yet.

## Step 3. Verify (read-only)

1. Run query A of `scripts/db/commissioning/02-verify-after-migrations.sql`. All 10 rows must say `ok = true`. Locally: 10/10.
2. Run query B with the backup schema's name. "now" must be greater than or equal to "at_backup" for every table.
3. Check email capture in the dashboard:
   - Replies & Leads still lists the existing replies;
   - the latest inbound message is still shown;
   - send one test reply to the capture address and confirm it appears. This is NRR 06 as today, not a new channel.
4. Open the Production dashboard (cd8ddff). Clients, contacts, campaigns and replies all load. Nothing about Production changes.

## Step 4. Grant script (only at activation, later)

This step is not part of the migration window. It comes when the first live channel is commissioned:

1. Generate `NRR_INTEGRATION_DB_SECRET` (see the environment checklist) and set it in Vercel for the target environment.
2. As the database owner, run the following, then `scripts/db/live-integration-grant-service-functions.sql`:

```sql
update nrr_private.integration_config set secret_sha256 = encode(sha256(convert_to('<value>', 'UTF8')), 'hex') where id = 1;
```

3. Re-run query A. Check 04 now reads `false` (expected), and every other row stays `true`.

## Rollback

**Rolling back the code** needs nothing: Production stays on cd8ddff throughout.

**Rolling back the database:**

1. Close the grants first, if the grant script ran: run `scripts/db/live-integration-grant-service-functions.sql` with "grant … to" replaced by "revoke … from", as its header says.
2. Run the rollback files in **reverse** order, newest first, one at a time:
   `supabase/rollbacks/20261225120000_…` → `20261224120000_…` → … → `20261219120000_nrr_multichannel_contacts.rollback.sql`.
   - Each one restores any function it replaced, exactly as it was before (`nrr_private.replaced_functions`).
   - Then delete the matching rows from `supabase_migrations.schema_migrations`.
3. Re-run the read-only checks from the earlier reply-push release:
   - capture works;
   - the Production pages load;
   - row counts are the same as the backup manifest for every pre-existing table.
4. **Last resort:** restore the platform backup or the `pg_dump`. Data written after the backup (new replies captured during the window) would then need re-importing from the backup schema.

**Rehearsed locally:**
- `scripts/db/rehearse-rollbacks.sh`: every rollback applied in reverse, then every pre-existing SQL suite re-run green;
- `scripts/db/rehearse-concurrency.sh`: green.

**What a rollback loses:** rows written into the new tables (SMS, conversations, follow-ups and so on). Right after migrating there are none: check 08.
