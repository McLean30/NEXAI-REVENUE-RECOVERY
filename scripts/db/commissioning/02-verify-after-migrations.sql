-- =============================================================================
-- NRR commissioning: READ-ONLY verification after applying the 21 migrations.
-- Changes nothing. Query A: every row must say ok = true. Query B: row counts
-- against the backup taken by 01-backup-before-migrations.sql (edit the schema
-- name). Run again after the grant script: check 4 then reads false (expected).
-- =============================================================================

-- A. Structural and safety checks
with expected(version) as (values
  ('20261219120000'), ('20261219130000'), ('20261219140000'), ('20261219150000'), ('20261219160000'),
  ('20261220120000'), ('20261220130000'), ('20261220140000'), ('20261220150000'), ('20261220160000'), ('20261220170000'),
  ('20261221120000'), ('20261221130000'), ('20261222120000'), ('20261222130000'), ('20261222140000'), ('20261222150000'),
  ('20261222160000'), ('20261223120000'), ('20261224120000'), ('20261225120000'))
select '01 all 21 migrations recorded' as check_name, count(*) = 21 as ok, count(*) || ' of 21' as detail
from expected e join supabase_migrations.schema_migrations m on m.version = e.version
union all
select '02 every public nrr_* table has RLS on', count(*) = 0, coalesce(string_agg(c.relname, ', '), 'all on')
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind = 'r' and c.relname like 'nrr\_%' and not c.relrowsecurity
union all
select '03 anon cannot read any nrr_* table', count(*) = 0, coalesce(string_agg(table_name, ', '), 'none readable')
from information_schema.role_table_grants where grantee = 'anon' and table_schema = 'public' and table_name like 'nrr\_%' and privilege_type = 'SELECT'
union all
select '04 service functions still closed to anon (true until the grant script runs)',
  not has_function_privilege('anon', 'public.nrr_unsubscribe(text, text, uuid, boolean, text)', 'execute')
  and not has_function_privilege('anon', 'public.nrr_followup_dispatch_begin(text, uuid, text)', 'execute'), 'nrr_unsubscribe, nrr_followup_dispatch_begin'
union all
select '05 no emergency stop engaged by the migration', count(*) filter (where paused) = 0, count(*) || ' controls present'
from public.nrr_integration_controls
union all
select '06 live database switches all off',
  not coalesce((select enabled from nrr_private.personal_email_config where id = 1), false)
  and not coalesce((select enabled from nrr_private.reply_send_config where id = 1), false)
  and not coalesce((select dispatch_enabled from nrr_private.followup_config where id = 1), false), 'personalised email, replies, follow-up dispatch'
union all
select '07 email capture (NRR 06) function present', to_regprocedure('public.nrr_capture_inbound_reply(text, jsonb)') is not null, 'nrr_capture_inbound_reply(text, jsonb)'
union all
select '08 nothing sent by the new channels',
  (select count(*) from public.nrr_sms_messages where status <> 'simulated') = 0
  and (select count(*) from public.nrr_campaign_recipient_sends) = 0
  and (select count(*) from public.nrr_followup_attempts where status in ('accepted', 'sent', 'delivered', 'uncertain')) = 0, 'expected zero right after migrating'
union all
select '09 unsubscribe function present', to_regprocedure('public.nrr_unsubscribe(text, text, uuid, boolean, text)') is not null, 'nrr_unsubscribe'
union all
select '10 integration secret not yet set (set only at activation)',
  coalesce((select secret_sha256 is null from nrr_private.integration_config where id = 1), true), 'nrr_private.integration_config'
order by 1;

-- B. Row counts against the backup: "now" must be >= "at_backup" for every table.
-- select m.source, m.row_count as at_backup,
--   (xpath('/row/n/text()', query_to_xml(format('select count(*) as n from %s', m.source), false, true, '')))[1]::text::bigint as now
-- from nrr_backup_YYYYMMDDc.backup_manifest m order by 1;
