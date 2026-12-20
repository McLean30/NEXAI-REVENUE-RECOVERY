-- =============================================================================
-- Revenue Intelligence 2/5: Fill My Diary (appointment capacity recovery)
--
-- STATUS: prepared and tested locally only. NOT applied to any shared database.
--
--   * nrr_capacity_slots     available appointments (one row = a time window with
--                            N slots), manual, recurring (series id) or imported
--   * nrr_capacity_claims    provisional holds (expire) and confirmed bookings;
--                            capacity enforced in ONE locked transaction
--   * nrr_capacity_waitlist  customers waiting for capacity
--   * nrr_capacity_releases  staged audience groups for a capacity campaign
--   * nrr_capacity_match     ranked customer shortlist with reasons; location is
--                            never invented (no postcode = manual review)
-- An expression of interest is not a booking; a hold is not a booking. Only an
-- authorised person confirms. Filling the capacity stops further releases and
-- cancels pending ones; capacity becoming free again never resumes a campaign.
-- ROLLBACK: supabase/rollbacks/20261220130000_nrr_fill_my_diary.rollback.sql
-- =============================================================================

create table public.nrr_capacity_slots (
  id                    uuid primary key default gen_random_uuid(),
  client_id             uuid not null references public.nrr_clients (id) on delete restrict,
  series_id             uuid,
  service_category      text not null check (char_length(btrim(service_category)) between 1 and 120),
  slot_date             date not null,
  start_time            time not null,
  end_time              time not null,
  duration_minutes      int not null check (duration_minutes between 5 and 1440),
  slots_total           int not null check (slots_total between 1 and 100),
  engineer              text check (char_length(engineer) <= 120),
  qualifications        text[] not null default '{}' check (cardinality(qualifications) <= 20),
  service_area          text[] not null default '{}' check (cardinality(service_area) <= 100),
  postcode              text check (postcode is null or (char_length(postcode) between 2 and 10 and postcode = upper(btrim(postcode)))),
  max_travel_miles      int check (max_travel_miles is null or max_travel_miles between 0 and 500),
  min_notice_hours      int not null default 24 check (min_notice_hours between 0 and 720),
  hold_minutes          int not null default 120 check (hold_minutes between 5 and 10080),
  estimated_value_pence bigint check (estimated_value_pence is null or estimated_value_pence >= 0),
  expires_at            timestamptz,
  status                text not null default 'open' check (status in ('open', 'filled', 'cancelled', 'expired')),
  cancellation_reason   text check (char_length(cancellation_reason) <= 300),
  notes                 text check (char_length(notes) <= 2000),
  sms_campaign_id       uuid,
  email_campaign_id     uuid,
  assigned_to           uuid references public.nrr_staff (user_id) on delete set null,
  filled_at             timestamptz,
  created_by            uuid,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  unique (id, client_id),
  constraint nrr_capacity_slots_times check (end_time > start_time)
);
create index nrr_capacity_slots_client_date_idx on public.nrr_capacity_slots (client_id, slot_date);
create index nrr_capacity_slots_open_idx on public.nrr_capacity_slots (slot_date) where status = 'open';
comment on column public.nrr_capacity_slots.service_area is 'Postcode areas/districts served (e.g. LS, LS6). No distances are calculated.';

create table public.nrr_capacity_claims (
  id            uuid primary key default gen_random_uuid(),
  slot_id       uuid not null,
  client_id     uuid not null,
  contact_id    uuid not null,
  kind          text not null check (kind in ('hold', 'booking')),
  status        text not null check (status in ('held', 'confirmed', 'released', 'expired', 'cancelled', 'completed', 'no_show')),
  expires_at    timestamptz,
  reply_id      uuid,
  note          text check (char_length(note) <= 500),
  created_by    uuid,
  created_at    timestamptz not null default now(),
  confirmed_by  uuid,
  confirmed_at  timestamptz,
  updated_at    timestamptz not null default now(),
  foreign key (slot_id, client_id) references public.nrr_capacity_slots (id, client_id) on delete restrict,
  foreign key (contact_id, client_id) references public.nrr_contacts (id, client_id) on delete restrict,
  constraint nrr_capacity_claims_hold_expiry check (status <> 'held' or expires_at is not null)
);
-- One active claim per customer per slot.
create unique index nrr_capacity_claims_active_idx on public.nrr_capacity_claims (slot_id, contact_id) where status in ('held', 'confirmed');
create index nrr_capacity_claims_contact_idx on public.nrr_capacity_claims (contact_id, status);

create table public.nrr_capacity_waitlist (
  id          uuid primary key default gen_random_uuid(),
  slot_id     uuid not null,
  client_id   uuid not null,
  contact_id  uuid not null,
  status      text not null default 'waiting' check (status in ('waiting', 'offered', 'removed')),
  created_at  timestamptz not null default now(),
  foreign key (slot_id, client_id) references public.nrr_capacity_slots (id, client_id) on delete cascade,
  foreign key (contact_id, client_id) references public.nrr_contacts (id, client_id) on delete cascade,
  unique (slot_id, contact_id)
);

create table public.nrr_capacity_releases (
  id            uuid primary key default gen_random_uuid(),
  slot_id       uuid not null,
  client_id     uuid not null,
  release_no    int not null check (release_no >= 1),
  contact_ids   uuid[] not null check (cardinality(contact_ids) between 1 and 200),
  status        text not null default 'pending' check (status in ('pending', 'released', 'cancelled')),
  released_at   timestamptz,
  created_by    uuid,
  created_at    timestamptz not null default now(),
  foreign key (slot_id, client_id) references public.nrr_capacity_slots (id, client_id) on delete cascade,
  unique (slot_id, release_no)
);

create table public.nrr_capacity_events (
  id          bigint generated always as identity primary key,
  slot_id     uuid not null references public.nrr_capacity_slots (id) on delete cascade,
  client_id   uuid not null,
  kind        text not null,
  details     jsonb not null default '{}' check (jsonb_typeof(details) = 'object'),
  actor_id    uuid,
  occurred_at timestamptz not null default now()
);
create index nrr_capacity_events_slot_idx on public.nrr_capacity_events (slot_id, occurred_at);
create trigger nrr_capacity_events_ro before update or delete on public.nrr_capacity_events for each row
  when (current_setting('nrr.deleting_client', true) is null or current_setting('nrr.deleting_client', true) = '') execute function nrr_private.append_only();

create trigger nrr_capacity_slots_set_updated_at before update on public.nrr_capacity_slots for each row execute function nrr_private.set_updated_at();

/** Expire holds and availability that have passed (called before every capacity decision). */
create function nrr_private.capacity_housekeeping(p_slot uuid) returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.nrr_capacity_claims set status = 'expired', updated_at = now() where slot_id = p_slot and status = 'held' and expires_at <= now();
  update public.nrr_capacity_slots set status = 'expired'
  where id = p_slot and status = 'open' and (expires_at <= now()
    or ((slot_date + start_time) at time zone 'Europe/London') <= now());
end;
$$;

create function nrr_private.capacity_remaining(p_slot uuid) returns int language sql stable security definer set search_path = '' as $$
  select s.slots_total - (select count(*)::int from public.nrr_capacity_claims c where c.slot_id = s.id and c.status in ('held', 'confirmed'))
  from public.nrr_capacity_slots s where s.id = p_slot;
$$;

/** When nothing is left: filled, pending releases cancelled. Never re-opened automatically. */
create function nrr_private.capacity_after_change(p_slot uuid) returns void language plpgsql security definer set search_path = '' as $$
declare s public.nrr_capacity_slots;
begin
  select * into s from public.nrr_capacity_slots where id = p_slot;
  if s.status = 'open' and nrr_private.capacity_remaining(p_slot) <= 0 then
    update public.nrr_capacity_slots set status = 'filled', filled_at = now() where id = p_slot;
    update public.nrr_capacity_releases set status = 'cancelled' where slot_id = p_slot and status = 'pending';
    insert into public.nrr_capacity_events (slot_id, client_id, kind, details) values (p_slot, s.client_id, 'filled', '{}');
  end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- Slot management
-- -----------------------------------------------------------------------------
/** Create one slot, or a weekly/daily series (max 26 occurrences), from a JSON description. */
create function public.nrr_capacity_create(p_client_id uuid, p_slot jsonb, p_repeat text default 'none', p_occurrences int default 1)
returns uuid[] language plpgsql volatile security definer set search_path = '' as $$
declare ids uuid[] := '{}'; v_series uuid; d date := (p_slot ->> 'slot_date')::date; i int; v_id uuid; step interval;
begin
  if not nrr_private.can_manage_client(p_client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
  if p_repeat not in ('none', 'daily', 'weekly', 'fortnightly') or p_occurrences not between 1 and 26 then raise exception 'Invalid repeat' using errcode = '22023'; end if;
  if d < (now() at time zone 'Europe/London')::date then raise exception 'The appointment date is in the past' using errcode = 'P0001'; end if;
  step := case p_repeat when 'daily' then interval '1 day' when 'weekly' then interval '7 days' when 'fortnightly' then interval '14 days' else interval '0' end;
  if p_repeat <> 'none' then v_series := gen_random_uuid(); end if;
  for i in 0 .. (case when p_repeat = 'none' then 0 else p_occurrences - 1 end) loop
    insert into public.nrr_capacity_slots (client_id, series_id, service_category, slot_date, start_time, end_time, duration_minutes, slots_total,
      engineer, qualifications, service_area, postcode, max_travel_miles, min_notice_hours, hold_minutes, estimated_value_pence, expires_at,
      cancellation_reason, notes, assigned_to, created_by)
    values (p_client_id, v_series, p_slot ->> 'service_category', (d + step * i)::date, (p_slot ->> 'start_time')::time, (p_slot ->> 'end_time')::time,
      coalesce((p_slot ->> 'duration_minutes')::int, 60), coalesce((p_slot ->> 'slots_total')::int, 1), nullif(p_slot ->> 'engineer', ''),
      coalesce(array(select jsonb_array_elements_text(p_slot -> 'qualifications')), '{}'),
      coalesce(array(select upper(btrim(x)) from jsonb_array_elements_text(p_slot -> 'service_area') x where btrim(x) <> ''), '{}'),
      nullif(upper(btrim(p_slot ->> 'postcode')), ''), (p_slot ->> 'max_travel_miles')::int, coalesce((p_slot ->> 'min_notice_hours')::int, 24),
      coalesce((p_slot ->> 'hold_minutes')::int, 120), (p_slot ->> 'estimated_value_pence')::bigint,
      (p_slot ->> 'expires_at')::timestamptz, nullif(p_slot ->> 'cancellation_reason', ''), nullif(p_slot ->> 'notes', ''),
      nullif(p_slot ->> 'assigned_to', '')::uuid, auth.uid())
    returning id into v_id;
    insert into public.nrr_capacity_events (slot_id, client_id, kind, details, actor_id) values (v_id, p_client_id, 'created', jsonb_build_object('repeat', p_repeat), auth.uid());
    ids := ids || v_id;
  end loop;
  return ids;
end;
$$;

/** Cancel availability (e.g. engineer off sick). Active holds are released; confirmed bookings must be handled by a person first. */
create function public.nrr_capacity_cancel(p_slot_id uuid, p_reason text)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare s public.nrr_capacity_slots;
begin
  select * into s from public.nrr_capacity_slots where id = p_slot_id for update;
  if s.id is null then raise exception 'Availability not found' using errcode = 'P0002'; end if;
  if not nrr_private.can_manage_client(s.client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
  if coalesce(btrim(p_reason), '') = '' then raise exception 'Give a reason' using errcode = 'P0001'; end if;
  if exists (select 1 from public.nrr_capacity_claims where slot_id = s.id and status = 'confirmed') then
    raise exception 'This availability has confirmed bookings. Cancel or move them first.' using errcode = 'P0001';
  end if;
  update public.nrr_capacity_claims set status = 'released', updated_at = now() where slot_id = s.id and status = 'held';
  update public.nrr_capacity_slots set status = 'cancelled', cancellation_reason = left(p_reason, 300) where id = s.id;
  update public.nrr_capacity_releases set status = 'cancelled' where slot_id = s.id and status = 'pending';
  insert into public.nrr_capacity_events (slot_id, client_id, kind, details, actor_id) values (s.id, s.client_id, 'cancelled', jsonb_build_object('reason', p_reason), auth.uid());
end;
$$;

-- -----------------------------------------------------------------------------
-- Holds and bookings (single locked transaction per slot)
-- -----------------------------------------------------------------------------
/**
 * Place a provisional hold, or (owner/admin/manager) confirm a booking.
 * Locks the slot row: simultaneous claims queue here, so the count of active
 * claims can never exceed slots_total. Refuses cancelled, filled, expired,
 * past-notice and full availability.
 */
create function public.nrr_capacity_claim(p_slot_id uuid, p_contact_id uuid, p_kind text, p_note text default null, p_reply_id uuid default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare s public.nrr_capacity_slots; v_id uuid; v_existing public.nrr_capacity_claims; v_start timestamptz;
begin
  if p_kind not in ('hold', 'booking') then raise exception 'Invalid claim' using errcode = '22023'; end if;
  perform nrr_private.capacity_housekeeping(p_slot_id);
  select * into s from public.nrr_capacity_slots where id = p_slot_id for update;
  if s.id is null then raise exception 'Availability not found' using errcode = 'P0002'; end if;
  if not nrr_private.can_manage_client(s.client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
  if not exists (select 1 from public.nrr_contacts where id = p_contact_id and client_id = s.client_id) then
    raise exception 'That customer belongs to a different client' using errcode = 'P0001';
  end if;
  v_start := (s.slot_date + s.start_time) at time zone 'Europe/London';
  select * into v_existing from public.nrr_capacity_claims where slot_id = s.id and contact_id = p_contact_id and status in ('held', 'confirmed');
  -- Confirming an existing hold converts it (does not take a second place).
  if v_existing.id is not null then
    if p_kind = 'hold' or v_existing.status = 'confirmed' then raise exception 'This customer already has this appointment' using errcode = 'P0001'; end if;
    if s.status not in ('open', 'filled') or v_start <= now() then raise exception 'This availability is no longer bookable' using errcode = 'P0001'; end if;
    update public.nrr_capacity_claims set kind = 'booking', status = 'confirmed', expires_at = null, confirmed_by = auth.uid(), confirmed_at = now(), updated_at = now()
    where id = v_existing.id;
    insert into public.nrr_capacity_events (slot_id, client_id, kind, details, actor_id) values (s.id, s.client_id, 'confirmed', jsonb_build_object('claim_id', v_existing.id), auth.uid());
    return jsonb_build_object('claim_id', v_existing.id, 'status', 'confirmed', 'remaining', nrr_private.capacity_remaining(s.id));
  end if;
  if s.status <> 'open' then raise exception 'This availability is %', s.status using errcode = 'P0001'; end if;
  if v_start - make_interval(hours => s.min_notice_hours) < now() then raise exception 'Too late: the minimum booking notice has passed' using errcode = 'P0001'; end if;
  if nrr_private.capacity_remaining(s.id) <= 0 then raise exception 'No appointments left' using errcode = 'P0001'; end if;
  insert into public.nrr_capacity_claims (slot_id, client_id, contact_id, kind, status, expires_at, reply_id, note, created_by, confirmed_by, confirmed_at)
  values (s.id, s.client_id, p_contact_id, p_kind, case when p_kind = 'hold' then 'held' else 'confirmed' end,
    case when p_kind = 'hold' then least(now() + make_interval(mins => s.hold_minutes), v_start) end, p_reply_id, left(p_note, 500), auth.uid(),
    case when p_kind = 'booking' then auth.uid() end, case when p_kind = 'booking' then now() end)
  returning id into v_id;
  insert into public.nrr_capacity_events (slot_id, client_id, kind, details, actor_id) values (s.id, s.client_id, p_kind, jsonb_build_object('claim_id', v_id), auth.uid());
  update public.nrr_capacity_waitlist set status = 'removed' where slot_id = s.id and contact_id = p_contact_id and status <> 'removed';
  perform nrr_private.capacity_after_change(s.id);
  return jsonb_build_object('claim_id', v_id, 'status', case when p_kind = 'hold' then 'held' else 'confirmed' end, 'remaining', nrr_private.capacity_remaining(s.id));
end;
$$;

/** Release, cancel, complete or mark no-show. Freeing a place never re-opens a filled slot's campaign automatically. */
create function public.nrr_capacity_update_claim(p_claim_id uuid, p_status text, p_note text default null)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare c public.nrr_capacity_claims; s public.nrr_capacity_slots;
begin
  select * into c from public.nrr_capacity_claims where id = p_claim_id;
  if c.id is null then raise exception 'Not found' using errcode = 'P0002'; end if;
  select * into s from public.nrr_capacity_slots where id = c.slot_id for update;
  if not nrr_private.can_manage_client(c.client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
  if not ((c.status = 'held' and p_status in ('released')) or (c.status = 'confirmed' and p_status in ('cancelled', 'completed', 'no_show'))) then
    raise exception 'A % claim can''t become %', c.status, p_status using errcode = 'P0001';
  end if;
  if p_status = 'completed' and ((s.slot_date + s.start_time) at time zone 'Europe/London') > now() then
    raise exception 'An appointment can''t be completed before it starts' using errcode = 'P0001';
  end if;
  update public.nrr_capacity_claims set status = p_status, note = coalesce(left(p_note, 500), note), updated_at = now() where id = c.id;
  insert into public.nrr_capacity_events (slot_id, client_id, kind, details, actor_id) values (c.slot_id, c.client_id, 'claim_' || p_status, jsonb_build_object('claim_id', c.id), auth.uid());
end;
$$;

/** Re-open a filled/expired slot ONLY by an explicit human action (never automatic). */
create function public.nrr_capacity_reopen(p_slot_id uuid, p_note text)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare s public.nrr_capacity_slots;
begin
  select * into s from public.nrr_capacity_slots where id = p_slot_id for update;
  if not nrr_private.can_manage_client(s.client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
  if s.status <> 'filled' then raise exception 'Only filled availability can be re-opened' using errcode = 'P0001'; end if;
  if nrr_private.capacity_remaining(s.id) <= 0 then raise exception 'Nothing has been freed up' using errcode = 'P0001'; end if;
  if coalesce(btrim(p_note), '') = '' then raise exception 'Give a reason' using errcode = 'P0001'; end if;
  update public.nrr_capacity_slots set status = 'open', filled_at = null where id = s.id;
  insert into public.nrr_capacity_events (slot_id, client_id, kind, details, actor_id) values (s.id, s.client_id, 'reopened', jsonb_build_object('note', p_note), auth.uid());
end;
$$;

create function public.nrr_capacity_waitlist_add(p_slot_id uuid, p_contact_id uuid)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare s public.nrr_capacity_slots;
begin
  select * into s from public.nrr_capacity_slots where id = p_slot_id;
  if not nrr_private.can_manage_client(s.client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
  insert into public.nrr_capacity_waitlist (slot_id, client_id, contact_id) values (s.id, s.client_id, p_contact_id)
  on conflict (slot_id, contact_id) do update set status = 'waiting';
end;
$$;

-- -----------------------------------------------------------------------------
-- Customer matching
-- -----------------------------------------------------------------------------
/**
 * Ranked shortlist for one slot. Excludes suppressed/ineligible customers,
 * existing relevant bookings, unresolved complaints, safety restrictions,
 * recent contact and confirmed out-of-area postcodes. A missing postcode is
 * flagged for manual review, never guessed.
 */
create function public.nrr_capacity_match(p_slot_id uuid, p_limit int default 50, p_recent_days int default 14)
returns table (contact_id uuid, first_name text, score int, reasons jsonb, location text, channels jsonb, excluded_reason text)
language plpgsql stable security definer set search_path = '' as $$
declare s public.nrr_capacity_slots;
begin
  select * into s from public.nrr_capacity_slots where id = p_slot_id;
  if s.id is null or not nrr_private.can_view_client(s.client_id) then return; end if;
  return query
  with base as (
    select c.*, nrr_private.contact_sms_number(c.mobile_e164, c.phone) num,
      upper(split_part(coalesce(c.postcode, ''), ' ', 1)) outward
    from public.nrr_contacts c where c.client_id = s.client_id
  ), ch as (
    select b.*,
      (b.email is not null and b.eligibility_status = 'verified_eligible' and not coalesce(b.opt_out_exercised, false)
        and not exists (select 1 from public.nrr_contact_suppressions x where x.client_id = b.client_id and x.lifted_at is null and (x.email = b.email))) email_ok,
      (b.num is not null and b.sms_eligibility_status = 'verified_eligible'
        and not exists (select 1 from public.nrr_contact_suppressions x where x.client_id = b.client_id and x.lifted_at is null and (x.phone_e164 = b.num or (x.channel = 'all' and x.email = b.email)))) sms_ok
    from base b
  ), judged as (
    select ch.*,
      case
        when not ch.email_ok and not ch.sms_ok then 'not_eligible_or_suppressed'
        when exists (select 1 from public.nrr_capacity_claims k join public.nrr_capacity_slots ks on ks.id = k.slot_id
                     where k.contact_id = ch.id and k.status in ('held', 'confirmed') and ks.slot_date >= (now() at time zone 'Europe/London')::date
                       and lower(ks.service_category) = lower(s.service_category)) then 'already_booked'
        when exists (select 1 from public.nrr_replies r where r.contact_id = ch.id and r.client_id = ch.client_id and r.classification = 'complaint' and r.conversation_stage not in ('closed','won','lost')) then 'unresolved_complaint'
        when exists (select 1 from public.nrr_replies r where r.contact_id = ch.id and r.client_id = ch.client_id and r.safety_emergency) then 'safety_restriction'
        when greatest(ch.last_email_contact_at, ch.last_sms_contact_at) > now() - make_interval(days => p_recent_days) then 'contacted_recently'
        when cardinality(s.service_area) > 0 and ch.outward <> '' and not exists (select 1 from unnest(s.service_area) a where ch.outward = a or ch.outward like a || '%' and ch.outward ~ ('^' || a || '[0-9]')) then 'outside_service_area'
        else null end excl
    from ch
  ), scored as (
    select j.*,
      (case when j.next_service_due is not null and j.next_service_due <= s.slot_date + 60 then 30 else 0 end
       + case when j.previous_service ilike '%' || s.service_category || '%' or j.last_completed_service ilike '%' || s.service_category || '%' then 20 else 0 end
       + case when exists (select 1 from public.nrr_quotations q where q.contact_id = j.id and q.status = 'outstanding' and q.service_category ilike '%' || s.service_category || '%') then 15 else 0 end
       + case when exists (select 1 from public.nrr_replies r where r.contact_id = j.id and r.category = 'interested') then 15 else 0 end
       + case when j.outward <> '' and cardinality(s.service_area) > 0 then 10 else 0 end
       + case when j.historical_value_pence is not null and j.historical_value_pence > 0 then 5 else 0 end
       + case when j.email_ok and j.sms_ok then 5 else 0 end) pts
    from judged j
  )
  select sc.id, sc.first_name, least(sc.pts, 100),
    (select coalesce(jsonb_agg(x), '[]') from (select unnest(array[
       case when sc.next_service_due is not null and sc.next_service_due <= s.slot_date + 60 then format('Service due %s', to_char(sc.next_service_due, 'DD Mon YYYY')) end,
       case when sc.previous_service ilike '%' || s.service_category || '%' or sc.last_completed_service ilike '%' || s.service_category || '%' then 'Has had this service before' end,
       case when exists (select 1 from public.nrr_quotations q where q.contact_id = sc.id and q.status = 'outstanding' and q.service_category ilike '%' || s.service_category || '%') then 'Has an outstanding quotation for this service' end,
       case when exists (select 1 from public.nrr_replies r where r.contact_id = sc.id and r.category = 'interested') then 'Has shown interest before' end,
       case when sc.outward <> '' and cardinality(s.service_area) > 0 then format('In service area (%s)', sc.outward) end
     ]) x) y where x is not null),
    case when sc.outward = '' then 'unknown — manual review' when cardinality(s.service_area) = 0 then 'service area not set — manual review' else sc.outward end,
    jsonb_build_object('email', sc.email_ok, 'sms', sc.sms_ok),
    sc.excl
  from scored sc
  order by (sc.excl is null) desc, sc.pts desc, sc.id
  limit least(greatest(p_limit, 1), 500);
end;
$$;

-- -----------------------------------------------------------------------------
-- Staged audience releases
-- -----------------------------------------------------------------------------
/**
 * Queue the next group. Its size is capped at remaining capacity × the
 * configured multiplier (default 3), so one remaining appointment can't be
 * offered to hundreds of people. Every customer is re-checked against the
 * current shortlist (eligibility, bookings, recent contact) when queued.
 */
create function public.nrr_capacity_queue_release(p_slot_id uuid, p_contact_ids uuid[], p_multiplier int default 3)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare s public.nrr_capacity_slots; v_remaining int; v_cap int; ok uuid[]; v_no int; v_id uuid; skipped int;
begin
  perform nrr_private.capacity_housekeeping(p_slot_id);
  select * into s from public.nrr_capacity_slots where id = p_slot_id for update;
  if not nrr_private.can_manage_client(s.client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
  if s.status <> 'open' then raise exception 'This availability is % — nothing more is released', s.status using errcode = 'P0001'; end if;
  if ((s.slot_date + s.start_time) at time zone 'Europe/London') - make_interval(hours => s.min_notice_hours) < now() then
    raise exception 'The minimum booking notice has passed' using errcode = 'P0001';
  end if;
  v_remaining := nrr_private.capacity_remaining(s.id);
  if v_remaining <= 0 then raise exception 'No appointments left' using errcode = 'P0001'; end if;
  v_cap := v_remaining * least(greatest(p_multiplier, 1), 10);
  select coalesce(array_agg(m.contact_id), '{}') into ok from (
    select m.contact_id from public.nrr_capacity_match(s.id, 500) m
    where m.excluded_reason is null and m.contact_id = any(p_contact_ids)
      and not exists (select 1 from public.nrr_capacity_releases r where r.slot_id = s.id and r.status <> 'cancelled' and m.contact_id = any(r.contact_ids))
    order by m.score desc limit v_cap) m;
  skipped := cardinality(p_contact_ids) - cardinality(ok);
  if cardinality(ok) = 0 then return jsonb_build_object('queued', 0, 'skipped', skipped); end if;
  select coalesce(max(release_no), 0) + 1 into v_no from public.nrr_capacity_releases where slot_id = s.id;
  insert into public.nrr_capacity_releases (slot_id, client_id, release_no, contact_ids, created_by) values (s.id, s.client_id, v_no, ok, auth.uid()) returning id into v_id;
  insert into public.nrr_capacity_events (slot_id, client_id, kind, details, actor_id) values (s.id, s.client_id, 'release_queued', jsonb_build_object('release_no', v_no, 'size', cardinality(ok)), auth.uid());
  return jsonb_build_object('release_id', v_id, 'release_no', v_no, 'queued', cardinality(ok), 'skipped', skipped, 'cap', v_cap);
end;
$$;

/**
 * Mark a queued group as released (the operator then sends it through the
 * normal, approved campaign path). Re-checks capacity first: a filled,
 * cancelled or expired slot releases nothing.
 */
create function public.nrr_capacity_mark_released(p_release_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare r public.nrr_capacity_releases; s public.nrr_capacity_slots;
begin
  select * into r from public.nrr_capacity_releases where id = p_release_id for update;
  if r.id is null then raise exception 'Not found' using errcode = 'P0002'; end if;
  perform nrr_private.capacity_housekeeping(r.slot_id);
  select * into s from public.nrr_capacity_slots where id = r.slot_id for update;
  if not nrr_private.can_manage_client(s.client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
  if r.status <> 'pending' then raise exception 'This group is %', r.status using errcode = 'P0001'; end if;
  if s.status <> 'open' or nrr_private.capacity_remaining(s.id) <= 0 then
    update public.nrr_capacity_releases set status = 'cancelled' where id = r.id;
    return jsonb_build_object('released', false, 'reason', 'no_capacity');
  end if;
  update public.nrr_capacity_releases set status = 'released', released_at = now() where id = r.id;
  insert into public.nrr_capacity_events (slot_id, client_id, kind, details, actor_id) values (s.id, s.client_id, 'released', jsonb_build_object('release_no', r.release_no), auth.uid());
  return jsonb_build_object('released', true, 'contacts', to_jsonb(r.contact_ids));
end;
$$;

-- -----------------------------------------------------------------------------
-- Diary analytics (never multiplies value by a shortlist)
-- -----------------------------------------------------------------------------
create function public.nrr_diary_report(p_client_id uuid, p_from date, p_to date)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with s as (select * from public.nrr_capacity_slots where (p_client_id is null or client_id = p_client_id) and slot_date between p_from and p_to),
  c as (select k.*, s.estimated_value_pence, s.created_at slot_created from public.nrr_capacity_claims k join s on s.id = k.slot_id)
  select jsonb_build_object(
    'slots', (select count(*) from s),
    'capacity', (select coalesce(sum(slots_total), 0) from s where status <> 'cancelled'),
    'cancelled_capacity', (select coalesce(sum(slots_total), 0) from s where status = 'cancelled'),
    'offered_customers', (select count(distinct x) from public.nrr_capacity_releases r join s on s.id = r.slot_id, unnest(r.contact_ids) x where r.status = 'released'),
    'held', (select count(*) from c where status = 'held'),
    'confirmed', (select count(*) from c where status in ('confirmed', 'completed', 'no_show')),
    'completed', (select count(*) from c where status = 'completed'),
    'cancelled_bookings', (select count(*) from c where status = 'cancelled'),
    'remaining', (select coalesce(sum(greatest(slots_total - (select count(*) from public.nrr_capacity_claims k where k.slot_id = s.id and k.status in ('held','confirmed','completed','no_show')), 0)), 0) from s where status = 'open'),
    'fill_rate', (select case when coalesce(sum(slots_total), 0) = 0 then null
                  else round((select count(*) from c where status in ('confirmed','completed','no_show'))::numeric / sum(slots_total), 4) end from s where status <> 'cancelled'),
    'avg_minutes_to_fill', (select round(avg(extract(epoch from (filled_at - created_at)) / 60)) from s where filled_at is not null),
    'estimated_value_of_confirmed_pence', (select sum(estimated_value_pence) from c where status in ('confirmed','completed'))
  );
$$;

-- -----------------------------------------------------------------------------
-- RLS
-- -----------------------------------------------------------------------------
revoke all on table public.nrr_capacity_slots, public.nrr_capacity_claims, public.nrr_capacity_waitlist, public.nrr_capacity_releases, public.nrr_capacity_events from anon, authenticated;
grant select, update on table public.nrr_capacity_slots to authenticated;
grant select on table public.nrr_capacity_claims, public.nrr_capacity_waitlist, public.nrr_capacity_releases, public.nrr_capacity_events to authenticated;
alter table public.nrr_capacity_slots enable row level security;
alter table public.nrr_capacity_claims enable row level security;
alter table public.nrr_capacity_waitlist enable row level security;
alter table public.nrr_capacity_releases enable row level security;
alter table public.nrr_capacity_events enable row level security;
create policy "nrr capacity view" on public.nrr_capacity_slots for select to authenticated using (nrr_private.can_view_client(client_id));
create policy "nrr capacity edit" on public.nrr_capacity_slots for update to authenticated using (nrr_private.can_manage_client(client_id)) with check (nrr_private.can_manage_client(client_id));
create policy "nrr claims view" on public.nrr_capacity_claims for select to authenticated using (nrr_private.can_view_client(client_id));
create policy "nrr waitlist view" on public.nrr_capacity_waitlist for select to authenticated using (nrr_private.can_view_client(client_id));
create policy "nrr releases view" on public.nrr_capacity_releases for select to authenticated using (nrr_private.can_view_client(client_id));
create policy "nrr capacity events view" on public.nrr_capacity_events for select to authenticated using (nrr_private.can_view_client(client_id));

/** People may edit descriptive fields only; status and capacity counts change through the functions. */
create function nrr_private.guard_capacity_slot() returns trigger language plpgsql set search_path = '' as $$
begin
  if current_user in ('authenticated', 'anon') then
    if row(new.client_id, new.status, new.slot_date, new.start_time, new.end_time, new.filled_at)
       is distinct from row(old.client_id, old.status, old.slot_date, old.start_time, old.end_time, old.filled_at) then
      raise exception 'Use the availability controls to change dates, times or status' using errcode = 'P0001';
    end if;
    if new.slots_total < (select count(*) from public.nrr_capacity_claims c where c.slot_id = old.id and c.status in ('held', 'confirmed')) then
      raise exception 'Capacity can''t be lower than the places already held or booked' using errcode = 'P0001';
    end if;
  end if;
  return new;
end;
$$;
create trigger nrr_capacity_slots_guard before update on public.nrr_capacity_slots for each row execute function nrr_private.guard_capacity_slot();

revoke all on function nrr_private.capacity_housekeeping(uuid), nrr_private.capacity_remaining(uuid), nrr_private.capacity_after_change(uuid),
  nrr_private.guard_capacity_slot() from public, anon, authenticated;
revoke all on function public.nrr_capacity_create(uuid, jsonb, text, int), public.nrr_capacity_cancel(uuid, text),
  public.nrr_capacity_claim(uuid, uuid, text, text, uuid), public.nrr_capacity_update_claim(uuid, text, text), public.nrr_capacity_reopen(uuid, text),
  public.nrr_capacity_waitlist_add(uuid, uuid), public.nrr_capacity_match(uuid, int, int), public.nrr_capacity_queue_release(uuid, uuid[], int),
  public.nrr_capacity_mark_released(uuid), public.nrr_diary_report(uuid, date, date) from public, anon;
grant execute on function public.nrr_capacity_create(uuid, jsonb, text, int), public.nrr_capacity_cancel(uuid, text),
  public.nrr_capacity_claim(uuid, uuid, text, text, uuid), public.nrr_capacity_update_claim(uuid, text, text), public.nrr_capacity_reopen(uuid, text),
  public.nrr_capacity_waitlist_add(uuid, uuid), public.nrr_capacity_match(uuid, int, int), public.nrr_capacity_queue_release(uuid, uuid[], int),
  public.nrr_capacity_mark_released(uuid), public.nrr_diary_report(uuid, date, date) to authenticated;
