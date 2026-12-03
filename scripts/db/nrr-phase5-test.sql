-- =============================================================================
-- Phase 5: security regression. Privilege allowlist, RLS coverage, definer
-- function safety, cross-client (IDOR) attempts, mass-assignment and
-- suppression precedence. Same safety pattern as the other tests: one DO block
-- that ALWAYS ends by raising NRR_RLS_REPORT, so every fixture is rolled back.
-- LOCAL database only (see verify-migrations.sh). Fictional data.
-- =============================================================================
do $test$
declare
  u_owner uuid := gen_random_uuid(); u_op uuid := gen_random_uuid(); u_op2 uuid := gen_random_uuid(); u_viewer uuid := gen_random_uuid();
  c1 uuid := gen_random_uuid(); c2 uuid := gen_random_uuid();
  k1 uuid; k_supp uuid; k2 uuid; camp1 uuid; rep2 uuid; n int; ok boolean; v_text text;
  passed int := 0; failed int := 0; report text := '';
begin
  -- ---------------------------------------------------------------- catalogue checks (as superuser)
  -- 1. Anonymous callers may execute only the sign-in throttle among our functions.
  select string_agg(p.oid::regprocedure::text, ', ') into v_text
  from pg_proc p join pg_namespace s on s.oid = p.pronamespace
  where (s.nspname = 'nrr_private' or p.proname like 'nrr\_%')
    and has_function_privilege('anon', p.oid, 'execute')
    and p.proname <> 'nrr_login_throttle';
  if v_text is null then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[anon can execute ' || v_text || ']'; end if;

  -- 2. Automatic reply capture is closed to every API role while replies are paused.
  if to_regprocedure('public.nrr_capture_inbound_reply(text, jsonb)') is null
     or not (has_function_privilege('anon', 'public.nrr_capture_inbound_reply(text, jsonb)', 'execute')
          or has_function_privilege('authenticated', 'public.nrr_capture_inbound_reply(text, jsonb)', 'execute')) then
    passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[capture executable]'; end if;

  -- 3. Session check: signed-in only.
  if has_function_privilege('authenticated', 'public.nrr_session_check()', 'execute')
     and not has_function_privilege('anon', 'public.nrr_session_check()', 'execute') then
    passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[session_check grants]'; end if;

  -- 4. Every SECURITY DEFINER function of ours pins search_path.
  select string_agg(p.oid::regprocedure::text, ', ') into v_text
  from pg_proc p join pg_namespace s on s.oid = p.pronamespace
  where s.nspname in ('public', 'nrr_private') and (s.nspname = 'nrr_private' or p.proname like 'nrr\_%') and p.prosecdef
    and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%');
  if v_text is null then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[definer without search_path ' || v_text || ']'; end if;

  -- 5. Every nrr_* table has RLS on, and anon holds no privilege on any of them.
  select string_agg(c.relname, ', ') into v_text from pg_class c join pg_namespace s on s.oid = c.relnamespace
  where s.nspname = 'public' and c.relkind = 'r' and c.relname like 'nrr\_%' and not c.relrowsecurity;
  if v_text is null then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[no RLS ' || v_text || ']'; end if;
  select string_agg(c.relname, ', ') into v_text from pg_class c join pg_namespace s on s.oid = c.relnamespace
  where s.nspname = 'public' and c.relkind in ('r', 'v') and c.relname like 'nrr\_%'
    and (has_table_privilege('anon', c.oid, 'select') or has_table_privilege('anon', c.oid, 'insert')
      or has_table_privilege('anon', c.oid, 'update') or has_table_privilege('anon', c.oid, 'delete'));
  if v_text is null then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[anon table access ' || v_text || ']'; end if;

  -- 6. The private schema is unreachable for anon, and its tables for both API roles.
  select string_agg(c.relname, ', ') into v_text from pg_class c join pg_namespace s on s.oid = c.relnamespace
  where s.nspname = 'nrr_private' and c.relkind = 'r'
    and (has_table_privilege('anon', c.oid, 'select') or has_table_privilege('authenticated', c.oid, 'select'));
  if not has_schema_privilege('anon', 'nrr_private', 'usage') and v_text is null then passed := passed + 1;
  else failed := failed + 1; report := report || ' FAIL[nrr_private exposed ' || coalesce(v_text, 'usage') || ']'; end if;

  -- 7. No service_role-only shortcut: no policy grants anything to anon.
  select count(*) into n from pg_policies where schemaname = 'public' and tablename like 'nrr\_%' and 'anon' = any(roles);
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[anon policies ' || n || ']'; end if;

  -- ---------------------------------------------------------------- fixtures
  insert into auth.users (id, email, email_confirmed_at) values
    (u_owner, 'nrr-p5-owner@nexai.test', now()), (u_op, 'nrr-p5-op@nexai.test', now()),
    (u_op2, 'nrr-p5-op2@nexai.test', now()), (u_viewer, 'nrr-p5-viewer@nexai.test', now());
  perform nrr_private.grant_staff('nrr-p5-owner@nexai.test', 'owner', 'P5 Owner');
  perform nrr_private.grant_staff('nrr-p5-op@nexai.test', 'operator', 'P5 Operator');
  perform nrr_private.grant_staff('nrr-p5-op2@nexai.test', 'operator', 'P5 Operator Two');
  perform nrr_private.grant_staff('nrr-p5-viewer@nexai.test', 'viewer', 'P5 Viewer');
  insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status) values
    (c1, 'P5 Heating', 'Plumbing', 'Contact', 'one@p5.test', 10, 'active'),
    (c2, 'P5 Garage', 'Automotive', 'Contact', 'two@p5.test', 8, 'active');
  insert into public.nrr_client_access (client_id, user_id, access_level) values
    (c1, u_op, 'manage'), (c2, u_op2, 'manage'), (c1, u_viewer, 'view');

  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  insert into public.nrr_contacts (client_id, email, first_name) values (c1, 'ann@p5.example', 'Ann') returning id into k1;
  insert into public.nrr_contacts (client_id, email, first_name) values (c1, 'sue@p5.example', 'Sue') returning id into k_supp;
  insert into public.nrr_contact_suppressions (client_id, email, reason, source) values (c1, 'sue@p5.example', 'unsubscribed', 'manual');
  insert into public.nrr_campaigns (client_id, name, target_segment, subject_lines, subject, email_body, call_to_action)
  values (c1, 'Winter reminder', 'Lapsed', '["Boiler check"]', 'Boiler check', 'Hello,', 'Reply') returning id into camp1;
  execute 'reset role';

  -- ---------------------------------------------------------------- anonymous role
  perform set_config('request.jwt.claim.sub', '', true);
  execute 'set local role anon';
  -- 8. anon can't read customers, call the session check or the capture function.
  ok := false; begin perform 1 from public.nrr_contacts limit 1; exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[anon reads contacts]'; end if;
  ok := false; begin perform public.nrr_session_check(); exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[anon session_check]'; end if;
  ok := false; begin perform public.nrr_capture_inbound_reply(repeat('x', 40), '{}'::jsonb); exception when insufficient_privilege or undefined_function then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[anon capture]'; end if;
  execute 'reset role';

  -- ---------------------------------------------------------------- operator of client 2 (IDOR attempts)
  perform set_config('request.jwt.claim.sub', u_op2::text, true);
  execute 'set local role authenticated';
  -- 9. Can't see client 1's customers, campaigns or the client itself.
  select count(*) into n from public.nrr_contacts where client_id = c1;
  select n + count(*) into n from public.nrr_campaigns where client_id = c1;
  select n + count(*) into n from public.nrr_clients where id = c1;
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[cross-client read ' || n || ']'; end if;
  -- 10. Updates aimed at client 1's rows by id touch nothing.
  update public.nrr_contacts set first_name = 'Hacked' where id = k1;
  get diagnostics n = row_count;
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[cross-client update]'; end if;
  -- 11. Can't write into client 1 by supplying its id.
  ok := false; begin insert into public.nrr_contacts (client_id, email) values (c1, 'x@p5.example'); exception when insufficient_privilege or check_violation or raise_exception then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[cross-client insert]'; end if;
  ok := false; begin insert into public.nrr_revenue_entries (client_id, description, sale_date, sale_amount_pence, commission_rate) values (c1, 'x', '2026-12-01', 100, 50);
    exception when insufficient_privilege or check_violation or raise_exception then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[cross-client sale]'; end if;
  -- 12. Can't link own records to client 1's ids (reply -> campaign, sale -> contact).
  ok := false; begin insert into public.nrr_replies (client_id, campaign_id, campaign_name, reply_text, category, summary, recommended_action)
    values (c2, camp1, 'x', 'Yes', 'interested', 's', 'a'); exception when insufficient_privilege or raise_exception or check_violation then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[link to other client campaign]'; end if;
  ok := false; begin insert into public.nrr_revenue_entries (client_id, contact_id, description, sale_date, sale_amount_pence, commission_rate)
    values (c2, k1, 'x', '2026-12-01', 100, 8); exception when insufficient_privilege or raise_exception or check_violation or foreign_key_violation then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[sale linked to other client customer]'; end if;
  -- 13. Mass assignment: can't move an own record into client 1.
  insert into public.nrr_contacts (client_id, email, first_name) values (c2, 'own@p5.example', 'Own') returning id into k2;
  ok := false; begin update public.nrr_contacts set client_id = c1 where id = k2; exception when insufficient_privilege or raise_exception or check_violation then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[move contact to other client]'; end if;
  -- 14. Can't grant itself access to client 1.
  ok := false; begin insert into public.nrr_client_access (client_id, user_id, access_level) values (c1, u_op2, 'manage'); exception when insufficient_privilege or raise_exception or check_violation then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[self-grant access]'; end if;
  -- 15. RPCs taking a client id (security invoker) see nothing of client 1: refused or empty.
  ok := false;
  begin
    v_text := public.nrr_preview_eligibility_batch(c1, '{"mode":"filter","filters":{}}'::jsonb, '{"action":"mark_pending_review"}'::jsonb) ->> 'selected';
    ok := v_text = '0';
  exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[cross-client eligibility rpc ' || coalesce(v_text, '') || ']'; end if;
  ok := false;
  begin
    perform public.nrr_apply_eligibility_batch(c1, '{"mode":"filter","filters":{}}'::jsonb, '{"action":"mark_pending_review"}'::jsonb, 1);
  exception when insufficient_privilege or raise_exception or check_violation then ok := true; end;
  select count(*) into n from public.nrr_contacts where client_id = c1;
  if ok and n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[cross-client eligibility apply]'; end if;
  execute 'reset role';

  -- ---------------------------------------------------------------- viewer and owner
  perform set_config('request.jwt.claim.sub', u_viewer::text, true);
  execute 'set local role authenticated';
  -- 16. A viewer can read but not write.
  select count(*) into n from public.nrr_contacts where client_id = c1;
  ok := false; begin insert into public.nrr_contacts (client_id, email) values (c1, 'v@p5.example'); exception when insufficient_privilege or raise_exception or check_violation then ok := true; end;
  if n = 2 and ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[viewer write n=' || n || ']'; end if;
  execute 'reset role';

  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  -- 17. Even the owner can't silently mark a suppressed customer eligible.
  ok := false; begin update public.nrr_contacts set eligibility_status = 'verified_eligible', permission_basis = 'consent',
      consent_date = '2026-01-01', consent_source = 'Form' where id = k_supp;
    exception when insufficient_privilege or raise_exception or check_violation then ok := true; end;
  select (eligibility_status <> 'verified_eligible') into v_text from public.nrr_contacts where id = k_supp;
  if ok and v_text::boolean then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[suppressed made eligible]'; end if;
  -- 18. ... and an active suppression can't be deleted outright.
  begin delete from public.nrr_contact_suppressions where client_id = c1 and email = 'sue@p5.example';
  exception when insufficient_privilege then null; end;
  select count(*) into n from public.nrr_contact_suppressions where client_id = c1 and email = 'sue@p5.example' and lifted_at is null;
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[suppression deleted]'; end if;
  -- 19. Audit history can't be rewritten.
  n := 0;
  begin update public.nrr_audit_events set action = 'x' where client_id = c1; get diagnostics n = row_count;
  exception when insufficient_privilege then null; end;
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[audit editable]'; end if;
  execute 'reset role';

  raise exception 'NRR_RLS_REPORT passed=% failed=% %', passed, failed, report;
end
$test$;
