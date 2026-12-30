-- =============================================================================
-- Contact import benchmark (LOCAL databases only; never run against Supabase).
--
-- Reproduces the app's import path exactly: signed in as a staff user with
-- row-level security on, rows shaped like the import wizard's payload, staged
-- in 500-row batches with nrr_stage_import_rows, then committed in ONE call to
-- nrr_commit_import. Each size runs in its own transaction that is rolled back,
-- against a client that already holds 15 customers (as in Production), with
-- a realistic mix: 10% of rows match existing customers (by email, phone or
-- reference), some duplicates inside the file, opt-outs, SMS opt-outs and
-- quotation references; a second client's customers share numbers (never matched). Statement timeout is lifted so true times are shown.
--
--   psql -d <local db> -v ON_ERROR_STOP=1 -f scripts/db/benchmark-contact-import.sql
-- Prints one WARNING line per size: NRR_IMPORT_BENCH size=... stage_ms=... commit_ms=...
-- =============================================================================
\set QUIET on
set client_min_messages = warning;
do $$ begin
  if current_setting('server_version_num')::int < 140000 then raise exception 'PostgreSQL 14+ expected'; end if;
end $$;

-- Fixture (kept for the session; rolled back at the end).
begin;
create temp table bench_ids as select gen_random_uuid() as owner_id, gen_random_uuid() as client_id;
insert into auth.users (id, email, email_confirmed_at) select owner_id, 'bench-owner@nexai.test', now() from bench_ids;
select nrr_private.grant_staff('bench-owner@nexai.test', 'owner', 'Bench Owner');
insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status)
select client_id, 'Bench Heating', 'Plumbing', 'Bench', 'bench@nexai.test', 10, 'active' from bench_ids;
-- 15 existing customers, as in Production.
insert into public.nrr_contacts (client_id, email, first_name, last_name, phone, customer_reference, eligibility_status, permission_basis)
select b.client_id, 'existing' || g || '@example.test', 'Existing', 'Customer ' || g, '+44141496' || lpad(g::text, 4, '0'), 'REF-E' || g, 'unknown', 'not_recorded'
from bench_ids b, generate_series(1, 15) g;
-- A second client with its own customers (isolation: never matched).
insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status)
values ('00000000-0000-4000-8000-00000000b0b0', 'Other Client', 'Dental', 'Other', 'other@nexai.test', 10, 'active');
insert into public.nrr_contacts (client_id, email, first_name, phone, eligibility_status, permission_basis)
select '00000000-0000-4000-8000-00000000b0b0', 'row' || g || '@example.test', 'Other', '+447700' || lpad(g::text, 6, '0'), 'unknown', 'not_recorded'
from generate_series(1, 20) g;
-- Statistics as an established database has them (Production keeps its statistics current).
analyze public.nrr_contacts; analyze public.nrr_clients; analyze public.nrr_staff; analyze public.nrr_client_access;

create temp table bench_sizes (n int);
insert into bench_sizes values (200), (500), (1000), (5000), (10000);

-- Rows exactly as the wizard sends them (validated and normalised client-side).
create temp table bench_rows as
select n.n as size, g + 1 as row_number, jsonb_strip_nulls(jsonb_build_object(
  'row_number', g + 1,
  'email', case when g % 40 = 0 then null                                  -- phone-only rows
                when g % 10 = 1 and g <= 150 then 'existing' || (g % 15 + 1) || '@example.test'  -- existing customers
                when g % 97 = 0 then 'row' || (g - 1) || '@example.test'    -- in-file duplicate
                else 'row' || g || '@example.test' end,
  'first_name', 'First' || g, 'last_name', 'Last' || g,
  'customer_reference', 'REF-' || g,
  'phone', '+44131' || lpad(g::text, 7, '0'),
  'mobile', '+447' || lpad((700000000 + g)::text, 9, '0'),
  'previous_service', 'Boiler service', 'customer_type', 'Residential',
  'last_completed_service', 'Annual boiler service', 'last_service_date', (date '2025-01-01' + (g % 365))::text,
  'next_service_due', (date '2026-01-01' + (g % 365))::text,
  'historical_value_pence', 10000 + g,
  'postcode', 'G1 ' || (g % 9 + 1) || 'AB',
  'eligibility_status', case when g % 3 = 0 then 'soft_opt_in_recorded' else 'unknown' end,
  'permission_basis', case when g % 3 = 0 then 'soft_opt_in' else 'not_recorded' end,
  'consent_date', case when g % 3 = 0 then '2025-06-01' end, 'consent_source', case when g % 3 = 0 then 'Invoice' end,
  'suppress_reason', case when g % 50 = 0 then 'unsubscribed' end,
  'sms_eligibility_status', case when g % 4 = 0 then 'consent_recorded' else 'unknown' end,
  'sms_consent_date', case when g % 4 = 0 then '2025-06-01' end, 'sms_consent_source', case when g % 4 = 0 then 'Booking form' end,
  'sms_opt_out', g % 60 = 0,
  'quote_refs', case when g % 25 = 0 then jsonb_build_array('Q-' || g) end,
  'additional_fields', jsonb_build_object('Boiler make', 'Worcester')
)) as data
from bench_sizes n, generate_series(1, n.n) g;  -- spreadsheet rows start at 2 (row 1 is the header)
grant select on bench_ids, bench_rows, bench_sizes to authenticated;

select set_config('request.jwt.claim.sub', owner_id::text, false) from bench_ids;
set role authenticated;
set statement_timeout = 0;

do $bench$
declare
  s int; imp uuid; t0 timestamptz; t1 timestamptz; t2 timestamptz; res jsonb; b int; batch jsonb;
begin
  for s in select n from bench_sizes order by n loop
    begin
      imp := gen_random_uuid();
      insert into public.nrr_contact_imports (id, client_id, file_name, file_size_bytes, file_sha256, total_rows)
      select imp, client_id, 'bench-' || s || '.csv', s * 120, encode(sha256(convert_to(imp::text, 'UTF8')), 'hex'), s from bench_ids;
      t0 := clock_timestamp();
      for b in 0 .. (s - 1) / 500 loop
        select jsonb_agg(data order by row_number) into batch from bench_rows
        where size = s and row_number > b * 500 + 1 and row_number <= (b + 1) * 500 + 1;
        perform public.nrr_stage_import_rows(imp, batch);
      end loop;
      t1 := clock_timestamp();
      res := public.nrr_commit_import(imp, s);
      t2 := clock_timestamp();
      -- Reported as a notice: the rollback below would undo any row written here.
      raise warning '%', format('NRR_IMPORT_BENCH size=%s stage_ms=%s commit_ms=%s total_ms=%s created=%s updated=%s skipped_existing=%s suppressions=%s sms_suppressions=%s quotations=%s',
        s, round(extract(epoch from t1 - t0) * 1000), round(extract(epoch from t2 - t1) * 1000), round(extract(epoch from t2 - t0) * 1000),
        res ->> 'created', res ->> 'updated', res ->> 'skipped_existing', res ->> 'suppressions_added', res ->> 'sms_suppressions_added', res ->> 'quotations_added');
      raise exception 'bench_rollback';
    exception when raise_exception then
      if sqlerrm <> 'bench_rollback' then raise; end if;
    end;
  end loop;
end
$bench$;

reset role;
\set QUIET off
rollback;
