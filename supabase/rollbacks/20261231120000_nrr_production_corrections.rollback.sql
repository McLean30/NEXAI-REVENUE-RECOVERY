-- =============================================================================
-- ROLLBACK for 20261231120000_nrr_production_corrections.sql (LOCAL rehearsal first).
-- Restores the six previous functions and removes the helpers. The capture_warning
-- column is dropped (its flags are lost; message texts are not changed back).
-- =============================================================================
begin;
do $$
declare r record;
begin
  for r in select definition from nrr_private.replaced_functions where migration = '20261231120000' loop
    execute r.definition;
  end loop;
end;
$$;
delete from nrr_private.replaced_functions where migration = '20261231120000';
drop function if exists nrr_private.reanalyse_repaired_reply(public.nrr_inbound_messages, jsonb);
drop function if exists nrr_private.repair_inbound_body(public.nrr_inbound_messages, text, int, text);
alter table public.nrr_inbound_messages drop column if exists capture_warning;
drop function if exists nrr_private.handover_text_restricted(text);
drop function if exists nrr_private.service_text_match(text, text);
drop function if exists nrr_private.is_placeholder_text(text);
commit;
