-- =============================================================================
-- Live mode: campaign workflow RLS / integrity test (analyses, campaigns,
-- replies, revenue). Same safety pattern as the other tests: one DO block that
-- ALWAYS ends by raising NRR_RLS_REPORT, so every fixture is rolled back.
-- LOCAL database only (see verify-migrations.sh). Fictional fixtures only.
-- =============================================================================
do $test$
declare
  u_owner uuid := gen_random_uuid(); u_op_a uuid := gen_random_uuid(); u_op_b uuid := gen_random_uuid();
  u_viewer uuid := gen_random_uuid(); u_out uuid := gen_random_uuid();
  c1 uuid := gen_random_uuid(); c2 uuid := gen_random_uuid();
  a1 uuid; a2 uuid; camp1 uuid; camp2 uuid; rep1 uuid; rep2 uuid; rev1 uuid;
  n int; t text; ok boolean; v_text text; v_big bigint;
  passed int := 0; failed int := 0; report text := '';
begin
  -- This suite tests the legacy ledger's own rules. Its history-only mode (20261220170000)
  -- is tested in nrr-migration-review-test.sql; switch it off here (rolled back at the end).
  if exists (select 1 from pg_trigger where tgname = 'nrr_revenue_entries_history_only') then
    execute 'alter table public.nrr_revenue_entries disable trigger nrr_revenue_entries_history_only';
  end if;
  insert into auth.users (id, email, email_confirmed_at) values
    (u_owner, 'nrr-wf-owner@nexai.test', now()), (u_op_a, 'nrr-wf-op-a@nexai.test', now()),
    (u_op_b, 'nrr-wf-op-b@nexai.test', now()), (u_viewer, 'nrr-wf-viewer@nexai.test', now()),
    (u_out, 'nrr-wf-out@nexai.test', now());
  perform nrr_private.grant_staff('nrr-wf-owner@nexai.test', 'owner', 'WF Owner');
  perform nrr_private.grant_staff('nrr-wf-op-a@nexai.test', 'operator', 'WF Operator A');
  perform nrr_private.grant_staff('nrr-wf-op-b@nexai.test', 'operator', 'WF Operator B');
  perform nrr_private.grant_staff('nrr-wf-viewer@nexai.test', 'viewer', 'WF Viewer');
  insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status) values
    (c1, 'WF One', 'Dental', 'Contact One', 'one@wf.test', 10, 'active'),
    (c2, 'WF Two', 'Automotive', 'Contact Two', 'two@wf.test', 8, 'active');
  insert into public.nrr_client_access (client_id, user_id, access_level) values
    (c1, u_op_a, 'manage'), (c2, u_op_b, 'manage'), (c1, u_viewer, 'view');

  -- ------------------------------------------------------------- anonymous
  perform set_config('request.jwt.claim.sub', '', true);
  execute 'set local role anon';
  foreach t in array array['nrr_campaign_analyses', 'nrr_campaigns', 'nrr_replies', 'nrr_revenue_entries'] loop
    begin execute format('select count(*) from public.%I', t) into n; ok := false;
    exception when insufficient_privilege then ok := true; end;
    if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[anon reads ' || t || ']'; end if;
  end loop;
  execute 'reset role';

  -- ------------------------------------------------------------- operator A writes for client 1
  perform set_config('request.jwt.claim.sub', u_op_a::text, true);
  execute 'set local role authenticated';
  insert into public.nrr_campaign_analyses (client_id, target_customer, campaign_goal, input_summary, result)
  values (c1, 'Past customers', 'Reactivate', '{"total_contacts": 12}', '{"recommended_segment": "Lapsed"}') returning id into a1;
  insert into public.nrr_campaigns (client_id, analysis_id, name, target_segment, subject_lines, subject, email_body, call_to_action)
  values (c1, a1, 'Spring reminder', 'Lapsed', '["Hello"]', 'Hello', 'Hello {{ contact.FIRSTNAME|default:"there" }},', 'Reply to book')
  returning id into camp1;
  insert into public.nrr_replies (client_id, campaign_id, campaign_name, reply_text, category, summary, recommended_action)
  values (c1, camp1, 'Spring reminder', 'Yes please', 'interested', 'Interested', 'Call them') returning id into rep1;
  insert into public.nrr_revenue_entries (client_id, reply_id, description, sale_date, sale_amount_pence, commission_rate)
  values (c1, rep1, 'Boiler service', '2026-12-01', 123455, 7.5) returning id into rev1;
  if a1 is not null and camp1 is not null and rep1 is not null and rev1 is not null then passed := passed + 1;
  else failed := failed + 1; report := report || ' FAIL[operator A insert]'; end if;

  select created_by::text into v_text from public.nrr_campaigns where id = camp1;
  if v_text = u_op_a::text then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[created_by not set]'; end if;

  -- deterministic commission: floor((123455 * 750 + 5000) / 10000) = 9259
  select commission_pence into v_big from public.nrr_revenue_entries where id = rev1;
  if v_big = 9259 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[commission ' || coalesce(v_big::text, 'null') || ']'; end if;

  -- operator A cannot write for client 2
  begin insert into public.nrr_campaigns (client_id, name, target_segment, email_body) values (c2, 'x', 'y', 'z'); ok := false;
  exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[op A wrote client 2]'; end if;

  -- no 'approved' / 'sent' state exists
  begin update public.nrr_campaigns set status = 'approved' where id = camp1; ok := false;
  exception when check_violation then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[approved status allowed]'; end if;

  -- Brevo record must be a consistent draft record
  begin update public.nrr_campaigns set brevo_campaign_id = '123' where id = camp1; ok := false;
  exception when check_violation then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[inconsistent brevo record]'; end if;
  begin update public.nrr_campaigns set brevo_campaign_id = '123', brevo_campaign_status = 'sent', brevo_created_at = now() where id = camp1; ok := false;
  exception when check_violation then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[brevo status sent allowed]'; end if;
  update public.nrr_campaigns set brevo_campaign_id = '123456', brevo_campaign_status = 'draft', brevo_created_at = now(), brevo_content_fingerprint = 'f1' where id = camp1;
  select brevo_campaign_id into v_text from public.nrr_campaigns where id = camp1;
  if v_text = '123456' then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[brevo draft not recorded]'; end if;

  -- reply safety flags are mandatory
  begin insert into public.nrr_replies (client_id, campaign_name, reply_text, category, summary, recommended_action, requires_human)
    values (c1, 'x', 'y', 'interested', 's', 'a', false); ok := false;
  exception when check_violation then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[requires_human false allowed]'; end if;
  begin insert into public.nrr_replies (client_id, campaign_name, reply_text, category, summary, recommended_action, stop_followups)
    values (c1, 'x', 'y', 'interested', 's', 'a', false); ok := false;
  exception when check_violation then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[stop_followups false allowed]'; end if;
  begin insert into public.nrr_replies (client_id, campaign_name, reply_text, category, summary, recommended_action)
    values (c1, 'x', 'y', 'hot_lead', 's', 'a'); ok := false;
  exception when check_violation then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[unknown category allowed]'; end if;

  -- lead status is a manual record
  update public.nrr_replies set lead_status = 'appointment_booked', note = 'Spoke to client' where id = rep1;
  select lead_status into v_text from public.nrr_replies where id = rep1;
  if v_text = 'appointment_booked' then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[lead status update]'; end if;

  -- analyses are immutable; nothing can be deleted
  begin update public.nrr_campaign_analyses set campaign_goal = 'changed' where id = a1; ok := false;
  exception when insufficient_privilege or raise_exception then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[analysis updated]'; end if;
  foreach t in array array['nrr_campaign_analyses', 'nrr_campaigns', 'nrr_replies', 'nrr_revenue_entries'] loop
    begin execute format('delete from public.%I where client_id = $1', t) using c1; ok := false;
    exception when insufficient_privilege then ok := true; end;
    if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[delete allowed on ' || t || ']'; end if;
  end loop;

  -- rows can't move client
  begin update public.nrr_replies set client_id = c2 where id = rep1; ok := false;
  exception when insufficient_privilege or raise_exception then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[reply moved client]'; end if;
  execute 'reset role';

  -- ------------------------------------------------------------- operator B (client 2)
  perform set_config('request.jwt.claim.sub', u_op_b::text, true);
  execute 'set local role authenticated';
  insert into public.nrr_campaign_analyses (client_id, target_customer, campaign_goal, result)
  values (c2, 'Drivers', 'Service', '{}') returning id into a2;
  insert into public.nrr_campaigns (client_id, name, target_segment, email_body) values (c2, 'B', 'Drivers', 'Hello') returning id into camp2;
  foreach t in array array['nrr_campaign_analyses', 'nrr_campaigns', 'nrr_replies', 'nrr_revenue_entries'] loop
    execute format('select count(*) from public.%I where client_id = $1', t) using c1 into n;
    if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[op B sees client 1 ' || t || ']'; end if;
  end loop;
  -- cross-client links are refused
  begin insert into public.nrr_campaigns (client_id, analysis_id, name, target_segment, email_body) values (c2, a1, 'x', 'y', 'z'); ok := false;
  exception when raise_exception then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[campaign linked to other client analysis]'; end if;
  begin insert into public.nrr_replies (client_id, campaign_id, campaign_name, reply_text, category, summary, recommended_action)
    values (c2, camp1, 'x', 'y', 'other', 's', 'a') returning id into rep2; ok := false;
  exception when raise_exception then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[reply linked to other client campaign]'; end if;
  execute 'reset role';

  -- ------------------------------------------------------------- viewer (client 1, read-only)
  perform set_config('request.jwt.claim.sub', u_viewer::text, true);
  execute 'set local role authenticated';
  select count(*) into n from public.nrr_campaigns where client_id = c1;
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[viewer cannot read client 1]'; end if;
  select count(*) into n from public.nrr_campaigns where client_id = c2;
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[viewer reads client 2]'; end if;
  begin insert into public.nrr_replies (client_id, campaign_name, reply_text, category, summary, recommended_action)
    values (c1, 'x', 'y', 'other', 's', 'a'); ok := false;
  exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[viewer inserted]'; end if;
  update public.nrr_replies set lead_status = 'closed' where id = rep1;
  execute 'reset role';
  select lead_status into v_text from public.nrr_replies where id = rep1;
  if v_text = 'appointment_booked' then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[viewer updated]'; end if;

  -- ------------------------------------------------------------- outsider (no staff membership)
  perform set_config('request.jwt.claim.sub', u_out::text, true);
  execute 'set local role authenticated';
  foreach t in array array['nrr_campaign_analyses', 'nrr_campaigns', 'nrr_replies', 'nrr_revenue_entries'] loop
    execute format('select count(*) from public.%I', t) into n;
    if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[outsider reads ' || t || ']'; end if;
  end loop;
  begin insert into public.nrr_campaigns (client_id, name, target_segment, email_body) values (c1, 'x', 'y', 'z'); ok := false;
  exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[outsider inserted]'; end if;
  execute 'reset role';

  -- ------------------------------------------------------------- owner sees everything; audit trail written
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  select count(*) into n from public.nrr_campaigns;
  if n = 2 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[owner campaign count ' || n || ']'; end if;
  select count(*) into n from public.nrr_audit_events where entity in ('campaign_analysis', 'campaign', 'reply', 'revenue_entry') and client_id = c1;
  if n >= 5 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[audit events ' || n || ']'; end if;
  select count(*) into n from public.nrr_audit_events where entity = 'campaign' and action = 'brevo_draft_recorded';
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[brevo audit ' || n || ']'; end if;
  execute 'reset role';

  raise exception 'NRR_RLS_REPORT passed=% failed=% %', passed, failed, report;
end;
$test$;
