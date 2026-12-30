-- =============================================================================
-- ROLLBACK for 20261230120000_nrr_import_performance.sql (LOCAL rehearsal first).
-- Restores the previous nrr_private.staged_import_rows, public.nrr_commit_import and
-- public.nrr_stage_import_rows, and drops the SMS-number index. No data changes.
-- =============================================================================
begin;
do $$
declare r record;
begin
  for r in select definition from nrr_private.replaced_functions where migration = '20261230120000' loop
    execute r.definition;
  end loop;
end;
$$;
delete from nrr_private.replaced_functions where migration = '20261230120000';
drop function if exists nrr_private.import_match_contact(uuid, text, text, text, text);
drop function if exists nrr_private.import_staged_count(uuid, uuid);
drop index if exists public.nrr_contacts_client_sms_number_idx;
drop type if exists nrr_private.staged_import_row;
commit;
