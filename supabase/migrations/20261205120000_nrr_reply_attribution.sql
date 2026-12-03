-- =============================================================================
-- Phase 4: customer replies, lead management and revenue attribution.
--
-- PREPARED, NOT APPLIED. Apply after the Phase 2 (20261203120000) and Phase 3
-- (20261204120000) migrations: it re-declares the audit-entity list, which
-- includes Phase 2's 'eligibility_batch'.
--
-- Additive only. Nothing existing is rewritten:
--   * nrr_replies gains an optional customer link (same client only), how the
--     reply arrived (manual | inbox), when the customer sent it, and a link to
--     a captured inbound message. Existing replies keep source 'manual' and
--     stay "not linked".
--   * nrr_revenue_entries gains optional customer and campaign links and a
--     verified date set by the database. Money columns, the generated
--     commission and existing payment statuses are untouched; historical
--     rows are not backfilled, so their verified date shows as "not recorded".
--   * Attribution must agree: a sale linked to a reply can't name a different
--     customer or campaign from that reply, and vice versa.
--   * nrr_lead_activities: append-only log of things a PERSON did (calls,
--     personal emails, appointments, notes). Entries can be voided with a
--     reason, never edited or deleted.
--   * nrr_inbound_messages + nrr_capture_inbound_reply(): infrastructure for
--     automatic reply capture. DISABLED: capture refuses to run until the
--     owner sets a secret AND enables it in nrr_private.inbound_reply_config.
--     Stored text is minimised (contact details refused) and purged after the
--     retention period; the sender's address is never stored (only a hash).
--
-- Never changes eligibility, suppressions, consent evidence or follow-up flags.
-- Linking a reply or sale to a customer records history only.
-- Rollback: supabase/rollbacks/20261205120000_nrr_reply_attribution.rollback.sql
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Replies: customer link, origin and timing
-- -----------------------------------------------------------------------------
alter table public.nrr_replies
  add column contact_id         uuid,
  add column source             text not null default 'manual' check (source in ('manual', 'inbox')),
  add column received_at        timestamptz,
  add column contact_linked_at  timestamptz,
  add column campaign_linked_at timestamptz,
  add column inbound_message_id uuid;
alter table public.nrr_replies
  add constraint nrr_replies_contact_fk foreign key (contact_id, client_id) references public.nrr_contacts (id, client_id) on delete restrict,
  add constraint nrr_replies_received_check check (received_at is null or received_at <= created_at + interval '1 day'),
  add constraint nrr_replies_inbound_unique unique (inbound_message_id),
  add constraint nrr_replies_inbox_has_message check (source = 'manual' or inbound_message_id is not null);
create index nrr_replies_contact_idx on public.nrr_replies (contact_id) where contact_id is not null;
create index nrr_replies_campaign_idx on public.nrr_replies (campaign_id) where campaign_id is not null;

-- -----------------------------------------------------------------------------
-- Sales: customer and campaign links, verified date
-- -----------------------------------------------------------------------------
alter table public.nrr_revenue_entries
  add column contact_id             uuid,
  add column campaign_id            uuid references public.nrr_campaigns (id) on delete restrict,
  add column verified_at            timestamptz,
  add column attribution_updated_at timestamptz;
alter table public.nrr_revenue_entries
  add constraint nrr_revenue_entries_contact_fk foreign key (contact_id, client_id) references public.nrr_contacts (id, client_id) on delete restrict;
create index nrr_revenue_entries_reply_idx on public.nrr_revenue_entries (reply_id) where reply_id is not null;
create index nrr_revenue_entries_contact_idx on public.nrr_revenue_entries (contact_id) where contact_id is not null;
create index nrr_revenue_entries_campaign_idx on public.nrr_revenue_entries (campaign_id) where campaign_id is not null;

-- -----------------------------------------------------------------------------
-- Manual lead actions (append-only; void with a reason, never edit or delete)
-- -----------------------------------------------------------------------------
create table public.nrr_lead_activities (
  id            uuid primary key default gen_random_uuid(),
  client_id     uuid not null references public.nrr_clients (id) on delete restrict,
  reply_id      uuid not null references public.nrr_replies (id) on delete restrict,
  contact_id    uuid,
  kind          text not null check (kind in ('phone_call', 'personal_email', 'meeting', 'appointment_booked', 'follow_up_note', 'client_update', 'other')),
  occurred_at   timestamptz not null,
  -- Only for appointment_booked: when the appointment is (may be in the future).
  scheduled_for timestamptz,
  summary       text not null check (char_length(btrim(summary)) between 3 and 1000),
  voided_at     timestamptz,
  voided_by     uuid,
  void_reason   text check (void_reason is null or char_length(btrim(void_reason)) between 5 and 500),
  created_by    uuid references public.nrr_staff (user_id) on delete set null,
  created_at    timestamptz not null default now(),
  foreign key (contact_id, client_id) references public.nrr_contacts (id, client_id) on delete restrict,
  constraint nrr_lead_activities_scheduled check (scheduled_for is null or kind = 'appointment_booked'),
  constraint nrr_lead_activities_not_future check (occurred_at <= created_at + interval '10 minutes'),
  constraint nrr_lead_activities_void_consistent check ((voided_at is null) = (void_reason is null))
);
create index nrr_lead_activities_reply_idx on public.nrr_lead_activities (reply_id, occurred_at desc);
create index nrr_lead_activities_client_idx on public.nrr_lead_activities (client_id, occurred_at desc);

-- -----------------------------------------------------------------------------
-- Inbound reply capture (prepared, DISABLED)
-- -----------------------------------------------------------------------------
create table nrr_private.inbound_reply_config (
  id              integer primary key default 1 check (id = 1),
  enabled         boolean not null default false,
  -- sha256 (hex) of the server's NRR_INBOUND_DB_SECRET; null = capture refused.
  secret_sha256   text check (secret_sha256 is null or secret_sha256 ~ '^[0-9a-f]{64}$'),
  retention_days  integer not null default 30 check (retention_days between 1 and 365),
  updated_at      timestamptz not null default now()
);
insert into nrr_private.inbound_reply_config (id) values (1);
revoke all on table nrr_private.inbound_reply_config from public;

create table public.nrr_inbound_messages (
  id                uuid primary key default gen_random_uuid(),
  -- Null until the message can be tied to exactly one client (then only admins see it).
  client_id         uuid references public.nrr_clients (id) on delete restrict,
  -- sha256 of provider + Message-ID: the idempotency key. Replays are no-ops.
  message_key       text not null unique check (message_key ~ '^[0-9a-f]{64}$'),
  provider          text not null check (provider ~ '^[a-z0-9_-]{1,40}$'),
  received_at       timestamptz not null,
  captured_at       timestamptz not null default now(),
  -- sha256 of the sender's lower-cased address (the address itself is never stored).
  sender_key        text check (sender_key is null or sender_key ~ '^[0-9a-f]{64}$'),
  subject           text check (subject is null or char_length(subject) <= 300),
  -- Minimised reply text: quoted history and signatures removed, contact details redacted.
  excerpt           text check (excerpt is null or char_length(excerpt) between 1 and 3000),
  redactions        integer not null default 0 check (redactions between 0 and 1000),
  contact_id        uuid,
  campaign_id       uuid references public.nrr_campaigns (id) on delete restrict,
  contact_match     text not null check (contact_match in ('sender_email', 'none', 'ambiguous')),
  campaign_match    text not null check (campaign_match in ('reference', 'subject', 'none', 'ambiguous')),
  status            text not null default 'pending_review' check (status in ('pending_review', 'unmatched', 'analysed', 'dismissed')),
  reply_id          uuid unique references public.nrr_replies (id) on delete restrict,
  dismissed_reason  text check (dismissed_reason is null or char_length(btrim(dismissed_reason)) between 3 and 300),
  purge_after       timestamptz not null,
  purged_at         timestamptz,
  updated_at        timestamptz not null default now(),
  foreign key (contact_id, client_id) references public.nrr_contacts (id, client_id) on delete restrict,
  constraint nrr_inbound_excerpt_no_email check (excerpt is null or excerpt !~* '[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)+'),
  constraint nrr_inbound_client_for_links check (client_id is not null or (contact_id is null and campaign_id is null)),
  constraint nrr_inbound_unmatched_status check ((client_id is null) = (status = 'unmatched') or status = 'dismissed')
);
create index nrr_inbound_messages_client_idx on public.nrr_inbound_messages (client_id, received_at desc);
create index nrr_inbound_messages_purge_idx on public.nrr_inbound_messages (purge_after) where purged_at is null;

-- The FK from replies is added now that the table exists.
alter table public.nrr_replies
  add constraint nrr_replies_inbound_fk foreign key (inbound_message_id) references public.nrr_inbound_messages (id) on delete restrict;

-- -----------------------------------------------------------------------------
-- Audit: new entity types (full list re-declared, including Phase 2's)
-- -----------------------------------------------------------------------------
alter table public.nrr_audit_events drop constraint nrr_audit_events_entity_check;
alter table public.nrr_audit_events add constraint nrr_audit_events_entity_check
  check (entity in ('client', 'client_access', 'staff', 'contact_import', 'segment', 'suppression', 'contact',
                    'campaign_analysis', 'campaign', 'reply', 'revenue_entry',
                    'push_subscription', 'notification_preferences', 'eligibility_batch',
                    'lead_activity', 'inbound_message'));

drop policy "nrr audit readable by admins or permitted client staff" on public.nrr_audit_events;
create policy "nrr audit readable by admins or permitted client staff" on public.nrr_audit_events
  for select to authenticated
  using (
    nrr_private.is_admin()
    or (entity in ('client', 'contact_import', 'segment', 'suppression', 'contact', 'campaign_analysis', 'campaign', 'reply',
                   'revenue_entry', 'eligibility_batch', 'lead_activity', 'inbound_message')
        and client_id is not null and nrr_private.can_view_client(client_id))
  );

-- -----------------------------------------------------------------------------
-- Attribution guard: links stay within one client and agree with each other
-- SECURITY DEFINER: the checks must see rows the caller can't (RLS).
-- -----------------------------------------------------------------------------
create function nrr_private.guard_attribution() returns trigger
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

create trigger nrr_replies_guard_attribution before insert or update on public.nrr_replies
  for each row execute function nrr_private.guard_attribution();
create trigger nrr_revenue_entries_guard_attribution before insert or update on public.nrr_revenue_entries
  for each row execute function nrr_private.guard_attribution();

-- After a reply from a captured message is saved, mark the message analysed.
-- Linking a customer records a history entry on the customer (and changes nothing else on it).
create function nrr_private.reply_attribution_history() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' and new.inbound_message_id is not null then
    update public.nrr_inbound_messages set status = 'analysed', reply_id = new.id, updated_at = now()
    where id = new.inbound_message_id;
  end if;
  if new.contact_id is not null and (tg_op = 'INSERT' or new.contact_id is distinct from old.contact_id) then
    perform nrr_private.log_contact_event(new.client_id, new.contact_id, 'reply_recorded',
      format('Reply linked to this customer (AI category: %s; campaign: %s).', new.category, new.campaign_name),
      jsonb_build_object('reply_id', new.id, 'source', new.source), 'system');
  end if;
  if tg_op = 'UPDATE' and (new.contact_id is distinct from old.contact_id or new.campaign_id is distinct from old.campaign_id) then
    perform nrr_private.audit(new.client_id, 'reply', new.id::text, 'reply_attribution_changed',
      'Reply customer or campaign link changed.',
      jsonb_build_object('contact_linked', new.contact_id is not null, 'campaign_linked', new.campaign_id is not null));
  end if;
  return null;
end;
$$;

create trigger nrr_replies_attribution_history after insert or update on public.nrr_replies
  for each row execute function nrr_private.reply_attribution_history();

create function nrr_private.revenue_attribution_history() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.contact_id is distinct from old.contact_id or new.campaign_id is distinct from old.campaign_id or new.reply_id is distinct from old.reply_id then
    perform nrr_private.audit(new.client_id, 'revenue_entry', new.id::text, 'revenue_attribution_changed',
      format('Sale attribution changed: %s.', new.description),
      jsonb_build_object('contact_linked', new.contact_id is not null, 'campaign_linked', new.campaign_id is not null, 'reply_linked', new.reply_id is not null));
  end if;
  return null;
end;
$$;

create trigger nrr_revenue_entries_attribution_history after update on public.nrr_revenue_entries
  for each row execute function nrr_private.revenue_attribution_history();

-- -----------------------------------------------------------------------------
-- Lead activity guard and history
-- -----------------------------------------------------------------------------
create function nrr_private.guard_lead_activity() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_reply record;
begin
  if tg_op = 'INSERT' then
    select client_id, contact_id into v_reply from public.nrr_replies where id = new.reply_id;
    if not found or v_reply.client_id <> new.client_id then
      raise exception 'The reply belongs to a different client' using errcode = 'P0001';
    end if;
    -- The customer is always the reply's customer at the time (never chosen separately).
    new.contact_id := v_reply.contact_id;
    new.created_by := coalesce(auth.uid(), new.created_by);
    new.created_at := now();
    new.voided_at := null; new.voided_by := null; new.void_reason := null;
    if new.occurred_at > now() + interval '10 minutes' then
      raise exception 'An action can''t be recorded in the future' using errcode = 'P0001';
    end if;
    return new;
  end if;
  -- UPDATE: only voiding, once, with a reason.
  if old.voided_at is not null then
    raise exception 'This action was already voided' using errcode = 'P0001';
  end if;
  if new.void_reason is null then
    raise exception 'Recorded actions can''t be edited; void it with a reason and record it again' using errcode = 'P0001';
  end if;
  new.id := old.id; new.client_id := old.client_id; new.reply_id := old.reply_id; new.contact_id := old.contact_id;
  new.kind := old.kind; new.occurred_at := old.occurred_at; new.scheduled_for := old.scheduled_for; new.summary := old.summary;
  new.created_by := old.created_by; new.created_at := old.created_at;
  new.voided_at := now(); new.voided_by := auth.uid();
  return new;
end;
$$;

create function nrr_private.lead_activity_history() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_label text := replace(new.kind, '_', ' ');
begin
  if tg_op = 'INSERT' then
    perform nrr_private.audit(new.client_id, 'lead_activity', new.id::text, 'lead_action_recorded', format('Lead action recorded: %s.', v_label),
      jsonb_build_object('reply_id', new.reply_id));
    if new.contact_id is not null then
      -- The private summary stays on the lead; the customer's history gets a short entry.
      perform nrr_private.log_contact_event(new.client_id, new.contact_id, 'note', format('Lead action recorded: %s.', v_label),
        jsonb_build_object('reply_id', new.reply_id, 'lead_activity_id', new.id), 'system');
    end if;
  else
    perform nrr_private.audit(new.client_id, 'lead_activity', new.id::text, 'lead_action_voided', format('Lead action voided: %s.', v_label),
      jsonb_build_object('reply_id', new.reply_id));
  end if;
  return null;
end;
$$;

create trigger nrr_lead_activities_guard before insert or update on public.nrr_lead_activities
  for each row execute function nrr_private.guard_lead_activity();
create trigger nrr_lead_activities_history after insert or update on public.nrr_lead_activities
  for each row execute function nrr_private.lead_activity_history();

-- -----------------------------------------------------------------------------
-- Inbound messages: what signed-in staff may change (dismiss, or an admin
-- assigning an unmatched message to a client). Capture happens only via the RPC.
-- -----------------------------------------------------------------------------
-- SECURITY INVOKER on purpose: current_user tells API callers (anon/authenticated)
-- apart from the capture and reply triggers, which run as the table owner.
create function nrr_private.guard_inbound_message() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    -- Only the capture function inserts (it runs as the table owner).
    if current_user in ('authenticated', 'anon') then
      raise exception 'Messages can only be captured by the inbound integration' using errcode = '42501';
    end if;
    return new;
  end if;
  if current_user not in ('authenticated', 'anon') then
    new.updated_at := now();
    return new;
  end if;
  -- Fixed fields.
  new.id := old.id; new.message_key := old.message_key; new.provider := old.provider; new.received_at := old.received_at;
  new.captured_at := old.captured_at; new.sender_key := old.sender_key; new.subject := old.subject; new.excerpt := old.excerpt;
  new.redactions := old.redactions; new.purge_after := old.purge_after; new.purged_at := old.purged_at;
  new.contact_match := old.contact_match; new.campaign_match := old.campaign_match;
  if new.reply_id is distinct from old.reply_id then
    raise exception 'A captured message is linked to its reply automatically' using errcode = '42501';
  end if;
  if old.status = 'analysed' then
    raise exception 'This message has already been analysed' using errcode = 'P0001';
  end if;
  if new.client_id is distinct from old.client_id then
    if old.client_id is not null or not nrr_private.is_admin() then
      raise exception 'Only an owner or admin can assign an unmatched message to a client' using errcode = '42501';
    end if;
    new.status := 'pending_review';
    new.contact_id := null; -- the customer can be linked on the reply, by a person
  elsif new.contact_id is distinct from old.contact_id then
    raise exception 'Link the customer on the reply instead' using errcode = 'P0001';
  end if;
  if new.status = 'analysed' then
    raise exception 'A message is marked analysed when its reply is saved' using errcode = 'P0001';
  end if;
  if new.status = 'dismissed' and new.dismissed_reason is null then
    raise exception 'Give a reason for dismissing the message' using errcode = 'P0001';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

create function nrr_private.inbound_history() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and new.status = 'dismissed' and old.status <> 'dismissed' then
    perform nrr_private.audit(new.client_id, 'inbound_message', new.id::text, 'inbound_dismissed', 'Captured reply dismissed without analysis.');
  elsif tg_op = 'UPDATE' and new.client_id is distinct from old.client_id then
    perform nrr_private.audit(new.client_id, 'inbound_message', new.id::text, 'inbound_assigned', 'Captured reply assigned to a client.');
  elsif tg_op = 'INSERT' then
    perform nrr_private.audit(new.client_id, 'inbound_message', new.id::text, 'inbound_captured',
      format('Reply captured (%s; customer %s; campaign %s).', new.provider, new.contact_match, new.campaign_match));
  end if;
  return null;
end;
$$;

create trigger nrr_inbound_messages_guard before insert or update on public.nrr_inbound_messages
  for each row execute function nrr_private.guard_inbound_message();
create trigger nrr_inbound_messages_history after insert or update on public.nrr_inbound_messages
  for each row execute function nrr_private.inbound_history();

-- Retention: clear message text, subject and sender hash once the retention
-- period has passed. The analysed reply (nrr_replies) is kept as before.
create function nrr_private.purge_inbound_messages() returns integer
language sql security definer set search_path = '' as $$
  with purged as (
    update public.nrr_inbound_messages
    set excerpt = null, subject = null, sender_key = null, purged_at = now(), updated_at = now()
    where purged_at is null and purge_after < now()
    returning 1
  )
  select count(*)::integer from purged;
$$;

/**
 * Capture one inbound reply. Called by the server's inbound route only, with
 * the shared secret. Refuses unless enabled in nrr_private.inbound_reply_config.
 * Idempotent on message_key. Matching is conservative: a client, customer or
 * campaign is recorded only when exactly one candidate fits.
 * The sender address is used for matching and never stored.
 */
create function public.nrr_capture_inbound_reply(p_secret text, p_message jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  cfg           record;
  v_key         text := p_message ->> 'message_key';
  v_provider    text := p_message ->> 'provider';
  v_email       text := lower(btrim(coalesce(p_message ->> 'sender_email', '')));
  v_subject     text := left(btrim(coalesce(p_message ->> 'subject', '')), 300);
  v_excerpt     text := btrim(coalesce(p_message ->> 'excerpt', ''));
  v_ref         text := p_message ->> 'campaign_reference';
  v_received    timestamptz;
  v_redactions  integer := coalesce((p_message ->> 'redactions')::integer, 0);
  v_base        text;
  v_campaigns   uuid[];
  v_contacts    uuid[];
  v_client      uuid;
  v_campaign    uuid;
  v_contact     uuid;
  v_cmatch      text := 'none';
  v_pmatch      text := 'none';
  v_id          uuid;
  v_candidates  integer := 0;
begin
  select * into cfg from nrr_private.inbound_reply_config where id = 1;
  if cfg.secret_sha256 is null or p_secret is null or length(p_secret) < 32
     or encode(sha256(convert_to(p_secret, 'UTF8')), 'hex') <> cfg.secret_sha256 then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not cfg.enabled then
    raise exception 'inbound capture is disabled' using errcode = '42501';
  end if;
  if v_key is null or v_key !~ '^[0-9a-f]{64}$' or v_provider is null or v_provider !~ '^[a-z0-9_-]{1,40}$'
     or char_length(v_excerpt) not between 1 and 3000 then
    raise exception 'invalid message' using errcode = '22023';
  end if;
  begin
    v_received := (p_message ->> 'received_at')::timestamptz;
  exception when others then
    raise exception 'invalid message' using errcode = '22023';
  end;
  if v_received is null or v_received > now() + interval '1 day' then
    raise exception 'invalid message' using errcode = '22023';
  end if;

  perform nrr_private.purge_inbound_messages();

  select id into v_id from public.nrr_inbound_messages where message_key = v_key;
  if found then
    return jsonb_build_object('status', 'duplicate', 'id', v_id);
  end if;

  -- Campaign: an explicit reference first, otherwise the subject ("Re: <subject>") of a campaign with a Brevo draft.
  if v_ref ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    select array_agg(c.id) into v_campaigns from public.nrr_campaigns c where c.id = v_ref::uuid and c.brevo_campaign_id is not null;
    if coalesce(cardinality(v_campaigns), 0) = 1 then v_pmatch := 'reference'; end if;
  end if;
  if v_pmatch = 'none' and v_subject <> '' then
    v_base := lower(btrim(regexp_replace(v_subject, '^((re|fw|fwd|aw|sv)\s*(\[\d+\])?\s*:\s*)+', '', 'i')));
    select array_agg(c.id) into v_campaigns from public.nrr_campaigns c
    where c.brevo_campaign_id is not null and c.subject <> '' and lower(btrim(c.subject)) = v_base;
    if coalesce(cardinality(v_campaigns), 0) >= 1 then v_pmatch := 'subject'; end if;
  end if;

  -- Customer: contacts with this address, in any client.
  if v_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    select array_agg(ct.id) into v_contacts from public.nrr_contacts ct where ct.email = v_email;
  end if;

  v_candidates := coalesce(cardinality(v_campaigns), 0);
  if v_candidates > 1 and coalesce(cardinality(v_contacts), 0) > 0 then
    -- Several campaigns share the subject: keep those whose client has this customer.
    select array_agg(c.id) into v_campaigns from public.nrr_campaigns c
    where c.id = any (v_campaigns) and exists (select 1 from public.nrr_contacts ct where ct.id = any (v_contacts) and ct.client_id = c.client_id);
  end if;

  if coalesce(cardinality(v_campaigns), 0) = 1 then
    v_campaign := v_campaigns[1];
    select client_id into v_client from public.nrr_campaigns where id = v_campaign;
  elsif v_candidates > 1 then
    -- Several campaigns fit and the sender doesn't single one out.
    v_pmatch := 'ambiguous';
  end if;

  if v_client is null and v_pmatch <> 'ambiguous' and coalesce(cardinality(v_contacts), 0) = 1 then
    select client_id into v_client from public.nrr_contacts where id = v_contacts[1];
  end if;

  if v_client is not null then
    select ct.id into v_contact from public.nrr_contacts ct where ct.client_id = v_client and ct.id = any (coalesce(v_contacts, '{}'));
    v_cmatch := case when v_contact is not null then 'sender_email' else 'none' end;
  elsif coalesce(cardinality(v_contacts), 0) > 1 then
    v_cmatch := 'ambiguous';
  end if;

  insert into public.nrr_inbound_messages (
    client_id, message_key, provider, received_at, sender_key, subject, excerpt, redactions,
    contact_id, campaign_id, contact_match, campaign_match, status, purge_after
  ) values (
    v_client, v_key, v_provider, v_received,
    case when v_email <> '' then encode(sha256(convert_to(v_email, 'UTF8')), 'hex') end,
    nullif(v_subject, ''), v_excerpt, greatest(0, least(v_redactions, 1000)),
    v_contact, v_campaign, v_cmatch, v_pmatch,
    case when v_client is null then 'unmatched' else 'pending_review' end,
    now() + make_interval(days => cfg.retention_days)
  )
  on conflict (message_key) do nothing
  returning id into v_id;
  if v_id is null then
    select id into v_id from public.nrr_inbound_messages where message_key = v_key;
    return jsonb_build_object('status', 'duplicate', 'id', v_id);
  end if;
  return jsonb_build_object('status', 'captured', 'id', v_id, 'client_matched', v_client is not null,
    'customer_match', v_cmatch, 'campaign_match', v_pmatch);
end;
$$;

revoke all on function nrr_private.guard_attribution(), nrr_private.reply_attribution_history(), nrr_private.revenue_attribution_history(),
  nrr_private.guard_lead_activity(), nrr_private.lead_activity_history(), nrr_private.guard_inbound_message(),
  nrr_private.inbound_history(), nrr_private.purge_inbound_messages() from public;
revoke all on function public.nrr_capture_inbound_reply(text, jsonb) from public, anon, authenticated;
grant execute on function public.nrr_capture_inbound_reply(text, jsonb) to anon, authenticated;

-- -----------------------------------------------------------------------------
-- Privileges and Row Level Security
-- -----------------------------------------------------------------------------
revoke all on table public.nrr_lead_activities, public.nrr_inbound_messages from anon, authenticated;
grant select, insert, update on table public.nrr_lead_activities to authenticated;
grant select, update on table public.nrr_inbound_messages to authenticated;

alter table public.nrr_lead_activities  enable row level security;
alter table public.nrr_inbound_messages enable row level security;

create policy "nrr staff view permitted client rows" on public.nrr_lead_activities
  for select to authenticated using (nrr_private.can_view_client(client_id));
create policy "nrr staff insert for manageable clients" on public.nrr_lead_activities
  for insert to authenticated with check (nrr_private.can_manage_client(client_id));
create policy "nrr staff update for manageable clients" on public.nrr_lead_activities
  for update to authenticated using (nrr_private.can_manage_client(client_id)) with check (nrr_private.can_manage_client(client_id));

create policy "nrr staff view captured replies" on public.nrr_inbound_messages
  for select to authenticated using (
    (client_id is not null and nrr_private.can_view_client(client_id)) or (client_id is null and nrr_private.is_admin()));
create policy "nrr staff handle captured replies" on public.nrr_inbound_messages
  for update to authenticated using (
    (client_id is not null and nrr_private.can_manage_client(client_id)) or (client_id is null and nrr_private.is_admin()))
  with check (client_id is not null and nrr_private.can_manage_client(client_id) or (client_id is null and nrr_private.is_admin()));
