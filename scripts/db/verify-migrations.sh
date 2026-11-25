#!/usr/bin/env bash
# Apply the Revenue Recovery migrations to a throwaway LOCAL PostgreSQL database
# (with a minimal stand-in for Supabase's auth schema and API roles) and run
# the RLS test. Never point this at the shared Supabase project: it creates
# and drops a database.
#   PGDATABASE_ADMIN_URL defaults to the local "postgres" superuser.
set -euo pipefail
cd "$(dirname "$0")/../.."
ADMIN_URL="${PGDATABASE_ADMIN_URL:-postgresql://postgres@localhost:5432/postgres}"
case "$ADMIN_URL" in *supabase.co*|*supabase.com*) echo "Refusing to run against a hosted Supabase database." >&2; exit 2;; esac
DB="nexai_rr_migration_check"
psql "$ADMIN_URL" -v ON_ERROR_STOP=1 -q -c "drop database if exists $DB" -c "create database $DB"
DB_URL="${ADMIN_URL%/*}/$DB"
psql "$DB_URL" -v ON_ERROR_STOP=1 -q -f scripts/db/supabase-auth-stub.sql
for f in supabase/migrations/*.sql; do
  echo "Applying $f"
  psql "$DB_URL" -v ON_ERROR_STOP=1 -q -f "$f"
done
# The RLS test always ends by raising NRR_RLS_REPORT (which rolls it back).
OUT=$(psql "$DB_URL" -q -f scripts/db/nrr-rls-test.sql 2>&1 || true)
psql "$ADMIN_URL" -q -c "drop database if exists $DB"
REPORT=$(echo "$OUT" | grep -o 'NRR_RLS_REPORT.*' || true)
echo "${REPORT:-$OUT}"
echo "$REPORT" | grep -q 'failed=0' && echo "RLS test passed" || { echo "RLS test FAILED"; exit 1; }
