-- =============================================================================
-- Phase 2: all-or-nothing import, phone-only contacts and bulk eligibility review.
-- Same safety pattern as the other RLS tests: one DO block that ALWAYS ends by
-- raising NRR_RLS_REPORT, so every fixture is rolled back. Fictional data only.
-- =============================================================================
do $test$
declare
  u_owner uuid := gen_random_uuid(); u_op_a uuid := gen_random_uuid(); u_op_b uuid := gen_random_uuid(); u_viewer uuid := gen_random_uuid();
  c1 uuid := gen_random_uuid(); c2 uuid := gen_random_uuid();
  imp uuid; imp2 uuid; imp3 uuid; v_id uuid; v_batch uuid; v_phone_only uuid; v_supp_contact uuid;
  r jsonb; n int; t text; ok boolean;
  passed int := 0; failed int := 0; report text := '';
  rows1 jsonb := '[
    {"row_number":2,"email":"ann@corp-a.test","first_name":"Ann","previous_service":"Boiler service","last_purchase_date":"2024-01-10","eligibility_status":"unknown","permission_basis":"not_recorded","additional_fields":{"Total Spend":"£120.00"}},
    {"row_number":3,"email":"ben@gmail.com","first_name":"Ben","previous_service":"Boiler service","eligibility_status":"unknown","permission_basis":"not_recorded","additional_fields":{}},
    {"row_number":4,"email":"cat@corp-a.test","first_name":"Cat","eligibility_status":"unknown","permission_basis":"not_recorded","additional_fields":{}},
    {"row_number":5,"email":"dan@corp-a.test","first_name":"Dan","previous_service":"Repair","eligibility_status":"ineligible","permission_basis":"not_recorded","opt_out_exercised":true,"suppress_reason":"unsubscribed","additional_fields":{}},
    {"row_number":6,"email":"eve@corp-a.test","first_name":"Eve","previous_service":"Repair","consent_date":"2023-02-01","consent_source":"Booking form","eligibility_status":"consent_recorded","permission_basis":"consent","additional_fields":{}},
    {"row_number":7,"email":null,"phone":"+447700900001","first_name":"Phil","previous_service":"Repair","eligibility_status":"unknown","permission_basis":"not_recorded","additional_fields":{}},
    {"row_number":8,"email":null,"phone":"+447700900001","first_name":"Phil again","eligibility_status":"unknown","permission_basis":"not_recorded","additional_fields":{}}
  ]';
  sel_all jsonb;
  ch jsonb;
begin
  insert into auth.users (id, email, email_confirmed_at) values
    (u_owner, 'nrr-p2-owner@nexai.test', now()), (u_op_a, 'nrr-p2-op-a@nexai.test', now()),
    (u_op_b, 'nrr-p2-op-b@nexai.test', now()), (u_viewer, 'nrr-p2-viewer@nexai.test', now());
  perform nrr_private.grant_staff('nrr-p2-owner@nexai.test', 'owner', 'P2 Owner');
  perform nrr_private.grant_staff('nrr-p2-op-a@nexai.test', 'operator', 'P2 Operator A');
  perform nrr_private.grant_staff('nrr-p2-op-b@nexai.test', 'operator', 'P2 Operator B');
  perform nrr_private.grant_staff('nrr-p2-viewer@nexai.test', 'viewer', 'P2 Viewer');
  insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status) values
    (c1, 'P2 One', 'Plumbing', 'Contact One', 'one@p2.test', 10, 'active'),
    (c2, 'P2 Two', 'Dental', 'Contact Two', 'two@p2.test', 8, 'active');
  insert into public.nrr_client_access (client_id, user_id, access_level) values (c1, u_op_a, 'manage'), (c2, u_op_b, 'manage'), (c1, u_viewer, 'view');

  -- --------------------------------------------------------------- anon
  perform set_config('request.jwt.claim.sub', '', true);
  execute 'set local role anon';
  foreach t in array array['nrr_contact_import_rows', 'nrr_eligibility_batches'] loop
    begin execute format('select count(*) from public.%I', t) into n; ok := false; exception when insufficient_privilege then ok := true; end;
    if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[anon reads ' || t || ']'; end if;
  end loop;
  begin perform public.nrr_preview_eligibility_batch(c1, '{"mode":"filter"}', '{"action":"mark_pending_review"}'); ok := false;
  exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[anon preview]'; end if;
  execute 'reset role';

  -- --------------------------------------------------------------- staging is not importing
  perform set_config('request.jwt.claim.sub', u_op_a::text, true);
  execute 'set local role authenticated';
  insert into public.nrr_contact_imports (client_id, file_name, file_size_bytes, file_sha256, total_rows, source_format, source_sheet, date_format)
  values (c1, 'customers.xlsx', 2000, repeat('a', 64), 7, 'xlsx', 'Customers', 'dmy') returning id into imp;
  n := public.nrr_stage_import_rows(imp, rows1);
  if n = 7 then passed := passed + 1; else failed := failed + 1; report := report || format(' FAIL[staged %s]', n); end if;
  select count(*) into n from public.nrr_contacts where client_id = c1;
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[staging wrote contacts]'; end if;
  -- Re-sending a batch is idempotent
  n := public.nrr_stage_import_rows(imp, rows1);
  if n = 7 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[restaging duplicated]'; end if;
  -- A count mismatch writes nothing
  begin perform public.nrr_commit_import(imp, 8); ok := false; exception when others then ok := true; end;
  select count(*) into n from public.nrr_contacts where client_id = c1;
  if ok and n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[partial commit]'; end if;
  -- Completing without committing is refused
  begin update public.nrr_contact_imports set status = 'completed' where id = imp; ok := false; exception when others then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[completed without commit]'; end if;
  execute 'reset role';

  -- Other client's operator and the viewer can't see or touch staged rows
  perform set_config('request.jwt.claim.sub', u_op_b::text, true);
  execute 'set local role authenticated';
  select count(*) into n from public.nrr_contact_import_rows;
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[other operator sees staging]'; end if;
  begin perform public.nrr_commit_import(imp, 7); ok := false; exception when others then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[other operator committed]'; end if;
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', u_viewer::text, true);
  execute 'set local role authenticated';
  select count(*) into n from public.nrr_contact_import_rows;
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[viewer sees staging]'; end if;
  begin perform public.nrr_stage_import_rows(imp, rows1); ok := false; exception when others then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[viewer staged]'; end if;
  execute 'reset role';

  -- --------------------------------------------------------------- commit
  perform set_config('request.jwt.claim.sub', u_op_a::text, true);
  execute 'set local role authenticated';
  r := public.nrr_commit_import(imp, 7);
  if (r ->> 'created')::int = 6 and (r ->> 'suppressions_added')::int = 1 then passed := passed + 1;
  else failed := failed + 1; report := report || ' FAIL[commit counts ' || r::text || ']'; end if;
  select count(*) into n from public.nrr_contact_import_rows where import_id = imp;
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[staging not cleared]'; end if;
  select id into v_phone_only from public.nrr_contacts where client_id = c1 and email is null;
  select count(*) into n from public.nrr_contacts where client_id = c1 and email is null;
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || format(' FAIL[phone-only rows %s]', n); end if;
  select count(*) into n from public.nrr_contacts where client_id = c1 and first_import_row is not null and first_import_id = imp;
  if n = 6 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[provenance row]'; end if;
  select count(*) into n from public.nrr_contact_events e join public.nrr_contacts c on c.id = e.contact_id
   where c.client_id = c1 and e.event_type = 'imported' and e.summary like 'Added by import (row %';
  if n = 6 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[import history]'; end if;
  select (status = 'completed' and source_format = 'xlsx' and source_sheet = 'Customers' and date_format = 'dmy') into ok from public.nrr_contact_imports where id = imp;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[import provenance]'; end if;
  -- A committed import can't be committed again
  begin perform public.nrr_commit_import(imp, 7); ok := false; exception when others then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[double commit]'; end if;
  -- Re-importing: existing by email skipped; phone-only matched by phone; nothing duplicated
  insert into public.nrr_contact_imports (client_id, file_name, file_size_bytes, file_sha256, total_rows, existing_strategy)
  values (c1, 'again.csv', 100, repeat('b', 64), 2, 'fill_blanks') returning id into imp2;
  perform public.nrr_stage_import_rows(imp2, '[
    {"row_number":2,"email":"CAT@corp-a.test","last_name":"Jones","customer_reference":"R-9","eligibility_status":"consent_recorded","permission_basis":"consent","consent_source":"x","additional_fields":{}},
    {"row_number":3,"email":null,"phone":"+447700900001","last_name":"Smith","eligibility_status":"unknown","permission_basis":"not_recorded","additional_fields":{}}]');
  r := public.nrr_commit_import(imp2, 2);
  if (r ->> 'created')::int = 0 and (r ->> 'updated')::int = 2 then passed := passed + 1;
  else failed := failed + 1; report := report || ' FAIL[reimport ' || r::text || ']'; end if;
  select (last_name = 'Jones' and eligibility_status = 'unknown') into ok from public.nrr_contacts where client_id = c1 and email = 'cat@corp-a.test';
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[fill blanks changed eligibility]'; end if;
  -- Abandoned import: cancelling clears staged rows, writes no contacts
  insert into public.nrr_contact_imports (client_id, file_name, file_size_bytes, file_sha256, total_rows)
  values (c1, 'abandoned.csv', 100, repeat('c', 64), 1) returning id into imp3;
  perform public.nrr_stage_import_rows(imp3, '[{"row_number":2,"email":"new@corp-a.test","eligibility_status":"unknown","permission_basis":"not_recorded","additional_fields":{}}]');
  update public.nrr_contact_imports set status = 'cancelled' where id = imp3;
  select count(*) into n from public.nrr_contact_import_rows where import_id = imp3;
  select n + count(*) into n from public.nrr_contacts where email = 'new@corp-a.test';
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[cancel left data]'; end if;
  -- A contact needs an email or a phone; email can't change once set, but can be added to phone-only
  begin insert into public.nrr_contacts (client_id, first_name) values (c1, 'Nobody'); ok := false; exception when others then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[contact without email or phone]'; end if;
  begin update public.nrr_contacts set email = 'other@corp-a.test' where client_id = c1 and email = 'ann@corp-a.test'; ok := false;
  exception when others then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[email changed]'; end if;
  -- Operators can't apply bulk changes
  begin perform public.nrr_apply_eligibility_batch(c1, '{"mode":"filter"}',
    '{"action":"mark_pending_review","confirmed_by_owner":true,"confirmations":{"reviewed_evidence":true}}', 1); ok := false;
  exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[operator applied batch]'; end if;
  execute 'reset role';

  -- --------------------------------------------------------------- bulk review (owner)
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  sel_all := '{"mode":"filter","filters":{}}';
  -- Soft opt-in: suppressed/opted-out excluded, no-email excluded, no purchase history flagged
  ch := '{"action":"verify_eligible","route":"soft_opt_in","lawful_basis":"legitimate_interests","evidence_source":"Job sheets 2023-24","evidence_reference":"ABC-JOBS-2024","confirmed_by_owner":true,
          "confirmations":{"reviewed_evidence":true,"details_from_sale":true,"opt_out_offered":true,"similar_products":true,"no_opt_outs":true}}';
  r := public.nrr_preview_eligibility_batch(c1, sel_all, ch);
  if (r ->> 'selected')::int = 6 and (r -> 'by_outcome' ->> 'excluded_suppressed')::int = 1 and (r -> 'by_outcome' ->> 'excluded_no_email')::int = 1
     and (r -> 'by_outcome' ->> 'flag_no_purchase_history')::int = 1 and (r -> 'by_outcome' ->> 'flag_different_route_recorded')::int = 1
     and (r ->> 'apply')::int = 2 then passed := passed + 1;
  else failed := failed + 1; report := report || ' FAIL[soft preview ' || r::text || ']'; end if;
  -- Corporate route: personal webmail flagged; requires LIA confirmation
  r := public.nrr_preview_eligibility_batch(c1, sel_all, '{"action":"record_evidence","route":"corporate_subscriber"}');
  if (r -> 'by_outcome' ->> 'flag_personal_email_domain')::int = 1 then passed := passed + 1;
  else failed := failed + 1; report := report || ' FAIL[corporate preview ' || r::text || ']'; end if;
  begin perform public.nrr_apply_eligibility_batch(c1, sel_all, '{"action":"record_evidence","route":"corporate_subscriber","subscriber_type":"corporate","lawful_basis":"legitimate_interests","evidence_reference":"CH-check","confirmed_by_owner":true,"confirmations":{"reviewed_evidence":true,"not_sole_traders":true,"opt_out_in_every_message":true}}', 3);
    ok := false; exception when others then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[corporate without LIA]'; end if;
  -- Missing evidence / confirmations refused
  begin perform public.nrr_apply_eligibility_batch(c1, sel_all, '{"action":"verify_eligible","route":"soft_opt_in","confirmed_by_owner":true,"confirmations":{"reviewed_evidence":true}}', 2);
    ok := false; exception when others then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[no evidence accepted]'; end if;
  -- A stale count changes nothing
  begin perform public.nrr_apply_eligibility_batch(c1, sel_all, ch, 3); ok := false; exception when others then ok := true; end;
  select count(*) into n from public.nrr_contacts where client_id = c1 and eligibility_status = 'verified_eligible';
  if ok and n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[stale count applied]'; end if;
  -- Owner-excluded contact is left alone
  select id into v_id from public.nrr_contacts where client_id = c1 and email = 'ben@gmail.com';
  r := public.nrr_apply_eligibility_batch(c1, jsonb_build_object('mode', 'filter', 'filters', '{}'::jsonb, 'exclude_ids', jsonb_build_array(v_id)), ch, 1);
  v_batch := (r ->> 'batch_id')::uuid;
  select count(*) into n from public.nrr_contacts where client_id = c1 and eligibility_status = 'verified_eligible';
  if (r ->> 'applied')::int = 1 and n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[apply ' || r::text || ']'; end if;
  select (eligibility_status = 'unknown') into ok from public.nrr_contacts where id = v_id;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[excluded contact changed]'; end if;
  select (eligibility_batch_id = v_batch and permission_basis = 'soft_opt_in' and opt_out_offered and similar_products and lawful_basis = 'legitimate_interests'
          and eligibility_reviewed_by = u_owner) into ok
    from public.nrr_contacts where client_id = c1 and email = 'ann@corp-a.test';
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[evidence not recorded]'; end if;
  select count(*) into n from public.nrr_contact_events e join public.nrr_contacts c on c.id = e.contact_id
   where c.email = 'ann@corp-a.test' and e.event_type = 'eligibility_changed' and e.source = 'batch' and e.details ->> 'batch_id' = v_batch::text
     and e.details -> 'previous' ->> 'basis' = 'not_recorded' and e.actor_name = 'P2 Owner';
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[batch history]'; end if;
  select (applied_count = 1 and selected_count = 5 and created_by = u_owner and (selection ->> 'excluded_by_owner')::int = 1
          and position('@' in selection::text) = 0) into ok from public.nrr_eligibility_batches where id = v_batch;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[batch record]'; end if;
  select count(*) into n from public.nrr_audit_events where entity = 'eligibility_batch' and entity_id = v_batch::text;
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[batch audit]'; end if;
  -- Suppressed contact still not eligible; suppression still active
  select count(*) into n from public.nrr_contacts c join public.nrr_contact_suppressions s on s.client_id = c.client_id and s.email = c.email and s.lifted_at is null
   where c.client_id = c1 and c.email = 'dan@corp-a.test' and c.eligibility_status = 'ineligible';
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[suppression precedence]'; end if;
  -- Batches can't be forged directly
  begin insert into public.nrr_eligibility_batches (client_id, action, selected_count, applied_count) values (c1, 'verify_eligible', 1, 1); ok := false;
  exception when others then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[forged batch]'; end if;
  -- An individual edit afterwards clears the batch link (and is recorded as individual)
  update public.nrr_contacts set eligibility_notes = 'Checked again by phone' where client_id = c1 and email = 'ann@corp-a.test';
  select (eligibility_batch_id is null) into ok from public.nrr_contacts where client_id = c1 and email = 'ann@corp-a.test';
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[batch link kept after manual edit]'; end if;
  -- Phone-only contacts can't be verified; an email can be added to them once
  begin update public.nrr_contacts set eligibility_status = 'verified_eligible', permission_basis = 'consent', consent_date = '2024-01-01',
    consent_source = 'Form' where id = v_phone_only; ok := false; exception when others then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[phone-only verified]'; end if;
  update public.nrr_contacts set email = 'phil@corp-a.test' where id = v_phone_only;
  select (email = 'phil@corp-a.test') into ok from public.nrr_contacts where id = v_phone_only;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[email not added to phone-only]'; end if;
  -- Bulk suppression needs a reason; then applies; positive bulk changes skip it
  begin perform public.nrr_apply_eligibility_batch(c1, jsonb_build_object('mode', 'ids', 'ids', jsonb_build_array(v_id)),
    '{"action":"suppress","suppression_reason":"marketing_objection","confirmed_by_owner":true,"confirmations":{"reviewed_evidence":true}}', 1);
    ok := false; exception when others then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[suppress without reason]'; end if;
  r := public.nrr_apply_eligibility_batch(c1, jsonb_build_object('mode', 'ids', 'ids', jsonb_build_array(v_id)),
    '{"action":"suppress","suppression_reason":"marketing_objection","notes":"Customer objected by phone on 1 Dec","confirmed_by_owner":true,"confirmations":{"reviewed_evidence":true}}', 1);
  r := public.nrr_preview_eligibility_batch(c1, jsonb_build_object('mode', 'ids', 'ids', jsonb_build_array(v_id)), ch);
  if (r -> 'by_outcome' ->> 'excluded_suppressed')::int = 1 and (r ->> 'apply')::int = 0 then passed := passed + 1;
  else failed := failed + 1; report := report || ' FAIL[suppressed not excluded ' || r::text || ']'; end if;
  -- Client isolation: client 1's ids previewed under client 2 select nothing
  r := public.nrr_preview_eligibility_batch(c2, jsonb_build_object('mode', 'ids', 'ids', jsonb_build_array(v_id)), ch);
  if (r ->> 'selected')::int = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[cross-client selection]'; end if;
  execute 'reset role';

  -- Operator B (client 2 only) can't see client 1 batches
  perform set_config('request.jwt.claim.sub', u_op_b::text, true);
  execute 'set local role authenticated';
  select count(*) into n from public.nrr_eligibility_batches;
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[other client sees batches]'; end if;
  r := public.nrr_preview_eligibility_batch(c1, sel_all, ch);
  if (r ->> 'selected')::int = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[other client previews]'; end if;
  execute 'reset role';

  raise exception 'NRR_RLS_REPORT passed=% failed=% %', passed, failed, report;
end
$test$;
