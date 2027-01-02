do $limits$ begin
  -- Live-integration migration present: live texts need configured plan limits (fictional values for this test).
  if to_regclass('public.nrr_provider_limits') is not null then
    update public.nrr_provider_limits set daily_limit = 100000, period_limit = 1000000, period_start_day = 1 where provider = 'textbee';
  end if;
end $limits$;
-- =============================================================================
-- SMS controls, atomic limits, fresh availability, reconciliation, scheduling,
-- NRR 08 fields and Atlas runs. One DO block ending in NRR_RLS_REPORT (rollback).
-- LOCAL database only. Fictional data only. Nothing is sent.
-- =============================================================================
do $test$
declare
  u_owner uuid := gen_random_uuid(); u_op uuid := gen_random_uuid(); u_op2 uuid := gen_random_uuid();
  c1 uuid := gen_random_uuid(); c2 uuid := gen_random_uuid();
  ka uuid := gen_random_uuid(); kb uuid := gen_random_uuid(); kc uuid := gen_random_uuid(); kd uuid := gen_random_uuid();
  dev uuid; sc1 uuid; sc2 uuid; b1 uuid; sch uuid; conv uuid; j jsonb; n int; ok boolean; v text;
  fp text := repeat('c', 64); fp2 text := repeat('d', 64);
  secret text := 'controls-sms-secret-0123456789-abcdefghijkl';
  bodies jsonb;
  passed int := 0; failed int := 0; report text := '';
begin
  insert into auth.users (id, email, email_confirmed_at) values (u_owner, 'nrr-ct-owner@nexai.test', now()), (u_op, 'nrr-ct-op@nexai.test', now()), (u_op2, 'nrr-ct-op2@nexai.test', now());
  perform nrr_private.grant_staff('nrr-ct-owner@nexai.test', 'owner', 'Ctl Owner');
  perform nrr_private.grant_staff('nrr-ct-op@nexai.test', 'operator', 'Ctl Operator');
  perform nrr_private.grant_staff('nrr-ct-op2@nexai.test', 'operator', 'Ctl Operator Two');
  insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status) values
    (c1, 'CT One', 'Heating', 'Contact', 'c@ct1.test', 10, 'active'), (c2, 'CT Two', 'Plumbing', 'Contact', 'c@ct2.test', 10, 'active');
  insert into public.nrr_client_access (client_id, user_id, access_level) values (c1, u_op, 'manage'), (c2, u_op2, 'manage');
  insert into public.nrr_contacts (id, client_id, first_name, mobile_e164) values
    (ka, c1, 'A', '+447700900401'), (kb, c1, 'B', '+447700900402'), (kc, c2, 'C', '+447700900403'), (kd, c2, 'D', '+447700900404');
  update public.nrr_contacts set sms_eligibility_status = 'verified_eligible', sms_consent_date = '2026-11-01' where id in (ka, kb, kc, kd);
  insert into public.nrr_sms_devices (device_ref, label, authorised, daily_limit) values ('textbee-ct-01', 'CT phone', true, 3) returning id into dev;
  insert into public.nrr_sms_settings (client_id, sms_enabled, daily_limit, batch_size, quiet_start_hour, quiet_end_hour) values
    (c1, true, 100, 20, 0, 0), (c2, true, 100, 20, 0, 0);
  insert into public.nrr_sms_campaigns (client_id, name, body) values (c1, 'C1', 'CT One STOP') returning id into sc1;
  insert into public.nrr_sms_campaigns (client_id, name, body) values (c2, 'C2', 'CT Two STOP') returning id into sc2;
  update public.nrr_sms_campaigns set test_mode = false where id in (sc1, sc2);
  update public.nrr_sms_campaigns set approved_fingerprint = fp, approved_count = 2, state = 'approval' where id in (sc1, sc2);
  bodies := jsonb_build_object(ka::text, 'Hi A STOP', kb::text, 'Hi B STOP', kc::text, 'Hi C STOP', kd::text, 'Hi D STOP');

  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';

  -- 1. No fresh pre-send availability → live refused; a scheduled (not pre_send) check doesn't count; a stale one doesn't either.
  execute 'reset role';
  insert into public.nrr_sms_device_checks (device_id, event_key, observed_at, online, connectivity, sending_available, check_kind) values
    (dev, 'ct-sched-1', now(), true, 'wifi', true, 'scheduled'), (dev, 'ct-old-1', now() - interval '20 minutes', true, 'wifi', true, 'pre_send');
  execute 'set local role authenticated';
  begin perform public.nrr_sms_prepare_batch(sc1, gen_random_uuid(), fp, bodies, 20, 100, 'textbee-ct-01', false); ok := false;
  exception when raise_exception then ok := position('availability' in sqlerrm) > 0; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[availability required]'; end if;
  -- Simulation doesn't need the phone.
  j := public.nrr_sms_prepare_batch(sc1, gen_random_uuid(), fp, bodies, 20, 100, 'simulation', true);
  if (j ->> 'batch_id') is not null then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[simulation without device]'; end if;
  perform public.nrr_sms_record_submission((j ->> 'batch_id')::uuid, 'simulated', 'sim', 2);
  execute 'reset role';
  delete from public.nrr_sms_messages where sms_campaign_id = sc1;
  delete from public.nrr_sms_batches where sms_campaign_id = sc1;
  update public.nrr_sms_campaigns set state = 'approval' where id = sc1;
  insert into public.nrr_sms_device_checks (device_id, event_key, observed_at, online, battery_percent, connectivity, sending_available, check_kind)
  values (dev, 'ct-fresh-1', now(), true, 70, 'wifi', true, 'pre_send');
  -- Where NRR 09C's fields exist (20261221+): a live answer, phone heartbeat just now, not simulated.
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'nrr_sms_device_checks' and column_name = 'last_seen') then
    execute format('update public.nrr_sms_device_checks set last_seen = now(), simulation_mode = false, health_status = %L where event_key = %L', 'healthy', 'ct-fresh-1');
  end if;

  -- 2. Controls: operator can't change; pause blocks live only; shutdown blocks everything.
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  update public.nrr_sms_controls set emergency_shutdown = true, shutdown_reason = 'x' where id = 1;
  get diagnostics n = row_count;
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[operator controls]'; end if;
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  update public.nrr_sms_controls set sending_paused = true, paused_reason = 'Checking the phone' where id = 1;
  begin perform public.nrr_sms_prepare_batch(sc1, gen_random_uuid(), fp, bodies, 20, 100, 'textbee-ct-01', false); ok := false;
  exception when raise_exception then ok := position('paused' in sqlerrm) > 0; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[pause]'; end if;
  update public.nrr_sms_controls set sending_paused = false, emergency_shutdown = true, shutdown_reason = 'Wrong message' where id = 1;
  begin perform public.nrr_sms_prepare_batch(sc1, gen_random_uuid(), fp, bodies, 20, 100, 'simulation', true); ok := false;
  exception when raise_exception then ok := position('shutdown' in sqlerrm) > 0; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[shutdown]'; end if;
  select count(*) into n from public.nrr_sms_controls where shutdown_at is not null and updated_by = u_owner;
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[shutdown audit]'; end if;
  update public.nrr_sms_controls set emergency_shutdown = false where id = 1;

  -- 3. Quiet hours (London time) block live batches.
  execute 'reset role';
  update public.nrr_sms_settings set quiet_start_hour = extract(hour from now() at time zone 'Europe/London')::int,
    quiet_end_hour = (extract(hour from now() at time zone 'Europe/London')::int + 1) % 24 where client_id = c1;
  execute 'set local role authenticated';
  begin perform public.nrr_sms_prepare_batch(sc1, gen_random_uuid(), fp, bodies, 20, 100, 'textbee-ct-01', false); ok := false;
  exception when raise_exception then ok := position('texts are sent' in sqlerrm) > 0; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[quiet hours]'; end if;
  execute 'reset role';
  update public.nrr_sms_settings set quiet_start_hour = 0, quiet_end_hour = 0 where client_id = c1;
  execute 'set local role authenticated';

  -- 4. Per-device limit across clients (limit 3): client 1 reserves 2 (still "prepared"), client 2 gets only 1.
  j := public.nrr_sms_prepare_batch(sc1, gen_random_uuid(), fp, bodies, 20, 100, 'textbee-ct-01', false);
  b1 := (j ->> 'batch_id')::uuid;
  if jsonb_array_length(j -> 'messages') = 2 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[client1 batch]'; end if;
  j := public.nrr_sms_prepare_batch(sc2, gen_random_uuid(), fp, bodies, 20, 100, 'textbee-ct-01', false);
  if jsonb_array_length(j -> 'messages') = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[device limit reserved ' || j::text || ']'; end if;
  -- Uncertain still counts: device now full.
  perform public.nrr_sms_record_submission((j ->> 'batch_id')::uuid, 'uncertain', 'timeout', null);
  execute 'reset role';
  update public.nrr_sms_campaigns set state = 'approval' where id = sc2;
  update public.nrr_sms_batches set status = 'failed' where sms_campaign_id = sc2 and status = 'uncertain' and false; -- (left uncertain on purpose)
  execute 'set local role authenticated';
  begin perform public.nrr_sms_prepare_batch(sc2, gen_random_uuid(), fp, bodies, 20, 100, 'textbee-ct-01', false); ok := false;
  exception when raise_exception then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[uncertain counted/blocks]'; end if;

  -- 5. Reconciliation by customer + number, not by order: results reversed, one claim for an unknown customer.
  j := public.nrr_sms_record_submission(b1, 'accepted', 'ok', 2, jsonb_build_array(
    jsonb_build_object('customer_id', kb::text, 'phone_number', '+447700900402', 'status', 'accepted', 'provider_message_id', 'tb-b'),
    jsonb_build_object('customer_id', kc::text, 'phone_number', '+447700900403', 'status', 'accepted', 'provider_message_id', 'tb-x'),
    jsonb_build_object('customer_id', ka::text, 'phone_number', '+447700900401', 'status', 'failed')));
  select count(*) into n from public.nrr_sms_messages where batch_id = b1 and ((contact_id = kb and status = 'accepted' and provider_message_id = 'tb-b') or (contact_id = ka and status = 'failed' and provider_message_id is null));
  if n = 2 and j ->> 'status' = 'partially_accepted' then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[reconcile ' || j::text || ']'; end if;
  select count(*) into n from public.nrr_sms_provider_results where batch_id = b1 and match_status = 'unmatched' and claimed_customer_id = kc::text;
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[unmatched kept]'; end if;
  select count(*) into n from public.nrr_sms_messages where batch_id = b1 and status = 'delivered';
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[acceptance is not delivery]'; end if;

  -- 6. Missing result → uncertain; only owner/admin can resolve, with a note.
  execute 'reset role';
  update public.nrr_sms_settings set daily_limit = 100 where client_id = c2;
  update public.nrr_sms_devices set daily_limit = 50 where id = dev;
  delete from public.nrr_sms_messages where sms_campaign_id = sc2;
  delete from public.nrr_sms_batches where sms_campaign_id = sc2;
  update public.nrr_sms_campaigns set state = 'approval' where id = sc2;
  perform set_config('request.jwt.claim.sub', u_op2::text, true);
  execute 'set local role authenticated';
  j := public.nrr_sms_prepare_batch(sc2, gen_random_uuid(), fp, bodies, 20, 100, 'textbee-ct-01', false);
  b1 := (j ->> 'batch_id')::uuid;
  j := public.nrr_sms_record_submission(b1, 'accepted', 'ok', 1, jsonb_build_array(jsonb_build_object('customer_id', kc::text, 'phone_number', '+447700900403', 'status', 'accepted', 'provider_message_id', 'tb-c')));
  if j ->> 'status' = 'uncertain' then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[missing result uncertain ' || j::text || ']'; end if;
  begin perform public.nrr_sms_resolve_uncertain(b1, '[]', 'Checked the phone log'); ok := false; exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[operator resolve]'; end if;
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  select jsonb_agg(jsonb_build_object('message_id', id, 'status', 'not_sent')) into j from public.nrr_sms_messages where batch_id = b1 and status = 'uncertain';
  j := public.nrr_sms_resolve_uncertain(b1, j, 'Checked the phone sent folder');
  select state into v from public.nrr_sms_campaigns where id = sc2;
  if (j ->> 'remaining_uncertain')::int = 0 and v = 'paused' then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[resolve ' || v || ']'; end if;

  -- 7. Schedules: approval required, one active per campaign, approval change → skipped, pause/resume/cancel.
  execute 'reset role';
  update public.nrr_sms_campaigns set state = 'approval' where id = sc1;
  execute 'set local role authenticated';
  sch := public.nrr_sms_schedule_campaign(sc1, now() + interval '1 hour');
  begin perform public.nrr_sms_schedule_campaign(sc1, now() + interval '2 hours'); ok := false; exception when raise_exception then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[one schedule]'; end if;
  j := public.nrr_sms_claim_schedule(sch);
  if (j ->> 'claimed')::boolean = false and j ->> 'reason' = 'not_due' then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[not due]'; end if;
  if public.nrr_sms_set_schedule_status(sch, 'pause') = 'paused' and public.nrr_sms_set_schedule_status(sch, 'resume') = 'scheduled' then passed := passed + 1;
  else failed := failed + 1; report := report || ' FAIL[pause/resume]'; end if;
  execute 'reset role';
  update public.nrr_sms_schedules set run_at = now() - interval '1 minute' where id = sch;
  update public.nrr_sms_campaigns set approved_fingerprint = fp2 where id = sc1;
  execute 'set local role authenticated';
  j := public.nrr_sms_claim_schedule(sch);
  select status into v from public.nrr_sms_schedules where id = sch;
  if j ->> 'reason' = 'approval_changed' and v = 'skipped' then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[approval revalidated]'; end if;
  sch := public.nrr_sms_schedule_campaign(sc1, now() + interval '1 hour');
  if public.nrr_sms_set_schedule_status(sch, 'cancel') = 'cancelled' then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[cancel]'; end if;
  execute 'reset role';
  -- Other client's operator can't schedule or see it.
  perform set_config('request.jwt.claim.sub', u_op2::text, true);
  execute 'set local role authenticated';
  begin perform public.nrr_sms_schedule_campaign(sc1, now() + interval '1 hour'); ok := false; exception when insufficient_privilege then ok := true; end;
  select count(*) into n from public.nrr_sms_schedules where sms_campaign_id = sc1;
  if ok and n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[schedule isolation]'; end if;
  execute 'reset role';

  -- 8. NRR 08 fields stored; Make's opt-out flags kept apart from the server's decision.
  update nrr_private.sms_ingest_config set secret_sha256 = encode(sha256(convert_to(secret, 'UTF8')), 'hex'), enabled = true;
  j := public.nrr_sms_capture_inbound(secret, jsonb_build_object('message_key', repeat('e', 64), 'device_id', 'textbee-ct-01', 'sender', '+447700900402',
    'body', 'Please stop texting me', 'received_at', now(), 'opt_out', 'ambiguous', 'event_id', 'evt-1', 'provider', 'textbee', 'event_type', 'sms.received',
    'source_sms_id', 'src-1', 'source_idempotency_key', 'idem-1', 'webhook_subscription_id', 'sub-1', 'source_opt_out', jsonb_build_object('detected', false, 'ambiguous', false, 'priority', 'none')));
  select count(*) into n from public.nrr_inbound_sms where id = (j ->> 'id')::uuid and opt_out = 'ambiguous' and source_opt_out ->> 'detected' = 'false'
    and source_idempotency_key = 'idem-1' and client_id = c1;
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[nrr08 fields ' || j::text || ']'; end if;

  -- 9. Atlas runs: one active per conversation; execution id fixed; private to the operator.
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  insert into public.nrr_atlas_conversations (client_id) values (c1) returning id into conv;
  insert into public.nrr_atlas_runs (request_id, conversation_id, operator_id, scenario_id) values (gen_random_uuid(), conv, u_op, 9299508);
  begin insert into public.nrr_atlas_runs (request_id, conversation_id, operator_id, scenario_id) values (gen_random_uuid(), conv, u_op, 9299508); ok := false;
  exception when unique_violation then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[one active run]'; end if;
  update public.nrr_atlas_runs set execution_id = 'exec_abcdef123', status = 'pending' where conversation_id = conv;
  begin update public.nrr_atlas_runs set execution_id = 'exec_other9999' where conversation_id = conv; ok := false; exception when raise_exception then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[execution fixed]'; end if;
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  select count(*) into n from public.nrr_atlas_runs where conversation_id = conv;
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[runs private]'; end if;
  execute 'reset role';

  -- 10. Atlas tool facts: secret + per-request token, only that request's snapshot, not granted to anon.
  update public.nrr_atlas_runs set facts = '{"customers":{"total":3}}', tool_token_sha256 = encode(sha256(convert_to('tok-0123456789abcdef0123456789abcdef', 'UTF8')), 'hex')
    where conversation_id = conv;
  begin perform public.nrr_atlas_tool_facts('x'||repeat('s', 40), (select request_id from public.nrr_atlas_runs where conversation_id = conv), 'tok-0123456789abcdef0123456789abcdef'); ok := false;
  exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[tool facts unconfigured]'; end if;
  update nrr_private.atlas_tool_config set secret_sha256 = encode(sha256(convert_to(secret, 'UTF8')), 'hex'), enabled = true;
  j := public.nrr_atlas_tool_facts(secret, (select request_id from public.nrr_atlas_runs where conversation_id = conv), 'tok-0123456789abcdef0123456789abcdef');
  if (j -> 'facts' -> 'customers' ->> 'total')::int = 3 and (j ->> 'client_id')::uuid = c1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[tool facts]'; end if;
  begin perform public.nrr_atlas_tool_facts(secret, (select request_id from public.nrr_atlas_runs where conversation_id = conv), 'wrong-token-0123456789abcdef0123456789'); ok := false;
  exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[tool wrong token]'; end if;
  update public.nrr_atlas_runs set status = 'completed' where conversation_id = conv;
  begin perform public.nrr_atlas_tool_facts(secret, (select request_id from public.nrr_atlas_runs where conversation_id = conv), 'tok-0123456789abcdef0123456789abcdef'); ok := false;
  exception when insufficient_privilege then ok := true; end;
  if ok and not has_function_privilege('anon', 'public.nrr_atlas_tool_facts(text, uuid, text)', 'execute') then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[tool finished/anon]'; end if;

  raise exception 'NRR_RLS_REPORT passed=% failed=% %', passed, failed, report;
end;
$test$;

do $limits_reset$ begin
  if to_regclass('public.nrr_provider_limits') is not null then
    update public.nrr_provider_limits set daily_limit = null, period_limit = null, period_start_day = null where provider = 'textbee';
  end if;
end $limits_reset$;
