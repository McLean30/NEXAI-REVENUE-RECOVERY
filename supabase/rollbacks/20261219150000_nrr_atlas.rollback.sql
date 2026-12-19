-- Rollback for 20261219150000_nrr_atlas.sql: removes Atlas conversations and messages.
-- nrr_delete_client: re-run its definition from 20261208120000_nrr_client_deletion.sql
-- AFTER rolling back the SMS/quotation migrations (it no longer references their tables then).
begin;
drop table if exists public.nrr_atlas_messages, public.nrr_atlas_conversations;
drop function if exists nrr_private.guard_atlas_message(), nrr_private.guard_atlas_conversation();
commit;
