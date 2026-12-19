-- =============================================================================
-- Activate SMS ingestion (Make NRR 08 / 09 / 09B → /api/sms/*). NOT RUN.
-- Run only after: the owner approves, the NRR 08 payload is confirmed, and
-- source-side filtering on the phone/Make keeps personal messages and OTPs out.
--   psql ... -v sms_secret_sha256="<sha256 hex of NRR_SMS_DB_SECRET>" -f scripts/db/activate-sms-ingest.sql
-- =============================================================================
\set ON_ERROR_STOP on
begin;
update nrr_private.sms_ingest_config set secret_sha256 = :'sms_secret_sha256', enabled = true, updated_at = now() where id = 1;
grant execute on function public.nrr_sms_record_delivery(text, jsonb), public.nrr_sms_record_device_check(text, jsonb),
  public.nrr_sms_capture_inbound(text, jsonb) to anon;
commit;
