#!/usr/bin/env bash
# LOCAL ONLY. Builds the populated demo database (nrr_local_demo) from the
# migrations and the fictional Glasgow seed. Run as the postgres OS user.
# Usage: setup-db.sh <authenticator-password> <owner-uuid> <owner-email>
set -euo pipefail
cd "$(dirname "$0")/../.."
DB=nrr_local_demo
PW="$1"; OWNER_ID="$2"; OWNER_EMAIL="$3"
psql -q -d postgres -c "drop database if exists $DB" -c "create database $DB" >/dev/null
psql -q -v ON_ERROR_STOP=1 -d $DB -f scripts/db/supabase-auth-stub.sql >/dev/null
for f in supabase/migrations/*.sql; do psql -q -v ON_ERROR_STOP=1 -d $DB -f "$f" >/dev/null 2>&1 || { echo "MIGRATION FAILED $f"; exit 1; }; done
psql -q -v ON_ERROR_STOP=1 -d $DB >/dev/null <<SQL
-- PostgREST 12 passes the JWT as request.jwt.claims (JSON); the stub reads request.jwt.claim.sub.
create or replace function auth.uid() returns uuid language sql stable as \$\$
  select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''), nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid
\$\$;
do \$\$ begin
  if not exists (select 1 from pg_roles where rolname = 'nrr_demo_authenticator') then create role nrr_demo_authenticator login noinherit; end if;
end \$\$;
alter role nrr_demo_authenticator password '$PW';
grant anon, authenticated to nrr_demo_authenticator;
SQL
psql -q -v ON_ERROR_STOP=1 -d $DB -v owner_id="$OWNER_ID" -v owner_email="$OWNER_EMAIL" -f scripts/local-demo/seed-glasgow.sql >/dev/null
# Customer Intelligence (Build 2) — the setting is per session, so pass the owner again.
psql -q -v ON_ERROR_STOP=1 -d $DB -c "select set_config('demo.owner', '$OWNER_ID', false)" -f scripts/local-demo/seed-customer-intelligence.sql >/dev/null
# Conversations, replies and follow-ups (Build 3).
psql -q -v ON_ERROR_STOP=1 -d $DB -c "select set_config('demo.owner', '$OWNER_ID', false)" -f scripts/local-demo/seed-conversations.sql >/dev/null
# Mandatory personalisation (quotation follow-up email, service-reminder SMS, mixed audience).
psql -q -v ON_ERROR_STOP=1 -d $DB -c "select set_config('demo.owner', '$OWNER_ID', false)" -f scripts/local-demo/seed-personalisation.sql >/dev/null
# Clean fictional campaign examples (completed service, open quotation, missing facts, opted out).
psql -q -v ON_ERROR_STOP=1 -d $DB -f scripts/local-demo/seed-campaign-examples.sql >/dev/null
psql -qAt -d $DB -c "select nrr_private.new_login_throttle_secret()"
