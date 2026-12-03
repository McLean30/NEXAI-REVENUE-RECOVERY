-- =============================================================================
-- NEXAI REVENUE RECOVERY — Phase 3: record when campaign content was edited
-- =============================================================================
-- STATUS: prepared and tested locally only. NOT applied to the live database.
--
-- PURPOSE: Campaign Studio shows whether a draft is still exactly as NRR 02
-- generated it, or has been edited by a person. The database already records
-- updated_at, but that also changes when NRR 03 stores a preparation result
-- or a Brevo draft ID, so it can't tell an edit apart.
--
-- IMPACT: additive only.
--   * One nullable column, nrr_campaigns.content_edited_at. Existing rows get
--     NULL ("not edited since this column was added"). No row is rewritten.
--   * One BEFORE INSERT OR UPDATE trigger that sets the column to now() when
--     the name, subject, email body, follow-up or call to action changes, and
--     otherwise keeps the stored value. Clients can't set it themselves.
--   * No status, permission, policy or eligibility change. There is still no
--     approved or sent state, and nothing here can send anything.
--
-- COMPATIBILITY: the application works with or without this migration. It
--   reads the column through select *, so before the migration the field is
--   simply absent and Campaign Studio falls back to "Updated" when updated_at
--   clearly differs from created_at. NRR 01–04 don't read this column.
--
-- ROLLBACK: supabase/rollbacks/20261204120000_nrr_campaign_edit_tracking.rollback.sql
--   (drops the trigger, the function and the column; nothing else depends on them).
-- =============================================================================

alter table public.nrr_campaigns add column content_edited_at timestamptz;

comment on column public.nrr_campaigns.content_edited_at is
  'When a person last changed the campaign content (name, subject, bodies, call to action). Set by trigger only.';

create function nrr_private.track_campaign_content_edit() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.content_edited_at := null; -- a newly generated draft hasn't been edited
  elsif (new.name, new.subject, new.email_body, new.follow_up_email, new.call_to_action)
        is distinct from (old.name, old.subject, old.email_body, old.follow_up_email, old.call_to_action) then
    new.content_edited_at := now();
  else
    new.content_edited_at := old.content_edited_at; -- can't be set or cleared directly
  end if;
  return new;
end;
$$;

revoke all on function nrr_private.track_campaign_content_edit() from public, anon, authenticated;

create trigger nrr_campaigns_track_content_edit before insert or update on public.nrr_campaigns
  for each row execute function nrr_private.track_campaign_content_edit();
