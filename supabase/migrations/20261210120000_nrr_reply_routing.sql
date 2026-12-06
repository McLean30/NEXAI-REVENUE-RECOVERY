-- =============================================================================
-- NEXAI REVENUE RECOVERY — Automatic reply tracking: routing and classification
-- =============================================================================
-- STATUS: prepared and tested locally. NOT applied to the live database until
-- the owner approves. Capture stays OFF after applying it: the functions below
-- are refused to every API role until the owner runs the activation steps
-- (docs/reply-tracking.md), exactly like the Phase 4 capture function.
--
-- ARCHITECTURE (Make.com NRR 06 captures, NRR 04 classifies)
--   client reply mailbox  --copy-->  central capture mailbox
--   (replies@client.co.uk)           (replies+<route token>@capture.example)
--   NRR 06 -> POST /api/inbound/reply           (stores the original reply first)
--   NRR 04 -> POST /api/inbound/classification  (saves the AI result as a lead)
--   NRR 04 -> POST /api/inbound/pending         (retry list after failures)
--
-- ROUTING (cannot be steered by a client name or id)
--   * Each client mailbox is registered in NRR and gets a random 128-bit
--     route token. The copy is forwarded to the capture address with that
--     token; the token alone decides the client.
--   * Each campaign gets a random reply reference (NRR-xxxxxxxxxxxx) used in
--     the email; it only selects a campaign of the SAME client. A reference of
--     another client's campaign is ignored and flagged.
--   * The customer is matched by sender address within that client only.
--     Without a valid active token the message is kept as "unmatched" for an
--     admin to review: never guessed from other clients' data.
--
-- CHANGES (additive; existing rows keep their data)
--   * New table nrr_reply_mailboxes (+ RLS: client staff read; admins manage
--     through the functions below).
--   * nrr_campaigns.reply_ref (new, random, unique, fixed once set).
--   * nrr_inbound_messages.mailbox_id, routing_warning (new, nullable).
--   * nrr_capture_inbound_reply: same signature, new routing (no cross-client
--     sender matching; campaign UUIDs are no longer accepted as references).
--   * New: nrr_record_inbound_classification, nrr_inbound_awaiting_analysis
--     (secret-gated like capture), nrr_register_reply_mailbox,
--     nrr_set_reply_mailbox_status, nrr_rotate_reply_mailbox (owner/admin).
--
-- ROLLBACK: supabase/rollbacks/20261210120000_nrr_reply_routing.rollback.sql
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Random identifiers (gen_random_uuid is cryptographically random in PG 13+).
-- -----------------------------------------------------------------------------
create function nrr_private.random_hex(p_chars integer) returns text
language sql volatile set search_path = '' as $$
  select left(replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''), p_chars);
$$;

-- -----------------------------------------------------------------------------
-- Client reply mailboxes
-- -----------------------------------------------------------------------------
create table public.nrr_reply_mailboxes (
  id               uuid primary key default gen_random_uuid(),
  client_id        uuid not null references public.nrr_clients (id) on delete cascade,
  label            text not null check (char_length(btrim(label)) between 1 and 100),
  -- The client's own campaign reply mailbox (a business address, shown to staff).
  -- No "+tag": tags in incoming recipients are ignored when matching this address.
  reply_address    text not null check (char_length(reply_address) <= 254 and reply_address ~* '^[^@\s<>",;+]+@[^@\s<>",;]+\.[^@\s<>",;]+$'),
  -- Secret routing token in the forwarding address. 32 hex characters = 128 bits.
  route_token      text not null unique check (route_token ~ '^[0-9a-f]{32}$'),
  status           text not null default 'active' check (status in ('active', 'paused', 'retired')),
  last_message_at  timestamptz,
  created_by       uuid,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  retired_at       timestamptz,
  constraint nrr_reply_mailboxes_retired check ((status = 'retired') = (retired_at is not null))
);
create index nrr_reply_mailboxes_client_idx on public.nrr_reply_mailboxes (client_id);
-- One live registration per mailbox address (across all clients).
create unique index nrr_reply_mailboxes_address_idx on public.nrr_reply_mailboxes (lower(reply_address)) where status <> 'retired';

alter table public.nrr_reply_mailboxes enable row level security;
revoke all on table public.nrr_reply_mailboxes from anon, authenticated;
grant select on table public.nrr_reply_mailboxes to authenticated;
create policy "nrr staff view permitted client rows" on public.nrr_reply_mailboxes
  for select to authenticated using (nrr_private.can_view_client(client_id));
comment on table public.nrr_reply_mailboxes is 'Client campaign reply mailboxes. The route token in the forwarding address decides the client of a captured reply.';

-- -----------------------------------------------------------------------------
-- Campaign reply reference
-- -----------------------------------------------------------------------------
alter table public.nrr_campaigns add column reply_ref text
  default nrr_private.random_hex(12) check (reply_ref ~ '^[0-9a-f]{12}$');
alter table public.nrr_campaigns add constraint nrr_campaigns_reply_ref_unique unique (reply_ref);
alter table public.nrr_campaigns alter column reply_ref set not null;
comment on column public.nrr_campaigns.reply_ref is 'Random reply reference (shown as NRR-<ref>). Only routes replies within the same client.';

create function nrr_private.guard_reply_ref() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and new.reply_ref is distinct from old.reply_ref then
    raise exception 'A campaign''s reply reference can''t be changed' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
create trigger nrr_campaigns_guard_reply_ref before update on public.nrr_campaigns
  for each row execute function nrr_private.guard_reply_ref();

-- -----------------------------------------------------------------------------
-- Captured messages: which mailbox they came through, and routing warnings
-- -----------------------------------------------------------------------------
alter table public.nrr_inbound_messages
  add column mailbox_id uuid references public.nrr_reply_mailboxes (id) on delete set null,
  add column routing_warning text check (routing_warning in ('no_route', 'unknown_mailbox', 'retired_mailbox', 'recipient_mismatch', 'campaign_other_client'));
create index nrr_inbound_messages_mailbox_idx on public.nrr_inbound_messages (mailbox_id) where mailbox_id is not null;

-- -----------------------------------------------------------------------------
-- Shared gate for the machine-to-machine functions (same secret as capture).
-- -----------------------------------------------------------------------------
create function nrr_private.check_inbound_secret(p_secret text) returns nrr_private.inbound_reply_config
language plpgsql stable security definer set search_path = '' as $$
declare cfg nrr_private.inbound_reply_config;
begin
  select * into cfg from nrr_private.inbound_reply_config where id = 1;
  if cfg.secret_sha256 is null or p_secret is null or length(p_secret) < 32
     or encode(sha256(convert_to(p_secret, 'UTF8')), 'hex') <> cfg.secret_sha256 then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not cfg.enabled then
    raise exception 'inbound capture is disabled' using errcode = '42501';
  end if;
  return cfg;
end;
$$;

/** What NRR 04 needs to classify a captured message (no personal data beyond the minimised reply). */
create function nrr_private.inbound_analysis_input(p_message_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'business_name', cl.business_name,
    'campaign_name', coalesce(c.name, 'Unknown campaign'),
    'target_segment', nullif(c.target_segment, ''),
    'reply_text', m.excerpt)
  from public.nrr_inbound_messages m
  join public.nrr_clients cl on cl.id = m.client_id
  left join public.nrr_campaigns c on c.id = m.campaign_id
  where m.id = p_message_id and m.excerpt is not null;
$$;

-- -----------------------------------------------------------------------------
-- Capture (NRR 06). Same signature as Phase 4; routing now by mailbox token.
-- p_message: message_key, provider, received_at, sender_email, subject,
--            excerpt, redactions, route_token, campaign_ref, recipients
-- recipients: the forwarded copy's original To/Cc/Delivered-To addresses. The
-- registered client mailbox must be among them (a "+tag" such as the campaign
-- reference in a plus-addressed Reply-To is ignored), so knowing a forwarding
-- address alone is not enough to inject messages into a client.
-- -----------------------------------------------------------------------------
create or replace function public.nrr_capture_inbound_reply(p_secret text, p_message jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  cfg           nrr_private.inbound_reply_config;
  v_key         text := p_message ->> 'message_key';
  v_provider    text := p_message ->> 'provider';
  v_email       text := lower(btrim(coalesce(p_message ->> 'sender_email', '')));
  v_subject     text := left(btrim(coalesce(p_message ->> 'subject', '')), 300);
  v_excerpt     text := btrim(coalesce(p_message ->> 'excerpt', ''));
  v_token       text := lower(btrim(coalesce(p_message ->> 'route_token', '')));
  v_ref         text := lower(btrim(coalesce(p_message ->> 'campaign_ref', '')));
  -- Plus tags are ignored when comparing (replies+nrr-<ref>@client.example is the client's replies@client.example).
  v_recipients  text[] := array(select regexp_replace(lower(btrim(x)), '\+[^@]*@', '@') from jsonb_array_elements_text(
                            case when jsonb_typeof(p_message -> 'recipients') = 'array' then p_message -> 'recipients' else '[]' end) x limit 50);
  v_received    timestamptz;
  v_redactions  integer := coalesce((p_message ->> 'redactions')::integer, 0);
  mb            public.nrr_reply_mailboxes;
  v_base        text;
  v_campaigns   uuid[];
  v_client      uuid;
  v_campaign    uuid;
  v_contact     uuid;
  v_ref_client  uuid;
  v_cmatch      text := 'none';
  v_pmatch      text := 'none';
  v_warning     text;
  v_id          uuid;
  v_status      text;
begin
  cfg := nrr_private.check_inbound_secret(p_secret);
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

  -- Message-ID deduplication: a repeat returns the original (and its analysis input while still waiting).
  select id, status, client_id into v_id, v_status, v_client from public.nrr_inbound_messages where message_key = v_key;
  if found then
    return jsonb_build_object('status', 'duplicate', 'id', v_id, 'message_key', v_key, 'message_status', v_status,
      'needs_analysis', v_status = 'pending_review' and v_client is not null,
      'analysis_input', case when v_status = 'pending_review' and v_client is not null then nrr_private.inbound_analysis_input(v_id) end);
  end if;

  -- Client: ONLY from an active registered mailbox's route token.
  if v_token ~ '^[0-9a-f]{32}$' then
    select * into mb from public.nrr_reply_mailboxes where route_token = v_token;
    if mb.id is null then
      v_warning := 'unknown_mailbox';
    elsif mb.status = 'paused' then
      -- The owner paused capture for this mailbox: nothing is stored.
      return jsonb_build_object('status', 'mailbox_paused');
    elsif mb.status = 'retired' then
      v_warning := 'retired_mailbox';
    elsif not (mb.reply_address = any (v_recipients)) then
      -- The copy didn't come through the client's registered mailbox.
      v_warning := 'recipient_mismatch';
    else
      v_client := mb.client_id;
    end if;
  else
    v_warning := 'no_route';
  end if;

  if v_client is not null then
    -- Campaign: the reply reference, only within this client.
    if v_ref ~ '^[0-9a-f]{12}$' then
      select id, client_id into v_campaign, v_ref_client from public.nrr_campaigns where reply_ref = v_ref;
      if v_campaign is not null and v_ref_client = v_client then
        v_pmatch := 'reference';
      elsif v_campaign is not null then
        v_campaign := null;
        v_warning := 'campaign_other_client';
      end if;
    end if;
    -- Otherwise the subject ("Re: <subject>") of exactly one of this client's campaigns with a Brevo draft.
    if v_campaign is null and v_subject <> '' then
      v_base := lower(btrim(regexp_replace(v_subject, '^((re|fw|fwd|aw|sv)\s*(\[\d+\])?\s*:\s*)+', '', 'i')));
      select array_agg(c.id) into v_campaigns from public.nrr_campaigns c
      where c.client_id = v_client and c.brevo_campaign_id is not null and c.subject <> '' and lower(btrim(c.subject)) = v_base;
      if coalesce(cardinality(v_campaigns), 0) = 1 then
        v_campaign := v_campaigns[1]; v_pmatch := 'subject';
      elsif coalesce(cardinality(v_campaigns), 0) > 1 then
        v_pmatch := 'ambiguous';
      end if;
    end if;
    -- Customer: the sender's address within this client only.
    if v_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
      select ct.id into v_contact from public.nrr_contacts ct where ct.client_id = v_client and ct.email = v_email;
      if v_contact is not null then v_cmatch := 'sender_email'; end if;
    end if;
    update public.nrr_reply_mailboxes set last_message_at = now(), updated_at = now() where id = mb.id;
  end if;

  insert into public.nrr_inbound_messages (
    client_id, message_key, provider, received_at, sender_key, subject, excerpt, redactions,
    contact_id, campaign_id, contact_match, campaign_match, status, purge_after, mailbox_id, routing_warning
  ) values (
    v_client, v_key, v_provider, v_received,
    case when v_email <> '' then encode(sha256(convert_to(v_email, 'UTF8')), 'hex') end,
    nullif(v_subject, ''), v_excerpt, greatest(0, least(v_redactions, 1000)),
    v_contact, v_campaign, v_cmatch, v_pmatch,
    case when v_client is null then 'unmatched' else 'pending_review' end,
    now() + make_interval(days => cfg.retention_days),
    case when v_client is not null then mb.id end, v_warning
  )
  on conflict (message_key) do nothing
  returning id into v_id;
  if v_id is null then
    select id into v_id from public.nrr_inbound_messages where message_key = v_key;
    return jsonb_build_object('status', 'duplicate', 'id', v_id, 'message_key', v_key, 'needs_analysis', false);
  end if;
  return jsonb_build_object('status', 'captured', 'id', v_id, 'message_key', v_key,
    'client_matched', v_client is not null, 'customer_match', v_cmatch, 'campaign_match', v_pmatch,
    'routing_warning', v_warning, 'needs_analysis', v_client is not null,
    'analysis_input', case when v_client is not null then nrr_private.inbound_analysis_input(v_id) end);
end;
$$;

-- -----------------------------------------------------------------------------
-- Save an NRR 04 classification against the original captured message.
-- Creates the lead in nrr_replies (source 'inbox'), exactly once per message.
-- -----------------------------------------------------------------------------
create function public.nrr_record_inbound_classification(p_secret text, p_message_id uuid, p_message_key text, p_analysis jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  m          public.nrr_inbound_messages;
  c          public.nrr_campaigns;
  v_category text := lower(btrim(coalesce(p_analysis ->> 'category', '')));
  v_summary  text := btrim(coalesce(p_analysis ->> 'summary', ''));
  v_action   text := btrim(coalesce(p_analysis ->> 'recommended_action', ''));
  v_warnings jsonb := coalesce(p_analysis -> 'warnings', '[]');
  v_reply    uuid;
  v_now      timestamptz := now();
begin
  perform nrr_private.check_inbound_secret(p_secret);
  if p_message_id is null or p_message_key is null or p_message_key !~ '^[0-9a-f]{64}$' then
    raise exception 'invalid message reference' using errcode = '22023';
  end if;
  -- The id AND the Message-ID key must agree: an id on its own is not enough.
  select * into m from public.nrr_inbound_messages where id = p_message_id and message_key = p_message_key for update;
  if m.id is null then
    raise exception 'unknown message' using errcode = 'P0002';
  end if;
  if m.reply_id is not null then
    return jsonb_build_object('status', 'duplicate', 'reply_id', m.reply_id);
  end if;
  if m.status = 'dismissed' then raise exception 'message dismissed' using errcode = 'P0001', detail = 'dismissed'; end if;
  if m.client_id is null then raise exception 'message not routed to a client' using errcode = 'P0001', detail = 'unmatched'; end if;
  if m.excerpt is null then raise exception 'message text deleted' using errcode = 'P0001', detail = 'purged'; end if;

  if v_category = 'not interested' then v_category := 'not_interested'; end if;
  if v_category not in ('interested', 'question', 'not_interested', 'unsubscribe', 'complaint', 'other')
     or char_length(v_summary) not between 1 and 2000 or char_length(v_action) not between 1 and 2000
     or jsonb_typeof(v_warnings) <> 'array' or jsonb_array_length(v_warnings) > 20 then
    raise exception 'invalid classification' using errcode = '22023';
  end if;
  -- The same safety rule as the dashboard: a person always decides and follow-ups always stop.
  if (p_analysis -> 'requires_human') is distinct from 'true'::jsonb or (p_analysis -> 'stop_followups') is distinct from 'true'::jsonb then
    raise exception 'unsafe classification' using errcode = '22023', detail = 'unsafe';
  end if;

  if m.campaign_id is not null then select * into c from public.nrr_campaigns where id = m.campaign_id; end if;
  insert into public.nrr_replies (
    client_id, campaign_id, contact_id, campaign_name, target_segment, reply_text, category, summary, recommended_action, warnings,
    requires_human, stop_followups, lead_status, status_history, inbound_message_id
  ) values (
    m.client_id, m.campaign_id, m.contact_id, left(coalesce(c.name, 'Unknown campaign'), 200), nullif(left(coalesce(c.target_segment, ''), 300), ''),
    m.excerpt, v_category, v_summary, v_action,
    (select coalesce(jsonb_agg(left(w #>> '{}', 1000)), '[]') from jsonb_array_elements(v_warnings) w),
    true, true, 'awaiting_review', jsonb_build_array(jsonb_build_object('status', 'awaiting_review', 'at', v_now)), m.id
  ) returning id into v_reply;

  perform nrr_private.audit(m.client_id, 'reply', v_reply::text, 'reply_auto_classified',
    format('Captured reply classified automatically (AI category: %s).', v_category),
    jsonb_build_object('inbound_message_id', m.id, 'category', v_category, 'campaign_linked', m.campaign_id is not null, 'contact_linked', m.contact_id is not null));
  return jsonb_build_object('status', 'saved', 'reply_id', v_reply, 'category', v_category,
    'contact_linked', m.contact_id is not null, 'campaign_linked', m.campaign_id is not null,
    'suppression_review', v_category in ('unsubscribe', 'complaint'));
end;
$$;

-- -----------------------------------------------------------------------------
-- Retry list: routed messages captured a while ago and still without a lead.
-- -----------------------------------------------------------------------------
create function public.nrr_inbound_awaiting_analysis(p_secret text, p_limit integer default 20, p_min_age_seconds integer default 300)
returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform nrr_private.check_inbound_secret(p_secret);
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', m.id, 'message_key', m.message_key, 'received_at', m.received_at,
             'analysis_input', nrr_private.inbound_analysis_input(m.id)) order by m.captured_at)
    from (
      select * from public.nrr_inbound_messages
      where status = 'pending_review' and client_id is not null and reply_id is null and excerpt is not null
        and captured_at < now() - make_interval(secs => greatest(0, least(coalesce(p_min_age_seconds, 300), 86400)))
      order by captured_at limit greatest(1, least(coalesce(p_limit, 20), 100))
    ) m), '[]');
end;
$$;

-- -----------------------------------------------------------------------------
-- Mailbox registration (owner/admin, signed in)
-- -----------------------------------------------------------------------------
create function public.nrr_register_reply_mailbox(p_client_id uuid, p_label text, p_reply_address text)
returns public.nrr_reply_mailboxes
language plpgsql volatile security definer set search_path = '' as $$
declare r public.nrr_reply_mailboxes;
begin
  if not nrr_private.is_admin() then
    raise exception 'Only an owner or admin can register reply mailboxes' using errcode = '42501';
  end if;
  if not exists (select 1 from public.nrr_clients where id = p_client_id and status <> 'archived') then
    raise exception 'Client not found or archived' using errcode = 'P0002';
  end if;
  insert into public.nrr_reply_mailboxes (client_id, label, reply_address, route_token, created_by)
  values (p_client_id, btrim(p_label), lower(btrim(p_reply_address)), nrr_private.random_hex(32), auth.uid())
  returning * into r;
  perform nrr_private.audit(p_client_id, 'client', p_client_id::text, 'reply_mailbox_registered',
    format('Campaign reply mailbox registered: %s.', r.label), jsonb_build_object('mailbox_id', r.id));
  return r;
end;
$$;

create function public.nrr_set_reply_mailbox_status(p_mailbox_id uuid, p_status text)
returns public.nrr_reply_mailboxes
language plpgsql volatile security definer set search_path = '' as $$
declare r public.nrr_reply_mailboxes;
begin
  if not nrr_private.is_admin() then
    raise exception 'Only an owner or admin can change reply mailboxes' using errcode = '42501';
  end if;
  if p_status not in ('active', 'paused', 'retired') then raise exception 'Unknown status' using errcode = '22023'; end if;
  select * into r from public.nrr_reply_mailboxes where id = p_mailbox_id for update;
  if r.id is null then raise exception 'Mailbox not found' using errcode = 'P0002'; end if;
  if r.status = 'retired' then raise exception 'A retired mailbox can''t be changed; register it again' using errcode = 'P0001'; end if;
  update public.nrr_reply_mailboxes set status = p_status, retired_at = case when p_status = 'retired' then now() end, updated_at = now()
  where id = r.id returning * into r;
  perform nrr_private.audit(r.client_id, 'client', r.client_id::text, 'reply_mailbox_' || p_status,
    format('Campaign reply mailbox %s: %s.', case p_status when 'active' then 'resumed' else p_status end, r.label), jsonb_build_object('mailbox_id', r.id));
  return r;
end;
$$;

/** New forwarding token (e.g. if the old forwarding address leaked): the old one is retired. */
create function public.nrr_rotate_reply_mailbox(p_mailbox_id uuid)
returns public.nrr_reply_mailboxes
language plpgsql volatile security definer set search_path = '' as $$
declare old_r public.nrr_reply_mailboxes; r public.nrr_reply_mailboxes;
begin
  if not nrr_private.is_admin() then
    raise exception 'Only an owner or admin can change reply mailboxes' using errcode = '42501';
  end if;
  select * into old_r from public.nrr_reply_mailboxes where id = p_mailbox_id for update;
  if old_r.id is null then raise exception 'Mailbox not found' using errcode = 'P0002'; end if;
  if old_r.status = 'retired' then raise exception 'This mailbox is already retired' using errcode = 'P0001'; end if;
  update public.nrr_reply_mailboxes set status = 'retired', retired_at = now(), updated_at = now() where id = old_r.id;
  insert into public.nrr_reply_mailboxes (client_id, label, reply_address, route_token, status, created_by)
  values (old_r.client_id, old_r.label, old_r.reply_address, nrr_private.random_hex(32), old_r.status, auth.uid())
  returning * into r;
  perform nrr_private.audit(r.client_id, 'client', r.client_id::text, 'reply_mailbox_rotated',
    format('Forwarding address replaced for campaign reply mailbox: %s.', r.label), jsonb_build_object('mailbox_id', r.id, 'replaced', old_r.id));
  return r;
end;
$$;

-- -----------------------------------------------------------------------------
-- Privileges. The machine functions stay closed to every API role until the
-- owner activates capture (they are also secret-gated and disabled in config).
-- -----------------------------------------------------------------------------
-- random_hex is the reply_ref column default, so signed-in staff creating a campaign must be able to run it.
revoke all on function nrr_private.random_hex(integer) from public, anon;
grant execute on function nrr_private.random_hex(integer) to authenticated;
revoke all on function nrr_private.guard_reply_ref(), nrr_private.check_inbound_secret(text),
  nrr_private.inbound_analysis_input(uuid) from public, anon, authenticated;
revoke all on function public.nrr_capture_inbound_reply(text, jsonb), public.nrr_record_inbound_classification(text, uuid, text, jsonb),
  public.nrr_inbound_awaiting_analysis(text, integer, integer) from public, anon, authenticated;
revoke all on function public.nrr_register_reply_mailbox(uuid, text, text), public.nrr_set_reply_mailbox_status(uuid, text),
  public.nrr_rotate_reply_mailbox(uuid) from public, anon;
grant execute on function public.nrr_register_reply_mailbox(uuid, text, text), public.nrr_set_reply_mailbox_status(uuid, text),
  public.nrr_rotate_reply_mailbox(uuid) to authenticated;
