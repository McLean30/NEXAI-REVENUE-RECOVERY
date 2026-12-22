-- =============================================================================
-- Pre-pilot corrections: NRR 13 read-only late confirmation (bounded, never over
-- a human decision, outgoing identifiers only), individually personalised
-- campaign emails (approved snapshot, re-check at claim, switches, pauses,
-- shared email across clients), SMS plan limits across batches, Atlas tool token
-- reuse within one run and expiry. Ends with NRR_RLS_REPORT (rolled back). LOCAL only.
-- =============================================================================
create temp table if not exists t_results (name text, ok boolean, detail text);
grant all on t_results to public;
create or replace function pg_temp.ck(p_name text, p_ok boolean, p_detail text default null) returns void language sql as $$ insert into t_results values (p_name, coalesce(p_ok, false), p_detail); $$;
create or replace function pg_temp.as_user(p uuid) returns void language plpgsql as $$ begin perform set_config('request.jwt.claim.sub', p::text, true); execute 'set local role authenticated'; end $$;
create or replace function pg_temp.as_su() returns void language plpgsql as $$ begin execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true); end $$;
create or replace function pg_temp.raises(q text, pat text) returns boolean language plpgsql as $$ begin execute q; return false; exception when others then return sqlerrm ~* pat; end $$;

do $test$
declare
  sec text := 'pilot-corrections-secret-0123456789abcdef';
  tools text := 'atlas-tools-secret-0123456789abcdefghij';
  u_owner uuid := gen_random_uuid(); u_op uuid := gen_random_uuid();
  ca uuid := gen_random_uuid(); cb uuid := gen_random_uuid();
  k1 uuid := gen_random_uuid(); k2 uuid := gen_random_uuid(); k3 uuid := gen_random_uuid(); k4 uuid := gen_random_uuid(); kb uuid := gen_random_uuid();
  conv1 uuid; conv2 uuid; d1 public.nrr_reply_drafts; d2 public.nrr_reply_drafts; rq1 uuid := gen_random_uuid(); rq2 uuid := gen_random_uuid();
  x1 uuid; x2 uuid; j jsonb; i int; seg uuid := gen_random_uuid(); segb uuid := gen_random_uuid(); camp uuid := gen_random_uuid(); campb uuid := gen_random_uuid();
  fp text := repeat('e', 64); s1 uuid; msg uuid; arun uuid := gen_random_uuid(); tok text := 'atlas-tool-token-abcdefghijklmnopqrstuvwxyz';
  passed int; failed int; report text;
begin
  insert into auth.users (id, email, email_confirmed_at) values (u_owner, 'nrr-pc-owner@nexai.test', now()), (u_op, 'nrr-pc-op@nexai.test', now());
  perform nrr_private.grant_staff('nrr-pc-owner@nexai.test', 'owner', 'PC Owner');
  perform nrr_private.grant_staff('nrr-pc-op@nexai.test', 'operator', 'PC Operator');
  insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status) values
    (ca, 'Clyde Boilers', 'Heating', 'Office', 'office@clyde.test', 10, 'active'), (cb, 'Kelvin Sparks', 'Electrical', 'Office', 'office@kelvin.test', 10, 'active');
  insert into public.nrr_client_access (client_id, user_id, access_level) values (ca, u_op, 'manage');
  insert into public.nrr_contacts (id, client_id, email, first_name, last_completed_service, last_service_date) values
    (k1, ca, 'one@pc.test', 'One', 'boiler service', '2025-03-14'), (k2, ca, 'two@pc.test', 'Two', 'boiler service', '2025-04-02'),
    (k3, ca, 'shared@pc.test', 'Sam', 'radiator flush', '2025-05-10'), (k4, ca, 'four@pc.test', 'Four', 'gas safety check', '2025-06-11'),
    (kb, cb, 'shared@pc.test', 'Samantha', 'consumer unit upgrade', '2024-11-03');
  update public.nrr_contacts set eligibility_status = 'verified_eligible', eligibility_reason = 'documented_consent' where id in (k1, k2, k3, k4, kb);
  insert into public.nrr_intel_settings (client_id, email_cooldown_days, sms_cooldown_days, cross_channel_cooldown_days) values (ca, 1, 1, 1), (cb, 1, 1, 1)
    on conflict (client_id) do update set email_cooldown_days = 1, sms_cooldown_days = 1, cross_channel_cooldown_days = 1;
  insert into public.nrr_replies (client_id, contact_id, campaign_name, reply_text, category, summary, recommended_action, channel, received_at) values
    (ca, k1, 'Winter', 'Yes please', 'interested', 'R', 'R', 'email', now() - interval '1 hour'),
    (ca, k2, 'Winter', 'Tell me more', 'interested', 'R', 'R', 'email', now() - interval '1 hour');
  select id into conv1 from public.nrr_conversations where contact_id = k1;
  select id into conv2 from public.nrr_conversations where contact_id = k2;
  update public.nrr_conversation_messages set provider_message_id = 'AAkALg-original-in-0001', email_message_id = '<orig-0001@customer.test>' where conversation_id = conv1 and direction = 'inbound';
  update public.nrr_conversation_messages set provider_message_id = 'AAkALg-original-in-0002', email_message_id = '<orig-0002@customer.test>' where conversation_id = conv2 and direction = 'inbound';
  update nrr_private.integration_config set secret_sha256 = encode(sha256(convert_to(sec, 'UTF8')), 'hex');
  update nrr_private.reply_send_config set enabled = true, email_enabled = true;

  -- ------------------------------------------------------------ 1. NRR 13 late confirmation
  perform pg_temp.as_user(u_op);
  d1 := public.nrr_reply_draft_save(conv1, 0, 'email', 'Re: winter', 'Hi One, we will call you tomorrow.', 'operator', false);
  d1 := public.nrr_reply_approve(d1.id, d1.version);
  perform public.nrr_reply_send(d1.id, d1.version, 'pc-key-0001', false);
  d2 := public.nrr_reply_draft_save(conv2, 0, 'email', 'Re: winter', 'Hi Two, here are the details.', 'operator', false);
  d2 := public.nrr_reply_approve(d2.id, d2.version);
  perform public.nrr_reply_send(d2.id, d2.version, 'pc-key-0002', false);
  perform pg_temp.as_su();
  perform public.nrr_reply_dispatch_begin(sec, d1.id, rq1, null);
  perform public.nrr_reply_dispatch_begin(sec, d2.id, rq2, null);
  perform public.nrr_reply_dispatch_finish(sec, rq1, 'uncertain', null, null, 'exec-late-0001', 'still_running', 'Still running');
  perform public.nrr_reply_dispatch_finish(sec, rq2, 'uncertain', null, null, 'exec-late-0002', 'pending_verification', 'Pending');
  select id into x1 from public.nrr_reply_dispatches where request_id = rq1;
  select id into x2 from public.nrr_reply_dispatches where request_id = rq2;
  perform pg_temp.ck('uncertain m365 reply with an execution id is scheduled for a recheck', (select next_recheck_at between now() + interval '4 minutes' and now() + interval '6 minutes' from public.nrr_reply_dispatches where id = x1));
  perform pg_temp.ck('nothing is due before its time', jsonb_array_length(public.nrr_reply_recheck_due(sec, 20)) = 0);
  update public.nrr_reply_dispatches set next_recheck_at = now() - interval '1 second' where id in (x1, x2);
  perform pg_temp.ck('due list has both, with the ORIGINAL execution ids', jsonb_array_length(public.nrr_reply_recheck_due(sec, 20)) = 2
    and public.nrr_reply_recheck_due(sec, 20) @> jsonb_build_array(jsonb_build_object('execution_id', 'exec-late-0001', 'request_id', rq1)));
  update public.nrr_integration_controls set paused = true, reason = 'drill' where key = 'email_replies';
  perform pg_temp.ck('emergency pause: no rechecks', jsonb_array_length(public.nrr_reply_recheck_due(sec, 20)) = 0);
  update public.nrr_integration_controls set paused = false, reason = null where key = 'email_replies';
  perform pg_temp.ck('recheck functions need the secret', pg_temp.raises('select public.nrr_reply_recheck_due(''wrong-wrong-wrong-wrong-wrong-wrong-11'', 5)', 'not permitted'));
  perform pg_temp.ck('recheck functions closed to API roles until activation', not has_function_privilege('anon', 'public.nrr_reply_recheck_result(text, uuid, uuid, text, text, text, text)', 'execute')
    and not has_function_privilege('authenticated', 'public.nrr_reply_recheck_due(text, int, uuid)', 'execute'));
  perform pg_temp.ck('a different request id is refused', pg_temp.raises(format('select public.nrr_reply_recheck_result(%L, %L, %L, ''confirmed'', ''AAkALg-sent-x'', ''<x@n.test>'', null)', sec, x1, rq2), 'Unknown dispatch'));
  j := public.nrr_reply_recheck_result(sec, x1, rq1, 'confirmed', 'AAkALg-original-in-0001', '<orig-0001@customer.test>', 'execution says sent');
  perform pg_temp.ck('the incoming message''s ids are rejected (not the outgoing email)', j ->> 'status' = 'identifiers_rejected'
    and (select status from public.nrr_reply_dispatches where id = x1) = 'uncertain', j::text);
  j := public.nrr_reply_recheck_result(sec, x1, rq1, 'confirmed', 'AAkALg-sent-out-0001', null, null);
  perform pg_temp.ck('both outgoing identifiers are required', j ->> 'status' = 'identifiers_rejected');
  j := public.nrr_reply_recheck_result(sec, x1, rq1, 'not_sent_reported', null, null, 'execution reported original_not_found');
  perform pg_temp.ck('"not sent" is never decided automatically', j ->> 'status' = 'not_sent_reported' and (select status from public.nrr_reply_dispatches where id = x1) = 'uncertain'
    and exists (select 1 from public.nrr_audit_events where action = 'reply_recheck_not_sent_reported' and entity_id = d1.id::text));
  j := public.nrr_reply_recheck_result(sec, x1, rq1, 'confirmed', 'AAkALg-sent-out-0001', '<sent-0001@nexai.test>', 'execution finished: sent');
  perform pg_temp.ck('late confirmation: accepted with the outgoing ids, resolution recorded', j ->> 'status' = 'confirmed'
    and (select status = 'accepted' and resolution = 'late_confirmation' and provider_message_id = 'AAkALg-sent-out-0001' and next_recheck_at is null from public.nrr_reply_dispatches where id = x1)
    and (select status from public.nrr_reply_drafts where id = d1.id) = 'accepted'
    and exists (select 1 from public.nrr_contact_touches where source_kind = 'direct_reply' and source_id = d1.id)
    and exists (select 1 from public.nrr_audit_events where action = 'reply_late_confirmed' and entity_id = d1.id::text), j::text);
  perform pg_temp.ck('duplicate reconciliation changes nothing', public.nrr_reply_recheck_result(sec, x1, rq1, 'confirmed', 'AAkALg-sent-out-0009', '<s9@nexai.test>', null) ->> 'status' = 'unchanged');
  perform pg_temp.ck('identifiers already used by another reply are rejected', public.nrr_reply_recheck_result(sec, x2, rq2, 'confirmed', 'AAkALg-sent-out-0001', '<sent-0001@nexai.test>', null) ->> 'status' = 'identifiers_rejected');
  perform pg_temp.ck('a confirmed reply is no longer due', not (public.nrr_reply_recheck_due(sec, 20, x1) @> jsonb_build_array(jsonb_build_object('request_id', rq1))));
  -- One check was already used (identifiers rejected above): five more reach the bound of six.
  for i in 1..5 loop perform public.nrr_reply_recheck_result(sec, x2, rq2, 'still_unknown', null, null, 'execution pending_verification'); end loop;
  perform pg_temp.ck('bounded: after the checks it stays uncertain and stops', (select status = 'uncertain' and recheck_attempts = 6 and next_recheck_at is null from public.nrr_reply_dispatches where id = x2)
    and jsonb_array_length(public.nrr_reply_recheck_due(sec, 20, x2)) = 0
    and exists (select 1 from public.nrr_audit_events where action = 'reply_recheck_exhausted' and entity_id = d2.id::text));
  perform pg_temp.ck('every check is logged (append-only)', (select count(*) from public.nrr_reply_recheck_log where dispatch_id = x2) = 6
    and pg_temp.raises(format('delete from public.nrr_reply_recheck_log where dispatch_id = %L', x2), 'append|cannot|not allowed|immutable'));
  perform pg_temp.as_user(u_owner);
  perform public.nrr_reply_reconcile(d2.id, 'not_sent', 'Checked Sent Items: nothing there');
  perform pg_temp.as_su();
  j := public.nrr_reply_recheck_result(sec, x2, rq2, 'confirmed', 'AAkALg-sent-out-0002', '<sent-0002@nexai.test>', 'late execution result');
  perform pg_temp.ck('an owner''s decision is never overwritten', j ->> 'status' = 'unchanged' and (select status = 'reconciled_not_sent' and resolution = 'owner' from public.nrr_reply_dispatches where id = x2)
    and exists (select 1 from public.nrr_reply_recheck_log where dispatch_id = x2 and outcome = 'skipped_human_decision'));
  perform pg_temp.ck('the owner resolution can''t be changed automatically', pg_temp.raises(format('update public.nrr_reply_dispatches set resolution = ''late_confirmation'' where id = %L', x2), 'owner'));
  perform pg_temp.as_user(u_op);
  perform pg_temp.ck('staff see the recheck history for their client only', (select count(*) from public.nrr_reply_recheck_log where dispatch_id = x2) >= 6);
  perform pg_temp.as_su();

  -- ------------------------------------------------------------ 2. Individually personalised campaign emails
  insert into public.nrr_segments (id, client_id, name, kind, rule) values (seg, ca, 'PC all', 'membership', '{"source":"test"}'), (segb, cb, 'PC b', 'membership', '{"source":"test"}');
  insert into public.nrr_segment_members (segment_id, client_id, contact_id) values (seg, ca, k3), (seg, ca, k4), (segb, cb, kb);
  update public.nrr_contacts set last_email_contact_at = null where id in (k3, k4, kb);
  insert into public.nrr_campaigns (id, client_id, name, target_segment, subject, email_body, segment_id, personalisation_basis) values
    (camp, ca, 'Service reminder', 'All', 'Your service', 'Hi {{first_name}}, {{history_sentence}}.', seg, 'completed_service'),
    (campb, cb, 'Electrical check', 'All', 'Your check', 'Hi {{first_name}}, {{history_sentence}}.', segb, 'completed_service');
  perform pg_temp.as_user(u_op);
  perform pg_temp.ck('only owners/admins set the delivery mode', pg_temp.raises(format('select public.nrr_set_delivery_mode(%L, ''individual_personalised'')', camp), 'permission|admin|owner|not permitted'));
  perform pg_temp.as_su(); perform pg_temp.as_user(u_owner);
  perform public.nrr_set_delivery_mode(camp, 'individual_personalised');
  perform public.nrr_set_delivery_mode(campb, 'individual_personalised');
  perform pg_temp.ck('approval needs the count shown', pg_temp.raises(format('select public.nrr_personal_email_approve(%L, %L, 5)', camp, fp), 'audience changed'));
  j := public.nrr_personal_email_approve(camp, fp, 2);
  perform public.nrr_personal_email_approve(campb, fp, 1);
  perform pg_temp.ck('approved snapshot: one row per recipient, this client only', (j ->> 'count')::int = 2
    and (select array_agg(contact_id order by contact_id) from public.nrr_campaign_recipient_sends where campaign_id = camp) = (select array_agg(x order by x) from unnest(array[k3, k4]) x)
    and not exists (select 1 from public.nrr_campaign_recipient_sends where campaign_id = camp and contact_id = kb));
  perform pg_temp.ck('switched off by default', pg_temp.raises(format('select public.nrr_personal_email_claim(%L, %L, 10)', camp, fp), 'not enabled'));
  perform pg_temp.as_su();
  update nrr_private.personal_email_config set enabled = true;
  update public.nrr_integration_controls set paused = true, reason = 'drill' where key = 'campaign_email';
  perform pg_temp.as_user(u_owner);
  perform pg_temp.ck('campaign email pause blocks claims', pg_temp.raises(format('select public.nrr_personal_email_claim(%L, %L, 10)', camp, fp), 'paused'));
  perform pg_temp.as_su();
  update public.nrr_integration_controls set paused = false, reason = null where key = 'campaign_email';
  perform pg_temp.as_user(u_owner);
  perform pg_temp.ck('a different fingerprint is refused', pg_temp.raises(format('select public.nrr_personal_email_claim(%L, %L, 10)', camp, repeat('f', 64)), 'changed since approval'));
  perform pg_temp.as_su();
  insert into public.nrr_contact_suppressions (client_id, email, reason, channel) values (ca, 'four@pc.test', 'unsubscribed', 'email');
  perform pg_temp.as_user(u_owner);
  j := public.nrr_personal_email_claim(camp, fp, 10);
  perform pg_temp.ck('claim re-checks each recipient: the opted-out one is withdrawn, never claimed', jsonb_array_length(j -> 'claimed') = 1 and j -> 'claimed' -> 0 ->> 'contact_id' = k3::text
    and (select status from public.nrr_campaign_recipient_sends where campaign_id = camp and contact_id = k4) = 'withdrawn', j::text);
  s1 := (j -> 'claimed' -> 0 ->> 'send_id')::uuid;
  -- A pre-send check that couldn't run (e.g. Brevo's opt-out lookup): released, nothing sent, claimed again next batch.
  j := public.nrr_personal_email_finish(s1, 'released', null, null, null, 'Brevo opt-out check unavailable');
  perform pg_temp.ck('released: back to the queue, not sent', j ->> 'status' = 'released'
    and (select status from public.nrr_campaign_recipient_sends where id = s1) = 'approved'
    and not exists (select 1 from public.nrr_contact_touches where source_kind = 'email_campaign' and source_id = camp), j::text);
  j := public.nrr_personal_email_claim(camp, fp, 10);
  perform pg_temp.ck('a released recipient is claimed again (same send row, same request id)', j -> 'claimed' -> 0 ->> 'send_id' = s1::text, j::text);
  perform pg_temp.ck('nothing left to claim twice', jsonb_array_length(public.nrr_personal_email_claim(camp, fp, 10) -> 'claimed') = 0);
  perform pg_temp.ck('the mode can''t change once sending started', pg_temp.raises(format('select public.nrr_set_delivery_mode(%L, ''brevo_campaign'')', camp), 'already started'));
  j := public.nrr_personal_email_finish(s1, 'accepted', '', repeat('a', 64), 'contact:x:last_completed_service', null);
  perform pg_temp.ck('accepted without Brevo''s messageId is uncertain', j ->> 'status' = 'uncertain');
  perform pg_temp.ck('finishing twice changes nothing', public.nrr_personal_email_finish(s1, 'accepted', '<m@brevo>', null, null, null) ->> 'status' = 'unchanged');
  perform public.nrr_personal_email_reconcile(s1, 'sent', 'Checked Brevo transactional logs');
  perform pg_temp.ck('owner reconciliation records the touch (cooldown and attribution)', (select status from public.nrr_campaign_recipient_sends where id = s1) = 'reconciled_sent'
    and exists (select 1 from public.nrr_contact_touches where source_kind = 'email_campaign' and source_id = camp and contact_id = k3));
  j := public.nrr_personal_email_claim(campb, fp, 10);
  perform pg_temp.ck('same email at another client: separate row, that client''s own customer only', jsonb_array_length(j -> 'claimed') = 1 and j -> 'claimed' -> 0 ->> 'contact_id' = kb::text and j ->> 'client_id' = cb::text);
  perform public.nrr_personal_email_finish((j -> 'claimed' -> 0 ->> 'send_id')::uuid, 'accepted', '<brevo-b-1@smtp>', repeat('b', 64), 'contact:kb', null);
  perform pg_temp.ck('client B''s send doesn''t touch client A''s customer', not exists (select 1 from public.nrr_contact_touches where source_id = campb and client_id = ca)
    and exists (select 1 from public.nrr_contact_touches where source_id = campb and contact_id = kb and client_id = cb));
  perform pg_temp.as_su(); perform pg_temp.as_user(u_op);
  perform pg_temp.ck('operators can''t claim or finish', pg_temp.raises(format('select public.nrr_personal_email_claim(%L, %L, 10)', camp, fp), 'permission|admin|owner|not permitted'));
  perform pg_temp.ck('summary visible to staff of the client', (public.nrr_personal_email_summary(camp) -> 'counts' ->> 'reconciled_sent')::int = 1);
  perform pg_temp.ck('summary refused for another client', pg_temp.raises(format('select public.nrr_personal_email_summary(%L)', campb), 'not found'));
  perform pg_temp.as_su();

  -- ------------------------------------------------------------ 2b. Recipient-specific unsubscribe
  perform pg_temp.ck('unsubscribe needs the integration secret', pg_temp.raises(format('select public.nrr_unsubscribe(''wrong-wrong-wrong-wrong-wrong-wrong-12'', ''campaign'', %L, true)', s1), 'not permitted'));
  perform pg_temp.ck('unsubscribe closed to API roles until activation', not has_function_privilege('anon', 'public.nrr_unsubscribe(text, text, uuid, boolean, text)', 'execute'));
  j := public.nrr_unsubscribe(sec, 'campaign', s1, false, 'link');
  perform pg_temp.ck('viewing the link changes nothing (shows the business only)', j ->> 'status' = 'found' and j ->> 'business_name' = 'Clyde Boilers' and not (j ? 'email')
    and not exists (select 1 from public.nrr_contact_suppressions where client_id = ca and email = 'shared@pc.test'), j::text);
  j := public.nrr_unsubscribe(sec, 'campaign', s1, true, 'one_click');
  perform pg_temp.ck('one-click unsubscribe suppresses immediately, for that client only', j ->> 'status' = 'unsubscribed'
    and exists (select 1 from public.nrr_contact_suppressions where client_id = ca and email = 'shared@pc.test' and lifted_at is null and reason = 'unsubscribed' and channel = 'email')
    and not exists (select 1 from public.nrr_contact_suppressions where client_id = cb and email = 'shared@pc.test'), j::text);
  perform pg_temp.ck('repeat clicks are harmless', public.nrr_unsubscribe(sec, 'campaign', s1, true, 'link') ->> 'status' = 'already_unsubscribed'
    and (select count(*) from public.nrr_contact_suppressions where client_id = ca and email = 'shared@pc.test') = 1);
  perform pg_temp.ck('the unsubscribed customer leaves every campaign audience of that client', not exists (select 1 from nrr_private.campaign_final_recipients(camp) where contact_id = k3));
  perform pg_temp.ck('unsubscribe is audited', exists (select 1 from public.nrr_audit_events where action = 'unsubscribe_link' and entity_id = s1::text));
  perform pg_temp.ck('an unknown reference does nothing', public.nrr_unsubscribe(sec, 'campaign', gen_random_uuid(), true, 'link') ->> 'status' = 'not_found'
    and public.nrr_unsubscribe(sec, 'followup', gen_random_uuid(), true, 'link') ->> 'status' = 'not_found');
  perform pg_temp.ck('unknown kind refused', pg_temp.raises(format('select public.nrr_unsubscribe(%L, ''sms'', %L, true)', sec, s1), 'Unknown unsubscribe kind'));

  -- ------------------------------------------------------------ 3. SMS plan limits hold across batches
  update public.nrr_provider_limits set daily_limit = 3, period_limit = 100, period_start_day = 1 where provider = 'textbee';
  insert into public.nrr_sms_campaigns (id, client_id, name, body) values (gen_random_uuid(), ca, 'Batches', 'Hi STOP') returning id into msg;
  for i in 1..2 loop
    execute format('with b as (insert into public.nrr_sms_batches (client_id, sms_campaign_id, request_id, batch_no, recipient_count, simulation) values (%L, %L, gen_random_uuid(), %s, 2, false) returning id)
      insert into public.nrr_sms_messages (client_id, sms_campaign_id, batch_id, contact_id, phone_e164, body, status) select %L, %L, b.id, c, ''+4477009007'' || (%s * 10 + n), ''Hi'', ''queued'' from b, unnest(%L::uuid[]) with ordinality u(c, n)',
      ca, msg, i, ca, msg, i, case when i = 1 then array[k1, k2] else array[k3] end);
  end loop;
  perform pg_temp.ck('three live texts across two batches fill a daily limit of 3', (nrr_private.provider_usage('textbee') ->> 'day_used')::int >= 3);
  perform pg_temp.ck('a further batch is refused: splitting can''t exceed the allowance', pg_temp.raises(format(
    'with b as (insert into public.nrr_sms_batches (client_id, sms_campaign_id, request_id, batch_no, recipient_count, simulation) values (%L, %L, gen_random_uuid(), 3, 1, false) returning id) insert into public.nrr_sms_messages (client_id, sms_campaign_id, batch_id, contact_id, phone_e164, body, status) select %L, %L, b.id, %L, ''+447700900799'', ''Hi'', ''queued'' from b',
    ca, msg, ca, msg, k4), 'allowance reached'));
  -- NRR 07 per-recipient ids: accepted without a Textbee id is uncertain; a bare "accepted" batch proves nothing.
  perform pg_temp.as_user(u_owner);
  j := public.nrr_sms_record_submission((select id from public.nrr_sms_batches where sms_campaign_id = msg and batch_no = 1), 'partially_accepted', 'test', 1,
    jsonb_build_array(jsonb_build_object('customer_id', k1, 'phone_number', '+447700900711', 'status', 'accepted', 'provider_message_id', 'tb-0001'),
                      jsonb_build_object('customer_id', k2, 'phone_number', '+447700900712', 'status', 'accepted', 'provider_message_id', null)));
  perform pg_temp.ck('accepted with its Textbee id: accepted; without: uncertain (batch uncertain, never resent)',
    (select status from public.nrr_sms_messages where sms_campaign_id = msg and contact_id = k1) = 'accepted'
    and (select status from public.nrr_sms_messages where sms_campaign_id = msg and contact_id = k2) = 'uncertain' and j ->> 'status' = 'uncertain', j::text);
  j := public.nrr_sms_record_submission((select id from public.nrr_sms_batches where sms_campaign_id = msg and batch_no = 2), 'accepted', 'test', 1, null);
  perform pg_temp.ck('a whole-batch "accepted" without per-recipient ids is uncertain', (select status from public.nrr_sms_messages where sms_campaign_id = msg and contact_id = k3) = 'uncertain'
    and j ->> 'status' = 'uncertain', j::text);
  perform pg_temp.as_su();
  update public.nrr_provider_limits set daily_limit = null, period_limit = null, period_start_day = null where provider = 'textbee';

  -- ------------------------------------------------------------ 4. Atlas tool token: several specialists, one run; expiry
  insert into nrr_private.atlas_tool_config (id, enabled, secret_sha256) values (1, true, encode(sha256(convert_to(tools, 'UTF8')), 'hex'))
    on conflict (id) do update set enabled = true, secret_sha256 = excluded.secret_sha256;
  insert into public.nrr_atlas_conversations (id, operator_id) values (arun, u_owner);
  -- Fixture only: write the run as the scenario-run adapter would have left it (its guard trigger is bypassed here).
  set local session_replication_role = replica;
  insert into public.nrr_atlas_runs (request_id, conversation_id, client_id, operator_id, scenario_id, status, tool_token_sha256, facts, started_at)
  values (arun, arun, ca, u_owner, 9299508, 'pending', encode(sha256(convert_to(tok, 'UTF8')), 'hex'), '{"scope":{"clientCount":1}}', now());
  set local session_replication_role = origin;
  perform pg_temp.ck('one token serves several specialist calls in the same run (not consumed)',
    public.nrr_atlas_tool_facts(tools, arun, tok) ->> 'request_id' = arun::text and public.nrr_atlas_tool_facts(tools, arun, tok) ->> 'request_id' = arun::text
    and public.nrr_atlas_tool_facts(tools, arun, tok) ->> 'client_id' = ca::text and public.nrr_atlas_tool_facts(tools, arun, tok) ->> 'request_id' = arun::text);
  perform pg_temp.ck('wrong token refused', pg_temp.raises(format('select public.nrr_atlas_tool_facts(%L, %L, %L)', tools, arun, tok || 'x'), 'not permitted'));
  set local session_replication_role = replica;
  update public.nrr_atlas_runs set started_at = now() - interval '16 minutes' where request_id = arun;
  set local session_replication_role = origin;
  perform pg_temp.ck('expired after 15 minutes', pg_temp.raises(format('select public.nrr_atlas_tool_facts(%L, %L, %L)', tools, arun, tok), 'expired'));
  set local session_replication_role = replica;
  update public.nrr_atlas_runs set started_at = now(), status = 'completed' where request_id = arun;
  set local session_replication_role = origin;
  perform pg_temp.ck('finished run: token no longer works', pg_temp.raises(format('select public.nrr_atlas_tool_facts(%L, %L, %L)', tools, arun, tok), 'expired'));

  -- Emergency stop coverage: bulk Brevo campaigns, live SMS batches, scheduled jobs.
  perform pg_temp.as_su();
  update public.nrr_integration_controls set paused = true, reason = 'test' where key = 'campaign_email';
  perform pg_temp.as_user(u_owner);
  perform pg_temp.ck('campaign email stop blocks bulk Brevo sends', pg_temp.raises(format('select public.nrr_begin_campaign_send(%L, ''x'')', camp), 'emergency stop'));
  perform pg_temp.as_su();
  update public.nrr_integration_controls set paused = false, reason = null where key = 'campaign_email';
  update public.nrr_integration_controls set paused = true, reason = 'test' where key = 'all';
  perform pg_temp.as_user(u_owner);
  perform pg_temp.ck('"All" stop blocks live SMS batches', pg_temp.raises(format('select public.nrr_sms_prepare_batch(%L, gen_random_uuid(), ''f'', ''{}''::jsonb, 10, 100, ''dev'', false)', msg), 'emergency stop'));
  perform pg_temp.ck('"All" stop also blocks bulk Brevo sends', pg_temp.raises(format('select public.nrr_begin_campaign_send(%L, ''x'')', camp), 'emergency stop'));
  perform pg_temp.as_su();
  perform pg_temp.ck('"All" stop skips scheduled jobs', nrr_private.run_due_jobs(now()) ->> 'skipped' = 'paused');
  update public.nrr_integration_controls set paused = false, reason = null where key = 'all';
  perform pg_temp.ck('scheduled jobs run again once resumed', not (nrr_private.run_due_jobs(now()) ? 'skipped'));

  select count(*) filter (where t.ok), count(*) filter (where not t.ok), coalesce(string_agg(' FAIL[' || t.name || coalesce(' ' || t.detail, '') || ']', '') filter (where not t.ok), '')
    into passed, failed, report from t_results t;
  raise exception 'NRR_RLS_REPORT passed=% failed=% %', passed, failed, report;
end;
$test$;
