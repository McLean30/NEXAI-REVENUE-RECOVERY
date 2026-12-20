-- =============================================================================
-- Revenue Intelligence 1/5: Lost Quotation Recovery
--
-- STATUS: prepared and tested locally only. NOT applied to any shared database.
--
-- Extends the existing nrr_quotations table (20261219120000) instead of adding
-- a parallel record:
--   * recovery fields (stage, service, revised amount, VAT, salesperson,
--     postcode, loss reason, objections, assignee, follow-ups, notes, score)
--   * original quotation status kept separate from recovery progress
--   * nrr_quotation_versions — immutable copy of every previous version
--   * nrr_quotation_events   — append-only stage/notes/link history
--   * nrr_quotation_links    — campaigns, replies, appointments, jobs, payments
--   * nrr_quotation_documents — document references (no files stored here)
--   * nrr_quotation_imports  — import history, error reports, duplicate-file guard
--   * deterministic 0–100 recovery score with reasons (configurable per client)
--   * eligibility/safety checks applied before any outreach recommendation
--   * controlled stage transitions (only through nrr_quotation_move)
--   * recovery campaign creation into the existing Campaign Studio (email draft
--     and/or SMS campaign, membership segment of ELIGIBLE customers only)
--   * replies linked to the quotation only when the campaign link proves it
-- Amounts in integer pence; unknown = NULL. Dates are business dates (Europe/London).
-- ROLLBACK: supabase/rollbacks/20261220120000_nrr_quotation_recovery.rollback.sql
-- =============================================================================

-- Audit entities used by Revenue Intelligence (full list re-declared).
alter table public.nrr_audit_events drop constraint nrr_audit_events_entity_check;
alter table public.nrr_audit_events add constraint nrr_audit_events_entity_check
  check (entity in ('client', 'client_access', 'staff', 'contact_import', 'segment', 'suppression', 'contact',
                    'campaign_analysis', 'campaign', 'reply', 'revenue_entry',
                    'push_subscription', 'notification_preferences', 'eligibility_batch',
                    'lead_activity', 'inbound_message',
                    'sms_campaign', 'sms_device', 'inbound_sms', 'quotation', 'atlas_conversation',
                    'quotation_import', 'capacity', 'job', 'payment', 'commission', 'agreement', 'report', 'operating_cost', 'outcome'));
drop policy "nrr audit readable by admins or permitted client staff" on public.nrr_audit_events;
create policy "nrr audit readable by admins or permitted client staff" on public.nrr_audit_events
  for select to authenticated
  using (
    nrr_private.is_admin()
    or (entity in ('client', 'contact_import', 'segment', 'suppression', 'contact', 'campaign_analysis', 'campaign', 'reply',
                   'revenue_entry', 'eligibility_batch', 'lead_activity', 'inbound_message', 'sms_campaign', 'inbound_sms', 'quotation',
                   'quotation_import', 'capacity', 'job', 'outcome')
        and client_id is not null and nrr_private.can_view_client(client_id))
  );

-- -----------------------------------------------------------------------------
-- Quotation fields
-- -----------------------------------------------------------------------------
alter table public.nrr_quotations drop constraint if exists nrr_quotations_status_check;
alter table public.nrr_quotations add constraint nrr_quotations_status_check
  check (status in ('outstanding', 'accepted', 'declined', 'lost', 'expired', 'withdrawn', 'unknown'));

alter table public.nrr_quotations
  add column external_customer_ref  text check (char_length(external_customer_ref) <= 100),
  add column enquiry_ref            text check (char_length(enquiry_ref) <= 100),
  add column service_category       text check (char_length(service_category) <= 120),
  add column proposed_work          text check (char_length(proposed_work) <= 2000),
  add column revised_amount_pence   bigint check (revised_amount_pence is null or revised_amount_pence >= 0),
  add column vat_treatment          text not null default 'unknown' check (vat_treatment in ('inc_vat', 'ex_vat', 'no_vat', 'unknown')),
  add column salesperson            text check (char_length(salesperson) <= 120),
  add column postcode               text check (postcode is null or (char_length(postcode) between 2 and 10 and postcode = upper(btrim(postcode)))),
  add column recovery_stage         text not null default 'imported' check (recovery_stage in (
                                      'imported', 'awaiting_review', 'eligible', 'price_review_required', 'campaign_prepared', 'contacted',
                                      'customer_replied', 'interested', 'revised_quote_requested', 'appointment_requested', 'accepted',
                                      'job_booked', 'completed', 'paid', 'lost', 'declined', 'expired', 'suppressed')),
  add column stage_changed_at       timestamptz not null default now(),
  add column loss_reason            text check (char_length(loss_reason) <= 500),
  add column objections             text check (char_length(objections) <= 1000),
  add column previous_contact       text check (char_length(previous_contact) <= 1000),
  add column assigned_to            uuid references public.nrr_staff (user_id) on delete set null,
  add column followup_attempts      int not null default 0 check (followup_attempts between 0 and 100),
  add column last_contacted_at      timestamptz,
  add column notes                  text check (char_length(notes) <= 4000),
  add column price_review_required  boolean not null default false,
  add column price_review_reason    text check (char_length(price_review_reason) <= 300),
  add column price_reviewed_at      timestamptz,
  add column price_reviewed_by      uuid,
  add column score                  int check (score between 0 and 100),
  add column score_reasons          jsonb check (score_reasons is null or jsonb_typeof(score_reasons) = 'array'),
  add column eligibility            jsonb check (eligibility is null or jsonb_typeof(eligibility) = 'object'),
  add column scored_at              timestamptz,
  add column match_status           text not null default 'manual' check (match_status in ('matched', 'unmatched', 'ambiguous', 'manual')),
  add column match_candidates       uuid[] not null default '{}' check (cardinality(match_candidates) <= 20),
  add column import_id              uuid,
  add column version                int not null default 1,
  add column updated_by             uuid;
alter table public.nrr_quotations add constraint nrr_quotations_dates check (expires_on is null or issued_on is null or expires_on >= issued_on);
comment on column public.nrr_quotations.status is 'Original quotation status as supplied by the client. Recovery progress is recovery_stage.';
comment on column public.nrr_quotations.amount_pence is 'Original quoted value in GBP pence. NULL = unknown (never shown as £0).';
create index nrr_quotations_client_stage_idx on public.nrr_quotations (client_id, recovery_stage);
create index nrr_quotations_client_score_idx on public.nrr_quotations (client_id, score desc nulls last);
create index nrr_quotations_contact_idx on public.nrr_quotations (contact_id) where contact_id is not null;

create function nrr_private.quotation_band(p_score int) returns text language sql immutable set search_path = '' as $$
  select case when p_score is null then null when p_score >= 80 then 'very_high' when p_score >= 60 then 'high' when p_score >= 40 then 'medium' else 'low' end;
$$;

-- -----------------------------------------------------------------------------
-- Versions, events, links, documents, imports
-- -----------------------------------------------------------------------------
create table public.nrr_quotation_versions (
  id            bigint generated always as identity primary key,
  quotation_id  uuid not null references public.nrr_quotations (id) on delete cascade,
  client_id     uuid not null,
  version       int not null,
  data          jsonb not null check (jsonb_typeof(data) = 'object'),
  changed_by    uuid,
  changed_at    timestamptz not null default now(),
  unique (quotation_id, version)
);

create table public.nrr_quotation_events (
  id            bigint generated always as identity primary key,
  quotation_id  uuid not null references public.nrr_quotations (id) on delete cascade,
  client_id     uuid not null,
  kind          text not null check (kind in ('stage', 'note', 'link', 'import', 'price_review', 'customer', 'score')),
  from_stage    text,
  to_stage      text,
  note          text check (char_length(note) <= 1000),
  details       jsonb not null default '{}' check (jsonb_typeof(details) = 'object'),
  actor_id      uuid,
  occurred_at   timestamptz not null default now()
);
create index nrr_quotation_events_q_idx on public.nrr_quotation_events (quotation_id, occurred_at desc);

create table public.nrr_quotation_links (
  id            bigint generated always as identity primary key,
  quotation_id  uuid not null references public.nrr_quotations (id) on delete cascade,
  client_id     uuid not null,
  kind          text not null check (kind in ('email_campaign', 'sms_campaign', 'reply', 'appointment', 'job', 'lead')),
  target_id     uuid not null,
  created_at    timestamptz not null default now(),
  unique (quotation_id, kind, target_id)
);
create index nrr_quotation_links_target_idx on public.nrr_quotation_links (kind, target_id);

create table public.nrr_quotation_documents (
  id            uuid primary key default gen_random_uuid(),
  quotation_id  uuid not null references public.nrr_quotations (id) on delete cascade,
  client_id     uuid not null,
  title         text not null check (char_length(btrim(title)) between 1 and 200),
  reference     text check (char_length(reference) <= 500),
  created_by    uuid,
  created_at    timestamptz not null default now()
);

create table public.nrr_quotation_imports (
  id            uuid primary key default gen_random_uuid(),
  client_id     uuid not null references public.nrr_clients (id) on delete restrict,
  file_name     text not null check (char_length(file_name) between 1 and 255),
  file_sha256   text not null check (file_sha256 ~ '^[0-9a-f]{64}$'),
  update_existing boolean not null default false,
  total_rows    int not null default 0,
  created_count int not null default 0,
  updated_count int not null default 0,
  skipped_count int not null default 0,
  invalid_count int not null default 0,
  unmatched_count int not null default 0,
  ambiguous_count int not null default 0,
  results       jsonb not null default '[]' check (jsonb_typeof(results) = 'array'),
  created_by    uuid,
  created_at    timestamptz not null default now()
);
-- The same file can't be imported twice for a client (re-import with "update existing" uses a new run).
create unique index nrr_quotation_imports_file_idx on public.nrr_quotation_imports (client_id, file_sha256, update_existing);

create table public.nrr_recovery_score_config (
  client_id   uuid primary key references public.nrr_clients (id) on delete cascade,
  weights     jsonb not null check (jsonb_typeof(weights) = 'object'),
  recent_contact_days int not null default 14 check (recent_contact_days between 0 and 365),
  updated_by  uuid,
  updated_at  timestamptz not null default now()
);

-- -----------------------------------------------------------------------------
-- Guards: stage only via nrr_quotation_move; version history on content change
-- -----------------------------------------------------------------------------
create function nrr_private.guard_quotation() returns trigger
language plpgsql security definer set search_path = '' as $$
declare api boolean := current_user in ('authenticated', 'anon');
begin
  -- A customer from another client is refused by the (contact_id, client_id) foreign key.
  if tg_op = 'INSERT' then
    new.created_by := coalesce(auth.uid(), new.created_by);
    if api then new.recovery_stage := 'imported'; new.score := null; new.eligibility := null; end if;
    new.stage_changed_at := now();
    new.version := 1;
    return new;
  end if;
  if new.client_id <> old.client_id then raise exception 'A quotation cannot move to another client' using errcode = 'P0001'; end if;
  new.created_by := old.created_by; new.created_at := old.created_at;
  if new.recovery_stage is distinct from old.recovery_stage then
    if coalesce(current_setting('nrr.quotation_move', true), '') <> 'on' then
      raise exception 'Use the stage controls to move a quotation' using errcode = 'P0001';
    end if;
    new.stage_changed_at := now();
  end if;
  if api and row(new.score, new.score_reasons, new.eligibility, new.scored_at) is distinct from row(old.score, old.score_reasons, old.eligibility, old.scored_at)
     and coalesce(current_setting('nrr.quotation_score', true), '') <> 'on' then
    raise exception 'Scores are calculated by the system' using errcode = 'P0001';
  end if;
  new.updated_by := coalesce(auth.uid(), new.updated_by);
  -- Content changes keep the previous version.
  if row(new.reference, new.amount_pence, new.revised_amount_pence, new.vat_treatment, new.issued_on, new.expires_on, new.status,
         new.description, new.proposed_work, new.service_category, new.contact_id)
     is distinct from row(old.reference, old.amount_pence, old.revised_amount_pence, old.vat_treatment, old.issued_on, old.expires_on, old.status,
         old.description, old.proposed_work, old.service_category, old.contact_id) then
    insert into public.nrr_quotation_versions (quotation_id, client_id, version, data, changed_by)
    values (old.id, old.client_id, old.version, to_jsonb(old) - 'score_reasons' - 'eligibility', auth.uid());
    new.version := old.version + 1;
    -- A changed price needs a fresh review before it's quoted to anyone.
    if new.revised_amount_pence is distinct from old.revised_amount_pence and new.revised_amount_pence is not null then
      new.price_reviewed_at := null; new.price_reviewed_by := null;
    end if;
  else
    new.version := old.version;
  end if;
  return new;
end;
$$;
create trigger nrr_quotations_guard before insert or update on public.nrr_quotations for each row execute function nrr_private.guard_quotation();

create function nrr_private.append_only() returns trigger language plpgsql set search_path = '' as $$
begin
  raise exception 'History records cannot be changed or deleted' using errcode = 'P0001';
end;
$$;
create trigger nrr_quotation_versions_ro before update or delete on public.nrr_quotation_versions for each row
  when (current_setting('nrr.deleting_client', true) is null or current_setting('nrr.deleting_client', true) = '') execute function nrr_private.append_only();
create trigger nrr_quotation_events_ro before update or delete on public.nrr_quotation_events for each row
  when (current_setting('nrr.deleting_client', true) is null or current_setting('nrr.deleting_client', true) = '') execute function nrr_private.append_only();

-- -----------------------------------------------------------------------------
-- Controlled stage transitions
-- -----------------------------------------------------------------------------
create function nrr_private.quotation_transition_allowed(p_from text, p_to text) returns boolean language sql immutable set search_path = '' as $$
  select (p_from, p_to) in (
    ('imported','awaiting_review'), ('imported','eligible'), ('imported','price_review_required'), ('imported','suppressed'), ('imported','lost'), ('imported','declined'), ('imported','expired'),
    ('awaiting_review','eligible'), ('awaiting_review','price_review_required'), ('awaiting_review','suppressed'), ('awaiting_review','lost'), ('awaiting_review','declined'), ('awaiting_review','expired'),
    ('eligible','campaign_prepared'), ('eligible','contacted'), ('eligible','price_review_required'), ('eligible','awaiting_review'), ('eligible','suppressed'), ('eligible','lost'), ('eligible','declined'), ('eligible','expired'),
    ('price_review_required','eligible'), ('price_review_required','awaiting_review'), ('price_review_required','suppressed'), ('price_review_required','lost'), ('price_review_required','declined'), ('price_review_required','expired'),
    ('campaign_prepared','contacted'), ('campaign_prepared','eligible'), ('campaign_prepared','suppressed'), ('campaign_prepared','customer_replied'),
    ('contacted','customer_replied'), ('contacted','interested'), ('contacted','declined'), ('contacted','lost'), ('contacted','suppressed'), ('contacted','expired'),
    ('customer_replied','interested'), ('customer_replied','revised_quote_requested'), ('customer_replied','appointment_requested'), ('customer_replied','declined'), ('customer_replied','lost'), ('customer_replied','suppressed'),
    ('interested','revised_quote_requested'), ('interested','appointment_requested'), ('interested','accepted'), ('interested','declined'), ('interested','lost'),
    ('revised_quote_requested','accepted'), ('revised_quote_requested','appointment_requested'), ('revised_quote_requested','declined'), ('revised_quote_requested','lost'),
    ('appointment_requested','accepted'), ('appointment_requested','job_booked'), ('appointment_requested','declined'), ('appointment_requested','lost'),
    ('accepted','job_booked'), ('accepted','lost'),
    ('job_booked','completed'), ('job_booked','lost'),
    ('completed','paid'),
    ('lost','awaiting_review'), ('declined','awaiting_review'), ('expired','awaiting_review'), ('suppressed','awaiting_review')
  );
$$;

/** Move quotations between recovery stages. Invalid moves are reported, never forced. */
create function public.nrr_quotation_move(p_ids uuid[], p_to text, p_note text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare q public.nrr_quotations; moved int := 0; refused jsonb := '[]';
begin
  if cardinality(p_ids) > 500 then raise exception 'At most 500 quotations at a time' using errcode = '22023'; end if;
  perform set_config('nrr.quotation_move', 'on', true);
  for q in select * from public.nrr_quotations where id = any(p_ids) order by id for update loop
    if not nrr_private.can_manage_client(q.client_id) then
      refused := refused || jsonb_build_object('id', q.id, 'reason', 'not_permitted');
    elsif q.recovery_stage = p_to then
      refused := refused || jsonb_build_object('id', q.id, 'reason', 'already_there');
    elsif not nrr_private.quotation_transition_allowed(q.recovery_stage, p_to) then
      refused := refused || jsonb_build_object('id', q.id, 'reason', format('%s → %s is not allowed', q.recovery_stage, p_to));
    elsif q.recovery_stage = 'suppressed' and not nrr_private.is_admin() then
      refused := refused || jsonb_build_object('id', q.id, 'reason', 'only_admin_can_reopen_suppressed');
    elsif p_to in ('eligible', 'campaign_prepared', 'contacted') and (q.eligibility ->> 'eligible')::boolean is distinct from true then
      refused := refused || jsonb_build_object('id', q.id, 'reason', 'not_eligible_for_recovery');
    elsif p_to in ('eligible', 'campaign_prepared') and q.price_review_required and q.price_reviewed_at is null then
      refused := refused || jsonb_build_object('id', q.id, 'reason', 'price_review_required');
    elsif q.recovery_stage in ('lost', 'declined', 'expired', 'suppressed') and p_to = 'awaiting_review' and coalesce(btrim(p_note), '') = '' then
      refused := refused || jsonb_build_object('id', q.id, 'reason', 'reopening_needs_a_note');
    else
      update public.nrr_quotations set recovery_stage = p_to,
        last_contacted_at = case when p_to = 'contacted' then now() else last_contacted_at end,
        followup_attempts = case when p_to = 'contacted' then followup_attempts + 1 else followup_attempts end
      where id = q.id;
      insert into public.nrr_quotation_events (quotation_id, client_id, kind, from_stage, to_stage, note, actor_id)
      values (q.id, q.client_id, 'stage', q.recovery_stage, p_to, left(p_note, 1000), auth.uid());
      moved := moved + 1;
    end if;
  end loop;
  perform set_config('nrr.quotation_move', 'off', true);
  return jsonb_build_object('moved', moved, 'refused', refused);
end;
$$;

-- -----------------------------------------------------------------------------
-- Eligibility and deterministic scoring
-- -----------------------------------------------------------------------------
/**
 * Safety and eligibility BEFORE any outreach recommendation.
 * Returns { eligible, review, channels: {email, sms}, reasons: [{code, detail}] }.
 */
create function nrr_private.quotation_eligibility(p_id uuid, p_recent_days int default 14) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  q public.nrr_quotations; c public.nrr_contacts; reasons jsonb := '[]'; block boolean := false; review boolean := false;
  v_email boolean := false; v_sms boolean := false; v_num text; today date := (now() at time zone 'Europe/London')::date;
  add_reason text;
begin
  select * into q from public.nrr_quotations where id = p_id;
  if q.status in ('accepted') or q.recovery_stage in ('accepted', 'job_booked', 'completed', 'paid') then
    block := true; reasons := reasons || jsonb_build_object('code', 'already_accepted', 'detail', 'The work was accepted or completed.');
  end if;
  if q.status = 'withdrawn' then block := true; reasons := reasons || jsonb_build_object('code', 'withdrawn', 'detail', 'The client withdrew this quotation.'); end if;
  if q.status = 'declined' or q.recovery_stage = 'declined' then block := true; reasons := reasons || jsonb_build_object('code', 'declined', 'detail', 'The customer explicitly declined.'); end if;
  if q.recovery_stage = 'suppressed' then block := true; reasons := reasons || jsonb_build_object('code', 'suppressed_stage', 'detail', 'Marked suppressed.'); end if;
  if q.contact_id is null then
    review := true; reasons := reasons || jsonb_build_object('code', 'no_customer', 'detail', 'No customer is linked (unmatched or ambiguous).');
  else
    select * into c from public.nrr_contacts where id = q.contact_id;
    v_email := c.email is not null and c.eligibility_status = 'verified_eligible' and not coalesce(c.opt_out_exercised, false)
      and not exists (select 1 from public.nrr_contact_suppressions s where s.client_id = c.client_id and s.email = c.email and s.lifted_at is null);
    v_num := nrr_private.contact_sms_number(c.mobile_e164, c.phone);
    v_sms := v_num is not null and c.sms_eligibility_status = 'verified_eligible'
      and not exists (select 1 from public.nrr_contact_suppressions s where s.client_id = c.client_id and s.lifted_at is null
                        and (s.phone_e164 = v_num or (s.channel = 'all' and s.email = c.email)));
    if exists (select 1 from public.nrr_contact_suppressions s where s.client_id = c.client_id and s.lifted_at is null and s.channel = 'all'
               and (s.email = c.email or s.phone_e164 = v_num)) then
      v_email := false; v_sms := false;
    end if;
    if not v_email and not v_sms then
      block := true; reasons := reasons || jsonb_build_object('code', 'no_marketing_eligibility', 'detail', 'Not eligible (or suppressed) for email and SMS marketing.');
    end if;
    if exists (select 1 from public.nrr_replies r where r.contact_id = c.id and r.client_id = c.client_id and r.archived_at is null
               and r.classification = 'complaint' and r.conversation_stage not in ('closed', 'won', 'lost')) then
      review := true; reasons := reasons || jsonb_build_object('code', 'unresolved_complaint', 'detail', 'The customer has an unresolved complaint.');
    end if;
    if exists (select 1 from public.nrr_replies r where r.contact_id = c.id and r.client_id = c.client_id and r.safety_emergency) then
      block := true; reasons := reasons || jsonb_build_object('code', 'safety', 'detail', 'A possible safety emergency was reported by this customer.');
    end if;
    if greatest(c.last_email_contact_at, c.last_sms_contact_at, q.last_contacted_at) > now() - make_interval(days => p_recent_days) then
      block := true; reasons := reasons || jsonb_build_object('code', 'contacted_recently', 'detail', format('Contacted in the last %s days.', p_recent_days));
    end if;
    if c.followups_stopped and not exists (select 1 from public.nrr_replies r where r.contact_id = c.id and r.category = 'interested') then
      review := true; reasons := reasons || jsonb_build_object('code', 'followups_stopped', 'detail', 'Follow-ups are stopped for this customer.');
    end if;
  end if;
  if q.status = 'expired' or (q.expires_on is not null and q.expires_on < today) then
    review := true; reasons := reasons || jsonb_build_object('code', 'expired_price', 'detail', 'The quoted price has expired: it must be reviewed before any mention of price.');
  end if;
  return jsonb_build_object('eligible', not block and not review, 'review', review and not block, 'blocked', block,
    'channels', jsonb_build_object('email', v_email, 'sms', v_sms), 'reasons', reasons);
end;
$$;

/** Default maximum points per factor (sums to 100 before the attempts penalty). */
create function nrr_private.default_score_weights() returns jsonb language sql immutable set search_path = '' as $$
  select '{"value":25,"age":15,"interest":15,"historical_value":10,"repeat_customer":10,"service_history":5,"seasonal":5,"last_contact":5,"eligibility":5,"completeness":5,"attempt_penalty":3}'::jsonb;
$$;

create function nrr_private.quotation_score(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  q public.nrr_quotations; c public.nrr_contacts; w jsonb; reasons jsonb := '[]'; total numeric := 0; pts numeric; mx numeric;
  v_amount bigint; v_age int; v_month int := extract(month from now() at time zone 'Europe/London'); v_last timestamptz; el jsonb;
  today date := (now() at time zone 'Europe/London')::date;
begin
  select * into q from public.nrr_quotations where id = p_id;
  if q.contact_id is not null then select * into c from public.nrr_contacts where id = q.contact_id; end if;
  select weights into w from public.nrr_recovery_score_config where client_id = q.client_id;
  w := nrr_private.default_score_weights() || coalesce(w, '{}');
  el := coalesce(q.eligibility, nrr_private.quotation_eligibility(q.id));

  -- value
  mx := (w ->> 'value')::numeric; v_amount := coalesce(q.revised_amount_pence, q.amount_pence);
  pts := case when v_amount is null then 0 when v_amount >= 500000 then 1 when v_amount >= 200000 then 0.8 when v_amount >= 100000 then 0.6 when v_amount >= 50000 then 0.4 when v_amount > 0 then 0.2 else 0 end * mx;
  reasons := reasons || jsonb_build_object('factor', 'value', 'points', round(pts), 'max', mx, 'evidence', case when v_amount is null then 'Quotation value unknown' else format('Quoted £%s', to_char(v_amount / 100.0, 'FM999G999G990D00')) end);
  total := total + pts;
  -- age
  mx := (w ->> 'age')::numeric; v_age := case when q.issued_on is null then null else today - q.issued_on end;
  pts := case when v_age is null then 0 when v_age <= 90 then 1 when v_age <= 180 then 0.8 when v_age <= 365 then 0.5 when v_age <= 730 then 0.25 else 0.05 end * mx;
  reasons := reasons || jsonb_build_object('factor', 'age', 'points', round(pts), 'max', mx, 'evidence', case when v_age is null then 'Quotation date unknown' else format('Issued %s days ago', v_age) end);
  total := total + pts;
  -- previous interest
  mx := (w ->> 'interest')::numeric;
  pts := case when c.id is not null and exists (select 1 from public.nrr_replies r where r.contact_id = c.id and r.client_id = q.client_id and r.category = 'interested') then mx else 0 end;
  reasons := reasons || jsonb_build_object('factor', 'interest', 'points', round(pts), 'max', mx, 'evidence', case when pts > 0 then 'Customer has replied with interest before' else 'No recorded interest' end);
  total := total + pts;
  -- historical customer value
  mx := (w ->> 'historical_value')::numeric;
  pts := case when c.historical_value_pence is null then 0 when c.historical_value_pence >= 200000 then 1 when c.historical_value_pence >= 50000 then 0.6 when c.historical_value_pence > 0 then 0.3 else 0 end * mx;
  reasons := reasons || jsonb_build_object('factor', 'historical_value', 'points', round(pts), 'max', mx, 'evidence', case when c.historical_value_pence is null then 'Historical value unknown' else format('Historical value £%s', to_char(c.historical_value_pence / 100.0, 'FM999G999G990D00')) end);
  total := total + pts;
  -- repeat customer
  mx := (w ->> 'repeat_customer')::numeric;
  pts := case when c.id is not null and exists (select 1 from public.nrr_quotations o where o.contact_id = c.id and o.id <> q.id and (o.status = 'accepted' or o.recovery_stage in ('accepted','job_booked','completed','paid'))) then mx else 0 end;
  reasons := reasons || jsonb_build_object('factor', 'repeat_customer', 'points', round(pts), 'max', mx, 'evidence', case when pts > 0 then 'Has accepted work before' else 'No accepted work on record' end);
  total := total + pts;
  -- relevant service history
  mx := (w ->> 'service_history')::numeric;
  pts := case when c.id is not null and q.service_category is not null and (c.previous_service ilike '%' || q.service_category || '%' or c.last_completed_service ilike '%' || q.service_category || '%') then mx else 0 end;
  reasons := reasons || jsonb_build_object('factor', 'service_history', 'points', round(pts), 'max', mx, 'evidence', case when pts > 0 then 'Previous work in the same service' else 'No related service history' end);
  total := total + pts;
  -- seasonal suitability
  mx := (w ->> 'seasonal')::numeric;
  pts := case when q.service_category ~* '(boiler|heating|radiator|gas)' and v_month in (9,10,11,12,1,2) then mx
              when q.service_category ~* '(air ?con|cooling)' and v_month in (4,5,6,7) then mx else 0 end;
  reasons := reasons || jsonb_build_object('factor', 'seasonal', 'points', round(pts), 'max', mx, 'evidence', case when pts > 0 then 'In season for this service' else 'No seasonal boost' end);
  total := total + pts;
  -- time since last contact
  mx := (w ->> 'last_contact')::numeric; v_last := greatest(c.last_email_contact_at, c.last_sms_contact_at, q.last_contacted_at);
  pts := case when v_last is null or v_last < now() - interval '90 days' then 1 when v_last < now() - interval '30 days' then 0.6 else 0 end * mx;
  reasons := reasons || jsonb_build_object('factor', 'last_contact', 'points', round(pts), 'max', mx, 'evidence', case when v_last is null then 'Not contacted since the quotation' else format('Last contacted %s', to_char(v_last at time zone 'Europe/London', 'DD Mon YYYY')) end);
  total := total + pts;
  -- contact eligibility
  mx := (w ->> 'eligibility')::numeric;
  pts := case when (el -> 'channels' ->> 'email')::boolean or (el -> 'channels' ->> 'sms')::boolean then mx else 0 end;
  reasons := reasons || jsonb_build_object('factor', 'eligibility', 'points', round(pts), 'max', mx, 'evidence', case when pts > 0 then 'Can be contacted by an eligible channel' else 'No eligible channel' end);
  total := total + pts;
  -- completeness
  mx := (w ->> 'completeness')::numeric;
  pts := ((q.contact_id is not null)::int + (v_amount is not null)::int + (q.service_category is not null)::int + (q.issued_on is not null)::int) / 4.0 * mx;
  reasons := reasons || jsonb_build_object('factor', 'completeness', 'points', round(pts), 'max', mx, 'evidence', format('%s of 4 key details present', ((q.contact_id is not null)::int + (v_amount is not null)::int + (q.service_category is not null)::int + (q.issued_on is not null)::int)));
  total := total + pts;
  -- previous attempts (penalty)
  pts := - least(q.followup_attempts * (w ->> 'attempt_penalty')::numeric, 10);
  reasons := reasons || jsonb_build_object('factor', 'previous_attempts', 'points', round(pts), 'max', 0, 'evidence', format('%s previous recovery attempt(s)', q.followup_attempts));
  total := total + pts;

  total := greatest(0, least(100, round(total)));
  return jsonb_build_object('score', total::int, 'band', nrr_private.quotation_band(total::int), 'reasons', reasons);
end;
$$;

/** Recalculate eligibility, price-review flag and score for a client's quotations (or a list). */
create function public.nrr_rescore_quotations(p_client_id uuid, p_ids uuid[] default null)
returns int language plpgsql volatile security definer set search_path = '' as $$
declare q record; s jsonb; el jsonb; n int := 0; v_days int;
begin
  if not nrr_private.can_view_client(p_client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
  select recent_contact_days into v_days from public.nrr_recovery_score_config where client_id = p_client_id;
  perform set_config('nrr.quotation_score', 'on', true);
  for q in select id, status, expires_on, price_reviewed_at from public.nrr_quotations
           where client_id = p_client_id and (p_ids is null or id = any(p_ids)) limit 20000 loop
    el := nrr_private.quotation_eligibility(q.id, coalesce(v_days, 14));
    update public.nrr_quotations set eligibility = el, scored_at = now(),
      price_review_required = (el -> 'reasons') @> '[{"code":"expired_price"}]',
      price_review_reason = case when (el -> 'reasons') @> '[{"code":"expired_price"}]' then 'The quoted price has expired.' end
    where id = q.id;
    s := nrr_private.quotation_score(q.id);
    update public.nrr_quotations set score = (s ->> 'score')::int, score_reasons = s -> 'reasons' where id = q.id;
    n := n + 1;
  end loop;
  perform set_config('nrr.quotation_score', 'off', true);
  return n;
end;
$$;

/** Record that a person reviewed the price of an expired quotation (and optionally set a revised amount). */
create function public.nrr_quotation_price_review(p_id uuid, p_revised_amount_pence bigint, p_note text)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare q public.nrr_quotations;
begin
  select * into q from public.nrr_quotations where id = p_id for update;
  if q.id is null then raise exception 'Quotation not found' using errcode = 'P0002'; end if;
  if not nrr_private.can_manage_client(q.client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
  if coalesce(btrim(p_note), '') = '' then raise exception 'Explain the price decision' using errcode = 'P0001'; end if;
  update public.nrr_quotations set revised_amount_pence = coalesce(p_revised_amount_pence, revised_amount_pence) where id = p_id;
  update public.nrr_quotations set price_reviewed_at = now(), price_reviewed_by = auth.uid() where id = p_id;
  insert into public.nrr_quotation_events (quotation_id, client_id, kind, note, details, actor_id)
  values (q.id, q.client_id, 'price_review', left(p_note, 1000), jsonb_build_object('revised_amount_pence', p_revised_amount_pence), auth.uid());
end;
$$;

/** Link a quotation to a customer of the SAME client (manual resolution of unmatched/ambiguous rows). */
create function public.nrr_quotation_set_customer(p_id uuid, p_contact_id uuid)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare q public.nrr_quotations;
begin
  select * into q from public.nrr_quotations where id = p_id for update;
  if q.id is null then raise exception 'Quotation not found' using errcode = 'P0002'; end if;
  if not nrr_private.can_manage_client(q.client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
  if p_contact_id is not null and not exists (select 1 from public.nrr_contacts where id = p_contact_id and client_id = q.client_id) then
    raise exception 'That customer belongs to a different client' using errcode = 'P0001';
  end if;
  update public.nrr_quotations set contact_id = p_contact_id, match_status = case when p_contact_id is null then 'unmatched' else 'manual' end, match_candidates = '{}' where id = p_id;
  insert into public.nrr_quotation_events (quotation_id, client_id, kind, note, details, actor_id)
  values (q.id, q.client_id, 'customer', 'Customer linked by a person.', jsonb_build_object('contact_id', p_contact_id), auth.uid());
end;
$$;

-- -----------------------------------------------------------------------------
-- Import (all-or-nothing). Customers matched within the SAME client only; an
-- ambiguous match is never combined automatically.
-- -----------------------------------------------------------------------------
create function public.nrr_import_quotations(p_client_id uuid, p_file_name text, p_file_sha256 text, p_rows jsonb, p_update_existing boolean default false)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  r jsonb; imp uuid; v_results jsonb := '[]'; cands uuid[]; existing public.nrr_quotations; v_id uuid; issues jsonb;
  n_created int := 0; n_updated int := 0; n_skipped int := 0; n_invalid int := 0; n_unmatched int := 0; n_ambiguous int := 0;
  v_ref text; v_amount bigint; v_revised bigint; v_issued date; v_expires date; v_email text; v_mobile text; v_custref text; v_extref text; v_contact uuid;
  v_match text; seen text[] := '{}';
begin
  if not nrr_private.can_manage_client(p_client_id) then raise exception 'Not permitted to import for this client' using errcode = '42501'; end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 or jsonb_array_length(p_rows) > 5000 then
    raise exception 'An import must have 1 to 5,000 rows' using errcode = '22023';
  end if;
  if exists (select 1 from public.nrr_quotation_imports where client_id = p_client_id and file_sha256 = p_file_sha256 and update_existing = p_update_existing) then
    raise exception 'This file has already been imported for this client' using errcode = 'P0001';
  end if;
  insert into public.nrr_quotation_imports (client_id, file_name, file_sha256, update_existing, total_rows, created_by)
  values (p_client_id, left(p_file_name, 255), p_file_sha256, p_update_existing, jsonb_array_length(p_rows), auth.uid()) returning id into imp;

  for r in select * from jsonb_array_elements(p_rows) loop
    issues := '[]';
    v_ref := nullif(btrim(r ->> 'reference'), '');
    v_amount := case when (r ->> 'amount_pence') ~ '^[0-9]{1,12}$' then (r ->> 'amount_pence')::bigint end;
    v_revised := case when (r ->> 'revised_amount_pence') ~ '^[0-9]{1,12}$' then (r ->> 'revised_amount_pence')::bigint end;
    v_issued := case when (r ->> 'issued_on') ~ '^\d{4}-\d{2}-\d{2}$' then (r ->> 'issued_on')::date end;
    v_expires := case when (r ->> 'expires_on') ~ '^\d{4}-\d{2}-\d{2}$' then (r ->> 'expires_on')::date end;
    if v_ref is null or char_length(v_ref) > 100 then
      n_invalid := n_invalid + 1;
      v_results := v_results || jsonb_build_object('row', r -> 'row_number', 'outcome', 'invalid', 'issues', jsonb_build_array('missing_reference'));
      continue;
    end if;
    if lower(v_ref) = any(seen) then
      n_skipped := n_skipped + 1;
      v_results := v_results || jsonb_build_object('row', r -> 'row_number', 'reference', v_ref, 'outcome', 'duplicate_in_file');
      continue;
    end if;
    seen := seen || lower(v_ref);
    if v_issued is not null and v_issued > (now() at time zone 'Europe/London')::date then issues := issues || '"future_issue_date"'; v_issued := null; end if;
    if v_expires is not null and v_issued is not null and v_expires < v_issued then issues := issues || '"expiry_before_issue"'; v_expires := null; end if;

    -- Customer matching (same client only).
    v_email := nullif(lower(btrim(r ->> 'email')), '');
    v_mobile := nullif(btrim(r ->> 'mobile'), '');
    v_custref := nullif(btrim(r ->> 'customer_reference'), '');
    v_extref := nullif(btrim(r ->> 'external_customer_ref'), '');
    select coalesce(array_agg(distinct c.id), '{}') into cands from public.nrr_contacts c
    where c.client_id = p_client_id and (
         (r ->> 'contact_id') is not null and c.id::text = (r ->> 'contact_id')
      or (v_custref is not null and lower(c.customer_reference) = lower(v_custref))
      or (v_extref is not null and lower(c.customer_reference) = lower(v_extref))
      or (v_email is not null and c.email = v_email)
      or (v_mobile is not null and (c.mobile_e164 = v_mobile or c.phone = v_mobile)));
    if cardinality(cands) = 1 then v_contact := cands[1]; v_match := 'matched';
    elsif cardinality(cands) = 0 then v_contact := null; v_match := 'unmatched'; n_unmatched := n_unmatched + 1;
    else v_contact := null; v_match := 'ambiguous'; n_ambiguous := n_ambiguous + 1; end if;

    select * into existing from public.nrr_quotations where client_id = p_client_id and lower(reference) = lower(v_ref);
    if existing.id is not null then
      if not p_update_existing then
        n_skipped := n_skipped + 1;
        v_results := v_results || jsonb_build_object('row', r -> 'row_number', 'reference', v_ref, 'outcome', 'existing_skipped', 'quotation_id', existing.id);
        continue;
      end if;
      update public.nrr_quotations set
        amount_pence = coalesce(v_amount, amount_pence), revised_amount_pence = coalesce(v_revised, revised_amount_pence),
        issued_on = coalesce(v_issued, issued_on), expires_on = coalesce(v_expires, expires_on),
        description = coalesce(left(nullif(r ->> 'description', ''), 500), description),
        service_category = coalesce(left(nullif(r ->> 'service_category', ''), 120), service_category),
        proposed_work = coalesce(left(nullif(r ->> 'proposed_work', ''), 2000), proposed_work),
        salesperson = coalesce(left(nullif(r ->> 'salesperson', ''), 120), salesperson),
        postcode = coalesce(case when upper(btrim(r ->> 'postcode')) ~ '^[A-Z0-9 ]{2,10}$' then upper(btrim(r ->> 'postcode')) end, postcode),
        status = case when (r ->> 'status') in ('outstanding','accepted','declined','lost','expired','withdrawn','unknown') then r ->> 'status' else status end,
        loss_reason = coalesce(left(nullif(r ->> 'loss_reason', ''), 500), loss_reason),
        contact_id = coalesce(contact_id, v_contact),
        match_status = case when contact_id is not null then match_status else v_match end,
        match_candidates = case when contact_id is null and v_match = 'ambiguous' then cands[1:20] else match_candidates end,
        import_id = imp
      where id = existing.id;
      insert into public.nrr_quotation_events (quotation_id, client_id, kind, note, details, actor_id)
      values (existing.id, p_client_id, 'import', 'Updated by import.', jsonb_build_object('import_id', imp), auth.uid());
      n_updated := n_updated + 1;
      v_results := v_results || jsonb_build_object('row', r -> 'row_number', 'reference', v_ref, 'outcome', 'updated', 'quotation_id', existing.id, 'match', v_match, 'issues', issues);
    else
      insert into public.nrr_quotations (client_id, contact_id, reference, description, amount_pence, revised_amount_pence, status, issued_on, expires_on,
        source, external_customer_ref, enquiry_ref, service_category, proposed_work, vat_treatment, salesperson, postcode, loss_reason, objections,
        previous_contact, followup_attempts, match_status, match_candidates, import_id)
      values (p_client_id, v_contact, v_ref, left(nullif(r ->> 'description', ''), 500), v_amount, v_revised,
        case when (r ->> 'status') in ('outstanding','accepted','declined','lost','expired','withdrawn','unknown') then r ->> 'status' else 'outstanding' end,
        v_issued, v_expires, 'import', v_extref, left(nullif(r ->> 'enquiry_ref', ''), 100), left(nullif(r ->> 'service_category', ''), 120),
        left(nullif(r ->> 'proposed_work', ''), 2000),
        case when (r ->> 'vat_treatment') in ('inc_vat','ex_vat','no_vat') then r ->> 'vat_treatment' else 'unknown' end,
        left(nullif(r ->> 'salesperson', ''), 120),
        case when upper(btrim(r ->> 'postcode')) ~ '^[A-Z0-9 ]{2,10}$' then upper(btrim(r ->> 'postcode')) end,
        left(nullif(r ->> 'loss_reason', ''), 500), left(nullif(r ->> 'objections', ''), 1000), left(nullif(r ->> 'previous_contact', ''), 1000),
        case when (r ->> 'followup_attempts') ~ '^[0-9]{1,2}$' then (r ->> 'followup_attempts')::int else 0 end,
        v_match, case when v_match = 'ambiguous' then cands[1:20] else '{}' end, imp)
      returning id into v_id;
      insert into public.nrr_quotation_events (quotation_id, client_id, kind, to_stage, note, details, actor_id)
      values (v_id, p_client_id, 'import', 'imported', 'Imported.', jsonb_build_object('import_id', imp, 'match', v_match), auth.uid());
      n_created := n_created + 1;
      v_results := v_results || jsonb_build_object('row', r -> 'row_number', 'reference', v_ref, 'outcome', 'created', 'quotation_id', v_id, 'match', v_match, 'issues', issues);
    end if;
  end loop;

  update public.nrr_quotation_imports set created_count = n_created, updated_count = n_updated, skipped_count = n_skipped, invalid_count = n_invalid,
    unmatched_count = n_unmatched, ambiguous_count = n_ambiguous, results = v_results where id = imp;
  perform public.nrr_rescore_quotations(p_client_id, null);
  perform nrr_private.audit(p_client_id, 'quotation_import', imp::text, 'quotations_imported',
    format('Quotations imported: %s new, %s updated, %s skipped, %s invalid.', n_created, n_updated, n_skipped, n_invalid), '{}');
  return jsonb_build_object('import_id', imp, 'created', n_created, 'updated', n_updated, 'skipped', n_skipped, 'invalid', n_invalid,
    'unmatched', n_unmatched, 'ambiguous', n_ambiguous, 'v_results', v_results);
end;
$$;

-- -----------------------------------------------------------------------------
-- Recovery campaign from selected quotations (Campaign Studio drafts)
-- -----------------------------------------------------------------------------
create function public.nrr_create_quotation_recovery_campaign(p_client_id uuid, p_ids uuid[], p_channel text, p_name text,
  p_email_subject text, p_email_body text, p_sms_body text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  q record; seg uuid; email_id uuid; sms_id uuid; included uuid[] := '{}'; contacts uuid[] := '{}'; excluded jsonb := '[]'; el jsonb;
begin
  if not nrr_private.can_manage_client(p_client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
  if p_channel not in ('email', 'sms', 'both') then raise exception 'Choose email, SMS or both' using errcode = '22023'; end if;
  if cardinality(p_ids) = 0 or cardinality(p_ids) > 2000 then raise exception 'Select 1 to 2,000 quotations' using errcode = '22023'; end if;
  perform public.nrr_rescore_quotations(p_client_id, p_ids);
  for q in select * from public.nrr_quotations where client_id = p_client_id and id = any(p_ids) loop
    el := q.eligibility;
    if (el ->> 'eligible')::boolean is not true then
      excluded := excluded || jsonb_build_object('id', q.id, 'reference', q.reference, 'reasons', el -> 'reasons');
    elsif q.recovery_stage not in ('eligible', 'awaiting_review', 'imported') then
      excluded := excluded || jsonb_build_object('id', q.id, 'reference', q.reference, 'reasons', jsonb_build_array(jsonb_build_object('code', 'stage', 'detail', 'Already at stage ' || q.recovery_stage)));
    elsif (p_channel = 'email' and not (el -> 'channels' ->> 'email')::boolean) or (p_channel = 'sms' and not (el -> 'channels' ->> 'sms')::boolean) then
      excluded := excluded || jsonb_build_object('id', q.id, 'reference', q.reference, 'reasons', jsonb_build_array(jsonb_build_object('code', 'channel', 'detail', 'Not eligible on the chosen channel')));
    else
      included := included || q.id;
      if not q.contact_id = any(contacts) then contacts := contacts || q.contact_id; end if;
    end if;
  end loop;
  if cardinality(included) = 0 then
    return jsonb_build_object('created', false, 'included', 0, 'excluded', excluded);
  end if;
  insert into public.nrr_segments (client_id, name, description, kind, rule, created_by)
  values (p_client_id, left('Quote recovery: ' || btrim(p_name), 80) || ' ' || to_char(now() at time zone 'Europe/London', 'DD/MM HH24:MI'),
    'Customers with eligible outstanding quotations (created from Lost Quotations).', 'membership',
    jsonb_build_object('source', 'quotation_recovery', 'quotation_ids', to_jsonb(included)), auth.uid())
  returning id into seg;
  insert into public.nrr_segment_members (segment_id, client_id, contact_id, matched_values)
  select seg, p_client_id, x, '{"quotation recovery"}' from unnest(contacts) x;
  if p_channel in ('email', 'both') then
    if coalesce(btrim(p_email_body), '') = '' then raise exception 'Write the email' using errcode = 'P0001'; end if;
    insert into public.nrr_campaigns (client_id, name, target_segment, campaign_goal, subject, email_body, segment_id, created_by)
    values (p_client_id, left(p_name, 200), 'Outstanding quotations', 'Recover outstanding quotations', left(coalesce(p_email_subject, ''), 200), left(p_email_body, 10000), seg, auth.uid())
    returning id into email_id;
  end if;
  if p_channel in ('sms', 'both') then
    insert into public.nrr_sms_campaigns (client_id, campaign_id, segment_id, name, body, created_by)
    values (p_client_id, email_id, seg, left(p_name, 200), left(coalesce(p_sms_body, ''), 1000), auth.uid()) returning id into sms_id;
  end if;
  perform set_config('nrr.quotation_move', 'on', true);
  for q in select * from public.nrr_quotations where id = any(included) loop
    if email_id is not null then insert into public.nrr_quotation_links (quotation_id, client_id, kind, target_id) values (q.id, p_client_id, 'email_campaign', email_id); end if;
    if sms_id is not null then insert into public.nrr_quotation_links (quotation_id, client_id, kind, target_id) values (q.id, p_client_id, 'sms_campaign', sms_id); end if;
    update public.nrr_quotations set recovery_stage = 'campaign_prepared' where id = q.id;
    insert into public.nrr_quotation_events (quotation_id, client_id, kind, from_stage, to_stage, note, details, actor_id)
    values (q.id, p_client_id, 'stage', q.recovery_stage, 'campaign_prepared', 'Added to a recovery campaign (draft — nothing sent).',
      jsonb_build_object('email_campaign_id', email_id, 'sms_campaign_id', sms_id), auth.uid());
  end loop;
  perform set_config('nrr.quotation_move', 'off', true);
  return jsonb_build_object('created', true, 'segment_id', seg, 'email_campaign_id', email_id, 'sms_campaign_id', sms_id,
    'included', cardinality(included), 'customers', cardinality(contacts), 'excluded', excluded);
end;
$$;

-- Campaign sent / SMS accepted → linked quotations become "contacted" (never "replied" or "interested").
create function nrr_private.quotation_contacted_from_campaign() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_kind text; v_campaign uuid; v_contact uuid; q record;
begin
  if tg_table_name = 'nrr_campaigns' then
    if not (new.send_status = 'sent' and old.send_status is distinct from 'sent') then return null; end if;
    v_kind := 'email_campaign'; v_campaign := new.id;
  else
    if not (new.status in ('accepted', 'sent', 'delivered') and old.status not in ('accepted', 'sent', 'delivered')) then return null; end if;
    if exists (select 1 from public.nrr_sms_batches b where b.id = new.batch_id and b.simulation) then return null; end if;
    v_kind := 'sms_campaign'; v_campaign := new.sms_campaign_id; v_contact := new.contact_id;
  end if;
  perform set_config('nrr.quotation_move', 'on', true);
  for q in select qq.* from public.nrr_quotations qq join public.nrr_quotation_links l on l.quotation_id = qq.id and l.kind = v_kind and l.target_id = v_campaign
           where qq.recovery_stage = 'campaign_prepared' and (v_contact is null or qq.contact_id = v_contact) loop
    update public.nrr_quotations set recovery_stage = 'contacted', last_contacted_at = now(), followup_attempts = followup_attempts + 1 where id = q.id;
    insert into public.nrr_quotation_events (quotation_id, client_id, kind, from_stage, to_stage, note) values (q.id, q.client_id, 'stage', 'campaign_prepared', 'contacted', 'Campaign submitted.');
  end loop;
  perform set_config('nrr.quotation_move', 'off', true);
  return null;
end;
$$;
create trigger nrr_campaigns_quotation_contacted after update of send_status on public.nrr_campaigns for each row execute function nrr_private.quotation_contacted_from_campaign();
create trigger nrr_sms_messages_quotation_contacted after update of status on public.nrr_sms_messages for each row execute function nrr_private.quotation_contacted_from_campaign();

/**
 * A genuine reply links to the quotation only when the reply's campaign is one
 * of the quotation's recovery campaigns AND it's from the quotation's customer.
 * Replies stop follow-ups already (20261219140000); here the quotation moves to
 * "customer_replied" (an opt-out moves it to "suppressed").
 */
create function nrr_private.quotation_reply_link() returns trigger
language plpgsql security definer set search_path = '' as $$
declare q record; v_sms_campaign uuid;
begin
  if new.contact_id is null then return null; end if;
  if new.inbound_sms_id is not null then select sms_campaign_id into v_sms_campaign from public.nrr_inbound_sms where id = new.inbound_sms_id; end if;
  perform set_config('nrr.quotation_move', 'on', true);
  for q in select distinct qq.* from public.nrr_quotations qq
           join public.nrr_quotation_links l on l.quotation_id = qq.id
           where qq.client_id = new.client_id and qq.contact_id = new.contact_id
             and qq.recovery_stage in ('campaign_prepared', 'contacted')
             and ((l.kind = 'email_campaign' and l.target_id = new.campaign_id) or (l.kind = 'sms_campaign' and l.target_id = v_sms_campaign)) loop
    insert into public.nrr_quotation_links (quotation_id, client_id, kind, target_id) values (q.id, q.client_id, 'reply', new.id) on conflict do nothing;
    update public.nrr_quotations set recovery_stage = case when new.classification = 'opt_out' then 'suppressed' else 'customer_replied' end where id = q.id;
    insert into public.nrr_quotation_events (quotation_id, client_id, kind, from_stage, to_stage, note, details)
    values (q.id, q.client_id, 'stage', q.recovery_stage, case when new.classification = 'opt_out' then 'suppressed' else 'customer_replied' end,
      'Customer replied to the recovery campaign.', jsonb_build_object('reply_id', new.id));
  end loop;
  perform set_config('nrr.quotation_move', 'off', true);
  return null;
end;
$$;
create trigger nrr_replies_quotation_link after insert on public.nrr_replies for each row execute function nrr_private.quotation_reply_link();

-- -----------------------------------------------------------------------------
-- Quotation reporting (totals computed in the database — never from a page of rows)
-- -----------------------------------------------------------------------------
create function public.nrr_quotation_report(p_client_id uuid default null)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with q as (
    select qq.*, coalesce(qq.revised_amount_pence, qq.amount_pence) value_pence from public.nrr_quotations qq
    where p_client_id is null or qq.client_id = p_client_id
  )
  select jsonb_build_object(
    'total', count(*),
    'original_value_pence', sum(amount_pence),
    'original_value_known', count(amount_pence),
    'outstanding_count', count(*) filter (where status = 'outstanding' and recovery_stage not in ('accepted','job_booked','completed','paid','lost','declined','expired','suppressed')),
    'outstanding_value_pence', sum(value_pence) filter (where status = 'outstanding' and recovery_stage not in ('accepted','job_booked','completed','paid','lost','declined','expired','suppressed')),
    'eligible_count', count(*) filter (where (eligibility ->> 'eligible')::boolean and recovery_stage in ('imported','awaiting_review','eligible')),
    'eligible_value_pence', sum(value_pence) filter (where (eligibility ->> 'eligible')::boolean and recovery_stage in ('imported','awaiting_review','eligible')),
    'expired_count', count(*) filter (where status = 'expired' or (expires_on is not null and expires_on < (now() at time zone 'Europe/London')::date)),
    'expired_value_pence', sum(value_pence) filter (where status = 'expired' or (expires_on is not null and expires_on < (now() at time zone 'Europe/London')::date)),
    'price_review_count', count(*) filter (where price_review_required and price_reviewed_at is null),
    'contacted_count', count(*) filter (where recovery_stage not in ('imported','awaiting_review','eligible','price_review_required','campaign_prepared','suppressed') and followup_attempts > 0),
    'reopened_count', count(*) filter (where recovery_stage in ('customer_replied','interested','revised_quote_requested','appointment_requested','accepted','job_booked','completed','paid')),
    'revised_requests', count(*) filter (where recovery_stage = 'revised_quote_requested' or exists (select 1 from public.nrr_quotation_events e where e.quotation_id = q.id and e.to_stage = 'revised_quote_requested')),
    'accepted_count', count(*) filter (where recovery_stage in ('accepted','job_booked','completed','paid')),
    'unmatched_count', count(*) filter (where contact_id is null),
    'by_stage', (select coalesce(jsonb_object_agg(recovery_stage, n), '{}') from (select recovery_stage, count(*) n from q group by 1) s)
  ) from q;
$$;

-- -----------------------------------------------------------------------------
-- Row Level Security
-- -----------------------------------------------------------------------------
revoke all on table public.nrr_quotation_versions, public.nrr_quotation_events, public.nrr_quotation_links, public.nrr_quotation_documents,
  public.nrr_quotation_imports, public.nrr_recovery_score_config from anon, authenticated;
grant select on table public.nrr_quotation_versions, public.nrr_quotation_events, public.nrr_quotation_links, public.nrr_quotation_imports to authenticated;
grant select, insert, update on table public.nrr_recovery_score_config to authenticated;
grant select, insert on table public.nrr_quotation_documents to authenticated;
grant insert on table public.nrr_quotation_events to authenticated;
alter table public.nrr_quotation_versions enable row level security;
alter table public.nrr_quotation_events enable row level security;
alter table public.nrr_quotation_links enable row level security;
alter table public.nrr_quotation_documents enable row level security;
alter table public.nrr_quotation_imports enable row level security;
alter table public.nrr_recovery_score_config enable row level security;
create policy "nrr q versions view" on public.nrr_quotation_versions for select to authenticated using (nrr_private.can_view_client(client_id));
create policy "nrr q events view" on public.nrr_quotation_events for select to authenticated using (nrr_private.can_view_client(client_id));
create policy "nrr q events note" on public.nrr_quotation_events for insert to authenticated with check (kind = 'note' and nrr_private.can_manage_client(client_id) and actor_id = auth.uid());
create policy "nrr q links view" on public.nrr_quotation_links for select to authenticated using (nrr_private.can_view_client(client_id));
create policy "nrr q docs view" on public.nrr_quotation_documents for select to authenticated using (nrr_private.can_view_client(client_id));
create policy "nrr q docs add" on public.nrr_quotation_documents for insert to authenticated with check (nrr_private.can_manage_client(client_id)
  and exists (select 1 from public.nrr_quotations q where q.id = quotation_id and q.client_id = client_id));
create policy "nrr q imports view" on public.nrr_quotation_imports for select to authenticated using (nrr_private.can_view_client(client_id));
create policy "nrr score config view" on public.nrr_recovery_score_config for select to authenticated using (nrr_private.can_view_client(client_id));
create policy "nrr score config admin" on public.nrr_recovery_score_config for insert to authenticated with check (nrr_private.is_admin());
create policy "nrr score config admin update" on public.nrr_recovery_score_config for update to authenticated using (nrr_private.is_admin()) with check (nrr_private.is_admin());

revoke all on function nrr_private.quotation_band(int), nrr_private.guard_quotation(), nrr_private.append_only(), nrr_private.quotation_transition_allowed(text, text),
  nrr_private.quotation_eligibility(uuid, int), nrr_private.default_score_weights(), nrr_private.quotation_score(uuid),
  nrr_private.quotation_contacted_from_campaign(), nrr_private.quotation_reply_link() from public, anon, authenticated;
grant execute on function nrr_private.quotation_band(int) to authenticated;
revoke all on function public.nrr_quotation_move(uuid[], text, text), public.nrr_rescore_quotations(uuid, uuid[]),
  public.nrr_quotation_price_review(uuid, bigint, text), public.nrr_quotation_set_customer(uuid, uuid),
  public.nrr_import_quotations(uuid, text, text, jsonb, boolean), public.nrr_create_quotation_recovery_campaign(uuid, uuid[], text, text, text, text, text),
  public.nrr_quotation_report(uuid) from public, anon;
grant execute on function public.nrr_quotation_move(uuid[], text, text), public.nrr_rescore_quotations(uuid, uuid[]),
  public.nrr_quotation_price_review(uuid, bigint, text), public.nrr_quotation_set_customer(uuid, uuid),
  public.nrr_import_quotations(uuid, text, text, jsonb, boolean), public.nrr_create_quotation_recovery_campaign(uuid, uuid[], text, text, text, text, text),
  public.nrr_quotation_report(uuid) to authenticated;
