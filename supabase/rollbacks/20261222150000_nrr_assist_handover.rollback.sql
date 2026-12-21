-- =============================================================================
-- ROLLBACK for 20261222150000_nrr_assist_handover.sql (LOCAL rehearsal first).
-- Jobs created from handovers are kept (they are ordinary Build 1 jobs linked to the lead).
-- =============================================================================
begin;
drop function if exists public.nrr_handover_readiness(uuid);
drop function if exists public.nrr_handover_event(uuid, text, jsonb);
drop function if exists public.nrr_handover_confirm(uuid, boolean);
drop function if exists public.nrr_handover_prepare(uuid, text, jsonb, boolean, text);
drop function if exists nrr_private.handover_details_ok(jsonb);
drop function if exists nrr_private.handover_readiness(uuid);
drop function if exists public.nrr_conversation_set_template(uuid, uuid);
drop function if exists public.nrr_fact_record(uuid, text, text, date, text, uuid);
drop function if exists public.nrr_reply_classification_correct(uuid, text, text, text);
drop function if exists public.nrr_atlas_assist_record(uuid, text, jsonb, uuid[]);
drop function if exists public.nrr_knowledge_transition(uuid, text);
drop function if exists public.nrr_knowledge_save(uuid, uuid, text, text, text, text, bigint, bigint);
drop table if exists public.nrr_handovers;
drop table if exists public.nrr_conversation_facts;
alter table public.nrr_conversations drop column if exists qualification_template_id;
drop table if exists public.nrr_qualification_templates;
drop table if exists public.nrr_classification_reviews;
drop table if exists public.nrr_atlas_assists;
drop table if exists public.nrr_client_knowledge;
commit;
