-- =============================================================================
-- Live owner access test: owner setup (grant_staff), shared sign-in throttle,
-- session lifetime checks, and that other accounts get nothing through direct
-- database access. One DO block that ALWAYS ends by raising NRR_RLS_REPORT, so
-- every fixture is rolled back. LOCAL database only. Fictional fixtures only.
-- =============================================================================
do $test$
declare
  u_owner uuid := gen_random_uuid(); u_other uuid := gen_random_uuid(); u_unconfirmed uuid := gen_random_uuid();
  s_owner uuid := gen_random_uuid(); s_other uuid := gen_random_uuid();
  c1 uuid := gen_random_uuid();
  k1 text := repeat('a', 64); k2 text := repeat('b', 64);
  secret text; n int; w int; ok boolean; v_age int; v_idle int; v_uid uuid;
  passed int := 0; failed int := 0; report text := '';
  procedure_dummy int;
begin
  insert into auth.users (id, email, email_confirmed_at) values
    (u_owner, 'nrr-oa-owner@nexai.test', now()), (u_other, 'nrr-oa-other@nexai.test', now()),
    (u_unconfirmed, 'nrr-oa-unconfirmed@nexai.test', null);

  -- --------------------------------------------------------------- owner setup
  v_uid := nrr_private.grant_staff('  NRR-OA-Owner@Nexai.test ', 'owner', ' OA Owner ');
  select count(*) into n from public.nrr_staff where user_id = u_owner and role = 'owner' and is_active and email = 'nrr-oa-owner@nexai.test' and full_name = 'OA Owner';
  if v_uid = u_owner and n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[grant_staff creates active owner]'; end if;
  perform nrr_private.grant_staff('nrr-oa-owner@nexai.test', 'owner', 'OA Owner');
  select count(*) into n from public.nrr_staff where user_id = u_owner;
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[grant_staff is repeatable]'; end if;
  begin perform nrr_private.grant_staff('nrr-oa-unconfirmed@nexai.test', 'owner', 'X'); ok := false;
  exception when others then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[grant_staff refuses unconfirmed account]'; end if;
  begin perform nrr_private.grant_staff('nobody@nexai.test', 'owner', 'X'); ok := false;
  exception when others then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[grant_staff refuses unknown email]'; end if;
  select count(*) into n from public.nrr_audit_events where entity = 'staff';
  if n >= 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[owner grant is audited]'; end if;

  -- API roles can't run the admin functions.
  foreach procedure_dummy in array array[1, 2] loop
    execute case procedure_dummy when 1 then 'set local role anon' else 'set local role authenticated' end;
    begin perform nrr_private.grant_staff('nrr-oa-other@nexai.test', 'owner', 'X'); ok := false;
    exception when insufficient_privilege then ok := true; end;
    if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[API role runs grant_staff]'; end if;
    begin perform nrr_private.new_login_throttle_secret(); ok := false;
    exception when insufficient_privilege then ok := true; end;
    if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[API role creates throttle secret]'; end if;
    execute 'reset role';
  end loop;

  -- --------------------------------------------------------------- sign-in throttle
  execute 'set local role anon';
  begin perform public.nrr_login_throttle(repeat('x', 64), k1, 'check'); ok := false;
  exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[throttle refuses before a secret exists]'; end if;
  execute 'reset role';

  secret := nrr_private.new_login_throttle_secret();
  if secret ~ '^[0-9a-f]{64}$' and not exists (select 1 from nrr_private.login_throttle_config where secret_sha256 = secret)
  then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[secret is 64 hex and only its hash is stored]'; end if;

  execute 'set local role anon';
  begin perform public.nrr_login_throttle(repeat('x', 64), k1, 'check'); ok := false;
  exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[throttle refuses a wrong secret]'; end if;
  begin perform public.nrr_login_throttle(secret, 'not-a-hash', 'fail'); ok := false;
  exception when invalid_parameter_value then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[throttle refuses a malformed key]'; end if;
  begin execute 'select count(*) from nrr_private.login_attempts' into n; ok := false;
  exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[anon reads attempts table]'; end if;

  w := public.nrr_login_throttle(secret, k1, 'check');
  if w = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[fresh key allowed]'; end if;
  for n in 1..4 loop w := public.nrr_login_throttle(secret, k1, 'fail'); end loop;
  if w = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[4 failures still allowed]'; end if;
  w := public.nrr_login_throttle(secret, k1, 'fail');
  if w between 890 and 900 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[5th failure locks ~15 min: ' || w || ']'; end if;
  if public.nrr_login_throttle(secret, k1, 'check') > 0 and public.nrr_login_throttle(secret, k2, 'check') = 0
  then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[lock is per client]'; end if;
  perform public.nrr_login_throttle(secret, k1, 'success');
  if public.nrr_login_throttle(secret, k1, 'check') = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[success clears the client]'; end if;
  execute 'reset role';
  update nrr_private.login_attempts set failures = 49, window_start = clock_timestamp() where key = 'global';
  execute 'set local role anon';
  perform public.nrr_login_throttle(secret, k2, 'fail');
  if public.nrr_login_throttle(secret, k1, 'check') > 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[50 failures overall lock everyone]'; end if;
  execute 'reset role';
  update nrr_private.login_attempts set window_start = clock_timestamp() - interval '16 minutes';
  execute 'set local role anon';
  if public.nrr_login_throttle(secret, k1, 'check') = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[window expires after 15 min]'; end if;
  execute 'reset role';

  -- --------------------------------------------------------------- session lifetime
  insert into auth.sessions (id, user_id, created_at) values (s_owner, u_owner, clock_timestamp() - interval '2 days'), (s_other, u_other, now());

  execute 'set local role anon';
  begin perform * from public.nrr_session_check(); ok := false;
  exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[anon runs session check]'; end if;
  execute 'reset role';

  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'session_id', s_owner)::text, true);
  execute 'set local role authenticated';
  select age_seconds, idle_seconds into v_age, v_idle from public.nrr_session_check();
  if v_age between 172790 and 172810 and v_idle = v_age then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[first check: age from auth.sessions ' || coalesce(v_age, -1) || ']'; end if;
  select idle_seconds into v_idle from public.nrr_session_check();
  if v_idle <= 2 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[activity recorded]'; end if;
  execute 'reset role';
  update nrr_private.session_activity set last_seen = clock_timestamp() - interval '8 days' where session_id = s_owner;
  update auth.sessions set created_at = clock_timestamp() - interval '31 days' where id = s_owner;
  execute 'set local role authenticated';
  select age_seconds, idle_seconds into v_age, v_idle from public.nrr_session_check();
  if v_age > 30 * 86400 and v_idle > 7 * 86400 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[reports over-age and idle]'; end if;
  begin execute 'select count(*) from nrr_private.session_activity' into n; ok := false;
  exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[authenticated reads activity table]'; end if;
  execute 'reset role';

  -- created_at missing (nullable in auth.sessions): age counts from first sight instead of failing.
  update auth.sessions set created_at = null where id = s_owner;
  execute 'set local role authenticated';
  select age_seconds, idle_seconds into v_age, v_idle from public.nrr_session_check();
  if v_age is not null and v_age < 60 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[missing created_at handled]'; end if;
  execute 'reset role';

  -- Another user's session id in the claims: nothing.
  perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'session_id', s_other)::text, true);
  execute 'set local role authenticated';
  select count(*) into n from public.nrr_session_check();
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[cannot inspect another user''s session]'; end if;
  execute 'reset role';
  perform set_config('request.jwt.claims', json_build_object('sub', u_owner)::text, true);
  execute 'set local role authenticated';
  select count(*) into n from public.nrr_session_check();
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[no session id = no result]'; end if;
  execute 'reset role';

  -- --------------------------------------------------------------- direct database access by a non-owner account
  insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status)
  values (c1, 'OA Client', 'Dental', 'Contact', 'contact@oa.test', 10, 'active');
  perform set_config('request.jwt.claim.sub', u_other::text, true);
  perform set_config('request.jwt.claims', json_build_object('sub', u_other, 'session_id', s_other)::text, true);
  execute 'set local role authenticated';
  select count(*) into n from public.nrr_clients;
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[non-staff account reads clients]'; end if;
  select count(*) into n from public.nrr_staff;
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[non-staff account reads staff]'; end if;
  begin insert into public.nrr_clients (business_name, industry, contact_name, contact_email, commission_rate) values ('X', 'X', 'X', 'x@x.test', 5); ok := false;
  exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[non-staff account creates a client]'; end if;
  begin insert into public.nrr_staff (user_id, full_name, email, role) values (u_other, 'Me', 'nrr-oa-other@nexai.test', 'owner'); ok := false;
  exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[account grants itself owner]'; end if;
  execute 'reset role';

  raise exception 'NRR_RLS_REPORT passed=% failed=% %', passed, failed, report;
end;
$test$;
