-- =============================================================================
-- NRR · Final live integration layer (disabled by default)
--
-- STATUS: prepared and tested locally only. NOT applied to any shared database.
--
-- Adds the server-side records and checks needed to run the existing,
-- human-approved workflows against real providers, with every live path OFF:
--   * integration identity: one secret-gated service identity for the
--     server-only adapters (nrr_private.integration_config; hash only);
--   * emergency pauses per integration (and "all"), owner/admin controlled;
--   * connection-check history for the Integration Control Centre;
--   * provider message ids on inbound email (Microsoft 365 / NRR 06) so a
--     reply is threaded to the exact original; never a new email instead;
--   * reply dispatch records (NRR 13 Microsoft 365 email, NRR 07 Textbee SMS):
--     acknowledgement, failure, uncertainty and reconciliation;
--   * NRR 09C pre-send device evidence and a freshness rule (10 minutes,
--     not simulated, consistent, healthy); a scheduled heartbeat never counts;
--   * configurable provider plan limits; unknown limits block live SMS;
--   * live follow-up dispatch: claim, recheck immediately before dispatch,
--     provider outcome, a lease so two workers can't run at once;
--   * Atlas conversation_assist runs with a short-lived context token;
--   * verified client handover destinations and delivery history;
--   * alert preferences: quiet hours, daily summary, device/campaign alerts.
--
-- Live switches that stay OFF: reply_send_config (enabled/email/sms),
-- followup_config (dispatch/auto), and the integration secret is unset.
-- ROLLBACK: supabase/rollbacks/20261223120000_nrr_live_integration.rollback.sql
-- =============================================================================

-- Save the definitions this migration replaces (restored exactly by the rollback).
insert into nrr_private.replaced_functions (migration, signature, definition)
select '20261223120000', p.oid::regprocedure::text, pg_get_functiondef(p.oid)
from pg_proc p
where p.oid in ('public.nrr_reply_send(uuid, integer, text, boolean)'::regprocedure, 'nrr_private.reply_to_conversation()'::regprocedure,
                'nrr_private.followup_check(public.nrr_followup_enrolments, timestamptz)'::regprocedure,
                'public.nrr_followup_claim(uuid, integer, text, boolean)'::regprocedure,
                'nrr_private.alert_staff(uuid, text, text, uuid, text, text)'::regprocedure)
on conflict (migration, signature) do nothing;

-- -----------------------------------------------------------------------------
-- Service identity for server-only adapters (no service-role key)
-- -----------------------------------------------------------------------------
create table nrr_private.integration_config (
  id             int primary key default 1 check (id = 1),
  secret_sha256  text check (secret_sha256 is null or secret_sha256 ~ '^[0-9a-f]{64}$'),
  updated_at     timestamptz not null default now()
);
insert into nrr_private.integration_config (id) values (1);
comment on table nrr_private.integration_config is 'sha256 of NRR_INTEGRATION_DB_SECRET. NULL = every service function refuses. Set by a database owner only.';

create function nrr_private.check_integration_secret(p_secret text) returns void language plpgsql stable security definer set search_path = '' as $$
declare v text;
begin
  select secret_sha256 into v from nrr_private.integration_config where id = 1;
  if v is null or p_secret is null or length(p_secret) < 32 or encode(sha256(convert_to(p_secret, 'UTF8')), 'hex') <> v then
    raise exception 'not permitted' using errcode = '42501';
  end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- Emergency pauses and connection-check history
-- -----------------------------------------------------------------------------
create table public.nrr_integration_controls (
  key           text primary key check (key in ('all', 'email_replies', 'sms_replies', 'sms_campaigns', 'campaign_email', 'followups', 'atlas_make',
                                                'web_push', 'handover_delivery', 'scheduled_jobs', 'email_capture', 'sms_capture')),
  paused        boolean not null default false,
  reason        text check (char_length(reason) <= 300),
  updated_by    uuid,
  updated_at    timestamptz not null default now()
);
insert into public.nrr_integration_controls (key) select unnest(array['all', 'email_replies', 'sms_replies', 'sms_campaigns', 'campaign_email', 'followups', 'atlas_make',
  'web_push', 'handover_delivery', 'scheduled_jobs', 'email_capture', 'sms_capture']);

create function nrr_private.integration_paused(p_key text) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.nrr_integration_controls c where c.paused and (c.key = p_key or (c.key = 'all' and p_key not in ('email_capture', 'sms_capture'))));
$$;

create function public.nrr_integration_set_pause(p_key text, p_paused boolean, p_reason text) returns public.nrr_integration_controls
language plpgsql volatile security definer set search_path = '' as $$
declare c public.nrr_integration_controls;
begin
  perform nrr_private.require_admin();
  if p_paused and char_length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'Give a reason for pausing' using errcode = '22023'; end if;
  update public.nrr_integration_controls set paused = coalesce(p_paused, false), reason = case when p_paused then btrim(p_reason) end,
    updated_by = auth.uid(), updated_at = now() where key = p_key returning * into c;
  if c.key is null then raise exception 'Unknown integration' using errcode = '22023'; end if;
  perform nrr_private.audit(null, 'client', 'integration:' || p_key, case when p_paused then 'integration_paused' else 'integration_resumed' end,
    format('Integration %s %s.', p_key, case when p_paused then 'paused' else 'resumed' end), jsonb_build_object('reason', c.reason));
  return c;
end;
$$;

create table public.nrr_integration_checks (
  id           bigint generated always as identity primary key,
  integration  text not null check (integration ~ '^[a-z0-9_]{2,40}$'),
  ok           boolean not null,
  detail       text check (char_length(detail) <= 500),
  checked_by   uuid,
  checked_at   timestamptz not null default now()
);
create index nrr_integration_checks_recent_idx on public.nrr_integration_checks (integration, checked_at desc);
create trigger nrr_integration_checks_ro before update or delete on public.nrr_integration_checks for each row execute function nrr_private.append_only();

create function public.nrr_integration_record_check(p_integration text, p_ok boolean, p_detail text) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform nrr_private.require_admin();
  insert into public.nrr_integration_checks (integration, ok, detail, checked_by) values (p_integration, p_ok, left(p_detail, 500), auth.uid());
end;
$$;

-- -----------------------------------------------------------------------------
-- Provider message ids (Microsoft 365 / NRR 06) and threading
-- -----------------------------------------------------------------------------
alter table public.nrr_inbound_messages
  add column provider_message_id      text check (char_length(provider_message_id) <= 300),
  add column internet_message_id      text check (char_length(internet_message_id) <= 300),
  add column provider_conversation_id text check (char_length(provider_conversation_id) <= 300);
alter table public.nrr_conversation_messages
  add column provider_message_id      text check (char_length(provider_message_id) <= 300),
  add column provider_conversation_id text check (char_length(provider_conversation_id) <= 300);

/** NRR 06 sends the mailbox's ids after capture. Ids only ever fill blanks; they are never overwritten. */
create function public.nrr_inbound_set_provider_ids(p_secret text, p_message_id uuid, p_message_key text, p_provider_message_id text,
  p_internet_message_id text, p_provider_conversation_id text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare m public.nrr_inbound_messages;
begin
  perform nrr_private.check_inbound_secret(p_secret);
  select * into m from public.nrr_inbound_messages where id = p_message_id and message_key = p_message_key for update;
  if m.id is null then raise exception 'unknown message' using errcode = 'P0002'; end if;
  if coalesce(p_provider_message_id, '') !~ '^[A-Za-z0-9+/=_.:@<>-]{8,300}$' then raise exception 'invalid provider message id' using errcode = '22023'; end if;
  update public.nrr_inbound_messages set provider_message_id = coalesce(provider_message_id, p_provider_message_id),
    internet_message_id = coalesce(internet_message_id, left(nullif(btrim(p_internet_message_id), ''), 300)),
    provider_conversation_id = coalesce(provider_conversation_id, left(nullif(btrim(p_provider_conversation_id), ''), 300)), updated_at = now()
  where id = m.id returning * into m;
  update public.nrr_conversation_messages cm set provider_message_id = coalesce(cm.provider_message_id, m.provider_message_id),
    email_message_id = coalesce(cm.email_message_id, m.internet_message_id), provider_conversation_id = coalesce(cm.provider_conversation_id, m.provider_conversation_id)
  where cm.source_kind = 'reply' and cm.reply_id = m.reply_id and m.reply_id is not null;
  return jsonb_build_object('status', 'ok', 'provider_message_id', m.provider_message_id);
end;
$$;

/** The detailed classification (one of 14) after NRR 04, decided server-side; never overrides a person. */
create function public.nrr_inbound_set_detailed_classification(p_secret text, p_reply_id uuid, p_classification text, p_source text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare r public.nrr_replies; v_final text := p_classification; v_src text := p_source;
begin
  perform nrr_private.check_inbound_secret(p_secret);
  if p_classification not in ('interested', 'quotation_requested', 'callback_requested', 'appointment_requested', 'customer_question', 'objection', 'interested_later',
     'existing_customer_support', 'not_interested', 'opt_out', 'complaint', 'potential_safety_emergency', 'unclear', 'manual_review_required') then
    raise exception 'invalid classification' using errcode = '22023';
  end if;
  if p_source not in ('ai_tag', 'ai_field', 'deterministic') then raise exception 'invalid source' using errcode = '22023'; end if;
  select * into r from public.nrr_replies where id = p_reply_id for update;
  if r.id is null then raise exception 'unknown reply' using errcode = 'P0002'; end if;
  if exists (select 1 from public.nrr_classification_reviews x where x.reply_id = r.id) then return jsonb_build_object('status', 'kept_human_decision'); end if;
  -- Deterministic rules outrank the AI for opt-outs and possible emergencies (both only ever make handling MORE cautious).
  if r.reply_text ~* '^\s*(stop|stopall|unsubscribe|end|quit|cancel)\s*[.!]?\s*$' or r.reply_text ~* '(unsubscribe|remove me from|stop (emailing|texting|messaging|contacting) me)' then
    v_final := 'opt_out'; v_src := 'deterministic';
  elsif r.reply_text ~* '(smell(s|ing)? (of )?gas|gas leak|carbon monoxide|co alarm|sparking|burning smell|smoke|flooding)' then
    v_final := 'potential_safety_emergency'; v_src := 'deterministic';
  end if;
  update public.nrr_replies set classification = v_final, updated_at = now() where id = r.id;
  perform nrr_private.audit(r.client_id, 'reply', r.id::text, 'reply_detailed_classification', format('Detailed classification %s (%s).', v_final, v_src), '{}'::jsonb);
  return jsonb_build_object('status', 'saved', 'classification', v_final, 'source', v_src);
end;
$$;

-- -----------------------------------------------------------------------------
-- Reply dispatch (NRR 13 Microsoft 365 email, NRR 07 Textbee SMS)
-- -----------------------------------------------------------------------------
alter table nrr_private.reply_send_config add column email_enabled boolean not null default false, add column sms_enabled boolean not null default false;
alter table public.nrr_reply_drafts
  add column provider              text check (provider in ('m365', 'textbee')),
  add column provider_reply_to_id  text check (char_length(provider_reply_to_id) <= 300),
  add column provider_message_id   text check (char_length(provider_message_id) <= 300),
  add column internet_message_id   text check (char_length(internet_message_id) <= 300),
  add column body_html             text check (char_length(body_html) <= 20000);

create table public.nrr_reply_dispatches (
  id                   uuid primary key default gen_random_uuid(),
  draft_id             uuid not null references public.nrr_reply_drafts (id) on delete cascade,
  client_id            uuid not null references public.nrr_clients (id) on delete cascade,
  provider             text not null check (provider in ('m365', 'textbee')),
  request_id           uuid not null unique,
  status               text not null default 'requested' check (status in ('requested', 'blocked', 'accepted', 'sent', 'delivered', 'failed', 'uncertain', 'reconciled_sent', 'reconciled_not_sent')),
  block_reason         text check (char_length(block_reason) <= 300),
  provider_message_id  text check (char_length(provider_message_id) <= 300),
  internet_message_id  text check (char_length(internet_message_id) <= 300),
  execution_id         text check (char_length(execution_id) <= 100),
  error_code           text check (char_length(error_code) <= 80),
  error                text check (char_length(error) <= 500),
  device_ref           text check (char_length(device_ref) <= 100),
  created_at           timestamptz not null default now(),
  finished_at          timestamptz,
  reconciled_by        uuid,
  reconcile_note       text check (char_length(reconcile_note) <= 500)
);
-- At most one dispatch in flight per draft: duplicate clicks and concurrent workers can't double-send.
create unique index nrr_reply_dispatches_live_idx on public.nrr_reply_dispatches (draft_id) where status in ('requested', 'accepted', 'sent', 'delivered', 'uncertain', 'reconciled_sent');
create index nrr_reply_dispatches_recent_idx on public.nrr_reply_dispatches (client_id, created_at desc);

-- -----------------------------------------------------------------------------
-- NRR 09C pre-send device evidence (scenario 9339212). The 12-hour NRR 09B
-- heartbeat never authorises a live send; only a fresh, consistent, healthy,
-- non-simulated pre-send check does.
-- -----------------------------------------------------------------------------
alter table public.nrr_sms_device_checks
  add column simulation_mode boolean,
  add column health_status   text check (char_length(health_status) <= 40),
  add column last_seen       timestamptz,
  add column request_id      uuid,
  add column scenario_id     int;

create function public.nrr_sms_record_presend(p_secret text, p_device_ref text, p_request_id uuid, p_result jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare dev public.nrr_sms_devices; v_checked timestamptz; v_seen timestamptz;
begin
  perform nrr_private.check_integration_secret(p_secret);
  select * into dev from public.nrr_sms_devices where device_ref = p_device_ref;
  if dev.id is null then return jsonb_build_object('ok', false, 'code', 'unknown_device', 'reason', 'This device is not registered in NRR.'); end if;
  if jsonb_typeof(p_result) <> 'object' then raise exception 'invalid result' using errcode = '22023'; end if;
  -- An answer about another phone, or for another kind of check, is inconsistent and never stored as evidence.
  if coalesce(p_result ->> 'device_id', '') <> p_device_ref or coalesce(p_result ->> 'check_kind', '') <> 'pre_send' then
    return jsonb_build_object('ok', false, 'code', 'inconsistent', 'reason', 'NRR 09C answered for a different device or check type. Nothing was recorded.');
  end if;
  begin v_checked := (p_result ->> 'checked_at')::timestamptz; exception when others then v_checked := null; end;
  begin v_seen := (p_result ->> 'last_seen')::timestamptz; exception when others then v_seen := null; end;
  if v_checked is null or v_checked > now() + interval '2 minutes' then
    return jsonb_build_object('ok', false, 'code', 'inconsistent', 'reason', 'NRR 09C gave no valid check time. Nothing was recorded.');
  end if;
  insert into public.nrr_sms_device_checks (device_id, event_key, observed_at, online, sending_available, check_kind, simulation_mode, health_status, last_seen, request_id, scenario_id)
  values (dev.id, 'presend:' || p_request_id, v_checked,
    case jsonb_typeof(p_result -> 'online') when 'boolean' then (p_result ->> 'online')::boolean end,
    case jsonb_typeof(p_result -> 'sending_available') when 'boolean' then (p_result ->> 'sending_available')::boolean end,
    'pre_send', case jsonb_typeof(p_result -> 'simulation_mode') when 'boolean' then (p_result ->> 'simulation_mode')::boolean end,
    left(lower(p_result ->> 'health_status'), 40), v_seen, p_request_id, 9339212)
  on conflict (event_key) do nothing;
  return nrr_private.presend_state(dev.id, now());
end;
$$;

/** Is this phone cleared for a LIVE send right now? Every unknown blocks. */
create function nrr_private.presend_state(p_device uuid, p_now timestamptz default now()) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare k public.nrr_sms_device_checks; dev public.nrr_sms_devices; v_age numeric; v_seen_age numeric;
begin
  select * into dev from public.nrr_sms_devices where id = p_device;
  if dev.id is null or not dev.authorised then return jsonb_build_object('ok', false, 'code', 'not_authorised', 'reason', 'The SMS phone is not authorised in NRR.'); end if;
  if dev.paused then return jsonb_build_object('ok', false, 'code', 'paused', 'reason', coalesce('The SMS phone is paused: ' || dev.paused_reason, 'The SMS phone is paused.')); end if;
  select * into k from public.nrr_sms_device_checks where device_id = p_device and check_kind = 'pre_send' order by observed_at desc, id desc limit 1;
  if k.id is null then return jsonb_build_object('ok', false, 'code', 'no_check', 'reason', 'No pre-send check (NRR 09C) has been run for this phone. Run a check before sending.'); end if;
  v_age := extract(epoch from p_now - k.observed_at) / 60;
  v_seen_age := case when k.last_seen is not null then extract(epoch from k.observed_at - k.last_seen) / 60 end;
  if v_age > 10 then
    return jsonb_build_object('ok', false, 'code', 'stale_check', 'checked_at', k.observed_at, 'age_minutes', round(v_age),
      'reason', format('The last pre-send check was %s minutes ago; live sending needs one from the last 10 minutes. Run "Recheck phone".', round(v_age)));
  end if;
  if k.simulation_mode is distinct from false then
    return jsonb_build_object('ok', false, 'code', 'simulated', 'checked_at', k.observed_at, 'reason', 'NRR 09C answered in simulation mode, which never authorises a live send.');
  end if;
  if k.online is distinct from true or k.sending_available is distinct from true then
    return jsonb_build_object('ok', false, 'code', 'unavailable', 'checked_at', k.observed_at, 'reason', 'The phone reported it is offline or can''t send right now.');
  end if;
  if coalesce(k.health_status, '') not in ('healthy', 'ok', 'online') then
    return jsonb_build_object('ok', false, 'code', 'unhealthy', 'checked_at', k.observed_at, 'reason', format('The phone''s health is "%s".', coalesce(k.health_status, 'unknown')));
  end if;
  if v_seen_age is null or v_seen_age > 10 or v_seen_age < -2 then
    return jsonb_build_object('ok', false, 'code', 'stale_heartbeat', 'checked_at', k.observed_at, 'last_seen', k.last_seen,
      'reason', format('The phone last reported %s. Live sending needs evidence from the last 10 minutes, but the phone''s own heartbeat runs every 30 minutes. Open the Textbee app on the phone (or wait for its next heartbeat), then run "Recheck phone".',
        coalesce(to_char(k.last_seen at time zone 'Europe/London', 'HH24:MI "UK time"'), 'at an unknown time')));
  end if;
  return jsonb_build_object('ok', true, 'code', 'ok', 'checked_at', k.observed_at, 'last_seen', k.last_seen, 'age_minutes', round(v_age));
end;
$$;

create function public.nrr_sms_presend_state(p_device_ref text) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v uuid;
begin
  if not exists (select 1 from public.nrr_staff s where s.user_id = auth.uid() and s.is_active) then raise exception 'Not permitted' using errcode = '42501'; end if;
  select id into v from public.nrr_sms_devices where device_ref = p_device_ref;
  if v is null then return jsonb_build_object('ok', false, 'code', 'unknown_device', 'reason', 'No SMS phone is registered with that id.'); end if;
  return nrr_private.presend_state(v, now());
end;
$$;

-- -----------------------------------------------------------------------------
-- Provider plan limits. Unknown limits block every live SMS.
-- -----------------------------------------------------------------------------
create table public.nrr_provider_limits (
  provider          text primary key check (provider in ('textbee')),
  daily_limit       int check (daily_limit is null or daily_limit between 1 and 100000),
  period_limit      int check (period_limit is null or period_limit between 1 and 10000000),
  period_start_day  int check (period_start_day is null or period_start_day between 1 and 28),
  counts_incoming   boolean not null default true,
  source_note       text check (char_length(source_note) <= 300),
  updated_by        uuid,
  updated_at        timestamptz not null default now()
);
insert into public.nrr_provider_limits (provider) values ('textbee');
comment on table public.nrr_provider_limits is 'Plan allowances as configured by an owner from the provider account. NULL = unknown = live SMS blocked. NRR does not assume any plan.';

create function public.nrr_provider_set_limits(p_provider text, p_daily int, p_period int, p_start_day int, p_counts_incoming boolean, p_note text)
returns public.nrr_provider_limits language plpgsql volatile security definer set search_path = '' as $$
declare r public.nrr_provider_limits;
begin
  perform nrr_private.require_admin();
  update public.nrr_provider_limits set daily_limit = p_daily, period_limit = p_period, period_start_day = p_start_day, counts_incoming = coalesce(p_counts_incoming, true),
    source_note = left(btrim(p_note), 300), updated_by = auth.uid(), updated_at = now() where provider = p_provider returning * into r;
  if r.provider is null then raise exception 'Unknown provider' using errcode = '22023'; end if;
  perform nrr_private.audit(null, 'client', 'provider_limits:' || p_provider, 'provider_limits_set', format('%s plan limits set (day %s, period %s from day %s).', p_provider, p_daily, p_period, p_start_day), '{}'::jsonb);
  return r;
end;
$$;

create function nrr_private.provider_usage(p_provider text, p_now timestamptz default now()) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare l public.nrr_provider_limits; v_day timestamptz; v_period timestamptz; v_local date := (p_now at time zone 'Europe/London')::date; d_used int; p_used int;
begin
  select * into l from public.nrr_provider_limits where provider = p_provider;
  if l.daily_limit is null or l.period_limit is null or l.period_start_day is null then
    return jsonb_build_object('configured', false, 'ok', false, 'reason', 'Textbee plan limits are not configured. Live SMS stays blocked until an owner enters them from the Textbee account.');
  end if;
  v_day := v_local::timestamp at time zone 'Europe/London';
  v_period := (case when extract(day from v_local) >= l.period_start_day then date_trunc('month', v_local)::date + (l.period_start_day - 1)
                    else (date_trunc('month', v_local) - interval '1 month')::date + (l.period_start_day - 1) end)::timestamp at time zone 'Europe/London';
  with uses as (
    select m.created_at at_ from public.nrr_sms_messages m join public.nrr_sms_batches b on b.id = m.batch_id
      where not b.simulation and m.status not in ('simulated', 'rejected') and m.created_at >= v_period
    union all select d.created_at from public.nrr_reply_dispatches d where d.provider = 'textbee' and d.status in ('requested', 'accepted', 'sent', 'delivered', 'uncertain', 'reconciled_sent') and d.created_at >= v_period
    union all select a.claimed_at from public.nrr_followup_attempts a where a.channel = 'sms' and a.status in ('accepted', 'sent', 'delivered', 'uncertain') and a.claimed_at >= v_period
    union all select s.received_at from public.nrr_inbound_sms s where l.counts_incoming and s.received_at >= v_period)
  select count(*) filter (where at_ >= v_day), count(*) into d_used, p_used from uses;
  return jsonb_build_object('configured', true, 'ok', d_used < l.daily_limit and p_used < l.period_limit, 'day_used', d_used, 'day_limit', l.daily_limit,
    'period_used', p_used, 'period_limit', l.period_limit, 'period_start', v_period,
    'reason', case when d_used >= l.daily_limit then 'Textbee daily allowance reached.' when p_used >= l.period_limit then 'Textbee billing-period allowance reached.' end,
    'note', 'Usage outside NRR (e.g. texts sent from the phone directly) is not counted; treat the remaining allowance as uncertain.');
end;
$$;

create function public.nrr_provider_usage(p_provider text) returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.nrr_staff s where s.user_id = auth.uid() and s.is_active) then raise exception 'Not permitted' using errcode = '42501'; end if;
  return nrr_private.provider_usage(p_provider, now());
end;
$$;

/** Live campaign texts also need known, unexhausted plan limits. */
create function nrr_private.sms_plan_limit_guard() returns trigger language plpgsql security definer set search_path = '' as $$
declare u jsonb;
begin
  if new.status = 'simulated' or exists (select 1 from public.nrr_sms_batches b where b.id = new.batch_id and b.simulation) then return new; end if;
  u := nrr_private.provider_usage('textbee', now());
  if not (u ->> 'ok')::boolean then raise exception '%', u ->> 'reason' using errcode = 'P0001'; end if;
  return new;
end;
$$;
create trigger nrr_sms_messages_plan_limit before insert on public.nrr_sms_messages for each row execute function nrr_private.sms_plan_limit_guard();

-- -----------------------------------------------------------------------------
-- Reply dispatch functions (server-only; integration secret)
-- -----------------------------------------------------------------------------
create function nrr_private.reply_unclaim(p_draft uuid, p_reason text) returns void language plpgsql security definer set search_path = '' as $$
begin
  delete from public.nrr_conversation_messages where source_kind = 'reply_draft' and source_id = p_draft::text and status = 'queued';
  update public.nrr_reply_drafts set status = 'approved', idempotency_key = null, claimed_at = null, claimed_by = null, error = left(p_reason, 500), updated_at = now() where id = p_draft;
end;
$$;

create function public.nrr_reply_dispatch_begin(p_secret text, p_draft_id uuid, p_request_id uuid, p_device_ref text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare d public.nrr_reply_drafts; c public.nrr_conversations; k public.nrr_contacts; m public.nrr_conversation_messages; v_block text; v_dev uuid; ps jsonb; u jsonb; perm jsonb; v_live boolean;
begin
  perform nrr_private.check_integration_secret(p_secret);
  select * into d from public.nrr_reply_drafts where id = p_draft_id for update;
  if d.id is null then raise exception 'Draft not found' using errcode = 'P0002'; end if;
  if exists (select 1 from public.nrr_reply_dispatches x where x.request_id = p_request_id) then
    return (select jsonb_build_object('status', 'duplicate', 'dispatch_status', x.status) from public.nrr_reply_dispatches x where x.request_id = p_request_id);
  end if;
  if d.status <> 'queued' or d.provider is null then raise exception 'This reply is not claimed for sending' using errcode = 'P0001', detail = 'not_claimed'; end if;
  select * into c from public.nrr_conversations where id = d.conversation_id;
  select * into k from public.nrr_contacts where id = d.contact_id and client_id = d.client_id;
  select enabled and case d.channel when 'email' then email_enabled else sms_enabled end into v_live from nrr_private.reply_send_config where id = 1;
  -- Rechecked immediately before dispatch.
  if not coalesce(v_live, false) then v_block := 'Live replies were switched off.';
  elsif nrr_private.integration_paused(case d.channel when 'email' then 'email_replies' else 'sms_replies' end) then v_block := 'Live replies are paused (emergency stop).';
  elsif c.latest_inbound_message_id is distinct from (select based_on_message_id from public.nrr_reply_drafts where id = d.id) then v_block := 'A newer customer message arrived.';
  end if;
  if v_block is null then
    perm := nrr_private.reply_permission(c.id, d.channel, now());
    if not (perm ->> 'ok')::boolean then v_block := (select string_agg(r, '; ') from jsonb_array_elements_text(perm -> 'reasons') r); end if;
  end if;
  if v_block is null and d.channel = 'email' and d.provider_reply_to_id is null then v_block := 'The original message id is missing; replying would start a new email, which is not allowed.'; end if;
  if v_block is null and d.channel = 'sms' then
    select id into v_dev from public.nrr_sms_devices where device_ref = p_device_ref;
    ps := case when v_dev is null then jsonb_build_object('ok', false, 'reason', 'No SMS phone is configured.') else nrr_private.presend_state(v_dev, now()) end;
    if not (ps ->> 'ok')::boolean then v_block := ps ->> 'reason'; end if;
    if v_block is null then u := nrr_private.provider_usage('textbee', now()); if not (u ->> 'ok')::boolean then v_block := u ->> 'reason'; end if; end if;
  end if;
  if v_block is not null then
    insert into public.nrr_reply_dispatches (draft_id, client_id, provider, request_id, status, block_reason, device_ref, finished_at)
    values (d.id, d.client_id, d.provider, p_request_id, 'blocked', left(v_block, 300), p_device_ref, now());
    perform nrr_private.reply_unclaim(d.id, 'Not sent: ' || v_block);
    perform nrr_private.audit(d.client_id, 'reply_draft', d.id::text, 'reply_dispatch_blocked', left('Reply not sent: ' || v_block, 300), '{}'::jsonb);
    return jsonb_build_object('status', 'blocked', 'reason', v_block);
  end if;
  insert into public.nrr_reply_dispatches (draft_id, client_id, provider, request_id, status, device_ref) values (d.id, d.client_id, d.provider, p_request_id, 'requested', p_device_ref);
  select * into m from public.nrr_conversation_messages where id = d.based_on_message_id;
  update public.nrr_reply_drafts set checks = checks || jsonb_build_object('dispatch_checked_at', now(), 'presend', ps, 'usage', u) where id = d.id;
  return jsonb_build_object('status', 'ready', 'request_id', p_request_id, 'draft_id', d.id, 'version', d.version, 'client_id', d.client_id,
    'client_name', (select business_name from public.nrr_clients where id = d.client_id), 'conversation_id', c.id, 'customer_id', d.contact_id,
    'campaign_id', c.origin_campaign_id, 'sms_campaign_id', c.origin_sms_campaign_id, 'channel', d.channel, 'to', d.to_address, 'sender', d.sender_identity,
    'subject', d.subject, 'body_text', d.body, 'body_html', d.body_html, 'reply_to_message_id', d.provider_reply_to_id,
    'internet_message_id', m.email_message_id, 'provider_conversation_id', m.provider_conversation_id, 'device_id', p_device_ref);
end;
$$;

create function public.nrr_reply_dispatch_finish(p_secret text, p_request_id uuid, p_outcome text, p_provider_message_id text, p_internet_message_id text,
  p_execution_id text, p_error_code text, p_error text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare x public.nrr_reply_dispatches; d public.nrr_reply_drafts; v_draft_status text;
begin
  perform nrr_private.check_integration_secret(p_secret);
  if p_outcome not in ('accepted', 'sent', 'delivered', 'failed', 'uncertain') then raise exception 'Unknown outcome' using errcode = '22023'; end if;
  select * into x from public.nrr_reply_dispatches where request_id = p_request_id for update;
  if x.id is null then raise exception 'Unknown dispatch' using errcode = 'P0002'; end if;
  if x.status <> 'requested' then return jsonb_build_object('status', 'unchanged', 'dispatch_status', x.status); end if;
  -- Acceptance needs the provider's id: without it we can't reconcile, so it is "uncertain".
  if p_outcome in ('accepted', 'sent', 'delivered') and coalesce(btrim(p_provider_message_id), '') = '' then p_outcome := 'uncertain'; p_error_code := coalesce(p_error_code, 'missing_provider_id'); end if;
  update public.nrr_reply_dispatches set status = p_outcome, provider_message_id = left(nullif(btrim(p_provider_message_id), ''), 300),
    internet_message_id = left(nullif(btrim(p_internet_message_id), ''), 300), execution_id = left(p_execution_id, 100), error_code = left(p_error_code, 80),
    error = left(p_error, 500), finished_at = now() where id = x.id returning * into x;
  v_draft_status := p_outcome;
  update public.nrr_reply_drafts set status = v_draft_status, provider_message_id = coalesce(x.provider_message_id, provider_message_id),
    internet_message_id = coalesce(x.internet_message_id, internet_message_id), outcome_at = now(), error = left(p_error, 500), updated_at = now()
  where id = x.draft_id returning * into d;
  update public.nrr_conversation_messages set status = v_draft_status, provider_message_id = coalesce(x.provider_message_id, provider_message_id),
    email_message_id = coalesce(x.internet_message_id, email_message_id) where source_kind = 'reply_draft' and source_id = d.id::text;
  perform nrr_private.conversation_refresh(d.conversation_id);
  if p_outcome in ('accepted', 'sent', 'delivered') then
    insert into public.nrr_contact_touches (client_id, contact_id, channel, source_kind, source_id, status)
    values (d.client_id, d.contact_id, d.channel, 'direct_reply', d.id, 'sent') on conflict do nothing;
  end if;
  perform nrr_private.audit(d.client_id, 'reply_draft', d.id::text, 'reply_dispatch_' || p_outcome, format('Reply %s by %s.', p_outcome, x.provider), jsonb_build_object('error_code', x.error_code));
  return jsonb_build_object('status', p_outcome, 'draft_id', d.id);
end;
$$;

/** Later delivery events (NRR 09 for SMS). Matched by provider id; never moves a reply backwards. */
create function public.nrr_reply_delivery_event(p_secret text, p_provider text, p_provider_message_id text, p_status text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare x public.nrr_reply_dispatches; r int; n int;
begin
  perform nrr_private.check_integration_secret(p_secret);
  select * into x from public.nrr_reply_dispatches where provider = p_provider and provider_message_id = p_provider_message_id for update;
  if x.id is null then return jsonb_build_object('status', 'unknown_message'); end if;
  r := array_position(array['requested', 'uncertain', 'accepted', 'sent', 'delivered'], x.status);
  n := array_position(array['requested', 'uncertain', 'accepted', 'sent', 'delivered'], p_status);
  if p_status = 'failed' and x.status not in ('delivered') then n := 99; end if;
  if n is null or (n <> 99 and n <= coalesce(r, 0)) then return jsonb_build_object('status', 'unchanged'); end if;
  update public.nrr_reply_dispatches set status = p_status where id = x.id;
  update public.nrr_reply_drafts set status = p_status, outcome_at = now() where id = x.draft_id;
  update public.nrr_conversation_messages set status = p_status where source_kind = 'reply_draft' and source_id = x.draft_id::text;
  return jsonb_build_object('status', p_status);
end;
$$;

/** Owner/admin settles an uncertain reply after checking the mailbox or phone. Never resends. */
create function public.nrr_reply_reconcile(p_draft_id uuid, p_result text, p_note text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare d public.nrr_reply_drafts;
begin
  perform nrr_private.require_admin();
  if p_result not in ('sent', 'not_sent') or char_length(btrim(coalesce(p_note, ''))) < 5 then raise exception 'Choose sent or not sent and say how you checked' using errcode = '22023'; end if;
  select * into d from public.nrr_reply_drafts where id = p_draft_id for update;
  if d.status <> 'uncertain' then raise exception 'Only an uncertain reply can be reconciled' using errcode = 'P0001'; end if;
  update public.nrr_reply_dispatches set status = case p_result when 'sent' then 'reconciled_sent' else 'reconciled_not_sent' end, reconciled_by = auth.uid(), reconcile_note = left(btrim(p_note), 500)
  where draft_id = d.id and status = 'uncertain';
  update public.nrr_reply_drafts set status = case p_result when 'sent' then 'sent' else 'failed' end, outcome_at = now(), updated_at = now() where id = d.id;
  update public.nrr_conversation_messages set status = case p_result when 'sent' then 'sent' else 'failed' end where source_kind = 'reply_draft' and source_id = d.id::text;
  perform nrr_private.conversation_refresh(d.conversation_id);
  perform nrr_private.audit(d.client_id, 'reply_draft', d.id::text, 'reply_reconciled_' || p_result, format('Uncertain reply reconciled as %s.', replace(p_result, '_', ' ')), jsonb_build_object('note', left(btrim(p_note), 300)));
end;
$$;

-- -----------------------------------------------------------------------------
-- Follow-up execution (Brevo email, NRR 07 SMS). Server-only; integration secret.
-- -----------------------------------------------------------------------------
alter table public.nrr_followup_attempts
  add column dispatch_started_at  timestamptz,
  add column provider             text check (provider in ('brevo', 'textbee')),
  add column provider_message_id  text check (char_length(provider_message_id) <= 300),
  add column error                text check (char_length(error) <= 500);

create table public.nrr_worker_leases (
  name         text primary key check (name in ('followup_dispatch', 'alert_dispatch', 'daily_summary')),
  holder       uuid,
  acquired_at  timestamptz,
  expires_at   timestamptz
);
insert into public.nrr_worker_leases (name) values ('followup_dispatch'), ('alert_dispatch'), ('daily_summary');

create table public.nrr_worker_runs (
  id           uuid primary key default gen_random_uuid(),
  worker       text not null check (worker in ('followup_dispatch', 'alert_dispatch', 'daily_summary')),
  trigger      text not null check (trigger in ('schedule', 'manual')),
  status       text not null check (status in ('running', 'succeeded', 'partial', 'failed', 'skipped')),
  result       jsonb not null default '{}' check (jsonb_typeof(result) = 'object'),
  error        text check (char_length(error) <= 1000),
  started_at   timestamptz not null default now(),
  finished_at  timestamptz
);
create index nrr_worker_runs_recent_idx on public.nrr_worker_runs (worker, started_at desc);

/** Exactly one worker at a time: a lease with an expiry (a crashed worker's lease lapses). */
create function public.nrr_worker_begin(p_secret text, p_worker text, p_holder uuid, p_trigger text, p_ttl_seconds int default 300) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare v_run uuid; n int;
begin
  perform nrr_private.check_integration_secret(p_secret);
  update public.nrr_worker_leases set holder = p_holder, acquired_at = now(), expires_at = now() + make_interval(secs => least(greatest(p_ttl_seconds, 30), 900))
  where name = p_worker and (holder is null or expires_at < now() or holder = p_holder);
  get diagnostics n = row_count;
  if n = 0 then
    insert into public.nrr_worker_runs (worker, trigger, status, result, finished_at) values (p_worker, p_trigger, 'skipped', '{"reason":"already_running"}', now());
    return jsonb_build_object('acquired', false, 'reason', 'already_running');
  end if;
  insert into public.nrr_worker_runs (worker, trigger, status) values (p_worker, p_trigger, 'running') returning id into v_run;
  return jsonb_build_object('acquired', true, 'run_id', v_run);
end;
$$;

create function public.nrr_worker_end(p_secret text, p_worker text, p_holder uuid, p_run_id uuid, p_status text, p_result jsonb, p_error text) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform nrr_private.check_integration_secret(p_secret);
  update public.nrr_worker_runs set status = p_status, result = coalesce(p_result, '{}'), error = left(p_error, 1000), finished_at = now() where id = p_run_id;
  update public.nrr_worker_leases set holder = null, acquired_at = null, expires_at = null where name = p_worker and holder = p_holder;
end;
$$;

/** Automatic mode only: the service claims due steps of sequences a person approved for automatic sending. */
create function public.nrr_followup_service_due(p_secret text, p_limit int default 50) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare cfg nrr_private.followup_config; e public.nrr_followup_enrolments; chk jsonb; out jsonb := '[]'; a uuid; st public.nrr_followup_steps;
begin
  perform nrr_private.check_integration_secret(p_secret);
  select * into cfg from nrr_private.followup_config where id = 1;
  if not cfg.dispatch_enabled or not cfg.auto_mode_enabled or nrr_private.integration_paused('followups') then
    return jsonb_build_object('claimed', '[]'::jsonb, 'reason', 'disabled');
  end if;
  for e in select en.* from public.nrr_followup_enrolments en join public.nrr_followup_sequences s on s.id = en.sequence_id
           where s.status = 'active' and s.mode = 'auto' and s.approved_version = s.version and en.status in ('pending', 'due') and en.next_due_at <= now()
           order by en.next_due_at limit least(greatest(p_limit, 1), 200) for update of en skip locked loop
    if exists (select 1 from public.nrr_followup_attempts x where x.enrolment_id = e.id and x.step_no = e.next_step) then continue; end if;
    chk := nrr_private.followup_check(e, now());
    if chk is not null then
      update public.nrr_followup_enrolments set status = case chk ->> 'action' when 'stop' then 'stopped' when 'expire' then 'expired' when 'complete' then 'completed' when 'wait' then 'pending' else 'held' end,
        stop_reason = case when chk ->> 'action' in ('stop', 'expire', 'complete') then chk ->> 'reason' end, held_reason = case when chk ->> 'action' = 'hold' then chk ->> 'reason' end, updated_at = now()
      where id = e.id;
      continue;
    end if;
    select * into st from public.nrr_followup_steps where sequence_id = e.sequence_id and step_no = e.next_step;
    insert into public.nrr_followup_attempts (enrolment_id, sequence_id, client_id, contact_id, step_no, channel, claim_key, status, checks)
    values (e.id, e.sequence_id, e.client_id, e.contact_id, e.next_step, st.channel, 'svc-' || replace(gen_random_uuid()::text, '-', ''), 'claimed', jsonb_build_object('claimed_by', 'service', 'at', now()))
    returning id into a;
    out := out || jsonb_build_array(a);
  end loop;
  return jsonb_build_object('claimed', out);
end;
$$;

/** Claimed attempts waiting for dispatch (claimed by a person per step, or by the service in automatic mode). */
create function public.nrr_followup_service_pending(p_secret text, p_limit int default 50) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform nrr_private.check_integration_secret(p_secret);
  return coalesce((select jsonb_agg(a.id order by a.claimed_at) from (select id, claimed_at from public.nrr_followup_attempts where status = 'claimed' and dispatch_started_at is null
    order by claimed_at limit least(greatest(p_limit, 1), 200)) a), '[]'::jsonb);
end;
$$;

create function public.nrr_followup_dispatch_begin(p_secret text, p_attempt_id uuid, p_device_ref text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare a public.nrr_followup_attempts; e public.nrr_followup_enrolments; s public.nrr_followup_sequences; st public.nrr_followup_steps; k public.nrr_contacts;
  chk jsonb; v_block text; v_dev uuid; ps jsonb; u jsonb; cfg nrr_private.followup_config;
begin
  perform nrr_private.check_integration_secret(p_secret);
  select * into a from public.nrr_followup_attempts where id = p_attempt_id for update;
  if a.id is null then raise exception 'Attempt not found' using errcode = 'P0002'; end if;
  if a.status <> 'claimed' or a.dispatch_started_at is not null then return jsonb_build_object('status', 'unchanged', 'attempt_status', a.status); end if;
  select * into e from public.nrr_followup_enrolments where id = a.enrolment_id for update;
  select * into s from public.nrr_followup_sequences where id = a.sequence_id;
  select * into st from public.nrr_followup_steps where sequence_id = s.id and step_no = a.step_no;
  select * into k from public.nrr_contacts where id = a.contact_id and client_id = a.client_id;
  select * into cfg from nrr_private.followup_config where id = 1;
  -- Final eligibility check immediately before dispatch: the same rules as evaluation and claim.
  if not cfg.dispatch_enabled then v_block := 'Follow-up dispatch was switched off.';
  elsif s.approved_version is distinct from s.version then v_block := 'The sequence changed after approval.';
  else
    chk := nrr_private.followup_check(e, now());
    if chk is not null then v_block := chk ->> 'reason'; end if;
  end if;
  if v_block is null and a.channel = 'sms' then
    select id into v_dev from public.nrr_sms_devices where device_ref = p_device_ref;
    ps := case when v_dev is null then jsonb_build_object('ok', false, 'reason', 'No SMS phone is configured.') else nrr_private.presend_state(v_dev, now()) end;
    if not (ps ->> 'ok')::boolean then v_block := ps ->> 'reason'; end if;
    if v_block is null then u := nrr_private.provider_usage('textbee', now()); if not (u ->> 'ok')::boolean then v_block := u ->> 'reason'; end if; end if;
  end if;
  if v_block is not null then
    update public.nrr_followup_attempts set status = 'withdrawn', error = left(v_block, 500), outcome_at = now() where id = a.id;
    update public.nrr_followup_enrolments set status = case when chk ->> 'action' in ('stop') then 'stopped' when chk ->> 'action' = 'expire' then 'expired' else 'held' end,
      stop_reason = case when chk ->> 'action' in ('stop', 'expire') then chk ->> 'reason' end,
      held_reason = case when coalesce(chk ->> 'action', 'hold') not in ('stop', 'expire') then left('Not sent: ' || v_block, 300) end, updated_at = now() where id = e.id;
    return jsonb_build_object('status', 'blocked', 'reason', v_block);
  end if;
  update public.nrr_followup_attempts set dispatch_started_at = now(), provider = case a.channel when 'email' then 'brevo' else 'textbee' end,
    checks = checks || jsonb_build_object('dispatch_checked_at', now(), 'presend', ps, 'usage', u) where id = a.id;
  return jsonb_build_object('status', 'ready', 'attempt_id', a.id, 'request_id', a.id, 'client_id', a.client_id, 'client_name', (select business_name from public.nrr_clients where id = a.client_id),
    'customer_id', a.contact_id, 'sequence_id', s.id, 'step_no', a.step_no, 'channel', a.channel, 'campaign_id', s.origin_campaign_id, 'sms_campaign_id', s.origin_sms_campaign_id,
    'to', case a.channel when 'email' then lower(k.email) else k.mobile_e164 end, 'first_name', k.first_name, 'sender', st.sender_identity,
    'subject', st.subject, 'body', replace(st.body, '{{first_name}}', coalesce(k.first_name, 'there')), 'device_id', p_device_ref);
end;
$$;

create function public.nrr_followup_dispatch_finish(p_secret text, p_attempt_id uuid, p_outcome text, p_provider_message_id text, p_error text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare a public.nrr_followup_attempts; st public.nrr_followup_steps; v_next public.nrr_followup_steps; v_conv uuid;
begin
  perform nrr_private.check_integration_secret(p_secret);
  if p_outcome not in ('accepted', 'sent', 'delivered', 'failed', 'uncertain') then raise exception 'Unknown outcome' using errcode = '22023'; end if;
  select * into a from public.nrr_followup_attempts where id = p_attempt_id for update;
  if a.id is null then raise exception 'Attempt not found' using errcode = 'P0002'; end if;
  if a.status <> 'claimed' or a.dispatch_started_at is null then return jsonb_build_object('status', 'unchanged', 'attempt_status', a.status); end if;
  if p_outcome in ('accepted', 'sent', 'delivered') and coalesce(btrim(p_provider_message_id), '') = '' then p_outcome := 'uncertain'; end if;
  update public.nrr_followup_attempts set status = p_outcome, provider_message_id = left(nullif(btrim(p_provider_message_id), ''), 300), error = left(p_error, 500), outcome_at = now()
  where id = a.id returning * into a;
  if p_outcome in ('accepted', 'sent', 'delivered') then
    select * into v_next from public.nrr_followup_steps where sequence_id = a.sequence_id and step_no = a.step_no + 1;
    update public.nrr_followup_enrolments set next_step = a.step_no + 1, status = case when v_next.step_no is null then 'completed' else 'pending' end,
      next_due_at = case when v_next.step_no is not null then now() + make_interval(days => v_next.delay_days) end,
      stop_reason = case when v_next.step_no is null then 'All steps sent' end, held_reason = null, updated_at = now() where id = a.enrolment_id;
    insert into public.nrr_contact_touches (client_id, contact_id, channel, source_kind, source_id, status) values (a.client_id, a.contact_id, a.channel, 'followup_step', a.id, 'sent') on conflict do nothing;
    if a.channel = 'email' then update public.nrr_contacts set last_email_contact_at = now() where id = a.contact_id;
    else update public.nrr_contacts set last_sms_contact_at = now() where id = a.contact_id; end if;
    select * into st from public.nrr_followup_steps where sequence_id = a.sequence_id and step_no = a.step_no;
    select id into v_conv from public.nrr_conversations where client_id = a.client_id and contact_id = a.contact_id;
    if v_conv is not null then
      insert into public.nrr_conversation_messages (conversation_id, client_id, direction, channel, kind, source_kind, source_id, subject, body_text, status, occurred_at, provider_message_id)
      values (v_conv, a.client_id, 'outbound', a.channel, 'followup', 'followup_attempt', a.id::text, st.subject, st.body, p_outcome, now(), a.provider_message_id) on conflict do nothing;
      perform nrr_private.conversation_refresh(v_conv);
    end if;
  else
    update public.nrr_followup_enrolments set status = 'held',
      held_reason = case p_outcome when 'failed' then 'Dispatch failed: review before any new attempt' else 'Outcome uncertain: reconcile; never retried automatically' end, updated_at = now()
    where id = a.enrolment_id;
  end if;
  return jsonb_build_object('status', p_outcome);
end;
$$;

-- Cancellation on opt-out (suppression) and on a booking, independent of any reply.
create function nrr_private.followups_on_suppression() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.nrr_followup_enrolments e set status = 'stopped', stop_reason = 'Opted out or suppressed', updated_at = now()
  from public.nrr_contacts k where k.id = e.contact_id and e.client_id = new.client_id and e.status in ('pending', 'due', 'held')
    and ((new.email is not null and lower(k.email) = new.email) or (new.phone_e164 is not null and k.mobile_e164 = new.phone_e164));
  return null;
end;
$$;
create trigger nrr_contact_suppressions_followups after insert on public.nrr_contact_suppressions for each row execute function nrr_private.followups_on_suppression();

create function nrr_private.followups_on_booking() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status in ('held', 'confirmed') then
    update public.nrr_followup_enrolments set status = 'stopped', stop_reason = 'Appointment booked', updated_at = now()
    where client_id = new.client_id and contact_id = new.contact_id and status in ('pending', 'due', 'held');
  end if;
  return null;
end;
$$;
create trigger nrr_capacity_claims_followups after insert or update of status on public.nrr_capacity_claims for each row execute function nrr_private.followups_on_booking();

-- -----------------------------------------------------------------------------
-- Atlas conversation_assist runs (NRR 10, scenario 9299508)
-- -----------------------------------------------------------------------------
create table public.nrr_atlas_assist_runs (
  request_id         uuid primary key,
  conversation_id    uuid not null,
  client_id          uuid not null,
  operator_id        uuid not null,
  scenario_id        int not null,
  execution_id       text check (char_length(execution_id) <= 100),
  status             text not null default 'starting' check (status in ('starting', 'pending', 'completed', 'fallback', 'failed', 'uncertain')),
  context            jsonb not null check (jsonb_typeof(context) = 'object' and pg_column_size(context) < 64000),
  tool_token_sha256  text not null check (tool_token_sha256 ~ '^[0-9a-f]{64}$'),
  expires_at         timestamptz not null,
  error              jsonb,
  created_at         timestamptz not null default now(),
  finished_at        timestamptz,
  foreign key (conversation_id, client_id) references public.nrr_conversations (id, client_id) on delete cascade
);
create unique index nrr_atlas_assist_runs_active_idx on public.nrr_atlas_assist_runs (conversation_id) where status in ('starting', 'pending');
create index nrr_atlas_assist_runs_recent_idx on public.nrr_atlas_assist_runs (created_at desc);

create function public.nrr_atlas_assist_begin(p_conversation_id uuid, p_request_id uuid, p_context jsonb, p_token_sha256 text, p_scenario_id int) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare c public.nrr_conversations;
begin
  select * into c from public.nrr_conversations where id = p_conversation_id;
  if c.id is null or not nrr_private.can_view_client(c.client_id) then raise exception 'Conversation not found' using errcode = 'P0002'; end if;
  if nrr_private.integration_paused('atlas_make') then raise exception 'Atlas AI is paused' using errcode = 'P0001', detail = 'paused'; end if;
  -- Context must be about this conversation's client only.
  if coalesce(p_context ->> 'client_id', '') <> c.client_id::text or coalesce(p_context ->> 'conversation_id', '') <> c.id::text then
    raise exception 'Context does not match the conversation' using errcode = '22023';
  end if;
  update public.nrr_atlas_assist_runs set status = 'uncertain', error = '{"reason":"superseded_stale"}', finished_at = now()
  where conversation_id = c.id and status in ('starting', 'pending') and created_at < now() - interval '15 minutes';
  insert into public.nrr_atlas_assist_runs (request_id, conversation_id, client_id, operator_id, scenario_id, context, tool_token_sha256, expires_at)
  values (p_request_id, c.id, c.client_id, auth.uid(), p_scenario_id, p_context, p_token_sha256, now() + interval '10 minutes');
end;
$$;

create function public.nrr_atlas_assist_update(p_request_id uuid, p_status text, p_execution_id text, p_error jsonb) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  if p_status not in ('pending', 'completed', 'fallback', 'failed', 'uncertain') then raise exception 'Unknown status' using errcode = '22023'; end if;
  update public.nrr_atlas_assist_runs set status = p_status, execution_id = coalesce(left(p_execution_id, 100), execution_id), error = p_error,
    finished_at = case when p_status <> 'pending' then now() end, expires_at = case when p_status <> 'pending' then least(expires_at, now()) else expires_at end
  where request_id = p_request_id and operator_id = auth.uid();
end;
$$;

/** The Make tool reads ONE conversation's context with the single-request token, until it expires. */
create function public.nrr_atlas_assist_context(p_secret text, p_request_id uuid, p_token text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare cfg record; r public.nrr_atlas_assist_runs;
begin
  select * into cfg from nrr_private.atlas_tool_config where id = 1;
  if cfg.secret_sha256 is null or not cfg.enabled or p_secret is null or length(p_secret) < 32 or encode(sha256(convert_to(p_secret, 'UTF8')), 'hex') <> cfg.secret_sha256 then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  select * into r from public.nrr_atlas_assist_runs where request_id = p_request_id;
  if r.request_id is null or r.expires_at < now() or r.status not in ('starting', 'pending') or p_token is null
     or encode(sha256(convert_to(p_token, 'UTF8')), 'hex') <> r.tool_token_sha256 then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  return jsonb_build_object('request_id', r.request_id, 'context', r.context);
end;
$$;

-- -----------------------------------------------------------------------------
-- Client handover delivery (verified destination, NRR 13 email)
-- -----------------------------------------------------------------------------
alter table public.nrr_clients
  add column handover_email              text check (handover_email is null or (char_length(handover_email) <= 254 and handover_email = lower(btrim(handover_email)))),
  add column handover_email_verified_at  timestamptz,
  add column handover_email_verified_by  uuid;

create function public.nrr_client_set_handover_destination(p_client_id uuid, p_email text, p_verify boolean) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare v text := lower(btrim(coalesce(p_email, '')));
begin
  perform nrr_private.require_admin();
  if v !~ '^[^@\s<>",;]+@[^@\s<>",;]+\.[^@\s<>",;]+$' then raise exception 'Enter a valid email address' using errcode = '22023'; end if;
  update public.nrr_clients set handover_email = v,
    handover_email_verified_at = case when coalesce(p_verify, false) and handover_email is not distinct from v then now() when handover_email is distinct from v then null else handover_email_verified_at end,
    handover_email_verified_by = case when coalesce(p_verify, false) and handover_email is not distinct from v then auth.uid() when handover_email is distinct from v then null else handover_email_verified_by end
  where id = p_client_id;
  if not found then raise exception 'Client not found' using errcode = 'P0002'; end if;
  perform nrr_private.audit(p_client_id, 'client', p_client_id::text, case when p_verify then 'handover_destination_verified' else 'handover_destination_set' end,
    'Handover destination ' || case when p_verify then 'verified' else 'set (unverified)' end || '.', '{}'::jsonb);
end;
$$;

create table public.nrr_handover_deliveries (
  id                   uuid primary key default gen_random_uuid(),
  handover_id          uuid not null references public.nrr_handovers (id) on delete cascade,
  client_id            uuid not null references public.nrr_clients (id) on delete cascade,
  request_id           uuid not null unique,
  destination          text not null,
  status               text not null default 'requested' check (status in ('requested', 'accepted', 'failed', 'uncertain', 'reconciled_sent', 'reconciled_not_sent')),
  provider_message_id  text check (char_length(provider_message_id) <= 300),
  error                text check (char_length(error) <= 500),
  requested_by         uuid,
  created_at           timestamptz not null default now(),
  finished_at          timestamptz
);
create unique index nrr_handover_deliveries_live_idx on public.nrr_handover_deliveries (handover_id) where status in ('requested', 'accepted', 'uncertain', 'reconciled_sent');

create function public.nrr_handover_delivery_begin(p_handover_id uuid, p_request_id uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare h public.nrr_handovers; cl public.nrr_clients;
begin
  select * into h from public.nrr_handovers where id = p_handover_id for update;
  if h.id is null or not nrr_private.can_view_client(h.client_id) then raise exception 'Handover not found' using errcode = 'P0002'; end if;
  if not nrr_private.can_manage_client(h.client_id) then raise exception 'Your access to this client is read-only' using errcode = '42501'; end if;
  if h.status in ('draft', 'cancelled') or h.confirmed_at is null then raise exception 'Confirm the handover first' using errcode = 'P0001'; end if;
  if nrr_private.integration_paused('handover_delivery') then raise exception 'Handover delivery is paused' using errcode = 'P0001', detail = 'paused'; end if;
  select * into cl from public.nrr_clients where id = h.client_id;
  if cl.handover_email is null or cl.handover_email_verified_at is null then raise exception 'This client has no verified handover address' using errcode = 'P0001', detail = 'unverified'; end if;
  if exists (select 1 from public.nrr_handover_deliveries d where d.handover_id = h.id and d.status in ('requested', 'accepted', 'uncertain', 'reconciled_sent')) then
    raise exception 'This handover has already been delivered or is being delivered' using errcode = 'P0001', detail = 'duplicate';
  end if;
  insert into public.nrr_handover_deliveries (handover_id, client_id, request_id, destination, requested_by) values (h.id, h.client_id, p_request_id, cl.handover_email, auth.uid());
  -- Only the approved summary and whitelisted details; never notes, other customers, costs or commission.
  return jsonb_build_object('request_id', p_request_id, 'handover_id', h.id, 'client_id', h.client_id, 'client_name', cl.business_name, 'to', cl.handover_email,
    'summary', h.summary, 'details', h.details, 'callback_requested', h.callback_requested, 'caveats', h.caveats, 'reference', left(h.id::text, 8));
end;
$$;

create function public.nrr_handover_delivery_finish(p_secret text, p_request_id uuid, p_outcome text, p_provider_message_id text, p_error text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare d public.nrr_handover_deliveries;
begin
  perform nrr_private.check_integration_secret(p_secret);
  if p_outcome not in ('accepted', 'failed', 'uncertain') then raise exception 'Unknown outcome' using errcode = '22023'; end if;
  select * into d from public.nrr_handover_deliveries where request_id = p_request_id for update;
  if d.id is null then raise exception 'Unknown delivery' using errcode = 'P0002'; end if;
  if d.status <> 'requested' then return jsonb_build_object('status', 'unchanged'); end if;
  if p_outcome = 'accepted' and coalesce(btrim(p_provider_message_id), '') = '' then p_outcome := 'uncertain'; end if;
  update public.nrr_handover_deliveries set status = p_outcome, provider_message_id = left(p_provider_message_id, 300), error = left(p_error, 500), finished_at = now() where id = d.id;
  update public.nrr_handovers set events = events || jsonb_build_array(jsonb_build_object('event', 'delivery_' || p_outcome, 'at', now())),
    dispatch_attempts = dispatch_attempts + 1, last_attempt_at = now(), updated_at = now() where id = d.handover_id;
  perform nrr_private.alert_staff(d.client_id, 'handover_update', 'handover:' || d.id || ':' || p_outcome, (select conversation_id from public.nrr_handovers where id = d.handover_id),
    case p_outcome when 'accepted' then 'Handover delivered' else 'Handover needs checking' end, 'A handover update needs attention. Open Revenue Recovery to view.');
  return jsonb_build_object('status', p_outcome);
end;
$$;

create function public.nrr_handover_delivery_reconcile(p_delivery_id uuid, p_result text, p_note text) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform nrr_private.require_admin();
  if p_result not in ('sent', 'not_sent') or char_length(btrim(coalesce(p_note, ''))) < 5 then raise exception 'Choose sent or not sent and say how you checked' using errcode = '22023'; end if;
  update public.nrr_handover_deliveries set status = case p_result when 'sent' then 'reconciled_sent' else 'reconciled_not_sent' end, error = left(btrim(p_note), 500), finished_at = now()
  where id = p_delivery_id and status = 'uncertain';
  if not found then raise exception 'Only an uncertain delivery can be reconciled' using errcode = 'P0001'; end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- Alerts: more kinds, quiet hours, daily summary, push delivery (integration secret)
-- -----------------------------------------------------------------------------
alter table public.nrr_alert_preferences
  add column quiet_start_hour int check (quiet_start_hour between 0 and 23),
  add column quiet_end_hour   int check (quiet_end_hour between 0 and 23),
  add column daily_summary    boolean not null default false,
  add column device_problem   boolean not null default true,
  add column campaign_failed  boolean not null default true;
alter table public.nrr_alert_outbox drop constraint nrr_alert_outbox_kind_check;
alter table public.nrr_alert_outbox add constraint nrr_alert_outbox_kind_check check (kind in ('new_reply', 'sms_reply', 'high_intent', 'callback', 'urgent_review', 'handover_issue',
  'send_failed', 'handover_update', 'device_problem', 'campaign_failed', 'daily_summary'));
alter table public.nrr_alert_outbox drop constraint nrr_alert_outbox_status_check;
alter table public.nrr_alert_outbox add constraint nrr_alert_outbox_status_check check (status in ('queued', 'mock_delivered', 'skipped', 'sent', 'failed', 'no_device'));
alter table public.nrr_alert_outbox add column attempted_at timestamptz;

create function nrr_private.alert_admins(p_kind text, p_key text, p_url text, p_title text, p_body text) returns void language sql security definer set search_path = '' as $$
  insert into public.nrr_alert_outbox (user_id, kind, event_key, title, body, url)
  select s.user_id, p_kind, p_key, p_title, p_body, p_url from public.nrr_staff s left join public.nrr_alert_preferences p on p.user_id = s.user_id
  where s.is_active and s.role in ('owner', 'admin') and coalesce(case p_kind when 'device_problem' then p.device_problem when 'campaign_failed' then p.campaign_failed else true end, true)
  on conflict (user_id, event_key) do nothing;
$$;

create function nrr_private.alert_on_device_check() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.online is false or new.sending_available is false then
    perform nrr_private.alert_admins('device_problem', 'device:' || new.device_id || ':' || to_char(date_trunc('hour', new.observed_at), 'YYYYMMDDHH24'), '/sms-health',
      'SMS phone needs attention', 'The SMS phone reported a problem. Open Revenue Recovery to check.');
  end if;
  return null;
end;
$$;
create trigger nrr_sms_device_checks_alert after insert on public.nrr_sms_device_checks for each row execute function nrr_private.alert_on_device_check();

create function nrr_private.alert_on_campaign_failure() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.send_status in ('failed', 'uncertain') and old.send_status is distinct from new.send_status then
    perform nrr_private.alert_admins('campaign_failed', 'campaign:' || new.id || ':' || new.send_status, '/campaign-studio', 'A campaign needs checking',
      'A campaign send failed or is uncertain. Open Revenue Recovery to check.');
  end if;
  return null;
end;
$$;
create trigger nrr_campaigns_failure_alert after update of send_status on public.nrr_campaigns for each row execute function nrr_private.alert_on_campaign_failure();

/** Queued alerts with each person's enabled devices, skipping anyone inside their quiet hours. */
create function public.nrr_alert_push_batch(p_secret text, p_limit int default 100) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare v_hour int := extract(hour from now() at time zone 'Europe/London')::int; out jsonb;
begin
  perform nrr_private.check_integration_secret(p_secret);
  if nrr_private.integration_paused('web_push') then return '[]'::jsonb; end if;
  with due as (
    select o.* from public.nrr_alert_outbox o left join public.nrr_alert_preferences p on p.user_id = o.user_id
    where o.status = 'queued' and o.created_at > now() - interval '2 days'
      and not (o.kind <> 'urgent_review' and p.quiet_start_hour is not null and p.quiet_end_hour is not null and
               case when p.quiet_start_hour > p.quiet_end_hour then v_hour >= p.quiet_start_hour or v_hour < p.quiet_end_hour
                    else v_hour >= p.quiet_start_hour and v_hour < p.quiet_end_hour end)
    order by o.created_at limit least(greatest(p_limit, 1), 500) for update of o skip locked)
  , marked as (update public.nrr_alert_outbox o set attempted_at = now(),
        status = case when exists (select 1 from public.nrr_push_subscriptions s where s.user_id = o.user_id and s.enabled) then o.status else 'no_device' end
      from due where o.id = due.id returning o.*)
  select coalesce(jsonb_agg(jsonb_build_object('alert_id', m.id, 'title', m.title, 'body', m.body, 'url', m.url, 'tag', m.kind || '-' || left(md5(m.event_key), 12),
    'targets', (select jsonb_agg(jsonb_build_object('subscription_id', s.id, 'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth_secret', s.auth_secret))
                from public.nrr_push_subscriptions s where s.user_id = m.user_id and s.enabled))), '[]'::jsonb)
  into out from marked m where m.status = 'queued';
  return out;
end;
$$;

create function public.nrr_alert_push_results(p_secret text, p_results jsonb) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare r jsonb;
begin
  perform nrr_private.check_integration_secret(p_secret);
  for r in select * from jsonb_array_elements(coalesce(p_results, '[]')) loop
    update public.nrr_alert_outbox set status = case when (r ->> 'accepted')::int > 0 then 'sent' else 'failed' end where id = (r ->> 'alert_id')::uuid and status = 'queued';
    update public.nrr_push_subscriptions set enabled = false, disabled_reason = 'Endpoint gone', updated_at = now()
    where id in (select (x #>> '{}')::uuid from jsonb_array_elements(coalesce(r -> 'gone', '[]')) x);
  end loop;
end;
$$;

/** One generic morning summary per person who asked for it (counts only, never names). */
create function public.nrr_alert_queue_daily_summary(p_secret text) returns int
language plpgsql volatile security definer set search_path = '' as $$
declare n int;
begin
  perform nrr_private.check_integration_secret(p_secret);
  insert into public.nrr_alert_outbox (user_id, kind, event_key, title, body, url)
  select s.user_id, 'daily_summary', 'daily:' || to_char(now() at time zone 'Europe/London', 'YYYY-MM-DD'), 'Your morning summary',
    format('%s conversation(s) need attention today. Open Revenue Recovery to view.', x.n), '/replies-leads/conversations'
  from public.nrr_staff s join public.nrr_alert_preferences p on p.user_id = s.user_id and p.daily_summary
  cross join lateral (select count(*) n from public.nrr_conversations c where (c.unread or c.needs_review) and c.status <> 'closed'
    and (s.role in ('owner', 'admin') or exists (select 1 from public.nrr_client_access a where a.client_id = c.client_id and a.user_id = s.user_id))) x
  where s.is_active
  on conflict (user_id, event_key) do nothing;
  get diagnostics n = row_count;
  return n;
end;
$$;

-- -----------------------------------------------------------------------------
-- Replaced Build 3 functions (previous definitions saved above)
-- -----------------------------------------------------------------------------
create or replace function public.nrr_reply_send(p_draft_id uuid, p_version int, p_idempotency_key text, p_simulate boolean default true) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare d public.nrr_reply_drafts; c public.nrr_conversations; perm jsonb; v_msg uuid; v_live boolean; v_orig text;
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
  select enabled and case d.channel when 'email' then email_enabled else sms_enabled end into v_live from nrr_private.reply_send_config where id = 1;
  if not coalesce(p_simulate, true) and not coalesce(v_live, false) then
    raise exception 'Real replies are not enabled. Use "Simulate reply".' using errcode = 'P0001', detail = 'disabled';
  end if;
  if not coalesce(p_simulate, true) and nrr_private.integration_paused(case d.channel when 'email' then 'email_replies' else 'sms_replies' end) then
    raise exception 'Live % replies are paused (emergency stop).', d.channel using errcode = 'P0001', detail = 'paused';
  end if;
  if not coalesce(p_simulate, true) and d.channel = 'email' then
    -- Never send a new email when the message being answered can't be located at the provider.
    select m.provider_message_id into v_orig from public.nrr_conversation_messages m where m.id = d.based_on_message_id;
    if v_orig is null then
      raise exception 'The original email''s provider message id is missing, so this reply can''t be threaded. It was not sent.' using errcode = 'P0001', detail = 'original_missing';
    end if;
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
      provider = case d.channel when 'email' then 'm365' else 'textbee' end, provider_reply_to_id = v_orig,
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


create or replace function nrr_private.reply_to_conversation() returns trigger language plpgsql security definer set search_path = '' as $$
declare v_conv uuid; v_subject text; v_pmid text; v_imid text; v_pconv text; v_parts text[]; v_when timestamptz; v_event text; v_needs text;
begin
  if new.contact_id is null then
    insert into public.nrr_review_items (reason, channel, source_kind, source_id, candidate_client_ids, detail)
    values ('unmatched_contact', new.channel, 'reply', new.id, array[new.client_id], 'Reply not linked to a customer record. Link it from the lead.')
    on conflict (source_kind, source_id, reason) do nothing;
    return null;
  end if;
  if tg_op = 'UPDATE' and old.contact_id is not distinct from new.contact_id then return null; end if;
  v_conv := nrr_private.conversation_for(new.client_id, new.contact_id);
  if new.inbound_message_id is not null then
    select subject, provider_message_id, internet_message_id, provider_conversation_id into v_subject, v_pmid, v_imid, v_pconv from public.nrr_inbound_messages where id = new.inbound_message_id;
  end if;
  v_parts := case when new.channel = 'email' then nrr_private.split_quoted(new.reply_text) else array[new.reply_text, null] end;
  v_when := coalesce(new.received_at, new.created_at);
  select coalesce(s.event_id, s.message_key) into v_event from public.nrr_inbound_sms s where s.id = new.inbound_sms_id;
  insert into public.nrr_conversation_messages (conversation_id, client_id, direction, channel, kind, source_kind, source_id, provider_event_id,
    subject, body_text, quoted_text, campaign_id, sms_campaign_id, reply_id, status, occurred_at, provider_message_id, email_message_id, provider_conversation_id)
  values (v_conv, new.client_id, 'inbound', new.channel, 'customer_reply', 'reply', new.id::text, v_event,
    v_subject, coalesce(nullif(btrim(v_parts[1]), ''), new.reply_text), v_parts[2], new.campaign_id,
    (select s.sms_campaign_id from public.nrr_inbound_sms s where s.id = new.inbound_sms_id), new.id, 'received', v_when, v_pmid, v_imid, v_pconv)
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


create or replace function nrr_private.followup_check(e public.nrr_followup_enrolments, p_now timestamptz) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s public.nrr_followup_sequences; st public.nrr_followup_steps; k public.nrr_contacts; p record; v_origin jsonb; v_hour int; v_conv public.nrr_conversations;
begin
  select * into s from public.nrr_followup_sequences where id = e.sequence_id;
  select * into st from public.nrr_followup_steps where sequence_id = s.id and step_no = e.next_step;
  select * into k from public.nrr_contacts where id = e.contact_id;
  v_origin := nrr_private.followup_origin_state(s);
  if st.step_no is null then return jsonb_build_object('action', 'complete', 'reason', 'No more steps'); end if;
  if nrr_private.integration_paused('followups') then return jsonb_build_object('action', 'wait', 'reason', 'Follow-ups are paused (emergency stop)'); end if;
  if s.status <> 'active' then return jsonb_build_object('action', 'wait', 'reason', format('Sequence is %s', s.status)); end if;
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
  if exists (select 1 from public.nrr_followup_attempts a where a.enrolment_id = e.id and a.step_no <> e.next_step and a.claimed_at > p_now - make_interval(hours => (s.settings ->> 'min_gap_hours')::int)) then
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


create or replace function public.nrr_followup_claim(p_enrolment_id uuid, p_step_no int, p_claim_key text, p_simulate boolean default true) returns jsonb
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
  if not coalesce(p_simulate, true) and s.mode = 'auto' and not (select auto_mode_enabled from nrr_private.followup_config where id = 1) then
    raise exception 'Automatic mode is not enabled' using errcode = 'P0001', detail = 'disabled';
  end if;
  select * into st from public.nrr_followup_steps where sequence_id = s.id and step_no = p_step_no;
  insert into public.nrr_followup_attempts (enrolment_id, sequence_id, client_id, contact_id, step_no, channel, claim_key, status, checks, claimed_by, outcome_at)
  values (e.id, s.id, e.client_id, e.contact_id, p_step_no, st.channel, p_claim_key, case when coalesce(p_simulate, true) then 'simulated' else 'claimed' end,
    jsonb_build_object('rechecked_at', now(), 'device', case when st.channel = 'sms' then 'simulated check' end), auth.uid(),
    case when coalesce(p_simulate, true) then now() end)
  returning * into a;
  if not coalesce(p_simulate, true) then
    -- Live: the step is held by this claim until the dispatcher records the provider's answer.
    return jsonb_build_object('status', a.status, 'attempt_id', a.id, 'duplicate', false, 'channel', st.channel);
  end if;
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


create or replace function nrr_private.alert_staff(p_client uuid, p_kind text, p_key text, p_conv uuid, p_title text, p_body text) returns int
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  insert into public.nrr_alert_outbox (user_id, kind, event_key, client_id, conversation_id, title, body, url)
  select s.user_id, p_kind, p_key, p_client, p_conv, p_title, p_body,
         case when p_conv is not null then '/replies-leads/conversations/' || p_conv else '/replies-leads/conversations' end
  from public.nrr_staff s left join public.nrr_alert_preferences p on p.user_id = s.user_id
  where s.is_active and (s.role in ('owner', 'admin') or exists (select 1 from public.nrr_client_access a where a.client_id = p_client and a.user_id = s.user_id))
    and coalesce(case p_kind when 'sms_reply' then p.sms_reply when 'high_intent' then p.high_intent when 'callback' then p.callback
                             when 'urgent_review' then p.urgent_review when 'handover_issue' then p.handover_issue when 'handover_update' then p.handover_issue
                             when 'send_failed' then p.send_failed when 'device_problem' then p.device_problem when 'campaign_failed' then p.campaign_failed
                             when 'daily_summary' then p.daily_summary else true end, true)
  on conflict (user_id, event_key) do nothing;
  get diagnostics n = row_count;
  return n;
end;
$$;


/** Which database live switches are on (booleans only; never secret values). */
create function public.nrr_live_switches() returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.nrr_staff s where s.user_id = auth.uid() and s.is_active) then raise exception 'Not permitted' using errcode = '42501'; end if;
  return jsonb_build_object(
    'replies', (select jsonb_build_object('enabled', enabled, 'email', email_enabled, 'sms', sms_enabled) from nrr_private.reply_send_config where id = 1),
    'followups', (select jsonb_build_object('dispatch', dispatch_enabled, 'auto', auto_mode_enabled) from nrr_private.followup_config where id = 1),
    'integration_secret_set', (select secret_sha256 is not null from nrr_private.integration_config where id = 1),
    'inbound_capture', (select to_jsonb(c) ->> 'enabled' from nrr_private.inbound_reply_config c where id = 1),
    'sms_capture', (select enabled from nrr_private.sms_ingest_config where id = 1),
    'atlas_tools', (select enabled from nrr_private.atlas_tool_config where id = 1),
    'job_schedules', (select jsonb_object_agg(job, enabled) from public.nrr_job_schedules));
end;
$$;
revoke all on function public.nrr_live_switches() from public, anon;
grant execute on function public.nrr_live_switches() to authenticated;

-- -----------------------------------------------------------------------------
-- Access
-- -----------------------------------------------------------------------------
alter table public.nrr_integration_controls enable row level security;
alter table public.nrr_integration_checks enable row level security;
alter table public.nrr_reply_dispatches enable row level security;
alter table public.nrr_provider_limits enable row level security;
alter table public.nrr_worker_leases enable row level security;
alter table public.nrr_worker_runs enable row level security;
alter table public.nrr_atlas_assist_runs enable row level security;
alter table public.nrr_handover_deliveries enable row level security;
create policy "nrr integration controls staff" on public.nrr_integration_controls for select to authenticated
  using (exists (select 1 from public.nrr_staff s where s.user_id = (select auth.uid()) and s.is_active));
create policy "nrr integration checks admin" on public.nrr_integration_checks for select to authenticated using (nrr_private.is_admin());
create policy "nrr reply dispatches view" on public.nrr_reply_dispatches for select to authenticated using (nrr_private.can_view_client(client_id));
create policy "nrr provider limits staff" on public.nrr_provider_limits for select to authenticated
  using (exists (select 1 from public.nrr_staff s where s.user_id = (select auth.uid()) and s.is_active));
create policy "nrr worker leases admin" on public.nrr_worker_leases for select to authenticated using (nrr_private.is_admin());
create policy "nrr worker runs admin" on public.nrr_worker_runs for select to authenticated using (nrr_private.is_admin());
create policy "nrr atlas assist runs view" on public.nrr_atlas_assist_runs for select to authenticated using (nrr_private.can_view_client(client_id));
create policy "nrr handover deliveries view" on public.nrr_handover_deliveries for select to authenticated using (nrr_private.can_view_client(client_id));
revoke all on public.nrr_integration_controls, public.nrr_integration_checks, public.nrr_reply_dispatches, public.nrr_provider_limits, public.nrr_worker_leases,
  public.nrr_worker_runs, public.nrr_atlas_assist_runs, public.nrr_handover_deliveries from anon;
revoke insert, update, delete, truncate on public.nrr_integration_controls, public.nrr_integration_checks, public.nrr_reply_dispatches, public.nrr_provider_limits,
  public.nrr_worker_leases, public.nrr_worker_runs, public.nrr_atlas_assist_runs, public.nrr_handover_deliveries from authenticated;
-- The context column holds conversation text for the Make tool; operators read their run status, not the token hash.
revoke select on public.nrr_atlas_assist_runs from authenticated;
grant select (request_id, conversation_id, client_id, operator_id, scenario_id, execution_id, status, context, expires_at, error, created_at, finished_at)
  on public.nrr_atlas_assist_runs to authenticated;

revoke all on function nrr_private.check_integration_secret(text), nrr_private.integration_paused(text), nrr_private.presend_state(uuid, timestamptz),
  nrr_private.provider_usage(text, timestamptz), nrr_private.sms_plan_limit_guard(), nrr_private.reply_unclaim(uuid, text), nrr_private.followups_on_suppression(),
  nrr_private.followups_on_booking(), nrr_private.alert_admins(text, text, text, text, text), nrr_private.alert_on_device_check(), nrr_private.alert_on_campaign_failure()
  from public, anon, authenticated;
-- Service functions: callable with the integration secret only (checked inside); not by browsers' anon role.
revoke all on function public.nrr_inbound_set_provider_ids(text, uuid, text, text, text, text), public.nrr_inbound_set_detailed_classification(text, uuid, text, text),
  public.nrr_sms_record_presend(text, text, uuid, jsonb), public.nrr_reply_dispatch_begin(text, uuid, uuid, text),
  public.nrr_reply_dispatch_finish(text, uuid, text, text, text, text, text, text), public.nrr_reply_delivery_event(text, text, text, text),
  public.nrr_worker_begin(text, text, uuid, text, int), public.nrr_worker_end(text, text, uuid, uuid, text, jsonb, text), public.nrr_followup_service_due(text, int),
  public.nrr_followup_service_pending(text, int), public.nrr_followup_dispatch_begin(text, uuid, text), public.nrr_followup_dispatch_finish(text, uuid, text, text, text),
  public.nrr_atlas_assist_context(text, uuid, text), public.nrr_handover_delivery_finish(text, uuid, text, text, text), public.nrr_alert_push_batch(text, int),
  public.nrr_alert_push_results(text, jsonb), public.nrr_alert_queue_daily_summary(text) from public;
grant execute on function public.nrr_inbound_set_provider_ids(text, uuid, text, text, text, text), public.nrr_inbound_set_detailed_classification(text, uuid, text, text),
  public.nrr_sms_record_presend(text, text, uuid, jsonb), public.nrr_reply_dispatch_begin(text, uuid, uuid, text),
  public.nrr_reply_dispatch_finish(text, uuid, text, text, text, text, text, text), public.nrr_reply_delivery_event(text, text, text, text),
  public.nrr_worker_begin(text, text, uuid, text, int), public.nrr_worker_end(text, text, uuid, uuid, text, jsonb, text), public.nrr_followup_service_due(text, int),
  public.nrr_followup_service_pending(text, int), public.nrr_followup_dispatch_begin(text, uuid, text), public.nrr_followup_dispatch_finish(text, uuid, text, text, text),
  public.nrr_atlas_assist_context(text, uuid, text), public.nrr_handover_delivery_finish(text, uuid, text, text, text), public.nrr_alert_push_batch(text, int),
  public.nrr_alert_push_results(text, jsonb), public.nrr_alert_queue_daily_summary(text) to anon, authenticated;
revoke all on function public.nrr_integration_set_pause(text, boolean, text), public.nrr_integration_record_check(text, boolean, text), public.nrr_sms_presend_state(text),
  public.nrr_provider_set_limits(text, int, int, int, boolean, text), public.nrr_provider_usage(text), public.nrr_reply_reconcile(uuid, text, text),
  public.nrr_atlas_assist_begin(uuid, uuid, jsonb, text, int), public.nrr_atlas_assist_update(uuid, text, text, jsonb), public.nrr_client_set_handover_destination(uuid, text, boolean),
  public.nrr_handover_delivery_begin(uuid, uuid), public.nrr_handover_delivery_reconcile(uuid, text, text) from public, anon;
grant execute on function public.nrr_integration_set_pause(text, boolean, text), public.nrr_integration_record_check(text, boolean, text), public.nrr_sms_presend_state(text),
  public.nrr_provider_set_limits(text, int, int, int, boolean, text), public.nrr_provider_usage(text), public.nrr_reply_reconcile(uuid, text, text),
  public.nrr_atlas_assist_begin(uuid, uuid, jsonb, text, int), public.nrr_atlas_assist_update(uuid, text, text, jsonb), public.nrr_client_set_handover_destination(uuid, text, boolean),
  public.nrr_handover_delivery_begin(uuid, uuid), public.nrr_handover_delivery_reconcile(uuid, text, text) to authenticated;
