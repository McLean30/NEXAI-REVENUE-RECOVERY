-- =============================================================================
-- ROLLBACK for 20261225120000_nrr_pilot_corrections.sql (LOCAL rehearsal first).
-- Drops late-confirmation rechecks and individually personalised campaign emails.
-- Recheck history and individual-send records are lost; replies and campaigns stay.
-- =============================================================================
begin;
do $$
declare r record;
begin
  for r in select definition from nrr_private.replaced_functions where migration = '20261225120000' loop
    execute r.definition;
  end loop;
end;
$$;
delete from nrr_private.replaced_functions where migration = '20261225120000';
drop function if exists public.nrr_unsubscribe(text, text, uuid, boolean, text);
drop function if exists public.nrr_personal_email_summary(uuid);
drop function if exists public.nrr_personal_email_reconcile(uuid, text, text);
drop function if exists public.nrr_personal_email_finish(uuid, text, text, text, text, text);
drop function if exists public.nrr_personal_email_claim(uuid, text, int);
drop function if exists public.nrr_personal_email_approve(uuid, text, int);
drop function if exists public.nrr_set_delivery_mode(uuid, text);
drop table if exists public.nrr_campaign_recipient_sends;
alter table public.nrr_campaigns drop column if exists individual_count, drop column if exists individual_fingerprint, drop column if exists individual_approved_by,
  drop column if exists individual_approved_at, drop column if exists delivery_mode;
drop table if exists nrr_private.personal_email_config;

delete from public.nrr_worker_runs where worker in ('reply_recheck', 'personal_email');
delete from public.nrr_worker_leases where name in ('reply_recheck', 'personal_email');
alter table public.nrr_worker_runs drop constraint nrr_worker_runs_worker_check;
alter table public.nrr_worker_runs add constraint nrr_worker_runs_worker_check check (worker in ('followup_dispatch', 'alert_dispatch', 'daily_summary'));
alter table public.nrr_worker_leases drop constraint nrr_worker_leases_name_check;
alter table public.nrr_worker_leases add constraint nrr_worker_leases_name_check check (name in ('followup_dispatch', 'alert_dispatch', 'daily_summary'));

drop trigger if exists nrr_reply_dispatches_owner_resolution on public.nrr_reply_dispatches;
drop trigger if exists nrr_reply_dispatches_recheck on public.nrr_reply_dispatches;
drop function if exists nrr_private.reply_dispatch_owner_resolution();
drop function if exists public.nrr_reply_recheck_result(text, uuid, uuid, text, text, text, text);
drop function if exists public.nrr_reply_recheck_due(text, int, uuid);
drop function if exists public.nrr_reply_dispatch_candidate(text, uuid, text, text);
drop function if exists nrr_private.reply_dispatch_schedule_recheck();
drop function if exists nrr_private.recheck_max();
drop function if exists nrr_private.recheck_delay(int);
drop table if exists public.nrr_reply_recheck_log;
alter table public.nrr_reply_dispatches drop column if exists late_confirmed_at, drop column if exists resolution, drop column if exists candidate_internet_message_id,
  drop column if exists candidate_provider_message_id, drop column if exists next_recheck_at, drop column if exists recheck_attempts;
commit;
