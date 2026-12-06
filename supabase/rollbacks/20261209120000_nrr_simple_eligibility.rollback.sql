-- Rollback for 20261209120000_nrr_simple_eligibility.sql
-- Restores the evidence-based guard, history, audience functions and removes
-- the simple-status functions and column. Contacts marked eligible through the
-- simple workflow are returned to "pending review" first (their reason would
-- otherwise be lost while they stayed eligible).
begin;

update public.nrr_contacts set eligibility_status = 'pending_review' where eligibility_reason is not null and eligibility_status = 'verified_eligible';

drop function if exists public.nrr_set_marketing_status(uuid, uuid[], text, text, text);
drop function if exists public.nrr_marketing_status_counts(uuid);
drop function if exists public.nrr_marketing_status_list(uuid, text, text);
drop function if exists nrr_private.marketing_status(text);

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

create or replace function public.nrr_campaign_audience(p_campaign_id uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with camp as (
    select id, client_id, segment_id from public.nrr_campaigns where id = p_campaign_id
  ), mem as (
    select sm.contact_id,
           nrr_private.segment_bucket(c.eligibility_status, s.reason, c.followups_stopped, c.opt_out_exercised, c.email) bucket
    from camp
    join public.nrr_segment_members sm on sm.segment_id = camp.segment_id and sm.excluded_at is null
    join public.nrr_contacts c on c.id = sm.contact_id and c.client_id = sm.client_id
    left join public.nrr_contact_suppressions s on s.client_id = c.client_id and s.email = c.email and s.lifted_at is null
  )
  select case when not exists (select 1 from camp) then null
              when (select segment_id from camp) is null then jsonb_build_object('linked', false)
  else jsonb_build_object(
    'linked', true,
    'total', (select count(*) from mem),
    'eligible', (select count(*) from mem where bucket = 'eligible'),
    'unverified', (select count(*) from mem where bucket = 'unverified'),
    'ineligible', (select count(*) from mem where bucket = 'ineligible'),
    'suppressed', (select count(*) from mem where bucket = 'suppressed'),
    'excluded', (select count(*) from public.nrr_segment_members sm, camp where sm.segment_id = camp.segment_id and sm.excluded_at is not null),
    'overlaps', (
      select coalesce(jsonb_agg(jsonb_build_object('campaign_id', o.id, 'campaign_name', o.name, 'segment_id', o.segment_id,
               'has_brevo_draft', o.brevo_campaign_id is not null, 'has_synced_audience', o.synced,
               'overlap_total', o.n, 'overlap_eligible', o.e) order by o.n desc), '[]')
      from (
        select oc.id, oc.name, oc.segment_id, oc.brevo_campaign_id,
               (oc.audience -> 'brevo_sync' ->> 'list_id') is not null synced,
               count(*) n, count(*) filter (where mem.bucket = 'eligible') e
        from camp
        join public.nrr_campaigns oc on oc.client_id = camp.client_id and oc.id <> camp.id and oc.status = 'draft' and oc.segment_id is not null
        join public.nrr_segment_members om on om.segment_id = oc.segment_id and om.excluded_at is null
        join mem on mem.contact_id = om.contact_id
        group by oc.id, oc.name, oc.segment_id, oc.brevo_campaign_id, synced
      ) o
    )
  ) end;
$$;

drop function public.nrr_campaign_audience_export(uuid, uuid[]);
create function public.nrr_campaign_audience_export(p_campaign_id uuid, p_skip_campaign_ids uuid[] default '{}')
returns table (email text, first_name text, last_name text)
language sql stable security invoker set search_path = '' as $$
  select distinct on (lower(c.email)) c.email, c.first_name, c.last_name
  from public.nrr_campaigns camp
  join public.nrr_segment_members sm on sm.segment_id = camp.segment_id and sm.excluded_at is null
  join public.nrr_contacts c on c.id = sm.contact_id and c.client_id = sm.client_id
  left join public.nrr_contact_suppressions s on s.client_id = c.client_id and s.email = c.email and s.lifted_at is null
  where camp.id = p_campaign_id and camp.segment_id is not null and camp.status = 'draft'
    and nrr_private.segment_bucket(c.eligibility_status, s.reason, c.followups_stopped, c.opt_out_exercised, c.email) = 'eligible'
    and not exists (
      select 1 from public.nrr_campaigns oc
      join public.nrr_segment_members om on om.segment_id = oc.segment_id and om.excluded_at is null
      where oc.id = any (coalesce(p_skip_campaign_ids, '{}')) and oc.client_id = camp.client_id and oc.id <> camp.id
        and om.contact_id = c.id)
  order by lower(c.email), c.email;
$$;
revoke all on function public.nrr_campaign_audience_export(uuid, uuid[]) from public, anon;
grant execute on function public.nrr_campaign_audience_export(uuid, uuid[]) to authenticated;

alter table public.nrr_contacts drop column eligibility_reason;

delete from supabase_migrations.schema_migrations where version = '20261209120000';

commit;
