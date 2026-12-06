-- =============================================================================
-- ACTIVATE automatic reply tracking. MANUAL, OWNER-APPROVED STEP ONLY.
-- Not a migration and never run automatically. Run in the Supabase SQL editor
-- AFTER 20261210120000_nrr_reply_routing.sql is applied and the Vercel
-- variables are set (docs/reply-tracking.md, "Activation").
--
-- Replace <SHA256_OF_NRR_INBOUND_DB_SECRET> with the lowercase hex SHA-256 of
-- the server's NRR_INBOUND_DB_SECRET (never paste the secret itself here), e.g.
--   printf %s "$NRR_INBOUND_DB_SECRET" | shasum -a 256
-- =============================================================================
begin;

update nrr_private.inbound_reply_config
   set secret_sha256 = '<SHA256_OF_NRR_INBOUND_DB_SECRET>', enabled = true, updated_at = now()
 where id = 1;

-- The server calls these with its publishable key; each still requires the secret and enabled capture.
grant execute on function public.nrr_capture_inbound_reply(text, jsonb) to anon;
grant execute on function public.nrr_record_inbound_classification(text, uuid, text, jsonb) to anon;
grant execute on function public.nrr_inbound_awaiting_analysis(text, integer, integer) to anon;

commit;

-- To DEACTIVATE (instant; the endpoints also stop if NRR_INBOUND_REPLIES_ENABLED is not "true"):
--   update nrr_private.inbound_reply_config set enabled = false, updated_at = now() where id = 1;
--   revoke execute on function public.nrr_capture_inbound_reply(text, jsonb),
--     public.nrr_record_inbound_classification(text, uuid, text, jsonb),
--     public.nrr_inbound_awaiting_analysis(text, integer, integer) from anon;
