-- =============================================================================
-- Revenue Intelligence (Stage 4 Build 1): quotations, Fill My Diary, jobs and
-- payments, commission, reports and Revenue Overview.
-- Required arithmetic: £1000 @10% = £100; @12% = £120; £1000 − £200 refund @10%
-- = £80; unpaid quotation = £0 revenue/commission; opening £100 + £300 − £150 =
-- £250; commercial return £10,000 / (£1,000 + £100) = 9.09x.
-- Ends with NRR_RLS_REPORT (everything rolls back). LOCAL database only.
-- Fictional data only.
-- =============================================================================
create temp table if not exists t_results (name text, ok boolean, detail text);
grant all on t_results to public;
create or replace function pg_temp.ck(p_name text, p_ok boolean, p_detail text default null) returns void language sql as $$
  insert into t_results values (p_name, coalesce(p_ok, false), p_detail);
$$;

do $test$
declare
  u_owner uuid := gen_random_uuid(); u_op uuid := gen_random_uuid(); u_view uuid := gen_random_uuid();
  c1 uuid := gen_random_uuid(); c2 uuid := gen_random_uuid(); c3 uuid := gen_random_uuid(); c4 uuid := gen_random_uuid(); c5 uuid := gen_random_uuid();
  k1 uuid := gen_random_uuid(); k2 uuid := gen_random_uuid(); k3 uuid := gen_random_uuid(); k4 uuid := gen_random_uuid(); k5 uuid := gen_random_uuid();
  k_other uuid := gen_random_uuid(); k_c4 uuid := gen_random_uuid(); k_c5 uuid := gen_random_uuid();
  camp1 uuid; camp4 uuid; camp5 uuid; job1 uuid; job4 uuid; job5 uuid; jobp uuid; pay1 uuid; pay_ref uuid; pay5 uuid;
  q1 uuid; slot uuid; slot2 uuid; claim uuid; rep uuid; rep2 uuid; rel uuid;
  j jsonb; ids uuid[]; n int; v bigint; ok boolean; msg text; i int; expected bigint;
  passed int; failed int; report text;
begin
  insert into auth.users (id, email, email_confirmed_at) values (u_owner, 'nrr-ri-owner@nexai.test', now()), (u_op, 'nrr-ri-op@nexai.test', now()), (u_view, 'nrr-ri-view@nexai.test', now());
  perform nrr_private.grant_staff('nrr-ri-owner@nexai.test', 'owner', 'RI Owner');
  perform nrr_private.grant_staff('nrr-ri-op@nexai.test', 'operator', 'RI Operator');
  perform nrr_private.grant_staff('nrr-ri-view@nexai.test', 'viewer', 'RI Viewer');
  insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status) values
    (c1, 'RI Heating', 'Heating', 'Contact', 'c@ri1.test', 10, 'active'), (c2, 'RI Other', 'Other', 'Contact', 'c@ri2.test', 10, 'active'),
    (c3, 'RI Ledger', 'Other', 'Contact', 'c@ri3.test', 10, 'active'), (c4, 'RI Twelve', 'Other', 'Contact', 'c@ri4.test', 12, 'active'),
    (c5, 'RI Reports', 'Other', 'Contact', 'c@ri5.test', 10, 'active');
  insert into public.nrr_client_access (client_id, user_id, access_level) values (c1, u_op, 'manage'), (c1, u_view, 'view');
  insert into public.nrr_contacts (id, client_id, email, mobile_e164, first_name, postcode) values
    (k1, c1, 'k1@ri.test', '+447700900101', 'Kay', 'LS6 1AA'), (k2, c1, 'k2@ri.test', '+447700900102', 'Lee', null),
    (k3, c1, 'k3@ri.test', '+447700900103', 'Max', 'LS7 2BB'), (k4, c1, 'k4@ri.test', '+447700900109', 'Nia', null),
    (k5, c1, 'k5@ri.test', '+447700900109', 'Ola', null),
    (k_other, c2, 'only-c2@ri.test', null, 'Pat', null), (k_c4, c4, 'k@ri4.test', null, 'Que', null), (k_c5, c5, 'k@ri5.test', null, 'Ray', null);
  insert into public.nrr_campaigns (client_id, name, target_segment, subject, email_body) values (c1, 'RI winter', 'Past', 'Hello', 'Hi') returning id into camp1;
  insert into public.nrr_campaigns (client_id, name, target_segment, subject, email_body) values (c4, 'RI4', 'Past', 'Hello', 'Hi') returning id into camp4;
  insert into public.nrr_campaigns (client_id, name, target_segment, subject, email_body) values (c5, 'RI5', 'Past', 'Hello', 'Hi') returning id into camp5;

  -- -------------------------------------------------------------- arithmetic
  perform pg_temp.ck('pct £1000@10%', nrr_private.pct_of(100000, 1000) = 10000);
  perform pg_temp.ck('pct £1000@12%', nrr_private.pct_of(100000, 1200) = 12000);
  perform pg_temp.ck('pct half-up', nrr_private.pct_of(5, 1000) = 1 and nrr_private.pct_of(4, 1000) = 0 and nrr_private.pct_of(-5, 1000) = -1);

  -- ------------------------------------------------- commission: 10% then refund
  insert into public.nrr_commission_agreements (client_id, effective_from, commission_bps, payment_terms_days) values (c1, '2026-01-01', 1000, 30);
  insert into public.nrr_jobs (client_id, contact_id, campaign_id, description, attribution_source, channel, lead_received_on, stage, attribution_status, service_category)
    values (c1, k1, camp1, 'Boiler replacement', 'reply', 'email', '2026-09-01', 'completed', 'attributed', 'Boilers') returning id into job1;
  insert into public.nrr_payments (client_id, job_id, kind, amount_pence, received_on, verification_status, external_ref)
    values (c1, job1, 'final', 100000, '2026-10-10', 'verified', 'INV-1') returning id into pay1;
  perform public.nrr_commission_sync(c1);
  select coalesce(sum(amount_pence), 0) into v from public.nrr_commission_entries where payment_id = pay1;
  perform pg_temp.ck('commission £1000 @10% = £100', v = 10000, v::text);
  j := public.nrr_commission_sync(c1);
  perform pg_temp.ck('sync idempotent', (j ->> 'entries_added')::int = 0);
  insert into public.nrr_payments (client_id, job_id, kind, amount_pence, received_on, verification_status, refund_of)
    values (c1, job1, 'refund', -20000, '2026-10-20', 'verified', pay1);
  perform public.nrr_commission_sync(c1);
  select coalesce(sum(amount_pence), 0) into v from public.nrr_commission_entries where payment_id = pay1;
  perform pg_temp.ck('£1000 − £200 refund @10% = £80', v = 8000, v::text);
  select count(*) into n from public.nrr_commission_entries where payment_id = pay1 and kind = 'refund_adjustment' and amount_pence = -2000;
  perform pg_temp.ck('refund adjustment entry, not overwrite', n = 1);
  begin insert into public.nrr_payments (client_id, job_id, kind, amount_pence, received_on, refund_of) values (c1, job1, 'refund', -90000, '2026-10-21', pay1); ok := false;
  exception when raise_exception then ok := true; end;
  perform pg_temp.ck('refund cannot exceed payment', ok);
  begin update public.nrr_payments set amount_pence = 1 where id = pay1; ok := false; exception when raise_exception then ok := true; end;
  perform pg_temp.ck('payments immutable', ok);
  begin delete from public.nrr_payments where id = pay1; ok := false; exception when raise_exception then ok := true; end;
  perform pg_temp.ck('payments never deleted', ok);
  begin update public.nrr_commission_entries set amount_pence = 1 where payment_id = pay1; ok := false; exception when others then ok := true; end;
  perform pg_temp.ck('commission ledger append-only', ok);
  begin update public.nrr_commission_agreements set commission_bps = 2000 where client_id = c1; ok := false; exception when raise_exception then ok := true; end;
  perform pg_temp.ck('used agreement frozen', ok);
  begin insert into public.nrr_commission_agreements (client_id, effective_from, commission_bps) values (c1, '2026-06-01', 1500); ok := false; exception when raise_exception then ok := true; end;
  perform pg_temp.ck('agreements cannot overlap', ok);

  -- Unverified payment earns nothing; disputed payment earns nothing.
  insert into public.nrr_jobs (client_id, contact_id, campaign_id, description, lead_received_on, attribution_status) values (c1, k2, camp1, 'Pending work', '2026-09-01', 'attributed') returning id into jobp;
  insert into public.nrr_payments (client_id, job_id, kind, amount_pence, received_on, external_ref) values (c1, jobp, 'final', 50000, '2026-10-11', 'INV-2') returning id into pay_ref;
  perform public.nrr_commission_sync(c1);
  select count(*) into n from public.nrr_commission_entries where payment_id = pay_ref;
  perform pg_temp.ck('unverified payment earns no commission', n = 0);

  -- Idempotent recording through the API function.
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  j := public.nrr_record_payment(jsonb_build_object('job_id', jobp, 'kind', 'part', 'amount_pence', 1000, 'received_on', '2026-10-12', 'idempotency_key', 'ri-key-1'));
  j := public.nrr_record_payment(jsonb_build_object('job_id', jobp, 'kind', 'part', 'amount_pence', 1000, 'received_on', '2026-10-12', 'idempotency_key', 'ri-key-1'));
  ok := (j ->> 'duplicate')::boolean;
  begin update public.nrr_payments set verification_status = 'verified' where id = pay_ref; msg := 'none'; exception when insufficient_privilege then msg := 'refused'; end;
  select count(*) into n from public.nrr_commission_entries;
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('duplicate payment returns existing', ok and (select count(*) from public.nrr_payments where idempotency_key = 'ri-key-1') = 1);
  perform pg_temp.ck('operator cannot verify payments', (msg = 'refused' or msg = 'none') and (select verification_status from public.nrr_payments where id = pay_ref) = 'unverified');
  perform pg_temp.ck('operator cannot read commission ledger', n = 0, n::text);
  perform pg_temp.ck('API payment starts unverified', (select verification_status from public.nrr_payments where idempotency_key = 'ri-key-1') = 'unverified');

  -- 12%
  insert into public.nrr_commission_agreements (client_id, effective_from, commission_bps) values (c4, '2026-01-01', 1200);
  insert into public.nrr_jobs (client_id, contact_id, campaign_id, description, lead_received_on, attribution_status) values (c4, k_c4, camp4, 'Roof', '2026-09-01', 'attributed') returning id into job4;
  insert into public.nrr_payments (client_id, job_id, kind, amount_pence, received_on, verification_status) values (c4, job4, 'final', 100000, '2026-10-10', 'verified');
  perform public.nrr_commission_sync(c4);
  select coalesce(sum(amount_pence), 0) into v from public.nrr_commission_entries where client_id = c4;
  perform pg_temp.ck('commission £1000 @12% = £120', v = 12000, v::text);

  -- Statement: opening £100 + £300 − £150 = £250.
  insert into public.nrr_commission_entries (client_id, kind, amount_pence, effective_on) values
    (c3, 'running_charge', 10000, '2026-09-01'), (c3, 'correction', 30000, '2026-10-05'), (c3, 'received', 15000, '2026-10-20');
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  j := public.nrr_commission_statement(c3, '2026-10-01', '2026-10-31');
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('opening £100', (j ->> 'opening_balance_pence')::bigint = 10000);
  perform pg_temp.ck('closing £100 + £300 − £150 = £250', (j ->> 'closing_balance_pence')::bigint = 25000, j ->> 'closing_balance_pence');
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  begin j := public.nrr_commission_statement(c1, '2026-10-01', '2026-10-31'); ok := false; exception when insufficient_privilege then ok := true; end;
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('operator refused statements', ok);

  -- Unpaid quotation = £0 revenue and £0 commission.
  insert into public.nrr_quotations (client_id, contact_id, reference, amount_pence, status) values (c2, k_other, 'Q-UNPAID', 100000, 'outstanding') returning id into q1;
  perform public.nrr_commission_sync(c2);
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  j := public.nrr_revenue_overview(c2, '2026-01-01', '2026-12-31');
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('unpaid quotation £0 revenue', (j ->> 'recovered_revenue_pence')::bigint = 0);
  perform pg_temp.ck('unpaid quotation £0 commission', (j ->> 'commission_earned_pence')::bigint = 0);
  perform pg_temp.ck('outstanding quotation counted as outstanding only', (j ->> 'outstanding_quotation_value_pence')::bigint = 100000);

  -- ------------------------------------------------------------- isolation
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  select count(*) into n from public.nrr_jobs where client_id in (c2, c4);
  begin j := public.nrr_revenue_overview(c2, '2026-01-01', '2026-12-31'); ok := false; exception when insufficient_privilege then ok := true; end;
  j := public.nrr_revenue_overview(null, '2026-10-01', '2026-10-31');
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('operator sees no other client jobs', n = 0);
  perform pg_temp.ck('overview refuses other client', ok);
  perform pg_temp.ck('operator overview: own client only, no finance', (j ->> 'recovered_revenue_pence')::bigint = 80000 and j -> 'commission_earned_pence' = 'null'::jsonb, j::text);

  -- ------------------------------------------------------------- diary
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  ids := public.nrr_capacity_create(c1, jsonb_build_object('service_category', 'Boiler service', 'slot_date', ((now() at time zone 'Europe/London')::date + 7)::text,
    'start_time', '09:00', 'end_time', '11:00', 'slots_total', 2, 'service_area', jsonb_build_array('ls6')));
  slot := ids[1];
  j := public.nrr_capacity_claim(slot, k1, 'hold');
  claim := (j ->> 'claim_id')::uuid;
  j := public.nrr_capacity_claim(slot, k1, 'booking');
  ok := (j ->> 'claim_id')::uuid = claim and (j ->> 'remaining')::int = 1;
  begin j := public.nrr_capacity_claim(slot, k_other, 'hold'); msg := 'none'; exception when raise_exception then msg := 'refused'; end;
  j := public.nrr_capacity_claim(slot, k2, 'booking');
  begin j := public.nrr_capacity_claim(slot, k3, 'booking'); i := 0; exception when raise_exception then i := 1; end;
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('hold converts to booking without a second place', ok);
  perform pg_temp.ck('cannot claim another client''s customer', msg = 'refused');
  perform pg_temp.ck('no over-booking', i = 1 and (select count(*) from public.nrr_capacity_claims where slot_id = slot and status in ('held','confirmed')) = 2);
  perform pg_temp.ck('full slot marked filled', (select status from public.nrr_capacity_slots where id = slot) = 'filled');
  perform pg_temp.ck('service area normalised', (select service_area from public.nrr_capacity_slots where id = slot) = array['LS6']);
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  perform public.nrr_capacity_update_claim((select id from public.nrr_capacity_claims where slot_id = slot and contact_id = k2), 'cancelled', 'Customer rang');
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('freed place does not resume automatically', (select status from public.nrr_capacity_slots where id = slot) = 'filled');
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  perform public.nrr_capacity_reopen(slot, 'Customer cancelled');
  ids := public.nrr_capacity_create(c1, jsonb_build_object('service_category', 'Boiler service', 'slot_date', ((now() at time zone 'Europe/London')::date + 8)::text,
    'start_time', '09:00', 'end_time', '10:00'), 'weekly', 3);
  slot2 := ids[1];
  perform public.nrr_capacity_cancel(slot2, 'Engineer off');
  begin j := public.nrr_capacity_claim(slot2, k3, 'hold'); ok := false; exception when raise_exception then ok := true; end;
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('manual reopen', (select status from public.nrr_capacity_slots where id = slot) = 'open');
  perform pg_temp.ck('weekly series of 3', cardinality(ids) = 3 and (select count(distinct series_id) from public.nrr_capacity_slots where id = any(ids)) = 1);
  perform pg_temp.ck('cancelled availability not bookable', ok);
  -- Past notice: a slot starting within its minimum notice cannot be claimed.
  insert into public.nrr_capacity_slots (client_id, service_category, slot_date, start_time, end_time, duration_minutes, slots_total, min_notice_hours)
    values (c1, 'Repair', (now() at time zone 'Europe/London')::date + 1, '23:00', '23:30', 30, 1, 72) returning id into slot2;
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  begin j := public.nrr_capacity_claim(slot2, k3, 'hold'); ok := false; exception when raise_exception then ok := true; end;
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('minimum notice enforced', ok);
  -- Release cap: remaining × multiplier, and nothing released once full.
  insert into public.nrr_capacity_slots (client_id, service_category, slot_date, start_time, end_time, duration_minutes, slots_total, min_notice_hours)
    values (c1, 'Repair', (now() at time zone 'Europe/London')::date + 10, '10:00', '11:00', 60, 1, 0) returning id into slot2;
  update public.nrr_contacts set eligibility_status = 'verified_eligible', eligibility_reason = 'documented_consent' where client_id = c1;
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  j := public.nrr_capacity_queue_release(slot2, array[k1, k2, k3, k4, k5], 2);
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('release capped at remaining × multiplier', (j ->> 'queued')::int <= 2, j::text);
  rel := (j ->> 'release_id')::uuid;
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  j := public.nrr_capacity_claim(slot2, k5, 'booking');
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('filling cancels pending releases', rel is null or (select status from public.nrr_capacity_releases where id = rel) = 'cancelled');

  -- ------------------------------------------------------------- quotations
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  j := public.nrr_import_quotations(c1, 'quotes.csv', repeat('a', 64), jsonb_build_array(
    jsonb_build_object('row_number', 2, 'reference', 'Q-100', 'amount_pence', '125000', 'email', 'K1@ri.test', 'issued_on', '2026-10-01'),
    jsonb_build_object('row_number', 3, 'reference', 'q-100', 'amount_pence', '1'),
    jsonb_build_object('row_number', 4, 'reference', 'Q-101', 'mobile', '+447700900109'),
    jsonb_build_object('row_number', 5, 'reference', 'Q-102', 'email', 'only-c2@ri.test'),
    jsonb_build_object('row_number', 6, 'reference', '')));
  begin perform public.nrr_import_quotations(c1, 'quotes.csv', repeat('a', 64), '[{"reference":"Q-X"}]'::jsonb); ok := false; exception when raise_exception then ok := true; end;
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('import matched by email (case-insensitive)', (select contact_id from public.nrr_quotations where client_id = c1 and reference = 'Q-100') = k1);
  perform pg_temp.ck('duplicate in file skipped', (select count(*) from public.nrr_quotations where client_id = c1 and lower(reference) = 'q-100') = 1);
  perform pg_temp.ck('ambiguous customer not combined', (select contact_id is null and match_status = 'ambiguous' from public.nrr_quotations where client_id = c1 and reference = 'Q-101'));
  perform pg_temp.ck('no cross-client matching', (select contact_id is null and match_status = 'unmatched' from public.nrr_quotations where client_id = c1 and reference = 'Q-102'));
  perform pg_temp.ck('invalid row reported', (j ->> 'invalid')::int = 1 or j::text like '%missing_reference%', j::text);
  perform pg_temp.ck('same file cannot be imported twice', ok);
  select id into q1 from public.nrr_quotations where client_id = c1 and reference = 'Q-100';
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  begin update public.nrr_quotations set recovery_stage = 'paid' where id = q1; ok := false; exception when raise_exception then ok := true; end;
  j := public.nrr_quotation_move(array[q1], 'paid', null); msg := case when (j ->> 'moved')::int = 0 and jsonb_array_length(j -> 'refused') = 1 then 'refused' else 'moved' end;
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('stage only via controlled move', ok);
  perform pg_temp.ck('invalid transition refused', msg = 'refused');
  perform pg_temp.ck('score 0–100 with reasons', (select score between 0 and 100 and jsonb_array_length(score_reasons) > 0 from public.nrr_quotations where id = q1));

  -- ------------------------------------------------------------- reports
  insert into public.nrr_commission_agreements (client_id, effective_from, commission_bps, monthly_charge_pence) values (c5, '2026-01-01', 1000, 10000);
  insert into public.nrr_jobs (client_id, contact_id, campaign_id, description, lead_received_on, attribution_status, attribution_source) values (c5, k_c5, camp5, 'Extension', '2026-09-01', 'attributed', 'reply') returning id into job5;
  insert into public.nrr_payments (client_id, job_id, kind, amount_pence, received_on, verification_status) values (c5, job5, 'final', 1000000, '2026-10-25', 'verified') returning id into pay5;
  perform public.nrr_commission_sync(c5);
  perform public.nrr_accrue_running_charges(c5, '2026-10-01');
  perform public.nrr_accrue_running_charges(c5, '2026-10-01');
  perform pg_temp.ck('running charge accrued once per month', (select count(*) from public.nrr_commission_entries where client_id = c5 and kind = 'running_charge') = 1);
  -- DST: 23:30 UTC on 30 Sep is 00:30 BST on 1 Oct (October in London).
  insert into public.nrr_replies (client_id, contact_id, campaign_name, reply_text, category, summary, recommended_action, received_at)
    values (c5, k_c5, 'RI5', 'Yes please', 'interested', 'Interested', 'Call', '2026-09-30 23:30:00+00') returning id into rep;
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  rep2 := public.nrr_generate_report(c5, 'monthly', '2026-10-01', '2026-10-31');
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  select snapshot into j from public.nrr_reports where id = rep2;
  perform pg_temp.ck('report awaiting review', (select status from public.nrr_reports where id = rep2) = 'awaiting_review');
  perform pg_temp.ck('commercial revenue £10,000', (j #>> '{commercial,recovered_revenue_pence}')::bigint = 1000000);
  perform pg_temp.ck('commercial fees £1,100', (j #>> '{commercial,total_fees_pence}')::bigint = 110000, j #>> '{commercial}');
  perform pg_temp.ck('commercial remaining £8,900', (j #>> '{commercial,revenue_after_fees_pence}')::bigint = 890000);
  perform pg_temp.ck('commercial multiple 9.09x', (j #>> '{commercial,revenue_to_fee_multiple}')::numeric = 9.09);
  perform pg_temp.ck('no ROI without client costs', j #> '{commercial,roi}' = 'null'::jsonb);
  perform pg_temp.ck('zero denominator unavailable', j #> '{rates,sms_reply_rate,value}' = 'null'::jsonb and (j #>> '{rates,sms_reply_rate,denominator}')::int = 0);
  perform pg_temp.ck('DST boundary: reply counted in October', (j #>> '{current,unique_replies}')::int = 1 and (j #>> '{previous,unique_replies}')::int = 0, j #>> '{current,unique_replies}');
  perform pg_temp.ck('previous period is September', j #>> '{period,previous_from}' = '2026-09-01' and j #>> '{period,previous_to}' = '2026-09-30');
  perform pg_temp.ck('client report has no internal costs', j -> 'internal' = 'null'::jsonb);
  perform pg_temp.ck('review notification recorded', exists (select 1 from public.nrr_notification_events where type = 'report_review' and entity_id = rep2 and user_id = u_owner));
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  begin perform public.nrr_generate_report(c1, 'internal', '2026-10-01', '2026-10-31'); ok := false; exception when insufficient_privilege then ok := true; end;
  begin perform public.nrr_report_approve(rep2, null); msg := 'approved'; exception when insufficient_privilege then msg := 'refused'; end;
  select count(*) into n from public.nrr_reports where client_id = c5;
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('operator cannot generate internal report', ok);
  perform pg_temp.ck('operator cannot approve', msg = 'refused');
  perform pg_temp.ck('operator cannot see other client reports', n = 0);
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  perform public.nrr_report_approve(rep2, 'Checked');
  begin update public.nrr_reports set snapshot = '{}' where id = rep2; ok := false; exception when others then ok := true; end;
  rep := public.nrr_generate_report(c5, 'monthly', '2026-10-01', '2026-10-31');
  begin perform public.nrr_report_record_distribution(rep, 'Emailed'); msg := 'distributed'; exception when raise_exception then msg := 'refused'; end;
  perform public.nrr_report_approve(rep, 'Regenerated after correction');
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('approved snapshot immutable', ok and (select snapshot <> '{}' from public.nrr_reports where id = rep2));
  perform pg_temp.ck('regeneration creates version 2', (select version from public.nrr_reports where id = rep) = 2);
  perform pg_temp.ck('cannot distribute unapproved', msg = 'refused');
  perform pg_temp.ck('new approval supersedes old', (select status from public.nrr_reports where id = rep2) = 'superseded' and (select status from public.nrr_reports where id = rep) = 'approved');
  begin delete from public.nrr_reports where id = rep; ok := false; exception when raise_exception then ok := true; end;
  perform pg_temp.ck('reports never deleted', ok);
  -- Monthly preparation is idempotent.
  insert into public.nrr_report_settings (client_id, monthly_enabled) values (c5, true);
  -- Relative to today: the last closed month, then the month still open.
  j := public.nrr_prepare_monthly_reports((date_trunc('month', current_date) - interval '1 month')::date);
  perform pg_temp.ck('monthly prepared', (j ->> 'generated')::int = 1);
  j := public.nrr_prepare_monthly_reports((date_trunc('month', current_date) - interval '1 month')::date);
  perform pg_temp.ck('monthly not duplicated', (j ->> 'generated')::int = 0 and (j ->> 'skipped_existing')::int = 1);
  begin j := public.nrr_prepare_monthly_reports(date_trunc('month', current_date)::date); ok := false; exception when raise_exception then ok := true; end;
  perform pg_temp.ck('open month refused', ok);

  -- Pagination independence: totals over 1/5/20/100 rows come from the database.
  foreach i in array array[1, 5, 20, 100] loop
    delete from public.nrr_replies where client_id = c2;
    insert into public.nrr_replies (client_id, campaign_name, reply_text, category, summary, recommended_action, received_at)
      select c2, 'P', 'r' || g, 'interested', 's', 'a', '2026-10-15 12:00+00' from generate_series(1, i) g;
    j := nrr_private.period_metrics(c2, '2026-10-01', '2026-10-31');
    perform pg_temp.ck('totals with ' || i || ' rows', (j ->> 'unique_replies')::int = i and (j ->> 'interested')::int = i);
  end loop;

  -- Owner finance: no contribution claim without recorded costs.
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  j := public.nrr_owner_finance('2026-10-01', '2026-10-31');
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('no contribution without costs', j -> 'contribution_pence' = 'null'::jsonb, j::text);

  -- Revenue by campaign (owner) and refusal for an operator without access.
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  select revenue_pence into v from public.nrr_revenue_by_campaign(c5, '2026-10-01', '2026-10-31') where campaign_id = camp5;
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('revenue by campaign', v = 1000000, v::text);
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  begin perform * from public.nrr_revenue_by_campaign(c5, '2026-10-01', '2026-10-31'); ok := false; exception when insufficient_privilege then ok := true; end;
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('revenue by campaign isolated', ok);

  -- Client deletion keeps financial records.
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  begin j := public.nrr_delete_client(c5, 'RI Reports'); ok := false; exception when raise_exception then ok := true; end;
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('deletion refused with financial records', ok and exists (select 1 from public.nrr_clients where id = c5));
  insert into public.nrr_capacity_slots (client_id, service_category, slot_date, start_time, end_time, duration_minutes, slots_total)
    values (c2, 'X', (now() at time zone 'Europe/London')::date + 3, '09:00', '10:00', 60, 1);
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  j := public.nrr_delete_client(c2, 'RI Other');
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('non-financial client deleted with diary and quotations', not exists (select 1 from public.nrr_clients where id = c2)
    and not exists (select 1 from public.nrr_capacity_slots where client_id = c2) and not exists (select 1 from public.nrr_quotations where client_id = c2));

  select count(*) filter (where t.ok), count(*) filter (where not t.ok), coalesce(string_agg(' FAIL[' || t.name || coalesce(' ' || t.detail, '') || ']', '') filter (where not t.ok), '')
    into passed, failed, report from t_results t;
  raise exception 'NRR_RLS_REPORT passed=% failed=% %', passed, failed, report;
end;
$test$;
