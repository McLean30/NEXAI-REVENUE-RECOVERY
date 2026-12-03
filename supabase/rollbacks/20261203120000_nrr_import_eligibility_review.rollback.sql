-- ROLLBACK for 20261203120000_nrr_import_eligibility_review.sql  (review before use; NOT applied)
-- Only for use soon after migrating, before the Phase 2 features have been used.
-- It refuses to run if any phone-only contact, bulk review, Phase 2 evidence value,
-- Excel/provenance import or in-progress import exists, so no real record is lost.
-- Run in ONE transaction in the Supabase SQL Editor. Nothing outside these objects is touched.
-- The enum value 'corporate_subscriber' stays (PostgreSQL can't remove enum values); step 0 makes
-- sure no contact uses it, and the restored functions never produce it.
begin;

-- 0. Safety stop.
do $$
begin
  if exists (select 1 from public.nrr_contacts where email is null) then
    raise exception 'Phone-only contacts exist. Export them and decide explicitly before rolling back.';
  end if;
  if exists (select 1 from public.nrr_eligibility_batches) then
    raise exception 'Bulk eligibility reviews have been recorded. They are audit records: export them and decide explicitly.';
  end if;
  if exists (select 1 from public.nrr_contacts
             where subscriber_type <> 'unknown' or lawful_basis <> 'not_recorded' or evidence_date is not null
                or permission_scope is not null or permission_basis::text = 'corporate_subscriber') then
    raise exception 'Phase 2 evidence values are recorded on contacts. Export them and decide explicitly.';
  end if;
  if exists (select 1 from public.nrr_contact_imports
             where status = 'in_progress' or source_format <> 'csv' or mapping_details <> '{}' or health <> '{}') then
    raise exception 'Imports have used Phase 2 (or one is in progress). Export their records and decide explicitly.';
  end if;
  if exists (select 1 from public.nrr_contact_events where source = 'batch') then
    raise exception 'Bulk review history exists on contacts. Export it and decide explicitly.';
  end if;
end $$;

-- 1. New functions.
drop function public.nrr_apply_eligibility_batch(uuid, jsonb, jsonb, integer);
drop function public.nrr_preview_eligibility_batch(uuid, jsonb, jsonb);
drop function nrr_private.check_batch_selection(jsonb);
drop function nrr_private.selected_contacts(uuid, jsonb, jsonb);
drop function nrr_private.in_selection(public.nrr_contacts, public.nrr_suppression_reason, jsonb);
drop function nrr_private.batch_outcome(public.nrr_contacts, public.nrr_suppression_reason, jsonb);
drop function nrr_private.is_personal_email_domain(text);
drop function public.nrr_commit_import(uuid, integer);
drop function nrr_private.staged_import_rows(uuid, uuid);
drop function public.nrr_stage_import_rows(uuid, jsonb);
drop function public.nrr_match_contacts_extended(uuid, text[], text[], text[]);

-- 2. Restore the contact and import trigger functions exactly as they were before Phase 2
--    (extracted with pg_get_functiondef from a database built from the earlier migrations).
CREATE OR REPLACE FUNCTION nrr_private.guard_contact()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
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
$function$

;

CREATE OR REPLACE FUNCTION nrr_private.contact_history()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$

;

CREATE OR REPLACE FUNCTION nrr_private.guard_import()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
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
$function$

;

CREATE OR REPLACE FUNCTION nrr_private.import_history()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$

;

-- 3. New tables (their triggers, policies, indexes and grants go with them).
alter table public.nrr_contacts drop constraint nrr_contacts_eligibility_batch_fk;
drop table public.nrr_eligibility_batches;
drop function nrr_private.guard_eligibility_batch();
drop function nrr_private.eligibility_batch_history();
drop table public.nrr_contact_import_rows;

-- 4. New columns and indexes.
alter table public.nrr_contact_imports
  drop column source_format, drop column source_sheet, drop column date_format,
  drop column mapping_details, drop column health, drop column skip_suspected_duplicates;
drop index public.nrr_contacts_phone_only_idx;
drop index public.nrr_contacts_client_reference_idx;
drop index public.nrr_contacts_client_phone_idx;
alter table public.nrr_contacts
  drop column subscriber_type, drop column lawful_basis, drop column evidence_date,
  drop column permission_scope, drop column eligibility_batch_id, drop column first_import_row;

-- 5. Email required again, with the original rule (step 0 guarantees every contact has one).
alter table public.nrr_contacts drop constraint nrr_contacts_email_or_phone;
alter table public.nrr_contacts drop constraint nrr_contacts_email_check;
alter table public.nrr_contacts add constraint nrr_contacts_email_check
  check (char_length(email) <= 254 and email = lower(btrim(email)) and email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$');
alter table public.nrr_contacts alter column email set not null;

-- 6. Audit and history vocabularies as they were (step 0 guarantees no rows use the new values).
alter table public.nrr_audit_events drop constraint nrr_audit_events_entity_check;
alter table public.nrr_audit_events add constraint nrr_audit_events_entity_check
  check (entity in ('client', 'client_access', 'staff', 'contact_import', 'segment', 'suppression', 'contact',
                    'campaign_analysis', 'campaign', 'reply', 'revenue_entry', 'push_subscription', 'notification_preferences'));
drop policy "nrr audit readable by admins or permitted client staff" on public.nrr_audit_events;
create policy "nrr audit readable by admins or permitted client staff" on public.nrr_audit_events
  for select to authenticated
  using (
    nrr_private.is_admin()
    or (entity in ('client', 'contact_import', 'segment', 'suppression', 'contact', 'campaign_analysis', 'campaign', 'reply', 'revenue_entry')
        and client_id is not null and nrr_private.can_view_client(client_id))
  );
alter table public.nrr_contact_events drop constraint nrr_contact_events_source_check;
alter table public.nrr_contact_events add constraint nrr_contact_events_source_check check (source in ('system', 'import', 'manual'));

-- 7. Remove the migration-history entry so the migration list matches the schema.
delete from supabase_migrations.schema_migrations where version = '20261203120000';

commit;
