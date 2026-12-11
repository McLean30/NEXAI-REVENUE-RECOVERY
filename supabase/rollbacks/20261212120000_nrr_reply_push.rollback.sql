-- =============================================================================
-- ROLLBACK of 20261212120000_nrr_reply_push.sql (owner-approved only).
-- Removes the machine functions that alert phones for captured replies. Reply
-- capture, devices, preferences and past notification events are kept.
-- =============================================================================
begin;
drop function public.nrr_inbound_push_targets(text, uuid, text);
drop function public.nrr_inbound_push_results(text, jsonb);
drop function nrr_private.user_can_view_client(uuid, uuid);
commit;
