-- =============================================================================
-- Revenue Intelligence 5/5: Client reports (NRR 13, native), Revenue Overview,
-- financial retention on client deletion
--
-- STATUS: prepared and tested locally only. NOT applied to any shared database.
--
--   * nrr_build_report_snapshot  every metric computed here from records (never
--     from a page of rows); rates carry numerator AND denominator and are null
--     when the denominator is 0; previous-period comparison; client reports
--     never contain Nexai costs, margins, staff notes or other clients
--   * nrr_reports      versioned: draft → awaiting_review → approved → distributed;
--                      superseded / failed. One unapproved version per period.
--                      Approved/distributed snapshots are immutable.
--   * nrr_prepare_monthly_reports  generates last month's reports for clients that
--     enabled it; callable by an owner/admin or by the database scheduler.
--     Scheduling is NOT enabled (docs/revenue-intelligence.md shows the pg_cron line).
--   * nrr_revenue_overview  Revenue Overview metrics with filters and comparison
--   * nrr_delete_client     now refuses when financial records exist (payments,
--     commission ledger, approved reports) — archive instead — and removes the
--     non-financial Revenue Intelligence rows otherwise.
-- PDFs are rendered on demand by the server from the immutable snapshot
-- (deterministic); the PDF's sha256 is recorded on first approved render.
-- ROLLBACK: supabase/rollbacks/20261220160000_nrr_reports_overview.rollback.sql
-- =============================================================================

alter table public.nrr_notification_events drop constraint nrr_notification_events_type_check;
alter table public.nrr_notification_events add constraint nrr_notification_events_type_check
  check (type in ('test', 'new_reply', 'interested_lead', 'callback_request', 'unsubscribe_complaint', 'campaign_error', 'report_review'));

/** Allowed to read a client's figures: staff with access, or the database scheduler (no user, superuser session). */
create function nrr_private.can_report_on(p_client uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select case when auth.uid() is null then session_user in ('postgres', 'supabase_admin')
              when p_client is null then nrr_private.is_admin()
              else nrr_private.can_view_client(p_client) end;
$$;

-- -----------------------------------------------------------------------------
-- Report snapshot
-- -----------------------------------------------------------------------------
create function nrr_private.period_metrics(p_client uuid, p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v jsonb; t_from timestamptz := (p_from::timestamp at time zone 'Europe/London'); t_to timestamptz := ((p_to + 1)::timestamp at time zone 'Europe/London');
begin
  with
  sms as (select m.* from public.nrr_sms_messages m join public.nrr_sms_batches b on b.id = m.batch_id
          where not b.simulation and m.created_at >= t_from and m.created_at < t_to and (p_client is null or m.client_id = p_client)),
  emails as (select c.* from public.nrr_campaigns c where c.send_status = 'sent' and c.sent_at >= t_from and c.sent_at < t_to and (p_client is null or c.client_id = p_client)),
  replies as (select r.* from public.nrr_replies r where r.archived_at is null and coalesce(r.received_at, r.created_at) >= t_from and coalesce(r.received_at, r.created_at) < t_to
              and (p_client is null or r.client_id = p_client)),
  rec as (select p.*, j.attribution_source from public.nrr_payments p join public.nrr_jobs j on j.id = p.job_id
          where nrr_private.payment_recognised(p.id) and p.received_on between p_from and p_to and (p_client is null or p.client_id = p_client)),
  jobs as (select j.* from public.nrr_jobs j where p_client is null or j.client_id = p_client),
  jev as (select e.* from public.nrr_job_events e join jobs on jobs.id = e.job_id where e.kind = 'stage' and e.occurred_at >= t_from and e.occurred_at < t_to),
  comm as (select e.* from public.nrr_commission_entries e where (p_client is null or e.client_id = p_client) and e.effective_on between p_from and p_to)
  select jsonb_build_object(
    'customers_contacted', (select count(distinct contact_id) from sms),
    'emails_submitted', (select case when bool_or(recipient_count is null) then null else coalesce(sum(recipient_count), 0) end from emails),
    'email_campaigns_sent', (select count(*) from emails),
    'sms_submitted', (select count(*) from sms where status not in ('rejected', 'failed', 'queued')),
    'sms_delivered', (select count(*) from sms where status = 'delivered'),
    'sms_failed', (select count(*) from sms where status in ('failed', 'expired', 'rejected')),
    'email_delivered', null,
    -- Customer counts are distinct customers (a reply without a matched customer counts once on its own).
    'unique_replies', (select count(distinct coalesce(contact_id::text, id::text)) from replies),
    'sms_reply_customers', (select count(distinct coalesce(contact_id::text, id::text)) from replies where channel = 'sms'),
    'email_reply_customers', (select count(distinct coalesce(contact_id::text, id::text)) from replies where channel = 'email'),
    'interested', (select count(distinct coalesce(contact_id::text, id::text)) from replies where category = 'interested'),
    'qualified', (select count(distinct coalesce(contact_id::text, id::text)) from replies where qualification_status = 'qualified'),
    'handovers', (select count(*) from public.nrr_lead_outcomes o where (p_client is null or o.client_id = p_client) and o.handed_over_at >= t_from and o.handed_over_at < t_to),
    -- Of the leads handed over in the period, how many have produced confirmed revenue (by the end of the period).
    'handovers_paid', (select count(*) from public.nrr_lead_outcomes o where (p_client is null or o.client_id = p_client) and o.handed_over_at >= t_from and o.handed_over_at < t_to
        and exists (select 1 from public.nrr_jobs j join public.nrr_payments p on p.job_id = j.id
                    where (j.id = o.job_id or j.reply_id = o.reply_id) and p.amount_pence > 0 and p.received_on <= p_to and nrr_private.payment_recognised(p.id))),
    'appointments_arranged', (select count(*) from public.nrr_capacity_claims k where (p_client is null or k.client_id = p_client) and k.status in ('confirmed', 'completed', 'no_show')
                              and k.confirmed_at >= t_from and k.confirmed_at < t_to),
    'quotations_recovered', (select count(distinct e.quotation_id) from public.nrr_quotation_events e where (p_client is null or e.client_id = p_client)
                             and e.to_stage = 'accepted' and e.occurred_at >= t_from and e.occurred_at < t_to),
    'jobs_won', (select count(distinct job_id) from jev where to_stage in ('accepted', 'job_booked')),
    'jobs_completed', (select count(distinct job_id) from jev where to_stage = 'completed'),
    'paying_jobs', (select count(distinct job_id) from rec where amount_pence > 0),
    'recovered_revenue_pence', coalesce((select sum(amount_pence) from rec), 0),
    'revenue_by_source', (select coalesce(jsonb_object_agg(attribution_source, s), '{}') from (select attribution_source, sum(amount_pence) s from rec group by 1) x),
    'commission_pence', coalesce((select sum(amount_pence) from comm where kind in ('commission', 'refund_adjustment', 'correction') and payment_id is not null), 0),
    'running_charges_pence', coalesce((select sum(amount_pence) from comm where kind in ('running_charge', 'setup_charge')), 0),
    'other_client_costs_pence', null
  ) into v;
  return v;
end;
$$;

/** Rate with its parts; null (unavailable) when the denominator is 0. */
create function nrr_private.rate(p_num numeric, p_den numeric) returns jsonb language sql immutable set search_path = '' as $$
  select jsonb_build_object('numerator', p_num, 'denominator', p_den,
    'value', case when coalesce(p_den, 0) = 0 or p_num is null then null else round(p_num / p_den, 4) end);
$$;

create function public.nrr_build_report_snapshot(p_client_id uuid, p_from date, p_to date, p_internal boolean default false)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  cur jsonb; prev jsonb; v_days int := p_to - p_from + 1; prev_from date; prev_to date; fees bigint; rev bigint; recs jsonb := '[]'; actions jsonb; disc jsonb;
  cl record;
begin
  if p_to < p_from or v_days > 400 then raise exception 'Invalid reporting period' using errcode = '22023'; end if;
  if not nrr_private.can_report_on(p_client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
  if p_internal and auth.uid() is not null and not nrr_private.is_admin() then raise exception 'Internal reports are owner/admin only' using errcode = '42501'; end if;
  -- Previous period: the same calendar span immediately before (whole months compare to the previous month).
  if p_from = date_trunc('month', p_from)::date and p_to = (date_trunc('month', p_to) + interval '1 month - 1 day')::date then
    prev_from := (p_from - ((extract(year from p_to) - extract(year from p_from)) * 12 + extract(month from p_to) - extract(month from p_from) + 1)::int * interval '1 month')::date;
    prev_to := p_from - 1;
  else
    prev_from := p_from - v_days; prev_to := p_from - 1;
  end if;
  cur := nrr_private.period_metrics(p_client_id, p_from, p_to);
  prev := nrr_private.period_metrics(p_client_id, prev_from, prev_to);
  rev := (cur ->> 'recovered_revenue_pence')::bigint;
  fees := (cur ->> 'commission_pence')::bigint + (cur ->> 'running_charges_pence')::bigint;
  select business_name into cl from public.nrr_clients where id = p_client_id;

  -- Evidence-based recommendations (deterministic rules over the figures above).
  if (cur ->> 'interested')::int > 0 and (cur ->> 'handovers')::int < (cur ->> 'interested')::int then
    recs := recs || jsonb_build_object('title', 'Follow up interested customers', 'evidence', format('%s interested customers, %s leads handed over', cur ->> 'interested', cur ->> 'handovers'));
  end if;
  if (cur ->> 'sms_failed')::int > 0 and (cur ->> 'sms_submitted')::int > 0 and (cur ->> 'sms_failed')::numeric / (cur ->> 'sms_submitted')::numeric > 0.1 then
    recs := recs || jsonb_build_object('title', 'Clean up mobile numbers', 'evidence', format('%s of %s texts failed', cur ->> 'sms_failed', cur ->> 'sms_submitted'));
  end if;
  select jsonb_build_object(
    'awaiting_client_update', (select count(*) from public.nrr_outcomes_queue q where (p_client_id is null or q.client_id = p_client_id)),
    'completed_unpaid', (select count(*) from public.nrr_jobs j where (p_client_id is null or j.client_id = p_client_id) and j.stage in ('completed', 'invoiced', 'partially_paid')),
    'quotations_price_review', (select count(*) from public.nrr_quotations q where (p_client_id is null or q.client_id = p_client_id) and q.price_review_required and q.price_reviewed_at is null)
  ) into actions;
  if (actions ->> 'awaiting_client_update')::int > 0 then
    recs := recs || jsonb_build_object('title', 'Share outcomes for handed-over leads', 'evidence', format('%s leads are awaiting an update', actions ->> 'awaiting_client_update'));
  end if;
  if (actions ->> 'completed_unpaid')::int > 0 then
    recs := recs || jsonb_build_object('title', 'Confirm payment for completed work', 'evidence', format('%s completed jobs have no confirmed full payment', actions ->> 'completed_unpaid'));
  end if;
  -- Financial discrepancies (for the reviewer; not printed on client reports).
  select jsonb_build_object(
    'attribution_issues', (select count(*) from public.nrr_attribution_issues a where (p_client_id is null or a.client_id = p_client_id)),
    'unverified_payments', (select count(*) from public.nrr_payments p where (p_client_id is null or p.client_id = p_client_id) and p.verification_status = 'unverified' and p.received_on between p_from and p_to),
    'disputed_payments', (select count(*) from public.nrr_payments p where (p_client_id is null or p.client_id = p_client_id) and p.disputed),
    'commission_out_of_sync', (select count(*) from public.nrr_payments p where (p_client_id is null or p.client_id = p_client_id) and p.kind in ('deposit','part','final')
        and (nrr_private.commission_target(p.id) ->> 'target')::bigint <> coalesce((select sum(e.amount_pence) from public.nrr_commission_entries e where e.payment_id = p.id and e.kind in ('commission','refund_adjustment','correction')), 0))
  ) into disc;

  return jsonb_build_object(
    'schema', 1,
    'audience', case when p_internal then 'internal' else 'client' end,
    'client', case when p_client_id is null then null else jsonb_build_object('id', p_client_id, 'name', cl.business_name) end,
    'period', jsonb_build_object('from', p_from, 'to', p_to, 'previous_from', prev_from, 'previous_to', prev_to, 'timezone', 'Europe/London'),
    'current', cur, 'previous', prev,
    'rates', jsonb_build_object(
      -- Each rate's numerator is a subset of its denominator, so it can never exceed 100%.
      'sms_reply_rate', nrr_private.rate((cur ->> 'sms_reply_customers')::numeric, (cur ->> 'customers_contacted')::numeric),
      'email_reply_rate', nrr_private.rate((cur ->> 'email_reply_customers')::numeric, (cur ->> 'emails_submitted')::numeric),
      'interest_rate', nrr_private.rate((cur ->> 'interested')::numeric, (cur ->> 'unique_replies')::numeric),
      'sms_delivery_rate', nrr_private.rate((cur ->> 'sms_delivered')::numeric, ((cur ->> 'sms_delivered')::int + (cur ->> 'sms_failed')::int)::numeric),
      'handover_to_paying', nrr_private.rate((cur ->> 'handovers_paid')::numeric, (cur ->> 'handovers')::numeric)),
    'commercial', jsonb_build_object(
      'recovered_revenue_pence', rev,
      'commission_pence', (cur ->> 'commission_pence')::bigint,
      'running_charges_pence', (cur ->> 'running_charges_pence')::bigint,
      'total_fees_pence', fees,
      'revenue_after_fees_pence', rev - fees,
      'revenue_to_fee_multiple', case when fees = 0 then null else round(rev::numeric / fees, 2) end,
      'roi', null,
      'roi_note', 'ROI is not shown: it needs the client''s own job costs, which aren''t recorded.'),
    'outstanding_actions', actions,
    'recommendations', recs,
    'discrepancies', disc,
    'internal', case when p_internal then jsonb_build_object(
        'operating_costs_pence', (select sum(amount_pence) from public.nrr_operating_costs where incurred_on between p_from and p_to),
        'operating_costs_recorded', (select count(*) from public.nrr_operating_costs where incurred_on between p_from and p_to))
      else null end,
    'generated_at', now()
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- Reports
-- -----------------------------------------------------------------------------
create table public.nrr_report_settings (
  client_id        uuid primary key references public.nrr_clients (id) on delete cascade,
  monthly_enabled  boolean not null default false,
  generate_day     int not null default 3 check (generate_day between 1 and 28),
  include_commission boolean not null default true,
  updated_by       uuid,
  updated_at       timestamptz not null default now()
);

create table public.nrr_reports (
  id               uuid primary key default gen_random_uuid(),
  client_id        uuid references public.nrr_clients (id) on delete restrict,
  kind             text not null check (kind in ('monthly', 'weekly', 'quarterly', 'annual', 'custom', 'campaign', 'quotation', 'appointment',
                                                  'revenue', 'commission_statement', 'reconciliation', 'internal')),
  period_start     date not null,
  period_end       date not null,
  version          int not null check (version >= 1),
  status           text not null default 'awaiting_review' check (status in ('draft', 'awaiting_review', 'approved', 'distributed', 'superseded', 'failed')),
  snapshot         jsonb check (snapshot is null or jsonb_typeof(snapshot) = 'object'),
  snapshot_sha256  text check (snapshot_sha256 is null or snapshot_sha256 ~ '^[0-9a-f]{64}$'),
  pdf_sha256       text check (pdf_sha256 is null or pdf_sha256 ~ '^[0-9a-f]{64}$'),
  failure_reason   text check (char_length(failure_reason) <= 500),
  generated_by     uuid,
  generated_at     timestamptz not null default now(),
  approved_by      uuid,
  approved_at      timestamptz,
  distributed_at   timestamptz,
  distribution_note text check (char_length(distribution_note) <= 500),
  superseded_by    uuid references public.nrr_reports (id) on delete set null,
  constraint nrr_reports_period check (period_end >= period_start),
  constraint nrr_reports_internal_kind check ((kind = 'internal') = (client_id is null) or kind in ('commission_statement', 'reconciliation'))
);
create unique index nrr_reports_version_idx on public.nrr_reports (coalesce(client_id, '00000000-0000-0000-0000-000000000000'::uuid), kind, period_start, period_end, version);
create unique index nrr_reports_one_open_idx on public.nrr_reports (coalesce(client_id, '00000000-0000-0000-0000-000000000000'::uuid), kind, period_start, period_end)
  where status in ('draft', 'awaiting_review');
create index nrr_reports_client_idx on public.nrr_reports (client_id, period_start desc);

create table public.nrr_report_events (
  id          bigint generated always as identity primary key,
  report_id   uuid not null references public.nrr_reports (id) on delete cascade,
  kind        text not null,
  note        text check (char_length(note) <= 500),
  actor_id    uuid,
  occurred_at timestamptz not null default now()
);
create trigger nrr_report_events_ro before update or delete on public.nrr_report_events for each row
  when (current_setting('nrr.deleting_client', true) is null or current_setting('nrr.deleting_client', true) = '') execute function nrr_private.append_only();

create function nrr_private.guard_report() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    if coalesce(current_setting('nrr.deleting_client', true), '') <> '' then return old; end if;
    raise exception 'Reports are never deleted' using errcode = 'P0001';
  end if;
  if tg_op = 'UPDATE' then
    if old.status in ('approved', 'distributed', 'superseded') and row(new.snapshot, new.snapshot_sha256, new.period_start, new.period_end, new.client_id, new.kind, new.version)
       is distinct from row(old.snapshot, old.snapshot_sha256, old.period_start, old.period_end, old.client_id, old.kind, old.version) then
      raise exception 'An approved report can''t be changed: generate a new version' using errcode = 'P0001';
    end if;
    if old.pdf_sha256 is not null and new.pdf_sha256 is distinct from old.pdf_sha256 then
      raise exception 'The approved PDF fingerprint is fixed' using errcode = 'P0001';
    end if;
    if new.status is distinct from old.status and not (
         (old.status = 'draft' and new.status in ('awaiting_review', 'superseded', 'failed'))
      or (old.status = 'awaiting_review' and new.status in ('approved', 'superseded', 'draft'))
      or (old.status = 'approved' and new.status in ('distributed', 'superseded'))
      or (old.status = 'distributed' and new.status = 'superseded')) then
      raise exception 'A % report can''t become %', old.status, new.status using errcode = 'P0001';
    end if;
  end if;
  return new;
end;
$$;
create trigger nrr_reports_guard before insert or update or delete on public.nrr_reports for each row execute function nrr_private.guard_report();

/** Generate a new version (one open version per period; earlier unapproved versions are superseded). */
create function public.nrr_generate_report(p_client_id uuid, p_kind text, p_from date, p_to date)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare v_id uuid; v_snap jsonb; v_version int; v_key uuid := coalesce(p_client_id, '00000000-0000-0000-0000-000000000000'::uuid); u record;
begin
  if not nrr_private.can_report_on(p_client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
  if auth.uid() is not null and not nrr_private.is_admin() and p_kind in ('internal', 'commission_statement', 'reconciliation') then
    raise exception 'Owner/admin only' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtext('nrr-report:' || v_key::text || p_kind || p_from || p_to));
  update public.nrr_reports set status = 'superseded' where coalesce(client_id, '00000000-0000-0000-0000-000000000000'::uuid) = v_key and kind = p_kind
    and period_start = p_from and period_end = p_to and status in ('draft', 'awaiting_review');
  select coalesce(max(version), 0) + 1 into v_version from public.nrr_reports where coalesce(client_id, '00000000-0000-0000-0000-000000000000'::uuid) = v_key
    and kind = p_kind and period_start = p_from and period_end = p_to;
  begin
    v_snap := public.nrr_build_report_snapshot(p_client_id, p_from, p_to, p_kind = 'internal');
  exception when others then
    insert into public.nrr_reports (client_id, kind, period_start, period_end, version, status, failure_reason, generated_by)
    values (p_client_id, p_kind, p_from, p_to, v_version, 'failed', left(sqlerrm, 500), auth.uid()) returning id into v_id;
    return v_id;
  end;
  insert into public.nrr_reports (client_id, kind, period_start, period_end, version, status, snapshot, snapshot_sha256, generated_by)
  values (p_client_id, p_kind, p_from, p_to, v_version, 'awaiting_review', v_snap, encode(sha256(convert_to(v_snap::text, 'UTF8')), 'hex'), auth.uid())
  returning id into v_id;
  insert into public.nrr_report_events (report_id, kind, note, actor_id) values (v_id, 'generated', format('Version %s generated', v_version), auth.uid());
  -- Internal review notification (in-app record only; nothing is pushed or emailed from here).
  for u in select s.user_id from public.nrr_staff s where s.role in ('owner', 'admin') and s.is_active loop
    insert into public.nrr_notification_events (user_id, event_key, type, client_id, entity_id, title, body, url, status)
    values (u.user_id, 'report_review:' || v_id, 'report_review', p_client_id, v_id, 'Report ready for review',
      left(format('%s report %s to %s is awaiting review.', initcap(p_kind), p_from, p_to), 240), '/revenue-intelligence/reports?report=' || v_id, 'skipped')
    on conflict do nothing;
  end loop;
  return v_id;
end;
$$;

create function public.nrr_report_approve(p_report_id uuid, p_note text)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare r public.nrr_reports; v_key uuid;
begin
  select * into r from public.nrr_reports where id = p_report_id for update;
  if r.id is null then raise exception 'Report not found' using errcode = 'P0002'; end if;
  if not nrr_private.is_admin() then raise exception 'Only an owner or admin can approve reports' using errcode = '42501'; end if;
  if r.status <> 'awaiting_review' then raise exception 'Only a report awaiting review can be approved' using errcode = 'P0001'; end if;
  if (r.snapshot -> 'discrepancies' ->> 'commission_out_of_sync')::int > 0 and coalesce(btrim(p_note), '') = '' then
    raise exception 'This report has financial discrepancies: explain why it can still be approved' using errcode = 'P0001';
  end if;
  v_key := coalesce(r.client_id, '00000000-0000-0000-0000-000000000000'::uuid);
  update public.nrr_reports set status = 'superseded', superseded_by = r.id where coalesce(client_id, '00000000-0000-0000-0000-000000000000'::uuid) = v_key
    and kind = r.kind and period_start = r.period_start and period_end = r.period_end and status in ('approved', 'distributed') and id <> r.id;
  update public.nrr_reports set status = 'approved', approved_by = auth.uid(), approved_at = now() where id = r.id;
  insert into public.nrr_report_events (report_id, kind, note, actor_id) values (r.id, 'approved', left(p_note, 500), auth.uid());
end;
$$;

/** Record that an approved report was distributed (manually — automated email delivery is not enabled). */
create function public.nrr_report_record_distribution(p_report_id uuid, p_note text)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare r public.nrr_reports;
begin
  select * into r from public.nrr_reports where id = p_report_id for update;
  if not nrr_private.is_admin() then raise exception 'Only an owner or admin can record distribution' using errcode = '42501'; end if;
  if r.status <> 'approved' then raise exception 'Only an approved report can be distributed' using errcode = 'P0001'; end if;
  if coalesce(btrim(p_note), '') = '' then raise exception 'Say how it was shared' using errcode = 'P0001'; end if;
  update public.nrr_reports set status = 'distributed', distributed_at = now(), distribution_note = left(p_note, 500) where id = r.id;
  insert into public.nrr_report_events (report_id, kind, note, actor_id) values (r.id, 'distributed', left(p_note, 500), auth.uid());
end;
$$;

create function public.nrr_report_set_pdf_hash(p_report_id uuid, p_sha256 text)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare r public.nrr_reports;
begin
  select * into r from public.nrr_reports where id = p_report_id for update;
  if not nrr_private.can_report_on(r.client_id) then raise exception 'Not permitted' using errcode = '42501'; end if;
  if r.status in ('approved', 'distributed') and r.pdf_sha256 is null then update public.nrr_reports set pdf_sha256 = p_sha256 where id = r.id; end if;
end;
$$;

/** Prepare last month's reports for clients that enabled monthly reporting. Idempotent per period. */
create function public.nrr_prepare_monthly_reports(p_month date default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare m_from date := date_trunc('month', coalesce(p_month, ((now() at time zone 'Europe/London')::date - interval '1 month')::date))::date;
  m_to date; s record; made int := 0; skipped int := 0;
begin
  if not ((auth.uid() is null and session_user in ('postgres', 'supabase_admin')) or nrr_private.is_admin()) then
    raise exception 'Owner/admin or scheduler only' using errcode = '42501';
  end if;
  m_to := (m_from + interval '1 month - 1 day')::date;
  if m_to >= (now() at time zone 'Europe/London')::date then raise exception 'That month hasn''t closed yet' using errcode = 'P0001'; end if;
  for s in select rs.client_id from public.nrr_report_settings rs join public.nrr_clients c on c.id = rs.client_id
           where rs.monthly_enabled and c.status <> 'archived' loop
    if exists (select 1 from public.nrr_reports r where r.client_id = s.client_id and r.kind = 'monthly' and r.period_start = m_from and r.period_end = m_to
               and r.status not in ('failed', 'superseded')) then
      skipped := skipped + 1;
    else
      perform public.nrr_generate_report(s.client_id, 'monthly', m_from, m_to);
      made := made + 1;
    end if;
  end loop;
  return jsonb_build_object('month', m_from, 'generated', made, 'skipped_existing', skipped);
end;
$$;

-- -----------------------------------------------------------------------------
-- Revenue Overview (filters + previous period); figures from records only
-- -----------------------------------------------------------------------------
create function public.nrr_revenue_overview(p_client_id uuid, p_from date, p_to date, p_channel text default null, p_service text default null, p_campaign uuid default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v jsonb; v_days int := p_to - p_from + 1; admin boolean := nrr_private.is_admin(); today date := (now() at time zone 'Europe/London')::date;
begin
  if p_client_id is not null and not nrr_private.can_view_client(p_client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
  with
  cl as (select c.id from public.nrr_clients c where nrr_private.can_view_client(c.id) and (p_client_id is null or c.id = p_client_id)),
  j as (select jj.* from public.nrr_jobs jj join cl on cl.id = jj.client_id
        where (p_channel is null or jj.channel = p_channel) and (p_service is null or lower(jj.service_category) = lower(p_service))
          and (p_campaign is null or jj.campaign_id = p_campaign or jj.sms_campaign_id = p_campaign)),
  rec as (select p.* from public.nrr_payments p join j on j.id = p.job_id where nrr_private.payment_recognised(p.id)),
  q as (select qq.*, coalesce(qq.revised_amount_pence, qq.amount_pence) val from public.nrr_quotations qq join cl on cl.id = qq.client_id
        where (p_service is null or lower(qq.service_category) = lower(p_service))),
  slots as (select s.* from public.nrr_capacity_slots s join cl on cl.id = s.client_id where s.status = 'open' and s.slot_date >= today
            and (p_service is null or lower(s.service_category) = lower(p_service)))
  select jsonb_build_object(
    'from', p_from, 'to', p_to,
    'outstanding_quotation_value_pence', (select sum(val) from q where status = 'outstanding' and recovery_stage not in ('accepted','job_booked','completed','paid','lost','declined','expired','suppressed')),
    'outstanding_quotations', (select count(*) from q where status = 'outstanding' and recovery_stage not in ('accepted','job_booked','completed','paid','lost','declined','expired','suppressed')),
    'eligible_opportunities', (select count(*) from q where (eligibility ->> 'eligible')::boolean and recovery_stage in ('imported','awaiting_review','eligible')),
    'awaiting_price_review', (select count(*) from q where price_review_required and price_reviewed_at is null),
    'available_capacity', (select coalesce(sum(greatest(s.slots_total - (select count(*) from public.nrr_capacity_claims k where k.slot_id = s.id and k.status in ('held','confirmed')), 0)), 0) from slots s),
    'qualified_leads_awaiting', (select count(*) from public.nrr_replies r join cl on cl.id = r.client_id where r.archived_at is null and r.qualification_status = 'qualified' and r.handover_status in ('not_ready', 'ready')),
    'jobs_awaiting_confirmation', (select count(*) from j where stage in ('handed_to_client', 'appointment_arranged', 'quotation_issued', 'accepted')),
    'jobs_completed', (select count(*) from j where completed_on between p_from and p_to),
    'jobs_awaiting_payment', (select count(*) from j where stage in ('completed', 'invoiced', 'partially_paid')),
    'recovered_revenue_pence', coalesce((select sum(amount_pence) from rec where received_on between p_from and p_to), 0),
    'previous_recovered_revenue_pence', coalesce((select sum(amount_pence) from rec where received_on between p_from - v_days and p_from - 1), 0),
    'commission_earned_pence', case when admin then coalesce((select sum(e.amount_pence) from public.nrr_commission_entries e join cl on cl.id = e.client_id where e.kind in ('commission','refund_adjustment','correction') and e.payment_id is not null and e.effective_on between p_from and p_to), 0) end,
    'commission_outstanding_pence', case when admin then coalesce((select sum(nrr_private.balance_effect(e.kind, e.amount_pence)) from public.nrr_commission_entries e join cl on cl.id = e.client_id where e.effective_on <= p_to), 0) end,
    'running_charges_pence', case when admin then coalesce((select sum(e.amount_pence) from public.nrr_commission_entries e join cl on cl.id = e.client_id where e.kind in ('running_charge','setup_charge') and e.effective_on between p_from and p_to), 0) end,
    'discrepancies', (select count(*) from public.nrr_attribution_issues a join cl on cl.id = a.client_id),
    'outcomes_overdue', (select count(*) from public.nrr_outcomes_queue o join cl on cl.id = o.client_id where o.client_overdue or o.review_due),
    'trend', (select coalesce(jsonb_agg(jsonb_build_object('month', m, 'pence', coalesce((select sum(amount_pence) from rec where date_trunc('month', received_on) = m), 0)) order by m), '[]')
              from generate_series(date_trunc('month', p_to::timestamp) - interval '11 months', date_trunc('month', p_to::timestamp), interval '1 month') m),
    'by_channel', (select coalesce(jsonb_object_agg(channel, s), '{}') from (select j.channel, sum(rec.amount_pence) s from rec join j on j.id = rec.job_id where rec.received_on between p_from and p_to group by 1) x),
    'by_source', (select coalesce(jsonb_object_agg(attribution_source, s), '{}') from (select j.attribution_source, sum(rec.amount_pence) s from rec join j on j.id = rec.job_id where rec.received_on between p_from and p_to group by 1) x),
    'by_service', (select coalesce(jsonb_object_agg(coalesce(service_category, 'Not recorded'), s), '{}') from (select j.service_category, sum(rec.amount_pence) s from rec join j on j.id = rec.job_id where rec.received_on between p_from and p_to group by 1) x),
    'financial_access', admin
  ) into v;
  return v;
end;
$$;


/** Confirmed revenue by campaign (email or SMS) for a period; used by Atlas and reports. */
create function public.nrr_revenue_by_campaign(p_client_id uuid, p_from date, p_to date)
returns table (campaign_id uuid, campaign_name text, channel text, revenue_pence bigint, paying_jobs bigint)
language plpgsql stable security definer set search_path = '' as $$
begin
  if p_client_id is not null and not nrr_private.can_view_client(p_client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
  return query
  select coalesce(j.campaign_id, j.sms_campaign_id), coalesce(c.name, sc.name, 'No campaign'), case when j.campaign_id is not null then 'email' when j.sms_campaign_id is not null then 'sms' else 'none' end,
    sum(p.amount_pence)::bigint, count(distinct j.id) filter (where p.amount_pence > 0)
  from public.nrr_payments p join public.nrr_jobs j on j.id = p.job_id
  left join public.nrr_campaigns c on c.id = j.campaign_id left join public.nrr_sms_campaigns sc on sc.id = j.sms_campaign_id
  where nrr_private.can_view_client(p.client_id) and (p_client_id is null or p.client_id = p_client_id)
    and p.received_on between p_from and p_to and nrr_private.payment_recognised(p.id)
  group by 1, 2, 3
  order by 4 desc
  limit 50;
end;
$$;

-- -----------------------------------------------------------------------------
-- Client deletion keeps financial history
-- -----------------------------------------------------------------------------
do $$
declare src text;
begin
  select pg_get_functiondef('public.nrr_delete_client(uuid, text)'::regprocedure) into src;
  if position('delete from public.nrr_atlas_conversations where client_id = p_client_id;' in src) = 0 then
    raise exception 'nrr_delete_client has changed; update this migration';
  end if;
  src := replace(src, 'delete from public.nrr_atlas_conversations where client_id = p_client_id;',
    '-- Financial and reporting history must be retained: archive the client instead.
  if exists (select 1 from public.nrr_payments where client_id = p_client_id)
     or exists (select 1 from public.nrr_commission_entries where client_id = p_client_id)
     or exists (select 1 from public.nrr_commission_agreements where client_id = p_client_id)
     or exists (select 1 from public.nrr_reports where client_id = p_client_id and status in (''approved'', ''distributed'', ''superseded'')) then
    raise exception ''This client has payments, commission records or approved reports, which must be kept. Archive the client instead.'' using errcode = ''P0001'';
  end if;
  delete from public.nrr_report_events where report_id in (select id from public.nrr_reports where client_id = p_client_id);
  delete from public.nrr_reports where client_id = p_client_id;
  delete from public.nrr_report_settings where client_id = p_client_id;
  delete from public.nrr_outcome_tokens where client_id = p_client_id;
  delete from public.nrr_lead_outcomes where client_id = p_client_id;
  delete from public.nrr_outcome_settings where client_id = p_client_id;
  delete from public.nrr_job_events where client_id = p_client_id;
  delete from public.nrr_jobs where client_id = p_client_id;
  delete from public.nrr_capacity_events where client_id = p_client_id;
  delete from public.nrr_capacity_releases where client_id = p_client_id;
  delete from public.nrr_capacity_waitlist where client_id = p_client_id;
  delete from public.nrr_capacity_claims where client_id = p_client_id;
  delete from public.nrr_capacity_slots where client_id = p_client_id;
  delete from public.nrr_quotation_imports where client_id = p_client_id;
  delete from public.nrr_atlas_conversations where client_id = p_client_id;');
  -- Quotations must go before contacts (their own deletion keeps history tables via cascade).
  src := replace(src, 'delete from public.nrr_quotations where client_id = p_client_id;',
    'delete from public.nrr_quotation_links where client_id = p_client_id;
  delete from public.nrr_quotations where client_id = p_client_id;');
  execute src;
end;
$$;

-- -----------------------------------------------------------------------------
-- RLS
-- -----------------------------------------------------------------------------
revoke all on table public.nrr_report_settings, public.nrr_reports, public.nrr_report_events from anon, authenticated;
grant select, insert, update on table public.nrr_report_settings to authenticated;
grant select on table public.nrr_reports, public.nrr_report_events to authenticated;
alter table public.nrr_report_settings enable row level security;
alter table public.nrr_reports enable row level security;
alter table public.nrr_report_events enable row level security;
create policy "nrr report settings view" on public.nrr_report_settings for select to authenticated using (nrr_private.can_view_client(client_id));
create policy "nrr report settings admin" on public.nrr_report_settings for insert to authenticated with check (nrr_private.is_admin());
create policy "nrr report settings admin update" on public.nrr_report_settings for update to authenticated using (nrr_private.is_admin()) with check (nrr_private.is_admin());
create policy "nrr reports view" on public.nrr_reports for select to authenticated
  using ((client_id is null and nrr_private.is_admin()) or (client_id is not null and nrr_private.can_view_client(client_id)
         and (kind not in ('commission_statement', 'reconciliation') or nrr_private.is_admin())));
create policy "nrr report events view" on public.nrr_report_events for select to authenticated
  using (exists (select 1 from public.nrr_reports r where r.id = report_id));

revoke all on function nrr_private.can_report_on(uuid), nrr_private.period_metrics(uuid, date, date), nrr_private.rate(numeric, numeric),
  nrr_private.guard_report() from public, anon, authenticated;
revoke all on function public.nrr_build_report_snapshot(uuid, date, date, boolean), public.nrr_generate_report(uuid, text, date, date),
  public.nrr_report_approve(uuid, text), public.nrr_report_record_distribution(uuid, text), public.nrr_report_set_pdf_hash(uuid, text),
  public.nrr_prepare_monthly_reports(date), public.nrr_revenue_overview(uuid, date, date, text, text, uuid), public.nrr_revenue_by_campaign(uuid, date, date) from public, anon;
grant execute on function public.nrr_build_report_snapshot(uuid, date, date, boolean), public.nrr_generate_report(uuid, text, date, date),
  public.nrr_report_approve(uuid, text), public.nrr_report_record_distribution(uuid, text), public.nrr_report_set_pdf_hash(uuid, text),
  public.nrr_prepare_monthly_reports(date), public.nrr_revenue_overview(uuid, date, date, text, text, uuid), public.nrr_revenue_by_campaign(uuid, date, date) to authenticated;
