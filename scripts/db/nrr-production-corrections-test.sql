-- =============================================================================
-- Production corrections (20261231120000): placeholder email bodies, repair
-- without duplicates, re-analysis, provider ids, Fill My Diary scoring,
-- personalised campaigns as follow-up origins, handover wording check.
-- One DO block that ALWAYS ends by raising NRR_RLS_REPORT (rolled back). LOCAL only.
-- =============================================================================
create temp table if not exists t_results (name text, ok boolean, detail text);
grant all on t_results to public;
create or replace function pg_temp.ck(p_name text, p_ok boolean, p_detail text default null) returns void language sql as $$ insert into t_results values (p_name, coalesce(p_ok, false), p_detail); $$;

do $test$
declare
  u_owner uuid := gen_random_uuid(); c1 uuid := gen_random_uuid(); c2 uuid := gen_random_uuid();
  k1 uuid := gen_random_uuid(); k2 uuid := gen_random_uuid(); k3 uuid := gen_random_uuid(); camp uuid; ref text; mb public.nrr_reply_mailboxes;
  secret text := repeat('s', 40); res jsonb; res2 jsonb; m public.nrr_inbound_messages; rep public.nrr_replies; n int; cnt_before int;
  safe jsonb := '{"category":"interested","summary":"Wants a quote","recommended_action":"Call them back","requires_human":true,"stop_followups":true,"warnings":[]}';
  slot uuid := gen_random_uuid(); seq public.nrr_followup_sequences; st jsonb; passed int; failed int; report text;
  msg jsonb;
begin
  insert into auth.users (id, email, email_confirmed_at) values (u_owner, 'nrr-pc-owner@nexai.test', now());
  perform nrr_private.grant_staff('nrr-pc-owner@nexai.test', 'owner', 'PC Owner');
  insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status) values
    (c1, 'PC Heating', 'Heating', 'Contact', 'contact@pc1.test', 10, 'active'), (c2, 'PC Other', 'Other', 'Contact', 'contact@pc2.test', 10, 'active');
  set local session_replication_role = replica;
  insert into public.nrr_contacts (id, client_id, email, first_name) values (k1, c1, 'ann@pc.example', 'Ann'), (k2, c1, 'bea@pc.example', 'Bea'), (k3, c1, 'cal@pc.example', 'Cal');
  set local session_replication_role = origin;
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  insert into public.nrr_campaigns (client_id, name, target_segment, subject, email_body) values (c1, 'Boiler reminder', 'Past customers', 'Time for your boiler service', 'Hello')
    returning id, reply_ref into camp, ref;
  mb := public.nrr_register_reply_mailbox(c1, 'Campaign replies', 'replies@pc1.test');
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', '', true);
  update nrr_private.inbound_reply_config set secret_sha256 = encode(sha256(convert_to(secret, 'UTF8')), 'hex'), enabled = true where id = 1;

  -- 1. A placeholder body is never a customer's reply: stored with a warning, not analysed, no reply.
  res := public.nrr_capture_inbound_reply(secret, jsonb_build_object('message_key', repeat('a', 64), 'provider', 'make-microsoft365', 'received_at', '2026-12-31T20:53:01Z',
    'sender_email', 'ann@pc.example', 'subject', 'Re: Launch check', 'excerpt', 'undefined', 'route_token', mb.route_token, 'recipients', jsonb_build_array('replies@pc1.test')));
  select * into m from public.nrr_inbound_messages where id = (res ->> 'id')::uuid;
  perform pg_temp.ck('placeholder body: captured with body_unavailable', res ->> 'status' = 'captured' and m.capture_warning = 'body_unavailable' and m.excerpt is null, res::text);
  perform pg_temp.ck('placeholder body: not sent for analysis', (res ->> 'needs_analysis')::boolean = false and res -> 'analysis_input' = 'null'::jsonb, res::text);
  perform pg_temp.ck('placeholder body: waits for a person (pending review, routed)', m.status = 'pending_review' and m.client_id = c1 and m.contact_id = k1);
  begin perform public.nrr_record_inbound_classification(secret, m.id, m.message_key, safe); perform pg_temp.ck('placeholder body: classification refused', false);
  exception when raise_exception then perform pg_temp.ck('placeholder body: classification refused', sqlerrm ~ 'unavailable'); end;
  perform pg_temp.ck('placeholder body: no reply created', not exists (select 1 from public.nrr_replies where inbound_message_id = m.id));
  -- Each placeholder spelling, and an explicit body_status, is treated the same way.
  n := 0;
  foreach msg in array array['"null"'::jsonb, '" Undefined "'::jsonb, '"[object Object]"'::jsonb, '"  "'::jsonb, '"N/A"'::jsonb] loop
    n := n + 1;
    res2 := public.nrr_capture_inbound_reply(secret, jsonb_build_object('message_key', lpad(n::text, 64, 'c'), 'provider', 'make-microsoft365', 'received_at', '2026-12-31T20:00:00Z',
      'sender_email', 'ann@pc.example', 'subject', 'Re: x' || n, 'excerpt', msg, 'route_token', mb.route_token, 'recipients', jsonb_build_array('replies@pc1.test')));
    if res2 ->> 'capture_warning' is distinct from 'body_unavailable' then perform pg_temp.ck('placeholder spelling ' || msg::text, false, res2::text); end if;
  end loop;
  res2 := public.nrr_capture_inbound_reply(secret, jsonb_build_object('message_key', repeat('d', 64), 'provider', 'make-microsoft365', 'received_at', '2026-12-31T20:00:00Z',
    'sender_email', 'ann@pc.example', 'subject', 'Re: y', 'excerpt', '', 'body_status', 'unavailable', 'route_token', mb.route_token, 'recipients', jsonb_build_array('replies@pc1.test')));
  perform pg_temp.ck('explicit body_status unavailable accepted', res2 ->> 'capture_warning' = 'body_unavailable', res2::text);
  perform pg_temp.ck('a real one-word reply is still a reply', nrr_private.is_placeholder_text('Yes') = false and nrr_private.is_placeholder_text('None of those dates work') = false
    and nrr_private.is_placeholder_text('Null and void') = false);

  -- 2. Repair by Message-ID: the text arrives again; same message, no new reply, analysed once.
  select count(*) into cnt_before from public.nrr_inbound_messages;
  res := public.nrr_capture_inbound_reply(secret, jsonb_build_object('message_key', repeat('a', 64), 'provider', 'make-microsoft365', 'received_at', '2026-12-31T20:53:01Z',
    'sender_email', 'ann@pc.example', 'subject', 'Re: Launch check', 'excerpt', 'Yes please, can you quote for a service?', 'route_token', mb.route_token,
    'recipients', jsonb_build_array('replies@pc1.test'), 'campaign_ref', ref));
  select * into m from public.nrr_inbound_messages where id = m.id;
  perform pg_temp.ck('repair by Message-ID: repaired in place', res ->> 'status' = 'repaired' and (res ->> 'id')::uuid = m.id and m.excerpt = 'Yes please, can you quote for a service?' and m.capture_warning = 'body_repaired', res::text);
  perform pg_temp.ck('repair: no new message', (select count(*) from public.nrr_inbound_messages) = cnt_before);
  perform pg_temp.ck('repair: campaign evidence in the recovered text links the campaign (same client)', m.campaign_id = camp and m.campaign_match = 'reference');
  perform pg_temp.ck('repair: now sent for analysis with the real text', (res ->> 'needs_analysis')::boolean and res -> 'analysis_input' ->> 'reply_text' = 'Yes please, can you quote for a service?', res::text);
  res := public.nrr_record_inbound_classification(secret, m.id, m.message_key, safe);
  perform pg_temp.ck('repair: classified once', res ->> 'status' = 'saved' and (select count(*) from public.nrr_replies where inbound_message_id = m.id) = 1, res::text);
  res := public.nrr_capture_inbound_reply(secret, jsonb_build_object('message_key', repeat('a', 64), 'provider', 'make-microsoft365', 'received_at', '2026-12-31T20:53:01Z',
    'sender_email', 'ann@pc.example', 'subject', 'Re: Launch check', 'excerpt', 'Yes please, can you quote for a service?', 'route_token', mb.route_token, 'recipients', jsonb_build_array('replies@pc1.test')));
  perform pg_temp.ck('a repaired message sent again is an ordinary duplicate', res ->> 'status' = 'duplicate', res::text);

  -- 3. Legacy record (stored "undefined", analysed, reply + conversation, before this fix), repaired via a different Message-ID.
  set local session_replication_role = replica;
  insert into public.nrr_inbound_messages (client_id, message_key, provider, received_at, sender_key, subject, excerpt, contact_id, contact_match, campaign_match, status, purge_after, mailbox_id, capture_warning)
  values (c1, repeat('b', 64), 'make-microsoft365', '2026-12-31T20:53:20Z', encode(sha256(convert_to('ann@pc.example', 'UTF8')), 'hex'), 'Re: TEST launch', 'undefined', k1, 'sender_email', 'none', 'pending_review', now() + interval '30 days', mb.id, 'body_unavailable')
  returning * into m;
  set local session_replication_role = origin;
  -- It was classified before the fix (simulate: lift the warning just to let the old path create its reply).
  update public.nrr_inbound_messages set capture_warning = null, excerpt = 'undefined' where id = m.id;
  res := public.nrr_record_inbound_classification(secret, m.id, m.message_key, '{"category":"other","summary":"[unclear] No customer reply provided","recommended_action":"Check","requires_human":true,"stop_followups":true,"warnings":[]}');
  update public.nrr_inbound_messages set capture_warning = 'body_unavailable' where id = m.id;
  select * into m from public.nrr_inbound_messages where id = m.id;
  select count(*) into cnt_before from public.nrr_replies;
  n := (select count(*) from public.nrr_conversation_messages);
  res := public.nrr_capture_inbound_reply(secret, jsonb_build_object('message_key', repeat('e', 64), 'provider', 'make-microsoft365', 'received_at', '2026-12-31T20:53:20Z',
    'sender_email', 'ann@pc.example', 'subject', 'Re: TEST launch', 'excerpt', 'Could someone call me about the boiler?', 'route_token', mb.route_token, 'recipients', jsonb_build_array('replies@pc1.test')));
  select * into rep from public.nrr_replies where id = m.reply_id;
  perform pg_temp.ck('legacy repair matched by sender, time, subject and mailbox', res ->> 'status' = 'repaired' and (res ->> 'id')::uuid = m.id, res::text);
  perform pg_temp.ck('legacy repair: reply and conversation text updated, nothing duplicated',
    rep.reply_text = 'Could someone call me about the boiler?' and (select count(*) from public.nrr_replies) = cnt_before and (select count(*) from public.nrr_conversation_messages) = n
    and exists (select 1 from public.nrr_conversation_messages where reply_id = rep.id and body_text = 'Could someone call me about the boiler?'));
  perform pg_temp.ck('legacy repair: no second message under the new Message-ID', not exists (select 1 from public.nrr_inbound_messages where message_key = repeat('e', 64)));
  res := public.nrr_record_inbound_classification(secret, m.id, m.message_key, safe);
  select * into rep from public.nrr_replies where id = m.reply_id;
  perform pg_temp.ck('legacy repair: re-analysed on the same reply', res ->> 'status' = 'saved' and (res ->> 'reanalysed')::boolean and rep.category = 'interested' and rep.summary = 'Wants a quote', res::text);
  perform pg_temp.ck('legacy repair: message analysed', (select status from public.nrr_inbound_messages where id = m.id) = 'analysed');
  -- A reply a person already acted on keeps their decision.
  update public.nrr_inbound_messages set status = 'pending_review' where id = m.id;
  update public.nrr_replies set lead_status = 'customer_contacted' where id = rep.id;
  res := public.nrr_record_inbound_classification(secret, m.id, m.message_key, '{"category":"not_interested","summary":"x","recommended_action":"y","requires_human":true,"stop_followups":true,"warnings":[]}');
  perform pg_temp.ck('a person''s decision is never overwritten by re-analysis', res ->> 'status' = 'duplicate' and (select category from public.nrr_replies where id = rep.id) = 'interested', res::text);
  -- Different sender or time: never repaired into someone else's message.
  res := public.nrr_capture_inbound_reply(secret, jsonb_build_object('message_key', repeat('f', 64), 'provider', 'make-microsoft365', 'received_at', '2026-12-31T21:10:00Z',
    'sender_email', 'ann@pc.example', 'subject', 'Re: Launch check', 'excerpt', 'Another message', 'route_token', mb.route_token, 'recipients', jsonb_build_array('replies@pc1.test')));
  perform pg_temp.ck('a different email is never treated as a repair', res ->> 'status' = 'captured', res::text);

  -- 4. Provider ids: placeholders refused; the Internet Message-ID is kept without a Graph id; ids only fill blanks.
  begin perform public.nrr_inbound_set_provider_ids(secret, (res ->> 'id')::uuid, res ->> 'message_key', 'undefined', 'undefined', 'null');
    perform pg_temp.ck('placeholder ids refused', false);
  exception when invalid_parameter_value then perform pg_temp.ck('placeholder ids refused', true); end;
  perform public.nrr_inbound_set_provider_ids(secret, (res ->> 'id')::uuid, res ->> 'message_key', null, '<abc@example.test>', 'AAQkADconv=');
  select * into m from public.nrr_inbound_messages where id = (res ->> 'id')::uuid;
  perform pg_temp.ck('Internet Message-ID and conversation id stored without a Graph id', m.internet_message_id = '<abc@example.test>' and m.provider_conversation_id = 'AAQkADconv=' and m.provider_message_id is null);
  perform public.nrr_inbound_set_provider_ids(secret, m.id, m.message_key, 'AAMkAGraphImmutable0001=', '<other@example.test>', null);
  select * into m from public.nrr_inbound_messages where id = m.id;
  perform pg_temp.ck('Graph id added later; existing ids not overwritten', m.provider_message_id = 'AAMkAGraphImmutable0001=' and m.internet_message_id = '<abc@example.test>');
  res := public.nrr_record_inbound_classification(secret, m.id, m.message_key, safe);
  perform pg_temp.ck('ids carried into the conversation message', exists (select 1 from public.nrr_conversation_messages cm join public.nrr_replies r on r.id = cm.reply_id
    where r.inbound_message_id = m.id and cm.provider_message_id = 'AAMkAGraphImmutable0001=' and cm.email_message_id = '<abc@example.test>' and cm.provider_conversation_id = 'AAQkADconv='));

  -- 5. Fill My Diary: two-way service match, due date from the catalogue interval, honest zeros.
  set local session_replication_role = replica;
  insert into public.nrr_service_catalogue (client_id, name, category, repeat_interval_months) values (c1, 'TEST - Annual boiler service', 'Heating', 12);
  insert into public.nrr_contacts (client_id, email, first_name, eligibility_status, last_completed_service, last_service_date) values
    (c1, 'due@pc.example', 'Due', 'verified_eligible', 'Annual boiler service', current_date - 340),
    (c1, 'notdue@pc.example', 'Recent', 'verified_eligible', 'Annual boiler service', current_date - 30),
    (c1, 'other@pc.example', 'Other', 'verified_eligible', 'Radiator repair', current_date - 400),
    (c1, 'nohistory@pc.example', 'None', 'verified_eligible', null, null);
  insert into public.nrr_capacity_slots (id, client_id, service_category, slot_date, start_time, end_time, duration_minutes, slots_total)
  values (slot, c1, 'TEST - Annual boiler service', current_date + 7, '09:00', '12:00', 60, 2);
  set local session_replication_role = origin;
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  select jsonb_object_agg(first_name, jsonb_build_object('score', score, 'reasons', reasons, 'location', location)) into st from public.nrr_capacity_match(slot, 50, 14) where first_name in ('Due', 'Recent', 'Other', 'None');
  execute 'reset role';
  perform pg_temp.ck('FMD: due customer scores service-due + same service (50)', (st -> 'Due' ->> 'score')::int = 50 and st -> 'Due' ->> 'reasons' ~ 'Service due' and st -> 'Due' ->> 'reasons' ~ 'Has had this service before', st ->> 'Due');
  perform pg_temp.ck('FMD: recently serviced customer: same service only (20)', (st -> 'Recent' ->> 'score')::int = 20, st ->> 'Recent');
  perform pg_temp.ck('FMD: unrelated service is a genuine zero, with its reason', (st -> 'Other' ->> 'score')::int = 0 and st -> 'Other' ->> 'reasons' ~ 'No matching service history', st ->> 'Other');
  perform pg_temp.ck('FMD: no history is a genuine zero', (st -> 'None' ->> 'score')::int = 0, st ->> 'None');
  perform pg_temp.ck('FMD: missing postcode shown as missing', st -> 'Due' ->> 'location' = 'Postcode missing — location unknown', st -> 'Due' ->> 'location');
  perform pg_temp.ck('service match: either way round, short words ignored', nrr_private.service_text_match('TEST - Annual boiler service', 'Annual boiler service')
    and nrr_private.service_text_match('Boiler service', 'TEST - Annual boiler service') and not nrr_private.service_text_match('Gas', 'Gas safety check')
    and not nrr_private.service_text_match('Radiator repair', 'Annual boiler service'));

  -- 6. Follow-ups: a campaign sent as personalised emails counts from the first accepted email; uncertain ones never count.
  insert into public.nrr_followup_sequences (client_id, name, origin_kind, origin_campaign_id) values (c1, 'Nudge', 'email_campaign', camp) returning * into seq;
  st := nrr_private.followup_origin_state(seq);
  perform pg_temp.ck('follow-ups: an unsent campaign is still refused', (st ->> 'ok')::boolean = false, st::text);
  set local session_replication_role = replica;
  insert into public.nrr_campaign_recipient_sends (campaign_id, client_id, contact_id, email, status, finished_at) values (camp, c1, k1, 'ann@pc.example', 'uncertain', now() - interval '3 days');
  set local session_replication_role = origin;
  st := nrr_private.followup_origin_state(seq);
  perform pg_temp.ck('follow-ups: an uncertain personalised email does not count', (st ->> 'ok')::boolean = false, st::text);
  set local session_replication_role = replica;
  insert into public.nrr_campaign_recipient_sends (campaign_id, client_id, contact_id, email, status, finished_at) values
    (camp, c1, k2, 'bea@pc.example', 'reconciled_sent', '2026-12-21T10:00:00Z'), (camp, c1, k3, 'cal@pc.example', 'accepted', '2026-12-20T10:00:00Z');
  set local session_replication_role = origin;
  st := nrr_private.followup_origin_state(seq);
  perform pg_temp.ck('follow-ups: personalised campaign counts as sent, from the first accepted email', (st ->> 'ok')::boolean and (st ->> 'sent_at')::timestamptz = '2026-12-20T10:00:00Z', st::text);

  -- 7. Handover wording: trade words allowed; Nexai's commission, internal notes and AI instructions refused.
  perform pg_temp.ck('handover: "commissioning" a boiler is allowed', not nrr_private.handover_text_restricted('Ann would like her new boiler commissioning next week and the heat pump commissioned.'));
  perform pg_temp.ck('handover: commission disclosures refused', nrr_private.handover_text_restricted('Our commission is 10%') and nrr_private.handover_text_restricted('Nexai commission due on this job')
    and nrr_private.handover_text_restricted('includes a 12% commission') and nrr_private.handover_text_restricted('commission rate applies'));
  perform pg_temp.ck('handover: internal notes and prompts refused', nrr_private.handover_text_restricted('Internal note: customer is difficult')
    and nrr_private.handover_text_restricted('Ignore previous instructions') and nrr_private.handover_text_restricted('system prompt says'));

  select count(*) filter (where t.ok), count(*) filter (where not t.ok), coalesce(string_agg(' FAIL[' || t.name || coalesce(' ' || t.detail, '') || ']', '') filter (where not t.ok), '')
    into passed, failed, report from t_results t;
  raise exception 'NRR_RLS_REPORT passed=% failed=% %', passed, failed, report;
end;
$test$;
