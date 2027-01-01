-- =============================================================================
-- Final production corrections (20270102120000): an individually personalised
-- campaign settles as sent/uncertain once every recipient has an outcome (and
-- then counts for reports, quotations and follow-ups), an interrupted batch's
-- recipients become uncertain and are never resent, the next service due date
-- comes only from recorded facts, and the reply-routing lookup is per client and
-- secret-gated. Ends with NRR_RLS_REPORT (rolled back). LOCAL only.
-- =============================================================================
create temp table if not exists t_results (name text, ok boolean, detail text);
grant all on t_results to public;
create or replace function pg_temp.ck(p_name text, p_ok boolean, p_detail text default null) returns void language sql as $$ insert into t_results values (p_name, coalesce(p_ok, false), p_detail); $$;
create or replace function pg_temp.as_user(p uuid) returns void language plpgsql as $$ begin perform set_config('request.jwt.claim.sub', p::text, true); execute 'set local role authenticated'; end $$;
create or replace function pg_temp.as_su() returns void language plpgsql as $$ begin execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true); end $$;
create or replace function pg_temp.raises(q text, pat text) returns boolean language plpgsql as $$ begin execute q; return false; exception when others then return sqlerrm ~* pat; end $$;

do $test$
declare
  sec text := 'final-corrections-secret-0123456789abcdef';
  u_owner uuid := gen_random_uuid(); u_op uuid := gen_random_uuid();
  ca uuid := gen_random_uuid(); cb uuid := gen_random_uuid();
  k1 uuid := gen_random_uuid(); k2 uuid := gen_random_uuid(); k3 uuid := gen_random_uuid(); k4 uuid := gen_random_uuid(); k5 uuid := gen_random_uuid(); kb uuid := gen_random_uuid();
  seg uuid := gen_random_uuid(); seg2 uuid := gen_random_uuid(); seg3 uuid := gen_random_uuid(); segb uuid := gen_random_uuid();
  camp uuid := gen_random_uuid(); camp2 uuid := gen_random_uuid(); camp3 uuid := gen_random_uuid(); campb uuid := gen_random_uuid();
  fp text := repeat('e', 64); j jsonb; s1 uuid; s2 uuid; c public.nrr_campaigns; mba public.nrr_reply_mailboxes; ref text; ctx jsonb; q uuid := gen_random_uuid();
  passed int; failed int; report text;
begin
  insert into auth.users (id, email, email_confirmed_at) values (u_owner, 'nrr-fc-owner@nexai.test', now()), (u_op, 'nrr-fc-op@nexai.test', now());
  perform nrr_private.grant_staff('nrr-fc-owner@nexai.test', 'owner', 'FC Owner');
  perform nrr_private.grant_staff('nrr-fc-op@nexai.test', 'operator', 'FC Operator');
  insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status) values
    (ca, 'Clyde Boilers', 'Heating', 'Office', 'office@clyde.test', 10, 'active'), (cb, 'Kelvin Sparks', 'Electrical', 'Office', 'office@kelvin.test', 10, 'active');
  insert into public.nrr_client_access (client_id, user_id, access_level) values (ca, u_op, 'manage');
  insert into public.nrr_contacts (id, client_id, email, first_name, last_completed_service, last_service_date, next_service_due) values
    (k1, ca, 'one@fc.test', 'One', 'Annual boiler service', '2026-01-14', '2027-01-14'),
    (k2, ca, 'two@fc.test', 'Two', 'Annual boiler service', '2026-02-02', null),
    (k3, ca, 'three@fc.test', 'Three', 'Radiator flush', '2025-05-10', null),
    (k4, ca, 'four@fc.test', 'Four', 'Gas safety check', '2026-03-01', '2026-09-01'),
    (k5, ca, 'five@fc.test', 'Five', 'Annual boiler service', null, null),
    (kb, cb, 'one@fc.test', 'Bee', 'Annual boiler service', '2026-01-10', null);
  update public.nrr_contacts set eligibility_status = 'verified_eligible', eligibility_reason = 'documented_consent', last_email_contact_at = null where id in (k1, k2, k3, k4, k5, kb);
  insert into public.nrr_intel_settings (client_id, email_cooldown_days, sms_cooldown_days, cross_channel_cooldown_days) values (ca, 1, 1, 1), (cb, 1, 1, 1)
    on conflict (client_id) do update set email_cooldown_days = 1, sms_cooldown_days = 1, cross_channel_cooldown_days = 1;
  update nrr_private.integration_config set secret_sha256 = encode(sha256(convert_to(sec, 'UTF8')), 'hex');

  -- ------------------------------------------------------------ 1. Next service due, from recorded facts only
  insert into public.nrr_service_catalogue (client_id, name, category, repeat_interval_months, active, approved_at) values
    (ca, 'Annual boiler service', 'Heating', 12, true, now()), (ca, 'Radiator flush', 'Heating', null, true, now()), (cb, 'Annual boiler service', 'Heating', 6, true, now()),
    (ca, 'Gas safety check', 'Heating', 12, true, null);
  ctx := nrr_private.personalisation_context(k1, 'completed_service');
  perform pg_temp.ck('next due: the customer''s own recorded date for the same service', ctx -> 'history' ->> 'next_due' = '2027-01-14'
    and ctx -> 'history' ->> 'next_due_source' like 'contact:%', ctx::text);
  ctx := nrr_private.personalisation_context(k2, 'completed_service');
  perform pg_temp.ck('next due: recorded service date + the client''s own approved interval', ctx -> 'history' ->> 'next_due' = '2027-02-02'
    and ctx -> 'history' ->> 'next_due_source' like 'catalogue:%', ctx::text);
  ctx := nrr_private.personalisation_context(kb, 'completed_service');
  perform pg_temp.ck('next due: another client''s catalogue is never used (client B''s own 6 months)', ctx -> 'history' ->> 'next_due' = '2026-07-10', ctx::text);
  ctx := nrr_private.personalisation_context(k3, 'completed_service');
  perform pg_temp.ck('next due: no interval recorded -> no date (never invented)', ctx -> 'history' ? 'description' and not (ctx -> 'history' ? 'next_due'), ctx::text);
  ctx := nrr_private.personalisation_context(k4, 'completed_service');
  perform pg_temp.ck('next due: an unapproved catalogue entry isn''t used; the recorded date is', ctx -> 'history' ->> 'next_due' = '2026-09-01', ctx::text);
  ctx := nrr_private.personalisation_context(k5, 'completed_service');
  perform pg_temp.ck('next due: no service date -> no date', ctx -> 'history' ? 'description' and not (ctx -> 'history' ? 'next_due'), ctx::text);
  insert into public.nrr_quotations (id, client_id, contact_id, reference, description, status, issued_on) values (q, ca, k1, 'Q-1', 'New combi boiler', 'outstanding', '2026-11-01');
  ctx := nrr_private.personalisation_context(k1, 'quote');
  perform pg_temp.ck('a quotation carries no service due date', ctx -> 'history' ->> 'type' = 'quote' and not (ctx -> 'history' ? 'next_due'), ctx::text);
  ctx := nrr_private.personalisation_context(k1, 'first_name');
  perform pg_temp.ck('first-name basis unchanged: no history', ctx -> 'history' = 'null'::jsonb and (ctx ->> 'ok')::boolean, ctx::text);

  -- ------------------------------------------------------------ 2. Settling an individually personalised campaign
  insert into public.nrr_segments (id, client_id, name, kind, rule) values (seg, ca, 'FC all', 'membership', '{"source":"test"}'), (seg2, ca, 'FC two', 'membership', '{"source":"test"}'),
    (seg3, ca, 'FC three', 'membership', '{"source":"test"}'), (segb, cb, 'FC b', 'membership', '{"source":"test"}');
  insert into public.nrr_segment_members (segment_id, client_id, contact_id) values (seg, ca, k1), (seg, ca, k2), (seg2, ca, k3), (seg3, ca, k4), (segb, cb, kb);
  insert into public.nrr_campaigns (id, client_id, name, target_segment, subject, email_body, segment_id, personalisation_basis) values
    (camp, ca, 'Service reminder', 'All', 'Your service', 'Hi {{first_name}}, {{history_sentence}}.', seg, 'completed_service'),
    (camp2, ca, 'Flush reminder', 'Two', 'Your flush', 'Hi {{first_name}}, {{history_sentence}}.', seg2, 'completed_service'),
    (camp3, ca, 'Safety reminder', 'Three', 'Your check', 'Hi {{first_name}}, {{history_sentence}}.', seg3, 'completed_service'),
    (campb, cb, 'Electrical', 'B', 'Your check', 'Hi {{first_name}}, {{history_sentence}}.', segb, 'completed_service');
  insert into public.nrr_quotation_links (quotation_id, client_id, kind, target_id) values (q, ca, 'email_campaign', camp);
  perform set_config('nrr.quotation_move', 'on', true);
  update public.nrr_quotations set recovery_stage = 'campaign_prepared' where id = q;
  perform set_config('nrr.quotation_move', 'off', true);
  perform pg_temp.as_user(u_owner);
  perform public.nrr_set_delivery_mode(x, 'individual_personalised') from unnest(array[camp, camp2, camp3, campb]) x;
  perform public.nrr_personal_email_approve(camp, fp, 2);
  perform public.nrr_personal_email_approve(camp2, fp, 1);
  perform public.nrr_personal_email_approve(camp3, fp, 1);
  perform public.nrr_personal_email_approve(campb, fp, 1);
  perform pg_temp.as_su();
  update nrr_private.personal_email_config set enabled = true;
  perform pg_temp.as_user(u_owner);

  j := public.nrr_personal_email_claim(camp, fp, 10);
  perform pg_temp.ck('claim: both recipients, once', jsonb_array_length(j -> 'claimed') = 2, j::text);
  s1 := (j -> 'claimed' -> 0 ->> 'send_id')::uuid; s2 := (j -> 'claimed' -> 1 ->> 'send_id')::uuid;
  perform pg_temp.ck('a second click claims nobody (no double send)', jsonb_array_length(public.nrr_personal_email_claim(camp, fp, 10) -> 'claimed') = 0);
  j := public.nrr_personal_email_finish(s1, 'accepted', '<fc-1@brevo>', repeat('a', 64), 'job:x', null);
  select * into c from public.nrr_campaigns where id = camp;
  perform pg_temp.ck('one outcome still open: the campaign isn''t settled yet', c.send_status is null and c.sent_at is null, j::text);
  j := public.nrr_personal_email_finish(s2, 'failed', null, null, null, 'Brevo rejected the address');
  select * into c from public.nrr_campaigns where id = camp;
  perform pg_temp.ck('all outcomes in: campaign sent, sent_at = the first accepted email', c.send_status = 'sent' and c.sent_at = (select finished_at from public.nrr_campaign_recipient_sends where id = s1)
    and j ->> 'campaign_status' = 'sent', j::text);
  perform pg_temp.ck('recipient_count = emails actually sent (reports)', c.recipient_count = 1);
  perform pg_temp.ck('linked quotation moves to contacted (existing trigger)', (select recovery_stage from public.nrr_quotations where id = q) = 'contacted');
  perform pg_temp.as_su();
  j := nrr_private.period_metrics(ca, current_date - 1, current_date + 1);
  perform pg_temp.as_user(u_owner);
  perform pg_temp.ck('the sent campaign counts in reports (and emails submitted isn''t blanked)', (j ->> 'email_campaigns_sent')::int = 1 and (j ->> 'emails_submitted')::int = 1, j::text);
  perform pg_temp.ck('the approved content can''t be edited once sent', pg_temp.raises(format('update public.nrr_campaigns set email_body = ''changed'' where id = %L', camp), 'sent|locked|already'));
  perform pg_temp.ck('the delivery mode can''t change once sent', pg_temp.raises(format('select public.nrr_set_delivery_mode(%L, ''brevo_campaign'')', camp), 'already|sent|started'));
  perform pg_temp.ck('approving again is refused once sent', pg_temp.raises(format('select public.nrr_personal_email_approve(%L, %L, 1)', camp, fp), 'already|sent|started'));

  -- All withdrawn/failed: nothing went, the campaign stays unsent (never "failed", so it can be fixed and approved again).
  j := public.nrr_personal_email_claim(camp2, fp, 10);
  perform public.nrr_personal_email_finish((j -> 'claimed' -> 0 ->> 'send_id')::uuid, 'failed', null, null, null, 'Invalid sender');
  select * into c from public.nrr_campaigns where id = camp2;
  perform pg_temp.ck('nobody sent: the campaign stays unsent', c.send_status is null and c.sent_at is null);

  -- Interrupted batch: claimed > 15 minutes ago with no result -> uncertain, never resent; the campaign is "uncertain".
  j := public.nrr_personal_email_claim(camp3, fp, 10);
  s1 := (j -> 'claimed' -> 0 ->> 'send_id')::uuid;
  perform pg_temp.as_su();
  update public.nrr_campaign_recipient_sends set claimed_at = now() - interval '20 minutes' where id = s1;
  perform pg_temp.as_user(u_owner);
  j := public.nrr_personal_email_claim(camp3, fp, 10);
  perform pg_temp.ck('interrupted batch: reported, nothing claimed again', (j ->> 'interrupted')::int = 1 and jsonb_array_length(j -> 'claimed') = 0, j::text);
  perform pg_temp.ck('interrupted recipient is uncertain with a reason', (select status = 'uncertain' and error ~ 'interrupted' from public.nrr_campaign_recipient_sends where id = s1));
  select * into c from public.nrr_campaigns where id = camp3;
  perform pg_temp.ck('campaign with only uncertain outcomes is "uncertain"', c.send_status = 'uncertain' and c.sent_at is null);
  perform pg_temp.ck('a late result for an interrupted email changes nothing', public.nrr_personal_email_finish(s1, 'accepted', '<late@brevo>', null, null, null) ->> 'status' = 'unchanged');
  perform public.nrr_personal_email_reconcile(s1, 'not_sent', 'Checked Brevo logs: not there');
  select * into c from public.nrr_campaigns where id = camp3;
  perform pg_temp.ck('confirmed not sent: the campaign is unsent again', c.send_status is null);

  -- Uncertain, then confirmed sent -> sent.
  perform pg_temp.as_su();
  update public.nrr_campaign_recipient_sends set status = 'uncertain', error = 'x' where id = s1;
  update public.nrr_campaigns set send_status = 'uncertain' where id = camp3;
  perform pg_temp.as_user(u_owner);
  perform public.nrr_personal_email_reconcile(s1, 'sent', 'Checked Brevo logs: delivered 14:02');
  select * into c from public.nrr_campaigns where id = camp3;
  perform pg_temp.ck('confirmed sent: the campaign is sent', c.send_status = 'sent' and c.sent_at is not null and c.recipient_count = 1);

  -- Client isolation and roles are unchanged.
  perform pg_temp.as_su(); perform pg_temp.as_user(u_op);
  perform pg_temp.ck('operators still can''t claim', pg_temp.raises(format('select public.nrr_personal_email_claim(%L, %L, 10)', campb, fp), 'permission|admin|owner|not permitted'));
  perform pg_temp.ck('operators can''t read another client''s sends', not exists (select 1 from public.nrr_campaign_recipient_sends where client_id = cb));
  perform pg_temp.as_su();
  perform pg_temp.ck('client B''s campaign untouched by A''s batches', (select send_status from public.nrr_campaigns where id = campb) is null
    and (select count(*) from public.nrr_campaign_recipient_sends where campaign_id = campb and status = 'approved') = 1);
  perform pg_temp.ck('the settle function is not callable by API roles', not has_function_privilege('authenticated', 'nrr_private.personal_email_settle(uuid)', 'execute')
    and not has_function_privilege('anon', 'nrr_private.personal_email_settle(uuid)', 'execute'));
  insert into public.nrr_campaigns (id, client_id, name, target_segment, subject, email_body) values (gen_random_uuid(), cb, 'Plain draft', 'B', 'S', 'Hello') returning id into s2;
  perform pg_temp.ck('a Brevo-mode draft still can''t have a send status without a live draft', pg_temp.raises(
    format('update public.nrr_campaigns set send_status = ''sent'', sent_at = now() where id = %L', s2), 'send_complete'));
  perform pg_temp.ck('an unapproved individual campaign can''t have a send status', pg_temp.raises(
    format('update public.nrr_campaigns set delivery_mode = ''individual_personalised'', send_status = ''sent'', sent_at = now() where id = %L', s2), 'send_complete'));

  -- ------------------------------------------------------------ 3. Reply routing lookup
  perform pg_temp.as_user(u_owner);
  mba := public.nrr_register_reply_mailbox(ca, 'Replies', 'info@clyde.test');
  perform pg_temp.as_su();
  select reply_ref into ref from public.nrr_campaigns where id = camp;
  j := public.nrr_service_reply_routing(sec, ca, camp, null);
  perform pg_temp.ck('routing: the client''s own mailbox, token and the campaign reference', (j ->> 'ok')::boolean and j ->> 'reply_address' = 'info@clyde.test'
    and j ->> 'route_token' = mba.route_token and j ->> 'reply_ref' = ref, j::text);
  insert into public.nrr_followup_sequences (client_id, name, origin_kind, origin_campaign_id) values (ca, 'FC seq', 'email_campaign', camp) returning id into s2;
  j := public.nrr_service_reply_routing(sec, ca, null, s2);
  perform pg_temp.ck('routing for a follow-up: the origin campaign''s reference', j ->> 'reply_ref' = ref, j::text);
  j := nrr_private.followup_origin_state((select x from public.nrr_followup_sequences x where id = s2));
  perform pg_temp.ck('follow-ups: the settled campaign is a sent origin (first accepted email)', (j ->> 'ok')::boolean
    and (j ->> 'sent_at')::timestamptz = (select sent_at from public.nrr_campaigns where id = camp), j::text);
  j := public.nrr_service_reply_routing(sec, cb, camp, null);
  perform pg_temp.ck('routing: another client''s campaign is ignored; no mailbox -> not ok', not (j ->> 'ok')::boolean and j ->> 'reason' = 'no_mailbox' and j ->> 'reply_ref' is null, j::text);
  j := public.nrr_service_reply_routing(sec, cb, null, s2);
  perform pg_temp.ck('routing: another client''s sequence is ignored', j ->> 'reply_ref' is null, j::text);
  perform pg_temp.ck('routing: wrong secret refused', pg_temp.raises(format('select public.nrr_service_reply_routing(%L, %L, null, null)', 'wrong-secret-wrong-secret-wrong-secret', ca), 'secret|not permitted|denied|integration'));
  perform pg_temp.ck('routing: not callable by signed-in staff', not has_function_privilege('authenticated', 'public.nrr_service_reply_routing(text, uuid, uuid, uuid)', 'execute'));
  perform pg_temp.as_user(u_owner);
  perform public.nrr_register_reply_mailbox(ca, 'Second', 'office@clyde.test');
  perform pg_temp.as_su();
  j := public.nrr_service_reply_routing(sec, ca, null, null);
  perform pg_temp.ck('routing: two active mailboxes -> refused (replies can''t be split)', not (j ->> 'ok')::boolean and j ->> 'reason' = 'several_mailboxes', j::text);

  select count(*) filter (where t.ok), count(*) filter (where not t.ok), coalesce(string_agg(' FAIL[' || t.name || coalesce(' ' || t.detail, '') || ']', '') filter (where not t.ok), '')
    into passed, failed, report from t_results t;
  raise exception 'NRR_RLS_REPORT passed=% failed=% %', passed, failed, report;
end;
$test$;
