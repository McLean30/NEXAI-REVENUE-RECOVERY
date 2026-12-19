-- Rollback for 20261219160000_nrr_sms_controls_and_integrations.sql.
-- Removes controls, schedules, provider results and Atlas runs, the NRR 08 columns
-- and the per-device limit. Then re-run, from 20261219130000_nrr_sms_foundations.sql,
-- the CREATE statements of nrr_sms_prepare_batch, nrr_sms_record_submission and
-- nrr_sms_capture_inbound (and their grants) to restore the earlier versions.
begin;
drop function if exists public.nrr_atlas_tool_facts(text, uuid, text);
drop table if exists nrr_private.atlas_tool_config;
drop table if exists public.nrr_atlas_runs, public.nrr_sms_schedules, public.nrr_sms_provider_results, public.nrr_sms_controls;
drop function if exists public.nrr_sms_prepare_batch(uuid, uuid, text, jsonb, int, int, text, boolean, uuid);
drop function if exists public.nrr_sms_record_submission(uuid, text, text, int, jsonb);
drop function if exists public.nrr_sms_resolve_uncertain(uuid, jsonb, text);
drop function if exists public.nrr_sms_capture_inbound(text, jsonb);
drop function if exists public.nrr_sms_schedule_campaign(uuid, timestamptz), public.nrr_sms_set_schedule_status(uuid, text),
  public.nrr_sms_claim_schedule(uuid), public.nrr_sms_finish_schedule(uuid, text, jsonb);
drop function if exists nrr_private.guard_sms_controls(), nrr_private.guard_atlas_run(), nrr_private.sms_used_today_client(uuid),
  nrr_private.sms_used_today_device(uuid), nrr_private.sms_device_available(uuid), nrr_private.in_quiet_hours(int, int), nrr_private.sms_day_start();
update public.nrr_sms_batches set status = 'accepted' where status = 'partially_accepted';
alter table public.nrr_sms_batches drop constraint nrr_sms_batches_status_check, drop column schedule_id;
alter table public.nrr_sms_batches add constraint nrr_sms_batches_status_check
  check (status in ('prepared', 'submitted', 'simulated', 'accepted', 'rejected', 'disabled', 'failed', 'uncertain'));
alter table public.nrr_sms_devices drop column daily_limit;
alter table public.nrr_inbound_sms drop column event_id, drop column provider, drop column event_type, drop column source_event_type,
  drop column source_sms_id, drop column provider_message_id, drop column source_idempotency_key, drop column webhook_subscription_id,
  drop column source_opt_out;

-- Earlier versions (copied from 20261219130000_nrr_sms_foundations.sql).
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
revoke all on function public.nrr_sms_prepare_batch(uuid, uuid, text, jsonb, int, int, text, boolean), public.nrr_sms_record_submission(uuid, text, text, int),
  public.nrr_sms_capture_inbound(text, jsonb) from public, anon, authenticated;
grant execute on function public.nrr_sms_prepare_batch(uuid, uuid, text, jsonb, int, int, text, boolean), public.nrr_sms_record_submission(uuid, text, text, int) to authenticated;
commit;
