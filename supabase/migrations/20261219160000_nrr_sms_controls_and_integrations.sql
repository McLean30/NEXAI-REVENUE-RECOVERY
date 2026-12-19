-- =============================================================================
-- Revenue Recovery: SMS controls, limits, reconciliation, scheduling, NRR 08
-- contract and Atlas execution tracking (corrections after the Make review).
--
-- STATUS: prepared and tested locally only. NOT applied to any shared database.
--
--   * nrr_sms_controls        global sending pause and emergency shutdown (owner/admin).
--   * nrr_sms_devices.daily_limit  per-device daily limit, enforced atomically with
--                             the per-client limit; reserved (prepared/submitted)
--                             and uncertain submissions count against both.
--   * Live batches need a fresh (<=10 min) "pre_send" availability check that says
--     online + sending available. Stale/unknown health never authorises sending.
--   * Quiet hours (Europe/London) enforced in the database for live batches.
--   * nrr_inbound_sms: the exact NRR 08 fields; the server's own opt-out decision
--     is stored separately from what Make reported.
--   * nrr_sms_provider_results + nrr_sms_reconcile_batch: NRR 07 per-recipient
--     results are matched by (batch, customer, number) — never by order.
--     Partial acceptance, failures and unknown outcomes are kept apart;
--     acceptance is never delivery.
--   * nrr_sms_schedules: persistent scheduled jobs (cancel, pause, resume) that
--     re-validate approval when claimed. No automatic executor is enabled.
--   * nrr_atlas_runs: one Make scenario execution per Atlas request, so a
--     timeout never causes a second execution.
-- ROLLBACK: supabase/rollbacks/20261219160000_nrr_sms_controls_and_integrations.rollback.sql
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Global controls
-- -----------------------------------------------------------------------------
create table public.nrr_sms_controls (
  id                  int primary key default 1 check (id = 1),
  sending_paused      boolean not null default false,
  paused_reason       text check (char_length(paused_reason) <= 300),
  emergency_shutdown  boolean not null default false,
  shutdown_reason     text check (char_length(shutdown_reason) <= 300),
  shutdown_at         timestamptz,
  updated_by          uuid,
  updated_at          timestamptz not null default now(),
  constraint nrr_sms_controls_reasons check ((not sending_paused or paused_reason is not null) and (not emergency_shutdown or shutdown_reason is not null))
);
insert into public.nrr_sms_controls (id) values (1);
revoke all on table public.nrr_sms_controls from anon, authenticated;
grant select, update on table public.nrr_sms_controls to authenticated;
alter table public.nrr_sms_controls enable row level security;
create policy "nrr sms controls read" on public.nrr_sms_controls for select to authenticated using (nrr_private.current_staff_role() is not null);
create policy "nrr sms controls admin" on public.nrr_sms_controls for update to authenticated using (nrr_private.is_admin()) with check (nrr_private.is_admin());

create function nrr_private.guard_sms_controls() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.updated_by := auth.uid();
  new.updated_at := now();
  new.shutdown_at := case when new.emergency_shutdown and not old.emergency_shutdown then now() when new.emergency_shutdown then old.shutdown_at end;
  if not new.sending_paused then new.paused_reason := null; end if;
  if not new.emergency_shutdown then new.shutdown_reason := null; end if;
  perform nrr_private.audit(null, 'sms_device', 'controls', 'sms_controls_changed',
    format('SMS controls: paused=%s, emergency shutdown=%s.', new.sending_paused, new.emergency_shutdown),
    jsonb_build_object('paused', new.sending_paused, 'shutdown', new.emergency_shutdown, 'reason', coalesce(new.shutdown_reason, new.paused_reason)));
  return new;
end;
$$;
create trigger nrr_sms_controls_guard before update on public.nrr_sms_controls for each row execute function nrr_private.guard_sms_controls();

alter table public.nrr_sms_devices add column daily_limit int not null default 200 check (daily_limit between 1 and 2000);

-- Usage today (Europe/London), counting reserved and uncertain submissions.
create function nrr_private.sms_day_start() returns timestamptz language sql stable set search_path = '' as $$
  select date_trunc('day', now() at time zone 'Europe/London') at time zone 'Europe/London';
$$;
create function nrr_private.sms_used_today_client(p_client uuid) returns int language sql stable set search_path = '' as $$
  select count(*)::int from public.nrr_sms_messages m join public.nrr_sms_batches b on b.id = m.batch_id
  where m.client_id = p_client and not b.simulation and b.prepared_at >= nrr_private.sms_day_start()
    and b.status in ('prepared', 'submitted', 'accepted', 'partially_accepted', 'uncertain');
$$;
create function nrr_private.sms_used_today_device(p_device uuid) returns int language sql stable set search_path = '' as $$
  select count(*)::int from public.nrr_sms_messages m join public.nrr_sms_batches b on b.id = m.batch_id
  where b.device_id = p_device and not b.simulation and b.prepared_at >= nrr_private.sms_day_start()
    and b.status in ('prepared', 'submitted', 'accepted', 'partially_accepted', 'uncertain');
$$;

/** True only for a fresh, explicit pre-send check reporting online + sending available + not critical. */
create function nrr_private.sms_device_available(p_device uuid) returns boolean language sql stable set search_path = '' as $$
  select coalesce((
    select k.online is true and k.sending_available is true
       and coalesce(k.connectivity, 'unknown') in ('wifi', 'mobile')
       and (k.battery_percent is null or k.battery_percent > 10 or k.charging is true)
       and coalesce(k.failed_last_hour, 0) < 5
    from public.nrr_sms_device_checks k
    where k.device_id = p_device and k.check_kind = 'pre_send' and k.observed_at >= now() - interval '10 minutes' and k.observed_at <= now() + interval '1 minute'
    order by k.observed_at desc limit 1), false);
$$;

create function nrr_private.in_quiet_hours(p_start int, p_end int) returns boolean language sql stable set search_path = '' as $$
  select case when p_start = p_end then false
              when p_start > p_end then extract(hour from now() at time zone 'Europe/London') >= p_start or extract(hour from now() at time zone 'Europe/London') < p_end
              else extract(hour from now() at time zone 'Europe/London') between p_start and p_end - 1 end;
$$;

-- -----------------------------------------------------------------------------
-- Batches: partial acceptance; provider results kept separately (never by order)
-- -----------------------------------------------------------------------------
alter table public.nrr_sms_batches drop constraint nrr_sms_batches_status_check;
alter table public.nrr_sms_batches add constraint nrr_sms_batches_status_check
  check (status in ('prepared', 'submitted', 'simulated', 'accepted', 'partially_accepted', 'rejected', 'disabled', 'failed', 'uncertain'));
alter table public.nrr_sms_batches add column schedule_id uuid;

create table public.nrr_sms_provider_results (
  id                   bigint generated always as identity primary key,
  batch_id             uuid not null references public.nrr_sms_batches (id) on delete cascade,
  client_id            uuid not null,
  message_id           uuid references public.nrr_sms_messages (id) on delete set null,
  claimed_customer_id  text check (char_length(claimed_customer_id) <= 100),
  claimed_phone        text check (char_length(claimed_phone) <= 40),
  provider_message_id  text check (char_length(provider_message_id) <= 200),
  provider_status      text not null check (char_length(provider_status) <= 40),
  match_status         text not null check (match_status in ('matched', 'unmatched', 'conflict', 'duplicate')),
  received_at          timestamptz not null default now()
);
create index nrr_sms_provider_results_batch_idx on public.nrr_sms_provider_results (batch_id);
revoke all on table public.nrr_sms_provider_results from anon, authenticated;
grant select on table public.nrr_sms_provider_results to authenticated;
alter table public.nrr_sms_provider_results enable row level security;
create policy "nrr sms provider results view" on public.nrr_sms_provider_results for select to authenticated using (nrr_private.can_view_client(client_id));

-- -----------------------------------------------------------------------------
-- Prepare one batch (replaces 20261219130000). Atomic per-device and per-client
-- limits: both rows are locked in a fixed order, so concurrent batches queue and
-- can never exceed either limit together.
-- -----------------------------------------------------------------------------
drop function public.nrr_sms_prepare_batch(uuid, uuid, text, jsonb, int, int, text, boolean);
create function public.nrr_sms_prepare_batch(p_sms_campaign_id uuid, p_request_id uuid, p_fingerprint text, p_bodies jsonb,
  p_batch_size int, p_daily_limit int, p_device_ref text, p_simulation boolean, p_schedule_id uuid default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  c public.nrr_sms_campaigns; s public.nrr_sms_settings; b public.nrr_sms_batches; dev public.nrr_sms_devices; ctl public.nrr_sms_controls;
  v_client_room int; v_device_room int; v_size int; v_no int; v_count int;
begin
  select * into b from public.nrr_sms_batches where request_id = p_request_id;
  if b.id is not null then
    if b.sms_campaign_id <> p_sms_campaign_id then raise exception 'Request id already used' using errcode = 'P0001'; end if;
    return jsonb_build_object('batch_id', b.id, 'repeat', true, 'status', b.status, 'messages',
      (select coalesce(jsonb_agg(jsonb_build_object('customer_id', m.contact_id, 'phone_number', m.phone_e164, 'message', m.body) order by m.created_at), '[]')
       from public.nrr_sms_messages m where m.batch_id = b.id));
  end if;
  select * into ctl from public.nrr_sms_controls where id = 1;
  if ctl.emergency_shutdown then raise exception 'SMS emergency shutdown is on: %', ctl.shutdown_reason using errcode = 'P0001'; end if;
  if not p_simulation and ctl.sending_paused then raise exception 'SMS sending is paused: %', ctl.paused_reason using errcode = 'P0001'; end if;

  -- Lock order: device, then client settings, then campaign.
  select * into dev from public.nrr_sms_devices where device_ref = p_device_ref;
  if not p_simulation then
    if dev.id is null or not dev.authorised or dev.paused then raise exception 'The SMS device is not authorised or is paused' using errcode = 'P0001'; end if;
    perform 1 from public.nrr_sms_devices where id = dev.id for update;
    if not nrr_private.sms_device_available(dev.id) then
      raise exception 'No fresh availability check from the SMS phone (online, sending available, within 10 minutes). Run an availability check first.' using errcode = 'P0001';
    end if;
  end if;
  select * into c from public.nrr_sms_campaigns where id = p_sms_campaign_id;
  if c.id is null then raise exception 'SMS campaign not found' using errcode = 'P0002'; end if;
  if not nrr_private.can_manage_client(c.client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
  insert into public.nrr_sms_settings (client_id) values (c.client_id) on conflict (client_id) do nothing;
  select * into s from public.nrr_sms_settings where client_id = c.client_id for update;
  select * into c from public.nrr_sms_campaigns where id = p_sms_campaign_id for update;
  if c.approved_fingerprint is null or c.approved_fingerprint <> p_fingerprint then
    raise exception 'The campaign is not approved in its current form' using errcode = 'P0001';
  end if;
  if c.state not in ('approval', 'preparing', 'queued', 'sending') then raise exception 'The campaign is %', c.state using errcode = 'P0001'; end if;
  if exists (select 1 from public.nrr_sms_batches x where x.sms_campaign_id = c.id and x.status in ('uncertain', 'prepared', 'submitted')) then
    raise exception 'An earlier batch has not been resolved. Reconcile it before preparing another.' using errcode = 'P0001';
  end if;
  if not p_simulation then
    if not s.sms_enabled then raise exception 'SMS is not enabled for this client' using errcode = 'P0001'; end if;
    if nrr_private.in_quiet_hours(s.quiet_start_hour, s.quiet_end_hour) then
      raise exception 'No texts are sent between %:00 and %:00 (UK time)', s.quiet_start_hour, s.quiet_end_hour using errcode = 'P0001';
    end if;
  end if;
  v_client_room := case when p_simulation then 100 else least(s.daily_limit, p_daily_limit) - nrr_private.sms_used_today_client(c.client_id) end;
  v_device_room := case when p_simulation then 100 else dev.daily_limit - nrr_private.sms_used_today_device(dev.id) end;
  if v_client_room <= 0 then raise exception 'The daily SMS limit for this client has been reached' using errcode = 'P0001'; end if;
  if v_device_room <= 0 then raise exception 'The daily SMS limit for this phone has been reached' using errcode = 'P0001'; end if;
  v_size := least(p_batch_size, c.batch_size, s.batch_size, v_client_room, v_device_room, 100);
  select coalesce(max(batch_no), 0) + 1 into v_no from public.nrr_sms_batches where sms_campaign_id = c.id;

  insert into public.nrr_sms_batches (client_id, sms_campaign_id, request_id, batch_no, device_id, simulation, recipient_count, prepared_by, schedule_id)
  values (c.client_id, c.id, p_request_id, v_no, dev.id, p_simulation, v_size, auth.uid(), p_schedule_id) returning * into b;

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

/**
 * Record NRR 07's answer for a batch (replaces 20261219130000). Per-recipient
 * results are matched by (customer_id, phone) within THIS batch. A recipient
 * without a matching result is "uncertain". Acceptance is never delivery.
 */
drop function public.nrr_sms_record_submission(uuid, text, text, int);
create function public.nrr_sms_record_submission(p_batch_id uuid, p_outcome text, p_note text, p_accepted int, p_results jsonb default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  b public.nrr_sms_batches; r jsonb; m public.nrr_sms_messages; v_status text; v_match text; v_seen uuid[] := '{}';
  v_acc int := 0; v_fail int := 0; v_unknown int := 0; v_final text;
begin
  select * into b from public.nrr_sms_batches where id = p_batch_id for update;
  if b.id is null then raise exception 'Batch not found' using errcode = 'P0002'; end if;
  if not nrr_private.can_manage_client(b.client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
  if p_outcome not in ('simulated', 'accepted', 'partially_accepted', 'rejected', 'disabled', 'failed', 'uncertain') then raise exception 'Invalid outcome' using errcode = '22023'; end if;
  if b.status not in ('prepared', 'submitted') then return jsonb_build_object('status', b.status, 'unchanged', true); end if;
  if p_results is not null and jsonb_typeof(p_results) <> 'array' then raise exception 'Invalid results' using errcode = '22023'; end if;

  if p_outcome in ('rejected', 'disabled', 'failed') and coalesce(jsonb_array_length(p_results), 0) = 0 then
    -- Refused before sending: release the recipients so a corrected run can include them.
    update public.nrr_sms_batches set status = p_outcome, response_note = left(p_note, 300), accepted_count = 0,
      submitted_at = coalesce(submitted_at, now()), resolved_at = now() where id = b.id;
    delete from public.nrr_sms_messages where batch_id = b.id;
    update public.nrr_sms_campaigns set state = 'failed' where id = b.sms_campaign_id;
    return jsonb_build_object('status', p_outcome);
  end if;

  if p_outcome = 'simulated' then
    update public.nrr_sms_messages set status = 'simulated', status_at = now() where batch_id = b.id;
    v_final := 'simulated';
  else
    -- Whole batch accepted with no per-recipient list: only when the accepted count covers every recipient.
    if coalesce(jsonb_array_length(p_results), 0) = 0 and p_outcome = 'accepted' and p_accepted = b.recipient_count then
      update public.nrr_sms_messages set status = 'accepted', status_at = now() where batch_id = b.id and status = 'queued';
      select coalesce(array_agg(id), '{}') into v_seen from public.nrr_sms_messages where batch_id = b.id;
    end if;
    for r in select * from jsonb_array_elements(coalesce(p_results, '[]')) loop
      select * into m from public.nrr_sms_messages
      where batch_id = b.id and contact_id::text = (r ->> 'customer_id') and phone_e164 = (r ->> 'phone_number');
      v_status := lower(coalesce(r ->> 'status', 'unknown'));
      if m.id is null then v_match := 'unmatched';
      elsif m.id = any(v_seen) then v_match := 'duplicate';
      elsif m.provider_message_id is not null and r ->> 'provider_message_id' is not null and m.provider_message_id <> r ->> 'provider_message_id' then v_match := 'conflict';
      else v_match := 'matched'; end if;
      insert into public.nrr_sms_provider_results (batch_id, client_id, message_id, claimed_customer_id, claimed_phone, provider_message_id, provider_status, match_status)
      values (b.id, b.client_id, m.id, left(r ->> 'customer_id', 100), left(r ->> 'phone_number', 40), left(r ->> 'provider_message_id', 200), left(v_status, 40), v_match);
      if v_match = 'matched' then
        v_seen := v_seen || m.id;
        update public.nrr_sms_messages set
          status = case when v_status in ('accepted', 'queued', 'sent') then 'accepted' when v_status in ('rejected', 'invalid') then 'rejected'
                        when v_status in ('failed', 'error') then 'failed' else 'uncertain' end,
          provider_message_id = case when v_status in ('accepted', 'queued', 'sent') then coalesce(provider_message_id, left(r ->> 'provider_message_id', 200)) else provider_message_id end,
          status_at = now()
        where id = m.id;
      elsif v_match = 'conflict' then
        update public.nrr_sms_messages set status = 'uncertain', status_at = now() where id = m.id;
        v_seen := v_seen || m.id;
      end if;
    end loop;
    -- No (usable) result for a recipient: it may or may not have been sent.
    update public.nrr_sms_messages set status = 'uncertain', status_at = now() where batch_id = b.id and not (id = any(v_seen)) and status in ('queued');
    select count(*) filter (where status = 'accepted'), count(*) filter (where status in ('failed', 'rejected')), count(*) filter (where status = 'uncertain')
      into v_acc, v_fail, v_unknown from public.nrr_sms_messages where batch_id = b.id;
    v_final := case when v_unknown > 0 then 'uncertain' when v_acc > 0 and v_fail > 0 then 'partially_accepted' when v_acc > 0 then 'accepted' else 'failed' end;
    if p_outcome = 'uncertain' then v_final := 'uncertain'; end if;
  end if;

  update public.nrr_sms_batches set status = v_final, response_note = left(p_note, 300), accepted_count = case when v_final = 'simulated' then p_accepted else v_acc end,
    submitted_at = coalesce(submitted_at, now()), resolved_at = case when v_final = 'uncertain' then null else now() end
  where id = b.id;
  update public.nrr_sms_campaigns set state = case when v_final = 'uncertain' then 'uncertain' when v_final = 'failed' then 'failed' else 'sending' end,
    paused_reason = case when v_final = 'uncertain' then 'Some recipients have no confirmed result from the SMS gateway. Check the phone before doing anything else.' else paused_reason end
  where id = b.sms_campaign_id;
  return jsonb_build_object('status', v_final, 'accepted', v_acc, 'failed', v_fail, 'uncertain', v_unknown);
end;
$$;

/** Owner/admin: after checking the phone, record what really happened to an uncertain batch's recipients. */
create function public.nrr_sms_resolve_uncertain(p_batch_id uuid, p_resolution jsonb, p_note text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare b public.nrr_sms_batches; r jsonb; v_left int;
begin
  if not nrr_private.is_admin() then raise exception 'Only an owner or admin can reconcile an uncertain batch' using errcode = '42501'; end if;
  if char_length(btrim(coalesce(p_note, ''))) < 10 then raise exception 'Explain how this was checked (at least 10 characters)' using errcode = 'P0001'; end if;
  select * into b from public.nrr_sms_batches where id = p_batch_id for update;
  if b.id is null or b.status <> 'uncertain' then raise exception 'This batch is not uncertain' using errcode = 'P0001'; end if;
  for r in select * from jsonb_array_elements(p_resolution) loop
    if (r ->> 'status') not in ('sent_confirmed', 'not_sent') then raise exception 'Invalid resolution' using errcode = '22023'; end if;
    update public.nrr_sms_messages set status = case r ->> 'status' when 'sent_confirmed' then 'sent' else 'failed' end, status_at = now()
    where id = (r ->> 'message_id')::uuid and batch_id = b.id and status = 'uncertain';
  end loop;
  select count(*) into v_left from public.nrr_sms_messages where batch_id = b.id and status = 'uncertain';
  if v_left = 0 then
    update public.nrr_sms_batches set status = 'partially_accepted', resolved_at = now(), response_note = left('Reconciled: ' || p_note, 300) where id = b.id;
    update public.nrr_sms_campaigns set state = 'paused', paused_reason = 'Reconciled after an uncertain batch. Review before continuing.' where id = b.sms_campaign_id and state = 'uncertain';
  end if;
  perform nrr_private.audit(b.client_id, 'sms_campaign', b.sms_campaign_id::text, 'sms_batch_reconciled', 'An uncertain SMS batch was reconciled by an administrator.', jsonb_build_object('batch_id', b.id, 'remaining', v_left));
  return jsonb_build_object('remaining_uncertain', v_left);
end;
$$;

-- -----------------------------------------------------------------------------
-- NRR 08 incoming SMS: exact Make fields; the server's own opt-out decision.
-- -----------------------------------------------------------------------------
alter table public.nrr_inbound_sms
  add column event_id                 text check (char_length(event_id) <= 200),
  add column provider                 text check (char_length(provider) <= 40),
  add column event_type               text check (char_length(event_type) <= 60),
  add column source_event_type        text check (char_length(source_event_type) <= 60),
  add column source_sms_id            text check (char_length(source_sms_id) <= 200),
  add column provider_message_id      text check (char_length(provider_message_id) <= 200),
  add column source_idempotency_key   text check (char_length(source_idempotency_key) <= 300),
  add column webhook_subscription_id  text check (char_length(webhook_subscription_id) <= 200),
  add column source_opt_out           jsonb check (source_opt_out is null or jsonb_typeof(source_opt_out) = 'object');
comment on column public.nrr_inbound_sms.opt_out is 'Server decision (independent of Make''s flags in source_opt_out).';

drop function public.nrr_sms_capture_inbound(text, jsonb);
create function public.nrr_sms_capture_inbound(p_secret text, p_message jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_sender text := p_message ->> 'sender'; v_received timestamptz := (p_message ->> 'received_at')::timestamptz;
  dev public.nrr_sms_devices; v_clients uuid[]; v_camp uuid; v_contact uuid; v_id uuid; v_opt text := coalesce(p_message ->> 'opt_out', 'none');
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
  -- The client comes ONLY from our own outbound history to this number from this device.
  select array_agg(distinct m.client_id) into v_clients
  from public.nrr_sms_messages m join public.nrr_sms_batches b on b.id = m.batch_id
  where m.phone_e164 = v_sender and b.device_id = dev.id and not b.simulation
    and m.status not in ('rejected')
    and m.created_at between v_received - interval '30 days' and v_received + interval '1 minute';
  if v_clients is null then return jsonb_build_object('status', 'not_a_reply'); end if;
  if cardinality(v_clients) = 1 then
    select m.sms_campaign_id, m.contact_id into v_camp, v_contact from public.nrr_sms_messages m
    where m.phone_e164 = v_sender and m.client_id = v_clients[1] order by m.created_at desc limit 1;
  end if;
  insert into public.nrr_inbound_sms (message_key, device_id, client_id, sms_campaign_id, contact_id, sender_e164, body, received_at, match_status,
    candidate_client_ids, opt_out, safety_emergency, automation_allowed, event_id, provider, event_type, source_event_type, source_sms_id,
    provider_message_id, source_idempotency_key, webhook_subscription_id, source_opt_out)
  values (p_message ->> 'message_key', dev.id, case when cardinality(v_clients) = 1 then v_clients[1] end, v_camp, v_contact,
    v_sender, p_message ->> 'body', v_received, case when cardinality(v_clients) = 1 then 'matched' else 'ambiguous' end, v_clients, v_opt, v_safety,
    cardinality(v_clients) = 1 and v_opt = 'none' and not v_safety,
    left(p_message ->> 'event_id', 200), left(p_message ->> 'provider', 40), left(p_message ->> 'event_type', 60), left(p_message ->> 'source_event_type', 60),
    left(p_message ->> 'source_sms_id', 200), left(p_message ->> 'provider_message_id', 200), left(p_message ->> 'source_idempotency_key', 300),
    left(p_message ->> 'webhook_subscription_id', 200), case when jsonb_typeof(p_message -> 'source_opt_out') = 'object' then p_message -> 'source_opt_out' end)
  returning id into v_id;
  if cardinality(v_clients) = 1 then
    update public.nrr_contacts set followups_stopped = true, followups_stopped_reason = 'Customer replied by SMS.',
      last_sms_response_at = greatest(coalesce(last_sms_response_at, v_received), v_received)
      where id = v_contact and client_id = v_clients[1];
    if v_opt = 'clear' then
      insert into public.nrr_contact_suppressions (client_id, channel, phone_e164, reason, source, notes)
      values (v_clients[1], 'sms', v_sender, 'unsubscribed', 'manual', 'Customer replied STOP by SMS.')
      on conflict (client_id, phone_e164) where lifted_at is null and phone_e164 is not null do nothing;
      update public.nrr_contacts set sms_eligibility_status = 'ineligible' where id = v_contact and client_id = v_clients[1];
    elsif v_opt = 'ambiguous' then
      update public.nrr_contacts set sms_eligibility_status = 'pending_review' where id = v_contact and client_id = v_clients[1] and sms_eligibility_status <> 'ineligible';
    end if;
    return jsonb_build_object('status', 'captured', 'id', v_id, 'matched', true, 'safety_emergency', v_safety, 'opt_out', v_opt);
  end if;
  return jsonb_build_object('status', 'captured', 'id', v_id, 'matched', false, 'safety_emergency', v_safety, 'opt_out', v_opt);
end;
$$;

-- -----------------------------------------------------------------------------
-- Scheduled jobs (no automatic executor is enabled)
-- -----------------------------------------------------------------------------
create table public.nrr_sms_schedules (
  id                    uuid primary key default gen_random_uuid(),
  client_id             uuid not null,
  sms_campaign_id       uuid not null,
  run_at                timestamptz not null,
  status                text not null default 'scheduled' check (status in ('scheduled', 'paused', 'running', 'completed', 'cancelled', 'skipped', 'failed')),
  approved_fingerprint  text not null check (approved_fingerprint ~ '^[0-9a-f]{64}$'),
  attempts              int not null default 0 check (attempts between 0 and 50),
  last_result           jsonb check (last_result is null or jsonb_typeof(last_result) = 'object'),
  claimed_at            timestamptz,
  created_by            uuid,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  foreign key (sms_campaign_id, client_id) references public.nrr_sms_campaigns (id, client_id) on delete cascade
);
-- At most one live schedule per campaign: no duplicate jobs.
create unique index nrr_sms_schedules_one_active_idx on public.nrr_sms_schedules (sms_campaign_id) where status in ('scheduled', 'paused', 'running');
create index nrr_sms_schedules_due_idx on public.nrr_sms_schedules (run_at) where status = 'scheduled';
revoke all on table public.nrr_sms_schedules from anon, authenticated;
grant select on table public.nrr_sms_schedules to authenticated;
alter table public.nrr_sms_schedules enable row level security;
create policy "nrr sms schedules view" on public.nrr_sms_schedules for select to authenticated using (nrr_private.can_view_client(client_id));

create function public.nrr_sms_schedule_campaign(p_sms_campaign_id uuid, p_run_at timestamptz)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare c public.nrr_sms_campaigns; v_id uuid;
begin
  select * into c from public.nrr_sms_campaigns where id = p_sms_campaign_id for update;
  if c.id is null then raise exception 'SMS campaign not found' using errcode = 'P0002'; end if;
  if not nrr_private.can_manage_client(c.client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
  if c.approved_fingerprint is null then raise exception 'Approve the campaign before scheduling it' using errcode = 'P0001'; end if;
  if p_run_at < now() + interval '5 minutes' or p_run_at > now() + interval '90 days' then
    raise exception 'Choose a time between 5 minutes and 90 days from now' using errcode = 'P0001';
  end if;
  insert into public.nrr_sms_schedules (client_id, sms_campaign_id, run_at, approved_fingerprint, created_by)
  values (c.client_id, c.id, p_run_at, c.approved_fingerprint, auth.uid()) returning id into v_id;
  perform nrr_private.audit(c.client_id, 'sms_campaign', c.id::text, 'sms_scheduled', format('SMS campaign scheduled for %s.', p_run_at), jsonb_build_object('schedule_id', v_id));
  return v_id;
exception when unique_violation then
  raise exception 'This campaign already has a schedule. Cancel it first.' using errcode = 'P0001';
end;
$$;

create function public.nrr_sms_set_schedule_status(p_schedule_id uuid, p_action text)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare sc public.nrr_sms_schedules; v_new text;
begin
  select * into sc from public.nrr_sms_schedules where id = p_schedule_id for update;
  if sc.id is null then raise exception 'Schedule not found' using errcode = 'P0002'; end if;
  if not nrr_private.can_manage_client(sc.client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
  v_new := case
    when p_action = 'cancel' and sc.status in ('scheduled', 'paused') then 'cancelled'
    when p_action = 'pause' and sc.status = 'scheduled' then 'paused'
    when p_action = 'resume' and sc.status = 'paused' then 'scheduled' end;
  if v_new is null then raise exception 'A % schedule can''t be %ed', sc.status, p_action using errcode = 'P0001'; end if;
  if v_new = 'scheduled' and sc.run_at < now() then raise exception 'The scheduled time has passed. Cancel and schedule again.' using errcode = 'P0001'; end if;
  update public.nrr_sms_schedules set status = v_new, updated_at = now() where id = sc.id;
  return v_new;
end;
$$;

/**
 * Claim a due job for execution (the executor then runs the normal batch path,
 * which re-checks eligibility, suppression, device health and limits). Skips,
 * without running, a job whose campaign approval changed since scheduling.
 */
create function public.nrr_sms_claim_schedule(p_schedule_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare sc public.nrr_sms_schedules; c public.nrr_sms_campaigns;
begin
  select * into sc from public.nrr_sms_schedules where id = p_schedule_id for update skip locked;
  if sc.id is null then return jsonb_build_object('claimed', false, 'reason', 'busy_or_missing'); end if;
  if not nrr_private.can_manage_client(sc.client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
  if sc.status <> 'scheduled' or sc.run_at > now() then return jsonb_build_object('claimed', false, 'reason', 'not_due'); end if;
  select * into c from public.nrr_sms_campaigns where id = sc.sms_campaign_id;
  if c.approved_fingerprint is distinct from sc.approved_fingerprint then
    update public.nrr_sms_schedules set status = 'skipped', last_result = jsonb_build_object('reason', 'approval_changed'), updated_at = now() where id = sc.id;
    return jsonb_build_object('claimed', false, 'reason', 'approval_changed');
  end if;
  if c.state not in ('approval', 'queued', 'sending') then
    update public.nrr_sms_schedules set status = 'skipped', last_result = jsonb_build_object('reason', 'campaign_' || c.state), updated_at = now() where id = sc.id;
    return jsonb_build_object('claimed', false, 'reason', 'campaign_' || c.state);
  end if;
  update public.nrr_sms_schedules set status = 'running', claimed_at = now(), attempts = attempts + 1, updated_at = now() where id = sc.id;
  return jsonb_build_object('claimed', true, 'sms_campaign_id', sc.sms_campaign_id, 'fingerprint', sc.approved_fingerprint);
end;
$$;

create function public.nrr_sms_finish_schedule(p_schedule_id uuid, p_status text, p_result jsonb)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare sc public.nrr_sms_schedules;
begin
  select * into sc from public.nrr_sms_schedules where id = p_schedule_id for update;
  if sc.id is null or sc.status <> 'running' then raise exception 'Schedule is not running' using errcode = 'P0001'; end if;
  if not nrr_private.can_manage_client(sc.client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
  if p_status not in ('completed', 'failed', 'scheduled') then raise exception 'Invalid status' using errcode = '22023'; end if;
  update public.nrr_sms_schedules set status = p_status, last_result = p_result, updated_at = now(),
    run_at = case when p_status = 'scheduled' then greatest(run_at, now() + interval '5 minutes') else run_at end
  where id = sc.id;
end;
$$;

-- -----------------------------------------------------------------------------
-- Atlas: one Make scenario execution per request (no duplicates on timeout)
-- -----------------------------------------------------------------------------
create table public.nrr_atlas_runs (
  request_id       uuid primary key,
  conversation_id  uuid not null references public.nrr_atlas_conversations (id) on delete cascade,
  operator_id      uuid not null,
  client_id        uuid,
  scenario_id      bigint not null check (scenario_id > 0),
  execution_id     text unique check (execution_id ~ '^[A-Za-z0-9_-]{8,100}$'),
  status           text not null default 'starting' check (status in ('starting', 'pending', 'completed', 'failed', 'uncertain')),
  error            jsonb check (error is null or jsonb_typeof(error) = 'object'),
  started_at       timestamptz not null default now(),
  last_polled_at   timestamptz,
  finished_at      timestamptz
);
-- One unfinished run per conversation at a time.
create unique index nrr_atlas_runs_one_active_idx on public.nrr_atlas_runs (conversation_id) where status in ('starting', 'pending');
revoke all on table public.nrr_atlas_runs from anon, authenticated;
grant select, insert, update on table public.nrr_atlas_runs to authenticated;
alter table public.nrr_atlas_runs enable row level security;
create policy "nrr atlas own runs" on public.nrr_atlas_runs for all to authenticated
  using (operator_id = auth.uid() and exists (select 1 from public.nrr_atlas_conversations c where c.id = conversation_id and c.operator_id = auth.uid()))
  with check (operator_id = auth.uid() and exists (select 1 from public.nrr_atlas_conversations c where c.id = conversation_id and c.operator_id = auth.uid()));

create function nrr_private.guard_atlas_run() returns trigger
language plpgsql security definer set search_path = '' as $$
declare conv public.nrr_atlas_conversations;
begin
  if tg_op = 'INSERT' then
    select * into conv from public.nrr_atlas_conversations where id = new.conversation_id;
    new.client_id := conv.client_id;
    new.operator_id := coalesce(auth.uid(), new.operator_id);
    new.status := 'starting';
    new.started_at := now();
    return new;
  end if;
  new.request_id := old.request_id; new.conversation_id := old.conversation_id; new.operator_id := old.operator_id;
  new.client_id := old.client_id; new.scenario_id := old.scenario_id; new.started_at := old.started_at;
  if old.execution_id is not null and new.execution_id is distinct from old.execution_id then
    raise exception 'An Atlas run''s execution can''t change' using errcode = 'P0001';
  end if;
  if old.status in ('completed', 'failed') and new.status <> old.status then
    raise exception 'A finished Atlas run can''t change' using errcode = 'P0001';
  end if;
  if new.status in ('completed', 'failed') and old.status not in ('completed', 'failed') then new.finished_at := now(); end if;
  return new;
end;
$$;
create trigger nrr_atlas_runs_guard before insert or update on public.nrr_atlas_runs for each row execute function nrr_private.guard_atlas_run();

-- -----------------------------------------------------------------------------
-- Grants
-- -----------------------------------------------------------------------------
revoke all on function nrr_private.guard_sms_controls(), nrr_private.sms_day_start(), nrr_private.sms_used_today_client(uuid),
  nrr_private.sms_used_today_device(uuid), nrr_private.sms_device_available(uuid), nrr_private.in_quiet_hours(int, int),
  nrr_private.guard_atlas_run() from public, anon, authenticated;
revoke all on function public.nrr_sms_prepare_batch(uuid, uuid, text, jsonb, int, int, text, boolean, uuid),
  public.nrr_sms_record_submission(uuid, text, text, int, jsonb), public.nrr_sms_resolve_uncertain(uuid, jsonb, text),
  public.nrr_sms_capture_inbound(text, jsonb), public.nrr_sms_schedule_campaign(uuid, timestamptz),
  public.nrr_sms_set_schedule_status(uuid, text), public.nrr_sms_claim_schedule(uuid), public.nrr_sms_finish_schedule(uuid, text, jsonb)
  from public, anon;
grant execute on function public.nrr_sms_prepare_batch(uuid, uuid, text, jsonb, int, int, text, boolean, uuid),
  public.nrr_sms_record_submission(uuid, text, text, int, jsonb), public.nrr_sms_resolve_uncertain(uuid, jsonb, text),
  public.nrr_sms_schedule_campaign(uuid, timestamptz), public.nrr_sms_set_schedule_status(uuid, text),
  public.nrr_sms_claim_schedule(uuid), public.nrr_sms_finish_schedule(uuid, text, jsonb)
  to authenticated;
-- Machine capture stays ungranted until scripts/db/activate-sms-ingest.sql is run.
revoke all on function public.nrr_sms_capture_inbound(text, jsonb) from authenticated;

-- Atlas entity already in the audit list; client deletion: schedules and provider results cascade
-- with their campaign/batch rows, Atlas runs cascade with conversations.

-- -----------------------------------------------------------------------------
-- Atlas specialist tools (NRR 10's four tools → /api/atlas/*).
-- When an operator asks Atlas, the server stores the request's aggregate facts
-- (already limited by that operator's Row Level Security) and the sha256 of a
-- random single-request token. Make's tools present the token; this function
-- returns ONLY that request's snapshot, for 15 minutes, while the run is
-- unfinished. Secret-gated and NOT granted to anon (activation is separate).
-- -----------------------------------------------------------------------------
alter table public.nrr_atlas_runs
  add column facts jsonb check (facts is null or (jsonb_typeof(facts) = 'object' and pg_column_size(facts) <= 65536)),
  add column tool_token_sha256 text check (tool_token_sha256 is null or tool_token_sha256 ~ '^[0-9a-f]{64}$');

create table nrr_private.atlas_tool_config (
  id             int primary key default 1 check (id = 1),
  secret_sha256  text check (secret_sha256 is null or secret_sha256 ~ '^[0-9a-f]{64}$'),
  enabled        boolean not null default false,
  updated_at     timestamptz not null default now()
);
insert into nrr_private.atlas_tool_config (id) values (1);
revoke all on table nrr_private.atlas_tool_config from public, anon, authenticated;

create function public.nrr_atlas_tool_facts(p_secret text, p_request_id uuid, p_token text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare cfg nrr_private.atlas_tool_config; r public.nrr_atlas_runs;
begin
  select * into cfg from nrr_private.atlas_tool_config where id = 1;
  if cfg.secret_sha256 is null or not cfg.enabled or p_secret is null or length(p_secret) < 32
     or encode(sha256(convert_to(p_secret, 'UTF8')), 'hex') <> cfg.secret_sha256 then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  select * into r from public.nrr_atlas_runs where request_id = p_request_id;
  if r.request_id is null or r.tool_token_sha256 is null or p_token is null or length(p_token) < 32
     or encode(sha256(convert_to(p_token, 'UTF8')), 'hex') <> r.tool_token_sha256 then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if r.status not in ('starting', 'pending') or r.started_at < now() - interval '15 minutes' then
    raise exception 'This Atlas request has expired' using errcode = '42501';
  end if;
  return jsonb_build_object('request_id', r.request_id, 'client_id', r.client_id, 'facts', r.facts);
end;
$$;
revoke all on function public.nrr_atlas_tool_facts(text, uuid, text) from public, anon, authenticated;
