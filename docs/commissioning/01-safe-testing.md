# Testing the new dashboard without touching Production records or email capture

## The constraint

Preview deployments and Production use **the same Supabase database** (`owjllllafgxokjwuqjlr`). A Preview is therefore not a test environment for data:

- Anything a Preview writes goes into the live records: a client, an import, a campaign, a suppression.
- Email capture (NRR 06) posts to the Production URL. A Preview only receives captured replies if the capture settings are present in that Preview. **They must not be.**

## Options, safest first

| Option | Isolation | Cost | Covers | Status |
| --- | --- | --- | --- | --- |
| **A. Local demo** (`scripts/local-demo/run.sh`) | Complete: local Postgres with all 21 migrations, fictional Glasgow data, mock auth, no network calls; refuses hosted URLs | none | every page, approvals, stops, personalisation, unsubscribe (opt-in `NRR_DEMO_UNSUBSCRIBE_TEST=1`), production build (`NRR_DEMO_PROD=1`) | **working**: used for every check in this pack |
| **B. Separate staging Supabase project** + Preview-scoped environment variables | Complete for data; Make, Brevo and Textbee are still real, so test with fictional contacts and internal addresses and numbers only | free tier, if the organisation has a free project slot (the owner checks; nothing was created) | the real Preview build end to end, including Make scenarios pointed at the Preview | **recommended before migrating the shared database**; owner action |
| **C. Preview on the shared database, after migrating** | None for data. Live switches stay off; work only inside one clearly named internal test client | none | browsing, read-only checks, simulations (SMS simulation, personalisation preview) | allowed under the rules below |

### Option B: steps (owner)

1. In Supabase, create a project (for example `nrr-staging`) on the free plan, if a slot is free. No paid add-ons.
2. Apply every migration to it in order, from the first to `20261225120000`, then the auth stub is not needed (real Supabase Auth). Create the owner user and run `nrr_private.grant_staff`.
3. In Vercel, add `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` for the staging project. Scope them to **Preview** and to the branch `claude/nrr-multichannel-foundations` only. Production keeps its own values.
4. Redeploy the Preview. Its banner and data now come from staging.
5. Point a **copy** of each Make scenario at the Preview's URLs, never the live scenarios. Use fictional contacts and an internal test mailbox and phone.

### Option C: rules while testing on the shared database

- Keep every `*_ENABLED` switch unset in Preview, and every database switch off (verification check 06).
- **Never set the capture variables in Preview:** `NRR_INBOUND_REPLIES_ENABLED`, `NRR_INBOUND_DB_SECRET`, `NRR_RELAY_API_KEY`, `NRR_INBOUND_SIGNING_SECRET`, `NRR_SMS_INBOUND_ENABLED`, `NRR_SMS_DB_SECRET`.
  Without them, the Preview's capture endpoints refuse everything, so NRR 06 can only ever reach Production.
- Never point a live Make scenario at a Preview URL. Vercel deployment protection blocks it anyway, unless the bypass secret is used.
- Create one internal client (for example "NRR Internal Test"), with internal contacts only. Client isolation keeps it separate from the real client.
  Remove it afterwards with the existing client deletion: owner or admin, typed confirmation, audited.
- Do not run imports, segments or campaign syncs for the real client from a Preview.
- Simulations write rows to the new tables, for that test client only. Prefer the local demo for anything repeated.

## What was tested where, in this stage

- Local Postgres 16 (Production is 17.12) with all migrations:
  - 31 SQL suites, 1,146 checks;
  - rollback rehearsal of every migration in reverse;
  - concurrency rehearsal.
- Unit tests (1,267), typecheck, lint, production build.
- Local demo in production mode: the browser suites and the end-to-end unsubscribe test (see the README).
- Nothing was written to the shared database. Every read of it was a read-only query.
