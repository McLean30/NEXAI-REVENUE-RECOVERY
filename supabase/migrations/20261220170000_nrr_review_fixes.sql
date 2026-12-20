-- =============================================================================
-- Review fixes for the ten unapplied migrations (20261219120000–20261220160000)
--
-- STATUS: prepared and tested locally only. NOT applied to any shared database.
--
--   1. Indexes for foreign keys and report queries that had no supporting index.
--   2. One financial system: the legacy Revenue & Commissions ledger
--      (nrr_revenue_entries) becomes read-only history for API users. Existing
--      rows are kept untouched; their payment status can still be moved on
--      (to close out commission already owed) and they can be archived, but no
--      new legacy sales are recorded and amounts, rates and links can't change.
--      New sales are recorded in Jobs & Payments. Revenue Intelligence never
--      adds legacy amounts to its own totals, flags a job whose lead already has
--      a legacy sale, and charges no new commission on it.
--   3. nrr_revenue_ledger_totals(): one place for per-client revenue and
--      commission figures used by the dashboard and client pages.
-- ROLLBACK: supabase/rollbacks/20261220170000_nrr_review_fixes.rollback.sql
-- =============================================================================

-- 1. Indexes ------------------------------------------------------------------
create index if not exists nrr_sms_messages_batch_idx on public.nrr_sms_messages (batch_id);
create index if not exists nrr_sms_messages_contact_idx on public.nrr_sms_messages (contact_id);
create index if not exists nrr_inbound_sms_contact_idx on public.nrr_inbound_sms (contact_id) where contact_id is not null;
create index if not exists nrr_inbound_sms_campaign_idx on public.nrr_inbound_sms (sms_campaign_id) where sms_campaign_id is not null;
create index if not exists nrr_sms_provider_results_message_idx on public.nrr_sms_provider_results (message_id);
create index if not exists nrr_atlas_conversations_client_idx on public.nrr_atlas_conversations (client_id) where client_id is not null;
create index if not exists nrr_replies_client_received_idx on public.nrr_replies (client_id, (coalesce(received_at, created_at)));
create index if not exists nrr_quotation_events_client_stage_idx on public.nrr_quotation_events (client_id, occurred_at) where kind = 'stage';
create index if not exists nrr_quotation_documents_quotation_idx on public.nrr_quotation_documents (quotation_id);
create index if not exists nrr_capacity_waitlist_contact_idx on public.nrr_capacity_waitlist (contact_id);
create index if not exists nrr_jobs_campaign_idx on public.nrr_jobs (campaign_id) where campaign_id is not null;
create index if not exists nrr_jobs_reply_idx on public.nrr_jobs (reply_id) where reply_id is not null;
create index if not exists nrr_payments_refund_of_idx on public.nrr_payments (refund_of) where refund_of is not null;
create index if not exists nrr_payments_corrects_idx on public.nrr_payments (corrects) where corrects is not null;
create index if not exists nrr_lead_outcomes_job_idx on public.nrr_lead_outcomes (job_id) where job_id is not null;
create index if not exists nrr_lead_outcomes_handed_idx on public.nrr_lead_outcomes (client_id, handed_over_at);
create index if not exists nrr_outcome_tokens_outcome_idx on public.nrr_outcome_tokens (outcome_id);
create index if not exists nrr_report_events_report_idx on public.nrr_report_events (report_id, occurred_at);
create index if not exists nrr_capacity_claims_confirmed_idx on public.nrr_capacity_claims (client_id, confirmed_at) where confirmed_at is not null;

-- 2. Legacy ledger is history -------------------------------------------------
create function nrr_private.legacy_revenue_history_only() returns trigger
language plpgsql set search_path = '' as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if tg_op = 'INSERT' then
    raise exception 'New sales are recorded in Revenue Intelligence → Jobs & Payments. The old Revenue & Commissions page is kept as read-only history.'
      using errcode = 'P0001';
  end if;
  if row(new.client_id, new.reply_id, new.contact_id, new.campaign_id, new.description, new.sale_date, new.sale_amount_pence, new.commission_rate)
     is distinct from row(old.client_id, old.reply_id, old.contact_id, old.campaign_id, old.description, old.sale_date, old.sale_amount_pence, old.commission_rate) then
    raise exception 'Historical sales can''t be changed. Record corrections in Jobs & Payments.' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
create trigger nrr_revenue_entries_history_only before insert or update on public.nrr_revenue_entries
  for each row execute function nrr_private.legacy_revenue_history_only();
comment on table public.nrr_revenue_entries is
  'Legacy Revenue & Commissions ledger, kept as read-only history (20261220170000). Never added to Revenue Intelligence totals.';
revoke all on function nrr_private.legacy_revenue_history_only() from public, anon, authenticated;

-- 3. Per-client ledger totals ------------------------------------------------------
/**
 * All-time confirmed revenue per visible client from the payment ledger, and
 * commission figures for owners/admins only (null for everyone else).
 */
create function public.nrr_revenue_ledger_totals()
returns table (client_id uuid, recovered_pence bigint, commission_earned_pence bigint, commission_received_pence bigint, commission_outstanding_pence bigint)
language plpgsql stable security definer set search_path = '' as $$
declare admin boolean := nrr_private.is_admin();
begin
  return query
  with cl as (select c.id from public.nrr_clients c where nrr_private.can_view_client(c.id)),
  rev as (select p.client_id, sum(p.amount_pence)::bigint s from public.nrr_payments p join cl on cl.id = p.client_id where nrr_private.payment_recognised(p.id) group by 1),
  com as (select e.client_id,
            sum(e.amount_pence) filter (where e.kind in ('commission', 'refund_adjustment', 'correction') and e.payment_id is not null)::bigint earned,
            sum(e.amount_pence) filter (where e.kind = 'received')::bigint received,
            sum(nrr_private.balance_effect(e.kind, e.amount_pence))::bigint outstanding
          from public.nrr_commission_entries e join cl on cl.id = e.client_id group by 1)
  select cl.id, coalesce(rev.s, 0),
    case when admin then coalesce(com.earned, 0) end, case when admin then coalesce(com.received, 0) end, case when admin then coalesce(com.outstanding, 0) end
  from cl left join rev on rev.client_id = cl.id left join com on com.client_id = cl.id;
end;
$$;
revoke all on function public.nrr_revenue_ledger_totals() from public, anon;
grant execute on function public.nrr_revenue_ledger_totals() to authenticated;
