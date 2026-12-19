-- Rollback for 20261219140000_nrr_unified_inbox.sql.
-- SMS leads (source = 'sms') are removed first because the old constraints can't hold them.
begin;
drop function if exists public.nrr_inbox_counts(uuid);
drop trigger if exists nrr_inbound_sms_to_lead on public.nrr_inbound_sms;
drop trigger if exists nrr_replies_effects on public.nrr_replies;
drop trigger if exists nrr_replies_guard_triage on public.nrr_replies;
drop function if exists nrr_private.inbound_sms_to_lead(), nrr_private.reply_effects(), nrr_private.guard_reply_triage(), nrr_private.category_for(text);
delete from public.nrr_replies where source = 'sms';
alter table public.nrr_replies drop constraint if exists nrr_replies_sms_has_message, drop constraint if exists nrr_replies_channel_source;
drop index if exists public.nrr_replies_unread_idx, public.nrr_replies_assigned_idx, public.nrr_replies_urgent_idx;
alter table public.nrr_replies
  drop column channel, drop column inbound_sms_id, drop column classification, drop column priority, drop column qualification_status,
  drop column conversation_stage, drop column read_at, drop column read_by, drop column assigned_to, drop column follow_up_required,
  drop column follow_up_due, drop column handover_status, drop column safety_emergency, drop column automation_allowed;
alter table public.nrr_replies drop constraint nrr_replies_source_check;
alter table public.nrr_replies add constraint nrr_replies_source_check check (source in ('manual', 'inbox'));
alter table public.nrr_replies drop constraint nrr_replies_inbox_has_message;
alter table public.nrr_replies add constraint nrr_replies_inbox_has_message check (source = 'manual' or inbound_message_id is not null);
-- Restore nrr_private.guard_attribution() from 20261205120000_nrr_reply_attribution.sql (re-run its CREATE OR REPLACE).
commit;
