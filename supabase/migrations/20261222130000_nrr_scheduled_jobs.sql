-- =============================================================================
-- NRR · Stage 4 Build 3 correction A2: native scheduled jobs (DISABLED)
--
-- One registry and run history for the two recurring Build 2 jobs:
--   * daily_opportunity_scan  08:00 Europe/London, incremental, per opted-in client
--   * prospect_cleanup        hourly purge of expired prospect audits
--
-- Nothing runs on its own. Both rows are enabled = false, and no pg_cron job
-- is created here. scripts/db/scheduling/activate-scheduled-jobs.sql shows the
-- single cron entry (nrr_private.run_due_jobs every 15 minutes); it is NOT run.
--
-- Guarantees:
--   * idempotency: a scheduled run has a key (London date for the daily scan,
--     UTC hour for cleanup) and (job, run_key) is unique, so a job runs at most
--     once per key however often the tick fires;
--   * overlap protection: a transaction-level advisory lock per job; a second
--     caller records a 'skipped' run instead of waiting or running twice;
--   * failures are recorded with the error and never retried automatically for
--     the same key (an owner/admin can run the job manually);
--   * expired prospect data is unreadable from its expiry instant, whether or
--     not cleanup has run (policies and functions compare expires_at > now()).
--
-- ROLLBACK: supabase/rollbacks/20261222130000_nrr_scheduled_jobs.rollback.sql
-- =============================================================================

create table public.nrr_job_schedules (
  job          text primary key check (job in ('daily_opportunity_scan', 'prospect_cleanup')),
  enabled      boolean not null default false,
  cadence      text not null check (cadence in ('daily', 'hourly')),
  local_time   time,
  timezone     text not null default 'Europe/London' check (timezone = 'Europe/London'),
  description  text not null,
  updated_by   uuid,
  updated_at   timestamptz not null default now(),
  constraint nrr_job_daily_time check ((cadence = 'daily') = (local_time is not null))
);
insert into public.nrr_job_schedules (job, enabled, cadence, local_time, description)
select 'daily_opportunity_scan', false, 'daily', coalesce((select local_time from public.nrr_scan_schedule where id = 1), '08:00'),
       'Incremental opportunity scan for clients with the daily scan switched on.';
insert into public.nrr_job_schedules (job, enabled, cadence, local_time, description)
values ('prospect_cleanup', false, 'hourly', null, 'Permanently deletes expired prospect audits, their rows and their scenarios.');
comment on table public.nrr_job_schedules is 'Recurring NRR jobs. DISABLED by default; no scheduler is created by migrations.';

create table public.nrr_job_runs (
  id           uuid primary key default gen_random_uuid(),
  job          text not null references public.nrr_job_schedules (job),
  run_key      text not null check (char_length(run_key) <= 80),
  trigger      text not null check (trigger in ('schedule', 'manual')),
  status       text not null check (status in ('running', 'succeeded', 'partial', 'failed', 'skipped')),
  result       jsonb not null default '{}' check (jsonb_typeof(result) = 'object'),
  error        text check (char_length(error) <= 1000),
  started_by   uuid,
  started_at   timestamptz not null default now(),
  finished_at  timestamptz,
  duration_ms  int,
  unique (job, run_key)
);
create index nrr_job_runs_recent_idx on public.nrr_job_runs (job, started_at desc);
comment on table public.nrr_job_runs is 'Run history for nrr_job_schedules. One scheduled run per (job, run_key).';

-- -----------------------------------------------------------------------------
-- Keys and due checks (pure; p_now is a parameter so DST can be tested)
-- -----------------------------------------------------------------------------
create function nrr_private.job_run_key(p_cadence text, p_now timestamptz) returns text language sql immutable set search_path = '' as $$
  select case p_cadence
    when 'daily' then to_char((p_now at time zone 'Europe/London')::date, 'YYYY-MM-DD')
    -- UTC hour: the repeated 01:00 hour in October can't produce two runs with one key.
    else to_char(p_now at time zone 'UTC', 'YYYY-MM-DD"T"HH24"Z"') end;
$$;

create function nrr_private.job_is_due(s public.nrr_job_schedules, p_now timestamptz) returns boolean language sql stable set search_path = '' as $$
  select s.enabled
     and (s.cadence <> 'daily' or (p_now at time zone 'Europe/London')::time >= s.local_time)
     and not exists (select 1 from public.nrr_job_runs r where r.job = s.job and r.run_key = nrr_private.job_run_key(s.cadence, p_now));
$$;

-- -----------------------------------------------------------------------------
-- Job bodies
-- -----------------------------------------------------------------------------
create function nrr_private.job_daily_opportunity_scan(p_now timestamptz) returns jsonb
language plpgsql volatile security definer set search_path = '' set jit = off as $$
declare c uuid; v_scan uuid; n int := 0; failed int := 0;
begin
  for c in select s.client_id from public.nrr_intel_settings s join public.nrr_clients k on k.id = s.client_id
           where s.daily_scan_enabled and k.status <> 'archived' order by s.client_id loop
    insert into public.nrr_opportunity_scans (client_id, kind, triggered_by, clients_total) values (c, 'incremental', 'schedule', 1) returning id into v_scan;
    begin
      perform nrr_private.scan_client(v_scan, c);
      perform nrr_private.finish_scan(v_scan);
      n := n + 1;
    exception when others then
      -- One client's failure doesn't stop the others; its scan row records the error.
      perform nrr_private.finish_scan(v_scan, left(sqlerrm, 500));
      failed := failed + 1;
    end;
  end loop;
  update public.nrr_scan_schedule set last_run_on = (p_now at time zone 'Europe/London')::date where id = 1;
  return jsonb_build_object('clients_scanned', n, 'clients_failed', failed, 'local_date', (p_now at time zone 'Europe/London')::date);
end;
$$;

create function nrr_private.job_prospect_cleanup() returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare v_scenarios int; v_rows int; v_audits int;
begin
  select count(*) into v_scenarios from public.nrr_revenue_scenarios s join public.nrr_prospect_audits a on a.id = s.prospect_audit_id where a.expires_at <= now();
  select count(*) into v_rows from public.nrr_prospect_rows r join public.nrr_prospect_audits a on a.id = r.audit_id where a.expires_at <= now();
  v_audits := nrr_private.prospect_cleanup();
  return jsonb_build_object('audits_deleted', v_audits, 'rows_deleted', v_rows, 'scenarios_deleted', v_scenarios);
end;
$$;

-- -----------------------------------------------------------------------------
-- Runner: lock, key, record, run, record outcome
-- -----------------------------------------------------------------------------
create function nrr_private.run_job(p_job text, p_trigger text, p_now timestamptz default now(), p_actor uuid default null) returns jsonb
language plpgsql volatile security definer set search_path = '' set jit = off as $$
declare s public.nrr_job_schedules; v_key text; v_run uuid; v_res jsonb; v_status text; v_t0 timestamptz := clock_timestamp();
begin
  select * into s from public.nrr_job_schedules where job = p_job;
  if s.job is null then raise exception 'Unknown job %', p_job using errcode = '22023'; end if;
  if p_trigger not in ('schedule', 'manual') then raise exception 'Unknown trigger' using errcode = '22023'; end if;

  if not pg_try_advisory_xact_lock(hashtext('nrr_job'), hashtext(p_job)) then
    insert into public.nrr_job_runs (job, run_key, trigger, status, result, started_by, finished_at, duration_ms)
    values (p_job, 'skipped:' || gen_random_uuid(), p_trigger, 'skipped', jsonb_build_object('reason', 'already_running'), p_actor, now(), 0);
    return jsonb_build_object('job', p_job, 'status', 'skipped', 'reason', 'already_running');
  end if;

  v_key := case p_trigger when 'schedule' then nrr_private.job_run_key(s.cadence, p_now) else 'manual:' || gen_random_uuid() end;
  insert into public.nrr_job_runs (job, run_key, trigger, status, started_by)
  values (p_job, v_key, p_trigger, 'running', p_actor)
  on conflict (job, run_key) do nothing returning id into v_run;
  if v_run is null then
    return jsonb_build_object('job', p_job, 'status', 'skipped', 'reason', 'already_ran', 'run_key', v_key);
  end if;

  begin
    v_res := case p_job
      when 'daily_opportunity_scan' then nrr_private.job_daily_opportunity_scan(p_now)
      when 'prospect_cleanup' then nrr_private.job_prospect_cleanup() end;
    v_status := case when coalesce((v_res ->> 'clients_failed')::int, 0) > 0 then 'partial' else 'succeeded' end;
    update public.nrr_job_runs set status = v_status, result = v_res, finished_at = clock_timestamp(),
      duration_ms = (extract(epoch from clock_timestamp() - v_t0) * 1000)::int where id = v_run;
  exception when others then
    -- The body's changes roll back to the block's savepoint; the failed run stays visible.
    v_status := 'failed';
    update public.nrr_job_runs set status = 'failed', error = left(sqlerrm, 1000), finished_at = clock_timestamp(),
      duration_ms = (extract(epoch from clock_timestamp() - v_t0) * 1000)::int where id = v_run;
  end;
  return jsonb_build_object('job', p_job, 'status', v_status, 'run_id', v_run, 'run_key', v_key, 'result', coalesce(v_res, '{}'::jsonb));
end;
$$;

/** The ONE scheduler entry point (pg_cron, every 15 minutes, once activated). Runs each enabled job that is due. */
create function nrr_private.run_due_jobs(p_now timestamptz default now()) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare s public.nrr_job_schedules; out jsonb := '[]';
begin
  for s in select * from public.nrr_job_schedules order by job loop
    if nrr_private.job_is_due(s, p_now) then
      out := out || jsonb_build_array(nrr_private.run_job(s.job, 'schedule', p_now));
    end if;
  end loop;
  return jsonb_build_object('at', p_now, 'runs', out);
end;
$$;

-- The Build 2 entry point now goes through the same runner (one scheduler, one history).
create or replace function nrr_private.run_scheduled_scans() returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare s public.nrr_job_schedules;
begin
  select * into s from public.nrr_job_schedules where job = 'daily_opportunity_scan';
  if not s.enabled then return jsonb_build_object('ran', false, 'reason', 'disabled'); end if;
  if not nrr_private.job_is_due(s, now()) then return jsonb_build_object('ran', false, 'reason', 'not_due'); end if;
  return nrr_private.run_job('daily_opportunity_scan', 'schedule', now());
end;
$$;

/** Manual run by an owner/admin. Works while the schedule is disabled; still one at a time. */
create function public.nrr_run_job_now(p_job text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform nrr_private.require_admin();
  return nrr_private.run_job(p_job, 'manual', now(), auth.uid());
end;
$$;

-- -----------------------------------------------------------------------------
-- Expired prospect data is unreadable at expiry, even before cleanup runs
-- -----------------------------------------------------------------------------
drop policy "nrr scenarios view" on public.nrr_revenue_scenarios;
create policy "nrr scenarios view" on public.nrr_revenue_scenarios for select to authenticated
  using ((client_id is not null and nrr_private.can_view_client(client_id))
      or (prospect_audit_id is not null and nrr_private.is_admin()
          and exists (select 1 from public.nrr_prospect_audits a where a.id = prospect_audit_id and a.expires_at > now())));

create or replace function nrr_private.prospect_scenario_guard() returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if new.prospect_audit_id is not null
     and not exists (select 1 from public.nrr_prospect_audits a where a.id = new.prospect_audit_id and a.expires_at > now()) then
    raise exception 'Prospect audit not found or expired' using errcode = 'P0002';
  end if;
  return new;
end;
$$;
create trigger nrr_revenue_scenarios_prospect_live before insert or update on public.nrr_revenue_scenarios
  for each row execute function nrr_private.prospect_scenario_guard();

-- -----------------------------------------------------------------------------
-- Access
-- -----------------------------------------------------------------------------
alter table public.nrr_job_schedules enable row level security;
alter table public.nrr_job_runs enable row level security;
create policy "nrr job schedules admin" on public.nrr_job_schedules for select to authenticated using (nrr_private.is_admin());
create policy "nrr job runs admin" on public.nrr_job_runs for select to authenticated using (nrr_private.is_admin());
revoke all on public.nrr_job_schedules, public.nrr_job_runs from anon;
revoke insert, update, delete, truncate on public.nrr_job_schedules, public.nrr_job_runs from authenticated;

revoke all on function nrr_private.job_run_key(text, timestamptz), nrr_private.job_is_due(public.nrr_job_schedules, timestamptz),
  nrr_private.job_daily_opportunity_scan(timestamptz), nrr_private.job_prospect_cleanup(), nrr_private.run_job(text, text, timestamptz, uuid),
  nrr_private.run_due_jobs(timestamptz), nrr_private.prospect_scenario_guard() from public, anon, authenticated;
revoke all on function public.nrr_run_job_now(text) from public, anon;
grant execute on function public.nrr_run_job_now(text) to authenticated;
