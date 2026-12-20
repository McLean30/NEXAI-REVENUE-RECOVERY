#!/usr/bin/env bash
# LOCAL ONLY. Two real database sessions race for (1) the last appointment
# place and (2) the same payment idempotency key. Exactly one of each must
# succeed. Never point this at a shared database.
# Run as postgres:  su postgres -c "cd $(pwd) && bash scripts/db/rehearse-concurrency.sh"
set -uo pipefail
DB=nrr_concurrency_rehearsal
psql -q -d postgres -c "drop database if exists $DB" -c "create database $DB" 2>/dev/null
psql -q -v ON_ERROR_STOP=1 -d $DB -f scripts/db/supabase-auth-stub.sql >/dev/null
for f in supabase/migrations/*.sql; do psql -q -v ON_ERROR_STOP=1 -d $DB -f "$f" >/dev/null 2>&1 || { echo "MIGRATION FAILED $f"; exit 1; }; done

U=aaaaaaaa-0000-4000-8000-000000000001; C=cccccccc-0000-4000-8000-000000000001; S=dddddddd-0000-4000-8000-000000000001
K1=eeeeeeee-0000-4000-8000-000000000001; K2=eeeeeeee-0000-4000-8000-000000000002; J=ffffffff-0000-4000-8000-000000000001
psql -q -v ON_ERROR_STOP=1 -d $DB >/dev/null <<SQL
insert into auth.users (id, email, email_confirmed_at) values ('$U', 'race-owner@nexai.test', now());
select nrr_private.grant_staff('race-owner@nexai.test', 'owner', 'Race Owner');
insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status) values ('$C', 'Race Ltd', 'Other', 'Contact', 'c@race.test', 10, 'active');
insert into public.nrr_contacts (id, client_id, email, first_name) values ('$K1', '$C', 'k1@race.test', 'One'), ('$K2', '$C', 'k2@race.test', 'Two');
insert into public.nrr_capacity_slots (id, client_id, service_category, slot_date, start_time, end_time, duration_minutes, slots_total, min_notice_hours)
  values ('$S', '$C', 'Repair', (now() at time zone 'Europe/London')::date + 5, '10:00', '11:00', 60, 1, 0);
insert into public.nrr_jobs (id, client_id, contact_id, description, lead_received_on) values ('$J', '$C', '$K1', 'Race job', '2026-11-01');
SQL

claim() { # $1 contact
  psql -qAt -d $DB 2>&1 <<SQL
begin;
select set_config('request.jwt.claim.sub', '$U', true);
set local role authenticated;
select public.nrr_capacity_claim('$S', '$1', 'booking', null, null) ->> 'status';
select pg_sleep(1.5);
commit;
SQL
}
claim $K1 > /tmp/race1.out & claim $K2 > /tmp/race2.out & wait
OK=$(cat /tmp/race1.out /tmp/race2.out | grep -c '^confirmed$')
FULL=$(cat /tmp/race1.out /tmp/race2.out | grep -c 'No appointments left\|availability is filled')
ROWS=$(psql -qAt -d $DB -c "select count(*) from public.nrr_capacity_claims where slot_id = '$S' and status in ('held','confirmed')")
[ "$OK" = "1" ] && [ "$FULL" = "1" ] && [ "$ROWS" = "1" ] && echo "PASS last place: one booking, one refused" || { echo "FAIL last place: ok=$OK refused=$FULL rows=$ROWS"; cat /tmp/race1.out /tmp/race2.out; }

pay() {
  psql -qAt -d $DB 2>&1 <<SQL
begin;
select set_config('request.jwt.claim.sub', '$U', true);
set local role authenticated;
select public.nrr_record_payment('{"job_id":"$J","kind":"final","amount_pence":50000,"received_on":"2026-12-01","idempotency_key":"race-key-0001"}'::jsonb) ->> 'duplicate';
select pg_sleep(1.5);
commit;
SQL
}
pay > /tmp/race3.out & pay > /tmp/race4.out & wait
PAYS=$(psql -qAt -d $DB -c "select count(*) from public.nrr_payments where idempotency_key = 'race-key-0001'")
DUP=$(cat /tmp/race3.out /tmp/race4.out | grep -c '^true$')
[ "$PAYS" = "1" ] && [ "$DUP" = "1" ] && echo "PASS duplicate payment: one row, one reported as duplicate" || { echo "FAIL duplicate payment: rows=$PAYS duplicates=$DUP"; cat /tmp/race3.out /tmp/race4.out; }

sync() {
  psql -qAt -d $DB 2>&1 <<SQL
begin;
select public.nrr_commission_sync('$C') ->> 'entries_added';
select pg_sleep(1);
commit;
SQL
}
psql -q -d $DB >/dev/null <<SQL
insert into public.nrr_commission_agreements (client_id, effective_from, commission_bps) values ('$C', '2026-01-01', 1000);
update public.nrr_jobs set attribution_status = 'attributed', campaign_id = null where id = '$J';
SQL
psql -q -d $DB -c "insert into public.nrr_campaigns (id, client_id, name, target_segment, subject, email_body) values ('$S', '$C', 'Race', 'All', 'Hi', 'Hi'); update public.nrr_jobs set campaign_id = '$S' where id = '$J'; update public.nrr_payments set verification_status = 'verified' where job_id = '$J';" >/dev/null
sync > /tmp/race5.out & sync > /tmp/race6.out & wait
TOTAL=$(psql -qAt -d $DB -c "select coalesce(sum(amount_pence),0) from public.nrr_commission_entries where client_id = '$C'")
[ "$TOTAL" = "5000" ] && echo "PASS simultaneous commission calculation: £50.00 once" || { echo "FAIL commission: total=$TOTAL"; cat /tmp/race5.out /tmp/race6.out; }
psql -q -d postgres -c "drop database if exists $DB"
