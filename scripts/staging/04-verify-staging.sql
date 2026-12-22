-- =============================================================================
-- NRR STAGING: READ-ONLY checks after setup. Changes nothing. Every row must
-- say ok = true before internal testing starts.
-- =============================================================================
select '01 staging marker present' as check_name,
  to_regclass('nrr_private.environment_marker') is not null as ok, 'nrr_private.environment_marker' as detail
union all
select '02 all 37 migrations recorded', count(*) = 37, count(*) || ' of 37' from supabase_migrations.schema_migrations where version between '20261125000000' and '20261225999999'
union all
select '03 RLS on every public nrr_* table', count(*) = 0, coalesce(string_agg(c.relname, ', '), 'all on')
from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and c.relname like 'nrr\_%' and not c.relrowsecurity
union all
select '04 anon cannot read any nrr_* table', count(*) = 0, coalesce(string_agg(table_name, ', '), 'none readable')
from information_schema.role_table_grants where grantee = 'anon' and table_schema = 'public' and table_name like 'nrr\_%' and privilege_type = 'SELECT'
union all
select '05 integration secret unset (every service function refuses)', (select secret_sha256 is null from nrr_private.integration_config where id = 1), 'nrr_private.integration_config'
union all
select '06 service functions closed to API roles', not has_function_privilege('anon', 'public.nrr_unsubscribe(text, text, uuid, boolean, text)', 'execute')
  and not has_function_privilege('anon', 'public.nrr_followup_dispatch_begin(text, uuid, text)', 'execute'), 'grant script not run'
union all
select '07 live database switches off', not coalesce((select enabled from nrr_private.personal_email_config where id = 1), false)
  and not coalesce((select enabled from nrr_private.reply_send_config where id = 1), false)
  and not coalesce((select dispatch_enabled from nrr_private.followup_config where id = 1), false), 'personalised email, replies, follow-ups'
union all
select '08 nothing scheduled', not exists (select 1 from pg_namespace where nspname = 'cron'), 'pg_cron not installed by NRR'
union all
select '09 exactly one active owner', (select count(*) from public.nrr_staff where role = 'owner' and is_active) = 1, 'nrr_staff'
union all
select '10 fictional data only (every customer email ends .test)', not exists (select 1 from public.nrr_contacts where email is not null and email !~ '\.test$'), 'nrr_contacts'
union all
select '11 several clients seeded', (select count(*) from public.nrr_clients) >= 2, (select count(*) from public.nrr_clients) || ' clients'
union all
select '12 nothing sent', (select count(*) from public.nrr_campaign_recipient_sends where status in ('accepted', 'uncertain', 'reconciled_sent')) = 0
  and (select count(*) from public.nrr_sms_messages where status not in ('simulated', 'queued')) = 0, 'individual emails, SMS'
order by 1;
