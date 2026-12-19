-- Stop SMS ingestion immediately (safe to run at any time).
begin;
update nrr_private.sms_ingest_config set enabled = false, updated_at = now() where id = 1;
revoke execute on function public.nrr_sms_record_delivery(text, jsonb), public.nrr_sms_record_device_check(text, jsonb),
  public.nrr_sms_capture_inbound(text, jsonb) from anon;
commit;
