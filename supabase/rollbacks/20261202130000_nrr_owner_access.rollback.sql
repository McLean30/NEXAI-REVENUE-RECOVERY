-- ROLLBACK for 20261202130000_nrr_owner_access.sql (review before use; NOT applied).
-- Roll this back FIRST if both migrations are being rolled back. Removes only
-- the objects this migration created. Sign-in stops working until re-applied.
begin;
drop function public.nrr_login_throttle(text, text, text);
drop function public.nrr_session_check();
drop function nrr_private.new_login_throttle_secret();
drop table nrr_private.session_activity;
drop table nrr_private.login_attempts;
drop table nrr_private.login_throttle_config;
delete from supabase_migrations.schema_migrations where version = '20261202130000';
commit;
