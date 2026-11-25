-- =============================================================================
-- Milestone 2B: customer database RLS / integrity test
-- Same safety pattern as nrr-rls-test.sql: one DO block that ALWAYS ends by
-- raising NRR_RLS_REPORT, so every fixture is rolled back. Fictional data only.
-- =============================================================================
do $test$
declare
  u_owner uuid := gen_random_uuid(); u_op_a uuid := gen_random_uuid(); u_op_b uuid := gen_random_uuid();
  u_viewer uuid := gen_random_uuid(); u_out uuid := gen_random_uuid();
  c1 uuid := gen_random_uuid(); c2 uuid := gen_random_uuid(); c3 uuid := gen_random_uuid();
  imp1 uuid; imp2 uuid; imp3 uuid; imp_b uuid;
  v_contact uuid; v_supp uuid;
  r jsonb; n int; t text; ok boolean;
  passed int := 0; failed int := 0; report text := '';
  rows1 jsonb := '[
    {"row_number":2,"email":"Alice@Example.test ","first_name":"Alice","last_purchase_date":"2024-01-10","previous_category":"Boiler service","eligibility_status":"unknown"},
    {"row_number":3,"email":"bob@example.test","first_name":"Bob","last_purchase_date":"2023-03-01","previous_category":"Boiler service","eligibility_status":"consent_recorded","permission_basis":"consent","consent_date":"2022-05-01","consent_source":"Booking form"},
    {"row_number":4,"email":"carol@example.test","eligibility_status":"verified_eligible"},
    {"row_number":5,"email":"dan@example.test","eligibility_status":"ineligible","opt_out_exercised":true,"suppress_reason":"unsubscribed"}
  ]';
begin
  insert into auth.users (id, email, email_confirmed_at) values
    (u_owner, 'nrr-crls-owner@nexai.test', now()), (u_op_a, 'nrr-crls-op-a@nexai.test', now()),
    (u_op_b, 'nrr-crls-op-b@nexai.test', now()), (u_viewer, 'nrr-crls-viewer@nexai.test', now()),
    (u_out, 'nrr-crls-out@nexai.test', now());
  perform nrr_private.grant_staff('nrr-crls-owner@nexai.test', 'owner', 'CRLS Owner');
  perform nrr_private.grant_staff('nrr-crls-op-a@nexai.test', 'operator', 'CRLS Operator A');
  perform nrr_private.grant_staff('nrr-crls-op-b@nexai.test', 'operator', 'CRLS Operator B');
  perform nrr_private.grant_staff('nrr-crls-viewer@nexai.test', 'viewer', 'CRLS Viewer');
  insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status) values
    (c1, 'CRLS One', 'Dental', 'Contact One', 'one@crls.test', 10, 'active'),
    (c2, 'CRLS Two', 'Automotive', 'Contact Two', 'two@crls.test', 8, 'active'),
    (c3, 'CRLS Archived', 'Retail', 'Contact Three', 'three@crls.test', 5, 'archived');
  insert into public.nrr_client_access (client_id, user_id, access_level) values
    (c1, u_op_a, 'manage'), (c2, u_op_b, 'manage'), (c1, u_viewer, 'view');

  -- ------------------------------------------------------------- anonymous
  perform set_config('request.jwt.claim.sub', '', true);
  execute 'set local role anon';
  foreach t in array array['nrr_contacts', 'nrr_contact_imports', 'nrr_contact_suppressions', 'nrr_segments', 'nrr_contact_events'] loop
    begin execute format('select count(*) from public.%I', t) into n; ok := false;
    exception when insufficient_privilege then ok := true; end;
    if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[anon reads ' || t || ']'; end if;
  end loop;
  begin perform public.nrr_contact_stats(c1); ok := false; exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[anon calls stats]'; end if;
  execute 'reset role';

  -- ------------------------------------------------------------- operator A imports into client 1
  perform set_config('request.jwt.claim.sub', u_op_a::text, true);
  execute 'set local role authenticated';
  insert into public.nrr_contact_imports (client_id, file_name, file_size_bytes, file_sha256, total_rows)
  values (c1, 'customers.csv', 1000, repeat('a', 64), 4) returning id into imp1;
  r := public.nrr_import_contacts_batch(imp1, rows1);
  if (r ->> 'created')::int = 4 and (r ->> 'suppressions_added')::int = 1 then passed := passed + 1;
  else failed := failed + 1; report := report || ' FAIL[first import counts ' || r::text || ']'; end if;
  select count(*) into n from public.nrr_contacts where client_id = c1 and eligibility_status = 'verified_eligible';
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[import produced verified_eligible]'; end if;
  select count(*) into n from public.nrr_contacts where client_id = c1 and email = 'alice@example.test';
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[email not normalised]'; end if;
  select count(*) into n from public.nrr_contact_events where client_id = c1 and event_type = 'imported';
  if n = 4 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[import history events]'; end if;
  update public.nrr_contact_imports set status = 'completed' where id = imp1;

  -- Re-running the same file: no duplicates, suppression kept.
  insert into public.nrr_contact_imports (client_id, file_name, file_size_bytes, file_sha256, total_rows, existing_strategy)
  values (c1, 'customers.csv', 1000, repeat('a', 64), 4, 'fill_blanks') returning id into imp2;
  r := public.nrr_import_contacts_batch(imp2,
    '[{"row_number":2,"email":"alice@example.test","last_name":"Archer","last_purchase_date":"2020-01-01"},
      {"row_number":3,"email":"dan@example.test","first_name":"Dan","eligibility_status":"consent_recorded","permission_basis":"consent"}]');
  if (r ->> 'created')::int = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[reimport created duplicates]'; end if;
  select count(*) into n from public.nrr_contacts where client_id = c1;
  if n = 4 then passed := passed + 1; else failed := failed + 1; report := report || format(' FAIL[contact count %s after reimport]', n); end if;
  select (last_name = 'Archer' and last_purchase_date = '2024-01-10') into ok from public.nrr_contacts where client_id = c1 and email = 'alice@example.test';
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[fill_blanks overwrote or did not fill]'; end if;
  select count(*) into n from public.nrr_contact_suppressions where client_id = c1 and email = 'dan@example.test' and lifted_at is null;
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[suppression did not survive reimport]'; end if;
  select (eligibility_status = 'ineligible') into ok from public.nrr_contacts where client_id = c1 and email = 'dan@example.test';
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[reimport changed eligibility]'; end if;
  select effective_eligibility into t from public.nrr_list_contacts(c1, '{}', 'dan@');
  if t = 'unsubscribed' then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[effective eligibility ' || coalesce(t, 'null') || ']'; end if;

  -- Tampering by operator A
  update public.nrr_contact_imports set created_count = 999 where id = imp2;
  select created_count into n from public.nrr_contact_imports where id = imp2;
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[import counters writable]'; end if;
  select id into v_contact from public.nrr_contacts where client_id = c1 and email = 'bob@example.test';
  begin update public.nrr_contacts set client_id = c2 where id = v_contact; ok := false; exception when others then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[contact moved to another client]'; end if;
  begin update public.nrr_contacts set email = 'other@example.test' where id = v_contact; ok := false; exception when others then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[contact email changed]'; end if;
  begin update public.nrr_contacts set eligibility_status = 'verified_eligible' where id = v_contact; ok := false;
  exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[operator verified eligibility]'; end if;
  begin delete from public.nrr_contacts where id = v_contact; ok := false; exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[contact deletable]'; end if;
  select id into v_supp from public.nrr_contact_suppressions where client_id = c1 and email = 'dan@example.test';
  begin update public.nrr_contact_suppressions set lift_reason = 'Operator wants to email them' where id = v_supp; ok := false;
  exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[operator lifted suppression]'; end if;
  begin delete from public.nrr_contact_suppressions where id = v_supp; ok := false; exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[suppression deletable]'; end if;
  begin
    insert into public.nrr_contact_events (client_id, contact_id, event_type, summary, source, actor_id)
    values (c1, v_contact, 'suppression_lifted', 'forged', 'system', u_op_a);
    ok := false;
  exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[forged system history event]'; end if;
  insert into public.nrr_contact_events (client_id, contact_id, event_type, summary, source, actor_id)
  values (c1, v_contact, 'note', 'Called the customer.', 'manual', u_op_a);
  passed := passed + 1;
  r := public.nrr_segment_preview(c1, '{"activity":"over_12m"}');
  if (r ->> 'total')::int = 2 and (r ->> 'eligible')::int = 0 then passed := passed + 1;
  else failed := failed + 1; report := report || ' FAIL[segment preview ' || r::text || ']'; end if;
  r := public.nrr_contact_stats(c1);
  if (r ->> 'total')::int = 4 and (r ->> 'suppressed_contacts')::int = 1 and (r ->> 'marketing_eligible')::int = 0 then passed := passed + 1;
  else failed := failed + 1; report := report || ' FAIL[stats ' || r::text || ']'; end if;
  -- Cross-client reads
  select count(*) into n from public.nrr_list_contacts(c2, '{}', null);
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[op A lists client 2]'; end if;
  begin
    insert into public.nrr_contacts (client_id, email) values (c2, 'inject@example.test'); ok := false;
  exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[op A inserted into client 2]'; end if;
  execute 'reset role';

  -- ------------------------------------------------------------- operator B, same email under client 2
  perform set_config('request.jwt.claim.sub', u_op_b::text, true);
  execute 'set local role authenticated';
  insert into public.nrr_contact_imports (client_id, file_name, file_size_bytes, file_sha256, total_rows)
  values (c2, 'garage.csv', 500, repeat('b', 64), 1) returning id into imp_b;
  r := public.nrr_import_contacts_batch(imp_b, '[{"row_number":2,"email":"dan@example.test","first_name":"Daniel"}]');
  if (r ->> 'created')::int = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[same email under other client]'; end if;
  select effective_eligibility into t from public.nrr_list_contacts(c2, '{}', 'dan@');
  if t = 'unknown' then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[client 1 suppression leaked into client 2]'; end if;
  select count(*) into n from public.nrr_contacts;
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || format(' FAIL[op B sees %s contacts]', n); end if;
  begin r := public.nrr_import_contacts_batch(imp1, '[{"row_number":2,"email":"x@example.test"}]'); ok := false;
  exception when others then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[op B used op A import]'; end if;
  execute 'reset role';

  -- ------------------------------------------------------------- viewer and outsider
  perform set_config('request.jwt.claim.sub', u_viewer::text, true);
  execute 'set local role authenticated';
  select count(*) into n from public.nrr_contacts;
  if n = 4 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[viewer contact count]'; end if;
  update public.nrr_contacts set notes = 'viewer' where client_id = c1;
  get diagnostics n = row_count;
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[viewer edited contacts]'; end if;
  begin
    insert into public.nrr_contact_imports (client_id, file_name, file_size_bytes, file_sha256) values (c1, 'v.csv', 1, repeat('c', 64));
    ok := false;
  exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[viewer can import]'; end if;
  execute 'reset role';

  perform set_config('request.jwt.claim.sub', u_out::text, true);
  execute 'set local role authenticated';
  select count(*) into n from public.nrr_contacts;
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[outsider sees contacts]'; end if;
  r := public.nrr_contact_stats(c1);
  if (r ->> 'total')::int = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[outsider stats]'; end if;
  select count(*) into n from public.nrr_contact_suppressions;
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[outsider sees suppressions]'; end if;
  execute 'reset role';

  -- ------------------------------------------------------------- owner: verification and lifting rules
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  select id into v_contact from public.nrr_contacts where client_id = c1 and email = 'alice@example.test';
  begin
    update public.nrr_contacts set eligibility_status = 'verified_eligible', permission_basis = 'consent' where id = v_contact;
    ok := false;
  exception when others then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[verified without evidence]'; end if;
  begin
    update public.nrr_contacts set eligibility_status = 'verified_eligible', permission_basis = 'soft_opt_in', opt_out_offered = true,
      opt_out_exercised = false, similar_products = null, consent_source = 'Invoice' where id = v_contact;
    ok := false;
  exception when others then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[soft opt-in verified without similar-products evidence]'; end if;
  update public.nrr_contacts set eligibility_status = 'verified_eligible', permission_basis = 'consent', consent_date = '2023-01-01',
    consent_source = 'Signed booking form' where id = v_contact;
  select (eligibility_status = 'verified_eligible' and eligibility_reviewed_by = u_owner and eligibility_reviewed_at is not null)
    into ok from public.nrr_contacts where id = v_contact;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[verification not recorded with reviewer]'; end if;
  r := public.nrr_contact_stats(c1);
  if (r ->> 'marketing_eligible')::int = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[eligible count after verify]'; end if;
  -- Suppression overrides verification
  insert into public.nrr_contact_suppressions (client_id, email, reason) values (c1, 'alice@example.test', 'spam_complaint');
  r := public.nrr_contact_stats(c1);
  if (r ->> 'marketing_eligible')::int = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[suppression did not override eligibility]'; end if;
  select id into v_supp from public.nrr_contact_suppressions where client_id = c1 and email = 'dan@example.test';
  begin update public.nrr_contact_suppressions set lift_reason = 'short' where id = v_supp; ok := false; exception when others then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[lifted with too-short reason]'; end if;
  select id into v_contact from public.nrr_contacts where client_id = c1 and email = 'dan@example.test';
  begin update public.nrr_contacts set eligibility_status = 'verified_eligible', permission_basis = 'consent', consent_date = '2023-01-01',
    consent_source = 'Form', opt_out_exercised = false where id = v_contact; ok := false; exception when others then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[suppressed contact verified]'; end if;
  update public.nrr_contact_suppressions set lift_reason = 'Customer re-subscribed in writing on 2026-11-20' where id = v_supp;
  select (lifted_at is not null and lifted_by = u_owner) into ok from public.nrr_contact_suppressions where id = v_supp;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[admin lift not recorded]'; end if;
  begin update public.nrr_contact_suppressions set lift_reason = 'Second attempt to change it' where id = v_supp; ok := false;
  exception when others then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[lifted suppression editable]'; end if;
  select count(*) into n from public.nrr_audit_events where client_id = c1 and action in ('suppression_added', 'suppression_lifted', 'import_started', 'import_completed');
  if n >= 5 then passed := passed + 1; else failed := failed + 1; report := report || format(' FAIL[audit events %s]', n); end if;
  -- Archived clients can't receive imports
  begin
    insert into public.nrr_contact_imports (client_id, file_name, file_size_bytes, file_sha256) values (c3, 'x.csv', 1, repeat('d', 64));
    ok := false;
  exception when others then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[import into archived client]'; end if;
  -- Aggregated analysis contains no email addresses
  r := public.nrr_contact_analysis(c1);
  if (r ->> 'total')::int = 4 and position('@' in r::text) = 0 then passed := passed + 1;
  else failed := failed + 1; report := report || ' FAIL[analysis payload ' || r::text || ']'; end if;
  execute 'reset role';

  raise exception 'NRR_RLS_REPORT passed=% failed=% %', passed, failed, report;
end
$test$;
