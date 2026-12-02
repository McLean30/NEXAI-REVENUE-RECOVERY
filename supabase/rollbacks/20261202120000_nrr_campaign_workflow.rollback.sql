-- ROLLBACK for 20261202120000_nrr_campaign_workflow.sql  (review before use; NOT applied)
-- Only for use soon after migrating, before real campaign/reply/sales records exist.
-- It removes the four new tables (and any rows in them) and restores the 2B audit rule and policy.
-- Run in ONE transaction in the Supabase SQL Editor. Nothing outside these objects is touched.
begin;

-- 0. Safety stop: refuse if any real workflow records exist.
do $$
begin
  if exists (select 1 from public.nrr_campaign_analyses) or exists (select 1 from public.nrr_campaigns)
     or exists (select 1 from public.nrr_replies) or exists (select 1 from public.nrr_revenue_entries) then
    raise exception 'Workflow tables contain records. Export them and decide explicitly before rolling back.';
  end if;
end $$;

-- 1. New tables (their triggers, policies, indexes and grants go with them).
drop table public.nrr_revenue_entries;
drop table public.nrr_replies;
drop table public.nrr_campaigns;
drop table public.nrr_campaign_analyses;

-- 2. New functions.
drop function nrr_private.guard_workflow_row();
drop function nrr_private.guard_campaign();
drop function nrr_private.guard_linked_client();
drop function nrr_private.refuse_update();
drop function nrr_private.workflow_history();

-- 3. Restore the 2B audit rule and read policy exactly as they are in production today.
--    (Audit rows for the new entity types can only exist if records were created, which step 0 refuses.)
alter table public.nrr_audit_events drop constraint nrr_audit_events_entity_check;
alter table public.nrr_audit_events add constraint nrr_audit_events_entity_check
  check (entity in ('client', 'client_access', 'staff', 'contact_import', 'segment', 'suppression', 'contact'));
drop policy "nrr audit readable by admins or permitted client staff" on public.nrr_audit_events;
create policy "nrr audit readable by admins or permitted client staff" on public.nrr_audit_events
  for select to authenticated
  using (
    nrr_private.is_admin()
    or (entity in ('client', 'contact_import', 'segment', 'suppression', 'contact')
        and client_id is not null and nrr_private.can_view_client(client_id))
  );

-- 4. Remove the migration-history entry so the migration list matches the schema.
delete from supabase_migrations.schema_migrations where version = '20261202120000';

commit;
