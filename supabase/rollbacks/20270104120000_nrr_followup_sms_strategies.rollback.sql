-- =============================================================================
-- ROLLBACK for 20270104120000_nrr_followup_sms_strategies.sql (LOCAL rehearsal first).
-- Restores the seven previous functions (check, policy, audience, claim, scheduler,
-- SMS delivery reports, the opt-out trigger function), removes the channel helper and
-- the backlog function, and puts back "one attempt per step" when no step has a
-- second attempt after a withdrawn one (otherwise the partial index stays, which
-- is at least as strict for everything that reached a provider). The delivery
-- columns are kept (the previous functions ignore them). Enrolments, attempts
-- and delivery records are left as they are.
-- =============================================================================
begin;
do $$
declare r record;
begin
  for r in select definition from nrr_private.replaced_functions where migration = '20270104120000' loop
    execute r.definition;
  end loop;
end;
$$;
delete from nrr_private.replaced_functions where migration = '20270104120000';
drop function if exists nrr_private.followup_channel_state(public.nrr_contacts);
drop function if exists public.nrr_followup_service_backlog(text);
drop function if exists public.nrr_followup_set_mode(uuid, text);
do $$
begin
  if not exists (select 1 from public.nrr_followup_attempts group by enrolment_id, step_no having count(*) > 1) then
    alter table public.nrr_followup_attempts add constraint nrr_followup_attempts_enrolment_id_step_no_key unique (enrolment_id, step_no);
    drop index if exists public.nrr_followup_attempts_one_live_idx;
  else
    raise notice 'Some steps were attempted again after a withdrawn attempt: keeping nrr_followup_attempts_one_live_idx.';
  end if;
end;
$$;
drop index if exists public.nrr_followup_attempts_provider_msg_idx;
commit;
