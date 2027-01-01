-- =============================================================================
-- Non-responder follow-ups end to end, from an individually personalised
-- campaign: initial send -> settled as sent -> sequence -> approve -> activate ->
-- non-responders -> live claim (switch on INSIDE this rolled-back test only) ->
-- dispatch -> outcome -> stop conditions. Scenarios: no response; response
-- before / after the first follow-up; unsubscribe; SMS STOP (followups_stopped,
-- as set by inbound STOP capture); becoming ineligible; another campaign's
-- cooldown; provider failure and timeout (uncertain); repeated scheduler runs;
-- duplicates; quiet hours; frequency gap; emergency stop; manual vs automatic.
-- Ends with NRR_RLS_REPORT (rolled back). LOCAL only. Fictional data.
-- =============================================================================
create temp table if not exists t_results (name text, ok boolean, detail text);
grant all on t_results to public;
create or replace function pg_temp.ck(p_name text, p_ok boolean, p_detail text default null) returns void language sql as $$ insert into t_results values (p_name, coalesce(p_ok, false), p_detail); $$;
create or replace function pg_temp.as_user(p uuid) returns void language plpgsql as $$ begin perform set_config('request.jwt.claim.sub', p::text, true); execute 'set local role authenticated'; end $$;
create or replace function pg_temp.as_su() returns void language plpgsql as $$ begin execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true); end $$;
create or replace function pg_temp.raises(q text, pat text) returns boolean language plpgsql as $$ begin execute q; return false; exception when others then return sqlerrm ~* pat; end $$;
create or replace function pg_temp.enr(p_seq uuid, p_contact uuid) returns public.nrr_followup_enrolments language sql as $$ select * from public.nrr_followup_enrolments where sequence_id = p_seq and contact_id = p_contact $$;

do $test$
declare
  sec text := 'followup-e2e-secret-0123456789abcdefghij';
  u_owner uuid := gen_random_uuid(); ca uuid := gen_random_uuid(); cb uuid := gen_random_uuid();
  k uuid[] := array[gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid()];
  kb uuid := gen_random_uuid(); other uuid := gen_random_uuid(); names text[] := array['Ailsa', 'Bruce', 'Callum', 'Dora', 'Euan', 'Fiona', 'Gregor', 'Heather'];
  seg uuid := gen_random_uuid(); camp uuid := gen_random_uuid(); fp text := repeat('e', 64); j jsonb; r record; seq public.nrr_followup_sequences; e public.nrr_followup_enrolments;
  att uuid; att2 uuid; v_h int; i int; n int; ok boolean;
  steps jsonb := '[{"step_no":1,"channel":"email","delay_days":3,"subject":"Your boiler service","body":"Hi {{first_name}}, {{history_sentence}}. Would you like us to book this year''s?","sender_identity":"office@clyde.test"},
                   {"step_no":2,"channel":"email","delay_days":7,"subject":"Last check","body":"Hi {{first_name}}, a last check about {{previous_service}}. Just reply if you''d like a date.","sender_identity":"office@clyde.test"}]';
  passed int; failed int; report text;
begin
  insert into auth.users (id, email, email_confirmed_at) values (u_owner, 'nrr-e2e-owner@nexai.test', now());
  perform nrr_private.grant_staff('nrr-e2e-owner@nexai.test', 'owner', 'E2E Owner');
  insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status, sender_name, sender_email) values
    (ca, 'Clyde Boilers', 'Heating', 'Office', 'office@clyde.test', 10, 'active', 'Clyde Boilers', 'office@clyde.test'),
    (cb, 'Kelvin Sparks', 'Electrical', 'Office', 'office@kelvin.test', 10, 'active', 'Kelvin Sparks', 'office@kelvin.test');
  for i in 1..8 loop
    insert into public.nrr_contacts (id, client_id, email, first_name, last_completed_service, last_service_date) values (k[i], ca, format('c%s@e2e.test', i), names[i], 'Annual boiler service', '2026-01-10');
  end loop;
  insert into public.nrr_contacts (id, client_id, email, first_name, last_completed_service, last_service_date) values (kb, cb, 'c1@e2e.test', 'Bee', 'Rewire', '2026-02-01');
  update public.nrr_contacts set eligibility_status = 'verified_eligible', eligibility_reason = 'documented_consent', last_email_contact_at = null where client_id in (ca, cb);
  insert into public.nrr_intel_settings (client_id, email_cooldown_days, sms_cooldown_days, cross_channel_cooldown_days) values (ca, 1, 1, 1)
    on conflict (client_id) do update set email_cooldown_days = 1, sms_cooldown_days = 1, cross_channel_cooldown_days = 1;
  update nrr_private.integration_config set secret_sha256 = encode(sha256(convert_to(sec, 'UTF8')), 'hex');
  insert into public.nrr_segments (id, client_id, name, kind, rule) values (seg, ca, 'E2E all', 'membership', '{"source":"test"}');
  insert into public.nrr_segment_members (segment_id, client_id, contact_id) select seg, ca, x from unnest(k) x;
  insert into public.nrr_campaigns (id, client_id, name, target_segment, subject, email_body, segment_id, personalisation_basis) values
    (camp, ca, 'Service reminder', 'All', 'Your boiler service', 'Hi {{first_name}}, {{history_sentence}}. Shall we book this year''s?', seg, 'completed_service');

  -- ------------------------------------------------------------ 1. Initial individual send, settled as sent
  perform pg_temp.as_user(u_owner);
  perform public.nrr_set_delivery_mode(camp, 'individual_personalised');
  perform public.nrr_personal_email_approve(camp, fp, 8);
  perform pg_temp.ck('a follow-up can''t be approved before the campaign is sent', pg_temp.raises(format(
    'select public.nrr_followup_approve((public.nrr_followup_sequence_save(null, %L, ''Too early'', ''email_campaign'', %L, null, %L::jsonb)).id, 1, ''x'', false)', ca, camp, steps), 'not sent|changed since'));
  perform pg_temp.as_su();
  update nrr_private.personal_email_config set enabled = true;
  perform pg_temp.as_user(u_owner);
  j := public.nrr_personal_email_claim(camp, fp, 10);
  for r in select x ->> 'send_id' sid from jsonb_array_elements(j -> 'claimed') x loop
    perform public.nrr_personal_email_finish(r.sid::uuid, 'accepted', '<e2e-' || r.sid || '@brevo>', repeat('a', 64), 'contact:x', null);
  end loop;
  perform pg_temp.ck('initial send: 8 accepted and the campaign settled as sent', (select send_status = 'sent' and recipient_count = 8 from public.nrr_campaigns where id = camp));
  perform pg_temp.as_su();
  update nrr_private.personal_email_config set enabled = false;
  -- Backdate the send so step 1 (3 days) is due; k2 replied before any follow-up.
  update public.nrr_campaign_recipient_sends set finished_at = now() - interval '5 days' where campaign_id = camp;
  update public.nrr_campaigns set sent_at = now() - interval '5 days' where id = camp;
  update public.nrr_contact_touches set touched_at = now() - interval '5 days' where source_id = camp;
  update public.nrr_contacts set last_email_contact_at = now() - interval '5 days' where client_id = ca;
  insert into public.nrr_replies (client_id, contact_id, campaign_id, campaign_name, reply_text, category, summary, recommended_action, channel, received_at, classification)
  values (ca, k[2], camp, 'Service reminder', 'Yes please, book me in', 'interested', 'R', 'R', 'email', now() - interval '4 days', 'appointment_requested');

  -- ------------------------------------------------------------ 2. Sequence: create, approve, activate
  perform pg_temp.as_user(u_owner);
  v_h := extract(hour from now() at time zone 'Europe/London')::int;
  -- Quiet hours away from "now" so the run below isn't held by them (they are tested separately).
  seq := public.nrr_followup_sequence_save(null, ca, 'Service follow-up', 'email_campaign', camp, jsonb_build_object('quiet_start_hour', (v_h + 2) % 24, 'quiet_end_hour', (v_h + 3) % 24), steps);
  j := public.nrr_followup_audience(seq.id);
  perform pg_temp.ck('audience: the customer who already replied is excluded with the reason', (j ->> 'eligible')::int = 7 and j -> 'reasons' ? 'Responded (email or SMS)', j::text);
  perform pg_temp.ck('activation needs approval first', pg_temp.raises(format('select public.nrr_followup_set_status(%L, ''activate'')', seq.id), 'activate a draft'));
  seq := public.nrr_followup_approve(seq.id, seq.version, public.nrr_followup_fingerprint(seq.id), false);
  perform pg_temp.ck('approved: 7 non-responders enrolled, not the responder', (select count(*) from public.nrr_followup_enrolments where sequence_id = seq.id) = 7
    and (pg_temp.enr(seq.id, k[2])).id is null);
  seq := public.nrr_followup_set_status(seq.id, 'activate');
  perform pg_temp.as_su();
  j := nrr_private.followup_origin_state(seq);
  perform pg_temp.ck('the individual campaign is a valid sent origin', (j ->> 'ok')::boolean, j::text);

  -- ------------------------------------------------------------ 3. Live dispatch is off; changes between approval and dispatch
  perform pg_temp.as_user(u_owner);
  perform pg_temp.ck('live dispatch switched off: a live claim is refused', pg_temp.raises(format('select public.nrr_followup_claim(%L, 1, ''e2e-live-off-01'', false)', (pg_temp.enr(seq.id, k[1])).id), 'not enabled'));
  perform pg_temp.as_su();
  perform pg_temp.ck('the scheduler claims nothing while switched off', public.nrr_followup_service_due(sec, 50) ->> 'reason' = 'disabled');
  update nrr_private.followup_config set dispatch_enabled = true;   -- this rolled-back test only
  insert into public.nrr_contact_suppressions (client_id, email, reason) values (ca, 'c3@e2e.test', 'unsubscribed');                       -- k3 unsubscribes
  update public.nrr_contacts set followups_stopped = true, followups_stopped_reason = 'SMS STOP' where id = k[4];                          -- k4 texted STOP
  update public.nrr_contacts set eligibility_status = 'ineligible', eligibility_reason = 'withdrawn_consent' where id = k[5];               -- k5 no longer eligible
  insert into public.nrr_campaigns (id, client_id, name, target_segment, subject, email_body) values (other, ca, 'Other campaign', 'All', 'S', 'B');
  insert into public.nrr_contact_touches (client_id, contact_id, channel, source_kind, source_id, status, touched_at) values (ca, k[6], 'email', 'email_campaign', other, 'sent', now() - interval '1 hour');
  update public.nrr_contacts set last_email_contact_at = now() - interval '1 hour' where id = k[6];                                         -- k6 in another campaign today
  perform pg_temp.ck('unsubscribe stops the enrolment at once', (pg_temp.enr(seq.id, k[3])).status = 'stopped');

  -- ------------------------------------------------------------ 4. Manual live run: each customer claimed by the owner
  perform pg_temp.as_user(u_owner);
  for i in 1..8 loop
    e := pg_temp.enr(seq.id, k[i]);
    continue when e.id is null or e.status not in ('pending', 'due');
    j := public.nrr_followup_claim(e.id, 1, 'e2e-claim-' || i || '-aaaaaa', false);
    perform pg_temp.ck(format('claim customer %s', i), case i
      when 4 then j ->> 'status' = 'not_sent' and j ->> 'action' = 'stop'
      -- 20270104120000 explains the channel; the previous functions (rollback rehearsal) give the protection code.
      when 5 then j ->> 'status' = 'not_sent' and j ->> 'action' = 'stop' and j ->> 'reason' ~ '^Not eligible for email \(no recorded email marketing permission\)|not_eligible'
      when 6 then j ->> 'status' = 'not_sent' and j ->> 'action' = 'hold' and j ->> 'reason' ~ 'cooldown|Not currently allowed|protection'
      else j ->> 'status' = 'claimed' end, j::text);
    if i = 1 then att := (j ->> 'attempt_id')::uuid; elsif i = 7 then att2 := (j ->> 'attempt_id')::uuid; end if;
  end loop;
  perform pg_temp.ck('the same click again is the same claim (no duplicate)', (public.nrr_followup_claim((pg_temp.enr(seq.id, k[1])).id, 1, 'e2e-claim-1-aaaaaa', false) ->> 'duplicate')::boolean);
  perform pg_temp.ck('a second claim of the same step is refused', pg_temp.raises(format('select public.nrr_followup_claim(%L, 1, ''e2e-claim-1-bbbbbb'', false)', (pg_temp.enr(seq.id, k[1])).id), 'already attempted'));
  perform pg_temp.as_su();

  -- ------------------------------------------------------------ 5. Dispatch and outcomes
  j := public.nrr_followup_dispatch_begin(sec, att, null);
  perform pg_temp.ck('dispatch: one recipient, personalised from verified facts', j ->> 'status' = 'ready' and j ->> 'to' = 'c1@e2e.test' and j ->> 'client_id' = ca::text
    and j -> 'personalisation' ->> 'first_name' = 'Ailsa' and j -> 'personalisation' -> 'history' ->> 'description' = 'Annual boiler service', j::text);
  perform pg_temp.ck('dispatch begin is one-shot (a repeated run can''t send twice)', public.nrr_followup_dispatch_begin(sec, att, null) ->> 'status' = 'unchanged');
  j := public.nrr_service_reply_routing(sec, ca, null, (select sequence_id from public.nrr_followup_attempts where id = att));
  perform pg_temp.ck('routing for the follow-up: the origin campaign''s reference', j ->> 'reply_ref' = (select reply_ref from public.nrr_campaigns where id = camp), j::text);
  perform public.nrr_followup_dispatch_finish(sec, att, 'accepted', '<fu-1@brevo>', null);
  e := pg_temp.enr(seq.id, k[1]);
  -- New sequences time each step from the original send: step 2 (day 7) is due 7 days after the original, not after step 1.
  perform pg_temp.ck('accepted: step 2 scheduled from the original send, touch recorded', e.next_step = 2 and e.status = 'pending'
    and e.next_due_at = (select sent_at from public.nrr_campaigns where id = camp) + interval '7 days'
    and exists (select 1 from public.nrr_contact_touches where source_kind = 'followup_step' and source_id = att));
  perform pg_temp.ck('a late second result changes nothing', public.nrr_followup_dispatch_finish(sec, att, 'failed', null, 'late') ->> 'status' = 'unchanged');
  -- Provider timeout for customer 7 -> uncertain, held, never retried.
  perform public.nrr_followup_dispatch_begin(sec, att2, null);
  perform public.nrr_followup_dispatch_finish(sec, att2, 'uncertain', null, 'Brevo didn''t answer in time.');
  e := pg_temp.enr(seq.id, k[7]);
  perform pg_temp.ck('timeout: uncertain and held, never retried automatically', e.status = 'held' and e.held_reason ~ 'never retried'
    and (select status from public.nrr_followup_attempts where id = att2) = 'uncertain');
  -- Provider error for customer 8 -> failed, held for review.
  att2 := (select id from public.nrr_followup_attempts where contact_id = k[8] and sequence_id = seq.id);
  perform public.nrr_followup_dispatch_begin(sec, att2, null);
  perform public.nrr_followup_dispatch_finish(sec, att2, 'failed', null, 'Brevo rejected the request');
  perform pg_temp.ck('provider error: failed and held for review', (pg_temp.enr(seq.id, k[8])).status = 'held');
  perform pg_temp.as_user(u_owner);
  perform pg_temp.ck('failed or uncertain steps can''t be claimed again', pg_temp.raises(format('select public.nrr_followup_claim(%L, 1, ''e2e-retry-7-aaaaaa'', false)', (pg_temp.enr(seq.id, k[7])).id), 'not due|already attempted'));
  perform pg_temp.as_su();

  -- ------------------------------------------------------------ 6. Response after the first follow-up stops step 2
  insert into public.nrr_replies (client_id, contact_id, campaign_name, reply_text, category, summary, recommended_action, channel, received_at, classification)
  values (ca, k[1], 'Service follow-up', 'Next Tuesday works', 'interested', 'R', 'R', 'email', now(), 'appointment_requested');
  perform pg_temp.ck('a reply after the first follow-up stops the next one', (pg_temp.enr(seq.id, k[1])).status = 'stopped');
  update public.nrr_followup_enrolments set status = 'pending', stop_reason = null, next_due_at = now() - interval '1 minute' where sequence_id = seq.id and contact_id = k[1];
  perform pg_temp.as_user(u_owner);
  j := public.nrr_followup_claim((pg_temp.enr(seq.id, k[1])).id, 2, 'e2e-step2-1-aaaaaa', false);
  perform pg_temp.ck('...and the final check stops it again even if it were due', j ->> 'status' = 'not_sent' and j ->> 'reason' = 'Customer responded', j::text);
  perform pg_temp.as_su();

  -- ------------------------------------------------------------ 7. Emergency stop, quiet hours, frequency gap
  e := pg_temp.enr(seq.id, k[6]);
  update public.nrr_integration_controls set paused = true, reason = 'drill' where key = 'followups';
  perform pg_temp.ck('emergency stop: the scheduler claims nothing', public.nrr_followup_service_due(sec, 50) ->> 'reason' = 'disabled');
  j := nrr_private.followup_check(e, now());
  perform pg_temp.ck('emergency stop: every step waits', j ->> 'action' = 'wait' and j ->> 'reason' ~ 'paused', j::text);
  update public.nrr_integration_controls set paused = false, reason = null where key = 'followups';
  update public.nrr_contacts set last_email_contact_at = now() - interval '3 days' where id = k[6];
  delete from public.nrr_contact_touches where source_id = other;
  -- Ten minutes into the sequence's quiet window (UK time), today or tomorrow.
  j := nrr_private.followup_check(e, ((date_trunc('hour', now() at time zone 'Europe/London') + interval '2 hours 10 minutes') at time zone 'Europe/London'));
  perform pg_temp.ck('quiet hours: the step waits', j ->> 'action' = 'wait' and j ->> 'reason' = 'UK quiet hours', j::text);
  insert into public.nrr_followup_attempts (enrolment_id, sequence_id, client_id, contact_id, step_no, channel, claim_key, status, claimed_at)
    values (e.id, seq.id, ca, k[6], 0, 'email', 'e2e-gap-6-aaaaaaaa', 'accepted', now() - interval '2 hours');
  j := nrr_private.followup_check(e, now());
  perform pg_temp.ck('frequency: too soon after the previous follow-up holds', j ->> 'action' = 'hold' and j ->> 'reason' ~ 'Too soon', j::text);
  delete from public.nrr_followup_attempts where claim_key = 'e2e-gap-6-aaaaaaaa';

  -- ------------------------------------------------------------ 8. Automatic mode and repeated scheduler runs
  update public.nrr_followup_enrolments set status = 'due', held_reason = null, next_due_at = now() - interval '1 minute' where id = e.id;
  update nrr_private.followup_config set auto_mode_enabled = true;   -- this rolled-back test only
  j := public.nrr_followup_service_due(sec, 50);
  perform pg_temp.ck('manual sequence: the scheduler never claims it, even with automatic mode on', jsonb_array_length(j -> 'claimed') = 0
    and not exists (select 1 from public.nrr_followup_attempts where enrolment_id = e.id), j::text);
  -- (Test shortcut: an automatic sequence, as if approved in automatic mode.)
  update public.nrr_followup_sequences set mode = 'auto' where id = seq.id;
  j := public.nrr_followup_service_due(sec, 50);
  perform pg_temp.ck('automatic mode: the scheduler claims the due step once', jsonb_array_length(j -> 'claimed') = 1
    and (select count(*) from public.nrr_followup_attempts where enrolment_id = e.id and step_no = 1) = 1, j::text);
  j := public.nrr_followup_service_due(sec, 50);
  perform pg_temp.ck('a repeated scheduler run claims nothing new (no duplicates)', jsonb_array_length(j -> 'claimed') = 0
    and (select count(*) from public.nrr_followup_attempts where enrolment_id = e.id) = 1, j::text);
  perform pg_temp.ck('the claimed step is listed for the dispatcher', public.nrr_followup_service_pending(sec, 50) ? (j -> 'claimed' ->> 0) or
    public.nrr_followup_service_pending(sec, 50)::text ~ (select id::text from public.nrr_followup_attempts where enrolment_id = e.id));
  j := public.nrr_worker_begin(sec, 'followup_dispatch', gen_random_uuid(), 'schedule');
  perform pg_temp.ck('one worker at a time: the first holds the lease', (j ->> 'acquired')::boolean, j::text);
  perform pg_temp.ck('...and an overlapping run is skipped', not (public.nrr_worker_begin(sec, 'followup_dispatch', gen_random_uuid(), 'schedule') ->> 'acquired')::boolean);
  update nrr_private.followup_config set dispatch_enabled = false, auto_mode_enabled = false;

  -- Client isolation: client B's customer with the same address was never enrolled or contacted.
  perform pg_temp.ck('client B untouched', not exists (select 1 from public.nrr_followup_enrolments where contact_id = kb)
    and not exists (select 1 from public.nrr_contact_touches where contact_id = kb));

  select count(*) filter (where t.ok), count(*) filter (where not t.ok), coalesce(string_agg(' FAIL[' || t.name || coalesce(' ' || t.detail, '') || ']', '') filter (where not t.ok), '')
    into passed, failed, report from t_results t;
  raise exception 'NRR_RLS_REPORT passed=% failed=% %', passed, failed, report;
end;
$test$;
