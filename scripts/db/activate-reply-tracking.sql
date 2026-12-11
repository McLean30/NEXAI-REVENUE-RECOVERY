-- =============================================================================
-- ACTIVATE automatic reply tracking. MANUAL, OWNER-APPROVED STEP ONLY.
-- Not a migration and never run automatically. Run in the Supabase SQL editor
-- AFTER 20261210120000_nrr_reply_routing.sql is applied (it is) and with
-- NRR_INBOUND_REPLIES_ENABLED still OFF in Vercel, so no request can arrive
-- while this runs (docs/reply-tracking.md, "Controlled end-to-end test").
--
-- Replace <SHA256_OF_NRR_INBOUND_DB_SECRET> (one place, below) with the
-- lowercase hex SHA-256 of the server's NRR_INBOUND_DB_SECRET. Never paste the
-- secret itself here. If the placeholder is left in, nothing changes.
--
-- Effect: stores the hash, enables capture, and lets the server's publishable
-- (anon) key call the three machine functions. Each of them still refuses
-- without the 256-bit database secret, which only the Preview server holds.
-- Undo: scripts/db/deactivate-reply-tracking.sql.
-- =============================================================================
begin;

do $activate$
declare
  h text := lower(btrim('<SHA256_OF_NRR_INBOUND_DB_SECRET>'));
begin
  if h !~ '^[0-9a-f]{64}$' then
    raise exception 'Replace <SHA256_OF_NRR_INBOUND_DB_SECRET> with the 64-character hash first. Nothing was changed.';
  end if;
  if to_regprocedure('public.nrr_record_inbound_classification(text, uuid, text, jsonb)') is null
     or to_regclass('public.nrr_reply_mailboxes') is null then
    raise exception 'Migration 20261210120000_nrr_reply_routing is not applied. Nothing was changed.';
  end if;
  update nrr_private.inbound_reply_config set secret_sha256 = h, enabled = true, updated_at = now() where id = 1;
  if not found then
    raise exception 'Reply capture settings row is missing. Nothing was changed.';
  end if;
end
$activate$;

-- The server calls these with its publishable key; each still requires the secret and enabled capture.
grant execute on function public.nrr_capture_inbound_reply(text, jsonb) to anon;
grant execute on function public.nrr_record_inbound_classification(text, uuid, text, jsonb) to anon;
grant execute on function public.nrr_inbound_awaiting_analysis(text, integer, integer) to anon;
-- Phone alerts for captured replies (20261212120000_nrr_reply_push), when that update is applied.
do $grant$
begin
  if to_regprocedure('public.nrr_inbound_push_targets(text, uuid, text)') is not null then
    grant execute on function public.nrr_inbound_push_targets(text, uuid, text), public.nrr_inbound_push_results(text, jsonb) to anon;
  end if;
end $grant$;

commit;

-- Check (expect: true, true, true, true, true, false).
select
  (select enabled from nrr_private.inbound_reply_config where id = 1) as capture_enabled,
  (select secret_sha256 is not null from nrr_private.inbound_reply_config where id = 1) as secret_hash_stored,
  has_function_privilege('anon', 'public.nrr_capture_inbound_reply(text, jsonb)', 'execute') as anon_can_capture,
  has_function_privilege('anon', 'public.nrr_record_inbound_classification(text, uuid, text, jsonb)', 'execute') as anon_can_classify,
  has_function_privilege('anon', 'public.nrr_inbound_awaiting_analysis(text, integer, integer)', 'execute') as anon_can_list_pending,
  has_function_privilege('authenticated', 'public.nrr_capture_inbound_reply(text, jsonb)', 'execute') as staff_can_capture;
