-- =============================================================================
-- Revenue Intelligence 4/5: Commission agreements, commission ledger, Nexai finance
--
-- STATUS: prepared and tested locally only. NOT applied to any shared database.
--
--   * nrr_commission_agreements  versioned per client; rate in integer basis
--     points; non-overlapping effective dates; a version that has been used is
--     frozen (it can only be end-dated, never edited)
--   * nrr_commission_entries     append-only ledger (commission, refund
--     adjustments, corrections, running/setup charges, receipts, credits,
--     write-offs; "invoiced" is a memo that never changes the balance)
--   * nrr_commission_sync        deterministic, idempotent: for each original
--     payment, target = ROUND_HALF_UP(commissionable_net × bps / 10000) using the
--     agreement in force on that payment's date; the ledger receives only the
--     difference. Refunds, disputes and attribution changes therefore produce
--     adjustment entries — history is never rewritten and cumulative rounding
--     can't drift.
--   * statements, settlement queue (FIFO due dates), owner finance
--   * nrr_operating_costs        owner-only internal costs (never in client reports)
-- Nothing here creates an invoice or moves money.
-- ROLLBACK: supabase/rollbacks/20261220150000_nrr_commission.rollback.sql
-- =============================================================================

/** Round half up to whole pence: amount × bps / 10000 (amount may be negative: symmetric). */
create function nrr_private.pct_of(p_amount_pence bigint, p_bps int) returns bigint language sql immutable set search_path = '' as $$
  select (sign(p_amount_pence) * floor((abs(p_amount_pence)::numeric * p_bps + 5000) / 10000))::bigint;
$$;

create table public.nrr_commission_agreements (
  id                         uuid primary key default gen_random_uuid(),
  client_id                  uuid not null references public.nrr_clients (id) on delete restrict,
  version                    int not null check (version >= 1),
  effective_from             date not null,
  effective_to               date,
  commission_bps             int not null check (commission_bps between 0 and 5000),
  monthly_charge_pence       bigint not null default 0 check (monthly_charge_pence >= 0),
  setup_charge_pence         bigint not null default 0 check (setup_charge_pence >= 0),
  commission_basis           text not null default 'amount_received' check (commission_basis in ('amount_received', 'net_of_vat')),
  vat_rate_bps               int not null default 2000 check (vat_rate_bps between 0 and 5000),
  excluded_services          text[] not null default '{}' check (cardinality(excluded_services) <= 50),
  min_qualifying_payment_pence bigint not null default 0 check (min_qualifying_payment_pence >= 0),
  attribution_window_days    int not null default 180 check (attribution_window_days between 1 and 1825),
  refund_policy              text not null default 'proportional' check (refund_policy in ('proportional', 'none')),
  payment_terms_days         int not null default 30 check (payment_terms_days between 0 and 180),
  reference                  text check (char_length(reference) <= 100),
  notes                      text check (char_length(notes) <= 2000),
  created_by                 uuid,
  created_at                 timestamptz not null default now(),
  unique (client_id, version),
  constraint nrr_agreements_dates check (effective_to is null or effective_to >= effective_from)
);
comment on column public.nrr_commission_agreements.commission_bps is 'Integer basis points: 1000 = 10.00%.';

create table public.nrr_commission_entries (
  id              bigint generated always as identity primary key,
  client_id       uuid not null references public.nrr_clients (id) on delete restrict,
  kind            text not null check (kind in ('commission', 'refund_adjustment', 'correction', 'running_charge', 'setup_charge',
                                                 'received', 'credit', 'write_off', 'invoiced')),
  amount_pence    bigint not null,
  effective_on    date not null,
  due_on          date,
  payment_id      uuid references public.nrr_payments (id) on delete restrict,
  agreement_id    uuid references public.nrr_commission_agreements (id) on delete restrict,
  bps             int,
  base_pence      bigint,
  period_month    date check (period_month is null or extract(day from period_month) = 1),
  reference       text check (char_length(reference) <= 120),
  note            text check (char_length(note) <= 1000),
  created_by      uuid,
  created_at      timestamptz not null default now(),
  constraint nrr_commission_entries_signs check (
    (kind in ('commission', 'running_charge', 'setup_charge') and amount_pence >= 0)
    or (kind in ('received', 'credit', 'write_off') and amount_pence > 0)
    or kind in ('refund_adjustment', 'correction', 'invoiced'))
);
create index nrr_commission_entries_client_idx on public.nrr_commission_entries (client_id, effective_on);
create index nrr_commission_entries_payment_idx on public.nrr_commission_entries (payment_id) where payment_id is not null;
create unique index nrr_commission_running_month_idx on public.nrr_commission_entries (client_id, period_month) where kind = 'running_charge';
create unique index nrr_commission_setup_idx on public.nrr_commission_entries (agreement_id) where kind = 'setup_charge';
create unique index nrr_commission_received_ref_idx on public.nrr_commission_entries (client_id, lower(reference)) where kind = 'received' and reference is not null;
create trigger nrr_commission_entries_ro before update or delete on public.nrr_commission_entries for each row
  when (current_setting('nrr.deleting_client', true) is null or current_setting('nrr.deleting_client', true) = '') execute function nrr_private.append_only();

/** Balance effect: charges increase what the client owes Nexai; receipts, credits and write-offs reduce it. */
create function nrr_private.balance_effect(p_kind text, p_amount bigint) returns bigint language sql immutable set search_path = '' as $$
  select case when p_kind in ('commission', 'refund_adjustment', 'correction', 'running_charge', 'setup_charge') then p_amount
              when p_kind in ('received', 'credit', 'write_off') then -p_amount else 0 end;
$$;

-- -----------------------------------------------------------------------------
-- Agreements: versioned, non-overlapping, frozen once used
-- -----------------------------------------------------------------------------
create function nrr_private.guard_agreement() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_last_used date;
begin
  if tg_op = 'DELETE' then
    if coalesce(current_setting('nrr.deleting_client', true), '') <> '' then return old; end if;
    if exists (select 1 from public.nrr_commission_entries e where e.agreement_id = old.id) then
      raise exception 'This agreement has been used and can''t be deleted' using errcode = 'P0001';
    end if;
    return old;
  end if;
  if auth.uid() is not null and not nrr_private.is_admin() then raise exception 'Only an owner or admin can change commission agreements' using errcode = '42501'; end if;
  if exists (select 1 from public.nrr_commission_agreements a where a.client_id = new.client_id and a.id <> new.id
             and daterange(a.effective_from, coalesce(a.effective_to, 'infinity'::date), '[]') && daterange(new.effective_from, coalesce(new.effective_to, 'infinity'::date), '[]')) then
    raise exception 'Agreement dates overlap another version for this client: end-date the current version first' using errcode = 'P0001';
  end if;
  if tg_op = 'INSERT' then
    new.created_by := coalesce(auth.uid(), new.created_by);
    new.created_at := now();
    select coalesce(max(version), 0) + 1 into new.version from public.nrr_commission_agreements where client_id = new.client_id;
    return new;
  end if;
  if exists (select 1 from public.nrr_commission_entries e where e.agreement_id = old.id) then
    if row(new.client_id, new.version, new.effective_from, new.commission_bps, new.monthly_charge_pence, new.setup_charge_pence, new.commission_basis,
           new.vat_rate_bps, new.excluded_services, new.min_qualifying_payment_pence, new.attribution_window_days, new.refund_policy, new.payment_terms_days)
       is distinct from row(old.client_id, old.version, old.effective_from, old.commission_bps, old.monthly_charge_pence, old.setup_charge_pence, old.commission_basis,
           old.vat_rate_bps, old.excluded_services, old.min_qualifying_payment_pence, old.attribution_window_days, old.refund_policy, old.payment_terms_days) then
      raise exception 'This agreement has been used: create a new version instead of changing its terms' using errcode = 'P0001';
    end if;
    select max(effective_on) into v_last_used from public.nrr_commission_entries e where e.agreement_id = old.id;
    if new.effective_to is not null and new.effective_to < v_last_used then
      raise exception 'It can''t end before % (it has been applied up to then)', v_last_used using errcode = 'P0001';
    end if;
  end if;
  new.version := old.version; new.created_by := old.created_by; new.created_at := old.created_at;
  return new;
end;
$$;
create trigger nrr_agreements_guard before insert or update or delete on public.nrr_commission_agreements for each row execute function nrr_private.guard_agreement();

create function nrr_private.agreement_on(p_client uuid, p_date date) returns public.nrr_commission_agreements language sql stable security definer set search_path = '' as $$
  select a.* from public.nrr_commission_agreements a
  where a.client_id = p_client and a.effective_from <= p_date and (a.effective_to is null or a.effective_to >= p_date)
  order by a.version desc limit 1;
$$;

-- -----------------------------------------------------------------------------
-- Commission calculation (deterministic, idempotent)
-- -----------------------------------------------------------------------------
/**
 * Commission target for one ORIGINAL payment (deposit/part/final), with its
 * verified refunds and corrections netted. Returns {target, agreement_id, bps,
 * base, qualifies, reason}. The agreement is the one in force on the payment's
 * date; if the payment already has a commission entry, THAT agreement is kept.
 */
create function nrr_private.commission_target(p_payment_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  p public.nrr_payments; j public.nrr_jobs; a public.nrr_commission_agreements; v_agreement uuid; v_net bigint; v_base bigint; v_reason text;
begin
  select * into p from public.nrr_payments where id = p_payment_id;
  select * into j from public.nrr_jobs where id = p.job_id;
  select e.agreement_id into v_agreement from public.nrr_commission_entries e where e.payment_id = p.id and e.agreement_id is not null order by e.id limit 1;
  if v_agreement is not null then select * into a from public.nrr_commission_agreements where id = v_agreement;
  else a := nrr_private.agreement_on(p.client_id, p.received_on); end if;

  if a.id is null then v_reason := 'no_agreement';
  elsif not nrr_private.payment_recognised(p.id) then v_reason := 'not_recognised';
  -- A sale already recorded on the legacy Revenue & Commissions page carries its commission there.
  elsif j.reply_id is not null and exists (select 1 from public.nrr_revenue_entries e where e.reply_id = j.reply_id and e.archived_at is null and e.payment_status <> 'cancelled')
    then v_reason := 'commission_on_legacy_page';
  elsif j.service_category is not null and exists (select 1 from unnest(a.excluded_services) x where lower(x) = lower(j.service_category)) then v_reason := 'excluded_service';
  elsif p.amount_pence < a.min_qualifying_payment_pence then v_reason := 'below_minimum';
  elsif p.received_on > j.lead_received_on + a.attribution_window_days then v_reason := 'outside_attribution_window';
  elsif a.commission_basis = 'net_of_vat' and p.vat_treatment = 'unknown' then v_reason := 'vat_treatment_unknown';
  end if;
  if v_reason is not null then
    return jsonb_build_object('target', 0, 'agreement_id', a.id, 'bps', a.commission_bps, 'base', 0, 'qualifies', false, 'reason', v_reason);
  end if;
  -- Net of verified refunds (proportional policy) and corrections.
  v_net := p.amount_pence
    + coalesce((select sum(r.amount_pence) from public.nrr_payments r where r.refund_of = p.id and r.verification_status = 'verified' and a.refund_policy = 'proportional'), 0)
    + coalesce((select sum(c.amount_pence) from public.nrr_payments c where c.corrects = p.id and c.verification_status = 'verified'), 0);
  v_net := greatest(v_net, 0);
  v_base := case when a.commission_basis = 'net_of_vat' and p.vat_treatment = 'inc_vat'
                 then floor((v_net::numeric * 10000 + (10000 + a.vat_rate_bps) / 2) / (10000 + a.vat_rate_bps))::bigint else v_net end;
  return jsonb_build_object('target', nrr_private.pct_of(v_base, a.commission_bps), 'agreement_id', a.id, 'bps', a.commission_bps, 'base', v_base,
    'qualifies', true, 'reason', null);
end;
$$;

/**
 * Bring the ledger in line with the targets for a client: inserts only the
 * difference per payment (kind commission, refund_adjustment or correction).
 * Safe to run any number of times.
 */
create function public.nrr_commission_sync(p_client_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare p record; t jsonb; v_current bigint; v_diff bigint; n int := 0; v_terms int; v_has_refund boolean;
begin
  if auth.uid() is not null and not nrr_private.is_admin() then raise exception 'Only an owner or admin can calculate commission' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtext('nrr-commission:' || p_client_id::text));
  for p in select * from public.nrr_payments where client_id = p_client_id and kind in ('deposit', 'part', 'final') order by received_on, id loop
    t := nrr_private.commission_target(p.id);
    select coalesce(sum(amount_pence), 0) into v_current from public.nrr_commission_entries where payment_id = p.id and kind in ('commission', 'refund_adjustment', 'correction');
    v_diff := (t ->> 'target')::bigint - v_current;
    if v_diff <> 0 then
      select payment_terms_days into v_terms from public.nrr_commission_agreements where id = (t ->> 'agreement_id')::uuid;
      v_has_refund := exists (select 1 from public.nrr_payments r where r.refund_of = p.id and r.verification_status = 'verified');
      insert into public.nrr_commission_entries (client_id, kind, amount_pence, effective_on, due_on, payment_id, agreement_id, bps, base_pence, note)
      values (p_client_id,
        case when v_current = 0 and v_diff > 0 then 'commission' when v_diff < 0 and v_has_refund and (t ->> 'qualifies')::boolean then 'refund_adjustment' else 'correction' end,
        v_diff,
        case when v_current = 0 then p.received_on else (now() at time zone 'Europe/London')::date end,
        (date_trunc('month', case when v_current = 0 then p.received_on else (now() at time zone 'Europe/London')::date end) + interval '1 month - 1 day')::date + coalesce(v_terms, 30),
        p.id, (t ->> 'agreement_id')::uuid, (t ->> 'bps')::int, (t ->> 'base')::bigint,
        case when (t ->> 'qualifies')::boolean then null else 'No longer qualifies: ' || (t ->> 'reason') end);
      n := n + 1;
    end if;
  end loop;
  return jsonb_build_object('entries_added', n);
end;
$$;

/** Accrue running charges for a month (and any one-off setup charge) from the agreement in force on the 1st. */
create function public.nrr_accrue_running_charges(p_client_id uuid, p_month date)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare a public.nrr_commission_agreements; m date := date_trunc('month', p_month)::date; added int := 0;
begin
  if auth.uid() is not null and not nrr_private.is_admin() then raise exception 'Only an owner or admin can accrue charges' using errcode = '42501'; end if;
  a := nrr_private.agreement_on(p_client_id, m);
  if a.id is null then return jsonb_build_object('added', 0, 'reason', 'no_agreement'); end if;
  if a.monthly_charge_pence > 0 then
    insert into public.nrr_commission_entries (client_id, kind, amount_pence, effective_on, due_on, agreement_id, period_month, note)
    values (p_client_id, 'running_charge', a.monthly_charge_pence, m, m + a.payment_terms_days, a.id, m, 'Monthly running charge')
    on conflict do nothing;
    if found then added := added + 1; end if;
  end if;
  if a.setup_charge_pence > 0 then
    insert into public.nrr_commission_entries (client_id, kind, amount_pence, effective_on, due_on, agreement_id, note)
    values (p_client_id, 'setup_charge', a.setup_charge_pence, greatest(a.effective_from, m), greatest(a.effective_from, m) + a.payment_terms_days, a.id, 'Setup charge')
    on conflict do nothing;
    if found then added := added + 1; end if;
  end if;
  return jsonb_build_object('added', added);
end;
$$;

/** Record money received from the client, a credit, a write-off or an "invoiced" memo. */
create function public.nrr_commission_record(p_client_id uuid, p_kind text, p_amount_pence bigint, p_on date, p_reference text, p_note text)
returns bigint language plpgsql volatile security definer set search_path = '' as $$
declare v_id bigint;
begin
  if not nrr_private.is_admin() then raise exception 'Only an owner or admin can record settlements' using errcode = '42501'; end if;
  if p_kind not in ('received', 'credit', 'write_off', 'invoiced', 'correction') then raise exception 'Invalid entry' using errcode = '22023'; end if;
  if p_kind in ('credit', 'write_off', 'correction') and coalesce(btrim(p_note), '') = '' then raise exception 'Give a reason' using errcode = 'P0001'; end if;
  if p_on > (now() at time zone 'Europe/London')::date then raise exception 'The date can''t be in the future' using errcode = 'P0001'; end if;
  insert into public.nrr_commission_entries (client_id, kind, amount_pence, effective_on, reference, note, created_by)
  values (p_client_id, p_kind, p_amount_pence, p_on, nullif(btrim(p_reference), ''), left(p_note, 1000), auth.uid()) returning id into v_id;
  perform nrr_private.audit(p_client_id, 'commission', v_id::text, 'commission_' || p_kind,
    format('%s of £%s recorded.', initcap(replace(p_kind, '_', ' ')), to_char(abs(p_amount_pence) / 100.0, 'FM999G999G990D00')), '{}');
  return v_id;
exception when unique_violation then
  raise exception 'A receipt with that reference has already been recorded' using errcode = 'P0001';
end;
$$;

-- -----------------------------------------------------------------------------
-- Statements and settlements
-- -----------------------------------------------------------------------------
create function public.nrr_commission_statement(p_client_id uuid, p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v jsonb;
begin
  if not nrr_private.is_admin() then raise exception 'Only an owner or admin can see commission statements' using errcode = '42501'; end if;
  select jsonb_build_object(
    'client_id', p_client_id, 'from', p_from, 'to', p_to,
    'opening_balance_pence', coalesce(sum(nrr_private.balance_effect(kind, amount_pence)) filter (where effective_on < p_from), 0),
    'commission_earned_pence', coalesce(sum(amount_pence) filter (where kind = 'commission' and effective_on between p_from and p_to), 0),
    'refund_adjustments_pence', coalesce(sum(amount_pence) filter (where kind = 'refund_adjustment' and effective_on between p_from and p_to), 0),
    'corrections_pence', coalesce(sum(amount_pence) filter (where kind = 'correction' and effective_on between p_from and p_to), 0),
    'running_charges_pence', coalesce(sum(amount_pence) filter (where kind = 'running_charge' and effective_on between p_from and p_to), 0),
    'setup_charges_pence', coalesce(sum(amount_pence) filter (where kind = 'setup_charge' and effective_on between p_from and p_to), 0),
    'received_pence', coalesce(sum(amount_pence) filter (where kind = 'received' and effective_on between p_from and p_to), 0),
    'credits_pence', coalesce(sum(amount_pence) filter (where kind in ('credit', 'write_off') and effective_on between p_from and p_to), 0),
    'invoiced_memo_pence', coalesce(sum(amount_pence) filter (where kind = 'invoiced' and effective_on between p_from and p_to), 0),
    'closing_balance_pence', coalesce(sum(nrr_private.balance_effect(kind, amount_pence)) filter (where effective_on <= p_to), 0),
    'commissionable_revenue_pence', coalesce(sum(base_pence) filter (where kind = 'commission' and effective_on between p_from and p_to), 0),
    'entries', coalesce(jsonb_agg(jsonb_build_object('id', id, 'kind', kind, 'amount_pence', amount_pence, 'effective_on', effective_on, 'due_on', due_on,
                 'bps', bps, 'base_pence', base_pence, 'reference', reference, 'note', note) order by effective_on, id)
               filter (where effective_on between p_from and p_to), '[]')
  ) into v from public.nrr_commission_entries where client_id = p_client_id;
  return v;
end;
$$;

/**
 * What each client owes, allocating receipts/credits to the oldest charges
 * first (FIFO) to find the oldest unpaid due date. Overdue = due before today.
 */
create function public.nrr_settlement_queue()
returns table (client_id uuid, client_name text, outstanding_pence bigint, oldest_due_on date, overdue_pence bigint, overdue boolean)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not nrr_private.is_admin() then raise exception 'Only an owner or admin can see settlements' using errcode = '42501'; end if;
  return query
  with eff as (
    select e.client_id, e.id, nrr_private.balance_effect(e.kind, e.amount_pence) amt, coalesce(e.due_on, e.effective_on) due
    from public.nrr_commission_entries e
  ), credits as (
    select eff.client_id, -sum(eff.amt) total from eff where eff.amt < 0 group by eff.client_id
  ), running as (
    select c.client_id, c.due, c.amt, sum(c.amt) over (partition by c.client_id order by c.due, c.id) cum
    from eff c where c.amt > 0
  ), alloc as (
    -- Receipts and credits pay the oldest charges first.
    select r.client_id, r.due, greatest(least(r.amt, r.cum - coalesce(cr.total, 0)), 0) unpaid
    from running r left join credits cr on cr.client_id = r.client_id
  )
  select a.client_id, cl.business_name, sum(a.unpaid)::bigint, min(a.due) filter (where a.unpaid > 0),
    coalesce(sum(a.unpaid) filter (where a.due < (now() at time zone 'Europe/London')::date), 0)::bigint,
    coalesce(sum(a.unpaid) filter (where a.due < (now() at time zone 'Europe/London')::date), 0) > 0
  from alloc a join public.nrr_clients cl on cl.id = a.client_id
  group by a.client_id, cl.business_name
  having sum(a.unpaid) > 0
  order by 6 desc, 4;
end;
$$;

-- -----------------------------------------------------------------------------
-- Nexai operating costs (owner only) and owner finance
-- -----------------------------------------------------------------------------
create table public.nrr_operating_costs (
  id            uuid primary key default gen_random_uuid(),
  category      text not null check (category in ('make', 'brevo', 'sms', 'ai', 'hosting', 'other')),
  description   text not null check (char_length(btrim(description)) between 1 and 200),
  amount_pence  bigint not null check (amount_pence >= 0),
  incurred_on   date not null,
  estimated     boolean not null default false,
  client_id     uuid references public.nrr_clients (id) on delete set null,
  created_by    uuid,
  created_at    timestamptz not null default now()
);
create index nrr_operating_costs_date_idx on public.nrr_operating_costs (incurred_on);

create function nrr_private.is_owner() returns boolean language sql stable security definer set search_path = '' as $$
  select nrr_private.current_staff_role() = 'owner';
$$;

/** Owner-only finance overview for a business-date range (Europe/London). */
create function public.nrr_owner_finance(p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v jsonb; prev_from date := p_from - (p_to - p_from + 1); prev_to date := p_from - 1;
begin
  if not nrr_private.is_owner() then raise exception 'Owner only' using errcode = '42501'; end if;
  with rec as (
    select p.*, j.campaign_id, j.sms_campaign_id, j.channel, j.service_category, j.attribution_source
    from public.nrr_payments p join public.nrr_jobs j on j.id = p.job_id where nrr_private.payment_recognised(p.id)
  )
  select jsonb_build_object(
    'from', p_from, 'to', p_to,
    'recovered_revenue_pence', coalesce((select sum(amount_pence) from rec where received_on between p_from and p_to), 0),
    'previous_recovered_revenue_pence', coalesce((select sum(amount_pence) from rec where received_on between prev_from and prev_to), 0),
    'by_client', (select coalesce(jsonb_agg(jsonb_build_object('client_id', x.client_id, 'name', cl.business_name, 'pence', x.s) order by x.s desc), '[]')
                  from (select client_id, sum(amount_pence) s from rec where received_on between p_from and p_to group by 1) x join public.nrr_clients cl on cl.id = x.client_id),
    'by_channel', (select coalesce(jsonb_object_agg(channel, s), '{}') from (select channel, sum(amount_pence) s from rec where received_on between p_from and p_to group by 1) x),
    'by_service', (select coalesce(jsonb_object_agg(coalesce(service_category, 'Not recorded'), s), '{}') from (select service_category, sum(amount_pence) s from rec where received_on between p_from and p_to group by 1) x),
    'by_source', (select coalesce(jsonb_object_agg(attribution_source, s), '{}') from (select attribution_source, sum(amount_pence) s from rec where received_on between p_from and p_to group by 1) x),
    'by_campaign', (select coalesce(jsonb_agg(jsonb_build_object('campaign_id', x.cid, 'name', coalesce(c.name, sc.name, 'No campaign'), 'pence', x.s) order by x.s desc), '[]')
                    from (select coalesce(campaign_id, sms_campaign_id) cid, sum(amount_pence) s from rec where received_on between p_from and p_to group by 1) x
                    left join public.nrr_campaigns c on c.id = x.cid left join public.nrr_sms_campaigns sc on sc.id = x.cid),
    'commission_earned_pence', coalesce((select sum(amount_pence) from public.nrr_commission_entries where kind in ('commission', 'refund_adjustment', 'correction') and payment_id is not null and effective_on between p_from and p_to), 0),
    'running_charges_pence', coalesce((select sum(amount_pence) from public.nrr_commission_entries where kind in ('running_charge', 'setup_charge') and effective_on between p_from and p_to), 0),
    'received_pence', coalesce((select sum(amount_pence) from public.nrr_commission_entries where kind = 'received' and effective_on between p_from and p_to), 0),
    'outstanding_pence', coalesce((select sum(nrr_private.balance_effect(kind, amount_pence)) from public.nrr_commission_entries where effective_on <= p_to), 0),
    'costs_pence', (select sum(amount_pence) from public.nrr_operating_costs where incurred_on between p_from and p_to),
    'costs_recorded', (select count(*) from public.nrr_operating_costs where incurred_on between p_from and p_to),
    'costs_by_category', (select coalesce(jsonb_object_agg(category, s), '{}') from (select category, sum(amount_pence) s from public.nrr_operating_costs where incurred_on between p_from and p_to group by 1) x),
    'costs_estimated_pence', (select sum(amount_pence) from public.nrr_operating_costs where incurred_on between p_from and p_to and estimated)
  ) into v;
  -- Contribution only when costs were actually recorded for the period.
  v := v || jsonb_build_object('contribution_pence',
    case when (v ->> 'costs_recorded')::int = 0 then null
         else (v ->> 'commission_earned_pence')::bigint + (v ->> 'running_charges_pence')::bigint - (v ->> 'costs_pence')::bigint end);
  return v;
end;
$$;

-- -----------------------------------------------------------------------------
-- RLS: agreements and ledger are owner/admin only; costs owner only.
-- -----------------------------------------------------------------------------
revoke all on table public.nrr_commission_agreements, public.nrr_commission_entries, public.nrr_operating_costs from anon, authenticated;
grant select, insert, update on table public.nrr_commission_agreements to authenticated;
grant select on table public.nrr_commission_entries to authenticated;
grant select, insert on table public.nrr_operating_costs to authenticated;
alter table public.nrr_commission_agreements enable row level security;
alter table public.nrr_commission_entries enable row level security;
alter table public.nrr_operating_costs enable row level security;
create policy "nrr agreements admin read" on public.nrr_commission_agreements for select to authenticated using (nrr_private.is_admin());
create policy "nrr agreements admin insert" on public.nrr_commission_agreements for insert to authenticated with check (nrr_private.is_admin());
create policy "nrr agreements admin update" on public.nrr_commission_agreements for update to authenticated using (nrr_private.is_admin()) with check (nrr_private.is_admin());
create policy "nrr commission admin read" on public.nrr_commission_entries for select to authenticated using (nrr_private.is_admin());
create policy "nrr costs owner read" on public.nrr_operating_costs for select to authenticated using (nrr_private.is_owner());
create policy "nrr costs owner insert" on public.nrr_operating_costs for insert to authenticated with check (nrr_private.is_owner());

revoke all on function nrr_private.pct_of(bigint, int), nrr_private.balance_effect(text, bigint), nrr_private.guard_agreement(),
  nrr_private.agreement_on(uuid, date), nrr_private.commission_target(uuid), nrr_private.is_owner() from public, anon, authenticated;
grant execute on function nrr_private.pct_of(bigint, int), nrr_private.is_owner() to authenticated;
revoke all on function public.nrr_commission_sync(uuid), public.nrr_accrue_running_charges(uuid, date),
  public.nrr_commission_record(uuid, text, bigint, date, text, text), public.nrr_commission_statement(uuid, date, date),
  public.nrr_settlement_queue(), public.nrr_owner_finance(date, date) from public, anon;
grant execute on function public.nrr_commission_sync(uuid), public.nrr_accrue_running_charges(uuid, date),
  public.nrr_commission_record(uuid, text, bigint, date, text, text), public.nrr_commission_statement(uuid, date, date),
  public.nrr_settlement_queue(), public.nrr_owner_finance(date, date) to authenticated;
