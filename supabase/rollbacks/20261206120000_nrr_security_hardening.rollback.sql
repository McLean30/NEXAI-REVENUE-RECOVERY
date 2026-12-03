-- ROLLBACK for 20261206120000_nrr_security_hardening.sql  (review before use; NOT applied)
-- Restores the function privileges exactly as Phase 4 left them. No data is
-- touched. Rolling back RE-OPENS anonymous access to both functions, so only
-- do this if the hardening itself breaks sign-in (it should not: sign-in uses
-- nrr_login_throttle, which is unchanged). Run in ONE transaction.
begin;
grant execute on function public.nrr_session_check() to anon;
do $$
begin
  if to_regprocedure('public.nrr_capture_inbound_reply(text, jsonb)') is not null then
    execute 'grant execute on function public.nrr_capture_inbound_reply(text, jsonb) to anon, authenticated';
  end if;
end $$;
delete from supabase_migrations.schema_migrations where version = '20261206120000';
commit;
