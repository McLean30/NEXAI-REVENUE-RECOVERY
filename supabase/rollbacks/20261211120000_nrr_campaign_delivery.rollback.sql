-- =============================================================================
-- ROLLBACK of 20261211120000_nrr_campaign_delivery.sql (owner-approved only).
-- Removes client senders and the live delivery record. REFUSES if any campaign
-- has a live draft, approval or send recorded (that history must be kept or
-- exported first), so nothing about a real send is silently lost.
-- =============================================================================
begin;
do $$
begin
  if exists (select 1 from public.nrr_campaigns where live_draft or approved_at is not null or send_status is not null) then
    raise exception 'Live drafts, approvals or sends are recorded; export them before rolling back. Nothing was changed.';
  end if;
  if exists (select 1 from public.nrr_campaigns where brevo_campaign_status is not null and brevo_campaign_status <> 'draft') then
    raise exception 'A campaign has a Brevo status other than draft. Nothing was changed.';
  end if;
end $$;
drop function public.nrr_set_client_sender(uuid, text, text);
drop function public.nrr_record_live_brevo_draft(uuid, text, bigint, text, text, text, integer, text, text, boolean);
drop function public.nrr_record_campaign_brevo_check(uuid, text, boolean, jsonb, jsonb, timestamptz);
drop function public.nrr_approve_campaign_send(uuid, text);
drop function public.nrr_revoke_campaign_approval(uuid);
drop function public.nrr_begin_campaign_send(uuid, text);
drop function public.nrr_finish_campaign_send(uuid, text, jsonb);
drop trigger nrr_campaigns_guard_delivery on public.nrr_campaigns;
drop trigger nrr_clients_guard_sender on public.nrr_clients;
drop function nrr_private.guard_campaign_delivery();
drop function nrr_private.guard_client_sender();
drop function nrr_private.campaign_reply_to_ok(uuid, text);
drop function nrr_private.require_admin();
drop index public.nrr_campaigns_send_status_idx;
alter table public.nrr_campaigns
  drop constraint nrr_campaigns_live_draft_complete, drop constraint nrr_campaigns_approval_complete,
  drop constraint nrr_campaigns_send_complete, drop constraint nrr_campaigns_sent_at,
  drop column live_draft, drop column brevo_list_id, drop column sender_email, drop column sender_name, drop column reply_to,
  drop column recipient_count, drop column audience_sha256, drop column brevo_verified_at, drop column approved_at, drop column approved_by,
  drop column approval_fingerprint, drop column send_status, drop column send_requested_at, drop column send_requested_by, drop column sent_at,
  drop column brevo_error, drop column brevo_stats, drop column brevo_checked_at,
  drop constraint nrr_campaigns_brevo_campaign_status_check, drop constraint nrr_campaigns_brevo_consistent;
alter table public.nrr_campaigns
  add constraint nrr_campaigns_brevo_campaign_status_check check (brevo_campaign_status is null or brevo_campaign_status = 'draft'),
  add constraint nrr_campaigns_brevo_consistent check (
    (brevo_campaign_id is null and brevo_campaign_status is null and brevo_created_at is null)
    or (brevo_campaign_id is not null and brevo_campaign_status = 'draft' and brevo_created_at is not null));
drop index public.nrr_clients_sender_email_idx;
alter table public.nrr_clients drop constraint nrr_clients_sender_complete,
  drop column sender_name, drop column sender_email, drop column sender_updated_at;
commit;
