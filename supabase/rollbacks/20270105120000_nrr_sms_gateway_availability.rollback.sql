-- =============================================================================
-- ROLLBACK for 20270105120000_nrr_sms_gateway_availability.sql (LOCAL rehearsal first).
-- Restores the previous pre-send rule (phone heartbeat within 10 minutes), the
-- previous campaign availability check and the previous NRR 09C recorder, and
-- removes the classifier and the two server reads. The new device-check columns
-- are kept (the previous functions ignore them). Recorded checks are left as they are.
-- =============================================================================
begin;
do $$
declare r record;
begin
  for r in select definition from nrr_private.replaced_functions where migration = '20270105120000' loop
    execute r.definition;
  end loop;
end;
$$;
delete from nrr_private.replaced_functions where migration = '20270105120000';
drop function if exists public.nrr_sms_service_gateway_state(text, text);
drop function if exists public.nrr_service_send_channel(text, text, uuid);
drop function if exists nrr_private.sms_gateway_state(uuid, timestamptz);
commit;
