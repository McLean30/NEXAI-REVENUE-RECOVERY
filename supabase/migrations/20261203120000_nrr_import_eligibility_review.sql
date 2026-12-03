-- =============================================================================
-- NEXAI REVENUE RECOVERY — Phase 2: intelligent importer + bulk eligibility review
-- =============================================================================
-- STATUS: prepared for review. NOT applied to production.
--
-- SAFETY: additive / widening only. Existing rows are not rewritten:
--   * new nullable or defaulted columns only (adding them fires no triggers);
--   * nrr_contacts.email becomes nullable so phone-only customers can be stored,
--     with a new rule that every contact keeps an email OR a phone number;
--   * existing functions are replaced with supersets of their behaviour;
--   * no data is deleted; existing eligibility, evidence and suppressions are
--     untouched. The 200 existing contacts keep eligibility 'unknown'.
--
-- What this adds:
--   1. Import provenance (source format, sheet, date format, mapping confidence,
--      source row) and an all-or-nothing import: rows are staged, then committed
--      in ONE transaction by nrr_commit_import. A failed or abandoned import
--      writes no contacts; staged rows are deleted when an import finishes.
--   2. Evidence fields for UK PECR / UK GDPR review: subscriber type, lawful
--      basis, evidence date, permission scope, and a new 'corporate_subscriber'
--      permission route.
--   3. Bulk eligibility review: preview + apply functions that evaluate every
--      selected contact with the SAME rules, exclude suppressed / opted-out /
--      ineligible contacts from positive changes, flag contacts whose
--      circumstances don't match the shared evidence, require the owner, check
--      the reviewed count hasn't changed, and record a batch + audit trail.
--
-- ROLLBACK: supabase/rollbacks/20261203120000_nrr_import_eligibility_review.rollback.sql
-- (tested; see docs/phase2-import-and-eligibility.md). Every object added here is
-- named nrr_* and can be dropped; the enum value cannot be removed by
-- PostgreSQL but is harmless if unused. Re-tightening email to NOT NULL is only
-- possible while no phone-only contacts exist.
--
-- APPLYING: the ALTER TYPE ... ADD VALUE below may run inside the same
-- transaction as the rest of the file (PostgreSQL 12+) because the new value is
-- only referenced inside PL/pgSQL bodies, which are not executed here.
-- =============================================================================

alter type public.nrr_permission_basis add value if not exists 'corporate_subscriber';

-- -----------------------------------------------------------------------------
-- 1. Contacts: phone-only customers, evidence fields, provenance
-- -----------------------------------------------------------------------------
alter table public.nrr_contacts alter column email drop not null;
alter table public.nrr_contacts drop constraint nrr_contacts_email_check;
alter table public.nrr_contacts add constraint nrr_contacts_email_check check (
  email is null or (char_length(email) <= 254 and email = lower(btrim(email))
                    and email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'));
alter table public.nrr_contacts add constraint nrr_contacts_email_or_phone check (email is not null or phone is not null);

alter table public.nrr_contacts
  add column subscriber_type      text not null default 'unknown' check (subscriber_type in ('unknown', 'individual', 'corporate')),
  add column lawful_basis         text not null default 'not_recorded' check (lawful_basis in ('not_recorded', 'consent', 'legitimate_interests')),
  add column evidence_date        date,
  add column permission_scope     text check (char_length(permission_scope) <= 500),
  add column eligibility_batch_id uuid,
  add column first_import_row     integer check (first_import_row between 2 and 20001);

-- Phone-only customers can't be duplicated within a client.
create unique index nrr_contacts_phone_only_idx on public.nrr_contacts (client_id, phone) where email is null;
create index nrr_contacts_client_reference_idx on public.nrr_contacts (client_id, customer_reference) where customer_reference is not null;
create index nrr_contacts_client_phone_idx on public.nrr_contacts (client_id, phone) where phone is not null;

-- -----------------------------------------------------------------------------
-- 2. Imports: provenance and staging
-- -----------------------------------------------------------------------------
alter table public.nrr_contact_imports
  add column source_format   text not null default 'csv' check (source_format in ('csv', 'xlsx')),
  add column source_sheet    text check (char_length(source_sheet) <= 100),
  add column date_format     text check (date_format in ('dmy', 'mdy')),
  -- Column name -> {target, confidence}. Never customer values.
  add column mapping_details jsonb not null default '{}' check (jsonb_typeof(mapping_details) = 'object'),
  -- Validated counts from the health report. Never customer values.
  add column health          jsonb not null default '{}' check (jsonb_typeof(health) = 'object'),
  add column skip_suspected_duplicates boolean not null default false;

-- Rows waiting for confirmation. Deleted when the import finishes (any outcome).
create table public.nrr_contact_import_rows (
  import_id   uuid not null,
  client_id   uuid not null,
  row_number  integer not null check (row_number between 2 and 20001),
  data        jsonb not null check (jsonb_typeof(data) = 'object'),
  primary key (import_id, row_number),
  foreign key (import_id, client_id) references public.nrr_contact_imports (id, client_id) on delete cascade
);
create index nrr_contact_import_rows_client_idx on public.nrr_contact_import_rows (client_id);

-- -----------------------------------------------------------------------------
-- 3. Bulk eligibility review batches (insert-only, via the apply function)
-- -----------------------------------------------------------------------------
create table public.nrr_eligibility_batches (
  id                  uuid primary key default gen_random_uuid(),
  client_id           uuid not null references public.nrr_clients (id) on delete restrict,
  action              text not null check (action in ('record_evidence', 'verify_eligible', 'mark_pending_review', 'mark_ineligible', 'suppress')),
  route               text check (route in ('consent', 'soft_opt_in', 'corporate_subscriber')),
  subscriber_type     text check (subscriber_type in ('unknown', 'individual', 'corporate')),
  lawful_basis        text check (lawful_basis in ('not_recorded', 'consent', 'legitimate_interests')),
  evidence_source     text check (char_length(evidence_source) <= 300),
  evidence_reference  text check (char_length(evidence_reference) <= 300),
  evidence_date       date,
  permission_scope    text check (char_length(permission_scope) <= 500),
  notes               text check (char_length(notes) <= 2000),
  limitations         text check (char_length(limitations) <= 2000),
  suppression_reason  public.nrr_suppression_reason,
  confirmations       jsonb not null default '{}' check (jsonb_typeof(confirmations) = 'object'),
  -- How contacts were chosen (mode, filters, counts). Never customer values.
  selection           jsonb not null default '{}' check (jsonb_typeof(selection) = 'object'),
  selected_count      integer not null check (selected_count >= 0),
  applied_count       integer not null check (applied_count >= 0),
  unchanged_count     integer not null default 0,
  excluded            jsonb not null default '{}' check (jsonb_typeof(excluded) = 'object'),
  created_by          uuid,
  actor_name          text,
  created_at          timestamptz not null default now(),
  unique (id, client_id)
);
create index nrr_eligibility_batches_client_idx on public.nrr_eligibility_batches (client_id, created_at desc);

alter table public.nrr_contacts add constraint nrr_contacts_eligibility_batch_fk
  foreign key (eligibility_batch_id, client_id) references public.nrr_eligibility_batches (id, client_id) on delete restrict;

create function nrr_private.guard_eligibility_batch() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if current_setting('nrr.eligibility_batch_insert', true) is distinct from 'on' then
    raise exception 'Eligibility batches are recorded only by the bulk review function' using errcode = '42501';
  end if;
  new.created_by := auth.uid();
  new.actor_name := nrr_private.actor_name();
  new.created_at := now();
  return new;
end;
$$;
create trigger nrr_eligibility_batches_guard before insert on public.nrr_eligibility_batches
  for each row execute function nrr_private.guard_eligibility_batch();

create function nrr_private.eligibility_batch_history() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform nrr_private.audit(new.client_id, 'eligibility_batch', new.id::text, 'eligibility_batch_applied',
    format('Bulk eligibility review: %s applied to %s contacts (%s selected, %s unchanged, %s left for individual review).',
      replace(new.action, '_', ' '), new.applied_count, new.selected_count, new.unchanged_count,
      new.selected_count - new.applied_count - new.unchanged_count),
    jsonb_build_object('action', new.action, 'route', new.route, 'applied', new.applied_count, 'selected', new.selected_count,
      'excluded', new.excluded));
  return null;
end;
$$;
create trigger nrr_eligibility_batches_history after insert on public.nrr_eligibility_batches
  for each row execute function nrr_private.eligibility_batch_history();

-- -----------------------------------------------------------------------------
-- 4. Audit + history vocabularies
-- -----------------------------------------------------------------------------
alter table public.nrr_audit_events drop constraint nrr_audit_events_entity_check;
alter table public.nrr_audit_events add constraint nrr_audit_events_entity_check
  check (entity in ('client', 'client_access', 'staff', 'contact_import', 'segment', 'suppression', 'contact',
                    'campaign_analysis', 'campaign', 'reply', 'revenue_entry',
                    'push_subscription', 'notification_preferences', 'eligibility_batch'));

drop policy "nrr audit readable by admins or permitted client staff" on public.nrr_audit_events;
create policy "nrr audit readable by admins or permitted client staff" on public.nrr_audit_events
  for select to authenticated
  using (
    nrr_private.is_admin()
    or (entity in ('client', 'contact_import', 'segment', 'suppression', 'contact', 'campaign_analysis', 'campaign', 'reply',
                   'revenue_entry', 'eligibility_batch')
        and client_id is not null and nrr_private.can_view_client(client_id))
  );

alter table public.nrr_contact_events drop constraint nrr_contact_events_source_check;
alter table public.nrr_contact_events add constraint nrr_contact_events_source_check
  check (source in ('system', 'import', 'manual', 'batch'));

-- -----------------------------------------------------------------------------
-- 5. Contact triggers (replaced with supersets of the 2B behaviour)
-- -----------------------------------------------------------------------------
create or replace function nrr_private.guard_contact() returns trigger
language plpgsql set search_path = '' as $$
declare
  evidence_changed boolean;
  v_batch text := nullif(current_setting('nrr.eligibility_batch', true), '');
begin
  if tg_op = 'INSERT' then
    if exists (select 1 from public.nrr_clients c where c.id = new.client_id and c.status = 'archived') then
      raise exception 'Cannot add contacts to an archived client' using errcode = 'P0001';
    end if;
    new.created_by := coalesce(auth.uid(), new.created_by);
    new.created_at := now();
    new.provider_policy_verified_at := null;
    new.provider_policy_verified_by := null;
    new.eligibility_batch_id := null;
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

  -- UPDATE: identity of the record is fixed. An email can be added once to a
  -- phone-only contact, but never changed after that.
  if new.client_id <> old.client_id then
    raise exception 'A contact cannot be moved to another client' using errcode = 'P0001';
  end if;
  if old.email is not null and new.email is distinct from old.email then
    raise exception 'A contact''s email cannot be changed; add a new contact instead' using errcode = 'P0001';
  end if;
  new.id := old.id;
  new.created_by := old.created_by;
  new.created_at := old.created_at;
  new.first_import_id := old.first_import_id;
  new.first_import_row := old.first_import_row;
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
    or new.marketing_preference is distinct from old.marketing_preference
    or new.subscriber_type is distinct from old.subscriber_type
    or new.lawful_basis is distinct from old.lawful_basis
    or new.evidence_date is distinct from old.evidence_date
    or new.permission_scope is distinct from old.permission_scope;

  if coalesce(new.opt_out_exercised, false) and new.eligibility_status <> 'ineligible' then
    new.eligibility_status := 'ineligible';
  end if;

  if evidence_changed then
    -- A batch link is only kept when the change is made by the bulk review
    -- function for that same batch; individual edits clear it.
    if v_batch is null or new.eligibility_batch_id is null or new.eligibility_batch_id::text <> v_batch then
      new.eligibility_batch_id := null;
    end if;
    if new.eligibility_status = 'verified_eligible' then
      if auth.uid() is not null and not nrr_private.is_admin() then
        raise exception 'Only an owner or admin can verify marketing eligibility' using errcode = '42501';
      end if;
      if new.email is null then
        raise exception 'A contact without an email address cannot be verified for email marketing' using errcode = 'P0001';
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
      elsif new.permission_basis::text = 'corporate_subscriber' then
        if new.subscriber_type <> 'corporate' then
          raise exception 'Corporate-subscriber verification needs the contact classified as a corporate subscriber (not a sole trader or partnership)' using errcode = 'P0001';
        end if;
        if new.lawful_basis = 'not_recorded' then
          raise exception 'Corporate-subscriber verification needs the UK GDPR lawful basis recorded' using errcode = 'P0001';
        end if;
        if new.consent_source is null and new.evidence_reference is null then
          raise exception 'Corporate-subscriber verification needs a source or evidence reference' using errcode = 'P0001';
        end if;
      else
        raise exception 'Record a permission basis before verifying eligibility' using errcode = 'P0001';
      end if;
    end if;
    new.eligibility_reviewed_by := auth.uid();
    new.eligibility_reviewed_at := now();
  else
    new.eligibility_batch_id := old.eligibility_batch_id;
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

create or replace function nrr_private.contact_history() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  changed text[];
  col text;
  labels constant jsonb := '{"unknown":"Unknown","pending_review":"Pending review","consent_recorded":"Consent evidence recorded","soft_opt_in_recorded":"Soft opt-in evidence recorded","verified_eligible":"Verified eligible","ineligible":"Ineligible"}';
  v_source text;
  v_evidence_changed boolean;
  jn jsonb;
  jo jsonb;
begin
  if tg_op = 'INSERT' then
    perform nrr_private.log_contact_event(new.client_id, new.id,
      case when new.first_import_id is not null then 'imported' else 'created' end,
      case when new.first_import_id is not null and new.first_import_row is not null
             then format('Added by import (row %s of the file).', new.first_import_row)
           when new.first_import_id is not null then 'Added by import.'
           else 'Contact added manually.' end,
      jsonb_build_object('import_id', new.first_import_id, 'row', new.first_import_row),
      case when new.first_import_id is not null then 'import' else 'manual' end);
    return null;
  end if;

  v_source := case when new.eligibility_batch_id is not null and new.eligibility_batch_id is distinct from old.eligibility_batch_id
                   then 'batch' else 'manual' end;
  v_evidence_changed :=
    new.eligibility_status is distinct from old.eligibility_status
    or new.permission_basis is distinct from old.permission_basis
    or new.consent_date is distinct from old.consent_date
    or new.consent_source is distinct from old.consent_source
    or new.evidence_reference is distinct from old.evidence_reference
    or new.subscriber_type is distinct from old.subscriber_type
    or new.lawful_basis is distinct from old.lawful_basis
    or new.evidence_date is distinct from old.evidence_date
    or new.permission_scope is distinct from old.permission_scope;

  -- Eligibility history keeps the previous AND new evidence, so earlier reviews stay visible.
  if v_evidence_changed then
    perform nrr_private.log_contact_event(new.client_id, new.id, 'eligibility_changed',
      case when new.eligibility_status is distinct from old.eligibility_status
           then format('Eligibility changed from %s to %s%s.', labels ->> old.eligibility_status::text, labels ->> new.eligibility_status::text,
                       case when v_source = 'batch' then ' (bulk review)' else '' end)
           else format('Eligibility evidence updated%s.', case when v_source = 'batch' then ' (bulk review)' else '' end) end,
      jsonb_build_object(
        'from', old.eligibility_status, 'to', new.eligibility_status, 'basis', new.permission_basis,
        'batch_id', case when v_source = 'batch' then new.eligibility_batch_id end,
        'mode', case when v_source = 'batch' then 'batch' else 'individual' end,
        'evidence', jsonb_build_object('basis', new.permission_basis, 'lawful_basis', new.lawful_basis, 'subscriber_type', new.subscriber_type,
                                       'source', new.consent_source, 'reference', new.evidence_reference, 'consent_date', new.consent_date,
                                       'evidence_date', new.evidence_date, 'scope', new.permission_scope, 'notes', new.eligibility_notes),
        'previous', jsonb_build_object('basis', old.permission_basis, 'lawful_basis', old.lawful_basis, 'subscriber_type', old.subscriber_type,
                                       'source', old.consent_source, 'reference', old.evidence_reference, 'consent_date', old.consent_date,
                                       'evidence_date', old.evidence_date, 'scope', old.permission_scope)),
      v_source);
  end if;
  if new.followups_stopped and not old.followups_stopped then
    perform nrr_private.log_contact_event(new.client_id, new.id, 'followups_stopped', 'Follow-ups stopped.', '{}', 'manual');
  elsif old.followups_stopped and not new.followups_stopped then
    perform nrr_private.log_contact_event(new.client_id, new.id, 'followups_resumed', 'Follow-up stop removed.', '{}', 'manual');
  end if;

  -- Field names only (no values) for other edits.
  jn := to_jsonb(new);
  jo := to_jsonb(old);
  for col in select key from jsonb_each(jn) loop
    if col not in ('updated_at', 'eligibility_status', 'eligibility_reviewed_by', 'eligibility_reviewed_at', 'followups_stopped',
                   'followups_stopped_at', 'last_import_id', 'eligibility_batch_id', 'permission_basis', 'consent_date',
                   'consent_source', 'evidence_reference', 'subscriber_type', 'lawful_basis', 'evidence_date', 'permission_scope')
       and (jn -> col) is distinct from (jo -> col) then
      changed := array_append(changed, col);
    end if;
  end loop;
  if changed is not null then
    perform nrr_private.log_contact_event(new.client_id, new.id, 'updated',
      format('Updated: %s.', replace(array_to_string(changed, ', '), '_', ' ')),
      jsonb_build_object('fields', to_jsonb(changed)),
      case when new.last_import_id is distinct from old.last_import_id then 'import' when v_source = 'batch' then 'batch' else 'manual' end);
  end if;
  return null;
end;
$$;

-- -----------------------------------------------------------------------------
-- 6. Import triggers (provenance frozen; staging cleared on finish)
-- -----------------------------------------------------------------------------
create or replace function nrr_private.guard_import() returns trigger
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
  new.source_format := old.source_format; new.source_sheet := old.source_sheet; new.date_format := old.date_format;
  new.mapping_details := old.mapping_details; new.column_mapping := old.column_mapping;
  -- Result counters are maintained only by the import functions.
  if current_setting('nrr.import_counters', true) is distinct from 'on' then
    new.created_count := old.created_count; new.updated_count := old.updated_count;
    new.existing_skipped_count := old.existing_skipped_count; new.suppressions_added := old.suppressions_added;
    -- Completing an import is done only by nrr_commit_import (or the legacy batch path).
    if new.status = 'completed' and exists (select 1 from public.nrr_contact_import_rows r where r.import_id = old.id) then
      raise exception 'Staged rows must be committed with nrr_commit_import' using errcode = 'P0001';
    end if;
  end if;
  if new.status <> 'in_progress' then
    new.completed_at := now();
  end if;
  return new;
end;
$$;

create or replace function nrr_private.import_history() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    perform nrr_private.audit(new.client_id, 'contact_import', new.id::text, 'import_started',
      format('%s import started (%s rows).', upper(new.source_format), new.total_rows),
      jsonb_build_object('total_rows', new.total_rows, 'format', new.source_format));
  elsif new.status <> old.status then
    -- Whatever the outcome, staged customer rows are removed.
    delete from public.nrr_contact_import_rows r where r.import_id = new.id;
    perform nrr_private.audit(new.client_id, 'contact_import', new.id::text, 'import_' || new.status::text,
      format('%s import %s: %s created, %s updated, %s skipped, %s suppressions.', upper(new.source_format), replace(new.status::text, '_', ' '),
        new.created_count, new.updated_count, new.existing_skipped_count, new.suppressions_added),
      jsonb_build_object('created', new.created_count, 'updated', new.updated_count, 'skipped', new.existing_skipped_count,
        'suppressions', new.suppressions_added, 'rejected', new.rejected_rows));
  end if;
  return null;
end;
$$;

-- -----------------------------------------------------------------------------
-- 7. Import functions (SECURITY INVOKER: RLS applies to the caller)
-- -----------------------------------------------------------------------------

/** Existing contacts / suppressions for the supplied emails, phones and references (one client). */
create function public.nrr_match_contacts_extended(p_client_id uuid, p_emails text[], p_phones text[], p_refs text[])
returns table (kind text, value text, contact_exists boolean, suppression_reason public.nrr_suppression_reason)
language sql stable security invoker set search_path = '' as $$
  select 'email', m.email, m.contact_exists, m.suppression_reason
  from public.nrr_match_contacts(p_client_id, p_emails) m
  union all
  select 'phone', p, true, null::public.nrr_suppression_reason
  from (select distinct btrim(x) p from unnest(p_phones[1:10000]) x where x is not null and btrim(x) <> '') i
  where exists (select 1 from public.nrr_contacts c where c.client_id = p_client_id and c.phone = i.p)
  union all
  select 'reference', r, true, null::public.nrr_suppression_reason
  from (select distinct btrim(x) r from unnest(p_refs[1:10000]) x where x is not null and btrim(x) <> '') i
  where exists (select 1 from public.nrr_contacts c where c.client_id = p_client_id and c.customer_reference = i.r);
$$;

/** Stage up to 500 validated rows for an in-progress import. Nothing is written to contacts. */
create function public.nrr_stage_import_rows(p_import_id uuid, p_rows jsonb)
returns integer language plpgsql volatile security invoker set search_path = '' as $$
declare
  imp record;
  v_total int;
begin
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 or jsonb_array_length(p_rows) > 500 then
    raise exception 'A batch must be an array of 1 to 500 rows' using errcode = '22023';
  end if;
  select i.id, i.client_id, i.status into imp from public.nrr_contact_imports i where i.id = p_import_id;
  if imp.id is null then raise exception 'Import not found' using errcode = 'P0002'; end if;
  if imp.status <> 'in_progress' then raise exception 'This import is already finished' using errcode = 'P0001'; end if;
  if not nrr_private.can_manage_client(imp.client_id) then
    raise exception 'Not permitted to import for this client' using errcode = '42501';
  end if;
  insert into public.nrr_contact_import_rows (import_id, client_id, row_number, data)
  select imp.id, imp.client_id, (r ->> 'row_number')::int, r from jsonb_array_elements(p_rows) r
  on conflict (import_id, row_number) do update set data = excluded.data;
  select count(*) into v_total from public.nrr_contact_import_rows where import_id = imp.id;
  if v_total > 10000 then raise exception 'Too many rows for one import' using errcode = '22023'; end if;
  return v_total;
end;
$$;

/** Staged rows of one import, normalised, with any matching existing contact of the same client. */
create function nrr_private.staged_import_rows(p_import_id uuid, p_client_id uuid)
returns table (
  row_number int, email text, first_name text, last_name text, customer_reference text, phone text, previous_service text,
  previous_category text, customer_type text, last_purchase_date date, notes text, additional_fields jsonb,
  eligibility_status text, permission_basis text, consent_date date, consent_source text, evidence_reference text,
  marketing_preference text, opt_out_exercised boolean, last_marketing_contact_at date, last_campaign_reference text,
  suppress_reason text, existing_id uuid)
language sql stable security invoker set search_path = '' as $$
  with r as (
    select x.row_number, nullif(lower(btrim(x.email)), '') email, x.first_name, x.last_name, x.customer_reference,
           nullif(btrim(x.phone), '') phone, x.previous_service, x.previous_category, x.customer_type, x.last_purchase_date, x.notes,
           x.additional_fields, x.eligibility_status, x.permission_basis, x.consent_date, x.consent_source, x.evidence_reference,
           x.marketing_preference, x.opt_out_exercised, x.last_marketing_contact_at, x.last_campaign_reference, x.suppress_reason
    from public.nrr_contact_import_rows s,
         jsonb_to_record(s.data) as x(
           row_number int, email text, first_name text, last_name text, customer_reference text, phone text, previous_service text,
           previous_category text, customer_type text, last_purchase_date date, notes text, additional_fields jsonb,
           eligibility_status text, permission_basis text, consent_date date, consent_source text, evidence_reference text,
           marketing_preference text, opt_out_exercised boolean, last_marketing_contact_at date, last_campaign_reference text,
           suppress_reason text)
    where s.import_id = p_import_id and s.client_id = p_client_id
  )
  select r.*,
    case when r.email is not null then
      (select c.id from public.nrr_contacts c where c.client_id = p_client_id and c.email = r.email)
    else
      (select c.id from public.nrr_contacts c
       where c.client_id = p_client_id
         and ((r.phone is not null and c.phone = r.phone) or (r.customer_reference is not null and c.customer_reference = r.customer_reference))
       order by c.created_at, c.id limit 1)
    end
  from r;
$$;

/**
 * Commit every staged row of an import in ONE transaction. If anything fails,
 * nothing is written. Never overwrites existing values, never changes the
 * eligibility of existing contacts, never lifts a suppression.
 * Existing contacts are matched by email; rows without an email are matched
 * by phone number or customer reference.
 */
create function public.nrr_commit_import(p_import_id uuid, p_expected_rows integer)
returns jsonb language plpgsql volatile security invoker set search_path = '' as $$
declare
  imp record;
  v_staged int;
  v_created int := 0; v_updated int := 0; v_existing int := 0; v_suppressed int := 0;
begin
  select i.id, i.client_id, i.status, i.existing_strategy into imp
  from public.nrr_contact_imports i where i.id = p_import_id for update;
  if imp.id is null then raise exception 'Import not found' using errcode = 'P0002'; end if;
  if imp.status <> 'in_progress' then raise exception 'This import is already finished' using errcode = 'P0001'; end if;
  if not nrr_private.can_manage_client(imp.client_id) then
    raise exception 'Not permitted to import for this client' using errcode = '42501';
  end if;
  select count(*) into v_staged from public.nrr_contact_import_rows where import_id = imp.id;
  if v_staged <> p_expected_rows or v_staged = 0 then
    raise exception 'Only % of % rows reached the server. Nothing was imported; please try again.', v_staged, p_expected_rows using errcode = 'P0001';
  end if;

  select count(distinct t.existing_id) into v_existing
  from nrr_private.staged_import_rows(imp.id, imp.client_id) t where t.existing_id is not null;

  if imp.existing_strategy = 'fill_blanks' and v_existing > 0 then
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
    from (select distinct on (t.existing_id) t.* from nrr_private.staged_import_rows(imp.id, imp.client_id) t
          where t.existing_id is not null order by t.existing_id, t.row_number) r
    where c.id = r.existing_id and c.client_id = imp.client_id
      and (  (c.first_name is null and r.first_name is not null) or (c.last_name is null and r.last_name is not null)
          or (c.customer_reference is null and r.customer_reference is not null) or (c.phone is null and r.phone is not null)
          or (c.previous_service is null and r.previous_service is not null) or (c.previous_category is null and r.previous_category is not null)
          or (c.customer_type is null and r.customer_type is not null) or (c.last_purchase_date is null and r.last_purchase_date is not null));
    get diagnostics v_updated = row_count;
  end if;

  insert into public.nrr_contacts (
    client_id, email, first_name, last_name, customer_reference, phone, previous_service, previous_category, customer_type,
    last_purchase_date, notes, additional_fields, eligibility_status, permission_basis, consent_date, consent_source,
    evidence_reference, marketing_preference, opt_out_exercised, last_marketing_contact_at, last_campaign_reference,
    first_import_id, last_import_id, first_import_row)
  select distinct on (coalesce(t.email, 'phone:' || t.phone))
    imp.client_id, t.email, t.first_name, t.last_name, t.customer_reference, t.phone, t.previous_service, t.previous_category,
    t.customer_type, t.last_purchase_date, t.notes, coalesce(t.additional_fields, '{}'),
    case when t.eligibility_status in ('unknown', 'pending_review', 'consent_recorded', 'soft_opt_in_recorded', 'ineligible')
         then t.eligibility_status::public.nrr_eligibility_status else 'unknown' end,
    case when t.permission_basis in ('not_recorded', 'consent', 'soft_opt_in') then t.permission_basis::public.nrr_permission_basis
         else 'not_recorded' end,
    t.consent_date, t.consent_source, t.evidence_reference, t.marketing_preference, t.opt_out_exercised,
    t.last_marketing_contact_at, t.last_campaign_reference, imp.id, imp.id, t.row_number
  from nrr_private.staged_import_rows(imp.id, imp.client_id) t
  where t.existing_id is null and (t.email is not null or t.phone is not null)
  order by coalesce(t.email, 'phone:' || t.phone), t.row_number;
  get diagnostics v_created = row_count;

  -- Opt-outs in the file become suppressions. Existing suppressions are never removed.
  insert into public.nrr_contact_suppressions (client_id, email, reason, source, import_id, notes)
  select distinct on (t.email) imp.client_id, t.email, t.suppress_reason::public.nrr_suppression_reason,
         'import', imp.id, 'Opt-out recorded in the imported file.'
  from nrr_private.staged_import_rows(imp.id, imp.client_id) t
  where t.suppress_reason in ('unsubscribed', 'marketing_objection') and t.email is not null
  order by t.email, t.row_number
  on conflict (client_id, email) where lifted_at is null do nothing;
  get diagnostics v_suppressed = row_count;

  perform set_config('nrr.import_counters', 'on', true);
  update public.nrr_contact_imports set
    created_count = v_created,
    updated_count = v_updated,
    existing_skipped_count = v_existing - v_updated,
    suppressions_added = v_suppressed,
    status = 'completed'
  where id = imp.id;
  perform set_config('nrr.import_counters', 'off', true);

  return jsonb_build_object('created', v_created, 'updated', v_updated, 'skipped_existing', v_existing - v_updated,
    'suppressions_added', v_suppressed);
end;
$$;

-- -----------------------------------------------------------------------------
-- 8. Bulk eligibility review
-- -----------------------------------------------------------------------------

/** Personal webmail domains: a corporate-subscriber claim for these needs individual review. */
create function nrr_private.is_personal_email_domain(p_email text)
returns boolean language sql immutable set search_path = '' as $$
  select split_part(coalesce(p_email, ''), '@', 2) = any (array[
    'gmail.com', 'googlemail.com', 'hotmail.com', 'hotmail.co.uk', 'outlook.com', 'outlook.co.uk', 'live.com', 'live.co.uk',
    'msn.com', 'yahoo.com', 'yahoo.co.uk', 'ymail.com', 'icloud.com', 'me.com', 'mac.com', 'aol.com', 'aol.co.uk',
    'btinternet.com', 'btopenworld.com', 'sky.com', 'virginmedia.com', 'blueyonder.co.uk', 'ntlworld.com', 'talktalk.net',
    'tiscali.co.uk', 'protonmail.com', 'proton.me', 'gmx.com', 'gmx.co.uk', 'mail.com', 'zoho.com', 'fastmail.com']);
$$;

/**
 * How one contact is treated by a proposed bulk change. Returns one code:
 *   apply                         - will change
 *   unchanged                     - already in that state
 *   excluded_*                    - never changed by this kind of bulk action
 *   flag_*                        - circumstances don't match the shared evidence; left for individual review
 * Suppression and opt-outs always win over any positive change.
 */
create function nrr_private.batch_outcome(c public.nrr_contacts, p_supp public.nrr_suppression_reason, p_change jsonb)
returns text language plpgsql stable set search_path = '' as $$
declare
  v_action text := p_change ->> 'action';
  v_route text := p_change ->> 'route';
  v_target text;
begin
  if v_action in ('record_evidence', 'verify_eligible') then
    if p_supp is not null then return 'excluded_suppressed'; end if;
    if coalesce(c.opt_out_exercised, false) then return 'excluded_opted_out'; end if;
    if c.eligibility_status = 'ineligible' then return 'excluded_ineligible'; end if;
    if c.email is null then return 'excluded_no_email'; end if;
    if v_action = 'record_evidence' and c.eligibility_status = 'verified_eligible' then return 'excluded_already_verified'; end if;
    if v_route = 'corporate_subscriber' and c.subscriber_type = 'individual' then return 'excluded_individual_subscriber'; end if;
    v_target := case
      when v_action = 'verify_eligible' then 'verified_eligible'
      when v_route = 'consent' then 'consent_recorded'
      when v_route = 'soft_opt_in' then 'soft_opt_in_recorded'
      else 'pending_review' end;
    if c.eligibility_status::text = v_target and c.permission_basis::text = v_route then return 'unchanged'; end if;
    if v_route = 'soft_opt_in' and c.last_purchase_date is null and nullif(btrim(c.previous_service), '') is null
       and nullif(btrim(c.previous_category), '') is null then
      return 'flag_no_purchase_history';
    end if;
    if v_route = 'corporate_subscriber' and nrr_private.is_personal_email_domain(c.email) then return 'flag_personal_email_domain'; end if;
    if v_route = 'consent' and v_action = 'verify_eligible' and c.consent_date is null then return 'flag_no_consent_date'; end if;
    if v_route <> 'consent' and c.permission_basis = 'consent' and c.eligibility_status = 'consent_recorded' then
      return 'flag_different_route_recorded';
    end if;
    return 'apply';
  elsif v_action = 'mark_pending_review' then
    if coalesce(c.opt_out_exercised, false) or c.eligibility_status = 'ineligible' then return 'excluded_ineligible'; end if;
    if c.eligibility_status = 'pending_review' then return 'unchanged'; end if;
    return 'apply';
  elsif v_action = 'mark_ineligible' then
    if c.eligibility_status = 'ineligible' then return 'unchanged'; end if;
    return 'apply';
  elsif v_action = 'suppress' then
    if c.email is null then return 'excluded_no_email'; end if;
    if p_supp is not null then return 'unchanged'; end if;
    return 'apply';
  end if;
  raise exception 'Unknown bulk action' using errcode = '22023';
end;
$$;

/**
 * Filter-mode test for the selection (filters + search). Explicit ids and
 * exclusions are applied as set joins in nrr_private.selected_contacts, which
 * keeps 5,000-contact selections fast.
 */
create function nrr_private.in_selection(c public.nrr_contacts, p_supp public.nrr_suppression_reason, p_sel jsonb)
returns boolean language plpgsql stable set search_path = '' as $$
declare
  v_search text := btrim(coalesce(p_sel ->> 'search', ''));
begin
  if p_sel ->> 'mode' = 'ids' then
    return true;
  elsif p_sel ->> 'mode' = 'filter' then
    if not nrr_private.contact_matches(c, p_supp, coalesce(p_sel -> 'filters', '{}')) then return false; end if;
    return v_search = '' or c.email ilike '%' || v_search || '%'
        or concat_ws(' ', c.first_name, c.last_name) ilike '%' || v_search || '%'
        or c.customer_reference ilike '%' || v_search || '%';
  end if;
  raise exception 'Unknown selection mode' using errcode = '22023';
end;
$$;

/** The selected contacts of one client, each with its outcome for the proposed change. */
create function nrr_private.selected_contacts(p_client_id uuid, p_sel jsonb, p_change jsonb)
returns table (id uuid, first_name text, last_name text, email text, phone text, outcome text)
language sql stable security invoker set search_path = '' as $$
  with ids as (
    select distinct x::uuid id from jsonb_array_elements_text(case when p_sel ->> 'mode' = 'ids' then p_sel -> 'ids' else '[]' end) x
  ), excl as (
    select distinct x::uuid id
    from jsonb_array_elements_text(case when jsonb_typeof(p_sel -> 'exclude_ids') = 'array' then p_sel -> 'exclude_ids' else '[]' end) x
  )
  select c.id, c.first_name, c.last_name, c.email, c.phone, nrr_private.batch_outcome(c, s.reason, p_change)
  from public.nrr_contacts c
  left join public.nrr_contact_suppressions s on s.client_id = c.client_id and s.email = c.email and s.lifted_at is null
  where c.client_id = p_client_id
    and (p_sel ->> 'mode' <> 'ids' or c.id in (select ids.id from ids))
    and c.id not in (select excl.id from excl)
    and nrr_private.in_selection(c, s.reason, p_sel);
$$;

create function nrr_private.check_batch_selection(p_sel jsonb) returns void
language plpgsql immutable set search_path = '' as $$
begin
  if jsonb_typeof(p_sel) <> 'object' or coalesce(p_sel ->> 'mode', '') not in ('ids', 'filter') then
    raise exception 'Invalid selection' using errcode = '22023';
  end if;
  if p_sel ->> 'mode' = 'ids' and (jsonb_typeof(p_sel -> 'ids') <> 'array' or jsonb_array_length(p_sel -> 'ids') = 0
                                   or jsonb_array_length(p_sel -> 'ids') > 5000) then
    raise exception 'Select between 1 and 5,000 contacts' using errcode = '22023';
  end if;
  if jsonb_typeof(p_sel -> 'exclude_ids') = 'array' and jsonb_array_length(p_sel -> 'exclude_ids') > 5000 then
    raise exception 'Too many exclusions' using errcode = '22023';
  end if;
end;
$$;

/** Read-only preview: exact counts per outcome, plus the flagged/excluded contacts (first 200). */
create function public.nrr_preview_eligibility_batch(p_client_id uuid, p_selection jsonb, p_change jsonb)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  v jsonb;
begin
  perform nrr_private.check_batch_selection(p_selection);
  with o as (select * from nrr_private.selected_contacts(p_client_id, p_selection, p_change))
  select jsonb_build_object(
    'selected', (select count(*) from o),
    'apply', (select count(*) from o where outcome = 'apply'),
    'unchanged', (select count(*) from o where outcome = 'unchanged'),
    'by_outcome', (select coalesce(jsonb_object_agg(outcome, n), '{}') from (select outcome, count(*) n from o group by outcome) t),
    'not_applied', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', nullif(concat_ws(' ', first_name, last_name), ''),
                                                                 'email', email, 'phone', phone, 'outcome', outcome) order by outcome, email), '[]')
                    from (select * from o where outcome not in ('apply', 'unchanged') order by outcome, email limit 200) t)
  ) into v;
  return v;
end;
$$;

/**
 * Apply a reviewed bulk change atomically. Owner/admin only. Re-evaluates every
 * contact with the same rules as the preview; if the number that would change
 * differs from what the owner confirmed, nothing is changed.
 */
create function public.nrr_apply_eligibility_batch(p_client_id uuid, p_selection jsonb, p_change jsonb, p_expected_count integer)
returns jsonb language plpgsql volatile security invoker set search_path = '' as $$
declare
  v_action text := p_change ->> 'action';
  v_route text := nullif(p_change ->> 'route', '');
  v_source text := nullif(btrim(coalesce(p_change ->> 'evidence_source', '')), '');
  v_ref text := nullif(btrim(coalesce(p_change ->> 'evidence_reference', '')), '');
  v_notes text := nullif(btrim(coalesce(p_change ->> 'notes', '')), '');
  v_scope text := nullif(btrim(coalesce(p_change ->> 'permission_scope', '')), '');
  v_limits text := nullif(btrim(coalesce(p_change ->> 'limitations', '')), '');
  v_lawful text := coalesce(nullif(p_change ->> 'lawful_basis', ''), 'not_recorded');
  v_subscriber text := coalesce(nullif(p_change ->> 'subscriber_type', ''), 'unknown');
  v_evidence_date date := nullif(p_change ->> 'evidence_date', '')::date;
  v_supp_reason text := nullif(p_change ->> 'suppression_reason', '');
  v_conf jsonb := coalesce(p_change -> 'confirmations', '{}');
  v_ids uuid[];
  v_selected int;
  v_unchanged int;
  v_excluded jsonb;
  v_batch uuid := gen_random_uuid();
  v_applied int;
  v_target public.nrr_eligibility_status;
  k text;
begin
  perform nrr_private.check_batch_selection(p_selection);
  if not nrr_private.is_admin() then
    raise exception 'Only the owner can apply bulk eligibility changes' using errcode = '42501';
  end if;
  if not nrr_private.can_manage_client(p_client_id) then
    raise exception 'Not permitted for this client' using errcode = '42501';
  end if;
  if v_action not in ('record_evidence', 'verify_eligible', 'mark_pending_review', 'mark_ineligible', 'suppress') then
    raise exception 'Unknown bulk action' using errcode = '22023';
  end if;
  if v_lawful not in ('not_recorded', 'consent', 'legitimate_interests') or v_subscriber not in ('unknown', 'individual', 'corporate') then
    raise exception 'Invalid evidence details' using errcode = '22023';
  end if;
  if v_evidence_date is not null and v_evidence_date > current_date then
    raise exception 'The evidence date cannot be in the future' using errcode = 'P0001';
  end if;
  if coalesce(p_change ->> 'confirmed_by_owner', '') <> 'true' or v_conf ->> 'reviewed_evidence' <> 'true' then
    raise exception 'Confirm that you have reviewed the evidence for these contacts' using errcode = 'P0001';
  end if;

  -- Evidence requirements per route (positive changes only).
  if v_action in ('record_evidence', 'verify_eligible') then
    if v_route is null or v_route not in ('consent', 'soft_opt_in', 'corporate_subscriber') then
      raise exception 'Choose the eligibility route' using errcode = 'P0001';
    end if;
    if v_source is null and v_ref is null then
      raise exception 'Record where the evidence is held (a source or reference)' using errcode = 'P0001';
    end if;
    if v_route = 'soft_opt_in' then
      foreach k in array array['details_from_sale', 'opt_out_offered', 'similar_products', 'no_opt_outs'] loop
        if v_conf ->> k <> 'true' or v_conf ->> k is null then
          raise exception 'Soft opt-in needs every condition confirmed' using errcode = 'P0001';
        end if;
      end loop;
    elsif v_route = 'corporate_subscriber' then
      if v_subscriber <> 'corporate' or v_lawful = 'not_recorded' then
        raise exception 'Corporate-subscriber evidence needs the subscriber type and UK GDPR lawful basis' using errcode = 'P0001';
      end if;
      foreach k in array array['not_sole_traders', 'opt_out_in_every_message'] loop
        if v_conf ->> k is null or v_conf ->> k <> 'true' then
          raise exception 'Corporate-subscriber evidence needs every condition confirmed' using errcode = 'P0001';
        end if;
      end loop;
      if v_lawful = 'legitimate_interests' and (v_conf ->> 'lia_completed') is distinct from 'true' then
        raise exception 'Confirm a legitimate interests assessment has been completed' using errcode = 'P0001';
      end if;
    elsif v_route = 'consent' then
      if (v_conf ->> 'consent_records_checked') is distinct from 'true' then
        raise exception 'Confirm the consent records have been checked' using errcode = 'P0001';
      end if;
    end if;
  elsif v_action in ('mark_ineligible', 'suppress') then
    if v_notes is null or char_length(v_notes) < 10 then
      raise exception 'Explain the reason in at least 10 characters' using errcode = 'P0001';
    end if;
    if v_action = 'suppress' and (v_supp_reason is null or v_supp_reason not in
        ('unsubscribed', 'marketing_objection', 'hard_bounce', 'spam_complaint', 'manual', 'unclear_permission', 'other')) then
      raise exception 'Choose a suppression reason' using errcode = 'P0001';
    end if;
  end if;

  -- Evaluate every selected contact once, with the same rules as the preview.
  with o as (select x.id, x.outcome from nrr_private.selected_contacts(p_client_id, p_selection, p_change) x)
  select coalesce(array_agg(id) filter (where outcome = 'apply'), '{}'), count(*), count(*) filter (where outcome = 'unchanged'),
         (select coalesce(jsonb_object_agg(outcome, n), '{}') from (select outcome, count(*) n from o where outcome not in ('apply', 'unchanged') group by outcome) t)
    into v_ids, v_selected, v_unchanged, v_excluded
  from o;

  if cardinality(v_ids) = 0 then
    raise exception 'None of the selected contacts would change' using errcode = 'P0001';
  end if;
  if cardinality(v_ids) <> p_expected_count then
    raise exception 'The selection changed since you reviewed it (% expected, % now). Nothing was changed; please review again.',
      p_expected_count, cardinality(v_ids) using errcode = 'P0001';
  end if;

  perform set_config('nrr.eligibility_batch_insert', 'on', true);
  insert into public.nrr_eligibility_batches (id, client_id, action, route, subscriber_type, lawful_basis, evidence_source, evidence_reference,
    evidence_date, permission_scope, notes, limitations, suppression_reason, confirmations, selection, selected_count, applied_count,
    unchanged_count, excluded)
  values (v_batch, p_client_id, v_action, v_route, v_subscriber, v_lawful, v_source, v_ref, v_evidence_date, v_scope, v_notes, v_limits,
    v_supp_reason::public.nrr_suppression_reason, v_conf,
    jsonb_build_object('mode', p_selection ->> 'mode', 'filters', coalesce(p_selection -> 'filters', '{}'),
                       'search', nullif(p_selection ->> 'search', ''), 'excluded_by_owner', coalesce(jsonb_array_length(p_selection -> 'exclude_ids'), 0)),
    v_selected, cardinality(v_ids), v_unchanged, v_excluded);
  perform set_config('nrr.eligibility_batch_insert', 'off', true);
  perform set_config('nrr.eligibility_batch', v_batch::text, true);

  if v_action = 'suppress' then
    insert into public.nrr_contact_suppressions (client_id, email, reason, notes, source)
    select c.client_id, c.email, v_supp_reason::public.nrr_suppression_reason, left('Bulk review: ' || v_notes, 1000), 'manual'
    from public.nrr_contacts c where c.id in (select unnest(v_ids)) and c.client_id = p_client_id
    on conflict (client_id, email) where lifted_at is null do nothing;
    get diagnostics v_applied = row_count;
  else
    v_target := case
      when v_action = 'verify_eligible' then 'verified_eligible'
      when v_action = 'mark_pending_review' then 'pending_review'
      when v_action = 'mark_ineligible' then 'ineligible'
      when v_route = 'consent' then 'consent_recorded'
      when v_route = 'soft_opt_in' then 'soft_opt_in_recorded'
      else 'pending_review' end::public.nrr_eligibility_status;
    if v_action in ('record_evidence', 'verify_eligible') then
      update public.nrr_contacts c set
        eligibility_status = v_target,
        permission_basis = v_route::public.nrr_permission_basis,
        consent_source = coalesce(v_source, c.consent_source),
        evidence_reference = coalesce(v_ref, c.evidence_reference),
        evidence_date = coalesce(v_evidence_date, c.evidence_date),
        permission_scope = coalesce(v_scope, c.permission_scope),
        lawful_basis = case when v_lawful <> 'not_recorded' then v_lawful else c.lawful_basis end,
        -- Never overrides a classification already made for the contact.
        subscriber_type = case when c.subscriber_type = 'unknown' then v_subscriber else c.subscriber_type end,
        opt_out_offered = case when v_route = 'soft_opt_in' then true else c.opt_out_offered end,
        opt_out_exercised = case when v_route = 'soft_opt_in' then false else c.opt_out_exercised end,
        similar_products = case when v_route = 'soft_opt_in' then true else c.similar_products end,
        eligibility_notes = coalesce(v_notes, c.eligibility_notes),
        eligibility_batch_id = v_batch
      where c.id in (select unnest(v_ids)) and c.client_id = p_client_id;
    else
      update public.nrr_contacts c set
        eligibility_status = v_target,
        eligibility_notes = coalesce(v_notes, c.eligibility_notes),
        eligibility_batch_id = v_batch
      where c.id in (select unnest(v_ids)) and c.client_id = p_client_id;
    end if;
    get diagnostics v_applied = row_count;
  end if;

  if v_applied <> cardinality(v_ids) then
    raise exception 'Only % of % contacts could be changed. Nothing was changed.', v_applied, cardinality(v_ids) using errcode = 'P0001';
  end if;
  perform set_config('nrr.eligibility_batch', '', true);

  -- The audit entry is written by the batch's own insert trigger, in this same transaction.
  return jsonb_build_object('batch_id', v_batch, 'applied', v_applied, 'selected', v_selected, 'unchanged', v_unchanged, 'excluded', v_excluded);
end;
$$;

-- -----------------------------------------------------------------------------
-- 9. Contact list: include phone-only contacts' phone for display
-- -----------------------------------------------------------------------------
-- (nrr_list_contacts already returns nullable email; unchanged.)

-- -----------------------------------------------------------------------------
-- 10. Privileges and Row Level Security
-- -----------------------------------------------------------------------------
revoke all on table public.nrr_contact_import_rows, public.nrr_eligibility_batches from anon, authenticated;
grant select, insert, update, delete on table public.nrr_contact_import_rows to authenticated;
grant select, insert on table public.nrr_eligibility_batches to authenticated;

alter table public.nrr_contact_import_rows enable row level security;
alter table public.nrr_eligibility_batches enable row level security;

-- Staged rows: only staff who can manage the client (viewers can't see unconfirmed uploads).
create policy "nrr managers read staged import rows" on public.nrr_contact_import_rows
  for select to authenticated using (nrr_private.can_manage_client(client_id));
create policy "nrr managers stage import rows" on public.nrr_contact_import_rows
  for insert to authenticated with check (nrr_private.can_manage_client(client_id));
create policy "nrr managers restage import rows" on public.nrr_contact_import_rows
  for update to authenticated using (nrr_private.can_manage_client(client_id)) with check (nrr_private.can_manage_client(client_id));
create policy "nrr managers discard staged import rows" on public.nrr_contact_import_rows
  for delete to authenticated using (nrr_private.can_manage_client(client_id));

create policy "nrr staff view permitted eligibility batches" on public.nrr_eligibility_batches
  for select to authenticated using (nrr_private.can_view_client(client_id));
create policy "nrr owner records eligibility batches" on public.nrr_eligibility_batches
  for insert to authenticated with check (nrr_private.is_admin() and nrr_private.can_manage_client(client_id));

revoke all on function public.nrr_match_contacts_extended(uuid, text[], text[], text[]), public.nrr_stage_import_rows(uuid, jsonb),
  public.nrr_commit_import(uuid, integer), public.nrr_preview_eligibility_batch(uuid, jsonb, jsonb),
  public.nrr_apply_eligibility_batch(uuid, jsonb, jsonb, integer) from public, anon;
grant execute on function public.nrr_match_contacts_extended(uuid, text[], text[], text[]), public.nrr_stage_import_rows(uuid, jsonb),
  public.nrr_commit_import(uuid, integer), public.nrr_preview_eligibility_batch(uuid, jsonb, jsonb),
  public.nrr_apply_eligibility_batch(uuid, jsonb, jsonb, integer) to authenticated;

revoke all on function nrr_private.guard_eligibility_batch(), nrr_private.eligibility_batch_history(), nrr_private.is_personal_email_domain(text),
  nrr_private.staged_import_rows(uuid, uuid),
  nrr_private.batch_outcome(public.nrr_contacts, public.nrr_suppression_reason, jsonb),
  nrr_private.in_selection(public.nrr_contacts, public.nrr_suppression_reason, jsonb),
  nrr_private.check_batch_selection(jsonb), nrr_private.selected_contacts(uuid, jsonb, jsonb) from public;
grant execute on function nrr_private.is_personal_email_domain(text), nrr_private.staged_import_rows(uuid, uuid),
  nrr_private.batch_outcome(public.nrr_contacts, public.nrr_suppression_reason, jsonb),
  nrr_private.in_selection(public.nrr_contacts, public.nrr_suppression_reason, jsonb),
  nrr_private.check_batch_selection(jsonb), nrr_private.selected_contacts(uuid, jsonb, jsonb) to authenticated;
