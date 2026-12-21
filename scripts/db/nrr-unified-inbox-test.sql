do $limits$ begin
  -- Live-integration migration present: live texts need configured plan limits (fictional values for this test).
  if to_regclass('public.nrr_provider_limits') is not null then
    update public.nrr_provider_limits set daily_limit = 100000, period_limit = 1000000, period_start_day = 1 where provider = 'textbee';
  end if;
end $limits$;
-- =============================================================================
-- Unified inbox: classification rules, opt-outs, safety, follow-up stop, SMS
-- leads, assignment and isolation. One DO block ending in NRR_RLS_REPORT so all
-- fixtures roll back. LOCAL database only. Fictional data only.
-- =============================================================================
do $test$
declare
  u_owner uuid := gen_random_uuid(); u_op uuid := gen_random_uuid(); u_op2 uuid := gen_random_uuid();
  c1 uuid := gen_random_uuid(); c2 uuid := gen_random_uuid();
  k1 uuid := gen_random_uuid(); k2 uuid := gen_random_uuid(); k3 uuid := gen_random_uuid();
  r1 uuid; r2 uuid; r3 uuid; dev uuid; sc uuid; bid uuid; j jsonb; n int; ok boolean; v text;
  secret text := 'inbox-sms-secret-0123456789-abcdefghijklmnop';
  passed int := 0; failed int := 0; report text := '';
begin
  insert into auth.users (id, email, email_confirmed_at) values (u_owner, 'nrr-ib-owner@nexai.test', now()), (u_op, 'nrr-ib-op@nexai.test', now()), (u_op2, 'nrr-ib-op2@nexai.test', now());
  perform nrr_private.grant_staff('nrr-ib-owner@nexai.test', 'owner', 'Inbox Owner');
  perform nrr_private.grant_staff('nrr-ib-op@nexai.test', 'operator', 'Inbox Operator');
  perform nrr_private.grant_staff('nrr-ib-op2@nexai.test', 'operator', 'Other Operator');
  insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status) values
    (c1, 'IB Heating', 'Heating', 'Contact', 'contact@ib1.test', 10, 'active'), (c2, 'IB Other', 'Other', 'Contact', 'contact@ib2.test', 10, 'active');
  insert into public.nrr_client_access (client_id, user_id, access_level) values (c1, u_op, 'manage'), (c2, u_op2, 'manage');
  insert into public.nrr_contacts (id, client_id, first_name, email, mobile_e164) values
    (k1, c1, 'Email Person', 'e1@ib1.example', null), (k2, c1, 'Sms Person', null, '+447700900301'), (k3, c1, 'Safety Person', 'e3@ib1.example', null);

  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';

  -- 1. A manual email reply: follow-ups stop; quotation request is high priority and moves stage.
  insert into public.nrr_replies (client_id, contact_id, campaign_name, reply_text, category, summary, recommended_action, classification)
  values (c1, k1, 'Winter', 'Can you send me a quote?', 'other', 'Wants a quote', 'Send a quote', 'quotation_requested') returning id into r1;
  select count(*) into n from public.nrr_replies where id = r1 and category = 'interested' and priority = 'high' and conversation_stage = 'quote_requested' and channel = 'email' and not automation_allowed;
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[quote rules]'; end if;
  select count(*) into n from public.nrr_contacts where id = k1 and followups_stopped and last_email_response_at is not null;
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[followups stopped]'; end if;

  -- 2. Reclassify as opt-out: email suppressed immediately.
  update public.nrr_replies set classification = 'opt_out' where id = r1;
  select count(*) into n from public.nrr_contact_suppressions where client_id = c1 and email = 'e1@ib1.example' and lifted_at is null;
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[email opt-out suppressed]'; end if;

  -- 3. Safety emergency: urgent, follow-up required, never automation, can't be un-flagged.
  insert into public.nrr_replies (client_id, contact_id, campaign_name, reply_text, category, summary, recommended_action, classification, automation_allowed)
  values (c1, k3, 'Winter', 'I can smell gas', 'other', 'Gas smell', 'Call now', 'potential_safety_emergency', true) returning id into r2;
  select count(*) into n from public.nrr_replies where id = r2 and priority = 'urgent' and safety_emergency and follow_up_required and not automation_allowed;
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[safety rules]'; end if;
  update public.nrr_replies set safety_emergency = false, priority = 'low', classification = 'interested', automation_allowed = true where id = r2;
  select count(*) into n from public.nrr_replies where id = r2 and safety_emergency and priority = 'urgent' and not automation_allowed;
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[safety sticky]'; end if;

  -- 4. Read state records who and when; assignment only to staff who can see the client.
  update public.nrr_replies set read_at = now() - interval '5 days' where id = r2;
  select count(*) into n from public.nrr_replies where id = r2 and read_by = u_op and read_at > now() - interval '1 minute';
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[read state]'; end if;
  begin update public.nrr_replies set assigned_to = u_op2 where id = r2; ok := false; exception when raise_exception then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[assign outsider]'; end if;
  update public.nrr_replies set assigned_to = u_op, handover_status = 'ready', qualification_status = 'qualified' where id = r2;
  j := public.nrr_inbox_counts(c1);
  if (j ->> 'urgent')::int = 1 and (j ->> 'awaiting_handover')::int = 1 and (j ->> 'qualified')::int = 1 and (j ->> 'unread')::int = 1 then passed := passed + 1;
  else failed := failed + 1; report := report || ' FAIL[counts ' || j::text || ']'; end if;
  execute 'reset role';

  -- 5. Isolation: the other client's operator sees none of it.
  perform set_config('request.jwt.claim.sub', u_op2::text, true);
  execute 'set local role authenticated';
  select count(*) into n from public.nrr_replies where client_id = c1;
  j := public.nrr_inbox_counts(null);
  if n = 0 and (j ->> 'unread')::int = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[isolation]'; end if;
  execute 'reset role';

  -- 6. Matched inbound SMS becomes an SMS lead; STOP suppresses SMS; an SMS reply can't be relabelled as email.
  insert into public.nrr_sms_devices (device_ref, label, authorised) values ('textbee-ib-01', 'IB phone', true) returning id into dev;
  insert into public.nrr_sms_campaigns (client_id, name, body) values (c1, 'Spring SMS', 'IB Heating STOP') returning id into sc;
  insert into public.nrr_sms_batches (client_id, sms_campaign_id, request_id, batch_no, device_id, simulation, status, recipient_count)
  values (c1, sc, gen_random_uuid(), 1, dev, false, 'accepted', 1) returning id into bid;
  insert into public.nrr_sms_messages (client_id, sms_campaign_id, batch_id, contact_id, phone_e164, body, status) values (c1, sc, bid, k2, '+447700900301', 'x', 'accepted');
  update nrr_private.sms_ingest_config set secret_sha256 = encode(sha256(convert_to(secret, 'UTF8')), 'hex'), enabled = true;
  j := public.nrr_sms_capture_inbound(secret, jsonb_build_object('message_key', repeat('a', 64), 'device_id', 'textbee-ib-01', 'sender', '+447700900301', 'body', 'Yes, interested', 'received_at', now()));
  select id into r3 from public.nrr_replies where inbound_sms_id = (j ->> 'id')::uuid;
  select count(*) into n from public.nrr_replies where id = r3 and channel = 'sms' and source = 'sms' and contact_id = k2 and campaign_name = 'Spring SMS' and classification is null and not automation_allowed;
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[sms lead ' || j::text || ']'; end if;
  update public.nrr_replies set channel = 'email', source = 'manual' where id = r3;
  select count(*) into n from public.nrr_replies where id = r3 and channel = 'sms' and source = 'sms';
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[origin fixed]'; end if;
  update public.nrr_replies set classification = 'opt_out' where id = r3;
  select count(*) into n from public.nrr_contact_suppressions where client_id = c1 and phone_e164 = '+447700900301' and channel = 'sms' and lifted_at is null;
  select sms_eligibility_status into v from public.nrr_contacts where id = k2;
  if n = 1 and v = 'ineligible' then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[sms opt-out]'; end if;

  -- 7. A clear STOP arriving by SMS becomes an opt-out lead directly.
  j := public.nrr_sms_capture_inbound(secret, jsonb_build_object('message_key', repeat('b', 64), 'device_id', 'textbee-ib-01', 'sender', '+447700900301', 'body', 'STOP', 'opt_out', 'clear', 'received_at', now()));
  select count(*) into n from public.nrr_replies where inbound_sms_id = (j ->> 'id')::uuid and classification = 'opt_out' and category = 'unsubscribe';
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[stop lead]'; end if;

  -- 8. A reply can't claim an SMS from another client.
  begin
    insert into public.nrr_replies (client_id, campaign_name, reply_text, category, summary, recommended_action, inbound_sms_id)
    values (c2, 'x', 'x', 'other', 'x', 'x', (j ->> 'id')::uuid);
    ok := false;
  exception when raise_exception or unique_violation then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[cross-client sms]'; end if;

  raise exception 'NRR_RLS_REPORT passed=% failed=% %', passed, failed, report;
end;
$test$;

do $limits_reset$ begin
  if to_regclass('public.nrr_provider_limits') is not null then
    update public.nrr_provider_limits set daily_limit = null, period_limit = null, period_start_day = null where provider = 'textbee';
  end if;
end $limits_reset$;
