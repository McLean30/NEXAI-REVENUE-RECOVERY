-- Rollback for 20261207120000_nrr_segment_campaigns.sql
-- Removes only what that migration added. Refuses once campaigns are linked to
-- segments or membership segments exist: after real use, restore the backup
-- instead (see docs/phase5-migration-and-backup-plan.md).
begin;

do $$
begin
  if exists (select 1 from public.nrr_campaigns where segment_id is not null)
     or exists (select 1 from public.nrr_segments where kind = 'membership') then
    raise exception 'Phase 6 data exists (segment campaigns or membership segments). Restore the backup instead of rolling back.';
  end if;
end $$;

drop function if exists public.nrr_campaign_audience_export(uuid, uuid[]);
drop function if exists public.nrr_campaign_audience(uuid);
drop function if exists public.nrr_segment_member_list(uuid, text, text, boolean);
drop function if exists public.nrr_segment_summaries(uuid);
drop function if exists public.nrr_segment_apply_membership(uuid, jsonb);
drop function if exists public.nrr_segmentation_facts(uuid);
drop function if exists nrr_private.segment_bucket(public.nrr_eligibility_status, public.nrr_suppression_reason, boolean, boolean, text);

drop trigger if exists nrr_campaigns_guard_segment on public.nrr_campaigns;
drop function if exists nrr_private.guard_campaign_segment();
drop index if exists public.nrr_campaigns_segment_idx;
alter table public.nrr_campaigns drop constraint if exists nrr_campaigns_segment_fk;
alter table public.nrr_campaigns drop column if exists audience, drop column if exists campaign_strategy, drop column if exists segment_id;

drop table if exists public.nrr_segment_members;
drop function if exists nrr_private.segment_member_history();
drop function if exists nrr_private.guard_segment_member();

alter table public.nrr_segments drop constraint if exists nrr_segments_membership_rule;
alter table public.nrr_segments drop column if exists recalculated_at, drop column if exists opportunity,
  drop column if exists rule, drop column if exists kind;

delete from supabase_migrations.schema_migrations where version = '20261207120000';

commit;
