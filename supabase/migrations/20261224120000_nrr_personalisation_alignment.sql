-- =============================================================================
-- NRR personalisation and Make alignment (ADDITIVE; NOT applied to the shared DB)
--
-- Mandatory customer personalisation, decided by the database:
--   * nrr_private.personalisation_context(contact, basis): the VERIFIED facts a
--     message may use (first name, business name, and a completed service or a
--     quotation from the client's own records, with its source id). Nothing
--     supplied by a browser or by Make counts as verification.
--   * Campaigns (email and SMS) declare a personalisation basis: first_name,
--     completed_service or quote. Customers without the verified facts are
--     excluded with a reason (email: send boundary; SMS: batch builder; follow-ups:
--     audience and final dispatch check) and listed for human review.
--   * Follow-up dispatch payloads carry the raw step template and the verified
--     context; the server renders and checks it, and holds the step if it can't.
--   * A secret-gated service function gives the server-only adapters the same
--     context for NRR 13 / NRR 07 / NRR 10 / NRR 14 requests.
-- Nothing is switched on. ROLLBACK: supabase/rollbacks/20261224120000_nrr_personalisation_alignment.rollback.sql
-- =============================================================================

insert into nrr_private.replaced_functions (migration, signature, definition)
select '20261224120000', p.oid::regprocedure::text, pg_get_functiondef(p.oid)
from pg_proc p
where p.oid in ('nrr_private.campaign_protection_blocks(uuid)'::regprocedure,
                'nrr_private.followup_audience(uuid)'::regprocedure,
                'public.nrr_followup_dispatch_begin(text, uuid, text)'::regprocedure,
                'public.nrr_sms_audience(uuid)'::regprocedure)
on conflict (migration, signature) do nothing;

alter table public.nrr_campaigns
  add column personalisation_basis text not null default 'first_name' check (personalisation_basis in ('first_name', 'completed_service', 'quote'));
alter table public.nrr_sms_campaigns
  add column personalisation_basis text not null default 'first_name' check (personalisation_basis in ('first_name', 'completed_service', 'quote'));
comment on column public.nrr_campaigns.personalisation_basis is
  'Verified facts every recipient must have: first_name (always required), completed_service or quote (from the client''s own records). Others are excluded with a reason.';

-- -----------------------------------------------------------------------------
-- Verified personalisation context
-- -----------------------------------------------------------------------------
/** A first name that can safely open a message ("Hi Sarah,"): letters only, not a title or placeholder. */
create function nrr_private.usable_first_name(p text) returns text language sql immutable set search_path = '' as $$
  -- Capitals-only or lower-case-only names ("SARAH", "sarah") are normalised to "Sarah"; mixed case ("McDonald") is kept.
  select case when n ~ '^[[:alpha:]][[:alpha:]''’ -]{0,39}$'
              and lower(n) not in ('customer', 'client', 'unknown', 'test', 'n/a', 'na', 'none', 'null', 'sir', 'madam', 'mr', 'mrs', 'ms', 'miss', 'dr',
                                   'homeowner', 'resident', 'occupier', 'tenant', 'friend', 'there', 'valued customer', 'the occupier')
         then case when n = upper(n) or n = lower(n) then initcap(n) else n end end
  from (select regexp_replace(btrim(coalesce(p, '')), '\s+', ' ', 'g') n) z;
$$;

/** A history description that can go into a sentence: no prices, percentages, dates or links. */
create function nrr_private.usable_history_text(p text) returns text language sql immutable set search_path = '' as $$
  select case when char_length(d) between 3 and 120 and d ~ '[[:alpha:]]{3}'
              and d !~ '£|\$|€|%|\m\d{1,2}[/.-]\d{1,2}([/.-]\d{2,4})?\M|https?://|www\.|@|\{\{|\}\}|\[\[|\]\]'
         then d end
  from (select regexp_replace(btrim(coalesce(p, '')), '\s+', ' ', 'g') d) z;
$$;

create function nrr_private.personalisation_context(p_contact uuid, p_basis text default 'first_name') returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare k public.nrr_contacts; v_business text; v_first text; v_hist jsonb; v_missing text[] := '{}'; v_reason text;
  q record; j record;
begin
  if p_basis is null or p_basis not in ('first_name', 'completed_service', 'quote') then raise exception 'Unknown personalisation basis' using errcode = '22023'; end if;
  select * into k from public.nrr_contacts where id = p_contact;
  if k.id is null then return jsonb_build_object('ok', false, 'missing', jsonb_build_array('no_customer'), 'reason', 'Customer not found.'); end if;
  select nullif(btrim(business_name), '') into v_business from public.nrr_clients where id = k.client_id;
  v_first := nrr_private.usable_first_name(k.first_name);
  if v_first is null then v_missing := v_missing || case when coalesce(btrim(k.first_name), '') = '' then 'no_first_name' else 'unusable_first_name' end; end if;
  if v_business is null then v_missing := v_missing || 'no_business_name'::text; end if;

  if p_basis = 'quote' then
    -- Only a quotation recorded for THIS customer of THIS client, never accepted work (that would be a job).
    select x.id, x.reference, nrr_private.usable_history_text(x.description) d, x.description raw, x.issued_on into q
    from public.nrr_quotations x
    where x.contact_id = k.id and x.client_id = k.client_id and x.status in ('outstanding', 'expired', 'lost')
    order by x.issued_on desc nulls last, x.created_at desc limit 1;
    if q.id is null then v_missing := v_missing || 'no_quote'::text;
    elsif q.d is null then v_missing := v_missing || 'quote_description_unusable'::text;
    else v_hist := jsonb_build_object('type', 'quote', 'description', q.d, 'date', q.issued_on, 'source_id', 'quotation:' || q.id, 'reference', q.reference); end if;
  elsif p_basis = 'completed_service' then
    -- Most reliable first: a completed job, then the customer record's last completed service, then imported purchase history.
    select x.id, nrr_private.usable_history_text(x.description) d, x.completed_on into j
    from public.nrr_jobs x
    where x.contact_id = k.id and x.client_id = k.client_id and x.stage in ('completed', 'invoiced', 'partially_paid', 'paid') and x.completed_on is not null
    order by x.completed_on desc limit 1;
    if j.id is not null and j.d is not null then
      v_hist := jsonb_build_object('type', 'completed_service', 'description', j.d, 'date', j.completed_on, 'source_id', 'job:' || j.id);
    elsif nrr_private.usable_history_text(k.last_completed_service) is not null then
      v_hist := jsonb_build_object('type', 'completed_service', 'description', nrr_private.usable_history_text(k.last_completed_service), 'date', k.last_service_date,
        'source_id', 'contact:' || k.id || ':last_completed_service');
    elsif nrr_private.usable_history_text(k.previous_service) is not null then
      v_hist := jsonb_build_object('type', 'completed_service', 'description', nrr_private.usable_history_text(k.previous_service), 'date', k.last_purchase_date,
        'source_id', 'contact:' || k.id || ':previous_service');
    elsif coalesce(btrim(k.last_completed_service), btrim(k.previous_service), '') <> '' then v_missing := v_missing || 'service_description_unusable'::text;
    else v_missing := v_missing || 'no_completed_service'::text; end if;
  end if;

  v_reason := case
    when 'no_first_name' = any (v_missing) then 'No first name on the customer record.'
    when 'unusable_first_name' = any (v_missing) then 'The first name doesn''t look like a real first name.'
    when 'no_business_name' = any (v_missing) then 'The client has no business name.'
    when 'no_quote' = any (v_missing) then 'No quotation is recorded for this customer.'
    when 'quote_description_unusable' = any (v_missing) then 'The quotation has no usable description (blank, or it contains a price, date or link).'
    when 'no_completed_service' = any (v_missing) then 'No completed service is recorded for this customer.'
    when 'service_description_unusable' = any (v_missing) then 'The service history can''t be used in a sentence (it contains a price, date or link).'
  end;
  return jsonb_build_object('ok', cardinality(v_missing) = 0, 'verified', cardinality(v_missing) = 0, 'missing', to_jsonb(v_missing), 'reason', v_reason,
    'client_id', k.client_id, 'customer_id', k.id, 'business_name', v_business, 'first_name', v_first, 'basis', p_basis,
    'history', v_hist, 'source_id', coalesce(v_hist ->> 'source_id', 'contact:' || k.id), 'checked_at', now());
end;
$$;

/** Staff: verified contexts for a client's customers (other clients' ids are ignored, never mixed in). */
create function public.nrr_personalisation_contexts(p_client_id uuid, p_contact_ids uuid[], p_basis text default 'first_name') returns setof jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not nrr_private.can_view_client(p_client_id) then raise exception 'Client not found' using errcode = 'P0002'; end if;
  if cardinality(p_contact_ids) > 5000 then raise exception 'Too many customers in one request' using errcode = '22023'; end if;
  return query select nrr_private.personalisation_context(k.id, p_basis) from public.nrr_contacts k where k.client_id = p_client_id and k.id = any (p_contact_ids);
end;
$$;

/** Service (server-only adapters): one customer's verified context, checked against the expected client. */
create function public.nrr_service_personalisation(p_secret text, p_client_id uuid, p_contact_id uuid, p_basis text default 'first_name') returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v jsonb;
begin
  perform nrr_private.check_integration_secret(p_secret);
  v := nrr_private.personalisation_context(p_contact_id, p_basis);
  if (v ->> 'client_id') is distinct from p_client_id::text then
    return jsonb_build_object('ok', false, 'verified', false, 'missing', jsonb_build_array('identity_mismatch'), 'reason', 'The customer doesn''t belong to this client.');
  end if;
  return v;
end;
$$;

-- -----------------------------------------------------------------------------
-- Basis on campaigns; preview of the rendered audience and the exclusions
-- -----------------------------------------------------------------------------
create function public.nrr_set_personalisation_basis(p_kind text, p_id uuid, p_basis text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare v_client uuid; v_old text;
begin
  if p_basis not in ('first_name', 'completed_service', 'quote') then raise exception 'Unknown personalisation basis' using errcode = '22023'; end if;
  if p_kind = 'email_campaign' then
    select client_id, personalisation_basis into v_client, v_old from public.nrr_campaigns where id = p_id for update;
  elsif p_kind = 'sms_campaign' then
    select client_id, personalisation_basis into v_client, v_old from public.nrr_sms_campaigns where id = p_id for update;
  else raise exception 'Unknown campaign kind' using errcode = '22023'; end if;
  if v_client is null or not nrr_private.can_manage_client(v_client) then raise exception 'Campaign not found' using errcode = 'P0002'; end if;
  if v_old = p_basis then return jsonb_build_object('changed', false); end if;
  -- A different audience rule invalidates any approval: review and approve again.
  if p_kind = 'email_campaign' then
    if exists (select 1 from public.nrr_campaigns where id = p_id and send_status in ('sending', 'sent', 'uncertain')) then
      raise exception 'This campaign has already been sent' using errcode = 'P0001';
    end if;
    update public.nrr_campaigns set personalisation_basis = p_basis, approved_at = null, approved_by = null, approval_fingerprint = null where id = p_id;
  else
    if exists (select 1 from public.nrr_sms_campaigns where id = p_id and state not in ('draft', 'audience', 'review')) then
      raise exception 'This SMS campaign is past review' using errcode = 'P0001';
    end if;
    update public.nrr_sms_campaigns set personalisation_basis = p_basis, approved_fingerprint = null where id = p_id;
  end if;
  perform nrr_private.audit(v_client, case p_kind when 'email_campaign' then 'campaign' else 'sms_campaign' end, p_id::text, 'personalisation_basis_changed',
    format('Personalisation basis changed from %s to %s; approval cleared.', v_old, p_basis), jsonb_build_object('from', v_old, 'to', p_basis));
  return jsonb_build_object('changed', true);
end;
$$;

create function public.nrr_personalisation_preview(p_kind text, p_id uuid, p_limit int default 6) returns jsonb
language plpgsql stable security definer set search_path = '' set jit = off as $$
declare v_client uuid; v_basis text; v_ids uuid[]; v_seg uuid; s public.nrr_followup_sequences; v_blocked jsonb := '[]';
begin
  if p_kind = 'email_campaign' then
    select client_id, personalisation_basis, segment_id into v_client, v_basis, v_seg from public.nrr_campaigns where id = p_id;
    -- Marketing eligibility first, with the same rule as the send boundary (suppressions,
    -- opt-outs, unverified or ineligible): those customers are listed as excluded, never previewed.
    with m as (
      select k.id, nrr_private.segment_bucket(k.eligibility_status, x.reason, k.followups_stopped, k.opt_out_exercised, k.email) bucket,
             coalesce(nullif(btrim(k.first_name), ''), '(no first name)') || coalesce(' ' || left(nullif(btrim(k.last_name), ''), 1) || '.', '') label
      from public.nrr_segment_members sm join public.nrr_contacts k on k.id = sm.contact_id and k.client_id = sm.client_id
      left join public.nrr_contact_suppressions x on x.client_id = k.client_id and x.email = k.email and x.lifted_at is null
      where sm.segment_id = v_seg and sm.excluded_at is null and k.email is not null)
    select array_agg(id) filter (where bucket = 'eligible'),
           coalesce(jsonb_agg(jsonb_build_object('customer_id', id, 'label', label, 'missing', '[]'::jsonb,
             'reason', case bucket when 'suppressed' then 'Opted out of marketing emails.' when 'unverified' then 'Marketing permission not verified.' else 'Not eligible for marketing.' end)
             order by label) filter (where bucket <> 'eligible'), '[]')
      into v_ids, v_blocked from m;
  elsif p_kind = 'sms_campaign' then
    select client_id, personalisation_basis, segment_id into v_client, v_basis, v_seg from public.nrr_sms_campaigns where id = p_id;
    select array_agg(sm.contact_id) into v_ids from public.nrr_segment_members sm join public.nrr_contacts k on k.id = sm.contact_id and k.client_id = sm.client_id
      where sm.segment_id = v_seg and sm.excluded_at is null and nrr_private.contact_sms_number(k.mobile_e164, k.phone) is not null;
  elsif p_kind = 'followup_sequence' then
    select * into s from public.nrr_followup_sequences where id = p_id;
    v_client := s.client_id;
    v_basis := case s.origin_kind when 'email_campaign' then (select personalisation_basis from public.nrr_campaigns where id = s.origin_campaign_id)
                                  else (select personalisation_basis from public.nrr_sms_campaigns where id = s.origin_sms_campaign_id) end;
    select array_agg(a.contact_id) into v_ids from nrr_private.followup_audience(p_id) a
      where a.eligible or a.reason like 'Needs personalisation review%';
  else raise exception 'Unknown kind' using errcode = '22023'; end if;
  if v_client is null or not nrr_private.can_view_client(v_client) then raise exception 'Not found' using errcode = 'P0002'; end if;
  return (
    with ctx as (select nrr_private.personalisation_context(i, coalesce(v_basis, 'first_name')) c from unnest(coalesce(v_ids, '{}')) i),
    named as (select c, (select coalesce(nullif(btrim(k.first_name), ''), '(no first name)') || coalesce(' ' || left(nullif(btrim(k.last_name), ''), 1) || '.', '')
                         from public.nrr_contacts k where k.id = (c ->> 'customer_id')::uuid) label from ctx)
    select jsonb_build_object('client_id', v_client, 'basis', coalesce(v_basis, 'first_name'),
      'total', count(*) + jsonb_array_length(v_blocked), 'ready', count(*) filter (where (c ->> 'ok')::boolean),
      'excluded', count(*) filter (where not (c ->> 'ok')::boolean) + jsonb_array_length(v_blocked),
      'samples', coalesce((select jsonb_agg(z.c) from (select c from named where (c ->> 'ok')::boolean order by c ->> 'customer_id' limit greatest(1, least(coalesce(p_limit, 6), 20))) z), '[]'),
      'exclusions', v_blocked || coalesce((select jsonb_agg(jsonb_build_object('customer_id', z.c ->> 'customer_id', 'label', z.label, 'reason', z.c ->> 'reason', 'missing', z.c -> 'missing'))
                               from (select c, label from named where not (c ->> 'ok')::boolean order by label limit 200) z), '[]'),
      'missing_counts', coalesce((select jsonb_object_agg(m, n) from (select m, count(*) n from named, jsonb_array_elements_text(c -> 'missing') m group by m) y), '{}'))
    from named);
end;
$$;

-- -----------------------------------------------------------------------------
-- Follow-ups: hold a step the server can't personalise safely
-- -----------------------------------------------------------------------------
create function public.nrr_followup_dispatch_hold(p_secret text, p_attempt_id uuid, p_reason text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare a public.nrr_followup_attempts;
begin
  perform nrr_private.check_integration_secret(p_secret);
  select * into a from public.nrr_followup_attempts where id = p_attempt_id for update;
  if a.id is null then raise exception 'Attempt not found' using errcode = 'P0002'; end if;
  -- Only before any provider call: a claimed attempt whose dispatch was begun but not finished.
  if a.status <> 'claimed' or a.dispatch_started_at is null or a.outcome_at is not null then return jsonb_build_object('status', 'unchanged', 'attempt_status', a.status); end if;
  update public.nrr_followup_attempts set status = 'withdrawn', error = left('Needs personalisation review: ' || coalesce(p_reason, 'not rendered'), 500), outcome_at = now() where id = a.id;
  update public.nrr_followup_enrolments set status = 'held', held_reason = left('Needs personalisation review: ' || coalesce(p_reason, 'not rendered'), 300), updated_at = now()
  where id = a.enrolment_id and status in ('pending', 'due', 'held');
  perform nrr_private.audit(a.client_id, 'followup_enrolment', a.enrolment_id::text, 'followup_personalisation_hold', left('Step held: ' || coalesce(p_reason, 'not rendered'), 300), '{}'::jsonb);
  return jsonb_build_object('status', 'held');
end;
$$;

-- -----------------------------------------------------------------------------
-- Replaced functions (old definitions saved above; restored by the rollback)
-- -----------------------------------------------------------------------------
create or replace function nrr_private.campaign_protection_blocks(p_campaign_id uuid)
returns table (contact_id uuid, email text, reasons jsonb)
language sql stable security definer set search_path = '' set jit = off as $$
  with camp as (select * from public.nrr_campaigns where id = p_campaign_id),
  p as (select x.* from camp, nrr_private.contact_protections(camp.client_id, null, camp.id) x),
  prot as (
    select k.id, lower(k.email) em, p.reasons
    from camp join public.nrr_segment_members sm on sm.segment_id = camp.segment_id and sm.excluded_at is null
    join public.nrr_contacts k on k.id = sm.contact_id and k.client_id = sm.client_id
    join p on p.contact_id = k.id
    where k.email is not null and (p.blocked or not p.email_ok)
  ),
  -- Mandatory personalisation: no generic marketing email when the verified facts are missing.
  pers as (
    select k.id, lower(k.email) em,
      jsonb_build_array(jsonb_build_object('code', 'missing_personalisation', 'level', 'block', 'detail', pc ->> 'reason', 'missing', pc -> 'missing')) reasons
    from camp join public.nrr_segment_members sm on sm.segment_id = camp.segment_id and sm.excluded_at is null
    join public.nrr_contacts k on k.id = sm.contact_id and k.client_id = sm.client_id
    cross join lateral (select nrr_private.personalisation_context(k.id, camp.personalisation_basis) pc) z
    where k.email is not null and not (pc ->> 'ok')::boolean
  )
  select u.id, u.em, jsonb_agg(r order by r ->> 'code')
  from (select * from prot union all select * from pers) u, jsonb_array_elements(u.reasons) r
  group by u.id, u.em;
$$;

create or replace function nrr_private.followup_audience(p_sequence uuid) returns table (contact_id uuid, eligible boolean, reason text)
language plpgsql stable security definer set search_path = '' set jit = off as $$
declare s public.nrr_followup_sequences; v_origin jsonb; v_sent timestamptz; v_channels text[]; v_first text; v_basis text;
begin
  select * into s from public.nrr_followup_sequences where id = p_sequence;
  select channel into v_first from public.nrr_followup_steps where sequence_id = p_sequence and step_no = 1;
  v_origin := nrr_private.followup_origin_state(s);
  if not (v_origin ->> 'ok')::boolean then return; end if;
  v_sent := (v_origin ->> 'sent_at')::timestamptz;
  v_basis := case s.origin_kind when 'email_campaign' then (select personalisation_basis from public.nrr_campaigns where id = s.origin_campaign_id)
                                else (select personalisation_basis from public.nrr_sms_campaigns where id = s.origin_sms_campaign_id) end;
  select array_agg(distinct channel) into v_channels from public.nrr_followup_steps where sequence_id = s.id;
  return query
  with recipients as (
    select t.contact_id from public.nrr_contact_touches t
    where s.origin_kind = 'email_campaign' and t.source_kind = 'email_campaign' and t.source_id = s.origin_campaign_id and t.status = 'sent'
    union
    select m.contact_id from public.nrr_sms_messages m join public.nrr_sms_batches b on b.id = m.batch_id
    where s.origin_kind = 'sms_campaign' and m.sms_campaign_id = s.origin_sms_campaign_id and not b.simulation and m.status in ('sent', 'delivered') and m.contact_id is not null
  ),
  prot as (select * from nrr_private.contact_protections(s.client_id, null, coalesce(s.origin_campaign_id, s.origin_sms_campaign_id)))
  select r.contact_id,
    reason_txt is null,
    reason_txt
  from recipients r
  join public.nrr_contacts k on k.id = r.contact_id and k.client_id = s.client_id
  left join prot p on p.contact_id = r.contact_id
  cross join lateral (select case
      when exists (select 1 from public.nrr_replies x where x.client_id = s.client_id and x.contact_id = r.contact_id and coalesce(x.received_at, x.created_at) >= v_sent)
        then 'Responded (email or SMS)'
      when k.followups_stopped then 'Follow-ups stopped for this customer'
      when nrr_private.phone_on_hold(k.mobile_e164) and 'sms' = any (v_channels) then 'Number on hold (shared number)'
      when p.blocked then 'Contact protection: ' || coalesce((select string_agg(x ->> 'code', ', ') from jsonb_array_elements(p.reasons) x where x ->> 'level' = 'block'), 'blocked')
      when not (nrr_private.personalisation_context(k.id, coalesce(v_basis, 'first_name')) ->> 'ok')::boolean
        then 'Needs personalisation review: ' || (nrr_private.personalisation_context(k.id, coalesce(v_basis, 'first_name')) ->> 'reason')
      -- Each step is rechecked for its own channel when claimed; to be enrolled, the first step's channel must be allowed now.
      when v_first = 'email' and not coalesce(p.email_ok, false) then 'Not eligible for email (first step)'
      when v_first = 'sms' and not coalesce(p.sms_ok, false) then 'Not eligible for SMS (first step)'
    end as reason_txt) z;
end;
$$;

create or replace function public.nrr_followup_dispatch_begin(p_secret text, p_attempt_id uuid, p_device_ref text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare a public.nrr_followup_attempts; e public.nrr_followup_enrolments; s public.nrr_followup_sequences; st public.nrr_followup_steps; k public.nrr_contacts;
  chk jsonb; v_block text; v_dev uuid; ps jsonb; u jsonb; cfg nrr_private.followup_config;
begin
  perform nrr_private.check_integration_secret(p_secret);
  select * into a from public.nrr_followup_attempts where id = p_attempt_id for update;
  if a.id is null then raise exception 'Attempt not found' using errcode = 'P0002'; end if;
  if a.status <> 'claimed' or a.dispatch_started_at is not null then return jsonb_build_object('status', 'unchanged', 'attempt_status', a.status); end if;
  select * into e from public.nrr_followup_enrolments where id = a.enrolment_id for update;
  select * into s from public.nrr_followup_sequences where id = a.sequence_id;
  select * into st from public.nrr_followup_steps where sequence_id = s.id and step_no = a.step_no;
  select * into k from public.nrr_contacts where id = a.contact_id and client_id = a.client_id;
  select * into cfg from nrr_private.followup_config where id = 1;
  -- Final eligibility check immediately before dispatch: the same rules as evaluation and claim.
  if not cfg.dispatch_enabled then v_block := 'Follow-up dispatch was switched off.';
  elsif s.approved_version is distinct from s.version then v_block := 'The sequence changed after approval.';
  else
    chk := nrr_private.followup_check(e, now());
    if chk is not null then v_block := chk ->> 'reason'; end if;
  end if;
  if v_block is null and a.channel = 'sms' then
    select id into v_dev from public.nrr_sms_devices where device_ref = p_device_ref;
    ps := case when v_dev is null then jsonb_build_object('ok', false, 'reason', 'No SMS phone is configured.') else nrr_private.presend_state(v_dev, now()) end;
    if not (ps ->> 'ok')::boolean then v_block := ps ->> 'reason'; end if;
    if v_block is null then u := nrr_private.provider_usage('textbee', now()); if not (u ->> 'ok')::boolean then v_block := u ->> 'reason'; end if; end if;
  end if;
  if v_block is not null then
    update public.nrr_followup_attempts set status = 'withdrawn', error = left(v_block, 500), outcome_at = now() where id = a.id;
    update public.nrr_followup_enrolments set status = case when chk ->> 'action' in ('stop') then 'stopped' when chk ->> 'action' = 'expire' then 'expired' else 'held' end,
      stop_reason = case when chk ->> 'action' in ('stop', 'expire') then chk ->> 'reason' end,
      held_reason = case when coalesce(chk ->> 'action', 'hold') not in ('stop', 'expire') then left('Not sent: ' || v_block, 300) end, updated_at = now() where id = e.id;
    return jsonb_build_object('status', 'blocked', 'reason', v_block);
  end if;
  update public.nrr_followup_attempts set dispatch_started_at = now(), provider = case a.channel when 'email' then 'brevo' else 'textbee' end,
    checks = checks || jsonb_build_object('dispatch_checked_at', now(), 'presend', ps, 'usage', u) where id = a.id;
  return jsonb_build_object('status', 'ready', 'attempt_id', a.id, 'request_id', a.id, 'client_id', a.client_id, 'client_name', (select business_name from public.nrr_clients where id = a.client_id),
    'customer_id', a.contact_id, 'sequence_id', s.id, 'step_no', a.step_no, 'channel', a.channel, 'campaign_id', s.origin_campaign_id, 'sms_campaign_id', s.origin_sms_campaign_id,
    'to', case a.channel when 'email' then lower(k.email) else k.mobile_e164 end, 'first_name', k.first_name, 'sender', st.sender_identity,
    'subject', st.subject, 'body_template', st.body, 'device_id', p_device_ref,
    -- The server renders the step from these verified facts only; it holds the step if it can't (nrr_followup_dispatch_hold).
    'personalisation', nrr_private.personalisation_context(k.id, coalesce(case s.origin_kind when 'email_campaign'
        then (select personalisation_basis from public.nrr_campaigns where id = s.origin_campaign_id)
        else (select personalisation_basis from public.nrr_sms_campaigns where id = s.origin_sms_campaign_id) end, 'first_name')));
end;
$$;


/**
 * For SECURITY INVOKER audience functions: why a customer can't be personalised
 * (a reason code), or null. Only for customers the caller may see; no facts returned.
 */
create function nrr_private.personalisation_problem(p_contact uuid, p_basis text) returns text
language plpgsql stable security definer set search_path = '' as $$
declare v_client uuid; v jsonb;
begin
  select client_id into v_client from public.nrr_contacts where id = p_contact;
  if v_client is null or not nrr_private.can_view_client(v_client) then return 'no_customer'; end if;
  v := nrr_private.personalisation_context(p_contact, p_basis);
  return case when (v ->> 'ok')::boolean then null else coalesce(v -> 'missing' ->> 0, 'unverified') end;
end;
$$;

-- SMS audience: customers whose text can't be personalised from verified facts are excluded (reason missing_personalisation).
create or replace function public.nrr_sms_audience(p_sms_campaign_id uuid)
returns table (contact_id uuid, phone_e164 text, first_name text, previous_service text, next_service_due date, reason text)
language sql stable security invoker set search_path = '' as $$
  with camp as (select id, client_id, segment_id, personalisation_basis from public.nrr_sms_campaigns where id = p_sms_campaign_id),
  base as (
    select c.*, nrr_private.contact_sms_number(c.mobile_e164, c.phone) num, camp.personalisation_basis basis
    from camp join public.nrr_contacts c on c.client_id = camp.client_id
    where camp.segment_id is null
       or exists (select 1 from public.nrr_segment_members sm where sm.segment_id = camp.segment_id and sm.contact_id = c.id and sm.excluded_at is null)
  ),
  judged as (
    select b.id, b.num, b.first_name, b.previous_service, b.next_service_due, b.created_at,
      case
        when b.num is null then 'no_mobile'
        when exists (select 1 from public.nrr_contact_suppressions s where s.client_id = b.client_id and s.lifted_at is null
                      and ((s.phone_e164 = b.num) or (s.channel = 'all' and s.email is not null and s.email = b.email))) then 'sms_opt_out'
        when b.sms_eligibility_status <> 'verified_eligible' then 'not_verified_for_sms'
        when b.followups_stopped then 'followups_stopped'
        when exists (select 1 from public.nrr_inbound_sms i where i.client_id = b.client_id and i.sender_e164 = b.num and i.opt_out <> 'none' and i.reviewed_at is null) then 'opt_out_under_review'
        when nrr_private.personalisation_problem(b.id, b.basis) is not null then 'missing_personalisation'
        else null end reason
    from base b
  )
  select j.id, j.num, j.first_name, j.previous_service, j.next_service_due,
    case when j.reason is null and row_number() over (partition by j.num, (j.reason is null) order by j.created_at, j.id) > 1 then 'duplicate_number' else coalesce(j.reason, 'eligible') end
  from judged j;
$$;

-- -----------------------------------------------------------------------------
-- Grants. Staff functions check access inside. Service functions stay closed to
-- every API role until activation (scripts/db/live-integration-grant-service-functions.sql).
-- -----------------------------------------------------------------------------
revoke all on function nrr_private.usable_first_name(text), nrr_private.usable_history_text(text), nrr_private.personalisation_context(uuid, text) from public, anon, authenticated;
revoke all on function nrr_private.personalisation_problem(uuid, text) from public, anon;
grant execute on function nrr_private.personalisation_problem(uuid, text) to authenticated;
revoke all on function public.nrr_personalisation_contexts(uuid, uuid[], text), public.nrr_set_personalisation_basis(text, uuid, text),
  public.nrr_personalisation_preview(text, uuid, int), public.nrr_service_personalisation(text, uuid, uuid, text), public.nrr_followup_dispatch_hold(text, uuid, text) from public, anon, authenticated;
grant execute on function public.nrr_personalisation_contexts(uuid, uuid[], text), public.nrr_set_personalisation_basis(text, uuid, text),
  public.nrr_personalisation_preview(text, uuid, int) to authenticated;
