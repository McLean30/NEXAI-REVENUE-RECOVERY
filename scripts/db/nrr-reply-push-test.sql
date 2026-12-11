-- =============================================================================
-- Phone alerts for captured replies: who is alerted, once per message, only for
-- fresh routed replies, device clean-up, and the secret/switch gate. Same
-- safety pattern as the other suites (always rolled back). LOCAL database only.
-- =============================================================================
do $test$
declare
  u_owner uuid := gen_random_uuid(); u_admin uuid := gen_random_uuid(); u_op uuid := gen_random_uuid(); u_gone uuid := gen_random_uuid();
  c1 uuid := gen_random_uuid(); c2 uuid := gen_random_uuid();
  m1 uuid; m2 uuid; m_unrouted uuid; m_old uuid; m_dismissed uuid;
  s1 uuid; s2 uuid; s_off uuid; s_admin uuid; s_op uuid;
  secret text := repeat('s', 40);
  k1 text := repeat('1', 64); k2 text := repeat('2', 64); k3 text := repeat('3', 64); k4 text := repeat('4', 64); k5 text := repeat('5', 64);
  res jsonb; ok boolean; n int; t jsonb; ev uuid;
  p256 text := repeat('B', 87); au text := repeat('a', 22);
  passed int := 0; failed int := 0; report text := '';
begin
  insert into auth.users (id, email, email_confirmed_at) values
    (u_owner, 'rp-owner@nexai.test', now()), (u_admin, 'rp-admin@nexai.test', now()), (u_op, 'rp-op@nexai.test', now()), (u_gone, 'rp-gone@nexai.test', now());
  perform nrr_private.grant_staff('rp-owner@nexai.test', 'owner', 'RP Owner');
  perform nrr_private.grant_staff('rp-admin@nexai.test', 'admin', 'RP Admin');
  perform nrr_private.grant_staff('rp-op@nexai.test', 'operator', 'RP Operator');
  perform nrr_private.grant_staff('rp-gone@nexai.test', 'admin', 'RP Former Admin');
  update public.nrr_staff set is_active = false where user_id = u_gone;
  insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status) values
    (c1, 'RP Plumbing', 'Plumbing', 'Contact', 'contact@rp1.test', 10, 'active'), (c2, 'RP Digital', 'Digital', 'Contact', 'contact@rp2.test', 10, 'active');
  insert into public.nrr_client_access (client_id, user_id, access_level) values (c1, u_op, 'manage');
  -- The admin turned "new customer replies" off.
  insert into public.nrr_notification_preferences (user_id, new_reply) values (u_admin, false);
  insert into public.nrr_push_subscriptions (user_id, endpoint, p256dh, auth_secret, device_label, enabled) values
    (u_owner, 'https://fcm.googleapis.com/fcm/send/rp-owner-phone', p256, au, 'Android phone · Chrome', true) returning id into s1;
  insert into public.nrr_push_subscriptions (user_id, endpoint, p256dh, auth_secret, device_label, enabled) values
    (u_owner, 'https://web.push.apple.com/rp-owner-iphone', p256, au, 'iPhone · Safari', true) returning id into s2;
  insert into public.nrr_push_subscriptions (user_id, endpoint, p256dh, auth_secret, device_label, enabled) values
    (u_owner, 'https://fcm.googleapis.com/fcm/send/rp-owner-old', p256, au, 'Old phone', false) returning id into s_off;
  insert into public.nrr_push_subscriptions (user_id, endpoint, p256dh, auth_secret, device_label, enabled) values
    (u_admin, 'https://fcm.googleapis.com/fcm/send/rp-admin', p256, au, 'Admin phone', true) returning id into s_admin;
  insert into public.nrr_push_subscriptions (user_id, endpoint, p256dh, auth_secret, device_label, enabled) values
    (u_op, 'https://fcm.googleapis.com/fcm/send/rp-op', p256, au, 'Operator phone', true) returning id into s_op;
  insert into public.nrr_push_subscriptions (user_id, endpoint, p256dh, auth_secret, device_label, enabled) values
    (u_gone, 'https://fcm.googleapis.com/fcm/send/rp-gone', p256, au, 'Former admin phone', true);

  insert into public.nrr_inbound_messages (client_id, message_key, provider, received_at, subject, excerpt, redactions, contact_match, campaign_match, status, purge_after)
  values (c1, k1, 'make-gmail', now(), 'Re: Winter service', 'Yes please, call me back on Tuesday.', 0, 'none', 'reference', 'pending_review', now() + interval '30 days') returning id into m1;
  insert into public.nrr_inbound_messages (client_id, message_key, provider, received_at, subject, excerpt, redactions, contact_match, campaign_match, status, purge_after)
  values (c2, k2, 'make-gmail', now(), 'Re: Website', 'Interested', 0, 'none', 'none', 'pending_review', now() + interval '30 days') returning id into m2;
  insert into public.nrr_inbound_messages (client_id, message_key, provider, received_at, subject, excerpt, redactions, contact_match, campaign_match, status, purge_after, routing_warning)
  values (null, k3, 'make-gmail', now(), 'Hello', 'Unrelated', 0, 'none', 'none', 'unmatched', now() + interval '30 days', 'no_route') returning id into m_unrouted;
  insert into public.nrr_inbound_messages (client_id, message_key, provider, received_at, subject, excerpt, redactions, contact_match, campaign_match, status, purge_after)
  values (c1, k4, 'make-gmail', now() - interval '2 days', 'Re: Old', 'Old reply', 0, 'none', 'none', 'analysed', now() + interval '30 days') returning id into m_old;
  update public.nrr_inbound_messages set captured_at = now() - interval '2 days' where id = m_old;
  insert into public.nrr_inbound_messages (client_id, message_key, provider, received_at, subject, excerpt, redactions, contact_match, campaign_match, status, purge_after, dismissed_reason)
  values (c1, k5, 'make-gmail', now(), 'Re: x', 'Spam', 0, 'none', 'none', 'dismissed', now() + interval '30 days', 'Not a reply') returning id into m_dismissed;

  -- 1. Closed until reply capture is activated: no API role may call them.
  execute 'set local role anon';
  begin perform public.nrr_inbound_push_targets(secret, m1, k1); ok := false; exception when insufficient_privilege then ok := true; end;
  execute 'reset role';
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[closed by default]'; end if;
  -- Activation (as scripts/db/activate-reply-tracking.sql).
  update nrr_private.inbound_reply_config set secret_sha256 = encode(sha256(convert_to(secret, 'UTF8')), 'hex'), enabled = true where id = 1;
  grant execute on function public.nrr_inbound_push_targets(text, uuid, text), public.nrr_inbound_push_results(text, jsonb) to anon;
  execute 'set local role anon';

  -- 2. Wrong secret, wrong key: refused.
  begin perform public.nrr_inbound_push_targets(repeat('x', 40), m1, k1); ok := false; exception when insufficient_privilege then ok := true; end;
  begin perform public.nrr_inbound_push_targets(secret, m1, k2); ok := ok and false; exception when no_data_found then ok := ok and true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[secret/key]'; end if;

  -- 3. A fresh routed reply: the owner's two enabled devices only (admin opted out, operator isn't an owner/admin, former admin inactive, turned-off device skipped).
  res := public.nrr_inbound_push_targets(secret, m1, k1);
  select count(*) into n from jsonb_array_elements(res -> 'targets');
  select bool_and((x ->> 'subscription_id')::uuid in (s1, s2)) into ok from jsonb_array_elements(res -> 'targets') x;
  if n = 2 and ok and (res ->> 'recipients')::int = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[recipients ' || res::text || ']'; end if;

  -- 4. Lock-screen text: the client's name only; never the customer or their message. Opens that reply.
  if res ->> 'title' = 'Nexai Revenue Recovery — New Reply' and res ->> 'body' = 'A customer has replied to a campaign for RP Plumbing. Tap to view.'
     and res ->> 'url' = '/replies-leads?inbound=' || m1 and position('call me' in res::text) = 0 and position('Winter' in res::text) = 0 then passed := passed + 1;
  else failed := failed + 1; report := report || ' FAIL[payload]'; end if;

  -- 5. Again (reprocessed email, retry): nothing, so at most one alert per device.
  res := public.nrr_inbound_push_targets(secret, m1, k1);
  if jsonb_array_length(res -> 'targets') = 0 and (res ->> 'recipients')::int = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[duplicate]'; end if;

  -- 6. Unrouted, old (existed before launch) and dismissed messages never alert.
  if public.nrr_inbound_push_targets(secret, m_unrouted, k3) ->> 'status' = 'not_eligible'
     and public.nrr_inbound_push_targets(secret, m_old, k4) ->> 'status' = 'not_eligible'
     and public.nrr_inbound_push_targets(secret, m_dismissed, k5) ->> 'status' = 'not_eligible' then passed := passed + 1;
  else failed := failed + 1; report := report || ' FAIL[ineligible]'; end if;

  -- 7. Results: accepted / expired (removed) / failing (counted, then disabled after 5) / transient (never disabled).
  execute 'reset role';
  select id into ev from public.nrr_notification_events where user_id = u_owner and event_key = 'reply:inbound:' || m1;
  execute 'set local role anon';
  perform public.nrr_inbound_push_results(secret, jsonb_build_array(
    jsonb_build_object('event_id', ev, 'subscription_id', s1, 'outcome', 'accepted'),
    jsonb_build_object('event_id', ev, 'subscription_id', s2, 'outcome', 'gone')));
  execute 'reset role';
  select count(*) into n from public.nrr_push_subscriptions where id = s2;
  select (last_success_at is not null and failure_count = 0) into ok from public.nrr_push_subscriptions where id = s1;
  select ok and status = 'sent' and delivered_count = 1 and failed_count = 1 into ok from public.nrr_notification_events where id = ev;
  if n = 0 and ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[results]'; end if;
  execute 'set local role anon';
  for i in 1..5 loop
    perform public.nrr_inbound_push_results(secret, jsonb_build_array(jsonb_build_object('event_id', ev, 'subscription_id', s1, 'outcome', 'transient')));
  end loop;
  execute 'reset role';
  select enabled and failure_count = 5 into ok from public.nrr_push_subscriptions where id = s1;
  execute 'set local role anon';
  perform public.nrr_inbound_push_results(secret, jsonb_build_array(jsonb_build_object('event_id', ev, 'subscription_id', s1, 'outcome', 'failed')));
  execute 'reset role';
  select ok and not enabled into ok from public.nrr_push_subscriptions where id = s1;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[failure counting]'; end if;

  -- 8. Results can't touch another user's device or a non-reply event.
  execute 'set local role anon';
  res := public.nrr_inbound_push_results(secret, jsonb_build_array(jsonb_build_object('event_id', ev, 'subscription_id', s_op, 'outcome', 'gone')));
  execute 'reset role';
  select count(*) into n from public.nrr_push_subscriptions where id = s_op;
  if n = 1 and (res ->> 'recorded')::int = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[cross-user results]'; end if;

  -- 9. Client access: an admin who can see a client is alerted; nobody is alerted for a client they can't see.
  update public.nrr_notification_preferences set new_reply = true where user_id = u_admin;
  execute 'set local role anon';
  res := public.nrr_inbound_push_targets(secret, m2, k2);
  execute 'reset role';
  select bool_and((x ->> 'subscription_id')::uuid <> s_op) into ok from jsonb_array_elements(res -> 'targets') x;
  if ok and nrr_private.user_can_view_client(u_op, c1) and not nrr_private.user_can_view_client(u_op, c2) and not nrr_private.user_can_view_client(u_gone, c1)
  then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[client access]'; end if;

  -- 10. Switching reply capture off stops alerts immediately.
  update nrr_private.inbound_reply_config set enabled = false where id = 1;
  execute 'set local role anon';
  begin perform public.nrr_inbound_push_targets(secret, m1, k1); ok := false; exception when insufficient_privilege then ok := true; end;
  execute 'reset role';
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[switch off]'; end if;

  -- 11. Signed-in staff can't call the machine functions.
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  begin perform public.nrr_inbound_push_targets(secret, m1, k1); ok := false; exception when insufficient_privilege then ok := true; end;
  execute 'reset role';
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[staff call]'; end if;

  raise exception 'NRR_RLS_REPORT passed=% failed=% %', passed, failed, report;
end
$test$;
