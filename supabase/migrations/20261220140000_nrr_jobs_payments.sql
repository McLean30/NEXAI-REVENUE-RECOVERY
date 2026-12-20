-- =============================================================================
-- Revenue Intelligence 3/5: Jobs, payment ledger, attribution and client outcomes
--
-- STATUS: prepared and tested locally only. NOT applied to any shared database.
--
--   * nrr_jobs            one record per opportunity from lead to payment; at most
--                         ONE active job per quotation, per appointment claim and
--                         per lead, so revenue can't be counted twice across
--                         channels, campaigns, quotations or appointments
--   * nrr_payments        append-only ledger: deposits, part/final payments,
--                         refunds (linked to the payment refunded), credit notes
--                         and signed corrections. Duplicate external references,
--                         provider events and idempotency keys are refused.
--                         Only verification/dispute fields can change later.
--   * confirmed recovered revenue = verified, undisputed payments on jobs whose
--     attribution to NRR has been reviewed and accepted (nrr_private.payment_recognised)
--   * nrr_attribution_issues  review queue (unreviewed, suspicious timing,
--                         look-alike duplicates, refunds beyond payments)
--   * nrr_lead_outcomes   what happened after each handover (created when a lead
--                         is marked handed over), outstanding-outcomes queue
--   * nrr_outcome_tokens  expiring, revocable, single-lead client update links
--                         (hash only; secret-gated; NOT granted — nothing is sent)
-- Amounts in integer pence; business dates are Europe/London dates.
-- ROLLBACK: supabase/rollbacks/20261220140000_nrr_jobs_payments.rollback.sql
-- =============================================================================

create table public.nrr_jobs (
  id                     uuid primary key default gen_random_uuid(),
  client_id              uuid not null references public.nrr_clients (id) on delete restrict,
  contact_id             uuid,
  external_ref           text check (char_length(external_ref) <= 100),
  campaign_id            uuid references public.nrr_campaigns (id) on delete set null,
  sms_campaign_id        uuid,
  reply_id               uuid references public.nrr_replies (id) on delete set null,
  quotation_id           uuid references public.nrr_quotations (id) on delete set null,
  capacity_claim_id      uuid references public.nrr_capacity_claims (id) on delete set null,
  service_category       text check (char_length(service_category) <= 120),
  description            text not null check (char_length(btrim(description)) between 1 and 500),
  attribution_source     text not null default 'manual' check (attribution_source in ('quotation_recovery', 'fill_my_diary', 'reply', 'reactivation', 'manual')),
  channel                text not null default 'unknown' check (channel in ('email', 'sms', 'both', 'phone', 'other', 'unknown')),
  lead_received_on       date not null default ((now() at time zone 'Europe/London')::date),
  estimated_value_pence  bigint check (estimated_value_pence is null or estimated_value_pence >= 0),
  accepted_value_pence   bigint check (accepted_value_pence is null or accepted_value_pence >= 0),
  invoiced_value_pence   bigint check (invoiced_value_pence is null or invoiced_value_pence >= 0),
  completed_on           date,
  stage                  text not null default 'lead_received' check (stage in (
                           'lead_received', 'qualified', 'handed_to_client', 'appointment_arranged', 'quotation_issued', 'accepted', 'job_booked',
                           'in_progress', 'completed', 'invoiced', 'partially_paid', 'paid', 'cancelled', 'refunded', 'disputed', 'lost')),
  attribution_status     text not null default 'unreviewed' check (attribution_status in ('unreviewed', 'attributed', 'not_attributed', 'disputed')),
  attribution_note       text check (char_length(attribution_note) <= 1000),
  attributed_by          uuid,
  attributed_at          timestamptz,
  evidence               text check (char_length(evidence) <= 2000),
  notes                  text check (char_length(notes) <= 4000),
  assigned_to            uuid references public.nrr_staff (user_id) on delete set null,
  created_by             uuid,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  unique (id, client_id),
  foreign key (contact_id, client_id) references public.nrr_contacts (id, client_id) on delete restrict
);
create unique index nrr_jobs_quotation_active_idx on public.nrr_jobs (quotation_id) where quotation_id is not null and stage not in ('cancelled', 'lost');
create unique index nrr_jobs_claim_active_idx on public.nrr_jobs (capacity_claim_id) where capacity_claim_id is not null and stage not in ('cancelled', 'lost');
create unique index nrr_jobs_reply_active_idx on public.nrr_jobs (reply_id) where reply_id is not null and stage not in ('cancelled', 'lost');
create unique index nrr_jobs_external_ref_idx on public.nrr_jobs (client_id, lower(external_ref)) where external_ref is not null;
create index nrr_jobs_client_stage_idx on public.nrr_jobs (client_id, stage);
create index nrr_jobs_contact_idx on public.nrr_jobs (contact_id) where contact_id is not null;
create trigger nrr_jobs_set_updated_at before update on public.nrr_jobs for each row execute function nrr_private.set_updated_at();

create table public.nrr_job_events (
  id          bigint generated always as identity primary key,
  job_id      uuid not null references public.nrr_jobs (id) on delete cascade,
  client_id   uuid not null,
  kind        text not null,
  from_stage  text,
  to_stage    text,
  note        text check (char_length(note) <= 1000),
  details     jsonb not null default '{}' check (jsonb_typeof(details) = 'object'),
  actor_id    uuid,
  occurred_at timestamptz not null default now()
);
create index nrr_job_events_job_idx on public.nrr_job_events (job_id, occurred_at);
create trigger nrr_job_events_ro before update or delete on public.nrr_job_events for each row
  when (current_setting('nrr.deleting_client', true) is null or current_setting('nrr.deleting_client', true) = '') execute function nrr_private.append_only();

/** Links must belong to the same client; stages only move through nrr_job_move. */
create function nrr_private.guard_job() returns trigger
language plpgsql security definer set search_path = '' as $$
declare api boolean := current_user in ('authenticated', 'anon');
begin
  if new.quotation_id is not null and not exists (select 1 from public.nrr_quotations q where q.id = new.quotation_id and q.client_id = new.client_id) then
    raise exception 'The quotation belongs to a different client' using errcode = 'P0001';
  end if;
  if new.reply_id is not null and not exists (select 1 from public.nrr_replies r where r.id = new.reply_id and r.client_id = new.client_id) then
    raise exception 'The lead belongs to a different client' using errcode = 'P0001';
  end if;
  if new.campaign_id is not null and not exists (select 1 from public.nrr_campaigns c where c.id = new.campaign_id and c.client_id = new.client_id) then
    raise exception 'The campaign belongs to a different client' using errcode = 'P0001';
  end if;
  if new.sms_campaign_id is not null and not exists (select 1 from public.nrr_sms_campaigns c where c.id = new.sms_campaign_id and c.client_id = new.client_id) then
    raise exception 'The SMS campaign belongs to a different client' using errcode = 'P0001';
  end if;
  if new.capacity_claim_id is not null and not exists (select 1 from public.nrr_capacity_claims c where c.id = new.capacity_claim_id and c.client_id = new.client_id) then
    raise exception 'The appointment belongs to a different client' using errcode = 'P0001';
  end if;
  if tg_op = 'INSERT' then
    new.created_by := coalesce(auth.uid(), new.created_by);
    if api then new.attribution_status := 'unreviewed'; new.attributed_by := null; new.attributed_at := null; end if;
    return new;
  end if;
  if new.client_id <> old.client_id then raise exception 'A job cannot move to another client' using errcode = 'P0001'; end if;
  new.created_by := old.created_by; new.created_at := old.created_at;
  if api and new.stage is distinct from old.stage and coalesce(current_setting('nrr.job_move', true), '') <> 'on' then
    raise exception 'Use the stage controls to move a job' using errcode = 'P0001';
  end if;
  if api and row(new.attribution_status, new.attributed_by, new.attributed_at) is distinct from row(old.attribution_status, old.attributed_by, old.attributed_at)
     and coalesce(current_setting('nrr.job_attribution', true), '') <> 'on' then
    raise exception 'Use the attribution review to change attribution' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
create trigger nrr_jobs_guard before insert or update on public.nrr_jobs for each row execute function nrr_private.guard_job();

create function nrr_private.job_transition_allowed(p_from text, p_to text) returns boolean language sql immutable set search_path = '' as $$
  select p_from <> p_to and p_from not in ('refunded') and (
    p_to in ('cancelled', 'lost', 'disputed')
    or (p_from = 'disputed' and p_to in ('completed', 'invoiced', 'partially_paid', 'paid', 'refunded'))
    or (p_from = 'cancelled' and p_to = 'lead_received')
    or (p_from = 'lost' and p_to = 'lead_received')
    or (p_to = 'refunded' and p_from in ('paid', 'partially_paid', 'disputed'))
    or array_position(array['lead_received','qualified','handed_to_client','appointment_arranged','quotation_issued','accepted','job_booked','in_progress','completed','invoiced','partially_paid','paid'], p_to)
       > coalesce(array_position(array['lead_received','qualified','handed_to_client','appointment_arranged','quotation_issued','accepted','job_booked','in_progress','completed','invoiced','partially_paid','paid'], p_from), 99)
    or (p_from = 'paid' and p_to = 'partially_paid'));
$$;

create function public.nrr_job_move(p_job_id uuid, p_to text, p_note text default null)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare j public.nrr_jobs;
begin
  select * into j from public.nrr_jobs where id = p_job_id for update;
  if j.id is null then raise exception 'Job not found' using errcode = 'P0002'; end if;
  if not nrr_private.can_manage_client(j.client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
  if not nrr_private.job_transition_allowed(j.stage, p_to) then raise exception 'A job can''t move from % to %', j.stage, p_to using errcode = 'P0001'; end if;
  if p_to in ('cancelled', 'lost', 'disputed', 'refunded') and coalesce(btrim(p_note), '') = '' then raise exception 'Give a reason' using errcode = 'P0001'; end if;
  perform set_config('nrr.job_move', 'on', true);
  update public.nrr_jobs set stage = p_to, completed_on = case when p_to = 'completed' then coalesce(completed_on, (now() at time zone 'Europe/London')::date) else completed_on end where id = j.id;
  perform set_config('nrr.job_move', 'off', true);
  insert into public.nrr_job_events (job_id, client_id, kind, from_stage, to_stage, note, actor_id) values (j.id, j.client_id, 'stage', j.stage, p_to, left(p_note, 1000), auth.uid());
end;
$$;

/** Accept or reject attribution to NRR activity (owner/admin or a manager of the client). */
create function public.nrr_job_attribution(p_job_id uuid, p_status text, p_note text)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare j public.nrr_jobs;
begin
  select * into j from public.nrr_jobs where id = p_job_id for update;
  if j.id is null then raise exception 'Job not found' using errcode = 'P0002'; end if;
  if not nrr_private.is_admin() then raise exception 'Only an owner or admin can decide attribution' using errcode = '42501'; end if;
  if p_status not in ('attributed', 'not_attributed', 'disputed', 'unreviewed') then raise exception 'Invalid attribution' using errcode = '22023'; end if;
  if coalesce(btrim(p_note), '') = '' then raise exception 'Record the evidence for this decision' using errcode = 'P0001'; end if;
  if p_status = 'attributed' and j.reply_id is null and j.campaign_id is null and j.sms_campaign_id is null and j.quotation_id is null and j.capacity_claim_id is null then
    raise exception 'Link the job to the NRR lead, campaign, quotation or appointment before attributing it' using errcode = 'P0001';
  end if;
  perform set_config('nrr.job_attribution', 'on', true);
  update public.nrr_jobs set attribution_status = p_status, attribution_note = left(p_note, 1000), attributed_by = auth.uid(), attributed_at = now() where id = j.id;
  perform set_config('nrr.job_attribution', 'off', true);
  insert into public.nrr_job_events (job_id, client_id, kind, note, details, actor_id) values (j.id, j.client_id, 'attribution', left(p_note, 1000), jsonb_build_object('from', j.attribution_status, 'to', p_status), auth.uid());
end;
$$;

-- -----------------------------------------------------------------------------
-- Payment ledger
-- -----------------------------------------------------------------------------
create table public.nrr_payments (
  id                   uuid primary key default gen_random_uuid(),
  client_id            uuid not null,
  job_id               uuid not null,
  kind                 text not null check (kind in ('deposit', 'part', 'final', 'refund', 'credit_note', 'correction')),
  -- Signed: payments > 0; refunds and credit notes < 0; corrections either way.
  amount_pence         bigint not null check (amount_pence <> 0 and abs(amount_pence) <= 100000000000),
  vat_treatment        text not null default 'unknown' check (vat_treatment in ('inc_vat', 'ex_vat', 'no_vat', 'unknown')),
  received_on          date not null,
  refund_of            uuid references public.nrr_payments (id) on delete restrict,
  corrects             uuid references public.nrr_payments (id) on delete restrict,
  external_ref         text check (char_length(external_ref) <= 120),
  provider             text check (char_length(provider) <= 40),
  provider_event_id    text check (char_length(provider_event_id) <= 200),
  idempotency_key      text check (char_length(idempotency_key) <= 200),
  verification_status  text not null default 'unverified' check (verification_status in ('unverified', 'verified', 'rejected')),
  verified_by          uuid,
  verified_at          timestamptz,
  disputed             boolean not null default false,
  dispute_note         text check (char_length(dispute_note) <= 1000),
  evidence             text check (char_length(evidence) <= 2000),
  notes                text check (char_length(notes) <= 2000),
  created_by           uuid,
  created_at           timestamptz not null default now(),
  foreign key (job_id, client_id) references public.nrr_jobs (id, client_id) on delete restrict,
  constraint nrr_payments_sign check (
    (kind in ('deposit', 'part', 'final') and amount_pence > 0 and refund_of is null and corrects is null)
    or (kind in ('refund', 'credit_note') and amount_pence < 0 and corrects is null)
    or (kind = 'correction' and corrects is not null and refund_of is null))
);
create unique index nrr_payments_external_ref_idx on public.nrr_payments (client_id, lower(external_ref)) where external_ref is not null;
create unique index nrr_payments_provider_event_idx on public.nrr_payments (provider, provider_event_id) where provider_event_id is not null;
create unique index nrr_payments_idempotency_idx on public.nrr_payments (client_id, idempotency_key) where idempotency_key is not null;
create index nrr_payments_job_idx on public.nrr_payments (job_id);
create index nrr_payments_client_date_idx on public.nrr_payments (client_id, received_on);

create function nrr_private.guard_payment() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_orig public.nrr_payments; v_refunded bigint;
begin
  if tg_op = 'DELETE' then
    if coalesce(current_setting('nrr.deleting_client', true), '') <> '' then return old; end if;
    raise exception 'Payments are never deleted: record a correction or refund instead' using errcode = 'P0001';
  end if;
  if tg_op = 'INSERT' then
    new.created_by := coalesce(auth.uid(), new.created_by);
    new.created_at := now();
    if current_user in ('authenticated', 'anon') then new.verification_status := 'unverified'; new.verified_by := null; new.verified_at := null; end if;
    if new.received_on > (now() at time zone 'Europe/London')::date then raise exception 'A payment date can''t be in the future' using errcode = 'P0001'; end if;
    if new.refund_of is not null then
      select * into v_orig from public.nrr_payments where id = new.refund_of;
      if v_orig.id is null or v_orig.job_id <> new.job_id or v_orig.kind not in ('deposit', 'part', 'final') then
        raise exception 'A refund must reference a payment on the same job' using errcode = 'P0001';
      end if;
      select coalesce(-sum(amount_pence), 0) into v_refunded from public.nrr_payments where refund_of = v_orig.id and verification_status <> 'rejected';
      if v_refunded - new.amount_pence > v_orig.amount_pence then
        raise exception 'Refunds can''t exceed the payment refunded (£%)', to_char(v_orig.amount_pence / 100.0, 'FM999G999G990D00') using errcode = 'P0001';
      end if;
    end if;
    if new.corrects is not null and not exists (select 1 from public.nrr_payments where id = new.corrects and job_id = new.job_id) then
      raise exception 'A correction must reference a payment on the same job' using errcode = 'P0001';
    end if;
    return new;
  end if;
  -- UPDATE: the financial facts are fixed; only verification and dispute fields move.
  if row(new.client_id, new.job_id, new.kind, new.amount_pence, new.vat_treatment, new.received_on, new.refund_of, new.corrects, new.external_ref,
         new.provider, new.provider_event_id, new.idempotency_key, new.created_by, new.created_at)
     is distinct from row(old.client_id, old.job_id, old.kind, old.amount_pence, old.vat_treatment, old.received_on, old.refund_of, old.corrects, old.external_ref,
         old.provider, old.provider_event_id, old.idempotency_key, old.created_by, old.created_at) then
    raise exception 'Recorded payments can''t be edited: add a correction entry instead' using errcode = 'P0001';
  end if;
  if new.verification_status is distinct from old.verification_status then
    if auth.uid() is not null and not nrr_private.is_admin() then raise exception 'Only an owner or admin can verify payments' using errcode = '42501'; end if;
    new.verified_by := auth.uid(); new.verified_at := now();
  end if;
  return new;
end;
$$;
create trigger nrr_payments_guard before insert or update or delete on public.nrr_payments for each row execute function nrr_private.guard_payment();

create function nrr_private.payment_history() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.nrr_job_events (job_id, client_id, kind, note, details, actor_id)
  values (new.job_id, new.client_id, case when tg_op = 'INSERT' then 'payment_' || new.kind else 'payment_update' end,
    case when tg_op = 'INSERT' then format('%s £%s recorded', initcap(new.kind), to_char(abs(new.amount_pence) / 100.0, 'FM999G999G990D00'))
         else format('Payment %s%s', new.verification_status, case when new.disputed then ' (disputed)' else '' end) end,
    jsonb_build_object('payment_id', new.id, 'amount_pence', new.amount_pence, 'verification', new.verification_status, 'disputed', new.disputed), auth.uid());
  return null;
end;
$$;
create trigger nrr_payments_history after insert or update on public.nrr_payments for each row execute function nrr_private.payment_history();

/** A payment counts as confirmed recovered revenue only when every condition holds. */
create function nrr_private.payment_recognised(p_id uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((
    select p.verification_status = 'verified' and not p.disputed and j.attribution_status = 'attributed' and j.stage <> 'disputed'
           and (p.refund_of is null or exists (select 1 from public.nrr_payments o where o.id = p.refund_of and o.verification_status = 'verified'))
    from public.nrr_payments p join public.nrr_jobs j on j.id = p.job_id where p.id = p_id), false);
$$;

/** Record a payment idempotently: a repeated key/reference returns the existing row instead of a second payment. */
create function public.nrr_record_payment(p_payment jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare j public.nrr_jobs; v_id uuid; v_existing uuid;
begin
  select * into j from public.nrr_jobs where id = (p_payment ->> 'job_id')::uuid for update;
  if j.id is null then raise exception 'Job not found' using errcode = 'P0002'; end if;
  if not nrr_private.can_manage_client(j.client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
  select id into v_existing from public.nrr_payments where client_id = j.client_id and (
       (p_payment ->> 'idempotency_key' is not null and idempotency_key = p_payment ->> 'idempotency_key')
    or (p_payment ->> 'external_ref' is not null and lower(external_ref) = lower(p_payment ->> 'external_ref'))
    or (p_payment ->> 'provider_event_id' is not null and provider = p_payment ->> 'provider' and provider_event_id = p_payment ->> 'provider_event_id'));
  if v_existing is not null then return jsonb_build_object('payment_id', v_existing, 'duplicate', true); end if;
  insert into public.nrr_payments (client_id, job_id, kind, amount_pence, vat_treatment, received_on, refund_of, corrects, external_ref, provider,
    provider_event_id, idempotency_key, evidence, notes)
  values (j.client_id, j.id, p_payment ->> 'kind', (p_payment ->> 'amount_pence')::bigint, coalesce(p_payment ->> 'vat_treatment', 'unknown'),
    (p_payment ->> 'received_on')::date, nullif(p_payment ->> 'refund_of', '')::uuid, nullif(p_payment ->> 'corrects', '')::uuid,
    nullif(btrim(p_payment ->> 'external_ref'), ''), nullif(p_payment ->> 'provider', ''), nullif(p_payment ->> 'provider_event_id', ''),
    nullif(p_payment ->> 'idempotency_key', ''), left(p_payment ->> 'evidence', 2000), left(p_payment ->> 'notes', 2000))
  returning id into v_id;
  return jsonb_build_object('payment_id', v_id, 'duplicate', false);
exception when unique_violation then
  -- A concurrent identical submission won the race: report it as the duplicate it is.
  select id into v_existing from public.nrr_payments where client_id = j.client_id and (
       (p_payment ->> 'idempotency_key' is not null and idempotency_key = p_payment ->> 'idempotency_key')
    or (p_payment ->> 'external_ref' is not null and lower(external_ref) = lower(p_payment ->> 'external_ref'))
    or (p_payment ->> 'provider_event_id' is not null and provider_event_id = p_payment ->> 'provider_event_id'));
  return jsonb_build_object('payment_id', v_existing, 'duplicate', true);
end;
$$;

-- -----------------------------------------------------------------------------
-- Attribution review queue
-- -----------------------------------------------------------------------------
create view public.nrr_attribution_issues with (security_invoker = true) as
  select j.id job_id, j.client_id, 'unreviewed_with_payment' issue, 'Payments recorded but attribution to NRR not reviewed' detail
  from public.nrr_jobs j where j.attribution_status = 'unreviewed' and exists (select 1 from public.nrr_payments p where p.job_id = j.id and p.amount_pence > 0)
  union all
  select j.id, j.client_id, 'no_nrr_link', 'Attributed but not linked to any NRR lead, campaign, quotation or appointment'
  from public.nrr_jobs j where j.attribution_status = 'attributed' and j.reply_id is null and j.campaign_id is null and j.sms_campaign_id is null and j.quotation_id is null and j.capacity_claim_id is null
  union all
  select p.job_id, p.client_id, 'paid_before_lead', format('Payment dated %s is before the lead (%s)', p.received_on, j.lead_received_on)
  from public.nrr_payments p join public.nrr_jobs j on j.id = p.job_id where p.amount_pence > 0 and p.received_on < j.lead_received_on
  union all
  select a.job_id, a.client_id, 'possible_duplicate', format('Two payments of £%s on %s', to_char(a.amount_pence / 100.0, 'FM999G999G990D00'), a.received_on)
  from public.nrr_payments a join public.nrr_payments b on b.job_id = a.job_id and b.id > a.id and b.amount_pence = a.amount_pence and b.received_on = a.received_on and a.amount_pence > 0
  union all
  select j.id, j.client_id, 'recorded_on_legacy_page', 'This lead already has a sale on the old Revenue & Commissions page: don''t count it twice'
  from public.nrr_jobs j where j.reply_id is not null and exists (
    select 1 from public.nrr_revenue_entries e where e.reply_id = j.reply_id and e.archived_at is null and e.payment_status <> 'cancelled')
  union all
  select j.id, j.client_id, 'customer_has_other_job', 'The same customer has another attributed job for the same service'
  from public.nrr_jobs j where j.attribution_status = 'attributed' and j.contact_id is not null and exists (
    select 1 from public.nrr_jobs o where o.contact_id = j.contact_id and o.id <> j.id and o.attribution_status = 'attributed'
      and o.stage not in ('cancelled', 'lost') and lower(coalesce(o.service_category, '')) = lower(coalesce(j.service_category, '')) and o.created_at < j.created_at);

-- -----------------------------------------------------------------------------
-- Client outcomes after handover
-- -----------------------------------------------------------------------------
create table public.nrr_lead_outcomes (
  id                 uuid primary key default gen_random_uuid(),
  client_id          uuid not null references public.nrr_clients (id) on delete restrict,
  reply_id           uuid not null unique references public.nrr_replies (id) on delete restrict,
  contact_id         uuid,
  job_id             uuid references public.nrr_jobs (id) on delete set null,
  status             text not null default 'awaiting_client_update' check (status in (
                       'awaiting_client_update', 'customer_contacted', 'appointment_arranged', 'quote_provided', 'job_accepted', 'job_completed',
                       'payment_received', 'customer_declined', 'unable_to_contact', 'job_lost')),
  handed_over_at     timestamptz not null default now(),
  last_update_at     timestamptz,
  next_review_on     date,
  client_confirmed   boolean not null default false,
  payment_evidence   text check (char_length(payment_evidence) <= 1000),
  missing_info       text[] not null default '{}' check (cardinality(missing_info) <= 10),
  notes              text check (char_length(notes) <= 2000),
  pending_submission jsonb check (pending_submission is null or jsonb_typeof(pending_submission) = 'object'),
  updated_by         uuid,
  updated_at         timestamptz not null default now()
);
create index nrr_lead_outcomes_queue_idx on public.nrr_lead_outcomes (client_id, next_review_on) where status not in ('payment_received', 'customer_declined', 'job_lost');

create table public.nrr_outcome_settings (
  client_id      uuid primary key references public.nrr_clients (id) on delete cascade,
  review_days    int not null default 7 check (review_days between 1 and 90),
  overdue_days   int not null default 14 check (overdue_days between 1 and 180)
);

create function nrr_private.outcome_from_handover() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_days int;
begin
  if new.handover_status = 'handed_over' and old.handover_status is distinct from 'handed_over' then
    select review_days into v_days from public.nrr_outcome_settings where client_id = new.client_id;
    insert into public.nrr_lead_outcomes (client_id, reply_id, contact_id, next_review_on)
    values (new.client_id, new.id, new.contact_id, (now() at time zone 'Europe/London')::date + coalesce(v_days, 7))
    on conflict (reply_id) do nothing;
  end if;
  return null;
end;
$$;
create trigger nrr_replies_outcome_on_handover after update of handover_status on public.nrr_replies for each row execute function nrr_private.outcome_from_handover();

/** Record an outcome (from a person). Client-submitted outcomes go to pending_submission until verified. */
create function public.nrr_outcome_update(p_id uuid, p_status text, p_note text, p_client_confirmed boolean default false, p_payment_evidence text default null, p_job_id uuid default null)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare o public.nrr_lead_outcomes; v_days int;
begin
  select * into o from public.nrr_lead_outcomes where id = p_id for update;
  if o.id is null then raise exception 'Not found' using errcode = 'P0002'; end if;
  if not nrr_private.can_manage_client(o.client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
  if p_job_id is not null and not exists (select 1 from public.nrr_jobs where id = p_job_id and client_id = o.client_id) then
    raise exception 'The job belongs to a different client' using errcode = 'P0001';
  end if;
  select review_days into v_days from public.nrr_outcome_settings where client_id = o.client_id;
  update public.nrr_lead_outcomes set status = p_status, notes = coalesce(left(p_note, 2000), notes), client_confirmed = p_client_confirmed,
    payment_evidence = coalesce(left(p_payment_evidence, 1000), payment_evidence), job_id = coalesce(p_job_id, job_id),
    last_update_at = now(), updated_by = auth.uid(), updated_at = now(),
    next_review_on = case when p_status in ('payment_received', 'customer_declined', 'job_lost') then null else (now() at time zone 'Europe/London')::date + coalesce(v_days, 7) end,
    missing_info = case when p_status = 'payment_received' and coalesce(p_payment_evidence, o.payment_evidence) is null then array['payment_evidence'] else '{}' end
  where id = o.id;
end;
$$;

create view public.nrr_outcomes_queue with (security_invoker = true) as
  select o.*, ((now() at time zone 'Europe/London')::date - (o.handed_over_at at time zone 'Europe/London')::date) days_outstanding,
    (o.next_review_on is not null and o.next_review_on <= (now() at time zone 'Europe/London')::date) review_due,
    (coalesce(o.last_update_at, o.handed_over_at) < now() - make_interval(days => coalesce(s.overdue_days, 14))) client_overdue
  from public.nrr_lead_outcomes o left join public.nrr_outcome_settings s on s.client_id = o.client_id
  where o.status not in ('payment_received', 'customer_declined', 'job_lost');

-- Secure client update links (architecture only: secret-gated, not granted, nothing is sent).
create table nrr_private.outcome_link_config (
  id int primary key default 1 check (id = 1), secret_sha256 text, enabled boolean not null default false
);
insert into nrr_private.outcome_link_config (id) values (1);
create table public.nrr_outcome_tokens (
  id            uuid primary key default gen_random_uuid(),
  outcome_id    uuid not null references public.nrr_lead_outcomes (id) on delete cascade,
  client_id     uuid not null,
  token_sha256  text not null unique check (token_sha256 ~ '^[0-9a-f]{64}$'),
  expires_at    timestamptz not null,
  revoked_at    timestamptz,
  used_count    int not null default 0,
  created_by    uuid,
  created_at    timestamptz not null default now(),
  constraint nrr_outcome_tokens_max_life check (expires_at <= created_at + interval '30 days')
);

create function public.nrr_outcome_token_create(p_outcome_id uuid, p_token_sha256 text, p_days int default 14)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare o public.nrr_lead_outcomes; v_id uuid;
begin
  select * into o from public.nrr_lead_outcomes where id = p_outcome_id;
  if not nrr_private.can_manage_client(o.client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
  if p_days not between 1 and 30 then raise exception 'Links last 1 to 30 days' using errcode = '22023'; end if;
  update public.nrr_outcome_tokens set revoked_at = now() where outcome_id = o.id and revoked_at is null;
  insert into public.nrr_outcome_tokens (outcome_id, client_id, token_sha256, expires_at, created_by)
  values (o.id, o.client_id, p_token_sha256, now() + make_interval(days => p_days), auth.uid()) returning id into v_id;
  return v_id;
end;
$$;

create function public.nrr_outcome_token_revoke(p_token_id uuid)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare t public.nrr_outcome_tokens;
begin
  select * into t from public.nrr_outcome_tokens where id = p_token_id;
  if not nrr_private.can_manage_client(t.client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
  update public.nrr_outcome_tokens set revoked_at = coalesce(revoked_at, now()) where id = t.id;
end;
$$;

/** What a client sees through a link: their business name, the customer's first name, the job description. Nothing else. */
create function public.nrr_outcome_token_view(p_secret text, p_token text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare cfg nrr_private.outcome_link_config; t public.nrr_outcome_tokens; o public.nrr_lead_outcomes; v jsonb;
begin
  select * into cfg from nrr_private.outcome_link_config where id = 1;
  if not cfg.enabled or cfg.secret_sha256 is null or encode(sha256(convert_to(coalesce(p_secret, ''), 'UTF8')), 'hex') <> cfg.secret_sha256 then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  select * into t from public.nrr_outcome_tokens where token_sha256 = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex');
  if t.id is null or t.revoked_at is not null or t.expires_at < now() then raise exception 'This link has expired' using errcode = '42501'; end if;
  select * into o from public.nrr_lead_outcomes where id = t.outcome_id;
  select jsonb_build_object('business', cl.business_name, 'customer_first_name', c.first_name, 'summary', left(r.summary, 300),
    'handed_over_on', (o.handed_over_at at time zone 'Europe/London')::date, 'status', o.status)
  into v from public.nrr_clients cl left join public.nrr_contacts c on c.id = o.contact_id left join public.nrr_replies r on r.id = o.reply_id
  where cl.id = o.client_id;
  return v;
end;
$$;

create function public.nrr_outcome_token_submit(p_secret text, p_token text, p_status text, p_note text, p_amount_pence bigint default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare cfg nrr_private.outcome_link_config; t public.nrr_outcome_tokens;
begin
  select * into cfg from nrr_private.outcome_link_config where id = 1;
  if not cfg.enabled or cfg.secret_sha256 is null or encode(sha256(convert_to(coalesce(p_secret, ''), 'UTF8')), 'hex') <> cfg.secret_sha256 then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  select * into t from public.nrr_outcome_tokens where token_sha256 = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex') for update;
  if t.id is null or t.revoked_at is not null or t.expires_at < now() then raise exception 'This link has expired' using errcode = '42501'; end if;
  if t.used_count >= 10 then raise exception 'This link has been used too many times' using errcode = '42501'; end if;
  if p_status not in ('customer_contacted', 'appointment_arranged', 'quote_provided', 'job_accepted', 'job_completed', 'payment_received', 'customer_declined', 'unable_to_contact', 'job_lost') then
    raise exception 'Invalid update' using errcode = '22023';
  end if;
  update public.nrr_outcome_tokens set used_count = used_count + 1 where id = t.id;
  -- Held for verification by Nexai; nothing financial changes from a client submission.
  update public.nrr_lead_outcomes set pending_submission = jsonb_build_object('status', p_status, 'note', left(p_note, 1000),
    'amount_pence', case when p_amount_pence >= 0 then p_amount_pence end, 'submitted_at', now()) where id = t.outcome_id;
  return jsonb_build_object('received', true);
end;
$$;

-- -----------------------------------------------------------------------------
-- RLS
-- -----------------------------------------------------------------------------
revoke all on table public.nrr_jobs, public.nrr_job_events, public.nrr_payments, public.nrr_lead_outcomes, public.nrr_outcome_settings,
  public.nrr_outcome_tokens from anon, authenticated;
revoke all on table nrr_private.outcome_link_config from public, anon, authenticated;
grant select, insert, update on table public.nrr_jobs to authenticated;
grant select on table public.nrr_job_events, public.nrr_lead_outcomes, public.nrr_outcome_tokens to authenticated;
grant select, update on table public.nrr_payments to authenticated;
grant select, insert, update on table public.nrr_outcome_settings to authenticated;
revoke all on public.nrr_attribution_issues, public.nrr_outcomes_queue from anon, authenticated;
grant select on public.nrr_attribution_issues, public.nrr_outcomes_queue to authenticated;
alter table public.nrr_jobs enable row level security;
alter table public.nrr_job_events enable row level security;
alter table public.nrr_payments enable row level security;
alter table public.nrr_lead_outcomes enable row level security;
alter table public.nrr_outcome_settings enable row level security;
alter table public.nrr_outcome_tokens enable row level security;
create policy "nrr jobs view" on public.nrr_jobs for select to authenticated using (nrr_private.can_view_client(client_id));
create policy "nrr jobs insert" on public.nrr_jobs for insert to authenticated with check (nrr_private.can_manage_client(client_id));
create policy "nrr jobs update" on public.nrr_jobs for update to authenticated using (nrr_private.can_manage_client(client_id)) with check (nrr_private.can_manage_client(client_id));
create policy "nrr job events view" on public.nrr_job_events for select to authenticated using (nrr_private.can_view_client(client_id));
create policy "nrr payments view" on public.nrr_payments for select to authenticated using (nrr_private.can_view_client(client_id));
create policy "nrr payments verify" on public.nrr_payments for update to authenticated using (nrr_private.is_admin()) with check (nrr_private.is_admin());
create policy "nrr outcomes view" on public.nrr_lead_outcomes for select to authenticated using (nrr_private.can_view_client(client_id));
create policy "nrr outcome settings view" on public.nrr_outcome_settings for select to authenticated using (nrr_private.can_view_client(client_id));
create policy "nrr outcome settings admin" on public.nrr_outcome_settings for insert to authenticated with check (nrr_private.is_admin());
create policy "nrr outcome settings admin update" on public.nrr_outcome_settings for update to authenticated using (nrr_private.is_admin()) with check (nrr_private.is_admin());
create policy "nrr outcome tokens view" on public.nrr_outcome_tokens for select to authenticated using (nrr_private.can_manage_client(client_id));

revoke all on function nrr_private.guard_job(), nrr_private.job_transition_allowed(text, text), nrr_private.guard_payment(), nrr_private.payment_history(),
  nrr_private.payment_recognised(uuid), nrr_private.outcome_from_handover() from public, anon, authenticated;

revoke all on function public.nrr_job_move(uuid, text, text), public.nrr_job_attribution(uuid, text, text), public.nrr_record_payment(jsonb),
  public.nrr_outcome_update(uuid, text, text, boolean, text, uuid), public.nrr_outcome_token_create(uuid, text, int), public.nrr_outcome_token_revoke(uuid),
  public.nrr_outcome_token_view(text, text), public.nrr_outcome_token_submit(text, text, text, text, bigint) from public, anon;
grant execute on function public.nrr_job_move(uuid, text, text), public.nrr_job_attribution(uuid, text, text), public.nrr_record_payment(jsonb),
  public.nrr_outcome_update(uuid, text, text, boolean, text, uuid), public.nrr_outcome_token_create(uuid, text, int), public.nrr_outcome_token_revoke(uuid)
  to authenticated;
revoke all on function public.nrr_outcome_token_view(text, text), public.nrr_outcome_token_submit(text, text, text, text, bigint) from authenticated;
