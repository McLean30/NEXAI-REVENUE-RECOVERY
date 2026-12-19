-- =============================================================================
-- Revenue Recovery: multichannel customer database (email + SMS foundations)
--
-- Adds, without rewriting any existing contact:
--   * nrr_contacts: an SMS-capable mobile number (E.164) kept separately from
--     the general telephone number; SMS marketing eligibility with its own
--     evidence (possession of a mobile number is NEVER eligibility: it starts
--     "unknown" and only an owner/admin can verify it, with consent evidence);
--     preferred channel; last contact / last response per channel; service
--     history (last completed service, next service due); historical customer
--     value in pence (null = unknown, never 0); postcode and locality; and
--     outstanding quotation references.
--   * nrr_contact_suppressions: a channel (email | sms | all) and a phone
--     number. SMS suppressions never carry an email address, so they can't
--     block email; "all" blocks every channel. History (lifting) is unchanged.
--   * nrr_quotations: quotations per client and customer (foundation for lost
--     quotation recovery). Amounts in pence; unknown amounts stay null.
--   * nrr_private.contact_sms_number(contact): the number SMS may use: the
--     explicit mobile, or an existing UK mobile in the telephone field.
--
-- Same phone/email under different clients stays separate (everything is
-- per client). Rollback: supabase/rollbacks/20261219120000_nrr_multichannel_contacts.rollback.sql
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Contacts
-- -----------------------------------------------------------------------------
alter table public.nrr_contacts
  add column mobile_e164                 text check (mobile_e164 is null or mobile_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  add column sms_eligibility_status      text not null default 'unknown'
                                           check (sms_eligibility_status in ('unknown', 'pending_review', 'consent_recorded', 'verified_eligible', 'ineligible')),
  add column sms_consent_date            date,
  add column sms_consent_source          text check (char_length(sms_consent_source) <= 300),
  add column sms_evidence_reference      text check (char_length(sms_evidence_reference) <= 300),
  add column sms_eligibility_reviewed_by uuid,
  add column sms_eligibility_reviewed_at timestamptz,
  add column preferred_channel           text check (preferred_channel is null or preferred_channel in ('email', 'sms', 'phone', 'none')),
  add column last_email_contact_at       timestamptz,
  add column last_sms_contact_at         timestamptz,
  add column last_email_response_at      timestamptz,
  add column last_sms_response_at        timestamptz,
  add column postcode                    text check (postcode is null or (char_length(postcode) between 2 and 10 and postcode = upper(btrim(postcode)))),
  add column locality                    text check (char_length(locality) <= 100),
  add column last_completed_service      text check (char_length(last_completed_service) <= 200),
  add column last_service_date           date,
  add column next_service_due            date,
  add column historical_value_pence      bigint check (historical_value_pence is null or historical_value_pence >= 0),
  add column outstanding_quote_refs      text[] not null default '{}' check (cardinality(outstanding_quote_refs) <= 20);
comment on column public.nrr_contacts.mobile_e164 is 'SMS-capable mobile number (E.164). Having a mobile never means the customer may be marketed to by SMS: see sms_eligibility_status.';
comment on column public.nrr_contacts.historical_value_pence is 'Known historical customer value in GBP pence. NULL = unknown (never shown as £0).';
alter table public.nrr_contacts drop constraint nrr_contacts_email_or_phone;
alter table public.nrr_contacts add constraint nrr_contacts_email_or_phone check (email is not null or phone is not null or mobile_e164 is not null);
-- A mobile-only customer appears once per client (email/phone customers already have their own unique keys).
create unique index nrr_contacts_client_mobile_only_idx on public.nrr_contacts (client_id, mobile_e164)
  where email is null and phone is null and mobile_e164 is not null;
create index nrr_contacts_client_mobile_idx on public.nrr_contacts (client_id, mobile_e164) where mobile_e164 is not null;
create index nrr_contacts_next_service_idx on public.nrr_contacts (client_id, next_service_due) where next_service_due is not null;

/** The number SMS may use for this contact: the explicit mobile, else an existing UK mobile in the telephone field. */
create function nrr_private.contact_sms_number(p_mobile text, p_phone text) returns text
language sql immutable set search_path = '' as $$
  select coalesce(p_mobile, case when p_phone ~ '^\+447([1-57-9][0-9]{8}|624[0-9]{6})$' then p_phone end);
$$;

/**
 * SMS eligibility: never verified on creation or import; verifying needs an
 * owner/admin and some consent evidence. Every change is recorded.
 */
create function nrr_private.guard_contact_sms() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if new.sms_eligibility_status = 'verified_eligible' then new.sms_eligibility_status := 'pending_review'; end if;
    new.sms_eligibility_reviewed_by := null;
    new.sms_eligibility_reviewed_at := null;
    return new;
  end if;
  if new.sms_eligibility_status is distinct from old.sms_eligibility_status then
    if new.sms_eligibility_status = 'verified_eligible' then
      if auth.uid() is not null and not nrr_private.is_admin() then
        raise exception 'Only an owner or admin can verify a customer for SMS marketing' using errcode = '42501';
      end if;
      if new.sms_consent_date is null and nullif(btrim(coalesce(new.sms_evidence_reference, '')), '') is null
         and nullif(btrim(coalesce(new.sms_consent_source, '')), '') is null then
        raise exception 'SMS marketing eligibility needs consent evidence (date, source or reference)' using errcode = 'P0001';
      end if;
      if nrr_private.contact_sms_number(new.mobile_e164, new.phone) is null then
        raise exception 'This customer has no mobile number for SMS' using errcode = 'P0001';
      end if;
    end if;
    new.sms_eligibility_reviewed_by := auth.uid();
    new.sms_eligibility_reviewed_at := now();
  else
    new.sms_eligibility_reviewed_by := old.sms_eligibility_reviewed_by;
    new.sms_eligibility_reviewed_at := old.sms_eligibility_reviewed_at;
  end if;
  -- A changed mobile number can't keep an SMS verification made for the old one.
  if new.mobile_e164 is distinct from old.mobile_e164 and old.sms_eligibility_status = 'verified_eligible'
     and new.sms_eligibility_status = 'verified_eligible' then
    new.sms_eligibility_status := 'pending_review';
    new.sms_eligibility_reviewed_by := auth.uid();
    new.sms_eligibility_reviewed_at := now();
  end if;
  return new;
end;
$$;
create trigger nrr_contacts_guard_sms before insert or update on public.nrr_contacts
  for each row execute function nrr_private.guard_contact_sms();

create function nrr_private.contact_sms_history() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.sms_eligibility_status is distinct from old.sms_eligibility_status then
    perform nrr_private.log_contact_event(new.client_id, new.id, 'eligibility_changed',
      format('SMS eligibility changed from %s to %s.', replace(old.sms_eligibility_status, '_', ' '), replace(new.sms_eligibility_status, '_', ' ')),
      jsonb_build_object('channel', 'sms', 'from', old.sms_eligibility_status, 'to', new.sms_eligibility_status), 'manual');
  end if;
  return null;
end;
$$;
create trigger nrr_contacts_sms_history after update on public.nrr_contacts
  for each row execute function nrr_private.contact_sms_history();

-- -----------------------------------------------------------------------------
-- Channel suppressions (opt-outs). History = lifted rows, unchanged.
-- -----------------------------------------------------------------------------
alter table public.nrr_contact_suppressions alter column email drop not null;
alter table public.nrr_contact_suppressions
  add column channel    text not null default 'email' check (channel in ('email', 'sms', 'all')),
  add column phone_e164 text check (phone_e164 is null or phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  add constraint nrr_suppressions_channel_target check (
    (channel = 'email' and email is not null and phone_e164 is null)
    or (channel = 'sms' and email is null and phone_e164 is not null)
    or (channel = 'all' and (email is not null or phone_e164 is not null)));
create unique index nrr_contact_suppressions_active_phone_idx on public.nrr_contact_suppressions (client_id, phone_e164)
  where lifted_at is null and phone_e164 is not null;

create or replace function nrr_private.guard_suppression() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.created_by := coalesce(auth.uid(), new.created_by);
    new.created_at := now();
    new.lifted_at := null;
    new.lifted_by := null;
    new.lift_reason := null;
    return new;
  end if;
  -- Only lifting is allowed, once, by an owner/admin, with a reason.
  if old.lifted_at is not null then
    raise exception 'This suppression has already been lifted' using errcode = 'P0001';
  end if;
  if row(new.client_id, new.email, new.phone_e164, new.channel, new.reason, new.notes, new.source, new.import_id, new.created_by, new.created_at)
     is distinct from row(old.client_id, old.email, old.phone_e164, old.channel, old.reason, old.notes, old.source, old.import_id, old.created_by, old.created_at) then
    raise exception 'Suppressions cannot be edited' using errcode = 'P0001';
  end if;
  if new.lift_reason is null then
    raise exception 'A reason is required to lift a suppression' using errcode = 'P0001';
  end if;
  if auth.uid() is not null and not nrr_private.is_admin() then
    raise exception 'Only an owner or admin can lift a suppression' using errcode = '42501';
  end if;
  new.lifted_at := now();
  new.lifted_by := auth.uid();
  return new;
end;
$$;

create or replace function nrr_private.suppression_history() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_contact uuid;
  v_label text := case new.channel when 'sms' then 'SMS ' when 'all' then 'all-channel ' else '' end;
begin
  if new.email is not null then
    select c.id into v_contact from public.nrr_contacts c where c.client_id = new.client_id and c.email = new.email;
  end if;
  if v_contact is null and new.phone_e164 is not null then
    select c.id into v_contact from public.nrr_contacts c
    where c.client_id = new.client_id and nrr_private.contact_sms_number(c.mobile_e164, c.phone) = new.phone_e164 limit 1;
  end if;
  if tg_op = 'INSERT' then
    if v_contact is not null then
      perform nrr_private.log_contact_event(new.client_id, v_contact, 'suppressed',
        format('Suppressed %s(%s).', v_label, replace(new.reason::text, '_', ' ')), jsonb_build_object('reason', new.reason, 'channel', new.channel), new.source);
    end if;
    perform nrr_private.audit(new.client_id, 'suppression', new.id::text, 'suppression_added',
      format('%sSuppression added (%s, %s).', initcap(v_label), replace(new.reason::text, '_', ' '), new.source),
      jsonb_build_object('reason', new.reason, 'source', new.source, 'channel', new.channel));
  else
    if v_contact is not null then
      perform nrr_private.log_contact_event(new.client_id, v_contact, 'suppression_lifted',
        format('%sSuppression lifted by an administrator.', initcap(v_label)), jsonb_build_object('reason', new.lift_reason, 'channel', new.channel), 'manual');
    end if;
    perform nrr_private.audit(new.client_id, 'suppression', new.id::text, 'suppression_lifted',
      'Suppression lifted by an administrator.', jsonb_build_object('lift_reason', new.lift_reason, 'channel', new.channel));
  end if;
  return null;
end;
$$;

-- -----------------------------------------------------------------------------
-- Quotations (lost quotation recovery foundation)
-- -----------------------------------------------------------------------------
create table public.nrr_quotations (
  id           uuid primary key default gen_random_uuid(),
  client_id    uuid not null references public.nrr_clients (id) on delete cascade,
  contact_id   uuid,
  reference    text not null check (char_length(btrim(reference)) between 1 and 100),
  description  text check (char_length(description) <= 500),
  amount_pence bigint check (amount_pence is null or amount_pence >= 0),
  status       text not null default 'outstanding' check (status in ('outstanding', 'accepted', 'lost', 'expired', 'withdrawn')),
  issued_on    date,
  expires_on   date,
  source       text not null default 'manual' check (source in ('manual', 'import')),
  created_by   uuid references public.nrr_staff (user_id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (client_id, reference),
  foreign key (contact_id, client_id) references public.nrr_contacts (id, client_id) on delete cascade
);
comment on column public.nrr_quotations.amount_pence is 'Quoted value in GBP pence. NULL = unknown (never shown as £0).';
create index nrr_quotations_client_status_idx on public.nrr_quotations (client_id, status);
create trigger nrr_quotations_set_updated_at before update on public.nrr_quotations
  for each row execute function nrr_private.set_updated_at();

revoke all on table public.nrr_quotations from anon, authenticated;
grant select, insert, update on table public.nrr_quotations to authenticated;
alter table public.nrr_quotations enable row level security;
create policy "nrr staff view permitted client rows" on public.nrr_quotations for select to authenticated using (nrr_private.can_view_client(client_id));
create policy "nrr staff insert for manageable clients" on public.nrr_quotations for insert to authenticated with check (nrr_private.can_manage_client(client_id));
create policy "nrr staff update for manageable clients" on public.nrr_quotations for update to authenticated
  using (nrr_private.can_manage_client(client_id)) with check (nrr_private.can_manage_client(client_id));

revoke all on function nrr_private.guard_contact_sms(), nrr_private.contact_sms_history() from public, anon, authenticated;
revoke all on function nrr_private.contact_sms_number(text, text) from public, anon;
grant execute on function nrr_private.contact_sms_number(text, text) to authenticated;

-- -----------------------------------------------------------------------------
-- Imports: mobile numbers, SMS consent signals, service history, customer value
-- and quotation references. Same all-or-nothing staging as before; existing
-- customers are never overwritten (fill_blanks only fills empty fields) and
-- SMS eligibility of existing customers is never changed by an import.
-- Rows without an email are matched by telephone, mobile or reference within
-- the SAME client only.
-- -----------------------------------------------------------------------------
drop function nrr_private.staged_import_rows(uuid, uuid);
create function nrr_private.staged_import_rows(p_import_id uuid, p_client_id uuid)
returns table (
  row_number int, email text, first_name text, last_name text, customer_reference text, phone text, previous_service text,
  previous_category text, customer_type text, last_purchase_date date, notes text, additional_fields jsonb,
  eligibility_status text, permission_basis text, consent_date date, consent_source text, evidence_reference text,
  marketing_preference text, opt_out_exercised boolean, last_marketing_contact_at date, last_campaign_reference text,
  suppress_reason text, mobile text, sms_eligibility_status text, sms_consent_date date, sms_consent_source text,
  sms_opt_out boolean, postcode text, last_completed_service text, last_service_date date, next_service_due date,
  historical_value_pence bigint, quote_refs text[], existing_id uuid)
language sql stable security invoker set search_path = '' as $$
  with r as (
    select x.row_number, nullif(lower(btrim(x.email)), '') email, x.first_name, x.last_name, x.customer_reference,
           nullif(btrim(x.phone), '') phone, x.previous_service, x.previous_category, x.customer_type, x.last_purchase_date, x.notes,
           x.additional_fields, x.eligibility_status, x.permission_basis, x.consent_date, x.consent_source, x.evidence_reference,
           x.marketing_preference, x.opt_out_exercised, x.last_marketing_contact_at, x.last_campaign_reference, x.suppress_reason,
           case when btrim(x.mobile) ~ '^\+[1-9][0-9]{7,14}$' then btrim(x.mobile) end mobile,
           case when x.sms_eligibility_status in ('unknown', 'pending_review', 'consent_recorded', 'ineligible') then x.sms_eligibility_status else 'unknown' end,
           x.sms_consent_date, left(x.sms_consent_source, 300), coalesce(x.sms_opt_out, false),
           case when upper(btrim(x.postcode)) ~ '^[A-Z0-9 ]{2,10}$' then upper(btrim(x.postcode)) end postcode,
           left(x.last_completed_service, 200), x.last_service_date, x.next_service_due,
           case when x.historical_value_pence >= 0 then x.historical_value_pence end,
           coalesce((select array_agg(left(btrim(q), 100)) from jsonb_array_elements_text(coalesce(x.quote_refs, '[]')) q where btrim(q) <> ''), '{}')
    from public.nrr_contact_import_rows s,
         jsonb_to_record(s.data) as x(
           row_number int, email text, first_name text, last_name text, customer_reference text, phone text, previous_service text,
           previous_category text, customer_type text, last_purchase_date date, notes text, additional_fields jsonb,
           eligibility_status text, permission_basis text, consent_date date, consent_source text, evidence_reference text,
           marketing_preference text, opt_out_exercised boolean, last_marketing_contact_at date, last_campaign_reference text,
           suppress_reason text, mobile text, sms_eligibility_status text, sms_consent_date date, sms_consent_source text,
           sms_opt_out boolean, postcode text, last_completed_service text, last_service_date date, next_service_due date,
           historical_value_pence bigint, quote_refs jsonb)
    where s.import_id = p_import_id and s.client_id = p_client_id
  )
  select r.*,
    case when r.email is not null then
      (select c.id from public.nrr_contacts c where c.client_id = p_client_id and c.email = r.email)
    else
      (select c.id from public.nrr_contacts c
       where c.client_id = p_client_id
         and ((r.phone is not null and c.phone = r.phone) or (r.mobile is not null and c.mobile_e164 = r.mobile)
              or (r.customer_reference is not null and c.customer_reference = r.customer_reference))
       order by c.created_at, c.id limit 1)
    end
  from r;
$$;
revoke all on function nrr_private.staged_import_rows(uuid, uuid) from public, anon;
grant execute on function nrr_private.staged_import_rows(uuid, uuid) to authenticated;

create or replace function public.nrr_commit_import(p_import_id uuid, p_expected_rows integer)
returns jsonb language plpgsql volatile security invoker set search_path = '' as $$
declare
  imp record;
  v_staged int;
  v_created int := 0; v_updated int := 0; v_existing int := 0; v_suppressed int := 0; v_sms_suppressed int := 0; v_quotes int := 0;
begin
  select i.id, i.client_id, i.status, i.existing_strategy into imp
  from public.nrr_contact_imports i where i.id = p_import_id for update;
  if imp.id is null then raise exception 'Import not found' using errcode = 'P0002'; end if;
  if imp.status <> 'in_progress' then raise exception 'This import is already finished' using errcode = 'P0001'; end if;
  if not nrr_private.can_manage_client(imp.client_id) then
    raise exception 'Not permitted to import for this client' using errcode = '42501';
  end if;
  select count(*) into v_staged from public.nrr_contact_import_rows where import_id = imp.id;
  if v_staged <> p_expected_rows or v_staged = 0 then
    raise exception 'Only % of % rows reached the server. Nothing was imported; please try again.', v_staged, p_expected_rows using errcode = 'P0001';
  end if;


  select count(distinct t.existing_id) into v_existing from nrr_private.staged_import_rows(imp.id, imp.client_id) t where t.existing_id is not null;

  if imp.existing_strategy = 'fill_blanks' and v_existing > 0 then
    -- Fill only empty descriptive fields. Eligibility (email and SMS), evidence and suppression are never changed here.
    update public.nrr_contacts c set
      first_name = coalesce(c.first_name, r.first_name),
      last_name = coalesce(c.last_name, r.last_name),
      customer_reference = coalesce(c.customer_reference, r.customer_reference),
      phone = coalesce(c.phone, r.phone),
      mobile_e164 = coalesce(c.mobile_e164, r.mobile),
      previous_service = coalesce(c.previous_service, r.previous_service),
      previous_category = coalesce(c.previous_category, r.previous_category),
      customer_type = coalesce(c.customer_type, r.customer_type),
      last_purchase_date = coalesce(c.last_purchase_date, r.last_purchase_date),
      postcode = coalesce(c.postcode, r.postcode),
      last_completed_service = coalesce(c.last_completed_service, r.last_completed_service),
      last_service_date = coalesce(c.last_service_date, r.last_service_date),
      next_service_due = coalesce(c.next_service_due, r.next_service_due),
      historical_value_pence = coalesce(c.historical_value_pence, r.historical_value_pence),
      outstanding_quote_refs = case when cardinality(c.outstanding_quote_refs) = 0 then r.quote_refs[1:20] else c.outstanding_quote_refs end,
      last_import_id = imp.id
    from (select distinct on (t.existing_id) t.* from nrr_private.staged_import_rows(imp.id, imp.client_id) t where t.existing_id is not null order by t.existing_id, t.row_number) r
    where c.id = r.existing_id and c.client_id = imp.client_id
      and (  (c.first_name is null and r.first_name is not null) or (c.last_name is null and r.last_name is not null)
          or (c.customer_reference is null and r.customer_reference is not null) or (c.phone is null and r.phone is not null)
          or (c.mobile_e164 is null and r.mobile is not null)
          or (c.previous_service is null and r.previous_service is not null) or (c.previous_category is null and r.previous_category is not null)
          or (c.customer_type is null and r.customer_type is not null) or (c.last_purchase_date is null and r.last_purchase_date is not null)
          or (c.postcode is null and r.postcode is not null) or (c.last_completed_service is null and r.last_completed_service is not null)
          or (c.last_service_date is null and r.last_service_date is not null) or (c.next_service_due is null and r.next_service_due is not null)
          or (c.historical_value_pence is null and r.historical_value_pence is not null)
          or (cardinality(c.outstanding_quote_refs) = 0 and cardinality(r.quote_refs) > 0));
    get diagnostics v_updated = row_count;
  end if;

  insert into public.nrr_contacts (
    client_id, email, first_name, last_name, customer_reference, phone, previous_service, previous_category, customer_type,
    last_purchase_date, notes, additional_fields, eligibility_status, permission_basis, consent_date, consent_source,
    evidence_reference, marketing_preference, opt_out_exercised, last_marketing_contact_at, last_campaign_reference,
    first_import_id, last_import_id, first_import_row,
    mobile_e164, sms_eligibility_status, sms_consent_date, sms_consent_source, postcode, last_completed_service,
    last_service_date, next_service_due, historical_value_pence, outstanding_quote_refs)
  select distinct on (coalesce(t.email, 'phone:' || t.phone, 'mobile:' || t.mobile))
    imp.client_id, t.email, t.first_name, t.last_name, t.customer_reference, t.phone, t.previous_service, t.previous_category,
    t.customer_type, t.last_purchase_date, t.notes, coalesce(t.additional_fields, '{}'),
    case when t.eligibility_status in ('unknown', 'pending_review', 'consent_recorded', 'soft_opt_in_recorded', 'ineligible')
         then t.eligibility_status::public.nrr_eligibility_status else 'unknown' end,
    case when t.permission_basis in ('not_recorded', 'consent', 'soft_opt_in') then t.permission_basis::public.nrr_permission_basis
         else 'not_recorded' end,
    t.consent_date, t.consent_source, t.evidence_reference, t.marketing_preference, t.opt_out_exercised,
    t.last_marketing_contact_at, t.last_campaign_reference, imp.id, imp.id, t.row_number,
    t.mobile,
    case when t.sms_opt_out then 'ineligible'
         when t.sms_eligibility_status = 'consent_recorded' and t.sms_consent_date is null and t.sms_consent_source is null then 'pending_review'
         when t.sms_eligibility_status = 'consent_recorded' and nrr_private.contact_sms_number(t.mobile, t.phone) is null then 'pending_review'
         else t.sms_eligibility_status end,
    t.sms_consent_date, t.sms_consent_source, t.postcode, t.last_completed_service, t.last_service_date, t.next_service_due,
    t.historical_value_pence, t.quote_refs[1:20]
  from nrr_private.staged_import_rows(imp.id, imp.client_id) t
  where t.existing_id is null and (t.email is not null or t.phone is not null or t.mobile is not null)
  order by coalesce(t.email, 'phone:' || t.phone, 'mobile:' || t.mobile), t.row_number;
  get diagnostics v_created = row_count;

  -- Opt-outs in the file become suppressions. Existing suppressions are never removed.
  insert into public.nrr_contact_suppressions (client_id, email, reason, source, import_id, notes)
  select distinct on (t.email) imp.client_id, t.email, t.suppress_reason::public.nrr_suppression_reason,
         'import', imp.id, 'Opt-out recorded in the imported file.'
  from nrr_private.staged_import_rows(imp.id, imp.client_id) t
  where t.suppress_reason in ('unsubscribed', 'marketing_objection') and t.email is not null
  order by t.email, t.row_number
  on conflict (client_id, email) where lifted_at is null do nothing;
  get diagnostics v_suppressed = row_count;

  -- SMS opt-outs: an SMS suppression for the customer's SMS number (also for existing customers).
  insert into public.nrr_contact_suppressions (client_id, channel, phone_e164, reason, source, import_id, notes)
  select distinct on (n.num) imp.client_id, 'sms', n.num, 'unsubscribed', 'import', imp.id, 'SMS opt-out recorded in the imported file.'
  from (select nrr_private.contact_sms_number(t.mobile, t.phone) num, t.row_number from nrr_private.staged_import_rows(imp.id, imp.client_id) t where t.sms_opt_out) n
  where n.num is not null
  order by n.num, n.row_number
  on conflict (client_id, phone_e164) where lifted_at is null and phone_e164 is not null do nothing;
  get diagnostics v_sms_suppressed = row_count;

  -- Quotation references become outstanding quotations (amount unknown = null).
  insert into public.nrr_quotations (client_id, contact_id, reference, source, created_by)
  select distinct on (q.ref) imp.client_id, c.id, q.ref, 'import', auth.uid()
  from nrr_private.staged_import_rows(imp.id, imp.client_id) t
  cross join lateral unnest(t.quote_refs[1:20]) q(ref)
  left join public.nrr_contacts c on c.client_id = imp.client_id and c.id = coalesce(t.existing_id,
    (select c2.id from public.nrr_contacts c2 where c2.client_id = imp.client_id and c2.first_import_id = imp.id and c2.first_import_row = t.row_number))
  order by q.ref, t.row_number
  on conflict (client_id, reference) do nothing;
  get diagnostics v_quotes = row_count;

  perform set_config('nrr.import_counters', 'on', true);
  update public.nrr_contact_imports set
    created_count = v_created,
    updated_count = v_updated,
    existing_skipped_count = v_existing - v_updated,
    suppressions_added = v_suppressed + v_sms_suppressed,
    status = 'completed'
  where id = imp.id;
  perform set_config('nrr.import_counters', 'off', true);

  return jsonb_build_object('created', v_created, 'updated', v_updated, 'skipped_existing', v_existing - v_updated,
    'suppressions_added', v_suppressed, 'sms_suppressions_added', v_sms_suppressed, 'quotations_added', v_quotes);
end;
$$;

/** Import preview matching: numbers also match an existing customer's mobile (same client only). */
create or replace function public.nrr_match_contacts_extended(p_client_id uuid, p_emails text[], p_phones text[], p_refs text[])
returns table (kind text, value text, contact_exists boolean, suppression_reason public.nrr_suppression_reason)
language sql stable security invoker set search_path = '' as $$
  select 'email', m.email, m.contact_exists, m.suppression_reason
  from public.nrr_match_contacts(p_client_id, p_emails) m
  union all
  select 'phone', p, true, null::public.nrr_suppression_reason
  from (select distinct btrim(x) p from unnest(p_phones[1:10000]) x where x is not null and btrim(x) <> '') i
  where exists (select 1 from public.nrr_contacts c where c.client_id = p_client_id and (c.phone = i.p or c.mobile_e164 = i.p))
  union all
  select 'reference', r, true, null::public.nrr_suppression_reason
  from (select distinct btrim(x) r from unnest(p_refs[1:10000]) x where x is not null and btrim(x) <> '') i
  where exists (select 1 from public.nrr_contacts c where c.client_id = p_client_id and c.customer_reference = i.r);
$$;
