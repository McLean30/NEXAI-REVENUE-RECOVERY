-- =============================================================================
-- NEXAI REVENUE RECOVERY — Milestone 2A core schema (shared Supabase project)
-- =============================================================================
-- SAFETY: this migration is ADDITIVE ONLY. It creates:
--   * tables, types and triggers prefixed  nrr_  in the public schema
--   * helper functions in a new, dedicated schema  nrr_private
-- It does not alter, drop or re-grant any existing object, any other
-- application's tables, or any shared Auth configuration.
--
-- Access model:
--   * A Supabase Auth account grants NOTHING on its own. Only users with an
--     active row in nrr_staff can read or write Revenue Recovery data.
--   * Owners/admins see every client. Operators see only clients they are
--     assigned to in nrr_client_access (or created). Viewers are read-only.
--   * Authorisation uses auth.uid() and database membership — never a
--     client_id supplied by the browser.
--   * Clients are archived, never deleted through the API.
--   * Audit events are written only by triggers and are read-only.
-- =============================================================================

create schema nrr_private;
comment on schema nrr_private is 'Nexai Revenue Recovery: internal helper functions. Not exposed through the Data API.';
revoke all on schema nrr_private from public;
grant usage on schema nrr_private to authenticated;

-- -----------------------------------------------------------------------------
-- Types
-- -----------------------------------------------------------------------------
create type public.nrr_staff_role as enum ('owner', 'admin', 'operator', 'viewer');
create type public.nrr_access_level as enum ('manage', 'view');
create type public.nrr_client_status as enum ('prospect', 'onboarding', 'active', 'paused', 'archived');

-- -----------------------------------------------------------------------------
-- Staff membership (who may use Revenue Recovery at all)
-- -----------------------------------------------------------------------------
create table public.nrr_staff (
  user_id     uuid primary key references auth.users (id) on delete cascade,
  full_name   text not null check (char_length(btrim(full_name)) between 1 and 120),
  email       text not null check (char_length(email) <= 254),
  role        public.nrr_staff_role not null default 'operator',
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
comment on table public.nrr_staff is
  'Revenue Recovery staff membership. Rows are created by a database administrator via nrr_private.grant_staff(); signing up to Supabase Auth does not create one.';

-- -----------------------------------------------------------------------------
-- Client businesses
-- -----------------------------------------------------------------------------
create table public.nrr_clients (
  id                     uuid primary key default gen_random_uuid(),
  business_name          text not null check (char_length(btrim(business_name)) between 2 and 120),
  industry               text not null check (char_length(industry) between 1 and 60),
  contact_name           text not null check (char_length(btrim(contact_name)) between 2 and 100),
  contact_email          text not null check (char_length(contact_email) <= 254 and position('@' in contact_email) > 1),
  contact_phone          text not null default '' check (char_length(contact_phone) <= 30),
  website_url            text not null default '' check (char_length(website_url) <= 300),
  business_description   text not null default '' check (char_length(business_description) <= 1000),
  services_offered       text[] not null default '{}' check (cardinality(services_offered) <= 50),
  approx_database_size   integer check (approx_database_size between 0 and 5000000),
  commission_rate        numeric(5, 2) not null check (commission_rate > 0 and commission_rate <= 50),
  status                 public.nrr_client_status not null default 'prospect',
  status_before_archive  public.nrr_client_status,
  internal_notes         text not null default '' check (char_length(internal_notes) <= 2000),
  archived_at            timestamptz,
  created_by             uuid references public.nrr_staff (user_id) on delete set null,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  constraint nrr_clients_archive_consistency check ((status = 'archived') = (archived_at is not null))
);
create index nrr_clients_status_idx on public.nrr_clients (status);
create index nrr_clients_created_at_idx on public.nrr_clients (created_at desc);
comment on table public.nrr_clients is
  'Revenue Recovery client businesses. Future client-owned tables (customers, campaigns, leads, sales, commissions) must carry client_id referencing this table.';

-- Which staff may access which clients (owners/admins implicitly see all).
create table public.nrr_client_access (
  client_id     uuid not null references public.nrr_clients (id) on delete cascade,
  user_id       uuid not null references public.nrr_staff (user_id) on delete cascade,
  access_level  public.nrr_access_level not null default 'manage',
  granted_by    uuid,
  created_at    timestamptz not null default now(),
  primary key (client_id, user_id)
);
create index nrr_client_access_user_idx on public.nrr_client_access (user_id);

-- -----------------------------------------------------------------------------
-- Audit trail (append-only; written by triggers only)
-- -----------------------------------------------------------------------------
create table public.nrr_audit_events (
  id           bigint generated always as identity primary key,
  occurred_at  timestamptz not null default now(),
  actor_id     uuid,
  actor_name   text,
  client_id    uuid references public.nrr_clients (id) on delete restrict,
  entity       text not null check (entity in ('client', 'client_access', 'staff')),
  entity_id    text,
  action       text not null,
  summary      text not null,
  changes      jsonb not null default '{}'
);
create index nrr_audit_events_client_idx on public.nrr_audit_events (client_id, occurred_at desc);
create index nrr_audit_events_occurred_idx on public.nrr_audit_events (occurred_at desc);

-- -----------------------------------------------------------------------------
-- Authorisation helpers
-- SECURITY DEFINER so RLS policies can consult membership without recursion.
-- STABLE + (select auth.uid()) lets Postgres evaluate them once per statement.
-- -----------------------------------------------------------------------------
create function nrr_private.current_staff_role() returns public.nrr_staff_role
language sql stable security definer set search_path = '' as $$
  select s.role from public.nrr_staff s where s.user_id = (select auth.uid()) and s.is_active;
$$;

create function nrr_private.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(nrr_private.current_staff_role() in ('owner', 'admin'), false);
$$;

create function nrr_private.can_view_client(target uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select nrr_private.is_admin() or exists (
    select 1 from public.nrr_client_access a
    join public.nrr_staff s on s.user_id = a.user_id
    where a.client_id = target and a.user_id = (select auth.uid()) and s.is_active
  );
$$;

create function nrr_private.can_manage_client(target uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select nrr_private.is_admin() or exists (
    select 1 from public.nrr_client_access a
    join public.nrr_staff s on s.user_id = a.user_id
    where a.client_id = target and a.user_id = (select auth.uid())
      and a.access_level = 'manage' and s.is_active and s.role = 'operator'
  );
$$;

-- -----------------------------------------------------------------------------
-- Trigger functions
-- -----------------------------------------------------------------------------
create function nrr_private.set_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- Keeps immutable columns immutable and archive bookkeeping correct,
-- whatever the caller sends.
create function nrr_private.guard_client_row() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if auth.uid() is not null then
      new.created_by := auth.uid();
    end if;
    new.created_at := now();
    new.status_before_archive := null;
    new.archived_at := case when new.status = 'archived' then now() else null end;
    return new;
  end if;

  new.id := old.id;
  new.created_by := old.created_by;
  new.created_at := old.created_at;

  if new.status = 'archived' and old.status <> 'archived' then
    new.archived_at := now();
    new.status_before_archive := old.status;
  elsif new.status <> 'archived' and old.status = 'archived' then
    new.archived_at := null;
    new.status_before_archive := null;
  elsif new.status = 'archived' then
    new.archived_at := old.archived_at;
    new.status_before_archive := old.status_before_archive;
  else
    new.archived_at := null;
    new.status_before_archive := null;
  end if;
  return new;
end;
$$;

-- Operators who create a client get manage access to it.
create function nrr_private.grant_creator_access() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if nrr_private.current_staff_role() = 'operator' then
    insert into public.nrr_client_access (client_id, user_id, access_level, granted_by)
    values (new.id, auth.uid(), 'manage', auth.uid())
    on conflict do nothing;
  end if;
  return null;
end;
$$;

create function nrr_private.actor_name() returns text
language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select s.full_name from public.nrr_staff s where s.user_id = (select auth.uid())),
    case when auth.uid() is null then 'Database administrator' else 'Unknown user' end
  );
$$;

create function nrr_private.audit_client_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  diff jsonb := '{}';
  col text;
  v_action text;
  v_summary text;
  labels constant jsonb := '{"prospect":"Prospect","onboarding":"Onboarding","active":"Active","paused":"Paused","archived":"Archived"}';
begin
  if tg_op = 'INSERT' then
    insert into public.nrr_audit_events (actor_id, actor_name, client_id, entity, entity_id, action, summary, changes)
    values (auth.uid(), nrr_private.actor_name(), new.id, 'client', new.id::text, 'client_created',
            format('Client added as %s.', lower(labels ->> new.status::text)),
            jsonb_build_object('business_name', new.business_name, 'status', new.status));
    return null;
  end if;

  for col in select key from jsonb_each(to_jsonb(new)) loop
    if col not in ('updated_at') and (to_jsonb(new) -> col) is distinct from (to_jsonb(old) -> col) then
      diff := diff || jsonb_build_object(col, jsonb_build_object('from', to_jsonb(old) -> col, 'to', to_jsonb(new) -> col));
    end if;
  end loop;
  if diff = '{}' then
    return null;
  end if;

  if new.status = 'archived' and old.status <> 'archived' then
    v_action := 'client_archived';
    v_summary := 'Client archived. Records are kept and can be restored.';
  elsif old.status = 'archived' and new.status <> 'archived' then
    v_action := 'client_restored';
    v_summary := format('Client restored as %s.', lower(labels ->> new.status::text));
  elsif new.status <> old.status then
    v_action := 'client_status_changed';
    v_summary := format('Status changed from %s to %s.', labels ->> old.status::text, labels ->> new.status::text);
    if (diff - 'status') <> '{}' then
      v_summary := v_summary || ' Details updated.';
    end if;
  else
    v_action := 'client_updated';
    v_summary := 'Client details updated.';
  end if;

  insert into public.nrr_audit_events (actor_id, actor_name, client_id, entity, entity_id, action, summary, changes)
  values (auth.uid(), nrr_private.actor_name(), new.id, 'client', new.id::text, v_action, v_summary, diff);
  return null;
end;
$$;

create function nrr_private.audit_access_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  r public.nrr_client_access := case when tg_op = 'DELETE' then old else new end;
begin
  insert into public.nrr_audit_events (actor_id, actor_name, client_id, entity, entity_id, action, summary, changes)
  values (auth.uid(), nrr_private.actor_name(), r.client_id, 'client_access', r.user_id::text,
          'access_' || lower(tg_op),
          format('Client access %s for staff member.', case tg_op when 'INSERT' then 'granted' when 'DELETE' then 'removed' else 'changed' end),
          jsonb_build_object('user_id', r.user_id, 'access_level', r.access_level));
  return null;
end;
$$;

create function nrr_private.audit_staff_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  r public.nrr_staff := case when tg_op = 'DELETE' then old else new end;
begin
  insert into public.nrr_audit_events (actor_id, actor_name, client_id, entity, entity_id, action, summary, changes)
  values (auth.uid(), nrr_private.actor_name(), null, 'staff', r.user_id::text, 'staff_' || lower(tg_op),
          format('Staff membership %s (%s, %s).', lower(tg_op), r.role, case when r.is_active then 'active' else 'inactive' end),
          jsonb_build_object('role', r.role, 'is_active', r.is_active));
  return null;
end;
$$;

create trigger nrr_staff_set_updated_at before update on public.nrr_staff
  for each row execute function nrr_private.set_updated_at();
create trigger nrr_clients_set_updated_at before update on public.nrr_clients
  for each row execute function nrr_private.set_updated_at();
create trigger nrr_clients_guard before insert or update on public.nrr_clients
  for each row execute function nrr_private.guard_client_row();
create trigger nrr_clients_grant_creator after insert on public.nrr_clients
  for each row execute function nrr_private.grant_creator_access();
create trigger nrr_clients_audit after insert or update on public.nrr_clients
  for each row execute function nrr_private.audit_client_change();
create trigger nrr_client_access_audit after insert or update or delete on public.nrr_client_access
  for each row execute function nrr_private.audit_access_change();
create trigger nrr_staff_audit after insert or update or delete on public.nrr_staff
  for each row execute function nrr_private.audit_staff_change();

-- -----------------------------------------------------------------------------
-- Administration (database administrators only; not callable from the API)
-- -----------------------------------------------------------------------------
create function nrr_private.grant_staff(p_email text, p_role public.nrr_staff_role, p_full_name text)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_user_id uuid;
begin
  select id into v_user_id from auth.users
  where lower(email) = lower(btrim(p_email)) and email_confirmed_at is not null;
  if v_user_id is null then
    raise exception 'No confirmed Supabase Auth user with email %', p_email;
  end if;
  insert into public.nrr_staff (user_id, full_name, email, role, is_active)
  values (v_user_id, btrim(p_full_name), lower(btrim(p_email)), p_role, true)
  on conflict (user_id) do update
    set role = excluded.role, full_name = excluded.full_name, email = excluded.email, is_active = true;
  return v_user_id;
end;
$$;

create function nrr_private.deactivate_staff(p_email text) returns void
language sql security definer set search_path = '' as $$
  update public.nrr_staff set is_active = false where lower(email) = lower(btrim(p_email));
$$;

revoke all on all functions in schema nrr_private from public;
grant execute on function
  nrr_private.current_staff_role(), nrr_private.is_admin(),
  nrr_private.can_view_client(uuid), nrr_private.can_manage_client(uuid)
to authenticated;
-- grant_staff / deactivate_staff remain executable only by the database owner.

-- -----------------------------------------------------------------------------
-- Table privileges: explicit and minimal for the API roles (these statements
-- name only nrr_ tables).
-- -----------------------------------------------------------------------------
revoke all on table public.nrr_staff, public.nrr_clients, public.nrr_client_access, public.nrr_audit_events
  from anon, authenticated;
grant select on table public.nrr_staff to authenticated;
grant select, insert, update on table public.nrr_clients to authenticated;
grant select, insert, update, delete on table public.nrr_client_access to authenticated;
grant select on table public.nrr_audit_events to authenticated;

-- -----------------------------------------------------------------------------
-- Row Level Security
-- -----------------------------------------------------------------------------
alter table public.nrr_staff         enable row level security;
alter table public.nrr_clients       enable row level security;
alter table public.nrr_client_access enable row level security;
alter table public.nrr_audit_events  enable row level security;

create policy "nrr staff read own membership or admin reads all" on public.nrr_staff
  for select to authenticated
  using (user_id = (select auth.uid()) or nrr_private.is_admin());

create policy "nrr staff view permitted clients" on public.nrr_clients
  for select to authenticated
  using (nrr_private.can_view_client(id));
create policy "nrr staff create clients" on public.nrr_clients
  for insert to authenticated
  with check (nrr_private.current_staff_role() in ('owner', 'admin', 'operator') and created_by = (select auth.uid()));
create policy "nrr staff update permitted clients" on public.nrr_clients
  for update to authenticated
  using (nrr_private.can_manage_client(id))
  with check (nrr_private.can_manage_client(id));

create policy "nrr staff read own access or admin" on public.nrr_client_access
  for select to authenticated
  using (user_id = (select auth.uid()) or nrr_private.is_admin());
create policy "nrr admins grant access" on public.nrr_client_access
  for insert to authenticated with check (nrr_private.is_admin());
create policy "nrr admins change access" on public.nrr_client_access
  for update to authenticated using (nrr_private.is_admin()) with check (nrr_private.is_admin());
create policy "nrr admins remove access" on public.nrr_client_access
  for delete to authenticated using (nrr_private.is_admin());

create policy "nrr audit readable by admins or permitted client staff" on public.nrr_audit_events
  for select to authenticated
  using (
    nrr_private.is_admin()
    or (entity = 'client' and client_id is not null and nrr_private.can_view_client(client_id))
  );
