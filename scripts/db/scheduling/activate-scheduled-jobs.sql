-- =============================================================================
-- ACTIVATION (NOT RUN). Turns on the NRR scheduled jobs on a Supabase project.
-- Prerequisites, in order:
--   1. Migrations up to 20261222130000_nrr_scheduled_jobs applied and reviewed.
--   2. A backup taken. The pg_cron extension enabled (Database > Extensions).
--   3. No other scheduler calls nrr_private.run_scheduled_scans() or
--      nrr_private.prospect_cleanup() (check: select * from cron.job;).
--   4. A manual run of each job from Customer Intelligence > Catalogue >
--      Scheduled jobs has succeeded.
-- This creates ONE cron entry. run_due_jobs decides what is due (08:00 UK
-- time for the scan, hourly for cleanup), so there are never two schedulers.
-- =============================================================================
select cron.schedule('nrr-due-jobs', '*/15 * * * *', $$select nrr_private.run_due_jobs()$$);
-- Then switch on the jobs you want (either or both):
update public.nrr_job_schedules set enabled = true, updated_at = now() where job = 'prospect_cleanup';
update public.nrr_job_schedules set enabled = true, updated_at = now() where job = 'daily_opportunity_scan';
-- The daily scan only scans clients whose Customer Intelligence setting "daily scan" is on.
-- Check after the next quarter hour:
--   select job, trigger, status, error, started_at from public.nrr_job_runs order by started_at desc limit 10;
