-- =============================================================================
-- ROLLBACK for 20261223120000_nrr_live_integration.sql (LOCAL rehearsal first).
-- Restores the five replaced Build 3 functions exactly (saved definitions), then
-- drops the dispatch, evidence, limits, pause, worker, Atlas-run, handover-delivery
-- and alert additions. Dispatch history is lost; leads and messages are kept.
-- =============================================================================
begin;
drop trigger if exists nrr_campaigns_failure_alert on public.nrr_campaigns;
drop trigger if exists nrr_sms_device_checks_alert on public.nrr_sms_device_checks;
drop trigger if exists nrr_capacity_claims_followups on public.nrr_capacity_claims;
drop trigger if exists nrr_contact_suppressions_followups on public.nrr_contact_suppressions;
drop trigger if exists nrr_sms_messages_plan_limit on public.nrr_sms_messages;

do $$
declare r record;
begin
  for r in select definition from nrr_private.replaced_functions where migration = '20261223120000' loop
    execute r.definition;
  end loop;
end;
$$;
delete from nrr_private.replaced_functions where migration = '20261223120000';

drop function if exists public.nrr_live_switches();
drop function if exists public.nrr_alert_queue_daily_summary(text);
drop function if exists public.nrr_alert_push_results(text, jsonb);
drop function if exists public.nrr_alert_push_batch(text, int);
drop function if exists nrr_private.alert_on_campaign_failure();
drop function if exists nrr_private.alert_on_device_check();
drop function if exists nrr_private.alert_admins(text, text, text, text, text);
drop function if exists public.nrr_handover_delivery_reconcile(uuid, text, text);
drop function if exists public.nrr_handover_delivery_finish(text, uuid, text, text, text);
drop function if exists public.nrr_handover_delivery_begin(uuid, uuid);
drop function if exists public.nrr_client_set_handover_destination(uuid, text, boolean);
drop function if exists public.nrr_atlas_assist_context(text, uuid, text);
drop function if exists public.nrr_atlas_assist_update(uuid, text, text, jsonb);
drop function if exists public.nrr_atlas_assist_begin(uuid, uuid, jsonb, text, int);
drop function if exists nrr_private.followups_on_booking();
drop function if exists nrr_private.followups_on_suppression();
drop function if exists public.nrr_followup_dispatch_finish(text, uuid, text, text, text);
drop function if exists public.nrr_followup_dispatch_begin(text, uuid, text);
drop function if exists public.nrr_followup_service_pending(text, int);
drop function if exists public.nrr_followup_service_due(text, int);
drop function if exists public.nrr_worker_end(text, text, uuid, uuid, text, jsonb, text);
drop function if exists public.nrr_worker_begin(text, text, uuid, text, int);
drop function if exists public.nrr_reply_reconcile(uuid, text, text);
drop function if exists public.nrr_reply_delivery_event(text, text, text, text);
drop function if exists public.nrr_reply_dispatch_finish(text, uuid, text, text, text, text, text, text);
drop function if exists public.nrr_reply_dispatch_begin(text, uuid, uuid, text);
drop function if exists nrr_private.reply_unclaim(uuid, text);
drop function if exists nrr_private.sms_plan_limit_guard();
drop function if exists public.nrr_provider_usage(text);
drop function if exists nrr_private.provider_usage(text, timestamptz);
drop function if exists public.nrr_provider_set_limits(text, int, int, int, boolean, text);
drop function if exists public.nrr_sms_presend_state(text);
drop function if exists nrr_private.presend_state(uuid, timestamptz);
drop function if exists public.nrr_sms_record_presend(text, text, uuid, jsonb);
drop function if exists public.nrr_inbound_set_detailed_classification(text, uuid, text, text);
drop function if exists public.nrr_inbound_set_provider_ids(text, uuid, text, text, text, text);
drop function if exists public.nrr_integration_record_check(text, boolean, text);
drop function if exists public.nrr_integration_set_pause(text, boolean, text);

drop table if exists public.nrr_handover_deliveries;
drop table if exists public.nrr_atlas_assist_runs;
drop table if exists public.nrr_worker_runs;
drop table if exists public.nrr_worker_leases;
drop table if exists public.nrr_provider_limits;
drop table if exists public.nrr_reply_dispatches;
drop table if exists public.nrr_integration_checks;
drop table if exists public.nrr_integration_controls;
drop function if exists nrr_private.integration_paused(text);
drop function if exists nrr_private.check_integration_secret(text);
drop table if exists nrr_private.integration_config;

delete from public.nrr_alert_outbox where kind in ('handover_update', 'device_problem', 'campaign_failed', 'daily_summary') or status in ('sent', 'failed', 'no_device');
alter table public.nrr_alert_outbox drop column if exists attempted_at;
alter table public.nrr_alert_outbox drop constraint nrr_alert_outbox_kind_check;
alter table public.nrr_alert_outbox add constraint nrr_alert_outbox_kind_check check (kind in ('new_reply', 'sms_reply', 'high_intent', 'callback', 'urgent_review', 'handover_issue', 'send_failed'));
alter table public.nrr_alert_outbox drop constraint nrr_alert_outbox_status_check;
alter table public.nrr_alert_outbox add constraint nrr_alert_outbox_status_check check (status in ('queued', 'mock_delivered', 'skipped'));
alter table public.nrr_alert_preferences drop column if exists quiet_start_hour, drop column if exists quiet_end_hour, drop column if exists daily_summary,
  drop column if exists device_problem, drop column if exists campaign_failed;
alter table public.nrr_clients drop column if exists handover_email, drop column if exists handover_email_verified_at, drop column if exists handover_email_verified_by;
-- Attempts claimed live (never possible while dispatch was off) would be meaningless after rollback.
alter table public.nrr_followup_attempts drop column if exists dispatch_started_at, drop column if exists provider, drop column if exists provider_message_id, drop column if exists error;
alter table public.nrr_sms_device_checks drop column if exists simulation_mode, drop column if exists health_status, drop column if exists last_seen,
  drop column if exists request_id, drop column if exists scenario_id;
alter table public.nrr_reply_drafts drop column if exists provider, drop column if exists provider_reply_to_id, drop column if exists provider_message_id,
  drop column if exists internet_message_id, drop column if exists body_html;
alter table nrr_private.reply_send_config drop column if exists email_enabled, drop column if exists sms_enabled;
alter table public.nrr_conversation_messages drop column if exists provider_message_id, drop column if exists provider_conversation_id;
alter table public.nrr_inbound_messages drop column if exists provider_message_id, drop column if exists internet_message_id, drop column if exists provider_conversation_id;
commit;
