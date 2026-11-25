#!/usr/bin/env bash
# Apply the Supabase migrations to a throwaway local PostgreSQL database and
# run the RLS smoke test. Requires a local PostgreSQL server and psql.
#   PGDATABASE_ADMIN_URL defaults to the local "postgres" superuser.
set -euo pipefail
cd "$(dirname "$0")/../.."
ADMIN_URL="${PGDATABASE_ADMIN_URL:-postgresql://postgres@localhost:5432/postgres}"
DB="nexai_rr_migration_check"
psql "$ADMIN_URL" -v ON_ERROR_STOP=1 -q -c "drop database if exists $DB" -c "create database $DB"
DB_URL="${ADMIN_URL%/*}/$DB"
psql "$DB_URL" -v ON_ERROR_STOP=1 -q -f scripts/db/supabase-auth-stub.sql
for f in supabase/migrations/*.sql; do
  echo "Applying $f"
  psql "$DB_URL" -v ON_ERROR_STOP=1 -q -f "$f"
done
psql "$DB_URL" -v ON_ERROR_STOP=1 -q -f scripts/db/rls-smoke-test.sql
psql "$ADMIN_URL" -q -c "drop database if exists $DB"
