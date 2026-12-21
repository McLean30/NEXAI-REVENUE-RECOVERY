-- =============================================================================
-- Customer Intelligence (Stage 4 Build 2, part 1 of 2)
--
-- STATUS: prepared and tested locally only. NOT applied to any shared database.
--
--   * nrr_intel_settings          per-client thresholds, contact limits, scoring weights
--   * nrr_service_catalogue       per-client services (templates are drafts until approved)
--   * nrr_cross_sell_rules        admin rules: source service → target service
--   * nrr_contact_intel           tags, assignee, next action and notes per customer
--   * nrr_opportunities           stable identities (client + identity_key), stages, priority
--   * nrr_opportunity_events      append-only history
--   * nrr_opportunity_scans       scan runs with progress, counts, warnings
--   * nrr_scan_schedule           one 08:00 Europe/London daily scan — DISABLED
--   * contact protections         one set-based check used by scan, approval, drafts and
--                                 the SMS send boundary (frequency limits/cooldowns)
--   * dynamic segments            nested AND/OR rules over per-customer facts
--
-- Nothing here sends, schedules (enabled), approves sending or changes money.
-- Priority scores rank work: they are never a probability of conversion.
-- ROLLBACK: supabase/rollbacks/20261221120000_nrr_customer_intelligence.rollback.sql
-- =============================================================================

-- Audit entities used by Customer Intelligence (full list re-declared).
alter table public.nrr_audit_events drop constraint nrr_audit_events_entity_check;
alter table public.nrr_audit_events add constraint nrr_audit_events_entity_check
  check (entity in ('client', 'client_access', 'staff', 'contact_import', 'segment', 'suppression', 'contact',
                    'campaign_analysis', 'campaign', 'reply', 'revenue_entry',
                    'push_subscription', 'notification_preferences', 'eligibility_batch',
                    'lead_activity', 'inbound_message',
                    'sms_campaign', 'sms_device', 'inbound_sms', 'quotation', 'atlas_conversation',
                    'quotation_import', 'capacity', 'job', 'payment', 'commission', 'agreement', 'report', 'operating_cost', 'outcome',
                    'opportunity', 'service', 'cross_sell_rule', 'intel_settings', 'prospect_audit', 'scenario'));

-- -----------------------------------------------------------------------------
-- Settings
-- -----------------------------------------------------------------------------
create function nrr_private.default_opportunity_weights() returns jsonb language sql immutable set search_path = '' as $$
  select '{"urgency":25,"quote_age":10,"recorded_value":15,"engagement":15,"historical_value":10,"geography":5,"capacity":5,"timing":10,"completeness":5}'::jsonb;
$$;

create table public.nrr_intel_settings (
  client_id                 uuid primary key references public.nrr_clients (id) on delete cascade,
  emerging_dormant_months   int not null default 12 check (emerging_dormant_months between 1 and 120),
  long_dormant_months       int not null default 24 check (long_dormant_months between 2 and 240),
  high_value_pence          bigint not null default 100000 check (high_value_pence > 0),
  service_due_window_days   int not null default 30 check (service_due_window_days between 1 and 365),
  email_cooldown_days       int not null default 14 check (email_cooldown_days between 0 and 365),
  sms_cooldown_days         int not null default 14 check (sms_cooldown_days between 0 and 365),
  cross_channel_cooldown_days int not null default 3 check (cross_channel_cooldown_days between 0 and 365),
  max_contacts_30_days      int check (max_contacts_30_days between 1 and 60),
  max_contacts_90_days      int check (max_contacts_90_days between 1 and 180),
  score_weights             jsonb not null default nrr_private.default_opportunity_weights() check (jsonb_typeof(score_weights) = 'object'),
  daily_scan_enabled        boolean not null default false,
  updated_by                uuid,
  updated_at                timestamptz not null default now(),
  constraint nrr_intel_settings_dormancy check (long_dormant_months > emerging_dormant_months)
);
comment on table public.nrr_intel_settings is 'Per-client Customer Intelligence settings. Defaults apply when no row exists.';

/** Settings for a client, with defaults when none are saved. */
create function nrr_private.intel_settings(p_client uuid) returns public.nrr_intel_settings language sql stable security definer set search_path = '' as $$
  select coalesce((select s from public.nrr_intel_settings s where s.client_id = p_client),
    row(p_client, 12, 24, 100000, 30, 14, 14, 3, null, null, nrr_private.default_opportunity_weights(), false, null, now())::public.nrr_intel_settings);
$$;

-- -----------------------------------------------------------------------------
-- Service catalogue and cross-sell rules
-- -----------------------------------------------------------------------------
create table public.nrr_service_catalogue (
  id                       uuid primary key default gen_random_uuid(),
  client_id                uuid not null references public.nrr_clients (id) on delete cascade,
  name                     text not null check (char_length(btrim(name)) between 2 and 120),
  category                 text not null check (char_length(btrim(category)) between 2 and 60),
  description              text check (char_length(description) <= 1000),
  -- How the service is recognised in job and customer records (case-insensitive phrases).
  match_terms              text[] not null default '{}' check (cardinality(match_terms) <= 20),
  repeat_interval_months   int check (repeat_interval_months between 1 and 120),
  reminder_window_days     int not null default 30 check (reminder_window_days between 0 and 365),
  price_min_pence          bigint check (price_min_pence >= 0),
  price_max_pence          bigint check (price_max_pence >= 0),
  related_service_ids      uuid[] not null default '{}',
  incompatible_service_ids uuid[] not null default '{}',
  min_reactivation_delay_days int not null default 0 check (min_reactivation_delay_days between 0 and 3650),
  seasons                  int[] not null default '{}' check (seasons <@ array[1,2,3,4,5,6,7,8,9,10,11,12]),
  service_areas            text[] not null default '{}' check (cardinality(service_areas) <= 100),
  qualification            text check (char_length(qualification) <= 500),
  active                   boolean not null default false,
  approved_at              timestamptz,
  approved_by              uuid,
  template_key             text,
  created_by               uuid,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now(),
  unique (id, client_id),
  constraint nrr_service_price_range check (price_min_pence is null or price_max_pence is null or price_max_pence >= price_min_pence)
);
create unique index nrr_service_catalogue_name_idx on public.nrr_service_catalogue (client_id, lower(btrim(name)));
create index nrr_service_catalogue_usable_idx on public.nrr_service_catalogue (client_id) where active and approved_at is not null;

create table public.nrr_cross_sell_rules (
  id                   uuid primary key default gen_random_uuid(),
  client_id            uuid not null references public.nrr_clients (id) on delete cascade,
  source_service_id    uuid not null,
  target_service_id    uuid not null,
  required_evidence    text not null default 'either' check (required_evidence in ('completed_job', 'customer_record', 'either')),
  min_months           int not null default 0 check (min_months between 0 and 240),
  max_months           int check (max_months between 1 and 240),
  exclude_if_owned     boolean not null default true,
  seasons              int[] not null default '{}' check (seasons <@ array[1,2,3,4,5,6,7,8,9,10,11,12]),
  service_areas        text[] not null default '{}',
  min_days_between     int not null default 180 check (min_days_between between 0 and 3650),
  weight               int not null default 50 check (weight between 1 and 100),
  rationale            text not null check (char_length(btrim(rationale)) between 5 and 500),
  active               boolean not null default false,
  approved_at          timestamptz,
  approved_by          uuid,
  created_by           uuid,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  foreign key (source_service_id, client_id) references public.nrr_service_catalogue (id, client_id) on delete cascade,
  foreign key (target_service_id, client_id) references public.nrr_service_catalogue (id, client_id) on delete cascade,
  constraint nrr_cross_sell_distinct check (source_service_id <> target_service_id),
  constraint nrr_cross_sell_window check (max_months is null or max_months >= min_months),
  unique (client_id, source_service_id, target_service_id)
);

-- Not SECURITY DEFINER: the check must see the caller's role.
create function nrr_private.guard_cross_sell_rule() returns trigger language plpgsql set search_path = '' as $$
begin
  if exists (select 1 from public.nrr_service_catalogue s where s.id = new.source_service_id and new.target_service_id = any(s.incompatible_service_ids))
     or exists (select 1 from public.nrr_service_catalogue s where s.id = new.target_service_id and new.source_service_id = any(s.incompatible_service_ids)) then
    raise exception 'These services are marked as incompatible, so this rule would contradict the catalogue' using errcode = 'P0001';
  end if;
  if current_user in ('authenticated', 'anon') and not nrr_private.is_admin() then
    raise exception 'Only an owner or admin can change cross-selling rules' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' then new.created_by := coalesce(auth.uid(), new.created_by); new.approved_at := null; new.approved_by := null; end if;
  new.updated_at := now();
  return new;
end;
$$;
create trigger nrr_cross_sell_rules_guard before insert or update on public.nrr_cross_sell_rules for each row execute function nrr_private.guard_cross_sell_rule();

-- Not SECURITY DEFINER: the check must see the caller's role.
create function nrr_private.guard_service() returns trigger language plpgsql set search_path = '' as $$
begin
  if current_user in ('authenticated', 'anon') then
    if tg_op = 'INSERT' then new.created_by := auth.uid(); new.approved_at := null; new.approved_by := null; end if;
    if tg_op = 'UPDATE' and row(new.approved_at, new.approved_by) is distinct from row(old.approved_at, old.approved_by) and not nrr_private.is_admin() then
      raise exception 'Only an owner or admin can approve services' using errcode = '42501';
    end if;
    -- Changing what a service means needs re-approval.
    if tg_op = 'UPDATE' and old.approved_at is not null and row(new.name, new.match_terms, new.repeat_interval_months, new.price_min_pence, new.price_max_pence, new.seasons)
       is distinct from row(old.name, old.match_terms, old.repeat_interval_months, old.price_min_pence, old.price_max_pence, old.seasons)
       and new.approved_at is not distinct from old.approved_at and not nrr_private.is_admin() then
      new.approved_at := null; new.approved_by := null;
    end if;
  end if;
  new.updated_at := now();
  return new;
end;
$$;
create trigger nrr_service_catalogue_guard before insert or update on public.nrr_service_catalogue for each row execute function nrr_private.guard_service();

/**
 * Starter templates (plumbing, heating/gas, electrical). Added as INACTIVE,
 * UNAPPROVED drafts for the client to edit: no interval or price is assumed
 * to apply to every business.
 */
create function public.nrr_service_catalogue_add_templates(p_client_id uuid, p_trade text)
returns int language plpgsql volatile security definer set search_path = '' as $$
declare n int;
begin
  if not nrr_private.can_manage_client(p_client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
  if p_trade not in ('heating', 'plumbing', 'electrical') then raise exception 'Choose heating, plumbing or electrical' using errcode = '22023'; end if;
  insert into public.nrr_service_catalogue (client_id, name, category, description, match_terms, repeat_interval_months, reminder_window_days, seasons, template_key, created_by)
  select p_client_id, t.name, t.category, t.description, t.terms, t.interval_m, t.window_d, t.seasons, p_trade || ':' || t.key, auth.uid()
  from (values
    ('heating', 'boiler_service', 'Boiler service', 'Heating', 'Routine boiler service. Check the interval with the client.', array['boiler service','annual service','gas service'], 12, 30, array[8,9,10,11]),
    ('heating', 'boiler_install', 'Boiler installation', 'Heating', 'Replacement or new boiler.', array['boiler install','boiler replacement','new boiler'], null, 30, '{}'::int[]),
    ('heating', 'heating_maintenance', 'Heating maintenance', 'Heating', 'Central heating repairs and maintenance.', array['central heating','heating repair','heating maintenance'], null, 30, array[9,10,11,12,1,2]),
    ('heating', 'power_flush', 'Power flush', 'Heating', 'System cleaning.', array['power flush','powerflush','system flush'], null, 30, '{}'::int[]),
    ('heating', 'radiators', 'Radiator installation', 'Heating', 'New or replacement radiators.', array['radiator'], null, 30, '{}'::int[]),
    ('plumbing', 'plumbing_repair', 'Plumbing repair', 'Plumbing', 'Leaks, taps, toilets and pipework.', array['plumbing','leak','tap','toilet','pipe'], null, 30, '{}'::int[]),
    ('plumbing', 'bathroom', 'Bathroom installation', 'Plumbing', 'Bathroom and shower fitting.', array['bathroom','shower'], null, 30, '{}'::int[]),
    ('plumbing', 'water_heater', 'Water heater service', 'Plumbing', 'Unvented cylinder or water heater service.', array['cylinder','water heater','unvented'], 12, 30, '{}'::int[]),
    ('electrical', 'eicr', 'EICR inspection', 'Electrical', 'Electrical installation condition report. Check the interval that applies (domestic, rental or commercial).', array['eicr','electrical inspection','condition report'], 60, 60, '{}'::int[]),
    ('electrical', 'consumer_unit', 'Consumer unit upgrade', 'Electrical', 'Consumer unit (fuse board) replacement.', array['consumer unit','fuse board','fuseboard'], null, 30, '{}'::int[]),
    ('electrical', 'ev_charger', 'EV charger installation', 'Electrical', 'Electric vehicle charge point installation.', array['ev charger','charge point','car charger'], null, 30, '{}'::int[]),
    ('electrical', 'rewire', 'Rewire', 'Electrical', 'Full or partial rewire.', array['rewire','rewiring'], null, 30, '{}'::int[]),
    ('electrical', 'fault_finding', 'Fault finding', 'Electrical', 'Electrical fault diagnosis and repair.', array['fault finding','electrical fault','tripping'], null, 30, '{}'::int[])
  ) t(trade, key, name, category, description, terms, interval_m, window_d, seasons)
  where t.trade = p_trade
  on conflict (client_id, lower(btrim(name))) do nothing;
  get diagnostics n = row_count;
  return n;
end;
$$;

-- -----------------------------------------------------------------------------
-- Customer notes, tags, assignee, next action
-- -----------------------------------------------------------------------------
create table public.nrr_contact_intel (
  contact_id     uuid primary key,
  client_id      uuid not null,
  tags           text[] not null default '{}' check (cardinality(tags) <= 30),
  assigned_to    uuid references public.nrr_staff (user_id) on delete set null,
  next_action    text check (char_length(next_action) <= 300),
  next_action_on date,
  notes          text check (char_length(notes) <= 4000),
  updated_by     uuid,
  updated_at     timestamptz not null default now(),
  foreign key (contact_id, client_id) references public.nrr_contacts (id, client_id) on delete cascade
);
create index nrr_contact_intel_tags_idx on public.nrr_contact_intel using gin (tags);

-- -----------------------------------------------------------------------------
-- Opportunities
-- -----------------------------------------------------------------------------
create table public.nrr_opportunities (
  id                   uuid primary key default gen_random_uuid(),
  client_id            uuid not null references public.nrr_clients (id) on delete restrict,
  contact_id           uuid,
  -- Stable identity: the same real-world opportunity keeps one row across scans.
  identity_key         text not null check (char_length(identity_key) between 3 and 200),
  type                 text not null check (type in (
                         'service_due', 'service_overdue', 'dormant_emerging', 'dormant_long', 'high_value_dormant', 'repeat_business',
                         'unconverted_interest', 'seasonal', 'cross_sell', 'lost_quote', 'expired_quote_review', 'spare_capacity',
                         'cancelled_appointment', 'stalled_lead', 'unconverted_enquiry', 'later_contact', 'missed_followup')),
  category             text not null check (category in ('reactivation', 'cross_sell', 'quotation', 'capacity', 'lead')),
  service_id           uuid,
  service_label        text check (char_length(service_label) <= 160),
  quotation_id         uuid references public.nrr_quotations (id) on delete set null,
  slot_id              uuid references public.nrr_capacity_slots (id) on delete set null,
  reply_id             uuid references public.nrr_replies (id) on delete set null,
  job_id               uuid references public.nrr_jobs (id) on delete set null,
  campaign_id          uuid references public.nrr_campaigns (id) on delete set null,
  sms_campaign_id      uuid,
  stage                text not null default 'new' check (stage in (
                         'new', 'under_review', 'approved', 'scheduled', 'draft_created', 'contacted', 'replied', 'qualified', 'handed_over',
                         'quoted', 'booked', 'completed', 'paid', 'lost', 'dismissed', 'snoozed', 'expired')),
  priority             int not null check (priority between 0 and 100),
  priority_reasons     jsonb not null default '[]' check (jsonb_typeof(priority_reasons) = 'array'),
  evidence_quality     text not null check (evidence_quality in ('strong', 'moderate', 'weak')),
  confidence           text not null check (confidence in ('high', 'medium', 'low')),
  missing_data         text[] not null default '{}',
  rationale            text not null check (char_length(rationale) <= 1000),
  estimated_value_pence bigint check (estimated_value_pence is null or estimated_value_pence >= 0),
  value_basis          text check (char_length(value_basis) <= 300),
  window_from          date,
  window_to            date,
  eligible_channels    jsonb not null default '{"email":false,"sms":false}',
  blocked_reasons      jsonb not null default '[]' check (jsonb_typeof(blocked_reasons) = 'array'),
  contact_blocked      boolean not null default false,
  is_primary           boolean not null default false,
  contact_rank         int,
  assigned_to          uuid references public.nrr_staff (user_id) on delete set null,
  next_action          text check (char_length(next_action) <= 300),
  next_action_on       date,
  snoozed_until        date,
  dismissal_reason     text check (char_length(dismissal_reason) <= 500),
  confirmed_revenue_pence bigint not null default 0,
  last_contact_at      timestamptz,
  first_detected_at    timestamptz not null default now(),
  last_detected_at     timestamptz not null default now(),
  last_seen_scan_id    uuid,
  stage_changed_at     timestamptz not null default now(),
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  unique (client_id, identity_key),
  unique (id, client_id),
  foreign key (contact_id, client_id) references public.nrr_contacts (id, client_id) on delete cascade,
  constraint nrr_opportunities_snooze check ((stage = 'snoozed') = (snoozed_until is not null)),
  constraint nrr_opportunities_dismissal check (stage <> 'dismissed' or dismissal_reason is not null)
);
create index nrr_opportunities_client_stage_idx on public.nrr_opportunities (client_id, stage, priority desc);
create index nrr_opportunities_contact_idx on public.nrr_opportunities (contact_id) where contact_id is not null;
create index nrr_opportunities_type_idx on public.nrr_opportunities (client_id, type, priority desc);
create index nrr_opportunities_campaign_idx on public.nrr_opportunities (campaign_id) where campaign_id is not null;
comment on column public.nrr_opportunities.priority is 'Explainable 0–100 priority for ordering work. NOT a probability of conversion.';
comment on column public.nrr_opportunities.estimated_value_pence is 'Estimate from recorded prices or history. Never revenue; null when no basis exists.';

create table public.nrr_opportunity_events (
  id             bigint generated always as identity primary key,
  opportunity_id uuid not null references public.nrr_opportunities (id) on delete cascade,
  client_id      uuid not null,
  kind           text not null check (kind in ('detected', 'redetected', 'stage', 'assigned', 'note', 'outcome', 'expired', 'draft', 'priority')),
  from_stage     text,
  to_stage       text,
  note           text check (char_length(note) <= 1000),
  details        jsonb not null default '{}',
  actor_id       uuid,
  occurred_at    timestamptz not null default now()
);
create index nrr_opportunity_events_opp_idx on public.nrr_opportunity_events (opportunity_id, occurred_at desc);
create trigger nrr_opportunity_events_ro before update or delete on public.nrr_opportunity_events for each row
  when (current_setting('nrr.deleting_client', true) is null or current_setting('nrr.deleting_client', true) = '') execute function nrr_private.append_only();

-- Not SECURITY DEFINER: the check must see the caller's role.
create function nrr_private.guard_opportunity() returns trigger language plpgsql set search_path = '' as $$
begin
  if current_user in ('authenticated', 'anon') then
    if tg_op = 'INSERT' then raise exception 'Opportunities are found by the scanner' using errcode = 'P0001'; end if;
    if row(new.client_id, new.contact_id, new.identity_key, new.type, new.priority, new.priority_reasons, new.estimated_value_pence, new.stage,
           new.blocked_reasons, new.contact_blocked, new.is_primary, new.confirmed_revenue_pence, new.snoozed_until, new.dismissal_reason)
       is distinct from row(old.client_id, old.contact_id, old.identity_key, old.type, old.priority, old.priority_reasons, old.estimated_value_pence, old.stage,
           old.blocked_reasons, old.contact_blocked, old.is_primary, old.confirmed_revenue_pence, old.snoozed_until, old.dismissal_reason)
       and coalesce(current_setting('nrr.opportunity_move', true), '') <> 'on' then
      raise exception 'Use the opportunity controls to change stage, priority or value' using errcode = 'P0001';
    end if;
  end if;
  if tg_op = 'UPDATE' then
    new.updated_at := now();
    if new.stage is distinct from old.stage then new.stage_changed_at := now(); end if;
  end if;
  return new;
end;
$$;
create trigger nrr_opportunities_guard before insert or update on public.nrr_opportunities for each row execute function nrr_private.guard_opportunity();

create table public.nrr_opportunity_scans (
  id             uuid primary key default gen_random_uuid(),
  client_id      uuid references public.nrr_clients (id) on delete cascade,
  kind           text not null check (kind in ('full', 'incremental')),
  types          text[] not null default '{}',
  triggered_by   text not null check (triggered_by in ('manual', 'schedule')),
  status         text not null default 'running' check (status in ('running', 'succeeded', 'partial', 'failed', 'skipped')),
  clients_total  int not null default 0,
  clients_done   uuid[] not null default '{}',
  analysed       int not null default 0,
  discovered     int not null default 0,
  updated        int not null default 0,
  excluded       int not null default 0,
  expired        int not null default 0,
  warnings       jsonb not null default '[]',
  error          text check (char_length(error) <= 1000),
  started_by     uuid,
  started_at     timestamptz not null default now(),
  finished_at    timestamptz,
  duration_ms    int
);
create index nrr_opportunity_scans_recent_idx on public.nrr_opportunity_scans (started_at desc);
create index nrr_opportunity_scans_client_idx on public.nrr_opportunity_scans (client_id, started_at desc);

create table public.nrr_scan_schedule (
  id               int primary key default 1 check (id = 1),
  enabled          boolean not null default false,
  local_time       time not null default '08:00',
  timezone         text not null default 'Europe/London' check (timezone = 'Europe/London'),
  last_run_on      date,
  updated_by       uuid,
  updated_at       timestamptz not null default now()
);
insert into public.nrr_scan_schedule (id) values (1);
comment on table public.nrr_scan_schedule is 'Daily scan at local_time Europe/London (DST handled by the time zone). DISABLED by default; no pg_cron job is created.';

-- -----------------------------------------------------------------------------
-- Calendar helpers (Europe/London business dates)
-- These small pure helpers call only built-in functions and are not SECURITY
-- DEFINER. They deliberately have no SET search_path so Postgres can inline them:
-- with it, every call (tens of thousands per scan) became a separate execution.
-- -----------------------------------------------------------------------------
create function nrr_private.london_today() returns date language sql stable as $$
  select (now() at time zone 'Europe/London')::date;
$$;
create function nrr_private.months_between(p_from date, p_to date) returns int language sql immutable as $$
  select case when p_from is null or p_to is null then null
    else ((extract(year from age(p_to, p_from)) * 12 + extract(month from age(p_to, p_from))))::int end;
$$;
create function nrr_private.outward(p_postcode text) returns text language sql immutable as $$
  select nullif(upper(split_part(btrim(coalesce(p_postcode, '')), ' ', 1)), '');
$$;
create function nrr_private.in_areas(p_outward text, p_areas text[]) returns boolean language sql immutable as $$
  -- null = unknown (no postcode or no areas configured): never guessed.
  select case when p_outward is null or cardinality(coalesce(p_areas, '{}')) = 0 then null
    else exists (select 1 from unnest(p_areas) a where p_outward = upper(a) or (p_outward like upper(a) || '%' and p_outward ~ ('^' || upper(a) || '[0-9]'))) end;
$$;

-- -----------------------------------------------------------------------------
-- Contact protections (set-based; one definition used everywhere)
-- -----------------------------------------------------------------------------
/**
 * For each customer of a client (or one customer): whether email and SMS are
 * allowed right now and every reason they are not. "blocked" reasons stop any
 * contact; "review" reasons need a person to look first. Scores, approvals and
 * saved segments can't override these.
 */
create function nrr_private.contact_protections(p_client uuid, p_contact uuid default null)
returns table (contact_id uuid, email_ok boolean, sms_ok boolean, blocked boolean, review boolean, reasons jsonb)
language sql stable security definer set search_path = '' set jit = off as $$
  with s as (select * from nrr_private.intel_settings(p_client)),
  c as (
    select k.*, nrr_private.contact_sms_number(k.mobile_e164, k.phone) num
    from public.nrr_contacts k where k.client_id = p_client and (p_contact is null or k.id = p_contact)
  ),
  -- Possible duplicates: one pass over the client's customers (window counts) for a
  -- whole-client check; an indexed lookup when checking a single customer.
  allc as (
    select k.id, lower(k.email) em, nrr_private.contact_sms_number(k.mobile_e164, k.phone) num
    from public.nrr_contacts k where k.client_id = p_client and p_contact is null
  ),
  dup as (
    select z.id from (select a.id, a.em, a.num, count(*) over (partition by a.em) ce, count(*) over (partition by a.num) cn from allc a) z
    where (z.em is not null and z.ce > 1) or (z.num is not null and z.cn > 1)
    union
    select k.id from c k where p_contact is not null and exists (select 1 from public.nrr_contacts o where o.client_id = k.client_id and o.id <> k.id
      and ((k.email is not null and lower(o.email) = lower(k.email)) or (k.num is not null and (o.mobile_e164 = k.num or o.phone = k.num))))
  ),
  sup as (
    select k.id,
      bool_or(x.channel in ('email', 'all') and x.email = k.email) email_sup,
      bool_or(x.channel in ('sms', 'all') and (x.phone_e164 = k.num or (x.channel = 'all' and x.email = k.email))) sms_sup
    from c k join public.nrr_contact_suppressions x on x.client_id = k.client_id and x.lifted_at is null
      and (x.email = k.email or x.phone_e164 = k.num)
    group by k.id
  ),
  rep as (
    select r.contact_id,
      bool_or(r.classification = 'complaint' and r.conversation_stage not in ('closed', 'won', 'lost')) complaint,
      bool_or(r.safety_emergency) safety,
      bool_or(r.classification = 'not_interested' and coalesce(r.received_at, r.created_at) > now() - interval '180 days') declined,
      bool_or(r.classification = 'interested_later' and coalesce(r.received_at, r.created_at) > now() - interval '90 days') later,
      bool_or(r.classification = 'customer_question' and r.conversation_stage = 'new' and r.archived_at is null) question
    from public.nrr_replies r join c on c.id = r.contact_id group by r.contact_id
  ),
  appt as (
    select k.contact_id from public.nrr_capacity_claims k join public.nrr_capacity_slots sl on sl.id = k.slot_id join c on c.id = k.contact_id
    where k.status in ('held', 'confirmed') and sl.slot_date >= nrr_private.london_today() group by k.contact_id
  ),
  sms_recent as (
    select m.contact_id, count(*) filter (where m.created_at > now() - interval '30 days') n30, count(*) filter (where m.created_at > now() - interval '90 days') n90,
      bool_or(m.status in ('uncertain', 'unknown') and m.created_at > now() - interval '30 days') uncertain
    from public.nrr_sms_messages m join public.nrr_sms_batches b on b.id = m.batch_id and not b.simulation join c on c.id = m.contact_id
    where m.status not in ('rejected', 'failed', 'queued') and m.created_at > now() - interval '90 days' group by m.contact_id
  ),
  email_recent as (
    select sm.contact_id, count(*) filter (where cp.sent_at > now() - interval '30 days') n30, count(*) n90
    from public.nrr_segment_members sm join public.nrr_campaigns cp on cp.segment_id = sm.segment_id and cp.send_status = 'sent' and cp.sent_at > now() - interval '90 days'
    join c on c.id = sm.contact_id where sm.excluded_at is null group by sm.contact_id
  ),
  -- Competing campaigns: an opportunity already in a draft or scheduled, or an unsent
  -- Customer Intelligence draft campaign from the last 30 days that includes this customer.
  conflict as (
    select o.contact_id from public.nrr_opportunities o join c on c.id = o.contact_id
    where o.stage in ('draft_created', 'scheduled')
    union
    select sm.contact_id from public.nrr_segment_members sm join c on c.id = sm.contact_id
    join public.nrr_segments g on g.id = sm.segment_id and g.rule ->> 'source' in ('opportunities', 'dynamic_segment')
    where sm.excluded_at is null and g.created_at > now() - interval '30 days' and (
      exists (select 1 from public.nrr_campaigns cp where cp.segment_id = g.id and cp.status = 'draft' and cp.send_status is null)
      or exists (select 1 from public.nrr_sms_campaigns sc where sc.segment_id = g.id and sc.state in ('draft', 'audience', 'review', 'approval')))
  ),
  base as (
    select c.id,
      (c.email is not null and c.eligibility_status = 'verified_eligible' and not coalesce(c.opt_out_exercised, false) and not coalesce(sup.email_sup, false)) email_eligible,
      (c.num is not null and c.sms_eligibility_status = 'verified_eligible' and not coalesce(sup.sms_sup, false)) sms_eligible,
      c.last_email_contact_at, c.last_sms_contact_at, c.followups_stopped,
      rep.complaint, rep.safety, rep.declined, rep.later, rep.question,
      appt.contact_id is not null has_appt, coalesce(sr.n30, 0) + coalesce(er.n30, 0) n30, coalesce(sr.n90, 0) + coalesce(er.n90, 0) n90,
      coalesce(sr.uncertain, false) uncertain, conflict.contact_id is not null conflict, dup.id is not null dup
    from c left join sup on sup.id = c.id left join rep on rep.contact_id = c.id left join appt on appt.contact_id = c.id
    left join sms_recent sr on sr.contact_id = c.id left join email_recent er on er.contact_id = c.id
    left join conflict on conflict.contact_id = c.id left join dup on dup.id = c.id
  ),
  judged as (
    select b.*, s.email_cooldown_days, s.sms_cooldown_days, s.cross_channel_cooldown_days, s.max_contacts_30_days, s.max_contacts_90_days,
      (b.last_email_contact_at > now() - make_interval(days => s.email_cooldown_days)) email_cool,
      (b.last_sms_contact_at > now() - make_interval(days => s.sms_cooldown_days)) sms_cool,
      (greatest(b.last_email_contact_at, b.last_sms_contact_at) > now() - make_interval(days => s.cross_channel_cooldown_days)) any_cool,
      (s.max_contacts_30_days is not null and b.n30 >= s.max_contacts_30_days) or (s.max_contacts_90_days is not null and b.n90 >= s.max_contacts_90_days) freq
    from base b cross join s
  )
  select j.id,
    j.email_eligible and not (coalesce(j.email_cool, false) or coalesce(j.any_cool, false)),
    j.sms_eligible and not (coalesce(j.sms_cool, false) or coalesce(j.any_cool, false)),
    (not j.email_eligible and not j.sms_eligible) or coalesce(j.safety, false) or coalesce(j.declined, false) or coalesce(j.later, false)
      or j.has_appt or j.uncertain or j.freq or coalesce(j.complaint, false) or j.conflict,
    coalesce(j.question, false) or j.dup or coalesce(j.followups_stopped, false),
    (select coalesce(jsonb_agg(x), '[]') from (select jsonb_build_object('code', code, 'level', lvl, 'detail', detail) x from (values
      (not j.email_eligible and not j.sms_eligible, 'not_eligible', 'block', 'Not eligible (or suppressed) for email and SMS marketing.'),
      (coalesce(j.complaint, false), 'unresolved_complaint', 'block', 'Has an unresolved complaint.'),
      (coalesce(j.safety, false), 'safety', 'block', 'A possible safety emergency was reported.'),
      (coalesce(j.declined, false), 'declined_recently', 'block', 'Declined in the last 180 days.'),
      (coalesce(j.later, false), 'asked_for_later', 'block', 'Asked to be contacted later (within the last 90 days).'),
      (j.has_appt, 'upcoming_appointment', 'block', 'Already has an upcoming appointment.'),
      (j.uncertain, 'uncertain_send', 'block', 'A recent text has an uncertain outcome.'),
      (j.freq, 'frequency_limit', 'block', 'Contact frequency limit reached.'),
      (j.conflict, 'campaign_conflict', 'block', 'Already in another prepared campaign.'),
      (coalesce(j.email_cool, false), 'email_cooldown', 'channel', format('Emailed in the last %s days.', j.email_cooldown_days)),
      (coalesce(j.sms_cool, false), 'sms_cooldown', 'channel', format('Texted in the last %s days.', j.sms_cooldown_days)),
      (coalesce(j.any_cool, false), 'recent_contact', 'channel', format('Contacted on any channel in the last %s days.', j.cross_channel_cooldown_days)),
      (coalesce(j.question, false), 'unanswered_question', 'review', 'Has an unanswered question.'),
      (j.dup, 'possible_duplicate', 'review', 'Shares an email or mobile with another customer record.'),
      (coalesce(j.followups_stopped, false), 'followups_stopped', 'review', 'Follow-ups are stopped for this customer.')
    ) v(hit, code, lvl, detail) where hit) z)
  from judged j;
$$;

/** One customer's protections (for screens and server checks). */
create function public.nrr_contact_check(p_contact_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare c record; p record;
begin
  select id, client_id into c from public.nrr_contacts where id = p_contact_id;
  if c.id is null or not nrr_private.can_view_client(c.client_id) then raise exception 'Customer not found' using errcode = 'P0002'; end if;
  select * into p from nrr_private.contact_protections(c.client_id, c.id);
  return jsonb_build_object('allowed', p.email_ok or p.sms_ok, 'blocked', p.blocked, 'review', p.review,
    'channels', jsonb_build_object('email', p.email_ok, 'sms', p.sms_ok), 'reasons', p.reasons);
end;
$$;

/** SMS send boundary: frequency limits and cooldowns (only when the client has configured limits). */
create function nrr_private.sms_message_protection() returns trigger language plpgsql security definer set search_path = '' as $$
declare s public.nrr_intel_settings; n30 int; n90 int; sim boolean;
begin
  select * into s from public.nrr_intel_settings where client_id = new.client_id;
  if s.client_id is null or (s.max_contacts_30_days is null and s.max_contacts_90_days is null) then return new; end if;
  select simulation into sim from public.nrr_sms_batches where id = new.batch_id;
  if sim then return new; end if;
  select count(*) filter (where m.created_at > now() - interval '30 days'), count(*) into n30, n90
  from public.nrr_sms_messages m join public.nrr_sms_batches b on b.id = m.batch_id and not b.simulation
  where m.contact_id = new.contact_id and m.status not in ('rejected', 'failed', 'queued') and m.created_at > now() - interval '90 days';
  if (s.max_contacts_30_days is not null and n30 >= s.max_contacts_30_days) or (s.max_contacts_90_days is not null and n90 >= s.max_contacts_90_days) then
    raise exception 'A recipient has reached the contact frequency limit for this client' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
create trigger nrr_sms_messages_protection before insert on public.nrr_sms_messages for each row execute function nrr_private.sms_message_protection();

-- -----------------------------------------------------------------------------
-- Per-customer service history (evidence) and facts
-- -----------------------------------------------------------------------------
/** Which approved, active catalogue services each customer has had, when, and from what evidence. */
create function nrr_private.contact_services(p_client uuid)
returns table (contact_id uuid, service_id uuid, last_date date, first_date date, times int, evidence text)
language sql stable security definer set search_path = '' set jit = off as $$
  with cat as (select * from public.nrr_service_catalogue where client_id = p_client and active and approved_at is not null),
  ev as (
    select j.contact_id, lower(j.service_category) txt, j.completed_on d, 'completed_job' src from public.nrr_jobs j
      where j.client_id = p_client and j.contact_id is not null and j.completed_on is not null and j.stage not in ('cancelled', 'lost')
    union all
    select k.id, lower(k.previous_service), k.last_purchase_date, 'customer_record' from public.nrr_contacts k where k.client_id = p_client and k.previous_service is not null
    union all
    select k.id, lower(k.last_completed_service), k.last_service_date, 'customer_record' from public.nrr_contacts k where k.client_id = p_client and k.last_completed_service is not null
  ),
  m as (
    select ev.contact_id, cat.id service_id, ev.d, ev.src from ev join cat on ev.txt = lower(cat.name)
      or exists (select 1 from unnest(cat.match_terms) t where ev.txt like '%' || lower(t) || '%')
  )
  select m.contact_id, m.service_id, max(m.d), min(m.d), count(*)::int,
    case when bool_or(m.src = 'completed_job') then 'completed_job' else 'customer_record' end
  from m group by 1, 2;
$$;

/** Facts per customer used by segments, profiles and the audit (one row each). */
create function nrr_private.contact_facts(p_client uuid, p_contact uuid default null)
returns table (contact_id uuid, facts jsonb)
language sql stable security definer set search_path = '' set jit = off as $$
  with s as (select * from nrr_private.intel_settings(p_client)),
  c as (select * from public.nrr_contacts k where k.client_id = p_client and (p_contact is null or k.id = p_contact)),
  cs as (select x.*, sc.name, sc.category from nrr_private.contact_services(p_client) x join public.nrr_service_catalogue sc on sc.id = x.service_id
         where p_contact is null or x.contact_id = p_contact),
  jobs as (select j.contact_id, count(*) filter (where j.completed_on is not null) completed, max(j.completed_on) last_job,
             bool_or(j.stage in ('job_booked', 'appointment_arranged') ) booked_job
           from public.nrr_jobs j join c on c.id = j.contact_id group by 1),
  pay as (select p.client_id, j.contact_id, sum(p.amount_pence) filter (where nrr_private.payment_recognised(p.id)) confirmed, max(p.received_on) last_paid
          from public.nrr_payments p join public.nrr_jobs j on j.id = p.job_id join c on c.id = j.contact_id group by 1, 2),
  rep as (select r.contact_id, count(*) n, max(coalesce(r.received_at, r.created_at)) last_reply, bool_or(r.category = 'interested') interested
          from public.nrr_replies r join c on c.id = r.contact_id where r.archived_at is null group by 1),
  q as (select qq.contact_id, array_agg(distinct qq.status) statuses, sum(coalesce(qq.revised_amount_pence, qq.amount_pence)) filter (where qq.status = 'outstanding') outstanding_value
        from public.nrr_quotations qq join c on c.id = qq.contact_id group by 1),
  appt as (select k.contact_id from public.nrr_capacity_claims k join public.nrr_capacity_slots sl on sl.id = k.slot_id join c on c.id = k.contact_id
           where k.status in ('held', 'confirmed') and sl.slot_date >= nrr_private.london_today() group by 1),
  opp as (select o.contact_id, array_agg(distinct o.type) types, max(o.priority) top, bool_or(o.type = 'cross_sell') cross_sell
          from public.nrr_opportunities o join c on c.id = o.contact_id where o.stage not in ('dismissed', 'expired', 'lost', 'paid') group by 1),
  prot as (select * from nrr_private.contact_protections(p_client, p_contact)),
  svc as (select contact_id, array_agg(distinct lower(name)) names, array_agg(distinct lower(category)) cats, max(last_date) last_service from cs group by 1),
  intel as (select ci.contact_id, ci.tags from public.nrr_contact_intel ci join c on c.id = ci.contact_id),
  camp as (select sm.contact_id, count(distinct cp.id) n from public.nrr_segment_members sm join c on c.id = sm.contact_id
           join public.nrr_campaigns cp on cp.segment_id = sm.segment_id and cp.send_status = 'sent' where sm.excluded_at is null group by 1)
  select c.id, jsonb_build_object(
    'name_present', (c.first_name is not null or c.last_name is not null),
    'postcode', c.postcode, 'postcode_outward', nrr_private.outward(c.postcode),
    'value_pence', c.historical_value_pence,
    'confirmed_revenue_pence', coalesce(pay.confirmed, 0),
    'last_activity', nullif(greatest(c.last_purchase_date, c.last_service_date, jobs.last_job, pay.last_paid, '0001-01-01'::date), '0001-01-01'::date),
    'dormancy_months', nrr_private.months_between(nullif(greatest(c.last_purchase_date, c.last_service_date, jobs.last_job, pay.last_paid, '0001-01-01'::date), '0001-01-01'::date), nrr_private.london_today()),
    'last_service_months', nrr_private.months_between(svc.last_service, nrr_private.london_today()),
    'next_service_days', case when c.next_service_due is null then null else c.next_service_due - nrr_private.london_today() end,
    'categories', coalesce(to_jsonb(svc.cats), '[]'), 'purchased_services', coalesce(to_jsonb(svc.names), '[]'),
    'completed_jobs', coalesce(jobs.completed, 0),
    'quotation_statuses', coalesce(to_jsonb(q.statuses), '[]'), 'quotation_value_pence', q.outstanding_value,
    'replied', coalesce(rep.n, 0) > 0, 'interested', coalesce(rep.interested, false),
    'last_reply_days', case when rep.last_reply is null then null else (now()::date - rep.last_reply::date) end,
    'has_upcoming_booking', appt.contact_id is not null,
    'opportunity_types', coalesce(to_jsonb(opp.types), '[]'), 'opportunity_score', opp.top, 'cross_sell_suitable', coalesce(opp.cross_sell, false),
    -- "Allowed now": the channel passes AND nothing blocks contact altogether.
    'email_eligible', prot.email_ok and not prot.blocked, 'sms_eligible', prot.sms_ok and not prot.blocked, 'contact_blocked', prot.blocked,
    'tags', coalesce(to_jsonb(intel.tags), '[]'),
    'campaigns_received', coalesce(camp.n, 0),
    'protection_codes', (select coalesce(jsonb_agg(r ->> 'code'), '[]') from jsonb_array_elements(prot.reasons) r),
    'high_value', c.historical_value_pence is not null and c.historical_value_pence >= (select high_value_pence from s)
  )
  from c left join jobs on jobs.contact_id = c.id left join pay on pay.contact_id = c.id left join rep on rep.contact_id = c.id
  left join q on q.contact_id = c.id left join appt on appt.contact_id = c.id left join opp on opp.contact_id = c.id
  left join prot on prot.contact_id = c.id left join svc on svc.contact_id = c.id left join intel on intel.contact_id = c.id
  left join camp on camp.contact_id = c.id;
$$;

-- -----------------------------------------------------------------------------
-- Priority scoring (explainable)
-- -----------------------------------------------------------------------------
/**
 * Weighted average of the components that apply (each 0..1). Components that
 * don't apply (null) are left out of both numerator and denominator, so a
 * quote isn't penalised for having no "capacity" factor.
 */
create function nrr_private.opportunity_priority(p_weights jsonb, p_components jsonb)
returns jsonb language plpgsql immutable set search_path = '' as $$
declare k text; v numeric; w numeric; tot numeric := 0; wsum numeric := 0; reasons jsonb := '[]';
begin
  for k, v in select key, (value #>> '{}')::numeric from jsonb_each(p_components) where jsonb_typeof(value) = 'number' loop
    w := coalesce((p_weights ->> k)::numeric, 0);
    if w <= 0 then continue; end if;
    v := greatest(0, least(1, v));
    tot := tot + w * v; wsum := wsum + w;
  end loop;
  for k, v in select key, (value #>> '{}')::numeric from jsonb_each(p_components) where jsonb_typeof(value) = 'number' loop
    w := coalesce((p_weights ->> k)::numeric, 0);
    if w <= 0 then continue; end if;
    reasons := reasons || jsonb_build_object('factor', k, 'points', round(100 * w * greatest(0, least(1, v)) / wsum), 'max', round(100 * w / wsum));
  end loop;
  return jsonb_build_object('priority', case when wsum = 0 then 0 else round(100 * tot / wsum)::int end, 'reasons', reasons);
end;
$$;

-- -----------------------------------------------------------------------------
-- Candidate generation (deterministic, evidence only)
-- -----------------------------------------------------------------------------
create function nrr_private.opportunity_candidates(p_client uuid, p_contacts uuid[] default null)
returns table (type text, identity_key text, contact_id uuid, service_id uuid, service_label text, quotation_id uuid, slot_id uuid, reply_id uuid,
               value_pence bigint, value_basis text, components jsonb, evidence_quality text, confidence text, missing text[], rationale text,
               window_from date, window_to date)
language plpgsql volatile security definer set search_path = '' set jit = off set client_min_messages = warning as $$
declare s public.nrr_intel_settings; today date := nrr_private.london_today(); next_month int;
begin
  s := nrr_private.intel_settings(p_client);
  next_month := extract(month from today + 31)::int;
  -- Working sets are materialised and analysed first: estimates for set-returning
  -- functions are fixed guesses, which produced very poor join plans at 10,000 customers.
  create temporary table if not exists nrr_oc_c (id uuid primary key, outw text, completeness numeric, historical_value_pence bigint, last_completed_service text,
    next_service_due date, last_purchase_date date, last_service_date date) on commit drop;
  create temporary table if not exists nrr_oc_cs (contact_id uuid, service_id uuid, last_date date, first_date date, times int, evidence text) on commit drop;
  truncate pg_temp.nrr_oc_c, pg_temp.nrr_oc_cs;
  insert into pg_temp.nrr_oc_c
  select k.id, nrr_private.outward(k.postcode),
    ((case when k.first_name is not null or k.last_name is not null then 1 else 0 end) + (case when k.postcode is not null then 1 else 0 end)
     + (case when k.email is not null or k.mobile_e164 is not null then 1 else 0 end) + (case when k.last_purchase_date is not null then 1 else 0 end))::numeric / 4,
    k.historical_value_pence, k.last_completed_service, k.next_service_due, k.last_purchase_date, k.last_service_date
  from public.nrr_contacts k where k.client_id = p_client and (p_contacts is null or k.id = any(p_contacts));
  insert into pg_temp.nrr_oc_cs select x.* from nrr_private.contact_services(p_client) x where exists (select 1 from pg_temp.nrr_oc_c c where c.id = x.contact_id);
  analyze pg_temp.nrr_oc_c;
  analyze pg_temp.nrr_oc_cs;
  return query
  with c as (select * from pg_temp.nrr_oc_c),
  cat as (select * from public.nrr_service_catalogue where client_id = p_client and active and approved_at is not null),
  cs as (select * from pg_temp.nrr_oc_cs),
  jobs as (select j.contact_id, count(*) filter (where j.completed_on is not null) n, max(j.completed_on) last_d, min(j.completed_on) first_d,
             avg(coalesce(j.invoiced_value_pence, j.accepted_value_pence)) filter (where j.completed_on is not null) avg_v
           from public.nrr_jobs j join c on c.id = j.contact_id where j.stage not in ('cancelled', 'lost') group by 1),
  openjob as (select j.contact_id, lower(coalesce(j.service_category, '')) svc from public.nrr_jobs j join c on c.id = j.contact_id
              where j.completed_on is null and j.stage not in ('cancelled', 'lost', 'paid', 'refunded')),
  booked as (select k.contact_id, lower(sl.service_category) svc from public.nrr_capacity_claims k join public.nrr_capacity_slots sl on sl.id = k.slot_id
             join c on c.id = k.contact_id where k.status in ('held', 'confirmed') and sl.slot_date >= today),
  spare as (select lower(sl.service_category) svc from public.nrr_capacity_slots sl where sl.client_id = p_client and sl.status = 'open'
            and sl.slot_date between today and today + 14 group by 1),
  rep as (select r.contact_id, max(coalesce(r.received_at, r.created_at)) last_r, bool_or(r.category = 'interested') interested
          from public.nrr_replies r join c on c.id = r.contact_id where r.archived_at is null group by 1),
  act as (select c.id, nullif(greatest(c.last_purchase_date, c.last_service_date, jobs.last_d, '0001-01-01'::date), '0001-01-01'::date) last_act
          from c left join jobs on jobs.contact_id = c.id),
  -- Same service due next (from interval, or the customer's own next_service_due)
  due as (
    select c.id cid, cat.id sid, cat.name, cs.last_date, cs.evidence,
      coalesce(case when cat.repeat_interval_months is not null and cs.last_date is not null then (cs.last_date + make_interval(months => cat.repeat_interval_months))::date end,
               case when c.last_completed_service is not null and lower(c.last_completed_service) = lower(cat.name) then c.next_service_due end) due_on,
      cat.reminder_window_days win, cat.price_min_pence pmin, cat.price_max_pence pmax, cat.service_areas, c.outw, c.completeness, c.historical_value_pence hv
    from c join cs on cs.contact_id = c.id join cat on cat.id = cs.service_id
    where (cat.repeat_interval_months is not null or c.next_service_due is not null)
      and (cs.last_date is null or cs.last_date <= today - cat.min_reactivation_delay_days)
  ),
  due_ok as (
    select d.* from due d
    where d.due_on is not null and d.due_on <= today + d.win
      and not exists (select 1 from booked b where b.contact_id = d.cid and (b.svc = lower(d.name) or b.svc like '%' || split_part(lower(d.name), ' ', 1) || '%'))
      and not exists (select 1 from openjob o where o.contact_id = d.cid and (o.svc = lower(d.name)))
  ),
  dorm as (
    select c.id cid, a.last_act, nrr_private.months_between(a.last_act, today) m, c.historical_value_pence hv, c.outw, c.completeness, jobs.avg_v
    from c join act a on a.id = c.id left join jobs on jobs.contact_id = c.id
    where a.last_act is not null and nrr_private.months_between(a.last_act, today) >= s.emerging_dormant_months
  ),
  rpt as (
    select c.id cid, jobs.n, jobs.last_d, ((jobs.last_d - jobs.first_d)::numeric / greatest(jobs.n - 1, 1)) gap, jobs.avg_v, c.completeness
    from c join jobs on jobs.contact_id = c.id where jobs.n >= 2 and jobs.last_d > jobs.first_d
  ),
  xs as (
    select c.id cid, r.id rid, r.target_service_id tid, t.name tname, src.name sname, cs.last_date src_date, cs.evidence, r.weight, r.rationale,
      t.price_min_pence pmin, t.price_max_pence pmax, c.outw, c.completeness, r.service_areas, r.seasons, r.min_months, r.max_months
    from c join cs on cs.contact_id = c.id
    join public.nrr_cross_sell_rules r on r.client_id = p_client and r.active and r.approved_at is not null and r.source_service_id = cs.service_id
    join cat src on src.id = r.source_service_id join cat t on t.id = r.target_service_id
    where (r.required_evidence = 'either' or r.required_evidence = cs.evidence)
      and nrr_private.months_between(cs.last_date, today) >= r.min_months
      and (r.max_months is null or nrr_private.months_between(cs.last_date, today) <= r.max_months)
      and (not r.exclude_if_owned or not exists (select 1 from cs o where o.contact_id = c.id and o.service_id = r.target_service_id))
      and not exists (select 1 from cs o join cat oc on oc.id = o.service_id where o.contact_id = c.id and r.target_service_id = any(oc.incompatible_service_ids))
      and (cardinality(r.seasons) = 0 or extract(month from today)::int = any(r.seasons) or next_month = any(r.seasons))
      and (cardinality(r.service_areas) = 0 or coalesce(nrr_private.in_areas(c.outw, r.service_areas), false))
      and (cardinality(t.service_areas) = 0 or coalesce(nrr_private.in_areas(c.outw, t.service_areas), false))
      and not exists (select 1 from booked b where b.contact_id = c.id and b.svc = lower(t.name))
      -- Minimum gap between cross-selling approaches to the same customer.
      and not exists (select 1 from public.nrr_opportunities po where po.client_id = p_client and po.contact_id = c.id and po.type = 'cross_sell'
        and po.identity_key <> 'xsell:' || c.id || ':' || r.target_service_id
        and po.stage in ('contacted', 'replied', 'qualified', 'handed_over', 'quoted', 'booked', 'completed', 'paid', 'dismissed', 'lost')
        and po.stage_changed_at > now() - make_interval(days => r.min_days_between))
  )
  -- Upcoming / overdue service
  select case when d.due_on < today then 'service_overdue' else 'service_due' end, 'svc:' || d.cid || ':' || d.sid || ':' || to_char(d.due_on, 'YYYY-MM'), d.cid, d.sid, d.name, null::uuid, null::uuid, null::uuid,
    case when d.pmin is not null and d.pmax is not null then (d.pmin + d.pmax) / 2 else coalesce(d.pmin, d.pmax) end,
    case when d.pmin is null and d.pmax is null then null else 'Typical price from the service catalogue' end,
    jsonb_build_object('urgency', case when d.due_on < today then least(1, 0.6 + (today - d.due_on)::numeric / 180) else 0.5 * (1 - (d.due_on - today)::numeric / greatest(d.win, 1)) end,
      'historical_value', case when d.hv is null then null else least(1, d.hv::numeric / s.high_value_pence) end,
      'geography', case when nrr_private.in_areas(d.outw, d.service_areas) is null then null when nrr_private.in_areas(d.outw, d.service_areas) then 1 else 0 end,
      'capacity', case when exists (select 1 from spare where spare.svc = lower(d.name)) then 1 else 0 end, 'completeness', d.completeness,
      'recorded_value', case when d.pmin is null and d.pmax is null then null else least(1, coalesce((d.pmin + d.pmax) / 2, d.pmin, d.pmax)::numeric / s.high_value_pence) end),
    case when d.evidence = 'completed_job' then 'strong' else 'moderate' end, case when d.evidence = 'completed_job' then 'high' else 'medium' end,
    array_remove(array[case when d.hv is null then 'historical value' end, case when d.outw is null then 'postcode' end], null),
    format('%s last recorded %s; due %s.', d.name, to_char(d.last_date, 'DD Mon YYYY'), to_char(d.due_on, 'DD Mon YYYY')),
    greatest(today, d.due_on - d.win), greatest(d.due_on + 60, today + 30)
  from due_ok d
  union all
  -- Dormancy (one per customer; high value supersedes)
  select case when d.hv is not null and d.hv >= s.high_value_pence then 'high_value_dormant' when d.m >= s.long_dormant_months then 'dormant_long' else 'dormant_emerging' end,
    'dorm:' || d.cid || ':' || d.last_act, d.cid, null::uuid, null::text, null::uuid, null::uuid, null::uuid,
    round(d.avg_v)::bigint, case when d.avg_v is null then null else 'Average of this customer''s completed jobs' end,
    jsonb_build_object('urgency', least(1, d.m::numeric / (s.long_dormant_months * 2)), 'historical_value', case when d.hv is null then null else least(1, d.hv::numeric / s.high_value_pence) end,
      'recorded_value', case when d.avg_v is null then null else least(1, d.avg_v / s.high_value_pence) end, 'completeness', d.completeness),
    case when d.avg_v is not null then 'strong' else 'moderate' end, 'medium',
    array_remove(array[case when d.hv is null then 'historical value' end, case when d.avg_v is null then 'job values' end], null),
    format('No recorded activity since %s (%s months).', to_char(d.last_act, 'DD Mon YYYY'), d.m), today, today + 90
  from dorm d
  union all
  -- Repeat business from the customer's own purchase frequency
  select 'repeat_business', 'repeat:' || r.cid || ':' || r.last_d, r.cid, null::uuid, null::text, null::uuid, null::uuid, null::uuid,
    round(r.avg_v)::bigint, case when r.avg_v is null then null else 'Average of this customer''s completed jobs' end,
    jsonb_build_object('timing', least(1, (today - r.last_d)::numeric / greatest(r.gap, 1)), 'recorded_value', case when r.avg_v is null then null else least(1, r.avg_v / s.high_value_pence) end, 'completeness', r.completeness),
    'strong', case when r.n >= 3 then 'high' else 'medium' end, '{}'::text[],
    format('%s completed jobs, about every %s days; last on %s.', r.n, round(r.gap), to_char(r.last_d, 'DD Mon YYYY')), today, today + 60
  from rpt r where (today - r.last_d) >= r.gap * 0.9 and not exists (select 1 from dorm where dorm.cid = r.cid)
  union all
  -- Interest that didn't turn into work
  select 'unconverted_interest', 'interest:' || c.id || ':' || rep.last_r::date, c.id, null::uuid, null::text, null::uuid, null::uuid, null::uuid, null::bigint, null::text,
    jsonb_build_object('engagement', 1, 'urgency', least(1, (today - rep.last_r::date)::numeric / 90), 'completeness', c.completeness),
    'moderate', 'medium', array['value'], format('Showed interest on %s with no job or booking since.', to_char(rep.last_r, 'DD Mon YYYY')), today, today + 30
  from c join rep on rep.contact_id = c.id
  where rep.interested and rep.last_r < now() - interval '30 days' and rep.last_r > now() - interval '365 days'
    and not exists (select 1 from public.nrr_jobs j where j.contact_id = c.id and j.created_at > rep.last_r)
    and not exists (select 1 from booked b where b.contact_id = c.id)
  union all
  -- Seasonal: the customer had this service before in its season, and the season is starting
  select 'seasonal', 'season:' || c.id || ':' || cat.id || ':' || extract(year from today), c.id, cat.id, cat.name, null::uuid, null::uuid, null::uuid,
    case when cat.price_min_pence is not null and cat.price_max_pence is not null then (cat.price_min_pence + cat.price_max_pence) / 2 else coalesce(cat.price_min_pence, cat.price_max_pence) end,
    case when cat.price_min_pence is null and cat.price_max_pence is null then null else 'Typical price from the service catalogue' end,
    jsonb_build_object('timing', 0.8, 'completeness', c.completeness, 'historical_value', case when c.historical_value_pence is null then null else least(1, c.historical_value_pence::numeric / s.high_value_pence) end,
      'recorded_value', case when cat.price_min_pence is null and cat.price_max_pence is null then null else least(1, coalesce((cat.price_min_pence + cat.price_max_pence) / 2, cat.price_min_pence, cat.price_max_pence)::numeric / s.high_value_pence) end),
    'moderate', 'medium', '{}'::text[],
    format('Had %s in %s; the season starts now.', cat.name, to_char(cs.last_date, 'Mon YYYY')), today, today + 45
  from c join cs on cs.contact_id = c.id join cat on cat.id = cs.service_id
  where cardinality(cat.seasons) > 0 and next_month = any(cat.seasons) and extract(month from cs.last_date)::int = any(cat.seasons)
    and cs.last_date < today - greatest(180, cat.min_reactivation_delay_days) and cat.repeat_interval_months is null
    and not exists (select 1 from booked b where b.contact_id = c.id and b.svc = lower(cat.name))
  union all
  -- Cross-selling (approved rules only)
  select 'cross_sell', 'xsell:' || x.cid || ':' || x.tid, x.cid, x.tid, x.tname, null::uuid, null::uuid, null::uuid,
    case when x.pmin is not null and x.pmax is not null then (x.pmin + x.pmax) / 2 else coalesce(x.pmin, x.pmax) end,
    case when x.pmin is null and x.pmax is null then null else 'Typical price from the service catalogue' end,
    jsonb_build_object('timing', 0.8, 'engagement', x.weight::numeric / 100, 'geography', case when nrr_private.in_areas(x.outw, x.service_areas) then 1 end, 'completeness', x.completeness,
      'recorded_value', case when x.pmin is null and x.pmax is null then null else least(1, coalesce((x.pmin + x.pmax) / 2, x.pmin, x.pmax)::numeric / s.high_value_pence) end),
    case when x.evidence = 'completed_job' then 'strong' else 'moderate' end, case when x.evidence = 'completed_job' then 'medium' else 'low' end, '{}'::text[],
    format('Had %s (%s). %s', x.sname, to_char(x.src_date, 'Mon YYYY'), x.rationale), today, today + 60
  from xs x
  union all
  -- Quotations: recoverable and price-review
  select case when q.price_review_required and q.price_reviewed_at is null or (q.expires_on is not null and q.expires_on < today) then 'expired_quote_review' else 'lost_quote' end,
    'quote:' || q.id, q.contact_id, null::uuid, q.service_category, q.id, null::uuid, null::uuid,
    coalesce(q.revised_amount_pence, q.amount_pence), case when coalesce(q.revised_amount_pence, q.amount_pence) is null then null else 'Quoted amount (not revenue)' end,
    jsonb_build_object('quote_age', case when q.issued_on is null then null else least(1, (today - q.issued_on)::numeric / 120) end,
      'recorded_value', case when coalesce(q.revised_amount_pence, q.amount_pence) is null then null else least(1, coalesce(q.revised_amount_pence, q.amount_pence)::numeric / s.high_value_pence) end,
      'engagement', case when q.score is null then null else q.score::numeric / 100 end),
    'strong', 'high', array_remove(array[case when q.amount_pence is null then 'quoted value' end, case when q.contact_id is null then 'customer' end], null),
    format('Quotation %s is %s.', q.reference, replace(q.recovery_stage, '_', ' ')), today, coalesce(q.expires_on, today + 30)
  from public.nrr_quotations q
  where q.client_id = p_client and q.status = 'outstanding' and q.recovery_stage in ('imported', 'awaiting_review', 'eligible', 'price_review_required')
    and (p_contacts is null or q.contact_id = any(p_contacts))
  union all
  -- Spare appointments (no customer: a capacity opportunity)
  select 'spare_capacity', 'slot:' || sl.id, null::uuid, null::uuid, sl.service_category, null::uuid, sl.id, null::uuid,
    case when sl.estimated_value_pence is null then null else sl.estimated_value_pence * nrr_private.capacity_remaining(sl.id) end,
    case when sl.estimated_value_pence is null then null else 'Estimated value per job × free places (capacity, not revenue)' end,
    jsonb_build_object('urgency', 1 - least(1, (sl.slot_date - today)::numeric / 14), 'capacity', 1,
      'recorded_value', case when sl.estimated_value_pence is null then null else least(1, (sl.estimated_value_pence * nrr_private.capacity_remaining(sl.id))::numeric / s.high_value_pence) end),
    'strong', 'high', '{}'::text[], format('%s free place(s) on %s.', nrr_private.capacity_remaining(sl.id), to_char(sl.slot_date, 'DD Mon')), today, sl.slot_date
  from public.nrr_capacity_slots sl
  where sl.client_id = p_client and sl.status = 'open' and sl.slot_date between today and today + 14 and nrr_private.capacity_remaining(sl.id) > 0
    and p_contacts is null
  union all
  -- Cancelled or missed appointments with no new booking
  select 'cancelled_appointment', 'cancel:' || k.id, k.contact_id, null::uuid, sl.service_category, null::uuid, sl.id, null::uuid,
    sl.estimated_value_pence, case when sl.estimated_value_pence is null then null else 'Estimated value per job (capacity)' end,
    jsonb_build_object('urgency', 1 - least(1, (today - sl.slot_date)::numeric / 60), 'engagement', 0.6),
    'strong', 'medium', '{}'::text[], format('Appointment on %s was %s.', to_char(sl.slot_date, 'DD Mon'), replace(k.status, '_', '-')), today, today + 21
  from public.nrr_capacity_claims k join public.nrr_capacity_slots sl on sl.id = k.slot_id
  where k.client_id = p_client and k.status in ('cancelled', 'no_show') and sl.slot_date > today - 60
    and (p_contacts is null or k.contact_id = any(p_contacts))
    and not exists (select 1 from public.nrr_capacity_claims n where n.contact_id = k.contact_id and n.status in ('held', 'confirmed') and n.created_at > k.updated_at)
  union all
  -- Leads: stalled, unconverted enquiries, later contact, missed follow-ups
  select x.t, x.t || ':' || x.rid, x.contact_id, null::uuid, null::text, null::uuid, null::uuid, x.rid, null::bigint, null::text,
    jsonb_build_object('engagement', x.eng, 'urgency', x.urg), 'moderate', 'medium', array['value'], x.why, today, today + 14
  from (
    select 'stalled_lead' t, r.id rid, r.contact_id, 1.0 eng, least(1, (now()::date - r.created_at::date)::numeric / 30) urg,
      format('Qualified lead from %s not yet passed on.', to_char(r.created_at, 'DD Mon')) why
    from public.nrr_replies r where r.client_id = p_client and r.archived_at is null and r.qualification_status = 'qualified'
      and r.handover_status in ('not_ready', 'ready') and r.created_at < now() - interval '7 days' and (p_contacts is null or r.contact_id = any(p_contacts))
    union all
    select 'unconverted_enquiry', o.reply_id, o.contact_id, 0.8, least(1, (now()::date - coalesce(o.last_update_at, o.handed_over_at)::date)::numeric / 60),
      format('Passed to the client on %s; last update "%s".', to_char(o.handed_over_at, 'DD Mon'), replace(o.status, '_', ' '))
    from public.nrr_lead_outcomes o where o.client_id = p_client and o.status in ('customer_contacted', 'quote_provided', 'appointment_arranged')
      and coalesce(o.last_update_at, o.handed_over_at) < now() - interval '21 days' and o.job_id is null and (p_contacts is null or o.contact_id = any(p_contacts))
    union all
    select 'later_contact', r.id, r.contact_id, 0.7, case when coalesce(r.received_at, r.created_at) < now() - interval '90 days' then 1 else 0.3 end,
      format('Asked to be contacted later (%s).', to_char(coalesce(r.received_at, r.created_at), 'DD Mon YYYY'))
    from public.nrr_replies r where r.client_id = p_client and r.archived_at is null and r.classification = 'interested_later'
      and coalesce(r.received_at, r.created_at) < now() - interval '75 days' and (p_contacts is null or r.contact_id = any(p_contacts))
    union all
    select 'missed_followup', r.id, r.contact_id, 0.8, least(1, (today - r.follow_up_due)::numeric / 14),
      format('Follow-up was due on %s.', to_char(r.follow_up_due, 'DD Mon'))
    from public.nrr_replies r where r.client_id = p_client and r.archived_at is null and r.follow_up_required and r.follow_up_due < today
      and r.conversation_stage not in ('closed', 'won', 'lost') and (p_contacts is null or r.contact_id = any(p_contacts))
  ) x;
end;
$$;

create function nrr_private.opportunity_category(p_type text) returns text language sql immutable as $$
  select case when p_type = 'cross_sell' then 'cross_sell' when p_type in ('lost_quote', 'expired_quote_review') then 'quotation'
              when p_type in ('spare_capacity', 'cancelled_appointment') then 'capacity'
              when p_type in ('stalled_lead', 'unconverted_enquiry', 'later_contact', 'missed_followup') then 'lead' else 'reactivation' end;
$$;

-- -----------------------------------------------------------------------------
-- Outcomes from authoritative records
-- -----------------------------------------------------------------------------
create function nrr_private.opportunity_stage_rank(p_stage text) returns int language sql immutable as $$
  select coalesce(array_position(array['new','under_review','approved','scheduled','draft_created','contacted','replied','qualified','handed_over','quoted','booked','completed','paid'], p_stage), 0);
$$;

create function nrr_private.greatest_stage(a text, b text) returns text language sql immutable as $$
  select case when nrr_private.opportunity_stage_rank(b) > nrr_private.opportunity_stage_rank(a) then b else a end;
$$;

/** Move opportunities forward from linked campaigns, replies, quotes, bookings, jobs and verified payments. */
create function nrr_private.refresh_opportunity_outcomes(p_client uuid) returns int language plpgsql volatile security definer set search_path = '' set jit = off as $$
declare o record; v_new text; v_rev bigint; v_last timestamptz; n int := 0;
begin
  perform set_config('nrr.opportunity_move', 'on', true);
  for o in select * from public.nrr_opportunities where client_id = p_client and contact_id is not null
           and stage in ('approved', 'scheduled', 'draft_created', 'contacted', 'replied', 'qualified', 'handed_over', 'quoted', 'booked', 'completed') loop
    v_new := o.stage;
    -- Contacted: the linked campaign was sent, or a real text was accepted.
    if (o.campaign_id is not null and exists (select 1 from public.nrr_campaigns c where c.id = o.campaign_id and c.send_status = 'sent'))
       or (o.sms_campaign_id is not null and exists (select 1 from public.nrr_sms_messages m join public.nrr_sms_batches b on b.id = m.batch_id and not b.simulation
            where m.sms_campaign_id = o.sms_campaign_id and m.contact_id = o.contact_id and m.status in ('accepted', 'sent', 'delivered'))) then
      v_new := 'contacted';
    end if;
    if v_new <> o.stage or nrr_private.opportunity_stage_rank(o.stage) >= 6 then
      if exists (select 1 from public.nrr_replies r where r.contact_id = o.contact_id and r.created_at > o.first_detected_at and r.archived_at is null) then v_new := 'replied'; end if;
      if exists (select 1 from public.nrr_replies r where r.contact_id = o.contact_id and r.created_at > o.first_detected_at and r.qualification_status = 'qualified') then v_new := 'qualified'; end if;
      if exists (select 1 from public.nrr_replies r where r.contact_id = o.contact_id and r.created_at > o.first_detected_at and r.handover_status = 'handed_over') then v_new := 'handed_over'; end if;
    end if;
    if exists (select 1 from public.nrr_quotations q where q.contact_id = o.contact_id and q.created_at > o.first_detected_at) then v_new := nrr_private.greatest_stage(v_new, 'quoted'); end if;
    if exists (select 1 from public.nrr_capacity_claims k where k.contact_id = o.contact_id and k.status in ('confirmed', 'completed') and k.created_at > o.first_detected_at) then v_new := nrr_private.greatest_stage(v_new, 'booked'); end if;
    if exists (select 1 from public.nrr_jobs j where j.contact_id = o.contact_id and j.created_at > o.first_detected_at and j.completed_on is not null) then v_new := nrr_private.greatest_stage(v_new, 'completed'); end if;
    select coalesce(sum(p.amount_pence), 0), max(p.created_at) into v_rev, v_last from public.nrr_payments p join public.nrr_jobs j on j.id = p.job_id
      where j.contact_id = o.contact_id and j.created_at > o.first_detected_at and nrr_private.payment_recognised(p.id);
    if v_rev > 0 then v_new := 'paid'; end if;
    if nrr_private.opportunity_stage_rank(v_new) > nrr_private.opportunity_stage_rank(o.stage) or v_rev <> o.confirmed_revenue_pence then
      update public.nrr_opportunities set stage = case when nrr_private.opportunity_stage_rank(v_new) > nrr_private.opportunity_stage_rank(o.stage) then v_new else stage end,
        confirmed_revenue_pence = v_rev where id = o.id;
      if nrr_private.opportunity_stage_rank(v_new) > nrr_private.opportunity_stage_rank(o.stage) then
        insert into public.nrr_opportunity_events (opportunity_id, client_id, kind, from_stage, to_stage, note) values (o.id, o.client_id, 'outcome', o.stage, v_new, 'From linked records');
        n := n + 1;
      end if;
    end if;
  end loop;
  perform set_config('nrr.opportunity_move', 'off', true);
  return n;
end;
$$;

/**
 * Confirmed revenue per opportunity, without double counting: each paying job
 * (recognised payments only — verified, attributed, not disputed) is credited to
 * exactly one opportunity of that customer that was found before the job existed
 * (the one linked to a campaign first, then highest priority).
 */
create function nrr_private.allocate_opportunity_revenue(p_client uuid) returns void language plpgsql volatile security definer set search_path = '' set jit = off as $$
begin
  perform set_config('nrr.opportunity_move', 'on', true);
  with pj as (
    select j.id job_id, j.contact_id, j.created_at, sum(p.amount_pence) amt
    from public.nrr_jobs j join public.nrr_payments p on p.job_id = j.id
    where j.client_id = p_client and j.contact_id is not null and nrr_private.payment_recognised(p.id)
    group by 1, 2, 3
  ),
  alloc as (
    select distinct on (pj.job_id) pj.job_id, o.id opp_id, pj.amt
    from pj join public.nrr_opportunities o on o.client_id = p_client and o.contact_id = pj.contact_id and o.first_detected_at < pj.created_at
      and o.stage not in ('dismissed', 'expired', 'new', 'under_review', 'snoozed')
    order by pj.job_id, (o.campaign_id is not null or o.sms_campaign_id is not null) desc, o.priority desc, o.id
  ),
  tot as (select opp_id, sum(amt)::bigint amt from alloc group by 1)
  update public.nrr_opportunities o set confirmed_revenue_pence = coalesce(t.amt, 0)
  from (select o2.id, tot.amt from public.nrr_opportunities o2 left join tot on tot.opp_id = o2.id where o2.client_id = p_client) t
  where o.id = t.id and o.confirmed_revenue_pence is distinct from coalesce(t.amt, 0);
  perform set_config('nrr.opportunity_move', 'off', true);
end;
$$;

-- -----------------------------------------------------------------------------
-- Scanner (native; resumable per client; never sends)
-- -----------------------------------------------------------------------------
create function nrr_private.scan_types() returns text[] language sql immutable set search_path = '' as $$
  select array['service_due', 'service_overdue', 'dormant_emerging', 'dormant_long', 'high_value_dormant', 'repeat_business',
    'unconverted_interest', 'seasonal', 'cross_sell', 'lost_quote', 'expired_quote_review', 'spare_capacity',
    'cancelled_appointment', 'stalled_lead', 'unconverted_enquiry', 'later_contact', 'missed_followup'];
$$;

/** Start a scan for one client (or every client, admin only). Returns the scan and the clients to process. */
create function public.nrr_start_opportunity_scan(p_client_id uuid, p_kind text default 'full', p_types text[] default '{}')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_scan public.nrr_opportunity_scans; v_clients uuid[]; v_existing public.nrr_opportunity_scans;
begin
  if p_kind not in ('full', 'incremental') then raise exception 'Choose a full or incremental scan' using errcode = '22023'; end if;
  if p_types is null then p_types := '{}'; end if;
  if not (p_types <@ nrr_private.scan_types()) then raise exception 'Unknown opportunity type' using errcode = '22023'; end if;
  if p_client_id is null then
    if not nrr_private.is_admin() then raise exception 'Only an owner or admin can scan every client' using errcode = '42501'; end if;
    select coalesce(array_agg(id order by business_name), '{}') into v_clients from public.nrr_clients where status <> 'archived';
  else
    if not nrr_private.can_manage_client(p_client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
    v_clients := array[p_client_id];
  end if;
  -- Stale runs (no progress for 15 minutes) are closed so they can't block new scans.
  update public.nrr_opportunity_scans set status = 'failed', error = 'Stopped without finishing', finished_at = now()
  where status = 'running' and started_at < now() - interval '15 minutes';
  -- A scan already running for the same scope is reused, not duplicated.
  select * into v_existing from public.nrr_opportunity_scans
  where status = 'running' and client_id is not distinct from p_client_id and kind = p_kind and types = p_types order by started_at desc limit 1;
  if v_existing.id is not null then
    return jsonb_build_object('scan_id', v_existing.id, 'clients', to_jsonb(array(select x from unnest(v_clients) x where not x = any(v_existing.clients_done))),
      'already_running', true);
  end if;
  insert into public.nrr_opportunity_scans (client_id, kind, types, triggered_by, clients_total, started_by)
  values (p_client_id, p_kind, p_types, 'manual', cardinality(v_clients), auth.uid()) returning * into v_scan;
  return jsonb_build_object('scan_id', v_scan.id, 'clients', to_jsonb(v_clients), 'already_running', false);
end;
$$;

create function nrr_private.scan_client(p_scan_id uuid, p_client uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' set jit = off set client_min_messages = warning as $$
declare
  v_scan public.nrr_opportunity_scans; s public.nrr_intel_settings; v_today date := nrr_private.london_today();
  v_contacts uuid[]; v_since timestamptz; v_kind text; n_analysed int; n_cand int; n_new int := 0; n_upd int := 0; n_exp int := 0;
  v_warn jsonb := '[]'; t0 timestamptz := clock_timestamp();
begin
  select * into v_scan from public.nrr_opportunity_scans where id = p_scan_id for update;
  if v_scan.id is null or v_scan.status <> 'running' then raise exception 'This scan is not running' using errcode = 'P0001'; end if;
  if v_scan.client_id is not null and v_scan.client_id <> p_client then raise exception 'Client is not part of this scan' using errcode = '22023'; end if;
  if p_client = any(v_scan.clients_done) then return jsonb_build_object('client_id', p_client, 'skipped', 'already_done'); end if;
  -- One scan per client at a time: a concurrent scan for the same client is skipped, not duplicated.
  if not pg_try_advisory_xact_lock(hashtext('nrr_opportunity_scan'), hashtext(p_client::text)) then
    update public.nrr_opportunity_scans set warnings = warnings || jsonb_build_object('client_id', p_client, 'code', 'busy', 'detail', 'Another scan for this client was running; skipped.'),
      clients_done = clients_done || p_client where id = p_scan_id;
    return jsonb_build_object('client_id', p_client, 'skipped', 'busy');
  end if;
  s := nrr_private.intel_settings(p_client);
  v_kind := v_scan.kind;
  if v_kind = 'incremental' then
    select max(sc.started_at) into v_since from public.nrr_opportunity_scans sc
    where (sc.client_id = p_client or (sc.client_id is null and p_client = any(sc.clients_done))) and sc.status in ('succeeded', 'partial') and sc.id <> p_scan_id
      and sc.kind = 'full';
    if v_since is null then
      v_kind := 'full';
      v_warn := v_warn || jsonb_build_object('client_id', p_client, 'code', 'no_full_scan', 'detail', 'No earlier full scan; ran a full scan instead.');
    else
      select coalesce(array_agg(distinct x), '{}') into v_contacts from (
        select id x from public.nrr_contacts where client_id = p_client and greatest(created_at, updated_at) >= v_since
        union all select contact_id from public.nrr_jobs where client_id = p_client and updated_at >= v_since and contact_id is not null
        union all select contact_id from public.nrr_replies where client_id = p_client and updated_at >= v_since and contact_id is not null
        union all select contact_id from public.nrr_quotations where client_id = p_client and updated_at >= v_since and contact_id is not null
        union all select contact_id from public.nrr_capacity_claims where client_id = p_client and updated_at >= v_since and contact_id is not null
        union all select contact_id from public.nrr_contact_intel where client_id = p_client and updated_at >= v_since
      ) z where x is not null;
    end if;
  end if;
  if not exists (select 1 from public.nrr_service_catalogue where client_id = p_client and active and approved_at is not null) then
    v_warn := v_warn || jsonb_build_object('client_id', p_client, 'code', 'no_services', 'detail', 'No approved, active services: service reminders, seasonal and cross-selling checks found nothing.');
  end if;
  select count(*) into n_analysed from public.nrr_contacts where client_id = p_client and (v_contacts is null or id = any(v_contacts));
  if (select count(*) from public.nrr_contacts k where k.client_id = p_client and k.last_purchase_date is null and k.last_service_date is null
      and not exists (select 1 from public.nrr_jobs j where j.contact_id = k.id and j.completed_on is not null)) > 0 then
    v_warn := v_warn || jsonb_build_object('client_id', p_client, 'code', 'no_history', 'detail',
      (select count(*) from public.nrr_contacts k where k.client_id = p_client and k.last_purchase_date is null and k.last_service_date is null
        and not exists (select 1 from public.nrr_jobs j where j.contact_id = k.id and j.completed_on is not null)) || ' customer(s) have no purchase or service history and are not treated as dormant.');
  end if;

  create temporary table if not exists pg_temp.nrr_scan_cand (like public.nrr_opportunities including defaults) on commit drop;
  truncate pg_temp.nrr_scan_cand;
  insert into pg_temp.nrr_scan_cand (id, client_id, contact_id, identity_key, type, category, service_id, service_label, quotation_id, slot_id, reply_id,
    priority, priority_reasons, evidence_quality, confidence, missing_data, rationale, estimated_value_pence, value_basis, window_from, window_to, last_seen_scan_id)
  select gen_random_uuid(), p_client, x.contact_id, x.identity_key, x.type, nrr_private.opportunity_category(x.type), x.service_id, left(x.service_label, 160), x.quotation_id, x.slot_id, x.reply_id,
    (x.pr ->> 'priority')::int, x.pr -> 'reasons', x.evidence_quality, x.confidence, coalesce(x.missing, '{}'), left(x.rationale, 1000), x.value_pence, x.value_basis,
    x.window_from, x.window_to, p_scan_id
  from (
    select distinct on (c.identity_key) c.*, nrr_private.opportunity_priority(s.score_weights, c.components) pr
    from nrr_private.opportunity_candidates(p_client, v_contacts) c
    where cardinality(v_scan.types) = 0 or c.type = any(v_scan.types)
    order by c.identity_key, (nrr_private.opportunity_priority(s.score_weights, c.components) ->> 'priority')::int desc
  ) x;
  get diagnostics n_cand = row_count;

  perform set_config('nrr.opportunity_move', 'on', true);
  with up as (
    insert into public.nrr_opportunities as o (client_id, contact_id, identity_key, type, category, service_id, service_label, quotation_id, slot_id, reply_id,
      priority, priority_reasons, evidence_quality, confidence, missing_data, rationale, estimated_value_pence, value_basis, window_from, window_to, last_seen_scan_id)
    select client_id, contact_id, identity_key, type, category, service_id, service_label, quotation_id, slot_id, reply_id,
      priority, priority_reasons, evidence_quality, confidence, missing_data, rationale, estimated_value_pence, value_basis, window_from, window_to, last_seen_scan_id
    from pg_temp.nrr_scan_cand
    on conflict (client_id, identity_key) do update set
      type = excluded.type, category = excluded.category, service_id = excluded.service_id, service_label = excluded.service_label,
      priority = excluded.priority, priority_reasons = excluded.priority_reasons, evidence_quality = excluded.evidence_quality, confidence = excluded.confidence,
      missing_data = excluded.missing_data, rationale = excluded.rationale, estimated_value_pence = excluded.estimated_value_pence, value_basis = excluded.value_basis,
      window_from = excluded.window_from, window_to = excluded.window_to, last_detected_at = now(), last_seen_scan_id = excluded.last_seen_scan_id,
      -- Expired or due-to-wake rows come back as new; dismissed, lost and finished rows are respected (see WHERE).
      stage = case when o.stage = 'expired' or (o.stage = 'snoozed' and o.snoozed_until <= v_today) then 'new' else o.stage end,
      snoozed_until = case when o.stage = 'snoozed' and o.snoozed_until <= v_today then null else o.snoozed_until end
    where o.stage not in ('dismissed', 'lost', 'paid', 'completed')
    returning (xmax = 0) inserted, o.id, o.stage
  )
  select count(*) filter (where inserted), count(*) filter (where not inserted) into n_new, n_upd from up;

  insert into public.nrr_opportunity_events (opportunity_id, client_id, kind, to_stage, details)
  select o.id, p_client, 'detected', 'new', jsonb_build_object('scan_id', p_scan_id, 'priority', o.priority)
  from public.nrr_opportunities o where o.client_id = p_client and o.last_seen_scan_id = p_scan_id and o.first_detected_at >= t0;

  -- Open work no longer supported by evidence expires (only within what this scan covered).
  with ex as (
    update public.nrr_opportunities o set stage = 'expired', snoozed_until = null
    where o.client_id = p_client and (o.stage in ('new', 'under_review') or (o.stage = 'snoozed' and o.snoozed_until <= v_today))
      and o.last_seen_scan_id is distinct from p_scan_id
      and (cardinality(v_scan.types) = 0 or o.type = any(v_scan.types))
      and (v_contacts is null or o.contact_id = any(v_contacts))
    returning o.id, o.client_id
  ), ev as (
    insert into public.nrr_opportunity_events (opportunity_id, client_id, kind, from_stage, to_stage, note, details)
    select id, client_id, 'expired', 'new', 'expired', 'No longer supported by current records.', jsonb_build_object('scan_id', p_scan_id) from ex
  )
  select count(*) into n_exp from ex;

  -- Contact protections, per channel, on every open opportunity of the client.
  update public.nrr_opportunities o set eligible_channels = jsonb_build_object('email', p.email_ok, 'sms', p.sms_ok), blocked_reasons = p.reasons, contact_blocked = p.blocked
  from nrr_private.contact_protections(p_client) p
  where o.client_id = p_client and o.contact_id = p.contact_id and o.stage not in ('dismissed', 'expired', 'lost', 'paid', 'completed')
    and (o.eligible_channels, o.blocked_reasons, o.contact_blocked) is distinct from (jsonb_build_object('email', p.email_ok, 'sms', p.sms_ok), p.reasons, p.blocked);

  -- Primary and secondary opportunity per customer (one campaign focus at a time).
  with r as (
    select o.id, case when o.stage in ('new', 'under_review', 'approved', 'scheduled', 'draft_created', 'snoozed') then
      row_number() over (partition by o.contact_id, (o.stage in ('new', 'under_review', 'approved', 'scheduled', 'draft_created', 'snoozed'))
                         order by (o.stage = 'snoozed'), o.priority desc, o.estimated_value_pence desc nulls last, o.id) end rk
    from public.nrr_opportunities o where o.client_id = p_client and o.contact_id is not null
  )
  update public.nrr_opportunities o set contact_rank = r.rk, is_primary = coalesce(r.rk = 1, false)
  from r where r.id = o.id and (o.contact_rank is distinct from r.rk or o.is_primary is distinct from coalesce(r.rk = 1, false));
  perform set_config('nrr.opportunity_move', 'off', true);

  perform nrr_private.refresh_opportunity_outcomes(p_client);
  perform nrr_private.allocate_opportunity_revenue(p_client);

  update public.nrr_opportunity_scans set clients_done = clients_done || p_client, analysed = analysed + n_analysed, discovered = discovered + n_new,
    updated = updated + n_upd, excluded = excluded + greatest(n_cand - n_new - n_upd, 0), expired = expired + n_exp, warnings = warnings || v_warn
  where id = p_scan_id;
  return jsonb_build_object('client_id', p_client, 'kind', v_kind, 'analysed', n_analysed, 'candidates', n_cand, 'discovered', n_new, 'updated', n_upd,
    'excluded', greatest(n_cand - n_new - n_upd, 0), 'expired', n_exp, 'warnings', v_warn, 'ms', (extract(epoch from clock_timestamp() - t0) * 1000)::int);
end;
$$;

/** Process one client of a scan (resumable: each call is its own transaction). */
create function public.nrr_run_opportunity_scan_client(p_scan_id uuid, p_client_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_scan public.nrr_opportunity_scans;
begin
  select * into v_scan from public.nrr_opportunity_scans where id = p_scan_id;
  if v_scan.id is null then raise exception 'Scan not found' using errcode = 'P0002'; end if;
  if not nrr_private.can_manage_client(p_client_id) or (v_scan.client_id is null and not nrr_private.is_admin()) then
    raise exception 'Not permitted for this client' using errcode = '42501';
  end if;
  return nrr_private.scan_client(p_scan_id, p_client_id);
end;
$$;

create function nrr_private.finish_scan(p_scan_id uuid, p_error text default null) returns public.nrr_opportunity_scans
language plpgsql volatile security definer set search_path = '' as $$
declare v public.nrr_opportunity_scans;
begin
  update public.nrr_opportunity_scans set
    status = case when p_error is not null then 'failed' when cardinality(clients_done) >= clients_total then
                    case when exists (select 1 from jsonb_array_elements(warnings) w where w ->> 'code' = 'busy') then 'partial' else 'succeeded' end
                  else 'partial' end,
    error = left(p_error, 1000), finished_at = now(), duration_ms = (extract(epoch from now() - started_at) * 1000)::int
  where id = p_scan_id and status = 'running' returning * into v;
  if v.id is null then select * into v from public.nrr_opportunity_scans where id = p_scan_id; end if;
  return v;
end;
$$;

create function public.nrr_finish_opportunity_scan(p_scan_id uuid, p_error text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_scan public.nrr_opportunity_scans;
begin
  select * into v_scan from public.nrr_opportunity_scans where id = p_scan_id;
  if v_scan.id is null then raise exception 'Scan not found' using errcode = 'P0002'; end if;
  if (v_scan.client_id is null and not nrr_private.is_admin()) or (v_scan.client_id is not null and not nrr_private.can_manage_client(v_scan.client_id)) then
    raise exception 'Not permitted' using errcode = '42501';
  end if;
  return to_jsonb(nrr_private.finish_scan(p_scan_id, p_error));
end;
$$;

/** Whole scan in one call (one client). Larger scans use start / run per client / finish. */
create function public.nrr_run_opportunity_scan(p_client_id uuid, p_kind text default 'full', p_types text[] default '{}')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v jsonb; c uuid; r jsonb; res jsonb := '[]';
begin
  if p_client_id is null then raise exception 'Choose a client' using errcode = '22023'; end if;
  v := public.nrr_start_opportunity_scan(p_client_id, p_kind, p_types);
  for c in select (jsonb_array_elements_text(v -> 'clients'))::uuid loop
    r := nrr_private.scan_client((v ->> 'scan_id')::uuid, c);
    res := res || r;
  end loop;
  return jsonb_build_object('scan', to_jsonb(nrr_private.finish_scan((v ->> 'scan_id')::uuid)), 'clients', res);
end;
$$;

/**
 * Scheduled daily scan (08:00 Europe/London; DST follows the time zone).
 * DISABLED: runs only when nrr_scan_schedule.enabled AND the client's
 * daily_scan_enabled are both true. No pg_cron job is created by this migration.
 */
create function nrr_private.run_scheduled_scans() returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare sch public.nrr_scan_schedule; v_local timestamp := now() at time zone 'Europe/London'; c uuid; v_scan uuid; n int := 0;
begin
  select * into sch from public.nrr_scan_schedule where id = 1 for update;
  if not sch.enabled then return jsonb_build_object('ran', false, 'reason', 'disabled'); end if;
  if v_local::time < sch.local_time then return jsonb_build_object('ran', false, 'reason', 'too_early'); end if;
  if sch.last_run_on is not null and sch.last_run_on >= v_local::date then return jsonb_build_object('ran', false, 'reason', 'already_ran_today'); end if;
  update public.nrr_scan_schedule set last_run_on = v_local::date where id = 1;
  for c in select s.client_id from public.nrr_intel_settings s join public.nrr_clients k on k.id = s.client_id where s.daily_scan_enabled and k.status <> 'archived' loop
    insert into public.nrr_opportunity_scans (client_id, kind, triggered_by, clients_total) values (c, 'incremental', 'schedule', 1) returning id into v_scan;
    perform nrr_private.scan_client(v_scan, c);
    perform nrr_private.finish_scan(v_scan);
    n := n + 1;
  end loop;
  return jsonb_build_object('ran', true, 'clients', n, 'local_date', v_local::date);
end;
$$;

-- -----------------------------------------------------------------------------
-- Opportunity actions (approval grants no send authority)
-- -----------------------------------------------------------------------------
create function nrr_private.opportunity_transition_ok(p_from text, p_to text) returns boolean language sql immutable set search_path = '' as $$
  select case p_from
    when 'new' then p_to in ('under_review', 'approved', 'dismissed', 'snoozed')
    when 'under_review' then p_to in ('new', 'approved', 'dismissed', 'snoozed')
    when 'approved' then p_to in ('under_review', 'scheduled', 'dismissed', 'snoozed')
    when 'scheduled' then p_to in ('approved', 'dismissed', 'snoozed')
    when 'draft_created' then p_to in ('approved', 'dismissed', 'lost')
    when 'snoozed' then p_to in ('new', 'under_review', 'dismissed')
    when 'expired' then p_to in ('under_review', 'dismissed')
    when 'dismissed' then p_to in ('under_review')
    when 'contacted' then p_to in ('lost')
    when 'replied' then p_to in ('lost')
    when 'qualified' then p_to in ('lost')
    when 'handed_over' then p_to in ('lost')
    when 'quoted' then p_to in ('lost')
    when 'booked' then p_to in ('lost')
    else false end;
$$;

create function public.nrr_opportunity_move(p_ids uuid[], p_to text, p_note text default null, p_snooze_until date default null, p_dismissal_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare o record; p record; moved int := 0; refused jsonb := '[]';
begin
  if p_ids is null or cardinality(p_ids) = 0 or cardinality(p_ids) > 500 then raise exception 'Select 1 to 500 opportunities' using errcode = '22023'; end if;
  if p_to = 'snoozed' and (p_snooze_until is null or p_snooze_until <= nrr_private.london_today() or p_snooze_until > nrr_private.london_today() + 366) then
    raise exception 'Choose a snooze date within the next year' using errcode = '22023';
  end if;
  if p_to = 'dismissed' and coalesce(btrim(p_dismissal_reason), '') = '' then raise exception 'Give a reason for dismissing' using errcode = '22023'; end if;
  if p_to = 'lost' and coalesce(btrim(p_note), '') = '' then raise exception 'Say why it was lost' using errcode = '22023'; end if;
  perform set_config('nrr.opportunity_move', 'on', true);
  for o in select * from public.nrr_opportunities where id = any(p_ids) order by id for update loop
    if not nrr_private.can_manage_client(o.client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
    if not nrr_private.opportunity_transition_ok(o.stage, p_to) then
      refused := refused || jsonb_build_object('id', o.id, 'reason', format('Can''t move from %s to %s', replace(o.stage, '_', ' '), replace(p_to, '_', ' ')));
      continue;
    end if;
    if p_to in ('approved', 'scheduled') and o.contact_id is not null then
      select * into p from nrr_private.contact_protections(o.client_id, o.contact_id);
      if p.blocked then
        refused := refused || jsonb_build_object('id', o.id, 'reason', 'Contact protections block this customer', 'details', p.reasons);
        continue;
      end if;
    end if;
    update public.nrr_opportunities set stage = p_to,
      snoozed_until = case when p_to = 'snoozed' then p_snooze_until else null end,
      dismissal_reason = case when p_to = 'dismissed' then left(btrim(p_dismissal_reason), 500) else null end
    where id = o.id;
    insert into public.nrr_opportunity_events (opportunity_id, client_id, kind, from_stage, to_stage, note, details, actor_id)
    values (o.id, o.client_id, 'stage', o.stage, p_to, left(coalesce(nullif(btrim(p_note), ''), p_dismissal_reason), 1000),
      case when p_to = 'snoozed' then jsonb_build_object('until', p_snooze_until) else '{}'::jsonb end, auth.uid());
    perform nrr_private.audit(o.client_id, 'opportunity', o.id::text, 'opportunity_' || p_to, format('Opportunity moved from %s to %s.', o.stage, p_to), '{}'::jsonb);
    moved := moved + 1;
  end loop;
  perform set_config('nrr.opportunity_move', 'off', true);
  return jsonb_build_object('moved', moved, 'refused', refused, 'send_authority', false);
end;
$$;

/** Assignment, next action and notes (not stage, value or priority). */
create function public.nrr_opportunity_update(p_ids uuid[], p_assign boolean default false, p_assigned_to uuid default null,
  p_next_action text default null, p_next_action_on date default null, p_note text default null)
returns int language plpgsql volatile security definer set search_path = '' as $$
declare o record; n int := 0;
begin
  if p_ids is null or cardinality(p_ids) = 0 or cardinality(p_ids) > 500 then raise exception 'Select 1 to 500 opportunities' using errcode = '22023'; end if;
  for o in select * from public.nrr_opportunities where id = any(p_ids) order by id for update loop
    if not nrr_private.can_manage_client(o.client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
    if p_assign and p_assigned_to is not null and not exists (
      select 1 from public.nrr_staff s where s.user_id = p_assigned_to and s.is_active
        and (s.role in ('owner', 'admin') or exists (select 1 from public.nrr_client_access a where a.user_id = s.user_id and a.client_id = o.client_id))) then
      raise exception 'That person can''t see this client' using errcode = '22023';
    end if;
    update public.nrr_opportunities set
      assigned_to = case when p_assign then p_assigned_to else assigned_to end,
      next_action = case when p_next_action is not null then nullif(left(btrim(p_next_action), 300), '') else next_action end,
      next_action_on = case when p_next_action is not null then p_next_action_on else next_action_on end
    where id = o.id;
    if p_assign then
      insert into public.nrr_opportunity_events (opportunity_id, client_id, kind, details, actor_id) values (o.id, o.client_id, 'assigned', jsonb_build_object('to', p_assigned_to), auth.uid());
    end if;
    if coalesce(btrim(p_note), '') <> '' then
      insert into public.nrr_opportunity_events (opportunity_id, client_id, kind, note, actor_id) values (o.id, o.client_id, 'note', left(btrim(p_note), 1000), auth.uid());
    end if;
    n := n + 1;
  end loop;
  return n;
end;
$$;

/**
 * Turn approved opportunities into DRAFT campaigns (email and/or SMS). One
 * entry per customer; contact protections are rechecked now and again at the
 * existing send boundary. Nothing is sent or scheduled.
 */
create function public.nrr_opportunity_create_draft(p_client_id uuid, p_ids uuid[], p_channel text, p_name text,
  p_email_subject text, p_email_body text, p_sms_body text)
returns jsonb language plpgsql volatile security definer set search_path = '' set jit = off as $$
declare o record; p record; seg uuid; email_id uuid; sms_id uuid; included uuid[] := '{}'; contacts uuid[] := '{}'; excluded jsonb := '[]';
begin
  if not nrr_private.can_manage_client(p_client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
  if p_channel not in ('email', 'sms', 'both') then raise exception 'Choose email, SMS or both' using errcode = '22023'; end if;
  if p_ids is null or cardinality(p_ids) = 0 or cardinality(p_ids) > 2000 then raise exception 'Select 1 to 2,000 opportunities' using errcode = '22023'; end if;
  if coalesce(btrim(p_name), '') = '' then raise exception 'Name the campaign' using errcode = '22023'; end if;
  for o in select * from public.nrr_opportunities where client_id = p_client_id and id = any(p_ids) order by priority desc, id for update loop
    if o.contact_id is null then
      excluded := excluded || jsonb_build_object('id', o.id, 'reason', 'No customer (capacity opportunity)'); continue;
    end if;
    if o.stage <> 'approved' then
      excluded := excluded || jsonb_build_object('id', o.id, 'reason', 'Approve it first (stage: ' || replace(o.stage, '_', ' ') || ')'); continue;
    end if;
    if o.contact_id = any(contacts) then
      excluded := excluded || jsonb_build_object('id', o.id, 'reason', 'Customer already included through another opportunity'); continue;
    end if;
    select * into p from nrr_private.contact_protections(p_client_id, o.contact_id);
    if p.blocked or (p_channel = 'email' and not p.email_ok) or (p_channel = 'sms' and not p.sms_ok) or (p_channel = 'both' and not (p.email_ok or p.sms_ok)) then
      excluded := excluded || jsonb_build_object('id', o.id, 'reason', 'Contact protections', 'details', p.reasons); continue;
    end if;
    included := included || o.id; contacts := contacts || o.contact_id;
  end loop;
  if cardinality(included) = 0 then return jsonb_build_object('created', false, 'included', 0, 'excluded', excluded); end if;
  insert into public.nrr_segments (client_id, name, description, kind, rule, created_by)
  values (p_client_id, left('Opportunities: ' || btrim(p_name), 66) || ' ' || to_char(now() at time zone 'Europe/London', 'DD/MM HH24:MI'),
    'Customers from approved opportunities (Customer Intelligence). Eligibility is rechecked before any send.', 'membership',
    jsonb_build_object('source', 'opportunities', 'opportunity_ids', to_jsonb(included)), auth.uid())
  returning id into seg;
  insert into public.nrr_segment_members (segment_id, client_id, contact_id, matched_values)
  select seg, p_client_id, x, '{"opportunity"}' from unnest(contacts) x;
  if p_channel in ('email', 'both') then
    if coalesce(btrim(p_email_body), '') = '' then raise exception 'Write the email' using errcode = 'P0001'; end if;
    insert into public.nrr_campaigns (client_id, name, target_segment, campaign_goal, subject, email_body, segment_id, created_by)
    values (p_client_id, left(p_name, 200), 'Customer Intelligence opportunities', 'Act on approved opportunities', left(coalesce(p_email_subject, ''), 200), left(p_email_body, 10000), seg, auth.uid())
    returning id into email_id;
  end if;
  if p_channel in ('sms', 'both') then
    if coalesce(btrim(p_sms_body), '') = '' then raise exception 'Write the text message' using errcode = 'P0001'; end if;
    insert into public.nrr_sms_campaigns (client_id, campaign_id, segment_id, name, body, created_by)
    values (p_client_id, email_id, seg, left(p_name, 200), left(p_sms_body, 1000), auth.uid()) returning id into sms_id;
  end if;
  perform set_config('nrr.opportunity_move', 'on', true);
  update public.nrr_opportunities set stage = 'draft_created', campaign_id = email_id, sms_campaign_id = sms_id where id = any(included);
  insert into public.nrr_opportunity_events (opportunity_id, client_id, kind, from_stage, to_stage, note, details, actor_id)
  select x, p_client_id, 'draft', 'approved', 'draft_created', 'Draft campaign created (nothing sent).', jsonb_build_object('email_campaign_id', email_id, 'sms_campaign_id', sms_id, 'segment_id', seg), auth.uid()
  from unnest(included) x;
  perform set_config('nrr.opportunity_move', 'off', true);
  perform nrr_private.audit(p_client_id, 'opportunity', null, 'opportunity_draft', format('Draft campaign for %s opportunities.', cardinality(included)), jsonb_build_object('segment_id', seg));
  return jsonb_build_object('created', true, 'segment_id', seg, 'email_campaign_id', email_id, 'sms_campaign_id', sms_id,
    'included', cardinality(included), 'customers', cardinality(contacts), 'excluded', excluded, 'send_authority', false);
end;
$$;

-- -----------------------------------------------------------------------------
-- Settings, catalogue approval, customer notes
-- -----------------------------------------------------------------------------
create function public.nrr_intel_settings_save(p_client_id uuid, p jsonb)
returns public.nrr_intel_settings language plpgsql volatile security definer set search_path = '' as $$
declare cur public.nrr_intel_settings; w jsonb; k text;
begin
  if not nrr_private.can_manage_client(p_client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
  cur := nrr_private.intel_settings(p_client_id);
  if p ? 'daily_scan_enabled' and (p ->> 'daily_scan_enabled')::boolean is distinct from cur.daily_scan_enabled and not nrr_private.is_admin() then
    raise exception 'Only an owner or admin can change the daily scan' using errcode = '42501';
  end if;
  w := coalesce(p -> 'score_weights', cur.score_weights);
  for k in select jsonb_object_keys(w) loop
    if not (nrr_private.default_opportunity_weights() ? k) or jsonb_typeof(w -> k) <> 'number' or (w ->> k)::numeric < 0 or (w ->> k)::numeric > 100 then
      raise exception 'Weights must be numbers from 0 to 100 for known factors' using errcode = '22023';
    end if;
  end loop;
  insert into public.nrr_intel_settings as t (client_id, emerging_dormant_months, long_dormant_months, high_value_pence, service_due_window_days,
    email_cooldown_days, sms_cooldown_days, cross_channel_cooldown_days, max_contacts_30_days, max_contacts_90_days, score_weights, daily_scan_enabled, updated_by)
  values (p_client_id,
    coalesce((p ->> 'emerging_dormant_months')::int, cur.emerging_dormant_months), coalesce((p ->> 'long_dormant_months')::int, cur.long_dormant_months),
    coalesce((p ->> 'high_value_pence')::bigint, cur.high_value_pence), coalesce((p ->> 'service_due_window_days')::int, cur.service_due_window_days),
    coalesce((p ->> 'email_cooldown_days')::int, cur.email_cooldown_days), coalesce((p ->> 'sms_cooldown_days')::int, cur.sms_cooldown_days),
    coalesce((p ->> 'cross_channel_cooldown_days')::int, cur.cross_channel_cooldown_days),
    case when p ? 'max_contacts_30_days' then (p ->> 'max_contacts_30_days')::int else cur.max_contacts_30_days end,
    case when p ? 'max_contacts_90_days' then (p ->> 'max_contacts_90_days')::int else cur.max_contacts_90_days end,
    w, coalesce((p ->> 'daily_scan_enabled')::boolean, cur.daily_scan_enabled), auth.uid())
  on conflict (client_id) do update set emerging_dormant_months = excluded.emerging_dormant_months, long_dormant_months = excluded.long_dormant_months,
    high_value_pence = excluded.high_value_pence, service_due_window_days = excluded.service_due_window_days, email_cooldown_days = excluded.email_cooldown_days,
    sms_cooldown_days = excluded.sms_cooldown_days, cross_channel_cooldown_days = excluded.cross_channel_cooldown_days,
    max_contacts_30_days = excluded.max_contacts_30_days, max_contacts_90_days = excluded.max_contacts_90_days, score_weights = excluded.score_weights,
    daily_scan_enabled = excluded.daily_scan_enabled, updated_by = excluded.updated_by, updated_at = now()
  returning * into cur;
  perform nrr_private.audit(p_client_id, 'intel_settings', p_client_id::text, 'intel_settings_saved', 'Customer Intelligence settings saved.', p);
  return cur;
end;
$$;

/** Admin approval of a catalogue service or cross-selling rule (approval is what makes them usable). */
create function public.nrr_intel_approve(p_kind text, p_id uuid, p_approve boolean)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare v_client uuid;
begin
  if not nrr_private.is_admin() then raise exception 'Only an owner or admin can approve' using errcode = '42501'; end if;
  if p_kind = 'service' then
    update public.nrr_service_catalogue set approved_at = case when p_approve then now() end, approved_by = case when p_approve then auth.uid() end,
      active = case when p_approve then active else false end where id = p_id returning client_id into v_client;
  elsif p_kind = 'cross_sell_rule' then
    update public.nrr_cross_sell_rules set approved_at = case when p_approve then now() end, approved_by = case when p_approve then auth.uid() end,
      active = case when p_approve then active else false end where id = p_id returning client_id into v_client;
  else raise exception 'Unknown kind' using errcode = '22023'; end if;
  if v_client is null then raise exception 'Not found' using errcode = 'P0002'; end if;
  perform nrr_private.audit(v_client, p_kind, p_id::text, p_kind || case when p_approve then '_approved' else '_unapproved' end, initcap(replace(p_kind, '_', ' ')) || case when p_approve then ' approved.' else ' approval withdrawn.' end, '{}'::jsonb);
end;
$$;

create function public.nrr_contact_intel_save(p_contact_id uuid, p_tags text[], p_assigned_to uuid, p_next_action text, p_next_action_on date, p_notes text)
returns public.nrr_contact_intel language plpgsql volatile security definer set search_path = '' as $$
declare c record; r public.nrr_contact_intel;
begin
  select id, client_id into c from public.nrr_contacts where id = p_contact_id;
  if c.id is null or not nrr_private.can_manage_client(c.client_id) then raise exception 'Customer not found' using errcode = 'P0002'; end if;
  if p_assigned_to is not null and not exists (select 1 from public.nrr_staff s where s.user_id = p_assigned_to and s.is_active
      and (s.role in ('owner', 'admin') or exists (select 1 from public.nrr_client_access a where a.user_id = s.user_id and a.client_id = c.client_id))) then
    raise exception 'That person can''t see this client' using errcode = '22023';
  end if;
  insert into public.nrr_contact_intel as t (contact_id, client_id, tags, assigned_to, next_action, next_action_on, notes, updated_by)
  values (c.id, c.client_id, coalesce((select array_agg(distinct left(lower(btrim(x)), 40)) from unnest(p_tags) x where btrim(x) <> ''), '{}'),
    p_assigned_to, nullif(left(btrim(p_next_action), 300), ''), p_next_action_on, nullif(left(p_notes, 4000), ''), auth.uid())
  on conflict (contact_id) do update set tags = excluded.tags, assigned_to = excluded.assigned_to, next_action = excluded.next_action,
    next_action_on = excluded.next_action_on, notes = excluded.notes, updated_by = excluded.updated_by, updated_at = now()
  returning * into r;
  return r;
end;
$$;

-- -----------------------------------------------------------------------------
-- Database Opportunity Audit (operational customers)
-- -----------------------------------------------------------------------------
/**
 * Every measure states its denominator. Missing history is reported as
 * "unknown", never as inactive. Health score: weighted 0–100 from
 * contactability 25, eligibility 20, completeness 20, history 15,
 * duplicates 10, freshness 10 (freshness is measured only over customers
 * whose history is known). Null when there are no customers.
 */
create function public.nrr_database_audit(p_client_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' set jit = off as $$
declare s public.nrr_intel_settings; v_res jsonb; today date := nrr_private.london_today();
begin
  if not nrr_private.can_view_client(p_client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
  s := nrr_private.intel_settings(p_client_id);
  with c as (
    select k.*, nrr_private.contact_sms_number(k.mobile_e164, k.phone) num,
      (k.email is not null and k.email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$') email_valid,
      (nrr_private.contact_sms_number(k.mobile_e164, k.phone) is not null) mobile_valid
    from public.nrr_contacts k where k.client_id = p_client_id
  ),
  sup as (select distinct k.id from c k join public.nrr_contact_suppressions x on x.client_id = p_client_id and x.lifted_at is null and (x.email = k.email or x.phone_e164 = k.num)),
  jobs as (select j.contact_id, count(*) filter (where j.completed_on is not null) n, max(j.completed_on) last_d, min(j.completed_on) first_d
           from public.nrr_jobs j where j.client_id = p_client_id and j.contact_id is not null and j.stage not in ('cancelled', 'lost') group by 1),
  f as (
    select c.id, c.email, c.num, c.email_valid, c.mobile_valid, c.postcode, c.historical_value_pence hv,
      (c.first_name is not null or c.last_name is not null) has_name,
      (c.email_valid and c.eligibility_status = 'verified_eligible' and not coalesce(c.opt_out_exercised, false) and sup.id is null) email_ok,
      (c.mobile_valid and c.sms_eligibility_status = 'verified_eligible' and sup.id is null) sms_ok,
      sup.id is not null suppressed, coalesce(c.opt_out_exercised, false) opted_out,
      nullif(greatest(c.last_purchase_date, c.last_service_date, jobs.last_d, '0001-01-01'::date), '0001-01-01'::date) last_act,
      coalesce(jobs.n, 0) jobs_n, jobs.first_d, jobs.last_d
    from c left join sup on sup.id = c.id left join jobs on jobs.contact_id = c.id
  ),
  d as (
    select f.*, nrr_private.months_between(f.last_act, today) m,
      (f.email is not null and count(*) over (partition by lower(f.email)) > 1) or (f.num is not null and count(*) over (partition by f.num) > 1) dup,
      -- A record is a repeat identity when an earlier record shares its email or mobile.
      (f.email is not null and row_number() over (partition by lower(f.email) order by f.id) > 1) or (f.num is not null and row_number() over (partition by f.num order by f.id) > 1) repeat_identity
    from f
  ),
  agg as (
    select count(*) total,
      count(*) filter (where not repeat_identity) unique_identities,
      count(*) filter (where dup) duplicates,
      count(*) filter (where not has_name) missing_name, count(*) filter (where email is null) missing_email,
      count(*) filter (where num is null) missing_mobile, count(*) filter (where postcode is null) missing_postcode,
      count(*) filter (where email is not null and not email_valid) invalid_email,
      count(*) filter (where email_valid) valid_email, count(*) filter (where mobile_valid) valid_mobile,
      count(*) filter (where email_valid and mobile_valid) both_channels, count(*) filter (where not email_valid and not mobile_valid) neither_channel,
      count(*) filter (where email_ok) email_eligible, count(*) filter (where sms_ok) sms_eligible,
      count(*) filter (where email_ok or sms_ok) any_eligible, count(*) filter (where suppressed) suppressed, count(*) filter (where opted_out) opted_out,
      count(*) filter (where hv is not null) value_known, sum(hv) value_total, round(avg(hv)) value_avg,
      count(*) filter (where last_act is not null) history_known,
      count(*) filter (where m < 6) band_0_6, count(*) filter (where m >= 6 and m < 12) band_6_12, count(*) filter (where m >= 12 and m < 24) band_12_24,
      count(*) filter (where m >= 24) band_24_plus, count(*) filter (where last_act is null) band_unknown,
      count(*) filter (where m >= s.emerging_dormant_months) dormant, count(*) filter (where m < s.emerging_dormant_months) active,
      count(*) filter (where m >= s.emerging_dormant_months and hv >= s.high_value_pence) high_value_dormant,
      count(*) filter (where jobs_n >= 2) repeat_customers, count(*) filter (where jobs_n >= 1) job_customers,
      round(avg((last_d - first_d)::numeric / nullif(jobs_n - 1, 0)) filter (where jobs_n >= 2)) avg_gap_days,
      count(*) filter (where m < 12) retained_12m,
      (select round(avg(coalesce(j.invoiced_value_pence, j.accepted_value_pence))) from public.nrr_jobs j where j.client_id = p_client_id and j.completed_on is not null
         and j.stage not in ('cancelled', 'lost') and coalesce(j.invoiced_value_pence, j.accepted_value_pence) is not null) avg_job_value,
      round(100.0 * (count(*) filter (where has_name) + count(*) filter (where postcode is not null) + count(*) filter (where email_valid or mobile_valid) + count(*) filter (where last_act is not null)) / nullif(4 * count(*), 0), 1) completeness_pct
    from d
  ),
  geo as (select coalesce(nrr_private.outward(postcode), 'Unknown') area, count(*) n from d group by 1 order by 2 desc limit 12),
  opp as (select type, count(*) n, sum(estimated_value_pence) v from public.nrr_opportunities
          where client_id = p_client_id and stage in ('new', 'under_review', 'approved', 'scheduled', 'draft_created') group by 1),
  q as (select count(*) n, sum(coalesce(revised_amount_pence, amount_pence)) v, count(*) filter (where amount_pence is null) unknown_value
        from public.nrr_quotations where client_id = p_client_id and status = 'outstanding'),
  comp as (
    select a.*,
      case when a.total = 0 then null else (a.total - a.neither_channel)::numeric / a.total end c_contact,
      case when a.total = 0 then null else a.any_eligible::numeric / a.total end c_elig,
      case when a.total = 0 then null else a.completeness_pct / 100 end c_complete,
      case when a.total = 0 then null else a.history_known::numeric / a.total end c_history,
      case when a.total = 0 then null else 1 - a.duplicates::numeric / a.total end c_dup,
      case when a.history_known = 0 then null else (a.history_known - a.band_24_plus)::numeric / a.history_known end c_fresh
    from agg a
  )
  select jsonb_build_object(
    'generated_at', now(), 'as_of', today,
    'settings', jsonb_build_object('emerging_dormant_months', s.emerging_dormant_months, 'long_dormant_months', s.long_dormant_months, 'high_value_pence', s.high_value_pence),
    'measures', to_jsonb(comp) - 'c_contact' - 'c_elig' - 'c_complete' - 'c_history' - 'c_dup' - 'c_fresh',
    'health', case when comp.total = 0 then jsonb_build_object('score', null, 'components', '[]'::jsonb, 'note', 'No customers yet.') else jsonb_build_object(
      'score', round(25 * comp.c_contact + 20 * comp.c_elig + 20 * comp.c_complete + 15 * comp.c_history + 10 * comp.c_dup + 10 * coalesce(comp.c_fresh, 0))::int,
      'components', jsonb_build_array(
        jsonb_build_object('key', 'contactability', 'weight', 25, 'value', round(comp.c_contact, 3), 'points', round(25 * comp.c_contact, 1), 'denominator', comp.total, 'explain', 'Customers with a valid email or mobile number, out of all customers.'),
        jsonb_build_object('key', 'eligibility', 'weight', 20, 'value', round(comp.c_elig, 3), 'points', round(20 * comp.c_elig, 1), 'denominator', comp.total, 'explain', 'Customers verified as eligible for marketing on at least one channel (not suppressed or opted out), out of all customers.'),
        jsonb_build_object('key', 'completeness', 'weight', 20, 'value', round(comp.c_complete, 3), 'points', round(20 * comp.c_complete, 1), 'denominator', comp.total * 4, 'explain', 'Name, postcode, a contact channel and a last purchase or service date present (four fields per customer).'),
        jsonb_build_object('key', 'history', 'weight', 15, 'value', round(comp.c_history, 3), 'points', round(15 * comp.c_history, 1), 'denominator', comp.total, 'explain', 'Customers with any recorded purchase, service or job date.'),
        jsonb_build_object('key', 'duplicates', 'weight', 10, 'value', round(comp.c_dup, 3), 'points', round(10 * comp.c_dup, 1), 'denominator', comp.total, 'explain', 'Records that do not share an email or mobile with another record.'),
        jsonb_build_object('key', 'freshness', 'weight', 10, 'value', round(comp.c_fresh, 3), 'points', round(10 * coalesce(comp.c_fresh, 0), 1), 'denominator', comp.history_known,
          'explain', format('Customers with known history who were active in the last %s months. Customers with no history are not counted as inactive.', s.long_dormant_months))
      )) end,
    'geography', (select coalesce(jsonb_agg(jsonb_build_object('area', area, 'customers', n)), '[]') from geo),
    'opportunities', (select coalesce(jsonb_object_agg(type, jsonb_build_object('count', n, 'estimated_value_pence', v)), '{}') from opp),
    'quotations', (select jsonb_build_object('outstanding', n, 'value_pence', v, 'unknown_value', unknown_value) from q),
    'improvements', (select coalesce(jsonb_agg(x order by (x ->> 'count')::int desc), '[]') from (
      select jsonb_build_object('key', key, 'count', cnt, 'action', act) x from (values
        ('missing_channel', comp.neither_channel, 'Collect an email or mobile number for customers who have neither.'),
        ('unverified', comp.total - comp.any_eligible - comp.neither_channel, 'Review consent evidence so eligible customers can be marked as verified.'),
        ('missing_history', comp.band_unknown, 'Import last purchase or service dates: without them dormancy and reminders can''t be worked out.'),
        ('missing_postcode', comp.missing_postcode, 'Add postcodes to enable area-based campaigns and service-area checks.'),
        ('duplicates', comp.duplicates, 'Review records that share an email or mobile number.'),
        ('invalid_email', comp.invalid_email, 'Correct email addresses that are not in a valid format.'),
        ('missing_value', comp.total - comp.value_known, 'Record historical spend so high-value customers can be prioritised.')
      ) iv(key, cnt, act) where cnt > 0) z)
  ) into v_res
  from comp;
  return v_res;
end;
$$;

-- -----------------------------------------------------------------------------
-- Dynamic segments: nested AND/OR rules over per-customer facts
-- -----------------------------------------------------------------------------
alter table public.nrr_segments drop constraint nrr_segments_kind_check;
alter table public.nrr_segments add constraint nrr_segments_kind_check check (kind in ('filter', 'membership', 'dynamic'));

-- Dynamic segments keep a member list (recalculated), like membership segments.
do $$
declare src text;
begin
  select pg_get_functiondef('nrr_private.guard_segment_member()'::regprocedure) into src;
  if position('if v_kind is distinct from ''membership'' then' in src) = 0 then raise exception 'guard_segment_member has changed; update this migration'; end if;
  execute replace(src, 'if v_kind is distinct from ''membership'' then', 'if v_kind is null or v_kind not in (''membership'', ''dynamic'') then');
end;
$$;

/** Field → value type for segment rules. */
create function nrr_private.segment_fields() returns jsonb language sql immutable set search_path = '' as $$
  select '{"last_service_months":"number","categories":"array","purchased_services":"array","value_pence":"number","dormancy_months":"number",
           "quotation_statuses":"array","quotation_value_pence":"number","campaigns_received":"number","replied":"boolean","interested":"boolean",
           "last_reply_days":"number","postcode":"text","postcode_outward":"text","next_service_days":"number","has_upcoming_booking":"boolean",
           "opportunity_types":"array","opportunity_score":"number","email_eligible":"boolean","sms_eligible":"boolean","contact_blocked":"boolean",
           "tags":"array","cross_sell_suitable":"boolean","completed_jobs":"number","high_value":"boolean","name_present":"boolean",
           "confirmed_revenue_pence":"number"}'::jsonb;
$$;

create function nrr_private.validate_segment_rule(r jsonb, depth int default 0) returns int language plpgsql immutable set search_path = '' as $$
declare op text := lower(coalesce(r ->> 'op', '')); x jsonb; n int := 0; t text;
begin
  if depth > 4 then raise exception 'Rules can be nested at most 4 levels deep' using errcode = '22023'; end if;
  if jsonb_typeof(r) <> 'object' then raise exception 'Each rule must be an object' using errcode = '22023'; end if;
  if op in ('and', 'or') then
    if jsonb_typeof(r -> 'rules') <> 'array' then raise exception 'A group needs a list of rules' using errcode = '22023'; end if;
    for x in select value from jsonb_array_elements(r -> 'rules') loop n := n + nrr_private.validate_segment_rule(x, depth + 1); end loop;
    if n > 50 then raise exception 'Use at most 50 conditions' using errcode = '22023'; end if;
    return n;
  end if;
  t := nrr_private.segment_fields() ->> (r ->> 'field');
  if t is null then raise exception 'Unknown field: %', coalesce(r ->> 'field', '(none)') using errcode = '22023'; end if;
  if (r ->> 'cmp') not in ('eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains', 'not_contains', 'starts_with', 'in', 'is_null', 'not_null') then
    raise exception 'Unknown comparison: %', coalesce(r ->> 'cmp', '(none)') using errcode = '22023';
  end if;
  if (r ->> 'cmp') in ('gt', 'gte', 'lt', 'lte') and (t <> 'number' or jsonb_typeof(r -> 'value') <> 'number') then
    raise exception 'Use a number with %', r ->> 'field' using errcode = '22023';
  end if;
  if (r ->> 'cmp') = 'in' and jsonb_typeof(r -> 'value') <> 'array' then raise exception 'Give a list of values' using errcode = '22023'; end if;
  return 1;
end;
$$;

/**
 * Does a customer's facts match a rule? Unknown values never match a
 * comparison (only "is unknown" matches them): missing history is not inactivity.
 */
create function nrr_private.segment_rule_match(f jsonb, r jsonb) returns boolean language plpgsql immutable set search_path = '' as $$
declare op text := lower(coalesce(r ->> 'op', '')); x jsonb; res boolean; fv jsonb; v jsonb := r -> 'value'; cmp text := r ->> 'cmp'; ft text; txt text;
begin
  if op in ('and', 'or') then
    for x in select value from jsonb_array_elements(r -> 'rules') loop
      res := coalesce(nrr_private.segment_rule_match(f, x), false);
      if op = 'and' and not res then return false; end if;
      if op = 'or' and res then return true; end if;
    end loop;
    return op = 'and';
  end if;
  fv := f -> (r ->> 'field');
  ft := coalesce(jsonb_typeof(fv), 'null');
  if cmp = 'is_null' then return ft = 'null' or fv = '[]'::jsonb; end if;
  if cmp = 'not_null' then return not (ft = 'null' or fv = '[]'::jsonb); end if;
  if ft = 'null' then return false; end if;
  if ft = 'array' then
    return case cmp
      when 'contains' then fv ? lower(v #>> '{}') or fv ? (v #>> '{}')
      when 'not_contains' then not (fv ? lower(v #>> '{}') or fv ? (v #>> '{}'))
      when 'in' then exists (select 1 from jsonb_array_elements_text(v) e where fv ? e or fv ? lower(e))
      when 'eq' then fv ? lower(v #>> '{}') or fv ? (v #>> '{}')
      when 'neq' then not (fv ? lower(v #>> '{}') or fv ? (v #>> '{}'))
      else false end;
  elsif ft = 'number' then
    if cmp = 'in' then return exists (select 1 from jsonb_array_elements(v) e where jsonb_typeof(e) = 'number' and e::numeric = fv::numeric); end if;
    if jsonb_typeof(v) <> 'number' then return false; end if;
    return case cmp when 'eq' then fv::numeric = v::numeric when 'neq' then fv::numeric <> v::numeric when 'gt' then fv::numeric > v::numeric
      when 'gte' then fv::numeric >= v::numeric when 'lt' then fv::numeric < v::numeric when 'lte' then fv::numeric <= v::numeric else false end;
  elsif ft = 'boolean' then
    return case cmp when 'eq' then fv = v when 'neq' then fv <> v else false end;
  else
    txt := lower(fv #>> '{}');
    return case cmp
      when 'eq' then txt = lower(v #>> '{}') when 'neq' then txt <> lower(v #>> '{}')
      when 'contains' then position(lower(v #>> '{}') in txt) > 0 when 'not_contains' then position(lower(v #>> '{}') in txt) = 0
      when 'starts_with' then txt like replace(replace(lower(v #>> '{}'), '%', ''), '_', '\_') || '%'
      when 'in' then exists (select 1 from jsonb_array_elements_text(v) e where lower(e) = txt)
      else false end;
  end if;
end;
$$;

/**
 * Compile a validated rule into one SQL condition over f.facts, with the same
 * meaning as segment_rule_match (unknown values never match a comparison).
 * Fields come from the whitelist; every value is a quoted literal.
 */
create function nrr_private.segment_rule_sql(r jsonb) returns text language plpgsql immutable set search_path = '' as $$
declare op text := lower(coalesce(r ->> 'op', '')); parts text[] := '{}'; x jsonb; fv text; t text; cmp text := r ->> 'cmp'; v jsonb := r -> 'value'; lit text; arr text;
begin
  if op in ('and', 'or') then
    for x in select value from jsonb_array_elements(r -> 'rules') loop parts := parts || nrr_private.segment_rule_sql(x); end loop;
    if cardinality(parts) = 0 then return case when op = 'and' then 'true' else 'false' end; end if;
    return '(' || array_to_string(parts, case when op = 'and' then ' and ' else ' or ' end) || ')';
  end if;
  t := nrr_private.segment_fields() ->> (r ->> 'field');
  if t is null then raise exception 'Unknown field' using errcode = '22023'; end if;
  fv := format('(f.facts -> %L)', r ->> 'field');
  if cmp = 'is_null' then return format('(coalesce(jsonb_typeof(%1$s), ''null'') = ''null'' or %1$s = ''[]''::jsonb)', fv); end if;
  if cmp = 'not_null' then return format('not (coalesce(jsonb_typeof(%1$s), ''null'') = ''null'' or %1$s = ''[]''::jsonb)', fv); end if;
  lit := v #>> '{}';
  if t = 'array' then
    if cmp = 'in' then
      select coalesce(string_agg(quote_literal(e) || ', ' || quote_literal(lower(e)), ', '), '''''') into arr from jsonb_array_elements_text(v) e;
      return format('(jsonb_typeof(%1$s) = ''array'' and %1$s ?| array[%2$s])', fv, arr);
    elsif cmp in ('contains', 'eq') then
      return format('(jsonb_typeof(%1$s) = ''array'' and (%1$s ? %2$L or %1$s ? %3$L))', fv, lit, lower(lit));
    elsif cmp in ('not_contains', 'neq') then
      return format('(jsonb_typeof(%1$s) = ''array'' and not (%1$s ? %2$L or %1$s ? %3$L))', fv, lit, lower(lit));
    end if;
    return 'false';
  elsif t = 'number' then
    if cmp = 'in' then
      select coalesce(string_agg(quote_literal(e::text) || '::numeric', ', '), 'null::numeric') into arr from jsonb_array_elements(v) e where jsonb_typeof(e) = 'number';
      return format('(case when jsonb_typeof(%1$s) = ''number'' then (%1$s)::numeric = any (array[%2$s]) else false end)', fv, arr);
    end if;
    if jsonb_typeof(v) <> 'number' then return 'false'; end if;
    -- CASE, not AND: Postgres does not promise to test the type before the cast.
    return format('(case when jsonb_typeof(%1$s) = ''number'' then (%1$s)::numeric %2$s %3$L::numeric else false end)', fv,
      case cmp when 'eq' then '=' when 'neq' then '<>' when 'gt' then '>' when 'gte' then '>=' when 'lt' then '<' when 'lte' then '<=' else '=' end, lit);
  elsif t = 'boolean' then
    if cmp not in ('eq', 'neq') or jsonb_typeof(v) <> 'boolean' then return 'false'; end if;
    return format('(jsonb_typeof(%1$s) = ''boolean'' and %1$s %2$s %3$L::jsonb)', fv, case cmp when 'eq' then '=' else '<>' end, v::text);
  else
    if cmp = 'in' then
      select coalesce(string_agg(quote_literal(lower(e)), ', '), '''''') into arr from jsonb_array_elements_text(v) e;
      return format('(jsonb_typeof(%1$s) = ''string'' and lower(%1$s #>> ''{}'') = any (array[%2$s]))', fv, arr);
    end if;
    return format('(jsonb_typeof(%1$s) = ''string'' and %2$s)', fv, case cmp
      when 'eq' then format('lower(%s #>> ''{}'') = %L', fv, lower(lit))
      when 'neq' then format('lower(%s #>> ''{}'') <> %L', fv, lower(lit))
      when 'contains' then format('position(%L in lower(%s #>> ''{}'')) > 0', lower(lit), fv)
      when 'not_contains' then format('position(%L in lower(%s #>> ''{}'')) = 0', lower(lit), fv)
      when 'starts_with' then format('left(lower(%s #>> ''{}''), %s) = %L', fv, char_length(lit), lower(lit))
      else 'false' end);
  end if;
end;
$$;

create function nrr_private.segment_rule_leaves(r jsonb) returns setof jsonb language sql immutable set search_path = '' as $$
  with recursive t(n) as (select r union all select e from t, jsonb_array_elements(case when t.n ? 'rules' then t.n -> 'rules' else '[]' end) e)
  select n from t where not (n ? 'rules');
$$;

/** Live estimate: counts, channel eligibility, exclusion reasons and a sample with reasons. */
create function public.nrr_dynamic_segment_preview(p_client_id uuid, p_rule jsonb, p_sample int default 10)
returns jsonb language plpgsql volatile security definer set search_path = '' set jit = off set client_min_messages = warning as $$
declare v jsonb;
begin
  if not nrr_private.can_view_client(p_client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
  perform nrr_private.validate_segment_rule(p_rule);
  create temporary table if not exists nrr_seg_facts (contact_id uuid primary key, facts jsonb, matched boolean) on commit drop;
  truncate pg_temp.nrr_seg_facts;
  insert into pg_temp.nrr_seg_facts select x.contact_id, x.facts, false from nrr_private.contact_facts(p_client_id) x;
  execute 'update pg_temp.nrr_seg_facts f set matched = true where ' || nrr_private.segment_rule_sql(p_rule);
  with f as (select * from pg_temp.nrr_seg_facts),
  m as (select f.* from f where f.matched),
  smp as (select m.*, k.first_name, k.last_name from m join public.nrr_contacts k on k.id = m.contact_id
          order by (m.facts ->> 'value_pence')::bigint desc nulls last, k.id limit least(greatest(coalesce(p_sample, 10), 0), 50))
  select jsonb_build_object(
    'total_customers', (select count(*) from f),
    'matched', (select count(*) from m),
    'email_allowed', (select count(*) from m where (facts ->> 'email_eligible')::boolean),
    'sms_allowed', (select count(*) from m where (facts ->> 'sms_eligible')::boolean),
    'blocked', (select count(*) from m where (facts ->> 'contact_blocked')::boolean),
    'exclusion_reasons', (select coalesce(jsonb_object_agg(code, n), '{}') from (
        select e code, count(*) n from m, jsonb_array_elements_text(m.facts -> 'protection_codes') e group by 1) z),
    'sample', (select coalesce(jsonb_agg(jsonb_build_object(
        'contact_id', smp.contact_id, 'name', nullif(btrim(concat_ws(' ', smp.first_name, smp.last_name)), ''),
        'area', smp.facts ->> 'postcode_outward', 'value_pence', smp.facts -> 'value_pence',
        'matched', (select coalesce(jsonb_agg(jsonb_build_object('field', l ->> 'field', 'cmp', l ->> 'cmp', 'value', l -> 'value', 'actual', smp.facts -> (l ->> 'field'))), '[]')
                    from nrr_private.segment_rule_leaves(p_rule) l where nrr_private.segment_rule_match(smp.facts, l)),
        'protections', smp.facts -> 'protection_codes',
        'email_allowed', smp.facts -> 'email_eligible', 'sms_allowed', smp.facts -> 'sms_eligible')), '[]') from smp)
  ) into v;
  return v;
end;
$$;

create function nrr_private.dynamic_segment_refresh(p_segment_id uuid) returns int language plpgsql volatile security definer set search_path = '' set jit = off set client_min_messages = warning as $$
declare g public.nrr_segments; n int;
begin
  select * into g from public.nrr_segments where id = p_segment_id and kind = 'dynamic' for update;
  if g.id is null then raise exception 'Dynamic segment not found' using errcode = 'P0002'; end if;
  create temporary table if not exists pg_temp.nrr_seg_match (contact_id uuid primary key) on commit drop;
  truncate pg_temp.nrr_seg_match;
  execute format('insert into pg_temp.nrr_seg_match select f.contact_id from nrr_private.contact_facts(%L) f where %s', g.client_id, nrr_private.segment_rule_sql(g.rule));
  delete from public.nrr_segment_members sm where sm.segment_id = g.id and not exists (select 1 from pg_temp.nrr_seg_match x where x.contact_id = sm.contact_id);
  insert into public.nrr_segment_members (segment_id, client_id, contact_id, matched_values)
  select g.id, g.client_id, x.contact_id, '{"dynamic rule"}' from pg_temp.nrr_seg_match x
  where not exists (select 1 from public.nrr_segment_members sm where sm.segment_id = g.id and sm.contact_id = x.contact_id);
  select count(*) into n from pg_temp.nrr_seg_match;
  update public.nrr_segments set recalculated_at = now(), updated_at = now() where id = g.id;
  return n;
end;
$$;

create function public.nrr_dynamic_segment_save(p_client_id uuid, p_segment_id uuid, p_name text, p_description text, p_rule jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_id uuid; n int;
begin
  if not nrr_private.can_manage_client(p_client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
  perform nrr_private.validate_segment_rule(p_rule);
  if p_segment_id is null then
    insert into public.nrr_segments (client_id, name, description, kind, rule, created_by)
    values (p_client_id, btrim(p_name), nullif(left(btrim(coalesce(p_description, '')), 500), ''), 'dynamic', p_rule, auth.uid()) returning id into v_id;
  else
    update public.nrr_segments set name = btrim(p_name), description = nullif(left(btrim(coalesce(p_description, '')), 500), ''), rule = p_rule
    where id = p_segment_id and client_id = p_client_id and kind = 'dynamic' and archived_at is null returning id into v_id;
    if v_id is null then raise exception 'Dynamic segment not found' using errcode = 'P0002'; end if;
  end if;
  n := nrr_private.dynamic_segment_refresh(v_id);
  perform nrr_private.audit(p_client_id, 'segment', v_id::text, case when p_segment_id is null then 'segment_created' else 'segment_updated' end,
    format('Dynamic segment "%s" saved (%s customers).', btrim(p_name), n), jsonb_build_object('rule', p_rule));
  return jsonb_build_object('segment_id', v_id, 'members', n);
end;
$$;

create function public.nrr_dynamic_segment_recalculate(p_segment_id uuid)
returns int language plpgsql volatile security definer set search_path = '' as $$
declare v_client uuid;
begin
  select client_id into v_client from public.nrr_segments where id = p_segment_id and kind = 'dynamic';
  if v_client is null or not nrr_private.can_manage_client(v_client) then raise exception 'Dynamic segment not found' using errcode = 'P0002'; end if;
  return nrr_private.dynamic_segment_refresh(p_segment_id);
end;
$$;

create function public.nrr_dynamic_segment_duplicate(p_segment_id uuid)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare g public.nrr_segments; v_id uuid;
begin
  select * into g from public.nrr_segments where id = p_segment_id and kind = 'dynamic';
  if g.id is null or not nrr_private.can_manage_client(g.client_id) then raise exception 'Dynamic segment not found' using errcode = 'P0002'; end if;
  insert into public.nrr_segments (client_id, name, description, kind, rule, created_by)
  values (g.client_id, left(g.name, 73) || ' (copy)', g.description, 'dynamic', g.rule, auth.uid()) returning id into v_id;
  perform nrr_private.dynamic_segment_refresh(v_id);
  return v_id;
end;
$$;

create function public.nrr_dynamic_segment_archive(p_segment_id uuid, p_archive boolean)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare g public.nrr_segments;
begin
  select * into g from public.nrr_segments where id = p_segment_id and kind = 'dynamic';
  if g.id is null or not nrr_private.can_manage_client(g.client_id) then raise exception 'Dynamic segment not found' using errcode = 'P0002'; end if;
  update public.nrr_segments set archived_at = case when p_archive then now() end where id = g.id;
end;
$$;

/**
 * Draft campaign from a dynamic segment: membership is recalculated and every
 * customer's protections rechecked now; the draft uses a fixed snapshot so the
 * audience can't change underneath an approval. Nothing is sent.
 */
create function public.nrr_dynamic_segment_create_draft(p_segment_id uuid, p_channel text, p_name text, p_email_subject text, p_email_body text, p_sms_body text)
returns jsonb language plpgsql volatile security definer set search_path = '' set jit = off set client_min_messages = warning as $$
declare g public.nrr_segments; seg uuid; email_id uuid; sms_id uuid; n_ok int; n_excl int; reasons jsonb;
begin
  select * into g from public.nrr_segments where id = p_segment_id and kind = 'dynamic' and archived_at is null;
  if g.id is null or not nrr_private.can_manage_client(g.client_id) then raise exception 'Dynamic segment not found' using errcode = 'P0002'; end if;
  if p_channel not in ('email', 'sms', 'both') then raise exception 'Choose email, SMS or both' using errcode = '22023'; end if;
  if coalesce(btrim(p_name), '') = '' then raise exception 'Name the campaign' using errcode = '22023'; end if;
  perform nrr_private.dynamic_segment_refresh(g.id);
  create temporary table if not exists pg_temp.nrr_seg_ok (contact_id uuid primary key, ok boolean, reasons jsonb) on commit drop;
  truncate pg_temp.nrr_seg_ok;
  insert into pg_temp.nrr_seg_ok
  select p.contact_id, not p.blocked and case p_channel when 'email' then p.email_ok when 'sms' then p.sms_ok else p.email_ok or p.sms_ok end, p.reasons
  from nrr_private.contact_protections(g.client_id) p join public.nrr_segment_members sm on sm.segment_id = g.id and sm.contact_id = p.contact_id;
  select count(*) filter (where ok), count(*) filter (where not ok) into n_ok, n_excl from pg_temp.nrr_seg_ok;
  select coalesce(jsonb_object_agg(code, n), '{}') into reasons from (
    select r ->> 'code' code, count(*) n from pg_temp.nrr_seg_ok o, jsonb_array_elements(o.reasons) r where not o.ok group by 1) z;
  if n_ok = 0 then return jsonb_build_object('created', false, 'included', 0, 'excluded', n_excl, 'exclusion_reasons', reasons); end if;
  insert into public.nrr_segments (client_id, name, description, kind, rule, created_by)
  values (g.client_id, left('Snapshot: ' || g.name, 66) || ' ' || to_char(now() at time zone 'Europe/London', 'DD/MM HH24:MI'),
    'Fixed audience taken from a dynamic segment. Eligibility is rechecked before any send.', 'membership',
    jsonb_build_object('source', 'dynamic_segment', 'segment_id', g.id, 'rule', g.rule), auth.uid()) returning id into seg;
  insert into public.nrr_segment_members (segment_id, client_id, contact_id, matched_values)
  select seg, g.client_id, contact_id, '{"dynamic segment"}' from pg_temp.nrr_seg_ok where ok;
  if p_channel in ('email', 'both') then
    if coalesce(btrim(p_email_body), '') = '' then raise exception 'Write the email' using errcode = 'P0001'; end if;
    insert into public.nrr_campaigns (client_id, name, target_segment, campaign_goal, subject, email_body, segment_id, created_by)
    values (g.client_id, left(p_name, 200), left(g.name, 200), 'Customer Intelligence segment', left(coalesce(p_email_subject, ''), 200), left(p_email_body, 10000), seg, auth.uid())
    returning id into email_id;
  end if;
  if p_channel in ('sms', 'both') then
    if coalesce(btrim(p_sms_body), '') = '' then raise exception 'Write the text message' using errcode = 'P0001'; end if;
    insert into public.nrr_sms_campaigns (client_id, campaign_id, segment_id, name, body, created_by)
    values (g.client_id, email_id, seg, left(p_name, 200), left(p_sms_body, 1000), auth.uid()) returning id into sms_id;
  end if;
  perform nrr_private.audit(g.client_id, 'segment', g.id::text, 'segment_draft', format('Draft campaign from dynamic segment "%s" (%s customers).', g.name, n_ok), jsonb_build_object('snapshot_id', seg));
  return jsonb_build_object('created', true, 'segment_id', seg, 'email_campaign_id', email_id, 'sms_campaign_id', sms_id,
    'included', n_ok, 'excluded', n_excl, 'exclusion_reasons', reasons, 'send_authority', false);
end;
$$;

-- -----------------------------------------------------------------------------
-- Overview and customer profile
-- -----------------------------------------------------------------------------
/**
 * Customer Intelligence overview. Figures are kept apart and never added together:
 *   estimated_opportunity_pence  primary open reactivation / cross-sell / lead opportunities with a value basis
 *   quotation_value_pence        open quotation opportunities (quoted amounts, not revenue)
 *   capacity_value_pence         free diary places × estimated job value (capacity, not revenue)
 *   confirmed_recovered_pence    recognised payments (Build 1 ledger) credited once per paying job
 */
create function public.nrr_customer_intel_overview(p_client_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' set jit = off as $$
declare v_res jsonb; a jsonb; today date := nrr_private.london_today();
begin
  if not nrr_private.can_view_client(p_client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
  a := public.nrr_database_audit(p_client_id);
  with o as (select * from public.nrr_opportunities where client_id = p_client_id),
  op as (select * from o where stage in ('new', 'under_review', 'approved', 'scheduled', 'draft_created'))
  select jsonb_build_object(
    'as_of', today,
    'customers', jsonb_build_object(
      'total', a -> 'measures' -> 'total', 'unique', a -> 'measures' -> 'unique_identities', 'active', a -> 'measures' -> 'active',
      'dormant', a -> 'measures' -> 'dormant', 'high_value_dormant', a -> 'measures' -> 'high_value_dormant', 'history_unknown', a -> 'measures' -> 'band_unknown',
      'email_eligible', a -> 'measures' -> 'email_eligible', 'sms_eligible', a -> 'measures' -> 'sms_eligible', 'any_eligible', a -> 'measures' -> 'any_eligible',
      'needs_review', (select count(*) from nrr_private.contact_protections(p_client_id) p where p.review)),
    'health_score', a -> 'health' -> 'score',
    'opportunities', jsonb_build_object(
      'open', (select count(*) from op), 'new_today', (select count(*) from op where (first_detected_at at time zone 'Europe/London')::date = today),
      'pending_review', (select count(*) from op where stage in ('new', 'under_review')), 'approved', (select count(*) from op where stage = 'approved'),
      'drafts', (select count(*) from op where stage = 'draft_created'), 'blocked', (select count(*) from op where contact_blocked),
      'snoozed', (select count(*) from o where stage = 'snoozed'),
      'service_due', (select count(*) from op where type = 'service_due'), 'service_overdue', (select count(*) from op where type = 'service_overdue'),
      'reactivation', (select count(*) from op where category = 'reactivation'), 'cross_sell', (select count(*) from op where category = 'cross_sell'),
      'repeat', (select count(*) from op where type = 'repeat_business'), 'quotation', (select count(*) from op where category = 'quotation'),
      'capacity', (select count(*) from op where category = 'capacity'), 'lead', (select count(*) from op where category = 'lead'),
      'by_type', (select coalesce(jsonb_object_agg(type, n), '{}') from (select type, count(*) n from op group by 1) z),
      'by_stage', (select coalesce(jsonb_object_agg(stage, n), '{}') from (select stage, count(*) n from o group by 1) z),
      'priority_bands', jsonb_build_object('high', (select count(*) from op where priority >= 70), 'medium', (select count(*) from op where priority between 40 and 69),
                                           'low', (select count(*) from op where priority < 40))),
    'values', jsonb_build_object(
      'estimated_opportunity_pence', (select coalesce(sum(estimated_value_pence), 0) from op where is_primary and category in ('reactivation', 'cross_sell', 'lead')),
      'estimated_opportunity_unknown', (select count(*) from op where is_primary and category in ('reactivation', 'cross_sell', 'lead') and estimated_value_pence is null),
      'estimated_by_category', (select coalesce(jsonb_object_agg(category, v), '{}') from (select category, sum(estimated_value_pence) v from op where is_primary and category in ('reactivation', 'cross_sell', 'lead') group by 1) z),
      'quotation_value_pence', (select coalesce(sum(estimated_value_pence), 0) from op where category = 'quotation'),
      'capacity_value_pence', (select coalesce(sum(estimated_value_pence), 0) from op where category = 'capacity'),
      'confirmed_recovered_pence', (select coalesce(sum(confirmed_revenue_pence), 0) from o),
      'historical_value_pence', a -> 'measures' -> 'value_total'),
    'top', (select coalesce(jsonb_agg(x), '[]') from (select jsonb_build_object('id', op.id, 'type', op.type, 'priority', op.priority, 'contact_id', op.contact_id,
              'name', nullif(btrim(concat_ws(' ', k.first_name, k.last_name)), ''), 'service', op.service_label, 'rationale', op.rationale,
              'estimated_value_pence', op.estimated_value_pence, 'stage', op.stage, 'blocked', op.contact_blocked) x
            from op left join public.nrr_contacts k on k.id = op.contact_id where op.is_primary or op.contact_id is null
            order by op.priority desc, op.id limit 8) z),
    'detected_by_month', (select coalesce(jsonb_agg(jsonb_build_object('month', to_char(m, 'YYYY-MM'),
              'found', (select count(*) from o where date_trunc('month', o.first_detected_at at time zone 'Europe/London') = m),
              'recovered_pence', (select coalesce(sum(p.amount_pence), 0) from public.nrr_payments p join public.nrr_jobs j on j.id = p.job_id
                 where p.client_id = p_client_id and date_trunc('month', p.received_on) = m and nrr_private.payment_recognised(p.id)
                   and exists (select 1 from o where o.contact_id = j.contact_id and o.confirmed_revenue_pence > 0 and o.first_detected_at < j.created_at)))
            order by m), '[]')
            from generate_series(date_trunc('month', today::timestamp) - interval '5 months', date_trunc('month', today::timestamp), interval '1 month') m),
    'last_scan', (select to_jsonb(sc) - 'clients_done' from public.nrr_opportunity_scans sc where (sc.client_id = p_client_id or (sc.client_id is null and p_client_id = any(sc.clients_done)))
                  order by sc.started_at desc limit 1),
    'last_success', (select max(sc.finished_at) from public.nrr_opportunity_scans sc where (sc.client_id = p_client_id or (sc.client_id is null and p_client_id = any(sc.clients_done))) and sc.status in ('succeeded', 'partial')),
    'services_approved', (select count(*) from public.nrr_service_catalogue where client_id = p_client_id and active and approved_at is not null),
    'rules_approved', (select count(*) from public.nrr_cross_sell_rules where client_id = p_client_id and active and approved_at is not null),
    'can_manage', nrr_private.can_manage_client(p_client_id), 'is_admin', nrr_private.is_admin()
  ) into v_res;
  return v_res;
end;
$$;

/** Everything about one customer, newest first; no commission or operating costs. */
create function public.nrr_customer_profile(p_contact_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' set jit = off as $$
declare k public.nrr_contacts; v jsonb; today date := nrr_private.london_today();
begin
  select * into k from public.nrr_contacts where id = p_contact_id;
  if k.id is null or not nrr_private.can_view_client(k.client_id) then raise exception 'Customer not found' using errcode = 'P0002'; end if;
  select jsonb_build_object(
    'contact_id', k.id, 'client_id', k.client_id,
    'facts', (select facts from nrr_private.contact_facts(k.client_id, k.id)),
    'protections', public.nrr_contact_check(k.id),
    'intel', (select to_jsonb(i) - 'client_id' from public.nrr_contact_intel i where i.contact_id = k.id),
    'services', (select coalesce(jsonb_agg(jsonb_build_object('service_id', s.service_id, 'name', sc.name, 'category', sc.category, 'last_date', s.last_date, 'times', s.times,
                   'evidence', s.evidence, 'next_due', case when sc.repeat_interval_months is not null then (s.last_date + make_interval(months => sc.repeat_interval_months))::date end)
                   order by s.last_date desc), '[]')
                 from nrr_private.contact_services(k.client_id) s join public.nrr_service_catalogue sc on sc.id = s.service_id where s.contact_id = k.id),
    'opportunities', (select coalesce(jsonb_agg(to_jsonb(o) - 'client_id' order by (o.stage in ('new', 'under_review', 'approved', 'scheduled', 'draft_created')) desc, o.contact_rank nulls last, o.priority desc), '[]')
                      from public.nrr_opportunities o where o.contact_id = k.id),
    'quotations', (select coalesce(jsonb_agg(jsonb_build_object('id', q.id, 'reference', q.reference, 'status', q.status, 'stage', q.recovery_stage, 'service', q.service_category,
                     'amount_pence', coalesce(q.revised_amount_pence, q.amount_pence), 'issued_on', q.issued_on, 'expires_on', q.expires_on) order by q.issued_on desc nulls last), '[]')
                   from public.nrr_quotations q where q.contact_id = k.id),
    'jobs', (select coalesce(jsonb_agg(jsonb_build_object('id', j.id, 'service', j.service_category, 'stage', j.stage, 'completed_on', j.completed_on,
               'value_pence', coalesce(j.invoiced_value_pence, j.accepted_value_pence, j.estimated_value_pence),
               'recognised_pence', (select coalesce(sum(p.amount_pence), 0) from public.nrr_payments p where p.job_id = j.id and nrr_private.payment_recognised(p.id)))
               order by coalesce(j.completed_on, j.created_at::date) desc), '[]')
             from public.nrr_jobs j where j.contact_id = k.id),
    'appointments', (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'status', c.status, 'date', sl.slot_date, 'start', sl.start_time, 'service', sl.service_category,
                       'upcoming', sl.slot_date >= today) order by sl.slot_date desc), '[]')
                     from public.nrr_capacity_claims c join public.nrr_capacity_slots sl on sl.id = c.slot_id where c.contact_id = k.id),
    'campaigns', (select coalesce(jsonb_agg(x order by x ->> 'at' desc), '[]') from (
                   select jsonb_build_object('id', cp.id, 'channel', 'email', 'name', cp.name, 'status', coalesce(cp.send_status, cp.status), 'at', coalesce(cp.sent_at, cp.created_at)) x
                   from public.nrr_segment_members sm join public.nrr_campaigns cp on cp.segment_id = sm.segment_id where sm.contact_id = k.id
                   union all
                   select jsonb_build_object('id', sc.id, 'channel', 'sms', 'name', sc.name, 'status', sc.state, 'at', sc.created_at)
                   from public.nrr_segment_members sm join public.nrr_sms_campaigns sc on sc.segment_id = sm.segment_id where sm.contact_id = k.id
                   limit 30) z),
    'conversations', (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'channel', r.channel, 'classification', r.classification, 'stage', r.conversation_stage,
                        'summary', r.summary, 'at', coalesce(r.received_at, r.created_at), 'safety', r.safety_emergency) order by coalesce(r.received_at, r.created_at) desc), '[]')
                      from public.nrr_replies r where r.contact_id = k.id and r.archived_at is null),
    'sms_sent', (select count(*) from public.nrr_sms_messages m join public.nrr_sms_batches b on b.id = m.batch_id and not b.simulation where m.contact_id = k.id and m.status in ('accepted', 'sent', 'delivered')),
    'timeline', (select coalesce(jsonb_agg(z.t order by z.t ->> 'at' desc), '[]') from (select u.t from (
        select jsonb_build_object('at', coalesce(r.received_at, r.created_at), 'kind', 'reply', 'title', 'Reply (' || coalesce(r.channel, 'email') || '): ' || replace(coalesce(r.classification, r.category, 'reply'), '_', ' '), 'ref', r.id) t
          from public.nrr_replies r where r.contact_id = k.id
        union all select jsonb_build_object('at', q.created_at, 'kind', 'quotation', 'title', 'Quotation ' || q.reference || ' (' || q.status || ')', 'ref', q.id) from public.nrr_quotations q where q.contact_id = k.id
        union all select jsonb_build_object('at', j.created_at, 'kind', 'job', 'title', 'Job: ' || coalesce(j.service_category, 'work') || ' (' || replace(j.stage, '_', ' ') || ')', 'ref', j.id) from public.nrr_jobs j where j.contact_id = k.id
        union all select jsonb_build_object('at', p.created_at, 'kind', 'payment', 'title', 'Payment recorded (' || p.verification_status || ')', 'ref', p.job_id) from public.nrr_payments p join public.nrr_jobs j on j.id = p.job_id where j.contact_id = k.id
        union all select jsonb_build_object('at', c.created_at, 'kind', 'appointment', 'title', 'Appointment ' || replace(c.status, '_', ' ') || ' for ' || to_char(sl.slot_date, 'DD Mon YYYY'), 'ref', c.id)
          from public.nrr_capacity_claims c join public.nrr_capacity_slots sl on sl.id = c.slot_id where c.contact_id = k.id
        union all select jsonb_build_object('at', e.occurred_at, 'kind', 'opportunity', 'title', 'Opportunity ' || replace(o.type, '_', ' ') || ': ' || e.kind || coalesce(' → ' || replace(e.to_stage, '_', ' '), ''), 'ref', o.id)
          from public.nrr_opportunity_events e join public.nrr_opportunities o on o.id = e.opportunity_id where o.contact_id = k.id
        union all select jsonb_build_object('at', k.created_at, 'kind', 'customer', 'title', 'Customer record created', 'ref', k.id)
        ) u order by u.t ->> 'at' desc limit 80) z),
    'can_manage', nrr_private.can_manage_client(k.client_id)
  ) into v;
  return v;
end;
$$;

-- -----------------------------------------------------------------------------
-- Client deletion: Customer Intelligence rows go with the client
-- -----------------------------------------------------------------------------
do $$
declare src text;
begin
  select pg_get_functiondef('public.nrr_delete_client(uuid, text)'::regprocedure) into src;
  if position('delete from public.nrr_report_events where report_id in (select id from public.nrr_reports where client_id = p_client_id);' in src) = 0 then
    raise exception 'nrr_delete_client has changed; update this migration';
  end if;
  src := replace(src, 'delete from public.nrr_report_events where report_id in (select id from public.nrr_reports where client_id = p_client_id);',
    'delete from public.nrr_opportunity_events where client_id = p_client_id;
  delete from public.nrr_opportunities where client_id = p_client_id;
  delete from public.nrr_opportunity_scans where client_id = p_client_id;
  delete from public.nrr_contact_intel where client_id = p_client_id;
  delete from public.nrr_cross_sell_rules where client_id = p_client_id;
  delete from public.nrr_service_catalogue where client_id = p_client_id;
  delete from public.nrr_intel_settings where client_id = p_client_id;
  delete from public.nrr_report_events where report_id in (select id from public.nrr_reports where client_id = p_client_id);');
  execute src;
end;
$$;

-- -----------------------------------------------------------------------------
-- Row level security and grants
-- -----------------------------------------------------------------------------
revoke all on table public.nrr_intel_settings, public.nrr_service_catalogue, public.nrr_cross_sell_rules, public.nrr_contact_intel,
  public.nrr_opportunities, public.nrr_opportunity_events, public.nrr_opportunity_scans, public.nrr_scan_schedule from anon, authenticated;
grant select on table public.nrr_intel_settings, public.nrr_contact_intel, public.nrr_opportunities, public.nrr_opportunity_events,
  public.nrr_opportunity_scans, public.nrr_scan_schedule to authenticated;
grant select, insert, update, delete on table public.nrr_service_catalogue, public.nrr_cross_sell_rules to authenticated;

alter table public.nrr_intel_settings enable row level security;
alter table public.nrr_service_catalogue enable row level security;
alter table public.nrr_cross_sell_rules enable row level security;
alter table public.nrr_contact_intel enable row level security;
alter table public.nrr_opportunities enable row level security;
alter table public.nrr_opportunity_events enable row level security;
alter table public.nrr_opportunity_scans enable row level security;
alter table public.nrr_scan_schedule enable row level security;

create policy "nrr intel settings view" on public.nrr_intel_settings for select to authenticated using (nrr_private.can_view_client(client_id));
create policy "nrr catalogue view" on public.nrr_service_catalogue for select to authenticated using (nrr_private.can_view_client(client_id));
create policy "nrr catalogue add" on public.nrr_service_catalogue for insert to authenticated with check (nrr_private.can_manage_client(client_id));
create policy "nrr catalogue edit" on public.nrr_service_catalogue for update to authenticated using (nrr_private.can_manage_client(client_id)) with check (nrr_private.can_manage_client(client_id));
create policy "nrr catalogue remove" on public.nrr_service_catalogue for delete to authenticated using (nrr_private.can_manage_client(client_id) and approved_at is null);
create policy "nrr rules view" on public.nrr_cross_sell_rules for select to authenticated using (nrr_private.can_view_client(client_id));
create policy "nrr rules add" on public.nrr_cross_sell_rules for insert to authenticated with check (nrr_private.is_admin());
create policy "nrr rules edit" on public.nrr_cross_sell_rules for update to authenticated using (nrr_private.is_admin()) with check (nrr_private.is_admin());
create policy "nrr rules remove" on public.nrr_cross_sell_rules for delete to authenticated using (nrr_private.is_admin());
create policy "nrr contact intel view" on public.nrr_contact_intel for select to authenticated using (nrr_private.can_view_client(client_id));
create policy "nrr opportunities view" on public.nrr_opportunities for select to authenticated using (nrr_private.can_view_client(client_id));
create policy "nrr opportunity events view" on public.nrr_opportunity_events for select to authenticated using (nrr_private.can_view_client(client_id));
create policy "nrr scans view" on public.nrr_opportunity_scans for select to authenticated
  using ((client_id is null and nrr_private.is_admin()) or (client_id is not null and nrr_private.can_view_client(client_id)));
create policy "nrr scan schedule view" on public.nrr_scan_schedule for select to authenticated using (nrr_private.is_admin());

revoke all on function
  nrr_private.intel_settings(uuid), nrr_private.default_opportunity_weights(), nrr_private.contact_protections(uuid, uuid), nrr_private.contact_services(uuid),
  nrr_private.contact_facts(uuid, uuid), nrr_private.opportunity_priority(jsonb, jsonb), nrr_private.opportunity_candidates(uuid, uuid[]),
  nrr_private.refresh_opportunity_outcomes(uuid), nrr_private.allocate_opportunity_revenue(uuid), nrr_private.scan_client(uuid, uuid),
  nrr_private.finish_scan(uuid, text), nrr_private.run_scheduled_scans(), nrr_private.dynamic_segment_refresh(uuid), nrr_private.sms_message_protection()
  from public, anon, authenticated;
revoke all on function
  public.nrr_service_catalogue_add_templates(uuid, text), public.nrr_contact_check(uuid), public.nrr_start_opportunity_scan(uuid, text, text[]),
  public.nrr_run_opportunity_scan_client(uuid, uuid), public.nrr_finish_opportunity_scan(uuid, text), public.nrr_run_opportunity_scan(uuid, text, text[]),
  public.nrr_opportunity_move(uuid[], text, text, date, text), public.nrr_opportunity_update(uuid[], boolean, uuid, text, date, text),
  public.nrr_opportunity_create_draft(uuid, uuid[], text, text, text, text, text), public.nrr_intel_settings_save(uuid, jsonb), public.nrr_intel_approve(text, uuid, boolean),
  public.nrr_contact_intel_save(uuid, text[], uuid, text, date, text), public.nrr_database_audit(uuid), public.nrr_dynamic_segment_preview(uuid, jsonb, int),
  public.nrr_dynamic_segment_save(uuid, uuid, text, text, jsonb), public.nrr_dynamic_segment_recalculate(uuid), public.nrr_dynamic_segment_duplicate(uuid),
  public.nrr_dynamic_segment_archive(uuid, boolean), public.nrr_dynamic_segment_create_draft(uuid, text, text, text, text, text),
  public.nrr_customer_intel_overview(uuid), public.nrr_customer_profile(uuid)
  from public, anon;
grant execute on function
  public.nrr_service_catalogue_add_templates(uuid, text), public.nrr_contact_check(uuid), public.nrr_start_opportunity_scan(uuid, text, text[]),
  public.nrr_run_opportunity_scan_client(uuid, uuid), public.nrr_finish_opportunity_scan(uuid, text), public.nrr_run_opportunity_scan(uuid, text, text[]),
  public.nrr_opportunity_move(uuid[], text, text, date, text), public.nrr_opportunity_update(uuid[], boolean, uuid, text, date, text),
  public.nrr_opportunity_create_draft(uuid, uuid[], text, text, text, text, text), public.nrr_intel_settings_save(uuid, jsonb), public.nrr_intel_approve(text, uuid, boolean),
  public.nrr_contact_intel_save(uuid, text[], uuid, text, date, text), public.nrr_database_audit(uuid), public.nrr_dynamic_segment_preview(uuid, jsonb, int),
  public.nrr_dynamic_segment_save(uuid, uuid, text, text, jsonb), public.nrr_dynamic_segment_recalculate(uuid), public.nrr_dynamic_segment_duplicate(uuid),
  public.nrr_dynamic_segment_archive(uuid, boolean), public.nrr_dynamic_segment_create_draft(uuid, text, text, text, text, text),
  public.nrr_customer_intel_overview(uuid), public.nrr_customer_profile(uuid)
  to authenticated;

-- Every private helper added here: no direct execution by API roles.
do $$
declare f record;
begin
  for f in select p.oid::regprocedure sig from pg_proc p where p.pronamespace = 'nrr_private'::regnamespace
           and p.proname = any (array['allocate_opportunity_revenue','contact_facts','contact_protections','contact_services','default_opportunity_weights','dynamic_segment_refresh','finish_scan','greatest_stage','guard_cross_sell_rule','guard_opportunity','guard_service','in_areas','intel_settings','london_today','months_between','opportunity_candidates','opportunity_category','opportunity_priority','opportunity_stage_rank','opportunity_transition_ok','outward','refresh_opportunity_outcomes','run_scheduled_scans','scan_client','scan_types','segment_fields','segment_rule_leaves','segment_rule_match','segment_rule_sql','sms_message_protection','validate_segment_rule']) loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
  end loop;
end;
$$;
