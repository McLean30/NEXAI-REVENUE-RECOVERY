-- =============================================================================
-- SMS gateway availability that matches the phone's own heartbeat (January 2027).
--
-- Root cause fixed: live SMS needed the phone's own last heartbeat to be at most
-- 10 minutes old, but Textbee phones report every 30 minutes (Textbee's default).
-- A connected, working phone was therefore refused for most of every half hour.
-- Textbee's dashboard "Online" is not a live connection test either: it is the
-- same lastHeartbeat, counted as online for max(65, 2 x interval + 5) minutes.
--
-- One classifier now serves SMS campaigns, individual SMS replies and SMS
-- follow-ups (nrr_private.sms_gateway_state), with four outcomes:
--   ready      - connected and ready to send (the only one that allows a send)
--   restricted - connected, but something stops sending (gateway off in the app,
--                SMS permission revoked, no delivery route, account disconnected,
--                battery critical, repeated failures, NRR pause/shutdown)
--   offline    - the phone or Textbee reports it offline, or it hasn't been seen
--                for longer than Textbee's own offline limit
--   unknown    - no fresh check, simulated check, incomplete or contradictory
--                answer, or a heartbeat that is overdue but not yet offline
--
-- Connectivity evidence must be recent relative to the phone's REPORTED interval:
--   interval + 15 minutes (Textbee's own grace), for intervals of 1-60 minutes.
-- Without a reported interval the previous strict 10-minute rule applies, so an
-- NRR 09C that hasn't been updated behaves exactly as before.
-- Independent evidence also counts: a text the phone forwarded (inbound SMS) or a
-- delivery report for a text it sent, both recorded by NRR already (no polling).
-- Being registered, enabled or "online" in the past never counts on its own.
--
-- Unchanged: authorisation, consent, suppression, quiet hours, daily limits,
-- approvals, emergency stops (and now also the SMS emergency shutdown for replies
-- and follow-ups), the 10-minute freshness of the check itself, duplicates.
-- Rollback: supabase/rollbacks/20270105120000_nrr_sms_gateway_availability.rollback.sql
-- =============================================================================

insert into nrr_private.replaced_functions (migration, signature, definition)
select '20270105120000', p.oid::regprocedure::text, pg_get_functiondef(p.oid)
from pg_proc p where p.oid in (
  'nrr_private.presend_state(uuid, timestamptz)'::regprocedure,
  'nrr_private.sms_device_available(uuid)'::regprocedure,
  'public.nrr_sms_record_presend(text, text, uuid, jsonb)'::regprocedure)
on conflict (migration, signature) do nothing;

-- -----------------------------------------------------------------------------
-- 1. What Textbee reports about the phone at the time of a pre-send check
-- -----------------------------------------------------------------------------
alter table public.nrr_sms_device_checks
  add column if not exists heartbeat_interval_minutes integer check (heartbeat_interval_minutes is null or heartbeat_interval_minutes between 1 and 1440),
  add column if not exists heartbeat_enabled boolean,
  add column if not exists gateway_enabled boolean,
  add column if not exists sms_permission boolean,
  add column if not exists delivery_mode text check (delivery_mode is null or delivery_mode in ('push', 'poll', 'none')),
  add column if not exists account_connected boolean,
  add column if not exists provider_offline boolean,
  add column if not exists power_save boolean;
comment on column public.nrr_sms_device_checks.heartbeat_interval_minutes is
  'Textbee heartbeatIntervalMinutes at the check. Sets how recent the phone''s last heartbeat must be (interval + 15 minutes, for 1-60).';

-- -----------------------------------------------------------------------------
-- 2. The classifier
-- -----------------------------------------------------------------------------
/** Is the SMS phone ready to send now? One answer for campaigns, replies and follow-ups. */
create function nrr_private.sms_gateway_state(p_device uuid, p_now timestamptz default now()) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare dev public.nrr_sms_devices; ctl public.nrr_sms_controls; k public.nrr_sms_device_checks;
  v_age numeric; v_interval int; v_window int; v_offline int; v_inbound timestamptz; v_delivery timestamptz; v_evidence timestamptz; v_source text;
  v_seen_age numeric; v_can_send boolean; v_warn text[] := '{}'; b jsonb;
begin
  select * into dev from public.nrr_sms_devices where id = p_device;
  if dev.id is null or not dev.authorised then
    return jsonb_build_object('ok', false, 'state', 'restricted', 'code', 'not_authorised', 'reason', 'The SMS phone is not authorised in NRR (SMS Health: Authorise).');
  end if;
  if dev.paused then
    return jsonb_build_object('ok', false, 'state', 'restricted', 'code', 'paused', 'reason', coalesce('The SMS phone is paused in NRR: ' || dev.paused_reason, 'The SMS phone is paused in NRR.'));
  end if;
  select * into ctl from public.nrr_sms_controls order by id limit 1;
  if ctl.emergency_shutdown then
    return jsonb_build_object('ok', false, 'state', 'restricted', 'code', 'emergency_shutdown', 'reason', coalesce('SMS emergency shutdown is on: ' || ctl.shutdown_reason, 'SMS emergency shutdown is on.'));
  end if;
  if ctl.sending_paused then
    return jsonb_build_object('ok', false, 'state', 'restricted', 'code', 'sending_paused', 'reason', coalesce('SMS sending is paused: ' || ctl.paused_reason, 'SMS sending is paused.'));
  end if;

  select * into k from public.nrr_sms_device_checks where device_id = p_device and check_kind = 'pre_send' order by observed_at desc, id desc limit 1;
  if k.id is null then
    return jsonb_build_object('ok', false, 'state', 'unknown', 'code', 'no_check', 'reason', 'No pre-send check (NRR 09C) has been recorded for this phone. Run "Recheck phone".');
  end if;
  v_age := extract(epoch from p_now - k.observed_at) / 60;
  b := jsonb_build_object('checked_at', k.observed_at, 'age_minutes', round(v_age), 'last_seen', k.last_seen, 'heartbeat_interval_minutes', k.heartbeat_interval_minutes);
  -- The check itself is a cheap on-demand read of Textbee: it must be recent.
  if v_age > 10 then
    return b || jsonb_build_object('ok', false, 'state', 'unknown', 'code', 'stale_check',
      'reason', format('The last pre-send check was %s minutes ago; live sending needs one from the last 10 minutes. Run "Recheck phone".', round(v_age)));
  end if;
  if v_age < -2 then
    return b || jsonb_build_object('ok', false, 'state', 'unknown', 'code', 'inconsistent', 'reason', 'The pre-send check is dated in the future. Run "Recheck phone".');
  end if;
  if k.simulation_mode is true then
    return b || jsonb_build_object('ok', false, 'state', 'unknown', 'code', 'simulated', 'reason', 'NRR 09C answered in simulation mode, which never authorises a live send.');
  end if;
  if k.simulation_mode is null then
    return b || jsonb_build_object('ok', false, 'state', 'unknown', 'code', 'not_live_check',
      'reason', 'The last check didn''t confirm it was a live NRR 09C run (simulation_mode false). Run "Recheck phone".');
  end if;

  -- How recent connectivity evidence must be: the phone's reported heartbeat interval plus Textbee's own 15-minute
  -- grace, or the strict 10 minutes when no usable interval was reported (or heartbeats are off).
  v_interval := case when k.heartbeat_enabled is distinct from false and k.heartbeat_interval_minutes between 1 and 60 then k.heartbeat_interval_minutes end;
  v_window := coalesce(v_interval + 15, 10);
  v_offline := greatest(65, 2 * coalesce(v_interval, 30) + 5);   -- Textbee's dashboard: offline after this long
  -- Independent evidence the phone was working, recorded by NRR itself: a text it forwarded, or a delivery report for one it sent.
  select max(least(i.received_at, i.captured_at)) into v_inbound from public.nrr_inbound_sms i
   where i.device_id = p_device and coalesce(i.provider, '') !~* 'simul' and i.received_at <= p_now + interval '2 minutes';
  select max(e.occurred_at) into v_delivery from public.nrr_sms_delivery_events e
    join public.nrr_sms_messages m on m.id = e.message_id join public.nrr_sms_batches bt on bt.id = m.batch_id
   where bt.device_id = p_device and not bt.simulation and e.status in ('sent', 'delivered') and e.occurred_at <= p_now + interval '2 minutes';
  v_evidence := greatest(case when k.last_seen <= p_now + interval '2 minutes' then k.last_seen end, v_inbound, v_delivery);
  v_source := case when v_evidence is null then null when v_evidence = k.last_seen then 'heartbeat' when v_evidence = v_inbound then 'inbound_sms' else 'delivery_report' end;
  v_seen_age := extract(epoch from p_now - v_evidence) / 60;
  b := b || jsonb_build_object('evidence_at', v_evidence, 'evidence_source', v_source, 'evidence_age_minutes', round(v_seen_age),
    'window_minutes', v_window, 'offline_after_minutes', v_offline);

  -- Reported offline (by NRR 09C, the network, or Textbee's own offline alert).
  if k.online is false or k.connectivity = 'none' or k.provider_offline is true then
    if v_seen_age is not null and v_seen_age <= v_window then
      return b || jsonb_build_object('ok', false, 'state', 'unknown', 'code', 'contradictory',
        'reason', 'The check reports the phone offline, but it was seen recently. Run "Recheck phone" in a few minutes.');
    end if;
    return b || jsonb_build_object('ok', false, 'state', 'offline', 'code', 'offline',
      'reason', 'The SMS phone is offline. Open the Textbee app on the phone and check its connection, then run "Recheck phone".');
  end if;
  -- Without the phone's own heartbeat, only recent independent evidence can show it is connected.
  if v_evidence is null or (k.last_seen is null and v_seen_age > v_window) then
    return b || jsonb_build_object('ok', false, 'state', 'unknown', 'code', 'no_heartbeat', 'reason', 'NRR 09C gave no last heartbeat for the phone, so its connection is unknown.');
  end if;
  if v_seen_age > v_offline then
    if k.online is true then
      return b || jsonb_build_object('ok', false, 'state', 'unknown', 'code', 'contradictory',
        'reason', format('The check says "online", but the phone hasn''t reported for %s minutes. Open the Textbee app, then run "Recheck phone".', round(v_seen_age)));
    end if;
    return b || jsonb_build_object('ok', false, 'state', 'offline', 'code', 'not_seen',
      'reason', format('The SMS phone hasn''t reported for %s minutes (Textbee counts it offline after %s). Open the Textbee app on the phone, then run "Recheck phone".', round(v_seen_age), v_offline));
  end if;
  if v_seen_age > v_window then
    return b || jsonb_build_object('ok', false, 'state', 'unknown', 'code', 'stale_heartbeat',
      'reason', case when v_interval is null
        then format('The phone last reported %s minutes ago. Without its heartbeat interval from NRR 09C, live sending needs one from the last 10 minutes. Open the Textbee app (or add heartbeat_interval_minutes to NRR 09C), then run "Recheck phone".', round(v_seen_age))
        else format('The phone''s heartbeat is overdue: last seen %s minutes ago, expected every %s minutes. Open the Textbee app on the phone, then run "Recheck phone".', round(v_seen_age), v_interval) end);
  end if;

  -- Connected. Anything that stops it sending?
  if k.gateway_enabled is false then
    return b || jsonb_build_object('ok', false, 'state', 'restricted', 'code', 'gateway_disabled', 'reason', 'The gateway is turned off in the Textbee app on the phone. Turn it on, then run "Recheck phone".');
  end if;
  if k.account_connected is false then
    return b || jsonb_build_object('ok', false, 'state', 'restricted', 'code', 'disconnected', 'reason', 'The phone is disconnected from the Textbee account (key revoked or disconnected in the dashboard).');
  end if;
  if k.sms_permission is false then
    return b || jsonb_build_object('ok', false, 'state', 'restricted', 'code', 'sms_permission', 'reason', 'The Textbee app doesn''t have permission to send SMS on the phone. Grant it in Android settings, then run "Recheck phone".');
  end if;
  if k.delivery_mode = 'none' then
    return b || jsonb_build_object('ok', false, 'state', 'restricted', 'code', 'no_delivery_route', 'reason', 'Textbee has no working way to reach the phone (no push token, no polling). Open the Textbee app on the phone.');
  end if;
  if k.battery_percent is not null and k.battery_percent <= 10 and k.charging is not true then
    return b || jsonb_build_object('ok', false, 'state', 'restricted', 'code', 'low_battery', 'reason', format('The phone''s battery is critically low (%s%%) and not charging.', k.battery_percent));
  end if;
  if coalesce(k.failed_last_hour, 0) >= 5 then
    return b || jsonb_build_object('ok', false, 'state', 'restricted', 'code', 'failures', 'reason', format('%s texts failed on the phone in the last hour.', k.failed_last_hour));
  end if;
  if k.sending_available is false then
    return b || jsonb_build_object('ok', false, 'state', 'restricted', 'code', 'unavailable', 'reason', 'NRR 09C reports the phone can''t send right now.');
  end if;
  if k.health_status is not null and k.health_status not in ('healthy', 'ok', 'online') then
    return b || jsonb_build_object('ok', false, 'state', 'restricted', 'code', 'unhealthy', 'reason', format('NRR 09C reports the phone''s health as "%s".', k.health_status));
  end if;
  -- Positive evidence it can send: NRR 09C says so, or Textbee's own fields do (gateway on, permission not revoked, a delivery route).
  v_can_send := k.sending_available is true or (k.gateway_enabled is true and k.delivery_mode in ('push', 'poll'));
  if not v_can_send then
    return b || jsonb_build_object('ok', false, 'state', 'unknown', 'code', 'incomplete', 'reason', 'NRR 09C didn''t say whether the phone can send (sending_available, or enabled and delivery_mode).');
  end if;

  if k.battery_percent is not null and k.battery_percent <= 25 and k.charging is not true then v_warn := v_warn || format('Battery low (%s%%) and not charging.', k.battery_percent); end if;
  if k.power_save is true then v_warn := v_warn || 'Power saving is on: texts may go out more slowly.'::text; end if;
  if v_source <> 'heartbeat' then v_warn := v_warn || format('Confirmed by a recent %s rather than a heartbeat.', case v_source when 'inbound_sms' then 'forwarded text' else 'delivery report' end); end if;
  return b || jsonb_build_object('ok', true, 'state', 'ready', 'code', 'ok', 'warnings', to_jsonb(v_warn));
end;
$$;
revoke all on function nrr_private.sms_gateway_state(uuid, timestamptz) from public, anon, authenticated;

-- The existing entry points now give the same answer everywhere (replies, follow-ups, campaign batches, the dashboard).
create or replace function nrr_private.presend_state(p_device uuid, p_now timestamptz default now()) returns jsonb
language sql stable security definer set search_path = '' as $$
  select nrr_private.sms_gateway_state(p_device, p_now);
$$;

create or replace function nrr_private.sms_device_available(p_device uuid) returns boolean
language sql stable set search_path = '' as $$
  select coalesce((nrr_private.sms_gateway_state(p_device, now()) ->> 'ok')::boolean, false);
$$;

-- -----------------------------------------------------------------------------
-- 3. Record an NRR 09C answer with Textbee's own fields
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.nrr_sms_record_presend(p_secret text, p_device_ref text, p_request_id uuid, p_result jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare dev public.nrr_sms_devices; v_checked timestamptz; v_seen timestamptz; v_int int; v_batt int; v_conn text; v_mode text;
begin
  perform nrr_private.check_integration_secret(p_secret);
  select * into dev from public.nrr_sms_devices where device_ref = p_device_ref;
  if dev.id is null then return jsonb_build_object('ok', false, 'state', 'unknown', 'code', 'unknown_device', 'reason', 'This device is not registered in NRR.'); end if;
  if jsonb_typeof(p_result) <> 'object' then raise exception 'invalid result' using errcode = '22023'; end if;
  -- An answer about another phone, or for another kind of check, is inconsistent and never stored as evidence.
  if coalesce(p_result ->> 'device_id', '') <> p_device_ref or coalesce(p_result ->> 'check_kind', '') <> 'pre_send' then
    return jsonb_build_object('ok', false, 'state', 'unknown', 'code', 'inconsistent', 'reason', 'NRR 09C answered for a different device or check type. Nothing was recorded.');
  end if;
  begin v_checked := (p_result ->> 'checked_at')::timestamptz; exception when others then v_checked := null; end;
  begin v_seen := (p_result ->> 'last_seen')::timestamptz; exception when others then v_seen := null; end;
  if v_checked is null or v_checked > now() + interval '2 minutes' then
    return jsonb_build_object('ok', false, 'state', 'unknown', 'code', 'inconsistent', 'reason', 'NRR 09C gave no valid check time. Nothing was recorded.');
  end if;
  -- Textbee's own fields (optional): out-of-range or malformed values are ignored, never guessed.
  v_int := case when jsonb_typeof(p_result -> 'heartbeat_interval_minutes') = 'number' and (p_result ->> 'heartbeat_interval_minutes')::numeric between 1 and 1440
                then (p_result ->> 'heartbeat_interval_minutes')::numeric::int end;
  v_batt := case when jsonb_typeof(p_result -> 'battery_percent') = 'number' and (p_result ->> 'battery_percent')::numeric between 0 and 100
                 then round((p_result ->> 'battery_percent')::numeric)::int end;
  v_conn := case when p_result ->> 'connectivity' in ('wifi', 'mobile', 'none') then p_result ->> 'connectivity' end;
  v_mode := case when p_result ->> 'delivery_mode' in ('push', 'poll', 'none') then p_result ->> 'delivery_mode' end;
  insert into public.nrr_sms_device_checks (device_id, event_key, observed_at, online, sending_available, check_kind, simulation_mode, health_status, last_seen, request_id, scenario_id,
    heartbeat_interval_minutes, heartbeat_enabled, gateway_enabled, sms_permission, delivery_mode, account_connected, provider_offline, power_save, battery_percent, charging, connectivity)
  values (dev.id, 'presend:' || p_request_id, v_checked,
    case jsonb_typeof(p_result -> 'online') when 'boolean' then (p_result ->> 'online')::boolean end,
    case jsonb_typeof(p_result -> 'sending_available') when 'boolean' then (p_result ->> 'sending_available')::boolean end,
    'pre_send', case jsonb_typeof(p_result -> 'simulation_mode') when 'boolean' then (p_result ->> 'simulation_mode')::boolean end,
    left(lower(p_result ->> 'health_status'), 40), v_seen, p_request_id, 9339212,
    v_int,
    case jsonb_typeof(p_result -> 'heartbeat_enabled') when 'boolean' then (p_result ->> 'heartbeat_enabled')::boolean end,
    case jsonb_typeof(p_result -> 'gateway_enabled') when 'boolean' then (p_result ->> 'gateway_enabled')::boolean end,
    case jsonb_typeof(p_result -> 'sms_permission') when 'boolean' then (p_result ->> 'sms_permission')::boolean end,
    v_mode,
    case jsonb_typeof(p_result -> 'account_connected') when 'boolean' then (p_result ->> 'account_connected')::boolean end,
    case jsonb_typeof(p_result -> 'provider_offline') when 'boolean' then (p_result ->> 'provider_offline')::boolean end,
    case jsonb_typeof(p_result -> 'power_save') when 'boolean' then (p_result ->> 'power_save')::boolean end,
    v_batt,
    case jsonb_typeof(p_result -> 'charging') when 'boolean' then (p_result ->> 'charging')::boolean end,
    coalesce(v_conn, 'unknown'))
  on conflict (event_key) do nothing;
  return nrr_private.presend_state(dev.id, now());
end;
$function$;

-- -----------------------------------------------------------------------------
-- 4. Server reads (secret-gated): does this send need a fresh check first?
-- -----------------------------------------------------------------------------
/** The phone's current state, for the server to decide whether to run NRR 09C once before an SMS. */
create function public.nrr_sms_service_gateway_state(p_secret text, p_device_ref text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v uuid;
begin
  perform nrr_private.check_integration_secret(p_secret);
  select id into v from public.nrr_sms_devices where device_ref = p_device_ref;
  if v is null then return jsonb_build_object('ok', false, 'state', 'unknown', 'code', 'unknown_device', 'reason', 'No SMS phone is registered with that id.'); end if;
  return nrr_private.sms_gateway_state(v, now());
end;
$$;

/** The channel of a queued reply or a claimed follow-up step (so a phone check runs only before a text). */
create function public.nrr_service_send_channel(p_secret text, p_kind text, p_id uuid) returns text
language plpgsql stable security definer set search_path = '' as $$
begin
  perform nrr_private.check_integration_secret(p_secret);
  return case p_kind
    when 'reply' then (select channel from public.nrr_reply_drafts where id = p_id)
    when 'followup' then (select channel from public.nrr_followup_attempts where id = p_id) end;
end;
$$;

revoke all on function public.nrr_sms_service_gateway_state(text, text) from public, anon, authenticated;
revoke all on function public.nrr_service_send_channel(text, text, uuid) from public, anon, authenticated;
grant execute on function public.nrr_sms_service_gateway_state(text, text) to service_role;
grant execute on function public.nrr_service_send_channel(text, text, uuid) to service_role;
-- The server adapters' role gets them exactly when it already has the pre-send recorder (activated), never otherwise.
do $g$ begin
  if has_function_privilege('anon', 'public.nrr_sms_record_presend(text, text, uuid, jsonb)', 'execute') then
    grant execute on function public.nrr_sms_service_gateway_state(text, text) to anon;
    grant execute on function public.nrr_service_send_channel(text, text, uuid) to anon;
  end if;
end $g$;
