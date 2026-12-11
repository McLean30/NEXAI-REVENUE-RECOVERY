-- =============================================================================
-- DEACTIVATE automatic reply tracking (rollback of activate-reply-tracking.sql).
-- Safe at any time; takes effect immediately. Returns the database to exactly
-- its pre-activation state: capture disabled, no secret hash stored, and no
-- API role can call the machine functions. Captured messages and saved leads
-- are kept (remove test data with e2e-reply-test-cleanup.sql).
-- Also set NRR_INBOUND_REPLIES_ENABLED to anything but "true" in Vercel.
-- =============================================================================
begin;
update nrr_private.inbound_reply_config set enabled = false, secret_sha256 = null, updated_at = now() where id = 1;
revoke execute on function public.nrr_capture_inbound_reply(text, jsonb) from anon, authenticated, public;
revoke execute on function public.nrr_record_inbound_classification(text, uuid, text, jsonb) from anon, authenticated, public;
revoke execute on function public.nrr_inbound_awaiting_analysis(text, integer, integer) from anon, authenticated, public;
do $revoke$
begin
  if to_regprocedure('public.nrr_inbound_push_targets(text, uuid, text)') is not null then
    revoke execute on function public.nrr_inbound_push_targets(text, uuid, text), public.nrr_inbound_push_results(text, jsonb) from anon, authenticated, public;
  end if;
end $revoke$;
commit;

-- Check (expect: false, false, false, false, false).
select
  (select enabled from nrr_private.inbound_reply_config where id = 1) as capture_enabled,
  (select secret_sha256 is not null from nrr_private.inbound_reply_config where id = 1) as secret_hash_stored,
  has_function_privilege('anon', 'public.nrr_capture_inbound_reply(text, jsonb)', 'execute') as anon_can_capture,
  has_function_privilege('anon', 'public.nrr_record_inbound_classification(text, uuid, text, jsonb)', 'execute') as anon_can_classify,
  has_function_privilege('anon', 'public.nrr_inbound_awaiting_analysis(text, integer, integer)', 'execute') as anon_can_list_pending;
