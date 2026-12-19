-- Rollback for 20261219120000_nrr_multichannel_contacts.sql
-- Run only if the migration must be undone BEFORE any SMS suppression or
-- mobile-only customer exists (those rows would violate the old constraints;
-- the guarded deletes below remove them and are reported by the counts).
begin;
select count(*) as sms_or_all_suppressions from public.nrr_contact_suppressions where channel <> 'email';
select count(*) as mobile_only_contacts from public.nrr_contacts where email is null and phone is null;
drop table if exists public.nrr_quotations;
drop trigger if exists nrr_contacts_guard_sms on public.nrr_contacts;
drop trigger if exists nrr_contacts_sms_history on public.nrr_contacts;
drop function if exists nrr_private.guard_contact_sms();
drop function if exists nrr_private.contact_sms_history();
delete from public.nrr_contact_suppressions where channel <> 'email' or email is null;
drop index if exists public.nrr_contact_suppressions_active_phone_idx;
alter table public.nrr_contact_suppressions drop constraint if exists nrr_suppressions_channel_target,
  drop column if exists channel, drop column if exists phone_e164;
alter table public.nrr_contact_suppressions alter column email set not null;
-- Restore the previous guard_suppression() and suppression_history() from
-- 20261125155735_nrr_customer_databases.sql (re-run those two CREATE OR REPLACE blocks).
delete from public.nrr_contacts where email is null and phone is null;
alter table public.nrr_contacts drop constraint nrr_contacts_email_or_phone;
alter table public.nrr_contacts add constraint nrr_contacts_email_or_phone check (email is not null or phone is not null);
drop index if exists public.nrr_contacts_client_mobile_only_idx;
drop index if exists public.nrr_contacts_client_mobile_idx;
drop index if exists public.nrr_contacts_next_service_idx;
alter table public.nrr_contacts
  drop column mobile_e164, drop column sms_eligibility_status, drop column sms_consent_date, drop column sms_consent_source,
  drop column sms_evidence_reference, drop column sms_eligibility_reviewed_by, drop column sms_eligibility_reviewed_at,
  drop column preferred_channel, drop column last_email_contact_at, drop column last_sms_contact_at,
  drop column last_email_response_at, drop column last_sms_response_at, drop column postcode, drop column locality,
  drop column last_completed_service, drop column last_service_date, drop column next_service_due,
  drop column historical_value_pence, drop column outstanding_quote_refs;
drop function if exists nrr_private.contact_sms_number(text, text);
commit;
