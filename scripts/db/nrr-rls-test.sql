-- =============================================================================
-- Revenue Recovery RLS / integrity test
-- =============================================================================
-- Safe to run against the shared Supabase project: everything happens inside
-- ONE DO block that always ends by raising an exception, so every row it
-- creates (fictional auth users, staff, clients, audit events) is rolled back.
-- The test report is carried in the exception message:
--   NRR_RLS_REPORT passed=<n> failed=<n> ...
-- =============================================================================
do $test$
declare
  u_owner    uuid := gen_random_uuid();
  u_op_a     uuid := gen_random_uuid();
  u_op_b     uuid := gen_random_uuid();
  u_viewer   uuid := gen_random_uuid();
  u_inactive uuid := gen_random_uuid();
  u_outsider uuid := gen_random_uuid();
  c1 uuid := gen_random_uuid();
  c2 uuid := gen_random_uuid();
  c_new uuid := gen_random_uuid();
  n int;
  t text;
  ok boolean;
  passed int := 0;
  failed int := 0;
  report text := '';
  rec record;

  -- (assertions are written inline: see the "check" pattern below)
begin
  -- ---------------------------------------------------------------- fixtures
  insert into auth.users (id, email, email_confirmed_at) values
    (u_owner,    'nrr-rls-owner@nexai.test',    now()),
    (u_op_a,     'nrr-rls-op-a@nexai.test',     now()),
    (u_op_b,     'nrr-rls-op-b@nexai.test',     now()),
    (u_viewer,   'nrr-rls-viewer@nexai.test',   now()),
    (u_inactive, 'nrr-rls-inactive@nexai.test', now()),
    (u_outsider, 'nrr-rls-outsider@nexai.test', now());

  perform nrr_private.grant_staff('nrr-rls-owner@nexai.test', 'owner', 'RLS Owner');
  perform nrr_private.grant_staff('nrr-rls-op-a@nexai.test', 'operator', 'RLS Operator A');
  perform nrr_private.grant_staff('nrr-rls-op-b@nexai.test', 'operator', 'RLS Operator B');
  perform nrr_private.grant_staff('nrr-rls-viewer@nexai.test', 'viewer', 'RLS Viewer');
  perform nrr_private.grant_staff('nrr-rls-inactive@nexai.test', 'operator', 'RLS Inactive');
  perform nrr_private.deactivate_staff('nrr-rls-inactive@nexai.test');

  insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status) values
    (c1, 'RLS Client One', 'Dental', 'Contact One', 'one@client-one.test', 10, 'active'),
    (c2, 'RLS Client Two', 'Automotive', 'Contact Two', 'two@client-two.test', 7.5, 'active');
  insert into public.nrr_client_access (client_id, user_id, access_level) values
    (c1, u_op_a, 'manage'), (c2, u_op_b, 'manage'), (c1, u_viewer, 'view'), (c1, u_inactive, 'manage');

  -- --------------------------------------------------------------- anonymous
  perform set_config('request.jwt.claim.sub', '', true);
  execute 'set local role anon';
  foreach t in array array['nrr_staff', 'nrr_clients', 'nrr_client_access', 'nrr_audit_events'] loop
    begin
      execute format('select count(*) from public.%I', t) into n;
      ok := false;
    exception when insufficient_privilege then ok := true;
    end;
    if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[anon can read ' || t || ']'; end if;
  end loop;
  begin
    insert into public.nrr_clients (business_name, industry, contact_name, contact_email, commission_rate)
    values ('Anon Ltd', 'Retail', 'Anon', 'a@anon.test', 5);
    ok := false;
  exception when insufficient_privilege then ok := true;
  end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[anon can insert client]'; end if;
  begin
    perform nrr_private.grant_staff('nrr-rls-outsider@nexai.test', 'owner', 'Escalation');
    ok := false;
  exception when insufficient_privilege then ok := true;
  end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[anon can call grant_staff]'; end if;
  execute 'reset role';

  -- ------------------------------------- authenticated but not Revenue Recovery staff
  perform set_config('request.jwt.claim.sub', u_outsider::text, true);
  execute 'set local role authenticated';
  select count(*) into n from public.nrr_clients;
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[outsider sees clients]'; end if;
  select count(*) into n from public.nrr_staff;
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[outsider sees staff]'; end if;
  select count(*) into n from public.nrr_audit_events;
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[outsider sees audit]'; end if;
  begin
    insert into public.nrr_clients (business_name, industry, contact_name, contact_email, commission_rate)
    values ('Outsider Ltd', 'Retail', 'Out Sider', 'o@outsider.test', 5);
    ok := false;
  exception when insufficient_privilege then ok := true;
  end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[outsider can create client]'; end if;
  begin
    perform nrr_private.grant_staff('nrr-rls-outsider@nexai.test', 'owner', 'Escalation');
    ok := false;
  exception when insufficient_privilege then ok := true;
  end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[outsider can self-grant staff]'; end if;
  execute 'reset role';

  -- -------------------------------------------------------------- operator A
  perform set_config('request.jwt.claim.sub', u_op_a::text, true);
  execute 'set local role authenticated';
  select count(*) into n from public.nrr_clients;
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || format(' FAIL[op A sees %s clients, expected 1]', n); end if;
  select count(*) into n from public.nrr_clients where id = c2;
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[op A can read client 2 by id]'; end if;
  update public.nrr_clients set internal_notes = 'tampered' where id = c2;
  get diagnostics n = row_count;
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[op A updated client 2]'; end if;
  begin
    insert into public.nrr_client_access (client_id, user_id, access_level) values (c2, u_op_a, 'manage');
    ok := false;
  exception when insufficient_privilege then ok := true;
  end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[op A granted self access to client 2]'; end if;
  begin
    update public.nrr_staff set role = 'owner' where user_id = u_op_a;
    ok := false;
  exception when insufficient_privilege then ok := true;
  end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[op A escalated own role]'; end if;
  begin
    delete from public.nrr_clients where id = c1;
    ok := false;
  exception when insufficient_privilege then ok := true;
  end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[op A deleted a client]'; end if;
  -- Create a client while trying to spoof created_by; then read it back.
  insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, created_by)
  values (c_new, 'RLS Operator Client', 'Retail', 'New Contact', 'new@client-new.test', 6, u_op_a);
  select count(*) into n from public.nrr_clients where id = c_new;
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[op A cannot see client they created]'; end if;
  -- Immutable columns ignored; archive bookkeeping enforced.
  update public.nrr_clients set created_at = '2000-01-01', status = 'archived' where id = c1;
  select (created_at > '2001-01-01' and status = 'archived' and archived_at is not null and status_before_archive = 'active')
    into ok from public.nrr_clients where id = c1;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[archive bookkeeping]'; end if;
  update public.nrr_clients set status = 'active' where id = c1;
  select (status = 'active' and archived_at is null and status_before_archive is null) into ok from public.nrr_clients where id = c1;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[restore bookkeeping]'; end if;
  select count(*) into n from public.nrr_audit_events where client_id = c2;
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[op A reads client 2 audit]'; end if;
  select count(*) into n from public.nrr_audit_events where entity <> 'client';
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[op A reads staff/access audit]'; end if;
  begin
    update public.nrr_audit_events set summary = 'rewritten' where client_id = c1;
    ok := false;
  exception when insufficient_privilege then ok := true;
  end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[audit log is writable]'; end if;
  begin
    insert into public.nrr_clients (business_name, industry, contact_name, contact_email, commission_rate)
    values ('Bad Rate Ltd', 'Retail', 'Bad Rate', 'b@bad.test', 60);
    ok := false;
  exception when check_violation then ok := true;
  end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[commission over 50% accepted]'; end if;
  execute 'reset role';

  -- ------------------------------------------------------------------ viewer
  perform set_config('request.jwt.claim.sub', u_viewer::text, true);
  execute 'set local role authenticated';
  select count(*) into n from public.nrr_clients;
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[viewer client count]'; end if;
  update public.nrr_clients set internal_notes = 'viewer edit' where id = c1;
  get diagnostics n = row_count;
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[viewer can edit]'; end if;
  begin
    insert into public.nrr_clients (business_name, industry, contact_name, contact_email, commission_rate)
    values ('Viewer Ltd', 'Retail', 'View Er', 'v@viewer.test', 5);
    ok := false;
  exception when insufficient_privilege then ok := true;
  end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[viewer can create]'; end if;
  execute 'reset role';

  -- ---------------------------------------------------------- inactive staff
  perform set_config('request.jwt.claim.sub', u_inactive::text, true);
  execute 'set local role authenticated';
  select count(*) into n from public.nrr_clients;
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[inactive staff sees clients]'; end if;
  execute 'reset role';

  -- ------------------------------------------------------------------- owner
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  select count(*) into n from public.nrr_clients where id in (c1, c2, c_new);
  if n = 3 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[owner sees all clients]'; end if;
  select internal_notes into t from public.nrr_clients where id = c2;
  if t = '' then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[client 2 was modified]'; end if;
  select count(*) into n from public.nrr_audit_events where client_id = c1 and action in ('client_archived', 'client_restored') and actor_name = 'RLS Operator A';
  if n = 2 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[archive/restore audit with actor]'; end if;
  select count(*) into n from public.nrr_audit_events where entity = 'staff';
  if n >= 5 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[owner reads staff audit]'; end if;
  select created_by = u_op_a into ok from public.nrr_clients where id = c_new;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[created_by recorded]'; end if;
  begin
    delete from public.nrr_audit_events where client_id = c1;
    ok := false;
  exception when insufficient_privilege then ok := true;
  end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[owner can delete audit]'; end if;
  execute 'reset role';

  raise exception 'NRR_RLS_REPORT passed=% failed=% %', passed, failed, report;
end
$test$;
