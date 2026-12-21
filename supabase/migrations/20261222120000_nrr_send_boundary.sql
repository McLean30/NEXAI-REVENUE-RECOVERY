-- =============================================================================
-- Email send boundary and shared contact limits (Stage 4 Build 3, correction A1)
--
-- STATUS: prepared and tested locally only. NOT applied to any shared database.
--
--   * nrr_contact_touches   one ledger of every marketing contact (email campaign
--                           recipients, real texts, later direct replies and
--                           follow-up steps): reserved -> sent / released / uncertain
--   * contact_protections   gains p_exclude_campaign (a campaign's own reservation
--                           and drafts never block itself) and counts the ledger
--   * campaign audience     the reviewed Brevo export now leaves out anyone the
--                           authoritative protections block, so a later block makes
--                           today's audience differ from the synced list
--   * nrr_begin_campaign_send  rechecks the exact recipients against the approved
--                           snapshot and every protection under a per-client lock,
--                           then reserves one touch per recipient (shared cap)
--   * SMS message trigger   takes the same per-client lock and counts the ledger
--
-- The previous definitions are saved in nrr_private.replaced_functions so the
-- rollback restores them exactly.
-- ROLLBACK: supabase/rollbacks/20261222120000_nrr_send_boundary.rollback.sql
-- =============================================================================

create table if not exists nrr_private.replaced_functions (
  migration   text not null,
  signature   text not null,
  definition  text not null,
  saved_at    timestamptz not null default now(),
  primary key (migration, signature)
);

insert into nrr_private.replaced_functions (migration, signature, definition)
select '20261222120000', s, pg_get_functiondef(s::regprocedure)
from unnest(array[
  'nrr_private.contact_protections(uuid, uuid)',
  'public.nrr_campaign_audience_export(uuid, uuid[])',
  'public.nrr_begin_campaign_send(uuid, text)',
  'nrr_private.sms_message_protection()'
]) s;

-- -----------------------------------------------------------------------------
-- Touch ledger
-- -----------------------------------------------------------------------------
create table public.nrr_contact_touches (
  id           bigint generated always as identity primary key,
  client_id    uuid not null references public.nrr_clients (id) on delete cascade,
  contact_id   uuid not null,
  channel      text not null check (channel in ('email', 'sms')),
  source_kind  text not null check (source_kind in ('email_campaign', 'sms_message', 'direct_reply', 'followup_step')),
  source_id    uuid not null,
  status       text not null default 'reserved' check (status in ('reserved', 'sent', 'released', 'uncertain')),
  touched_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (source_kind, source_id, contact_id),
  foreign key (contact_id, client_id) references public.nrr_contacts (id, client_id) on delete cascade
);
create index nrr_contact_touches_contact_idx on public.nrr_contact_touches (client_id, contact_id, touched_at desc);
create index nrr_contact_touches_source_idx on public.nrr_contact_touches (source_kind, source_id);
comment on table public.nrr_contact_touches is 'Every marketing contact across channels. Reserved, sent and uncertain touches count towards the client''s limits; released ones do not.';

alter table public.nrr_contact_touches enable row level security;
revoke all on table public.nrr_contact_touches from anon, authenticated;
grant select on table public.nrr_contact_touches to authenticated;
create policy "nrr touches view" on public.nrr_contact_touches for select to authenticated using (nrr_private.can_view_client(client_id));

/** One lock per client for every check-and-reserve of contact limits (email and SMS). */
create function nrr_private.cap_lock(p_client uuid) returns void language sql volatile set search_path = '' as $$
  select pg_advisory_xact_lock(hashtext('nrr_contact_cap'), hashtext(p_client::text));
$$;

-- -----------------------------------------------------------------------------
-- Contact protections: exclude the campaign's own reservation, count the ledger
-- -----------------------------------------------------------------------------
drop function nrr_private.contact_protections(uuid, uuid);
create function nrr_private.contact_protections(p_client uuid, p_contact uuid default null, p_exclude_campaign uuid default null)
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
  -- Contacts counted towards frequency limits: the touch ledger (every channel, reserved
  -- or done), plus older sends recorded before the ledger existed. A campaign's own
  -- reservation never counts against itself.
  sms_recent as (
    select m.contact_id, count(*) filter (where m.created_at > now() - interval '30 days') n30, count(*) filter (where m.created_at > now() - interval '90 days') n90,
      bool_or(m.status in ('uncertain', 'unknown') and m.created_at > now() - interval '30 days') uncertain
    from public.nrr_sms_messages m join public.nrr_sms_batches b on b.id = m.batch_id and not b.simulation join c on c.id = m.contact_id
    where m.status not in ('rejected', 'failed', 'queued') and m.created_at > now() - interval '90 days'
      and not exists (select 1 from public.nrr_contact_touches t where t.source_kind = 'sms_message' and t.source_id = m.id)
    group by m.contact_id
  ),
  email_recent as (
    select sm.contact_id, count(*) filter (where cp.sent_at > now() - interval '30 days') n30, count(*) n90
    from public.nrr_segment_members sm join public.nrr_campaigns cp on cp.segment_id = sm.segment_id and cp.send_status = 'sent' and cp.sent_at > now() - interval '90 days'
    join c on c.id = sm.contact_id where sm.excluded_at is null
      and not exists (select 1 from public.nrr_contact_touches t where t.source_kind = 'email_campaign' and t.source_id = cp.id)
    group by sm.contact_id
  ),
  touch_recent as (
    select t.contact_id, count(*) filter (where t.touched_at > now() - interval '30 days') n30, count(*) n90,
      bool_or(t.status = 'uncertain' and t.channel = 'sms' and t.touched_at > now() - interval '30 days') uncertain
    from public.nrr_contact_touches t join c on c.id = t.contact_id
    where t.status in ('reserved', 'sent', 'uncertain') and t.touched_at > now() - interval '90 days'
      and (p_exclude_campaign is null or t.source_id is distinct from p_exclude_campaign)
    group by t.contact_id
  ),
  -- Competing campaigns: an opportunity already in a draft or scheduled, or an unsent
  -- Customer Intelligence draft campaign from the last 30 days that includes this customer.
  conflict as (
    select o.contact_id from public.nrr_opportunities o join c on c.id = o.contact_id
    where o.stage in ('draft_created', 'scheduled')
      and (p_exclude_campaign is null or (o.campaign_id is distinct from p_exclude_campaign and o.sms_campaign_id is distinct from p_exclude_campaign))
    union
    select sm.contact_id from public.nrr_segment_members sm join c on c.id = sm.contact_id
    join public.nrr_segments g on g.id = sm.segment_id and g.rule ->> 'source' in ('opportunities', 'dynamic_segment')
    where sm.excluded_at is null and g.created_at > now() - interval '30 days'
      and not exists (select 1 from public.nrr_campaigns own where own.id = p_exclude_campaign and own.segment_id = g.id)
      and not exists (select 1 from public.nrr_sms_campaigns own where own.id = p_exclude_campaign and own.segment_id = g.id) and (
      exists (select 1 from public.nrr_campaigns cp where cp.segment_id = g.id and cp.status = 'draft' and cp.send_status is null)
      or exists (select 1 from public.nrr_sms_campaigns sc where sc.segment_id = g.id and sc.state in ('draft', 'audience', 'review', 'approval')))
  ),
  base as (
    select c.id,
      (c.email is not null and c.eligibility_status = 'verified_eligible' and not coalesce(c.opt_out_exercised, false) and not coalesce(sup.email_sup, false)) email_eligible,
      (c.num is not null and c.sms_eligibility_status = 'verified_eligible' and not coalesce(sup.sms_sup, false)) sms_eligible,
      c.last_email_contact_at, c.last_sms_contact_at, c.followups_stopped,
      rep.complaint, rep.safety, rep.declined, rep.later, rep.question,
      appt.contact_id is not null has_appt, coalesce(sr.n30, 0) + coalesce(er.n30, 0) + coalesce(tr.n30, 0) n30, coalesce(sr.n90, 0) + coalesce(er.n90, 0) + coalesce(tr.n90, 0) n90,
      coalesce(sr.uncertain, false) or coalesce(tr.uncertain, false) uncertain, conflict.contact_id is not null conflict, dup.id is not null dup
    from c left join sup on sup.id = c.id left join rep on rep.contact_id = c.id left join appt on appt.contact_id = c.id
    left join sms_recent sr on sr.contact_id = c.id left join email_recent er on er.contact_id = c.id left join touch_recent tr on tr.contact_id = c.id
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

/** The campaign's segment members that the protections block (or that can't be emailed now). */
create function nrr_private.campaign_protection_blocks(p_campaign_id uuid)
returns table (contact_id uuid, email text, reasons jsonb)
language sql stable security definer set search_path = '' set jit = off as $$
  with camp as (select * from public.nrr_campaigns where id = p_campaign_id),
  p as (select x.* from camp, nrr_private.contact_protections(camp.client_id, null, camp.id) x)
  select k.id, lower(k.email), p.reasons
  from camp join public.nrr_segment_members sm on sm.segment_id = camp.segment_id and sm.excluded_at is null
  join public.nrr_contacts k on k.id = sm.contact_id and k.client_id = sm.client_id
  join p on p.contact_id = k.id
  where k.email is not null and (p.blocked or not p.email_ok);
$$;

/** Same, for screens: who would be left out of this campaign now, and why. */
create function public.nrr_campaign_protection_blocks(p_campaign_id uuid)
returns table (contact_id uuid, email text, reasons jsonb)
language plpgsql stable security definer set search_path = '' as $$
declare v_client uuid;
begin
  select client_id into v_client from public.nrr_campaigns where id = p_campaign_id;
  if v_client is null or not nrr_private.can_view_client(v_client) then raise exception 'Campaign not found' using errcode = 'P0002'; end if;
  return query select * from nrr_private.campaign_protection_blocks(p_campaign_id);
end;
$$;

/**
 * Reviewed audience for the Brevo list: ONLY members who are currently eligible
 * AND pass every contact protection (excluding the campaign's own reservation),
 * optionally leaving out anyone in the segments of the listed other campaigns.
 */
create or replace function public.nrr_campaign_audience_export(p_campaign_id uuid, p_skip_campaign_ids uuid[] default '{}')
returns table (email text, first_name text, last_name text, test_inbox boolean)
language sql stable set search_path = '' as $$
  select distinct on (lower(c.email)) c.email, c.first_name, c.last_name, coalesce(c.eligibility_reason = 'controlled_test_inbox', false)
  from public.nrr_campaigns camp
  join public.nrr_segment_members sm on sm.segment_id = camp.segment_id and sm.excluded_at is null
  join public.nrr_contacts c on c.id = sm.contact_id and c.client_id = sm.client_id
  left join public.nrr_contact_suppressions s on s.client_id = c.client_id and s.email = c.email and s.lifted_at is null
  where camp.id = p_campaign_id and camp.segment_id is not null and camp.status = 'draft'
    and nrr_private.segment_bucket(c.eligibility_status, s.reason, c.followups_stopped, c.opt_out_exercised, c.email) = 'eligible'
    and not exists (
      select 1 from public.nrr_campaigns oc
      join public.nrr_segment_members om on om.segment_id = oc.segment_id and om.excluded_at is null
      where oc.id = any (coalesce(p_skip_campaign_ids, '{}')) and oc.client_id = camp.client_id and oc.id <> camp.id
        and om.contact_id = c.id)
    and not exists (select 1 from public.nrr_campaign_protection_blocks(p_campaign_id) b where b.contact_id = c.id)
  order by lower(c.email), c.email;
$$;

/** The exact recipients the server would send to now (contact ids), for the claim. */
create function nrr_private.campaign_final_recipients(p_campaign_id uuid)
returns table (contact_id uuid, email text)
language sql stable security definer set search_path = '' set jit = off as $$
  select distinct on (lower(c.email)) c.id, lower(c.email)
  from public.nrr_campaigns camp
  join public.nrr_segment_members sm on sm.segment_id = camp.segment_id and sm.excluded_at is null
  join public.nrr_contacts c on c.id = sm.contact_id and c.client_id = sm.client_id
  left join public.nrr_contact_suppressions s on s.client_id = c.client_id and s.email = c.email and s.lifted_at is null
  where camp.id = p_campaign_id and camp.segment_id is not null
    and nrr_private.segment_bucket(c.eligibility_status, s.reason, c.followups_stopped, c.opt_out_exercised, c.email) = 'eligible'
    and not exists (
      select 1 from public.nrr_campaigns oc
      join public.nrr_segment_members om on om.segment_id = oc.segment_id and om.excluded_at is null
      where oc.id in (select (jsonb_array_elements_text(coalesce(camp.audience -> 'brevo_sync' -> 'skip_campaign_ids', '[]')))::uuid)
        and oc.client_id = camp.client_id and oc.id <> camp.id and om.contact_id = c.id)
    and not exists (select 1 from nrr_private.campaign_protection_blocks(p_campaign_id) b where b.contact_id = c.id)
  order by lower(c.email), c.id;
$$;

-- -----------------------------------------------------------------------------
-- Final send boundary
-- -----------------------------------------------------------------------------
create or replace function public.nrr_begin_campaign_send(p_campaign_id uuid, p_approval_fingerprint text)
returns jsonb language plpgsql volatile security definer set search_path = '' set jit = off as $$
declare c public.nrr_campaigns; v_n int; v_sha text; v_blocked int;
begin
  perform nrr_private.require_admin();
  select * into c from public.nrr_campaigns where id = p_campaign_id for update;
  if c.id is null or c.status <> 'draft' then raise exception 'Campaign not found or not a draft' using errcode = 'P0002'; end if;
  if c.send_status in ('sending', 'sent', 'uncertain') then raise exception 'This campaign has already been sent or is being sent' using errcode = 'P0001', detail = 'duplicate'; end if;
  if not c.live_draft or c.brevo_campaign_status <> 'draft' or c.brevo_verified_at is null then
    raise exception 'The live Brevo draft isn''t ready' using errcode = 'P0001', detail = 'not_ready';
  end if;
  if c.approved_at is null or c.approval_fingerprint is distinct from p_approval_fingerprint then
    raise exception 'The campaign hasn''t been approved as it is now' using errcode = 'P0001', detail = 'not_approved';
  end if;
  -- One check-and-reserve at a time per client, shared with SMS: limits can't be exceeded by a race.
  perform nrr_private.cap_lock(c.client_id);
  select count(*) into v_blocked from nrr_private.campaign_protection_blocks(c.id);
  create temporary table if not exists nrr_send_recipients (contact_id uuid primary key, email text) on commit drop;
  truncate pg_temp.nrr_send_recipients;
  insert into pg_temp.nrr_send_recipients select * from nrr_private.campaign_final_recipients(c.id);
  select count(*), encode(sha256(convert_to(coalesce(string_agg(email, E'\n' order by email), ''), 'UTF8')), 'hex') into v_n, v_sha from pg_temp.nrr_send_recipients;
  -- The exact recipients must be the approved snapshot: never shrink or grow silently.
  if v_n is distinct from c.recipient_count or v_sha is distinct from c.audience_sha256 then
    update public.nrr_campaigns set approved_at = null, approved_by = null, approval_fingerprint = null where id = c.id;
    perform nrr_private.audit(c.client_id, 'campaign', c.id::text, 'campaign_send_blocked',
      format('Send of "%s" blocked: %s recipients pass every check now, %s were approved (%s blocked by contact protections). Sync the audience and approve again.', c.name, v_n, c.recipient_count, v_blocked));
    return jsonb_build_object('status', 'blocked', 'reason', 'audience_changed', 'eligible_now', v_n, 'approved', c.recipient_count, 'blocked_by_protections', v_blocked);
  end if;
  update public.nrr_campaigns set send_status = 'sending', send_requested_at = now(), send_requested_by = auth.uid(), brevo_error = null where id = c.id;
  insert into public.nrr_contact_touches (client_id, contact_id, channel, source_kind, source_id, status)
  select c.client_id, r.contact_id, 'email', 'email_campaign', c.id, 'reserved' from pg_temp.nrr_send_recipients r
  on conflict (source_kind, source_id, contact_id) do update set status = 'reserved', touched_at = now(), updated_at = now();
  perform nrr_private.audit(c.client_id, 'campaign', c.id::text, 'campaign_send_started',
    format('Send of "%s" (Brevo %s) to %s recipients requested; contact limits reserved.', c.name, c.brevo_campaign_id, c.recipient_count));
  return jsonb_build_object('status', 'sending', 'brevo_campaign_id', c.brevo_campaign_id, 'recipients', v_n);
end;
$$;

/** Keep the ledger and the contact's last email time in step with the campaign's send outcome. */
create function nrr_private.campaign_touch_outcome() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.send_status is not distinct from old.send_status then return new; end if;
  if new.send_status = 'sent' then
    update public.nrr_contact_touches set status = 'sent', updated_at = now() where source_kind = 'email_campaign' and source_id = new.id and status in ('reserved', 'uncertain');
    update public.nrr_contacts k set last_email_contact_at = greatest(k.last_email_contact_at, coalesce(new.sent_at, now()))
    from public.nrr_contact_touches t where t.source_kind = 'email_campaign' and t.source_id = new.id and t.contact_id = k.id;
  elsif new.send_status = 'failed' then
    update public.nrr_contact_touches set status = 'released', updated_at = now() where source_kind = 'email_campaign' and source_id = new.id and status in ('reserved', 'uncertain');
  elsif new.send_status = 'uncertain' then
    -- Unknown outcome: keep counting it until Brevo is checked.
    update public.nrr_contact_touches set status = 'uncertain', updated_at = now() where source_kind = 'email_campaign' and source_id = new.id and status = 'reserved';
  end if;
  return new;
end;
$$;
create trigger nrr_campaigns_touch_outcome after update of send_status on public.nrr_campaigns for each row execute function nrr_private.campaign_touch_outcome();

-- -----------------------------------------------------------------------------
-- SMS: same lock, same ledger
-- -----------------------------------------------------------------------------
create or replace function nrr_private.sms_message_protection() returns trigger language plpgsql security definer set search_path = '' as $$
declare s public.nrr_intel_settings; n30 int; n90 int; sim boolean;
begin
  select simulation into sim from public.nrr_sms_batches where id = new.batch_id;
  if sim or new.contact_id is null then return new; end if;
  perform nrr_private.cap_lock(new.client_id);
  select * into s from public.nrr_intel_settings where client_id = new.client_id;
  if s.client_id is null or (s.max_contacts_30_days is null and s.max_contacts_90_days is null) then return new; end if;
  select coalesce(sum(x.n30), 0), coalesce(sum(x.n90), 0) into n30, n90 from (
    select count(*) filter (where t.touched_at > now() - interval '30 days') n30, count(*) n90 from public.nrr_contact_touches t
    where t.client_id = new.client_id and t.contact_id = new.contact_id and t.status in ('reserved', 'sent', 'uncertain') and t.touched_at > now() - interval '90 days'
    union all
    select count(*) filter (where m.created_at > now() - interval '30 days'), count(*) from public.nrr_sms_messages m join public.nrr_sms_batches b on b.id = m.batch_id and not b.simulation
    where m.contact_id = new.contact_id and m.status not in ('rejected', 'failed', 'queued') and m.created_at > now() - interval '90 days'
      and not exists (select 1 from public.nrr_contact_touches t where t.source_kind = 'sms_message' and t.source_id = m.id)
    union all
    select count(*) filter (where cp.sent_at > now() - interval '30 days'), count(*) from public.nrr_segment_members sm
    join public.nrr_campaigns cp on cp.segment_id = sm.segment_id and cp.send_status = 'sent' and cp.sent_at > now() - interval '90 days'
    where sm.contact_id = new.contact_id and sm.excluded_at is null
      and not exists (select 1 from public.nrr_contact_touches t where t.source_kind = 'email_campaign' and t.source_id = cp.id)
  ) x;
  if (s.max_contacts_30_days is not null and n30 >= s.max_contacts_30_days) or (s.max_contacts_90_days is not null and n90 >= s.max_contacts_90_days) then
    raise exception 'A recipient has reached the contact frequency limit for this client' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

/** Record each real text in the ledger, and follow its status. */
create function nrr_private.sms_message_touch() returns trigger language plpgsql security definer set search_path = '' as $$
declare sim boolean;
begin
  if new.contact_id is null then return new; end if;
  select simulation into sim from public.nrr_sms_batches where id = new.batch_id;
  if sim then return new; end if;
  if tg_op = 'INSERT' then
    insert into public.nrr_contact_touches (client_id, contact_id, channel, source_kind, source_id, status)
    values (new.client_id, new.contact_id, 'sms', 'sms_message', new.id, case when new.status in ('failed', 'rejected', 'expired') then 'released' else 'reserved' end)
    on conflict (source_kind, source_id, contact_id) do nothing;
  elsif new.status is distinct from old.status then
    update public.nrr_contact_touches set updated_at = now(), status = case
      when new.status in ('accepted', 'sent', 'delivered') then 'sent'
      when new.status in ('failed', 'rejected', 'expired') then 'released'
      when new.status in ('uncertain', 'unknown') then 'uncertain' else status end
    where source_kind = 'sms_message' and source_id = new.id;
  end if;
  return new;
end;
$$;
create trigger nrr_sms_messages_touch after insert or update of status on public.nrr_sms_messages for each row execute function nrr_private.sms_message_touch();

-- -----------------------------------------------------------------------------
-- Grants
-- -----------------------------------------------------------------------------
revoke all on function nrr_private.cap_lock(uuid), nrr_private.contact_protections(uuid, uuid, uuid), nrr_private.campaign_protection_blocks(uuid),
  nrr_private.campaign_final_recipients(uuid), nrr_private.campaign_touch_outcome(), nrr_private.sms_message_touch() from public, anon, authenticated;
revoke all on function public.nrr_campaign_protection_blocks(uuid) from public, anon;
grant execute on function public.nrr_campaign_protection_blocks(uuid) to authenticated;
