-- ROLLBACK for 20261205120000_nrr_reply_attribution.sql  (review before use; NOT applied)
-- Removes only what the Phase 4 migration added. Existing replies, sales,
-- commission figures, contacts and suppressions are untouched.
-- It refuses to run once Phase 4 records exist (customer or campaign links on
-- sales, customer links on replies, lead actions, captured messages, inbox
-- replies), so no real record is lost silently. Export them and decide first.
-- Run in ONE transaction in the Supabase SQL Editor.
begin;

-- 0. Safety stop.
do $$
begin
  if exists (select 1 from public.nrr_lead_activities) then
    raise exception 'Lead actions have been recorded. Export them and decide explicitly before rolling back.';
  end if;
  if exists (select 1 from public.nrr_inbound_messages) then
    raise exception 'Captured replies exist. Export or purge them and decide explicitly before rolling back.';
  end if;
  if exists (select 1 from public.nrr_replies where contact_id is not null or source <> 'manual' or received_at is not null) then
    raise exception 'Replies are linked to customers (or came from the inbox). Export the links and decide explicitly.';
  end if;
  if exists (select 1 from public.nrr_revenue_entries where contact_id is not null or campaign_id is not null) then
    raise exception 'Sales are linked to customers or campaigns. Export the links and decide explicitly.';
  end if;
  if exists (select 1 from public.nrr_audit_events where entity in ('lead_activity', 'inbound_message')) then
    raise exception 'Audit history for Phase 4 records exists. Export it and decide explicitly.';
  end if;
end $$;

-- 1. Triggers and functions.
drop trigger nrr_inbound_messages_history on public.nrr_inbound_messages;
drop trigger nrr_inbound_messages_guard on public.nrr_inbound_messages;
drop trigger nrr_lead_activities_history on public.nrr_lead_activities;
drop trigger nrr_lead_activities_guard on public.nrr_lead_activities;
drop trigger nrr_revenue_entries_attribution_history on public.nrr_revenue_entries;
drop trigger nrr_revenue_entries_guard_attribution on public.nrr_revenue_entries;
drop trigger nrr_replies_attribution_history on public.nrr_replies;
drop trigger nrr_replies_guard_attribution on public.nrr_replies;
drop function public.nrr_capture_inbound_reply(text, jsonb);
drop function nrr_private.purge_inbound_messages();
drop function nrr_private.inbound_history();
drop function nrr_private.guard_inbound_message();
drop function nrr_private.lead_activity_history();
drop function nrr_private.guard_lead_activity();
drop function nrr_private.revenue_attribution_history();
drop function nrr_private.reply_attribution_history();
drop function nrr_private.guard_attribution();

-- 2. Columns and tables (the reply -> message link goes first).
alter table public.nrr_replies
  drop constraint nrr_replies_inbound_fk,
  drop constraint nrr_replies_inbox_has_message,
  drop constraint nrr_replies_inbound_unique,
  drop constraint nrr_replies_received_check,
  drop constraint nrr_replies_contact_fk;
drop index public.nrr_replies_contact_idx;
drop index public.nrr_replies_campaign_idx;
alter table public.nrr_replies
  drop column inbound_message_id, drop column campaign_linked_at, drop column contact_linked_at,
  drop column received_at, drop column source, drop column contact_id;

drop index public.nrr_revenue_entries_reply_idx;
alter table public.nrr_revenue_entries
  drop constraint nrr_revenue_entries_contact_fk,
  drop column attribution_updated_at, drop column verified_at, drop column campaign_id, drop column contact_id;

drop table public.nrr_lead_activities;
drop table public.nrr_inbound_messages;
drop table nrr_private.inbound_reply_config;

-- 3. Audit entity list and read policy as Phase 2 left them.
alter table public.nrr_audit_events drop constraint nrr_audit_events_entity_check;
alter table public.nrr_audit_events add constraint nrr_audit_events_entity_check
  check (entity in ('client', 'client_access', 'staff', 'contact_import', 'segment', 'suppression', 'contact',
                    'campaign_analysis', 'campaign', 'reply', 'revenue_entry',
                    'push_subscription', 'notification_preferences', 'eligibility_batch'));

drop policy "nrr audit readable by admins or permitted client staff" on public.nrr_audit_events;
create policy "nrr audit readable by admins or permitted client staff" on public.nrr_audit_events
  for select to authenticated
  using (
    nrr_private.is_admin()
    or (entity in ('client', 'contact_import', 'segment', 'suppression', 'contact', 'campaign_analysis', 'campaign', 'reply',
                   'revenue_entry', 'eligibility_batch')
        and client_id is not null and nrr_private.can_view_client(client_id))
  );

delete from supabase_migrations.schema_migrations where version = '20261205120000';

commit;
