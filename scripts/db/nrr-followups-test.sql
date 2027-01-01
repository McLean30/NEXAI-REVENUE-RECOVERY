-- =============================================================================
-- Non-responder follow-ups, alert outbox and Needs attention (Build 3).
-- Ends with NRR_RLS_REPORT (everything rolls back). LOCAL database only. Fictional data.
-- =============================================================================
create temp table if not exists t_results (name text, ok boolean, detail text);
grant all on t_results to public;
create or replace function pg_temp.ck(p_name text, p_ok boolean, p_detail text default null) returns void language sql as $$
  insert into t_results values (p_name, coalesce(p_ok, false), p_detail);
$$;
create or replace function pg_temp.as_user(p uuid) returns void language plpgsql as $$
begin perform set_config('request.jwt.claim.sub', p::text, true); execute 'set local role authenticated'; end $$;

do $test$
declare
  u_owner uuid := gen_random_uuid(); u_op uuid := gen_random_uuid(); u_out uuid := gen_random_uuid();
  c1 uuid := gen_random_uuid(); c2 uuid := gen_random_uuid(); k1 uuid := gen_random_uuid(); k2 uuid := gen_random_uuid(); k3 uuid := gen_random_uuid(); k4 uuid := gen_random_uuid();
  camp uuid := gen_random_uuid(); draft_camp uuid := gen_random_uuid(); seq public.nrr_followup_sequences; seq2 public.nrr_followup_sequences;
  fp text; j jsonb; ok boolean; n int; e1 uuid; e2 uuid; v_h int;
  steps jsonb := '[{"step_no":1,"channel":"email","delay_days":3,"subject":"Still interested in a boiler service?","body":"Hi, just checking whether you would like to book your boiler service.","sender_identity":"office@clyde.test"},
                   {"step_no":2,"channel":"sms","delay_days":7,"body":"Clyde Boilers: still keen on a boiler service? Reply to book. Reply STOP to opt out.","sender_identity":"Clyde Boilers mobile"}]';
  passed int; failed int; report text;
begin
  insert into auth.users (id, email, email_confirmed_at) values (u_owner, 'nrr-fu-owner@nexai.test', now()), (u_op, 'nrr-fu-op@nexai.test', now()), (u_out, 'nrr-fu-out@nexai.test', now());
  perform nrr_private.grant_staff('nrr-fu-owner@nexai.test', 'owner', 'FU Owner');
  perform nrr_private.grant_staff('nrr-fu-op@nexai.test', 'operator', 'FU Operator');
  perform nrr_private.grant_staff('nrr-fu-out@nexai.test', 'operator', 'FU Outsider');
  insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status) values
    (c1, 'Clyde Boilers', 'Heating', 'Office', 'office@clyde.test', 10, 'active'), (c2, 'Kelvin Sparks', 'Electrical', 'Office', 'office@kelvin.test', 10, 'active');
  insert into public.nrr_client_access (client_id, user_id, access_level) values (c1, u_op, 'manage'), (c2, u_out, 'manage');
  insert into public.nrr_intel_settings (client_id, email_cooldown_days, sms_cooldown_days, cross_channel_cooldown_days) values (c1, 1, 1, 1)
    on conflict (client_id) do update set email_cooldown_days = 1, sms_cooldown_days = 1, cross_channel_cooldown_days = 1;
  insert into public.nrr_contacts (id, client_id, email, mobile_e164, first_name) values
    (k1, c1, 'one@fu.test', '+447700900401', 'One'), (k2, c1, 'two@fu.test', '+447700900402', 'Two'), (k3, c1, 'three@fu.test', '+447700900403', 'Three'), (k4, c1, 'four@fu.test', '+447700900404', 'Four');
  update public.nrr_contacts set eligibility_status = 'verified_eligible', eligibility_reason = 'documented_consent',
    sms_eligibility_status = 'verified_eligible', sms_consent_source = 'Fictional job sheet', sms_consent_date = current_date - 30, last_email_contact_at = now() - interval '5 days' where client_id = c1;
  insert into public.nrr_campaigns (id, client_id, name, target_segment, subject, email_body) values (camp, c1, 'Winter service', 'All', 'Service', 'Hi'), (draft_camp, c1, 'Draft only', 'All', 'X', 'Y');
  update public.nrr_campaigns set live_draft = true, brevo_campaign_id = '901', brevo_campaign_status = 'sent', brevo_created_at = now() - interval '6 days',
    brevo_verified_at = now() - interval '6 days', brevo_list_id = 9, sender_email = 'office@clyde.test', reply_to = 'replies@clyde.test', recipient_count = 4,
    audience_sha256 = repeat('a', 64), approved_at = now() - interval '6 days', approval_fingerprint = repeat('b', 64),
    send_status = 'sent', send_requested_at = now() - interval '5 days', sent_at = now() - interval '5 days' where id = camp;
  insert into public.nrr_contact_touches (client_id, contact_id, channel, source_kind, source_id, status, touched_at)
  select c1, k, 'email', 'email_campaign', camp, 'sent', now() - interval '5 days' from unnest(array[k1, k2, k3, k4]) k;
  -- k3 already replied; k4 unsubscribed.
  insert into public.nrr_replies (client_id, contact_id, campaign_id, campaign_name, reply_text, category, summary, recommended_action, channel, received_at, classification)
  values (c1, k3, camp, 'Winter service', 'Yes please book me in', 'interested', 'Reply', 'Review', 'email', now() - interval '4 days', 'appointment_requested');
  insert into public.nrr_contact_suppressions (client_id, email, reason) values (c1, 'four@fu.test', 'unsubscribed');

  -- 1. Never from an unsent original.
  perform pg_temp.as_user(u_op);
  seq2 := public.nrr_followup_sequence_save(null, c1, 'From a draft', 'email_campaign', draft_camp, null, steps);
  begin perform public.nrr_followup_approve(seq2.id, seq2.version, public.nrr_followup_fingerprint(seq2.id), true); ok := false; exception when others then ok := sqlerrm like '%not sent%'; end;
  perform pg_temp.ck('cannot follow up a draft campaign', ok);
  begin perform public.nrr_followup_sequence_save(null, c2, 'Other client', 'email_campaign', camp, null, steps); ok := false; exception when others then ok := sqlstate = '42501'; end;
  perform pg_temp.ck('cannot create a sequence for another client', ok);

  -- 2. Audience preview with reasons; approval of the exact version, audience and channels.
  v_h := extract(hour from now() at time zone 'Europe/London')::int;
  seq := public.nrr_followup_sequence_save(null, c1, 'Winter service follow-up', 'email_campaign', camp,
    -- The older timing (each step after the previous one), as existing sequences keep it; new-sequence timing is in nrr-followup-timing-test.
    jsonb_build_object('quiet_start_hour', (v_h + 2) % 24, 'quiet_end_hour', (v_h + 3) % 24, 'timing', 'after_previous'), steps);
  j := public.nrr_followup_audience(seq.id);
  perform pg_temp.ck('audience: 2 eligible, responder and unsubscribed excluded with reasons', (j ->> 'eligible')::int = 2 and (j ->> 'excluded')::int = 2
    and j -> 'reasons' ? 'Responded (email or SMS)', j::text);
  fp := public.nrr_followup_fingerprint(seq.id);
  begin perform public.nrr_followup_approve(seq.id, seq.version, fp, false); ok := false; exception when others then ok := sqlerrm like '%cross-channel%'; end;
  perform pg_temp.ck('SMS step after an email send needs a deliberate cross-channel confirmation', ok);
  begin perform public.nrr_followup_approve(seq.id, seq.version, repeat('0', 64), true); ok := false; exception when others then ok := sqlerrm like '%changed since you reviewed%'; end;
  perform pg_temp.ck('approval tied to the reviewed fingerprint', ok);
  seq := public.nrr_followup_approve(seq.id, seq.version, fp, true);
  execute 'reset role';
  perform pg_temp.ck('approved: exactly the eligible customers enrolled', (select count(*) from public.nrr_followup_enrolments where sequence_id = seq.id) = 2);
  select id into e1 from public.nrr_followup_enrolments where sequence_id = seq.id and contact_id = k1;
  select id into e2 from public.nrr_followup_enrolments where sequence_id = seq.id and contact_id = k2;

  -- 3. Default: nothing runs until a person activates; dry run changes nothing.
  perform pg_temp.as_user(u_op);
  begin perform public.nrr_followup_claim(e1, 1, 'claim-inactive-01', true); ok := false; exception when others then ok := sqlerrm like '%not active%'; end;
  perform pg_temp.ck('approved but not active: nothing can be claimed', ok);
  seq := public.nrr_followup_set_status(seq.id, 'activate');
  j := public.nrr_followup_evaluate(seq.id, true);
  perform pg_temp.ck('dry run shows both due', (j -> 'counts' ->> 'due')::int = 2, j::text);
  perform pg_temp.ck('dry run writes nothing', (select count(*) from public.nrr_followup_enrolments where sequence_id = seq.id and status = 'pending') = 2);
  j := public.nrr_followup_evaluate(seq.id, false);
  perform pg_temp.ck('evaluation marks them due', (select count(*) from public.nrr_followup_enrolments where sequence_id = seq.id and status = 'due') = 2);
  begin perform public.nrr_followup_claim(e1, 1, 'claim-real-0001', false); ok := false; exception when others then ok := sqlerrm like '%not enabled%'; end;
  perform pg_temp.ck('real dispatch disabled', ok);
  j := public.nrr_followup_claim(e1, 1, 'claim-sim-00001', true);
  perform pg_temp.ck('step 1 simulated', j ->> 'status' = 'simulated', j::text);
  j := public.nrr_followup_claim(e1, 1, 'claim-sim-00001', true);
  perform pg_temp.ck('same claim key: same result', (j ->> 'duplicate')::boolean);
  begin perform public.nrr_followup_claim(e1, 1, 'claim-sim-00002', true); ok := false; exception when others then ok := sqlerrm like '%not the next one%' or sqlerrm like '%already attempted%'; end;
  perform pg_temp.ck('no second attempt of the same step', ok);
  execute 'reset role';
  perform pg_temp.ck('enrolment advanced to step 2, due in 7 days', (select next_step = 2 and status = 'pending' and next_due_at > now() + interval '6 days' from public.nrr_followup_enrolments where id = e1));

  -- 4. An SMS reply cancels the pending email step for that customer (either channel stops).
  insert into public.nrr_replies (client_id, contact_id, campaign_name, reply_text, category, summary, recommended_action, channel, received_at, classification)
  values (c1, k2, 'Winter service', 'Not now thanks', 'not_interested', 'Reply', 'Review', 'sms', now(), 'not_interested');
  perform pg_temp.ck('SMS reply stops the pending email follow-up', (select status = 'stopped' and stop_reason like '%sms%' from public.nrr_followup_enrolments where id = e2));
  perform pg_temp.as_user(u_op);
  begin perform public.nrr_followup_claim(e2, 1, 'claim-after-rep', true); ok := false; exception when others then ok := sqlerrm like '%not due%'; end;
  execute 'reset role';
  perform pg_temp.ck('a stopped customer can''t be claimed', ok);

  -- 5. Direct reply coordination: a recent one-to-one reply holds the next step.
  update public.nrr_followup_enrolments set next_due_at = now() - interval '1 minute' where id = e1;
  insert into public.nrr_conversations (client_id, contact_id, last_outbound_at) values (c1, k1, now() - interval '1 hour');
  perform pg_temp.as_user(u_op);
  j := public.nrr_followup_claim(e1, 2, 'claim-step2-001', true);
  execute 'reset role';
  perform pg_temp.ck('recent direct reply holds the follow-up', j ->> 'status' = 'not_sent' and (select status from public.nrr_followup_enrolments where id = e1) = 'held', j::text);
  perform pg_temp.ck('held customers are counted in Needs attention', (public.nrr_needs_attention(c1) ->> 'followups_held')::int = 1);

  -- 6. Editing withdraws approval; a cancelled sequence stops everything.
  perform pg_temp.as_user(u_op);
  begin perform public.nrr_followup_sequence_save(seq.id, c1, 'Edited', 'email_campaign', camp, null, steps); ok := false; exception when others then ok := sqlerrm like '%Pause the sequence%'; end;
  perform pg_temp.ck('active sequence must be paused before editing', ok);
  seq := public.nrr_followup_set_status(seq.id, 'pause');
  seq := public.nrr_followup_sequence_save(seq.id, c1, 'Edited', 'email_campaign', camp, null, steps);
  perform pg_temp.ck('edit withdraws approval', seq.status = 'draft' and seq.approved_at is null and seq.version = 2);
  begin perform public.nrr_followup_set_status(seq.id, 'resume'); ok := false; exception when others then ok := true; end;
  perform pg_temp.ck('cannot resume an unapproved version', ok);
  seq := public.nrr_followup_set_status(seq.id, 'cancel');
  execute 'reset role';
  perform pg_temp.ck('cancel stops all pending steps', not exists (select 1 from public.nrr_followup_enrolments where sequence_id = seq.id and status in ('pending', 'due', 'held')));
  perform pg_temp.as_user(u_out);
  perform pg_temp.ck('another client''s operator sees no sequences', not exists (select 1 from public.nrr_followup_sequences));
  execute 'reset role';

  -- 7. Alerts: generic wording, per-person preferences, deduplicated.
  perform pg_temp.ck('inbound replies queue alerts for staff with access', exists (select 1 from public.nrr_alert_outbox where user_id = u_op and client_id = c1));
  perform pg_temp.ck('no alerts for staff without access', not exists (select 1 from public.nrr_alert_outbox where user_id = u_out));
  perform pg_temp.ck('lock-screen wording is generic (no names, numbers or text)',
    not exists (select 1 from public.nrr_alert_outbox where title ~* '(one|two|three|four|clyde|\+44|@)' or body ~* '(one@|two@|\+44|book me|not now)'));
  insert into public.nrr_alert_preferences (user_id, high_intent, sms_reply, callback, urgent_review) values (u_op, false, false, false, false);
  n := (select count(*) from public.nrr_alert_outbox where user_id = u_op);
  insert into public.nrr_replies (client_id, contact_id, campaign_name, reply_text, category, summary, recommended_action, channel, received_at, classification)
  values (c1, k1, 'Winter service', 'Can I get a price?', 'interested', 'Reply', 'Review', 'sms', now(), 'quotation_requested');
  perform pg_temp.ck('preference off: no alert', (select count(*) from public.nrr_alert_outbox where user_id = u_op) = n);
  perform pg_temp.ck('owner still alerted', exists (select 1 from public.nrr_alert_outbox where user_id = u_owner and kind = 'high_intent'));
  perform pg_temp.ck('alert links are app paths only', not exists (select 1 from public.nrr_alert_outbox where url !~ '^/replies-leads/conversations'));

  select count(*) filter (where t.ok), count(*) filter (where not t.ok), coalesce(string_agg(' FAIL[' || t.name || coalesce(' ' || t.detail, '') || ']', '') filter (where not t.ok), '')
    into passed, failed, report from t_results t;
  raise exception 'NRR_RLS_REPORT passed=% failed=% %', passed, failed, report;
end;
$test$;
