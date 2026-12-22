-- =============================================================================
-- ROLLBACK for 20261224120000_nrr_personalisation_alignment.sql (LOCAL rehearsal first).
-- Restores the three replaced functions exactly (saved definitions), then drops the
-- personalisation functions and the basis columns. Follow-up steps held for
-- personalisation review stay held (an owner can release them).
-- =============================================================================
begin;
do $$
declare r record;
begin
  for r in select definition from nrr_private.replaced_functions where migration = '20261224120000' loop
    execute r.definition;
  end loop;
end;
$$;
delete from nrr_private.replaced_functions where migration = '20261224120000';

drop function if exists public.nrr_followup_dispatch_hold(text, uuid, text);
drop function if exists public.nrr_personalisation_preview(text, uuid, int);
drop function if exists public.nrr_set_personalisation_basis(text, uuid, text);
drop function if exists public.nrr_service_personalisation(text, uuid, uuid, text);
drop function if exists public.nrr_personalisation_contexts(uuid, uuid[], text);
drop function if exists nrr_private.personalisation_problem(uuid, text);
drop function if exists nrr_private.personalisation_context(uuid, text);
drop function if exists nrr_private.usable_history_text(text);
drop function if exists nrr_private.usable_first_name(text);
alter table public.nrr_sms_campaigns drop column if exists personalisation_basis;
alter table public.nrr_campaigns drop column if exists personalisation_basis;
commit;
