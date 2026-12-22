#!/usr/bin/env bash
# =============================================================================
# NRR STAGING ONLY. Builds an EMPTY staging Supabase database from scratch:
#   all 37 migrations in order (16 historical + the 21 outstanding), each in its
#   own transaction and recorded in supabase_migrations.schema_migrations, then
#   the staging bootstrap (staging marker, every live switch off).
#
# Run on the owner's own machine (needs psql 15+: macOS `brew install libpq`).
#   bash scripts/staging/apply-to-staging.sh
#
# Safety:
#   * asks for the staging project reference and refuses Production's;
#   * reads the connection string silently (never echoed, never written to disk
#     or shell history) and refuses one that doesn't name the staging project;
#   * refuses a database that already holds NRR tables (it must be empty), so it
#     can't be pointed at the shared Production database by mistake;
#   * stops at the first error (that migration is rolled back).
# =============================================================================
set -euo pipefail
cd "$(dirname "$0")/../.."
PRODUCTION_REF="owjllllafgxokjwuqjlr"

command -v psql >/dev/null || { echo "psql is required (macOS: brew install libpq && brew link --force libpq)."; exit 1; }

read -r -p "Staging project reference (20 characters, from the staging project's URL): " REF
REF=$(echo "$REF" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')
[[ "$REF" =~ ^[a-z0-9]{20}$ ]] || { echo "That isn't a project reference."; exit 1; }
[ "$REF" != "$PRODUCTION_REF" ] || { echo "REFUSED: that is the Production project. Nothing was done."; exit 1; }

echo "Paste the staging connection string (Supabase > Connect > Session pooler; it contains the database password)."
read -r -s -p "Connection string (hidden): " DB_URL; echo
case "$DB_URL" in *"$PRODUCTION_REF"*) echo "REFUSED: the connection string names the Production project. Nothing was done."; exit 1;; esac
case "$DB_URL" in *"$REF"*) ;; *) echo "REFUSED: the connection string doesn't name the staging project $REF."; exit 1;; esac
export PGCONNECT_TIMEOUT=15
q() { psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 "$@"; }

EXISTING=$(q -At -c "select count(*) from information_schema.tables where table_schema = 'public' and table_name like 'nrr\_%'")
if [ "$EXISTING" != "0" ]; then
  echo "REFUSED: this database already has $EXISTING NRR tables. Staging must start empty. Nothing was done."; exit 1
fi
echo "Target is empty. Server: $(q -At -c 'show server_version')"
read -r -p "Apply all migrations to staging project $REF? Type the reference again to confirm: " CONFIRM
[ "$CONFIRM" = "$REF" ] || { echo "Not confirmed. Nothing was done."; exit 1; }

q -c "create schema if not exists supabase_migrations;
      create table if not exists supabase_migrations.schema_migrations (version text primary key, statements text[], name text);"

n=0
for f in supabase/migrations/*.sql; do
  base=$(basename "$f" .sql); version=${base%%_*}; name=${base#*_}
  if [ "$(q -At -c "select count(*) from supabase_migrations.schema_migrations where version = '$version'")" != "0" ]; then continue; fi
  printf '  %-60s ' "$base"
  { echo "begin;"; cat "$f"; echo; echo "insert into supabase_migrations.schema_migrations (version, name) values ('$version', '$name');"; echo "commit;"; } \
    | q -f - >/dev/null || { echo "FAILED. That migration was rolled back; nothing after it was applied."; exit 1; }
  echo ok; n=$((n + 1))
done
echo "$n migrations applied."
q -f scripts/staging/01-staging-bootstrap.sql
echo
echo "Done. Next: create the owner user in Supabase Auth, then run scripts/staging/02-grant-owner.sql and 03-staging-seed.sql (docs/staging/README.md)."
