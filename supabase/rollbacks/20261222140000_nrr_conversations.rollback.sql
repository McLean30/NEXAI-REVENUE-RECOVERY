-- =============================================================================
-- ROLLBACK for 20261222140000_nrr_conversations.sql (LOCAL rehearsal first).
-- Drops threads, notes, reminders, reply drafts, the review queue and number holds.
-- Leads (nrr_replies), inbound messages and suppressions created meanwhile are kept.
-- =============================================================================
begin;
drop trigger if exists nrr_replies_conversation on public.nrr_replies;
drop trigger if exists nrr_inbound_sms_review on public.nrr_inbound_sms;
drop trigger if exists nrr_sms_messages_phone_hold on public.nrr_sms_messages;

drop function if exists public.nrr_review_resolve(uuid, text, uuid, text);
drop function if exists public.nrr_conversation_reminder(uuid, uuid, timestamptz, text, boolean);
drop function if exists public.nrr_conversation_note_add(uuid, text);
drop function if exists public.nrr_conversation_clear_review(uuid, text);
drop function if exists public.nrr_conversation_update(uuid, jsonb);
drop function if exists public.nrr_conversation_mark(uuid, boolean);
drop function if exists public.nrr_reply_record_outcome(uuid, text, text, text);
drop function if exists public.nrr_reply_send(uuid, int, text, boolean);
drop function if exists public.nrr_reply_approve(uuid, int);
drop function if exists public.nrr_reply_draft_discard(uuid);
drop function if exists public.nrr_reply_draft_save(uuid, int, text, text, text, text, boolean);
drop function if exists public.nrr_reply_permission(uuid, text);
drop function if exists nrr_private.reply_permission(uuid, text, timestamptz);
drop function if exists nrr_private.reply_fingerprint(public.nrr_reply_drafts);
drop function if exists nrr_private.reply_to_conversation();
drop function if exists nrr_private.split_quoted(text);
drop function if exists nrr_private.conversation_refresh(uuid);
drop function if exists nrr_private.conversation_for(uuid, uuid);
drop function if exists nrr_private.inbound_sms_review();
drop function if exists nrr_private.sms_phone_hold_guard();
drop function if exists nrr_private.phone_on_hold(text);

drop table if exists public.nrr_reply_drafts;
drop table if exists nrr_private.reply_send_config;
drop table if exists public.nrr_phone_holds;
drop table if exists public.nrr_review_items;
drop table if exists public.nrr_conversation_reminders;
drop table if exists public.nrr_conversation_notes;
drop table if exists public.nrr_conversation_messages;
drop table if exists public.nrr_conversations;

delete from public.nrr_audit_events where entity in ('conversation', 'review_item', 'reply_draft', 'phone_hold', 'knowledge', 'atlas_assist', 'qualification',
  'handover', 'followup_sequence', 'followup_enrolment');
alter table public.nrr_audit_events drop constraint nrr_audit_events_entity_check;
alter table public.nrr_audit_events add constraint nrr_audit_events_entity_check
  check (entity in ('client', 'client_access', 'staff', 'contact_import', 'segment', 'suppression', 'contact',
                    'campaign_analysis', 'campaign', 'reply', 'revenue_entry',
                    'push_subscription', 'notification_preferences', 'eligibility_batch',
                    'lead_activity', 'inbound_message',
                    'sms_campaign', 'sms_device', 'inbound_sms', 'quotation', 'atlas_conversation',
                    'quotation_import', 'capacity', 'job', 'payment', 'commission', 'agreement', 'report', 'operating_cost', 'outcome',
                    'opportunity', 'service', 'cross_sell_rule', 'intel_settings', 'prospect_audit', 'scenario'));
commit;
