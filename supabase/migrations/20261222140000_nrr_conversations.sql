-- =============================================================================
-- NRR · Stage 4 Build 3 · Unified conversations and human-controlled replies
--
-- STATUS: prepared and tested locally only. NOT applied to any shared database.
--
--   nrr_conversations          one thread per (client, customer); never merged across clients
--   nrr_conversation_messages  chronological email + SMS history, deduplicated by source and provider event
--   nrr_conversation_notes     internal notes (never part of an outgoing message)
--   nrr_conversation_reminders operator reminders
--   nrr_review_items           owner/admin-only queue for ambiguous or sensitive inbound messages
--   nrr_phone_holds            a shared number with an ambiguous STOP blocks outreach until resolved
--   nrr_reply_drafts           one-to-one reply drafts: versioned, approved by a person, claimed once
--
-- Replies are SIMULATED unless nrr_private.reply_send_config.enabled is true (it is false and
-- nothing in the app can change it). Every final action rechecks role, recipient ownership,
-- contact restrictions, the latest inbound message and the exact approved draft version.
--
-- ROLLBACK: supabase/rollbacks/20261222140000_nrr_conversations.rollback.sql
-- =============================================================================

alter table public.nrr_audit_events drop constraint nrr_audit_events_entity_check;
alter table public.nrr_audit_events add constraint nrr_audit_events_entity_check
  check (entity in ('client', 'client_access', 'staff', 'contact_import', 'segment', 'suppression', 'contact',
                    'campaign_analysis', 'campaign', 'reply', 'revenue_entry',
                    'push_subscription', 'notification_preferences', 'eligibility_batch',
                    'lead_activity', 'inbound_message',
                    'sms_campaign', 'sms_device', 'inbound_sms', 'quotation', 'atlas_conversation',
                    'quotation_import', 'capacity', 'job', 'payment', 'commission', 'agreement', 'report', 'operating_cost', 'outcome',
                    'opportunity', 'service', 'cross_sell_rule', 'intel_settings', 'prospect_audit', 'scenario',
                    'conversation', 'review_item', 'reply_draft', 'phone_hold', 'knowledge', 'atlas_assist', 'qualification', 'handover',
                    'followup_sequence', 'followup_enrolment'));

-- -----------------------------------------------------------------------------
-- Conversations
-- -----------------------------------------------------------------------------
create table public.nrr_conversations (
  id                         uuid primary key default gen_random_uuid(),
  client_id                  uuid not null references public.nrr_clients (id) on delete cascade,
  contact_id                 uuid not null,
  subject                    text check (char_length(subject) <= 300),
  email_thread_key           text check (char_length(email_thread_key) <= 300),
  origin_campaign_id         uuid references public.nrr_campaigns (id) on delete set null,
  origin_sms_campaign_id     uuid,
  latest_reply_id            uuid references public.nrr_replies (id) on delete set null,
  latest_inbound_message_id  uuid,
  last_message_at            timestamptz,
  last_inbound_at            timestamptz,
  last_outbound_at           timestamptz,
  read_at                    timestamptz,
  read_by                    uuid,
  unread                     boolean generated always as (last_inbound_at is not null and (read_at is null or read_at < last_inbound_at)) stored,
  priority                   text not null default 'normal' check (priority in ('urgent', 'high', 'normal', 'low')),
  owner_id                   uuid references public.nrr_staff (user_id) on delete set null,
  qualification_status       text not null default 'unqualified' check (qualification_status in ('unqualified', 'qualifying', 'qualified', 'disqualified')),
  next_action                text check (char_length(next_action) <= 300),
  next_action_due            timestamptz,
  handover_status            text not null default 'not_ready' check (handover_status in ('not_ready', 'ready', 'handed_over', 'accepted_by_client', 'declined_by_client')),
  status                     text not null default 'open' check (status in ('open', 'snoozed', 'closed')),
  needs_review               boolean not null default false,
  review_reason              text check (char_length(review_reason) <= 300),
  created_at                 timestamptz not null default now(),
  updated_at                 timestamptz not null default now(),
  unique (client_id, contact_id),
  unique (id, client_id),
  foreign key (contact_id, client_id) references public.nrr_contacts (id, client_id) on delete cascade
);
create index nrr_conversations_recent_idx on public.nrr_conversations (client_id, last_message_at desc nulls last);
create index nrr_conversations_unread_idx on public.nrr_conversations (last_inbound_at desc) where unread;
create index nrr_conversations_owner_idx on public.nrr_conversations (owner_id) where owner_id is not null;
comment on table public.nrr_conversations is 'One thread per client and customer. Matching is by the client''s own contact record only; never by phone or email across clients.';

create table public.nrr_conversation_messages (
  id                 uuid primary key default gen_random_uuid(),
  conversation_id    uuid not null,
  client_id          uuid not null,
  direction          text not null check (direction in ('inbound', 'outbound')),
  channel            text not null check (channel in ('email', 'sms')),
  kind               text not null check (kind in ('customer_reply', 'direct_reply', 'campaign', 'followup', 'system')),
  source_kind        text not null check (source_kind in ('reply', 'reply_draft', 'sms_message', 'email_campaign', 'followup_attempt', 'demo')),
  source_id          text not null check (char_length(source_id) <= 200),
  provider_event_id  text check (char_length(provider_event_id) <= 200),
  subject            text check (char_length(subject) <= 300),
  body_text          text not null check (char_length(body_text) <= 10000),
  quoted_text        text check (char_length(quoted_text) <= 10000),
  email_message_id   text check (char_length(email_message_id) <= 300),
  in_reply_to        text check (char_length(in_reply_to) <= 300),
  campaign_id        uuid,
  sms_campaign_id    uuid,
  reply_id           uuid,
  status             text not null default 'received' check (status in ('received', 'queued', 'accepted', 'sent', 'delivered', 'failed', 'uncertain', 'simulated')),
  occurred_at        timestamptz not null,
  created_at         timestamptz not null default now(),
  foreign key (conversation_id, client_id) references public.nrr_conversations (id, client_id) on delete cascade,
  unique (source_kind, source_id)
);
create unique index nrr_conversation_messages_event_idx on public.nrr_conversation_messages (client_id, channel, provider_event_id) where provider_event_id is not null;
create index nrr_conversation_messages_thread_idx on public.nrr_conversation_messages (conversation_id, occurred_at, created_at);

create table public.nrr_conversation_notes (
  id               uuid primary key default gen_random_uuid(),
  conversation_id  uuid not null,
  client_id        uuid not null,
  body             text not null check (char_length(btrim(body)) between 1 and 2000),
  author_id        uuid,
  created_at       timestamptz not null default now(),
  foreign key (conversation_id, client_id) references public.nrr_conversations (id, client_id) on delete cascade
);
create index nrr_conversation_notes_idx on public.nrr_conversation_notes (conversation_id, created_at);
create trigger nrr_conversation_notes_ro before update or delete on public.nrr_conversation_notes for each row
  when (current_setting('nrr.deleting_client', true) is distinct from 'on') execute function nrr_private.append_only();

create table public.nrr_conversation_reminders (
  id               uuid primary key default gen_random_uuid(),
  conversation_id  uuid not null,
  client_id        uuid not null,
  due_at           timestamptz not null,
  note             text not null check (char_length(btrim(note)) between 1 and 300),
  assigned_to      uuid references public.nrr_staff (user_id) on delete set null,
  done_at          timestamptz,
  done_by          uuid,
  created_by       uuid,
  created_at       timestamptz not null default now(),
  foreign key (conversation_id, client_id) references public.nrr_conversations (id, client_id) on delete cascade
);
create index nrr_conversation_reminders_due_idx on public.nrr_conversation_reminders (due_at) where done_at is null;

-- -----------------------------------------------------------------------------
-- Restricted review queue and shared-number holds (owner/admin only)
-- -----------------------------------------------------------------------------
create table public.nrr_review_items (
  id                    uuid primary key default gen_random_uuid(),
  reason                text not null check (reason in ('shared_number', 'ambiguous_opt_out', 'emergency', 'unmatched_contact', 'uncertain_identity', 'complaint')),
  channel               text not null check (channel in ('email', 'sms')),
  source_kind           text not null check (source_kind in ('inbound_sms', 'reply')),
  source_id             uuid not null,
  candidate_client_ids  uuid[] not null default '{}',
  detail                text check (char_length(detail) <= 300),
  status                text not null default 'open' check (status in ('open', 'assigned', 'dismissed')),
  resolved_client_id    uuid references public.nrr_clients (id) on delete set null,
  resolved_contact_id   uuid,
  resolution_note       text check (resolution_note is null or char_length(btrim(resolution_note)) between 3 and 500),
  resolved_by           uuid,
  resolved_at           timestamptz,
  created_at            timestamptz not null default now(),
  unique (source_kind, source_id, reason),
  constraint nrr_review_items_resolution check ((status = 'open') = (resolved_at is null))
);
create index nrr_review_items_open_idx on public.nrr_review_items (created_at desc) where status = 'open';
comment on table public.nrr_review_items is 'Ambiguous or sensitive inbound messages. Owner/admin only; never shown to another client or sent to Atlas.';

create table public.nrr_phone_holds (
  id              uuid primary key default gen_random_uuid(),
  phone_e164      text not null check (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  reason          text not null check (reason in ('ambiguous_stop')),
  review_item_id  uuid references public.nrr_review_items (id) on delete set null,
  created_at      timestamptz not null default now(),
  released_at     timestamptz,
  released_by     uuid,
  release_note    text check (release_note is null or char_length(btrim(release_note)) between 3 and 500)
);
create unique index nrr_phone_holds_active_idx on public.nrr_phone_holds (phone_e164) where released_at is null;

create function nrr_private.phone_on_hold(p_phone text) returns boolean language sql stable security definer set search_path = '' as $$
  select p_phone is not null and exists (select 1 from public.nrr_phone_holds h where h.phone_e164 = p_phone and h.released_at is null);
$$;

-- No real (non-simulated) text to a held number.
create function nrr_private.sms_phone_hold_guard() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'simulated' or exists (select 1 from public.nrr_sms_batches b where b.id = new.batch_id and b.simulation) then return new; end if;
  if nrr_private.phone_on_hold(new.phone_e164) then
    raise exception 'This number is on hold: an ambiguous STOP from a shared number must be resolved first' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
create trigger nrr_sms_messages_phone_hold before insert on public.nrr_sms_messages for each row execute function nrr_private.sms_phone_hold_guard();

/** Ambiguous inbound SMS go to the review queue; an ambiguous STOP holds the number for every client. */
create function nrr_private.inbound_sms_review() returns trigger language plpgsql security definer set search_path = '' as $$
declare v_item uuid; v_reason text;
begin
  if new.match_status = 'ambiguous' then
    v_reason := case when new.safety_emergency then 'emergency' when new.opt_out <> 'none' then 'ambiguous_opt_out' else 'shared_number' end;
    insert into public.nrr_review_items (reason, channel, source_kind, source_id, candidate_client_ids, detail)
    values (v_reason, 'sms', 'inbound_sms', new.id, new.candidate_client_ids,
            format('Number used by %s clients. Assign to one, or dismiss.', cardinality(new.candidate_client_ids)))
    on conflict (source_kind, source_id, reason) do nothing returning id into v_item;
    if new.opt_out <> 'none' then
      insert into public.nrr_phone_holds (phone_e164, reason, review_item_id) values (new.sender_e164, 'ambiguous_stop', v_item)
      on conflict (phone_e164) where released_at is null do nothing;
    end if;
  end if;
  return null;
end;
$$;
create trigger nrr_inbound_sms_review after insert on public.nrr_inbound_sms for each row execute function nrr_private.inbound_sms_review();

-- -----------------------------------------------------------------------------
-- Ingestion: every lead with a matched customer joins that customer's thread
-- -----------------------------------------------------------------------------
create function nrr_private.conversation_for(p_client uuid, p_contact uuid) returns uuid language plpgsql security definer set search_path = '' as $$
declare v uuid;
begin
  insert into public.nrr_conversations (client_id, contact_id) values (p_client, p_contact)
  on conflict (client_id, contact_id) do nothing returning id into v;
  if v is null then select id into v from public.nrr_conversations where client_id = p_client and contact_id = p_contact; end if;
  return v;
end;
$$;

create function nrr_private.conversation_refresh(p_conv uuid) returns void language plpgsql security definer set search_path = '' as $$
begin
  -- Out-of-order arrival: "latest" is by when the customer sent it, not when it was captured.
  update public.nrr_conversations c set
    last_message_at = m.last_any, last_inbound_at = m.last_in, last_outbound_at = m.last_out,
    latest_inbound_message_id = m.latest_in_id, updated_at = now()
  from (
    select max(occurred_at) as last_any,
           max(occurred_at) filter (where direction = 'inbound') as last_in,
           max(occurred_at) filter (where direction = 'outbound' and status in ('accepted', 'sent', 'delivered', 'simulated')) as last_out,
           (array_agg(id order by occurred_at desc, created_at desc) filter (where direction = 'inbound'))[1] as latest_in_id
    from public.nrr_conversation_messages where conversation_id = p_conv
  ) m where c.id = p_conv;
end;
$$;

/** Strip quoted history from an email body (lines starting ">" or after an "On ... wrote:" line). */
create function nrr_private.split_quoted(p text) returns text[] language plpgsql immutable set search_path = '' as $$
declare v_pos int; v_wrote int;
begin
  if p is null then return array[null, null]; end if;
  v_pos := position(E'\n>' in p);
  v_wrote := regexp_instr(p, '(?n)^On [^\n]{3,200} wrote:[ \t]*$');
  if v_wrote > 0 and (v_pos = 0 or v_wrote < v_pos) then v_pos := v_wrote; end if;
  if v_pos <= 1 then return array[p, null]; end if;
  return array[rtrim(left(p, v_pos - 1), E' \n\r\t'), substr(p, v_pos)];
end;
$$;

create function nrr_private.reply_to_conversation() returns trigger language plpgsql security definer set search_path = '' as $$
declare v_conv uuid; v_subject text; v_parts text[]; v_when timestamptz; v_event text; v_needs text;
begin
  if new.contact_id is null then
    insert into public.nrr_review_items (reason, channel, source_kind, source_id, candidate_client_ids, detail)
    values ('unmatched_contact', new.channel, 'reply', new.id, array[new.client_id], 'Reply not linked to a customer record. Link it from the lead.')
    on conflict (source_kind, source_id, reason) do nothing;
    return null;
  end if;
  if tg_op = 'UPDATE' and old.contact_id is not distinct from new.contact_id then return null; end if;
  v_conv := nrr_private.conversation_for(new.client_id, new.contact_id);
  if new.inbound_message_id is not null then select subject into v_subject from public.nrr_inbound_messages where id = new.inbound_message_id; end if;
  v_parts := case when new.channel = 'email' then nrr_private.split_quoted(new.reply_text) else array[new.reply_text, null] end;
  v_when := coalesce(new.received_at, new.created_at);
  select coalesce(s.event_id, s.message_key) into v_event from public.nrr_inbound_sms s where s.id = new.inbound_sms_id;
  insert into public.nrr_conversation_messages (conversation_id, client_id, direction, channel, kind, source_kind, source_id, provider_event_id,
    subject, body_text, quoted_text, campaign_id, sms_campaign_id, reply_id, status, occurred_at)
  values (v_conv, new.client_id, 'inbound', new.channel, 'customer_reply', 'reply', new.id::text, v_event,
    v_subject, coalesce(nullif(btrim(v_parts[1]), ''), new.reply_text), v_parts[2], new.campaign_id,
    (select s.sms_campaign_id from public.nrr_inbound_sms s where s.id = new.inbound_sms_id), new.id, 'received', v_when)
  on conflict do nothing;
  v_needs := case when new.safety_emergency or new.classification = 'potential_safety_emergency' then 'Possible safety emergency'
                  when new.classification = 'complaint' or new.category = 'complaint' then 'Complaint'
                  when new.classification = 'manual_review_required' then 'Needs a person to review (possible opt-out or unclear request)' end;
  update public.nrr_conversations set
    latest_reply_id = new.id,
    subject = coalesce(subject, v_subject),
    origin_campaign_id = coalesce(origin_campaign_id, new.campaign_id),
    origin_sms_campaign_id = coalesce(origin_sms_campaign_id, (select s.sms_campaign_id from public.nrr_inbound_sms s where s.id = new.inbound_sms_id)),
    priority = case when new.priority = 'urgent' or v_needs = 'Possible safety emergency' then 'urgent'
                    when new.priority = 'high' and priority not in ('urgent') then 'high' else priority end,
    needs_review = needs_review or v_needs is not null,
    review_reason = coalesce(v_needs, review_reason),
    status = 'open'
  where id = v_conv;
  perform nrr_private.conversation_refresh(v_conv);
  -- A new customer message makes any approved reply stale: it must be re-read and re-approved.
  update public.nrr_reply_drafts set status = 'draft', approved_by = null, approved_at = null, approved_version = null, approval_fingerprint = null,
    updated_at = now() where conversation_id = v_conv and status in ('awaiting_approval', 'approved');
  return null;
end;
$$;

-- -----------------------------------------------------------------------------
-- Reply drafts
-- -----------------------------------------------------------------------------
create table nrr_private.reply_send_config (
  id       int primary key default 1 check (id = 1),
  enabled  boolean not null default false
);
insert into nrr_private.reply_send_config (id) values (1);
comment on table nrr_private.reply_send_config is 'Real one-to-one replies: OFF. Only a database owner can change this; the app cannot.';

create table public.nrr_reply_drafts (
  id                    uuid primary key default gen_random_uuid(),
  conversation_id       uuid not null,
  client_id             uuid not null,
  contact_id            uuid not null,
  channel               text not null check (channel in ('email', 'sms')),
  version               int not null default 1 check (version >= 1),
  subject               text check (char_length(subject) <= 200),
  body                  text not null default '' check (char_length(body) <= 5000),
  to_address            text not null check (char_length(to_address) <= 254),
  sender_identity       text not null check (char_length(sender_identity) <= 254),
  in_reply_to           text check (char_length(in_reply_to) <= 300),
  based_on_message_id   uuid,
  status                text not null default 'draft' check (status in ('draft', 'awaiting_approval', 'approved', 'queued', 'accepted', 'sent', 'delivered', 'failed', 'uncertain', 'simulated', 'discarded')),
  source                text not null default 'operator' check (source in ('operator', 'atlas_suggestion', 'template')),
  approved_by           uuid,
  approved_at           timestamptz,
  approved_version      int,
  approval_fingerprint  text check (approval_fingerprint ~ '^[0-9a-f]{64}$'),
  idempotency_key       text unique check (char_length(idempotency_key) between 8 and 100),
  claimed_at            timestamptz,
  claimed_by            uuid,
  provider_ref          text check (char_length(provider_ref) <= 200),
  outcome_at            timestamptz,
  error                 text check (char_length(error) <= 500),
  checks                jsonb not null default '{}' check (jsonb_typeof(checks) = 'object'),
  created_by            uuid,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  foreign key (conversation_id, client_id) references public.nrr_conversations (id, client_id) on delete cascade,
  foreign key (contact_id, client_id) references public.nrr_contacts (id, client_id) on delete cascade,
  constraint nrr_reply_drafts_approval check ((approved_at is null) = (approval_fingerprint is null) and (approved_at is null) = (approved_version is null))
);
-- One open draft per conversation: a second tab edits the same draft (and version checks catch the race).
create unique index nrr_reply_drafts_open_idx on public.nrr_reply_drafts (conversation_id) where status in ('draft', 'awaiting_approval', 'approved');
create index nrr_reply_drafts_conv_idx on public.nrr_reply_drafts (conversation_id, created_at desc);

create trigger nrr_replies_conversation after insert or update of contact_id on public.nrr_replies
  for each row execute function nrr_private.reply_to_conversation();

create function nrr_private.reply_fingerprint(d public.nrr_reply_drafts) returns text language sql immutable set search_path = '' as $$
  select encode(sha256(convert_to(concat_ws(E'\x1f', d.id::text, d.version::text, d.channel, d.to_address, d.sender_identity,
    coalesce(d.subject, ''), d.body, coalesce(d.based_on_message_id::text, '')), 'UTF8')), 'hex');
$$;

/** Can a person reply on this channel right now? Deterministic checks only; Atlas never decides this. */
create function nrr_private.reply_permission(p_conv uuid, p_channel text, p_at timestamptz default now()) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare c public.nrr_conversations; k public.nrr_contacts; s public.nrr_sms_settings; reasons jsonb := '[]'; v_hour int; v_today int;
begin
  select * into c from public.nrr_conversations where id = p_conv;
  if c.id is null then return jsonb_build_object('ok', false, 'reasons', jsonb_build_array('Conversation not found')); end if;
  select * into k from public.nrr_contacts where id = c.contact_id and client_id = c.client_id;
  if c.needs_review then reasons := reasons || to_jsonb(format('Review needed first: %s', coalesce(c.review_reason, 'sensitive message'))); end if;
  if p_channel = 'email' then
    if k.email is null then reasons := reasons || to_jsonb('No email address on this customer'::text); end if;
    if exists (select 1 from public.nrr_contact_suppressions x where x.client_id = c.client_id and x.lifted_at is null
               and coalesce(x.channel, 'email') in ('email', 'all') and x.email = lower(k.email) and x.reason::text in ('unsubscribed', 'marketing_objection', 'spam_complaint')) then
      reasons := reasons || to_jsonb('This customer asked not to be emailed'::text);
    end if;
  else
    if k.mobile_e164 is null then reasons := reasons || to_jsonb('No mobile number on this customer'::text); end if;
    if exists (select 1 from public.nrr_contact_suppressions x where x.client_id = c.client_id and x.lifted_at is null
               and x.channel in ('sms', 'all') and x.phone_e164 = k.mobile_e164) then
      reasons := reasons || to_jsonb('This customer opted out of texts'::text);
    end if;
    if nrr_private.phone_on_hold(k.mobile_e164) then reasons := reasons || to_jsonb('Number on hold: an ambiguous STOP from a shared number'::text); end if;
    select * into s from public.nrr_sms_settings where client_id = c.client_id;
    if s.client_id is null or not s.sms_enabled then reasons := reasons || to_jsonb('Texting is not set up for this client'::text); end if;
    v_hour := extract(hour from p_at at time zone 'Europe/London')::int;
    if s.client_id is not null and (case when s.quiet_start_hour > s.quiet_end_hour then v_hour >= s.quiet_start_hour or v_hour < s.quiet_end_hour
                                         else v_hour >= s.quiet_start_hour and v_hour < s.quiet_end_hour end) then
      reasons := reasons || to_jsonb(format('Quiet hours (%s:00–%s:00 UK time)', s.quiet_start_hour, s.quiet_end_hour));
    end if;
    select count(*) into v_today from public.nrr_reply_drafts d where d.client_id = c.client_id and d.channel = 'sms'
      and d.status in ('queued', 'accepted', 'sent', 'delivered', 'uncertain') and d.claimed_at >= date_trunc('day', p_at at time zone 'Europe/London') at time zone 'Europe/London';
    if s.client_id is not null and v_today >= s.daily_limit then reasons := reasons || to_jsonb('Daily text limit reached for this client'::text); end if;
  end if;
  return jsonb_build_object('ok', jsonb_array_length(reasons) = 0, 'reasons', reasons);
end;
$$;

create function public.nrr_reply_permission(p_conversation_id uuid, p_channel text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_client uuid;
begin
  select client_id into v_client from public.nrr_conversations where id = p_conversation_id;
  if v_client is null or not nrr_private.can_view_client(v_client) then raise exception 'Conversation not found' using errcode = 'P0002'; end if;
  if p_channel not in ('email', 'sms') then raise exception 'Choose email or SMS' using errcode = '22023'; end if;
  return nrr_private.reply_permission(p_conversation_id, p_channel);
end;
$$;

/**
 * Create or autosave the conversation's open draft. p_expected_version guards against two tabs:
 * a stale version is refused. Any edit withdraws approval. Recipients come from the customer
 * record and can't be typed in. Switching channel needs p_confirm_channel_change.
 */
create function public.nrr_reply_draft_save(p_conversation_id uuid, p_expected_version int, p_channel text, p_subject text, p_body text,
  p_source text default 'operator', p_confirm_channel_change boolean default false)
returns public.nrr_reply_drafts language plpgsql volatile security definer set search_path = '' as $$
declare c public.nrr_conversations; k public.nrr_contacts; d public.nrr_reply_drafts; v_to text; v_sender text; v_in_reply text;
begin
  select * into c from public.nrr_conversations where id = p_conversation_id for update;
  if c.id is null or not nrr_private.can_view_client(c.client_id) then raise exception 'Conversation not found' using errcode = 'P0002'; end if;
  if not nrr_private.can_manage_client(c.client_id) then raise exception 'Your access to this client is read-only' using errcode = '42501'; end if;
  if p_channel not in ('email', 'sms') then raise exception 'Choose email or SMS' using errcode = '22023'; end if;
  if p_source not in ('operator', 'atlas_suggestion', 'template') then raise exception 'Unknown draft source' using errcode = '22023'; end if;
  if p_channel = 'sms' and char_length(coalesce(p_body, '')) > 918 then raise exception 'A text can be at most 918 characters (6 parts)' using errcode = '22023'; end if;
  select * into k from public.nrr_contacts where id = c.contact_id and client_id = c.client_id;
  v_to := case p_channel when 'email' then lower(k.email) else k.mobile_e164 end;
  if v_to is null then raise exception 'This customer has no % on record', case p_channel when 'email' then 'email address' else 'mobile number' end using errcode = '22023'; end if;
  v_sender := case p_channel
    when 'email' then coalesce((select m.reply_address from public.nrr_reply_mailboxes m where m.client_id = c.client_id order by m.created_at limit 1), 'replies@nexai-revenue-recovery.invalid')
    else coalesce((select s.sender_label from public.nrr_sms_settings s where s.client_id = c.client_id), 'Client texting device') end;
  select m.email_message_id into v_in_reply from public.nrr_conversation_messages m where m.id = c.latest_inbound_message_id;
  select * into d from public.nrr_reply_drafts where conversation_id = c.id and status in ('draft', 'awaiting_approval', 'approved') for update;
  if d.id is null then
    if coalesce(p_expected_version, 0) <> 0 then raise exception 'This draft was discarded or sent in another tab. Reload to continue.' using errcode = 'P0001', detail = 'stale'; end if;
    insert into public.nrr_reply_drafts (conversation_id, client_id, contact_id, channel, subject, body, to_address, sender_identity, in_reply_to, based_on_message_id, source, created_by)
    values (c.id, c.client_id, c.contact_id, p_channel, case when p_channel = 'email' then left(btrim(p_subject), 200) end, coalesce(p_body, ''),
            v_to, v_sender, v_in_reply, c.latest_inbound_message_id, p_source, auth.uid())
    returning * into d;
    return d;
  end if;
  if d.version <> coalesce(p_expected_version, -1) then
    raise exception 'This draft changed in another tab (version % now). Reload it before saving.', d.version using errcode = 'P0001', detail = 'stale';
  end if;
  if d.channel <> p_channel and not coalesce(p_confirm_channel_change, false) then
    raise exception 'Confirm the change of channel: permissions are checked again for %', p_channel using errcode = 'P0001', detail = 'channel_change';
  end if;
  update public.nrr_reply_drafts set version = version + 1, channel = p_channel, to_address = v_to, sender_identity = v_sender,
    subject = case when p_channel = 'email' then left(btrim(p_subject), 200) end, body = coalesce(p_body, ''), in_reply_to = v_in_reply,
    based_on_message_id = c.latest_inbound_message_id, source = case when d.source = 'atlas_suggestion' and p_source = 'operator' then 'atlas_suggestion' else p_source end,
    status = 'draft', approved_by = null, approved_at = null, approved_version = null, approval_fingerprint = null, updated_at = now()
  where id = d.id returning * into d;
  return d;
end;
$$;

create function public.nrr_reply_draft_discard(p_draft_id uuid) returns void language plpgsql volatile security definer set search_path = '' as $$
declare d public.nrr_reply_drafts;
begin
  select * into d from public.nrr_reply_drafts where id = p_draft_id for update;
  if d.id is null or not nrr_private.can_view_client(d.client_id) then raise exception 'Draft not found' using errcode = 'P0002'; end if;
  if not nrr_private.can_manage_client(d.client_id) then raise exception 'Your access to this client is read-only' using errcode = '42501'; end if;
  if d.status not in ('draft', 'awaiting_approval', 'approved') then raise exception 'Only an unsent draft can be discarded' using errcode = 'P0001'; end if;
  update public.nrr_reply_drafts set status = 'discarded', approved_by = null, approved_at = null, approved_version = null, approval_fingerprint = null, updated_at = now() where id = d.id;
end;
$$;

/** A person approves the exact version they read, against the latest customer message. */
create function public.nrr_reply_approve(p_draft_id uuid, p_version int) returns public.nrr_reply_drafts
language plpgsql volatile security definer set search_path = '' as $$
declare d public.nrr_reply_drafts; c public.nrr_conversations; perm jsonb;
begin
  select * into d from public.nrr_reply_drafts where id = p_draft_id for update;
  if d.id is null or not nrr_private.can_view_client(d.client_id) then raise exception 'Draft not found' using errcode = 'P0002'; end if;
  if not nrr_private.can_manage_client(d.client_id) then raise exception 'Your access to this client is read-only' using errcode = '42501'; end if;
  if d.status not in ('draft', 'awaiting_approval') then raise exception 'This draft can''t be approved now (%)', d.status using errcode = 'P0001'; end if;
  if d.version <> p_version then raise exception 'The draft changed since you read it. Review version % before approving.', d.version using errcode = 'P0001', detail = 'stale'; end if;
  if char_length(btrim(d.body)) < 2 then raise exception 'Write the reply first' using errcode = '22023'; end if;
  if d.channel = 'email' and coalesce(btrim(d.subject), '') = '' then raise exception 'Add a subject' using errcode = '22023'; end if;
  select * into c from public.nrr_conversations where id = d.conversation_id;
  if c.latest_inbound_message_id is distinct from d.based_on_message_id then
    raise exception 'A newer customer message arrived. Read it and save the draft again before approving.' using errcode = 'P0001', detail = 'stale';
  end if;
  perm := nrr_private.reply_permission(c.id, d.channel);
  -- Quiet hours and daily limits are checked at sending time, not approval.
  if exists (select 1 from jsonb_array_elements_text(perm -> 'reasons') r where r not like 'Quiet hours%' and r not like 'Daily text limit%') then
    raise exception 'Reply not allowed: %', (select string_agg(r, '; ') from jsonb_array_elements_text(perm -> 'reasons') r) using errcode = 'P0001';
  end if;
  update public.nrr_reply_drafts set status = 'approved', approved_by = auth.uid(), approved_at = now(), approved_version = version,
    approval_fingerprint = nrr_private.reply_fingerprint(d), updated_at = now() where id = d.id returning * into d;
  perform nrr_private.audit(d.client_id, 'reply_draft', d.id::text, 'reply_approved', format('Reply (%s, version %s) approved.', d.channel, d.version), '{}'::jsonb);
  return d;
end;
$$;

/**
 * The final action. Atomic and idempotent: the same p_idempotency_key returns the earlier result;
 * a second key on a claimed draft is refused. Rechecks everything; in simulation records the
 * reply as "simulated" and sends nothing.
 */
create function public.nrr_reply_send(p_draft_id uuid, p_version int, p_idempotency_key text, p_simulate boolean default true) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare d public.nrr_reply_drafts; c public.nrr_conversations; perm jsonb; v_msg uuid; v_live boolean;
begin
  if coalesce(p_idempotency_key, '') !~ '^[A-Za-z0-9_-]{8,100}$' then raise exception 'Missing idempotency key' using errcode = '22023'; end if;
  select * into d from public.nrr_reply_drafts where id = p_draft_id for update;
  if d.id is null or not nrr_private.can_view_client(d.client_id) then raise exception 'Draft not found' using errcode = 'P0002'; end if;
  if d.idempotency_key = p_idempotency_key then
    return jsonb_build_object('status', d.status, 'draft_id', d.id, 'duplicate', true);
  end if;
  if not nrr_private.can_manage_client(d.client_id) then raise exception 'Your access to this client is read-only' using errcode = '42501'; end if;
  if d.status <> 'approved' then
    raise exception '%', case when d.status in ('queued', 'accepted', 'sent', 'delivered', 'simulated') then 'This reply has already been sent'
                              when d.status = 'uncertain' then 'The last attempt is uncertain: check it before trying again'
                              else 'Approve the reply first' end using errcode = 'P0001', detail = 'not_approved';
  end if;
  if d.approved_version <> d.version or d.version <> p_version or d.approval_fingerprint <> nrr_private.reply_fingerprint(d) then
    raise exception 'The draft changed after approval. Approve the current version.' using errcode = 'P0001', detail = 'stale';
  end if;
  -- The approver must still be active staff with manage access (revocation after approval).
  if not exists (select 1 from public.nrr_staff s where s.user_id = d.approved_by and s.is_active
                 and (s.role in ('owner', 'admin') or exists (select 1 from public.nrr_client_access a where a.client_id = d.client_id and a.user_id = s.user_id and a.access_level = 'manage'))) then
    update public.nrr_reply_drafts set status = 'draft', approved_by = null, approved_at = null, approved_version = null, approval_fingerprint = null where id = d.id;
    perform nrr_private.audit(d.client_id, 'reply_draft', d.id::text, 'reply_approval_lapsed', 'Approval withdrawn: the approver no longer has access.', '{}'::jsonb);
    return jsonb_build_object('status', 'blocked', 'reason', 'approver_revoked', 'message', 'The approver no longer has access. Approve it again.', 'draft_id', d.id);
  end if;
  select * into c from public.nrr_conversations where id = d.conversation_id for update;
  if c.contact_id <> d.contact_id or c.client_id <> d.client_id then raise exception 'Recipient mismatch' using errcode = 'P0001'; end if;
  if c.latest_inbound_message_id is distinct from d.based_on_message_id then
    update public.nrr_reply_drafts set status = 'draft', approved_by = null, approved_at = null, approved_version = null, approval_fingerprint = null where id = d.id;
    return jsonb_build_object('status', 'blocked', 'reason', 'newer_message', 'message', 'A newer customer message arrived. Read it and approve again.', 'draft_id', d.id);
  end if;
  if (d.channel = 'email' and d.to_address is distinct from (select lower(email) from public.nrr_contacts where id = d.contact_id))
     or (d.channel = 'sms' and d.to_address is distinct from (select mobile_e164 from public.nrr_contacts where id = d.contact_id)) then
    raise exception 'The customer''s address changed since the draft was written. Save the draft again.' using errcode = 'P0001', detail = 'stale';
  end if;
  perm := nrr_private.reply_permission(c.id, d.channel);
  if not (perm ->> 'ok')::boolean then
    raise exception 'Reply not allowed now: %', (select string_agg(r, '; ') from jsonb_array_elements_text(perm -> 'reasons') r) using errcode = 'P0001', detail = 'blocked';
  end if;
  select enabled into v_live from nrr_private.reply_send_config where id = 1;
  if not coalesce(p_simulate, true) and not coalesce(v_live, false) then
    raise exception 'Real replies are not enabled. Use "Simulate reply".' using errcode = 'P0001', detail = 'disabled';
  end if;

  if coalesce(p_simulate, true) then
    update public.nrr_reply_drafts set status = 'simulated', idempotency_key = p_idempotency_key, claimed_at = now(), claimed_by = auth.uid(), outcome_at = now(),
      checks = jsonb_build_object('permission', perm, 'device', case when d.channel = 'sms' then 'simulated check' end, 'at', now()), updated_at = now()
    where id = d.id returning * into d;
    insert into public.nrr_conversation_messages (conversation_id, client_id, direction, channel, kind, source_kind, source_id, subject, body_text, in_reply_to, status, occurred_at)
    values (c.id, c.client_id, 'outbound', d.channel, 'direct_reply', 'reply_draft', d.id::text, d.subject, d.body, d.in_reply_to, 'simulated', now()) returning id into v_msg;
  else
    -- Real path (disabled): claim only. The app then calls the provider and records the outcome.
    update public.nrr_reply_drafts set status = 'queued', idempotency_key = p_idempotency_key, claimed_at = now(), claimed_by = auth.uid(),
      checks = jsonb_build_object('permission', perm, 'at', now()), updated_at = now()
    where id = d.id returning * into d;
    insert into public.nrr_conversation_messages (conversation_id, client_id, direction, channel, kind, source_kind, source_id, subject, body_text, in_reply_to, status, occurred_at)
    values (c.id, c.client_id, 'outbound', d.channel, 'direct_reply', 'reply_draft', d.id::text, d.subject, d.body, d.in_reply_to, 'queued', now()) returning id into v_msg;
  end if;
  perform nrr_private.conversation_refresh(c.id);
  update public.nrr_conversations set read_at = greatest(coalesce(read_at, now()), coalesce(last_inbound_at, now())), read_by = auth.uid() where id = c.id;
  perform nrr_private.audit(d.client_id, 'reply_draft', d.id::text, case when d.status = 'simulated' then 'reply_simulated' else 'reply_claimed' end,
    format('Reply by %s %s (version %s).', d.channel, case when d.status = 'simulated' then 'simulated; nothing sent' else 'claimed for sending' end, d.version), '{}'::jsonb);
  return jsonb_build_object('status', d.status, 'draft_id', d.id, 'message_id', v_msg, 'duplicate', false);
end;
$$;

/** Provider outcome for a claimed real reply. Acceptance is not delivery; a timeout is "uncertain". */
create function public.nrr_reply_record_outcome(p_draft_id uuid, p_outcome text, p_provider_ref text default null, p_error text default null) returns public.nrr_reply_drafts
language plpgsql volatile security definer set search_path = '' as $$
declare d public.nrr_reply_drafts; v_rank int; v_new int;
begin
  select * into d from public.nrr_reply_drafts where id = p_draft_id for update;
  if d.id is null or not nrr_private.can_manage_client(d.client_id) then raise exception 'Draft not found' using errcode = 'P0002'; end if;
  if p_outcome not in ('accepted', 'sent', 'delivered', 'failed', 'uncertain') then raise exception 'Unknown outcome' using errcode = '22023'; end if;
  if d.status not in ('queued', 'accepted', 'sent', 'delivered', 'failed', 'uncertain') then raise exception 'No send in progress for this draft' using errcode = 'P0001'; end if;
  if d.status = 'failed' then return d; end if;  -- a definite failure is final for this draft
  -- Out-of-order provider events never move a reply backwards (delivered stays delivered).
  v_rank := array_position(array['queued', 'uncertain', 'accepted', 'sent', 'delivered'], d.status);
  v_new := array_position(array['queued', 'uncertain', 'accepted', 'sent', 'delivered'], p_outcome);
  if p_outcome <> 'failed' and v_new is not null and v_new < v_rank then return d; end if;
  if p_outcome = 'failed' and d.status in ('sent', 'delivered') then return d; end if;
  update public.nrr_reply_drafts set status = p_outcome, provider_ref = coalesce(left(p_provider_ref, 200), provider_ref), error = left(p_error, 500),
    outcome_at = now(), updated_at = now() where id = d.id returning * into d;
  update public.nrr_conversation_messages set status = p_outcome where source_kind = 'reply_draft' and source_id = d.id::text;
  perform nrr_private.conversation_refresh(d.conversation_id);
  return d;
end;
$$;

-- -----------------------------------------------------------------------------
-- Operator actions on threads
-- -----------------------------------------------------------------------------
create function public.nrr_conversation_mark(p_conversation_id uuid, p_read boolean) returns void language plpgsql volatile security definer set search_path = '' as $$
declare v_client uuid;
begin
  select client_id into v_client from public.nrr_conversations where id = p_conversation_id;
  if v_client is null or not nrr_private.can_view_client(v_client) then raise exception 'Conversation not found' using errcode = 'P0002'; end if;
  update public.nrr_conversations set read_at = case when p_read then now() end, read_by = case when p_read then auth.uid() end, updated_at = now()
  where id = p_conversation_id;
end;
$$;

create function public.nrr_conversation_update(p_conversation_id uuid, p_patch jsonb) returns public.nrr_conversations
language plpgsql volatile security definer set search_path = '' as $$
declare c public.nrr_conversations; v_owner uuid;
begin
  select * into c from public.nrr_conversations where id = p_conversation_id for update;
  if c.id is null or not nrr_private.can_view_client(c.client_id) then raise exception 'Conversation not found' using errcode = 'P0002'; end if;
  if not nrr_private.can_manage_client(c.client_id) then raise exception 'Your access to this client is read-only' using errcode = '42501'; end if;
  if p_patch ? 'owner_id' and p_patch ->> 'owner_id' is not null then
    v_owner := (p_patch ->> 'owner_id')::uuid;
    if not exists (select 1 from public.nrr_staff s where s.user_id = v_owner and s.is_active
                   and (s.role in ('owner', 'admin') or exists (select 1 from public.nrr_client_access a where a.client_id = c.client_id and a.user_id = v_owner))) then
      raise exception 'That person doesn''t have access to this client' using errcode = '22023';
    end if;
  end if;
  update public.nrr_conversations set
    owner_id = case when p_patch ? 'owner_id' then v_owner else owner_id end,
    priority = coalesce(p_patch ->> 'priority', priority),
    next_action = case when p_patch ? 'next_action' then nullif(left(btrim(p_patch ->> 'next_action'), 300), '') else next_action end,
    next_action_due = case when p_patch ? 'next_action_due' then (p_patch ->> 'next_action_due')::timestamptz else next_action_due end,
    status = coalesce(p_patch ->> 'status', status),
    qualification_status = coalesce(p_patch ->> 'qualification_status', qualification_status),
    updated_at = now()
  where id = c.id returning * into c;
  if p_patch ? 'owner_id' then
    perform nrr_private.audit(c.client_id, 'conversation', c.id::text, 'conversation_assigned', 'Conversation owner changed.', jsonb_build_object('owner_id', v_owner));
  end if;
  return c;
end;
$$;

/** Owner/admin clears the review flag after a person has handled the sensitive message. */
create function public.nrr_conversation_clear_review(p_conversation_id uuid, p_note text) returns void language plpgsql volatile security definer set search_path = '' as $$
declare c public.nrr_conversations;
begin
  perform nrr_private.require_admin();
  if char_length(btrim(coalesce(p_note, ''))) < 3 then raise exception 'Say how it was handled' using errcode = '22023'; end if;
  select * into c from public.nrr_conversations where id = p_conversation_id for update;
  if c.id is null then raise exception 'Conversation not found' using errcode = 'P0002'; end if;
  update public.nrr_conversations set needs_review = false, review_reason = null, updated_at = now() where id = c.id;
  insert into public.nrr_conversation_notes (conversation_id, client_id, body, author_id) values (c.id, c.client_id, 'Review cleared: ' || btrim(p_note), auth.uid());
  perform nrr_private.audit(c.client_id, 'conversation', c.id::text, 'conversation_review_cleared', format('Review cleared (%s).', c.review_reason), jsonb_build_object('note', left(btrim(p_note), 300)));
end;
$$;

create function public.nrr_conversation_note_add(p_conversation_id uuid, p_body text) returns public.nrr_conversation_notes
language plpgsql volatile security definer set search_path = '' as $$
declare c public.nrr_conversations; n public.nrr_conversation_notes;
begin
  select * into c from public.nrr_conversations where id = p_conversation_id;
  if c.id is null or not nrr_private.can_view_client(c.client_id) then raise exception 'Conversation not found' using errcode = 'P0002'; end if;
  if not nrr_private.can_manage_client(c.client_id) then raise exception 'Your access to this client is read-only' using errcode = '42501'; end if;
  insert into public.nrr_conversation_notes (conversation_id, client_id, body, author_id) values (c.id, c.client_id, btrim(p_body), auth.uid()) returning * into n;
  return n;
end;
$$;

create function public.nrr_conversation_reminder(p_conversation_id uuid, p_reminder_id uuid, p_due_at timestamptz, p_note text, p_done boolean default false)
returns public.nrr_conversation_reminders language plpgsql volatile security definer set search_path = '' as $$
declare c public.nrr_conversations; r public.nrr_conversation_reminders;
begin
  select * into c from public.nrr_conversations where id = p_conversation_id;
  if c.id is null or not nrr_private.can_view_client(c.client_id) then raise exception 'Conversation not found' using errcode = 'P0002'; end if;
  if not nrr_private.can_manage_client(c.client_id) then raise exception 'Your access to this client is read-only' using errcode = '42501'; end if;
  if p_reminder_id is null then
    if p_due_at is null then raise exception 'Choose when' using errcode = '22023'; end if;
    insert into public.nrr_conversation_reminders (conversation_id, client_id, due_at, note, assigned_to, created_by)
    values (c.id, c.client_id, p_due_at, btrim(p_note), coalesce(c.owner_id, auth.uid()), auth.uid()) returning * into r;
  else
    update public.nrr_conversation_reminders set done_at = case when p_done then now() end, done_by = case when p_done then auth.uid() end
    where id = p_reminder_id and conversation_id = c.id returning * into r;
    if r.id is null then raise exception 'Reminder not found' using errcode = 'P0002'; end if;
  end if;
  return r;
end;
$$;

/** Owner/admin resolves a review item: assign to one candidate client, or dismiss. Audited. */
create function public.nrr_review_resolve(p_item_id uuid, p_action text, p_client_id uuid, p_note text) returns public.nrr_review_items
language plpgsql volatile security definer set search_path = '' as $$
declare i public.nrr_review_items; s public.nrr_inbound_sms; v_contact uuid;
begin
  perform nrr_private.require_admin();
  if char_length(btrim(coalesce(p_note, ''))) < 3 then raise exception 'Give a reason' using errcode = '22023'; end if;
  select * into i from public.nrr_review_items where id = p_item_id for update;
  if i.id is null then raise exception 'Review item not found' using errcode = 'P0002'; end if;
  if i.status <> 'open' then raise exception 'Already resolved' using errcode = 'P0001'; end if;
  if p_action = 'assign' then
    if i.source_kind <> 'inbound_sms' then raise exception 'Link the customer from the lead instead' using errcode = 'P0001'; end if;
    if p_client_id is null or not (p_client_id = any (i.candidate_client_ids)) then raise exception 'Choose one of the candidate clients' using errcode = '22023'; end if;
    select * into s from public.nrr_inbound_sms where id = i.source_id for update;
    -- The customer comes only from that client's own records for this number.
    select m.contact_id into v_contact from public.nrr_sms_messages m where m.client_id = p_client_id and m.phone_e164 = s.sender_e164 and m.contact_id is not null order by m.created_at desc limit 1;
    if v_contact is null then
      select k.id into v_contact from public.nrr_contacts k where k.client_id = p_client_id and k.mobile_e164 = s.sender_e164 order by k.created_at limit 1;
    end if;
    update public.nrr_inbound_sms set client_id = p_client_id, contact_id = v_contact, match_status = 'matched', reviewed_at = now(), reviewed_by = auth.uid() where id = s.id;
    if s.opt_out = 'clear' then
      insert into public.nrr_contact_suppressions (client_id, channel, phone_e164, reason, source, notes)
      values (p_client_id, 'sms', s.sender_e164, 'unsubscribed', 'manual', 'STOP from a shared number, assigned after review.')
      on conflict (client_id, phone_e164) where lifted_at is null and phone_e164 is not null do nothing;
    end if;
    update public.nrr_review_items set status = 'assigned', resolved_client_id = p_client_id, resolved_contact_id = v_contact, resolution_note = btrim(p_note),
      resolved_by = auth.uid(), resolved_at = now() where id = i.id returning * into i;
  elsif p_action = 'dismiss' then
    update public.nrr_review_items set status = 'dismissed', resolution_note = btrim(p_note), resolved_by = auth.uid(), resolved_at = now() where id = i.id returning * into i;
  else
    raise exception 'Choose assign or dismiss' using errcode = '22023';
  end if;
  -- The hold on a shared number is released only when no ambiguous STOP for it is still open.
  update public.nrr_phone_holds h set released_at = now(), released_by = auth.uid(), release_note = btrim(p_note)
  where h.review_item_id = i.id and h.released_at is null
    and not exists (select 1 from public.nrr_review_items o join public.nrr_inbound_sms x on x.id = o.source_id
                    where o.status = 'open' and o.reason = 'ambiguous_opt_out' and x.sender_e164 = h.phone_e164 and o.id <> i.id);
  perform nrr_private.audit(coalesce(i.resolved_client_id, null), 'review_item', i.id::text, 'review_' || i.status, format('Review item (%s) %s.', i.reason, i.status),
    jsonb_build_object('note', left(btrim(p_note), 300)));
  return i;
end;
$$;

-- -----------------------------------------------------------------------------
-- Backfill: existing matched leads become threads (idempotent)
-- -----------------------------------------------------------------------------
do $$
declare r record; v_conv uuid;
begin
  for r in select * from public.nrr_replies where contact_id is not null order by coalesce(received_at, created_at) loop
    v_conv := nrr_private.conversation_for(r.client_id, r.contact_id);
    insert into public.nrr_conversation_messages (conversation_id, client_id, direction, channel, kind, source_kind, source_id, body_text, campaign_id, reply_id, status, occurred_at)
    values (v_conv, r.client_id, 'inbound', r.channel, 'customer_reply', 'reply', r.id::text, r.reply_text, r.campaign_id, r.id, 'received', coalesce(r.received_at, r.created_at))
    on conflict do nothing;
    update public.nrr_conversations set latest_reply_id = r.id, origin_campaign_id = coalesce(origin_campaign_id, r.campaign_id),
      read_at = case when r.read_at is not null then greatest(coalesce(read_at, r.read_at), r.read_at) else read_at end,
      owner_id = coalesce(owner_id, r.assigned_to), priority = r.priority where id = v_conv;
    perform nrr_private.conversation_refresh(v_conv);
  end loop;
end;
$$;

-- -----------------------------------------------------------------------------
-- Access
-- -----------------------------------------------------------------------------
alter table public.nrr_conversations enable row level security;
alter table public.nrr_conversation_messages enable row level security;
alter table public.nrr_conversation_notes enable row level security;
alter table public.nrr_conversation_reminders enable row level security;
alter table public.nrr_review_items enable row level security;
alter table public.nrr_phone_holds enable row level security;
alter table public.nrr_reply_drafts enable row level security;
create policy "nrr conversations view" on public.nrr_conversations for select to authenticated using (nrr_private.can_view_client(client_id));
create policy "nrr conversation messages view" on public.nrr_conversation_messages for select to authenticated using (nrr_private.can_view_client(client_id));
create policy "nrr conversation notes view" on public.nrr_conversation_notes for select to authenticated using (nrr_private.can_view_client(client_id));
create policy "nrr conversation reminders view" on public.nrr_conversation_reminders for select to authenticated using (nrr_private.can_view_client(client_id));
create policy "nrr reply drafts view" on public.nrr_reply_drafts for select to authenticated using (nrr_private.can_view_client(client_id));
create policy "nrr review items admin" on public.nrr_review_items for select to authenticated using (nrr_private.is_admin());
create policy "nrr phone holds admin" on public.nrr_phone_holds for select to authenticated using (nrr_private.is_admin());
revoke all on public.nrr_conversations, public.nrr_conversation_messages, public.nrr_conversation_notes, public.nrr_conversation_reminders,
  public.nrr_review_items, public.nrr_phone_holds, public.nrr_reply_drafts from anon;
revoke insert, update, delete, truncate on public.nrr_conversations, public.nrr_conversation_messages, public.nrr_conversation_notes,
  public.nrr_conversation_reminders, public.nrr_review_items, public.nrr_phone_holds, public.nrr_reply_drafts from authenticated;

revoke all on function nrr_private.phone_on_hold(text), nrr_private.sms_phone_hold_guard(), nrr_private.inbound_sms_review(),
  nrr_private.conversation_for(uuid, uuid), nrr_private.conversation_refresh(uuid), nrr_private.split_quoted(text), nrr_private.reply_to_conversation(),
  nrr_private.reply_fingerprint(public.nrr_reply_drafts), nrr_private.reply_permission(uuid, text, timestamptz) from public, anon, authenticated;
revoke all on function public.nrr_reply_permission(uuid, text), public.nrr_reply_draft_save(uuid, int, text, text, text, text, boolean),
  public.nrr_reply_draft_discard(uuid), public.nrr_reply_approve(uuid, int), public.nrr_reply_send(uuid, int, text, boolean),
  public.nrr_reply_record_outcome(uuid, text, text, text), public.nrr_conversation_mark(uuid, boolean), public.nrr_conversation_update(uuid, jsonb),
  public.nrr_conversation_clear_review(uuid, text), public.nrr_conversation_note_add(uuid, text),
  public.nrr_conversation_reminder(uuid, uuid, timestamptz, text, boolean), public.nrr_review_resolve(uuid, text, uuid, text) from public, anon;
grant execute on function public.nrr_reply_permission(uuid, text), public.nrr_reply_draft_save(uuid, int, text, text, text, text, boolean),
  public.nrr_reply_draft_discard(uuid), public.nrr_reply_approve(uuid, int), public.nrr_reply_send(uuid, int, text, boolean),
  public.nrr_reply_record_outcome(uuid, text, text, text), public.nrr_conversation_mark(uuid, boolean), public.nrr_conversation_update(uuid, jsonb),
  public.nrr_conversation_clear_review(uuid, text), public.nrr_conversation_note_add(uuid, text),
  public.nrr_conversation_reminder(uuid, uuid, timestamptz, text, boolean), public.nrr_review_resolve(uuid, text, uuid, text) to authenticated;
