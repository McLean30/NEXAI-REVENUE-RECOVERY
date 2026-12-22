# NRR commissioning pack (dashboard side)

**Scope:** making what is already built work reliably. No features were added in this stage.

**Branch:** `claude/nrr-multichannel-foundations`. Production (`claude/happy-johnson-sl6po5`, cd8ddff) is unchanged.

**The shared database was not modified.** Every query against it in this stage was read-only.

| File | Contents |
| --- | --- |
| `01-safe-testing.md` | How to test without touching Production records or email capture |
| `02-migration-procedure.md` | Backup, apply, verify, grant, rollback: **21 migrations** (not 8) |
| `03-unsubscribe-and-nrr07.md` | The unsubscribe correction; NRR 07 compatibility |
| `05-environment-checklist.md` | Every environment variable, by integration: have, generate, owner, switch |
| `06-safety-review.md` | Emergency stop, approvals, duplicates, personalisation, opt-outs, isolation |
| `07-commissioning-checklist.md` | Step-by-step commissioning, phases 0–6, with pass conditions |
| `../staging/README.md` | **Isolated staging (chosen test option):** create and connect the free staging project, guarded scripts, fictional data, branch-specific Vercel settings |
| `../../scripts/db/commissioning/` | `01-backup-before-migrations.sql`, `02-verify-after-migrations.sql` (read-only) |

## Corrections made in this stage

All corrections are on the feature branch, test-covered and unapplied to the shared database.

1. **Unsubscribe for personalised emails** (campaigns and follow-ups):
   - a signed, recipient-specific link;
   - a public confirmation page (viewing changes nothing);
   - RFC 8058 one-click;
   - immediate, client-scoped suppression, audited;
   - the reply option kept;
   - no link means no send.
2. **Bulk Brevo drafts** must carry Brevo's `{{ unsubscribe }}` tag, or they can't be approved or sent.
3. **Emergency stop gaps closed.** "All" and the specific stops now also block:
   - bulk Brevo sends;
   - live SMS campaign batches;
   - scheduled jobs.

   Before this, the stops didn't reach those paths.
4. **NRR 07:**
   - accepted without a Textbee message id now means **uncertain**, never accepted;
   - a bare batch "accepted" means every recipient is uncertain;
   - NRR now waits 55 s, and the pages that call NRR 07 allow 90 s.
5. **Development warnings:**
   - the `Date.now()` prerender error on **all 34 dashboard pages** (it came from the shared staff check);
   - the scroll-behaviour warning;
   - one lint warning.

   A dev-mode scan of every page now shows none.

## Results (this stage, local)

| Check | Result |
| --- | --- |
| SQL suites, all 21 outstanding migrations applied (`verify-migrations.sh`) | **31 suites, 1,146 checks, 0 failures** |
| Rollback rehearsal (every migration reversed, then the earlier suites re-run) | pass |
| Concurrency rehearsal | pass |
| Backup script; verification script (on a migrated local copy) | 116 tables and 405 function definitions copied; second run refused; **10/10 checks true** |
| Unit tests | **1,267 passed**, 3 skipped (pre-existing skips) |
| Typecheck, lint | clean |
| Production build | clean (no warnings) |
| Browser suites on the local production build | navigation 21/21, pilot 16/16, alignment 28/28, Build 3 39/39, live integration 18/18, **unsubscribe end-to-end 12/12** |
| Dev warnings scan (34 pages) | none |

## What is working, unverified, blocked

**Working (proven locally against all migrations):** everything in the table above, every page, every safety control in `06-safety-review.md`, and the unsubscribe flow end to end.

**Unverified:**
- **Brevo requirements against current documentation:** Brevo's sites are unreachable from this environment.
- The real NRR 07 duration with the Textbee lookup.
- Behaviour on PostgreSQL 17.12, Production's version; tested locally on 16.15.
- Which environment variables actually exist in Vercel: inferred from working features only.
- Every live provider path (Make, Brevo, Textbee, Microsoft 365). By the rules of this stage, nothing was sent.

**Blocked until the owner acts:**
- **Applying the 21 migrations** to the shared database: owner approval and backups (`02`).
- **Grant script and integration secret:** needs the generated secret.
- **Personalised campaign emails:** need `NRR_PUBLIC_BASE_URL` and `NRR_UNSUBSCRIBE_SECRET`, plus the `/u/` page **deployed to Production**. Recipients can't open Preview links, which sit behind Vercel protection. That deployment needs the owner's approval to change Production.
- **Isolated Preview testing:** a staging Supabase project (option B), which only the owner can create.
- **Bulk Brevo campaigns from this branch:** NRR 03 must add the unsubscribe tag (ChatGPT).
- **Known gap needing a decision:** Brevo bulk-campaign unsubscribes are not imported into NRR suppressions (`03`, "Known gap").

## Next actions

**ChatGPT (Make and providers):**
1. Confirm against current Brevo documentation:
   - custom `List-Unsubscribe` and `List-Unsubscribe-Post` headers on transactional sends are delivered unchanged;
   - NRR's own unsubscribe page is acceptable for transactional marketing;
   - the bulk tag is `{{ unsubscribe }}`;
   - whether transactional sends honour the marketing blocklist.
2. NRR 03: put `<a href="{{ unsubscribe }}">Unsubscribe</a>` in every bulk campaign's HTML.
3. NRR 07:
   - keep `messages[].provider_message_id`, `customer_id` and `phone_number` exactly;
   - return `status: "unknown"` (or a null id) when a lookup fails;
   - measure a 10-recipient simulation and report the time (target under 45 s).
4. Prepare copies of the scenarios for Preview or staging testing (option B); never repoint the live ones.
5. Provide `MAKE_API_ZONE` and `MAKE_API_TOKEN` (scopes `scenarios:run` and `scenarios:read`), and the NRR 07 webhook URL, to the owner, not in chat.

**Owner:**
1. Choose the test option (B recommended); if B, create the free staging project and the Preview-scoped variables.
2. Approve and run the migration window (`02`): backups, the 21 migrations, verification, an email-capture check.
3. Generate the 7 secrets; set `NRR_PUBLIC_BASE_URL` to the Production URL; confirm the existing variables in Vercel (`05`).
4. Decide on the Brevo bulk-unsubscribe gap: import them as suppressions before personalised campaigns, or keep bulk and personalised campaigns apart in the pilot.
5. When ready, approve deploying this branch to Production, with every switch off. Then follow `07-commissioning-checklist.md` from phase 1.
