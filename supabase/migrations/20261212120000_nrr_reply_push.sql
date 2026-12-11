-- =============================================================================
-- Revenue Recovery: phone push notifications for automatically captured replies
--
-- Replies captured by NRR 06 arrive with no signed-in user, so the existing
-- owner-session push code can't see anyone's devices. Two machine functions,
-- gated by the same database secret and switch as reply capture itself:
--
--   nrr_inbound_push_targets(secret, message id, message key)
--     For a reply that was JUST captured and routed to a client: creates ONE
--     notification event per owner/admin who can view that client and hasn't
--     turned "new customer replies" off, and returns those users' enabled
--     devices. The event key is per message, so a repeat (reprocessed email,
--     retry, second call) returns nothing: at most one alert per device.
--     Unrouted, dismissed or old messages (captured > 15 minutes ago) never
--     alert, so nothing fires for replies that existed before this feature.
--   nrr_inbound_push_results(secret, results)
--     Records what each push service answered: success, expired device
--     (removed), or failure (counted; disabled after 5 in a row).
--
-- Lock-screen text names the CLIENT only, never the customer or the message.
-- Nothing here sends email or replies to anyone.
-- Rollback: supabase/rollbacks/20261212120000_nrr_reply_push.rollback.sql
-- =============================================================================

/** Can this (active) staff member see this client? Same rule as can_view_client, for a given user. */
create function nrr_private.user_can_view_client(p_user_id uuid, p_client_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.nrr_staff s where s.user_id = p_user_id and s.is_active and (
      s.role in ('owner', 'admin')
      or exists (select 1 from public.nrr_client_access a where a.client_id = p_client_id and a.user_id = p_user_id)));
$$;

create function public.nrr_inbound_push_targets(p_secret text, p_message_id uuid, p_message_key text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  m public.nrr_inbound_messages;
  v_client text;
  v_title text := 'Nexai Revenue Recovery — New Reply';
  v_body text;
  v_url text;
  v_key text;
  v_event uuid;
  r record;
  v_targets jsonb := '[]';
  v_recipients integer := 0;
  v_devices integer;
begin
  perform nrr_private.check_inbound_secret(p_secret);
  if p_message_id is null or p_message_key is null or p_message_key !~ '^[0-9a-f]{64}$' then
    raise exception 'invalid message reference' using errcode = '22023';
  end if;
  select * into m from public.nrr_inbound_messages where id = p_message_id and message_key = p_message_key;
  if m.id is null then raise exception 'unknown message' using errcode = 'P0002'; end if;
  -- Only a genuine campaign reply that has just entered the dashboard.
  if m.client_id is null or m.status not in ('pending_review', 'analysed') or m.captured_at < now() - interval '15 minutes' then
    return jsonb_build_object('status', 'not_eligible', 'targets', '[]'::jsonb);
  end if;
  select business_name into v_client from public.nrr_clients where id = m.client_id;
  v_body := left(format('A customer has replied to a campaign for %s. Tap to view.', coalesce(v_client, 'a client')), 240);
  v_url := '/replies-leads?inbound=' || m.id::text;
  v_key := 'reply:inbound:' || m.id::text;

  for r in
    select s.user_id from public.nrr_staff s
    left join public.nrr_notification_preferences p on p.user_id = s.user_id
    where s.is_active and s.role in ('owner', 'admin')
      and nrr_private.user_can_view_client(s.user_id, m.client_id)
      and coalesce(p.new_reply, true)
  loop
    v_event := null;
    insert into public.nrr_notification_events (user_id, event_key, type, title, body, url, client_id, entity_id)
    values (r.user_id, v_key, 'new_reply', v_title, v_body, v_url, m.client_id, m.id)
    on conflict (user_id, event_key) do nothing
    returning id into v_event;
    continue when v_event is null;   -- already alerted for this message
    v_recipients := v_recipients + 1;
    select count(*) into v_devices from public.nrr_push_subscriptions where user_id = r.user_id and enabled;
    if v_devices = 0 then
      update public.nrr_notification_events set status = 'skipped' where id = v_event;
      continue;
    end if;
    v_targets := v_targets || coalesce((
      select jsonb_agg(jsonb_build_object('event_id', v_event, 'subscription_id', d.id, 'endpoint', d.endpoint, 'p256dh', d.p256dh, 'auth_secret', d.auth_secret))
      from public.nrr_push_subscriptions d where d.user_id = r.user_id and d.enabled), '[]');
  end loop;

  return jsonb_build_object('status', 'ok', 'title', v_title, 'body', v_body, 'url', v_url, 'tag', 'reply-' || m.id::text,
    'recipients', v_recipients, 'targets', v_targets);
end;
$$;

create function public.nrr_inbound_push_results(p_secret text, p_results jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  x jsonb;
  v_sub uuid;
  v_event uuid;
  v_outcome text;
  v_count integer;
  v_done integer := 0;
begin
  perform nrr_private.check_inbound_secret(p_secret);
  if jsonb_typeof(p_results) <> 'array' or jsonb_array_length(p_results) > 200 then raise exception 'invalid results' using errcode = '22023'; end if;
  for x in select * from jsonb_array_elements(p_results) loop
    begin
      v_sub := (x ->> 'subscription_id')::uuid;
      v_event := (x ->> 'event_id')::uuid;
    exception when others then continue;
    end;
    v_outcome := x ->> 'outcome';
    -- Only events created for captured replies, and only that event's user's devices.
    if not exists (select 1 from public.nrr_notification_events e join public.nrr_push_subscriptions d on d.user_id = e.user_id
                   where e.id = v_event and d.id = v_sub and e.event_key like 'reply:inbound:%') then
      continue;
    end if;
    if v_outcome = 'accepted' then
      update public.nrr_push_subscriptions set last_success_at = now(), failure_count = 0 where id = v_sub;
      update public.nrr_notification_events set delivered_count = delivered_count + 1, status = 'sent' where id = v_event;
    elsif v_outcome = 'gone' then
      delete from public.nrr_push_subscriptions where id = v_sub;
      update public.nrr_notification_events set failed_count = failed_count + 1, status = case when delivered_count > 0 then 'sent' else 'failed' end where id = v_event;
    elsif v_outcome in ('failed', 'transient') then
      update public.nrr_push_subscriptions set last_failure_at = now(), failure_count = failure_count + 1 where id = v_sub returning failure_count into v_count;
      if v_outcome = 'failed' and v_count >= 5 then
        update public.nrr_push_subscriptions set enabled = false, disabled_reason = 'Push service kept refusing this device' where id = v_sub;
      end if;
      update public.nrr_notification_events set failed_count = failed_count + 1, status = case when delivered_count > 0 then 'sent' else 'failed' end where id = v_event;
    else
      continue;
    end if;
    v_done := v_done + 1;
  end loop;
  return jsonb_build_object('recorded', v_done);
end;
$$;

revoke all on function nrr_private.user_can_view_client(uuid, uuid) from public, anon, authenticated;
revoke all on function public.nrr_inbound_push_targets(text, uuid, text), public.nrr_inbound_push_results(text, jsonb) from public, anon, authenticated;
-- Same access as the other reply-capture functions: only once capture has been activated
-- (the activation grants them to the server's key), and every call needs the database secret.
do $$
begin
  if has_function_privilege('anon', 'public.nrr_capture_inbound_reply(text, jsonb)', 'execute') then
    grant execute on function public.nrr_inbound_push_targets(text, uuid, text), public.nrr_inbound_push_results(text, jsonb) to anon;
  end if;
end $$;
