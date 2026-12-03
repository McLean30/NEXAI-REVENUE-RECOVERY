#!/usr/bin/env bash
# LOCAL ONLY. Builds a throwaway database, adds 200 "legacy" contacts BEFORE the
# Phase 2 migration, applies it, checks the legacy rows are untouched, then
# times a 5,000-row import commit and a 5,200-contact bulk review.
set -euo pipefail
cd "$(dirname "$0")/../.."
ADMIN_URL="${PGDATABASE_ADMIN_URL:-postgresql://postgres@localhost:5432/postgres}"
case "$ADMIN_URL" in *supabase.co*|*supabase.com*) echo "Refusing to run against a hosted Supabase database." >&2; exit 2;; esac
DB=nexai_rr_phase2_perf; D="${ADMIN_URL%/*}/$DB"
psql "$ADMIN_URL" -q -c "drop database if exists $DB" -c "create database $DB"
psql "$D" -q -v ON_ERROR_STOP=1 -f scripts/db/supabase-auth-stub.sql
PHASE2=supabase/migrations/20261203120000_nrr_import_eligibility_review.sql
for f in supabase/migrations/*.sql; do [ "$f" = "$PHASE2" ] || psql "$D" -q -v ON_ERROR_STOP=1 -f "$f"; done
psql "$D" -q -v ON_ERROR_STOP=1 >/dev/null <<'EOF'
insert into auth.users values ('00000000-0000-4000-8000-000000000001','owner@perf.test',now());
select nrr_private.grant_staff('owner@perf.test','owner','Owner');
insert into nrr_clients (id,business_name,industry,contact_name,contact_email,commission_rate,status) values ('00000000-0000-4000-8000-0000000000c1','Legacy','Plumbing','Contact Name','c@perf.test',10,'active');
insert into nrr_contacts (client_id,email,first_name,previous_service) select '00000000-0000-4000-8000-0000000000c1','legacy'||g||'@perf.test','L'||g,'Boiler' from generate_series(1,200) g;
create table snap as select * from nrr_contacts;
EOF
psql "$D" -q -v ON_ERROR_STOP=1 -f "$PHASE2"
psql "$D" -At -v ON_ERROR_STOP=1 <<'EOF'
select 'legacy rows changed by migration: ' || count(*) from nrr_contacts c join snap s using (id) where to_jsonb(s) is distinct from (to_jsonb(c) - array['subscriber_type','lawful_basis','evidence_date','permission_scope','eligibility_batch_id','first_import_row']);
set request.jwt.claim.sub = '00000000-0000-4000-8000-000000000001';
set role authenticated;
\timing on
insert into nrr_contact_imports (id,client_id,file_name,file_size_bytes,file_sha256,total_rows) values ('00000000-0000-4000-8000-00000000000a','00000000-0000-4000-8000-0000000000c1','big.csv',100,repeat('e',64),5000);
select 'staged ' || max(nrr_stage_import_rows('00000000-0000-4000-8000-00000000000a', (select jsonb_agg(jsonb_build_object('row_number',g,'email','p'||g||'@perf.test','first_name','P','previous_service','Boiler','last_purchase_date','2024-01-01','eligibility_status','unknown','permission_basis','not_recorded','additional_fields','{}'::jsonb)) from generate_series(b*500+2,b*500+501) g))) from generate_series(0,9) b;
select 'commit ' || nrr_commit_import('00000000-0000-4000-8000-00000000000a', 5000)::text;
select 'preview apply=' || (nrr_preview_eligibility_batch('00000000-0000-4000-8000-0000000000c1','{"mode":"filter","filters":{}}','{"action":"mark_pending_review"}') ->> 'apply');
select 'bulk applied=' || (nrr_apply_eligibility_batch('00000000-0000-4000-8000-0000000000c1','{"mode":"filter","filters":{}}','{"action":"mark_pending_review","confirmed_by_owner":true,"confirmations":{"reviewed_evidence":true}}',5200) ->> 'applied');
EOF
[ -n "${KEEP_DB:-}" ] || psql "$ADMIN_URL" -q -c "drop database if exists $DB"
