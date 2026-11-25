-- =============================================================================
-- NEXAI REVENUE RECOVERY — Milestone 2B: customer databases & segmentation
-- =============================================================================
-- SAFETY: additive. Creates nrr_-prefixed tables/types/functions and helper
-- functions in nrr_private. The only changes to existing objects are to
-- Revenue Recovery's OWN nrr_audit_events table (allowed entity values and
-- its read policy). Nothing belonging to other Nexai applications is touched.
--
-- Principles:
--   * Every customer row belongs to exactly one client (client_id) and can
--     never be moved to another client or have its email changed.
--   * The same email under two clients = two completely separate records.
--   * Marketing eligibility is conservative: imports can never produce
--     'verified_eligible'; verification requires an owner/admin and complete
--     evidence, and is recorded with reviewer and date.
--   * Suppressions are keyed by (client, email), survive re-imports and
--     always override eligibility. Lifting one requires an owner/admin and a
--     written reason, and is audited. There is no automatic resubscription.
--   * No delete privileges on customer data through the API.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Types
-- -----------------------------------------------------------------------------
create type public.nrr_eligibility_status as enum (
  'unknown', 'pending_review', 'consent_recorded', 'soft_opt_in_recorded', 'verified_eligible', 'ineligible'
);
create type public.nrr_permission_basis as enum ('not_recorded', 'consent', 'soft_opt_in');
create type public.nrr_suppression_reason as enum (
  'unsubscribed', 'marketing_objection', 'hard_bounce', 'spam_complaint', 'manual', 'unclear_permission', 'other'
);
create type public.nrr_engagement_status as enum ('unknown', 'engaged', 'not_engaged');
create type public.nrr_import_status as enum ('in_progress', 'completed', 'cancelled', 'failed');

-- -----------------------------------------------------------------------------
-- Imports (history + validation summary; never stores customer values)
-- -----------------------------------------------------------------------------
create table public.nrr_contact_imports (
  id                      uuid primary key default gen_random_uuid(),
  client_id               uuid not null references public.nrr_clients (id) on delete restrict,
  file_name               text not null check (char_length(file_name) between 1 and 255),
  file_size_bytes         integer not null check (file_size_bytes between 1 and 5242880),
  file_sha256             text not null check (file_sha256 ~ '^[0-9a-f]{64}$'),
  status                  public.nrr_import_status not null default 'in_progress',
  existing_strategy       text not null default 'skip' check (existing_strategy in ('skip', 'fill_blanks')),
  include_review_rows     boolean not null default true,
  column_mapping          jsonb not null default '{}' check (jsonb_typeof(column_mapping) = 'object'),
  total_rows              integer not null default 0 check (total_rows between 0 and 10000),
  valid_rows              integer not null default 0,
  review_rows             integer not null default 0,
  rejected_rows           integer not null default 0,
  duplicate_in_file_rows  integer not null default 0,
  created_count           integer not null default 0,
  updated_count           integer not null default 0,
  existing_skipped_count  integer not null default 0,
  suppressions_added      integer not null default 0,
  -- Row numbers, field keys and issue codes only — never customer values.
  issues                  jsonb not null default '[]' check (jsonb_typeof(issues) = 'array' and jsonb_array_length(issues) <= 2000),
  created_by              uuid references public.nrr_staff (user_id) on delete set null,
  created_at              timestamptz not null default now(),
  completed_at            timestamptz,
  unique (id, client_id)
);
create index nrr_contact_imports_client_idx on public.nrr_contact_imports (client_id, created_at desc);
create index nrr_contact_imports_hash_idx on public.nrr_contact_imports (client_id, file_sha256);

-- -----------------------------------------------------------------------------
-- Contacts (a client's customers)
-- -----------------------------------------------------------------------------
create table public.nrr_contacts (
  id                         uuid primary key default gen_random_uuid(),
  client_id                  uuid not null references public.nrr_clients (id) on delete restrict,
  email                      text not null check (
                               char_length(email) <= 254 and email = lower(btrim(email))
                               and email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  first_name                 text check (char_length(first_name) <= 100),
  last_name                  text check (char_length(last_name) <= 100),
  customer_reference         text check (char_length(customer_reference) <= 100),
  phone                      text check (char_length(phone) <= 40),
  previous_service           text check (char_length(previous_service) <= 200),
  previous_category          text check (char_length(previous_category) <= 120),
  customer_type              text check (char_length(customer_type) <= 60),
  last_purchase_date         date,
  notes                      text check (char_length(notes) <= 2000),
  additional_fields          jsonb not null default '{}' check (jsonb_typeof(additional_fields) = 'object'),

  -- Marketing eligibility evidence (operational record, not a legal conclusion)
  eligibility_status         public.nrr_eligibility_status not null default 'unknown',
  permission_basis           public.nrr_permission_basis not null default 'not_recorded',
  consent_date               date,
  consent_source             text check (char_length(consent_source) <= 300),
  evidence_reference         text check (char_length(evidence_reference) <= 300),
  marketing_preference       text check (char_length(marketing_preference) <= 300),
  opt_out_offered            boolean,
  opt_out_exercised          boolean,
  similar_products           boolean,
  eligibility_notes          text check (char_length(eligibility_notes) <= 2000),
  eligibility_reviewed_by    uuid,
  eligibility_reviewed_at    timestamptz,
  -- Reserved for the separate pre-send provider-policy check (Milestone 4).
  provider_policy_verified_at timestamptz,
  provider_policy_verified_by uuid,

  -- Contact frequency / engagement (never fabricated: only known facts)
  last_marketing_contact_at  date,
  last_campaign_reference    text check (char_length(last_campaign_reference) <= 200),
  last_reply_at              date,
  engagement_status          public.nrr_engagement_status not null default 'unknown',
  followups_stopped          boolean not null default false,
  followups_stopped_at       timestamptz,
  followups_stopped_reason   text check (char_length(followups_stopped_reason) <= 500),

  first_import_id            uuid,
  last_import_id             uuid,
  created_by                 uuid,
  created_at                 timestamptz not null default now(),
  updated_at                 timestamptz not null default now(),
  unique (client_id, email),
  unique (id, client_id),
  foreign key (first_import_id, client_id) references public.nrr_contact_imports (id, client_id) on delete restrict,
  foreign key (last_import_id, client_id) references public.nrr_contact_imports (id, client_id) on delete restrict
);
create index nrr_contacts_client_created_idx on public.nrr_contacts (client_id, created_at desc);
create index nrr_contacts_client_purchase_idx on public.nrr_contacts (client_id, last_purchase_date);
create index nrr_contacts_client_status_idx on public.nrr_contacts (client_id, eligibility_status);

-- -----------------------------------------------------------------------------
-- Suppressions: keyed by (client, email) so they outlive contacts and imports
-- -----------------------------------------------------------------------------
create table public.nrr_contact_suppressions (
  id           uuid primary key default gen_random_uuid(),
  client_id    uuid not null references public.nrr_clients (id) on delete restrict,
  email        text not null check (char_length(email) <= 254 and email = lower(btrim(email))),
  reason       public.nrr_suppression_reason not null,
  notes        text check (char_length(notes) <= 1000),
  source       text not null default 'manual' check (source in ('import', 'manual')),
  import_id    uuid,
  created_by   uuid,
  created_at   timestamptz not null default now(),
  lifted_at    timestamptz,
  lifted_by    uuid,
  lift_reason  text check (lift_reason is null or char_length(btrim(lift_reason)) between 10 and 1000),
  constraint nrr_suppressions_lift_consistency check ((lifted_at is null) = (lift_reason is null)),
  foreign key (import_id, client_id) references public.nrr_contact_imports (id, client_id) on delete restrict
);
create unique index nrr_contact_suppressions_active_idx on public.nrr_contact_suppressions (client_id, email) where lifted_at is null;
create index nrr_contact_suppressions_client_idx on public.nrr_contact_suppressions (client_id, created_at desc);

-- -----------------------------------------------------------------------------
-- Saved segments
-- -----------------------------------------------------------------------------
create table public.nrr_segments (
  id           uuid primary key default gen_random_uuid(),
  client_id    uuid not null references public.nrr_clients (id) on delete restrict,
  name         text not null check (char_length(btrim(name)) between 2 and 80),
  description  text check (char_length(description) <= 500),
  filters      jsonb not null default '{}' check (jsonb_typeof(filters) = 'object'),
  created_by   uuid,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  archived_at  timestamptz,
  unique (id, client_id)
);
create unique index nrr_segments_name_idx on public.nrr_segments (client_id, lower(btrim(name))) where archived_at is null;

-- -----------------------------------------------------------------------------
-- Per-contact history (append-only)
-- -----------------------------------------------------------------------------
create table public.nrr_contact_events (
  id                  bigint generated always as identity primary key,
  client_id           uuid not null,
  contact_id          uuid not null,
  event_type          text not null check (event_type in (
                        'created', 'imported', 'updated', 'eligibility_changed', 'suppressed', 'suppression_lifted',
                        'followups_stopped', 'followups_resumed', 'marketing_contact_recorded', 'reply_recorded', 'note')),
  summary             text not null check (char_length(summary) <= 500),
  campaign_reference  text check (char_length(campaign_reference) <= 200),
  details             jsonb not null default '{}',
  source              text not null default 'system' check (source in ('system', 'import', 'manual')),
  actor_id            uuid,
  actor_name          text,
  occurred_at         timestamptz not null default now(),
  foreign key (contact_id, client_id) references public.nrr_contacts (id, client_id) on delete restrict
);
create index nrr_contact_events_contact_idx on public.nrr_contact_events (contact_id, occurred_at desc);

-- -----------------------------------------------------------------------------
-- Audit log: allow the new entity types (Revenue Recovery's own table)
-- -----------------------------------------------------------------------------
alter table public.nrr_audit_events drop constraint nrr_audit_events_entity_check;
alter table public.nrr_audit_events add constraint nrr_audit_events_entity_check
  check (entity in ('client', 'client_access', 'staff', 'contact_import', 'segment', 'suppression', 'contact'));

drop policy "nrr audit readable by admins or permitted client staff" on public.nrr_audit_events;
create policy "nrr audit readable by admins or permitted client staff" on public.nrr_audit_events
  for select to authenticated
  using (
    nrr_private.is_admin()
    or (entity in ('client', 'contact_import', 'segment', 'suppression', 'contact')
        and client_id is not null and nrr_private.can_view_client(client_id))
  );

-- -----------------------------------------------------------------------------
-- Helpers
-- -----------------------------------------------------------------------------
create function nrr_private.active_suppression_reason(p_client_id uuid, p_email text)
returns public.nrr_suppression_reason
language sql stable security definer set search_path = '' as $$
  select s.reason from public.nrr_contact_suppressions s
  where s.client_id = p_client_id and s.email = p_email and s.lifted_at is null
  limit 1;
$$;

create function nrr_private.effective_eligibility(p_status public.nrr_eligibility_status, p_reason public.nrr_suppression_reason)
returns text language sql immutable set search_path = '' as $$
  select case
    when p_reason = 'unsubscribed' then 'unsubscribed'
    when p_reason is not null then 'suppressed'
    else p_status::text
  end;
$$;

/** Contact is currently eligible for marketing (before campaign-specific checks). */
create function nrr_private.is_marketing_eligible(p_status public.nrr_eligibility_status, p_reason public.nrr_suppression_reason,
  p_followups_stopped boolean, p_opt_out_exercised boolean)
returns boolean language sql immutable set search_path = '' as $$
  select p_status = 'verified_eligible' and p_reason is null and not p_followups_stopped and coalesce(p_opt_out_exercised, false) = false;
$$;

create function nrr_private.log_contact_event(p_client_id uuid, p_contact_id uuid, p_type text, p_summary text,
  p_details jsonb default '{}', p_source text default 'system')
returns void language sql security definer set search_path = '' as $$
  insert into public.nrr_contact_events (client_id, contact_id, event_type, summary, details, source, actor_id, actor_name)
  values (p_client_id, p_contact_id, p_type, p_summary, coalesce(p_details, '{}'), p_source, auth.uid(), nrr_private.actor_name());
$$;

create function nrr_private.audit(p_client_id uuid, p_entity text, p_entity_id text, p_action text, p_summary text, p_changes jsonb default '{}')
returns void language sql security definer set search_path = '' as $$
  insert into public.nrr_audit_events (actor_id, actor_name, client_id, entity, entity_id, action, summary, changes)
  values (auth.uid(), nrr_private.actor_name(), p_client_id, p_entity, p_entity_id, p_action, p_summary, coalesce(p_changes, '{}'));
$$;

-- -----------------------------------------------------------------------------
-- Contact triggers
-- -----------------------------------------------------------------------------
create function nrr_private.guard_contact() returns trigger
language plpgsql set search_path = '' as $$
declare
  evidence_changed boolean;
begin
  if tg_op = 'INSERT' then
    if exists (select 1 from public.nrr_clients c where c.id = new.client_id and c.status = 'archived') then
      raise exception 'Cannot add contacts to an archived client' using errcode = 'P0001';
    end if;
    new.created_by := coalesce(auth.uid(), new.created_by);
    new.created_at := now();
    new.provider_policy_verified_at := null;
    new.provider_policy_verified_by := null;
    -- Imports and manual creation can never start as verified.
    if new.eligibility_status = 'verified_eligible' then
      new.eligibility_status := 'pending_review';
    end if;
    if coalesce(new.opt_out_exercised, false) then
      new.eligibility_status := 'ineligible';
    end if;
    new.eligibility_reviewed_by := null;
    new.eligibility_reviewed_at := null;
    new.followups_stopped_at := case when new.followups_stopped then now() end;
    return new;
  end if;

  -- UPDATE: identity of the record is fixed.
  if new.client_id <> old.client_id then
    raise exception 'A contact cannot be moved to another client' using errcode = 'P0001';
  end if;
  if new.email <> old.email then
    raise exception 'A contact''s email cannot be changed; add a new contact instead' using errcode = 'P0001';
  end if;
  new.id := old.id;
  new.created_by := old.created_by;
  new.created_at := old.created_at;
  new.first_import_id := old.first_import_id;
  new.provider_policy_verified_at := old.provider_policy_verified_at;
  new.provider_policy_verified_by := old.provider_policy_verified_by;

  evidence_changed :=
    new.eligibility_status is distinct from old.eligibility_status
    or new.permission_basis is distinct from old.permission_basis
    or new.consent_date is distinct from old.consent_date
    or new.consent_source is distinct from old.consent_source
    or new.evidence_reference is distinct from old.evidence_reference
    or new.opt_out_offered is distinct from old.opt_out_offered
    or new.opt_out_exercised is distinct from old.opt_out_exercised
    or new.similar_products is distinct from old.similar_products
    or new.eligibility_notes is distinct from old.eligibility_notes
    or new.marketing_preference is distinct from old.marketing_preference;

  if coalesce(new.opt_out_exercised, false) and new.eligibility_status <> 'ineligible' then
    new.eligibility_status := 'ineligible';
  end if;

  if evidence_changed then
    if new.eligibility_status = 'verified_eligible' then
      if auth.uid() is not null and not nrr_private.is_admin() then
        raise exception 'Only an owner or admin can verify marketing eligibility' using errcode = '42501';
      end if;
      if nrr_private.active_suppression_reason(new.client_id, new.email) is not null then
        raise exception 'A suppressed contact cannot be verified as eligible' using errcode = 'P0001';
      end if;
      if new.permission_basis = 'consent' then
        if new.consent_date is null or (new.consent_source is null and new.evidence_reference is null) then
          raise exception 'Consent verification needs a consent date and a source or evidence reference' using errcode = 'P0001';
        end if;
      elsif new.permission_basis = 'soft_opt_in' then
        if new.opt_out_offered is not true or new.opt_out_exercised is not false or new.similar_products is not true
           or (new.consent_source is null and new.evidence_reference is null) then
          raise exception 'Soft opt-in verification needs: opt-out offered, not exercised, similar products, and a source or evidence reference' using errcode = 'P0001';
        end if;
      else
        raise exception 'Record a permission basis before verifying eligibility' using errcode = 'P0001';
      end if;
    end if;
    new.eligibility_reviewed_by := auth.uid();
    new.eligibility_reviewed_at := now();
  else
    new.eligibility_reviewed_by := old.eligibility_reviewed_by;
    new.eligibility_reviewed_at := old.eligibility_reviewed_at;
  end if;

  if new.followups_stopped and not old.followups_stopped then
    new.followups_stopped_at := now();
  elsif not new.followups_stopped then
    new.followups_stopped_at := null;
    new.followups_stopped_reason := null;
  else
    new.followups_stopped_at := old.followups_stopped_at;
  end if;
  return new;
end;
$$;

create function nrr_private.contact_history() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  changed text[];
  col text;
  labels constant jsonb := '{"unknown":"Unknown","pending_review":"Pending review","consent_recorded":"Consent evidence recorded","soft_opt_in_recorded":"Soft opt-in evidence recorded","verified_eligible":"Verified eligible","ineligible":"Ineligible"}';
begin
  if tg_op = 'INSERT' then
    perform nrr_private.log_contact_event(new.client_id, new.id,
      case when new.first_import_id is not null then 'imported' else 'created' end,
      case when new.first_import_id is not null then 'Added by CSV import.' else 'Contact added manually.' end,
      jsonb_build_object('import_id', new.first_import_id),
      case when new.first_import_id is not null then 'import' else 'manual' end);
    return null;
  end if;

  if new.eligibility_status is distinct from old.eligibility_status then
    perform nrr_private.log_contact_event(new.client_id, new.id, 'eligibility_changed',
      format('Eligibility changed from %s to %s.', labels ->> old.eligibility_status::text, labels ->> new.eligibility_status::text),
      jsonb_build_object('from', old.eligibility_status, 'to', new.eligibility_status, 'basis', new.permission_basis), 'manual');
  end if;
  if new.followups_stopped and not old.followups_stopped then
    perform nrr_private.log_contact_event(new.client_id, new.id, 'followups_stopped', 'Follow-ups stopped.', '{}', 'manual');
  elsif old.followups_stopped and not new.followups_stopped then
    perform nrr_private.log_contact_event(new.client_id, new.id, 'followups_resumed', 'Follow-up stop removed.', '{}', 'manual');
  end if;

  -- Field names only (no values) for general edits.
  for col in select key from jsonb_each(to_jsonb(new)) loop
    if col not in ('updated_at', 'eligibility_status', 'eligibility_reviewed_by', 'eligibility_reviewed_at', 'followups_stopped',
                   'followups_stopped_at', 'last_import_id')
       and (to_jsonb(new) -> col) is distinct from (to_jsonb(old) -> col) then
      changed := array_append(changed, col);
    end if;
  end loop;
  if changed is not null then
    perform nrr_private.log_contact_event(new.client_id, new.id, 'updated',
      format('Updated: %s.', replace(array_to_string(changed, ', '), '_', ' ')),
      jsonb_build_object('fields', to_jsonb(changed)),
      case when new.last_import_id is distinct from old.last_import_id then 'import' else 'manual' end);
  end if;
  return null;
end;
$$;

create trigger nrr_contacts_guard before insert or update on public.nrr_contacts
  for each row execute function nrr_private.guard_contact();
create trigger nrr_contacts_set_updated_at before update on public.nrr_contacts
  for each row execute function nrr_private.set_updated_at();
create trigger nrr_contacts_history after insert or update on public.nrr_contacts
  for each row execute function nrr_private.contact_history();

-- -----------------------------------------------------------------------------
-- Suppression triggers
-- -----------------------------------------------------------------------------
create function nrr_private.guard_suppression() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.created_by := coalesce(auth.uid(), new.created_by);
    new.created_at := now();
    new.lifted_at := null;
    new.lifted_by := null;
    new.lift_reason := null;
    return new;
  end if;
  -- Only lifting is allowed, once, by an owner/admin, with a reason.
  if old.lifted_at is not null then
    raise exception 'This suppression has already been lifted' using errcode = 'P0001';
  end if;
  if row(new.client_id, new.email, new.reason, new.notes, new.source, new.import_id, new.created_by, new.created_at)
     is distinct from row(old.client_id, old.email, old.reason, old.notes, old.source, old.import_id, old.created_by, old.created_at) then
    raise exception 'Suppressions cannot be edited' using errcode = 'P0001';
  end if;
  if new.lift_reason is null then
    raise exception 'A reason is required to lift a suppression' using errcode = 'P0001';
  end if;
  if auth.uid() is not null and not nrr_private.is_admin() then
    raise exception 'Only an owner or admin can lift a suppression' using errcode = '42501';
  end if;
  new.lifted_at := now();
  new.lifted_by := auth.uid();
  return new;
end;
$$;

create function nrr_private.suppression_history() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_contact uuid;
begin
  select c.id into v_contact from public.nrr_contacts c where c.client_id = new.client_id and c.email = new.email;
  if tg_op = 'INSERT' then
    if v_contact is not null then
      perform nrr_private.log_contact_event(new.client_id, v_contact, 'suppressed',
        format('Suppressed: %s.', replace(new.reason::text, '_', ' ')), jsonb_build_object('reason', new.reason), new.source);
    end if;
    perform nrr_private.audit(new.client_id, 'suppression', new.id::text, 'suppression_added',
      format('Suppression added (%s, %s).', replace(new.reason::text, '_', ' '), new.source),
      jsonb_build_object('reason', new.reason, 'source', new.source));
  else
    if v_contact is not null then
      perform nrr_private.log_contact_event(new.client_id, v_contact, 'suppression_lifted',
        'Suppression lifted by an administrator.', jsonb_build_object('reason', new.lift_reason), 'manual');
    end if;
    perform nrr_private.audit(new.client_id, 'suppression', new.id::text, 'suppression_lifted',
      'Suppression lifted by an administrator.', jsonb_build_object('lift_reason', new.lift_reason));
  end if;
  return null;
end;
$$;

create trigger nrr_suppressions_guard before insert or update on public.nrr_contact_suppressions
  for each row execute function nrr_private.guard_suppression();
create trigger nrr_suppressions_history after insert or update on public.nrr_contact_suppressions
  for each row execute function nrr_private.suppression_history();

-- -----------------------------------------------------------------------------
-- Import and segment triggers
-- -----------------------------------------------------------------------------
create function nrr_private.guard_import() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if exists (select 1 from public.nrr_clients c where c.id = new.client_id and c.status = 'archived') then
      raise exception 'Cannot import into an archived client' using errcode = 'P0001';
    end if;
    new.created_by := coalesce(auth.uid(), new.created_by);
    new.created_at := now();
    new.status := 'in_progress';
    new.completed_at := null;
    new.created_count := 0; new.updated_count := 0; new.existing_skipped_count := 0; new.suppressions_added := 0;
    return new;
  end if;
  if old.status <> 'in_progress' then
    raise exception 'This import is already finished' using errcode = 'P0001';
  end if;
  new.id := old.id; new.client_id := old.client_id; new.created_by := old.created_by; new.created_at := old.created_at;
  new.file_sha256 := old.file_sha256; new.file_name := old.file_name; new.file_size_bytes := old.file_size_bytes;
  -- Result counters are maintained only by nrr_import_contacts_batch.
  if current_setting('nrr.import_counters', true) is distinct from 'on' then
    new.created_count := old.created_count; new.updated_count := old.updated_count;
    new.existing_skipped_count := old.existing_skipped_count; new.suppressions_added := old.suppressions_added;
  end if;
  if new.status <> 'in_progress' then
    new.completed_at := now();
  end if;
  return new;
end;
$$;

create function nrr_private.import_history() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    perform nrr_private.audit(new.client_id, 'contact_import', new.id::text, 'import_started',
      format('CSV import started (%s rows).', new.total_rows), jsonb_build_object('total_rows', new.total_rows));
  elsif new.status <> old.status then
    perform nrr_private.audit(new.client_id, 'contact_import', new.id::text, 'import_' || new.status::text,
      format('CSV import %s: %s created, %s updated, %s skipped, %s suppressions.', replace(new.status::text, '_', ' '),
        new.created_count, new.updated_count, new.existing_skipped_count, new.suppressions_added),
      jsonb_build_object('created', new.created_count, 'updated', new.updated_count, 'skipped', new.existing_skipped_count,
        'suppressions', new.suppressions_added, 'rejected', new.rejected_rows));
  end if;
  return null;
end;
$$;

create trigger nrr_imports_guard before insert or update on public.nrr_contact_imports
  for each row execute function nrr_private.guard_import();
create trigger nrr_imports_history after insert or update on public.nrr_contact_imports
  for each row execute function nrr_private.import_history();

create function nrr_private.guard_segment() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.created_by := coalesce(auth.uid(), new.created_by);
    new.created_at := now();
    return new;
  end if;
  if new.client_id <> old.client_id then
    raise exception 'A segment cannot be moved to another client' using errcode = 'P0001';
  end if;
  new.id := old.id; new.created_by := old.created_by; new.created_at := old.created_at;
  return new;
end;
$$;

create function nrr_private.segment_history() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform nrr_private.audit(new.client_id, 'segment', new.id::text,
    case when tg_op = 'INSERT' then 'segment_created' when new.archived_at is not null and old.archived_at is null then 'segment_archived' else 'segment_updated' end,
    format('Segment "%s" %s.', new.name,
      case when tg_op = 'INSERT' then 'saved' when new.archived_at is not null and old.archived_at is null then 'archived' else 'updated' end));
  return null;
end;
$$;

create trigger nrr_segments_guard before insert or update on public.nrr_segments
  for each row execute function nrr_private.guard_segment();
create trigger nrr_segments_set_updated_at before update on public.nrr_segments
  for each row execute function nrr_private.set_updated_at();
create trigger nrr_segments_history after insert or update on public.nrr_segments
  for each row execute function nrr_private.segment_history();

-- -----------------------------------------------------------------------------
-- Segment filter predicate (shared by list, preview and analysis)
-- NULL-safe: every test is "(condition) is not true", so a missing value (e.g.
-- an unknown purchase date) never matches a date-based filter.
-- Filters (all optional):
--   activity: any | recent_6m | over_6m | over_12m | over_24m | due_annual | unknown_date
--   purchase_from / purchase_to: YYYY-MM-DD
--   service / category / customer_type: case-insensitive "contains"
--   eligibility: array of effective states
--   last_contact: any | never | within_90d | over_90d | over_180d
--   followups: any | active | stopped
-- -----------------------------------------------------------------------------
create function nrr_private.contact_matches(c public.nrr_contacts, p_reason public.nrr_suppression_reason, f jsonb)
returns boolean language plpgsql stable set search_path = '' as $$
declare
  activity text := coalesce(f ->> 'activity', 'any');
  last_contact text := coalesce(f ->> 'last_contact', 'any');
  followups text := coalesce(f ->> 'followups', 'any');
  today date := current_date;
begin
  if activity = 'recent_6m' and (c.last_purchase_date > today - interval '6 months') is not true then return false; end if;
  if activity = 'over_6m' and (c.last_purchase_date <= today - interval '6 months') is not true then return false; end if;
  if activity = 'over_12m' and (c.last_purchase_date <= today - interval '12 months') is not true then return false; end if;
  if activity = 'over_24m' and (c.last_purchase_date <= today - interval '24 months') is not true then return false; end if;
  if activity = 'due_annual' and (c.last_purchase_date <= today - interval '11 months' and c.last_purchase_date > today - interval '13 months') is not true then return false; end if;
  if activity = 'unknown_date' and c.last_purchase_date is not null then return false; end if;
  if (f ->> 'purchase_from') is not null and (c.last_purchase_date >= (f ->> 'purchase_from')::date) is not true then return false; end if;
  if (f ->> 'purchase_to') is not null and (c.last_purchase_date <= (f ->> 'purchase_to')::date) is not true then return false; end if;
  if coalesce(f ->> 'service', '') <> '' and (c.previous_service ilike '%' || (f ->> 'service') || '%') is not true then return false; end if;
  if coalesce(f ->> 'category', '') <> '' and (c.previous_category ilike '%' || (f ->> 'category') || '%') is not true then return false; end if;
  if coalesce(f ->> 'customer_type', '') <> '' and (c.customer_type ilike '%' || (f ->> 'customer_type') || '%') is not true then return false; end if;
  if jsonb_typeof(f -> 'eligibility') = 'array' and jsonb_array_length(f -> 'eligibility') > 0
     and ((f -> 'eligibility') ? nrr_private.effective_eligibility(c.eligibility_status, p_reason)) is not true then return false; end if;
  if last_contact = 'never' and c.last_marketing_contact_at is not null then return false; end if;
  if last_contact = 'within_90d' and (c.last_marketing_contact_at > today - 90) is not true then return false; end if;
  if last_contact = 'over_90d' and (c.last_marketing_contact_at is null or c.last_marketing_contact_at <= today - 90) is not true then return false; end if;
  if last_contact = 'over_180d' and (c.last_marketing_contact_at is null or c.last_marketing_contact_at <= today - 180) is not true then return false; end if;
  if followups = 'active' and c.followups_stopped then return false; end if;
  if followups = 'stopped' and not c.followups_stopped then return false; end if;
  return true;
end;
$$;

-- -----------------------------------------------------------------------------
-- API functions (SECURITY INVOKER: Row Level Security applies to the caller)
-- -----------------------------------------------------------------------------

/** Paged contact list with effective eligibility. Use .range() and count. */
create function public.nrr_list_contacts(p_client_id uuid, p_filters jsonb default '{}', p_search text default null)
returns table (
  id uuid, client_id uuid, email text, first_name text, last_name text, customer_reference text,
  previous_service text, previous_category text, customer_type text, last_purchase_date date,
  eligibility_status public.nrr_eligibility_status, effective_eligibility text, suppression_reason public.nrr_suppression_reason,
  marketing_eligible boolean, last_marketing_contact_at date, followups_stopped boolean, created_at timestamptz
)
language sql stable security invoker set search_path = '' as $$
  select c.id, c.client_id, c.email, c.first_name, c.last_name, c.customer_reference, c.previous_service, c.previous_category,
         c.customer_type, c.last_purchase_date, c.eligibility_status,
         nrr_private.effective_eligibility(c.eligibility_status, s.reason), s.reason,
         nrr_private.is_marketing_eligible(c.eligibility_status, s.reason, c.followups_stopped, c.opt_out_exercised),
         c.last_marketing_contact_at, c.followups_stopped, c.created_at
  from public.nrr_contacts c
  left join public.nrr_contact_suppressions s on s.client_id = c.client_id and s.email = c.email and s.lifted_at is null
  where c.client_id = p_client_id
    and nrr_private.contact_matches(c, s.reason, coalesce(p_filters, '{}'))
    and (coalesce(btrim(p_search), '') = ''
         or c.email ilike '%' || btrim(p_search) || '%'
         or concat_ws(' ', c.first_name, c.last_name) ilike '%' || btrim(p_search) || '%'
         or c.customer_reference ilike '%' || btrim(p_search) || '%')
  order by c.created_at desc, c.id;
$$;

/** Counts for a filter: total contacts vs contacts currently eligible for marketing. */
create function public.nrr_segment_preview(p_client_id uuid, p_filters jsonb default '{}')
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'total', count(*),
    'eligible', count(*) filter (where nrr_private.is_marketing_eligible(c.eligibility_status, s.reason, c.followups_stopped, c.opt_out_exercised))
  )
  from public.nrr_contacts c
  left join public.nrr_contact_suppressions s on s.client_id = c.client_id and s.email = c.email and s.lifted_at is null
  where c.client_id = p_client_id and nrr_private.contact_matches(c, s.reason, coalesce(p_filters, '{}'));
$$;

/** Headline figures for the Customer Databases page. */
create function public.nrr_contact_stats(p_client_id uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with x as (
    select c.eligibility_status, s.reason, c.followups_stopped, c.opt_out_exercised
    from public.nrr_contacts c
    left join public.nrr_contact_suppressions s on s.client_id = c.client_id and s.email = c.email and s.lifted_at is null
    where c.client_id = p_client_id
  )
  select jsonb_build_object(
    'total', (select count(*) from x),
    'awaiting_review', (select count(*) from x where reason is null and eligibility_status in ('unknown', 'pending_review', 'consent_recorded', 'soft_opt_in_recorded')),
    'marketing_eligible', (select count(*) from x where nrr_private.is_marketing_eligible(eligibility_status, reason, followups_stopped, opt_out_exercised)),
    'ineligible', (select count(*) from x where reason is null and eligibility_status = 'ineligible'),
    'suppressed_contacts', (select count(*) from x where reason is not null),
    'suppressions_total', (select count(*) from public.nrr_contact_suppressions where client_id = p_client_id and lifted_at is null),
    'segments', (select count(*) from public.nrr_segments where client_id = p_client_id and archived_at is null),
    'last_import_at', (select max(completed_at) from public.nrr_contact_imports where client_id = p_client_id and status = 'completed'),
    'by_status', (select coalesce(jsonb_object_agg(k, n), '{}') from (
        select nrr_private.effective_eligibility(eligibility_status, reason) k, count(*) n from x group by 1) t)
  );
$$;

/** Aggregated statistics only (no personal data) for the future NRR 01 analyser. */
create function public.nrr_contact_analysis(p_client_id uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with x as (
    select c.last_purchase_date, nullif(btrim(c.previous_category), '') cat, nullif(btrim(c.previous_service), '') svc,
           nrr_private.is_marketing_eligible(c.eligibility_status, s.reason, c.followups_stopped, c.opt_out_exercised) eligible,
           case
             when c.last_purchase_date is null then 'unknown'
             when c.last_purchase_date > current_date - interval '6 months' then '0-6 months'
             when c.last_purchase_date > current_date - interval '12 months' then '6-12 months'
             when c.last_purchase_date > current_date - interval '24 months' then '12-24 months'
             else '24+ months'
           end period
    from public.nrr_contacts c
    left join public.nrr_contact_suppressions s on s.client_id = c.client_id and s.email = c.email and s.lifted_at is null
    where c.client_id = p_client_id
  )
  select jsonb_build_object(
    'total', (select count(*) from x),
    'eligible', (select count(*) from x where eligible),
    'by_period', (select coalesce(jsonb_agg(jsonb_build_object('period', period, 'total', n, 'eligible', e) order by period), '[]')
                  from (select period, count(*) n, count(*) filter (where eligible) e from x group by period) t),
    'by_category_period', (select coalesce(jsonb_agg(jsonb_build_object('category', cat, 'period', period, 'total', n, 'eligible', e)), '[]')
                  from (select coalesce(cat, svc) cat, period, count(*) n, count(*) filter (where eligible) e from x group by 1, 2) t)
  );
$$;

/**
 * Import one batch (max 500 rows) of already-validated rows into an in-progress
 * import. Runs as the caller, so RLS applies. Never overwrites existing values,
 * never touches eligibility of existing contacts, never lifts a suppression.
 */
create function public.nrr_import_contacts_batch(p_import_id uuid, p_rows jsonb)
returns jsonb language plpgsql volatile security invoker set search_path = '' as $$
declare
  imp record;
  v_emails text[];
  v_existing text[];
  v_created int := 0;
  v_updated int := 0;
  v_suppressed int := 0;
begin
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 500 then
    raise exception 'A batch must be an array of at most 500 rows' using errcode = '22023';
  end if;
  select i.id, i.client_id, i.status, i.existing_strategy into imp
  from public.nrr_contact_imports i where i.id = p_import_id;
  if imp.id is null then
    raise exception 'Import not found' using errcode = 'P0002';
  end if;
  if imp.status <> 'in_progress' then
    raise exception 'This import is already finished' using errcode = 'P0001';
  end if;
  if not nrr_private.can_manage_client(imp.client_id) then
    raise exception 'Not permitted to import for this client' using errcode = '42501';
  end if;

  select array_agg(distinct lower(btrim(r ->> 'email'))) into v_emails from jsonb_array_elements(p_rows) r;
  select array_agg(c.email) into v_existing from public.nrr_contacts c where c.client_id = imp.client_id and c.email = any(v_emails);
  v_existing := coalesce(v_existing, '{}');

  insert into public.nrr_contacts (
    client_id, email, first_name, last_name, customer_reference, phone, previous_service, previous_category, customer_type,
    last_purchase_date, notes, additional_fields, eligibility_status, permission_basis, consent_date, consent_source,
    evidence_reference, marketing_preference, opt_out_exercised, last_marketing_contact_at, last_campaign_reference,
    first_import_id, last_import_id)
  select distinct on (lower(btrim(r.email)))
    imp.client_id, lower(btrim(r.email)), r.first_name, r.last_name, r.customer_reference, r.phone, r.previous_service,
    r.previous_category, r.customer_type, r.last_purchase_date, r.notes, coalesce(r.additional_fields, '{}'),
    case when r.eligibility_status in ('unknown', 'pending_review', 'consent_recorded', 'soft_opt_in_recorded', 'ineligible')
         then r.eligibility_status::public.nrr_eligibility_status else 'unknown' end,
    coalesce(r.permission_basis::public.nrr_permission_basis, 'not_recorded'), r.consent_date, r.consent_source,
    r.evidence_reference, r.marketing_preference, r.opt_out_exercised, r.last_marketing_contact_at, r.last_campaign_reference,
    imp.id, imp.id
  from jsonb_to_recordset(p_rows) as r(
    row_number int, email text, first_name text, last_name text, customer_reference text, phone text, previous_service text,
    previous_category text, customer_type text, last_purchase_date date, notes text, additional_fields jsonb,
    eligibility_status text, permission_basis text, consent_date date, consent_source text, evidence_reference text,
    marketing_preference text, opt_out_exercised boolean, last_marketing_contact_at date, last_campaign_reference text,
    suppress_reason text)
  where not (lower(btrim(r.email)) = any(v_existing))
  order by lower(btrim(r.email)), r.row_number
  on conflict (client_id, email) do nothing;
  get diagnostics v_created = row_count;

  if imp.existing_strategy = 'fill_blanks' and cardinality(v_existing) > 0 then
    -- Fill only empty descriptive fields. Eligibility, evidence and suppression are never changed here.
    update public.nrr_contacts c set
      first_name = coalesce(c.first_name, r.first_name),
      last_name = coalesce(c.last_name, r.last_name),
      customer_reference = coalesce(c.customer_reference, r.customer_reference),
      phone = coalesce(c.phone, r.phone),
      previous_service = coalesce(c.previous_service, r.previous_service),
      previous_category = coalesce(c.previous_category, r.previous_category),
      customer_type = coalesce(c.customer_type, r.customer_type),
      last_purchase_date = coalesce(c.last_purchase_date, r.last_purchase_date),
      last_import_id = imp.id
    from (
      select distinct on (lower(btrim(x.email))) lower(btrim(x.email)) email, x.first_name, x.last_name, x.customer_reference, x.phone,
             x.previous_service, x.previous_category, x.customer_type, x.last_purchase_date
      from jsonb_to_recordset(p_rows) as x(row_number int, email text, first_name text, last_name text, customer_reference text,
             phone text, previous_service text, previous_category text, customer_type text, last_purchase_date date)
      order by lower(btrim(x.email)), x.row_number
    ) r
    where c.client_id = imp.client_id and c.email = r.email and c.email = any(v_existing)
      and (  (c.first_name is null and r.first_name is not null) or (c.last_name is null and r.last_name is not null)
          or (c.customer_reference is null and r.customer_reference is not null) or (c.phone is null and r.phone is not null)
          or (c.previous_service is null and r.previous_service is not null) or (c.previous_category is null and r.previous_category is not null)
          or (c.customer_type is null and r.customer_type is not null) or (c.last_purchase_date is null and r.last_purchase_date is not null));
    get diagnostics v_updated = row_count;
  end if;

  -- Opt-outs in the file become suppressions. Existing suppressions are never removed.
  insert into public.nrr_contact_suppressions (client_id, email, reason, source, import_id, notes)
  select distinct on (lower(btrim(r.email))) imp.client_id, lower(btrim(r.email)), r.suppress_reason::public.nrr_suppression_reason,
         'import', imp.id, 'Opt-out recorded in the imported file.'
  from jsonb_to_recordset(p_rows) as r(row_number int, email text, suppress_reason text)
  where r.suppress_reason is not null
  order by lower(btrim(r.email)), r.row_number
  on conflict (client_id, email) where lifted_at is null do nothing;
  get diagnostics v_suppressed = row_count;

  perform set_config('nrr.import_counters', 'on', true);
  update public.nrr_contact_imports set
    created_count = created_count + v_created,
    updated_count = updated_count + v_updated,
    existing_skipped_count = existing_skipped_count + (cardinality(v_existing) - v_updated),
    suppressions_added = suppressions_added + v_suppressed
  where id = imp.id;
  perform set_config('nrr.import_counters', 'off', true);

  return jsonb_build_object('created', v_created, 'updated', v_updated,
    'skipped_existing', cardinality(v_existing) - v_updated, 'suppressions_added', v_suppressed);
end;
$$;

revoke all on function public.nrr_list_contacts(uuid, jsonb, text), public.nrr_segment_preview(uuid, jsonb),
  public.nrr_contact_stats(uuid), public.nrr_contact_analysis(uuid), public.nrr_import_contacts_batch(uuid, jsonb)
  from public, anon;
grant execute on function public.nrr_list_contacts(uuid, jsonb, text), public.nrr_segment_preview(uuid, jsonb),
  public.nrr_contact_stats(uuid), public.nrr_contact_analysis(uuid), public.nrr_import_contacts_batch(uuid, jsonb)
  to authenticated;
revoke all on all functions in schema nrr_private from public;
grant execute on function
  nrr_private.current_staff_role(), nrr_private.is_admin(), nrr_private.can_view_client(uuid), nrr_private.can_manage_client(uuid),
  nrr_private.effective_eligibility(public.nrr_eligibility_status, public.nrr_suppression_reason),
  nrr_private.is_marketing_eligible(public.nrr_eligibility_status, public.nrr_suppression_reason, boolean, boolean),
  nrr_private.contact_matches(public.nrr_contacts, public.nrr_suppression_reason, jsonb),
  nrr_private.active_suppression_reason(uuid, text)
to authenticated;

-- -----------------------------------------------------------------------------
-- Privileges (explicit, nrr_ tables only) and Row Level Security
-- -----------------------------------------------------------------------------
revoke all on table public.nrr_contact_imports, public.nrr_contacts, public.nrr_contact_suppressions,
  public.nrr_segments, public.nrr_contact_events from anon, authenticated;
grant select, insert, update on table public.nrr_contact_imports to authenticated;
grant select, insert, update on table public.nrr_contacts to authenticated;
grant select, insert, update on table public.nrr_contact_suppressions to authenticated;
grant select, insert, update on table public.nrr_segments to authenticated;
grant select, insert on table public.nrr_contact_events to authenticated;

alter table public.nrr_contact_imports      enable row level security;
alter table public.nrr_contacts             enable row level security;
alter table public.nrr_contact_suppressions enable row level security;
alter table public.nrr_segments             enable row level security;
alter table public.nrr_contact_events       enable row level security;

do $$
declare t text;
begin
  foreach t in array array['nrr_contact_imports', 'nrr_contacts', 'nrr_contact_suppressions', 'nrr_segments'] loop
    execute format('create policy "nrr staff view permitted client rows" on public.%I for select to authenticated using (nrr_private.can_view_client(client_id))', t);
    execute format('create policy "nrr staff insert for manageable clients" on public.%I for insert to authenticated with check (nrr_private.can_manage_client(client_id))', t);
    execute format('create policy "nrr staff update for manageable clients" on public.%I for update to authenticated using (nrr_private.can_manage_client(client_id)) with check (nrr_private.can_manage_client(client_id))', t);
  end loop;
end;
$$;

create policy "nrr staff view permitted contact history" on public.nrr_contact_events
  for select to authenticated using (nrr_private.can_view_client(client_id));
-- Staff may only add manual history entries; system events come from triggers.
create policy "nrr staff record manual contact history" on public.nrr_contact_events
  for insert to authenticated
  with check (
    nrr_private.can_manage_client(client_id)
    and source = 'manual'
    and event_type in ('marketing_contact_recorded', 'reply_recorded', 'note')
    and actor_id = (select auth.uid())
  );
