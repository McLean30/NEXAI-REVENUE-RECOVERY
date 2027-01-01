-- =============================================================================
-- ROLLBACK for 20270103120000_nrr_followup_corrections.sql (LOCAL rehearsal first).
-- Restores the ten previous functions (contact protections with 3 arguments,
-- audience, check, save, approve, claim, scheduler, dispatch begin/finish) and
-- removes the timing and policy helpers. Sequences saved with
-- settings.timing = 'from_original' keep the key; the previous functions
-- ignore it (each step is then timed from the previous one again). Enrolments,
-- attempts and delivery records are left as they are.
-- =============================================================================
begin;
drop function nrr_private.contact_protections(uuid, uuid, uuid, uuid);
do $$
declare r record;
begin
  -- contact_protections first: the other restored functions call it.
  for r in select definition from nrr_private.replaced_functions where migration = '20270103120000'
           order by (signature like '%contact_protections%') desc loop
    execute r.definition;
  end loop;
end;
$$;
revoke all on function nrr_private.contact_protections(uuid, uuid, uuid) from public, anon, authenticated;
delete from nrr_private.replaced_functions where migration = '20270103120000';
drop function if exists nrr_private.followup_policy(uuid);
drop function if exists nrr_private.followup_step_due(public.nrr_followup_sequences, integer, timestamptz);
commit;
