-- =============================================================================
-- Scheduled jobs (Build 3 correction A2): due checks across DST, idempotency,
-- failure visibility, manual runs, and expired prospect data.
-- Ends with NRR_RLS_REPORT (everything rolls back). LOCAL database only. Fictional data.
-- =============================================================================
create temp table if not exists t_results (name text, ok boolean, detail text);
grant all on t_results to public;
create or replace function pg_temp.ck(p_name text, p_ok boolean, p_detail text default null) returns void language sql as $$
  insert into t_results values (p_name, coalesce(p_ok, false), p_detail);
$$;
create or replace function pg_temp.due(p_job text, p_at timestamptz) returns boolean language sql as $$
  select nrr_private.job_is_due(s, p_at) from public.nrr_job_schedules s where s.job = p_job;
$$;

do $test$
declare
  u_owner uuid := gen_random_uuid(); u_op uuid := gen_random_uuid();
  c1 uuid := gen_random_uuid(); c2 uuid := gen_random_uuid(); k1 uuid := gen_random_uuid();
  pa_live uuid := gen_random_uuid(); pa_old uuid := gen_random_uuid(); sc_old uuid := gen_random_uuid(); sc_live uuid := gen_random_uuid();
  j jsonb; n int; ok boolean; v text;
  passed int; failed int; report text;
begin
  insert into auth.users (id, email, email_confirmed_at) values (u_owner, 'nrr-sj-owner@nexai.test', now()), (u_op, 'nrr-sj-op@nexai.test', now());
  perform nrr_private.grant_staff('nrr-sj-owner@nexai.test', 'owner', 'SJ Owner');
  perform nrr_private.grant_staff('nrr-sj-op@nexai.test', 'operator', 'SJ Operator');
  insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status) values
    (c1, 'SJ Heating', 'Heating', 'Contact', 'c@sj.test', 10, 'active'), (c2, 'SJ Plumbing', 'Plumbing', 'Contact', 'p@sj.test', 10, 'active');
  insert into public.nrr_contacts (id, client_id, email, first_name) values (k1, c1, 'one@sj.test', 'One');
  insert into public.nrr_intel_settings (client_id, daily_scan_enabled) values (c1, true), (c2, false)
    on conflict (client_id) do update set daily_scan_enabled = excluded.daily_scan_enabled;

  -- 1. Disabled by default: nothing is ever due, nothing runs.
  perform pg_temp.ck('both jobs disabled by default', (select count(*) from public.nrr_job_schedules where enabled) = 0);
  j := nrr_private.run_due_jobs('2026-12-21 09:00Z');
  perform pg_temp.ck('disabled: run_due_jobs runs nothing', jsonb_array_length(j -> 'runs') = 0 and not exists (select 1 from public.nrr_job_runs), j::text);
  perform pg_temp.ck('legacy entry point also respects disabled', nrr_private.run_scheduled_scans() ->> 'reason' = 'disabled');

  update public.nrr_job_schedules set enabled = true;

  -- 2. 08:00 Europe/London across the year and both DST changes.
  perform pg_temp.ck('winter 07:59 GMT not due', not pg_temp.due('daily_opportunity_scan', '2026-12-21 07:59Z'));
  perform pg_temp.ck('winter 08:00 GMT due', pg_temp.due('daily_opportunity_scan', '2026-12-21 08:00Z'));
  perform pg_temp.ck('summer 07:59 BST (06:59Z) not due', not pg_temp.due('daily_opportunity_scan', '2026-07-01 06:59Z'));
  perform pg_temp.ck('summer 08:00 BST (07:00Z) due', pg_temp.due('daily_opportunity_scan', '2026-07-01 07:00Z'));
  perform pg_temp.ck('clocks forward day: due at 07:00Z (08:00 BST)', pg_temp.due('daily_opportunity_scan', '2026-03-29 07:00Z') and not pg_temp.due('daily_opportunity_scan', '2026-03-29 06:59Z'));
  perform pg_temp.ck('clocks back day: due at 08:00Z (08:00 GMT)', pg_temp.due('daily_opportunity_scan', '2026-10-25 08:00Z') and not pg_temp.due('daily_opportunity_scan', '2026-10-25 07:59Z'));
  perform pg_temp.ck('daily key is the London date (00:30 BST = 23:30Z previous UTC day)', nrr_private.job_run_key('daily', '2026-03-29 23:30Z') = '2026-03-30');
  perform pg_temp.ck('repeated 01:xx hour in October gives two distinct hourly keys',
    nrr_private.job_run_key('hourly', '2026-10-25 00:30Z') <> nrr_private.job_run_key('hourly', '2026-10-25 01:30Z'));

  -- 3. Idempotency: many ticks, one run per key.
  j := nrr_private.run_due_jobs('2026-12-21 08:00Z');
  perform pg_temp.ck('first due tick runs both jobs', jsonb_array_length(j -> 'runs') = 2, j::text);
  perform nrr_private.run_due_jobs('2026-12-21 08:15Z');
  perform nrr_private.run_due_jobs('2026-12-21 08:30Z');
  perform pg_temp.ck('scan ran once that day', (select count(*) from public.nrr_job_runs where job = 'daily_opportunity_scan') = 1);
  perform pg_temp.ck('cleanup ran once per UTC hour', (select count(*) from public.nrr_job_runs where job = 'prospect_cleanup') = 1);
  perform nrr_private.run_due_jobs('2026-12-21 09:00Z');
  perform pg_temp.ck('next hour: cleanup again, scan not again',
    (select count(*) from public.nrr_job_runs where job = 'prospect_cleanup') = 2 and (select count(*) from public.nrr_job_runs where job = 'daily_opportunity_scan') = 1);
  perform nrr_private.run_due_jobs('2026-12-22 08:05Z');
  perform pg_temp.ck('next London day: scan runs again', (select count(*) from public.nrr_job_runs where job = 'daily_opportunity_scan') = 2);
  perform pg_temp.ck('scan run succeeded and scanned only the opted-in client',
    (select bool_and(status = 'succeeded' and (result ->> 'clients_scanned')::int = 1) from public.nrr_job_runs where job = 'daily_opportunity_scan'));
  perform pg_temp.ck('scheduled scan rows recorded per client', (select count(*) from public.nrr_opportunity_scans where triggered_by = 'schedule' and client_id = c1) = 2
    and not exists (select 1 from public.nrr_opportunity_scans where client_id = c2));
  perform pg_temp.ck('legacy schedule row shows last run date', (select last_run_on from public.nrr_scan_schedule where id = 1) = date '2026-12-22');

  -- 4. Failure is recorded, visible and not retried automatically for the same key.
  create or replace function nrr_private.job_prospect_cleanup() returns jsonb language plpgsql as $f$ begin raise exception 'simulated cleanup failure'; end $f$;
  j := nrr_private.run_due_jobs('2026-12-22 10:00Z');
  perform pg_temp.ck('failed run recorded with its error',
    exists (select 1 from public.nrr_job_runs where job = 'prospect_cleanup' and run_key = '2026-12-22T10Z' and status = 'failed' and error like '%simulated cleanup failure%'), j::text);
  perform nrr_private.run_due_jobs('2026-12-22 10:20Z');
  perform pg_temp.ck('no automatic retry within the same key', (select count(*) from public.nrr_job_runs where job = 'prospect_cleanup' and run_key = '2026-12-22T10Z') = 1);

  -- 5. Manual runs: owner/admin only, allowed while disabled.
  update public.nrr_job_schedules set enabled = false;
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  begin perform public.nrr_run_job_now('prospect_cleanup'); ok := false; exception when others then ok := sqlstate = '42501'; end;
  execute 'reset role';
  perform pg_temp.ck('operator cannot run a job', ok);
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  begin perform public.nrr_run_job_now('nonsense'); ok := false; exception when others then ok := true; end;
  j := public.nrr_run_job_now('daily_opportunity_scan');
  n := (select count(*) from public.nrr_job_runs);
  perform pg_temp.ck('owner reads run history', n > 0);
  execute 'reset role';
  perform pg_temp.ck('unknown job refused', ok);
  perform pg_temp.ck('owner manual run works while disabled', j ->> 'status' = 'succeeded'
    and exists (select 1 from public.nrr_job_runs where trigger = 'manual' and started_by = u_owner), j::text);
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  n := (select count(*) from public.nrr_job_runs);
  execute 'reset role';
  perform pg_temp.ck('operators cannot see job history', n = 0);
  perform pg_temp.ck('anon has no manual run', not has_function_privilege('anon', 'public.nrr_run_job_now(text)', 'execute'));
  perform pg_temp.ck('authenticated cannot call the private runner', not has_function_privilege('authenticated', 'nrr_private.run_due_jobs(timestamptz)', 'execute'));

  -- 6. Expired prospect data is unreadable before cleanup, and cleanup purges exactly the prospect data.
  insert into public.nrr_prospect_audits (id, label, input_kind, authority_statement, authority_confirmed_by, retain_contact_details, expires_at, created_by, created_at) values
    (pa_live, 'Live prospect', 'records', 'Owner confirmed authority to analyse.', u_owner, true, now() + interval '5 days', u_owner, now()),
    (pa_old, 'Old prospect', 'records', 'Owner confirmed authority to analyse.', u_owner, true, now() - interval '1 minute', u_owner, now() - interval '10 days');
  insert into public.nrr_prospect_rows (audit_id, row_number, has_name, email_valid, email_present, mobile_valid, first_name, email) values
    (pa_live, 1, true, true, true, false, 'Ann', 'ann@prospect.test'), (pa_old, 1, true, true, true, false, 'Bob', 'bob@prospect.test');
  alter table public.nrr_revenue_scenarios disable trigger nrr_revenue_scenarios_prospect_live;
  insert into public.nrr_revenue_scenarios (id, prospect_audit_id, name, kind, inputs, results) values
    (sc_old, pa_old, 'Old scenario', 'moderate', '{}', '{}'), (sc_live, pa_live, 'Live scenario', 'moderate', '{}', '{}');
  alter table public.nrr_revenue_scenarios enable trigger nrr_revenue_scenarios_prospect_live;

  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  perform pg_temp.ck('expired audit hidden before cleanup', not exists (select 1 from public.nrr_prospect_audits where id = pa_old));
  perform pg_temp.ck('expired rows hidden before cleanup', not exists (select 1 from public.nrr_prospect_rows where audit_id = pa_old));
  perform pg_temp.ck('expired scenarios hidden before cleanup', not exists (select 1 from public.nrr_revenue_scenarios where id = sc_old)
    and exists (select 1 from public.nrr_revenue_scenarios where id = sc_live));
  begin perform public.nrr_scenario_save(null, null, pa_old, 'New', 'moderate', '{}'::jsonb, false); ok := false; exception when others then ok := true; end;
  perform pg_temp.ck('cannot save a scenario on an expired audit', ok);
  begin perform public.nrr_prospect_analyse(pa_old, 12); ok := false; exception when others then ok := sqlstate = 'P0002'; end;
  perform pg_temp.ck('cannot analyse an expired audit', ok);
  execute 'reset role';

  create or replace function nrr_private.job_prospect_cleanup() returns jsonb language plpgsql volatile security definer set search_path = '' as $f$
  declare v_scenarios int; v_rows int; v_audits int;
  begin
    select count(*) into v_scenarios from public.nrr_revenue_scenarios s join public.nrr_prospect_audits a on a.id = s.prospect_audit_id where a.expires_at <= now();
    select count(*) into v_rows from public.nrr_prospect_rows r join public.nrr_prospect_audits a on a.id = r.audit_id where a.expires_at <= now();
    v_audits := nrr_private.prospect_cleanup();
    return jsonb_build_object('audits_deleted', v_audits, 'rows_deleted', v_rows, 'scenarios_deleted', v_scenarios);
  end $f$;
  j := nrr_private.run_job('prospect_cleanup', 'manual');
  perform pg_temp.ck('cleanup reports what it purged', (j -> 'result' ->> 'audits_deleted')::int = 1 and (j -> 'result' ->> 'rows_deleted')::int = 1 and (j -> 'result' ->> 'scenarios_deleted')::int = 1, j::text);
  perform pg_temp.ck('expired audit, rows and scenarios deleted',
    not exists (select 1 from public.nrr_prospect_audits where id = pa_old) and not exists (select 1 from public.nrr_prospect_rows where audit_id = pa_old)
    and not exists (select 1 from public.nrr_revenue_scenarios where id = sc_old));
  perform pg_temp.ck('live audit untouched', exists (select 1 from public.nrr_prospect_rows where audit_id = pa_live) and exists (select 1 from public.nrr_revenue_scenarios where id = sc_live));
  perform pg_temp.ck('metadata-only expiry log kept', exists (select 1 from public.nrr_prospect_audit_log where audit_id = pa_old and action = 'expired' and not (details ? 'email')));
  perform pg_temp.ck('operational client records untouched', exists (select 1 from public.nrr_contacts where id = k1));

  select count(*) filter (where t.ok), count(*) filter (where not t.ok), coalesce(string_agg(' FAIL[' || t.name || coalesce(' ' || t.detail, '') || ']', '') filter (where not t.ok), '')
    into passed, failed, report from t_results t;
  raise exception 'NRR_RLS_REPORT passed=% failed=% %', passed, failed, report;
end;
$test$;
