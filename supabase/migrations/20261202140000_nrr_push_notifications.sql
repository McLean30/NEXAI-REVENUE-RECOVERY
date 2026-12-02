-- =============================================================================
-- NEXAI REVENUE RECOVERY — Web Push notifications (owner devices, preferences,
-- notification events)
-- =============================================================================
-- SAFETY: additive. Creates three nrr_ tables, one trigger function, and adds
-- two entity types to Revenue Recovery's OWN audit table (same pattern as the
-- earlier migrations). No existing row, policy or function is changed apart
-- from that audit check. Nothing belonging to other Nexai applications is
-- touched.
--
-- Access: the OWNER only. Every policy requires that the row belongs to the
-- signed-in user AND that the user is the active owner in nrr_staff. Anonymous
-- users have no privileges. The dashboard's server reads and writes these
-- tables as the signed-in owner (no service-role key exists).
--
-- Stored per device: the push service endpoint URL and the two public
-- encryption values the browser provides (p256dh, auth). No VAPID private key,
-- no customer data, no message content beyond generic alert text.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Devices (one row per browser/app push subscription)
-- -----------------------------------------------------------------------------
create table public.nrr_push_subscriptions (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null default auth.uid() references auth.users (id) on delete cascade,
  endpoint        text not null unique
                    check (endpoint ~ '^https://[^\s/]+/' and length(endpoint) <= 2048),
  p256dh          text not null check (p256dh ~ '^[A-Za-z0-9_-]{80,100}={0,2}$'),
  auth_secret     text not null check (auth_secret ~ '^[A-Za-z0-9_-]{16,32}={0,2}$'),
  device_label    text not null default 'This device' check (length(device_label) between 1 and 100),
  enabled         boolean not null default true,
  failure_count   integer not null default 0 check (failure_count >= 0),
  last_success_at timestamptz,
  last_failure_at timestamptz,
  disabled_reason text check (disabled_reason is null or length(disabled_reason) <= 200),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index nrr_push_subscriptions_user_idx on public.nrr_push_subscriptions (user_id, created_at desc);

-- -----------------------------------------------------------------------------
-- Which alert types the owner wants (one row per user; all on by default)
-- -----------------------------------------------------------------------------
create table public.nrr_notification_preferences (
  user_id               uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  new_reply             boolean not null default true,
  interested_lead       boolean not null default true,
  callback_request      boolean not null default true,
  unsubscribe_complaint boolean not null default true,
  campaign_error        boolean not null default true,
  updated_at            timestamptz not null default now()
);

-- -----------------------------------------------------------------------------
-- Notification events: one row per alert-worthy event. The unique
-- (user_id, event_key) pair is what prevents duplicate alerts for the same event.
-- Title/body are the GENERIC lock-screen texts that were sent (never customer
-- messages, names or email addresses); url is an in-app path.
-- -----------------------------------------------------------------------------
create table public.nrr_notification_events (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null default auth.uid() references auth.users (id) on delete cascade,
  event_key       text not null check (event_key ~ '^[a-z_]+:[A-Za-z0-9:_-]{1,200}$'),
  type            text not null check (type in ('test', 'new_reply', 'interested_lead', 'callback_request', 'unsubscribe_complaint', 'campaign_error')),
  client_id       uuid references public.nrr_clients (id) on delete set null,
  entity_id       uuid,
  title           text not null check (length(title) between 1 and 120),
  body            text not null check (length(body) between 1 and 240),
  url             text not null check (url ~ '^/[^/\\]' or url = '/'),
  status          text not null default 'pending' check (status in ('pending', 'sent', 'skipped', 'failed')),
  delivered_count integer not null default 0 check (delivered_count >= 0),
  failed_count    integer not null default 0 check (failed_count >= 0),
  created_at      timestamptz not null default now(),
  unique (user_id, event_key)
);
create index nrr_notification_events_user_idx on public.nrr_notification_events (user_id, created_at desc);
create index nrr_notification_events_type_idx on public.nrr_notification_events (user_id, type, created_at desc);

-- -----------------------------------------------------------------------------
-- Guards: rows always belong to the signed-in user; ids/owners can't change
-- -----------------------------------------------------------------------------
create function nrr_private.guard_push_row() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.user_id := coalesce(auth.uid(), new.user_id);
    if tg_table_name <> 'nrr_notification_preferences' then new.created_at := now(); end if;
  else
    new.user_id := old.user_id;
    if tg_table_name = 'nrr_notification_events' then
      new.id := old.id; new.event_key := old.event_key; new.type := old.type; new.created_at := old.created_at;
      new.title := old.title; new.body := old.body; new.url := old.url;
    elsif tg_table_name = 'nrr_push_subscriptions' then
      new.id := old.id; new.created_at := old.created_at;
    end if;
  end if;
  if tg_table_name <> 'nrr_notification_events' then new.updated_at := now(); end if;
  return new;
end;
$$;

create trigger nrr_push_subscriptions_guard before insert or update on public.nrr_push_subscriptions
  for each row execute function nrr_private.guard_push_row();
create trigger nrr_notification_preferences_guard before insert or update on public.nrr_notification_preferences
  for each row execute function nrr_private.guard_push_row();
create trigger nrr_notification_events_guard before insert or update on public.nrr_notification_events
  for each row execute function nrr_private.guard_push_row();

-- -----------------------------------------------------------------------------
-- Audit (existing nrr_audit_events). Device changes and preference changes are
-- recorded WITHOUT the endpoint or keys.
-- -----------------------------------------------------------------------------
alter table public.nrr_audit_events drop constraint nrr_audit_events_entity_check;
alter table public.nrr_audit_events add constraint nrr_audit_events_entity_check
  check (entity in ('client', 'client_access', 'staff', 'contact_import', 'segment', 'suppression', 'contact',
                    'campaign_analysis', 'campaign', 'reply', 'revenue_entry',
                    'push_subscription', 'notification_preferences'));

create function nrr_private.push_history() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'nrr_push_subscriptions' then
    if tg_op = 'INSERT' then
      perform nrr_private.audit(null, 'push_subscription', new.id::text, 'device_added', format('Push notifications enabled on "%s".', new.device_label));
    elsif tg_op = 'DELETE' then
      perform nrr_private.audit(null, 'push_subscription', old.id::text, 'device_removed', format('Push notifications removed from "%s".', old.device_label));
    elsif new.enabled is distinct from old.enabled then
      perform nrr_private.audit(null, 'push_subscription', new.id::text, case when new.enabled then 'device_enabled' else 'device_disabled' end,
        format('Push notifications %s on "%s"%s.', case when new.enabled then 'enabled' else 'disabled' end, new.device_label,
               coalesce(' (' || new.disabled_reason || ')', '')));
    end if;
  else
    perform nrr_private.audit(null, 'notification_preferences', new.user_id::text, 'preferences_updated', 'Notification preferences updated.');
  end if;
  return null;
end;
$$;

create trigger nrr_push_subscriptions_history after insert or update or delete on public.nrr_push_subscriptions
  for each row execute function nrr_private.push_history();
create trigger nrr_notification_preferences_history after insert or update on public.nrr_notification_preferences
  for each row execute function nrr_private.push_history();

revoke all on function nrr_private.guard_push_row(), nrr_private.push_history() from public;

-- -----------------------------------------------------------------------------
-- Privileges and Row Level Security: the active owner, own rows only
-- -----------------------------------------------------------------------------
revoke all on table public.nrr_push_subscriptions, public.nrr_notification_preferences, public.nrr_notification_events
  from anon, authenticated;
grant select, insert, update, delete on table public.nrr_push_subscriptions to authenticated;
grant select, insert, update on table public.nrr_notification_preferences to authenticated;
grant select, insert, update on table public.nrr_notification_events to authenticated;

alter table public.nrr_push_subscriptions       enable row level security;
alter table public.nrr_notification_preferences enable row level security;
alter table public.nrr_notification_events      enable row level security;

do $$
declare t text;
begin
  foreach t in array array['nrr_push_subscriptions', 'nrr_notification_preferences', 'nrr_notification_events'] loop
    execute format($p$create policy "nrr owner reads own rows" on public.%I for select to authenticated
      using (user_id = (select auth.uid()) and nrr_private.current_staff_role() = 'owner')$p$, t);
    execute format($p$create policy "nrr owner inserts own rows" on public.%I for insert to authenticated
      with check (user_id = (select auth.uid()) and nrr_private.current_staff_role() = 'owner')$p$, t);
    execute format($p$create policy "nrr owner updates own rows" on public.%I for update to authenticated
      using (user_id = (select auth.uid()) and nrr_private.current_staff_role() = 'owner')
      with check (user_id = (select auth.uid()) and nrr_private.current_staff_role() = 'owner')$p$, t);
  end loop;
end;
$$;
create policy "nrr owner removes own devices" on public.nrr_push_subscriptions for delete to authenticated
  using (user_id = (select auth.uid()) and nrr_private.current_staff_role() = 'owner');
