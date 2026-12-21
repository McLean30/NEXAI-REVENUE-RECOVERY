-- =============================================================================
-- Database Opportunity Audit: prospect audits, revenue scenarios and the
-- branded audit report (Stage 4 Build 2, part 2 of 2)
--
-- STATUS: prepared and tested locally only. NOT applied to any shared database.
--
--   * nrr_prospect_audits       owner/admin-only temporary audits of a PROSPECT's
--                               customer list (or aggregate figures). Isolated from
--                               customers, segments, campaigns, Atlas and Make.
--   * nrr_prospect_rows         minimal derived fields per row; contact details are
--                               kept ONLY if the admin opts in for a later conversion
--   * nrr_prospect_audit_log    creation / viewing / export / deletion — no content,
--                               and it survives the audit's deletion
--   * nrr_revenue_scenarios     editable conservative / moderate / optimistic
--                               projections (illustrative, never posted to a ledger)
--   * nrr_reports kind 'database_audit' reuses the Build 1 approval and PDF flow
--
-- Processing authority must be confirmed. Importing grants no marketing permission:
-- converted records start unverified and go through ordinary eligibility review.
-- ROLLBACK: supabase/rollbacks/20261221130000_nrr_prospect_audits.rollback.sql
-- =============================================================================

create table public.nrr_prospect_audits (
  id                     uuid primary key default gen_random_uuid(),
  label                  text not null check (char_length(btrim(label)) between 2 and 120),
  trade                  text check (trade in ('heating', 'plumbing', 'electrical', 'other')),
  input_kind             text not null default 'records' check (input_kind in ('records', 'aggregate')),
  authority_statement    text not null check (char_length(btrim(authority_statement)) between 10 and 1000),
  authority_confirmed_by uuid not null,
  authority_confirmed_at timestamptz not null default now(),
  retain_contact_details boolean not null default false,
  expires_at             timestamptz not null,
  status                 text not null default 'draft' check (status in ('draft', 'analysed', 'converted')),
  aggregate_inputs       jsonb check (aggregate_inputs is null or jsonb_typeof(aggregate_inputs) = 'object'),
  summary                jsonb check (summary is null or jsonb_typeof(summary) = 'object'),
  analysed_at            timestamptz,
  converted_client_id    uuid references public.nrr_clients (id) on delete set null,
  converted_at           timestamptz,
  created_by             uuid not null,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  constraint nrr_prospect_expiry check (expires_at > created_at and expires_at <= created_at + interval '91 days')
);
create index nrr_prospect_audits_expiry_idx on public.nrr_prospect_audits (expires_at);
comment on table public.nrr_prospect_audits is 'Temporary prospect audits. Never linked to customers, campaigns, AI or Make. Deleted at expires_at.';

create table public.nrr_prospect_rows (
  audit_id        uuid not null references public.nrr_prospect_audits (id) on delete cascade,
  row_number      int not null check (row_number >= 1),
  identity_hash   text check (identity_hash ~ '^[0-9a-f]{64}$'),
  has_name        boolean not null,
  email_valid     boolean not null,
  email_present   boolean not null,
  mobile_valid    boolean not null,
  postcode_outward text check (char_length(postcode_outward) <= 8),
  last_date       date,
  value_pence     bigint check (value_pence is null or value_pence >= 0),
  service         text check (char_length(service) <= 120),
  duplicate       boolean not null default false,
  issues          text[] not null default '{}',
  -- Only when retain_contact_details (for an approved conversion); otherwise null.
  first_name      text check (char_length(first_name) <= 100),
  last_name       text check (char_length(last_name) <= 100),
  email           text check (char_length(email) <= 254),
  mobile_e164     text check (mobile_e164 is null or mobile_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  postcode        text check (char_length(postcode) <= 12),
  primary key (audit_id, row_number)
);
create index nrr_prospect_rows_identity_idx on public.nrr_prospect_rows (audit_id, identity_hash);

create table public.nrr_prospect_audit_log (
  id          bigint generated always as identity primary key,
  audit_id    uuid not null,  -- no foreign key: the log outlives the audit
  action      text not null check (action in ('created', 'rows_added', 'analysed', 'viewed', 'presented', 'exported', 'deleted', 'expired', 'converted')),
  details     jsonb not null default '{}' check (jsonb_typeof(details) = 'object'),
  actor_id    uuid,
  occurred_at timestamptz not null default now()
);
create index nrr_prospect_audit_log_audit_idx on public.nrr_prospect_audit_log (audit_id, occurred_at desc);
create trigger nrr_prospect_audit_log_ro before update or delete on public.nrr_prospect_audit_log for each row execute function nrr_private.append_only();

create table public.nrr_revenue_scenarios (
  id                 uuid primary key default gen_random_uuid(),
  client_id          uuid references public.nrr_clients (id) on delete cascade,
  prospect_audit_id  uuid references public.nrr_prospect_audits (id) on delete cascade,
  name               text not null check (char_length(btrim(name)) between 2 and 80),
  kind               text not null check (kind in ('conservative', 'moderate', 'optimistic', 'custom')),
  inputs             jsonb not null check (jsonb_typeof(inputs) = 'object'),
  results            jsonb not null check (jsonb_typeof(results) = 'object'),
  include_in_report  boolean not null default false,
  created_by         uuid,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  constraint nrr_scenarios_owner check ((client_id is null) <> (prospect_audit_id is null))
);
create index nrr_revenue_scenarios_client_idx on public.nrr_revenue_scenarios (client_id) where client_id is not null;
create index nrr_revenue_scenarios_prospect_idx on public.nrr_revenue_scenarios (prospect_audit_id) where prospect_audit_id is not null;
comment on table public.nrr_revenue_scenarios is 'Illustrative projections. Never revenue, never posted to the payments or commission ledgers.';

-- -----------------------------------------------------------------------------
-- Revenue potential calculator (mirrored in src/lib/customer-intelligence/scenario.ts)
-- -----------------------------------------------------------------------------
/**
 * Rates (basis points) apply one after another to the ELIGIBLE audience, and
 * each step is rounded DOWN to whole people so a projection never overstates:
 *   responses = floor(eligible × response) ; qualified = floor(responses × qualification)
 *   paying_jobs = floor(qualified × conversion)
 *   gross = paying_jobs × average job value ; refunds = gross × refund rate (half up)
 *   net = gross − refunds ; commission = net × commission rate (half up)
 *   costs_total = commission + running costs + campaign costs
 *   client_revenue_after_fees = net − costs_total
 *   return_multiple = net ÷ costs_total (2 dp; null when costs_total = 0)
 * Missing or invalid inputs produce no figures (never a guess).
 */
create function nrr_private.calc_scenario(p jsonb) returns jsonb language plpgsql immutable set search_path = '' as $$
declare
  k text; missing text[] := '{}'; invalid text[] := '{}';
  db bigint; elig bigint; r_resp int; r_qual int; r_conv int; r_ref int; r_comm int; avg_v bigint; run_c bigint; camp_c bigint;
  responses bigint; qualified bigint; jobs bigint; gross bigint; refunds bigint; net bigint; comm bigint; costs bigint;
begin
  foreach k in array array['eligible_audience', 'response_rate_bps', 'qualification_rate_bps', 'conversion_rate_bps', 'average_job_value_pence'] loop
    if p ->> k is null or btrim(p ->> k) = '' then missing := missing || k; end if;
  end loop;
  foreach k in array array['database_size', 'eligible_audience', 'response_rate_bps', 'qualification_rate_bps', 'conversion_rate_bps', 'refund_rate_bps',
                           'commission_bps', 'average_job_value_pence', 'running_costs_pence', 'campaign_costs_pence'] loop
    if p ->> k is not null and btrim(p ->> k) <> '' and (jsonb_typeof(p -> k) <> 'number' or (p ->> k)::numeric < 0 or (p ->> k)::numeric <> trunc((p ->> k)::numeric)) then
      invalid := invalid || k;
    end if;
  end loop;
  if cardinality(invalid) = 0 then
    foreach k in array array['response_rate_bps', 'qualification_rate_bps', 'conversion_rate_bps', 'refund_rate_bps', 'commission_bps'] loop
      if (p ->> k)::numeric > 10000 then invalid := invalid || k; end if;
    end loop;
    if (p ->> 'database_size') is not null and (p ->> 'eligible_audience') is not null and (p ->> 'eligible_audience')::numeric > (p ->> 'database_size')::numeric then
      invalid := invalid || 'eligible_audience'::text;
    end if;
  end if;
  if cardinality(missing) > 0 or cardinality(invalid) > 0 then
    return jsonb_build_object('ok', false, 'missing', to_jsonb(missing), 'invalid', to_jsonb(invalid), 'illustrative', true);
  end if;
  db := (p ->> 'database_size')::bigint; elig := (p ->> 'eligible_audience')::bigint;
  r_resp := (p ->> 'response_rate_bps')::int; r_qual := (p ->> 'qualification_rate_bps')::int; r_conv := (p ->> 'conversion_rate_bps')::int;
  r_ref := coalesce((p ->> 'refund_rate_bps')::int, 0); r_comm := coalesce((p ->> 'commission_bps')::int, 0);
  avg_v := (p ->> 'average_job_value_pence')::bigint; run_c := coalesce((p ->> 'running_costs_pence')::bigint, 0); camp_c := coalesce((p ->> 'campaign_costs_pence')::bigint, 0);
  responses := (elig * r_resp) / 10000;
  qualified := (responses * r_qual) / 10000;
  jobs := (qualified * r_conv) / 10000;
  gross := jobs * avg_v;
  refunds := nrr_private.pct_of(gross, r_ref);
  net := gross - refunds;
  comm := nrr_private.pct_of(net, r_comm);
  costs := comm + run_c + camp_c;
  return jsonb_build_object('ok', true, 'illustrative', true,
    'database_size', db, 'eligible_audience', elig, 'responses', responses, 'qualified_leads', qualified, 'paying_jobs', jobs,
    'gross_revenue_pence', gross, 'refunds_pence', refunds, 'net_revenue_pence', net, 'commission_pence', comm,
    'running_costs_pence', run_c, 'campaign_costs_pence', camp_c, 'costs_total_pence', costs,
    'client_revenue_after_fees_pence', net - costs,
    'return_multiple', case when costs = 0 then null else round(net::numeric / costs, 2) end,
    'roi_percent', case when costs = 0 then null else round(100 * (net - costs)::numeric / costs, 1) end);
end;
$$;

create function public.nrr_scenario_calculate(p_inputs jsonb) returns jsonb language sql immutable set search_path = '' as $$
  select nrr_private.calc_scenario(p_inputs);
$$;

create function public.nrr_scenario_save(p_id uuid, p_client_id uuid, p_prospect_audit_id uuid, p_name text, p_kind text, p_inputs jsonb, p_include boolean)
returns public.nrr_revenue_scenarios language plpgsql volatile security definer set search_path = '' as $$
declare r public.nrr_revenue_scenarios; res jsonb;
begin
  if (p_client_id is null) = (p_prospect_audit_id is null) then raise exception 'A scenario belongs to one client or one prospect audit' using errcode = '22023'; end if;
  if p_client_id is not null and not nrr_private.can_manage_client(p_client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
  if p_prospect_audit_id is not null and not nrr_private.is_admin() then raise exception 'Owner/admin only' using errcode = '42501'; end if;
  res := nrr_private.calc_scenario(p_inputs);
  if not (res ->> 'ok')::boolean then raise exception 'Check the scenario inputs: %', concat_ws(', ', res ->> 'missing', res ->> 'invalid') using errcode = '22023'; end if;
  if p_id is null then
    insert into public.nrr_revenue_scenarios (client_id, prospect_audit_id, name, kind, inputs, results, include_in_report, created_by)
    values (p_client_id, p_prospect_audit_id, btrim(p_name), p_kind, p_inputs, res, coalesce(p_include, false), auth.uid()) returning * into r;
  else
    update public.nrr_revenue_scenarios set name = btrim(p_name), kind = p_kind, inputs = p_inputs, results = res, include_in_report = coalesce(p_include, false), updated_at = now()
    where id = p_id and client_id is not distinct from p_client_id and prospect_audit_id is not distinct from p_prospect_audit_id returning * into r;
    if r.id is null then raise exception 'Scenario not found' using errcode = 'P0002'; end if;
  end if;
  if p_client_id is not null then
    perform nrr_private.audit(p_client_id, 'scenario', r.id::text, 'scenario_saved', format('Scenario "%s" saved (illustrative).', r.name), '{}'::jsonb);
  end if;
  return r;
end;
$$;

create function public.nrr_scenario_delete(p_id uuid) returns void language plpgsql volatile security definer set search_path = '' as $$
declare r public.nrr_revenue_scenarios;
begin
  select * into r from public.nrr_revenue_scenarios where id = p_id;
  if r.id is null then raise exception 'Scenario not found' using errcode = 'P0002'; end if;
  if (r.client_id is not null and not nrr_private.can_manage_client(r.client_id)) or (r.prospect_audit_id is not null and not nrr_private.is_admin()) then
    raise exception 'Not permitted' using errcode = '42501';
  end if;
  delete from public.nrr_revenue_scenarios where id = p_id;
end;
$$;

-- -----------------------------------------------------------------------------
-- Prospect audits (owner/admin only)
-- -----------------------------------------------------------------------------
create function nrr_private.prospect_log(p_audit uuid, p_action text, p_details jsonb default '{}') returns void
language sql volatile security definer set search_path = '' as $$
  insert into public.nrr_prospect_audit_log (audit_id, action, details, actor_id) values (p_audit, p_action, coalesce(p_details, '{}'), auth.uid());
$$;

/** Permanently delete expired prospect audits (and their rows and scenarios). */
create function nrr_private.prospect_cleanup() returns int language plpgsql volatile security definer set search_path = '' as $$
declare a record; n int := 0;
begin
  for a in select id from public.nrr_prospect_audits where expires_at <= now() for update skip locked loop
    insert into public.nrr_prospect_audit_log (audit_id, action, details) values (a.id, 'expired', jsonb_build_object('rows', (select count(*) from public.nrr_prospect_rows where audit_id = a.id)));
    delete from public.nrr_prospect_audits where id = a.id;
    n := n + 1;
  end loop;
  return n;
end;
$$;

create function public.nrr_prospect_audit_create(p_label text, p_trade text, p_input_kind text, p_authority_statement text, p_confirm_authority boolean,
  p_retain_contact_details boolean, p_expiry_days int)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare v_id uuid;
begin
  if not nrr_private.is_admin() then raise exception 'Only an owner or admin can run prospect audits' using errcode = '42501'; end if;
  if p_confirm_authority is not true then raise exception 'Confirm you have authority to process this data' using errcode = '22023'; end if;
  if p_expiry_days is null or p_expiry_days < 1 or p_expiry_days > 90 then raise exception 'Choose an expiry of 1 to 90 days' using errcode = '22023'; end if;
  perform nrr_private.prospect_cleanup();
  insert into public.nrr_prospect_audits (label, trade, input_kind, authority_statement, authority_confirmed_by, retain_contact_details, expires_at, created_by)
  values (btrim(p_label), p_trade, coalesce(p_input_kind, 'records'), btrim(p_authority_statement), auth.uid(), coalesce(p_retain_contact_details, false),
          now() + make_interval(days => p_expiry_days), auth.uid())
  returning id into v_id;
  perform nrr_private.prospect_log(v_id, 'created', jsonb_build_object('input_kind', coalesce(p_input_kind, 'records'), 'retain_contact_details', coalesce(p_retain_contact_details, false), 'expiry_days', p_expiry_days));
  return v_id;
end;
$$;

/**
 * Add mapped rows (max 2,000 per call, 20,000 per audit). The server derives the
 * minimal fields; names, emails, mobiles and full postcodes are discarded unless
 * the audit opted in to keep them for a conversion. Identity is a salted hash.
 */
create function public.nrr_prospect_audit_add_rows(p_audit_id uuid, p_rows jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare a public.nrr_prospect_audits; n int; total int;
begin
  if not nrr_private.is_admin() then raise exception 'Owner/admin only' using errcode = '42501'; end if;
  select * into a from public.nrr_prospect_audits where id = p_audit_id for update;
  if a.id is null or a.expires_at <= now() then raise exception 'Prospect audit not found or expired' using errcode = 'P0002'; end if;
  if a.input_kind <> 'records' or a.status = 'converted' then raise exception 'This audit does not take rows' using errcode = 'P0001'; end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 or jsonb_array_length(p_rows) > 2000 then raise exception 'Send 1 to 2,000 rows at a time' using errcode = '22023'; end if;
  select count(*) into total from public.nrr_prospect_rows where audit_id = a.id;
  if total + jsonb_array_length(p_rows) > 20000 then raise exception 'A prospect audit holds at most 20,000 rows' using errcode = '22023'; end if;
  with src as (
    select (r ->> 'row_number')::int rn,
      nullif(btrim(r ->> 'first_name'), '') fn, nullif(btrim(r ->> 'last_name'), '') ln,
      lower(nullif(btrim(r ->> 'email'), '')) em,
      nullif(regexp_replace(coalesce(r ->> 'mobile', ''), '[^0-9+]', '', 'g'), '') mob_raw,
      upper(nullif(btrim(r ->> 'postcode'), '')) pc,
      case when (r ->> 'last_date') ~ '^\d{4}-\d{2}-\d{2}$' then (r ->> 'last_date')::date end ld,
      case when (r ->> 'value_pence') ~ '^\d{1,12}$' then (r ->> 'value_pence')::bigint end vp,
      left(nullif(btrim(r ->> 'service'), ''), 120) svc,
      (r ->> 'last_date') is not null and not ((r ->> 'last_date') ~ '^\d{4}-\d{2}-\d{2}$') bad_date,
      (r ->> 'value_pence') is not null and not ((r ->> 'value_pence') ~ '^\d{1,12}$') bad_value
    from jsonb_array_elements(p_rows) r
  ),
  norm as (
    select s.*, case when s.mob_raw ~ '^07\d{9}$' then '+44' || substr(s.mob_raw, 2) when s.mob_raw ~ '^\+447\d{9}$' then s.mob_raw when s.mob_raw ~ '^447\d{9}$' then '+' || s.mob_raw end mob,
      (s.em is not null and s.em ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$') em_ok
    from src s where s.rn is not null and s.rn >= 1
  )
  insert into public.nrr_prospect_rows (audit_id, row_number, identity_hash, has_name, email_valid, email_present, mobile_valid, postcode_outward, last_date, value_pence, service, issues,
    first_name, last_name, email, mobile_e164, postcode)
  select a.id, n.rn,
    case when n.em_ok or n.mob is not null then encode(sha256(convert_to(a.id::text || ':' || coalesce(case when n.em_ok then n.em end, n.mob), 'UTF8')), 'hex') end,
    (n.fn is not null or n.ln is not null), n.em_ok, n.em is not null, n.mob is not null, nrr_private.outward(n.pc),
    case when n.ld <= current_date then n.ld end, n.vp, n.svc,
    array_remove(array[case when n.em is not null and not n.em_ok then 'invalid_email' end, case when n.mob_raw is not null and n.mob is null then 'invalid_mobile' end,
      case when n.bad_date or n.ld > current_date then 'invalid_date' end, case when n.bad_value then 'invalid_value' end,
      case when n.fn is null and n.ln is null then 'missing_name' end], null),
    case when a.retain_contact_details then left(n.fn, 100) end, case when a.retain_contact_details then left(n.ln, 100) end,
    case when a.retain_contact_details and n.em_ok then left(n.em, 254) end, case when a.retain_contact_details then n.mob end,
    case when a.retain_contact_details then left(n.pc, 12) end
  from norm n
  on conflict (audit_id, row_number) do nothing;
  get diagnostics n = row_count;
  perform nrr_private.prospect_log(a.id, 'rows_added', jsonb_build_object('rows', n));
  return jsonb_build_object('added', n, 'skipped', jsonb_array_length(p_rows) - n, 'total', total + n);
end;
$$;

/** Aggregate-only input (no records): totals the prospect is willing to share. */
create function public.nrr_prospect_audit_set_aggregate(p_audit_id uuid, p_inputs jsonb)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare k text;
begin
  if not nrr_private.is_admin() then raise exception 'Owner/admin only' using errcode = '42501'; end if;
  for k in select jsonb_object_keys(p_inputs) loop
    if k not in ('total', 'with_email', 'with_mobile', 'with_both', 'with_postcode', 'with_history', 'active_12m', 'dormant_12_24m', 'dormant_24m_plus',
                 'duplicates', 'repeat_customers', 'value_known', 'average_value_pence', 'outstanding_quotes', 'outstanding_quote_value_pence')
       or jsonb_typeof(p_inputs -> k) <> 'number' or (p_inputs ->> k)::numeric < 0 then
      raise exception 'Unknown or invalid figure: %', k using errcode = '22023';
    end if;
  end loop;
  update public.nrr_prospect_audits set aggregate_inputs = p_inputs, updated_at = now()
  where id = p_audit_id and input_kind = 'aggregate' and expires_at > now();
  if not found then raise exception 'Prospect audit not found or expired' using errcode = 'P0002'; end if;
end;
$$;

/**
 * Analyse a prospect audit. Same measures and health weights as the customer
 * audit, except eligibility, which can't be known for a prospect (no consent
 * evidence): its 20 points are left out and the score is out of the other 80,
 * rescaled to 0–100 and labelled accordingly.
 */
create function public.nrr_prospect_analyse(p_audit_id uuid, p_dormant_months int default 12)
returns jsonb language plpgsql volatile security definer set search_path = '' set jit = off as $$
declare a public.nrr_prospect_audits; m jsonb; ag jsonb; today date := (now() at time zone 'Europe/London')::date; c jsonb; score numeric; v_res jsonb;
  t numeric; contact numeric; complete numeric; hist numeric; dup numeric; fresh numeric;
begin
  if not nrr_private.is_admin() then raise exception 'Owner/admin only' using errcode = '42501'; end if;
  select * into a from public.nrr_prospect_audits where id = p_audit_id for update;
  if a.id is null or a.expires_at <= now() then raise exception 'Prospect audit not found or expired' using errcode = 'P0002'; end if;
  if p_dormant_months is null or p_dormant_months < 1 or p_dormant_months > 120 then raise exception 'Dormancy must be 1 to 120 months' using errcode = '22023'; end if;
  -- Duplicates: rows sharing an identity hash (first occurrence kept).
  update public.nrr_prospect_rows r set duplicate = x.rn > 1
  from (select audit_id, row_number, row_number() over (partition by identity_hash order by row_number) rn from public.nrr_prospect_rows where audit_id = a.id and identity_hash is not null) x
  where r.audit_id = x.audit_id and r.row_number = x.row_number and r.duplicate is distinct from (x.rn > 1);
  if a.input_kind = 'records' then
    select jsonb_build_object(
      'total', count(*), 'unique', count(*) filter (where not duplicate), 'duplicates', count(*) filter (where duplicate),
      'missing_name', count(*) filter (where not has_name), 'missing_email', count(*) filter (where not email_present),
      'invalid_email', count(*) filter (where email_present and not email_valid), 'with_email', count(*) filter (where email_valid),
      'with_mobile', count(*) filter (where mobile_valid), 'with_both', count(*) filter (where email_valid and mobile_valid),
      'with_neither', count(*) filter (where not email_valid and not mobile_valid), 'with_postcode', count(*) filter (where postcode_outward is not null),
      'with_history', count(*) filter (where last_date is not null),
      'active_12m', count(*) filter (where last_date is not null and nrr_private.months_between(last_date, today) < 12),
      'dormant', count(*) filter (where last_date is not null and nrr_private.months_between(last_date, today) >= p_dormant_months),
      'dormant_12_24m', count(*) filter (where nrr_private.months_between(last_date, today) >= 12 and nrr_private.months_between(last_date, today) < 24),
      'dormant_24m_plus', count(*) filter (where nrr_private.months_between(last_date, today) >= 24),
      'history_unknown', count(*) filter (where last_date is null),
      'value_known', count(*) filter (where value_pence is not null), 'value_total_pence', sum(value_pence), 'average_value_pence', round(avg(value_pence)),
      'dormant_value_pence', sum(value_pence) filter (where nrr_private.months_between(last_date, today) >= p_dormant_months),
      'issues', (select coalesce(jsonb_object_agg(i, n), '{}') from (select unnest(issues) i, count(*) n from public.nrr_prospect_rows where audit_id = a.id group by 1) z),
      'services', (select coalesce(jsonb_agg(jsonb_build_object('service', service, 'count', n) order by n desc), '[]') from (
          select service, count(*) n from public.nrr_prospect_rows where audit_id = a.id and service is not null group by 1 order by 2 desc limit 10) z),
      'geography', (select coalesce(jsonb_agg(jsonb_build_object('area', area, 'count', n) order by n desc), '[]') from (
          select coalesce(postcode_outward, 'Unknown') area, count(*) n from public.nrr_prospect_rows where audit_id = a.id group by 1 order by 2 desc limit 12) z)
    ) into m from public.nrr_prospect_rows where audit_id = a.id;
  else
    ag := coalesce(a.aggregate_inputs, '{}');
    m := ag || jsonb_build_object('unique', (ag ->> 'total')::bigint - coalesce((ag ->> 'duplicates')::bigint, 0),
      'with_neither', case when ag ? 'with_email' and ag ? 'with_mobile' and ag ? 'with_both' and ag ? 'total'
                           then (ag ->> 'total')::bigint - (ag ->> 'with_email')::bigint - (ag ->> 'with_mobile')::bigint + (ag ->> 'with_both')::bigint end,
      'dormant', coalesce((ag ->> 'dormant_12_24m')::bigint, 0) + coalesce((ag ->> 'dormant_24m_plus')::bigint, 0),
      'history_unknown', case when ag ? 'with_history' then (ag ->> 'total')::bigint - (ag ->> 'with_history')::bigint end);
  end if;
  t := nullif((m ->> 'total')::numeric, 0);
  if t is null then
    c := '[]'; score := null;
  else
    contact := case when m ? 'with_neither' and m ->> 'with_neither' is not null then (t - (m ->> 'with_neither')::numeric) / t end;
    complete := case when a.input_kind = 'records' then
      ((t - (m ->> 'missing_name')::numeric) + (m ->> 'with_postcode')::numeric + (t - (m ->> 'with_neither')::numeric) + (m ->> 'with_history')::numeric) / (4 * t) end;
    hist := case when m ->> 'with_history' is not null then (m ->> 'with_history')::numeric / t end;
    dup := case when m ->> 'duplicates' is not null then 1 - (m ->> 'duplicates')::numeric / t end;
    fresh := case when coalesce((m ->> 'with_history')::numeric, 0) > 0 then 1 - coalesce((m ->> 'dormant_24m_plus')::numeric, 0) / (m ->> 'with_history')::numeric end;
    c := jsonb_build_array(
      jsonb_build_object('key', 'contactability', 'weight', 25, 'value', round(contact, 3), 'explain', 'Records with a valid email or UK mobile.'),
      jsonb_build_object('key', 'eligibility', 'weight', 20, 'value', null, 'explain', 'Not assessed: consent for a prospect''s customers is unknown. Importing grants no marketing permission.'),
      jsonb_build_object('key', 'completeness', 'weight', 20, 'value', round(complete, 3), 'explain', 'Name, postcode, a contact channel and a last purchase date.'),
      jsonb_build_object('key', 'history', 'weight', 15, 'value', round(hist, 3), 'explain', 'Records with a last purchase or service date.'),
      jsonb_build_object('key', 'duplicates', 'weight', 10, 'value', round(dup, 3), 'explain', 'Records that are not repeats of another.'),
      jsonb_build_object('key', 'freshness', 'weight', 10, 'value', round(fresh, 3), 'explain', 'Records with known history active within 24 months. Unknown history is not counted as inactive.'));
    select case when sum((x ->> 'weight')::numeric) filter (where x ->> 'value' is not null) > 0
      then round(100 * sum((x ->> 'weight')::numeric * (x ->> 'value')::numeric) filter (where x ->> 'value' is not null)
                 / sum((x ->> 'weight')::numeric) filter (where x ->> 'value' is not null)) end
    into score from jsonb_array_elements(c) x;
  end if;
  v_res := jsonb_build_object('measures', m, 'health', jsonb_build_object('score', score, 'components', c,
    'note', 'Score out of the components that could be assessed (eligibility excluded), rescaled to 0–100.'),
    'dormant_months', p_dormant_months, 'generated_at', now(), 'input_kind', a.input_kind);
  update public.nrr_prospect_audits set summary = v_res, status = case when status = 'converted' then status else 'analysed' end, analysed_at = now(), updated_at = now() where id = a.id;
  perform nrr_private.prospect_log(a.id, 'analysed', jsonb_build_object('rows', m -> 'total'));
  return v_res;
end;
$$;

/** Record viewing, presenting or exporting (no content is stored). */
create function public.nrr_prospect_audit_log_event(p_audit_id uuid, p_action text)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  if not nrr_private.is_admin() then raise exception 'Owner/admin only' using errcode = '42501'; end if;
  if p_action not in ('viewed', 'presented', 'exported') then raise exception 'Unknown action' using errcode = '22023'; end if;
  if not exists (select 1 from public.nrr_prospect_audits where id = p_audit_id and expires_at > now()) then raise exception 'Prospect audit not found or expired' using errcode = 'P0002'; end if;
  perform nrr_private.prospect_log(p_audit_id, p_action);
end;
$$;

/** Immediate, permanent deletion (rows and scenarios cascade). Only the content-free log remains. */
create function public.nrr_prospect_audit_delete(p_audit_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare n int;
begin
  if not nrr_private.is_admin() then raise exception 'Owner/admin only' using errcode = '42501'; end if;
  select count(*) into n from public.nrr_prospect_rows where audit_id = p_audit_id;
  delete from public.nrr_prospect_audits where id = p_audit_id;
  if not found then raise exception 'Prospect audit not found' using errcode = 'P0002'; end if;
  perform nrr_private.prospect_log(p_audit_id, 'deleted', jsonb_build_object('rows', n));
  return jsonb_build_object('deleted', true, 'rows', n);
end;
$$;

/**
 * Convert a prospect audit into customers of an existing client. Requires an
 * explicit confirmation, retained contact details and a client. Every record
 * starts UNVERIFIED for email and SMS: ordinary eligibility review applies.
 * Repeats and existing customers (same email) are skipped. Raw details are
 * then removed from the audit.
 */
create function public.nrr_prospect_audit_convert(p_audit_id uuid, p_client_id uuid, p_confirm boolean)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare a public.nrr_prospect_audits; n int; skipped int;
begin
  if not nrr_private.is_admin() then raise exception 'Owner/admin only' using errcode = '42501'; end if;
  if p_confirm is not true then raise exception 'Confirm the conversion' using errcode = '22023'; end if;
  select * into a from public.nrr_prospect_audits where id = p_audit_id for update;
  if a.id is null or a.expires_at <= now() then raise exception 'Prospect audit not found or expired' using errcode = 'P0002'; end if;
  if a.status = 'converted' then raise exception 'Already converted' using errcode = 'P0001'; end if;
  if not a.retain_contact_details then raise exception 'This audit did not keep contact details, so it can''t be converted' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.nrr_clients where id = p_client_id and status <> 'archived') then raise exception 'Choose an active client' using errcode = '22023'; end if;
  insert into public.nrr_contacts (client_id, email, mobile_e164, first_name, last_name, postcode, previous_service, last_purchase_date, historical_value_pence)
  select p_client_id, r.email, r.mobile_e164, r.first_name, r.last_name, r.postcode, r.service, r.last_date, r.value_pence
  from public.nrr_prospect_rows r
  where r.audit_id = a.id and not r.duplicate and (r.email is not null or r.mobile_e164 is not null)
    and not exists (select 1 from public.nrr_contacts k where k.client_id = p_client_id and ((r.email is not null and lower(k.email) = r.email)
                    or (r.mobile_e164 is not null and k.mobile_e164 = r.mobile_e164)))
  on conflict do nothing;
  get diagnostics n = row_count;
  select count(*) - n into skipped from public.nrr_prospect_rows where audit_id = a.id;
  update public.nrr_prospect_rows set first_name = null, last_name = null, email = null, mobile_e164 = null, postcode = null where audit_id = a.id;
  update public.nrr_prospect_audits set status = 'converted', converted_client_id = p_client_id, converted_at = now(), retain_contact_details = false, updated_at = now() where id = a.id;
  perform nrr_private.prospect_log(a.id, 'converted', jsonb_build_object('client_id', p_client_id, 'created', n, 'skipped', skipped));
  perform nrr_private.audit(p_client_id, 'prospect_audit', a.id::text, 'prospect_converted',
    format('%s customers added from a prospect audit (all unverified; eligibility review required).', n), jsonb_build_object('created', n, 'skipped', skipped));
  return jsonb_build_object('created', n, 'skipped', skipped, 'eligibility', 'unverified');
end;
$$;

-- -----------------------------------------------------------------------------
-- Branded audit report (Build 1 approval and PDF flow)
-- -----------------------------------------------------------------------------
alter table public.nrr_reports drop constraint nrr_reports_kind_check;
alter table public.nrr_reports add constraint nrr_reports_kind_check check (kind in ('monthly', 'weekly', 'quarterly', 'annual', 'custom', 'campaign', 'quotation', 'appointment',
  'revenue', 'commission_statement', 'reconciliation', 'internal', 'database_audit'));

-- The generic generator builds performance snapshots; audit reports have their own.
do $$
declare src text;
begin
  select pg_get_functiondef('public.nrr_generate_report(uuid, text, date, date)'::regprocedure) into src;
  if position('if not nrr_private.can_report_on(p_client_id) then' in src) = 0 then raise exception 'nrr_generate_report has changed; update this migration'; end if;
  execute replace(src, 'if not nrr_private.can_report_on(p_client_id) then',
    'if p_kind = ''database_audit'' then raise exception ''Generate audit reports from the Database Audit page'' using errcode = ''22023''; end if;
  if not nrr_private.can_report_on(p_client_id) then');
end;
$$;

/**
 * Snapshot for a client's Database Opportunity Audit report. Aggregates only:
 * no individual customers, other clients, internal notes or operating costs.
 * Commission terms only when an owner/admin explicitly includes them.
 */
create function public.nrr_build_audit_report_snapshot(p_client_id uuid, p_include_commission boolean default false)
returns jsonb language plpgsql stable security definer set search_path = '' set jit = off as $$
declare cl public.nrr_clients; au jsonb; ov jsonb; v_res jsonb; incl boolean := coalesce(p_include_commission, false) and nrr_private.is_admin();
begin
  if not nrr_private.can_report_on(p_client_id) or p_client_id is null then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
  select * into cl from public.nrr_clients where id = p_client_id;
  au := public.nrr_database_audit(p_client_id);
  ov := public.nrr_customer_intel_overview(p_client_id);
  v_res := jsonb_build_object(
    'report', 'database_audit', 'business', cl.business_name, 'industry', cl.industry, 'as_of', au ->> 'as_of', 'generated_at', now(),
    'health', au -> 'health', 'measures', au -> 'measures', 'geography', au -> 'geography', 'improvements', au -> 'improvements',
    'settings', au -> 'settings', 'quotations', au -> 'quotations',
    'opportunities', jsonb_build_object('by_type', ov -> 'opportunities' -> 'by_type', 'service_due', ov -> 'opportunities' -> 'service_due',
       'service_overdue', ov -> 'opportunities' -> 'service_overdue', 'cross_sell', ov -> 'opportunities' -> 'cross_sell', 'repeat', ov -> 'opportunities' -> 'repeat'),
    'values', jsonb_build_object('estimated_opportunity_pence', ov -> 'values' -> 'estimated_opportunity_pence', 'quotation_value_pence', ov -> 'values' -> 'quotation_value_pence',
       'capacity_value_pence', ov -> 'values' -> 'capacity_value_pence', 'confirmed_recovered_pence', ov -> 'values' -> 'confirmed_recovered_pence'),
    'scenarios', (select coalesce(jsonb_agg(jsonb_build_object('name', s.name, 'kind', s.kind,
                    'inputs', case when incl then s.inputs else s.inputs - 'commission_bps' end,
                    'results', case when incl then s.results else s.results - 'commission_pence' - 'costs_total_pence' - 'client_revenue_after_fees_pence' - 'return_multiple' - 'roi_percent' end)
                  order by case s.kind when 'conservative' then 1 when 'moderate' then 2 when 'optimistic' then 3 else 4 end), '[]')
                  from public.nrr_revenue_scenarios s where s.client_id = p_client_id and s.include_in_report),
    'includes_commission', incl,
    'limitations', jsonb_build_array(
      'Figures come from the records held in Nexai Revenue Recovery on the report date.',
      'Customers without a purchase or service date are reported as unknown, not as inactive.',
      'Estimated opportunity values are estimates from recorded prices or history, not revenue.',
      'Scenarios are illustrative and are not a forecast or a guarantee.',
      'Confirmed recovery counts only verified, attributed payments.'));
  return v_res;
end;
$$;

create function public.nrr_generate_audit_report(p_client_id uuid, p_include_commission boolean default false)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare v_id uuid; v_snap jsonb; v_version int; today date := (now() at time zone 'Europe/London')::date;
begin
  if p_client_id is null or not nrr_private.can_manage_client(p_client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
  if coalesce(p_include_commission, false) and not nrr_private.is_admin() then raise exception 'Only an owner or admin can include commission terms' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtext('nrr-report:' || p_client_id::text || 'database_audit' || today || today));
  update public.nrr_reports set status = 'superseded' where client_id = p_client_id and kind = 'database_audit' and period_start = today and period_end = today
    and status in ('draft', 'awaiting_review');
  select coalesce(max(version), 0) + 1 into v_version from public.nrr_reports where client_id = p_client_id and kind = 'database_audit' and period_start = today and period_end = today;
  v_snap := public.nrr_build_audit_report_snapshot(p_client_id, p_include_commission);
  insert into public.nrr_reports (client_id, kind, period_start, period_end, version, status, snapshot, snapshot_sha256, generated_by)
  values (p_client_id, 'database_audit', today, today, v_version, 'awaiting_review', v_snap, encode(sha256(convert_to(v_snap::text, 'UTF8')), 'hex'), auth.uid())
  returning id into v_id;
  insert into public.nrr_report_events (report_id, kind, note, actor_id) values (v_id, 'generated', format('Database audit version %s generated', v_version), auth.uid());
  return v_id;
end;
$$;

-- -----------------------------------------------------------------------------
-- Client deletion: scenarios go with the client (cascade); converted audits keep
-- a null client. Nothing else to change.
-- -----------------------------------------------------------------------------

-- -----------------------------------------------------------------------------
-- Row level security and grants (prospect data: owner/admin only, read-only)
-- -----------------------------------------------------------------------------
revoke all on table public.nrr_prospect_audits, public.nrr_prospect_rows, public.nrr_prospect_audit_log, public.nrr_revenue_scenarios from anon, authenticated;
grant select on table public.nrr_prospect_audits, public.nrr_prospect_rows, public.nrr_prospect_audit_log, public.nrr_revenue_scenarios to authenticated;
alter table public.nrr_prospect_audits enable row level security;
alter table public.nrr_prospect_rows enable row level security;
alter table public.nrr_prospect_audit_log enable row level security;
alter table public.nrr_revenue_scenarios enable row level security;
create policy "nrr prospect audits admin" on public.nrr_prospect_audits for select to authenticated using (nrr_private.is_admin() and expires_at > now());
create policy "nrr prospect rows admin" on public.nrr_prospect_rows for select to authenticated
  using (nrr_private.is_admin() and exists (select 1 from public.nrr_prospect_audits a where a.id = audit_id and a.expires_at > now()));
create policy "nrr prospect log admin" on public.nrr_prospect_audit_log for select to authenticated using (nrr_private.is_admin());
create policy "nrr scenarios view" on public.nrr_revenue_scenarios for select to authenticated
  using ((client_id is not null and nrr_private.can_view_client(client_id)) or (prospect_audit_id is not null and nrr_private.is_admin()));

revoke all on function nrr_private.calc_scenario(jsonb), nrr_private.prospect_log(uuid, text, jsonb), nrr_private.prospect_cleanup() from public, anon, authenticated;
revoke all on function public.nrr_scenario_calculate(jsonb), public.nrr_scenario_save(uuid, uuid, uuid, text, text, jsonb, boolean), public.nrr_scenario_delete(uuid),
  public.nrr_prospect_audit_create(text, text, text, text, boolean, boolean, int), public.nrr_prospect_audit_add_rows(uuid, jsonb),
  public.nrr_prospect_audit_set_aggregate(uuid, jsonb), public.nrr_prospect_analyse(uuid, int), public.nrr_prospect_audit_log_event(uuid, text),
  public.nrr_prospect_audit_delete(uuid), public.nrr_prospect_audit_convert(uuid, uuid, boolean), public.nrr_build_audit_report_snapshot(uuid, boolean),
  public.nrr_generate_audit_report(uuid, boolean) from public, anon;
grant execute on function public.nrr_scenario_calculate(jsonb), public.nrr_scenario_save(uuid, uuid, uuid, text, text, jsonb, boolean), public.nrr_scenario_delete(uuid),
  public.nrr_prospect_audit_create(text, text, text, text, boolean, boolean, int), public.nrr_prospect_audit_add_rows(uuid, jsonb),
  public.nrr_prospect_audit_set_aggregate(uuid, jsonb), public.nrr_prospect_analyse(uuid, int), public.nrr_prospect_audit_log_event(uuid, text),
  public.nrr_prospect_audit_delete(uuid), public.nrr_prospect_audit_convert(uuid, uuid, boolean), public.nrr_build_audit_report_snapshot(uuid, boolean),
  public.nrr_generate_audit_report(uuid, boolean) to authenticated;
