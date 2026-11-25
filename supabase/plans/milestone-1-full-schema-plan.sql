-- =============================================================================
-- DESIGN REFERENCE ONLY — DO NOT APPLY
-- =============================================================================
-- This was the Milestone 1 full-schema plan. It must NOT be applied to the
-- shared Nexai Supabase project: it uses un-prefixed table names and a generic
-- `private` schema, and revokes privileges on ALL public tables, which would
-- affect other Nexai applications. Future tables (customers, campaigns, leads,
-- sales, commissions) will be re-created from this design as additive,
-- nrr_-prefixed migrations in supabase/migrations/.
-- =============================================================================

-- =============================================================================
-- NEXAI REVENUE RECOVERY — initial schema (planned for Milestone 2)
-- =============================================================================
-- Status: PREPARED, NOT YET APPLIED TO A REAL SUPABASE PROJECT.
--
-- Multi-client design:
--   * Every client-owned row carries a client_id.
--   * Child tables use composite foreign keys (child.client_id must equal the
--     parent's client_id), so a record can never be attached to another
--     client's campaign / lead / sale by mistake.
--   * Row Level Security decides access from the signed-in user's identity
--     (auth.uid()) and the client_staff_access table — never from a client_id
--     supplied by the browser.
--   * Users are Nexai internal staff only. No client-facing logins yet.
--   * Records are archived, not deleted. Only owners/admins may delete the
--     few tables where deletion is meaningful; audit history is append-only.
--   * Money is stored as integer pence. Commission is calculated by
--     deterministic database arithmetic (round half up to the penny),
--     matching src/lib/commission.ts.
-- =============================================================================

create schema if not exists private;
comment on schema private is 'Helper functions for RLS and triggers. Not exposed through the Data API.';

-- -----------------------------------------------------------------------------
-- Enumerated types
-- -----------------------------------------------------------------------------
create type public.staff_role as enum ('owner', 'admin', 'operator', 'viewer');
create type public.client_access_level as enum ('manage', 'view');
create type public.client_status as enum ('prospect', 'onboarding', 'active', 'paused', 'archived');
create type public.campaign_status as enum ('draft', 'awaiting_review', 'approved', 'scheduled', 'active', 'completed', 'paused');
create type public.approval_decision as enum ('approved', 'changes_requested', 'rejected');
create type public.reply_category as enum (
  'interested', 'pricing_question', 'booking_request', 'general_question',
  'not_interested', 'unsubscribe_request', 'complaint', 'out_of_office', 'unclear'
);
create type public.follow_up_status as enum ('new', 'handed_to_client', 'customer_contacted', 'closed');
create type public.sale_status as enum (
  'interested', 'contacted', 'appointment_booked', 'quote_sent',
  'sale_confirmed', 'paid', 'not_converted', 'cancelled'
);
create type public.commission_status as enum ('pending_verification', 'earned', 'invoiced', 'due', 'paid', 'adjusted');
create type public.marketing_basis as enum ('consent', 'soft_opt_in', 'not_eligible', 'unknown');
create type public.suppression_reason as enum ('unsubscribed', 'complaint', 'hard_bounce', 'client_request', 'manual');
create type public.integration_provider as enum ('make', 'brevo', 'openai', 'email_inbox', 'other');

-- -----------------------------------------------------------------------------
-- Shared trigger: keep updated_at current
-- -----------------------------------------------------------------------------
create function private.set_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- -----------------------------------------------------------------------------
-- Internal users (Nexai staff). One row per auth.users account.
-- -----------------------------------------------------------------------------
create table public.internal_users (
  id          uuid primary key references auth.users (id) on delete cascade,
  full_name   text not null check (char_length(full_name) between 1 and 120),
  email       text not null unique,
  role        public.staff_role not null default 'operator',
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
comment on table public.internal_users is 'Nexai internal staff. Rows are created by an owner/admin; signing up does not grant access.';

-- -----------------------------------------------------------------------------
-- Client businesses
-- -----------------------------------------------------------------------------
create table public.clients (
  id                    uuid primary key default gen_random_uuid(),
  business_name         text not null check (char_length(business_name) between 2 and 120),
  industry              text not null,
  website_url           text,
  business_description  text check (char_length(business_description) <= 1000),
  services_offered      text[] not null default '{}',
  approx_database_size  integer check (approx_database_size >= 0),
  commission_rate       numeric(5, 2) not null check (commission_rate > 0 and commission_rate <= 100),
  status                public.client_status not null default 'prospect',
  status_before_archive public.client_status,
  internal_notes        text check (char_length(internal_notes) <= 2000),
  archived_at           timestamptz,
  created_by            uuid references public.internal_users (id) default auth.uid(),
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  constraint clients_archived_consistency check ((status = 'archived') = (archived_at is not null))
);
create index clients_status_idx on public.clients (status);

-- Which staff members may access which clients. Owners/admins see everything.
create table public.client_staff_access (
  client_id         uuid not null references public.clients (id) on delete cascade,
  internal_user_id  uuid not null references public.internal_users (id) on delete cascade,
  access_level      public.client_access_level not null default 'manage',
  granted_by        uuid references public.internal_users (id) default auth.uid(),
  created_at        timestamptz not null default now(),
  primary key (client_id, internal_user_id)
);
create index client_staff_access_user_idx on public.client_staff_access (internal_user_id);

create table public.client_contacts (
  id          uuid primary key default gen_random_uuid(),
  client_id   uuid not null references public.clients (id) on delete restrict,
  full_name   text not null check (char_length(full_name) between 1 and 100),
  email       text,
  phone       text,
  role_title  text,
  is_primary  boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index client_contacts_client_idx on public.client_contacts (client_id);
create unique index client_contacts_one_primary_idx on public.client_contacts (client_id) where is_primary;

-- -----------------------------------------------------------------------------
-- Customer databases (detailed design to be finalised in Milestone 2)
-- These hold the CLIENT'S customers' personal data. Marketing eligibility and
-- consent evidence are first-class columns so campaigns can exclude anyone
-- who is not eligible.
-- -----------------------------------------------------------------------------
create table public.customer_records (
  id                    uuid primary key default gen_random_uuid(),
  client_id             uuid not null references public.clients (id) on delete restrict,
  external_reference    text,
  first_name            text,
  last_name             text,
  email                 text not null,
  email_normalised      text generated always as (lower(btrim(email))) stored,
  last_purchase_date    date,
  last_contacted_at     timestamptz,
  marketing_basis       public.marketing_basis not null default 'unknown',
  consent_evidence      text,
  consent_captured_at   timestamptz,
  segment_tags          text[] not null default '{}',
  import_batch_id       uuid,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  unique (id, client_id),
  unique (client_id, email_normalised)
);

create table public.suppression_entries (
  id                uuid primary key default gen_random_uuid(),
  client_id         uuid not null references public.clients (id) on delete restrict,
  email_normalised  text not null check (email_normalised = lower(btrim(email_normalised))),
  reason            public.suppression_reason not null,
  source            text,
  created_by        uuid references public.internal_users (id) default auth.uid(),
  created_at        timestamptz not null default now(),
  unique (client_id, email_normalised)
);
comment on table public.suppression_entries is 'Per-client do-not-contact list. Suppressed addresses must be excluded from every campaign.';

-- -----------------------------------------------------------------------------
-- Campaigns, approvals and events
-- -----------------------------------------------------------------------------
create table public.campaigns (
  id                   uuid primary key default gen_random_uuid(),
  client_id            uuid not null references public.clients (id) on delete restrict,
  name                 text not null check (char_length(name) between 2 and 160),
  status               public.campaign_status not null default 'draft',
  strategy             text,
  segment_description  text,
  audience_size        integer check (audience_size >= 0),
  scheduled_for        timestamptz,
  started_at           timestamptz,
  completed_at         timestamptz,
  created_by           uuid references public.internal_users (id) default auth.uid(),
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  unique (id, client_id)
);
create index campaigns_client_status_idx on public.campaigns (client_id, status);

create table public.campaign_approvals (
  id                uuid primary key default gen_random_uuid(),
  campaign_id       uuid not null,
  client_id         uuid not null,
  decision          public.approval_decision not null,
  decided_by        uuid not null references public.internal_users (id) default auth.uid(),
  content_snapshot  jsonb not null,
  notes             text,
  decided_at        timestamptz not null default now(),
  foreign key (campaign_id, client_id) references public.campaigns (id, client_id) on delete restrict
);
comment on table public.campaign_approvals is 'Human approval record. No campaign may be sent without an approved row matching its final content.';

create table public.campaign_events (
  id           uuid primary key default gen_random_uuid(),
  campaign_id  uuid not null,
  client_id    uuid not null,
  event_type   text not null,
  payload      jsonb not null default '{}',
  occurred_at  timestamptz not null default now(),
  created_by   uuid references public.internal_users (id) default auth.uid(),
  foreign key (campaign_id, client_id) references public.campaigns (id, client_id) on delete restrict
);
create index campaign_events_campaign_idx on public.campaign_events (campaign_id, occurred_at desc);

-- -----------------------------------------------------------------------------
-- Interested leads and human follow-up
-- -----------------------------------------------------------------------------
create table public.interested_leads (
  id                   uuid primary key default gen_random_uuid(),
  client_id            uuid not null references public.clients (id) on delete restrict,
  campaign_id          uuid,
  customer_record_id   uuid,
  enquiry_reference    text not null,
  reply_category       public.reply_category not null,
  reply_received_at    timestamptz not null default now(),
  reply_summary        text,
  follow_up_status     public.follow_up_status not null default 'new',
  handed_to_client_at  timestamptz,
  customer_contacted   boolean not null default false,
  booking_made         boolean not null default false,
  converted_to_sale    boolean not null default false,
  notes                text,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  unique (id, client_id),
  unique (client_id, enquiry_reference),
  foreign key (campaign_id, client_id) references public.campaigns (id, client_id) on delete restrict,
  foreign key (customer_record_id, client_id) references public.customer_records (id, client_id) on delete restrict
);
create index interested_leads_client_status_idx on public.interested_leads (client_id, follow_up_status);

create table public.follow_up_activities (
  id             uuid primary key default gen_random_uuid(),
  client_id      uuid not null references public.clients (id) on delete restrict,
  lead_id        uuid,
  activity_type  text not null check (activity_type in ('call', 'email', 'meeting', 'note', 'task')),
  summary        text not null check (char_length(summary) between 1 and 2000),
  due_at         timestamptz,
  completed_at   timestamptz,
  created_by     uuid references public.internal_users (id) default auth.uid(),
  created_at     timestamptz not null default now(),
  foreign key (lead_id, client_id) references public.interested_leads (id, client_id) on delete restrict
);
create index follow_up_activities_client_idx on public.follow_up_activities (client_id, created_at desc);

-- -----------------------------------------------------------------------------
-- Sales and commissions (entered manually after speaking with the client)
-- -----------------------------------------------------------------------------
create table public.sales_records (
  id                      uuid primary key default gen_random_uuid(),
  client_id               uuid not null references public.clients (id) on delete restrict,
  campaign_id             uuid,
  lead_id                 uuid,
  enquiry_reference       text not null,
  sale_status             public.sale_status not null default 'interested',
  booking_date            date,
  sale_completed_date     date,
  confirmed_amount_pence  bigint check (confirmed_amount_pence >= 0),
  verified_by             uuid references public.internal_users (id),
  verified_at             timestamptz,
  evidence_reference      text,
  notes                   text,
  created_by              uuid references public.internal_users (id) default auth.uid(),
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  unique (id, client_id),
  foreign key (campaign_id, client_id) references public.campaigns (id, client_id) on delete restrict,
  foreign key (lead_id, client_id) references public.interested_leads (id, client_id) on delete restrict,
  constraint sales_confirmed_requires_amount check (
    sale_status not in ('sale_confirmed', 'paid') or confirmed_amount_pence is not null
  )
);
create index sales_records_client_status_idx on public.sales_records (client_id, sale_status);

create table public.commission_records (
  id                       uuid primary key default gen_random_uuid(),
  client_id                uuid not null,
  sales_record_id          uuid not null,
  -- Rate snapshot at the time of the sale; later rate changes do not alter it.
  commission_rate          numeric(5, 2) not null check (commission_rate >= 0 and commission_rate <= 100),
  sale_amount_pence        bigint not null check (sale_amount_pence >= 0),
  -- Deterministic: round half up to the nearest penny (mirrors src/lib/commission.ts).
  commission_amount_pence  bigint generated always as (
    (sale_amount_pence * (commission_rate * 100)::bigint + 5000) / 10000
  ) stored,
  adjustment_pence         bigint not null default 0,
  adjustment_reason        text,
  net_commission_pence     bigint generated always as (
    ((sale_amount_pence * (commission_rate * 100)::bigint + 5000) / 10000) + adjustment_pence
  ) stored,
  status                   public.commission_status not null default 'pending_verification',
  due_date                 date,
  invoice_reference        text,
  paid_at                  timestamptz,
  notes                    text,
  created_by               uuid references public.internal_users (id) default auth.uid(),
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now(),
  unique (sales_record_id),
  foreign key (sales_record_id, client_id) references public.sales_records (id, client_id) on delete restrict,
  constraint commission_adjustment_has_reason check (adjustment_pence = 0 or adjustment_reason is not null)
);
create index commission_records_client_status_idx on public.commission_records (client_id, status);

-- -----------------------------------------------------------------------------
-- Integration references (identifiers only — NEVER secrets)
-- Secrets live in server-side environment variables / Supabase Vault.
-- -----------------------------------------------------------------------------
create table public.integration_references (
  id           uuid primary key default gen_random_uuid(),
  client_id    uuid not null references public.clients (id) on delete restrict,
  provider     public.integration_provider not null,
  external_id  text not null,
  label        text,
  metadata     jsonb not null default '{}',
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (client_id, provider, external_id)
);
comment on table public.integration_references is 'External IDs (e.g. Brevo list or campaign IDs). Must never contain API keys or tokens.';

-- -----------------------------------------------------------------------------
-- Audit trail (append-only, written by triggers)
-- -----------------------------------------------------------------------------
create table public.audit_events (
  id           bigint generated always as identity primary key,
  occurred_at  timestamptz not null default now(),
  actor_id     uuid,
  client_id    uuid,
  table_name   text not null,
  record_id    uuid,
  action       text not null check (action in ('insert', 'update', 'delete')),
  old_data     jsonb,
  new_data     jsonb
);
create index audit_events_client_idx on public.audit_events (client_id, occurred_at desc);

create function private.write_audit_event() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  row_data jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
begin
  insert into public.audit_events (actor_id, client_id, table_name, record_id, action, old_data, new_data)
  values (
    auth.uid(),
    case when tg_table_name = 'clients' then (row_data ->> 'id')::uuid else (row_data ->> 'client_id')::uuid end,
    tg_table_name,
    (row_data ->> 'id')::uuid,
    lower(tg_op),
    case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end,
    case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) end
  );
  return null;
end;
$$;

-- -----------------------------------------------------------------------------
-- updated_at and audit triggers
-- -----------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array[
    'internal_users', 'clients', 'client_contacts', 'customer_records', 'campaigns',
    'interested_leads', 'sales_records', 'commission_records', 'integration_references'
  ] loop
    execute format('create trigger set_updated_at before update on public.%I for each row execute function private.set_updated_at()', t);
  end loop;

  -- customer_records is deliberately excluded: copying customers' personal data
  -- into the audit log would undermine erasure requests. Milestone 2 will add a
  -- minimal (id-only) audit for customer imports.
  foreach t in array array[
    'clients', 'client_staff_access', 'client_contacts', 'campaigns', 'campaign_approvals',
    'interested_leads', 'sales_records', 'commission_records', 'integration_references', 'suppression_entries'
  ] loop
    execute format('create trigger write_audit_event after insert or update or delete on public.%I for each row execute function private.write_audit_event()', t);
  end loop;
end;
$$;

-- -----------------------------------------------------------------------------
-- Authorisation helpers (SECURITY DEFINER so policies don't recurse into RLS)
-- -----------------------------------------------------------------------------
create function private.current_staff_role() returns public.staff_role
language sql stable security definer set search_path = '' as $$
  select role from public.internal_users where id = (select auth.uid()) and is_active;
$$;

create function private.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(private.current_staff_role() in ('owner', 'admin'), false);
$$;

create function private.can_view_client(target_client_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.is_admin() or exists (
    select 1
    from public.client_staff_access a
    join public.internal_users u on u.id = a.internal_user_id
    where a.client_id = target_client_id
      and a.internal_user_id = (select auth.uid())
      and u.is_active
  );
$$;

create function private.can_manage_client(target_client_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.is_admin() or exists (
    select 1
    from public.client_staff_access a
    join public.internal_users u on u.id = a.internal_user_id
    where a.client_id = target_client_id
      and a.internal_user_id = (select auth.uid())
      and a.access_level = 'manage'
      and u.is_active
      and u.role = 'operator'
  );
$$;

-- When an operator creates a client, give them manage access to it.
-- NOTE: the grant is visible from the NEXT statement onwards (RLS helpers are
-- STABLE and use the statement snapshot), so an operator's INSERT ... RETURNING
-- on clients returns no row. Milestone 2 should create clients through a
-- server-side action that inserts, then selects (or via a dedicated RPC).
create function private.grant_creator_access() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if private.current_staff_role() = 'operator' then
    insert into public.client_staff_access (client_id, internal_user_id, access_level, granted_by)
    values (new.id, auth.uid(), 'manage', auth.uid())
    on conflict do nothing;
  end if;
  return null;
end;
$$;
create trigger grant_creator_access after insert on public.clients
  for each row execute function private.grant_creator_access();

revoke all on all functions in schema private from public;
grant usage on schema private to authenticated;
grant execute on function
  private.current_staff_role(), private.is_admin(),
  private.can_view_client(uuid), private.can_manage_client(uuid)
to authenticated;

-- -----------------------------------------------------------------------------
-- Row Level Security
-- -----------------------------------------------------------------------------
alter table public.internal_users          enable row level security;
alter table public.clients                 enable row level security;
alter table public.client_staff_access     enable row level security;
alter table public.client_contacts         enable row level security;
alter table public.customer_records        enable row level security;
alter table public.suppression_entries     enable row level security;
alter table public.campaigns               enable row level security;
alter table public.campaign_approvals      enable row level security;
alter table public.campaign_events         enable row level security;
alter table public.interested_leads        enable row level security;
alter table public.follow_up_activities    enable row level security;
alter table public.sales_records           enable row level security;
alter table public.commission_records      enable row level security;
alter table public.integration_references  enable row level security;
alter table public.audit_events            enable row level security;

-- The anonymous role gets nothing. All policies below target `authenticated`.
revoke all on all tables in schema public from anon;

-- internal_users: staff see themselves; owners/admins manage the team.
create policy "staff read own profile or admin reads all" on public.internal_users
  for select to authenticated using (id = (select auth.uid()) or private.is_admin());
create policy "admins manage staff" on public.internal_users
  for all to authenticated using (private.is_admin()) with check (private.is_admin());

-- clients
create policy "view permitted clients" on public.clients
  for select to authenticated using (private.can_view_client(id));
create policy "staff create clients" on public.clients
  for insert to authenticated with check (
    private.current_staff_role() in ('owner', 'admin', 'operator')
    and created_by = (select auth.uid())
  );
create policy "manage permitted clients" on public.clients
  for update to authenticated using (private.can_manage_client(id)) with check (private.can_manage_client(id));
-- No delete policy: clients are archived, never deleted through the API.

-- client_staff_access
create policy "view own access or admin" on public.client_staff_access
  for select to authenticated using (internal_user_id = (select auth.uid()) or private.is_admin());
create policy "admins manage access" on public.client_staff_access
  for all to authenticated using (private.is_admin()) with check (private.is_admin());

-- Client-scoped tables: read requires view access; writes require manage access.
do $$
declare t text;
begin
  foreach t in array array[
    'client_contacts', 'customer_records', 'suppression_entries', 'campaigns',
    'interested_leads', 'follow_up_activities', 'sales_records', 'commission_records',
    'integration_references'
  ] loop
    execute format('create policy "view permitted client rows" on public.%I for select to authenticated using (private.can_view_client(client_id))', t);
    execute format('create policy "insert permitted client rows" on public.%I for insert to authenticated with check (private.can_manage_client(client_id))', t);
    execute format('create policy "update permitted client rows" on public.%I for update to authenticated using (private.can_manage_client(client_id)) with check (private.can_manage_client(client_id))', t);
  end loop;
end;
$$;

-- Hard deletion is limited to admins, and only where it is meaningful.
create policy "admins delete contacts" on public.client_contacts
  for delete to authenticated using (private.is_admin());
create policy "admins delete customer records" on public.customer_records
  for delete to authenticated using (private.is_admin());
create policy "admins delete integration references" on public.integration_references
  for delete to authenticated using (private.is_admin());
create policy "admins delete follow-ups" on public.follow_up_activities
  for delete to authenticated using (private.is_admin());

-- Approvals and campaign events are append-only.
create policy "view permitted approvals" on public.campaign_approvals
  for select to authenticated using (private.can_view_client(client_id));
create policy "record approvals" on public.campaign_approvals
  for insert to authenticated with check (private.can_manage_client(client_id) and decided_by = (select auth.uid()));
create policy "view permitted campaign events" on public.campaign_events
  for select to authenticated using (private.can_view_client(client_id));
create policy "record campaign events" on public.campaign_events
  for insert to authenticated with check (private.can_manage_client(client_id));

-- Audit log: readable by owners/admins only; written exclusively by triggers.
create policy "admins read audit log" on public.audit_events
  for select to authenticated using (private.is_admin());
