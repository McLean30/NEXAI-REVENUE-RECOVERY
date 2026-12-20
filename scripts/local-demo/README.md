# Populated local demo (fictional Glasgow data)

Runs the app against an isolated local database built from the migration files, with two fictional businesses: Glasgow Heating Solutions and Glasgow Electrical Services.

## Run it

```bash
bash scripts/local-demo/run.sh
```

The URL and a one-off fictional owner password are written to `/tmp/nrr-local-demo/credentials.txt`.

```bash
bash scripts/local-demo/run.sh stop
```

## Requirements

- A local PostgreSQL 16 cluster.
- PostgREST v12.2.3 at `../nrr-local-demo/bin/postgrest`, from the official GitHub release.
- The repository's `node_modules`.

## Why it can't reach Production

- **Local database:** the data is in `nrr_local_demo`, a local database. The shared Supabase project is never contacted.
- **No credentials loaded:** the app runs from a separate git worktree with **no `.env.local`**. Only the demo variables are passed, so no real Supabase, Brevo, Make, push or AI keys are loaded.
- **Local API:** `NEXT_PUBLIC_SUPABASE_URL` is a gateway on `127.0.0.1` (`gateway.mjs`). It forwards only to the local PostgREST and signs its own tokens with a per-run secret. The launcher refuses hosted Supabase URLs.
- **Nothing sent:** sending switches are unset, so nothing is emailed, texted or invoiced.

## Notes

- The demo runs the **last committed** code of this checkout.
- Seed data is fictional: `.test` email addresses and 07700 900xxx numbers.
