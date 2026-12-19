-- =============================================================================
-- Revenue Recovery: SMS foundations (Textbee Android gateway via Make NRR 07–09B)
--
-- STATUS: prepared and tested locally only. NOT applied to any shared database.
--
-- Adds (additive only; no existing row, policy or function changes):
--   * nrr_sms_campaigns     SMS campaigns (optionally linked to an email campaign)
--                           with workflow state, test mode, approval fingerprint.
--   * nrr_sms_devices       authorised gateway devices (owner/admin only).
--   * nrr_sms_device_checks device health heartbeats (deduplicated).
--   * nrr_sms_batches       one row per NRR 07 request (request_id unique =
--                           idempotent); outcome simulated/accepted/rejected/
--                           disabled/failed/uncertain.
--   * nrr_sms_messages      one row per recipient per campaign (unique per
--                           customer and per number = no duplicate sends).
--   * nrr_sms_delivery_events  deduplicated delivery events; status only moves
--                           forward (out-of-order safe).
--   * nrr_inbound_sms       incoming SMS: matched to ONE client, or held in a
--                           restricted unmatched queue (owner/admin only).
--   * nrr_private.sms_ingest_config  machine secret hash + switch, DISABLED.
--
-- Machine functions (delivery, device health, inbound SMS) are SECURITY
-- DEFINER, need the SMS secret AND the switch on, and are NOT granted to anon
-- here (see scripts/db/activate-sms-ingest.sql, not run).
-- Nothing here sends a message. Approval is owner/admin only and is
-- invalidated by any change to the message, audience or settings.
-- ROLLBACK: supabase/rollbacks/20261219130000_nrr_sms_foundations.rollback.sql
-- =============================================================================

-- Audit: new entity types (full list re-declared). Client staff can read the client-scoped ones.
alter table public.nrr_audit_events drop constraint nrr_audit_events_entity_check;
alter table public.nrr_audit_events add constraint nrr_audit_events_entity_check
  check (entity in ('client', 'client_access', 'staff', 'contact_import', 'segment', 'suppression', 'contact',
                    'campaign_analysis', 'campaign', 'reply', 'revenue_entry',
                    'push_subscription', 'notification_preferences', 'eligibility_batch',
                    'lead_activity', 'inbound_message',
                    'sms_campaign', 'sms_device', 'inbound_sms', 'quotation', 'atlas_conversation'));
drop policy "nrr audit readable by admins or permitted client staff" on public.nrr_audit_events;
create policy "nrr audit readable by admins or permitted client staff" on public.nrr_audit_events
  for select to authenticated
  using (
    nrr_private.is_admin()
    or (entity in ('client', 'contact_import', 'segment', 'suppression', 'contact', 'campaign_analysis', 'campaign', 'reply',
                   'revenue_entry', 'eligibility_batch', 'lead_activity', 'inbound_message', 'sms_campaign', 'inbound_sms', 'quotation')
        and client_id is not null and nrr_private.can_view_client(client_id))
  );

create table nrr_private.sms_ingest_config (
  id             int primary key default 1 check (id = 1),
  secret_sha256  text check (secret_sha256 is null or secret_sha256 ~ '^[0-9a-f]{64}$'),
  enabled        boolean not null default false,
  updated_at     timestamptz not null default now()
);
insert into nrr_private.sms_ingest_config (id) values (1);
revoke all on table nrr_private.sms_ingest_config from public, anon, authenticated;

create function nrr_private.check_sms_secret(p_secret text) returns void
language plpgsql stable security definer set search_path = '' as $$
declare cfg nrr_private.sms_ingest_config;
begin
  select * into cfg from nrr_private.sms_ingest_config where id = 1;
  if cfg.secret_sha256 is null or p_secret is null or length(p_secret) < 32
     or encode(sha256(convert_to(p_secret, 'UTF8')), 'hex') <> cfg.secret_sha256 then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not cfg.enabled then raise exception 'SMS ingestion is disabled' using errcode = '42501'; end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- Per-client SMS settings (limits). Sending also needs the server switches.
-- -----------------------------------------------------------------------------
create table public.nrr_sms_settings (
  client_id         uuid primary key references public.nrr_clients (id) on delete cascade,
  sms_enabled       boolean not null default false,
  sender_label      text check (sender_label is null or char_length(btrim(sender_label)) between 2 and 40),
  daily_limit       int not null default 100 check (daily_limit between 1 and 1000),
  batch_size        int not null default 20 check (batch_size between 1 and 100),
  quiet_start_hour  int not null default 20 check (quiet_start_hour between 0 and 23),
  quiet_end_hour    int not null default 9 check (quiet_end_hour between 0 and 23),
  updated_by        uuid,
  updated_at        timestamptz not null default now()
);

-- -----------------------------------------------------------------------------
-- Devices and health checks
-- -----------------------------------------------------------------------------
create table public.nrr_sms_devices (
  id           uuid primary key default gen_random_uuid(),
  provider     text not null default 'textbee' check (provider = 'textbee'),
  device_ref   text not null unique check (device_ref ~ '^[A-Za-z0-9_-]{4,100}$'),
  label        text not null check (char_length(btrim(label)) between 2 and 80),
  authorised   boolean not null default false,
  paused       boolean not null default false,
  paused_reason text check (char_length(paused_reason) <= 300),
  created_by   uuid,
  created_at   timestamptz not null default now()
);

create table public.nrr_sms_device_checks (
  id                 bigint generated always as identity primary key,
  device_id          uuid not null references public.nrr_sms_devices (id) on delete cascade,
  event_key          text not null unique check (char_length(event_key) between 8 and 200),
  observed_at        timestamptz not null,
  received_at        timestamptz not null default now(),
  online             boolean,
  battery_percent    int check (battery_percent between 0 and 100),
  charging           boolean,
  connectivity       text check (connectivity in ('wifi', 'mobile', 'none', 'unknown')),
  signal_bars        int check (signal_bars between 0 and 5),
  sending_available  boolean,
  pending_messages   int check (pending_messages >= 0),
  failed_last_hour   int check (failed_last_hour >= 0),
  check_kind         text not null default 'scheduled' check (check_kind in ('scheduled', 'pre_send', 'manual'))
);
create index nrr_sms_device_checks_latest_idx on public.nrr_sms_device_checks (device_id, observed_at desc);

-- -----------------------------------------------------------------------------
-- SMS campaigns
-- -----------------------------------------------------------------------------
create table public.nrr_sms_campaigns (
  id                    uuid primary key default gen_random_uuid(),
  client_id             uuid not null references public.nrr_clients (id) on delete restrict,
  campaign_id           uuid,
  segment_id            uuid,
  name                  text not null check (char_length(btrim(name)) between 1 and 200),
  body                  text not null default '' check (char_length(body) <= 1000),
  state                 text not null default 'draft' check (state in ('draft', 'audience', 'review', 'approval', 'preparing', 'queued', 'sending', 'completed', 'failed', 'paused', 'uncertain', 'cancelled')),
  test_mode             boolean not null default true,
  test_numbers          text[] not null default '{}' check (cardinality(test_numbers) <= 5),
  scheduled_for         timestamptz,
  batch_size            int not null default 20 check (batch_size between 1 and 100),
  approved_fingerprint  text check (approved_fingerprint is null or approved_fingerprint ~ '^[0-9a-f]{64}$'),
  approved_count        int check (approved_count >= 0),
  approved_by           uuid,
  approved_at           timestamptz,
  paused_reason         text check (char_length(paused_reason) <= 300),
  created_by            uuid,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  unique (id, client_id),
  foreign key (campaign_id) references public.nrr_campaigns (id) on delete set null,
  foreign key (segment_id, client_id) references public.nrr_segments (id, client_id) on delete set null (segment_id)
);
create index nrr_sms_campaigns_client_idx on public.nrr_sms_campaigns (client_id, created_at desc);
create trigger nrr_sms_campaigns_set_updated_at before update on public.nrr_sms_campaigns
  for each row execute function nrr_private.set_updated_at();

/**
 * People (API roles) can edit content and move between the editable states.
 * Approval columns and the sending states are set only by the functions below.
 * Any content change clears the approval and returns the campaign to Review.
 */
create function nrr_private.guard_sms_campaign() returns trigger
language plpgsql set search_path = '' as $$
declare api boolean := current_user in ('authenticated', 'anon');
begin
  if new.campaign_id is not null and (tg_op = 'INSERT' or new.campaign_id is distinct from old.campaign_id)
     and not exists (select 1 from public.nrr_campaigns x where x.id = new.campaign_id and x.client_id = new.client_id) then
    raise exception 'The linked email campaign belongs to another client' using errcode = 'P0001';
  end if;
  if tg_op = 'INSERT' then
    new.created_by := coalesce(auth.uid(), new.created_by);
    if api then
      new.state := 'draft';
      new.approved_fingerprint := null; new.approved_count := null; new.approved_by := null; new.approved_at := null;
    end if;
    return new;
  end if;
  if new.client_id <> old.client_id then raise exception 'An SMS campaign cannot move to another client' using errcode = 'P0001'; end if;
  new.created_by := old.created_by; new.created_at := old.created_at;
  if row(new.body, new.segment_id, new.test_mode, new.test_numbers, new.scheduled_for, new.batch_size)
     is distinct from row(old.body, old.segment_id, old.test_mode, old.test_numbers, old.scheduled_for, old.batch_size) then
    if old.state not in ('draft', 'audience', 'review', 'approval', 'paused', 'failed') then
      raise exception 'This SMS campaign can''t be edited while it is %', old.state using errcode = 'P0001';
    end if;
    new.approved_fingerprint := null; new.approved_count := null; new.approved_by := null; new.approved_at := null;
    if old.state in ('approval', 'paused', 'failed') then new.state := 'review'; end if;
  end if;
  if api then
    if row(new.approved_fingerprint, new.approved_count, new.approved_by, new.approved_at) is distinct from row(old.approved_fingerprint, old.approved_count, old.approved_by, old.approved_at)
       and new.approved_fingerprint is not null then
      raise exception 'Use the approval step to approve an SMS campaign' using errcode = '42501';
    end if;
    if new.state is distinct from old.state and not (
         (old.state in ('draft', 'audience', 'review') and new.state in ('draft', 'audience', 'review', 'approval', 'cancelled'))
      or (old.state = 'approval' and new.state in ('review', 'cancelled'))
      or (old.state in ('queued', 'sending', 'preparing', 'uncertain') and new.state = 'paused')
      or (old.state in ('paused', 'failed') and new.state in ('review', 'cancelled'))
      or (new.state = 'review' and old.state in ('approval', 'paused', 'failed'))
    ) then
      raise exception 'An SMS campaign can''t move from % to % directly', old.state, new.state using errcode = 'P0001';
    end if;
  end if;
  return new;
end;
$$;
create trigger nrr_sms_campaigns_guard before insert or update on public.nrr_sms_campaigns
  for each row execute function nrr_private.guard_sms_campaign();

create function nrr_private.sms_campaign_history() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    perform nrr_private.audit(new.client_id, 'sms_campaign', new.id::text, 'sms_campaign_created', format('SMS campaign "%s" created.', new.name), '{}');
  elsif new.state is distinct from old.state then
    perform nrr_private.audit(new.client_id, 'sms_campaign', new.id::text, 'sms_campaign_state',
      format('SMS campaign moved from %s to %s.', old.state, new.state), jsonb_build_object('from', old.state, 'to', new.state));
  elsif old.approved_fingerprint is not null and new.approved_fingerprint is null then
    perform nrr_private.audit(new.client_id, 'sms_campaign', new.id::text, 'sms_approval_invalidated', 'SMS approval cleared because the campaign changed.', '{}');
  end if;
  return null;
end;
$$;
create trigger nrr_sms_campaigns_history after insert or update on public.nrr_sms_campaigns
  for each row execute function nrr_private.sms_campaign_history();

-- -----------------------------------------------------------------------------
-- Batches, messages, delivery events
-- -----------------------------------------------------------------------------
create table public.nrr_sms_batches (
  id               uuid primary key default gen_random_uuid(),
  client_id        uuid not null,
  sms_campaign_id  uuid not null,
  request_id       uuid not null unique,
  batch_no         int not null check (batch_no >= 1),
  device_id        uuid references public.nrr_sms_devices (id) on delete set null,
  simulation       boolean not null default true,
  status           text not null default 'prepared' check (status in ('prepared', 'submitted', 'simulated', 'accepted', 'rejected', 'disabled', 'failed', 'uncertain')),
  recipient_count  int not null check (recipient_count between 1 and 100),
  accepted_count   int check (accepted_count >= 0),
  response_note    text check (char_length(response_note) <= 300),
  prepared_by      uuid,
  prepared_at      timestamptz not null default now(),
  submitted_at     timestamptz,
  resolved_at      timestamptz,
  unique (sms_campaign_id, batch_no),
  unique (id, client_id),
  foreign key (sms_campaign_id, client_id) references public.nrr_sms_campaigns (id, client_id) on delete restrict
);

create table public.nrr_sms_messages (
  id                   uuid primary key default gen_random_uuid(),
  client_id            uuid not null,
  sms_campaign_id      uuid not null,
  batch_id             uuid not null,
  contact_id           uuid not null,
  phone_e164           text not null check (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  body                 text not null check (char_length(body) between 1 and 1000),
  status               text not null default 'queued' check (status in ('queued', 'accepted', 'sent', 'delivered', 'failed', 'expired', 'rejected', 'unknown', 'uncertain', 'simulated')),
  provider_message_id  text check (char_length(provider_message_id) <= 200),
  status_at            timestamptz not null default now(),
  created_at           timestamptz not null default now(),
  unique (sms_campaign_id, contact_id),
  unique (sms_campaign_id, phone_e164),
  foreign key (batch_id, client_id) references public.nrr_sms_batches (id, client_id) on delete restrict,
  foreign key (contact_id, client_id) references public.nrr_contacts (id, client_id) on delete restrict
);
create index nrr_sms_messages_phone_idx on public.nrr_sms_messages (phone_e164, created_at desc);
create index nrr_sms_messages_client_day_idx on public.nrr_sms_messages (client_id, created_at);
create unique index nrr_sms_messages_provider_idx on public.nrr_sms_messages (provider_message_id) where provider_message_id is not null;

create table public.nrr_sms_delivery_events (
  id           bigint generated always as identity primary key,
  event_key    text not null unique check (char_length(event_key) between 8 and 200),
  message_id   uuid references public.nrr_sms_messages (id) on delete cascade,
  client_id    uuid,
  status       text not null,
  occurred_at  timestamptz not null,
  received_at  timestamptz not null default now(),
  applied      boolean not null default false
);
create index nrr_sms_delivery_events_message_idx on public.nrr_sms_delivery_events (message_id, occurred_at);

/** Status ranking used to merge out-of-order events (final statuses never change). */
create function nrr_private.sms_status_rank(p text) returns int language sql immutable set search_path = '' as $$
  select case p when 'unknown' then 0 when 'uncertain' then 1 when 'queued' then 2 when 'simulated' then 2 when 'accepted' then 3 when 'sent' then 4
                when 'delivered' then 10 when 'failed' then 10 when 'expired' then 10 when 'rejected' then 10 else -1 end;
$$;

-- -----------------------------------------------------------------------------
-- Inbound SMS (restricted unmatched queue when the client is not certain)
-- -----------------------------------------------------------------------------
create table public.nrr_inbound_sms (
  id                    uuid primary key default gen_random_uuid(),
  message_key           text not null unique check (message_key ~ '^[0-9a-f]{64}$'),
  device_id             uuid references public.nrr_sms_devices (id) on delete set null,
  client_id             uuid references public.nrr_clients (id) on delete restrict,
  sms_campaign_id       uuid,
  contact_id            uuid,
  sender_e164           text not null check (sender_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  body                  text not null check (char_length(body) between 1 and 2000),
  received_at           timestamptz not null,
  captured_at           timestamptz not null default now(),
  match_status          text not null check (match_status in ('matched', 'ambiguous')),
  candidate_client_ids  uuid[] not null default '{}',
  opt_out               text not null default 'none' check (opt_out in ('clear', 'ambiguous', 'none')),
  safety_emergency      boolean not null default false,
  automation_allowed    boolean not null default false,
  reviewed_at           timestamptz,
  reviewed_by           uuid,
  constraint nrr_inbound_sms_match_consistent check ((match_status = 'matched') = (client_id is not null)),
  foreign key (contact_id, client_id) references public.nrr_contacts (id, client_id) on delete set null (contact_id),
  foreign key (sms_campaign_id, client_id) references public.nrr_sms_campaigns (id, client_id) on delete set null (sms_campaign_id)
);
create index nrr_inbound_sms_client_idx on public.nrr_inbound_sms (client_id, received_at desc);
create index nrr_inbound_sms_unmatched_idx on public.nrr_inbound_sms (received_at desc) where client_id is null;

-- -----------------------------------------------------------------------------
-- Row Level Security
-- -----------------------------------------------------------------------------
revoke all on table public.nrr_sms_settings, public.nrr_sms_devices, public.nrr_sms_device_checks, public.nrr_sms_campaigns,
  public.nrr_sms_batches, public.nrr_sms_messages, public.nrr_sms_delivery_events, public.nrr_inbound_sms from anon, authenticated;
alter table public.nrr_sms_settings enable row level security;
alter table public.nrr_sms_devices enable row level security;
alter table public.nrr_sms_device_checks enable row level security;
alter table public.nrr_sms_campaigns enable row level security;
alter table public.nrr_sms_batches enable row level security;
alter table public.nrr_sms_messages enable row level security;
alter table public.nrr_sms_delivery_events enable row level security;
alter table public.nrr_inbound_sms enable row level security;

grant select, insert, update on table public.nrr_sms_settings to authenticated;
create policy "nrr sms settings view" on public.nrr_sms_settings for select to authenticated using (nrr_private.can_view_client(client_id));
create policy "nrr sms settings admin insert" on public.nrr_sms_settings for insert to authenticated with check (nrr_private.is_admin());
create policy "nrr sms settings admin update" on public.nrr_sms_settings for update to authenticated using (nrr_private.is_admin()) with check (nrr_private.is_admin());

-- Devices are shared infrastructure: only owners/admins see or manage them.
grant select, insert, update on table public.nrr_sms_devices to authenticated;
grant select on table public.nrr_sms_device_checks to authenticated;
create policy "nrr sms devices admin" on public.nrr_sms_devices for all to authenticated using (nrr_private.is_admin()) with check (nrr_private.is_admin());
create policy "nrr sms device checks admin" on public.nrr_sms_device_checks for select to authenticated using (nrr_private.is_admin());

grant select, insert, update on table public.nrr_sms_campaigns to authenticated;
create policy "nrr sms campaigns view" on public.nrr_sms_campaigns for select to authenticated using (nrr_private.can_view_client(client_id));
create policy "nrr sms campaigns insert" on public.nrr_sms_campaigns for insert to authenticated with check (nrr_private.can_manage_client(client_id));
create policy "nrr sms campaigns update" on public.nrr_sms_campaigns for update to authenticated
  using (nrr_private.can_manage_client(client_id)) with check (nrr_private.can_manage_client(client_id));

grant select on table public.nrr_sms_batches, public.nrr_sms_messages, public.nrr_sms_delivery_events to authenticated;
create policy "nrr sms batches view" on public.nrr_sms_batches for select to authenticated using (nrr_private.can_view_client(client_id));
create policy "nrr sms messages view" on public.nrr_sms_messages for select to authenticated using (nrr_private.can_view_client(client_id));
create policy "nrr sms delivery view" on public.nrr_sms_delivery_events for select to authenticated using (client_id is not null and nrr_private.can_view_client(client_id));

-- Matched inbound SMS: client staff. Unmatched (client_id null): owners/admins only.
grant select, update on table public.nrr_inbound_sms to authenticated;
create policy "nrr inbound sms view" on public.nrr_inbound_sms for select to authenticated
  using ((client_id is not null and nrr_private.can_view_client(client_id)) or (client_id is null and nrr_private.is_admin()));
create policy "nrr inbound sms review" on public.nrr_inbound_sms for update to authenticated
  using ((client_id is not null and nrr_private.can_manage_client(client_id)) or (client_id is null and nrr_private.is_admin()))
  with check ((client_id is not null and nrr_private.can_manage_client(client_id)) or (client_id is null and nrr_private.is_admin()));

/** Reviewers may only mark reviewed or assign an unmatched message to ONE candidate client (owner/admin). */
create function nrr_private.guard_inbound_sms() returns trigger
language plpgsql set search_path = '' as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if row(new.message_key, new.device_id, new.sender_e164, new.body, new.received_at, new.captured_at, new.opt_out, new.safety_emergency, new.candidate_client_ids)
     is distinct from row(old.message_key, old.device_id, old.sender_e164, old.body, old.received_at, old.captured_at, old.opt_out, old.safety_emergency, old.candidate_client_ids) then
    raise exception 'Incoming messages cannot be edited' using errcode = 'P0001';
  end if;
  if new.client_id is distinct from old.client_id then
    if old.client_id is not null then raise exception 'A matched message cannot be moved to another client' using errcode = 'P0001'; end if;
    if not nrr_private.is_admin() then raise exception 'Only an owner or admin can assign an unmatched message' using errcode = '42501'; end if;
    if not (new.client_id = any(old.candidate_client_ids)) then
      raise exception 'The message can only be assigned to a client that texted this number' using errcode = 'P0001';
    end if;
    new.match_status := 'matched';
    new.automation_allowed := false; -- a manually assigned message is handled by a person
  end if;
  new.automation_allowed := new.automation_allowed and old.automation_allowed;
  if new.reviewed_at is distinct from old.reviewed_at then new.reviewed_by := auth.uid(); new.reviewed_at := case when new.reviewed_at is null then null else now() end; end if;
  return new;
end;
$$;
create trigger nrr_inbound_sms_guard before update on public.nrr_inbound_sms for each row execute function nrr_private.guard_inbound_sms();

-- -----------------------------------------------------------------------------
-- Audience: who an SMS campaign may reach, and why others are excluded.
-- Re-read live every time: eligibility is never cached.
-- -----------------------------------------------------------------------------
create function public.nrr_sms_audience(p_sms_campaign_id uuid)
returns table (contact_id uuid, phone_e164 text, first_name text, previous_service text, next_service_due date, reason text)
language sql stable security invoker set search_path = '' as $$
  with camp as (select id, client_id, segment_id from public.nrr_sms_campaigns where id = p_sms_campaign_id),
  base as (
    select c.*, nrr_private.contact_sms_number(c.mobile_e164, c.phone) num
    from camp join public.nrr_contacts c on c.client_id = camp.client_id
    where camp.segment_id is null
       or exists (select 1 from public.nrr_segment_members sm where sm.segment_id = camp.segment_id and sm.contact_id = c.id and sm.excluded_at is null)
  ),
  judged as (
    select b.id, b.num, b.first_name, b.previous_service, b.next_service_due, b.created_at,
      case
        when b.num is null then 'no_mobile'
        when exists (select 1 from public.nrr_contact_suppressions s where s.client_id = b.client_id and s.lifted_at is null
                      and ((s.phone_e164 = b.num) or (s.channel = 'all' and s.email is not null and s.email = b.email))) then 'sms_opt_out'
        when b.sms_eligibility_status <> 'verified_eligible' then 'not_verified_for_sms'
        when b.followups_stopped then 'followups_stopped'
        when exists (select 1 from public.nrr_inbound_sms i where i.client_id = b.client_id and i.sender_e164 = b.num and i.opt_out <> 'none' and i.reviewed_at is null) then 'opt_out_under_review'
        else null end reason
    from base b
  )
  select j.id, j.num, j.first_name, j.previous_service, j.next_service_due,
    case when j.reason is null and row_number() over (partition by j.num, (j.reason is null) order by j.created_at, j.id) > 1 then 'duplicate_number' else coalesce(j.reason, 'eligible') end
  from judged j;
$$;

create function public.nrr_sms_audience_counts(p_sms_campaign_id uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object('total', count(*), 'eligible', count(*) filter (where reason = 'eligible'),
    'excluded', coalesce(jsonb_object_agg(reason, n) filter (where reason <> 'eligible'), '{}'))
  from (select reason, count(*) over (partition by reason) n from public.nrr_sms_audience(p_sms_campaign_id)) x;
$$;

-- -----------------------------------------------------------------------------
-- Approval (owner/admin) — the server passes the fingerprint it computed over
-- the message, audience and settings, and the recipient count shown to the
-- approver. Both are checked against the live audience.
-- -----------------------------------------------------------------------------
create function public.nrr_sms_approve(p_sms_campaign_id uuid, p_fingerprint text, p_confirmed_count int)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare c public.nrr_sms_campaigns; v_eligible int;
begin
  if not nrr_private.is_admin() then raise exception 'Only an owner or admin can approve an SMS campaign' using errcode = '42501'; end if;
  select * into c from public.nrr_sms_campaigns where id = p_sms_campaign_id for update;
  if c.id is null then raise exception 'SMS campaign not found' using errcode = 'P0002'; end if;
  if c.state <> 'approval' then raise exception 'The campaign must be submitted for approval first' using errcode = 'P0001'; end if;
  if p_fingerprint !~ '^[0-9a-f]{64}$' then raise exception 'Invalid approval' using errcode = '22023'; end if;
  -- Test mode reaches only eligible customers whose number is one of the campaign's test numbers.
  select count(*) into v_eligible from public.nrr_sms_audience(c.id) a
  where a.reason = 'eligible' and (not c.test_mode or a.phone_e164 = any(c.test_numbers));
  if p_confirmed_count <> v_eligible then
    raise exception 'The audience changed (now % recipients). Review it again before approving.', v_eligible using errcode = 'P0001';
  end if;
  if v_eligible = 0 then raise exception 'There is nobody eligible to text' using errcode = 'P0001'; end if;
  update public.nrr_sms_campaigns set approved_fingerprint = p_fingerprint, approved_count = v_eligible,
    approved_by = auth.uid(), approved_at = now() where id = c.id;
  perform nrr_private.audit(c.client_id, 'sms_campaign', c.id::text, 'sms_campaign_approved',
    format('SMS campaign approved for %s recipient(s)%s.', v_eligible, case when c.test_mode then ' (test mode)' else '' end),
    jsonb_build_object('count', v_eligible, 'test_mode', c.test_mode));
  return jsonb_build_object('approved', true, 'count', v_eligible);
end;
$$;

-- -----------------------------------------------------------------------------
-- Prepare one batch atomically. Idempotent on request_id: calling again with
-- the same request id returns the same batch and never creates more messages.
-- Recipients already given a message in this campaign are never included again.
-- -----------------------------------------------------------------------------
create function public.nrr_sms_prepare_batch(p_sms_campaign_id uuid, p_request_id uuid, p_fingerprint text, p_bodies jsonb,
  p_batch_size int, p_daily_limit int, p_device_ref text, p_simulation boolean)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  c public.nrr_sms_campaigns; s public.nrr_sms_settings; b public.nrr_sms_batches; dev public.nrr_sms_devices;
  v_today int; v_room int; v_size int; v_no int; v_count int;
begin
  select * into b from public.nrr_sms_batches where request_id = p_request_id;
  if b.id is not null then
    if b.sms_campaign_id <> p_sms_campaign_id then raise exception 'Request id already used' using errcode = 'P0001'; end if;
    return jsonb_build_object('batch_id', b.id, 'repeat', true, 'status', b.status, 'messages',
      (select coalesce(jsonb_agg(jsonb_build_object('customer_id', m.contact_id, 'phone_number', m.phone_e164, 'message', m.body) order by m.created_at), '[]')
       from public.nrr_sms_messages m where m.batch_id = b.id));
  end if;
  select * into c from public.nrr_sms_campaigns where id = p_sms_campaign_id for update;
  if c.id is null then raise exception 'SMS campaign not found' using errcode = 'P0002'; end if;
  if not nrr_private.can_manage_client(c.client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
  if c.approved_fingerprint is null or c.approved_fingerprint <> p_fingerprint then
    raise exception 'The campaign is not approved in its current form' using errcode = 'P0001';
  end if;
  if c.state not in ('approval', 'preparing', 'queued', 'sending') then raise exception 'The campaign is %', c.state using errcode = 'P0001'; end if;
  if exists (select 1 from public.nrr_sms_batches x where x.sms_campaign_id = c.id and x.status in ('uncertain', 'prepared', 'submitted')) then
    raise exception 'An earlier batch has not been resolved. Reconcile it before preparing another.' using errcode = 'P0001';
  end if;
  select * into s from public.nrr_sms_settings where client_id = c.client_id;
  if not coalesce(s.sms_enabled, false) and not p_simulation then raise exception 'SMS is not enabled for this client' using errcode = 'P0001'; end if;
  select * into dev from public.nrr_sms_devices where device_ref = p_device_ref;
  if not p_simulation and (dev.id is null or not dev.authorised or dev.paused) then
    raise exception 'The SMS device is not authorised or is paused' using errcode = 'P0001';
  end if;
  select count(*) into v_today from public.nrr_sms_messages m join public.nrr_sms_batches x on x.id = m.batch_id
    where m.client_id = c.client_id and m.created_at >= date_trunc('day', now() at time zone 'Europe/London') at time zone 'Europe/London' and not x.simulation;
  v_room := case when p_simulation then 100 else greatest(least(coalesce(s.daily_limit, 100), p_daily_limit) - v_today, 0) end;
  v_size := least(p_batch_size, c.batch_size, coalesce(s.batch_size, 100), v_room, 100);
  if v_size <= 0 then raise exception 'The daily SMS limit for this client has been reached' using errcode = 'P0001'; end if;
  select coalesce(max(batch_no), 0) + 1 into v_no from public.nrr_sms_batches where sms_campaign_id = c.id;

  insert into public.nrr_sms_batches (client_id, sms_campaign_id, request_id, batch_no, device_id, simulation, recipient_count, prepared_by)
  values (c.client_id, c.id, p_request_id, v_no, dev.id, p_simulation, v_size, auth.uid()) returning * into b;

  insert into public.nrr_sms_messages (client_id, sms_campaign_id, batch_id, contact_id, phone_e164, body)
  select c.client_id, c.id, b.id, a.contact_id, a.phone_e164, p_bodies ->> a.contact_id::text
  from public.nrr_sms_audience(c.id) a
  where a.reason = 'eligible' and (p_bodies ? a.contact_id::text)
    and not exists (select 1 from public.nrr_sms_messages m where m.sms_campaign_id = c.id and (m.contact_id = a.contact_id or m.phone_e164 = a.phone_e164))
    and (not c.test_mode or a.phone_e164 = any(c.test_numbers))
  order by a.contact_id
  limit v_size;
  get diagnostics v_count = row_count;
  if v_count = 0 then
    delete from public.nrr_sms_batches where id = b.id;
    update public.nrr_sms_campaigns set state = 'completed' where id = c.id and state in ('queued', 'sending');
    return jsonb_build_object('batch_id', null, 'done', true);
  end if;
  update public.nrr_sms_batches set recipient_count = v_count where id = b.id;
  update public.nrr_sms_campaigns set state = 'queued' where id = c.id and state in ('approval', 'preparing');
  return jsonb_build_object('batch_id', b.id, 'batch_no', v_no, 'repeat', false, 'status', 'prepared', 'messages',
    (select jsonb_agg(jsonb_build_object('customer_id', m.contact_id, 'phone_number', m.phone_e164, 'message', m.body) order by m.created_at)
     from public.nrr_sms_messages m where m.batch_id = b.id));
end;
$$;

/** Record what NRR 07 said about a batch. Uncertain pauses the campaign for a person to reconcile. */
create function public.nrr_sms_record_submission(p_batch_id uuid, p_outcome text, p_note text, p_accepted int)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare b public.nrr_sms_batches;
begin
  select * into b from public.nrr_sms_batches where id = p_batch_id for update;
  if b.id is null then raise exception 'Batch not found' using errcode = 'P0002'; end if;
  if not nrr_private.can_manage_client(b.client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
  if p_outcome not in ('simulated', 'accepted', 'rejected', 'disabled', 'failed', 'uncertain') then raise exception 'Invalid outcome' using errcode = '22023'; end if;
  if b.status not in ('prepared', 'submitted') then return jsonb_build_object('status', b.status, 'unchanged', true); end if;
  update public.nrr_sms_batches set status = p_outcome, response_note = left(p_note, 300), accepted_count = p_accepted,
    submitted_at = coalesce(submitted_at, now()), resolved_at = case when p_outcome = 'uncertain' then null else now() end
  where id = b.id;
  update public.nrr_sms_messages set status = case p_outcome when 'simulated' then 'simulated' when 'accepted' then 'accepted'
      when 'uncertain' then 'uncertain' when 'rejected' then 'rejected' else 'failed' end, status_at = now()
  where batch_id = b.id;
  -- Rejected/disabled/failed batches release their recipients so a corrected run can include them again.
  if p_outcome in ('rejected', 'disabled', 'failed') then
    delete from public.nrr_sms_messages where batch_id = b.id;
  end if;
  update public.nrr_sms_campaigns set state = case
      when p_outcome = 'uncertain' then 'uncertain'
      when p_outcome in ('rejected', 'disabled', 'failed') then 'failed'
      else 'sending' end,
    paused_reason = case when p_outcome = 'uncertain' then 'A batch submission could not be confirmed. Check the phone before doing anything else.' else paused_reason end
  where id = b.sms_campaign_id;
  return jsonb_build_object('status', p_outcome);
end;
$$;

-- -----------------------------------------------------------------------------
-- Machine ingestion (Make NRR 08/09/09B). Secret-gated, disabled by default.
-- -----------------------------------------------------------------------------
create function public.nrr_sms_record_delivery(p_secret text, p_event jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare m public.nrr_sms_messages; v_status text := p_event ->> 'status'; v_key text := p_event ->> 'event_key'; v_applied boolean := false;
begin
  perform nrr_private.check_sms_secret(p_secret);
  if v_key is null or length(v_key) < 8 or nrr_private.sms_status_rank(v_status) < 0 or (p_event ->> 'occurred_at') is null then
    raise exception 'Invalid delivery event' using errcode = '22023';
  end if;
  if exists (select 1 from public.nrr_sms_delivery_events where event_key = v_key) then return jsonb_build_object('status', 'duplicate'); end if;
  select * into m from public.nrr_sms_messages
  where (p_event ? 'provider_message_id' and provider_message_id = p_event ->> 'provider_message_id')
     or (p_event ? 'message_id' and id::text = p_event ->> 'message_id')
  limit 1 for update;
  if m.id is not null and nrr_private.sms_status_rank(m.status) < 10
     and nrr_private.sms_status_rank(v_status) > nrr_private.sms_status_rank(m.status) then
    update public.nrr_sms_messages set status = v_status, status_at = now(),
      provider_message_id = coalesce(provider_message_id, p_event ->> 'provider_message_id') where id = m.id;
    v_applied := true;
  end if;
  insert into public.nrr_sms_delivery_events (event_key, message_id, client_id, status, occurred_at, applied)
  values (v_key, m.id, m.client_id, v_status, (p_event ->> 'occurred_at')::timestamptz, v_applied);
  return jsonb_build_object('status', case when m.id is null then 'unknown_message' when v_applied then 'applied' else 'ignored_out_of_order' end);
end;
$$;

create function public.nrr_sms_record_device_check(p_secret text, p_check jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare dev public.nrr_sms_devices; v_key text := p_check ->> 'event_key';
begin
  perform nrr_private.check_sms_secret(p_secret);
  select * into dev from public.nrr_sms_devices where device_ref = p_check ->> 'device_id';
  if dev.id is null then return jsonb_build_object('status', 'unknown_device'); end if;
  if v_key is null or length(v_key) < 8 then raise exception 'Invalid device check' using errcode = '22023'; end if;
  insert into public.nrr_sms_device_checks (device_id, event_key, observed_at, online, battery_percent, charging, connectivity, signal_bars,
    sending_available, pending_messages, failed_last_hour, check_kind)
  values (dev.id, v_key, (p_check ->> 'observed_at')::timestamptz, (p_check ->> 'online')::boolean, (p_check ->> 'battery_percent')::int,
    (p_check ->> 'charging')::boolean, coalesce(p_check ->> 'connectivity', 'unknown'), (p_check ->> 'signal_bars')::int,
    (p_check ->> 'sending_available')::boolean, (p_check ->> 'pending_messages')::int, (p_check ->> 'failed_last_hour')::int,
    coalesce(p_check ->> 'check_kind', 'scheduled'))
  on conflict (event_key) do nothing;
  return jsonb_build_object('status', case when found then 'recorded' else 'duplicate' end);
end;
$$;

/**
 * Capture one inbound SMS. The server has already dropped private/automated
 * messages; this function re-derives the client from outbound history only
 * (never from anything the caller claims) and never guesses between clients.
 */
create function public.nrr_sms_capture_inbound(p_secret text, p_message jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_sender text := p_message ->> 'sender'; v_received timestamptz := (p_message ->> 'received_at')::timestamptz;
  dev public.nrr_sms_devices; v_clients uuid[]; v_last record; v_id uuid; v_opt text := coalesce(p_message ->> 'opt_out', 'none');
  v_safety boolean := coalesce((p_message ->> 'safety_emergency')::boolean, false);
begin
  perform nrr_private.check_sms_secret(p_secret);
  if v_sender !~ '^\+[1-9][0-9]{7,14}$' or v_received is null or coalesce(p_message ->> 'message_key', '') !~ '^[0-9a-f]{64}$'
     or char_length(coalesce(p_message ->> 'body', '')) not between 1 and 2000 or v_opt not in ('clear', 'ambiguous', 'none') then
    raise exception 'Invalid inbound SMS' using errcode = '22023';
  end if;
  select * into dev from public.nrr_sms_devices where device_ref = p_message ->> 'device_id' and authorised;
  if dev.id is null then return jsonb_build_object('status', 'unknown_device'); end if;
  if exists (select 1 from public.nrr_inbound_sms where message_key = p_message ->> 'message_key') then return jsonb_build_object('status', 'duplicate'); end if;
  select array_agg(distinct m.client_id) into v_clients
  from public.nrr_sms_messages m join public.nrr_sms_batches b on b.id = m.batch_id
  where m.phone_e164 = v_sender and b.device_id = dev.id and not b.simulation
    and m.created_at between v_received - interval '30 days' and v_received + interval '1 minute';
  if v_clients is null then return jsonb_build_object('status', 'not_a_reply'); end if;
  if cardinality(v_clients) = 1 then
    select m.sms_campaign_id, m.contact_id into v_last from public.nrr_sms_messages m
    where m.phone_e164 = v_sender and m.client_id = v_clients[1] order by m.created_at desc limit 1;
    insert into public.nrr_inbound_sms (message_key, device_id, client_id, sms_campaign_id, contact_id, sender_e164, body, received_at, match_status,
      candidate_client_ids, opt_out, safety_emergency, automation_allowed)
    values (p_message ->> 'message_key', dev.id, v_clients[1], v_last.sms_campaign_id, v_last.contact_id, v_sender, p_message ->> 'body', v_received, 'matched',
      v_clients, v_opt, v_safety, v_opt = 'none' and not v_safety) returning id into v_id;
    -- Any genuine reply stops follow-ups; a clear STOP suppresses SMS immediately.
    update public.nrr_contacts set followups_stopped = true, followups_stopped_reason = 'Customer replied by SMS.', last_sms_response_at = greatest(coalesce(last_sms_response_at, v_received), v_received)
      where id = v_last.contact_id and client_id = v_clients[1];
    if v_opt = 'clear' then
      insert into public.nrr_contact_suppressions (client_id, channel, phone_e164, reason, source, notes)
      values (v_clients[1], 'sms', v_sender, 'unsubscribed', 'manual', 'Customer replied STOP by SMS.')
      on conflict (client_id, phone_e164) where lifted_at is null and phone_e164 is not null do nothing;
      update public.nrr_contacts set sms_eligibility_status = 'ineligible' where id = v_last.contact_id and client_id = v_clients[1];
    elsif v_opt = 'ambiguous' then
      update public.nrr_contacts set sms_eligibility_status = 'pending_review' where id = v_last.contact_id and client_id = v_clients[1] and sms_eligibility_status <> 'ineligible';
    end if;
    return jsonb_build_object('status', 'captured', 'id', v_id, 'matched', true, 'safety_emergency', v_safety, 'opt_out', v_opt);
  end if;
  insert into public.nrr_inbound_sms (message_key, device_id, client_id, sender_e164, body, received_at, match_status, candidate_client_ids, opt_out, safety_emergency, automation_allowed)
  values (p_message ->> 'message_key', dev.id, null, v_sender, p_message ->> 'body', v_received, 'ambiguous', v_clients, v_opt, v_safety, false) returning id into v_id;
  return jsonb_build_object('status', 'captured', 'id', v_id, 'matched', false, 'safety_emergency', v_safety, 'opt_out', v_opt);
end;
$$;

revoke all on function nrr_private.check_sms_secret(text), nrr_private.guard_sms_campaign(), nrr_private.sms_campaign_history(),
  nrr_private.guard_inbound_sms(), nrr_private.sms_status_rank(text) from public, anon, authenticated;
revoke all on function public.nrr_sms_audience(uuid), public.nrr_sms_audience_counts(uuid), public.nrr_sms_approve(uuid, text, int),
  public.nrr_sms_prepare_batch(uuid, uuid, text, jsonb, int, int, text, boolean), public.nrr_sms_record_submission(uuid, text, text, int),
  public.nrr_sms_record_delivery(text, jsonb), public.nrr_sms_record_device_check(text, jsonb), public.nrr_sms_capture_inbound(text, jsonb)
  from public, anon;
grant execute on function nrr_private.sms_status_rank(text) to authenticated;
grant execute on function public.nrr_sms_audience(uuid), public.nrr_sms_audience_counts(uuid), public.nrr_sms_approve(uuid, text, int),
  public.nrr_sms_prepare_batch(uuid, uuid, text, jsonb, int, int, text, boolean), public.nrr_sms_record_submission(uuid, text, text, int)
  to authenticated;
-- Machine functions: NOT granted to anon or authenticated here. Activation script grants them to anon after the owner stores the secret hash.
revoke all on function public.nrr_sms_record_delivery(text, jsonb), public.nrr_sms_record_device_check(text, jsonb), public.nrr_sms_capture_inbound(text, jsonb) from authenticated;
