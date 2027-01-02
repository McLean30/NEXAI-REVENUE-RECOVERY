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
# Each RLS test always ends by raising NRR_RLS_REPORT (which rolls it back).
STATUS=0
for t in scripts/db/nrr-rls-test.sql scripts/db/nrr-contacts-rls-test.sql scripts/db/nrr-workflow-rls-test.sql scripts/db/nrr-owner-access-test.sql scripts/db/nrr-push-rls-test.sql scripts/db/nrr-phase2-test.sql scripts/db/nrr-phase3-test.sql scripts/db/nrr-phase4-test.sql scripts/db/nrr-phase5-test.sql scripts/db/nrr-phase6-test.sql scripts/db/nrr-client-deletion-test.sql scripts/db/nrr-simple-eligibility-test.sql scripts/db/nrr-reply-routing-test.sql scripts/db/nrr-campaign-delivery-test.sql scripts/db/nrr-reply-push-test.sql scripts/db/nrr-multichannel-contacts-test.sql scripts/db/nrr-sms-foundations-test.sql scripts/db/nrr-unified-inbox-test.sql scripts/db/nrr-atlas-test.sql scripts/db/nrr-sms-controls-test.sql scripts/db/nrr-revenue-intelligence-test.sql scripts/db/nrr-migration-review-test.sql scripts/db/nrr-customer-intelligence-test.sql scripts/db/nrr-send-boundary-test.sql scripts/db/nrr-scheduled-jobs-test.sql scripts/db/nrr-conversations-test.sql scripts/db/nrr-assist-handover-test.sql scripts/db/nrr-followups-test.sql scripts/db/nrr-live-integration-test.sql scripts/db/nrr-personalisation-test.sql scripts/db/nrr-pilot-corrections-test.sql scripts/db/nrr-import-performance-test.sql scripts/db/nrr-production-corrections-test.sql scripts/db/nrr-final-corrections-test.sql scripts/db/nrr-followup-e2e-test.sql scripts/db/nrr-followup-timing-test.sql scripts/db/nrr-followup-sms-strategies-test.sql scripts/db/nrr-sms-gateway-availability-test.sql; do
  OUT=$(psql "$DB_URL" -q -f "$t" 2>&1 || true)
  REPORT=$(echo "$OUT" | grep -o 'NRR_RLS_REPORT.*' || true)
  echo "$t: ${REPORT:-$OUT}"
  echo "$REPORT" | grep -q 'failed=0 ' || STATUS=1
done
psql "$ADMIN_URL" -q -c "drop database if exists $DB"
[ $STATUS -eq 0 ] && echo "RLS tests passed" || { echo "RLS tests FAILED"; exit 1; }
