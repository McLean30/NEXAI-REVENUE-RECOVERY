-- =============================================================================
-- ROLLBACK for 20261222130000_nrr_scheduled_jobs.sql (LOCAL rehearsal first).
-- First unschedule any cron job created by scripts/db/scheduling/activate-scheduled-jobs.sql:
--   select cron.unschedule('nrr-due-jobs');
-- Run history (nrr_job_runs) is dropped. Opportunity scans and prospect audit
-- logs written by jobs are kept.
-- =============================================================================
begin;

drop trigger if exists nrr_revenue_scenarios_prospect_live on public.nrr_revenue_scenarios;
drop function if exists nrr_private.prospect_scenario_guard();
drop policy if exists "nrr scenarios view" on public.nrr_revenue_scenarios;
create policy "nrr scenarios view" on public.nrr_revenue_scenarios for select to authenticated
  using ((client_id is not null and nrr_private.can_view_client(client_id)) or (prospect_audit_id is not null and nrr_private.is_admin()));

-- Restore the Build 2 scheduled scan (reads nrr_scan_schedule directly).
create or replace function nrr_private.run_scheduled_scans() returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare sch public.nrr_scan_schedule; v_local timestamp := now() at time zone 'Europe/London'; c uuid; v_scan uuid; n int := 0;
begin
  select * into sch from public.nrr_scan_schedule where id = 1 for update;
  if not sch.enabled then return jsonb_build_object('ran', false, 'reason', 'disabled'); end if;
  if v_local::time < sch.local_time then return jsonb_build_object('ran', false, 'reason', 'too_early'); end if;
  if sch.last_run_on is not null and sch.last_run_on >= v_local::date then return jsonb_build_object('ran', false, 'reason', 'already_ran_today'); end if;
  update public.nrr_scan_schedule set last_run_on = v_local::date where id = 1;
  for c in select s.client_id from public.nrr_intel_settings s join public.nrr_clients k on k.id = s.client_id where s.daily_scan_enabled and k.status <> 'archived' loop
    insert into public.nrr_opportunity_scans (client_id, kind, triggered_by, clients_total) values (c, 'incremental', 'schedule', 1) returning id into v_scan;
    perform nrr_private.scan_client(v_scan, c);
    perform nrr_private.finish_scan(v_scan);
    n := n + 1;
  end loop;
  return jsonb_build_object('ran', true, 'clients', n, 'local_date', v_local::date);
end;
$$;
revoke all on function nrr_private.run_scheduled_scans() from public, anon, authenticated;

drop function if exists public.nrr_run_job_now(text);
drop function if exists nrr_private.run_due_jobs(timestamptz);
drop function if exists nrr_private.run_job(text, text, timestamptz, uuid);
drop function if exists nrr_private.job_prospect_cleanup();
drop function if exists nrr_private.job_daily_opportunity_scan(timestamptz);
drop function if exists nrr_private.job_is_due(public.nrr_job_schedules, timestamptz);
drop function if exists nrr_private.job_run_key(text, timestamptz);
drop table if exists public.nrr_job_runs;
drop table if exists public.nrr_job_schedules;

commit;
