-- Rollback for 20261219130000_nrr_sms_foundations.sql. Removes all SMS tables and
-- functions (and any SMS data in them). Restores the audit entity list of 20261205.
begin;
drop function if exists public.nrr_sms_capture_inbound(text, jsonb);
drop function if exists public.nrr_sms_record_device_check(text, jsonb);
drop function if exists public.nrr_sms_record_delivery(text, jsonb);
drop function if exists public.nrr_sms_record_submission(uuid, text, text, int);
drop function if exists public.nrr_sms_prepare_batch(uuid, uuid, text, jsonb, int, int, text, boolean);
drop function if exists public.nrr_sms_approve(uuid, text, int);
drop function if exists public.nrr_sms_audience_counts(uuid);
drop function if exists public.nrr_sms_audience(uuid);
drop table if exists public.nrr_inbound_sms, public.nrr_sms_delivery_events, public.nrr_sms_messages, public.nrr_sms_batches,
  public.nrr_sms_campaigns, public.nrr_sms_device_checks, public.nrr_sms_devices, public.nrr_sms_settings;
drop function if exists nrr_private.guard_inbound_sms(), nrr_private.sms_campaign_history(), nrr_private.guard_sms_campaign(),
  nrr_private.sms_status_rank(text), nrr_private.check_sms_secret(text);
drop table if exists nrr_private.sms_ingest_config;
delete from public.nrr_audit_events where entity in ('sms_campaign', 'sms_device', 'inbound_sms', 'quotation', 'atlas_conversation');
alter table public.nrr_audit_events drop constraint nrr_audit_events_entity_check;
alter table public.nrr_audit_events add constraint nrr_audit_events_entity_check
  check (entity in ('client', 'client_access', 'staff', 'contact_import', 'segment', 'suppression', 'contact',
                    'campaign_analysis', 'campaign', 'reply', 'revenue_entry',
                    'push_subscription', 'notification_preferences', 'eligibility_batch',
                    'lead_activity', 'inbound_message'));
-- Re-create the 20261205 audit read policy from that migration if needed.
commit;
