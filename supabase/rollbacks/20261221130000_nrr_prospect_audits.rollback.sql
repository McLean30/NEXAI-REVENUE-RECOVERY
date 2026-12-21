-- Rollback for 20261221130000_nrr_prospect_audits.sql: removes prospect audits, revenue scenarios and the
-- database_audit report kind.
-- LOCAL rehearsal: scripts/db/rehearse-rollbacks.sh. Never run against Production without a backup and sign-off.
-- WARNING: deletes prospect audits, scenarios and database_audit reports (approved ones included).
begin;
select set_config('nrr.deleting_client', 'rollback', true);
delete from public.nrr_report_events where report_id in (select id from public.nrr_reports where kind = 'database_audit');
delete from public.nrr_reports where kind = 'database_audit';
alter table public.nrr_reports drop constraint nrr_reports_kind_check;
alter table public.nrr_reports add constraint nrr_reports_kind_check check (kind in ('monthly', 'weekly', 'quarterly', 'annual', 'custom', 'campaign', 'quotation', 'appointment',
  'revenue', 'commission_statement', 'reconciliation', 'internal'));
do $$
declare src text;
begin
  select pg_get_functiondef('public.nrr_generate_report(uuid, text, date, date)'::regprocedure) into src;
  execute replace(src, 'if p_kind = ''database_audit'' then raise exception ''Generate audit reports from the Database Audit page'' using errcode = ''22023''; end if;
  ', '');
end;
$$;
drop function if exists public.nrr_generate_audit_report(uuid, boolean) cascade;
drop function if exists public.nrr_build_audit_report_snapshot(uuid, boolean) cascade;
drop function if exists public.nrr_prospect_audit_convert(uuid, uuid, boolean) cascade;
drop function if exists public.nrr_prospect_audit_delete(uuid) cascade;
drop function if exists public.nrr_prospect_audit_log_event(uuid, text) cascade;
drop function if exists public.nrr_prospect_analyse(uuid, int) cascade;
drop function if exists public.nrr_prospect_audit_set_aggregate(uuid, jsonb) cascade;
drop function if exists public.nrr_prospect_audit_add_rows(uuid, jsonb) cascade;
drop function if exists public.nrr_prospect_audit_create(text, text, text, text, boolean, boolean, int) cascade;
drop function if exists nrr_private.prospect_cleanup() cascade;
drop function if exists nrr_private.prospect_log(uuid, text, jsonb) cascade;
drop function if exists public.nrr_scenario_delete(uuid) cascade;
drop function if exists public.nrr_scenario_save(uuid, uuid, uuid, text, text, jsonb, boolean) cascade;
drop function if exists public.nrr_scenario_calculate(jsonb) cascade;
drop function if exists nrr_private.calc_scenario(jsonb) cascade;
drop table if exists public.nrr_revenue_scenarios, public.nrr_prospect_audit_log, public.nrr_prospect_rows, public.nrr_prospect_audits cascade;
commit;
