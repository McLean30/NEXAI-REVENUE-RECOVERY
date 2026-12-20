-- Rollback for 20261220120000_nrr_quotation_recovery.sql: removes quotation recovery (stages, versions, imports, scoring, recovery campaigns).
-- LOCAL rehearsal: scripts/db/rehearse-rollbacks.sh. Never run against Production without a backup and sign-off.
-- WARNING: drops the rows held in these tables. Payments and commission records should be exported first.
begin;
select set_config('nrr.deleting_client', 'rollback', true);
drop table if exists public.nrr_quotation_documents, public.nrr_quotation_events, public.nrr_quotation_imports, public.nrr_quotation_links, public.nrr_quotation_versions, public.nrr_recovery_score_config cascade;
drop function if exists public.nrr_create_quotation_recovery_campaign(uuid,uuid[],text,text,text,text,text) cascade;
drop function if exists public.nrr_import_quotations(uuid,text,text,jsonb,boolean) cascade;
drop function if exists nrr_private.append_only() cascade;
drop function if exists nrr_private.default_score_weights() cascade;
drop function if exists nrr_private.guard_quotation() cascade;
drop function if exists nrr_private.quotation_band(integer) cascade;
drop function if exists nrr_private.quotation_contacted_from_campaign() cascade;
drop function if exists nrr_private.quotation_eligibility(uuid,integer) cascade;
drop function if exists nrr_private.quotation_reply_link() cascade;
drop function if exists nrr_private.quotation_score(uuid) cascade;
drop function if exists nrr_private.quotation_transition_allowed(text,text) cascade;
drop function if exists public.nrr_quotation_move(uuid[],text,text) cascade;
drop function if exists public.nrr_quotation_price_review(uuid,bigint,text) cascade;
drop function if exists public.nrr_quotation_report(uuid) cascade;
drop function if exists public.nrr_quotation_set_customer(uuid,uuid) cascade;
drop function if exists public.nrr_rescore_quotations(uuid,uuid[]) cascade;
-- Quotation fields added by this migration (their contents are lost on rollback).
drop index if exists public.nrr_quotations_client_stage_idx, public.nrr_quotations_client_score_idx, public.nrr_quotations_contact_idx;
alter table public.nrr_quotations drop constraint if exists nrr_quotations_dates;
alter table public.nrr_quotations
  drop column if exists external_customer_ref, drop column if exists enquiry_ref, drop column if exists service_category,
  drop column if exists proposed_work, drop column if exists revised_amount_pence, drop column if exists vat_treatment,
  drop column if exists salesperson, drop column if exists postcode, drop column if exists recovery_stage, drop column if exists stage_changed_at,
  drop column if exists loss_reason, drop column if exists objections, drop column if exists previous_contact, drop column if exists assigned_to,
  drop column if exists followup_attempts, drop column if exists last_contacted_at, drop column if exists notes,
  drop column if exists price_review_required, drop column if exists price_review_reason, drop column if exists price_reviewed_at,
  drop column if exists price_reviewed_by, drop column if exists score, drop column if exists score_reasons, drop column if exists eligibility,
  drop column if exists scored_at, drop column if exists match_status, drop column if exists match_candidates, drop column if exists import_id,
  drop column if exists version, drop column if exists updated_by;
-- Original status values (declined -> lost, unknown -> outstanding).
alter table public.nrr_quotations drop constraint if exists nrr_quotations_status_check;
update public.nrr_quotations set status = 'lost' where status = 'declined';
update public.nrr_quotations set status = 'outstanding' where status = 'unknown';
alter table public.nrr_quotations add constraint nrr_quotations_status_check check (status in ('outstanding', 'accepted', 'lost', 'expired', 'withdrawn'));
comment on column public.nrr_quotations.status is null;
comment on column public.nrr_quotations.amount_pence is null;

-- Audit entities and read policy as in 20261219130000_nrr_sms_foundations.sql.
delete from public.nrr_audit_events where entity in ('quotation_import', 'capacity', 'job', 'payment', 'commission', 'agreement', 'report', 'operating_cost', 'outcome');
alter table public.nrr_audit_events drop constraint nrr_audit_events_entity_check;
alter table public.nrr_audit_events add constraint nrr_audit_events_entity_check
  check (entity in ('client', 'client_access', 'staff', 'contact_import', 'segment', 'suppression', 'contact',
                    'campaign_analysis', 'campaign', 'reply', 'revenue_entry',
                    'push_subscription', 'notification_preferences', 'eligibility_batch',
                    'lead_activity', 'inbound_message',
                    'sms_campaign', 'sms_device', 'inbound_sms', 'quotation', 'atlas_conversation'));
drop policy "nrr audit readable by admins or permitted client staff" on public.nrr_audit_events;
create policy "nrr audit readable by admins or permitted client staff" on public.nrr_audit_events
  for select to authenticated
  using (
    nrr_private.is_admin()
    or (entity in ('client', 'contact_import', 'segment', 'suppression', 'contact', 'campaign_analysis', 'campaign', 'reply',
                   'revenue_entry', 'eligibility_batch', 'lead_activity', 'inbound_message', 'sms_campaign', 'inbound_sms', 'quotation')
        and client_id is not null and nrr_private.can_view_client(client_id))
  );

commit;
