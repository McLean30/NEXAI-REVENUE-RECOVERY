-- =============================================================================
-- Follow-up strategies (20270104120000): email then SMS (Day 0 email, Day 4
-- email, Day 8 SMS) and SMS only (Day 0 SMS, Day 4 SMS). Channel-specific
-- permission (email never implies SMS), missing/invalid mobiles, replies on
-- either channel cancelling later steps, unsubscribe and STOP, unrelated
-- cooldowns, frequency limits counting both channels, provider allowance,
-- failures and uncertain outcomes, a reply during dispatch, handset delivery
-- reports, the once-daily scheduler in bounded batches, repeated runs and
-- client isolation. FICTIONAL data, simulated providers; "Day N" is simulated
-- by moving this test's history back in time. Ends with NRR_RLS_REPORT
-- (rolled back). LOCAL only.
-- =============================================================================
create temp table if not exists t_results (name text, ok boolean, detail text);
grant all on t_results to public;
create or replace function pg_temp.ck(p_name text, p_ok boolean, p_detail text default null) returns void language sql as $$ insert into t_results values (p_name, coalesce(p_ok, false), p_detail); $$;
create or replace function pg_temp.as_user(p uuid) returns void language plpgsql as $$ begin perform set_config('request.jwt.claim.sub', p::text, true); execute 'set local role authenticated'; end $$;
create or replace function pg_temp.as_su() returns void language plpgsql as $$ begin execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true); end $$;
create or replace function pg_temp.raises(q text, pat text) returns boolean language plpgsql as $$ begin execute q; return false; exception when others then return sqlerrm ~* pat; end $$;
create or replace function pg_temp.enr(p_seq uuid, p_contact uuid) returns public.nrr_followup_enrolments language sql as $$ select * from public.nrr_followup_enrolments where sequence_id = p_seq and contact_id = p_contact $$;
-- Move one client's recorded history back by p (as if that much time had passed).
create or replace function pg_temp.age(p_client uuid, p interval) returns void language plpgsql as $$
begin
  update public.nrr_campaigns set sent_at = sent_at - p, send_requested_at = send_requested_at - p where client_id = p_client and sent_at is not null;
  update public.nrr_contact_touches set touched_at = touched_at - p where client_id = p_client;
  update public.nrr_contacts set last_email_contact_at = last_email_contact_at - p, last_sms_contact_at = last_sms_contact_at - p where client_id = p_client;
  update public.nrr_sms_messages set created_at = created_at - p, status_at = status_at - p where client_id = p_client;
  update public.nrr_followup_attempts set claimed_at = claimed_at - p, outcome_at = outcome_at - p, dispatch_started_at = dispatch_started_at - p where client_id = p_client;
  update public.nrr_followup_enrolments set next_due_at = next_due_at - p where client_id = p_client;
  update public.nrr_replies set received_at = received_at - p, created_at = created_at - p where client_id = p_client;
end $$;
-- A time of day outside the sequences' quiet hours, so the clock never matters (quiet hours are tested in nrr-followup-timing-test).
create or replace function pg_temp.quiet() returns jsonb language sql as $$
  select jsonb_build_object('quiet_start_hour', (extract(hour from now() at time zone 'Europe/London')::int + 2) % 24, 'quiet_end_hour', (extract(hour from now() at time zone 'Europe/London')::int + 3) % 24) $$;
-- A fresh, healthy pre-send check for the fictional phone (the SMS dispatch needs one within 10 minutes).
create or replace function pg_temp.phone_ok(sec text) returns void language sql as $$
  select public.nrr_sms_record_presend(sec, 'st-phone-01', gen_random_uuid(), jsonb_build_object('device_id', 'st-phone-01', 'check_kind', 'pre_send', 'checked_at', now(),
    'last_seen', now() - interval '1 minute', 'online', true, 'sending_available', true, 'health_status', 'healthy', 'simulation_mode', false)); $$;

do $test$
declare
  sec text := 'followup-sms-strategy-secret-0123456789abc';
  u uuid := gen_random_uuid(); ca uuid := gen_random_uuid(); cb uuid := gen_random_uuid(); dev uuid := gen_random_uuid();
  k uuid[] := array[gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid()];
  names text[] := array['Ailsa', 'Bruce', 'Callum', 'Dora', 'Euan', 'Fiona', 'Gregor', 'Heather', 'Iona', 'Jamie'];
  sx uuid[] := array[gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid()];
  snames text[] := array['Kirsty', 'Lachlan', 'Morag', 'Niall', 'Orla', 'Peter'];
  kb uuid := gen_random_uuid(); camp uuid := gen_random_uuid(); smsc uuid := gen_random_uuid(); other_sms uuid := gen_random_uuid(); bat uuid := gen_random_uuid(); simbat uuid := gen_random_uuid();
  obat uuid := gen_random_uuid(); j jsonb; seq public.nrr_followup_sequences; sq2 public.nrr_followup_sequences; e public.nrr_followup_enrolments; a1 uuid; a2 uuid; i int; v_sent timestamptz; v_sent2 timestamptz;
  combined jsonb; bad_sms jsonb; sms_only jsonb; msg uuid;
  passed int; failed int; report text;
begin
  insert into auth.users (id, email, email_confirmed_at) values (u, 'nrr-smsstrat-owner@nexai.test', now());
  perform nrr_private.grant_staff('nrr-smsstrat-owner@nexai.test', 'owner', 'Strategy Owner');
  insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status, sender_name, sender_email) values
    (ca, 'Clyde Boilers', 'Heating', 'Office', 'office@clyde.test', 10, 'active', 'Clyde Boilers', 'office@clyde.test'),
    (cb, 'Kelvin Sparks', 'Electrical', 'Office', 'office@kelvin.test', 10, 'active', 'Kelvin Sparks', 'office@kelvin.test');
  -- Email-then-SMS customers: 1 both, 2 email only (has a mobile, no SMS permission), 3 no mobile, 4 an invalid number,
  -- 5 replies by email after Day 4, 6 replies by SMS on Day 1, 7 unsubscribes by email, 8 texted by another campaign,
  -- 9 sends STOP, 10 SMS permission only (never emailed, so never a recipient of the original email).
  for i in 1..10 loop
    insert into public.nrr_contacts (id, client_id, email, first_name, last_completed_service, last_service_date, mobile_e164, phone, sms_eligibility_status)
    values (k[i], ca, format('c%s@strat.test', i), names[i], 'Annual boiler service', '2026-01-10',
      case when i in (3, 4) then null else format('+4477009100%s', lpad(i::text, 2, '0')) end, case when i = 4 then '12345' end,
      case when i in (2, 3, 4) then 'unknown' else 'verified_eligible' end);
  end loop;
  update public.nrr_contacts set eligibility_status = 'verified_eligible', eligibility_reason = 'documented_consent', last_email_contact_at = null where client_id = ca and id <> k[10];
  -- SMS permission is recorded after import, with its consent evidence (new contacts always start as pending review).
  update public.nrr_contacts set sms_eligibility_status = 'verified_eligible', sms_consent_source = 'Fictional SMS opt-in', sms_consent_date = current_date - 60
  where id = any (array[k[1], k[5], k[6], k[7], k[8], k[9], k[10]]);
  -- SMS-only customers: 1 SMS permission only, 2 both, 3 text only accepted (not confirmed sent), 4 text failed, 5 simulated text, 6 sends STOP on Day 2.
  for i in 1..6 loop
    insert into public.nrr_contacts (id, client_id, email, first_name, last_completed_service, last_service_date, mobile_e164, sms_eligibility_status)
    values (sx[i], ca, case when i = 1 then null else format('s%s@strat.test', i) end, snames[i], 'Gas safety check', '2026-03-02', format('+4477009200%s', lpad(i::text, 2, '0')), 'verified_eligible');
  end loop;
  update public.nrr_contacts set eligibility_status = 'verified_eligible', eligibility_reason = 'documented_consent' where id = sx[2];
  update public.nrr_contacts set sms_eligibility_status = 'verified_eligible', sms_consent_source = 'Fictional SMS opt-in', sms_consent_date = current_date - 60 where id = any (sx);
  -- Another client with the same email and mobile as customer 1 (isolation).
  insert into public.nrr_contacts (id, client_id, email, first_name, last_completed_service, last_service_date, mobile_e164, sms_eligibility_status)
  values (kb, cb, 'c1@strat.test', 'Ailsa', 'Rewire', '2026-02-01', '+447700910001', 'verified_eligible');
  update public.nrr_contacts set sms_eligibility_status = 'verified_eligible', sms_consent_source = 'Fictional SMS opt-in', sms_consent_date = current_date - 60 where id = kb;
  delete from public.nrr_intel_settings where client_id in (ca, cb);   -- the defaults: 14-day email and SMS cooldowns, 3-day any-channel, no frequency limit
  update nrr_private.integration_config set secret_sha256 = encode(sha256(convert_to(sec, 'UTF8')), 'hex');
  update nrr_private.sms_ingest_config set secret_sha256 = encode(sha256(convert_to(sec, 'UTF8')), 'hex'), enabled = true;   -- this rolled-back test only
  insert into public.nrr_sms_devices (id, device_ref, label, authorised) values (dev, 'st-phone-01', 'Fictional phone', true);
  perform pg_temp.as_user(u);
  perform public.nrr_provider_set_limits('textbee', 100, 1000, 1, true, 'From the fictional account page');
  perform pg_temp.as_su();

  -- ------------------------------------------------------------ Day 0: the original email, sent to customers 1-9
  insert into public.nrr_campaigns (id, client_id, name, target_segment, subject, email_body, personalisation_basis) values
    (camp, ca, 'Service reminder', 'All', 'Your boiler service', 'Hi {{first_name}}, {{history_sentence}}. Shall we book this year''s?', 'completed_service');
  update public.nrr_campaigns set live_draft = true, brevo_campaign_id = '9101', brevo_campaign_status = 'sent', brevo_created_at = now(), brevo_verified_at = now(),
    brevo_list_id = 9, sender_email = 'office@clyde.test', reply_to = 'r@clyde.test', recipient_count = 9, audience_sha256 = repeat('a', 64), approved_at = now(),
    approval_fingerprint = repeat('b', 64), send_status = 'sent', send_requested_at = now(), sent_at = now() where id = camp;
  insert into public.nrr_contact_touches (client_id, contact_id, channel, source_kind, source_id, status, touched_at) select ca, x, 'email', 'email_campaign', camp, 'sent', now() from unnest(k[1:9]) x;
  update public.nrr_contacts set last_email_contact_at = now() where id = any (k[1:9]);
  select sent_at into v_sent from public.nrr_campaigns where id = camp;

  -- ------------------------------------------------------------ Email then SMS: the strategy is checked before approval
  combined := '[{"step_no":1,"channel":"email","delay_days":4,"subject":"Following up from {{business_name}}","body":"Hi {{first_name}},\n\nJust following up on my last email. As {{history_sentence}}, we wanted to check whether you''d like us to help again.\n\nKind regards,\n{{business_name}}","sender_identity":"Clyde Boilers <office@clyde.test>"},
                {"step_no":2,"channel":"sms","delay_days":8,"subject":null,"body":"Hi {{first_name}}, it''s {{business_name}}. Just checking in about your {{previous_service}}. Reply to this text if you''d like us to book it. Reply STOP to opt out.","sender_identity":"Clyde mobile"}]';
  bad_sms := jsonb_set(combined, '{1,body}', '"Hi {{first_name}}, just checking in about your {{previous_service}}. Reply if you want it booked."');
  perform pg_temp.as_user(u);
  seq := public.nrr_followup_sequence_save(null, ca, 'Email, email, SMS', 'email_campaign', camp, pg_temp.quiet() || '{"strategy":"combined"}', bad_sms);
  j := public.nrr_followup_audience(seq.id);
  perform pg_temp.ck('an SMS step without opt-out wording or the business name is explained before approval', not (j -> 'policy' ->> 'ok')::boolean
    and j -> 'policy' ->> 'problems' ~ 'Step 2 \(SMS\) has no opt-out wording' and j -> 'policy' ->> 'problems' ~ 'Step 2 \(SMS\) doesn''t say who it is from', (j -> 'policy')::text);
  perform pg_temp.ck('...and approval is refused', pg_temp.raises(format('select public.nrr_followup_approve(%L, %s, public.nrr_followup_fingerprint(%L), true)', seq.id, seq.version, seq.id), 'opt-out wording'));
  seq := public.nrr_followup_sequence_save(seq.id, ca, 'Email, email, SMS', 'email_campaign', camp, null, combined);
  j := public.nrr_followup_audience(seq.id);
  perform pg_temp.ck('the audience is the original''s confirmed recipients only (9; the SMS-only customer was never emailed)', (j ->> 'eligible')::int = 9 and (j ->> 'excluded')::int = 0
    and not exists (select 1 from jsonb_array_elements(j -> 'rows') x where x ->> 'contact_id' = k[10]::text), j::text);
  perform pg_temp.ck('not blocked by its own original email (no "recently contacted" hold)', (j ->> 'held')::int = 0, j::text);
  perform pg_temp.ck('channel review: 9 can get the email steps, 6 the SMS step; 3 are explained', (j -> 'channels' ->> 'email_ok')::int = 9 and (j -> 'channels' ->> 'sms_ok')::int = 6
    and (j -> 'channels' -> 'sms_reasons' ->> 'no recorded SMS marketing permission')::int = 1 and (j -> 'channels' -> 'sms_reasons' ->> 'no valid mobile number')::int = 2, (j -> 'channels')::text);
  perform pg_temp.ck('policy: 3 messages in 30 days across both channels, SMS step fine', (j -> 'policy' ->> 'ok')::boolean and (j -> 'policy' ->> 'messages_30_days')::int = 3 and j -> 'policy' -> 'step_days' = '[4, 8]', (j -> 'policy')::text);
  perform pg_temp.ck('a different-channel step still needs the explicit cross-channel confirmation', pg_temp.raises(format('select public.nrr_followup_approve(%L, %s, public.nrr_followup_fingerprint(%L), false)', seq.id, seq.version, seq.id), 'cross-channel'));
  seq := public.nrr_followup_approve(seq.id, seq.version, public.nrr_followup_fingerprint(seq.id), true);
  seq := public.nrr_followup_set_status(seq.id, 'activate');
  perform pg_temp.ck('enrolled: 9 customers, step 1 (email) due on Day 4', (select count(*) from public.nrr_followup_enrolments where sequence_id = seq.id) = 9
    and (pg_temp.enr(seq.id, k[1])).next_due_at = v_sent + interval '4 days');
  perform pg_temp.ck('a running sequence''s mode can''t be changed', pg_temp.raises(format('select public.nrr_followup_set_mode(%L, ''auto'')', seq.id), 'Only a draft'));
  perform pg_temp.as_su();
  update nrr_private.followup_config set dispatch_enabled = true;   -- this rolled-back test only

  -- ------------------------------------------------------------ Day 1: customer 6 replies by SMS -> the Day 4 email and Day 8 SMS are cancelled
  perform pg_temp.age(ca, interval '1 day');
  insert into public.nrr_replies (client_id, contact_id, campaign_name, reply_text, category, summary, recommended_action, channel, received_at)
  values (ca, k[6], 'Service reminder', 'Yes please, text me a time', 'interested', 'R', 'R', 'sms', now());
  -- Another client's customer with the same email and mobile texts STOP and replies: this client's customer is untouched.
  insert into public.nrr_contact_suppressions (client_id, email, phone_e164, reason, source, channel, notes) values (cb, null, '+447700910001', 'unsubscribed', 'manual', 'sms', 'Fictional STOP');
  insert into public.nrr_replies (client_id, contact_id, campaign_name, reply_text, category, summary, recommended_action, channel, received_at)
  values (cb, kb, 'Other', 'Not interested', 'not_interested', 'R', 'R', 'sms', now());
  perform pg_temp.ck('an SMS reply stops every remaining step (email and SMS)', (pg_temp.enr(seq.id, k[6])).status = 'stopped' and (pg_temp.enr(seq.id, k[6])).stop_reason ~ 'responded', (pg_temp.enr(seq.id, k[6]))::text);
  perform pg_temp.ck('another client''s STOP and reply for the same email and mobile change nothing here', (pg_temp.enr(seq.id, k[1])).status = 'pending'
    and (nrr_private.followup_channel_state((select c from public.nrr_contacts c where id = k[1])) ->> 'sms_ok')::boolean);

  -- ------------------------------------------------------------ Day 4: the email step
  perform pg_temp.age(ca, interval '3 days');
  perform pg_temp.as_user(u);
  for i in 1..9 loop
    e := pg_temp.enr(seq.id, k[i]);
    continue when e.status not in ('pending', 'due');
    j := public.nrr_followup_claim(e.id, 1, format('st-d4-%s-aaaaaaaa', i), false);
    perform pg_temp.ck(format('Day 4: email step claimed for customer %s (email permission, whatever their SMS permission)', i), j ->> 'status' = 'claimed', j::text);
    perform pg_temp.as_su();
    perform pg_temp.ck(format('Day 4: customer %s dispatch ready by email', i), public.nrr_followup_dispatch_begin(sec, (j ->> 'attempt_id')::uuid, null) ->> 'channel' = 'email');
    perform public.nrr_followup_dispatch_finish(sec, (j ->> 'attempt_id')::uuid, 'accepted', format('<st-d4-%s@brevo>', i), null);
    perform pg_temp.as_user(u);
  end loop;
  perform pg_temp.as_su();
  e := pg_temp.enr(seq.id, k[1]);
  perform pg_temp.ck('after the Day 4 email: the SMS step is due on Day 8 after the original', e.next_step = 2 and e.status = 'pending' and e.next_due_at = (select sent_at from public.nrr_campaigns where id = camp) + interval '8 days', e::text);
  perform pg_temp.ck('the customer who replied on Day 1 got no Day 4 email', not exists (select 1 from public.nrr_followup_attempts where sequence_id = seq.id and contact_id = k[6]));

  -- ------------------------------------------------------------ Days 5-7: replies, unsubscribe, STOP, another campaign
  perform pg_temp.age(ca, interval '1 day');
  insert into public.nrr_replies (client_id, contact_id, campaign_name, reply_text, category, summary, recommended_action, channel, received_at)
  values (ca, k[5], 'Service reminder', 'Can you do next Tuesday?', 'interested', 'R', 'R', 'email', now());
  perform pg_temp.ck('an email reply to the Day 4 email cancels the Day 8 SMS', (pg_temp.enr(seq.id, k[5])).status = 'stopped');
  perform pg_temp.age(ca, interval '1 day');
  insert into public.nrr_contact_suppressions (client_id, email, reason, source, channel, notes) values (ca, 'c7@strat.test', 'unsubscribed', 'manual', 'email', 'Fictional unsubscribe link');
  insert into public.nrr_contact_suppressions (client_id, email, phone_e164, reason, source, channel, notes) values (ca, null, '+447700910009', 'unsubscribed', 'manual', 'sms', 'Fictional STOP');
  perform pg_temp.ck('an email unsubscribe stops the sequence, SMS step included', (pg_temp.enr(seq.id, k[7])).status = 'stopped' and (pg_temp.enr(seq.id, k[7])).stop_reason ~ '^Opted out of email', (pg_temp.enr(seq.id, k[7]))::text);
  perform pg_temp.ck('an SMS STOP stops the sequence', (pg_temp.enr(seq.id, k[9])).status = 'stopped' and (pg_temp.enr(seq.id, k[9])).stop_reason ~ '^Opted out by SMS', (pg_temp.enr(seq.id, k[9]))::text);
  perform pg_temp.age(ca, interval '1 day');
  -- Customer 8 is texted by an unrelated SMS campaign on Day 7.
  insert into public.nrr_sms_campaigns (id, client_id, name, body) values (other_sms, ca, 'Unrelated texts', 'Hi from Clyde Boilers. Reply STOP to opt out.');
  insert into public.nrr_sms_batches (id, client_id, sms_campaign_id, request_id, batch_no, recipient_count, device_id, simulation) values (obat, ca, other_sms, gen_random_uuid(), 1, 1, dev, false);
  insert into public.nrr_sms_messages (client_id, sms_campaign_id, batch_id, contact_id, phone_e164, body, status) values (ca, other_sms, obat, k[8], '+447700910008', 'Hi from Clyde Boilers. Reply STOP to opt out.', 'queued') returning id into msg;
  update public.nrr_sms_messages set status = 'accepted', provider_message_id = 'tb-other-8' where id = msg;
  update public.nrr_sms_messages set status = 'sent', status_at = now() where id = msg;

  -- ------------------------------------------------------------ Day 8: the SMS step, only for customers with their own SMS permission
  perform pg_temp.age(ca, interval '1 day');
  perform pg_temp.phone_ok(sec);
  perform pg_temp.as_user(u);
  j := public.nrr_followup_claim((pg_temp.enr(seq.id, k[2])).id, 2, 'st-d8-2-aaaaaaaa', false);
  perform pg_temp.ck('email permission doesn''t imply SMS: no SMS, nothing sent instead, the reason shown', j ->> 'status' = 'not_sent' and j ->> 'action' = 'stop'
    and j ->> 'reason' = 'Not eligible for SMS (no recorded SMS marketing permission): the SMS step isn''t sent, and nothing is sent in its place', j::text);
  j := public.nrr_followup_claim((pg_temp.enr(seq.id, k[3])).id, 2, 'st-d8-3-aaaaaaaa', false);
  perform pg_temp.ck('no mobile number: the SMS step isn''t sent', j ->> 'action' = 'stop' and j ->> 'reason' ~ '^Not eligible for SMS \(no valid mobile number\)', j::text);
  j := public.nrr_followup_claim((pg_temp.enr(seq.id, k[4])).id, 2, 'st-d8-4-aaaaaaaa', false);
  perform pg_temp.ck('an invalid number: the SMS step isn''t sent', j ->> 'action' = 'stop' and j ->> 'reason' ~ '^Not eligible for SMS \(no valid mobile number\)', j::text);
  perform pg_temp.ck('...and no replacement email was sent to any of them', not exists (select 1 from public.nrr_followup_attempts where sequence_id = seq.id and step_no = 2 and contact_id = any (array[k[2], k[3], k[4]])));
  j := public.nrr_followup_claim((pg_temp.enr(seq.id, k[8])).id, 2, 'st-d8-8-aaaaaaaa', false);
  perform pg_temp.ck('an unrelated text yesterday still applies its SMS cooldown: held (not stopped)', j ->> 'action' = 'hold' and (pg_temp.enr(seq.id, k[8])).status = 'held', j::text);
  perform pg_temp.ck('stopped customers can''t be claimed', pg_temp.raises(format('select public.nrr_followup_claim(%L, 2, ''st-d8-5-aaaaaaaa'', false)', (pg_temp.enr(seq.id, k[5])).id), 'not due'));
  -- Customer 1: the Textbee allowance is used up, so nothing reaches the provider; the step is withdrawn and waits.
  perform pg_temp.as_su();
  update public.nrr_provider_limits set daily_limit = 1 where provider = 'textbee';
  update public.nrr_sms_messages set created_at = now() where id = msg;   -- a text counted today uses up that allowance of 1
  perform pg_temp.as_user(u);
  j := public.nrr_followup_claim((pg_temp.enr(seq.id, k[1])).id, 2, 'st-d8-1-aaaaaaaa', false);
  a1 := (j ->> 'attempt_id')::uuid;
  perform pg_temp.as_su();
  j := public.nrr_followup_dispatch_begin(sec, a1, 'st-phone-01');
  perform pg_temp.ck('allowance reached: blocked before the provider, the customer waits', j ->> 'status' = 'blocked' and j ->> 'reason' ~ 'allowance'
    and (select status from public.nrr_followup_attempts where id = a1) = 'withdrawn' and (pg_temp.enr(seq.id, k[1])).status = 'held', j::text);
  update public.nrr_provider_limits set daily_limit = 100 where provider = 'textbee';
  perform pg_temp.as_user(u);
  j := public.nrr_followup_claim((pg_temp.enr(seq.id, k[1])).id, 2, 'st-d8-1-bbbbbbbb', false);
  a2 := (j ->> 'attempt_id')::uuid;
  perform pg_temp.ck('once the allowance is back, the withdrawn step can be attempted again (it never reached a provider)', j ->> 'status' = 'claimed' and a2 <> a1
    and (pg_temp.enr(seq.id, k[1])).status = 'due', j::text);
  perform pg_temp.ck('...but never twice: a further claim of the same step is refused', pg_temp.raises(format('select public.nrr_followup_claim(%L, 2, ''st-d8-1-cccccccc'', false)', (pg_temp.enr(seq.id, k[1])).id), 'already attempted'));
  perform pg_temp.as_su();
  j := public.nrr_followup_dispatch_begin(sec, a2, 'st-phone-01');
  perform pg_temp.ck('SMS dispatch: the customer''s own mobile, the client''s registered phone, verified personalisation', j ->> 'status' = 'ready' and j ->> 'channel' = 'sms'
    and j ->> 'to' = '+447700910001' and j ->> 'device_id' = 'st-phone-01' and j -> 'personalisation' ->> 'first_name' = 'Ailsa' and j ->> 'client_id' = ca::text, j::text);
  perform public.nrr_followup_dispatch_finish(sec, a2, 'accepted', 'tb-fu-k1', null);
  e := pg_temp.enr(seq.id, k[1]);
  perform pg_temp.ck('the final SMS accepted by the gateway: sequence completed, touch recorded', e.status = 'completed' and e.stop_reason = 'All steps sent'
    and (select status = 'accepted' and delivery_status is null from public.nrr_followup_attempts where id = a2)
    and exists (select 1 from public.nrr_contact_touches where source_kind = 'followup_step' and source_id = a2 and channel = 'sms'), e::text);
  -- Handset delivery reports (NRR 08): recorded on the attempt, separately from the gateway's acceptance.
  j := public.nrr_sms_record_delivery(sec, jsonb_build_object('event_key', 'st-dlv-0001', 'provider_message_id', 'tb-fu-k1', 'status', 'delivered', 'occurred_at', now()));
  perform pg_temp.ck('a delivery report marks the follow-up text as delivered to the handset', j ->> 'status' = 'applied_followup'
    and (select status = 'accepted' and delivery_status = 'delivered' and delivery_status_at is not null from public.nrr_followup_attempts where id = a2), j::text);
  j := public.nrr_sms_record_delivery(sec, jsonb_build_object('event_key', 'st-dlv-0002', 'provider_message_id', 'tb-fu-k1', 'status', 'sent', 'occurred_at', now()));
  perform pg_temp.ck('a late "sent" after "delivered" changes nothing', j ->> 'status' = 'ignored_out_of_order' and (select delivery_status from public.nrr_followup_attempts where id = a2) = 'delivered', j::text);
  perform pg_temp.ck('the same report twice is a duplicate', public.nrr_sms_record_delivery(sec, jsonb_build_object('event_key', 'st-dlv-0001', 'provider_message_id', 'tb-fu-k1', 'status', 'delivered', 'occurred_at', now())) ->> 'status' = 'duplicate');
  perform pg_temp.ck('an unknown message id still records nothing', public.nrr_sms_record_delivery(sec, jsonb_build_object('event_key', 'st-dlv-0003', 'provider_message_id', 'tb-nobody', 'status', 'delivered', 'occurred_at', now())) ->> 'status' = 'unknown_message');
  j := public.nrr_sms_record_delivery(sec, jsonb_build_object('event_key', 'st-dlv-0004', 'provider_message_id', 'tb-other-8', 'status', 'delivered', 'occurred_at', now()));
  perform pg_temp.ck('campaign texts still take their own delivery reports', j ->> 'status' = 'applied' and (select status from public.nrr_sms_messages where id = msg) = 'delivered', j::text);
  -- Frequency: the original email, the Day 4 email and the Day 8 SMS all count towards the client's limit.
  insert into public.nrr_intel_settings (client_id, max_contacts_30_days) values (ca, 3);
  j := (select jsonb_agg(x) from nrr_private.contact_protections(ca, k[1], null) x);
  perform pg_temp.ck('both channels count towards the client''s frequency limit (3 in 30 days reached)', j::text ~ 'frequency_limit' and (j -> 0 ->> 'blocked')::boolean, j::text);
  j := nrr_private.followup_policy(seq.id);
  perform pg_temp.ck('with that limit, an email-then-SMS sequence still fits (3 messages); with 2 it would be refused', (j ->> 'ok')::boolean);
  update public.nrr_intel_settings set max_contacts_30_days = 2 where client_id = ca;
  perform pg_temp.ck('...refused with 2, with the explanation', not (nrr_private.followup_policy(seq.id) ->> 'ok')::boolean and nrr_private.followup_policy(seq.id) ->> 'problems' ~ 'at most 2 messages');
  delete from public.nrr_intel_settings where client_id = ca;

  -- ------------------------------------------------------------ SMS only: Day 0 SMS, one follow-up on Day 4 (automatic mode, scheduler)
  insert into public.nrr_sms_campaigns (id, client_id, name, body, personalisation_basis) values (smsc, ca, 'Gas safety texts', 'Hi {first_name}, Clyde Boilers here. Your gas safety check is due. Reply STOP to opt out.', 'completed_service');
  insert into public.nrr_sms_batches (id, client_id, sms_campaign_id, request_id, batch_no, recipient_count, device_id, simulation) values
    (bat, ca, smsc, gen_random_uuid(), 1, 5, dev, false), (simbat, ca, smsc, gen_random_uuid(), 2, 1, dev, true);
  for i in 1..6 loop
    insert into public.nrr_sms_messages (client_id, sms_campaign_id, batch_id, contact_id, phone_e164, body, status)
    values (ca, smsc, case when i = 5 then simbat else bat end, sx[i], format('+4477009200%s', lpad(i::text, 2, '0')), 'Hi, Clyde Boilers here. Reply STOP to opt out.', 'queued') returning id into msg;
    update public.nrr_sms_messages set status = case when i = 4 then 'failed' else 'accepted' end, provider_message_id = case when i <> 4 then 'tb-orig-' || i end where id = msg;
    if i in (1, 2, 5, 6) then update public.nrr_sms_messages set status = case when i = 2 then 'delivered' else 'sent' end, status_at = now() where id = msg; end if;
  end loop;
  sms_only := '[{"step_no":1,"channel":"sms","delay_days":4,"subject":null,"body":"Hi {{first_name}}, it''s {{business_name}} again about your {{previous_service}}. Just reply if you''d like a date. Reply STOP to opt out.","sender_identity":"Clyde mobile"}]';
  perform pg_temp.as_user(u);
  sq2 := public.nrr_followup_sequence_save(null, ca, 'SMS only', 'sms_campaign', smsc, pg_temp.quiet() || '{"strategy":"sms","max_attempts":1}', sms_only);
  j := public.nrr_followup_audience(sq2.id);
  perform pg_temp.ck('SMS only: only confirmed sent or delivered texts count (accepted-only, failed and simulated texts don''t)', (j ->> 'eligible')::int = 3 and (j ->> 'excluded')::int = 0
    and (select count(*) from jsonb_array_elements(j -> 'rows') x where x ->> 'contact_id' in (sx[1]::text, sx[2]::text, sx[6]::text)) = 3, j::text);
  perform pg_temp.ck('SMS permission without email permission is enough for SMS follow-ups', (j -> 'channels' ->> 'sms_ok')::int = 3 and (j -> 'channels' ->> 'email_ok')::int = 1
    and (j -> 'channels' -> 'email_reasons' ->> 'no email address')::int = 1, (j -> 'channels')::text);
  perform pg_temp.ck('not blocked by its own original texts', (j ->> 'held')::int = 0 and (j -> 'policy' ->> 'ok')::boolean and (j -> 'policy' ->> 'messages_30_days')::int = 2, j::text);
  perform pg_temp.ck('automatic mode can''t be approved while automatic sending is off', (public.nrr_followup_set_mode(sq2.id, 'auto')).mode = 'auto'
    and pg_temp.raises(format('select public.nrr_followup_approve(%L, %s, public.nrr_followup_fingerprint(%L), false)', sq2.id, sq2.version + 1, sq2.id), 'Automatic mode is not enabled'));
  perform pg_temp.as_su();
  update nrr_private.followup_config set auto_mode_enabled = true;   -- this rolled-back test only
  perform pg_temp.as_user(u);
  select * into sq2 from public.nrr_followup_sequences where id = sq2.id;
  perform pg_temp.ck('changing the mode withdrew the earlier review (new version)', pg_temp.raises(format('select public.nrr_followup_approve(%L, %s, %L, false)', sq2.id, sq2.version - 1, repeat('0', 64)), 'changed since you reviewed'));
  sq2 := public.nrr_followup_approve(sq2.id, sq2.version, public.nrr_followup_fingerprint(sq2.id), false);
  sq2 := public.nrr_followup_set_status(sq2.id, 'activate');
  select max(status_at) into v_sent2 from public.nrr_sms_messages where sms_campaign_id = smsc and status in ('sent', 'delivered');
  perform pg_temp.ck('SMS only: enrolled 3, due on Day 4 after the original text', (select count(*) from public.nrr_followup_enrolments where sequence_id = sq2.id) = 3
    and (pg_temp.enr(sq2.id, sx[1])).next_due_at = v_sent2 + interval '4 days');
  perform pg_temp.as_su();
  perform pg_temp.age(ca, interval '2 days');
  -- Day 2: customer 6 texts STOP (inbound handling suppresses the number).
  insert into public.nrr_contact_suppressions (client_id, email, phone_e164, reason, source, channel, notes) values (ca, null, '+447700920006', 'unsubscribed', 'manual', 'sms', 'Fictional STOP');
  perform pg_temp.ck('SMS only: STOP stops the follow-up', (pg_temp.enr(sq2.id, sx[6])).status = 'stopped');
  perform pg_temp.ck('the daily run before Day 4 claims nothing', jsonb_array_length(public.nrr_followup_service_due(sec, 50) -> 'claimed') = 0);
  perform pg_temp.age(ca, interval '2 days');
  -- The once-daily run, in batches of one: nothing is skipped or sent twice.
  perform pg_temp.ck('one run at a time: a second overlapping run gets no lease', (public.nrr_worker_begin(sec, 'followup_dispatch', gen_random_uuid(), 'schedule', 300) ->> 'acquired')::boolean
    and not (public.nrr_worker_begin(sec, 'followup_dispatch', gen_random_uuid(), 'schedule', 300) ->> 'acquired')::boolean);
  j := public.nrr_followup_service_due(sec, 1);
  perform pg_temp.ck('Day 4 run, batch 1: one claimed', jsonb_array_length(j -> 'claimed') = 1, j::text);
  a1 := (j -> 'claimed' ->> 0)::uuid;
  j := public.nrr_followup_service_backlog(sec);
  perform pg_temp.ck('what is left is reported, not lost: 1 due, 1 claimed waiting', (j ->> 'due_unclaimed')::int = 1 and (j ->> 'claimed_waiting')::int = 1, j::text);
  j := public.nrr_followup_service_due(sec, 1);
  a2 := (j -> 'claimed' ->> 0)::uuid;
  perform pg_temp.ck('batch 2: the other one', jsonb_array_length(j -> 'claimed') = 1 and a2 <> a1, j::text);
  perform pg_temp.ck('a repeated run claims nothing more (no duplicates)', jsonb_array_length(public.nrr_followup_service_due(sec, 50) -> 'claimed') = 0
    and (public.nrr_followup_service_backlog(sec) ->> 'due_unclaimed')::int = 0);
  perform pg_temp.phone_ok(sec);
  -- One fails at the provider; the other is answered after the customer replied mid-dispatch.
  j := public.nrr_followup_dispatch_begin(sec, a1, 'st-phone-01');
  perform pg_temp.ck('SMS only: dispatch ready by SMS', j ->> 'status' = 'ready' and j ->> 'channel' = 'sms', j::text);
  perform public.nrr_followup_dispatch_finish(sec, a1, 'failed', null, 'Textbee refused this recipient.');
  e := (select x from public.nrr_followup_enrolments x where sequence_id = sq2.id and contact_id = (select contact_id from public.nrr_followup_attempts where id = a1));
  perform pg_temp.ck('a provider failure is held for review', e.status = 'held' and e.held_reason ~ '^Dispatch failed', e::text);
  perform pg_temp.ck('...and the scheduler never retries it', jsonb_array_length(public.nrr_followup_service_due(sec, 50) -> 'claimed') = 0
    and (select count(*) from public.nrr_followup_attempts where enrolment_id = e.id) = 1);
  j := public.nrr_followup_dispatch_begin(sec, a2, 'st-phone-01');
  insert into public.nrr_replies (client_id, contact_id, campaign_name, reply_text, category, summary, recommended_action, channel, received_at)
  values (ca, (select contact_id from public.nrr_followup_attempts where id = a2), 'Gas safety texts', 'Yes please', 'interested', 'R', 'R', 'sms', now());
  perform public.nrr_followup_dispatch_finish(sec, a2, 'accepted', 'tb-fu-s', null);
  e := (select x from public.nrr_followup_enrolments x where sequence_id = sq2.id and contact_id = (select contact_id from public.nrr_followup_attempts where id = a2));
  perform pg_temp.ck('a reply during dispatch stays recorded: stopped, not completed (the text already accepted can''t be recalled)', e.status = 'stopped' and e.stop_reason ~ 'responded'
    and (select status from public.nrr_followup_attempts where id = a2) = 'accepted', e::text);
  perform pg_temp.ck('an uncertain outcome is never retried', public.nrr_followup_dispatch_finish(sec, a2, 'uncertain', null, 'late') ->> 'status' = 'unchanged');

  -- ------------------------------------------------------------ Isolation
  perform pg_temp.ck('the other client''s customer has no follow-ups and no attempts', not exists (select 1 from public.nrr_followup_enrolments where contact_id = kb)
    and not exists (select 1 from public.nrr_followup_attempts where client_id = cb));
  perform pg_temp.ck('the other client''s suppression didn''t touch this client''s customer', (pg_temp.enr(seq.id, k[1])).stop_reason = 'All steps sent');

  select count(*) filter (where ok), count(*) filter (where not ok), string_agg(case when not ok then 'FAIL[' || name || coalesce(' ' || detail, '') || ']' end, ' ') into passed, failed, report from t_results;
  raise exception 'NRR_RLS_REPORT passed=% failed=% %', passed, failed, coalesce(report, '');
end
$test$;
