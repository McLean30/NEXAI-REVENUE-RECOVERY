-- Rollback for 20261220170000_nrr_review_fixes.sql: re-opens the legacy ledger for new entries,
-- removes the ledger totals function and the added indexes. No data is changed.
begin;
drop function if exists public.nrr_revenue_ledger_totals() cascade;
drop trigger if exists nrr_revenue_entries_history_only on public.nrr_revenue_entries;
drop function if exists nrr_private.legacy_revenue_history_only() cascade;
comment on table public.nrr_revenue_entries is null;
drop index if exists public.nrr_sms_messages_batch_idx, public.nrr_sms_messages_contact_idx, public.nrr_inbound_sms_contact_idx,
  public.nrr_inbound_sms_campaign_idx, public.nrr_sms_provider_results_message_idx, public.nrr_atlas_conversations_client_idx,
  public.nrr_replies_client_received_idx, public.nrr_quotation_events_client_stage_idx, public.nrr_quotation_documents_quotation_idx,
  public.nrr_capacity_waitlist_contact_idx, public.nrr_jobs_campaign_idx, public.nrr_jobs_reply_idx, public.nrr_payments_refund_of_idx,
  public.nrr_payments_corrects_idx, public.nrr_lead_outcomes_job_idx, public.nrr_lead_outcomes_handed_idx, public.nrr_outcome_tokens_outcome_idx,
  public.nrr_report_events_report_idx, public.nrr_capacity_claims_confirmed_idx;
commit;
