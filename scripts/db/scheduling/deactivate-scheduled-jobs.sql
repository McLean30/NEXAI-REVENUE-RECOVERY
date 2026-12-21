-- =============================================================================
-- EMERGENCY STOP / DEACTIVATION. Safe to run at any time, in any order.
-- Disabling a job stops it at the next tick even if the cron entry remains.
-- Expired prospect data stays unreadable while cleanup is off (it is filtered
-- by expires_at); it is only deleted once cleanup runs again or is run manually.
-- =============================================================================
update public.nrr_job_schedules set enabled = false, updated_at = now();
select cron.unschedule('nrr-due-jobs') where exists (select 1 from cron.job where jobname = 'nrr-due-jobs');
