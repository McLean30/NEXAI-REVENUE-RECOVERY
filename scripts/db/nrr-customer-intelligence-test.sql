-- =============================================================================
-- Customer Intelligence (Stage 4 Build 2): catalogue, cross-selling, scanner,
-- opportunities, contact protections, dynamic segments, audit, profile.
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
  u_owner uuid := gen_random_uuid(); u_op uuid := gen_random_uuid(); u_view uuid := gen_random_uuid(); u_out uuid := gen_random_uuid();
  c1 uuid := gen_random_uuid(); c2 uuid := gen_random_uuid(); c3 uuid := gen_random_uuid();
  today date := (now() at time zone 'Europe/London')::date;
  k_due uuid := gen_random_uuid(); k_over uuid := gen_random_uuid(); k_dorm uuid := gen_random_uuid(); k_hv uuid := gen_random_uuid();
  k_nohist uuid := gen_random_uuid(); k_booked uuid := gen_random_uuid(); k_xs uuid := gen_random_uuid(); k_owned uuid := gen_random_uuid();
  k_compl uuid := gen_random_uuid(); k_dup1 uuid := gen_random_uuid(); k_dup2 uuid := gen_random_uuid(); k_inel uuid := gen_random_uuid();
  k_rep uuid := gen_random_uuid(); k_c2 uuid := gen_random_uuid(); k_cool uuid := gen_random_uuid();
  s_boiler uuid; s_install uuid; s_flush uuid; s_eicr uuid; s_bath uuid; rule1 uuid; slot uuid; q1 uuid; job uuid; pay uuid;
  scan jsonb; scan2 jsonb; j jsonb; ids uuid[]; n int; n2 int; v bigint; ok boolean; msg text; opp record; seg uuid;
  p1 int; p2 int; passed int; failed int; report text;
begin
  insert into auth.users (id, email, email_confirmed_at) values (u_owner, 'nrr-ci-owner@nexai.test', now()), (u_op, 'nrr-ci-op@nexai.test', now()),
    (u_view, 'nrr-ci-view@nexai.test', now()), (u_out, 'nrr-ci-out@nexai.test', now());
  perform nrr_private.grant_staff('nrr-ci-owner@nexai.test', 'owner', 'CI Owner');
  perform nrr_private.grant_staff('nrr-ci-op@nexai.test', 'operator', 'CI Operator');
  perform nrr_private.grant_staff('nrr-ci-view@nexai.test', 'viewer', 'CI Viewer');
  perform nrr_private.grant_staff('nrr-ci-out@nexai.test', 'operator', 'CI Outsider');
  insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status) values
    (c1, 'CI Heating', 'Heating', 'Contact', 'c@ci1.test', 10, 'active'), (c2, 'CI Other', 'Electrical', 'Contact', 'c@ci2.test', 10, 'active');
  insert into public.nrr_client_access (client_id, user_id, access_level) values (c1, u_op, 'manage'), (c1, u_view, 'view'), (c2, u_out, 'manage');

  -- Customers (fictional). Eligible on email unless stated.
  insert into public.nrr_contacts (id, client_id, email, mobile_e164, first_name, last_name, postcode, eligibility_status, eligibility_reason,
    previous_service, last_purchase_date, historical_value_pence) values
    (k_due,    c1, 'due@ci.test',   null, 'Dee', 'Due',   'G12 8AA', 'verified_eligible', 'documented_consent', 'Boiler service', today - interval '11 months' - interval '20 days', 25000),
    (k_over,   c1, 'over@ci.test',  null, 'Owen', 'Over', 'G12 9BB', 'verified_eligible', 'documented_consent', 'Boiler service', today - interval '14 months', 30000),
    (k_dorm,   c1, 'dorm@ci.test',  null, 'Dora', 'Mant', 'G3 7CC',  'verified_eligible', 'documented_consent', 'Radiator', today - interval '30 months', 40000),
    (k_hv,     c1, 'hv@ci.test',    null, 'Hal', 'Value', 'G4 1DD',  'verified_eligible', 'documented_consent', 'Kitchen', today - interval '15 months', 250000),
    (k_nohist, c1, 'nohist@ci.test', null, 'Nia', 'None', null,      'verified_eligible', 'documented_consent', null, null, null),
    (k_booked, c1, 'booked@ci.test', null, 'Bo', 'Booked', 'G12 1EE', 'verified_eligible', 'documented_consent', 'Boiler service', today - interval '13 months', 20000),
    (k_xs,     c1, 'xs@ci.test',    null, 'Xan', 'Sell',  'G12 2FF', 'verified_eligible', 'documented_consent', 'Boiler installation', today - interval '8 months', 300000),
    (k_owned,  c1, 'owned@ci.test', null, 'Ola', 'Owned', 'G12 3GG', 'verified_eligible', 'documented_consent', 'Boiler installation', today - interval '8 months', 300000),
    (k_compl,  c1, 'compl@ci.test', null, 'Cal', 'Plaint', 'G12 4HH', 'verified_eligible', 'documented_consent', 'Boiler service', today - interval '14 months', 15000),
    (k_dup1,   c1, 'dup1@ci.test',  '+447700900555', 'Dup', 'One',   'G12 5JJ', 'verified_eligible', 'documented_consent', null, today - interval '2 months', null),
    (k_dup2,   c1, 'dup2@ci.test',  '+447700900555', 'Dup', 'Two',   'G12 5JJ', 'verified_eligible', 'documented_consent', null, today - interval '2 months', null),
    (k_inel,   c1, 'inel@ci.test',  null, 'Ian', 'Elig',  'G12 6KK', 'unknown', null, 'Boiler service', today - interval '14 months', 10000),
    (k_cool,   c1, 'cool@ci.test',  null, 'Coo', 'Ldown', 'G12 7LL', 'verified_eligible', 'documented_consent', 'Boiler service', today - interval '14 months', 12000),
    (k_rep,    c1, 'rep@ci.test',   null, 'Rae', 'Peat',  'G12 8MM', 'verified_eligible', 'documented_consent', null, null, null),
    (k_c2,     c2, 'other@ci.test', null, 'Oth', 'Er',    'EH1 1AA', 'verified_eligible', 'documented_consent', 'EICR inspection', today - interval '70 months', 50000);
  -- New records always start unverified; mark the fictional consent as reviewed.
  update public.nrr_contacts set eligibility_status = 'verified_eligible', eligibility_reason = 'documented_consent'
  where client_id in (c1, c2) and id <> k_inel;
  update public.nrr_contacts set last_email_contact_at = now() - interval '2 days' where id = k_cool;

  -- --------------------------------------------------------- catalogue & rules
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  n := public.nrr_service_catalogue_add_templates(c1, 'heating');
  n2 := public.nrr_service_catalogue_add_templates(c1, 'heating');
  select count(*) into v from public.nrr_service_catalogue where client_id = c1 and (active or approved_at is not null);
  begin update public.nrr_service_catalogue set approved_at = now() where client_id = c1; msg := 'allowed'; exception when insufficient_privilege then msg := 'refused'; end;
  begin insert into public.nrr_cross_sell_rules (client_id, source_service_id, target_service_id, rationale)
    select c1, a.id, b.id, 'Operator rule attempt' from public.nrr_service_catalogue a, public.nrr_service_catalogue b
    where a.client_id = c1 and b.client_id = c1 and a.name = 'Boiler installation' and b.name = 'Power flush'; ok := false;
  exception when insufficient_privilege or others then ok := true; end;
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('heating templates added', n = 5, n::text);
  perform pg_temp.ck('templates idempotent', n2 = 0);
  perform pg_temp.ck('templates start inactive and unapproved', v = 0);
  perform pg_temp.ck('operator cannot approve services', msg = 'refused');
  perform pg_temp.ck('operator cannot write cross-sell rules', ok);
  perform pg_temp.ck('other client has no templates', not exists (select 1 from public.nrr_service_catalogue where client_id = c2));

  select id into s_boiler from public.nrr_service_catalogue where client_id = c1 and name = 'Boiler service';
  select id into s_install from public.nrr_service_catalogue where client_id = c1 and name = 'Boiler installation';
  select id into s_flush from public.nrr_service_catalogue where client_id = c1 and name = 'Power flush';
  -- Not approved yet: the scanner must find no service opportunities.
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  j := public.nrr_run_opportunity_scan(c1, 'full', '{}');
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('unapproved catalogue: no service opportunities', not exists (select 1 from public.nrr_opportunities where client_id = c1 and type in ('service_due', 'service_overdue', 'cross_sell')));
  perform pg_temp.ck('scan warns about missing services', exists (select 1 from jsonb_array_elements(j -> 'scan' -> 'warnings') w where w ->> 'code' = 'no_services'));

  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  update public.nrr_service_catalogue set active = true, price_min_pence = 8000, price_max_pence = 12000 where id = s_boiler;
  update public.nrr_service_catalogue set active = true where id in (s_install, s_flush);
  update public.nrr_service_catalogue set price_min_pence = 40000, price_max_pence = 60000 where id = s_flush;
  perform public.nrr_intel_approve('service', s_boiler, true);
  perform public.nrr_intel_approve('service', s_install, true);
  perform public.nrr_intel_approve('service', s_flush, true);
  insert into public.nrr_cross_sell_rules (client_id, source_service_id, target_service_id, required_evidence, min_months, max_months, rationale, weight, active)
    values (c1, s_install, s_flush, 'either', 3, 24, 'A new boiler benefits from a clean system when the old one was not flushed.', 60, true) returning id into rule1;
  ok := (select approved_at is null from public.nrr_cross_sell_rules where id = rule1);
  perform public.nrr_intel_approve('cross_sell_rule', rule1, true);
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('new rule starts unapproved', ok);
  -- Contradictory rule (incompatible services) is rejected.
  update public.nrr_service_catalogue set incompatible_service_ids = array[s_boiler] where id = s_flush;
  begin insert into public.nrr_cross_sell_rules (client_id, source_service_id, target_service_id, rationale) values (c1, s_boiler, s_flush, 'Contradicts the catalogue'); ok := false;
  exception when raise_exception then ok := true; end;
  perform pg_temp.ck('contradictory cross-sell rule rejected', ok);
  update public.nrr_service_catalogue set incompatible_service_ids = '{}' where id = s_flush;
  -- Meaning change by an operator clears approval.
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  update public.nrr_service_catalogue set repeat_interval_months = 6 where id = s_install;
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('operator change clears approval', (select approved_at is null from public.nrr_service_catalogue where id = s_install));
  update public.nrr_service_catalogue set repeat_interval_months = null, approved_at = now() where id = s_install;

  -- ------------------------------------------------------------------ evidence
  -- k_owned already had a power flush (completed job): cross-sell must be excluded.
  insert into public.nrr_jobs (client_id, contact_id, description, service_category, lead_received_on, stage, completed_on, invoiced_value_pence)
    values (c1, k_owned, 'Flush', 'Power flush', today - 200, 'completed', today - 190, 45000);
  -- k_booked has an upcoming boiler service booking: no reminder.
  insert into public.nrr_capacity_slots (client_id, service_category, slot_date, start_time, end_time, duration_minutes, slots_total, estimated_value_pence, min_notice_hours)
    values (c1, 'Boiler service', today + 5, '09:00', '10:00', 60, 2, 9000, 0) returning id into slot;
  insert into public.nrr_capacity_claims (slot_id, client_id, contact_id, kind, status) values (slot, c1, k_booked, 'booking', 'confirmed');
  -- k_compl has an unresolved complaint.
  insert into public.nrr_replies (client_id, contact_id, campaign_name, target_segment, reply_text, summary, recommended_action, category, classification, conversation_stage, channel)
    values (c1, k_compl, 'Manual', 'Past customers', 'Not happy with the last visit', 'Complaint', 'Call back', 'complaint', 'complaint', 'new', 'email');
  -- k_rep: three completed jobs roughly every 4 months, last 5 months ago.
  insert into public.nrr_jobs (client_id, contact_id, description, service_category, lead_received_on, stage, completed_on, invoiced_value_pence) values
    (c1, k_rep, 'Repair 1', 'Repair', today - 400, 'completed', today - 390, 20000),
    (c1, k_rep, 'Repair 2', 'Repair', today - 280, 'completed', today - 270, 22000),
    (c1, k_rep, 'Repair 3', 'Repair', today - 160, 'completed', today - 150, 24000);
  -- An outstanding quotation.
  insert into public.nrr_quotations (client_id, contact_id, reference, amount_pence, status, issued_on, recovery_stage, service_category)
    values (c1, k_dorm, 'CI-Q1', 180000, 'outstanding', today - 40, 'eligible', 'Boiler installation') returning id into q1;

  -- -------------------------------------------------------------------- scan
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  j := public.nrr_run_opportunity_scan(c1, 'full', '{}');
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('scan succeeded', j -> 'scan' ->> 'status' = 'succeeded', j -> 'scan' ->> 'status');
  perform pg_temp.ck('scan counts analysed', (j -> 'scan' ->> 'analysed')::int = 14, j -> 'scan' ->> 'analysed');
  perform pg_temp.ck('service_due found (within window)', exists (select 1 from public.nrr_opportunities where contact_id = k_due and type = 'service_due'));
  perform pg_temp.ck('service_overdue found', exists (select 1 from public.nrr_opportunities where contact_id = k_over and type = 'service_overdue'));
  perform pg_temp.ck('booking suppresses reminder', not exists (select 1 from public.nrr_opportunities where contact_id = k_booked and type in ('service_due', 'service_overdue')));
  perform pg_temp.ck('long dormancy found', exists (select 1 from public.nrr_opportunities where contact_id = k_dorm and type = 'dormant_long'));
  perform pg_temp.ck('high-value dormant supersedes', exists (select 1 from public.nrr_opportunities where contact_id = k_hv and type = 'high_value_dormant')
    and not exists (select 1 from public.nrr_opportunities where contact_id = k_hv and type in ('dormant_emerging', 'dormant_long')));
  perform pg_temp.ck('missing history is not dormancy', not exists (select 1 from public.nrr_opportunities where contact_id = k_nohist));
  perform pg_temp.ck('scan warns about missing history', exists (select 1 from jsonb_array_elements(j -> 'scan' -> 'warnings') w where w ->> 'code' = 'no_history'));
  perform pg_temp.ck('cross-sell found with evidence', exists (select 1 from public.nrr_opportunities where contact_id = k_xs and type = 'cross_sell' and service_id = s_flush));
  perform pg_temp.ck('cross-sell excluded when already purchased', not exists (select 1 from public.nrr_opportunities where contact_id = k_owned and type = 'cross_sell'));
  perform pg_temp.ck('repeat business from frequency', exists (select 1 from public.nrr_opportunities where contact_id = k_rep and type = 'repeat_business'));
  perform pg_temp.ck('lost quote found', exists (select 1 from public.nrr_opportunities where quotation_id = q1 and category = 'quotation'));
  perform pg_temp.ck('spare capacity found (no customer)', exists (select 1 from public.nrr_opportunities where slot_id = slot and type = 'spare_capacity' and contact_id is null));
  perform pg_temp.ck('client isolation in scan', not exists (select 1 from public.nrr_opportunities where client_id = c1 and contact_id = k_c2)
    and not exists (select 1 from public.nrr_opportunities where client_id = c2));
  perform pg_temp.ck('contact windows never end before they start', not exists (select 1 from public.nrr_opportunities where window_to < window_from));
  perform pg_temp.ck('priority within 0..100 with reasons', not exists (select 1 from public.nrr_opportunities where client_id = c1 and (priority < 0 or priority > 100 or jsonb_array_length(priority_reasons) = 0)));
  select count(distinct priority) into n from public.nrr_opportunities where client_id = c1;
  perform pg_temp.ck('priorities are spread (not all equal)', n >= 4, n::text);
  perform pg_temp.ck('estimates never invented (dormant without job values is null)', (select estimated_value_pence is null from public.nrr_opportunities where contact_id = k_dorm and type = 'dormant_long'));
  perform pg_temp.ck('quotation value is the quoted amount', (select estimated_value_pence from public.nrr_opportunities where quotation_id = q1) = 180000);
  -- Protections attached.
  perform pg_temp.ck('complaint blocks contact', (select contact_blocked from public.nrr_opportunities where contact_id = k_compl and type = 'service_overdue')
    and exists (select 1 from public.nrr_opportunities o, jsonb_array_elements(o.blocked_reasons) r where o.contact_id = k_compl and r ->> 'code' = 'unresolved_complaint'));
  perform pg_temp.ck('ineligible customer blocked', (select contact_blocked from public.nrr_opportunities where contact_id = k_inel and type = 'service_overdue'));
  perform pg_temp.ck('cooldown removes email channel', (select not (eligible_channels ->> 'email')::boolean and not contact_blocked from public.nrr_opportunities where contact_id = k_cool and type = 'service_overdue'));
  -- Primary/secondary: k_dorm has dormancy + quotation.
  select count(*) filter (where is_primary), count(*) filter (where contact_rank = 2) into n, n2 from public.nrr_opportunities where contact_id = k_dorm;
  perform pg_temp.ck('one primary and one secondary per customer', n = 1 and n2 = 1, n || '/' || n2);

  -- Repeat scans: stable identities, no duplicates, nothing rediscovered.
  select count(*) into n from public.nrr_opportunities where client_id = c1;
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  scan2 := public.nrr_run_opportunity_scan(c1, 'full', '{}');
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('repeat scan adds nothing', (select count(*) from public.nrr_opportunities where client_id = c1) = n and (scan2 -> 'scan' ->> 'discovered')::int = 0,
    (scan2 -> 'scan' ->> 'discovered'));
  perform pg_temp.ck('repeat scan updates in place', (scan2 -> 'scan' ->> 'updated')::int = n, (scan2 -> 'scan' ->> 'updated') || ' of ' || n);
  -- Concurrent: a second start for the same scope reuses the running scan.
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  scan := public.nrr_start_opportunity_scan(c1, 'full', '{}');
  j := public.nrr_start_opportunity_scan(c1, 'full', '{}');
  ok := (j ->> 'scan_id') = (scan ->> 'scan_id') and (j ->> 'already_running')::boolean;
  perform public.nrr_run_opportunity_scan_client((scan ->> 'scan_id')::uuid, c1);
  j := public.nrr_run_opportunity_scan_client((scan ->> 'scan_id')::uuid, c1);
  perform public.nrr_finish_opportunity_scan((scan ->> 'scan_id')::uuid);
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('concurrent start reuses running scan', ok);
  perform pg_temp.ck('resuming a finished client is a no-op', j ->> 'skipped' = 'already_done');
  -- Incremental: only changed customers. (Everything here shares one transaction
  -- timestamp, so earlier activity is moved back an hour with triggers paused.)
  set local session_replication_role = replica;
  update public.nrr_opportunity_scans set started_at = now() - interval '1 hour' where client_id = c1;
  update public.nrr_contacts set updated_at = now() - interval '2 hours', created_at = now() - interval '2 hours' where client_id = c1 and id <> k_due;
  update public.nrr_jobs set updated_at = now() - interval '2 hours', created_at = now() - interval '2 hours' where client_id = c1;
  update public.nrr_replies set updated_at = now() - interval '2 hours' where client_id = c1;
  update public.nrr_quotations set updated_at = now() - interval '2 hours' where client_id = c1;
  update public.nrr_capacity_claims set updated_at = now() - interval '2 hours' where client_id = c1;
  set local session_replication_role = origin;
  update public.nrr_contacts set postcode = 'G12 8AB' where id = k_due;
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  j := public.nrr_run_opportunity_scan(c1, 'incremental', '{}');
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('incremental scan analyses changed customers only', (j -> 'scan' ->> 'analysed')::int between 1 and 3, j -> 'scan' ->> 'analysed');
  perform pg_temp.ck('incremental scan keeps others', exists (select 1 from public.nrr_opportunities where contact_id = k_hv and stage = 'new'));

  -- Unauthorised.
  perform set_config('request.jwt.claim.sub', u_out::text, true);
  execute 'set local role authenticated';
  begin perform public.nrr_run_opportunity_scan(c1, 'full', '{}'); ok := false; exception when insufficient_privilege then ok := true; end;
  select count(*) into n from public.nrr_opportunities;
  begin perform public.nrr_customer_profile(k_due); msg := 'leaked'; exception when no_data_found then msg := 'refused'; end;
  begin perform public.nrr_start_opportunity_scan(null, 'full', '{}'); n2 := 0; exception when insufficient_privilege then n2 := 1; end;
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('outsider cannot scan', ok);
  perform pg_temp.ck('outsider sees no opportunities', n = 0, n::text);
  perform pg_temp.ck('outsider cannot open profile', msg = 'refused');
  perform pg_temp.ck('only admin can scan every client', n2 = 1);
  perform set_config('request.jwt.claim.sub', u_view::text, true);
  execute 'set local role authenticated';
  select count(*) into n from public.nrr_opportunities;
  begin perform public.nrr_run_opportunity_scan(c1, 'full', '{}'); ok := false; exception when insufficient_privilege then ok := true; end;
  begin insert into public.nrr_opportunities (client_id, identity_key, type, category, priority, evidence_quality, confidence, rationale)
    values (c1, 'fake:1', 'seasonal', 'reactivation', 99, 'weak', 'low', 'Forged'); msg := 'inserted'; exception when insufficient_privilege then msg := 'refused'; end;
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('viewer sees opportunities', n > 0);
  perform pg_temp.ck('viewer cannot scan', ok);
  perform pg_temp.ck('opportunities cannot be forged through the API', msg = 'refused');

  -- ------------------------------------------------------------ stage actions
  select id into opp from public.nrr_opportunities where contact_id = k_compl and type = 'service_overdue';
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  j := public.nrr_opportunity_move(array[opp.id], 'approved');
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('blocked customer cannot be approved', (j ->> 'moved')::int = 0 and jsonb_array_length(j -> 'refused') = 1);
  select id into opp from public.nrr_opportunities where contact_id = k_over and type = 'service_overdue';
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  j := public.nrr_opportunity_move(array[opp.id], 'approved', 'Looks right');
  ok := (j ->> 'send_authority')::boolean = false;
  begin perform public.nrr_opportunity_move(array[opp.id], 'dismissed'); msg := 'allowed'; exception when invalid_parameter_value then msg := 'needs reason'; end;
  begin perform public.nrr_opportunity_move(array[opp.id], 'snoozed', null, today - 1); n := 0; exception when invalid_parameter_value then n := 1; end;
  begin update public.nrr_opportunities set priority = 100 where id = opp.id; n2 := 0; exception when insufficient_privilege or raise_exception then n2 := 1; end;
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('approval works and grants no send authority', ok and (select stage from public.nrr_opportunities where id = opp.id) = 'approved');
  perform pg_temp.ck('dismissal requires a reason', msg = 'needs reason');
  perform pg_temp.ck('snooze date must be in the future', n = 1);
  perform pg_temp.ck('priority cannot be edited directly', n2 = 1 and (select priority from public.nrr_opportunities where id = opp.id) < 100);
  perform pg_temp.ck('stage change audited', exists (select 1 from public.nrr_opportunity_events where opportunity_id = opp.id and kind = 'stage' and to_stage = 'approved'));

  -- Draft creation: approved only, protections rechecked, nothing sent.
  ids := array[opp.id, (select id from public.nrr_opportunities where contact_id = k_due and type = 'service_due')];
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  j := public.nrr_opportunity_create_draft(c1, ids, 'email', 'Boiler service reminders', 'Your boiler service', 'Hi {{first_name}}, your service is due.', null);
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('draft created for approved only', (j ->> 'created')::boolean and (j ->> 'included')::int = 1 and jsonb_array_length(j -> 'excluded') = 1, j::text);
  perform pg_temp.ck('draft is unsent', (select status = 'draft' and send_status is null from public.nrr_campaigns where id = (j ->> 'email_campaign_id')::uuid));
  perform pg_temp.ck('opportunity linked to draft', (select stage = 'draft_created' and campaign_id = (j ->> 'email_campaign_id')::uuid from public.nrr_opportunities where id = opp.id));
  -- Competing campaigns: k_over is now in a draft, so its other opportunities are blocked.
  perform pg_temp.ck('blocked customers are never "allowed now" in facts', not exists (select 1 from nrr_private.contact_facts(c1) f where (f.facts ->> 'contact_blocked')::boolean and ((f.facts ->> 'email_eligible')::boolean or (f.facts ->> 'sms_eligible')::boolean)));
  perform pg_temp.ck('campaign conflict detected', exists (select 1 from nrr_private.contact_protections(c1, k_over) p, jsonb_array_elements(p.reasons) r where r ->> 'code' = 'campaign_conflict'));

  -- Snooze and dismissal are respected by later scans.
  select id into opp from public.nrr_opportunities where contact_id = k_hv and type = 'high_value_dormant';
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  perform public.nrr_opportunity_move(array[opp.id], 'snoozed', null, today + 30);
  perform public.nrr_opportunity_move(array[(select id from public.nrr_opportunities where contact_id = k_rep and type = 'repeat_business')], 'dismissed', null, null, 'Customer moved away');
  perform public.nrr_run_opportunity_scan(c1, 'full', '{}');
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('snooze respected by scan', (select stage from public.nrr_opportunities where id = opp.id) = 'snoozed');
  perform pg_temp.ck('dismissal respected by scan', (select stage from public.nrr_opportunities where contact_id = k_rep and type = 'repeat_business') = 'dismissed');
  -- Expiry: evidence disappears (booking made) → expires.
  insert into public.nrr_capacity_claims (slot_id, client_id, contact_id, kind, status) values (slot, c1, k_due, 'booking', 'confirmed');
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  perform public.nrr_run_opportunity_scan(c1, 'full', '{}');
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('unsupported opportunity expires', (select stage from public.nrr_opportunities where contact_id = k_due and type = 'service_due') = 'expired');

  -- Outcomes from authoritative records: job + verified, attributed payment (job made after detection).
  update public.nrr_opportunities set first_detected_at = now() - interval '1 day' where contact_id = k_over;
  insert into public.nrr_jobs (client_id, contact_id, description, service_category, lead_received_on, stage, completed_on, invoiced_value_pence, attribution_status)
    values (c1, k_over, 'Boiler service', 'Boiler service', today, 'completed', today, 9500, 'attributed') returning id into job;
  insert into public.nrr_payments (client_id, job_id, kind, amount_pence, received_on, verification_status) values (c1, job, 'final', 9500, today, 'verified') returning id into pay;
  insert into public.nrr_payments (client_id, job_id, kind, amount_pence, received_on) values (c1, job, 'part', 5000, today);  -- unverified: never counted
  perform nrr_private.refresh_opportunity_outcomes(c1);
  perform nrr_private.allocate_opportunity_revenue(c1);
  perform pg_temp.ck('outcome derived: paid', (select stage from public.nrr_opportunities where contact_id = k_over and type = 'service_overdue') = 'paid');
  perform pg_temp.ck('confirmed revenue from recognised payments only', (select confirmed_revenue_pence from public.nrr_opportunities where contact_id = k_over and type = 'service_overdue') = 9500);
  select coalesce(sum(confirmed_revenue_pence), 0) into v from public.nrr_opportunities where contact_id = k_over;
  perform pg_temp.ck('no double counting across a customer''s opportunities', v = 9500, v::text);

  -- ---------------------------------------------------------------- overview
  perform set_config('request.jwt.claim.sub', u_view::text, true);
  execute 'set local role authenticated';
  j := public.nrr_customer_intel_overview(c1);
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('overview confirmed recovery = ledger', (j -> 'values' ->> 'confirmed_recovered_pence')::bigint = 9500);
  perform pg_temp.ck('overview keeps quotation value separate', (j -> 'values' ->> 'quotation_value_pence')::bigint = 180000);
  perform pg_temp.ck('overview estimated excludes quotes and capacity',
    (j -> 'values' ->> 'estimated_opportunity_pence')::bigint = (select coalesce(sum(estimated_value_pence), 0) from public.nrr_opportunities
      where client_id = c1 and is_primary and category in ('reactivation', 'cross_sell', 'lead') and stage in ('new', 'under_review', 'approved', 'scheduled', 'draft_created')));
  perform pg_temp.ck('overview health score 0..100', (j ->> 'health_score')::int between 0 and 100);

  -- ------------------------------------------------------------------ audit
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  j := public.nrr_database_audit(c1);
  perform pg_temp.ck('audit total and duplicates', (j -> 'measures' ->> 'total')::int = 14 and (j -> 'measures' ->> 'duplicates')::int = 2 and (j -> 'measures' ->> 'unique_identities')::int = 13, j -> 'measures' ->> 'duplicates');
  perform pg_temp.ck('audit unknown history counted separately', (j -> 'measures' ->> 'band_unknown')::int = 1 and (j -> 'measures' ->> 'history_known')::int = 13);
  perform pg_temp.ck('audit average value over known values only', (j -> 'measures' ->> 'value_known')::int = 10);
  perform pg_temp.ck('audit eligibility excludes unverified', (j -> 'measures' ->> 'email_eligible')::int = 13, j -> 'measures' ->> 'email_eligible');
  perform pg_temp.ck('audit score explained by components', jsonb_array_length(j -> 'health' -> 'components') = 6
    and abs((select sum((c ->> 'points')::numeric) from jsonb_array_elements(j -> 'health' -> 'components') c) - (j -> 'health' ->> 'score')::numeric) <= 1);
  -- Zero denominators: empty client.
  insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status) values (c3, 'CI Empty', 'Other', 'Contact', 'c@ci3.test', 10, 'active');
  j := public.nrr_database_audit(c3);
  perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('audit with no customers: null score, no division error', (j -> 'health' -> 'score') = 'null'::jsonb and (j -> 'measures' ->> 'total')::int = 0);

  -- --------------------------------------------------------- dynamic segments
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  j := public.nrr_dynamic_segment_preview(c1, '{"op":"and","rules":[{"field":"dormancy_months","cmp":"gte","value":12},{"op":"or","rules":[{"field":"value_pence","cmp":"gte","value":100000},{"field":"purchased_services","cmp":"contains","value":"boiler service"}]}]}', 5);
  n := (j ->> 'matched')::int;
  begin perform public.nrr_dynamic_segment_preview(c1, '{"field":"password","cmp":"eq","value":"x"}', 5); ok := false; exception when invalid_parameter_value then ok := true; end;
  j := public.nrr_dynamic_segment_save(c1, null, 'Dormant valuable', 'Test', '{"op":"and","rules":[{"field":"dormancy_months","cmp":"gte","value":12}]}');
  seg := (j ->> 'segment_id')::uuid;
  n2 := (j ->> 'members')::int;
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('nested AND/OR preview matches', n >= 3, n::text);
  -- The compiled SQL condition and the row-by-row evaluator agree on every kind of rule.
  ok := true; msg := '';
  for j in select x from jsonb_array_elements('[
      {"field":"dormancy_months","cmp":"gte","value":12},
      {"field":"value_pence","cmp":"lt","value":30000},
      {"field":"value_pence","cmp":"in","value":[25000,30000]},
      {"field":"purchased_services","cmp":"contains","value":"Boiler service"},
      {"field":"purchased_services","cmp":"not_contains","value":"boiler service"},
      {"field":"categories","cmp":"in","value":["heating","electrical"]},
      {"field":"postcode_outward","cmp":"eq","value":"g12"},
      {"field":"postcode","cmp":"starts_with","value":"G12 8"},
      {"field":"postcode_outward","cmp":"in","value":["G3","G4"]},
      {"field":"email_eligible","cmp":"eq","value":true},
      {"field":"contact_blocked","cmp":"neq","value":true},
      {"field":"last_purchase_months","cmp":"is_null"},
      {"field":"value_pence","cmp":"is_null"},
      {"field":"tags","cmp":"not_null"},
      {"op":"or","rules":[]},
      {"op":"and","rules":[{"field":"dormancy_months","cmp":"gte","value":12},{"op":"or","rules":[{"field":"high_value","cmp":"eq","value":true},{"field":"opportunity_types","cmp":"contains","value":"service_overdue"}]}]}
    ]') x loop
    begin
      perform nrr_private.validate_segment_rule(j);
    exception when invalid_parameter_value then continue;  -- unknown field (last_purchase_months) is rejected before use
    end;
    select count(*) into p1 from nrr_private.contact_facts(c1) f where nrr_private.segment_rule_match(f.facts, j);
    execute format('select count(*) from nrr_private.contact_facts(%L) f where %s', c1, nrr_private.segment_rule_sql(j)) into p2;
    if p1 <> p2 then ok := false; msg := msg || j::text || ' ' || p1 || '<>' || p2 || '; '; end if;
  end loop;
  perform pg_temp.ck('compiled segment rules match the evaluator', ok, msg);
  begin perform nrr_private.validate_segment_rule('{"field":"x\"); drop table nrr_contacts; --","cmp":"eq","value":1}'); ok := false; exception when invalid_parameter_value then ok := true; end;
  perform pg_temp.ck('rule fields cannot inject SQL', ok);
  perform pg_temp.ck('rule values are quoted literals', position('''x''''; drop' in nrr_private.segment_rule_sql('{"field":"postcode","cmp":"eq","value":"x''; drop table nrr_contacts; --"}')) > 0);
  perform pg_temp.ck('unknown fields rejected', ok);
  perform pg_temp.ck('unknown history never matches a comparison', not exists (select 1 from public.nrr_segment_members where segment_id = seg and contact_id = k_nohist));
  perform pg_temp.ck('dynamic segment saved with members', n2 >= 5 and (select kind from public.nrr_segments where id = seg) = 'dynamic', n2::text);
  -- Membership recalculates when data changes.
  update public.nrr_contacts set last_purchase_date = today - 10 where id = k_dorm;
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  n := public.nrr_dynamic_segment_recalculate(seg);
  j := public.nrr_dynamic_segment_create_draft(seg, 'email', 'Win-back', 'We miss you', 'Hello', null);
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('dynamic membership recalculated', n = n2 - 1 and not exists (select 1 from public.nrr_segment_members where segment_id = seg and contact_id = k_dorm), n::text);
  perform pg_temp.ck('segment draft rechecks protections', (j ->> 'created')::boolean and (j ->> 'excluded')::int >= 2
    and not exists (select 1 from public.nrr_segment_members where segment_id = (j ->> 'segment_id')::uuid and contact_id in (k_compl, k_inel)), j::text);
  perform pg_temp.ck('segment draft unsent', (select send_status is null and status = 'draft' from public.nrr_campaigns where id = (j ->> 'email_campaign_id')::uuid));

  -- ------------------------------------------------- frequency limits (SMS boundary)
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  perform public.nrr_intel_settings_save(c1, '{"max_contacts_30_days": 1}');
  begin perform public.nrr_intel_settings_save(c1, '{"score_weights": {"urgency": 500}}'); ok := false; exception when invalid_parameter_value then ok := true; end;
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('invalid weights rejected', ok);
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  begin perform public.nrr_intel_settings_save(c1, '{"daily_scan_enabled": true}'); ok := false; exception when insufficient_privilege then ok := true; end;
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('only admin enables the daily scan', ok and not (select daily_scan_enabled from public.nrr_intel_settings where client_id = c1));
  -- One prior real email in the last 30 days → limit reached for that customer.
  insert into public.nrr_segments (id, client_id, name, kind, rule) values (gen_random_uuid(), c1, 'Sent seg', 'membership', '{"source":"test"}') returning id into seg;
  insert into public.nrr_segment_members (segment_id, client_id, contact_id) values (seg, c1, k_xs);
  insert into public.nrr_campaigns (client_id, name, target_segment, subject, email_body, segment_id, live_draft, send_requested_at, send_status, sent_at,
    brevo_campaign_id, brevo_campaign_status, brevo_created_at, brevo_list_id, sender_email, reply_to, recipient_count, audience_sha256)
    values (c1, 'Sent', 'x', 's', 'b', seg, true, now() - interval '5 days', 'sent', now() - interval '5 days', 9001, 'draft', now() - interval '6 days', 9002, 'hello@ci1.test', 'hello@ci1.test', 1, repeat('a', 64));
  perform pg_temp.ck('frequency limit blocks', exists (select 1 from nrr_private.contact_protections(c1, k_xs) p, jsonb_array_elements(p.reasons) r where r ->> 'code' = 'frequency_limit'));

  -- -------------------------------------------------------- scheduled scan off
  j := nrr_private.run_scheduled_scans();
  perform pg_temp.ck('daily scan disabled by default', j ->> 'reason' = 'disabled' and not (select enabled from public.nrr_scan_schedule));

  -- --------------------------------------------------------------- profile
  perform set_config('request.jwt.claim.sub', u_view::text, true);
  execute 'set local role authenticated';
  j := public.nrr_customer_profile(k_over);
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('profile has timeline, services and opportunities', jsonb_array_length(j -> 'timeline') >= 3 and jsonb_array_length(j -> 'services') = 1 and jsonb_array_length(j -> 'opportunities') >= 1);
  perform pg_temp.ck('profile has no commission', position('commission' in j::text) = 0);

  -- ------------------------------------------------------------- scenarios
  -- 10,000 eligible × 5% = 500 responses × 40% = 200 qualified × 25% = 50 jobs × £300 = £15,000
  -- refunds 2% = £300 → net £14,700; commission 10% = £1,470; + running £500 + campaign £230 = £2,200
  -- client after fees = £12,500; return multiple = 14700 / 2200 = 6.68
  j := nrr_private.calc_scenario('{"database_size":12000,"eligible_audience":10000,"response_rate_bps":500,"qualification_rate_bps":4000,"conversion_rate_bps":2500,
    "average_job_value_pence":30000,"refund_rate_bps":200,"commission_bps":1000,"running_costs_pence":50000,"campaign_costs_pence":23000}');
  perform pg_temp.ck('scenario sequential counts', (j ->> 'responses')::int = 500 and (j ->> 'qualified_leads')::int = 200 and (j ->> 'paying_jobs')::int = 50);
  perform pg_temp.ck('scenario money', (j ->> 'gross_revenue_pence')::bigint = 1500000 and (j ->> 'net_revenue_pence')::bigint = 1470000 and (j ->> 'commission_pence')::bigint = 147000
    and (j ->> 'costs_total_pence')::bigint = 220000 and (j ->> 'client_revenue_after_fees_pence')::bigint = 1250000, j::text);
  perform pg_temp.ck('scenario return multiple', (j ->> 'return_multiple')::numeric = 6.68, j ->> 'return_multiple');
  j := nrr_private.calc_scenario('{"eligible_audience":33,"response_rate_bps":1000,"qualification_rate_bps":5000,"conversion_rate_bps":5000,"average_job_value_pence":10000}');
  perform pg_temp.ck('scenario rounds people down', (j ->> 'responses')::int = 3 and (j ->> 'qualified_leads')::int = 1 and (j ->> 'paying_jobs')::int = 0);
  perform pg_temp.ck('scenario zero costs: no multiple', (j -> 'return_multiple') = 'null'::jsonb);
  j := nrr_private.calc_scenario('{"eligible_audience":100,"response_rate_bps":12000,"qualification_rate_bps":5000,"conversion_rate_bps":5000,"average_job_value_pence":-1}');
  perform pg_temp.ck('scenario rejects invalid rates and values', not (j ->> 'ok')::boolean and j -> 'invalid' ? 'average_job_value_pence');
  j := nrr_private.calc_scenario('{"eligible_audience":100,"response_rate_bps":12000}');
  perform pg_temp.ck('scenario reports missing values', not (j ->> 'ok')::boolean and j -> 'missing' ? 'average_job_value_pence');
  j := nrr_private.calc_scenario('{"database_size":10,"eligible_audience":100,"response_rate_bps":100,"qualification_rate_bps":100,"conversion_rate_bps":100,"average_job_value_pence":1}');
  perform pg_temp.ck('eligible cannot exceed database size', not (j ->> 'ok')::boolean);
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  perform public.nrr_scenario_save(null, c1, null, 'Conservative', 'conservative',
    '{"eligible_audience":100,"response_rate_bps":500,"qualification_rate_bps":5000,"conversion_rate_bps":5000,"average_job_value_pence":20000,"commission_bps":1000,"running_costs_pence":1000}', true);
  begin perform public.nrr_generate_audit_report(c1, true); ok := false; exception when insufficient_privilege then ok := true; end;
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('operator cannot include commission terms', ok);
  perform pg_temp.ck('scenarios never touch the ledger', not exists (select 1 from public.nrr_payments where client_id = c1 and amount_pence = 20000));

  -- ------------------------------------------------------------ audit report
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  seg := public.nrr_generate_audit_report(c1, false);
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  select snapshot into j from public.nrr_reports where id = seg;
  perform pg_temp.ck('audit report awaits approval', (select status from public.nrr_reports where id = seg) = 'awaiting_review');
  perform pg_temp.ck('audit report has no individuals or other clients', position('dup1@ci.test' in j::text) = 0 and position('Dee' in j::text) = 0
    and position('CI Other' in j::text) = 0 and position('other@ci.test' in j::text) = 0);
  perform pg_temp.ck('audit report omits commission by default', not (j ->> 'includes_commission')::boolean
    and not (j -> 'scenarios' -> 0 -> 'results' ? 'commission_pence') and not (j -> 'scenarios' -> 0 -> 'inputs' ? 'commission_bps'));
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  seg := public.nrr_generate_audit_report(c1, true);
  perform public.nrr_report_approve(seg, 'Checked');
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  begin perform public.nrr_generate_report(c1, 'database_audit', current_date, current_date); ok := false; exception when invalid_parameter_value then ok := true; end;
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('generic generator refuses audit reports', ok);
  perform pg_temp.ck('owner can include commission and approve', (select (snapshot ->> 'includes_commission')::boolean and status = 'approved' from public.nrr_reports where id = seg));

  -- ---------------------------------------------------------- prospect audits
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  begin perform public.nrr_prospect_audit_create('Prospect Plumbing', 'plumbing', 'records', 'We have a signed agreement to analyse this list.', true, false, 7); ok := false;
  exception when insufficient_privilege then ok := true; end;
  select count(*) into n from public.nrr_prospect_audits;
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('operator cannot run prospect audits', ok and n = 0);
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  begin perform public.nrr_prospect_audit_create('Prospect Plumbing', 'plumbing', 'records', 'We have a signed agreement to analyse this list.', false, false, 7); ok := false;
  exception when invalid_parameter_value then ok := true; end;
  seg := public.nrr_prospect_audit_create('Prospect Plumbing', 'plumbing', 'records', 'Signed data processing agreement with the prospect (fictional).', true, false, 7);
  j := public.nrr_prospect_audit_add_rows(seg, '[
    {"row_number":1,"first_name":"Ann","email":"ann@prospect.test","mobile":"07700 900001","postcode":"G1 1AA","last_date":"2023-01-10","value_pence":"45000","service":"Boiler repair"},
    {"row_number":2,"first_name":"Ben","email":"ANN@prospect.test","postcode":"G2 2BB","last_date":"2026-06-01"},
    {"row_number":3,"email":"not-an-email","mobile":"12345","last_date":"31/12/2020","value_pence":"abc"},
    {"row_number":4,"first_name":"Cat","mobile":"+447700900004"}]');
  j := public.nrr_prospect_analyse(seg, 12);
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('processing authority must be confirmed', ok);
  perform pg_temp.ck('prospect rows deduplicated', (j -> 'measures' ->> 'total')::int = 4 and (j -> 'measures' ->> 'duplicates')::int = 1, j -> 'measures' ->> 'duplicates');
  perform pg_temp.ck('prospect invalid data flagged', (j -> 'measures' -> 'issues' ->> 'invalid_email')::int = 1 and (j -> 'measures' -> 'issues' ->> 'invalid_date')::int = 1
    and (j -> 'measures' -> 'issues' ->> 'invalid_value')::int = 1 and (j -> 'measures' -> 'issues' ->> 'invalid_mobile')::int = 1);
  perform pg_temp.ck('prospect missing history is unknown', (j -> 'measures' ->> 'history_unknown')::int = 2);
  perform pg_temp.ck('prospect score excludes eligibility', (j -> 'health' ->> 'score') is not null and (j -> 'health' -> 'components' -> 1 -> 'value') = 'null'::jsonb);
  perform pg_temp.ck('prospect details not retained by default', not exists (select 1 from public.nrr_prospect_rows where audit_id = seg
    and (email is not null or first_name is not null or mobile_e164 is not null or postcode is not null)));
  perform pg_temp.ck('prospect rows isolated from customers', not exists (select 1 from public.nrr_contacts where email like '%@prospect.test'));
  perform pg_temp.ck('prospect creation logged', exists (select 1 from public.nrr_prospect_audit_log where audit_id = seg and action = 'created'));
  -- Conversion needs retained details; deletion is immediate and leaves a content-free log.
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  begin perform public.nrr_prospect_audit_convert(seg, c1, true); ok := false; exception when raise_exception then ok := true; end;
  j := public.nrr_prospect_audit_delete(seg);
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('conversion refused without retained details', ok);
  perform pg_temp.ck('prospect deletion is permanent', not exists (select 1 from public.nrr_prospect_audits where id = seg) and not exists (select 1 from public.nrr_prospect_rows where audit_id = seg));
  perform pg_temp.ck('deletion log keeps no content', exists (select 1 from public.nrr_prospect_audit_log where audit_id = seg and action = 'deleted')
    and not exists (select 1 from public.nrr_prospect_audit_log where audit_id = seg and (details::text like '%prospect.test%' or details::text like '%Ann%')));
  -- Opt-in conversion: records start unverified.
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  seg := public.nrr_prospect_audit_create('Prospect Heating', 'heating', 'records', 'Prospect signed up; conversion agreed in writing (fictional).', true, true, 30);
  perform public.nrr_prospect_audit_add_rows(seg, '[{"row_number":1,"first_name":"Dan","email":"dan@prospect.test","postcode":"G3 3CC","last_date":"2024-03-01","service":"Boiler service"},
    {"row_number":2,"first_name":"Dup","email":"due@ci.test"}]');
  perform public.nrr_prospect_analyse(seg, 12);
  j := public.nrr_prospect_audit_convert(seg, c1, true);
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('conversion creates unverified customers', (j ->> 'created')::int = 1 and (select eligibility_status::text <> 'verified_eligible' and sms_eligibility_status <> 'verified_eligible'
    from public.nrr_contacts where email = 'dan@prospect.test' and client_id = c1));
  perform pg_temp.ck('conversion skips existing customers', (j ->> 'skipped')::int = 1);
  perform pg_temp.ck('conversion removes retained details', not exists (select 1 from public.nrr_prospect_rows where audit_id = seg and email is not null));
  -- Expiry cleanup.
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  seg := public.nrr_prospect_audit_create('Prospect Expiring', 'electrical', 'aggregate', 'Aggregate figures shared by the prospect (fictional).', true, false, 1);
  perform public.nrr_prospect_audit_set_aggregate(seg, '{"total":1000,"with_email":600,"with_mobile":500,"with_both":300,"with_history":800,"dormant_12_24m":200,"dormant_24m_plus":150,"duplicates":40}');
  j := public.nrr_prospect_analyse(seg, 12);
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('aggregate prospect analysed', (j -> 'measures' ->> 'with_neither')::int = 200 and (j -> 'health' ->> 'score') is not null, j::text);
  update public.nrr_prospect_audits set created_at = now() - interval '2 days', expires_at = now() - interval '1 second' where id = seg;
  n := nrr_private.prospect_cleanup();
  perform pg_temp.ck('expired prospect audits are deleted', n >= 1 and not exists (select 1 from public.nrr_prospect_audits where id = seg)
    and exists (select 1 from public.nrr_prospect_audit_log where audit_id = seg and action = 'expired'));

  -- ----------------------------------------------------------- client deletion
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  perform public.nrr_service_catalogue_add_templates(c2, 'electrical');
  perform public.nrr_run_opportunity_scan(c2, 'full', '{}');
  j := public.nrr_delete_client(c2, 'CI Other');
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('client deletion removes intelligence rows', not exists (select 1 from public.nrr_service_catalogue where client_id = c2)
    and not exists (select 1 from public.nrr_opportunity_scans where client_id = c2));

  select count(*) filter (where t.ok), count(*) filter (where not t.ok), coalesce(string_agg(' FAIL[' || t.name || coalesce(' ' || t.detail, '') || ']', '') filter (where not t.ok), '')
    into passed, failed, report from t_results t;
  raise exception 'NRR_RLS_REPORT passed=% failed=% %', passed, failed, report;
end;
$test$;
