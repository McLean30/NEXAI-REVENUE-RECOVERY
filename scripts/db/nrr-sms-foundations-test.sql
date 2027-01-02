do $limits$ begin
  -- Live-integration migration present: live texts need configured plan limits (fictional values for this test).
  if to_regclass('public.nrr_provider_limits') is not null then
    update public.nrr_provider_limits set daily_limit = 100000, period_limit = 1000000, period_start_day = 1 where provider = 'textbee';
  end if;
end $limits$;
-- =============================================================================
-- SMS foundations: workflow, approval, audience, batches, delivery, inbound.
-- One DO block that ALWAYS ends by raising NRR_RLS_REPORT so all fixtures roll
-- back. LOCAL database only. Fictional data only. Nothing is sent.
-- =============================================================================
do $test$
declare
  u_owner uuid := gen_random_uuid(); u_op uuid := gen_random_uuid(); u_op2 uuid := gen_random_uuid();
  c1 uuid := gen_random_uuid(); c2 uuid := gen_random_uuid();
  k_ok uuid := gen_random_uuid(); k_ok2 uuid := gen_random_uuid(); k_unv uuid := gen_random_uuid(); k_stop uuid := gen_random_uuid();
  k_nomob uuid := gen_random_uuid(); k_dup uuid := gen_random_uuid(); k_c2 uuid := gen_random_uuid();
  sc uuid; sc2 uuid; req1 uuid := gen_random_uuid(); req2 uuid := gen_random_uuid(); req3 uuid := gen_random_uuid(); req4 uuid := gen_random_uuid();
  fp text := repeat('a', 64); fp2 text := repeat('b', 64);
  secret text := 'test-sms-secret-0123456789-abcdefghijklmnop';
  j jsonb; n int; ok boolean; v text; bid uuid; dev uuid; msg uuid; inb uuid;
  passed int := 0; failed int := 0; report text := '';
begin
  insert into auth.users (id, email, email_confirmed_at) values (u_owner, 'nrr-sms-owner@nexai.test', now()), (u_op, 'nrr-sms-op@nexai.test', now()), (u_op2, 'nrr-sms-op2@nexai.test', now());
  perform nrr_private.grant_staff('nrr-sms-owner@nexai.test', 'owner', 'SMS Owner');
  perform nrr_private.grant_staff('nrr-sms-op@nexai.test', 'operator', 'SMS Operator');
  perform nrr_private.grant_staff('nrr-sms-op2@nexai.test', 'operator', 'SMS Operator Two');
  insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status) values
    (c1, 'SMS Heating', 'Heating', 'Contact', 'contact@sms1.test', 10, 'active'), (c2, 'SMS Plumbing', 'Plumbing', 'Contact', 'contact@sms2.test', 10, 'active');
  insert into public.nrr_client_access (client_id, user_id, access_level) values (c1, u_op, 'manage'), (c2, u_op2, 'manage');

  -- Fixtures as the database owner (SMS verification needs an admin; done directly here).
  insert into public.nrr_contacts (id, client_id, first_name, mobile_e164) values
    (k_ok, c1, 'Ok', '+447700900001'), (k_ok2, c1, 'Ok Two', '+447700900002'), (k_unv, c1, 'Unverified', '+447700900003'),
    (k_stop, c1, 'Stopped', '+447700900004');
  insert into public.nrr_contacts (id, client_id, first_name, email, mobile_e164) values (k_dup, c1, 'Dup', 'dup@sms1.example', '+447700900001');
  set local session_replication_role = replica;
  update public.nrr_contacts set created_at = now() + interval '1 minute' where id = k_dup;
  set local session_replication_role = origin;
  insert into public.nrr_contacts (id, client_id, first_name, email) values (k_nomob, c1, 'No mobile', 'nomob@sms1.example');
  insert into public.nrr_contacts (id, client_id, first_name, mobile_e164) values (k_c2, c2, 'Other client', '+447700900001');
  update public.nrr_contacts set sms_eligibility_status = 'verified_eligible', sms_consent_date = '2026-11-01' where id in (k_ok, k_ok2, k_stop, k_dup, k_c2);
  insert into public.nrr_contact_suppressions (client_id, channel, phone_e164, reason) values (c1, 'sms', '+447700900004', 'unsubscribed');
  insert into public.nrr_sms_devices (device_ref, label, authorised) values ('textbee-test-01', 'Test phone', true) returning id into dev;
  insert into public.nrr_sms_device_checks (device_id, event_key, observed_at, online, battery_percent, connectivity, sending_available, check_kind)
  values (dev, 'pre-send-fixture-1', now(), true, 80, 'wifi', true, 'pre_send');
  -- Where NRR 09C's fields exist (20261221+): a live answer, phone heartbeat just now, not simulated.
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'nrr_sms_device_checks' and column_name = 'last_seen') then
    execute format('update public.nrr_sms_device_checks set last_seen = now(), simulation_mode = false, health_status = %L where event_key = %L', 'healthy', 'pre-send-fixture-1');
  end if;
  insert into public.nrr_sms_settings (client_id, sms_enabled, daily_limit, batch_size, quiet_start_hour, quiet_end_hour) values (c1, true, 100, 20, 0, 0);

  -- 1. Operator creates a campaign; it starts as draft and can't self-approve.
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  insert into public.nrr_sms_campaigns (client_id, name, body, state, approved_fingerprint) values (c1, 'Winter service', 'Hi {first_name}, SMS Heating here. Reply STOP to opt out.', 'completed', fp)
  returning id into sc;
  select count(*) into n from public.nrr_sms_campaigns where id = sc and state = 'draft' and approved_fingerprint is null and test_mode;
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[insert forced draft]'; end if;
  begin update public.nrr_sms_campaigns set approved_fingerprint = fp where id = sc; ok := false;
  exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[operator self-approve]'; end if;
  begin update public.nrr_sms_campaigns set state = 'sending' where id = sc; ok := false;
  exception when raise_exception then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[skip to sending]'; end if;

  -- 2. Audience reasons; another client's customer with the same number never appears.
  select count(*) into n from public.nrr_sms_audience(sc) where reason = 'eligible';
  if n = 2 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[eligible ' || n || ']'; end if;
  select string_agg(reason, ',' order by reason) into v from public.nrr_sms_audience(sc) where reason <> 'eligible';
  if v = 'duplicate_number,no_mobile,not_verified_for_sms,sms_opt_out' then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[reasons ' || coalesce(v, '-') || ']'; end if;
  select count(*) into n from public.nrr_sms_audience(sc) where contact_id = k_c2;
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[cross-client audience]'; end if;
  j := public.nrr_sms_audience_counts(sc);
  if (j ->> 'eligible')::int = 2 and (j -> 'excluded' ->> 'sms_opt_out')::int = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[counts ' || j::text || ']'; end if;

  -- 3. Operator of client 2 can't see client 1's campaign.
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', u_op2::text, true);
  execute 'set local role authenticated';
  select count(*) into n from public.nrr_sms_campaigns where id = sc;
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[isolation campaign]'; end if;
  select count(*) into n from public.nrr_sms_audience(sc);
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[isolation audience]'; end if;
  execute 'reset role';

  -- 4. Submit for approval (test mode off). Operator can't approve; owner needs the right count.
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  update public.nrr_sms_campaigns set test_mode = false where id = sc;
  update public.nrr_sms_campaigns set state = 'approval' where id = sc;
  begin perform public.nrr_sms_approve(sc, fp, 2); ok := false; exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[operator approve]'; end if;
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  begin perform public.nrr_sms_approve(sc, fp, 5); ok := false; exception when raise_exception then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[wrong count approve]'; end if;
  j := public.nrr_sms_approve(sc, fp, 2);
  if (j ->> 'count')::int = 2 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[approve]'; end if;

  -- 5. Editing after approval invalidates it and returns to review.
  update public.nrr_sms_campaigns set body = body || ' ' where id = sc;
  select count(*) into n from public.nrr_sms_campaigns where id = sc and state = 'review' and approved_fingerprint is null;
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[edit invalidates]'; end if;
  begin perform public.nrr_sms_prepare_batch(sc, req1, fp, '{}'::jsonb, 20, 100, 'textbee-test-01', true); ok := false;
  exception when raise_exception then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[prepare unapproved]'; end if;
  update public.nrr_sms_campaigns set state = 'approval' where id = sc;
  perform public.nrr_sms_approve(sc, fp2, 2);

  -- 6. Prepare a live (non-simulated) batch of 1; idempotent on request id; next batch blocked until resolved.
  j := public.nrr_sms_prepare_batch(sc, req1, fp2, jsonb_build_object(k_ok::text, 'Hi Ok, SMS Heating here. Reply STOP to opt out.', k_ok2::text, 'Hi Ok Two, SMS Heating here. Reply STOP to opt out.'), 1, 100, 'textbee-test-01', false);
  bid := (j ->> 'batch_id')::uuid;
  if jsonb_array_length(j -> 'messages') = 1 and (j ->> 'repeat')::boolean = false then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[prepare ' || j::text || ']'; end if;
  j := public.nrr_sms_prepare_batch(sc, req1, fp2, '{}'::jsonb, 1, 100, 'textbee-test-01', false);
  select count(*) into n from public.nrr_sms_messages where sms_campaign_id = sc;
  if (j ->> 'repeat')::boolean and (j ->> 'batch_id')::uuid = bid and n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[idempotent]'; end if;
  begin perform public.nrr_sms_prepare_batch(sc, req2, fp2, jsonb_build_object(k_ok2::text, 'x STOP'), 1, 100, 'textbee-test-01', false); ok := false;
  exception when raise_exception then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[unresolved blocks]'; end if;

  -- 7. Accepted (not delivered) → next batch excludes recipients already messaged.
  -- (Each accepted text carries its own Textbee message id: NRR 07's per-recipient lookup.)
  perform public.nrr_sms_record_submission(bid, 'accepted', null, 1, (select jsonb_agg(jsonb_build_object('customer_id', m.contact_id, 'phone_number', m.phone_e164,
    'status', 'accepted', 'provider_message_id', 'tb-' || m.id)) from public.nrr_sms_messages m where m.batch_id = bid));
  select count(*) into n from public.nrr_sms_messages where batch_id = bid and status = 'accepted';
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[accepted not delivered]'; end if;
  j := public.nrr_sms_prepare_batch(sc, req2, fp2, jsonb_build_object(k_ok::text, 'again STOP', k_ok2::text, 'Hi Ok Two STOP'), 5, 100, 'textbee-test-01', false);
  select count(*) into n from public.nrr_sms_messages where sms_campaign_id = sc;
  if jsonb_array_length(j -> 'messages') = 1 and n = 2 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[no duplicates ' || n || ' ' || j::text || ']'; end if;

  -- 8. Uncertain outcome: campaign becomes uncertain and nothing more can be prepared.
  perform public.nrr_sms_record_submission((j ->> 'batch_id')::uuid, 'uncertain', 'timeout', null);
  select state into v from public.nrr_sms_campaigns where id = sc;
  if v = 'uncertain' then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[uncertain state ' || v || ']'; end if;
  begin perform public.nrr_sms_prepare_batch(sc, req3, fp2, jsonb_build_object(k_ok::text, 'x STOP'), 5, 100, 'textbee-test-01', false); ok := false;
  exception when raise_exception then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[uncertain blocks]'; end if;

  -- 9. Daily limit.
  execute 'reset role';
  update public.nrr_sms_settings set daily_limit = 2 where client_id = c1;
  insert into public.nrr_sms_campaigns (client_id, name, body) values (c1, 'Second', 'SMS Heating STOP') returning id into sc2;
  update public.nrr_sms_campaigns set test_mode = false where id = sc2;
  update public.nrr_sms_campaigns set approved_fingerprint = fp, approved_count = 2, state = 'approval' where id = sc2;
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  begin perform public.nrr_sms_prepare_batch(sc2, req4, fp, jsonb_build_object(k_ok::text, 'x STOP'), 5, 100, 'textbee-test-01', false); ok := false;
  exception when raise_exception then ok := position('daily SMS limit' in sqlerrm) > 0; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[daily limit]'; end if;
  execute 'reset role';

  -- 10. Machine functions: refused until configured; anon can't execute them.
  begin perform public.nrr_sms_record_delivery(secret, '{"event_key":"evt-00000001","status":"delivered","occurred_at":"2026-12-19T10:00:00Z"}'); ok := false;
  exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[delivery unconfigured]'; end if;
  if not has_function_privilege('anon', 'public.nrr_sms_record_delivery(text, jsonb)', 'execute')
     and not has_function_privilege('anon', 'public.nrr_sms_capture_inbound(text, jsonb)', 'execute')
     and not has_function_privilege('authenticated', 'public.nrr_sms_record_device_check(text, jsonb)', 'execute')
  then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[machine grants]'; end if;
  update nrr_private.sms_ingest_config set secret_sha256 = encode(sha256(convert_to(secret, 'UTF8')), 'hex'), enabled = true;

  -- 11. Delivery events out of order and duplicated.
  select id into msg from public.nrr_sms_messages where batch_id = bid;
  update public.nrr_sms_messages set provider_message_id = 'tb-msg-1' where id = msg;
  j := public.nrr_sms_record_delivery(secret, '{"event_key":"evt-00000001","provider_message_id":"tb-msg-1","status":"delivered","occurred_at":"2026-12-19T10:05:00Z"}');
  j := public.nrr_sms_record_delivery(secret, '{"event_key":"evt-00000002","provider_message_id":"tb-msg-1","status":"sent","occurred_at":"2026-12-19T10:01:00Z"}');
  if j ->> 'status' = 'ignored_out_of_order' then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[out of order ' || j::text || ']'; end if;
  j := public.nrr_sms_record_delivery(secret, '{"event_key":"evt-00000001","provider_message_id":"tb-msg-1","status":"failed","occurred_at":"2026-12-19T10:06:00Z"}');
  select status into v from public.nrr_sms_messages where id = msg;
  if j ->> 'status' = 'duplicate' and v = 'delivered' then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[final kept ' || v || ']'; end if;

  -- 12. Device checks deduplicated; unknown device ignored.
  j := public.nrr_sms_record_device_check(secret, '{"event_key":"chk-00000001","device_id":"textbee-test-01","observed_at":"2026-12-19T09:00:00Z","online":true,"battery_percent":80,"sending_available":true}');
  j := public.nrr_sms_record_device_check(secret, '{"event_key":"chk-00000001","device_id":"textbee-test-01","observed_at":"2026-12-19T09:00:00Z","online":true}');
  select count(*) into n from public.nrr_sms_device_checks where device_id = dev and event_key like 'chk-%';
  if j ->> 'status' = 'duplicate' and n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[device dedupe]'; end if;
  j := public.nrr_sms_record_device_check(secret, '{"event_key":"chk-00000002","device_id":"nope-0000","observed_at":"2026-12-19T09:00:00Z"}');
  if j ->> 'status' = 'unknown_device' then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[unknown device]'; end if;

  -- 13. Inbound: unknown sender not stored; matched reply stops follow-ups; clear STOP suppresses.
  j := public.nrr_sms_capture_inbound(secret, jsonb_build_object('message_key', repeat('1', 64), 'device_id', 'textbee-test-01', 'sender', '+447700900999', 'body', 'Hi mum', 'received_at', now()));
  if j ->> 'status' = 'not_a_reply' and not exists (select 1 from public.nrr_inbound_sms where sender_e164 = '+447700900999') then passed := passed + 1;
  else failed := failed + 1; report := report || ' FAIL[unknown sender ' || j::text || ']'; end if;
  j := public.nrr_sms_capture_inbound(secret, jsonb_build_object('message_key', repeat('2', 64), 'device_id', 'textbee-test-01', 'sender', '+447700900001', 'body', 'STOP', 'opt_out', 'clear', 'received_at', now()));
  select count(*) into n from public.nrr_contacts where id = k_ok and followups_stopped and sms_eligibility_status = 'ineligible';
  if j ->> 'status' = 'captured' and (j ->> 'matched')::boolean and n = 1
     and exists (select 1 from public.nrr_contact_suppressions where client_id = c1 and phone_e164 = '+447700900001' and channel = 'sms' and lifted_at is null)
  then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[stop ' || j::text || ']'; end if;
  j := public.nrr_sms_capture_inbound(secret, jsonb_build_object('message_key', repeat('2', 64), 'device_id', 'textbee-test-01', 'sender', '+447700900001', 'body', 'STOP', 'opt_out', 'clear', 'received_at', now()));
  if j ->> 'status' = 'duplicate' then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[inbound duplicate]'; end if;

  -- 14. Same number texted by two clients → unmatched queue, visible to owners/admins only; assignable only to a candidate.
  insert into public.nrr_sms_campaigns (id, client_id, name, body) values (gen_random_uuid(), c2, 'C2', 'SMS Plumbing STOP') returning id into sc2;
  insert into public.nrr_sms_batches (id, client_id, sms_campaign_id, request_id, batch_no, device_id, simulation, status, recipient_count)
  values (gen_random_uuid(), c2, sc2, gen_random_uuid(), 1, dev, false, 'accepted', 1) returning id into bid;
  insert into public.nrr_sms_messages (client_id, sms_campaign_id, batch_id, contact_id, phone_e164, body, status) values (c2, sc2, bid, k_c2, '+447700900001', 'x', 'accepted');
  j := public.nrr_sms_capture_inbound(secret, jsonb_build_object('message_key', repeat('3', 64), 'device_id', 'textbee-test-01', 'sender', '+447700900001', 'body', 'Yes please, call me', 'received_at', now()));
  inb := (j ->> 'id')::uuid;
  if (j ->> 'matched')::boolean = false then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[ambiguous ' || j::text || ']'; end if;
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  select count(*) into n from public.nrr_inbound_sms where id = inb;
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[operator sees unmatched]'; end if;
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  begin update public.nrr_inbound_sms set client_id = gen_random_uuid() where id = inb; ok := false;
  exception when raise_exception or foreign_key_violation then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[assign non-candidate]'; end if;
  update public.nrr_inbound_sms set client_id = c2 where id = inb;
  select count(*) into n from public.nrr_inbound_sms where id = inb and match_status = 'matched' and not automation_allowed;
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[assign candidate]'; end if;
  begin update public.nrr_inbound_sms set body = 'changed' where id = inb; ok := false;
  exception when raise_exception then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[edit inbound]'; end if;
  execute 'reset role';

  -- 15. Safety emergency never allows automation.
  insert into public.nrr_sms_messages (client_id, sms_campaign_id, batch_id, contact_id, phone_e164, body, status)
  select c1, sc, b.id, k_ok2, '+447700900002', 'x', 'accepted' from public.nrr_sms_batches b where b.sms_campaign_id = sc and b.batch_no = 1
  on conflict do nothing;
  j := public.nrr_sms_capture_inbound(secret, jsonb_build_object('message_key', repeat('4', 64), 'device_id', 'textbee-test-01', 'sender', '+447700900002', 'body', 'I can smell gas', 'safety_emergency', true, 'received_at', now()));
  select count(*) into n from public.nrr_inbound_sms where id = (j ->> 'id')::uuid and safety_emergency and not automation_allowed;
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[safety ' || j::text || ']'; end if;

  raise exception 'NRR_RLS_REPORT passed=% failed=% %', passed, failed, report;
end;
$test$;

do $limits_reset$ begin
  if to_regclass('public.nrr_provider_limits') is not null then
    update public.nrr_provider_limits set daily_limit = null, period_limit = null, period_start_day = null where provider = 'textbee';
  end if;
end $limits_reset$;
