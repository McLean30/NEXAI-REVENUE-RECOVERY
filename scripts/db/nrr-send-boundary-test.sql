do $limits$ begin
  -- Live-integration migration present: live texts need configured plan limits (fictional values for this test).
  if to_regclass('public.nrr_provider_limits') is not null then
    update public.nrr_provider_limits set daily_limit = 100000, period_limit = 1000000, period_start_day = 1 where provider = 'textbee';
  end if;
end $limits$;
-- =============================================================================
-- Email send boundary and shared contact limits (Build 3 correction A1).
-- Ends with NRR_RLS_REPORT (everything rolls back). LOCAL database only. Fictional data.
-- =============================================================================
create temp table if not exists t_results (name text, ok boolean, detail text);
grant all on t_results to public;
create or replace function pg_temp.ck(p_name text, p_ok boolean, p_detail text default null) returns void language sql as $$
  insert into t_results values (p_name, coalesce(p_ok, false), p_detail);
$$;

create or replace function pg_temp.fp(p text) returns text language sql immutable as $$ select encode(sha256(convert_to('fp-' || p, 'UTF8')), 'hex') $$;

/* A live, approved campaign whose snapshot matches the current final recipients. */
create or replace function pg_temp.make_campaign(p_client uuid, p_seg uuid, p_name text) returns uuid language plpgsql as $$
declare v uuid; n int; sha text;
begin
  insert into public.nrr_campaigns (client_id, name, target_segment, subject, email_body, segment_id) values (p_client, p_name, 'All', 'Hello', 'Hi there', p_seg) returning id into v;
  select count(*), encode(sha256(convert_to(coalesce(string_agg(email, E'\n' order by email), ''), 'UTF8')), 'hex') into n, sha from nrr_private.campaign_final_recipients(v);
  update public.nrr_campaigns set live_draft = true, brevo_campaign_id = '77' || floor(random() * 1000)::text, brevo_campaign_status = 'draft', brevo_created_at = now(),
    brevo_verified_at = now(), brevo_list_id = 5, sender_email = 'team@send-test.test', reply_to = 'replies@send-test.test', recipient_count = n, audience_sha256 = sha,
    approved_at = now(), approval_fingerprint = pg_temp.fp(p_name)
  where id = v;
  return v;
end;
$$;

do $test$
declare
  u_owner uuid := gen_random_uuid(); c1 uuid := gen_random_uuid(); seg uuid := gen_random_uuid();
  k1 uuid := gen_random_uuid(); k2 uuid := gen_random_uuid(); k3 uuid := gen_random_uuid();
  ca uuid; cb uuid; cc uuid; j jsonb; n int; ok boolean; v text; opp uuid; sc uuid; bat uuid;
  passed int; failed int; report text;
begin
  insert into auth.users (id, email, email_confirmed_at) values (u_owner, 'nrr-sb-owner@nexai.test', now());
  perform nrr_private.grant_staff('nrr-sb-owner@nexai.test', 'owner', 'SB Owner');
  insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status) values (c1, 'SB Heating', 'Heating', 'Contact', 'c@sb.test', 10, 'active');
  insert into public.nrr_contacts (id, client_id, email, mobile_e164, first_name) values
    (k1, c1, 'one@sb.test', '+447700900901', 'One'), (k2, c1, 'two@sb.test', '+447700900902', 'Two'), (k3, c1, 'three@sb.test', '+447700900903', 'Three');
  update public.nrr_contacts set eligibility_status = 'verified_eligible', eligibility_reason = 'documented_consent' where client_id = c1;
  update public.nrr_contacts set sms_eligibility_status = 'verified_eligible', sms_consent_source = 'Fictional job sheet', sms_consent_date = current_date - 10 where client_id = c1;
  insert into public.nrr_segments (id, client_id, name, kind, rule) values (seg, c1, 'Everyone', 'membership', '{"source":"test"}');
  insert into public.nrr_segment_members (segment_id, client_id, contact_id) values (seg, c1, k1), (seg, c1, k2), (seg, c1, k3);

  -- 1. A clean send reserves one touch per recipient, then marks them sent.
  ca := pg_temp.make_campaign(c1, seg, 'A');
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  j := public.nrr_begin_campaign_send(ca, pg_temp.fp('A'));
  execute 'reset role';
  perform pg_temp.ck('clean send claims', j ->> 'status' = 'sending' and (j ->> 'recipients')::int = 3, j::text);
  perform pg_temp.ck('touches reserved for each recipient', (select count(*) from public.nrr_contact_touches where source_id = ca and status = 'reserved') = 3);
  execute 'set local role authenticated';
  perform public.nrr_finish_campaign_send(ca, 'sent', null);
  execute 'reset role';
  perform pg_temp.ck('sent marks touches sent', (select count(*) from public.nrr_contact_touches where source_id = ca and status = 'sent') = 3);
  perform pg_temp.ck('last email time recorded', (select count(*) from public.nrr_contacts where client_id = c1 and last_email_contact_at > now() - interval '1 minute') = 3);
  perform pg_temp.ck('a sent campaign is counted once (ledger, not also legacy)',
    (select (reasons @> '[]'::jsonb) from nrr_private.contact_protections(c1, k1)) is not null);

  -- Cooldown from campaign A would block everything: clear it to test the other rules separately.
  update public.nrr_contacts set last_email_contact_at = null where client_id = c1;
  update public.nrr_contact_touches set touched_at = now() - interval '200 days' where source_id = ca;

  -- 2. A complaint after approval blocks the send (never shrinks the list) and withdraws approval.
  cb := pg_temp.make_campaign(c1, seg, 'B');
  insert into public.nrr_replies (client_id, contact_id, campaign_name, target_segment, reply_text, summary, recommended_action, category, classification, conversation_stage, channel)
    values (c1, k2, 'Manual', 'All', 'Unhappy (fictional)', 'Complaint', 'Call', 'complaint', 'complaint', 'new', 'email');
  execute 'set local role authenticated';
  j := public.nrr_begin_campaign_send(cb, pg_temp.fp('B'));
  execute 'reset role';
  perform pg_temp.ck('protection change blocks the send', j ->> 'status' = 'blocked' and j ->> 'reason' = 'audience_changed' and (j ->> 'eligible_now')::int = 2, j::text);
  perform pg_temp.ck('blocked send withdraws approval', (select approved_at is null and send_status is null from public.nrr_campaigns where id = cb));
  perform pg_temp.ck('blocked send reserves nothing', not exists (select 1 from public.nrr_contact_touches where source_id = cb));
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  select count(*) into n from public.nrr_campaign_audience_export(cb);
  select count(*) into ok from public.nrr_campaign_protection_blocks(cb) where contact_id = k2;
  execute 'reset role';
  perform pg_temp.ck('reviewed export leaves out the blocked customer', n = 2, n::text);
  update public.nrr_replies set conversation_stage = 'closed' where contact_id = k2;

  -- 3. A campaign's own drafts and reservation never block it; another prepared campaign does.
  cc := pg_temp.make_campaign(c1, seg, 'C');
  insert into public.nrr_opportunities (client_id, contact_id, identity_key, type, category, priority, evidence_quality, confidence, rationale, stage, campaign_id)
    values (c1, k1, 'own:1', 'dormant_long', 'reactivation', 50, 'strong', 'high', 'Fictional', 'draft_created', cc) returning id into opp;
  perform pg_temp.ck('own draft is not a conflict', not exists (select 1 from nrr_private.contact_protections(c1, k1, cc) p, jsonb_array_elements(p.reasons) r where r ->> 'code' = 'campaign_conflict'));
  perform pg_temp.ck('another campaign''s draft is a conflict', exists (select 1 from nrr_private.contact_protections(c1, k1, cb) p, jsonb_array_elements(p.reasons) r where r ->> 'code' = 'campaign_conflict'));
  execute 'set local role authenticated';
  j := public.nrr_begin_campaign_send(cc, pg_temp.fp('C'));
  execute 'reset role';
  perform pg_temp.ck('send with only its own drafts proceeds', j ->> 'status' = 'sending', j::text);
  execute 'set local role authenticated';
  perform public.nrr_finish_campaign_send(cc, 'uncertain', '{"code":"timeout"}');
  execute 'reset role';
  perform pg_temp.ck('uncertain outcome keeps counting', (select count(*) from public.nrr_contact_touches where source_id = cc and status = 'uncertain') = 2);  -- "Two" has follow-ups stopped by the complaint
  update public.nrr_campaigns set send_status = 'failed' where id = cc;
  perform pg_temp.ck('failed outcome releases the reservation', (select count(*) from public.nrr_contact_touches where source_id = cc and status = 'released') = 2);
  delete from public.nrr_opportunities where id = opp;

  -- 4. Shared cross-channel cap: one real text reaches a limit of 1, so the email is blocked.
  insert into public.nrr_intel_settings (client_id, max_contacts_30_days, email_cooldown_days, sms_cooldown_days, cross_channel_cooldown_days) values (c1, 1, 0, 0, 0)
    on conflict (client_id) do update set max_contacts_30_days = 1, email_cooldown_days = 0, sms_cooldown_days = 0, cross_channel_cooldown_days = 0;
  insert into public.nrr_sms_campaigns (client_id, name, body, segment_id) values (c1, 'Text', 'Hi (fictional)', seg) returning id into sc;
  insert into public.nrr_sms_batches (client_id, sms_campaign_id, request_id, batch_no, recipient_count, simulation) values (c1, sc, gen_random_uuid(), 1, 1, false) returning id into bat;
  insert into public.nrr_sms_messages (client_id, sms_campaign_id, batch_id, contact_id, phone_e164, body, status) values (c1, sc, bat, k3, '+447700900903', 'Hi', 'queued');
  perform pg_temp.ck('a real text is recorded in the ledger', exists (select 1 from public.nrr_contact_touches where source_kind = 'sms_message' and contact_id = k3 and status = 'reserved'));
  begin
    insert into public.nrr_sms_messages (client_id, sms_campaign_id, batch_id, contact_id, phone_e164, body, status) values (c1, sc, bat, k3, '+447700900903', 'Hi again', 'queued');
    ok := false;
  exception when raise_exception then ok := true; end;
  perform pg_temp.ck('second text refused at the shared cap', ok);
  cb := pg_temp.make_campaign(c1, seg, 'D');  -- snapshot already leaves k3 out
  perform pg_temp.ck('capped customer left out of the snapshot', (select recipient_count from public.nrr_campaigns where id = cb) = 1);
  update public.nrr_sms_messages set status = 'failed' where contact_id = k3;
  perform pg_temp.ck('failed text releases the cap', exists (select 1 from public.nrr_contact_touches where source_kind = 'sms_message' and contact_id = k3 and status = 'released'));
  execute 'set local role authenticated';
  j := public.nrr_begin_campaign_send(cb, pg_temp.fp('D'));
  execute 'reset role';
  perform pg_temp.ck('customer eligible again changes the audience: blocked, not grown', j ->> 'status' = 'blocked' and (j ->> 'eligible_now')::int = 2, j::text);

  -- 5. Simulated texts never count.
  update public.nrr_sms_batches set simulation = true where id = bat;
  insert into public.nrr_sms_messages (client_id, sms_campaign_id, batch_id, contact_id, phone_e164, body, status) values (c1, sc, bat, k1, '+447700900901', 'Sim', 'simulated');
  perform pg_temp.ck('simulated texts never touch the ledger', not exists (select 1 from public.nrr_contact_touches where source_kind = 'sms_message' and contact_id = k1));

  select count(*) filter (where t.ok), count(*) filter (where not t.ok), coalesce(string_agg(' FAIL[' || t.name || coalesce(' ' || t.detail, '') || ']', '') filter (where not t.ok), '')
    into passed, failed, report from t_results t;
  raise exception 'NRR_RLS_REPORT passed=% failed=% %', passed, failed, report;
end;
$test$;

do $limits_reset$ begin
  if to_regclass('public.nrr_provider_limits') is not null then
    update public.nrr_provider_limits set daily_limit = null, period_limit = null, period_start_day = null where provider = 'textbee';
  end if;
end $limits_reset$;
