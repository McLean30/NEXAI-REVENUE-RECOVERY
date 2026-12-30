-- =============================================================================
-- Contact import performance (bug fix; no change to what an import does).
--
-- Live testing: a 200-row import timed out (8 s API statement limit) in the
-- final save. The commit was quadratic in the number of rows:
--
--  1. nrr_private.staged_import_rows looked up each row's existing customer by
--     comparing customers with normalising expressions (lower/btrim) that are
--     not leak-proof. Under row-level security PostgreSQL only lets leak-proof
--     conditions run ahead of the policy check, so no index could be used:
--     every lookup read all of the client's customers and ran the policy
--     function (can_view_client -> is_admin -> current_staff_role) on each.
--     The telephone/mobile/reference lookup also joined three conditions with
--     OR, which no index serves either.
--  2. nrr_commit_import ran that matching five times, four of them after
--     customers had been inserted, so each step searched a growing list.
--  3. Staging counted all staged rows through row-level security on every
--     500-row batch; SMS suppressions found their customer by an unindexed
--     expression; the quotation step matched every staged row, not only rows
--     with quotation references.
--
-- Fix: one shared matcher (nrr_private.import_match_contact) that looks
-- customers up by plain values with the existing indexes (same rule: by email,
-- otherwise the earliest customer of the SAME client whose telephone, mobile or
-- reference matches); the staged rows are computed once before any customer is
-- written (re-matched after "fill blanks", and for quotation rows after the
-- customers are created, exactly as the previous steps saw them); a read-only
-- staged-row counter that checks permission once; and an index for the SMS
-- number expression.
--
-- Unchanged: the commit and staging functions stay SECURITY INVOKER, so
-- row-level security and every guard trigger apply exactly as before; one
-- transaction (all or nothing); duplicate handling; consent, evidence and
-- suppression rules; audit history; client isolation; the 500-row batch and
-- 10,000-row import limits. Before/after results are compared field by field by
-- scripts/db/nrr-import-equivalence-scenario.sql; timings by
-- scripts/db/benchmark-contact-import.sql.
-- Rollback: supabase/rollbacks/20261230120000_nrr_import_performance.rollback.sql
-- =============================================================================

insert into nrr_private.replaced_functions (migration, signature, definition)
select '20261230120000', p.oid::regprocedure::text, pg_get_functiondef(p.oid)
from pg_proc p where p.oid in ('nrr_private.staged_import_rows(uuid, uuid)'::regprocedure, 'public.nrr_commit_import(uuid, integer)'::regprocedure,
                               'public.nrr_stage_import_rows(uuid, jsonb)'::regprocedure)
on conflict (migration, signature) do nothing;

/**
 * The existing customer an import row matches, within ONE client: by email when the row has
 * one; otherwise the earliest customer whose telephone, mobile or reference matches. (Same rule
 * as before.) Values arrive as parameters, so every lookup uses its index even under row-level
 * security, and the telephone/mobile/reference rule is three indexed lookups instead of one OR.
 */
create function nrr_private.import_match_contact(p_client_id uuid, p_email text, p_phone text, p_mobile text, p_reference text)
returns uuid language sql stable security invoker set search_path = '' as $$
  select case when p_email is not null then
    (select c.id from public.nrr_contacts c where c.client_id = p_client_id and c.email = p_email)
  else
    (select m.id from (
       select c.id, c.created_at from public.nrr_contacts c where p_phone is not null and c.client_id = p_client_id and c.phone = p_phone
       union all
       select c.id, c.created_at from public.nrr_contacts c where p_mobile is not null and c.client_id = p_client_id and c.mobile_e164 = p_mobile
       union all
       select c.id, c.created_at from public.nrr_contacts c where p_reference is not null and c.client_id = p_client_id and c.customer_reference = p_reference
     ) m
     order by m.created_at, m.id limit 1)
  end;
$$;
revoke all on function nrr_private.import_match_contact(uuid, text, text, text, text) from public, anon;
grant execute on function nrr_private.import_match_contact(uuid, text, text, text, text) to authenticated;

create or replace function nrr_private.staged_import_rows(p_import_id uuid, p_client_id uuid)
returns table (
  row_number int, email text, first_name text, last_name text, customer_reference text, phone text, previous_service text,
  previous_category text, customer_type text, last_purchase_date date, notes text, additional_fields jsonb,
  eligibility_status text, permission_basis text, consent_date date, consent_source text, evidence_reference text,
  marketing_preference text, opt_out_exercised boolean, last_marketing_contact_at date, last_campaign_reference text,
  suppress_reason text, mobile text, sms_eligibility_status text, sms_consent_date date, sms_consent_source text,
  sms_opt_out boolean, postcode text, last_completed_service text, last_service_date date, next_service_due date,
  historical_value_pence bigint, quote_refs text[], existing_id uuid)
language sql stable security invoker set search_path = '' as $$
  -- MATERIALIZED: the staged values are normalised once, so each lookup below compares
  -- plain values. Under row-level security PostgreSQL only lets leak-proof expressions run
  -- ahead of the policy check; lower()/btrim() are not leak-proof, so comparing against the
  -- un-materialised expressions kept them out of the index and every lookup scanned all of
  -- the client's customers, running the policy function on each.
  with r as materialized (
    select x.row_number, nullif(lower(btrim(x.email)), '') email, x.first_name, x.last_name, x.customer_reference,
           nullif(btrim(x.phone), '') phone, x.previous_service, x.previous_category, x.customer_type, x.last_purchase_date, x.notes,
           x.additional_fields, x.eligibility_status, x.permission_basis, x.consent_date, x.consent_source, x.evidence_reference,
           x.marketing_preference, x.opt_out_exercised, x.last_marketing_contact_at, x.last_campaign_reference, x.suppress_reason,
           case when btrim(x.mobile) ~ '^\+[1-9][0-9]{7,14}$' then btrim(x.mobile) end mobile,
           case when x.sms_eligibility_status in ('unknown', 'pending_review', 'consent_recorded', 'ineligible') then x.sms_eligibility_status else 'unknown' end,
           x.sms_consent_date, left(x.sms_consent_source, 300), coalesce(x.sms_opt_out, false),
           case when upper(btrim(x.postcode)) ~ '^[A-Z0-9 ]{2,10}$' then upper(btrim(x.postcode)) end postcode,
           left(x.last_completed_service, 200), x.last_service_date, x.next_service_due,
           case when x.historical_value_pence >= 0 then x.historical_value_pence end,
           coalesce((select array_agg(left(btrim(q), 100)) from jsonb_array_elements_text(coalesce(x.quote_refs, '[]')) q where btrim(q) <> ''), '{}')
    from public.nrr_contact_import_rows s,
         jsonb_to_record(s.data) as x(
           row_number int, email text, first_name text, last_name text, customer_reference text, phone text, previous_service text,
           previous_category text, customer_type text, last_purchase_date date, notes text, additional_fields jsonb,
           eligibility_status text, permission_basis text, consent_date date, consent_source text, evidence_reference text,
           marketing_preference text, opt_out_exercised boolean, last_marketing_contact_at date, last_campaign_reference text,
           suppress_reason text, mobile text, sms_eligibility_status text, sms_consent_date date, sms_consent_source text,
           sms_opt_out boolean, postcode text, last_completed_service text, last_service_date date, next_service_due date,
           historical_value_pence bigint, quote_refs jsonb)
    where s.import_id = p_import_id and s.client_id = p_client_id
  )
  select r.*, nrr_private.import_match_contact(p_client_id, r.email, r.phone, r.mobile, r.customer_reference)
  from r;
$$;

revoke all on function nrr_private.staged_import_rows(uuid, uuid) from public, anon;
grant execute on function nrr_private.staged_import_rows(uuid, uuid) to authenticated;

/**
 * Number of staged rows of one import, for a staff member who can manage its client. Read-only.
 * Counting through the table's row-level security ran the policy function once per staged row on
 * every batch (100,000 checks for a 10,000-row file); here permission is checked once, and the
 * count is limited to that one client's import.
 */
create function nrr_private.import_staged_count(p_import_id uuid, p_client_id uuid)
returns integer language plpgsql stable security definer set search_path = '' as $$
begin
  if not nrr_private.can_manage_client(p_client_id) then
    raise exception 'Not permitted to import for this client' using errcode = '42501';
  end if;
  return (select count(*)::int from public.nrr_contact_import_rows r where r.import_id = p_import_id and r.client_id = p_client_id);
end;
$$;
revoke all on function nrr_private.import_staged_count(uuid, uuid) from public, anon;
grant execute on function nrr_private.import_staged_count(uuid, uuid) to authenticated;

/**
 * SMS suppressions find their customer by SMS number (nrr_private.suppression_history). Without
 * an index on that expression every SMS suppression read all of the client's customers.
 */
create index nrr_contacts_client_sms_number_idx on public.nrr_contacts (client_id, nrr_private.contact_sms_number(mobile_e164, phone));

-- One row of nrr_private.staged_import_rows, so the commit can compute the rows once and reuse them.
create type nrr_private.staged_import_row as (
  row_number int, email text, first_name text, last_name text, customer_reference text, phone text, previous_service text,
  previous_category text, customer_type text, last_purchase_date date, notes text, additional_fields jsonb,
  eligibility_status text, permission_basis text, consent_date date, consent_source text, evidence_reference text,
  marketing_preference text, opt_out_exercised boolean, last_marketing_contact_at date, last_campaign_reference text,
  suppress_reason text, mobile text, sms_eligibility_status text, sms_consent_date date, sms_consent_source text,
  sms_opt_out boolean, postcode text, last_completed_service text, last_service_date date, next_service_due date,
  historical_value_pence bigint, quote_refs text[], existing_id uuid);
grant usage on type nrr_private.staged_import_row to authenticated;

create or replace function public.nrr_commit_import(p_import_id uuid, p_expected_rows integer)
returns jsonb language plpgsql volatile security invoker set search_path = '' as $$
declare
  imp record;
  v_staged int;
  v_created int := 0; v_updated int := 0; v_existing int := 0; v_suppressed int := 0; v_sms_suppressed int := 0; v_quotes int := 0;
  v_rows nrr_private.staged_import_row[];
begin
  select i.id, i.client_id, i.status, i.existing_strategy into imp
  from public.nrr_contact_imports i where i.id = p_import_id for update;
  if imp.id is null then raise exception 'Import not found' using errcode = 'P0002'; end if;
  if imp.status <> 'in_progress' then raise exception 'This import is already finished' using errcode = 'P0001'; end if;
  if not nrr_private.can_manage_client(imp.client_id) then
    raise exception 'Not permitted to import for this client' using errcode = '42501';
  end if;
  v_staged := nrr_private.import_staged_count(imp.id, imp.client_id);
  if v_staged <> p_expected_rows or v_staged = 0 then
    raise exception 'Only % of % rows reached the server. Nothing was imported; please try again.', v_staged, p_expected_rows using errcode = 'P0001';
  end if;

  -- The staged rows (normalised, with any matching existing customer) are computed ONCE, before
  -- any customer is written, and reused by every step below. Previously each step re-ran the
  -- matching after customers had been inserted, so every step searched a growing list.
  select array_agg(row(t.*)::nrr_private.staged_import_row order by t.row_number) into v_rows
  from nrr_private.staged_import_rows(imp.id, imp.client_id) t;

  select count(distinct t.existing_id) into v_existing from unnest(v_rows) t where t.existing_id is not null;

  if imp.existing_strategy = 'fill_blanks' and v_existing > 0 then
    -- Fill only empty descriptive fields. Eligibility (email and SMS), evidence and suppression are never changed here.
    update public.nrr_contacts c set
      first_name = coalesce(c.first_name, r.first_name),
      last_name = coalesce(c.last_name, r.last_name),
      customer_reference = coalesce(c.customer_reference, r.customer_reference),
      phone = coalesce(c.phone, r.phone),
      mobile_e164 = coalesce(c.mobile_e164, r.mobile),
      previous_service = coalesce(c.previous_service, r.previous_service),
      previous_category = coalesce(c.previous_category, r.previous_category),
      customer_type = coalesce(c.customer_type, r.customer_type),
      last_purchase_date = coalesce(c.last_purchase_date, r.last_purchase_date),
      postcode = coalesce(c.postcode, r.postcode),
      last_completed_service = coalesce(c.last_completed_service, r.last_completed_service),
      last_service_date = coalesce(c.last_service_date, r.last_service_date),
      next_service_due = coalesce(c.next_service_due, r.next_service_due),
      historical_value_pence = coalesce(c.historical_value_pence, r.historical_value_pence),
      outstanding_quote_refs = case when cardinality(c.outstanding_quote_refs) = 0 then r.quote_refs[1:20] else c.outstanding_quote_refs end,
      last_import_id = imp.id
    from (select distinct on (t.existing_id) t.* from unnest(v_rows) t where t.existing_id is not null order by t.existing_id, t.row_number) r
    where c.id = r.existing_id and c.client_id = imp.client_id
      and (  (c.first_name is null and r.first_name is not null) or (c.last_name is null and r.last_name is not null)
          or (c.customer_reference is null and r.customer_reference is not null) or (c.phone is null and r.phone is not null)
          or (c.mobile_e164 is null and r.mobile is not null)
          or (c.previous_service is null and r.previous_service is not null) or (c.previous_category is null and r.previous_category is not null)
          or (c.customer_type is null and r.customer_type is not null) or (c.last_purchase_date is null and r.last_purchase_date is not null)
          or (c.postcode is null and r.postcode is not null) or (c.last_completed_service is null and r.last_completed_service is not null)
          or (c.last_service_date is null and r.last_service_date is not null) or (c.next_service_due is null and r.next_service_due is not null)
          or (c.historical_value_pence is null and r.historical_value_pence is not null)
          or (cardinality(c.outstanding_quote_refs) = 0 and cardinality(r.quote_refs) > 0));
    get diagnostics v_updated = row_count;
    -- Filling blanks can give an existing customer a telephone, mobile or reference that a later
    -- row matches: match again (as the next step always did) before new customers are created.
    if v_updated > 0 then
      select array_agg(row(t.*)::nrr_private.staged_import_row order by t.row_number) into v_rows
      from nrr_private.staged_import_rows(imp.id, imp.client_id) t;
    end if;
  end if;

  insert into public.nrr_contacts (
    client_id, email, first_name, last_name, customer_reference, phone, previous_service, previous_category, customer_type,
    last_purchase_date, notes, additional_fields, eligibility_status, permission_basis, consent_date, consent_source,
    evidence_reference, marketing_preference, opt_out_exercised, last_marketing_contact_at, last_campaign_reference,
    first_import_id, last_import_id, first_import_row,
    mobile_e164, sms_eligibility_status, sms_consent_date, sms_consent_source, postcode, last_completed_service,
    last_service_date, next_service_due, historical_value_pence, outstanding_quote_refs)
  select distinct on (coalesce(t.email, 'phone:' || t.phone, 'mobile:' || t.mobile))
    imp.client_id, t.email, t.first_name, t.last_name, t.customer_reference, t.phone, t.previous_service, t.previous_category,
    t.customer_type, t.last_purchase_date, t.notes, coalesce(t.additional_fields, '{}'),
    case when t.eligibility_status in ('unknown', 'pending_review', 'consent_recorded', 'soft_opt_in_recorded', 'ineligible')
         then t.eligibility_status::public.nrr_eligibility_status else 'unknown' end,
    case when t.permission_basis in ('not_recorded', 'consent', 'soft_opt_in') then t.permission_basis::public.nrr_permission_basis
         else 'not_recorded' end,
    t.consent_date, t.consent_source, t.evidence_reference, t.marketing_preference, t.opt_out_exercised,
    t.last_marketing_contact_at, t.last_campaign_reference, imp.id, imp.id, t.row_number,
    t.mobile,
    case when t.sms_opt_out then 'ineligible'
         when t.sms_eligibility_status = 'consent_recorded' and t.sms_consent_date is null and t.sms_consent_source is null then 'pending_review'
         when t.sms_eligibility_status = 'consent_recorded' and nrr_private.contact_sms_number(t.mobile, t.phone) is null then 'pending_review'
         else t.sms_eligibility_status end,
    t.sms_consent_date, t.sms_consent_source, t.postcode, t.last_completed_service, t.last_service_date, t.next_service_due,
    t.historical_value_pence, t.quote_refs[1:20]
  from unnest(v_rows) t
  where t.existing_id is null and (t.email is not null or t.phone is not null or t.mobile is not null)
  order by coalesce(t.email, 'phone:' || t.phone, 'mobile:' || t.mobile), t.row_number;
  get diagnostics v_created = row_count;

  -- Opt-outs in the file become suppressions. Existing suppressions are never removed.
  insert into public.nrr_contact_suppressions (client_id, email, reason, source, import_id, notes)
  select distinct on (t.email) imp.client_id, t.email, t.suppress_reason::public.nrr_suppression_reason,
         'import', imp.id, 'Opt-out recorded in the imported file.'
  from unnest(v_rows) t
  where t.suppress_reason in ('unsubscribed', 'marketing_objection') and t.email is not null
  order by t.email, t.row_number
  on conflict (client_id, email) where lifted_at is null do nothing;
  get diagnostics v_suppressed = row_count;

  -- SMS opt-outs: an SMS suppression for the customer's SMS number (also for existing customers).
  insert into public.nrr_contact_suppressions (client_id, channel, phone_e164, reason, source, import_id, notes)
  select distinct on (n.num) imp.client_id, 'sms', n.num, 'unsubscribed', 'import', imp.id, 'SMS opt-out recorded in the imported file.'
  from (select nrr_private.contact_sms_number(t.mobile, t.phone) num, t.row_number from unnest(v_rows) t where t.sms_opt_out) n
  where n.num is not null
  order by n.num, n.row_number
  on conflict (client_id, phone_e164) where lifted_at is null and phone_e164 is not null do nothing;
  get diagnostics v_sms_suppressed = row_count;

  -- Quotation references become outstanding quotations (amount unknown = null).
  insert into public.nrr_quotations (client_id, contact_id, reference, source, created_by)
  select distinct on (q.ref) imp.client_id, c.id, q.ref, 'import', auth.uid()
  from (select r.* from unnest(v_rows) r where cardinality(r.quote_refs) > 0) t
  cross join lateral unnest(t.quote_refs[1:20]) q(ref)
  -- The customer is matched as it stands now (after this import's customers were created), as
  -- before; only rows that carry quotation references are looked up, once each, by index
  -- ("offset 0" keeps the planner from matching every staged row before filtering).
  cross join lateral (select coalesce(
    nrr_private.import_match_contact(imp.client_id, t.email, t.phone, t.mobile, t.customer_reference),
    (select c2.id from public.nrr_contacts c2 where c2.client_id = imp.client_id and c2.first_import_id = imp.id and c2.first_import_row = t.row_number)) as id
    offset 0) m
  left join public.nrr_contacts c on c.client_id = imp.client_id and c.id = m.id
  order by q.ref, t.row_number
  on conflict (client_id, reference) do nothing;
  get diagnostics v_quotes = row_count;

  perform set_config('nrr.import_counters', 'on', true);
  update public.nrr_contact_imports set
    created_count = v_created,
    updated_count = v_updated,
    existing_skipped_count = v_existing - v_updated,
    suppressions_added = v_suppressed + v_sms_suppressed,
    status = 'completed'
  where id = imp.id;
  perform set_config('nrr.import_counters', 'off', true);

  return jsonb_build_object('created', v_created, 'updated', v_updated, 'skipped_existing', v_existing - v_updated,
    'suppressions_added', v_suppressed, 'sms_suppressions_added', v_sms_suppressed, 'quotations_added', v_quotes);
end;
$$;
-- Privileges are unchanged by create or replace (authenticated may execute; anon may not).

/** Stage up to 500 validated rows for an in-progress import. Nothing is written to contacts. (Unchanged except the count.) */
create or replace function public.nrr_stage_import_rows(p_import_id uuid, p_rows jsonb)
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
  v_total := nrr_private.import_staged_count(imp.id, imp.client_id);
  if v_total > 10000 then raise exception 'Too many rows for one import' using errcode = '22023'; end if;
  return v_total;
end;
$$;
