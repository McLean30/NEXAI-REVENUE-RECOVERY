-- =============================================================================
-- Contact import performance fix (20261230120000): the new helpers keep the same
-- permissions and client isolation, results are unchanged, and a 2,000-row
-- import commits quickly with row-level security on.
-- (Full before/after result equivalence: scripts/db/nrr-import-equivalence-scenario.sql.)
-- Ends with NRR_RLS_REPORT (rolled back). LOCAL only.
-- =============================================================================
create temp table if not exists t_results (name text, ok boolean, detail text);
grant all on t_results to public;
create or replace function pg_temp.ck(p_name text, p_ok boolean, p_detail text default null) returns void language sql as $$ insert into t_results values (p_name, coalesce(p_ok, false), p_detail); $$;
create or replace function pg_temp.as_user(p uuid) returns void language plpgsql as $$ begin perform set_config('request.jwt.claim.sub', p::text, true); execute 'set local role authenticated'; end $$;
create or replace function pg_temp.as_su() returns void language plpgsql as $$ begin execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true); end $$;
create or replace function pg_temp.raises(q text, pat text) returns boolean language plpgsql as $$ begin execute q; return false; exception when others then return sqlerrm ~* pat; end $$;

do $test$
declare
  u_op uuid := gen_random_uuid(); u_other uuid := gen_random_uuid(); u_viewer uuid := gen_random_uuid();
  c1 uuid := gen_random_uuid(); c2 uuid := gen_random_uuid();
  imp uuid := gen_random_uuid(); big uuid := gen_random_uuid(); res jsonb; n int; t0 timestamptz; ms numeric; b int;
  passed int; failed int; report text;
begin
  insert into auth.users (id, email, email_confirmed_at) values
    (u_op, 'ip-op@nexai.test', now()), (u_other, 'ip-other@nexai.test', now()), (u_viewer, 'ip-viewer@nexai.test', now());
  perform nrr_private.grant_staff('ip-op@nexai.test', 'operator', 'IP Operator');
  perform nrr_private.grant_staff('ip-other@nexai.test', 'operator', 'IP Other');
  perform nrr_private.grant_staff('ip-viewer@nexai.test', 'viewer', 'IP Viewer');
  insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status) values
    (c1, 'IP Heating', 'Heating', 'Contact', 'c@ip1.test', 10, 'active'), (c2, 'IP Other', 'Other', 'Contact', 'c@ip2.test', 10, 'active');
  insert into public.nrr_client_access (client_id, user_id, access_level) values (c1, u_op, 'manage'), (c2, u_other, 'manage'), (c1, u_viewer, 'view');
  insert into public.nrr_contacts (client_id, email, phone, mobile_e164, customer_reference, eligibility_status, permission_basis) values
    (c1, 'known@ip.test', '+441414960001', null, 'REF-1', 'unknown', 'not_recorded'),
    (c2, null, '+441414960002', '+447700900002', 'REF-2', 'unknown', 'not_recorded');

  -- 1. The new functions are not callable anonymously.
  perform pg_temp.ck('anon cannot count staged rows', not has_function_privilege('anon', 'nrr_private.import_staged_count(uuid, uuid)', 'execute'));
  perform pg_temp.ck('anon cannot match customers', not has_function_privilege('anon', 'nrr_private.import_match_contact(uuid, text, text, text, text)', 'execute'));
  perform pg_temp.ck('anon cannot stage or commit', not has_function_privilege('anon', 'public.nrr_stage_import_rows(uuid, jsonb)', 'execute')
    and not has_function_privilege('anon', 'public.nrr_commit_import(uuid, integer)', 'execute'));
  perform pg_temp.ck('commit is still security invoker (guards and row-level security apply)',
    not (select prosecdef from pg_proc where oid = 'public.nrr_commit_import(uuid, integer)'::regprocedure)
    and not (select prosecdef from pg_proc where oid = 'public.nrr_stage_import_rows(uuid, jsonb)'::regprocedure)
    and not (select prosecdef from pg_proc where oid = 'nrr_private.import_match_contact(uuid, text, text, text, text)'::regprocedure));

  -- 2. Staging: counts, and only staff who can manage the client.
  perform pg_temp.as_user(u_op);
  insert into public.nrr_contact_imports (id, client_id, file_name, file_size_bytes, file_sha256, total_rows)
  values (imp, c1, 'ip.csv', 100, repeat('a', 64), 4);
  n := public.nrr_stage_import_rows(imp, '[{"row_number":2,"email":"known@ip.test","eligibility_status":"unknown","permission_basis":"not_recorded","additional_fields":{}},
    {"row_number":3,"email":null,"phone":"+441414960002","eligibility_status":"unknown","permission_basis":"not_recorded","additional_fields":{}}]');
  perform pg_temp.ck('first batch staged: 2', n = 2, n::text);
  n := public.nrr_stage_import_rows(imp, '[{"row_number":3,"email":null,"phone":"+441414960002","first_name":"Restaged","eligibility_status":"unknown","permission_basis":"not_recorded","additional_fields":{}},
    {"row_number":4,"email":null,"mobile":"+447700900002","quote_refs":["Q-IP"],"eligibility_status":"unknown","permission_basis":"not_recorded","additional_fields":{}},
    {"row_number":5,"email":null,"customer_reference":"REF-1","eligibility_status":"unknown","permission_basis":"not_recorded","additional_fields":{}}]');
  perform pg_temp.ck('second batch: restaged row counted once, total 4', n = 4, n::text);
  perform pg_temp.ck('operator counts own client''s staged rows', nrr_private.import_staged_count(imp, c1) = 4);
  perform pg_temp.ck('count is limited to the import''s own client', pg_temp.raises(format('select nrr_private.import_staged_count(%L, %L)', imp, c2), 'not permitted'));
  perform pg_temp.as_su();

  perform pg_temp.as_user(u_other);
  perform pg_temp.ck('another client''s operator cannot count', pg_temp.raises(format('select nrr_private.import_staged_count(%L, %L)', imp, c1), 'not permitted'));
  perform pg_temp.ck('another client''s operator cannot stage', pg_temp.raises(format('select public.nrr_stage_import_rows(%L, %L)', imp,
    '[{"row_number":9,"email":"x@ip.test","eligibility_status":"unknown","permission_basis":"not_recorded","additional_fields":{}}]'), 'not (found|permitted)'));
  perform pg_temp.ck('another client''s operator cannot commit', pg_temp.raises(format('select public.nrr_commit_import(%L, 4)', imp), 'not (found|permitted)'));
  perform pg_temp.ck('another client''s operator cannot match into this client', nrr_private.import_match_contact(c1, 'known@ip.test', null, null, null) is null);
  perform pg_temp.as_su();
  perform pg_temp.as_user(u_viewer);
  perform pg_temp.ck('a viewer cannot count staged rows', pg_temp.raises(format('select nrr_private.import_staged_count(%L, %L)', imp, c1), 'not permitted'));
  perform pg_temp.as_su();

  -- 3. Commit: same matching as before, within the client only.
  perform pg_temp.as_user(u_op);
  perform pg_temp.ck('a wrong expected count still refuses the commit', pg_temp.raises(format('select public.nrr_commit_import(%L, 5)', imp), 'Only 4 of 5 rows'));
  res := public.nrr_commit_import(imp, 4);
  -- Rows 2 (email) and 5 (reference) both match the same existing customer: one skipped.
  perform pg_temp.ck('commit result', res->>'created' = '2' and res->>'skipped_existing' = '1' and res->>'quotations_added' = '1', res::text);
  perform pg_temp.as_su();
  perform pg_temp.ck('a phone matching only ANOTHER client''s customer creates a customer here',
    exists (select 1 from public.nrr_contacts where client_id = c1 and phone = '+441414960002' and first_name = 'Restaged'));
  perform pg_temp.ck('the other client''s customer is untouched', (select count(*) from public.nrr_contacts where client_id = c2) = 1
    and (select last_import_id from public.nrr_contacts where client_id = c2) is null);
  perform pg_temp.ck('the reference row matched the existing customer (not created)', (select count(*) from public.nrr_contacts where client_id = c1 and customer_reference = 'REF-1') = 1);
  perform pg_temp.ck('quotation linked to the new mobile-only customer of this client',
    (select c.mobile_e164 from public.nrr_quotations q join public.nrr_contacts c on c.id = q.contact_id where q.reference = 'Q-IP') = '+447700900002'
    and (select q.client_id from public.nrr_quotations q where q.reference = 'Q-IP') = c1);
  perform pg_temp.ck('staged rows cleared', not exists (select 1 from public.nrr_contact_import_rows where import_id = imp));
  perform pg_temp.ck('history recorded for every new customer', (select count(*) from public.nrr_contact_events e join public.nrr_contacts c on c.id = e.contact_id
    where c.first_import_id = imp and e.event_type = 'imported') = 2);

  -- 4. Scale: 2,000 rows (4 batches) commit quickly as the operator, with row-level security on.
  perform pg_temp.as_user(u_op);
  insert into public.nrr_contact_imports (id, client_id, file_name, file_size_bytes, file_sha256, total_rows)
  values (big, c1, 'big.csv', 100, repeat('b', 64), 2000);
  for b in 0 .. 3 loop
    perform public.nrr_stage_import_rows(big, (select jsonb_agg(jsonb_build_object('row_number', g + 1, 'email', 'bulk' || g || '@ip.test',
      'phone', '+44131' || lpad(g::text, 7, '0'), 'mobile', '+447' || lpad((800000000 + g)::text, 9, '0'), 'customer_reference', 'BULK-' || g,
      'eligibility_status', 'unknown', 'permission_basis', 'not_recorded', 'additional_fields', '{}'::jsonb)) from generate_series(b * 500 + 1, (b + 1) * 500) g));
  end loop;
  t0 := clock_timestamp();
  res := public.nrr_commit_import(big, 2000);
  ms := extract(epoch from clock_timestamp() - t0) * 1000;
  perform pg_temp.ck('2,000 rows committed', res->>'created' = '2000', res::text);
  -- Before the fix this took about 70 s locally (quadratic); after, about 1 s. The budget is generous for slow machines.
  perform pg_temp.ck('2,000-row commit within 4 s', ms < 4000, round(ms)::text || ' ms');
  perform pg_temp.as_su();

  -- 5. Batch limits are unchanged (1 to 500 rows per batch; the 10,000-row total check is the same code as before).
  perform pg_temp.as_user(u_op);
  perform pg_temp.ck('an empty batch is refused', pg_temp.raises(format('select public.nrr_stage_import_rows(%L, %L)', gen_random_uuid(), '[]'), 'array of 1 to 500'));
  perform pg_temp.as_su();

  select count(*) filter (where t.ok), count(*) filter (where not t.ok), coalesce(string_agg(' FAIL[' || t.name || coalesce(' ' || t.detail, '') || ']', '') filter (where not t.ok), '')
    into passed, failed, report from t_results t;
  raise exception 'NRR_RLS_REPORT passed=% failed=% %', passed, failed, report;
end;
$test$;
