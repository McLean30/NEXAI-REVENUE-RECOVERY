-- Rollback for 20261219120000_nrr_multichannel_contacts.sql
-- Run only if the migration must be undone BEFORE any SMS suppression or
-- mobile-only customer exists (those rows would violate the old constraints;
-- the guarded deletes below remove them and are reported by the counts).
begin;
select count(*) as sms_or_all_suppressions from public.nrr_contact_suppressions where channel <> 'email';
select count(*) as mobile_only_contacts from public.nrr_contacts where email is null and phone is null;
drop table if exists public.nrr_quotations;
drop trigger if exists nrr_contacts_guard_sms on public.nrr_contacts;
drop trigger if exists nrr_contacts_sms_history on public.nrr_contacts;
drop function if exists nrr_private.guard_contact_sms();
drop function if exists nrr_private.contact_sms_history();
delete from public.nrr_contact_suppressions where channel <> 'email' or email is null;
drop index if exists public.nrr_contact_suppressions_active_phone_idx;
alter table public.nrr_contact_suppressions drop constraint if exists nrr_suppressions_channel_target,
  drop column if exists channel, drop column if exists phone_e164;
alter table public.nrr_contact_suppressions alter column email set not null;
delete from public.nrr_contacts where email is null and phone is null;
alter table public.nrr_contacts drop constraint nrr_contacts_email_or_phone;
alter table public.nrr_contacts add constraint nrr_contacts_email_or_phone check (email is not null or phone is not null);
drop index if exists public.nrr_contacts_client_mobile_only_idx;
drop index if exists public.nrr_contacts_client_mobile_idx;
drop index if exists public.nrr_contacts_next_service_idx;
alter table public.nrr_contacts
  drop column mobile_e164, drop column sms_eligibility_status, drop column sms_consent_date, drop column sms_consent_source,
  drop column sms_evidence_reference, drop column sms_eligibility_reviewed_by, drop column sms_eligibility_reviewed_at,
  drop column preferred_channel, drop column last_email_contact_at, drop column last_sms_contact_at,
  drop column last_email_response_at, drop column last_sms_response_at, drop column postcode, drop column locality,
  drop column last_completed_service, drop column last_service_date, drop column next_service_due,
  drop column historical_value_pence, drop column outstanding_quote_refs;
drop function if exists nrr_private.contact_sms_number(text, text);

-- Restore the pre-multichannel definitions (copied from the earlier migrations).
drop function if exists nrr_private.staged_import_rows(uuid, uuid);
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
revoke all on function nrr_private.staged_import_rows(uuid, uuid) from public, anon;
grant execute on function nrr_private.staged_import_rows(uuid, uuid) to authenticated;
create or replace function public.nrr_commit_import(p_import_id uuid, p_expected_rows integer)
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
create or replace function public.nrr_match_contacts_extended(p_client_id uuid, p_emails text[], p_phones text[], p_refs text[])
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
create or replace function nrr_private.guard_suppression() returns trigger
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
create or replace function nrr_private.suppression_history() returns trigger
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
commit;
