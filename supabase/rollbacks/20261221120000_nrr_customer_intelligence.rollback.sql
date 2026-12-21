-- Rollback for 20261221120000_nrr_customer_intelligence.sql: removes Customer Intelligence (catalogue,
-- cross-selling rules, opportunities, scanner, contact protections, dynamic segments, audit, profile).
-- LOCAL rehearsal: scripts/db/rehearse-rollbacks.sh. Never run against Production without a backup and sign-off.
-- WARNING: deletes opportunities and their history, the service catalogue, rules, customer notes/tags
-- and dynamic segments. Draft campaigns created from opportunities are kept (as ordinary drafts).
begin;
select set_config('nrr.deleting_client', 'rollback', true);

-- nrr_delete_client: remove the Customer Intelligence deletes.
do $$
declare src text;
begin
  select pg_get_functiondef('public.nrr_delete_client(uuid, text)'::regprocedure) into src;
  src := replace(src, 'delete from public.nrr_opportunity_events where client_id = p_client_id;
  delete from public.nrr_opportunities where client_id = p_client_id;
  delete from public.nrr_opportunity_scans where client_id = p_client_id;
  delete from public.nrr_contact_intel where client_id = p_client_id;
  delete from public.nrr_cross_sell_rules where client_id = p_client_id;
  delete from public.nrr_service_catalogue where client_id = p_client_id;
  delete from public.nrr_intel_settings where client_id = p_client_id;
  ', '');
  execute src;
end;
$$;

-- Dynamic segments: members first (excluded rows are append-protected only outside deletion), then the segments.
delete from public.nrr_segment_members where segment_id in (select id from public.nrr_segments where kind = 'dynamic');
update public.nrr_campaigns set segment_id = null where segment_id in (select id from public.nrr_segments where kind = 'dynamic');
delete from public.nrr_segments where kind = 'dynamic';
alter table public.nrr_segments drop constraint nrr_segments_kind_check;
alter table public.nrr_segments add constraint nrr_segments_kind_check check (kind in ('filter', 'membership'));
do $$
declare src text;
begin
  select pg_get_functiondef('nrr_private.guard_segment_member()'::regprocedure) into src;
  execute replace(src, 'if v_kind is null or v_kind not in (''membership'', ''dynamic'') then', 'if v_kind is distinct from ''membership'' then');
end;
$$;

drop trigger if exists nrr_sms_messages_protection on public.nrr_sms_messages;

drop function if exists public.nrr_customer_profile(uuid) cascade;
drop function if exists public.nrr_customer_intel_overview(uuid) cascade;
drop function if exists public.nrr_dynamic_segment_create_draft(uuid, text, text, text, text, text) cascade;
drop function if exists public.nrr_dynamic_segment_archive(uuid, boolean) cascade;
drop function if exists public.nrr_dynamic_segment_duplicate(uuid) cascade;
drop function if exists public.nrr_dynamic_segment_recalculate(uuid) cascade;
drop function if exists public.nrr_dynamic_segment_save(uuid, uuid, text, text, jsonb) cascade;
drop function if exists nrr_private.dynamic_segment_refresh(uuid) cascade;
drop function if exists public.nrr_dynamic_segment_preview(uuid, jsonb, int) cascade;
drop function if exists nrr_private.segment_rule_leaves(jsonb) cascade;
drop function if exists nrr_private.segment_rule_sql(jsonb) cascade;
drop function if exists nrr_private.segment_rule_match(jsonb, jsonb) cascade;
drop function if exists nrr_private.validate_segment_rule(jsonb, int) cascade;
drop function if exists nrr_private.segment_fields() cascade;
drop function if exists public.nrr_database_audit(uuid) cascade;
drop function if exists public.nrr_contact_intel_save(uuid, text[], uuid, text, date, text) cascade;
drop function if exists public.nrr_intel_approve(text, uuid, boolean) cascade;
drop function if exists public.nrr_intel_settings_save(uuid, jsonb) cascade;
drop function if exists public.nrr_opportunity_create_draft(uuid, uuid[], text, text, text, text, text) cascade;
drop function if exists public.nrr_opportunity_update(uuid[], boolean, uuid, text, date, text) cascade;
drop function if exists public.nrr_opportunity_move(uuid[], text, text, date, text) cascade;
drop function if exists nrr_private.opportunity_transition_ok(text, text) cascade;
drop function if exists nrr_private.run_scheduled_scans() cascade;
drop function if exists public.nrr_run_opportunity_scan(uuid, text, text[]) cascade;
drop function if exists public.nrr_finish_opportunity_scan(uuid, text) cascade;
drop function if exists nrr_private.finish_scan(uuid, text) cascade;
drop function if exists public.nrr_run_opportunity_scan_client(uuid, uuid) cascade;
drop function if exists nrr_private.scan_client(uuid, uuid) cascade;
drop function if exists public.nrr_start_opportunity_scan(uuid, text, text[]) cascade;
drop function if exists nrr_private.scan_types() cascade;
drop function if exists nrr_private.allocate_opportunity_revenue(uuid) cascade;
drop function if exists nrr_private.refresh_opportunity_outcomes(uuid) cascade;
drop function if exists nrr_private.greatest_stage(text, text) cascade;
drop function if exists nrr_private.opportunity_stage_rank(text) cascade;
drop function if exists nrr_private.opportunity_category(text) cascade;
drop function if exists nrr_private.opportunity_candidates(uuid, uuid[]) cascade;
drop function if exists nrr_private.opportunity_priority(jsonb, jsonb) cascade;
drop function if exists nrr_private.contact_facts(uuid, uuid) cascade;
drop function if exists nrr_private.contact_services(uuid) cascade;
drop function if exists nrr_private.sms_message_protection() cascade;
drop function if exists public.nrr_contact_check(uuid) cascade;
drop function if exists nrr_private.contact_protections(uuid, uuid) cascade;
drop function if exists nrr_private.in_areas(text, text[]) cascade;
drop function if exists nrr_private.outward(text) cascade;
drop function if exists nrr_private.months_between(date, date) cascade;
drop function if exists nrr_private.london_today() cascade;
drop function if exists public.nrr_service_catalogue_add_templates(uuid, text) cascade;

drop table if exists public.nrr_scan_schedule, public.nrr_opportunity_scans, public.nrr_opportunity_events, public.nrr_opportunities,
  public.nrr_contact_intel, public.nrr_cross_sell_rules, public.nrr_service_catalogue, public.nrr_intel_settings cascade;
drop function if exists nrr_private.guard_opportunity() cascade;
drop function if exists nrr_private.guard_cross_sell_rule() cascade;
drop function if exists nrr_private.guard_service() cascade;
drop function if exists nrr_private.intel_settings(uuid) cascade;
drop function if exists nrr_private.default_opportunity_weights() cascade;

delete from public.nrr_audit_events where entity in ('opportunity', 'service', 'cross_sell_rule', 'intel_settings', 'prospect_audit', 'scenario');
alter table public.nrr_audit_events drop constraint nrr_audit_events_entity_check;
alter table public.nrr_audit_events add constraint nrr_audit_events_entity_check
  check (entity in ('client', 'client_access', 'staff', 'contact_import', 'segment', 'suppression', 'contact',
                    'campaign_analysis', 'campaign', 'reply', 'revenue_entry',
                    'push_subscription', 'notification_preferences', 'eligibility_batch',
                    'lead_activity', 'inbound_message',
                    'sms_campaign', 'sms_device', 'inbound_sms', 'quotation', 'atlas_conversation',
                    'quotation_import', 'capacity', 'job', 'payment', 'commission', 'agreement', 'report', 'operating_cost', 'outcome'));
commit;
