-- =============================================================================
-- ROLLBACK for 20261222160000_nrr_followups_alerts.sql (LOCAL rehearsal first).
-- Drops follow-up sequences and their history, the alert outbox and preferences.
-- =============================================================================
begin;
drop trigger if exists nrr_conversation_messages_alert on public.nrr_conversation_messages;
drop trigger if exists nrr_replies_followups on public.nrr_replies;
drop function if exists public.nrr_followup_fingerprint(uuid);
drop function if exists public.nrr_needs_attention(uuid);
drop function if exists nrr_private.alert_on_message();
drop function if exists nrr_private.alert_staff(uuid, text, text, uuid, text, text);
drop function if exists nrr_private.followups_on_reply();
drop function if exists public.nrr_followup_record_outcome(uuid, text);
drop function if exists public.nrr_followup_claim(uuid, int, text, boolean);
drop function if exists public.nrr_followup_evaluate(uuid, boolean, timestamptz);
drop function if exists nrr_private.followup_check(public.nrr_followup_enrolments, timestamptz);
drop function if exists public.nrr_followup_set_status(uuid, text);
drop function if exists public.nrr_followup_approve(uuid, int, text, boolean);
drop function if exists public.nrr_followup_sequence_save(uuid, uuid, text, text, uuid, jsonb, jsonb);
drop function if exists nrr_private.followup_fingerprint(uuid);
drop function if exists public.nrr_followup_audience(uuid);
drop function if exists nrr_private.followup_audience(uuid);
drop function if exists nrr_private.followup_origin_state(public.nrr_followup_sequences);
drop table if exists public.nrr_alert_outbox;
drop table if exists public.nrr_alert_preferences;
drop table if exists public.nrr_followup_attempts;
drop table if exists public.nrr_followup_enrolments;
drop table if exists public.nrr_followup_steps;
drop table if exists public.nrr_followup_sequences;
drop table if exists nrr_private.followup_config;
commit;
