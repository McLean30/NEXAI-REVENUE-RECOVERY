-- =============================================================================
-- NEXAI REVENUE RECOVERY — Simple marketing eligibility
-- =============================================================================
-- PURPOSE
--   Replace the multi-stage evidence workflow with a simple decision an owner
--   or admin makes for one or many customers: Eligible for marketing (with one
--   reason), Not eligible, Needs review, or Suppressed/Unsubscribed, plus
--   dated notes. Who and when are recorded automatically; every change is in
--   the customer's history and the audit log.
--
-- PROTECTIONS KEPT
--   * Owner/admin only (checked here and in the contact guard).
--   * Nobody becomes eligible automatically: imports still start unverified and
--     this migration changes NO existing row.
--   * An active suppression, an opt-out or a stop on follow-ups is never
--     overridden; suppressions are only lifted by the separate admin process.
--   * "Controlled test inbox" is test-only: such contacts are flagged in every
--     audience, and the app refuses audiences mixing them with real customers.
--   * Earlier evidence (consent dates, sources, bulk-review records) is kept.
--
-- CHANGES
--   * nrr_contacts.eligibility_reason (new, nullable).
--   * guard_contact / contact_history: accept and record the simple reason.
--   * New: nrr_marketing_status_list, nrr_marketing_status_counts (SECURITY
--     INVOKER: RLS applies) and nrr_set_marketing_status (SECURITY DEFINER so
--     it can record who/when in the audit log; it checks owner/admin itself and
--     only touches the given client's customers; the contact and suppression
--     guards still run and still see the real user).
--   * nrr_campaign_audience reports test inboxes; nrr_campaign_audience_export
--     returns a test_inbox flag.
--
-- ROLLBACK: supabase/rollbacks/20261209120000_nrr_simple_eligibility.rollback.sql
-- =============================================================================

alter table public.nrr_contacts add column eligibility_reason text
  check (eligibility_reason in ('controlled_test_inbox', 'documented_consent', 'existing_customer_soft_opt_in', 'corporate_business_contact'));
comment on column public.nrr_contacts.eligibility_reason is
  'Why an owner/admin marked this contact eligible (simple workflow). controlled_test_inbox = the owner''s own test inbox: test campaigns only.';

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
    new.eligibility_reason := null;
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
    or new.permission_scope is distinct from old.permission_scope
    or new.eligibility_reason is distinct from old.eligibility_reason;

  -- The simple reason only describes an eligible contact.
  if new.eligibility_status <> 'verified_eligible' then
    new.eligibility_reason := null;
  end if;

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
      if new.eligibility_reason is not null then
        -- Simple owner/admin decision with a recorded reason (who and when are
        -- recorded below). The checks above still apply: owner/admin only, an
        -- email address, and never over an active suppression or opt-out.
        null;
      elsif new.permission_basis = 'consent' then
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
  labels constant jsonb := '{"unknown":"Needs review","pending_review":"Needs review","consent_recorded":"Consent evidence recorded","soft_opt_in_recorded":"Soft opt-in evidence recorded","verified_eligible":"Eligible for marketing","ineligible":"Not eligible"}';
  reasons constant jsonb := '{"controlled_test_inbox":"controlled test inbox (test only)","documented_consent":"documented consent","existing_customer_soft_opt_in":"existing customer, soft opt-in","corporate_business_contact":"corporate business contact"}';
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
    or new.permission_scope is distinct from old.permission_scope
    or new.eligibility_reason is distinct from old.eligibility_reason;

  -- Eligibility history keeps the previous AND new evidence, so earlier reviews stay visible.
  if v_evidence_changed then
    perform nrr_private.log_contact_event(new.client_id, new.id, 'eligibility_changed',
      case when new.eligibility_status is distinct from old.eligibility_status
           then format('Eligibility changed from %s to %s%s%s.', labels ->> old.eligibility_status::text, labels ->> new.eligibility_status::text,
                       case when new.eligibility_reason is not null then ' (' || (reasons ->> new.eligibility_reason) || ')' else '' end,
                       case when v_source = 'batch' then ' (bulk review)' else '' end)
           else format('Eligibility evidence updated%s.', case when v_source = 'batch' then ' (bulk review)' else '' end) end,
      jsonb_build_object(
        'from', old.eligibility_status, 'to', new.eligibility_status, 'basis', new.permission_basis, 'reason', new.eligibility_reason,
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
                   'consent_source', 'evidence_reference', 'subscriber_type', 'lawful_basis', 'evidence_date', 'permission_scope', 'eligibility_reason')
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
-- Four simple statuses, from the same buckets used by segments and audiences.
-- -----------------------------------------------------------------------------
create function nrr_private.marketing_status(p_bucket text) returns text
language sql immutable set search_path = '' as $$
  select case p_bucket when 'eligible' then 'eligible' when 'suppressed' then 'suppressed' when 'unverified' then 'needs_review' else 'not_eligible' end;
$$;

/** Customers of one client with their simple marketing status. Page with .range() and count. */
create function public.nrr_marketing_status_list(p_client_id uuid, p_status text default null, p_search text default null)
returns table (id uuid, first_name text, last_name text, email text, previous_service text, status text,
  eligibility_status public.nrr_eligibility_status, eligibility_reason text, suppression_reason public.nrr_suppression_reason,
  opt_out_exercised boolean, followups_stopped boolean, has_earlier_evidence boolean,
  last_changed_at timestamptz, last_changed_by text, notes text)
language sql stable security invoker set search_path = '' as $$
  select * from (
    select c.id, c.first_name, c.last_name, c.email, c.previous_service,
           nrr_private.marketing_status(nrr_private.segment_bucket(c.eligibility_status, s.reason, c.followups_stopped, c.opt_out_exercised, c.email)),
           c.eligibility_status, c.eligibility_reason, s.reason, coalesce(c.opt_out_exercised, false), c.followups_stopped,
           (c.consent_date is not null or c.evidence_reference is not null or c.consent_source is not null or c.evidence_date is not null),
           coalesce(e.occurred_at, c.eligibility_reviewed_at), e.actor_name, c.eligibility_notes
    from public.nrr_contacts c
    left join public.nrr_contact_suppressions s on s.client_id = c.client_id and s.email = c.email and s.lifted_at is null
    left join lateral (
      select ev.occurred_at, ev.actor_name from public.nrr_contact_events ev
      where ev.contact_id = c.id and ev.event_type in ('eligibility_changed', 'suppressed', 'suppression_lifted', 'note', 'updated')
        and (ev.event_type <> 'updated' or ev.details -> 'fields' ? 'eligibility_notes')
      order by ev.occurred_at desc limit 1
    ) e on true
    where c.client_id = p_client_id
      and (coalesce(btrim(p_search), '') = ''
           or c.email ilike '%' || btrim(p_search) || '%'
           or concat_ws(' ', c.first_name, c.last_name) ilike '%' || btrim(p_search) || '%'
           or c.previous_service ilike '%' || btrim(p_search) || '%')
  ) r (id, first_name, last_name, email, previous_service, status, eligibility_status, eligibility_reason, suppression_reason,
       opt_out_exercised, followups_stopped, has_earlier_evidence, last_changed_at, last_changed_by, notes)
  where p_status is null or r.status = p_status
  order by r.last_name nulls last, r.first_name nulls last, r.email nulls last, r.id;
$$;

/** Counts per simple status for one client. */
create function public.nrr_marketing_status_counts(p_client_id uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with b as (
    select nrr_private.marketing_status(nrr_private.segment_bucket(c.eligibility_status, s.reason, c.followups_stopped, c.opt_out_exercised, c.email)) st,
           c.eligibility_reason
    from public.nrr_contacts c
    left join public.nrr_contact_suppressions s on s.client_id = c.client_id and s.email = c.email and s.lifted_at is null
    where c.client_id = p_client_id
  )
  select jsonb_build_object(
    'total', count(*), 'eligible', count(*) filter (where st = 'eligible'), 'not_eligible', count(*) filter (where st = 'not_eligible'),
    'needs_review', count(*) filter (where st = 'needs_review'), 'suppressed', count(*) filter (where st = 'suppressed'),
    'test_inboxes', count(*) filter (where st = 'eligible' and eligibility_reason = 'controlled_test_inbox'))
  from b;
$$;

/**
 * Change the marketing status of one or many customers of one client.
 * p_action: eligible | not_eligible | needs_review | suppress | note.
 * p_reason: eligible -> one of the four reasons; suppress -> unsubscribed |
 * marketing_objection | manual; otherwise null. p_note: optional (required for
 * "note"), max 500 characters, stored dated and attributed.
 * Never overrides an active suppression, opt-out or stop on follow-ups.
 */
create function public.nrr_set_marketing_status(p_client_id uuid, p_contact_ids uuid[], p_action text, p_reason text default null, p_note text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  r record;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_line text;
  v_updated int := 0; v_unchanged int := 0; v_supp int := 0; v_no_email int := 0; v_opted int := 0; v_stopped int := 0;
  v_target public.nrr_eligibility_status;
  v_labels constant jsonb := '{"eligible":"marked eligible for marketing","not_eligible":"marked not eligible","needs_review":"marked as needing review","suppress":"suppressed","note":"given a note"}';
begin
  if not nrr_private.is_admin() then
    raise exception 'Only an owner or admin can change marketing eligibility' using errcode = '42501';
  end if;
  if p_action not in ('eligible', 'not_eligible', 'needs_review', 'suppress', 'note') then
    raise exception 'Unknown action' using errcode = '22023';
  end if;
  if p_contact_ids is null or cardinality(p_contact_ids) = 0 or cardinality(p_contact_ids) > 5000 then
    raise exception 'Choose between 1 and 5,000 customers' using errcode = '22023';
  end if;
  if p_action = 'eligible' and p_reason is distinct from 'controlled_test_inbox' and p_reason is distinct from 'documented_consent'
     and p_reason is distinct from 'existing_customer_soft_opt_in' and p_reason is distinct from 'corporate_business_contact' then
    raise exception 'Choose why these customers are eligible' using errcode = '22023';
  end if;
  if p_action = 'suppress' and coalesce(p_reason, 'unsubscribed') not in ('unsubscribed', 'marketing_objection', 'manual') then
    raise exception 'Unknown suppression reason' using errcode = '22023';
  end if;
  if p_action not in ('eligible', 'suppress') and p_reason is not null then
    raise exception 'A reason only applies when marking eligible or suppressing' using errcode = '22023';
  end if;
  if p_action = 'note' and v_note is null then
    raise exception 'Write the note to add' using errcode = '22023';
  end if;
  if char_length(coalesce(v_note, '')) > 500 then
    raise exception 'Notes can be at most 500 characters' using errcode = '22023';
  end if;
  v_line := case when v_note is not null then
    format('%s, %s: %s', to_char(now() at time zone 'Europe/London', 'DD Mon YYYY'), coalesce(nrr_private.actor_name(), 'Staff'), v_note) end;
  v_target := case p_action when 'eligible' then 'verified_eligible' when 'not_eligible' then 'ineligible' when 'needs_review' then 'pending_review' end;

  for r in
    select c.id, c.email, c.eligibility_status, c.eligibility_reason, c.eligibility_notes, c.opt_out_exercised, c.followups_stopped, s.reason supp
    from public.nrr_contacts c
    left join public.nrr_contact_suppressions s on s.client_id = c.client_id and s.email = c.email and s.lifted_at is null
    where c.client_id = p_client_id and c.id = any (p_contact_ids)
    order by c.id
    for update of c
  loop
    if p_action = 'eligible' then
      if r.supp is not null then v_supp := v_supp + 1; continue; end if;
      if r.email is null then v_no_email := v_no_email + 1; continue; end if;
      if coalesce(r.opt_out_exercised, false) then v_opted := v_opted + 1; continue; end if;
      if r.followups_stopped then v_stopped := v_stopped + 1; continue; end if;
    end if;
    if p_action = 'suppress' then
      if r.email is null then v_no_email := v_no_email + 1; continue; end if;
      if r.supp is not null then
        v_unchanged := v_unchanged + 1;
      else
        insert into public.nrr_contact_suppressions (client_id, email, reason, notes, source)
        values (p_client_id, r.email, coalesce(p_reason, 'unsubscribed')::public.nrr_suppression_reason, v_note, 'manual');
        v_updated := v_updated + 1;
      end if;
      -- A suppressed customer is never eligible: record that too (stays so if the suppression is later lifted).
      if r.eligibility_status = 'verified_eligible' or v_line is not null then
        update public.nrr_contacts
           set eligibility_status = case when r.eligibility_status = 'verified_eligible' then 'ineligible' else eligibility_status end,
               eligibility_notes = case when v_line is null then eligibility_notes else right(concat_ws(E'\n', nullif(r.eligibility_notes, ''), v_line), 2000) end
         where id = r.id;
      end if;
      continue;
    end if;
    if p_action = 'note' then
      -- An "eligible" record that has since been suppressed can't be re-saved as eligible: skip rather than fail the batch.
      if r.eligibility_status = 'verified_eligible' and r.supp is not null then v_supp := v_supp + 1; continue; end if;
      update public.nrr_contacts set eligibility_notes = right(concat_ws(E'\n', nullif(r.eligibility_notes, ''), v_line), 2000) where id = r.id;
      v_updated := v_updated + 1;
      continue;
    end if;
    if r.eligibility_status = v_target and r.eligibility_reason is not distinct from (case when p_action = 'eligible' then p_reason end) and v_line is null then
      v_unchanged := v_unchanged + 1;
      continue;
    end if;
    update public.nrr_contacts
       set eligibility_status = v_target,
           eligibility_reason = case when p_action = 'eligible' then p_reason end,
           eligibility_notes = case when v_line is null then eligibility_notes else right(concat_ws(E'\n', nullif(r.eligibility_notes, ''), v_line), 2000) end
     where id = r.id;
    v_updated := v_updated + 1;
  end loop;

  perform nrr_private.audit(p_client_id, 'contact', null, 'marketing_status_' || p_action,
    format('%s customer%s %s%s.', v_updated, case when v_updated = 1 then '' else 's' end, v_labels ->> p_action,
           case when p_reason is not null then ' (' || replace(p_reason, '_', ' ') || ')' else '' end),
    jsonb_build_object('updated', v_updated, 'unchanged', v_unchanged, 'skipped_suppressed', v_supp, 'skipped_no_email', v_no_email,
                       'skipped_opted_out', v_opted, 'skipped_followups_stopped', v_stopped, 'reason', p_reason, 'note', v_note is not null,
                       'selected', cardinality(p_contact_ids)));
  return jsonb_build_object('updated', v_updated, 'unchanged', v_unchanged, 'skipped_suppressed', v_supp, 'skipped_no_email', v_no_email,
                            'skipped_opted_out', v_opted, 'skipped_followups_stopped', v_stopped);
end;
$$;

-- -----------------------------------------------------------------------------
-- Audiences: flag controlled test inboxes.
-- -----------------------------------------------------------------------------
create or replace function public.nrr_campaign_audience(p_campaign_id uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with camp as (
    select id, client_id, segment_id from public.nrr_campaigns where id = p_campaign_id
  ), mem as (
    select sm.contact_id, c.eligibility_reason = 'controlled_test_inbox' test_inbox,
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
    'test_inboxes', (select count(*) from mem where bucket = 'eligible' and test_inbox),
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
returns table (email text, first_name text, last_name text, test_inbox boolean)
language sql stable security invoker set search_path = '' as $$
  select distinct on (lower(c.email)) c.email, c.first_name, c.last_name, coalesce(c.eligibility_reason = 'controlled_test_inbox', false)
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

revoke all on function nrr_private.marketing_status(text) from public, anon;
grant execute on function nrr_private.marketing_status(text) to authenticated;
revoke all on function public.nrr_marketing_status_list(uuid, text, text), public.nrr_marketing_status_counts(uuid),
  public.nrr_set_marketing_status(uuid, uuid[], text, text, text), public.nrr_campaign_audience_export(uuid, uuid[]) from public, anon;
grant execute on function public.nrr_marketing_status_list(uuid, text, text), public.nrr_marketing_status_counts(uuid),
  public.nrr_set_marketing_status(uuid, uuid[], text, text, text), public.nrr_campaign_audience_export(uuid, uuid[]) to authenticated;
