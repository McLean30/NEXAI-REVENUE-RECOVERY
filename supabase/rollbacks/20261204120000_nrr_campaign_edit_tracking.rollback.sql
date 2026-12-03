-- Rollback for 20261204120000_nrr_campaign_edit_tracking.sql
-- Removes only what that migration added. Campaign content is untouched; the
-- application falls back to showing "Updated" instead of "Edited".
begin;

drop trigger if exists nrr_campaigns_track_content_edit on public.nrr_campaigns;
drop function if exists nrr_private.track_campaign_content_edit();
alter table public.nrr_campaigns drop column if exists content_edited_at;

delete from supabase_migrations.schema_migrations where version = '20261204120000';

commit;
