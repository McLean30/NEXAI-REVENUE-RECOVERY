# Production migration plan, and backup and restore approach

**Status: a PLAN only.**
- Nothing here has been run against the live project (`owjllllafgxokjwuqjlr`).
- No backup has been created or downloaded.

Each step that touches Production needs the owner's explicit, separate approval.

**Never run `scripts/db/nrr-phase2-test.sql`, or any other `scripts/db/*test*.sql` / `verify-migrations.sh`, against Production.** They create and delete fixtures. The scripts refuse hosted URLs, but don't rely on that.

## 1. What will be applied

Live today:
- `hq_shared_workspace`;
- the NRR migrations up to `20261202140000_nrr_push_notifications`.

Pending, in this order:

| Order | File | Purpose | Depends on | Data changed? |
|---|---|---|---|---|
| 1 | `20261203120000_nrr_import_eligibility_review.sql` | Phase 2: Excel/provenance imports, staging, bulk eligibility review, evidence fields, `corporate_subscriber` permission basis | push notifications (audit entity list) | Adds columns and tables. Existing contacts are untouched (verified: 0 legacy rows changed). |
| 2 | `20261204120000_nrr_campaign_edit_tracking.sql` | Phase 3: `content_edited_at` on campaigns | workflow | Adds 1 column and a trigger |
| 3 | `20261205120000_nrr_reply_attribution.sql` | Phase 4: reply and sale attribution, lead actions, inactive inbound capture | Phase 2 (audit rule and policy) | Adds columns and tables. Existing replies become `source = 'manual'`. |
| 4 | `20261206120000_nrr_security_hardening.sql` | Phase 5: function privileges | Phase 4 (guarded if absent) | Privileges only |

**Verified locally** (PostgreSQL with a Supabase auth/roles stub, which now mirrors Supabase's default function grants):
- **Clean apply:** every migration applies in order. Each also applies inside a **single transaction**, which is how the Supabase CLI and MCP apply them. This includes Phase 2's `ALTER TYPE … ADD VALUE`, because the new value is used only inside function bodies and text checks.
- **Test suites:** 9 SQL suites pass, 310 checks. They cover RLS, isolation, NRR 01–04 tables, eligibility safeguards, suppression precedence, commission and attribution, and the privilege allowlist.
- **Data preservation and performance:** 200 legacy contacts are unchanged by the migrations. A 5,000-row import commits in about 4.4 s; a bulk review of 5,200 contacts applies in about 3.7 s. New indexes cover the new foreign keys and filters.
- **Rollbacks:** the chain 0000 → 000 → 00 → 0 runs cleanly. After the Phase 5 rollback, the schema equals Phase 4 apart from the dump order of one identical grant line.
- **Re-running:** re-running the Phase 5 migration is harmless.
- **Each migration file is final.** Changing an applied migration later is not supported; add a new one instead.

**Rollback restrictions:**
- The Phase 4 and Phase 2 rollbacks refuse to run once data that depends on them exists (lead actions, links, Phase 2 evidence and so on).
- After real use, a rollback means **restoring the backup**, not running the rollback scripts.
- The Phase 2 enum value cannot be removed.

**The live database is shared with the Nexai HQ app** (`hq_*`). None of these migrations touch `hq_*` objects. A *restore*, however, affects HQ too (see §3).

## 2. Backup: create, verify, store

Supabase **Free** has no downloadable or point-in-time backups, so take a **logical backup** with `pg_dump` immediately before migrating.

**Tools.** Use the Supabase CLI or `pg_dump`, version **≥ the server's major version**. Check the server version in the SQL Editor with `select version();`.

**Connection.** Use the **session pooler** connection string from *Supabase → Connect*. It is IPv4-compatible.

**Database password.** Type it into the terminal prompt. Never paste it into a chat, file or commit.

On the owner's own computer:

```bash
mkdir -p ~/nrr-backups && chmod 700 ~/nrr-backups && cd ~/nrr-backups
```

```bash
TS=$(date -u +%Y%m%dT%H%MZ)
```

```bash
supabase db dump --db-url "$SUPABASE_DB_URL" -f "roles-$TS.sql" --role-only
```

```bash
supabase db dump --db-url "$SUPABASE_DB_URL" -f "schema-$TS.sql"
```

```bash
supabase db dump --db-url "$SUPABASE_DB_URL" -f "data-$TS.sql" --use-copy --data-only
```

Equivalent with plain `pg_dump`, as a custom-format archive:

```bash
pg_dump "$SUPABASE_DB_URL" --format=custom --no-owner --no-privileges --schema=public --schema=nrr_private --schema=auth --schema=supabase_migrations -f "nrr-full-$TS.dump"
```

**Verify:**

```bash
sha256sum *-"$TS".* > "SHA256SUMS-$TS"
```

```bash
pg_restore --list "nrr-full-$TS.dump" | grep -c "TABLE DATA"
```

Also record row counts in the SQL Editor:

```sql
select 'contacts', count(*) from public.nrr_contacts union all
select 'suppressions', count(*) from public.nrr_contact_suppressions union all
select 'campaigns', count(*) from public.nrr_campaigns union all
select 'replies', count(*) from public.nrr_replies union all
select 'revenue', count(*) from public.nrr_revenue_entries union all
select 'audit', count(*) from public.nrr_audit_events;
```

**Store securely:**
- Encrypt the archive, for example `gpg --symmetric --cipher-algo AES256 nrr-full-$TS.dump`, or keep it in an encrypted disk image.
- Keep two copies: the encrypted file on your computer, plus one offline or private cloud copy.
- Never commit it or upload it to the app.
- The dump contains customer personal data and the `auth` schema (password hashes). Delete it when the agreed retention period ends.

## 3. Rehearse the restore (before migrating)

Restore into a **local, disposable** PostgreSQL or a **throwaway** Supabase project. The second Free project slot works; delete it afterwards. Never restore into Production for a rehearsal.

```bash
createdb nrr_restore_rehearsal
```

```bash
pg_restore --no-owner --no-privileges -d nrr_restore_rehearsal "nrr-full-$TS.dump"
```

Then:
1. Compare the §2 row counts.
2. Apply the four pending migrations to the rehearsal copy, in order.
3. Run `scripts/db/verify-migrations.sh`-style checks, **only against that copy**.
4. Confirm the copy reaches the Phase 5 state with the counts unchanged.

This is also the production-equivalent migration test on real data shapes.

## 4. Apply (after approval; a quiet time; about 15 minutes)

1. **Freeze.** Announce downtime to yourself. Do not use the app, and pause any Make scenarios that write back.
2. **Back up.** Do §2 now, even if a rehearsal backup exists.
3. **Check what is already applied.** Confirm the migration list matches the "live today" set (Supabase → Database → Migrations, or `supabase migration list`).
4. **Apply in order 1 → 4**, one at a time, with `supabase db push`. Alternatively, paste each file whole into the SQL Editor. Stop at the first error, because each file is atomic.
5. **Run the post-checks** (read-only) after each file:
   - the advisor (Security): only `nrr_login_throttle` should be anon-executable after step 4;
   - `select count(*) from public.nrr_contacts;` should equal the backup counts;
   - `select version from supabase_migrations.schema_migrations order by 1 desc limit 5;`.
6. **Deploy the app.** Merge to the Production branch (with approval). The Phase 2–4 code requires these migrations; the Phase 5 code works with or without step 4.
7. **Verify the app:** run sections 1, 4, 5, 9, 10 and 17 of the manual checklist (`docs/phase5-manual-test-checklist.md`).

## 5. If something fails

- **A migration errors:** the transaction rolls back automatically and nothing is half-applied. Don't retry blindly. Copy the error, keep the app on the previous deployment (Vercel → Instant Rollback), and investigate on the rehearsal copy.
- **A migration applies but the app misbehaves:**
  1. Use Vercel Instant Rollback to the previous deployment. This is safe because the migrations only add schema.
  2. Then decide calmly.
- **Data damage, or the need to return to the pre-migration state:**
  1. Restore from the §2 backup into a **new** project, or with `pg_restore --clean` into Production.
  2. With the second option, **note the `hq_*` tables are in the same database**. Restore only the NRR objects, so HQ data written after the backup isn't overwritten:
     - `pg_restore --list` the archive into a file;
     - delete every line that isn't `nrr_*` or `nrr_private`;
     - restore with `pg_restore -L that-file`.

     Rehearse this on the copy first.
- **The rollback scripts** in `supabase/rollbacks/` are only for an unused, freshly migrated database. Their safety stops refuse to run once real Phase 2–4 data exists.
