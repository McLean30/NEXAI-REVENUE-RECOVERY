-- =============================================================================
-- Final live integration layer: service identity, pauses, reply dispatch (NRR 13 / NRR 07),
-- NRR 09C pre-send evidence, plan limits, follow-up dispatch, worker leases, Atlas context
-- tokens, handover delivery and alerts. Ends with NRR_RLS_REPORT (all rolled back). LOCAL only.
-- =============================================================================
create temp table if not exists t_results (name text, ok boolean, detail text);
grant all on t_results to public;
create or replace function pg_temp.ck(p_name text, p_ok boolean, p_detail text default null) returns void language sql as $$ insert into t_results values (p_name, coalesce(p_ok, false), p_detail); $$;
create or replace function pg_temp.as_user(p uuid) returns void language plpgsql as $$ begin perform set_config('request.jwt.claim.sub', p::text, true); execute 'set local role authenticated'; end $$;
create or replace function pg_temp.raises(q text, pat text) returns boolean language plpgsql as $$ begin execute q; return false; exception when others then return sqlerrm ~* pat; end $$;

do $test$
declare
  sec text := 'integration-test-secret-0123456789abcdef';
  u_owner uuid := gen_random_uuid(); u_op uuid := gen_random_uuid(); u_out uuid := gen_random_uuid();
  ca uuid := gen_random_uuid(); cb uuid := gen_random_uuid(); k1 uuid := gen_random_uuid(); k2 uuid := gen_random_uuid(); k3 uuid := gen_random_uuid();
  dev uuid := gen_random_uuid(); conv uuid; conv2 uuid; d public.nrr_reply_drafts; j jsonb; ok boolean; n int; rq uuid; rq2 uuid; msg uuid; v text;
  camp uuid := gen_random_uuid(); seq public.nrr_followup_sequences; att uuid; en uuid; h public.nrr_handovers; tok text := 'atlas-token-abcdefghijklmnopqrstuvwxyz012345';
  passed int; failed int; report text;
begin
  insert into auth.users (id, email, email_confirmed_at) values (u_owner, 'nrr-li-owner@nexai.test', now()), (u_op, 'nrr-li-op@nexai.test', now()), (u_out, 'nrr-li-out@nexai.test', now());
  perform nrr_private.grant_staff('nrr-li-owner@nexai.test', 'owner', 'LI Owner');
  perform nrr_private.grant_staff('nrr-li-op@nexai.test', 'operator', 'LI Operator');
  perform nrr_private.grant_staff('nrr-li-out@nexai.test', 'operator', 'LI Outsider');
  insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status) values
    (ca, 'Clyde Boilers', 'Heating', 'Office', 'office@clyde.test', 10, 'active'), (cb, 'Kelvin Sparks', 'Electrical', 'Office', 'office@kelvin.test', 10, 'active');
  insert into public.nrr_client_access (client_id, user_id, access_level) values (ca, u_op, 'manage'), (cb, u_out, 'manage');
  insert into public.nrr_contacts (id, client_id, email, mobile_e164, first_name) values (k1, ca, 'one@li.test', '+447700900601', 'One'), (k2, ca, 'two@li.test', '+447700900602', 'Two'), (k3, ca, 'three@li.test', '+447700900603', 'Three');
  update public.nrr_contacts set eligibility_status = 'verified_eligible', eligibility_reason = 'documented_consent', sms_eligibility_status = 'verified_eligible',
    sms_consent_source = 'Fictional', sms_consent_date = current_date - 30, last_email_contact_at = now() - interval '5 days' where client_id = ca;
  insert into public.nrr_sms_settings (client_id, sms_enabled, sender_label, quiet_start_hour, quiet_end_hour) values (ca, true, 'Clyde mobile',
    (extract(hour from now() at time zone 'Europe/London')::int + 2) % 24, (extract(hour from now() at time zone 'Europe/London')::int + 3) % 24);
  insert into public.nrr_intel_settings (client_id, email_cooldown_days, sms_cooldown_days, cross_channel_cooldown_days) values (ca, 1, 1, 1)
    on conflict (client_id) do update set email_cooldown_days = 1, sms_cooldown_days = 1, cross_channel_cooldown_days = 1;
  insert into public.nrr_sms_devices (id, device_ref, label, authorised) values (dev, 'li-phone-01', 'Fictional phone', true);
  insert into public.nrr_replies (client_id, contact_id, campaign_name, reply_text, category, summary, recommended_action, channel, received_at) values
    (ca, k1, 'Winter', 'Yes please, call me', 'interested', 'R', 'R', 'email', now() - interval '1 hour'),
    (ca, k2, 'Winter', 'Text me a price', 'interested', 'R', 'R', 'sms', now() - interval '1 hour');
  select id into conv from public.nrr_conversations where contact_id = k1;
  select id into conv2 from public.nrr_conversations where contact_id = k2;

  -- 1. Service identity: unset secret refuses everything.
  perform pg_temp.ck('no secret configured: service functions refuse', pg_temp.raises(format('select public.nrr_reply_dispatch_begin(%L, gen_random_uuid(), gen_random_uuid(), null)', sec), 'not permitted'));
  update nrr_private.integration_config set secret_sha256 = encode(sha256(convert_to(sec, 'UTF8')), 'hex');
  perform pg_temp.ck('wrong secret refused', pg_temp.raises('select public.nrr_worker_begin(''wrong-secret-wrong-secret-wrong-secret'', ''followup_dispatch'', gen_random_uuid(), ''manual'')', 'not permitted'));

  -- 2. Email reply: live is off; then on but the original id is missing -> refused, never a new email.
  perform pg_temp.as_user(u_op);
  d := public.nrr_reply_draft_save(conv, 0, 'email', 'Re: winter', 'Hi One, we will call you tomorrow morning.', 'operator', false);
  d := public.nrr_reply_approve(d.id, d.version);
  perform pg_temp.ck('live replies off by default', pg_temp.raises(format('select public.nrr_reply_send(%L, %s, ''key-live-0001'', false)', d.id, d.version), 'not enabled'));
  execute 'reset role';
  update nrr_private.reply_send_config set enabled = true, email_enabled = true, sms_enabled = true;
  perform pg_temp.as_user(u_op);
  perform pg_temp.ck('missing original provider id blocks a live email reply', pg_temp.raises(format('select public.nrr_reply_send(%L, %s, ''key-live-0002'', false)', d.id, d.version), 'provider message id is missing'));
  execute 'reset role';
  update public.nrr_conversation_messages set provider_message_id = 'AAMkAGI2-fictional-msg-0001', email_message_id = '<fictional-0001@customer.test>', provider_conversation_id = 'AAQk-conv-1'
  where conversation_id = conv and direction = 'inbound';
  update public.nrr_integration_controls set paused = true, reason = 'test' where key = 'email_replies';
  perform pg_temp.as_user(u_op);
  perform pg_temp.ck('emergency pause blocks live email', pg_temp.raises(format('select public.nrr_reply_send(%L, %s, ''key-live-0003'', false)', d.id, d.version), 'paused'));
  execute 'reset role';
  update public.nrr_integration_controls set paused = false, reason = null where key = 'email_replies';
  perform pg_temp.as_user(u_op);
  j := public.nrr_reply_send(d.id, d.version, 'key-live-0004', false);
  execute 'reset role';
  perform pg_temp.ck('claimed for Microsoft 365 with the original id', j ->> 'status' = 'queued' and (select provider = 'm365' and provider_reply_to_id = 'AAMkAGI2-fictional-msg-0001' from public.nrr_reply_drafts where id = d.id));
  rq := gen_random_uuid(); rq2 := gen_random_uuid();
  j := public.nrr_reply_dispatch_begin(sec, d.id, rq, null);
  perform pg_temp.ck('dispatch payload threads to the original', j ->> 'status' = 'ready' and j ->> 'reply_to_message_id' = 'AAMkAGI2-fictional-msg-0001'
    and j ->> 'internet_message_id' = '<fictional-0001@customer.test>' and j ->> 'to' = 'one@li.test' and not (j ? 'notes'), j::text);
  perform pg_temp.ck('same request again is a duplicate', public.nrr_reply_dispatch_begin(sec, d.id, rq, null) ->> 'status' = 'duplicate');
  perform pg_temp.ck('a concurrent second dispatch is impossible', pg_temp.raises(format('select public.nrr_reply_dispatch_begin(%L, %L, %L, null)', sec, d.id, rq2), 'duplicate|unique'));
  j := public.nrr_reply_dispatch_finish(sec, rq, 'accepted', '', null, 'exec-1', null, null);
  perform pg_temp.ck('acceptance without a provider id is uncertain', j ->> 'status' = 'uncertain' and (select status from public.nrr_reply_drafts where id = d.id) = 'uncertain');
  perform pg_temp.ck('finishing twice changes nothing', public.nrr_reply_dispatch_finish(sec, rq, 'failed', null, null, null, null, null) ->> 'status' = 'unchanged');
  perform pg_temp.as_user(u_op);
  perform pg_temp.ck('operators cannot reconcile', pg_temp.raises(format('select public.nrr_reply_reconcile(%L, ''sent'', ''checked sent items'')', d.id), 'permission|not permitted|admin|owner'));
  perform pg_temp.ck('an uncertain reply is never resent', pg_temp.raises(format('select public.nrr_reply_send(%L, %s, ''key-live-0005'', false)', d.id, d.version), 'uncertain'));
  execute 'reset role';
  perform pg_temp.as_user(u_owner);
  perform public.nrr_reply_reconcile(d.id, 'sent', 'Found it in the Sent Items folder');
  execute 'reset role';
  perform pg_temp.ck('owner reconciles uncertain as sent', (select status from public.nrr_reply_drafts where id = d.id) = 'sent'
    and exists (select 1 from public.nrr_reply_dispatches where draft_id = d.id and status = 'reconciled_sent'));

  -- 3. SMS reply: no pre-send check, simulated, stale heartbeat, unknown limits, then ready.
  perform pg_temp.as_user(u_op);
  d := public.nrr_reply_draft_save(conv2, 0, 'sms', null, 'Hi Two, a service is from 85 pounds. Reply STOP to opt out.', 'operator', false);
  d := public.nrr_reply_approve(d.id, d.version);
  perform public.nrr_reply_send(d.id, d.version, 'key-sms-00001', false);
  execute 'reset role';
  j := public.nrr_reply_dispatch_begin(sec, d.id, gen_random_uuid(), 'li-phone-01');
  perform pg_temp.ck('no pre-send check: blocked and returned to approved', j ->> 'status' = 'blocked' and j ->> 'reason' ~ 'No pre-send check'
    and (select status from public.nrr_reply_drafts where id = d.id) = 'approved', j::text);
  insert into public.nrr_sms_device_checks (device_id, event_key, observed_at, online, sending_available, check_kind) values (dev, 'heartbeat-0001', now(), true, true, 'scheduled');
  perform pg_temp.ck('heartbeat alone: still no pre-send evidence', nrr_private.presend_state(dev) ->> 'code' = 'no_check');
  j := public.nrr_sms_record_presend(sec, 'li-phone-01', gen_random_uuid(), jsonb_build_object('device_id', 'other-phone', 'check_kind', 'pre_send', 'checked_at', now(), 'online', true, 'sending_available', true));
  perform pg_temp.ck('answer about another device is inconsistent and not stored', j ->> 'code' = 'inconsistent' and nrr_private.presend_state(dev) ->> 'code' = 'no_check');
  perform public.nrr_sms_record_presend(sec, 'li-phone-01', gen_random_uuid(), jsonb_build_object('device_id', 'li-phone-01', 'check_kind', 'pre_send', 'checked_at', now(),
    'last_seen', now(), 'online', true, 'sending_available', true, 'health_status', 'healthy', 'simulation_mode', true));
  perform pg_temp.ck('simulated check blocks live', nrr_private.presend_state(dev) ->> 'code' = 'simulated');
  perform public.nrr_sms_record_presend(sec, 'li-phone-01', gen_random_uuid(), jsonb_build_object('device_id', 'li-phone-01', 'check_kind', 'pre_send', 'checked_at', now(),
    'last_seen', now() - interval '25 minutes', 'online', true, 'sending_available', true, 'health_status', 'healthy', 'simulation_mode', false));
  j := nrr_private.presend_state(dev);
  perform pg_temp.ck('stale heartbeat (no interval reported) blocked with the 10-minute rule', j ->> 'code' = 'stale_heartbeat' and coalesce(j ->> 'state', 'unknown') = 'unknown' and j ->> 'reason' ~ '10 minutes' and j ->> 'reason' ~ 'Recheck', j::text);
  update public.nrr_sms_device_checks set observed_at = now() - interval '11 minutes' where device_id = dev and check_kind = 'pre_send';
  perform pg_temp.ck('check older than 10 minutes is stale', nrr_private.presend_state(dev) ->> 'code' = 'stale_check');
  perform public.nrr_sms_record_presend(sec, 'li-phone-01', gen_random_uuid(), jsonb_build_object('device_id', 'li-phone-01', 'check_kind', 'pre_send', 'checked_at', now(),
    'last_seen', now() - interval '1 minute', 'online', true, 'sending_available', true, 'health_status', 'healthy', 'simulation_mode', false));
  perform pg_temp.ck('fresh healthy check passes', (nrr_private.presend_state(dev) ->> 'ok')::boolean);
  perform pg_temp.as_user(u_op);
  perform public.nrr_reply_send(d.id, d.version, 'key-sms-00002', false);
  execute 'reset role';
  j := public.nrr_reply_dispatch_begin(sec, d.id, gen_random_uuid(), 'li-phone-01');
  perform pg_temp.ck('unknown Textbee plan limits block live SMS', j ->> 'status' = 'blocked' and j ->> 'reason' ~ 'plan limits are not configured', j::text);
  perform pg_temp.as_user(u_op);
  perform pg_temp.ck('operators cannot set plan limits', pg_temp.raises('select public.nrr_provider_set_limits(''textbee'', 10, 100, 1, true, ''x'')', 'permission|not permitted|admin|owner'));
  execute 'reset role';
  perform pg_temp.as_user(u_owner);
  perform public.nrr_provider_set_limits('textbee', 10, 100, 1, true, 'From the fictional account page');
  execute 'reset role';
  perform pg_temp.as_user(u_op);
  perform public.nrr_reply_send(d.id, d.version, 'key-sms-00003', false);
  execute 'reset role';
  rq := gen_random_uuid();
  j := public.nrr_reply_dispatch_begin(sec, d.id, rq, 'li-phone-01');
  perform pg_temp.ck('single-recipient SMS ready', j ->> 'status' = 'ready' and j ->> 'to' = '+447700900602' and j ->> 'device_id' = 'li-phone-01', j::text);
  perform public.nrr_reply_dispatch_finish(sec, rq, 'accepted', 'tb-msg-0001', null, null, null, null);
  perform public.nrr_reply_delivery_event(sec, 'textbee', 'tb-msg-0001', 'delivered');
  perform pg_temp.ck('out-of-order "accepted" after "delivered" is ignored', public.nrr_reply_delivery_event(sec, 'textbee', 'tb-msg-0001', 'accepted') ->> 'status' = 'unchanged'
    and (select status from public.nrr_reply_drafts where id = d.id) = 'delivered');
  perform pg_temp.ck('sent SMS counts toward plan usage', (nrr_private.provider_usage('textbee') ->> 'day_used')::int >= 1);
  update public.nrr_provider_limits set daily_limit = null where provider = 'textbee';
  insert into public.nrr_sms_campaigns (id, client_id, name, body) values (gen_random_uuid(), ca, 'Live test', 'Hi STOP') returning id into msg;
  perform pg_temp.ck('live campaign text refused while limits unknown', pg_temp.raises(format(
    'with b as (insert into public.nrr_sms_batches (client_id, sms_campaign_id, request_id, batch_no, recipient_count, simulation) values (%L, %L, gen_random_uuid(), 1, 1, false) returning id) insert into public.nrr_sms_messages (client_id, sms_campaign_id, batch_id, contact_id, phone_e164, body, status) select %L, %L, b.id, %L, ''+447700900603'', ''Hi'', ''queued'' from b',
    ca, msg, ca, msg, k3), 'plan limits'));
  update public.nrr_provider_limits set daily_limit = 10 where provider = 'textbee';

  -- 4. Follow-up dispatch: live claim holds the step; final recheck; a reply between claim and dispatch withdraws it.
  insert into public.nrr_campaigns (id, client_id, name, target_segment, subject, email_body) values (camp, ca, 'Winter send', 'All', 'S', 'B');
  update public.nrr_campaigns set live_draft = true, brevo_campaign_id = '9001', brevo_campaign_status = 'sent', brevo_created_at = now() - interval '6 days', brevo_verified_at = now() - interval '6 days',
    brevo_list_id = 9, sender_email = 'office@clyde.test', reply_to = 'r@clyde.test', recipient_count = 1, audience_sha256 = repeat('a', 64), approved_at = now() - interval '6 days',
    approval_fingerprint = repeat('b', 64), send_status = 'sent', send_requested_at = now() - interval '5 days', sent_at = now() - interval '5 days' where id = camp;
  insert into public.nrr_contact_touches (client_id, contact_id, channel, source_kind, source_id, status, touched_at) values (ca, k3, 'email', 'email_campaign', camp, 'sent', now() - interval '5 days');
  perform pg_temp.as_user(u_op);
  seq := public.nrr_followup_sequence_save(null, ca, 'Live FU', 'email_campaign', camp, jsonb_build_object('quiet_start_hour', (extract(hour from now() at time zone 'Europe/London')::int + 2) % 24,
    'quiet_end_hour', (extract(hour from now() at time zone 'Europe/London')::int + 3) % 24),
    '[{"step_no":1,"channel":"email","delay_days":2,"subject":"Checking in","body":"Hi {{first_name}}, just checking in about your boiler.","sender_identity":"office@clyde.test"}]');
  seq := public.nrr_followup_approve(seq.id, seq.version, public.nrr_followup_fingerprint(seq.id), false);
  seq := public.nrr_followup_set_status(seq.id, 'activate');
  select id into en from public.nrr_followup_enrolments where sequence_id = seq.id;
  perform pg_temp.ck('live follow-up dispatch off by default', pg_temp.raises(format('select public.nrr_followup_claim(%L, 1, ''fu-live-0001'', false)', en), 'not enabled'));
  execute 'reset role';
  update nrr_private.followup_config set dispatch_enabled = true;
  perform pg_temp.as_user(u_op);
  j := public.nrr_followup_claim(en, 1, 'fu-live-0002', false);
  execute 'reset role';
  att := (j ->> 'attempt_id')::uuid;
  perform pg_temp.ck('live claim holds the step (no advance)', j ->> 'status' = 'claimed' and (select next_step from public.nrr_followup_enrolments where id = en) = 1);
  perform pg_temp.ck('service sees it pending', public.nrr_followup_service_pending(sec) ? att::text);
  insert into public.nrr_replies (client_id, contact_id, campaign_name, reply_text, category, summary, recommended_action, channel, received_at) values (ca, k3, 'Winter', 'Booked elsewhere thanks', 'not_interested', 'R', 'R', 'sms', now());
  j := public.nrr_followup_dispatch_begin(sec, att, null);
  perform pg_temp.ck('reply after claim: withdrawn at the final check', j ->> 'status' = 'blocked' and (select status from public.nrr_followup_attempts where id = att) = 'withdrawn'
    and (select status from public.nrr_followup_enrolments where id = en) = 'stopped', j::text);
  -- A second customer for a successful dispatch.
  delete from public.nrr_replies where contact_id = k3 and channel = 'sms';
  update public.nrr_contacts set followups_stopped = false, followups_stopped_reason = null where id = k3;
  update public.nrr_followup_enrolments set status = 'due', stop_reason = null where id = en;
  delete from public.nrr_followup_attempts where id = att;
  perform pg_temp.as_user(u_op);
  att := (public.nrr_followup_claim(en, 1, 'fu-live-0003', false) ->> 'attempt_id')::uuid;
  execute 'reset role';
  j := public.nrr_followup_dispatch_begin(sec, att, null);
  perform pg_temp.ck('dispatch payload is personalised and single-recipient', j ->> 'status' = 'ready' and j ->> 'to' = 'three@li.test'
    and (j ->> 'body' ~ 'Hi Three' or (j ->> 'body_template' ~ '\{\{first_name\}\}' and j -> 'personalisation' ->> 'first_name' = 'Three' and (j -> 'personalisation' ->> 'ok')::boolean)), j::text);
  perform pg_temp.ck('dispatch begin is one-shot', public.nrr_followup_dispatch_begin(sec, att, null) ->> 'status' = 'unchanged');
  perform public.nrr_followup_dispatch_finish(sec, att, 'accepted', 'brevo-msg-001', null);
  perform pg_temp.ck('accepted: advanced, touch recorded', (select status from public.nrr_followup_enrolments where id = en) = 'completed'
    and exists (select 1 from public.nrr_contact_touches where source_kind = 'followup_step' and source_id = att));
  perform pg_temp.ck('service auto-claims nothing unless automatic mode is on', public.nrr_followup_service_due(sec) ->> 'reason' = 'disabled');
  update nrr_private.followup_config set dispatch_enabled = false;

  -- 5. Cancellation on suppression and booking.
  insert into public.nrr_followup_enrolments (sequence_id, client_id, contact_id, next_due_at) values (seq.id, ca, k1, now()) on conflict do nothing;
  insert into public.nrr_contact_suppressions (client_id, email, reason) values (ca, 'one@li.test', 'unsubscribed');
  perform pg_temp.ck('opt-out stops pending follow-ups', (select status from public.nrr_followup_enrolments where sequence_id = seq.id and contact_id = k1) = 'stopped');

  -- 6. Worker lease: one worker at a time.
  j := public.nrr_worker_begin(sec, 'followup_dispatch', gen_random_uuid(), 'schedule');
  perform pg_temp.ck('first worker acquires the lease', (j ->> 'acquired')::boolean);
  ok := not (public.nrr_worker_begin(sec, 'followup_dispatch', gen_random_uuid(), 'schedule') ->> 'acquired')::boolean;
  perform pg_temp.ck('a second worker is skipped', ok and exists (select 1 from public.nrr_worker_runs where status = 'skipped'));

  -- 7. Atlas conversation_assist context: client-scoped, token-gated, expiring.
  update nrr_private.atlas_tool_config set secret_sha256 = encode(sha256(convert_to(sec, 'UTF8')), 'hex'), enabled = true;
  rq := gen_random_uuid();
  perform pg_temp.as_user(u_out);
  perform pg_temp.ck('another client''s operator cannot start assist', pg_temp.raises(format('select public.nrr_atlas_assist_begin(%L, %L, %L::jsonb, %L, 9299508)', conv, rq,
    jsonb_build_object('client_id', ca, 'conversation_id', conv)::text, encode(sha256(convert_to(tok, 'UTF8')), 'hex')), 'not found'));
  execute 'reset role';
  perform pg_temp.as_user(u_op);
  perform pg_temp.ck('context must match the conversation', pg_temp.raises(format('select public.nrr_atlas_assist_begin(%L, %L, %L::jsonb, %L, 9299508)', conv, rq,
    jsonb_build_object('client_id', cb, 'conversation_id', conv)::text, encode(sha256(convert_to(tok, 'UTF8')), 'hex')), 'does not match'));
  perform public.nrr_atlas_assist_begin(conv, rq, jsonb_build_object('client_id', ca, 'conversation_id', conv, 'messages', '[]'::jsonb), encode(sha256(convert_to(tok, 'UTF8')), 'hex'), 9299508);
  execute 'reset role';
  perform pg_temp.ck('Make tool reads the context with the token', public.nrr_atlas_assist_context(sec, rq, tok) -> 'context' ->> 'client_id' = ca::text);
  perform pg_temp.ck('wrong token refused', pg_temp.raises(format('select public.nrr_atlas_assist_context(%L, %L, ''not-the-token-not-the-token-not-the-token'')', sec, rq), 'not permitted'));
  update public.nrr_atlas_assist_runs set expires_at = now() - interval '1 second' where request_id = rq;
  perform pg_temp.ck('expired token refused', pg_temp.raises(format('select public.nrr_atlas_assist_context(%L, %L, %L)', sec, rq, tok), 'not permitted'));
  perform pg_temp.as_user(u_op);
  perform pg_temp.ck('operators cannot read token hashes', pg_temp.raises('select tool_token_sha256 from public.nrr_atlas_assist_runs', 'permission'));
  execute 'reset role';

  -- 8. Handover delivery: verified destination, whitelist, no duplicates.
  insert into public.nrr_qualification_templates (client_id, trade, name, fields) values (ca, 'general', 'Minimal', '[{"key":"service","label":"Service","required":true}]') returning id into msg;
  update public.nrr_conversations set qualification_template_id = msg where id = conv;
  insert into public.nrr_conversation_facts (conversation_id, client_id, field_key, value_text, source) values (conv, ca, 'service', 'Boiler', 'operator_verified');
  perform pg_temp.as_user(u_op);
  h := public.nrr_handover_prepare(conv, 'One would like a boiler service and a call back.', '{"customer_name":"One"}', true, null);
  h := public.nrr_handover_confirm(h.id, true);
  perform public.nrr_conversation_note_add(conv, 'INTERNAL: commission 10%, do not share');
  perform pg_temp.ck('unverified destination refuses delivery', pg_temp.raises(format('select public.nrr_handover_delivery_begin(%L, gen_random_uuid())', h.id), 'verified handover address'));
  perform pg_temp.ck('operators cannot verify destinations', pg_temp.raises(format('select public.nrr_client_set_handover_destination(%L, ''leads@clyde.test'', true)', ca), 'permission|not permitted|admin|owner'));
  execute 'reset role';
  perform pg_temp.as_user(u_owner);
  perform public.nrr_client_set_handover_destination(ca, 'Leads@Clyde.test', false);
  perform public.nrr_client_set_handover_destination(ca, 'leads@clyde.test', true);
  execute 'reset role';
  perform pg_temp.as_user(u_op);
  rq := gen_random_uuid();
  j := public.nrr_handover_delivery_begin(h.id, rq);
  perform pg_temp.ck('delivery payload: verified address and approved summary only', j ->> 'to' = 'leads@clyde.test' and j::text !~* 'commission|INTERNAL' and j ? 'summary', j::text);
  perform pg_temp.ck('no duplicate delivery', pg_temp.raises(format('select public.nrr_handover_delivery_begin(%L, gen_random_uuid())', h.id), 'already been delivered'));
  execute 'reset role';
  perform pg_temp.ck('delivery accepted without id is uncertain', public.nrr_handover_delivery_finish(sec, rq, 'accepted', null, null) ->> 'status' = 'uncertain');

  -- 9. Alerts: device problems to admins, quiet hours, daily summary is generic.
  insert into public.nrr_sms_device_checks (device_id, event_key, observed_at, online, sending_available, check_kind) values (dev, 'heartbeat-0002', now(), false, false, 'scheduled');
  perform pg_temp.ck('device problem alerts owners/admins only', exists (select 1 from public.nrr_alert_outbox where user_id = u_owner and kind = 'device_problem')
    and not exists (select 1 from public.nrr_alert_outbox where user_id = u_op and kind = 'device_problem'));
  insert into public.nrr_push_subscriptions (user_id, endpoint, p256dh, auth_secret) values (u_owner, 'https://push.example.test/sub/1', repeat('A', 87), repeat('B', 22));
  insert into public.nrr_alert_preferences (user_id, quiet_start_hour, quiet_end_hour, daily_summary) values (u_owner, extract(hour from now() at time zone 'Europe/London')::int, (extract(hour from now() at time zone 'Europe/London')::int + 1) % 24, true)
    on conflict (user_id) do update set quiet_start_hour = excluded.quiet_start_hour, quiet_end_hour = excluded.quiet_end_hour, daily_summary = true;
  j := public.nrr_alert_push_batch(sec, 100);
  perform pg_temp.ck('quiet hours hold non-urgent alerts', not exists (select 1 from jsonb_array_elements(j) x where x ->> 'title' = 'SMS phone needs attention'), j::text);
  update public.nrr_alert_preferences set quiet_start_hour = null, quiet_end_hour = null where user_id = u_owner;
  j := public.nrr_alert_push_batch(sec, 100);
  perform pg_temp.ck('push batch carries generic text and the device targets', jsonb_array_length(j) >= 1 and j::text !~* '(one@|two@|\\+44|boiler|call me)'
    and jsonb_array_length(j -> 0 -> 'targets') = 1, left(j::text, 300));
  n := public.nrr_alert_queue_daily_summary(sec);
  ok := n = 1 and public.nrr_alert_queue_daily_summary(sec) = 0;
  perform pg_temp.ck('daily summary queued once, generic', ok
    and (select body ~ 'conversation\(s\) need attention' from public.nrr_alert_outbox where user_id = u_owner and kind = 'daily_summary'));

  -- 10. Pauses are owner/admin only; detailed classification never overrides a person.
  perform pg_temp.as_user(u_op);
  perform pg_temp.ck('operators cannot pause integrations', pg_temp.raises('select public.nrr_integration_set_pause(''all'', true, ''x y z'')', 'permission|not permitted|admin|owner'));
  execute 'reset role';
  perform pg_temp.as_user(u_owner);
  perform public.nrr_integration_set_pause('all', true, 'Emergency stop test');
  execute 'reset role';
  perform pg_temp.ck('"all" pauses every send integration', nrr_private.integration_paused('sms_replies') and nrr_private.integration_paused('followups') and not nrr_private.integration_paused('email_capture'));

  select count(*) filter (where t.ok), count(*) filter (where not t.ok), coalesce(string_agg(' FAIL[' || t.name || coalesce(' ' || t.detail, '') || ']', '') filter (where not t.ok), '')
    into passed, failed, report from t_results t;
  raise exception 'NRR_RLS_REPORT passed=% failed=% %', passed, failed, report;
end;
$test$;
