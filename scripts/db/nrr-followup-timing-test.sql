-- =============================================================================
-- Follow-up corrections (20270103120000): an approved sequence right after its
-- original campaign; Day 4 / Day 8 timing from the original send; own-campaign
-- cooldown vs unrelated messages; the client's contact policy; stops and races
-- (reply, unsubscribe, SMS STOP, suppression, reply during dispatch); quiet
-- hours; scheduler repeats; existing sequences unchanged; client isolation.
-- "Day N" is simulated by moving this test's FICTIONAL history back in time.
-- Ends with NRR_RLS_REPORT (rolled back). LOCAL only.
-- =============================================================================
create temp table if not exists t_results (name text, ok boolean, detail text);
grant all on t_results to public;
create or replace function pg_temp.ck(p_name text, p_ok boolean, p_detail text default null) returns void language sql as $$ insert into t_results values (p_name, coalesce(p_ok, false), p_detail); $$;
create or replace function pg_temp.as_user(p uuid) returns void language plpgsql as $$ begin perform set_config('request.jwt.claim.sub', p::text, true); execute 'set local role authenticated'; end $$;
create or replace function pg_temp.as_su() returns void language plpgsql as $$ begin execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true); end $$;
create or replace function pg_temp.raises(q text, pat text) returns boolean language plpgsql as $$ begin execute q; return false; exception when others then return sqlerrm ~* pat; end $$;
create or replace function pg_temp.enr(p_seq uuid, p_contact uuid) returns public.nrr_followup_enrolments language sql as $$ select * from public.nrr_followup_enrolments where sequence_id = p_seq and contact_id = p_contact $$;
-- Move one client's whole recorded history back by p (as if that much time had passed).
create or replace function pg_temp.age(p_client uuid, p interval) returns void language plpgsql as $$
begin
  update public.nrr_campaigns set sent_at = sent_at - p where client_id = p_client and sent_at is not null;
  update public.nrr_campaign_recipient_sends set finished_at = finished_at - p, claimed_at = claimed_at - p where client_id = p_client;
  update public.nrr_contact_touches set touched_at = touched_at - p where client_id = p_client;
  update public.nrr_contacts set last_email_contact_at = last_email_contact_at - p, last_sms_contact_at = last_sms_contact_at - p where client_id = p_client;
  update public.nrr_followup_attempts set claimed_at = claimed_at - p, outcome_at = outcome_at - p, dispatch_started_at = dispatch_started_at - p where client_id = p_client;
  update public.nrr_followup_enrolments set next_due_at = next_due_at - p where client_id = p_client;
  update public.nrr_replies set received_at = received_at - p, created_at = created_at - p where client_id = p_client;
end $$;
-- A time of day outside the sequences' quiet hours, so the clock never matters (quiet hours are tested separately).
create or replace function pg_temp.quiet() returns jsonb language sql as $$
  select jsonb_build_object('quiet_start_hour', (extract(hour from now() at time zone 'Europe/London')::int + 2) % 24, 'quiet_end_hour', (extract(hour from now() at time zone 'Europe/London')::int + 3) % 24) $$;

do $test$
declare
  sec text := 'followup-timing-secret-0123456789abcdefgh';
  u uuid := gen_random_uuid(); ca uuid := gen_random_uuid(); cb uuid := gen_random_uuid();
  k uuid[] := array[gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid()];
  names text[] := array['Ailsa', 'Bruce', 'Callum', 'Dora', 'Euan', 'Fiona', 'Gregor', 'Heather', 'Iona', 'Jamie'];
  kb uuid := gen_random_uuid(); seg uuid := gen_random_uuid(); segb uuid := gen_random_uuid(); camp uuid := gen_random_uuid(); campb uuid := gen_random_uuid();
  other uuid := gen_random_uuid(); legacy uuid; fp text := repeat('f', 64); j jsonb; r record; seq public.nrr_followup_sequences; e public.nrr_followup_enrolments;
  a1 uuid; a2 uuid; i int; v_sent timestamptz;
  steps jsonb := '[{"step_no":1,"channel":"email","delay_days":4,"subject":"Following up from {{business_name}}","body":"Hi {{first_name}},\n\nJust following up on my last email. As {{history_sentence}}, we wanted to check whether you''d like us to help again.\n\nKind regards,\n{{business_name}}","sender_identity":"Clyde Boilers <office@clyde.test>"},
                   {"step_no":2,"channel":"email","delay_days":8,"subject":"One last check from {{business_name}}","body":"Hi {{first_name}},\n\nOne last quick check about {{previous_service}}. Just reply if you''d like us to arrange it.\n\nKind regards,\n{{business_name}}","sender_identity":"Clyde Boilers <office@clyde.test>"}]';
  passed int; failed int; report text;
begin
  insert into auth.users (id, email, email_confirmed_at) values (u, 'nrr-timing-owner@nexai.test', now());
  perform nrr_private.grant_staff('nrr-timing-owner@nexai.test', 'owner', 'Timing Owner');
  insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status, sender_name, sender_email) values
    (ca, 'Clyde Boilers', 'Heating', 'Office', 'office@clyde.test', 10, 'active', 'Clyde Boilers', 'office@clyde.test'),
    (cb, 'Kelvin Sparks', 'Electrical', 'Office', 'office@kelvin.test', 10, 'active', 'Kelvin Sparks', 'office@kelvin.test');
  for i in 1..10 loop
    insert into public.nrr_contacts (id, client_id, email, first_name, last_completed_service, last_service_date, mobile_e164, sms_eligibility_status)
    values (k[i], ca, format('t%s@timing.test', i), names[i], 'Annual boiler service', '2026-01-10', format('+4477009000%s', lpad(i::text, 2, '0')), 'verified_eligible');
  end loop;
  insert into public.nrr_contacts (id, client_id, email, first_name, last_completed_service, last_service_date) values (kb, cb, 't1@timing.test', 'Bee', 'Rewire', '2026-02-01');
  update public.nrr_contacts set eligibility_status = 'verified_eligible', eligibility_reason = 'documented_consent', last_email_contact_at = null where client_id in (ca, cb);
  -- The defaults every client gets: 14-day email cooldown, 3-day recent-contact rule, no frequency limits.
  delete from public.nrr_intel_settings where client_id in (ca, cb);
  update nrr_private.integration_config set secret_sha256 = encode(sha256(convert_to(sec, 'UTF8')), 'hex');
  insert into public.nrr_segments (id, client_id, name, kind, rule) values (seg, ca, 'Timing all', 'membership', '{"source":"test"}'), (segb, cb, 'B all', 'membership', '{"source":"test"}');
  insert into public.nrr_segment_members (segment_id, client_id, contact_id) select seg, ca, x from unnest(k) x;
  insert into public.nrr_segment_members (segment_id, client_id, contact_id) values (segb, cb, kb);
  insert into public.nrr_campaigns (id, client_id, name, target_segment, subject, email_body, segment_id, personalisation_basis) values
    (camp, ca, 'Service reminder', 'All', 'Your boiler service', 'Hi {{first_name}}, {{history_sentence}}. Shall we book this year''s?', seg, 'completed_service'),
    (campb, cb, 'B reminder', 'All', 'Your rewire', 'Hi {{first_name}}, {{history_sentence}}. Anything else?', segb, 'completed_service');

  -- ------------------------------------------------------------ The original campaign (Day 0), individually personalised
  update nrr_private.personal_email_config set enabled = true;
  perform pg_temp.as_user(u);
  perform public.nrr_set_delivery_mode(camp, 'individual_personalised');
  perform public.nrr_personal_email_approve(camp, fp, 10);
  perform public.nrr_set_delivery_mode(campb, 'individual_personalised');
  perform public.nrr_personal_email_approve(campb, fp, 1);
  for r in select x ->> 'send_id' sid from jsonb_array_elements(public.nrr_personal_email_claim(camp, fp, 10) -> 'claimed') x union all
           select x ->> 'send_id' from jsonb_array_elements(public.nrr_personal_email_claim(campb, fp, 10) -> 'claimed') x loop
    perform public.nrr_personal_email_finish(r.sid::uuid, 'accepted', '<t-' || r.sid || '@brevo>', repeat('a', 64), 'contact:x', null);
  end loop;
  perform pg_temp.as_su();
  update nrr_private.personal_email_config set enabled = false;
  select sent_at into v_sent from public.nrr_campaigns where id = camp;
  perform pg_temp.ck('Day 0: the original campaign was sent to all 10', (select send_status = 'sent' and recipient_count = 10 from public.nrr_campaigns where id = camp));
  j := (select jsonb_agg(x) from nrr_private.contact_protections(ca, k[1], camp) x);
  perform pg_temp.ck('unchanged for campaigns: the customer is in the 14-day email cooldown', not (j -> 0 ->> 'email_ok')::boolean and j::text ~ 'email_cooldown', j::text);

  -- ------------------------------------------------------------ Prepared immediately after the send
  -- k7 was emailed by an UNRELATED campaign an hour before: a genuine conflict that must still apply.
  insert into public.nrr_campaigns (id, client_id, name, target_segment, subject, email_body) values (other, ca, 'Unrelated campaign', 'All', 'S', 'B');
  insert into public.nrr_contact_touches (client_id, contact_id, channel, source_kind, source_id, status, touched_at) values (ca, k[7], 'email', 'email_campaign', other, 'sent', now() - interval '1 hour');
  perform pg_temp.as_user(u);
  seq := public.nrr_followup_sequence_save(null, ca, 'Day 4 and Day 8', 'email_campaign', camp, pg_temp.quiet(), steps);
  perform pg_temp.ck('new sequences are timed from the original send', seq.settings ->> 'timing' = 'from_original' and (seq.settings ->> 'max_attempts')::int = 2, seq.settings::text);
  j := public.nrr_followup_audience(seq.id);
  perform pg_temp.ck('right after the send: all 10 eligible (the campaign''s own email no longer blocks its follow-ups)', (j ->> 'eligible')::int = 10 and (j ->> 'excluded')::int = 0, j::text);
  perform pg_temp.ck('...one of them is temporarily held by the unrelated campaign''s cooldown, with the date it ends', (j ->> 'held')::int = 1
    and exists (select 1 from jsonb_array_elements(j -> 'rows') x where x ->> 'contact_id' = k[7]::text and x ->> 'reason' ~ '^Temporarily held: Emailed by another campaign or message in the last 14 days \(until '), j::text);
  perform pg_temp.ck('policy: 3 messages, no client limit, fine', (j -> 'policy' ->> 'ok')::boolean and (j -> 'policy' ->> 'messages_30_days')::int = 3 and j -> 'policy' -> 'step_days' = '[4, 8]', (j -> 'policy')::text);
  seq := public.nrr_followup_approve(seq.id, seq.version, public.nrr_followup_fingerprint(seq.id), false);
  seq := public.nrr_followup_set_status(seq.id, 'activate');
  e := pg_temp.enr(seq.id, k[1]);
  perform pg_temp.ck('enrolled at once; step 1 due on Day 4 after the original send', (select count(*) from public.nrr_followup_enrolments where sequence_id = seq.id) = 10
    and e.next_step = 1 and e.next_due_at = v_sent + interval '4 days', e.next_due_at::text);
  perform pg_temp.as_su();
  update nrr_private.followup_config set dispatch_enabled = true;   -- this rolled-back test only
  perform pg_temp.as_user(u);
  perform pg_temp.ck('Day 0: nothing is dispatchable before its due date', pg_temp.raises(format('select public.nrr_followup_claim(%L, 1, ''tm-early-1-aaaaaa'', false)', e.id), 'not due'));

  -- ------------------------------------------------------------ Day 3: still not due
  perform pg_temp.as_su();
  perform pg_temp.age(ca, interval '3 days');
  perform pg_temp.as_user(u);
  perform pg_temp.ck('Day 3: step 1 still not due', pg_temp.raises(format('select public.nrr_followup_claim(%L, 1, ''tm-day3-1-aaaaaa'', false)', e.id), 'not due'));
  -- Between approval and Day 4: a reply, an email unsubscribe, an SMS STOP, a suppression, becoming ineligible.
  perform pg_temp.as_su();
  insert into public.nrr_replies (client_id, contact_id, campaign_id, campaign_name, reply_text, category, summary, recommended_action, channel, received_at, classification)
    values (ca, k[2], camp, 'Service reminder', 'Yes please', 'interested', 'R', 'R', 'email', now(), 'appointment_requested');
  insert into public.nrr_replies (client_id, contact_id, campaign_name, reply_text, category, summary, recommended_action, channel, received_at, classification)
    values (ca, k[8], 'Service reminder', 'Can you call me?', 'interested', 'R', 'R', 'sms', now(), 'callback_requested');
  insert into public.nrr_contact_suppressions (client_id, email, reason) values (ca, 't3@timing.test', 'unsubscribed');
  update public.nrr_contacts set followups_stopped = true, followups_stopped_reason = 'SMS STOP' where id = k[4];
  update public.nrr_contacts set eligibility_status = 'ineligible', eligibility_reason = 'withdrawn_consent' where id = k[5];
  perform pg_temp.ck('a reply by email stops both follow-ups', (pg_temp.enr(seq.id, k[2])).status = 'stopped');
  perform pg_temp.ck('a reply by SMS stops both follow-ups', (pg_temp.enr(seq.id, k[8])).status = 'stopped');
  perform pg_temp.ck('an email unsubscribe stops both follow-ups', (pg_temp.enr(seq.id, k[3])).status = 'stopped');

  -- ------------------------------------------------------------ Day 4: step 1
  perform pg_temp.age(ca, interval '1 day 1 hour');
  perform pg_temp.as_user(u);
  j := public.nrr_followup_evaluate(seq.id, false);
  perform pg_temp.as_su();
  perform pg_temp.ck('Day 4: evaluation marks the non-responders due', (pg_temp.enr(seq.id, k[1])).status = 'due' and (pg_temp.enr(seq.id, k[6])).status = 'due', (j -> 'counts')::text);
  perform pg_temp.ck('Day 4: SMS STOP (follow-ups stopped) and the ineligible customer are stopped', (pg_temp.enr(seq.id, k[4])).status = 'stopped' and (pg_temp.enr(seq.id, k[5])).status = 'stopped');
  perform pg_temp.ck('Day 4: the unrelated campaign''s cooldown still holds its customer', (pg_temp.enr(seq.id, k[7])).status = 'held' and (pg_temp.enr(seq.id, k[7])).held_reason ~ 'cooldown', (pg_temp.enr(seq.id, k[7])).held_reason);
  perform pg_temp.as_user(u);
  j := public.nrr_followup_claim((pg_temp.enr(seq.id, k[1])).id, 1, 'tm-day4-1-aaaaaa', false);
  perform pg_temp.ck('Day 4: step 1 claimed (own campaign''s cooldown doesn''t block)', j ->> 'status' = 'claimed', j::text);
  a1 := (j ->> 'attempt_id')::uuid;
  perform pg_temp.ck('concurrent or repeated claim of the same step is refused', pg_temp.raises(format('select public.nrr_followup_claim(%L, 1, ''tm-day4-1-bbbbbb'', false)', (pg_temp.enr(seq.id, k[1])).id), 'already attempted'));
  perform pg_temp.as_su();
  j := public.nrr_followup_dispatch_begin(sec, a1, null);
  perform pg_temp.ck('dispatch: the client''s registered sender and the customer''s recorded service', j ->> 'status' = 'ready' and j ->> 'sender_email' = 'office@clyde.test' and j ->> 'sender_name' = 'Clyde Boilers'
    and j -> 'personalisation' -> 'history' ->> 'description' = 'Annual boiler service' and j ->> 'campaign_id' = camp::text, j::text);
  perform public.nrr_followup_dispatch_finish(sec, a1, 'accepted', '<tm-1@brevo>', null);
  e := pg_temp.enr(seq.id, k[1]);
  perform pg_temp.ck('after step 1: the final follow-up is due on Day 8 after the original send', e.next_step = 2 and e.status = 'pending'
    and e.next_due_at = (select sent_at from public.nrr_campaigns where id = camp) + interval '8 days', e.next_due_at::text);
  perform pg_temp.as_user(u);
  perform pg_temp.ck('Day 4: no second follow-up before Day 8', pg_temp.raises(format('select public.nrr_followup_claim(%L, 2, ''tm-day4-2-aaaaaa'', false)', e.id), 'not due'));
  -- Customer 6: a reply arrives WHILE the step is with the provider: the stop is kept, the final step never goes.
  j := public.nrr_followup_claim((pg_temp.enr(seq.id, k[6])).id, 1, 'tm-day4-6-aaaaaa', false);
  a2 := (j ->> 'attempt_id')::uuid;
  perform pg_temp.as_su();
  perform public.nrr_followup_dispatch_begin(sec, a2, null);
  insert into public.nrr_replies (client_id, contact_id, campaign_name, reply_text, category, summary, recommended_action, channel, received_at, classification)
    values (ca, k[6], 'Day 4 and Day 8', 'Thanks, booked', 'interested', 'R', 'R', 'email', now(), 'appointment_requested');
  perform public.nrr_followup_dispatch_finish(sec, a2, 'accepted', '<tm-6@brevo>', null);
  e := pg_temp.enr(seq.id, k[6]);
  perform pg_temp.ck('reply during dispatch: the email is recorded as accepted, and the stop is kept', e.status = 'stopped' and e.stop_reason ~ 'responded'
    and (select status from public.nrr_followup_attempts where id = a2) = 'accepted', e.status || ' ' || coalesce(e.stop_reason, ''));
  -- Customer 9: claimed, then unsubscribes before the final dispatch decision: not sent, and not revived.
  perform pg_temp.as_user(u);
  j := public.nrr_followup_claim((pg_temp.enr(seq.id, k[9])).id, 1, 'tm-day4-9-aaaaaa', false);
  a2 := (j ->> 'attempt_id')::uuid;
  perform pg_temp.as_su();
  insert into public.nrr_contact_suppressions (client_id, email, reason) values (ca, 't9@timing.test', 'unsubscribed');
  j := public.nrr_followup_dispatch_begin(sec, a2, null);
  perform pg_temp.ck('unsubscribe between claim and dispatch: blocked, never sent, stays stopped', j ->> 'status' = 'blocked'
    and (select status from public.nrr_followup_attempts where id = a2) = 'withdrawn' and (pg_temp.enr(seq.id, k[9])).status = 'stopped', j::text);
  -- Customer 10: Brevo times out: uncertain, held, never retried.
  perform pg_temp.as_user(u);
  a2 := (public.nrr_followup_claim((pg_temp.enr(seq.id, k[10])).id, 1, 'tm-day4-10-aaaaa', false) ->> 'attempt_id')::uuid;
  perform pg_temp.as_su();
  perform public.nrr_followup_dispatch_begin(sec, a2, null);
  perform public.nrr_followup_dispatch_finish(sec, a2, 'uncertain', null, 'timeout');
  perform pg_temp.ck('timeout: uncertain and held; the scheduler never retries it', (pg_temp.enr(seq.id, k[10])).status = 'held'
    and jsonb_array_length(public.nrr_followup_service_due(sec, 50) -> 'claimed') = 0);

  -- ------------------------------------------------------------ Day 8: the final follow-up, then nothing more
  perform pg_temp.age(ca, interval '4 days');
  -- Quiet hours: due, but in the quiet window it waits (stays pending, not held) for the next permitted time.
  e := pg_temp.enr(seq.id, k[1]);
  j := nrr_private.followup_check(e, ((date_trunc('hour', now() at time zone 'Europe/London') + interval '2 hours 10 minutes') at time zone 'Europe/London'));
  perform pg_temp.ck('Day 8 in quiet hours: the step waits for the next permitted window', j ->> 'action' = 'wait' and j ->> 'reason' = 'UK quiet hours', j::text);
  perform pg_temp.as_user(u);
  j := public.nrr_followup_claim(e.id, 2, 'tm-day8-1-aaaaaa', false);
  perform pg_temp.ck('Day 8: the final follow-up is claimable (own step 1 four days ago doesn''t block)', j ->> 'status' = 'claimed', j::text);
  a2 := (j ->> 'attempt_id')::uuid;
  perform pg_temp.as_su();
  perform public.nrr_followup_dispatch_begin(sec, a2, null);
  perform public.nrr_followup_dispatch_finish(sec, a2, 'accepted', '<tm-1b@brevo>', null);
  e := pg_temp.enr(seq.id, k[1]);
  perform pg_temp.ck('after the final follow-up: completed, no further attempts', e.status = 'completed' and e.next_step = 3
    and (select count(*) from public.nrr_followup_attempts where enrolment_id = e.id) = 2);
  perform pg_temp.as_user(u);
  perform pg_temp.ck('...and nothing more can be claimed', pg_temp.raises(format('select public.nrr_followup_claim(%L, 3, ''tm-day8-3-aaaaaa'', false)', e.id), 'not due|not the next'));
  perform pg_temp.as_su();
  -- The unrelated campaign emailed k7 about 8 days ago: its 14-day cooldown still holds k7 on Day 8.
  j := nrr_private.followup_check(pg_temp.enr(seq.id, k[7]), now());
  perform pg_temp.ck('Day 8: the unrelated 14-day cooldown is still enforced', j ->> 'action' = 'hold', j::text);
  -- Another client's customer with the same email was never enrolled or held.
  perform pg_temp.ck('client isolation: client B untouched', not exists (select 1 from public.nrr_followup_enrolments where contact_id = kb)
    and not exists (select 1 from public.nrr_followup_attempts where contact_id = kb));

  -- ------------------------------------------------------------ The client's contact policy
  insert into public.nrr_intel_settings (client_id, max_contacts_30_days) values (ca, 2)
    on conflict (client_id) do update set max_contacts_30_days = 2;
  perform pg_temp.as_user(u);
  seq := public.nrr_followup_sequence_save(null, ca, 'Too many', 'email_campaign', camp, pg_temp.quiet(), steps);
  j := public.nrr_followup_audience(seq.id);
  perform pg_temp.ck('policy explained before approval: 3 messages vs a limit of 2', not (j -> 'policy' ->> 'ok')::boolean
    and j -> 'policy' -> 'problems' ->> 0 ~ 'at most 2 messages to a customer in 30 days, and this sequence sends 3', (j -> 'policy')::text);
  perform pg_temp.ck('...and approval is refused, not overridden', pg_temp.raises(format('select public.nrr_followup_approve(%L, %s, %L, false)', seq.id, seq.version, public.nrr_followup_fingerprint(seq.id)), 'at most 2 messages'));
  perform pg_temp.as_su();
  update public.nrr_intel_settings set max_contacts_30_days = 3 where client_id = ca;
  -- At dispatch time the limit counts everything sent: k1 has had the original and both follow-ups (3 of 3).
  j := (select jsonb_agg(x) from nrr_private.contact_protections(ca, k[1], camp, (select sequence_id from public.nrr_followup_enrolments where contact_id = k[1] limit 1)) x);
  perform pg_temp.ck('frequency: the original and both follow-ups count towards the limit (3 of 3 used)', (j -> 0 ->> 'blocked')::boolean and j::text ~ 'frequency_limit', j::text);
  perform pg_temp.as_user(u);
  seq := public.nrr_followup_sequence_save(null, ca, 'Late', 'email_campaign', camp, '{"expiry_days": 7}'::jsonb, steps);
  j := public.nrr_followup_audience(seq.id);
  perform pg_temp.ck('a step after the sequence window (stops on day 7) is explained and can''t be approved', not (j -> 'policy' ->> 'ok')::boolean
    and j -> 'policy' -> 'problems' ->> 0 ~ 'Step 2 is due on day 8, but the sequence stops on day 7', (j -> 'policy')::text);
  perform pg_temp.ck('steps must come in order (Day 8 then Day 4 refused)', pg_temp.raises(format(
    'select public.nrr_followup_sequence_save(null, %L, ''Backwards'', ''email_campaign'', %L, null, %L::jsonb)', ca, camp,
    '[{"step_no":1,"channel":"email","delay_days":8,"subject":"Hello there","body":"Hi {{first_name}}, {{history_sentence}}.","sender_identity":"office@clyde.test"},{"step_no":2,"channel":"email","delay_days":4,"subject":"Hello again","body":"Hi {{first_name}}, about {{previous_service}}.","sender_identity":"office@clyde.test"}]'), 'due later than the one before'));

  -- ------------------------------------------------------------ Existing sequences keep their timing
  perform pg_temp.as_su();
  insert into public.nrr_followup_sequences (client_id, name, origin_kind, origin_campaign_id, created_by) values (ca, 'Older sequence', 'email_campaign', camp, u) returning id into legacy;
  perform pg_temp.ck('an existing sequence has no new timing (each step after the previous one)', (select settings ->> 'timing' from public.nrr_followup_sequences where id = legacy) is null
    and (select nrr_private.followup_policy(legacy) ->> 'timing') = 'after_previous');
  perform pg_temp.as_user(u);
  perform public.nrr_followup_sequence_save(legacy, ca, 'Older sequence', 'email_campaign', camp, null, steps);
  perform pg_temp.ck('...editing it doesn''t silently change it', (select settings ->> 'timing' from public.nrr_followup_sequences where id = legacy) is null);
  perform pg_temp.as_su();

  -- ------------------------------------------------------------ Scheduler: automatic mode, repeated runs, emergency stop
  update nrr_private.followup_config set auto_mode_enabled = true;
  update public.nrr_followup_sequences set mode = 'auto' where id = (select sequence_id from public.nrr_followup_enrolments where contact_id = k[1] limit 1);
  update public.nrr_intel_settings set max_contacts_30_days = null where client_id = ca;
  perform pg_temp.age(ca, interval '7 days');   -- k7's unrelated cooldown has now ended (over 14 days)
  update public.nrr_integration_controls set paused = true, reason = 'drill' where key = 'followups';
  perform pg_temp.ck('emergency stop: the scheduler claims nothing', public.nrr_followup_service_due(sec, 50) ->> 'reason' = 'disabled');
  update public.nrr_integration_controls set paused = false, reason = null where key = 'followups';
  j := public.nrr_followup_service_due(sec, 50);
  perform pg_temp.ck('the scheduler rechecks a held customer once the other cooldown ends, and claims their step once', jsonb_array_length(j -> 'claimed') = 1
    and exists (select 1 from public.nrr_followup_attempts where contact_id = k[7] and step_no = 1 and status = 'claimed')
    and exists (select 1 from public.nrr_followup_enrolments where contact_id = k[7] and status = 'due' and held_reason is null), j::text);
  j := public.nrr_followup_service_due(sec, 50);
  perform pg_temp.ck('a repeated scheduler run claims nothing new', jsonb_array_length(j -> 'claimed') = 0 and (select count(*) from public.nrr_followup_attempts where contact_id = k[7]) = 1, j::text);
  perform pg_temp.ck('stopped and completed customers are never claimed', not exists (select 1 from public.nrr_followup_attempts where contact_id in (k[2], k[3], k[4], k[5], k[8])));
  update nrr_private.followup_config set dispatch_enabled = false, auto_mode_enabled = false;

  select count(*) filter (where t.ok), count(*) filter (where not t.ok), coalesce(string_agg(' FAIL[' || t.name || coalesce(' ' || t.detail, '') || ']', '') filter (where not t.ok), '')
    into passed, failed, report from t_results t;
  raise exception 'NRR_RLS_REPORT passed=% failed=% %', passed, failed, report;
end;
$test$;
