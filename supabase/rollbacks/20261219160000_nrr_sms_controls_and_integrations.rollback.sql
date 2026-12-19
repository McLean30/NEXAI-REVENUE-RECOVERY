-- Rollback for 20261219160000_nrr_sms_controls_and_integrations.sql.
-- Removes controls, schedules, provider results and Atlas runs, the NRR 08 columns
-- and the per-device limit. Then re-run, from 20261219130000_nrr_sms_foundations.sql,
-- the CREATE statements of nrr_sms_prepare_batch, nrr_sms_record_submission and
-- nrr_sms_capture_inbound (and their grants) to restore the earlier versions.
begin;
drop function if exists public.nrr_atlas_tool_facts(text, uuid, text);
drop table if exists nrr_private.atlas_tool_config;
drop table if exists public.nrr_atlas_runs, public.nrr_sms_schedules, public.nrr_sms_provider_results, public.nrr_sms_controls;
drop function if exists public.nrr_sms_prepare_batch(uuid, uuid, text, jsonb, int, int, text, boolean, uuid);
drop function if exists public.nrr_sms_record_submission(uuid, text, text, int, jsonb);
drop function if exists public.nrr_sms_resolve_uncertain(uuid, jsonb, text);
drop function if exists public.nrr_sms_capture_inbound(text, jsonb);
drop function if exists public.nrr_sms_schedule_campaign(uuid, timestamptz), public.nrr_sms_set_schedule_status(uuid, text),
  public.nrr_sms_claim_schedule(uuid), public.nrr_sms_finish_schedule(uuid, text, jsonb);
drop function if exists nrr_private.guard_sms_controls(), nrr_private.guard_atlas_run(), nrr_private.sms_used_today_client(uuid),
  nrr_private.sms_used_today_device(uuid), nrr_private.sms_device_available(uuid), nrr_private.in_quiet_hours(int, int), nrr_private.sms_day_start();
update public.nrr_sms_batches set status = 'accepted' where status = 'partially_accepted';
alter table public.nrr_sms_batches drop constraint nrr_sms_batches_status_check, drop column schedule_id;
alter table public.nrr_sms_batches add constraint nrr_sms_batches_status_check
  check (status in ('prepared', 'submitted', 'simulated', 'accepted', 'rejected', 'disabled', 'failed', 'uncertain'));
alter table public.nrr_sms_devices drop column daily_limit;
alter table public.nrr_inbound_sms drop column event_id, drop column provider, drop column event_type, drop column source_event_type,
  drop column source_sms_id, drop column provider_message_id, drop column source_idempotency_key, drop column webhook_subscription_id,
  drop column source_opt_out;
commit;
