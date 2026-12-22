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

# Shared contact cap (email + SMS): limit 1 contact in 30 days. An email send and a text to the
# same customer start at the same moment; the per-client lock lets exactly one reserve the contact.
C2=cccccccc-0000-4000-8000-000000000002; K9=eeeeeeee-0000-4000-8000-000000000009; SG=bbbbbbbb-0000-4000-8000-000000000009
EC=aaaaaaaa-1111-4000-8000-000000000009; SC=aaaaaaaa-2222-4000-8000-000000000009; BT=aaaaaaaa-3333-4000-8000-000000000009
FP=$(printf 'race-fp' | sha256sum | cut -d' ' -f1)
psql -q -v ON_ERROR_STOP=1 -d $DB >/dev/null <<SQL
insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status) values ('$C2', 'Cap Race Ltd', 'Other', 'Contact', 'c@cap.test', 10, 'active');
insert into public.nrr_contacts (id, client_id, email, mobile_e164, first_name) values ('$K9', '$C2', 'cap@race.test', '+447700900999', 'Cap');
update public.nrr_contacts set eligibility_status = 'verified_eligible', eligibility_reason = 'documented_consent', sms_eligibility_status = 'verified_eligible', sms_consent_source = 'Fictional', sms_consent_date = current_date where id = '$K9';
insert into public.nrr_intel_settings (client_id, max_contacts_30_days, email_cooldown_days, sms_cooldown_days, cross_channel_cooldown_days) values ('$C2', 1, 0, 0, 0);
insert into public.nrr_segments (id, client_id, name, kind, rule) values ('$SG', '$C2', 'All', 'membership', '{"source":"race"}');
insert into public.nrr_segment_members (segment_id, client_id, contact_id) values ('$SG', '$C2', '$K9');
insert into public.nrr_campaigns (id, client_id, name, target_segment, subject, email_body, segment_id) values ('$EC', '$C2', 'Cap email', 'All', 'Hi', 'Hi', '$SG');
update public.nrr_campaigns set live_draft = true, brevo_campaign_id = '909', brevo_campaign_status = 'draft', brevo_created_at = now(), brevo_verified_at = now(), brevo_list_id = 9,
  sender_email = 's@cap.test', reply_to = 'r@cap.test', recipient_count = 1, audience_sha256 = encode(sha256(convert_to('cap@race.test', 'UTF8')), 'hex'), approved_at = now(), approval_fingerprint = '$FP' where id = '$EC';
insert into public.nrr_sms_campaigns (id, client_id, name, body, segment_id) values ('$SC', '$C2', 'Cap text', 'Hi', '$SG');
insert into public.nrr_sms_batches (id, client_id, sms_campaign_id, request_id, batch_no, recipient_count, simulation) values ('$BT', '$C2', '$SC', gen_random_uuid(), 1, 1, false);
SQL
email_send() {
  psql -qAt -d $DB 2>&1 <<SQL
begin;
select set_config('request.jwt.claim.sub', '$U', true);
set local role authenticated;
select public.nrr_begin_campaign_send('$EC', '$FP') ->> 'status';
select pg_sleep(1.5);
commit;
SQL
}
sms_send() {
  psql -qAt -d $DB 2>&1 <<SQL
begin;
insert into public.nrr_sms_messages (client_id, sms_campaign_id, batch_id, contact_id, phone_e164, body, status) values ('$C2', '$SC', '$BT', '$K9', '+447700900999', 'Hi', 'queued');
select 'texted';
select pg_sleep(1.5);
commit;
SQL
}
email_send > /tmp/race7.out & sms_send > /tmp/race8.out & wait
TOUCHES=$(psql -qAt -d $DB -c "select count(*) from public.nrr_contact_touches where contact_id = '$K9' and status in ('reserved','sent','uncertain')")
SENT=$(grep -c '^sending$' /tmp/race7.out); TEXTED=$(grep -c '^texted$' /tmp/race8.out)
[ "$TOUCHES" = "1" ] && [ $((SENT + TEXTED)) = "1" ] && echo "PASS shared email/SMS cap: one contact reserved, the other refused" || { echo "FAIL shared cap: touches=$TOUCHES email=$SENT sms=$TEXTED"; cat /tmp/race7.out /tmp/race8.out; }

# 5. Overlapping job runs: while one session holds the job, a second tick records "skipped" and does nothing.
psql -q -d $DB -c "update public.nrr_job_schedules set enabled = true where job = 'prospect_cleanup'" >/dev/null
hold() { psql -qAt -d $DB -c "select pg_advisory_lock(hashtext('nrr_job'), hashtext('prospect_cleanup')), pg_sleep(2), pg_advisory_unlock(hashtext('nrr_job'), hashtext('prospect_cleanup'))" >/dev/null; }
tick() { sleep 0.5; psql -qAt -d $DB -c "select nrr_private.run_job('prospect_cleanup', 'schedule') ->> 'status'"; }
hold & tick > /tmp/race9.out; wait
SKIPPED=$(cat /tmp/race9.out)
AFTER=$(psql -qAt -d $DB -c "select nrr_private.run_job('prospect_cleanup', 'schedule') ->> 'status'")
RUNS=$(psql -qAt -d $DB -c "select count(*) filter (where status = 'skipped') || '/' || count(*) filter (where status = 'succeeded') from public.nrr_job_runs where job = 'prospect_cleanup'")
[ "$SKIPPED" = "skipped" ] && [ "$AFTER" = "succeeded" ] && [ "$RUNS" = "1/1" ] && echo "PASS overlapping job run: second caller skipped, then one run" || echo "FAIL overlap: during=$SKIPPED after=$AFTER runs=$RUNS"

# 6. Duplicate clicks on "Simulate reply": two different keys at once -> one reply, one refusal.
psql -q -v ON_ERROR_STOP=1 -d $DB >/dev/null <<SQL
insert into auth.users (id, email, email_confirmed_at) values ('$U', 'race-owner@nexai.test', now()) on conflict do nothing;
SQL
RC=$(psql -qAt -d $DB -c "insert into public.nrr_clients (business_name, industry, contact_name, contact_email, commission_rate, status) values ('Reply Race', 'Heating', 'Race Contact', 'rr@race.test', 10, 'active') returning id" | head -1)
RK=$(psql -qAt -d $DB -c "insert into public.nrr_contacts (client_id, email, first_name) values ('$RC', 'rr-customer@race.test', 'Race') returning id" | head -1)
psql -qAt -d $DB -c "insert into public.nrr_replies (client_id, contact_id, campaign_name, reply_text, category, summary, recommended_action, received_at) values ('$RC', '$RK', 'Race', 'Please call me', 'interested', 'R', 'R', now())" >/dev/null
RD=$(psql -qAt -d $DB <<SQL | tail -1
select set_config('request.jwt.claim.sub', '$U', false);
set role authenticated;
select (public.nrr_reply_approve((public.nrr_reply_draft_save((select id from public.nrr_conversations where client_id = '$RC'), 0, 'email', 'Re: your enquiry', 'Thanks, we will call you today.', 'operator', false)).id, 1)).id;
SQL
)
rsend() { psql -qAt -d $DB 2>&1 <<SQL
select set_config('request.jwt.claim.sub', '$U', false);
set role authenticated;
select public.nrr_reply_send('$RD', 1, '$1', true) ->> 'status';
SQL
}
rsend race-key-aaaa1 > /tmp/race10.out & rsend race-key-bbbb2 > /tmp/race11.out & wait
SIMS=$(psql -qAt -d $DB -c "select count(*) from public.nrr_conversation_messages where source_kind = 'reply_draft' and source_id = '$RD'")
OKS=$(cat /tmp/race10.out /tmp/race11.out | grep -c '^simulated$')
[ "$SIMS" = "1" ] && [ "$OKS" = "1" ] && echo "PASS duplicate reply clicks: one simulated reply, one refused" || { echo "FAIL reply race: messages=$SIMS ok=$OKS"; cat /tmp/race10.out /tmp/race11.out; }

# 7. Two simultaneous individual-email claims for the same campaign: no recipient is claimed twice.
IC=$(psql -qAt -d $DB -c "insert into public.nrr_clients (business_name, industry, contact_name, contact_email, commission_rate, status) values ('Individual Race', 'Heating', 'Contact', 'ir@race.test', 10, 'active') returning id" | head -1)
psql -q -v ON_ERROR_STOP=1 -d $DB >/dev/null <<SQL
insert into public.nrr_contacts (client_id, email, first_name, last_completed_service, last_service_date)
  select '$IC', 'ir' || g || '@race.test', 'Name' || chr(64 + g), 'boiler service', '2025-03-01' from generate_series(1, 12) g;
update public.nrr_contacts set eligibility_status = 'verified_eligible', eligibility_reason = 'documented_consent' where client_id = '$IC';
insert into public.nrr_segments (id, client_id, name, kind, rule) values ('99999999-0000-4000-8000-000000000001', '$IC', 'IR all', 'membership', '{"source":"race"}');
insert into public.nrr_segment_members (segment_id, client_id, contact_id) select '99999999-0000-4000-8000-000000000001', '$IC', id from public.nrr_contacts where client_id = '$IC';
insert into public.nrr_campaigns (id, client_id, name, target_segment, subject, email_body, segment_id, personalisation_basis, delivery_mode)
  values ('99999999-0000-4000-8000-000000000002', '$IC', 'IR', 'All', 'S', 'Hi {{first_name}}', '99999999-0000-4000-8000-000000000001', 'completed_service', 'individual_personalised');
update nrr_private.personal_email_config set enabled = true;
SQL
FPI=$(printf 'f%.0s' $(seq 1 64))
psql -qAt -d $DB >/dev/null <<SQL
select set_config('request.jwt.claim.sub', '$U', false); set role authenticated;
select public.nrr_personal_email_approve('99999999-0000-4000-8000-000000000002', '$FPI', 12);
SQL
iclaim() { psql -qAt -d $DB 2>&1 <<SQL
begin;
select set_config('request.jwt.claim.sub', '$U', true); set local role authenticated;
select jsonb_array_length(public.nrr_personal_email_claim('99999999-0000-4000-8000-000000000002', '$FPI', 10) -> 'claimed');
select pg_sleep(1.5);
commit;
SQL
}
iclaim > /tmp/race12.out & iclaim > /tmp/race13.out & wait
TOTAL=$(cat /tmp/race12.out /tmp/race13.out | grep -E '^[0-9]+$' | paste -sd+ | bc)
CLAIMED=$(psql -qAt -d $DB -c "select count(*) || '/' || count(distinct contact_id) from public.nrr_campaign_recipient_sends where campaign_id = '99999999-0000-4000-8000-000000000002' and status = 'claimed'")
[ "$TOTAL" = "12" ] && [ "$CLAIMED" = "12/12" ] && echo "PASS individual email claims: 12 recipients, each claimed once across two workers" || { echo "FAIL individual claims: total=$TOTAL claimed=$CLAIMED"; cat /tmp/race12.out /tmp/race13.out; }
psql -qAt -d $DB -c "update nrr_private.personal_email_config set enabled = false" >/dev/null

# 8. Two late confirmations of the same uncertain reply at once: exactly one confirms.
SEC=race-integration-secret-0123456789abcdef
psql -q -v ON_ERROR_STOP=1 -d $DB >/dev/null <<SQL
update nrr_private.integration_config set secret_sha256 = encode(sha256(convert_to('$SEC', 'UTF8')), 'hex');
update public.nrr_reply_drafts set provider = 'm365', provider_reply_to_id = 'AAkALg-race-in' where id = '$RD';
insert into public.nrr_reply_dispatches (id, draft_id, client_id, provider, request_id, status, execution_id)
  values ('99999999-0000-4000-8000-000000000003', '$RD', '$RC', 'm365', '99999999-0000-4000-8000-000000000004', 'uncertain', 'exec-race-0001');
SQL
late() { psql -qAt -d $DB 2>&1 <<SQL
begin;
select public.nrr_reply_recheck_result('$SEC', '99999999-0000-4000-8000-000000000003', '99999999-0000-4000-8000-000000000004', 'confirmed', 'AAkALg-race-sent-$1', '<race-sent-$1@nexai.test>', 'race') ->> 'status';
select pg_sleep(1.5);
commit;
SQL
}
late 1 > /tmp/race14.out & late 2 > /tmp/race15.out & wait
CONF=$(cat /tmp/race14.out /tmp/race15.out | grep -c '^confirmed$')
UNCH=$(cat /tmp/race14.out /tmp/race15.out | grep -c '^unchanged$')
[ "$CONF" = "1" ] && [ "$UNCH" = "1" ] && echo "PASS simultaneous late confirmations: one confirmed, one unchanged" || { echo "FAIL late race: confirmed=$CONF unchanged=$UNCH"; cat /tmp/race14.out /tmp/race15.out; }
psql -q -d postgres -c "drop database if exists $DB"
