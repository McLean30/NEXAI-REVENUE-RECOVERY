-- Rollback for 20261219140000_nrr_unified_inbox.sql.
-- SMS leads (source = 'sms') are removed first because the old constraints can't hold them.
begin;
drop function if exists public.nrr_inbox_counts(uuid);
drop trigger if exists nrr_inbound_sms_to_lead on public.nrr_inbound_sms;
drop trigger if exists nrr_replies_effects on public.nrr_replies;
drop trigger if exists nrr_replies_guard_triage on public.nrr_replies;
drop function if exists nrr_private.inbound_sms_to_lead(), nrr_private.reply_effects(), nrr_private.guard_reply_triage(), nrr_private.category_for(text);
delete from public.nrr_replies where source = 'sms';
alter table public.nrr_replies drop constraint if exists nrr_replies_sms_has_message, drop constraint if exists nrr_replies_channel_source;
drop index if exists public.nrr_replies_unread_idx, public.nrr_replies_assigned_idx, public.nrr_replies_urgent_idx;
alter table public.nrr_replies
  drop column channel, drop column inbound_sms_id, drop column classification, drop column priority, drop column qualification_status,
  drop column conversation_stage, drop column read_at, drop column read_by, drop column assigned_to, drop column follow_up_required,
  drop column follow_up_due, drop column handover_status, drop column safety_emergency, drop column automation_allowed;
alter table public.nrr_replies drop constraint nrr_replies_source_check;
alter table public.nrr_replies add constraint nrr_replies_source_check check (source in ('manual', 'inbox'));
alter table public.nrr_replies drop constraint nrr_replies_inbox_has_message;
alter table public.nrr_replies add constraint nrr_replies_inbox_has_message check (source = 'manual' or inbound_message_id is not null);
-- Restore nrr_private.guard_attribution() as defined in 20261205120000_nrr_reply_attribution.sql.
create or replace function nrr_private.guard_attribution() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  r record;
begin
  if tg_table_name = 'nrr_replies' then
    if tg_op = 'INSERT' then
      new.contact_linked_at := case when new.contact_id is not null then now() end;
      new.campaign_linked_at := case when new.campaign_id is not null then now() end;
      if new.inbound_message_id is not null then
        select * into r from public.nrr_inbound_messages m where m.id = new.inbound_message_id;
        if not found or r.client_id is distinct from new.client_id then
          raise exception 'The captured message belongs to a different client' using errcode = 'P0001';
        end if;
        if r.status <> 'pending_review' then
          raise exception 'This captured message has already been handled' using errcode = 'P0001';
        end if;
        new.source := 'inbox';
        new.received_at := r.received_at;
      else
        new.source := 'manual';
      end if;
      return new;
    end if;
    -- Origin is fixed once recorded.
    new.source := old.source;
    new.inbound_message_id := old.inbound_message_id;
    if new.source = 'inbox' then new.received_at := old.received_at; end if;
    new.contact_linked_at := case when new.contact_id is null then null
                                  when new.contact_id is distinct from old.contact_id then now() else old.contact_linked_at end;
    new.campaign_linked_at := case when new.campaign_id is null then null
                                   when new.campaign_id is distinct from old.campaign_id then now() else old.campaign_linked_at end;
    -- A sale linked to this reply must not end up naming a different customer or campaign.
    if exists (
      select 1 from public.nrr_revenue_entries e
      where e.reply_id = new.id and e.archived_at is null
        and ((e.contact_id is not null and new.contact_id is not null and e.contact_id <> new.contact_id)
          or (e.campaign_id is not null and new.campaign_id is not null and e.campaign_id <> new.campaign_id))
    ) then
      raise exception 'A sale linked to this reply names a different customer or campaign. Change the sale first.' using errcode = 'P0001';
    end if;
    return new;
  end if;

  -- nrr_revenue_entries
  if new.campaign_id is not null and exists (
    select 1 from public.nrr_campaigns c where c.id = new.campaign_id and c.client_id <> new.client_id
  ) then
    raise exception 'The campaign belongs to a different client' using errcode = 'P0001';
  end if;
  if new.reply_id is not null then
    select contact_id, campaign_id into r from public.nrr_replies where id = new.reply_id;
    if (new.contact_id is not null and r.contact_id is not null and new.contact_id <> r.contact_id)
       or (new.campaign_id is not null and r.campaign_id is not null and new.campaign_id <> r.campaign_id) then
      raise exception 'The sale''s customer or campaign doesn''t match its linked reply' using errcode = 'P0001';
    end if;
  end if;
  -- Dates the database keeps: when the sale was first counted as verified, and when its links last changed.
  if tg_op = 'INSERT' then
    new.verified_at := case when new.payment_status in ('verified', 'invoiced', 'paid') then now() end;
    new.attribution_updated_at := null;
  else
    new.verified_at := case
      when new.payment_status in ('pending_verification', 'cancelled') then null
      when old.payment_status in ('pending_verification', 'cancelled') then now()
      else old.verified_at end;
    new.attribution_updated_at := case
      when new.contact_id is distinct from old.contact_id or new.campaign_id is distinct from old.campaign_id
        or new.reply_id is distinct from old.reply_id then now()
      else old.attribution_updated_at end;
  end if;
  return new;
end;
$$;
commit;
