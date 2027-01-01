do $limits$ begin
  -- Live-integration migration present: live texts need configured plan limits (fictional values for this test).
  if to_regclass('public.nrr_provider_limits') is not null then
    update public.nrr_provider_limits set daily_limit = 100000, period_limit = 1000000, period_start_day = 1 where provider = 'textbee';
  end if;
end $limits$;
-- =============================================================================
-- Migration review (all unapplied migrations together): existing email, SMS and
-- reply flows still work with the new triggers; view-only access can't write;
-- archiving and full client deletion; the legacy revenue ledger is read-only
-- history and can't be counted twice; rates never exceed 100%; the anonymous
-- role can't read anything. Ends with NRR_RLS_REPORT (rollback). LOCAL only.
-- Fictional data only.
-- =============================================================================
create temp table if not exists t_results (name text, ok boolean, detail text);
grant all on t_results to public;
create or replace function pg_temp.ck(p_name text, p_ok boolean, p_detail text default null) returns void language sql as $$
  insert into t_results values (p_name, coalesce(p_ok, false), p_detail);
$$;

do $test$
declare
  u_owner uuid := gen_random_uuid(); u_op uuid := gen_random_uuid(); u_viewop uuid := gen_random_uuid(); u_viewer uuid := gen_random_uuid();
  c1 uuid := gen_random_uuid(); c2 uuid := gen_random_uuid(); c3 uuid := gen_random_uuid();
  k1 uuid := gen_random_uuid(); k2 uuid := gen_random_uuid(); k3 uuid := gen_random_uuid(); k4 uuid := gen_random_uuid();
  camp uuid; camp2 uuid; q1 uuid; q2 uuid; rep uuid; rep2 uuid; job uuid; slot uuid; legacy uuid; j jsonb; n int; ok boolean; msg text; v bigint;
  passed int; failed int; report text;
begin
  insert into auth.users (id, email, email_confirmed_at) values (u_owner, 'rv-owner@nexai.test', now()), (u_op, 'rv-op@nexai.test', now()),
    (u_viewop, 'rv-viewop@nexai.test', now()), (u_viewer, 'rv-viewer@nexai.test', now());
  perform nrr_private.grant_staff('rv-owner@nexai.test', 'owner', 'Review Owner');
  perform nrr_private.grant_staff('rv-op@nexai.test', 'operator', 'Review Operator');
  perform nrr_private.grant_staff('rv-viewop@nexai.test', 'operator', 'View-only Operator');
  perform nrr_private.grant_staff('rv-viewer@nexai.test', 'viewer', 'Review Viewer');
  insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status) values
    (c1, 'RV Heating', 'Heating', 'Contact', 'c@rv1.test', 10, 'active'), (c2, 'RV Archive', 'Other', 'Contact', 'c@rv2.test', 10, 'active'),
    (c3, 'RV Delete', 'Other', 'Contact', 'c@rv3.test', 10, 'active');
  insert into public.nrr_client_access (client_id, user_id, access_level) values (c1, u_op, 'manage'), (c1, u_viewop, 'view'), (c1, u_viewer, 'view');
  insert into public.nrr_contacts (id, client_id, email, first_name, mobile_e164) values
    (k1, c1, 'k1@rv.test', 'Ann', '+447700900201'), (k2, c1, 'k2@rv.test', 'Ben', '+447700900202'), (k3, c3, 'k3@rv.test', 'Cal', null), (k4, c1, 'k4@rv.test', 'Dee', null);
  insert into public.nrr_campaigns (client_id, name, target_segment, subject, email_body) values (c1, 'RV follow-up', 'Quotes', 'Hi', 'Hi') returning id into camp;
  insert into public.nrr_campaigns (client_id, name, target_segment, subject, email_body) values (c1, 'RV unrelated', 'All', 'Hi', 'Hi') returning id into camp2;

  -- 1. Existing email sending: an unrelated campaign is marked sent without error; a linked one moves its quotations to "contacted" only.
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  insert into public.nrr_quotations (client_id, contact_id, reference, amount_pence) values (c1, k1, 'RV-Q1', 120000) returning id into q1;
  insert into public.nrr_quotations (client_id, contact_id, reference, amount_pence) values (c1, k2, 'RV-Q2', 80000) returning id into q2;
  perform set_config('nrr.quotation_move', 'on', true);
  update public.nrr_quotations set recovery_stage = 'campaign_prepared' where id in (q1, q2);
  perform set_config('nrr.quotation_move', 'off', true);
  insert into public.nrr_quotation_links (quotation_id, client_id, kind, target_id) values (q1, c1, 'email_campaign', camp), (q2, c1, 'email_campaign', camp);
  begin
    update public.nrr_campaigns set live_draft = true, brevo_campaign_id = '101', brevo_campaign_status = 'draft', brevo_created_at = now(), brevo_list_id = 1, sender_email = 'hello@rv1.test', reply_to = 'reply@rv1.test', recipient_count = 2, audience_sha256 = repeat('c', 64), send_requested_at = now(), send_status = 'sent', sent_at = now() where id = camp2;
    ok := true;
  exception when others then ok := false; msg := sqlerrm; end;
  perform pg_temp.ck('unrelated campaign send unaffected', ok, msg);
  perform pg_temp.ck('unrelated campaign leaves quotations alone', (select count(*) from public.nrr_quotations where id in (q1, q2) and recovery_stage = 'campaign_prepared') = 2);
  update public.nrr_campaigns set live_draft = true, brevo_campaign_id = '101', brevo_campaign_status = 'draft', brevo_created_at = now(), brevo_list_id = 1, sender_email = 'hello@rv1.test', reply_to = 'reply@rv1.test', recipient_count = 2, audience_sha256 = repeat('c', 64), send_requested_at = now(), send_status = 'sent', sent_at = now() where id = camp;
  perform pg_temp.ck('linked campaign send marks quotations contacted', (select count(*) from public.nrr_quotations where id in (q1, q2) and recovery_stage = 'contacted' and followup_attempts = 1) = 2);

  -- 2. Existing reply capture: a reply to another campaign changes nothing; a reply to the recovery campaign links it; an opt-out suppresses.
  insert into public.nrr_replies (client_id, contact_id, campaign_id, campaign_name, reply_text, category, summary, recommended_action)
    values (c1, k1, camp2, 'RV unrelated', 'Thanks', 'other', 's', 'a') returning id into rep;
  perform pg_temp.ck('reply to another campaign: quotation unchanged', (select recovery_stage from public.nrr_quotations where id = q1) = 'contacted');
  insert into public.nrr_replies (client_id, contact_id, campaign_id, campaign_name, reply_text, category, summary, recommended_action, classification)
    values (c1, k1, camp, 'RV follow-up', 'Yes please, still interested', 'interested', 's', 'a', 'interested') returning id into rep;
  perform pg_temp.ck('genuine reply moves quotation to customer replied', (select recovery_stage from public.nrr_quotations where id = q1) = 'customer_replied');
  perform pg_temp.ck('genuine reply is linked', exists (select 1 from public.nrr_quotation_links where quotation_id = q1 and kind = 'reply' and target_id = rep));
  perform pg_temp.ck('reply still stops follow-ups', (select followups_stopped from public.nrr_contacts where id = k1));
  insert into public.nrr_replies (client_id, contact_id, campaign_id, campaign_name, reply_text, category, summary, recommended_action, classification)
    values (c1, k2, camp, 'RV follow-up', 'Please stop', 'unsubscribe', 's', 'a', 'opt_out') returning id into rep2;
  perform pg_temp.ck('opt-out reply suppresses the quotation', (select recovery_stage from public.nrr_quotations where id = q2) = 'suppressed');
  perform pg_temp.ck('opt-out reply still adds the email suppression', exists (select 1 from public.nrr_contact_suppressions where client_id = c1 and email = 'k2@rv.test' and lifted_at is null));

  -- 2b. SMS: a SIMULATED batch never marks quotations contacted; a real accepted text does.
  declare sc uuid; b_sim uuid; b_live uuid; q3 uuid; q4 uuid;
  begin
    insert into public.nrr_sms_campaigns (client_id, name, body) values (c1, 'RV text follow-up', 'Hi, about your quote. Reply STOP to opt out.') returning id into sc;
    insert into public.nrr_quotations (client_id, contact_id, reference, amount_pence) values (c1, k4, 'RV-Q3', 50000) returning id into q3;
    perform set_config('nrr.quotation_move', 'on', true);
    update public.nrr_quotations set recovery_stage = 'campaign_prepared' where id = q3;
    perform set_config('nrr.quotation_move', 'off', true);
    insert into public.nrr_quotation_links (quotation_id, client_id, kind, target_id) values (q3, c1, 'sms_campaign', sc);
    insert into public.nrr_sms_batches (client_id, sms_campaign_id, request_id, batch_no, simulation, recipient_count) values (c1, sc, gen_random_uuid(), 1, true, 1) returning id into b_sim;
    update public.nrr_contacts set mobile_e164 = '+447700900204' where id = k4;
    insert into public.nrr_sms_messages (client_id, sms_campaign_id, batch_id, contact_id, phone_e164, body) values (c1, sc, b_sim, k4, '+447700900204', 'Hi STOP');
    update public.nrr_sms_messages set status = 'accepted' where batch_id = b_sim;
    perform pg_temp.ck('simulated SMS batch leaves quotation unchanged', (select recovery_stage from public.nrr_quotations where id = q3) = 'campaign_prepared');
    delete from public.nrr_sms_messages where batch_id = b_sim;
    insert into public.nrr_sms_batches (client_id, sms_campaign_id, request_id, batch_no, simulation, recipient_count) values (c1, sc, gen_random_uuid(), 2, false, 1) returning id into b_live;
    insert into public.nrr_sms_messages (client_id, sms_campaign_id, batch_id, contact_id, phone_e164, body) values (c1, sc, b_live, k4, '+447700900204', 'Hi STOP');
    update public.nrr_sms_messages set status = 'accepted' where batch_id = b_live;
    perform pg_temp.ck('real accepted SMS marks quotation contacted', (select recovery_stage from public.nrr_quotations where id = q3) = 'contacted');
  end;

  -- 3. Handover creates the client-outcome record.
  update public.nrr_replies set handover_status = 'handed_over' where id = rep;
  perform pg_temp.ck('handover creates an outcome to follow up', exists (select 1 from public.nrr_lead_outcomes where reply_id = rep and status = 'awaiting_client_update'));
  perform set_config('request.jwt.claim.sub', '', true);

  -- 4. View-only access (viewer role, and an operator with view access) can read but not write.
  foreach msg in array array[u_viewer::text, u_viewop::text] loop
    perform set_config('request.jwt.claim.sub', msg, true);
    execute 'set local role authenticated';
    select count(*) into n from public.nrr_quotations where client_id = c1;
    ok := n = 3;
    begin perform public.nrr_capacity_create(c1, jsonb_build_object('service_category', 'X', 'slot_date', ((now() at time zone 'Europe/London')::date + 3)::text, 'start_time', '09:00', 'end_time', '10:00'), 'none', 1); ok := false; exception when insufficient_privilege then null; end;
    begin insert into public.nrr_jobs (client_id, description) values (c1, 'x'); ok := false; exception when insufficient_privilege then null; end;
    begin perform public.nrr_quotation_move(array[q1], 'interested', null); exception when others then null; end;
    begin perform public.nrr_import_quotations(c1, 'x.csv', repeat('b', 64), '[{"reference":"X"}]'::jsonb, false); ok := false; exception when insufficient_privilege then null; end;
    execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
    perform pg_temp.ck('view-only cannot write (' || msg || ')', ok and (select recovery_stage from public.nrr_quotations where id = q1) = 'customer_replied');
  end loop;

  -- 5. Anonymous role can't read the new tables.
  execute 'set local role anon';
  begin perform 1 from public.nrr_quotations limit 1; ok := false; exception when insufficient_privilege then ok := true; end;
  begin perform 1 from public.nrr_payments limit 1; ok := ok and false; exception when insufficient_privilege then null; end;
  execute 'reset role';
  perform pg_temp.ck('anonymous role has no access', ok);

  -- 6. Legacy ledger: history only for API users; existing rows can be closed out.
  insert into public.nrr_revenue_entries (client_id, reply_id, description, sale_date, sale_amount_pence, commission_rate, payment_status)
    values (c1, rep, 'Legacy boiler sale', '2026-11-02', 300000, 10, 'verified') returning id into legacy;
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  begin insert into public.nrr_revenue_entries (client_id, description, sale_date, sale_amount_pence, commission_rate) values (c1, 'New legacy', '2026-12-01', 1000, 10); ok := false;
  exception when raise_exception then ok := true; end;
  begin update public.nrr_revenue_entries set sale_amount_pence = 1 where id = legacy; ok := ok and false; exception when raise_exception then null; end;
  update public.nrr_revenue_entries set payment_status = 'paid', paid_at = '2026-12-05' where id = legacy;
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('legacy ledger: no new sales or edits', ok);
  perform pg_temp.ck('legacy ledger: owed commission can be closed out', (select payment_status from public.nrr_revenue_entries where id = legacy) = 'paid');

  -- 7. The same sale can't be counted twice: a job on a lead with a legacy sale is flagged and earns no new commission.
  insert into public.nrr_commission_agreements (client_id, effective_from, commission_bps) values (c1, '2026-01-01', 1000);
  insert into public.nrr_jobs (client_id, contact_id, reply_id, description, lead_received_on, attribution_status) values (c1, k1, rep, 'Same boiler', '2026-11-01', 'attributed') returning id into job;
  insert into public.nrr_payments (client_id, job_id, kind, amount_pence, received_on, verification_status) values (c1, job, 'final', 300000, '2026-11-10', 'verified');
  perform public.nrr_commission_sync(c1);
  select coalesce(sum(amount_pence), 0) into v from public.nrr_commission_entries where client_id = c1;
  perform pg_temp.ck('no second commission on a legacy sale', v = 0, v::text);
  perform pg_temp.ck('legacy duplicate flagged for review', exists (select 1 from public.nrr_attribution_issues where job_id = job and issue = 'recorded_on_legacy_page'));
  -- Archiving the legacy entry (e.g. after agreeing it belongs in the new ledger) lets the new ledger take it.
  update public.nrr_revenue_entries set archived_at = now() where id = legacy;
  perform public.nrr_commission_sync(c1);
  select coalesce(sum(amount_pence), 0) into v from public.nrr_commission_entries where client_id = c1;
  perform pg_temp.ck('commission once legacy entry archived', v = 30000, v::text);

  -- 8. Ledger totals: commission for owners/admins only.
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  select commission_earned_pence, recovered_pence into v, n from public.nrr_revenue_ledger_totals() where client_id = c1;
  execute 'reset role';
  perform pg_temp.ck('ledger totals for owner', v = 30000 and n = 300000);
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  select commission_earned_pence into v from public.nrr_revenue_ledger_totals() where client_id = c1;
  select count(*) into n from public.nrr_revenue_ledger_totals();
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.ck('ledger totals hide commission from operators', v is null and n = 1);

  -- 9. Rates never exceed 100%: many interested replies from one customer, email replies with no texts sent.
  insert into public.nrr_replies (client_id, contact_id, campaign_name, reply_text, category, summary, recommended_action, received_at)
    select c1, k4, 'RV', 'again ' || g, 'interested', 's', 'a', now() from generate_series(1, 4) g;
  -- The current month (the texts above were sent today).
  j := public.nrr_build_report_snapshot(c1, date_trunc('month', current_date)::date, (date_trunc('month', current_date) + interval '1 month - 1 day')::date, false);
  perform pg_temp.ck('interest rate within 100%', (j #>> '{rates,interest_rate,value}')::numeric <= 1, j #>> '{rates,interest_rate}');
  perform pg_temp.ck('text reply rate within 100% (customers texted as denominator)', (j #>> '{rates,sms_reply_rate,denominator}')::int = 1 and coalesce((j #>> '{rates,sms_reply_rate,value}')::numeric, 0) <= 1, j #>> '{rates,sms_reply_rate}');
  perform pg_temp.ck('handover rate within 100%', coalesce((j #>> '{rates,handover_to_paying,value}')::numeric, 0) <= 1);

  -- 10. Archived clients: kept readable, skipped by monthly preparation.
  insert into public.nrr_report_settings (client_id, monthly_enabled) values (c2, true);
  update public.nrr_clients set status = 'archived' where id = c2;
  j := public.nrr_prepare_monthly_reports('2026-11-01');
  perform pg_temp.ck('archived client skipped by monthly reports', (j ->> 'generated')::int = 0 and not exists (select 1 from public.nrr_reports where client_id = c2));

  -- 11. Full deletion of a client with Revenue Intelligence records but no financial history.
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  insert into public.nrr_quotations (client_id, contact_id, reference, amount_pence) values (c3, k3, 'RV-D1', 5000) returning id into q1;
  update public.nrr_quotations set amount_pence = 6000 where id = q1; -- writes a version
  perform public.nrr_quotation_move(array[q1], 'awaiting_review', 'Checked');
  slot := (public.nrr_capacity_create(c3, jsonb_build_object('service_category', 'Repair', 'slot_date', ((now() at time zone 'Europe/London')::date + 6)::text, 'start_time', '09:00', 'end_time', '10:00', 'slots_total', 2, 'min_notice_hours', 0), 'none', 1))[1];
  perform public.nrr_capacity_claim(slot, k3, 'hold');
  insert into public.nrr_jobs (client_id, contact_id, description, quotation_id) values (c3, k3, 'Delete-me job', q1) returning id into job;
  perform public.nrr_job_move(job, 'qualified', null);
  insert into public.nrr_report_settings (client_id) values (c3);
  insert into public.nrr_operating_costs (category, description, amount_pence, incurred_on, client_id) values ('sms', 'Texts', 500, '2026-11-01', c3);
  perform public.nrr_generate_report(c3, 'monthly', '2026-11-01', '2026-11-30');
  begin j := public.nrr_delete_client(c3, 'RV Delete'); ok := true; exception when others then ok := false; msg := sqlerrm; end;
  perform set_config('request.jwt.claim.sub', '', true);
  select count(*) into n from (
    select client_id from public.nrr_quotations where client_id = c3 union all select client_id from public.nrr_quotation_events where client_id = c3
    union all select client_id from public.nrr_quotation_versions where client_id = c3 union all select client_id from public.nrr_capacity_slots where client_id = c3
    union all select client_id from public.nrr_capacity_claims where client_id = c3 union all select client_id from public.nrr_capacity_events where client_id = c3
    union all select client_id from public.nrr_jobs where client_id = c3 union all select client_id from public.nrr_job_events where client_id = c3
    union all select client_id from public.nrr_reports where client_id = c3) x;
  perform pg_temp.ck('client without financial history deletes cleanly', ok and n = 0 and not exists (select 1 from public.nrr_clients where id = c3), coalesce(msg, n::text));
  perform pg_temp.ck('shared cost kept, unlinked from the deleted client', exists (select 1 from public.nrr_operating_costs where description = 'Texts' and client_id is null));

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
