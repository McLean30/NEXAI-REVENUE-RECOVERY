-- Rollback for 20261220160000_nrr_reports_overview.sql: removes client reports, Revenue Overview and client-deletion financial retention.
-- LOCAL rehearsal: scripts/db/rehearse-rollbacks.sh. Never run against Production without a backup and sign-off.
-- WARNING: drops the rows held in these tables. Payments and commission records should be exported first.
begin;
select set_config('nrr.deleting_client', 'rollback', true);
-- Restore nrr_delete_client to its 20261219150000_nrr_atlas.sql form (removes the retention check
-- and the Revenue Intelligence deletes added by this migration).
do $$
declare src text;
begin
  select pg_get_functiondef('public.nrr_delete_client(uuid, text)'::regprocedure) into src;
  src := regexp_replace(src, '-- Financial and reporting history must be retained.*?delete from public\.nrr_quotation_imports where client_id = p_client_id;\s*', '');
  src := replace(src, 'delete from public.nrr_quotation_links where client_id = p_client_id;
  delete from public.nrr_quotations', 'delete from public.nrr_quotations');
  execute src;
end;
$$;
delete from public.nrr_notification_events where type = 'report_review';
alter table public.nrr_notification_events drop constraint nrr_notification_events_type_check;
alter table public.nrr_notification_events add constraint nrr_notification_events_type_check
  check (type in ('test', 'new_reply', 'interested_lead', 'callback_request', 'unsubscribe_complaint', 'campaign_error'));

drop table if exists public.nrr_report_events, public.nrr_report_settings, public.nrr_reports cascade;
drop function if exists public.nrr_build_report_snapshot(uuid,date,date,boolean) cascade;
drop function if exists public.nrr_generate_report(uuid,text,date,date) cascade;
drop function if exists public.nrr_prepare_monthly_reports(date) cascade;
drop function if exists nrr_private.can_report_on(uuid) cascade;
drop function if exists nrr_private.guard_report() cascade;
drop function if exists nrr_private.period_metrics(uuid,date,date) cascade;
drop function if exists nrr_private.rate(numeric,numeric) cascade;
drop function if exists public.nrr_report_approve(uuid,text) cascade;
drop function if exists public.nrr_report_record_distribution(uuid,text) cascade;
drop function if exists public.nrr_report_set_pdf_hash(uuid,text) cascade;
drop function if exists public.nrr_revenue_overview(uuid,date,date,text,text,uuid) cascade;
drop function if exists public.nrr_revenue_by_campaign(uuid,date,date) cascade;
commit;
