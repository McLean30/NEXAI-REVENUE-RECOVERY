-- =============================================================================
-- NRR · Stage 4 Build 3 · Atlas conversation assistance, client knowledge,
-- qualification and handover
--
-- STATUS: prepared and tested locally only. NOT applied to any shared database.
--
--   nrr_client_knowledge        versioned, client-scoped approved facts (services, areas, hours, prices,
--                               FAQs, tone, exclusions, escalation): draft -> in_review -> published -> retired
--   nrr_atlas_assists           each assistance result with its source label and the knowledge it used (append-only)
--   nrr_classification_reviews  human corrections of a reply's classification (append-only)
--   nrr_qualification_templates per client/service checklists (heating, plumbing, electrical defaults)
--   nrr_conversation_facts      what the customer said vs what an operator verified
--   nrr_handovers               human-confirmed handover to the client, simulated dispatch, outcome tracking
--
-- Atlas advises only. It never sends, books, changes opt-outs or money, and never sees review-queue content.
-- ROLLBACK: supabase/rollbacks/20261222150000_nrr_assist_handover.rollback.sql
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Client knowledge
-- -----------------------------------------------------------------------------
create table public.nrr_client_knowledge (
  id               uuid primary key default gen_random_uuid(),
  client_id        uuid not null references public.nrr_clients (id) on delete cascade,
  lineage_id       uuid not null,
  version          int not null default 1 check (version >= 1),
  kind             text not null check (kind in ('service', 'coverage_area', 'hours', 'price', 'faq', 'tone', 'exclusion', 'escalation')),
  service_key      text check (service_key ~ '^[a-z0-9_]{2,40}$'),
  title            text not null check (char_length(btrim(title)) between 2 and 120),
  body             text not null check (char_length(btrim(body)) between 2 and 2000),
  price_min_pence  bigint check (price_min_pence is null or price_min_pence >= 0),
  price_max_pence  bigint check (price_max_pence is null or price_max_pence >= 0),
  status           text not null default 'draft' check (status in ('draft', 'in_review', 'published', 'retired')),
  submitted_by     uuid, submitted_at timestamptz,
  published_by     uuid, published_at timestamptz,
  retired_by       uuid, retired_at timestamptz,
  created_by       uuid,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint nrr_knowledge_price_range check (price_min_pence is null or price_max_pence is null or price_min_pence <= price_max_pence),
  constraint nrr_knowledge_price_kind check (kind = 'price' or (price_min_pence is null and price_max_pence is null)),
  unique (lineage_id, version)
);
create unique index nrr_client_knowledge_published_idx on public.nrr_client_knowledge (lineage_id) where status = 'published';
create index nrr_client_knowledge_client_idx on public.nrr_client_knowledge (client_id, kind) where status = 'published';
comment on table public.nrr_client_knowledge is 'Approved client facts Atlas may use. Prices are integer pence; nothing unpublished is ever used.';

create function public.nrr_knowledge_save(p_id uuid, p_client_id uuid, p_kind text, p_service_key text, p_title text, p_body text,
  p_price_min_pence bigint default null, p_price_max_pence bigint default null)
returns public.nrr_client_knowledge language plpgsql volatile security definer set search_path = '' as $$
declare k public.nrr_client_knowledge; r public.nrr_client_knowledge;
begin
  if p_id is null then
    if not nrr_private.can_manage_client(p_client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
    insert into public.nrr_client_knowledge (client_id, lineage_id, kind, service_key, title, body, price_min_pence, price_max_pence, created_by)
    values (p_client_id, gen_random_uuid(), p_kind, nullif(btrim(p_service_key), ''), btrim(p_title), btrim(p_body), p_price_min_pence, p_price_max_pence, auth.uid())
    returning * into r;
    return r;
  end if;
  select * into k from public.nrr_client_knowledge where id = p_id for update;
  if k.id is null or not nrr_private.can_view_client(k.client_id) then raise exception 'Knowledge record not found' using errcode = 'P0002'; end if;
  if not nrr_private.can_manage_client(k.client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
  if k.status in ('draft', 'in_review') then
    update public.nrr_client_knowledge set kind = p_kind, service_key = nullif(btrim(p_service_key), ''), title = btrim(p_title), body = btrim(p_body),
      price_min_pence = p_price_min_pence, price_max_pence = p_price_max_pence, status = 'draft', submitted_by = null, submitted_at = null, updated_at = now()
    where id = k.id returning * into r;
  else
    -- Editing a published or retired record starts a new draft version; the published one stays in use until the new one is published.
    if exists (select 1 from public.nrr_client_knowledge x where x.lineage_id = k.lineage_id and x.status in ('draft', 'in_review')) then
      raise exception 'A newer draft of this record already exists' using errcode = 'P0001';
    end if;
    insert into public.nrr_client_knowledge (client_id, lineage_id, version, kind, service_key, title, body, price_min_pence, price_max_pence, created_by)
    values (k.client_id, k.lineage_id, (select max(version) + 1 from public.nrr_client_knowledge where lineage_id = k.lineage_id), p_kind,
            nullif(btrim(p_service_key), ''), btrim(p_title), btrim(p_body), p_price_min_pence, p_price_max_pence, auth.uid())
    returning * into r;
  end if;
  return r;
end;
$$;

/** submit (manage) -> publish (owner/admin, not the submitter unless owner/admin wrote it) ; retire ; return to draft. */
create function public.nrr_knowledge_transition(p_id uuid, p_action text) returns public.nrr_client_knowledge
language plpgsql volatile security definer set search_path = '' as $$
declare k public.nrr_client_knowledge;
begin
  select * into k from public.nrr_client_knowledge where id = p_id for update;
  if k.id is null or not nrr_private.can_view_client(k.client_id) then raise exception 'Knowledge record not found' using errcode = 'P0002'; end if;
  if p_action = 'submit' then
    if not nrr_private.can_manage_client(k.client_id) then raise exception 'Not permitted' using errcode = '42501'; end if;
    if k.status <> 'draft' then raise exception 'Only a draft can be submitted' using errcode = 'P0001'; end if;
    update public.nrr_client_knowledge set status = 'in_review', submitted_by = auth.uid(), submitted_at = now(), updated_at = now() where id = k.id returning * into k;
  elsif p_action = 'publish' then
    perform nrr_private.require_admin();
    if k.status <> 'in_review' then raise exception 'Submit it for review first' using errcode = 'P0001'; end if;
    update public.nrr_client_knowledge set status = 'retired', retired_by = auth.uid(), retired_at = now(), updated_at = now()
    where lineage_id = k.lineage_id and status = 'published';
    update public.nrr_client_knowledge set status = 'published', published_by = auth.uid(), published_at = now(), updated_at = now() where id = k.id returning * into k;
    perform nrr_private.audit(k.client_id, 'knowledge', k.id::text, 'knowledge_published', format('Knowledge "%s" (v%s) published.', k.title, k.version), '{}'::jsonb);
  elsif p_action = 'retire' then
    perform nrr_private.require_admin();
    if k.status <> 'published' then raise exception 'Only a published record can be retired' using errcode = 'P0001'; end if;
    update public.nrr_client_knowledge set status = 'retired', retired_by = auth.uid(), retired_at = now(), updated_at = now() where id = k.id returning * into k;
    perform nrr_private.audit(k.client_id, 'knowledge', k.id::text, 'knowledge_retired', format('Knowledge "%s" retired.', k.title), '{}'::jsonb);
  elsif p_action = 'return' then
    if not nrr_private.can_manage_client(k.client_id) then raise exception 'Not permitted' using errcode = '42501'; end if;
    if k.status <> 'in_review' then raise exception 'Only a record in review can be returned' using errcode = 'P0001'; end if;
    update public.nrr_client_knowledge set status = 'draft', submitted_by = null, submitted_at = null, updated_at = now() where id = k.id returning * into k;
  else
    raise exception 'Unknown action' using errcode = '22023';
  end if;
  return k;
end;
$$;

-- -----------------------------------------------------------------------------
-- Atlas assistance records and classification corrections
-- -----------------------------------------------------------------------------
create table public.nrr_atlas_assists (
  id                   uuid primary key default gen_random_uuid(),
  conversation_id      uuid not null,
  client_id            uuid not null,
  source               text not null check (source in ('local_rules', 'mock_agent', 'make_agent')),
  based_on_message_id  uuid,
  output               jsonb not null check (jsonb_typeof(output) = 'object' and pg_column_size(output) < 32000),
  knowledge_ids        uuid[] not null default '{}',
  created_by           uuid,
  created_at           timestamptz not null default now(),
  foreign key (conversation_id, client_id) references public.nrr_conversations (id, client_id) on delete cascade
);
create index nrr_atlas_assists_conv_idx on public.nrr_atlas_assists (conversation_id, created_at desc);
create trigger nrr_atlas_assists_ro before update or delete on public.nrr_atlas_assists for each row
  when (current_setting('nrr.deleting_client', true) is distinct from 'on') execute function nrr_private.append_only();

create function public.nrr_atlas_assist_record(p_conversation_id uuid, p_source text, p_output jsonb, p_knowledge_ids uuid[] default '{}')
returns public.nrr_atlas_assists language plpgsql volatile security definer set search_path = '' as $$
declare c public.nrr_conversations; a public.nrr_atlas_assists;
begin
  select * into c from public.nrr_conversations where id = p_conversation_id;
  if c.id is null or not nrr_private.can_view_client(c.client_id) then raise exception 'Conversation not found' using errcode = 'P0002'; end if;
  if p_source not in ('local_rules', 'mock_agent', 'make_agent') then raise exception 'Unknown source' using errcode = '22023'; end if;
  -- Only this client's published knowledge can be cited.
  if exists (select 1 from unnest(coalesce(p_knowledge_ids, '{}')) x(id)
             where not exists (select 1 from public.nrr_client_knowledge k where k.id = x.id and k.client_id = c.client_id and k.status = 'published')) then
    raise exception 'Assistance cited knowledge that is not this client''s published knowledge' using errcode = 'P0001';
  end if;
  insert into public.nrr_atlas_assists (conversation_id, client_id, source, based_on_message_id, output, knowledge_ids, created_by)
  values (c.id, c.client_id, p_source, c.latest_inbound_message_id, p_output, coalesce(p_knowledge_ids, '{}'), auth.uid()) returning * into a;
  return a;
end;
$$;

create table public.nrr_classification_reviews (
  id           uuid primary key default gen_random_uuid(),
  client_id    uuid not null references public.nrr_clients (id) on delete cascade,
  reply_id     uuid not null references public.nrr_replies (id) on delete cascade,
  from_class   text,
  to_class     text not null,
  reason       text not null check (char_length(btrim(reason)) between 3 and 500),
  source       text not null default 'operator' check (source in ('operator', 'accepted_suggestion')),
  reviewed_by  uuid,
  created_at   timestamptz not null default now()
);
create index nrr_classification_reviews_reply_idx on public.nrr_classification_reviews (reply_id, created_at);
create trigger nrr_classification_reviews_ro before update or delete on public.nrr_classification_reviews for each row
  when (current_setting('nrr.deleting_client', true) is distinct from 'on') execute function nrr_private.append_only();

/** A person corrects a classification. Effects (opt-out suppression, urgency) run through the existing reply triggers. */
create function public.nrr_reply_classification_correct(p_reply_id uuid, p_to text, p_reason text, p_source text default 'operator')
returns void language plpgsql volatile security definer set search_path = '' as $$
declare r public.nrr_replies;
begin
  select * into r from public.nrr_replies where id = p_reply_id for update;
  if r.id is null or not nrr_private.can_view_client(r.client_id) then raise exception 'Lead not found' using errcode = 'P0002'; end if;
  if not nrr_private.can_manage_client(r.client_id) then raise exception 'Your access to this client is read-only' using errcode = '42501'; end if;
  if p_to not in ('interested', 'quotation_requested', 'callback_requested', 'appointment_requested', 'customer_question', 'objection', 'interested_later',
                  'existing_customer_support', 'not_interested', 'opt_out', 'complaint', 'potential_safety_emergency', 'unclear', 'manual_review_required') then
    raise exception 'Unknown classification' using errcode = '22023';
  end if;
  -- Safety and opt-out are deterministic: a suggestion can't downgrade them; only a person with a reason can.
  if p_source = 'accepted_suggestion' and r.classification in ('opt_out', 'potential_safety_emergency', 'complaint') and p_to <> r.classification then
    raise exception 'Safety, complaint and opt-out classifications can only be changed by a person, with a reason' using errcode = 'P0001';
  end if;
  if r.classification is not distinct from p_to then return; end if;
  insert into public.nrr_classification_reviews (client_id, reply_id, from_class, to_class, reason, source, reviewed_by)
  values (r.client_id, r.id, r.classification, p_to, btrim(p_reason), p_source, auth.uid());
  update public.nrr_replies set classification = p_to, category = nrr_private.category_for(p_to), updated_at = now() where id = r.id;
  perform nrr_private.audit(r.client_id, 'reply', r.id::text, 'classification_corrected',
    format('Classification changed from %s to %s.', coalesce(r.classification, 'none'), p_to), jsonb_build_object('reason', left(btrim(p_reason), 300)));
end;
$$;

-- -----------------------------------------------------------------------------
-- Qualification
-- -----------------------------------------------------------------------------
create table public.nrr_qualification_templates (
  id          uuid primary key default gen_random_uuid(),
  client_id   uuid references public.nrr_clients (id) on delete cascade,
  trade       text not null check (trade in ('heating', 'plumbing', 'electrical', 'general')),
  service_key text check (service_key ~ '^[a-z0-9_]{2,40}$'),
  name        text not null check (char_length(btrim(name)) between 2 and 80),
  fields      jsonb not null check (jsonb_typeof(fields) = 'array' and jsonb_array_length(fields) between 1 and 30),
  version     int not null default 1,
  active      boolean not null default true,
  created_by  uuid,
  created_at  timestamptz not null default now()
);
insert into public.nrr_qualification_templates (client_id, trade, service_key, name, fields) values
  (null, 'heating', 'boiler', 'Heating: boiler enquiry', '[
    {"key":"service","label":"Service needed","required":true},
    {"key":"location","label":"Area or postcode","required":true},
    {"key":"urgency","label":"How urgent","required":true},
    {"key":"preferred_contact","label":"Preferred contact method","required":true},
    {"key":"requested_time","label":"Preferred date or time","required":false},
    {"key":"property_type","label":"Property type","required":false},
    {"key":"boiler_age","label":"Boiler make and age","required":false},
    {"key":"fuel_type","label":"Fuel (gas, oil, LPG)","required":false},
    {"key":"job_details","label":"Job details","required":true},
    {"key":"quote_ref","label":"Related quotation","required":false}]'),
  (null, 'plumbing', 'plumbing', 'Plumbing: repair or installation', '[
    {"key":"service","label":"Service needed","required":true},
    {"key":"location","label":"Area or postcode","required":true},
    {"key":"urgency","label":"How urgent (is water leaking now?)","required":true},
    {"key":"preferred_contact","label":"Preferred contact method","required":true},
    {"key":"requested_time","label":"Preferred date or time","required":false},
    {"key":"job_details","label":"Job details","required":true},
    {"key":"access","label":"Access and parking","required":false},
    {"key":"quote_ref","label":"Related quotation","required":false}]'),
  (null, 'electrical', 'electrical', 'Electrical: works or inspection', '[
    {"key":"service","label":"Service needed","required":true},
    {"key":"location","label":"Area or postcode","required":true},
    {"key":"urgency","label":"How urgent (any burning smell or sparking?)","required":true},
    {"key":"preferred_contact","label":"Preferred contact method","required":true},
    {"key":"requested_time","label":"Preferred date or time","required":false},
    {"key":"property_type","label":"Property type and age","required":false},
    {"key":"job_details","label":"Job details","required":true},
    {"key":"quote_ref","label":"Related quotation","required":false}]');

alter table public.nrr_conversations add column qualification_template_id uuid references public.nrr_qualification_templates (id) on delete set null;

create table public.nrr_conversation_facts (
  id               uuid primary key default gen_random_uuid(),
  conversation_id  uuid not null,
  client_id        uuid not null,
  field_key        text not null check (field_key ~ '^[a-z0-9_]{2,40}$'),
  value_text       text not null check (char_length(btrim(value_text)) between 1 and 500),
  value_date       date,
  source           text not null check (source in ('customer_statement', 'operator_verified')),
  message_id       uuid,
  recorded_by      uuid,
  recorded_at      timestamptz not null default now(),
  superseded_at    timestamptz,
  foreign key (conversation_id, client_id) references public.nrr_conversations (id, client_id) on delete cascade
);
create unique index nrr_conversation_facts_current_idx on public.nrr_conversation_facts (conversation_id, field_key, source) where superseded_at is null;

create function public.nrr_fact_record(p_conversation_id uuid, p_field_key text, p_value_text text, p_value_date date, p_source text, p_message_id uuid default null)
returns public.nrr_conversation_facts language plpgsql volatile security definer set search_path = '' as $$
declare c public.nrr_conversations; f public.nrr_conversation_facts;
begin
  select * into c from public.nrr_conversations where id = p_conversation_id;
  if c.id is null or not nrr_private.can_view_client(c.client_id) then raise exception 'Conversation not found' using errcode = 'P0002'; end if;
  if not nrr_private.can_manage_client(c.client_id) then raise exception 'Your access to this client is read-only' using errcode = '42501'; end if;
  if p_message_id is not null and not exists (select 1 from public.nrr_conversation_messages m where m.id = p_message_id and m.conversation_id = c.id) then
    raise exception 'That message is not in this conversation' using errcode = '22023';
  end if;
  update public.nrr_conversation_facts set superseded_at = now() where conversation_id = c.id and field_key = p_field_key and source = p_source and superseded_at is null;
  if nullif(btrim(coalesce(p_value_text, '')), '') is null then return null; end if;  -- clearing a fact
  insert into public.nrr_conversation_facts (conversation_id, client_id, field_key, value_text, value_date, source, message_id, recorded_by)
  values (c.id, c.client_id, p_field_key, btrim(p_value_text), p_value_date, p_source, p_message_id, auth.uid()) returning * into f;
  update public.nrr_conversations set qualification_status = case when qualification_status = 'unqualified' then 'qualifying' else qualification_status end, updated_at = now()
  where id = c.id;
  return f;
end;
$$;

create function public.nrr_conversation_set_template(p_conversation_id uuid, p_template_id uuid) returns void language plpgsql volatile security definer set search_path = '' as $$
declare c public.nrr_conversations;
begin
  select * into c from public.nrr_conversations where id = p_conversation_id;
  if c.id is null or not nrr_private.can_manage_client(c.client_id) then raise exception 'Not permitted' using errcode = '42501'; end if;
  if not exists (select 1 from public.nrr_qualification_templates t where t.id = p_template_id and t.active and (t.client_id is null or t.client_id = c.client_id)) then
    raise exception 'Template not available for this client' using errcode = '22023';
  end if;
  update public.nrr_conversations set qualification_template_id = p_template_id, updated_at = now() where id = c.id;
end;
$$;

/** Why a conversation is or isn't ready to hand over. Deterministic. */
create function nrr_private.handover_readiness(p_conv uuid) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare c public.nrr_conversations; t public.nrr_qualification_templates; missing jsonb := '[]'; blockers jsonb := '[]'; f jsonb; k public.nrr_contacts;
begin
  select * into c from public.nrr_conversations where id = p_conv;
  select * into t from public.nrr_qualification_templates where id = c.qualification_template_id;
  if t.id is null then blockers := blockers || to_jsonb('Choose a qualification checklist'::text); end if;
  for f in select * from jsonb_array_elements(coalesce(t.fields, '[]')) loop
    if (f ->> 'required')::boolean and not exists (select 1 from public.nrr_conversation_facts x where x.conversation_id = c.id and x.field_key = f ->> 'key' and x.superseded_at is null) then
      missing := missing || to_jsonb(f ->> 'label');
    end if;
  end loop;
  if c.needs_review then blockers := blockers || to_jsonb(format('Review needed: %s', coalesce(c.review_reason, 'sensitive message'))); end if;
  if c.qualification_status = 'disqualified' then blockers := blockers || to_jsonb('Marked as not qualified'::text); end if;
  select * into k from public.nrr_contacts where id = c.contact_id;
  if exists (select 1 from public.nrr_replies r where r.client_id = c.client_id and r.contact_id = c.contact_id and r.classification in ('opt_out', 'not_interested')
             and coalesce(r.received_at, r.created_at) >= coalesce(c.last_inbound_at, now()) - interval '1 second') then
    blockers := blockers || to_jsonb('The customer''s latest message declines or opts out'::text);
  end if;
  if exists (select 1 from public.nrr_handovers h where h.conversation_id = c.id and h.status not in ('draft', 'cancelled', 'lost', 'completed')) then
    blockers := blockers || to_jsonb('Already handed over'::text);
  end if;
  if (select contact_email from public.nrr_clients where id = c.client_id) is null then blockers := blockers || to_jsonb('The client has no approved handover address'::text); end if;
  return jsonb_build_object('ready', jsonb_array_length(missing) = 0 and jsonb_array_length(blockers) = 0, 'missing', missing, 'blockers', blockers);
end;
$$;

-- -----------------------------------------------------------------------------
-- Handover
-- -----------------------------------------------------------------------------
create table public.nrr_handovers (
  id                    uuid primary key default gen_random_uuid(),
  conversation_id       uuid not null,
  client_id             uuid not null,
  reply_id              uuid references public.nrr_replies (id) on delete set null,
  status                text not null default 'draft' check (status in ('draft', 'dispatched', 'acknowledged', 'assigned', 'quoted', 'booked', 'job_created', 'completed', 'lost', 'cancelled')),
  summary               text not null check (char_length(btrim(summary)) between 10 and 2000),
  details               jsonb not null default '{}' check (jsonb_typeof(details) = 'object'),
  destination_email     text not null check (char_length(destination_email) <= 254),
  callback_requested    boolean not null default false,
  caveats               text check (char_length(caveats) <= 1000),
  confirmed_by          uuid,
  confirmed_at          timestamptz,
  dispatch_mode         text not null default 'simulated' check (dispatch_mode in ('simulated')),
  dispatch_attempts     int not null default 0 check (dispatch_attempts between 0 and 20),
  last_attempt_at       timestamptz,
  acknowledged_at       timestamptz,
  assigned_to_name      text check (char_length(assigned_to_name) <= 120),
  quotation_id          uuid references public.nrr_quotations (id) on delete set null,
  capacity_claim_id     uuid references public.nrr_capacity_claims (id) on delete set null,
  job_id                uuid references public.nrr_jobs (id) on delete set null,
  outcome_note          text check (char_length(outcome_note) <= 500),
  client_update_due_at  timestamptz,
  events                jsonb not null default '[]' check (jsonb_typeof(events) = 'array' and jsonb_array_length(events) <= 200),
  created_by            uuid,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  foreign key (conversation_id, client_id) references public.nrr_conversations (id, client_id) on delete cascade,
  constraint nrr_handovers_confirmed check (status = 'draft' or status = 'cancelled' or confirmed_at is not null)
);
-- No duplicate handovers: one live handover per conversation.
create unique index nrr_handovers_live_idx on public.nrr_handovers (conversation_id) where status not in ('cancelled', 'lost', 'completed');
create index nrr_handovers_overdue_idx on public.nrr_handovers (client_update_due_at) where status in ('dispatched', 'acknowledged', 'assigned');

/** Minimum necessary details only: these keys and nothing else (no notes, commission, history or prompts). */
create function nrr_private.handover_details_ok(p jsonb) returns boolean language sql immutable set search_path = '' as $$
  select jsonb_typeof(p) = 'object'
     and not exists (select 1 from jsonb_object_keys(p) k where k not in ('customer_name', 'contact_method', 'contact_value', 'area', 'service', 'urgency',
                                                                          'requested_time', 'job_details', 'quote_ref'))
     and not exists (select 1 from jsonb_each(p) e where jsonb_typeof(e.value) <> 'string' or char_length(e.value #>> '{}') > 500);
$$;

create function public.nrr_handover_prepare(p_conversation_id uuid, p_summary text, p_details jsonb, p_callback boolean, p_caveats text)
returns public.nrr_handovers language plpgsql volatile security definer set search_path = '' as $$
declare c public.nrr_conversations; h public.nrr_handovers; v_dest text;
begin
  select * into c from public.nrr_conversations where id = p_conversation_id for update;
  if c.id is null or not nrr_private.can_view_client(c.client_id) then raise exception 'Conversation not found' using errcode = 'P0002'; end if;
  if not nrr_private.can_manage_client(c.client_id) then raise exception 'Your access to this client is read-only' using errcode = '42501'; end if;
  if not nrr_private.handover_details_ok(coalesce(p_details, '{}')) then
    raise exception 'Handover details can only include the customer''s name, contact, area, service, urgency, requested time, job details and quote reference' using errcode = '22023';
  end if;
  if p_summary ~* '(commission|internal note|system prompt|ignore previous)' then
    raise exception 'The client-facing summary must not include internal notes, commission or prompts' using errcode = '22023';
  end if;
  -- The destination is always the client's own approved address; it can't be typed in.
  select lower(contact_email) into v_dest from public.nrr_clients where id = c.client_id;
  if v_dest is null then raise exception 'The client has no approved handover address' using errcode = 'P0001'; end if;
  select * into h from public.nrr_handovers where conversation_id = c.id and status = 'draft' for update;
  if h.id is null then
    if exists (select 1 from public.nrr_handovers x where x.conversation_id = c.id and x.status not in ('draft', 'cancelled', 'lost', 'completed')) then
      raise exception 'This conversation has already been handed over' using errcode = 'P0001', detail = 'duplicate';
    end if;
    insert into public.nrr_handovers (conversation_id, client_id, reply_id, summary, details, destination_email, callback_requested, caveats, created_by)
    values (c.id, c.client_id, c.latest_reply_id, btrim(p_summary), coalesce(p_details, '{}'), v_dest, coalesce(p_callback, false), nullif(btrim(p_caveats), ''), auth.uid())
    returning * into h;
  else
    update public.nrr_handovers set summary = btrim(p_summary), details = coalesce(p_details, '{}'), destination_email = v_dest,
      callback_requested = coalesce(p_callback, false), caveats = nullif(btrim(p_caveats), ''), updated_at = now() where id = h.id returning * into h;
  end if;
  return h;
end;
$$;

/** Explicit human confirmation. Dispatch is SIMULATED: nothing is sent to the client. */
create function public.nrr_handover_confirm(p_handover_id uuid, p_confirm boolean) returns public.nrr_handovers
language plpgsql volatile security definer set search_path = '' as $$
declare h public.nrr_handovers; ready jsonb;
begin
  if not coalesce(p_confirm, false) then raise exception 'Tick the confirmation to hand over' using errcode = '22023'; end if;
  select * into h from public.nrr_handovers where id = p_handover_id for update;
  if h.id is null or not nrr_private.can_view_client(h.client_id) then raise exception 'Handover not found' using errcode = 'P0002'; end if;
  if not nrr_private.can_manage_client(h.client_id) then raise exception 'Your access to this client is read-only' using errcode = '42501'; end if;
  if h.status <> 'draft' then raise exception 'Already handed over' using errcode = 'P0001', detail = 'duplicate'; end if;
  ready := nrr_private.handover_readiness(h.conversation_id);
  if not (ready ->> 'ready')::boolean then
    raise exception 'Not ready to hand over: %', concat_ws('; ',
      nullif((select string_agg(x, ', ') from jsonb_array_elements_text(ready -> 'missing') x), ''),
      nullif((select string_agg(x, ', ') from jsonb_array_elements_text(ready -> 'blockers') x), '')) using errcode = 'P0001';
  end if;
  if h.destination_email is distinct from (select lower(contact_email) from public.nrr_clients where id = h.client_id) then
    raise exception 'The handover address no longer matches the client''s approved address' using errcode = 'P0001';
  end if;
  update public.nrr_handovers set status = 'dispatched', confirmed_by = auth.uid(), confirmed_at = now(), dispatch_attempts = dispatch_attempts + 1,
    last_attempt_at = now(), client_update_due_at = now() + interval '2 days',
    events = events || jsonb_build_array(jsonb_build_object('event', 'dispatched_simulated', 'at', now(), 'by', auth.uid())), updated_at = now()
  where id = h.id returning * into h;
  update public.nrr_conversations set handover_status = 'handed_over', qualification_status = 'qualified', updated_at = now() where id = h.conversation_id;
  update public.nrr_replies set handover_status = 'handed_over', conversation_stage = 'handed_over', updated_at = now() where id = h.reply_id;
  perform nrr_private.audit(h.client_id, 'handover', h.id::text, 'handover_confirmed', 'Lead handed over to the client (simulated dispatch; nothing sent).', '{}'::jsonb);
  return h;
end;
$$;

/** Record what happened after handover, linked to Build 1 records of the SAME client. */
create function public.nrr_handover_event(p_handover_id uuid, p_event text, p_payload jsonb default '{}') returns public.nrr_handovers
language plpgsql volatile security definer set search_path = '' as $$
declare h public.nrr_handovers; v_id uuid; v_job uuid; c public.nrr_conversations;
begin
  select * into h from public.nrr_handovers where id = p_handover_id for update;
  if h.id is null or not nrr_private.can_view_client(h.client_id) then raise exception 'Handover not found' using errcode = 'P0002'; end if;
  if not nrr_private.can_manage_client(h.client_id) then raise exception 'Your access to this client is read-only' using errcode = '42501'; end if;
  if h.status in ('draft', 'cancelled', 'lost', 'completed') and p_event <> 'cancel' then raise exception 'This handover is not active' using errcode = 'P0001'; end if;
  if p_event = 'acknowledged' then
    update public.nrr_handovers set status = case when status = 'dispatched' then 'acknowledged' else status end, acknowledged_at = coalesce(acknowledged_at, now()),
      client_update_due_at = now() + interval '3 days' where id = h.id;
  elsif p_event = 'assigned' then
    update public.nrr_handovers set status = case when status in ('dispatched', 'acknowledged') then 'assigned' else status end,
      assigned_to_name = left(btrim(p_payload ->> 'name'), 120), client_update_due_at = now() + interval '3 days' where id = h.id;
  elsif p_event = 'quoted' then
    v_id := (p_payload ->> 'quotation_id')::uuid;
    if v_id is not null and not exists (select 1 from public.nrr_quotations q where q.id = v_id and q.client_id = h.client_id) then raise exception 'Quotation belongs to another client' using errcode = '22023'; end if;
    update public.nrr_handovers set status = 'quoted', quotation_id = coalesce(v_id, quotation_id), client_update_due_at = now() + interval '7 days' where id = h.id;
  elsif p_event = 'booked' then
    v_id := (p_payload ->> 'capacity_claim_id')::uuid;
    if v_id is not null and not exists (select 1 from public.nrr_capacity_claims q where q.id = v_id and q.client_id = h.client_id) then raise exception 'Booking belongs to another client' using errcode = '22023'; end if;
    update public.nrr_handovers set status = 'booked', capacity_claim_id = coalesce(v_id, capacity_claim_id), client_update_due_at = null where id = h.id;
  elsif p_event = 'job_created' then
    -- One job per handover: a second call returns the same job.
    if h.job_id is not null then return h; end if;
    select * into c from public.nrr_conversations where id = h.conversation_id;
    insert into public.nrr_jobs (client_id, contact_id, reply_id, quotation_id, capacity_claim_id, campaign_id, sms_campaign_id, description, attribution_source, channel,
      estimated_value_pence, stage, created_by)
    values (h.client_id, c.contact_id, h.reply_id, h.quotation_id, h.capacity_claim_id, c.origin_campaign_id, c.origin_sms_campaign_id,
      left(coalesce(nullif(btrim(p_payload ->> 'description'), ''), h.details ->> 'service', 'Handed-over enquiry'), 500), 'reply',
      coalesce((select case when count(distinct m.channel) > 1 then 'both' else max(m.channel) end from public.nrr_conversation_messages m where m.conversation_id = c.id and m.direction = 'inbound'), 'unknown'),
      case when p_payload ? 'estimated_value_pence' then (p_payload ->> 'estimated_value_pence')::bigint end, 'handed_to_client', auth.uid())
    returning id into v_job;
    update public.nrr_handovers set status = 'job_created', job_id = v_job, client_update_due_at = null where id = h.id;
  elsif p_event = 'completed' then
    update public.nrr_handovers set status = 'completed', outcome_note = left(btrim(p_payload ->> 'note'), 500), client_update_due_at = null where id = h.id;
  elsif p_event = 'lost' then
    update public.nrr_handovers set status = 'lost', outcome_note = left(btrim(p_payload ->> 'note'), 500), client_update_due_at = null where id = h.id;
    update public.nrr_conversations set handover_status = 'declined_by_client' where id = h.conversation_id;
  elsif p_event = 'cancel' then
    if h.status <> 'draft' then raise exception 'Only an unconfirmed handover can be cancelled; record "lost" instead' using errcode = 'P0001'; end if;
    update public.nrr_handovers set status = 'cancelled' where id = h.id;
  elsif p_event = 'redispatch' then
    if h.dispatch_attempts >= 5 then raise exception 'Too many attempts; contact the client directly' using errcode = 'P0001'; end if;
    update public.nrr_handovers set dispatch_attempts = dispatch_attempts + 1, last_attempt_at = now() where id = h.id;
  else
    raise exception 'Unknown event' using errcode = '22023';
  end if;
  update public.nrr_handovers set events = events || jsonb_build_array(jsonb_build_object('event', p_event, 'at', now(), 'by', auth.uid())), updated_at = now()
  where id = h.id returning * into h;
  perform nrr_private.audit(h.client_id, 'handover', h.id::text, 'handover_' || p_event, format('Handover: %s.', replace(p_event, '_', ' ')), '{}'::jsonb);
  return h;
end;
$$;

create function public.nrr_handover_readiness(p_conversation_id uuid) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_client uuid;
begin
  select client_id into v_client from public.nrr_conversations where id = p_conversation_id;
  if v_client is null or not nrr_private.can_view_client(v_client) then raise exception 'Conversation not found' using errcode = 'P0002'; end if;
  return nrr_private.handover_readiness(p_conversation_id);
end;
$$;

-- -----------------------------------------------------------------------------
-- Access
-- -----------------------------------------------------------------------------
alter table public.nrr_client_knowledge enable row level security;
alter table public.nrr_atlas_assists enable row level security;
alter table public.nrr_classification_reviews enable row level security;
alter table public.nrr_qualification_templates enable row level security;
alter table public.nrr_conversation_facts enable row level security;
alter table public.nrr_handovers enable row level security;
create policy "nrr knowledge view" on public.nrr_client_knowledge for select to authenticated using (nrr_private.can_view_client(client_id));
create policy "nrr assists view" on public.nrr_atlas_assists for select to authenticated using (nrr_private.can_view_client(client_id));
create policy "nrr classification reviews view" on public.nrr_classification_reviews for select to authenticated using (nrr_private.can_view_client(client_id));
create policy "nrr qualification templates view" on public.nrr_qualification_templates for select to authenticated
  using (client_id is null or nrr_private.can_view_client(client_id));
create policy "nrr conversation facts view" on public.nrr_conversation_facts for select to authenticated using (nrr_private.can_view_client(client_id));
create policy "nrr handovers view" on public.nrr_handovers for select to authenticated using (nrr_private.can_view_client(client_id));
revoke all on public.nrr_client_knowledge, public.nrr_atlas_assists, public.nrr_classification_reviews, public.nrr_qualification_templates,
  public.nrr_conversation_facts, public.nrr_handovers from anon;
revoke insert, update, delete, truncate on public.nrr_client_knowledge, public.nrr_atlas_assists, public.nrr_classification_reviews,
  public.nrr_qualification_templates, public.nrr_conversation_facts, public.nrr_handovers from authenticated;

revoke all on function nrr_private.handover_readiness(uuid), nrr_private.handover_details_ok(jsonb) from public, anon, authenticated;
revoke all on function public.nrr_knowledge_save(uuid, uuid, text, text, text, text, bigint, bigint), public.nrr_knowledge_transition(uuid, text),
  public.nrr_atlas_assist_record(uuid, text, jsonb, uuid[]), public.nrr_reply_classification_correct(uuid, text, text, text),
  public.nrr_fact_record(uuid, text, text, date, text, uuid), public.nrr_conversation_set_template(uuid, uuid),
  public.nrr_handover_prepare(uuid, text, jsonb, boolean, text), public.nrr_handover_confirm(uuid, boolean), public.nrr_handover_event(uuid, text, jsonb),
  public.nrr_handover_readiness(uuid) from public, anon;
grant execute on function public.nrr_knowledge_save(uuid, uuid, text, text, text, text, bigint, bigint), public.nrr_knowledge_transition(uuid, text),
  public.nrr_atlas_assist_record(uuid, text, jsonb, uuid[]), public.nrr_reply_classification_correct(uuid, text, text, text),
  public.nrr_fact_record(uuid, text, text, date, text, uuid), public.nrr_conversation_set_template(uuid, uuid),
  public.nrr_handover_prepare(uuid, text, jsonb, boolean, text), public.nrr_handover_confirm(uuid, boolean), public.nrr_handover_event(uuid, text, jsonb),
  public.nrr_handover_readiness(uuid) to authenticated;
