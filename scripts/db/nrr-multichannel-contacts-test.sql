-- =============================================================================
-- Multichannel contacts (mobile, SMS eligibility, channel suppressions,
-- quotations). One DO block that ALWAYS ends by raising NRR_RLS_REPORT so all
-- fixtures roll back. LOCAL database only. Fictional data only.
-- =============================================================================
do $test$
declare
  u_owner uuid := gen_random_uuid(); u_op uuid := gen_random_uuid();
  c1 uuid := gen_random_uuid(); c2 uuid := gen_random_uuid();
  k_both uuid := gen_random_uuid(); k_mob uuid := gen_random_uuid(); k_c2 uuid := gen_random_uuid();
  n int; ok boolean; v text; imp uuid; j jsonb;
  passed int := 0; failed int := 0; report text := '';
begin
  insert into auth.users (id, email, email_confirmed_at) values (u_owner, 'nrr-mc-owner@nexai.test', now()), (u_op, 'nrr-mc-op@nexai.test', now());
  perform nrr_private.grant_staff('nrr-mc-owner@nexai.test', 'owner', 'MC Owner');
  perform nrr_private.grant_staff('nrr-mc-op@nexai.test', 'operator', 'MC Operator');
  insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status) values
    (c1, 'MC Heating', 'Heating', 'Contact', 'contact@mc1.test', 10, 'active'), (c2, 'MC Other', 'Other', 'Contact', 'contact@mc2.test', 10, 'active');
  insert into public.nrr_client_access (client_id, user_id, access_level) values (c1, u_op, 'manage');

  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';

  -- 1. Insert cannot claim SMS verification: having a mobile is never eligibility.
  insert into public.nrr_contacts (id, client_id, email, mobile_e164, first_name, sms_eligibility_status, historical_value_pence, postcode)
  values (k_both, c1, 'both@mc1.example', '+447700900123', 'Both', 'verified_eligible', null, 'SW1A 1AA');
  select sms_eligibility_status into v from public.nrr_contacts where id = k_both;
  if v = 'pending_review' then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[insert verified ' || v || ']'; end if;
  insert into public.nrr_contacts (id, client_id, mobile_e164, first_name) values (k_mob, c1, '+447700900456', 'Mobile only');
  select sms_eligibility_status into v from public.nrr_contacts where id = k_mob;
  if v = 'unknown' then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[default unknown]'; end if;

  -- 2. Unknown value stays null (never £0); invalid numbers refused.
  select count(*) into n from public.nrr_contacts where id = k_both and historical_value_pence is null;
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[value null]'; end if;
  begin insert into public.nrr_contacts (client_id, mobile_e164) values (c1, '07700900999'); ok := false;
  exception when check_violation then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[non-e164]'; end if;

  -- 3. Operator can't verify for SMS.
  begin update public.nrr_contacts set sms_eligibility_status = 'verified_eligible', sms_consent_date = '2026-12-01' where id = k_both; ok := false;
  exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[operator verify]'; end if;

  -- 4. Operator can't see/insert client 2 data.
  select count(*) into n from public.nrr_contacts where client_id = c2;
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[isolation read]'; end if;
  begin insert into public.nrr_quotations (client_id, reference) values (c2, 'Q-1'); ok := false;
  exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[isolation quotation]'; end if;

  -- 5. SMS suppression: no email, phone required; one active per phone.
  insert into public.nrr_contact_suppressions (client_id, channel, phone_e164, reason) values (c1, 'sms', '+447700900456', 'unsubscribed');
  begin insert into public.nrr_contact_suppressions (client_id, channel, phone_e164, reason) values (c1, 'sms', '+447700900456', 'unsubscribed'); ok := false;
  exception when unique_violation then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[sms dup]'; end if;
  begin insert into public.nrr_contact_suppressions (client_id, channel, email, phone_e164, reason) values (c1, 'sms', 'x@mc1.example', '+447700900111', 'unsubscribed'); ok := false;
  exception when check_violation then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[sms with email]'; end if;
  select count(*) into n from public.nrr_contact_events where contact_id = k_mob and event_type = 'suppressed' and details ->> 'channel' = 'sms';
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[sms suppression history ' || n || ']'; end if;
  -- Legacy email suppression still works with default channel.
  insert into public.nrr_contact_suppressions (client_id, email, reason) values (c1, 'both@mc1.example', 'unsubscribed');
  select count(*) into n from public.nrr_contact_suppressions where client_id = c1 and channel = 'email' and email = 'both@mc1.example';
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[email default]'; end if;
  -- Operators can't lift.
  begin update public.nrr_contact_suppressions set lift_reason = 'Customer asked again in writing' where client_id = c1 and channel = 'sms'; ok := false;
  exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[operator lift]'; end if;

  -- 6. Same number under another client is a separate customer.
  execute 'reset role';
  insert into public.nrr_contacts (id, client_id, mobile_e164, first_name) values (k_c2, c2, '+447700900456', 'Other client');
  select count(*) into n from public.nrr_contacts where mobile_e164 = '+447700900456';
  if n = 2 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[cross-client separate]'; end if;

  -- 7. Owner verification needs evidence and a mobile.
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  begin update public.nrr_contacts set sms_eligibility_status = 'verified_eligible' where id = k_both; ok := false;
  exception when raise_exception then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[evidence required]'; end if;
  update public.nrr_contacts set sms_eligibility_status = 'verified_eligible', sms_consent_date = '2026-12-01', sms_consent_source = 'Signed service form' where id = k_both;
  select count(*) into n from public.nrr_contacts where id = k_both and sms_eligibility_status = 'verified_eligible' and sms_eligibility_reviewed_by = u_owner;
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[owner verify]'; end if;
  select count(*) into n from public.nrr_contact_events where contact_id = k_both and event_type = 'eligibility_changed' and details ->> 'channel' = 'sms';
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[sms eligibility history]'; end if;

  -- 8. Changing the mobile resets SMS verification.
  update public.nrr_contacts set mobile_e164 = '+447700900789' where id = k_both;
  select sms_eligibility_status into v from public.nrr_contacts where id = k_both;
  if v = 'pending_review' then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[mobile change reset ' || v || ']'; end if;

  -- 9. Owner lifts SMS suppression with a reason; quotations null amount allowed.
  update public.nrr_contact_suppressions set lift_reason = 'Customer re-opted in by signed form' where client_id = c1 and channel = 'sms';
  select count(*) into n from public.nrr_contact_suppressions where client_id = c1 and channel = 'sms' and lifted_at is not null;
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[owner lift]'; end if;
  insert into public.nrr_quotations (client_id, contact_id, reference) values (c1, k_both, 'Q-100');
  select count(*) into n from public.nrr_quotations where client_id = c1 and amount_pence is null and status = 'outstanding';
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[quotation]'; end if;
  begin insert into public.nrr_quotations (client_id, contact_id, reference) values (c1, k_c2, 'Q-101'); ok := false;
  exception when foreign_key_violation then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[quotation cross-client contact]'; end if;


  -- 11. Import: mobile-only rows, SMS consent never verified, SMS opt-out suppressed, quotations, no cross-client merge.
  insert into public.nrr_contact_imports (client_id, file_name, file_size_bytes, file_sha256, total_rows)
  values (c1, 'mobiles.csv', 300, repeat('d', 64), 4) returning id into imp;
  perform public.nrr_stage_import_rows(imp, '[
    {"row_number":2,"first_name":"Mo","mobile":"+447700900500","sms_eligibility_status":"consent_recorded","sms_consent_source":"Booking form","postcode":"ls1 4ap","historical_value_pence":125000,"quote_refs":["Q-200"],"additional_fields":{},"eligibility_status":"unknown","permission_basis":"not_recorded"},
    {"row_number":3,"first_name":"Mo again","mobile":"+447700900500","additional_fields":{},"eligibility_status":"unknown","permission_basis":"not_recorded"},
    {"row_number":4,"first_name":"Stop","mobile":"+447700900501","sms_opt_out":true,"additional_fields":{},"eligibility_status":"unknown","permission_basis":"not_recorded"},
    {"row_number":5,"first_name":"NoEvidence","email":"ne@mc1.example","mobile":"+447700900502","sms_eligibility_status":"consent_recorded","next_service_due":"2027-03-01","additional_fields":{},"eligibility_status":"unknown","permission_basis":"not_recorded"}
  ]'::jsonb);
  j := public.nrr_commit_import(imp, 4);
  if (j ->> 'created')::int = 3 and (j ->> 'sms_suppressions_added')::int = 1 and (j ->> 'quotations_added')::int = 1 then passed := passed + 1;
  else failed := failed + 1; report := report || ' FAIL[import counts ' || j::text || ']'; end if;
  select count(*) into n from public.nrr_contacts where client_id = c1 and mobile_e164 = '+447700900500' and email is null
    and sms_eligibility_status = 'consent_recorded' and postcode = 'LS1 4AP' and historical_value_pence = 125000;
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[mobile-only import]'; end if;
  select count(*) into n from public.nrr_contacts where client_id = c1 and email = 'ne@mc1.example' and sms_eligibility_status = 'pending_review' and next_service_due = '2027-03-01';
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[sms consent without evidence]'; end if;
  select count(*) into n from public.nrr_contacts where client_id = c1 and mobile_e164 = '+447700900501' and sms_eligibility_status = 'ineligible';
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[sms opt-out ineligible]'; end if;
  select count(*) into n from public.nrr_quotations q join public.nrr_contacts c on c.id = q.contact_id where q.reference = 'Q-200' and c.mobile_e164 = '+447700900500';
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[quotation linked]'; end if;
  select count(*) into n from public.nrr_contacts where sms_eligibility_status = 'verified_eligible' and client_id = c1 and first_import_id = imp;
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[import never verifies]'; end if;

  -- 10. SMS number helper.
  if nrr_private.contact_sms_number(null, '+447700900321') = '+447700900321' and nrr_private.contact_sms_number(null, '+442071234567') is null
  then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[sms number helper]'; end if;

  execute 'reset role';
  raise exception 'NRR_RLS_REPORT passed=% failed=% %', passed, failed, report;
end;
$test$;
