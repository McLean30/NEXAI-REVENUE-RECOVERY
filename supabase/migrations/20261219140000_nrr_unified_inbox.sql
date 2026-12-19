-- =============================================================================
-- Revenue Recovery: unified Replies & Leads inbox (email + SMS)
--
-- STATUS: prepared and tested locally only. NOT applied to any shared database.
--
-- nrr_replies stays the lead record. Additive columns:
--   channel (email | sms), inbound_sms_id, classification (14 values),
--   priority, qualification_status, conversation_stage, read_at/read_by,
--   assigned_to, follow_up_required/follow_up_due, handover_status,
--   safety_emergency, automation_allowed.
-- Existing category / lead_status are kept (and derived for SMS) so every
-- existing screen, report and function keeps working.
--
-- Rules enforced in the database:
--   * any genuine reply stops non-responder follow-ups for that customer;
--   * classification "opt_out" suppresses the channel immediately (email
--     address or SMS number) — never lifted automatically;
--   * "potential_safety_emergency" is urgent, needs a person, and is never
--     available to automation; so are complaints and opt-outs;
--   * matched inbound SMS become leads automatically (unmatched stay in the
--     owner/admin-only queue until assigned to one candidate client).
-- ROLLBACK: supabase/rollbacks/20261219140000_nrr_unified_inbox.rollback.sql
-- =============================================================================

alter table public.nrr_replies drop constraint if exists nrr_replies_source_check;
alter table public.nrr_replies drop constraint nrr_replies_inbox_has_message;
alter table public.nrr_replies add constraint nrr_replies_inbox_has_message check (source <> 'inbox' or inbound_message_id is not null);
alter table public.nrr_replies add constraint nrr_replies_source_check check (source in ('manual', 'inbox', 'sms'));

alter table public.nrr_replies
  add column channel               text not null default 'email' check (channel in ('email', 'sms')),
  add column inbound_sms_id        uuid unique references public.nrr_inbound_sms (id) on delete restrict,
  add column classification        text check (classification is null or classification in (
                                     'interested', 'quotation_requested', 'callback_requested', 'appointment_requested', 'customer_question',
                                     'objection', 'interested_later', 'existing_customer_support', 'not_interested', 'opt_out', 'complaint',
                                     'potential_safety_emergency', 'unclear', 'manual_review_required')),
  add column priority              text not null default 'normal' check (priority in ('urgent', 'high', 'normal', 'low')),
  add column qualification_status  text not null default 'unqualified' check (qualification_status in ('unqualified', 'qualifying', 'qualified', 'disqualified')),
  add column conversation_stage    text not null default 'new' check (conversation_stage in ('new', 'in_conversation', 'quote_requested', 'appointment_requested', 'awaiting_client', 'handed_over', 'won', 'lost', 'closed')),
  add column read_at               timestamptz,
  add column read_by               uuid,
  add column assigned_to           uuid references public.nrr_staff (user_id) on delete set null,
  add column follow_up_required    boolean not null default false,
  add column follow_up_due         date,
  add column handover_status       text not null default 'not_ready' check (handover_status in ('not_ready', 'ready', 'handed_over', 'accepted_by_client', 'declined_by_client')),
  add column safety_emergency      boolean not null default false,
  add column automation_allowed    boolean not null default false;
alter table public.nrr_replies add constraint nrr_replies_sms_has_message check (source <> 'sms' or inbound_sms_id is not null);
alter table public.nrr_replies add constraint nrr_replies_channel_source check ((channel = 'sms') = (source = 'sms') or (channel = 'sms' and source = 'manual'));
create index nrr_replies_unread_idx on public.nrr_replies (client_id, created_at desc) where read_at is null and archived_at is null;
create index nrr_replies_assigned_idx on public.nrr_replies (assigned_to) where assigned_to is not null;
create index nrr_replies_urgent_idx on public.nrr_replies (created_at desc) where priority = 'urgent' and archived_at is null;

/** Legacy category for a classification (keeps older screens and reports meaningful). */
create function nrr_private.category_for(p text) returns text language sql immutable set search_path = '' as $$
  select case p
    when 'interested' then 'interested' when 'quotation_requested' then 'interested' when 'callback_requested' then 'interested'
    when 'appointment_requested' then 'interested' when 'interested_later' then 'interested'
    when 'customer_question' then 'question' when 'existing_customer_support' then 'question'
    when 'not_interested' then 'not_interested' when 'objection' then 'not_interested'
    when 'opt_out' then 'unsubscribe' when 'complaint' then 'complaint'
    else 'other' end;
$$;

-- Attribution guard (re-declared from 20261205): SMS leads take their origin from the inbound SMS.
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
        new.channel := 'email';
        new.received_at := r.received_at;
      elsif new.inbound_sms_id is not null then
        select * into r from public.nrr_inbound_sms m where m.id = new.inbound_sms_id;
        if not found or r.client_id is distinct from new.client_id then
          raise exception 'The SMS belongs to a different client' using errcode = 'P0001';
        end if;
        if new.contact_id is distinct from r.contact_id and r.contact_id is not null then
          raise exception 'The SMS is from a different customer' using errcode = 'P0001';
        end if;
        new.source := 'sms';
        new.channel := 'sms';
        new.received_at := r.received_at;
      else
        new.source := 'manual';
      end if;
      return new;
    end if;
    -- Origin is fixed once recorded.
    new.source := old.source;
    new.channel := old.channel;
    new.inbound_message_id := old.inbound_message_id;
    new.inbound_sms_id := old.inbound_sms_id;
    if new.source in ('inbox', 'sms') then new.received_at := old.received_at; end if;
    new.contact_linked_at := case when new.contact_id is null then null
                                  when new.contact_id is distinct from old.contact_id then now() else old.contact_linked_at end;
    new.campaign_linked_at := case when new.campaign_id is null then null
                                   when new.campaign_id is distinct from old.campaign_id then now() else old.campaign_linked_at end;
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

  -- nrr_revenue_entries (unchanged)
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

/**
 * Lead rules: classification drives category, priority and safety; the
 * flags that protect customers can only be tightened by people.
 */
create function nrr_private.guard_reply_triage() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.assigned_to is not null and (tg_op = 'INSERT' or new.assigned_to is distinct from old.assigned_to)
     and not (nrr_private.user_can_view_client(new.assigned_to, new.client_id)) then
    raise exception 'That team member can''t see this client' using errcode = 'P0001';
  end if;
  if new.classification is not null and (tg_op = 'INSERT' or new.classification is distinct from old.classification) then
    new.category := nrr_private.category_for(new.classification);
    if new.classification = 'potential_safety_emergency' then new.safety_emergency := true; end if;
    if new.classification = 'complaint' and new.priority in ('normal', 'low') then new.priority := 'high'; end if;
    if new.classification in ('quotation_requested', 'callback_requested', 'appointment_requested') and new.priority in ('normal', 'low') then new.priority := 'high'; end if;
    if new.classification = 'quotation_requested' and new.conversation_stage = 'new' then new.conversation_stage := 'quote_requested'; end if;
    if new.classification = 'appointment_requested' and new.conversation_stage = 'new' then new.conversation_stage := 'appointment_requested'; end if;
  end if;
  if tg_op = 'UPDATE' and old.safety_emergency then new.safety_emergency := true; end if; -- never un-flagged automatically
  if new.safety_emergency then
    new.priority := 'urgent';
    new.follow_up_required := true;
  end if;
  -- Automation (AI follow-ups, sequences) never touches these.
  if new.safety_emergency or new.classification in ('opt_out', 'complaint', 'potential_safety_emergency', 'manual_review_required', 'unclear') or new.classification is null then
    new.automation_allowed := false;
  end if;
  if new.read_at is distinct from (case when tg_op = 'UPDATE' then old.read_at end) then
    new.read_by := case when new.read_at is null then null else auth.uid() end;
    new.read_at := case when new.read_at is null then null else coalesce(case when tg_op = 'UPDATE' then old.read_at end, now()) end;
  end if;
  return new;
end;
$$;
create trigger nrr_replies_guard_triage before insert or update on public.nrr_replies
  for each row execute function nrr_private.guard_reply_triage();

/** After a reply is recorded/classified: stop follow-ups; suppress on opt-out. */
create function nrr_private.reply_effects() returns trigger
language plpgsql security definer set search_path = '' as $$
declare c public.nrr_contacts; v_num text;
begin
  if new.contact_id is null then return null; end if;
  select * into c from public.nrr_contacts where id = new.contact_id and client_id = new.client_id;
  if c.id is null then return null; end if;
  if tg_op = 'INSERT' and not c.followups_stopped then
    update public.nrr_contacts set followups_stopped = true, followups_stopped_reason = 'Customer replied.' where id = c.id;
  end if;
  if tg_op = 'INSERT' then
    if new.channel = 'sms' then
      update public.nrr_contacts set last_sms_response_at = greatest(coalesce(last_sms_response_at, coalesce(new.received_at, now())), coalesce(new.received_at, now())) where id = c.id;
    else
      update public.nrr_contacts set last_email_response_at = greatest(coalesce(last_email_response_at, coalesce(new.received_at, now())), coalesce(new.received_at, now())) where id = c.id;
    end if;
  end if;
  if new.classification = 'opt_out' and (tg_op = 'INSERT' or old.classification is distinct from 'opt_out') then
    if new.channel = 'sms' then
      v_num := nrr_private.contact_sms_number(c.mobile_e164, c.phone);
      if v_num is not null then
        insert into public.nrr_contact_suppressions (client_id, channel, phone_e164, reason, source, notes)
        values (new.client_id, 'sms', v_num, 'unsubscribed', 'manual', 'Opt-out reply (SMS).')
        on conflict (client_id, phone_e164) where lifted_at is null and phone_e164 is not null do nothing;
      end if;
      update public.nrr_contacts set sms_eligibility_status = 'ineligible' where id = c.id;
    elsif c.email is not null then
      insert into public.nrr_contact_suppressions (client_id, email, reason, source, notes)
      values (new.client_id, c.email, 'unsubscribed', 'manual', 'Opt-out reply (email).')
      on conflict (client_id, email) where lifted_at is null do nothing;
    end if;
  end if;
  return null;
end;
$$;
create trigger nrr_replies_effects after insert or update of classification on public.nrr_replies
  for each row execute function nrr_private.reply_effects();

/** A matched inbound SMS (on capture, or when an admin assigns it) becomes a lead. */
create function nrr_private.inbound_sms_to_lead() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_name text; v_class text;
begin
  if new.client_id is null then return null; end if;
  if tg_op = 'UPDATE' and old.client_id is not null then return null; end if;
  if exists (select 1 from public.nrr_replies where inbound_sms_id = new.id) then return null; end if;
  select name into v_name from public.nrr_sms_campaigns where id = new.sms_campaign_id;
  v_class := case when new.safety_emergency then 'potential_safety_emergency'
                  when new.opt_out = 'clear' then 'opt_out'
                  when new.opt_out = 'ambiguous' then 'manual_review_required' end;
  insert into public.nrr_replies (client_id, contact_id, campaign_name, reply_text, category, summary, recommended_action, inbound_sms_id,
    classification, safety_emergency, automation_allowed, lead_status)
  values (new.client_id, new.contact_id, coalesce(v_name, 'SMS reply'), left(new.body, 3000), coalesce(nrr_private.category_for(v_class), 'other'),
    case when new.safety_emergency then 'Possible safety emergency reported by SMS.' when new.opt_out = 'clear' then 'Customer opted out by SMS.'
         when new.opt_out = 'ambiguous' then 'Possible opt-out: needs a person to review.' else 'SMS reply awaiting review.' end,
    case when new.safety_emergency then 'Contact the customer and the client now. Advise emergency services/the gas emergency line if there is immediate danger.'
         when new.opt_out = 'clear' then 'No action needed: the number has been suppressed for SMS.'
         else 'Read the reply and decide the next step.' end,
    new.id, v_class, new.safety_emergency, new.automation_allowed, 'awaiting_review');
  return null;
end;
$$;
create trigger nrr_inbound_sms_to_lead after insert or update of client_id on public.nrr_inbound_sms
  for each row execute function nrr_private.inbound_sms_to_lead();

revoke all on function nrr_private.category_for(text), nrr_private.guard_reply_triage(), nrr_private.reply_effects(), nrr_private.inbound_sms_to_lead()
  from public, anon, authenticated;

/** Inbox counts for the dashboard (RLS applies). */
create function public.nrr_inbox_counts(p_client_id uuid default null)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'unread', count(*) filter (where read_at is null),
    'urgent', count(*) filter (where priority = 'urgent' and conversation_stage not in ('won', 'lost', 'closed')),
    'interested', count(*) filter (where category = 'interested'),
    'qualified', count(*) filter (where qualification_status = 'qualified'),
    'callbacks', count(*) filter (where classification = 'callback_requested' and conversation_stage not in ('won', 'lost', 'closed')),
    'awaiting_handover', count(*) filter (where handover_status = 'ready'),
    'follow_up_due', count(*) filter (where follow_up_required and (follow_up_due is null or follow_up_due <= current_date)),
    'sms', count(*) filter (where channel = 'sms'),
    'email', count(*) filter (where channel = 'email'))
  from public.nrr_replies
  where archived_at is null and (p_client_id is null or client_id = p_client_id);
$$;
revoke all on function public.nrr_inbox_counts(uuid) from public, anon;
grant execute on function public.nrr_inbox_counts(uuid) to authenticated;
