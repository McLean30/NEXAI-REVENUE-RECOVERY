-- =============================================================================
-- NRR STAGING ONLY. Gives the staging owner account access to the dashboard.
-- First create the user in the STAGING project: Authentication > Users > Add
-- user > Create new user (email + a new unique password, "Auto confirm" on).
-- Then replace the address below with that same email and run this in the
-- staging project's SQL editor. Refuses to run without the staging marker.
-- =============================================================================
do $grant$
declare v_email text := lower(btrim('staging-owner@example.com'));   -- <- the staging owner's email
begin
  if to_regclass('nrr_private.environment_marker') is null or not exists (select 1 from nrr_private.environment_marker where environment = 'staging') then
    raise exception 'REFUSED: this is not the marked staging database. Nothing was changed.';
  end if;
  if v_email = 'staging-owner@example.com' then raise exception 'Replace the placeholder email first.'; end if;
  if not exists (select 1 from auth.users where lower(email) = v_email) then
    raise exception 'No Auth user % in this project yet. Create it first (Authentication > Users).', v_email;
  end if;
  perform nrr_private.grant_staff(v_email, 'owner', 'Staging Owner');
  raise notice 'Owner access granted to %. Set NRR_OWNER_EMAIL to this address for the staging deployment.', v_email;
end;
$grant$;
