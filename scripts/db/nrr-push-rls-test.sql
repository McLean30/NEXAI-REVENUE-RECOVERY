-- =============================================================================
-- Web Push tables: owner-only access, duplicate-event prevention, guards and
-- audit. One DO block that ALWAYS ends by raising NRR_RLS_REPORT, so every
-- fixture is rolled back. LOCAL database only. Fictional fixtures only.
-- =============================================================================
do $test$
declare
  u_owner uuid := gen_random_uuid(); u_admin uuid := gen_random_uuid(); u_out uuid := gen_random_uuid();
  ep text := 'https://push.example.test/send/abc123';
  k_p256 text := rpad('B', 87, 'x'); k_auth text := rpad('A', 22, 'y');
  sub_id uuid; n int; ok boolean; v_text text; v_uuid uuid;
  passed int := 0; failed int := 0; report text := '';
begin
  insert into auth.users (id, email, email_confirmed_at) values
    (u_owner, 'nrr-push-owner@nexai.test', now()), (u_admin, 'nrr-push-admin@nexai.test', now()), (u_out, 'nrr-push-out@nexai.test', now());
  perform nrr_private.grant_staff('nrr-push-owner@nexai.test', 'owner', 'Push Owner');
  perform nrr_private.grant_staff('nrr-push-admin@nexai.test', 'admin', 'Push Admin');

  -- --------------------------------------------------------------- anonymous: nothing
  perform set_config('request.jwt.claim.sub', '', true);
  execute 'set local role anon';
  foreach v_text in array array['nrr_push_subscriptions', 'nrr_notification_preferences', 'nrr_notification_events'] loop
    begin execute format('select count(*) from public.%I', v_text) into n; ok := false;
    exception when insufficient_privilege then ok := true; end;
    if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[anon reads ' || v_text || ']'; end if;
  end loop;
  execute 'reset role';

  -- --------------------------------------------------------------- owner: own devices
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  insert into public.nrr_push_subscriptions (user_id, endpoint, p256dh, auth_secret, device_label)
  values (u_admin, ep, k_p256, k_auth, 'iPhone') returning id, user_id into sub_id, v_uuid;
  if v_uuid = u_owner then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[user_id forced to the signed-in owner]'; end if;
  select count(*) into n from public.nrr_push_subscriptions;
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[owner reads own device]'; end if;
  -- Re-subscribing the same endpoint replaces the keys (upsert), no duplicate row.
  insert into public.nrr_push_subscriptions (endpoint, p256dh, auth_secret, device_label) values (ep, rpad('C', 87, 'z'), k_auth, 'iPhone')
  on conflict (endpoint) do update set p256dh = excluded.p256dh, enabled = true, failure_count = 0;
  select count(*) into n from public.nrr_push_subscriptions where p256dh like 'C%';
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[expired subscription replaced in place]'; end if;
  update public.nrr_push_subscriptions set enabled = false, disabled_reason = 'Turned off on this device' where id = sub_id;
  select count(*) into n from public.nrr_push_subscriptions where not enabled;
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[device can be disabled]'; end if;
  begin insert into public.nrr_push_subscriptions (endpoint, p256dh, auth_secret) values ('http://insecure.example.test/x', k_p256, k_auth); ok := false;
  exception when check_violation then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[non-https endpoint refused]'; end if;

  -- Preferences
  insert into public.nrr_notification_preferences (interested_lead) values (false);
  select count(*) into n from public.nrr_notification_preferences where user_id = u_owner and not interested_lead and new_reply;
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[owner saves preferences]'; end if;

  -- Events: duplicates prevented, content immutable
  insert into public.nrr_notification_events (event_key, type, title, body, url)
  values ('reply:11111111-1111-4111-8111-111111111111', 'interested_lead', 'Nexai Revenue Recovery', 'New interested lead — tap to review.', '/replies-leads?reply=x');
  begin insert into public.nrr_notification_events (event_key, type, title, body, url)
    values ('reply:11111111-1111-4111-8111-111111111111', 'interested_lead', 'Nexai Revenue Recovery', 'Again', '/'); ok := false;
  exception when unique_violation then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[duplicate event refused]'; end if;
  update public.nrr_notification_events set body = 'changed', url = '/x', status = 'sent', delivered_count = 1;
  select count(*) into n from public.nrr_notification_events where body = 'New interested lead — tap to review.' and status = 'sent' and delivered_count = 1;
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[event text immutable, status updatable]'; end if;
  begin insert into public.nrr_notification_events (event_key, type, title, body, url) values ('test:abc', 'test', 'T', 'B', 'https://evil.example/'); ok := false;
  exception when check_violation then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[external click url refused]'; end if;
  begin insert into public.nrr_notification_events (event_key, type, title, body, url) values ('test:abd', 'test', 'T', 'B', '//evil.example/'); ok := false;
  exception when check_violation then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[protocol-relative url refused]'; end if;
  begin delete from public.nrr_notification_events; get diagnostics n = row_count; ok := n = 0;
  exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[events cannot be deleted]'; end if;
  execute 'reset role';

  -- --------------------------------------------------------------- another staff member (admin): nothing
  perform set_config('request.jwt.claim.sub', u_admin::text, true);
  execute 'set local role authenticated';
  select count(*) into n from public.nrr_push_subscriptions;
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[admin sees owner devices]'; end if;
  select count(*) into n from public.nrr_notification_events;
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[admin sees owner events]'; end if;
  begin insert into public.nrr_push_subscriptions (endpoint, p256dh, auth_secret) values ('https://push.example.test/send/admin', k_p256, k_auth); ok := false;
  exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[non-owner staff registers a device]'; end if;
  update public.nrr_push_subscriptions set enabled = true; get diagnostics n = row_count;
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[admin changes owner device]'; end if;
  delete from public.nrr_push_subscriptions; get diagnostics n = row_count;
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[admin deletes owner device]'; end if;
  execute 'reset role';

  -- --------------------------------------------------------------- signed-up outsider (no staff row): nothing
  perform set_config('request.jwt.claim.sub', u_out::text, true);
  execute 'set local role authenticated';
  select count(*) into n from public.nrr_push_subscriptions;
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[outsider sees devices]'; end if;
  begin insert into public.nrr_notification_events (event_key, type, title, body, url) values ('test:x', 'test', 'T', 'B', '/'); ok := false;
  exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[outsider creates an event]'; end if;
  execute 'reset role';

  -- --------------------------------------------------------------- owner removes a device; audit has no endpoint
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  delete from public.nrr_push_subscriptions where id = sub_id; get diagnostics n = row_count;
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[owner removes own device]'; end if;
  execute 'reset role';
  select count(*) into n from public.nrr_audit_events where entity = 'push_subscription' and action in ('device_added', 'device_disabled', 'device_removed');
  if n = 3 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[device changes audited: ' || n || ']'; end if;
  select count(*) into n from public.nrr_audit_events where (summary || changes::text) like '%push.example.test%' or (summary || changes::text) like '%' || k_auth || '%';
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[audit contains endpoint or keys]'; end if;
  select count(*) into n from public.nrr_audit_events where entity = 'notification_preferences';
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[preference change audited]'; end if;

  raise exception 'NRR_RLS_REPORT passed=% failed=% %', passed, failed, report;
end;
$test$;
