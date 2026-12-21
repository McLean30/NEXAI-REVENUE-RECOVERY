-- =============================================================================
-- NRR · Stage 4 Build 3 · Non-responder follow-up sequences, conversation
-- alerts (mock outbox) and "Needs attention" counts
--
-- STATUS: prepared and tested locally only. NOT applied to any shared database.
--
-- A follow-up sequence is a separate workflow: a person approves the exact
-- steps (content, channel, sender, timing, limits, version) and the audience.
-- Only recipients of a genuinely SENT original send are eligible (never a draft,
-- failed, simulated, merely accepted or uncertain send). Any genuine response on
-- either channel stops pending steps; uncertain replies hold them. Every step is
-- rechecked at evaluation, at claim and immediately before dispatch, and each
-- (enrolment, step) can be claimed once: no duplicates, no automatic retries.
--
-- Dispatch is SIMULATED: nrr_private.followup_config.dispatch_enabled and
-- auto_mode_enabled are false, and no scheduler exists. NRR owns eligibility;
-- Make NRR 11 is an advisory simulation reference only.
-- ROLLBACK: supabase/rollbacks/20261222160000_nrr_followups_alerts.rollback.sql
-- =============================================================================

create table nrr_private.followup_config (
  id                 int primary key default 1 check (id = 1),
  dispatch_enabled   boolean not null default false,
  auto_mode_enabled  boolean not null default false
);
insert into nrr_private.followup_config (id) values (1);

create table public.nrr_followup_sequences (
  id                      uuid primary key default gen_random_uuid(),
  client_id               uuid not null references public.nrr_clients (id) on delete cascade,
  name                    text not null check (char_length(btrim(name)) between 2 and 80),
  origin_kind             text not null check (origin_kind in ('email_campaign', 'sms_campaign')),
  origin_campaign_id      uuid references public.nrr_campaigns (id) on delete cascade,
  origin_sms_campaign_id  uuid references public.nrr_sms_campaigns (id) on delete cascade,
  version                 int not null default 1 check (version >= 1),
  status                  text not null default 'draft' check (status in ('draft', 'approved', 'active', 'paused', 'cancelled', 'completed')),
  mode                    text not null default 'manual' check (mode in ('manual', 'auto')),
  settings                jsonb not null default '{"expiry_days":30,"quiet_start_hour":20,"quiet_end_hour":9,"max_attempts":2,"min_gap_hours":48}'
                          check (jsonb_typeof(settings) = 'object'),
  approved_by             uuid,
  approved_at             timestamptz,
  approved_version        int,
  approval_fingerprint    text check (approval_fingerprint ~ '^[0-9a-f]{64}$'),
  approved_audience       int,
  cross_channel_ack       boolean not null default false,
  created_by              uuid,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  unique (id, client_id),
  constraint nrr_followup_origin check ((origin_kind = 'email_campaign') = (origin_campaign_id is not null) and (origin_kind = 'sms_campaign') = (origin_sms_campaign_id is not null))
);
-- Never two competing sequences for the same original send.
create unique index nrr_followup_sequences_origin_idx on public.nrr_followup_sequences (coalesce(origin_campaign_id, origin_sms_campaign_id)) where status in ('approved', 'active', 'paused');

create table public.nrr_followup_steps (
  sequence_id      uuid not null references public.nrr_followup_sequences (id) on delete cascade,
  step_no          int not null check (step_no between 1 and 5),
  channel          text not null check (channel in ('email', 'sms')),
  delay_days       int not null check (delay_days between 1 and 60),
  subject          text check (char_length(subject) <= 200),
  body             text not null check (char_length(btrim(body)) between 10 and 3000),
  sender_identity  text not null check (char_length(sender_identity) between 2 and 254),
  primary key (sequence_id, step_no),
  constraint nrr_followup_step_sms_length check (channel <> 'sms' or char_length(body) <= 918),
  constraint nrr_followup_step_email_subject check (channel <> 'email' or char_length(btrim(coalesce(subject, ''))) >= 2)
);

create table public.nrr_followup_enrolments (
  id            uuid primary key default gen_random_uuid(),
  sequence_id   uuid not null,
  client_id     uuid not null,
  contact_id    uuid not null,
  status        text not null default 'pending' check (status in ('pending', 'due', 'held', 'stopped', 'completed', 'expired')),
  next_step     int not null default 1,
  next_due_at   timestamptz,
  stop_reason   text check (char_length(stop_reason) <= 200),
  held_reason   text check (char_length(held_reason) <= 300),
  enrolled_at   timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (sequence_id, contact_id),
  foreign key (sequence_id, client_id) references public.nrr_followup_sequences (id, client_id) on delete cascade,
  foreign key (contact_id, client_id) references public.nrr_contacts (id, client_id) on delete cascade
);
create index nrr_followup_enrolments_due_idx on public.nrr_followup_enrolments (next_due_at) where status in ('pending', 'due');
create index nrr_followup_enrolments_contact_idx on public.nrr_followup_enrolments (client_id, contact_id) where status in ('pending', 'due', 'held');

create table public.nrr_followup_attempts (
  id             uuid primary key default gen_random_uuid(),
  enrolment_id   uuid not null references public.nrr_followup_enrolments (id) on delete cascade,
  sequence_id    uuid not null,
  client_id      uuid not null,
  contact_id     uuid not null,
  step_no        int not null,
  channel        text not null check (channel in ('email', 'sms')),
  claim_key      text not null unique check (char_length(claim_key) between 8 and 100),
  status         text not null check (status in ('claimed', 'simulated', 'accepted', 'sent', 'delivered', 'failed', 'uncertain', 'withdrawn')),
  checks         jsonb not null default '{}' check (jsonb_typeof(checks) = 'object'),
  claimed_by     uuid,
  claimed_at     timestamptz not null default now(),
  outcome_at     timestamptz,
  -- One attempt per step, ever: an uncertain submission is never retried automatically.
  unique (enrolment_id, step_no)
);
create index nrr_followup_attempts_seq_idx on public.nrr_followup_attempts (sequence_id, claimed_at desc);

-- -----------------------------------------------------------------------------
-- Origin and audience
-- -----------------------------------------------------------------------------
/** Only a genuinely sent original counts. */
create function nrr_private.followup_origin_state(s public.nrr_followup_sequences) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_at timestamptz; v_status text;
begin
  if s.origin_kind = 'email_campaign' then
    select send_status, sent_at into v_status, v_at from public.nrr_campaigns where id = s.origin_campaign_id and client_id = s.client_id;
    if v_status is distinct from 'sent' or v_at is null then
      return jsonb_build_object('ok', false, 'reason', format('The original email campaign is %s, not sent', coalesce(v_status, 'a draft')));
    end if;
  else
    select max(m.status_at) into v_at from public.nrr_sms_messages m join public.nrr_sms_batches b on b.id = m.batch_id
    where m.sms_campaign_id = s.origin_sms_campaign_id and m.client_id = s.client_id and not b.simulation and m.status in ('sent', 'delivered');
    if v_at is null then return jsonb_build_object('ok', false, 'reason', 'The original texts were not sent (simulated, accepted only, failed or uncertain)'); end if;
  end if;
  return jsonb_build_object('ok', true, 'sent_at', v_at);
end;
$$;

/** Who the sequence would reach and who is excluded, with reasons. */
create function nrr_private.followup_audience(p_sequence uuid) returns table (contact_id uuid, eligible boolean, reason text)
language plpgsql stable security definer set search_path = '' set jit = off as $$
declare s public.nrr_followup_sequences; v_origin jsonb; v_sent timestamptz; v_channels text[]; v_first text;
begin
  select * into s from public.nrr_followup_sequences where id = p_sequence;
  select channel into v_first from public.nrr_followup_steps where sequence_id = p_sequence and step_no = 1;
  v_origin := nrr_private.followup_origin_state(s);
  if not (v_origin ->> 'ok')::boolean then return; end if;
  v_sent := (v_origin ->> 'sent_at')::timestamptz;
  select array_agg(distinct channel) into v_channels from public.nrr_followup_steps where sequence_id = s.id;
  return query
  with recipients as (
    select t.contact_id from public.nrr_contact_touches t
    where s.origin_kind = 'email_campaign' and t.source_kind = 'email_campaign' and t.source_id = s.origin_campaign_id and t.status = 'sent'
    union
    select m.contact_id from public.nrr_sms_messages m join public.nrr_sms_batches b on b.id = m.batch_id
    where s.origin_kind = 'sms_campaign' and m.sms_campaign_id = s.origin_sms_campaign_id and not b.simulation and m.status in ('sent', 'delivered') and m.contact_id is not null
  ),
  prot as (select * from nrr_private.contact_protections(s.client_id, null, coalesce(s.origin_campaign_id, s.origin_sms_campaign_id)))
  select r.contact_id,
    reason_txt is null,
    reason_txt
  from recipients r
  join public.nrr_contacts k on k.id = r.contact_id and k.client_id = s.client_id
  left join prot p on p.contact_id = r.contact_id
  cross join lateral (select case
      when exists (select 1 from public.nrr_replies x where x.client_id = s.client_id and x.contact_id = r.contact_id and coalesce(x.received_at, x.created_at) >= v_sent)
        then 'Responded (email or SMS)'
      when k.followups_stopped then 'Follow-ups stopped for this customer'
      when nrr_private.phone_on_hold(k.mobile_e164) and 'sms' = any (v_channels) then 'Number on hold (shared number)'
      when p.blocked then 'Contact protection: ' || coalesce((select string_agg(x ->> 'code', ', ') from jsonb_array_elements(p.reasons) x where x ->> 'level' = 'block'), 'blocked')
      -- Each step is rechecked for its own channel when claimed; to be enrolled, the first step's channel must be allowed now.
      when v_first = 'email' and not coalesce(p.email_ok, false) then 'Not eligible for email (first step)'
      when v_first = 'sms' and not coalesce(p.sms_ok, false) then 'Not eligible for SMS (first step)'
    end as reason_txt) z;
end;
$$;

create function public.nrr_followup_audience(p_sequence_id uuid) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare s public.nrr_followup_sequences;
begin
  select * into s from public.nrr_followup_sequences where id = p_sequence_id;
  if s.id is null or not nrr_private.can_view_client(s.client_id) then raise exception 'Sequence not found' using errcode = 'P0002'; end if;
  return jsonb_build_object(
    'origin', nrr_private.followup_origin_state(s),
    'eligible', (select count(*) from nrr_private.followup_audience(s.id) a where a.eligible),
    'excluded', (select count(*) from nrr_private.followup_audience(s.id) a where not a.eligible),
    'reasons', coalesce((select jsonb_object_agg(reason, n) from (select reason, count(*) n from nrr_private.followup_audience(s.id) a where not a.eligible group by reason) x), '{}'),
    'rows', coalesce((select jsonb_agg(jsonb_build_object('contact_id', a.contact_id, 'eligible', a.eligible, 'reason', a.reason)) from (select * from nrr_private.followup_audience(s.id) limit 200) a), '[]'));
end;
$$;

create function nrr_private.followup_fingerprint(p_sequence uuid) returns text language sql stable security definer set search_path = '' as $$
  select encode(sha256(convert_to(concat_ws(E'\x1e', s.id::text, s.version::text, s.mode, s.settings::text,
    (select string_agg(concat_ws(E'\x1f', st.step_no, st.channel, st.delay_days, coalesce(st.subject, ''), st.body, st.sender_identity), E'\x1d' order by st.step_no)
       from public.nrr_followup_steps st where st.sequence_id = s.id),
    (select string_agg(a.contact_id::text, ',' order by a.contact_id) from nrr_private.followup_audience(s.id) a where a.eligible)), 'UTF8')), 'hex')
  from public.nrr_followup_sequences s where s.id = p_sequence;
$$;

-- -----------------------------------------------------------------------------
-- Editing and approval
-- -----------------------------------------------------------------------------
create function public.nrr_followup_sequence_save(p_id uuid, p_client_id uuid, p_name text, p_origin_kind text, p_origin_id uuid, p_settings jsonb, p_steps jsonb)
returns public.nrr_followup_sequences language plpgsql volatile security definer set search_path = '' as $$
declare s public.nrr_followup_sequences; st jsonb; v_settings jsonb;
begin
  if p_id is null then
    if not nrr_private.can_manage_client(p_client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
    if p_origin_kind = 'email_campaign' and not exists (select 1 from public.nrr_campaigns c where c.id = p_origin_id and c.client_id = p_client_id) then
      raise exception 'The original campaign belongs to another client' using errcode = '22023'; end if;
    if p_origin_kind = 'sms_campaign' and not exists (select 1 from public.nrr_sms_campaigns c where c.id = p_origin_id and c.client_id = p_client_id) then
      raise exception 'The original SMS campaign belongs to another client' using errcode = '22023'; end if;
    insert into public.nrr_followup_sequences (client_id, name, origin_kind, origin_campaign_id, origin_sms_campaign_id, created_by)
    values (p_client_id, btrim(p_name), p_origin_kind, case when p_origin_kind = 'email_campaign' then p_origin_id end,
            case when p_origin_kind = 'sms_campaign' then p_origin_id end, auth.uid()) returning * into s;
  else
    select * into s from public.nrr_followup_sequences where id = p_id for update;
    if s.id is null or not nrr_private.can_view_client(s.client_id) then raise exception 'Sequence not found' using errcode = 'P0002'; end if;
    if not nrr_private.can_manage_client(s.client_id) then raise exception 'Not permitted' using errcode = '42501'; end if;
    if s.status in ('active', 'cancelled', 'completed') then raise exception 'Pause the sequence before editing it (editing withdraws approval)' using errcode = 'P0001'; end if;
    if exists (select 1 from public.nrr_followup_enrolments e where e.sequence_id = s.id) and s.status = 'paused' then
      -- Editing a paused sequence: pending steps stay held until the new version is approved.
      update public.nrr_followup_enrolments set status = 'held', held_reason = 'Sequence edited: waiting for approval of the new version' where sequence_id = s.id and status in ('pending', 'due');
    end if;
    update public.nrr_followup_sequences set name = btrim(p_name), version = version + 1, status = 'draft', approved_by = null, approved_at = null, approved_version = null,
      approval_fingerprint = null, approved_audience = null, cross_channel_ack = false, updated_at = now() where id = s.id returning * into s;
  end if;
  v_settings := s.settings || coalesce(p_settings, '{}');
  if (v_settings ->> 'expiry_days')::int not between 1 and 120 or (v_settings ->> 'max_attempts')::int not between 1 and 5
     or (v_settings ->> 'quiet_start_hour')::int not between 0 and 23 or (v_settings ->> 'quiet_end_hour')::int not between 0 and 23
     or (v_settings ->> 'min_gap_hours')::int not between 24 and 720 then
    raise exception 'Check the settings: expiry 1–120 days, 1–5 attempts, quiet hours 0–23, at least 24 hours between messages' using errcode = '22023';
  end if;
  update public.nrr_followup_sequences set settings = v_settings where id = s.id returning * into s;
  if p_steps is not null then
    if jsonb_typeof(p_steps) <> 'array' or jsonb_array_length(p_steps) not between 1 and 5 then raise exception 'A sequence has 1 to 5 steps' using errcode = '22023'; end if;
    if jsonb_array_length(p_steps) > (v_settings ->> 'max_attempts')::int then raise exception 'More steps than the maximum attempts' using errcode = '22023'; end if;
    delete from public.nrr_followup_steps where sequence_id = s.id;
    for st in select * from jsonb_array_elements(p_steps) loop
      insert into public.nrr_followup_steps (sequence_id, step_no, channel, delay_days, subject, body, sender_identity)
      values (s.id, (st ->> 'step_no')::int, st ->> 'channel', (st ->> 'delay_days')::int, nullif(btrim(st ->> 'subject'), ''), st ->> 'body', btrim(st ->> 'sender_identity'));
    end loop;
  end if;
  return s;
end;
$$;

/** Human approval of the exact version, steps, audience and limits. Cross-channel needs a deliberate acknowledgement. */
create function public.nrr_followup_approve(p_sequence_id uuid, p_version int, p_fingerprint text, p_cross_channel_ack boolean default false)
returns public.nrr_followup_sequences language plpgsql volatile security definer set search_path = '' as $$
declare s public.nrr_followup_sequences; v_origin jsonb; v_cross boolean; v_n int;
begin
  select * into s from public.nrr_followup_sequences where id = p_sequence_id for update;
  if s.id is null or not nrr_private.can_view_client(s.client_id) then raise exception 'Sequence not found' using errcode = 'P0002'; end if;
  if not nrr_private.can_manage_client(s.client_id) then raise exception 'Not permitted' using errcode = '42501'; end if;
  if s.status <> 'draft' then raise exception 'Only a draft can be approved' using errcode = 'P0001'; end if;
  if s.version <> p_version then raise exception 'The sequence changed since you reviewed it' using errcode = 'P0001', detail = 'stale'; end if;
  if s.mode = 'auto' and not (select auto_mode_enabled from nrr_private.followup_config where id = 1) then
    raise exception 'Automatic mode is not enabled; use manual approval of each step' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.nrr_followup_steps where sequence_id = s.id) then raise exception 'Add at least one step' using errcode = '22023'; end if;
  v_origin := nrr_private.followup_origin_state(s);
  if not (v_origin ->> 'ok')::boolean then raise exception '%', v_origin ->> 'reason' using errcode = 'P0001'; end if;
  v_cross := exists (select 1 from public.nrr_followup_steps st where st.sequence_id = s.id
                     and st.channel <> case s.origin_kind when 'email_campaign' then 'email' else 'sms' end);
  if v_cross and not coalesce(p_cross_channel_ack, false) then
    raise exception 'This sequence follows up on a different channel from the original send. Confirm the cross-channel follow-up.' using errcode = 'P0001', detail = 'cross_channel';
  end if;
  if nrr_private.followup_fingerprint(s.id) is distinct from p_fingerprint then
    raise exception 'The steps or audience changed since you reviewed them. Review again.' using errcode = 'P0001', detail = 'stale';
  end if;
  select count(*) into v_n from nrr_private.followup_audience(s.id) where eligible;
  update public.nrr_followup_sequences set status = 'approved', approved_by = auth.uid(), approved_at = now(), approved_version = version,
    approval_fingerprint = p_fingerprint, approved_audience = v_n, cross_channel_ack = v_cross, updated_at = now() where id = s.id returning * into s;
  -- Enrol exactly the approved audience; due times run from the original send.
  insert into public.nrr_followup_enrolments (sequence_id, client_id, contact_id, next_step, next_due_at)
  select s.id, s.client_id, a.contact_id, 1, (v_origin ->> 'sent_at')::timestamptz + make_interval(days => (select delay_days from public.nrr_followup_steps where sequence_id = s.id and step_no = 1))
  from nrr_private.followup_audience(s.id) a where a.eligible
  on conflict (sequence_id, contact_id) do update set status = 'pending', held_reason = null where public.nrr_followup_enrolments.status = 'held';
  perform nrr_private.audit(s.client_id, 'followup_sequence', s.id::text, 'followup_approved', format('Follow-up "%s" v%s approved for %s customers.', s.name, s.version, v_n), '{}'::jsonb);
  return s;
end;
$$;

create function public.nrr_followup_set_status(p_sequence_id uuid, p_action text) returns public.nrr_followup_sequences
language plpgsql volatile security definer set search_path = '' as $$
declare s public.nrr_followup_sequences;
begin
  select * into s from public.nrr_followup_sequences where id = p_sequence_id for update;
  if s.id is null or not nrr_private.can_view_client(s.client_id) then raise exception 'Sequence not found' using errcode = 'P0002'; end if;
  if not nrr_private.can_manage_client(s.client_id) then raise exception 'Not permitted' using errcode = '42501'; end if;
  if p_action = 'activate' and s.status = 'approved' then
    update public.nrr_followup_sequences set status = 'active', updated_at = now() where id = s.id returning * into s;
  elsif p_action = 'pause' and s.status in ('approved', 'active') then
    update public.nrr_followup_sequences set status = 'paused', updated_at = now() where id = s.id returning * into s;
  elsif p_action = 'resume' and s.status = 'paused' and s.approved_version = s.version then
    update public.nrr_followup_sequences set status = 'active', updated_at = now() where id = s.id returning * into s;
  elsif p_action = 'cancel' and s.status in ('draft', 'approved', 'active', 'paused') then
    update public.nrr_followup_sequences set status = 'cancelled', updated_at = now() where id = s.id returning * into s;
    update public.nrr_followup_enrolments set status = 'stopped', stop_reason = 'Sequence cancelled', updated_at = now() where sequence_id = s.id and status in ('pending', 'due', 'held');
  else
    raise exception 'Can''t % a % sequence', p_action, s.status using errcode = 'P0001';
  end if;
  perform nrr_private.audit(s.client_id, 'followup_sequence', s.id::text, 'followup_' || p_action, format('Follow-up "%s": %s.', s.name, p_action), '{}'::jsonb);
  return s;
end;
$$;

-- -----------------------------------------------------------------------------
-- Evaluation, claim and outcome
-- -----------------------------------------------------------------------------
/** Shared recheck for one enrolment at time p_now. Returns null if clear, else {action: stop|hold, reason}. */
create function nrr_private.followup_check(e public.nrr_followup_enrolments, p_now timestamptz) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s public.nrr_followup_sequences; st public.nrr_followup_steps; k public.nrr_contacts; p record; v_origin jsonb; v_hour int; v_conv public.nrr_conversations;
begin
  select * into s from public.nrr_followup_sequences where id = e.sequence_id;
  select * into st from public.nrr_followup_steps where sequence_id = s.id and step_no = e.next_step;
  select * into k from public.nrr_contacts where id = e.contact_id;
  v_origin := nrr_private.followup_origin_state(s);
  if st.step_no is null then return jsonb_build_object('action', 'complete', 'reason', 'No more steps'); end if;
  if not (v_origin ->> 'ok')::boolean then return jsonb_build_object('action', 'hold', 'reason', v_origin ->> 'reason'); end if;
  if p_now > (v_origin ->> 'sent_at')::timestamptz + make_interval(days => (s.settings ->> 'expiry_days')::int) then
    return jsonb_build_object('action', 'expire', 'reason', 'Sequence window expired');
  end if;
  -- A genuine response on either channel stops; an uncertain one holds.
  if exists (select 1 from public.nrr_replies x where x.client_id = e.client_id and x.contact_id = e.contact_id and coalesce(x.received_at, x.created_at) >= (v_origin ->> 'sent_at')::timestamptz
             and coalesce(x.classification, '') not in ('unclear', 'manual_review_required')) then
    return jsonb_build_object('action', 'stop', 'reason', 'Customer responded');
  end if;
  if exists (select 1 from public.nrr_replies x where x.client_id = e.client_id and x.contact_id = e.contact_id and coalesce(x.received_at, x.created_at) >= (v_origin ->> 'sent_at')::timestamptz) then
    return jsonb_build_object('action', 'hold', 'reason', 'Uncertain reply: a person must review it');
  end if;
  if k.followups_stopped then return jsonb_build_object('action', 'stop', 'reason', 'Follow-ups stopped for this customer'); end if;
  if exists (select 1 from public.nrr_handovers h join public.nrr_conversations c on c.id = h.conversation_id
             where c.client_id = e.client_id and c.contact_id = e.contact_id and h.status not in ('draft', 'cancelled')) then
    return jsonb_build_object('action', 'stop', 'reason', 'Already handed over');
  end if;
  -- Coordinate with direct replies: an open or recent one-to-one reply pauses the sequence for this customer.
  select * into v_conv from public.nrr_conversations where client_id = e.client_id and contact_id = e.contact_id;
  if v_conv.id is not null and (exists (select 1 from public.nrr_reply_drafts d where d.conversation_id = v_conv.id and d.status in ('approved', 'queued', 'accepted', 'uncertain'))
     or v_conv.last_outbound_at > p_now - interval '72 hours') then
    return jsonb_build_object('action', 'hold', 'reason', 'A direct reply is in progress or was sent recently');
  end if;
  if st.channel = 'sms' and nrr_private.phone_on_hold(k.mobile_e164) then return jsonb_build_object('action', 'hold', 'reason', 'Number on hold (shared number)'); end if;
  select * into p from nrr_private.contact_protections(e.client_id, e.contact_id, coalesce(s.origin_campaign_id, s.origin_sms_campaign_id));
  if p.blocked then
    return jsonb_build_object('action', case when exists (select 1 from jsonb_array_elements(p.reasons) x where x ->> 'code' in ('not_eligible', 'unresolved_complaint', 'safety', 'declined_recently'))
                                          then 'stop' else 'hold' end,
      'reason', 'Contact protection: ' || (select string_agg(x ->> 'code', ', ') from jsonb_array_elements(p.reasons) x where x ->> 'level' = 'block'));
  end if;
  if (st.channel = 'email' and not p.email_ok) or (st.channel = 'sms' and not p.sms_ok) then
    return jsonb_build_object('action', 'hold', 'reason', format('Not currently allowed by %s (cooldown or eligibility)', st.channel));
  end if;
  if exists (select 1 from public.nrr_followup_attempts a where a.enrolment_id = e.id and a.claimed_at > p_now - make_interval(hours => (s.settings ->> 'min_gap_hours')::int)) then
    return jsonb_build_object('action', 'hold', 'reason', 'Too soon after the previous follow-up');
  end if;
  v_hour := extract(hour from p_now at time zone 'Europe/London')::int;
  if (case when (s.settings ->> 'quiet_start_hour')::int > (s.settings ->> 'quiet_end_hour')::int
           then v_hour >= (s.settings ->> 'quiet_start_hour')::int or v_hour < (s.settings ->> 'quiet_end_hour')::int
           else v_hour >= (s.settings ->> 'quiet_start_hour')::int and v_hour < (s.settings ->> 'quiet_end_hour')::int end) then
    return jsonb_build_object('action', 'wait', 'reason', 'UK quiet hours');
  end if;
  return null;
end;
$$;

/** Manual evaluation (or a dry run that changes nothing). */
create function public.nrr_followup_evaluate(p_sequence_id uuid, p_dry_run boolean default true, p_now timestamptz default now()) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare s public.nrr_followup_sequences; e public.nrr_followup_enrolments; chk jsonb; out jsonb := '[]'; v_new text;
begin
  select * into s from public.nrr_followup_sequences where id = p_sequence_id;
  if s.id is null or not nrr_private.can_view_client(s.client_id) then raise exception 'Sequence not found' using errcode = 'P0002'; end if;
  if not p_dry_run and not nrr_private.can_manage_client(s.client_id) then raise exception 'Not permitted' using errcode = '42501'; end if;
  if not p_dry_run and p_now <> now() and auth.uid() is not null then raise exception 'Only a dry run can use another time' using errcode = '22023'; end if;
  for e in select * from public.nrr_followup_enrolments where sequence_id = s.id and status in ('pending', 'due', 'held') order by next_due_at loop
    chk := nrr_private.followup_check(e, p_now);
    v_new := case
      when s.status not in ('active') then e.status
      when chk is null and e.next_due_at <= p_now then 'due'
      when chk is null then 'pending'
      when chk ->> 'action' = 'stop' then 'stopped'
      when chk ->> 'action' = 'expire' then 'expired'
      when chk ->> 'action' = 'complete' then 'completed'
      when chk ->> 'action' = 'wait' then case when e.status = 'due' then 'pending' else e.status end
      else 'held' end;
    out := out || jsonb_build_array(jsonb_build_object('enrolment_id', e.id, 'contact_id', e.contact_id, 'step', e.next_step, 'from', e.status, 'to', v_new,
      'due_at', e.next_due_at, 'reason', chk ->> 'reason'));
    if not p_dry_run and v_new <> e.status then
      update public.nrr_followup_enrolments set status = v_new,
        stop_reason = case when v_new in ('stopped', 'expired', 'completed') then chk ->> 'reason' end,
        held_reason = case when v_new = 'held' then chk ->> 'reason' end, updated_at = now() where id = e.id;
    end if;
  end loop;
  return jsonb_build_object('sequence_id', s.id, 'status', s.status, 'dry_run', p_dry_run, 'at', p_now, 'items', out,
    'counts', (select coalesce(jsonb_object_agg(k, n), '{}') from (select x ->> 'to' k, count(*) n from jsonb_array_elements(out) x group by 1) y));
end;
$$;

/**
 * Claim one due step (manual approval per step). Rechecks everything at claim
 * time. Simulated unless followup_config.dispatch_enabled (false). The unique
 * (enrolment, step) makes duplicate claims impossible.
 */
create function public.nrr_followup_claim(p_enrolment_id uuid, p_step_no int, p_claim_key text, p_simulate boolean default true) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare e public.nrr_followup_enrolments; s public.nrr_followup_sequences; st public.nrr_followup_steps; chk jsonb; a public.nrr_followup_attempts; v_next public.nrr_followup_steps;
  v_conv uuid; v_live boolean;
begin
  if coalesce(p_claim_key, '') !~ '^[A-Za-z0-9_-]{8,100}$' then raise exception 'Missing claim key' using errcode = '22023'; end if;
  select * into a from public.nrr_followup_attempts where claim_key = p_claim_key;
  if a.id is not null then return jsonb_build_object('status', a.status, 'attempt_id', a.id, 'duplicate', true); end if;
  select * into e from public.nrr_followup_enrolments where id = p_enrolment_id for update;
  if e.id is null or not nrr_private.can_view_client(e.client_id) then raise exception 'Enrolment not found' using errcode = 'P0002'; end if;
  if not nrr_private.can_manage_client(e.client_id) then raise exception 'Not permitted' using errcode = '42501'; end if;
  select * into s from public.nrr_followup_sequences where id = e.sequence_id for share;
  if s.status <> 'active' or s.approved_version is distinct from s.version then raise exception 'The sequence is not active and approved' using errcode = 'P0001'; end if;
  if e.next_step <> p_step_no then raise exception 'That step is not the next one for this customer' using errcode = 'P0001', detail = 'stale'; end if;
  if e.status not in ('due', 'pending') or e.next_due_at > now() then raise exception 'This step is not due' using errcode = 'P0001'; end if;
  if exists (select 1 from public.nrr_followup_attempts x where x.enrolment_id = e.id and x.step_no = p_step_no) then
    raise exception 'This step was already attempted; it is never retried automatically' using errcode = 'P0001', detail = 'duplicate';
  end if;
  -- Immediately-before-dispatch recheck (the same rules as evaluation).
  chk := nrr_private.followup_check(e, now());
  if chk is not null then
    update public.nrr_followup_enrolments set status = case chk ->> 'action' when 'stop' then 'stopped' when 'expire' then 'expired' when 'complete' then 'completed'
        when 'wait' then 'pending' else 'held' end,
      stop_reason = case when chk ->> 'action' in ('stop', 'expire', 'complete') then chk ->> 'reason' end,
      held_reason = case when chk ->> 'action' = 'hold' then chk ->> 'reason' end, updated_at = now() where id = e.id;
    return jsonb_build_object('status', 'not_sent', 'reason', chk ->> 'reason', 'action', chk ->> 'action');
  end if;
  select dispatch_enabled into v_live from nrr_private.followup_config where id = 1;
  if not coalesce(p_simulate, true) and not v_live then raise exception 'Follow-up dispatch is not enabled. Use simulation.' using errcode = 'P0001', detail = 'disabled'; end if;
  select * into st from public.nrr_followup_steps where sequence_id = s.id and step_no = p_step_no;
  insert into public.nrr_followup_attempts (enrolment_id, sequence_id, client_id, contact_id, step_no, channel, claim_key, status, checks, claimed_by, outcome_at)
  values (e.id, s.id, e.client_id, e.contact_id, p_step_no, st.channel, p_claim_key, case when coalesce(p_simulate, true) then 'simulated' else 'claimed' end,
    jsonb_build_object('rechecked_at', now(), 'device', case when st.channel = 'sms' then 'simulated check' end), auth.uid(),
    case when coalesce(p_simulate, true) then now() end)
  returning * into a;
  select * into v_next from public.nrr_followup_steps where sequence_id = s.id and step_no = p_step_no + 1;
  update public.nrr_followup_enrolments set next_step = p_step_no + 1,
    status = case when v_next.step_no is null then 'completed' else 'pending' end,
    next_due_at = case when v_next.step_no is not null then now() + make_interval(days => v_next.delay_days) end,
    stop_reason = case when v_next.step_no is null then 'All steps attempted' end, held_reason = null, updated_at = now() where id = e.id;
  select id into v_conv from public.nrr_conversations where client_id = e.client_id and contact_id = e.contact_id;
  if v_conv is not null then
    insert into public.nrr_conversation_messages (conversation_id, client_id, direction, channel, kind, source_kind, source_id, subject, body_text, status, occurred_at)
    values (v_conv, e.client_id, 'outbound', st.channel, 'followup', 'followup_attempt', a.id::text, st.subject, st.body, case when a.status = 'simulated' then 'simulated' else 'queued' end, now());
    perform nrr_private.conversation_refresh(v_conv);
  end if;
  return jsonb_build_object('status', a.status, 'attempt_id', a.id, 'duplicate', false, 'channel', st.channel);
end;
$$;

/** Outcome of a real (claimed) attempt. Uncertain stays uncertain until reconciled; never retried. */
create function public.nrr_followup_record_outcome(p_attempt_id uuid, p_outcome text) returns public.nrr_followup_attempts
language plpgsql volatile security definer set search_path = '' as $$
declare a public.nrr_followup_attempts;
begin
  select * into a from public.nrr_followup_attempts where id = p_attempt_id for update;
  if a.id is null or not nrr_private.can_manage_client(a.client_id) then raise exception 'Attempt not found' using errcode = 'P0002'; end if;
  if p_outcome not in ('accepted', 'sent', 'delivered', 'failed', 'uncertain', 'withdrawn') then raise exception 'Unknown outcome' using errcode = '22023'; end if;
  if a.status in ('simulated', 'delivered', 'failed', 'withdrawn') then return a; end if;
  update public.nrr_followup_attempts set status = p_outcome, outcome_at = now() where id = a.id returning * into a;
  return a;
end;
$$;

/** Any genuine reply stops this customer's pending steps at ingestion; an unclear one holds them. */
create function nrr_private.followups_on_reply() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.contact_id is null then return null; end if;
  if coalesce(new.classification, '') in ('unclear', 'manual_review_required') then
    update public.nrr_followup_enrolments set status = 'held', held_reason = 'Uncertain reply: a person must review it', updated_at = now()
    where client_id = new.client_id and contact_id = new.contact_id and status in ('pending', 'due');
  else
    update public.nrr_followup_enrolments set status = 'stopped', stop_reason = format('Customer responded by %s', new.channel), updated_at = now()
    where client_id = new.client_id and contact_id = new.contact_id and status in ('pending', 'due', 'held');
  end if;
  return null;
end;
$$;
create trigger nrr_replies_followups after insert or update of classification, contact_id on public.nrr_replies
  for each row execute function nrr_private.followups_on_reply();

-- -----------------------------------------------------------------------------
-- Alerts (mock outbox) and preferences
-- -----------------------------------------------------------------------------
create table public.nrr_alert_preferences (
  user_id         uuid primary key references auth.users (id) on delete cascade,
  sms_reply       boolean not null default true,
  high_intent     boolean not null default true,
  callback        boolean not null default true,
  urgent_review   boolean not null default true,
  handover_issue  boolean not null default true,
  send_failed     boolean not null default true,
  updated_at      timestamptz not null default now()
);

create table public.nrr_alert_outbox (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null references auth.users (id) on delete cascade,
  kind             text not null check (kind in ('new_reply', 'sms_reply', 'high_intent', 'callback', 'urgent_review', 'handover_issue', 'send_failed')),
  event_key        text not null check (char_length(event_key) <= 200),
  client_id        uuid references public.nrr_clients (id) on delete cascade,
  conversation_id  uuid,
  -- Generic lock-screen wording only: no names, numbers or message text.
  title            text not null check (char_length(title) <= 80),
  body             text not null check (char_length(body) <= 160),
  url              text not null check (url ~ '^/[a-z0-9/_-]*(\?[a-z_]+=[0-9a-f-]{36})?$'),
  status           text not null default 'queued' check (status in ('queued', 'mock_delivered', 'skipped')),
  created_at       timestamptz not null default now(),
  unique (user_id, event_key)
);
create index nrr_alert_outbox_user_idx on public.nrr_alert_outbox (user_id, created_at desc);

create function nrr_private.alert_staff(p_client uuid, p_kind text, p_key text, p_conv uuid, p_title text, p_body text) returns int
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  insert into public.nrr_alert_outbox (user_id, kind, event_key, client_id, conversation_id, title, body, url)
  select s.user_id, p_kind, p_key, p_client, p_conv, p_title, p_body,
         case when p_conv is not null then '/replies-leads/conversations/' || p_conv else '/replies-leads/conversations' end
  from public.nrr_staff s left join public.nrr_alert_preferences p on p.user_id = s.user_id
  where s.is_active and (s.role in ('owner', 'admin') or exists (select 1 from public.nrr_client_access a where a.client_id = p_client and a.user_id = s.user_id))
    and coalesce(case p_kind when 'sms_reply' then p.sms_reply when 'high_intent' then p.high_intent when 'callback' then p.callback
                             when 'urgent_review' then p.urgent_review when 'handover_issue' then p.handover_issue when 'send_failed' then p.send_failed else true end, true)
  on conflict (user_id, event_key) do nothing;
  get diagnostics n = row_count;
  return n;
end;
$$;

create function nrr_private.alert_on_message() returns trigger language plpgsql security definer set search_path = '' as $$
declare r public.nrr_replies; v_kind text;
begin
  if new.direction = 'inbound' then
    select * into r from public.nrr_replies where id = new.reply_id;
    v_kind := case when r.safety_emergency or r.classification in ('potential_safety_emergency', 'complaint', 'manual_review_required', 'opt_out') then 'urgent_review'
                   when r.classification = 'callback_requested' then 'callback'
                   when r.classification in ('quotation_requested', 'appointment_requested', 'interested') then 'high_intent'
                   when new.channel = 'sms' then 'sms_reply' else 'new_reply' end;
    perform nrr_private.alert_staff(new.client_id, v_kind, 'msg:' || new.id, new.conversation_id,
      case v_kind when 'urgent_review' then 'Urgent: review needed' when 'callback' then 'Callback requested' when 'high_intent' then 'New enquiry'
                  else 'New customer reply' end,
      'A conversation needs attention. Open Revenue Recovery to view.');
  elsif new.status in ('failed', 'uncertain') then
    perform nrr_private.alert_staff(new.client_id, 'send_failed', 'out:' || new.id || ':' || new.status, new.conversation_id, 'A message needs checking',
      'An outgoing message failed or is uncertain. Open Revenue Recovery to check.');
  end if;
  return null;
end;
$$;
create trigger nrr_conversation_messages_alert after insert or update of status on public.nrr_conversation_messages
  for each row execute function nrr_private.alert_on_message();

-- -----------------------------------------------------------------------------
-- Needs attention (RLS-scoped counts, no duplicate tiles)
-- -----------------------------------------------------------------------------
create function public.nrr_needs_attention(p_client_id uuid default null) returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'unread', (select count(*) from public.nrr_conversations c where c.unread and c.status <> 'closed' and (p_client_id is null or c.client_id = p_client_id)),
    'urgent_review', (select count(*) from public.nrr_conversations c where c.needs_review and (p_client_id is null or c.client_id = p_client_id)),
    'callbacks_due', (select count(*) from public.nrr_conversation_reminders r where r.done_at is null and r.due_at <= now() + interval '2 hours' and (p_client_id is null or r.client_id = p_client_id)),
    'replies_awaiting_approval', (select count(*) from public.nrr_reply_drafts d where d.status = 'draft' and char_length(d.body) > 0 and (p_client_id is null or d.client_id = p_client_id)),
    'send_problems', (select count(*) from public.nrr_reply_drafts d where d.status in ('failed', 'uncertain') and (p_client_id is null or d.client_id = p_client_id))
                   + (select count(*) from public.nrr_followup_attempts a where a.status in ('failed', 'uncertain', 'claimed') and (p_client_id is null or a.client_id = p_client_id)),
    'handover_overdue', (select count(*) from public.nrr_handovers h where h.status in ('dispatched', 'acknowledged', 'assigned') and h.client_update_due_at < now() and (p_client_id is null or h.client_id = p_client_id)),
    'followups_due', (select count(*) from public.nrr_followup_enrolments e join public.nrr_followup_sequences s on s.id = e.sequence_id
                      where s.status = 'active' and e.status in ('due', 'pending') and e.next_due_at <= now() and (p_client_id is null or e.client_id = p_client_id)),
    'followups_held', (select count(*) from public.nrr_followup_enrolments e where e.status = 'held' and (p_client_id is null or e.client_id = p_client_id)),
    'review_queue', (select count(*) from public.nrr_review_items i where i.status = 'open'));
$$;

-- -----------------------------------------------------------------------------
-- Access
-- -----------------------------------------------------------------------------
alter table public.nrr_followup_sequences enable row level security;
alter table public.nrr_followup_steps enable row level security;
alter table public.nrr_followup_enrolments enable row level security;
alter table public.nrr_followup_attempts enable row level security;
alter table public.nrr_alert_preferences enable row level security;
alter table public.nrr_alert_outbox enable row level security;
create policy "nrr followup sequences view" on public.nrr_followup_sequences for select to authenticated using (nrr_private.can_view_client(client_id));
create policy "nrr followup steps view" on public.nrr_followup_steps for select to authenticated
  using (exists (select 1 from public.nrr_followup_sequences s where s.id = sequence_id and nrr_private.can_view_client(s.client_id)));
create policy "nrr followup enrolments view" on public.nrr_followup_enrolments for select to authenticated using (nrr_private.can_view_client(client_id));
create policy "nrr followup attempts view" on public.nrr_followup_attempts for select to authenticated using (nrr_private.can_view_client(client_id));
create policy "nrr alert preferences own" on public.nrr_alert_preferences for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "nrr alert outbox own" on public.nrr_alert_outbox for select to authenticated using (user_id = (select auth.uid()));
revoke all on public.nrr_followup_sequences, public.nrr_followup_steps, public.nrr_followup_enrolments, public.nrr_followup_attempts,
  public.nrr_alert_preferences, public.nrr_alert_outbox from anon;
revoke insert, update, delete, truncate on public.nrr_followup_sequences, public.nrr_followup_steps, public.nrr_followup_enrolments,
  public.nrr_followup_attempts, public.nrr_alert_outbox from authenticated;
grant select, insert, update on public.nrr_alert_preferences to authenticated;

revoke all on function nrr_private.followup_origin_state(public.nrr_followup_sequences), nrr_private.followup_audience(uuid), nrr_private.followup_fingerprint(uuid),
  nrr_private.followup_check(public.nrr_followup_enrolments, timestamptz), nrr_private.followups_on_reply(), nrr_private.alert_staff(uuid, text, text, uuid, text, text),
  nrr_private.alert_on_message() from public, anon, authenticated;
revoke all on function public.nrr_followup_audience(uuid), public.nrr_followup_sequence_save(uuid, uuid, text, text, uuid, jsonb, jsonb),
  public.nrr_followup_approve(uuid, int, text, boolean), public.nrr_followup_set_status(uuid, text), public.nrr_followup_evaluate(uuid, boolean, timestamptz),
  public.nrr_followup_claim(uuid, int, text, boolean), public.nrr_followup_record_outcome(uuid, text), public.nrr_needs_attention(uuid) from public, anon;
grant execute on function public.nrr_followup_audience(uuid), public.nrr_followup_sequence_save(uuid, uuid, text, text, uuid, jsonb, jsonb),
  public.nrr_followup_approve(uuid, int, text, boolean), public.nrr_followup_set_status(uuid, text), public.nrr_followup_evaluate(uuid, boolean, timestamptz),
  public.nrr_followup_claim(uuid, int, text, boolean), public.nrr_followup_record_outcome(uuid, text), public.nrr_needs_attention(uuid) to authenticated;

/** The approval fingerprint the reviewer is shown (exact steps, settings, version and eligible audience). */
create function public.nrr_followup_fingerprint(p_sequence_id uuid) returns text language plpgsql stable security definer set search_path = '' as $$
declare v_client uuid;
begin
  select client_id into v_client from public.nrr_followup_sequences where id = p_sequence_id;
  if v_client is null or not nrr_private.can_view_client(v_client) then raise exception 'Sequence not found' using errcode = 'P0002'; end if;
  return nrr_private.followup_fingerprint(p_sequence_id);
end;
$$;
revoke all on function public.nrr_followup_fingerprint(uuid) from public, anon;
grant execute on function public.nrr_followup_fingerprint(uuid) to authenticated;
