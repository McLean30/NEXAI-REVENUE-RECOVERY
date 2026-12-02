-- =============================================================================
-- NEXAI REVENUE RECOVERY — Live mode: campaign workflow persistence
-- =============================================================================
-- SAFETY: additive. Creates four nrr_-prefixed tables with guard/audit
-- triggers and Row Level Security. The only change to an existing object is
-- Revenue Recovery's OWN nrr_audit_events table (allowed entity values and its
-- read policy), exactly as the 2B migration did. Nothing belonging to other
-- Nexai applications is touched. No data is deleted or rewritten.
--
-- Principles (same as 2A/2B):
--   * Every row belongs to exactly one client (client_id) and can never move.
--   * Staff read rows of clients they can view; operators (assigned, manage)
--     and owners/admins write. Viewers are read-only. No anonymous access.
--   * No DELETE privilege through the API: records are archived instead.
--   * AI output is stored as plain data and never acts on anything.
--   * Approval to SEND does not exist in this schema: campaigns can only be
--     'draft' or 'archived'. A Brevo draft ID is a record of an unsent draft.
--   * Reply analyses must carry requires_human = true and stop_followups = true.
--   * Commission is calculated deterministically in the database (round half
--     up to the penny), never by AI.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- NRR 01 analyses (aggregate input + validated AI output; no customer records)
-- -----------------------------------------------------------------------------
create table public.nrr_campaign_analyses (
  id               uuid primary key default gen_random_uuid(),
  client_id        uuid not null references public.nrr_clients (id) on delete restrict,
  target_customer  text not null check (char_length(target_customer) between 1 and 500),
  campaign_goal    text not null check (char_length(campaign_goal) between 1 and 500),
  approved_offer   text check (approved_offer is null or char_length(approved_offer) <= 200),
  -- Aggregate counts only (segment sizes, recency); never names or emails.
  input_summary    jsonb not null default '{}' check (jsonb_typeof(input_summary) = 'object'),
  result           jsonb not null check (jsonb_typeof(result) = 'object'),
  duration_ms      integer check (duration_ms is null or duration_ms >= 0),
  created_by       uuid references public.nrr_staff (user_id) on delete set null,
  created_at       timestamptz not null default now()
);
create index nrr_campaign_analyses_client_idx on public.nrr_campaign_analyses (client_id, created_at desc);

-- -----------------------------------------------------------------------------
-- NRR 02 campaigns (editable drafts) + NRR 03 preparation / Brevo draft record
-- -----------------------------------------------------------------------------
create table public.nrr_campaigns (
  id                         uuid primary key default gen_random_uuid(),
  client_id                  uuid not null references public.nrr_clients (id) on delete restrict,
  analysis_id                uuid references public.nrr_campaign_analyses (id) on delete set null,
  name                       text not null check (char_length(name) between 1 and 200),
  target_segment             text not null check (char_length(target_segment) between 1 and 300),
  campaign_goal              text not null default '' check (char_length(campaign_goal) <= 500),
  brand_tone                 text not null default '' check (char_length(brand_tone) <= 1000),
  subject_lines              jsonb not null default '[]' check (jsonb_typeof(subject_lines) = 'array' and jsonb_array_length(subject_lines) <= 10),
  subject                    text not null default '' check (char_length(subject) <= 200),
  email_body                 text not null check (char_length(email_body) between 1 and 10000),
  follow_up_email            text not null default '' check (char_length(follow_up_email) <= 10000),
  call_to_action             text not null default '' check (char_length(call_to_action) <= 500),
  warnings                   jsonb not null default '[]' check (jsonb_typeof(warnings) = 'array' and jsonb_array_length(warnings) <= 20),
  -- There is deliberately no 'approved' or 'sent' state.
  status                     text not null default 'draft' check (status in ('draft', 'archived')),
  -- Latest NRR 03 test-mode preparation result (safety block / simulated draft).
  preparation                jsonb check (preparation is null or jsonb_typeof(preparation) = 'object'),
  -- Unsent Brevo draft created through NRR 03 (record only; nothing is sent).
  brevo_campaign_id          text check (brevo_campaign_id is null or brevo_campaign_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  brevo_campaign_status      text check (brevo_campaign_status is null or brevo_campaign_status = 'draft'),
  brevo_created_at           timestamptz,
  brevo_content_fingerprint  text check (brevo_content_fingerprint is null or char_length(brevo_content_fingerprint) <= 100),
  -- A creation attempt whose outcome was uncertain (a draft may exist in Brevo).
  brevo_attempt              jsonb check (brevo_attempt is null or jsonb_typeof(brevo_attempt) = 'object'),
  created_by                 uuid references public.nrr_staff (user_id) on delete set null,
  updated_by                 uuid references public.nrr_staff (user_id) on delete set null,
  created_at                 timestamptz not null default now(),
  updated_at                 timestamptz not null default now(),
  constraint nrr_campaigns_brevo_consistent check (
    (brevo_campaign_id is null and brevo_campaign_status is null and brevo_created_at is null)
    or (brevo_campaign_id is not null and brevo_campaign_status = 'draft' and brevo_created_at is not null)
  )
);
create index nrr_campaigns_client_idx on public.nrr_campaigns (client_id, updated_at desc);

-- -----------------------------------------------------------------------------
-- NRR 04 replies & manually managed leads
-- -----------------------------------------------------------------------------
create table public.nrr_replies (
  id                  uuid primary key default gen_random_uuid(),
  client_id           uuid not null references public.nrr_clients (id) on delete restrict,
  campaign_id         uuid references public.nrr_campaigns (id) on delete set null,
  campaign_name       text not null check (char_length(campaign_name) between 1 and 200),
  target_segment      text check (target_segment is null or char_length(target_segment) <= 300),
  reply_text          text not null check (char_length(reply_text) between 1 and 3000),
  category            text not null check (category in ('interested', 'question', 'not_interested', 'unsubscribe', 'complaint', 'other')),
  summary             text not null check (char_length(summary) between 1 and 2000),
  recommended_action  text not null check (char_length(recommended_action) between 1 and 2000),
  warnings            jsonb not null default '[]' check (jsonb_typeof(warnings) = 'array' and jsonb_array_length(warnings) <= 20),
  -- Every analysed reply needs a person and stops automated follow-ups.
  requires_human      boolean not null default true check (requires_human),
  stop_followups      boolean not null default true check (stop_followups),
  lead_status         text not null default 'awaiting_review'
                      check (lead_status in ('awaiting_review', 'contact_required', 'customer_contacted', 'appointment_booked', 'not_interested', 'closed')),
  note                text not null default '' check (char_length(note) <= 2000),
  status_history      jsonb not null default '[]' check (jsonb_typeof(status_history) = 'array' and jsonb_array_length(status_history) <= 200),
  archived_at         timestamptz,
  created_by          uuid references public.nrr_staff (user_id) on delete set null,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
create index nrr_replies_client_idx on public.nrr_replies (client_id, created_at desc);

-- -----------------------------------------------------------------------------
-- Manual revenue tracking (deterministic commission)
-- -----------------------------------------------------------------------------
create table public.nrr_revenue_entries (
  id                 uuid primary key default gen_random_uuid(),
  client_id          uuid not null references public.nrr_clients (id) on delete restrict,
  reply_id           uuid references public.nrr_replies (id) on delete set null,
  description        text not null check (char_length(description) between 1 and 300),
  sale_date          date not null,
  sale_amount_pence  bigint not null check (sale_amount_pence between 0 and 100000000000),
  -- Up to two decimal places, as nrr_clients.commission_rate.
  commission_rate    numeric(5, 2) not null check (commission_rate between 0 and 100),
  -- round half up to the nearest penny: floor((pence * basis_points + 5000) / 10000)
  commission_pence   bigint generated always as (floor((sale_amount_pence * round(commission_rate * 100) + 5000) / 10000)::bigint) stored,
  payment_status     text not null default 'pending_verification'
                     check (payment_status in ('pending_verification', 'verified', 'invoiced', 'paid', 'cancelled')),
  due_date           date,
  paid_at            date,
  notes              text not null default '' check (char_length(notes) <= 2000),
  archived_at        timestamptz,
  created_by         uuid references public.nrr_staff (user_id) on delete set null,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index nrr_revenue_entries_client_idx on public.nrr_revenue_entries (client_id, sale_date desc);

-- -----------------------------------------------------------------------------
-- Audit log: allow the new entity types (Revenue Recovery's own table)
-- -----------------------------------------------------------------------------
alter table public.nrr_audit_events drop constraint nrr_audit_events_entity_check;
alter table public.nrr_audit_events add constraint nrr_audit_events_entity_check
  check (entity in ('client', 'client_access', 'staff', 'contact_import', 'segment', 'suppression', 'contact',
                    'campaign_analysis', 'campaign', 'reply', 'revenue_entry'));

drop policy "nrr audit readable by admins or permitted client staff" on public.nrr_audit_events;
create policy "nrr audit readable by admins or permitted client staff" on public.nrr_audit_events
  for select to authenticated
  using (
    nrr_private.is_admin()
    or (entity in ('client', 'contact_import', 'segment', 'suppression', 'contact', 'campaign_analysis', 'campaign', 'reply', 'revenue_entry')
        and client_id is not null and nrr_private.can_view_client(client_id))
  );

-- -----------------------------------------------------------------------------
-- Guards: ownership columns are server-controlled and rows can't move client
-- -----------------------------------------------------------------------------
create function nrr_private.guard_workflow_row() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.created_by := coalesce(auth.uid(), new.created_by);
    new.created_at := now();
    return new;
  end if;
  if new.client_id <> old.client_id then
    raise exception 'A record cannot be moved to another client' using errcode = 'P0001';
  end if;
  new.id := old.id; new.created_by := old.created_by; new.created_at := old.created_at;
  return new;
end;
$$;

-- SECURITY DEFINER: the cross-client check must see rows the caller can't (RLS).
create function nrr_private.guard_campaign() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.updated_by := coalesce(auth.uid(), new.updated_by);
  else
    new.updated_by := coalesce(auth.uid(), old.updated_by);
  end if;
  if new.analysis_id is not null and exists (
    select 1 from public.nrr_campaign_analyses a where a.id = new.analysis_id and a.client_id <> new.client_id
  ) then
    raise exception 'The analysis belongs to a different client' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

-- SECURITY DEFINER: the cross-client check must see rows the caller can't (RLS).
create function nrr_private.guard_linked_client() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_campaign uuid; v_reply uuid;
begin
  -- Nested IFs: each table only references its own columns.
  if tg_table_name = 'nrr_replies' then
    v_campaign := (to_jsonb(new) ->> 'campaign_id')::uuid;
    if v_campaign is not null and exists (
      select 1 from public.nrr_campaigns c where c.id = v_campaign and c.client_id <> new.client_id
    ) then
      raise exception 'The campaign belongs to a different client' using errcode = 'P0001';
    end if;
  elsif tg_table_name = 'nrr_revenue_entries' then
    v_reply := (to_jsonb(new) ->> 'reply_id')::uuid;
    if v_reply is not null and exists (
      select 1 from public.nrr_replies r where r.id = v_reply and r.client_id <> new.client_id
    ) then
      raise exception 'The reply belongs to a different client' using errcode = 'P0001';
    end if;
  end if;
  return new;
end;
$$;

-- Analyses are an immutable record.
create function nrr_private.refuse_update() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'This record cannot be changed' using errcode = 'P0001';
end;
$$;

create function nrr_private.workflow_history() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_entity text; v_action text; v_summary text;
begin
  if tg_table_name = 'nrr_campaign_analyses' then
    v_entity := 'campaign_analysis'; v_action := 'analysis_saved';
    v_summary := 'Customer database analysis (NRR 01) saved.';
  elsif tg_table_name = 'nrr_campaigns' then
    v_entity := 'campaign';
    if tg_op = 'INSERT' then v_action := 'campaign_created'; v_summary := format('Campaign draft "%s" created.', new.name);
    elsif new.brevo_campaign_id is distinct from old.brevo_campaign_id and new.brevo_campaign_id is not null then
      v_action := 'brevo_draft_recorded'; v_summary := format('Unsent Brevo draft %s recorded for "%s".', new.brevo_campaign_id, new.name);
    elsif new.status = 'archived' and old.status <> 'archived' then v_action := 'campaign_archived'; v_summary := format('Campaign "%s" archived.', new.name);
    else v_action := 'campaign_updated'; v_summary := format('Campaign "%s" updated.', new.name);
    end if;
  elsif tg_table_name = 'nrr_replies' then
    v_entity := 'reply';
    if tg_op = 'INSERT' then v_action := 'reply_analysed'; v_summary := format('Reply analysed (%s).', new.category);
    elsif new.lead_status is distinct from old.lead_status then v_action := 'lead_status_changed'; v_summary := format('Lead status set to %s.', new.lead_status);
    elsif new.archived_at is not null and old.archived_at is null then v_action := 'reply_archived'; v_summary := 'Reply archived.';
    else v_action := 'reply_updated'; v_summary := 'Reply updated.';
    end if;
  else
    v_entity := 'revenue_entry';
    if tg_op = 'INSERT' then v_action := 'revenue_recorded'; v_summary := format('Sale recorded: %s.', new.description);
    elsif new.archived_at is not null and old.archived_at is null then v_action := 'revenue_archived'; v_summary := 'Sale record archived.';
    else v_action := 'revenue_updated'; v_summary := format('Sale record updated (%s).', new.payment_status);
    end if;
  end if;
  perform nrr_private.audit(new.client_id, v_entity, new.id::text, v_action, v_summary);
  return null;
end;
$$;

create trigger nrr_campaign_analyses_guard before insert on public.nrr_campaign_analyses
  for each row execute function nrr_private.guard_workflow_row();
create trigger nrr_campaign_analyses_no_update before update on public.nrr_campaign_analyses
  for each row execute function nrr_private.refuse_update();
create trigger nrr_campaign_analyses_history after insert on public.nrr_campaign_analyses
  for each row execute function nrr_private.workflow_history();

create trigger nrr_campaigns_guard before insert or update on public.nrr_campaigns
  for each row execute function nrr_private.guard_workflow_row();
create trigger nrr_campaigns_guard_links before insert or update on public.nrr_campaigns
  for each row execute function nrr_private.guard_campaign();
create trigger nrr_campaigns_set_updated_at before update on public.nrr_campaigns
  for each row execute function nrr_private.set_updated_at();
create trigger nrr_campaigns_history after insert or update on public.nrr_campaigns
  for each row execute function nrr_private.workflow_history();

create trigger nrr_replies_guard before insert or update on public.nrr_replies
  for each row execute function nrr_private.guard_workflow_row();
create trigger nrr_replies_guard_links before insert or update on public.nrr_replies
  for each row execute function nrr_private.guard_linked_client();
create trigger nrr_replies_set_updated_at before update on public.nrr_replies
  for each row execute function nrr_private.set_updated_at();
create trigger nrr_replies_history after insert or update on public.nrr_replies
  for each row execute function nrr_private.workflow_history();

create trigger nrr_revenue_entries_guard before insert or update on public.nrr_revenue_entries
  for each row execute function nrr_private.guard_workflow_row();
create trigger nrr_revenue_entries_guard_links before insert or update on public.nrr_revenue_entries
  for each row execute function nrr_private.guard_linked_client();
create trigger nrr_revenue_entries_set_updated_at before update on public.nrr_revenue_entries
  for each row execute function nrr_private.set_updated_at();
create trigger nrr_revenue_entries_history after insert or update on public.nrr_revenue_entries
  for each row execute function nrr_private.workflow_history();

revoke all on function nrr_private.guard_workflow_row(), nrr_private.guard_campaign(), nrr_private.guard_linked_client(),
  nrr_private.refuse_update(), nrr_private.workflow_history() from public;

-- -----------------------------------------------------------------------------
-- Privileges (explicit, new nrr_ tables only) and Row Level Security
-- -----------------------------------------------------------------------------
revoke all on table public.nrr_campaign_analyses, public.nrr_campaigns, public.nrr_replies, public.nrr_revenue_entries
  from anon, authenticated;
grant select, insert on table public.nrr_campaign_analyses to authenticated;
grant select, insert, update on table public.nrr_campaigns to authenticated;
grant select, insert, update on table public.nrr_replies to authenticated;
grant select, insert, update on table public.nrr_revenue_entries to authenticated;

alter table public.nrr_campaign_analyses enable row level security;
alter table public.nrr_campaigns         enable row level security;
alter table public.nrr_replies           enable row level security;
alter table public.nrr_revenue_entries   enable row level security;

do $$
declare t text;
begin
  foreach t in array array['nrr_campaign_analyses', 'nrr_campaigns', 'nrr_replies', 'nrr_revenue_entries'] loop
    execute format('create policy "nrr staff view permitted client rows" on public.%I for select to authenticated using (nrr_private.can_view_client(client_id))', t);
    execute format('create policy "nrr staff insert for manageable clients" on public.%I for insert to authenticated with check (nrr_private.can_manage_client(client_id))', t);
  end loop;
  foreach t in array array['nrr_campaigns', 'nrr_replies', 'nrr_revenue_entries'] loop
    execute format('create policy "nrr staff update for manageable clients" on public.%I for update to authenticated using (nrr_private.can_manage_client(client_id)) with check (nrr_private.can_manage_client(client_id))', t);
  end loop;
end;
$$;
