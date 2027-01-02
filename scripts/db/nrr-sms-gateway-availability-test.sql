-- =============================================================================
-- SMS gateway availability (20270105120000): one answer (ready / restricted /
-- offline / unknown) for campaigns, replies and follow-ups, matching the phone's
-- own heartbeat interval. Simulated NRR 09C answers only. Ends with
-- NRR_RLS_REPORT (all rolled back). LOCAL only.
-- =============================================================================
create temp table if not exists t_results (name text, ok boolean, detail text);
grant all on t_results to public;
create or replace function pg_temp.ck(p_name text, p_ok boolean, p_detail text default null) returns void language sql as $$ insert into t_results values (p_name, coalesce(p_ok, false), p_detail); $$;
create or replace function pg_temp.raises(q text, pat text) returns boolean language plpgsql as $$ begin execute q; return false; exception when others then return sqlerrm ~* pat; end $$;
-- A simulated NRR 09C answer: a healthy phone on Textbee's default 30-minute heartbeat, seen p_seen_min minutes ago, then overrides.
create or replace function pg_temp.answer(p_seen_min numeric, p_over jsonb default '{}'::jsonb) returns jsonb language sql as $$
  select jsonb_strip_nulls(jsonb_build_object('device_id', 'ga-phone-01', 'check_kind', 'pre_send', 'checked_at', now(), 'health_status', 'healthy',
    'simulation_mode', false, 'online', true, 'sending_available', true, 'last_seen', now() - make_interval(secs => p_seen_min * 60),
    'heartbeat_interval_minutes', 30, 'heartbeat_enabled', true, 'gateway_enabled', true, 'sms_permission', true, 'delivery_mode', 'push',
    'account_connected', true, 'provider_offline', false, 'battery_percent', 80, 'charging', false, 'connectivity', 'wifi')) || p_over;
$$;

do $test$
declare
  sec text := 'gateway-test-secret-0123456789abcdef';
  dev uuid := gen_random_uuid(); ca uuid := gen_random_uuid(); k1 uuid := gen_random_uuid(); sc uuid; bt uuid; msg uuid; rq uuid;
  j jsonb; n int; passed int; failed int; report text;
begin
  update nrr_private.integration_config set secret_sha256 = encode(sha256(convert_to(sec, 'UTF8')), 'hex');
  insert into public.nrr_sms_devices (id, device_ref, label, authorised) values (dev, 'ga-phone-01', 'Fictional gateway phone', true);
  update public.nrr_sms_controls set emergency_shutdown = false, sending_paused = false;
  update public.nrr_provider_limits set daily_limit = 100000, period_limit = 1000000, period_start_day = 1 where provider = 'textbee';

  -- A. Unavailable provider API: NRR 09C failed, so nothing was recorded. Never "ready" by default.
  j := nrr_private.sms_gateway_state(dev);
  perform pg_temp.ck('no check recorded (provider API unavailable) -> unknown', j ->> 'state' = 'unknown' and j ->> 'code' = 'no_check' and not (j ->> 'ok')::boolean, j::text);
  perform pg_temp.ck('campaign availability agrees (refused)', not nrr_private.sms_device_available(dev));
  insert into public.nrr_sms_devices (device_ref, label, authorised) values ('ga-phone-02', 'Registered only', true);
  insert into public.nrr_sms_device_checks (device_id, event_key, observed_at, online, sending_available, check_kind)
    select id, 'ga-sched-1', now(), true, true, 'scheduled' from public.nrr_sms_devices where device_ref = 'ga-phone-02';
  perform pg_temp.ck('registered + enabled + scheduled "online" alone is never ready',
    nrr_private.sms_gateway_state((select id from public.nrr_sms_devices where device_ref = 'ga-phone-02')) ->> 'code' = 'no_check');
  j := public.nrr_sms_record_presend(sec, 'ga-phone-01', gen_random_uuid(), pg_temp.answer(1) - 'checked_at');
  perform pg_temp.ck('answer without a check time is inconsistent and not stored', j ->> 'code' = 'inconsistent'
    and not exists (select 1 from public.nrr_sms_device_checks where device_id = dev), j::text);
  j := public.nrr_sms_record_presend(sec, 'ga-phone-01', gen_random_uuid(), pg_temp.answer(1, '{"device_id": "other-phone"}'));
  perform pg_temp.ck('answer about another phone is not stored', j ->> 'code' = 'inconsistent' and not exists (select 1 from public.nrr_sms_device_checks where device_id = dev));

  -- B. Healthy device, fresh telemetry.
  j := public.nrr_sms_record_presend(sec, 'ga-phone-01', gen_random_uuid(), pg_temp.answer(1));
  perform pg_temp.ck('healthy fresh telemetry -> ready', j ->> 'state' = 'ready' and (j ->> 'ok')::boolean and j ->> 'evidence_source' = 'heartbeat'
    and (j ->> 'window_minutes')::int = 45 and (j ->> 'offline_after_minutes')::int = 65, j::text);
  perform pg_temp.ck('Textbee fields are stored', exists (select 1 from public.nrr_sms_device_checks where device_id = dev and heartbeat_interval_minutes = 30
    and gateway_enabled and sms_permission and delivery_mode = 'push' and account_connected and not provider_offline and battery_percent = 80 and connectivity = 'wifi'));
  perform pg_temp.ck('campaign availability agrees (ready)', nrr_private.sms_device_available(dev));
  perform pg_temp.ck('presend_state (replies/follow-ups) is the same answer', nrr_private.presend_state(dev) = nrr_private.sms_gateway_state(dev));

  -- C. Connected device on a 30-minute heartbeat: ready for the whole interval + 15 minutes, then unknown, then offline.
  perform public.nrr_sms_record_presend(sec, 'ga-phone-01', gen_random_uuid(), pg_temp.answer(29));
  perform pg_temp.ck('30-minute heartbeat, seen 29 minutes ago -> ready (the old rule refused this)', nrr_private.sms_gateway_state(dev) ->> 'state' = 'ready');
  perform public.nrr_sms_record_presend(sec, 'ga-phone-01', gen_random_uuid(), pg_temp.answer(44));
  perform pg_temp.ck('seen 44 minutes ago (inside interval + 15) -> ready', nrr_private.sms_gateway_state(dev) ->> 'state' = 'ready');
  perform public.nrr_sms_record_presend(sec, 'ga-phone-01', gen_random_uuid(), pg_temp.answer(50, '{"online": null}'));
  j := nrr_private.sms_gateway_state(dev);
  perform pg_temp.ck('heartbeat overdue (50 min, not yet offline) -> unknown', j ->> 'state' = 'unknown' and j ->> 'code' = 'stale_heartbeat' and j ->> 'reason' ~ 'every 30 minutes', j::text);
  perform public.nrr_sms_record_presend(sec, 'ga-phone-01', gen_random_uuid(), pg_temp.answer(70, '{"online": null}'));
  j := nrr_private.sms_gateway_state(dev);
  perform pg_temp.ck('not seen for 70 minutes -> offline', j ->> 'state' = 'offline' and j ->> 'code' = 'not_seen', j::text);
  perform public.nrr_sms_record_presend(sec, 'ga-phone-01', gen_random_uuid(), pg_temp.answer(20) - 'heartbeat_interval_minutes');
  j := nrr_private.sms_gateway_state(dev);
  perform pg_temp.ck('no interval reported -> strict 10-minute rule (unchanged behaviour)', j ->> 'state' = 'unknown' and j ->> 'code' = 'stale_heartbeat' and (j ->> 'window_minutes')::int = 10, j::text);
  perform public.nrr_sms_record_presend(sec, 'ga-phone-01', gen_random_uuid(), pg_temp.answer(20, '{"heartbeat_enabled": false}'));
  perform pg_temp.ck('heartbeats switched off -> strict 10-minute rule', nrr_private.sms_gateway_state(dev) ->> 'window_minutes' = '10');
  perform public.nrr_sms_record_presend(sec, 'ga-phone-01', gen_random_uuid(), pg_temp.answer(20, '{"heartbeat_interval_minutes": 240}'));
  perform pg_temp.ck('implausible interval (240) is not trusted -> strict 10-minute rule', nrr_private.sms_gateway_state(dev) ->> 'window_minutes' = '10');
  perform public.nrr_sms_record_presend(sec, 'ga-phone-01', gen_random_uuid(), pg_temp.answer(20, '{"heartbeat_interval_minutes": "30"}'));
  perform pg_temp.ck('malformed interval (text) is ignored, never guessed', (select heartbeat_interval_minutes from public.nrr_sms_device_checks where device_id = dev order by observed_at desc, id desc limit 1) is null);

  -- D. Stale telemetry, independently verified connectivity (a text the phone forwarded 3 minutes ago).
  perform public.nrr_sms_record_presend(sec, 'ga-phone-01', gen_random_uuid(), pg_temp.answer(55, '{"online": null}'));
  perform pg_temp.ck('stale heartbeat alone -> unknown', nrr_private.sms_gateway_state(dev) ->> 'state' = 'unknown');
  insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status) values (ca, 'Fictional Glazing', 'Glazing', 'Office', 'office@glazing.test', 10, 'active');
  insert into public.nrr_inbound_sms (message_key, device_id, client_id, sender_e164, body, received_at, captured_at, match_status, provider)
  values (encode(sha256('ga-in-1'::bytea), 'hex'), dev, ca, '+447700900901', 'Yes please', now() - interval '3 minutes', now() - interval '2 minutes', 'matched', 'textbee');
  j := nrr_private.sms_gateway_state(dev);
  perform pg_temp.ck('stale heartbeat + forwarded text 3 minutes ago -> ready, with a note', j ->> 'state' = 'ready' and j ->> 'evidence_source' = 'inbound_sms'
    and j -> 'warnings' ->> 0 ~ 'forwarded text', j::text);
  insert into public.nrr_inbound_sms (message_key, device_id, client_id, sender_e164, body, received_at, captured_at, match_status, provider)
  values (encode(sha256('ga-in-2'::bytea), 'hex'), dev, ca, '+447700900902', 'Future', now() + interval '1 hour', now(), 'matched', 'textbee');
  perform pg_temp.ck('an inbound text claiming a future time is not evidence', nrr_private.sms_gateway_state(dev) ->> 'evidence_source' = 'inbound_sms'
    and (nrr_private.sms_gateway_state(dev) ->> 'evidence_age_minutes')::int >= 2);
  update public.nrr_inbound_sms set received_at = now() - interval '5 hours', captured_at = now() - interval '5 hours' where device_id = dev;
  insert into public.nrr_inbound_sms (message_key, device_id, client_id, sender_e164, body, received_at, captured_at, match_status, provider)
  values (encode(sha256('ga-in-3'::bytea), 'hex'), dev, ca, '+447700900903', 'Simulated', now() - interval '1 minute', now(), 'matched', 'simulation');
  perform pg_temp.ck('a simulated inbound text is not evidence', nrr_private.sms_gateway_state(dev) ->> 'state' = 'unknown');
  update public.nrr_inbound_sms set received_at = now() - interval '5 hours', captured_at = now() - interval '5 hours' where device_id = dev;
  -- ... or a delivery report for a live campaign text it sent.
  insert into public.nrr_contacts (id, client_id, email, mobile_e164, first_name) values (k1, ca, 'k1@glazing.test', '+447700900904', 'Kay');
  insert into public.nrr_sms_campaigns (client_id, name, body) values (ca, 'GA', 'Hi STOP') returning id into sc;
  insert into public.nrr_sms_batches (client_id, sms_campaign_id, request_id, batch_no, device_id, simulation, recipient_count) values (ca, sc, gen_random_uuid(), 1, dev, false, 1) returning id into bt;
  insert into public.nrr_sms_messages (client_id, sms_campaign_id, batch_id, contact_id, phone_e164, body) values (ca, sc, bt, k1, '+447700900904', 'Hi STOP') returning id into msg;
  insert into public.nrr_sms_delivery_events (event_key, message_id, client_id, status, occurred_at) values ('ga-dlr-1', msg, ca, 'delivered', now() - interval '4 minutes');
  j := nrr_private.sms_gateway_state(dev);
  perform pg_temp.ck('stale heartbeat + delivery report 4 minutes ago -> ready', j ->> 'state' = 'ready' and j ->> 'evidence_source' = 'delivery_report', j::text);
  update public.nrr_sms_batches set simulation = true where id = bt;
  perform pg_temp.ck('a delivery report from a simulated batch is not evidence', nrr_private.sms_gateway_state(dev) ->> 'state' = 'unknown');

  -- E. Disconnected / offline.
  perform public.nrr_sms_record_presend(sec, 'ga-phone-01', gen_random_uuid(), pg_temp.answer(80, '{"online": false}'));
  perform pg_temp.ck('reported offline, not seen recently -> offline', nrr_private.sms_gateway_state(dev) ->> 'state' = 'offline');
  perform public.nrr_sms_record_presend(sec, 'ga-phone-01', gen_random_uuid(), pg_temp.answer(80, '{"connectivity": "none", "online": null}'));
  perform pg_temp.ck('no network reported -> offline', nrr_private.sms_gateway_state(dev) ->> 'code' = 'offline');
  perform public.nrr_sms_record_presend(sec, 'ga-phone-01', gen_random_uuid(), pg_temp.answer(80, '{"provider_offline": true, "online": null}'));
  perform pg_temp.ck('Textbee offline alert open -> offline', nrr_private.sms_gateway_state(dev) ->> 'state' = 'offline');
  perform public.nrr_sms_record_presend(sec, 'ga-phone-01', gen_random_uuid(), pg_temp.answer(2, '{"account_connected": false}'));
  j := nrr_private.sms_gateway_state(dev);
  perform pg_temp.ck('disconnected from the Textbee account -> restricted', j ->> 'state' = 'restricted' and j ->> 'code' = 'disconnected', j::text);
  perform public.nrr_sms_record_presend(sec, 'ga-phone-01', gen_random_uuid(), pg_temp.answer(2, '{"delivery_mode": "none"}'));
  perform pg_temp.ck('no delivery route (no push token, no polling) -> restricted', nrr_private.sms_gateway_state(dev) ->> 'code' = 'no_delivery_route');

  -- F. Revoked SMS permission; disabled device.
  perform public.nrr_sms_record_presend(sec, 'ga-phone-01', gen_random_uuid(), pg_temp.answer(2, '{"sms_permission": false}'));
  j := nrr_private.sms_gateway_state(dev);
  perform pg_temp.ck('SMS permission revoked -> restricted', j ->> 'state' = 'restricted' and j ->> 'code' = 'sms_permission' and not nrr_private.sms_device_available(dev), j::text);
  perform public.nrr_sms_record_presend(sec, 'ga-phone-01', gen_random_uuid(), pg_temp.answer(2, '{"gateway_enabled": false}'));
  perform pg_temp.ck('gateway disabled in the app -> restricted', nrr_private.sms_gateway_state(dev) ->> 'code' = 'gateway_disabled');
  perform public.nrr_sms_record_presend(sec, 'ga-phone-01', gen_random_uuid(), pg_temp.answer(2));
  update public.nrr_sms_devices set paused = true, paused_reason = 'Owner check' where id = dev;
  perform pg_temp.ck('paused in NRR -> restricted', nrr_private.sms_gateway_state(dev) ->> 'code' = 'paused');
  update public.nrr_sms_devices set paused = false, authorised = false where id = dev;
  perform pg_temp.ck('not authorised in NRR -> restricted, even with perfect telemetry', nrr_private.sms_gateway_state(dev) ->> 'code' = 'not_authorised');
  update public.nrr_sms_devices set authorised = true where id = dev;

  -- G. Battery.
  perform public.nrr_sms_record_presend(sec, 'ga-phone-01', gen_random_uuid(), pg_temp.answer(2, '{"battery_percent": 8}'));
  perform pg_temp.ck('battery 8% not charging -> restricted', nrr_private.sms_gateway_state(dev) ->> 'code' = 'low_battery');
  perform public.nrr_sms_record_presend(sec, 'ga-phone-01', gen_random_uuid(), pg_temp.answer(2, '{"battery_percent": 8, "charging": true}'));
  perform pg_temp.ck('battery 8% but charging -> ready', nrr_private.sms_gateway_state(dev) ->> 'state' = 'ready');
  perform public.nrr_sms_record_presend(sec, 'ga-phone-01', gen_random_uuid(), pg_temp.answer(2, '{"battery_percent": 20, "power_save": true}'));
  j := nrr_private.sms_gateway_state(dev);
  perform pg_temp.ck('battery 20% + power saving -> ready with warnings', j ->> 'state' = 'ready' and jsonb_array_length(j -> 'warnings') = 2, j::text);
  perform public.nrr_sms_record_presend(sec, 'ga-phone-01', gen_random_uuid(), pg_temp.answer(2, '{"battery_percent": 140}'));
  perform pg_temp.ck('impossible battery reading is ignored', (select battery_percent from public.nrr_sms_device_checks where device_id = dev order by observed_at desc, id desc limit 1) is null);

  -- H. Unknown or contradictory.
  perform public.nrr_sms_record_presend(sec, 'ga-phone-01', gen_random_uuid(), pg_temp.answer(90));
  j := nrr_private.sms_gateway_state(dev);
  perform pg_temp.ck('"online" but silent for 90 minutes -> unknown (contradictory), never ready', j ->> 'state' = 'unknown' and j ->> 'code' = 'contradictory', j::text);
  perform public.nrr_sms_record_presend(sec, 'ga-phone-01', gen_random_uuid(), pg_temp.answer(1, '{"online": false}'));
  perform pg_temp.ck('"offline" but seen a minute ago -> unknown (contradictory)', nrr_private.sms_gateway_state(dev) ->> 'code' = 'contradictory');
  perform public.nrr_sms_record_presend(sec, 'ga-phone-01', gen_random_uuid(), pg_temp.answer(1) - 'last_seen');
  perform pg_temp.ck('no last heartbeat -> unknown', nrr_private.sms_gateway_state(dev) ->> 'code' = 'no_heartbeat');
  perform public.nrr_sms_record_presend(sec, 'ga-phone-01', gen_random_uuid(), pg_temp.answer(1, '{"last_seen": "not a date"}'));
  perform pg_temp.ck('unreadable last heartbeat -> unknown', nrr_private.sms_gateway_state(dev) ->> 'code' = 'no_heartbeat');
  perform public.nrr_sms_record_presend(sec, 'ga-phone-01', gen_random_uuid(), pg_temp.answer(1, '{"simulation_mode": true}'));
  perform pg_temp.ck('simulated answer -> unknown', nrr_private.sms_gateway_state(dev) ->> 'code' = 'simulated');
  perform public.nrr_sms_record_presend(sec, 'ga-phone-01', gen_random_uuid(), pg_temp.answer(1) - 'simulation_mode');
  perform pg_temp.ck('answer that does not say it was live -> unknown', nrr_private.sms_gateway_state(dev) ->> 'code' = 'not_live_check');
  perform public.nrr_sms_record_presend(sec, 'ga-phone-01', gen_random_uuid(), pg_temp.answer(1) - 'sending_available' - 'gateway_enabled' - 'delivery_mode');
  perform pg_temp.ck('nothing says it can send -> unknown (incomplete)', nrr_private.sms_gateway_state(dev) ->> 'code' = 'incomplete');
  perform public.nrr_sms_record_presend(sec, 'ga-phone-01', gen_random_uuid(), pg_temp.answer(1) - 'sending_available');
  perform pg_temp.ck('Textbee fields alone (enabled + push) can confirm sending', nrr_private.sms_gateway_state(dev) ->> 'state' = 'ready');
  perform public.nrr_sms_record_presend(sec, 'ga-phone-01', gen_random_uuid(), pg_temp.answer(1, '{"health_status": "degraded"}'));
  perform pg_temp.ck('unrecognised health -> restricted', nrr_private.sms_gateway_state(dev) ->> 'code' = 'unhealthy');
  perform public.nrr_sms_record_presend(sec, 'ga-phone-01', gen_random_uuid(), pg_temp.answer(1));
  update public.nrr_sms_device_checks set observed_at = now() - interval '11 minutes' where device_id = dev;
  perform pg_temp.ck('the check itself is older than 10 minutes -> unknown', nrr_private.sms_gateway_state(dev) ->> 'code' = 'stale_check');

  -- I. Emergency shutdown and pauses: restricted everywhere, even when the phone is perfect.
  perform public.nrr_sms_record_presend(sec, 'ga-phone-01', gen_random_uuid(), pg_temp.answer(1));
  update public.nrr_sms_controls set emergency_shutdown = true, shutdown_reason = 'Test';
  j := nrr_private.sms_gateway_state(dev);
  perform pg_temp.ck('emergency shutdown -> restricted (campaigns, replies, follow-ups)', j ->> 'code' = 'emergency_shutdown' and not nrr_private.sms_device_available(dev)
    and not (nrr_private.presend_state(dev) ->> 'ok')::boolean, j::text);
  update public.nrr_sms_controls set emergency_shutdown = false, sending_paused = true, paused_reason = 'Test';
  perform pg_temp.ck('SMS sending paused -> restricted', nrr_private.sms_gateway_state(dev) ->> 'code' = 'sending_paused');
  update public.nrr_sms_controls set sending_paused = false;
  perform pg_temp.ck('cleared -> ready again', nrr_private.sms_gateway_state(dev) ->> 'state' = 'ready');

  -- J. Duplicates: a repeated NRR 09C answer is stored once.
  rq := gen_random_uuid();
  select count(*) into n from public.nrr_sms_device_checks where device_id = dev;
  perform public.nrr_sms_record_presend(sec, 'ga-phone-01', rq, pg_temp.answer(1));
  perform public.nrr_sms_record_presend(sec, 'ga-phone-01', rq, pg_temp.answer(1, '{"online": false}'));
  perform pg_temp.ck('same request recorded twice -> one row, first answer kept', (select count(*) from public.nrr_sms_device_checks where device_id = dev) = n + 1
    and (select online from public.nrr_sms_device_checks where request_id = rq));

  -- K. Service reads and permissions.
  perform pg_temp.ck('service state needs the integration secret', pg_temp.raises('select public.nrr_sms_service_gateway_state(''wrong-secret-wrong-secret-wrong'', ''ga-phone-01'')', 'not permitted'));
  perform pg_temp.ck('service state matches the classifier', public.nrr_sms_service_gateway_state(sec, 'ga-phone-01') = nrr_private.sms_gateway_state(dev));
  perform pg_temp.ck('unknown phone -> unknown', public.nrr_sms_service_gateway_state(sec, 'nope') ->> 'code' = 'unknown_device');
  perform pg_temp.ck('send channel needs the secret', pg_temp.raises(format('select public.nrr_service_send_channel(''wrong-secret-wrong-secret-wrong'', ''reply'', %L)', gen_random_uuid()), 'not permitted'));
  perform pg_temp.ck('send channel of nothing is null', public.nrr_service_send_channel(sec, 'followup', gen_random_uuid()) is null);
  perform pg_temp.ck('signed-in users cannot call the classifier or the service reads',
    not has_function_privilege('authenticated', 'nrr_private.sms_gateway_state(uuid, timestamptz)', 'execute')
    and not has_function_privilege('authenticated', 'public.nrr_sms_service_gateway_state(text, text)', 'execute')
    and not has_function_privilege('authenticated', 'public.nrr_service_send_channel(text, text, uuid)', 'execute'));
  perform pg_temp.ck('staff dashboard read is unchanged (nrr_sms_presend_state)', has_function_privilege('authenticated', 'public.nrr_sms_presend_state(text)', 'execute'));

  select count(*) filter (where ok), count(*) filter (where not ok), string_agg(case when not ok then name || coalesce(' :: ' || detail, '') end, E'\n')
    into passed, failed, report from t_results;
  raise exception 'NRR_RLS_REPORT passed=% failed=% %', passed, failed, coalesce(replace(report, E'\n', ' | '), '');
end;
$test$;
