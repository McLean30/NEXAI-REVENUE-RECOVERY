-- =============================================================================
-- NEXAI REVENUE RECOVERY — Phase 6: segment membership and segment campaigns
-- =============================================================================
-- STATUS: prepared and tested locally only. NOT applied to the live database.
--
-- PURPOSE
--   * Saved segments can now hold an explicit, explainable MEMBERSHIP (which
--     customers are in the group and which stored value put them there),
--     calculated by the application's deterministic grouping rules and
--     recalculated on request. Owners can exclude individual records.
--   * Each campaign can be permanently linked to the segment it targets, keep
--     its own strategy, and record the reviewed audience prepared for it.
--
-- IMPACT: additive only.
--   * nrr_segments: 4 new columns. Every existing segment becomes
--     kind = 'filter' and keeps working exactly as before.
--   * New table nrr_segment_members (RLS on, nothing for anon).
--   * nrr_campaigns: 3 new nullable/defaulted columns. Existing campaigns keep
--     segment_id NULL ("not linked") and are otherwise untouched.
--   * 5 new SECURITY INVOKER functions (Row Level Security applies) and
--     3 trigger functions. No existing function, policy or row is changed.
--   * Eligibility is NEVER derived from membership: every count re-reads the
--     contact's own eligibility and active suppression at query time.
--   * Nothing here sends, schedules or approves anything.
--
-- ROLLBACK: supabase/rollbacks/20261207120000_nrr_segment_campaigns.rollback.sql
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Segments: filter segments (existing) and membership segments (new)
-- -----------------------------------------------------------------------------
alter table public.nrr_segments
  add column kind text not null default 'filter' check (kind in ('filter', 'membership')),
  add column rule jsonb check (rule is null or (jsonb_typeof(rule) = 'object' and pg_column_size(rule) <= 16384)),
  add column opportunity text check (opportunity is null or char_length(opportunity) <= 500),
  add column recalculated_at timestamptz;
alter table public.nrr_segments add constraint nrr_segments_membership_rule check (kind = 'filter' or rule is not null);

comment on column public.nrr_segments.kind is 'filter: counted live from filters. membership: explicit members in nrr_segment_members.';
comment on column public.nrr_segments.rule is 'The deterministic grouping rule that produced the membership (shown to the owner).';

-- -----------------------------------------------------------------------------
-- Segment members. Keyed (segment, contact); the composite foreign keys make a
-- cross-client membership impossible. Exclusions survive recalculation.
-- -----------------------------------------------------------------------------
create table public.nrr_segment_members (
  segment_id        uuid not null,
  client_id         uuid not null,
  contact_id        uuid not null,
  -- The stored values that matched the rule (explanation only; e.g. a service name).
  matched_values    text[] not null default '{}' check (cardinality(matched_values) <= 20),
  added_at          timestamptz not null default now(),
  excluded_at       timestamptz,
  excluded_by       uuid,
  exclusion_reason  text check (exclusion_reason is null or char_length(btrim(exclusion_reason)) between 3 and 300),
  primary key (segment_id, contact_id),
  constraint nrr_segment_members_exclusion_consistent check ((excluded_at is null) = (exclusion_reason is null)),
  foreign key (segment_id, client_id) references public.nrr_segments (id, client_id) on delete restrict,
  foreign key (contact_id, client_id) references public.nrr_contacts (id, client_id) on delete restrict
);
create index nrr_segment_members_contact_idx on public.nrr_segment_members (contact_id);
create index nrr_segment_members_client_idx on public.nrr_segment_members (client_id, segment_id);

create function nrr_private.guard_segment_member() returns trigger
language plpgsql set search_path = '' as $$
declare v_kind text; v_archived timestamptz;
begin
  if tg_op = 'DELETE' then
    if old.excluded_at is not null then
      raise exception 'An excluded record stays recorded; include it again instead' using errcode = 'P0001';
    end if;
    return old;
  end if;
  select kind, archived_at into v_kind, v_archived from public.nrr_segments where id = new.segment_id;
  if v_kind is distinct from 'membership' then
    raise exception 'Only membership segments have members' using errcode = 'P0001';
  end if;
  if v_archived is not null then
    raise exception 'This segment is archived' using errcode = 'P0001';
  end if;
  if tg_op = 'INSERT' then
    new.added_at := now();
    if new.excluded_at is not null then new.excluded_at := now(); new.excluded_by := auth.uid(); end if;
    return new;
  end if;
  if (new.segment_id, new.client_id, new.contact_id) is distinct from (old.segment_id, old.client_id, old.contact_id) then
    raise exception 'A membership cannot be moved' using errcode = 'P0001';
  end if;
  new.added_at := old.added_at;
  if new.excluded_at is not null and old.excluded_at is null then
    new.excluded_at := now(); new.excluded_by := auth.uid();
  elsif new.excluded_at is null then
    new.excluded_by := null;
  else
    new.excluded_at := old.excluded_at; new.excluded_by := old.excluded_by;
  end if;
  return new;
end;
$$;

create function nrr_private.segment_member_history() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_name text;
begin
  if (new.excluded_at is null) = (old.excluded_at is null) then return null; end if;
  select name into v_name from public.nrr_segments where id = new.segment_id;
  -- No customer details in the summary: the contact is referenced by id only.
  perform nrr_private.audit(new.client_id, 'segment', new.segment_id::text,
    case when new.excluded_at is not null then 'segment_member_excluded' else 'segment_member_included' end,
    format('A customer was %s segment "%s".', case when new.excluded_at is not null then 'excluded from' else 'included again in' end, v_name),
    jsonb_build_object('contact_id', new.contact_id, 'reason', new.exclusion_reason));
  return null;
end;
$$;

create trigger nrr_segment_members_guard before insert or update or delete on public.nrr_segment_members
  for each row execute function nrr_private.guard_segment_member();
create trigger nrr_segment_members_history after update on public.nrr_segment_members
  for each row execute function nrr_private.segment_member_history();

-- -----------------------------------------------------------------------------
-- Campaigns: permanent segment link, own strategy, reviewed audience record
-- -----------------------------------------------------------------------------
alter table public.nrr_campaigns
  add column segment_id uuid,
  add column campaign_strategy text not null default '' check (char_length(campaign_strategy) <= 4000),
  add column audience jsonb check (audience is null or (jsonb_typeof(audience) = 'object' and pg_column_size(audience) <= 8192));
alter table public.nrr_campaigns add constraint nrr_campaigns_segment_fk
  foreign key (segment_id, client_id) references public.nrr_segments (id, client_id) on delete restrict;
create index nrr_campaigns_segment_idx on public.nrr_campaigns (segment_id) where segment_id is not null;

comment on column public.nrr_campaigns.segment_id is 'The segment this campaign targets. Set once; can never be changed or cleared.';
comment on column public.nrr_campaigns.audience is 'Last reviewed CSV export (csv_export) and the campaign''s own Brevo list from NRR 05 (brevo_sync): ids and counts only, no personal data.';
-- A Brevo list belongs to exactly one campaign (so clients and campaigns never share a list).
create unique index nrr_campaigns_brevo_list_idx on public.nrr_campaigns (((audience -> 'brevo_sync' ->> 'list_id')))
  where audience -> 'brevo_sync' ->> 'list_id' is not null;

create function nrr_private.guard_campaign_segment() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and old.segment_id is not null and new.segment_id is distinct from old.segment_id then
    raise exception 'A campaign stays linked to its original segment' using errcode = 'P0001';
  end if;
  if new.segment_id is not null and (tg_op = 'INSERT' or old.segment_id is null) and exists (
    select 1 from public.nrr_segments s where s.id = new.segment_id and (s.kind <> 'membership' or s.archived_at is not null)
  ) then
    raise exception 'Campaigns can only target an active membership segment' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create trigger nrr_campaigns_guard_segment before insert or update on public.nrr_campaigns
  for each row execute function nrr_private.guard_campaign_segment();

revoke all on function nrr_private.guard_segment_member(), nrr_private.segment_member_history(),
  nrr_private.guard_campaign_segment() from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- Eligibility bucket: one place, four mutually exclusive answers.
--   eligible   = currently eligible for email marketing (verified, not
--                suppressed, follow-ups not stopped, no opt-out, has email)
--   suppressed = an active suppression exists (always wins)
--   unverified = not yet reviewed or evidence incomplete
--   ineligible = everything else (marked ineligible, opted out, stopped, no email)
-- -----------------------------------------------------------------------------
create function nrr_private.segment_bucket(p_status public.nrr_eligibility_status, p_reason public.nrr_suppression_reason,
  p_followups_stopped boolean, p_opt_out_exercised boolean, p_email text)
returns text language sql immutable set search_path = '' as $$
  select case
    when p_reason is not null then 'suppressed'
    when p_email is not null and nrr_private.is_marketing_eligible(p_status, p_reason, p_followups_stopped, p_opt_out_exercised) then 'eligible'
    when p_status in ('unknown', 'pending_review', 'consent_recorded', 'soft_opt_in_recorded') then 'unverified'
    else 'ineligible'
  end;
$$;

-- -----------------------------------------------------------------------------
-- API functions (SECURITY INVOKER: Row Level Security applies to the caller)
-- -----------------------------------------------------------------------------

/** Grouping inputs for one client: stored purchase fields and eligibility bucket only. Page with .range(). */
create function public.nrr_segmentation_facts(p_client_id uuid)
returns table (id uuid, previous_service text, previous_category text, customer_type text, last_purchase_date date, bucket text)
language sql stable security invoker set search_path = '' as $$
  select c.id, c.previous_service, c.previous_category, c.customer_type, c.last_purchase_date,
         nrr_private.segment_bucket(c.eligibility_status, s.reason, c.followups_stopped, c.opt_out_exercised, c.email)
  from public.nrr_contacts c
  left join public.nrr_contact_suppressions s on s.client_id = c.client_id and s.email = c.email and s.lifted_at is null
  where c.client_id = p_client_id
  order by c.id;
$$;

/**
 * Replace a membership segment's members with the supplied list (the result
 * of a recalculation). Exclusions are kept. Returns what changed.
 * p_members: [{"contact_id": uuid, "values": [text]}], at most 10,000.
 */
create function public.nrr_segment_apply_membership(p_segment_id uuid, p_members jsonb)
returns jsonb language plpgsql volatile security invoker set search_path = '' as $$
declare
  seg record; v_removed int; v_added int; v_total int;
begin
  if jsonb_typeof(p_members) <> 'array' or jsonb_array_length(p_members) > 10000 then
    raise exception 'Members must be an array of at most 10,000 entries' using errcode = '22023';
  end if;
  -- Locks the segment (RLS: only managers of the client can update it).
  select id, client_id, kind, archived_at into seg from public.nrr_segments where id = p_segment_id for update;
  if seg.id is null then raise exception 'Segment not found' using errcode = 'P0002'; end if;
  if seg.kind <> 'membership' or seg.archived_at is not null then
    raise exception 'Only an active membership segment can be recalculated' using errcode = 'P0001';
  end if;

  -- Plain statements over the supplied list (no temporary tables needed).
  delete from public.nrr_segment_members sm
  where sm.segment_id = seg.id and sm.excluded_at is null
    and not exists (select 1 from jsonb_array_elements(p_members) m where (m ->> 'contact_id')::uuid = sm.contact_id);
  get diagnostics v_removed = row_count;

  with src as (
    select distinct on ((m ->> 'contact_id')::uuid) (m ->> 'contact_id')::uuid contact_id,
           coalesce((select array_agg(left(v, 200)) from (
             select jsonb_array_elements_text(case when jsonb_typeof(m -> 'values') = 'array' then m -> 'values' else '[]' end) v limit 20) x), '{}') vals
    from jsonb_array_elements(p_members) m
  ), ins as (
    insert into public.nrr_segment_members (segment_id, client_id, contact_id, matched_values)
    select seg.id, seg.client_id, src.contact_id, src.vals from src
    on conflict (segment_id, contact_id) do update set matched_values = excluded.matched_values
    returning (xmax = 0) inserted
  )
  select count(*), count(*) filter (where inserted) into v_total, v_added from ins;

  update public.nrr_segments set recalculated_at = now() where id = seg.id;
  return jsonb_build_object('members', v_total, 'added', v_added, 'removed', v_removed,
    'excluded', (select count(*) from public.nrr_segment_members where segment_id = seg.id and excluded_at is not null));
end;
$$;

/** Per membership segment: live counts by eligibility bucket (excluded records never counted as members). */
create function public.nrr_segment_summaries(p_client_id uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with m as (
    select sm.segment_id, sm.excluded_at, c.last_purchase_date, c.updated_at, c.created_at,
           nrr_private.segment_bucket(c.eligibility_status, s.reason, c.followups_stopped, c.opt_out_exercised, c.email) bucket
    from public.nrr_segment_members sm
    join public.nrr_contacts c on c.id = sm.contact_id and c.client_id = sm.client_id
    left join public.nrr_contact_suppressions s on s.client_id = c.client_id and s.email = c.email and s.lifted_at is null
    where sm.client_id = p_client_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'segment_id', g.id,
    'total', coalesce(x.total, 0), 'eligible', coalesce(x.eligible, 0), 'unverified', coalesce(x.unverified, 0),
    'ineligible', coalesce(x.ineligible, 0), 'suppressed', coalesce(x.suppressed, 0), 'excluded', coalesce(x.excluded, 0),
    'latest_purchase', x.latest_purchase, 'unknown_date', coalesce(x.unknown_date, 0),
    -- Contacts added or changed since the last recalculation (membership may be out of date).
    'changed_since', (select count(*) from public.nrr_contacts c where c.client_id = p_client_id
                       and greatest(c.created_at, c.updated_at) > coalesce(g.recalculated_at, '-infinity'::timestamptz))
  ) order by g.created_at), '[]')
  from public.nrr_segments g
  left join lateral (
    select count(*) filter (where excluded_at is null) total,
           count(*) filter (where excluded_at is null and bucket = 'eligible') eligible,
           count(*) filter (where excluded_at is null and bucket = 'unverified') unverified,
           count(*) filter (where excluded_at is null and bucket = 'ineligible') ineligible,
           count(*) filter (where excluded_at is null and bucket = 'suppressed') suppressed,
           count(*) filter (where excluded_at is not null) excluded,
           max(last_purchase_date) filter (where excluded_at is null) latest_purchase,
           count(*) filter (where excluded_at is null and last_purchase_date is null) unknown_date
    from m where m.segment_id = g.id
  ) x on true
  where g.client_id = p_client_id and g.kind = 'membership' and g.archived_at is null;
$$;

/** One segment's members with their live eligibility bucket. Page with .range() and count. */
create function public.nrr_segment_member_list(p_segment_id uuid, p_search text default null, p_bucket text default null, p_excluded boolean default false)
returns table (contact_id uuid, first_name text, last_name text, email text, customer_reference text, previous_service text,
  previous_category text, last_purchase_date date, bucket text, matched_values text[], excluded_at timestamptz, exclusion_reason text)
language sql stable security invoker set search_path = '' as $$
  select * from (
    select c.id, c.first_name, c.last_name, c.email, c.customer_reference, c.previous_service, c.previous_category, c.last_purchase_date,
           nrr_private.segment_bucket(c.eligibility_status, s.reason, c.followups_stopped, c.opt_out_exercised, c.email) bucket,
           sm.matched_values, sm.excluded_at, sm.exclusion_reason
    from public.nrr_segment_members sm
    join public.nrr_contacts c on c.id = sm.contact_id and c.client_id = sm.client_id
    left join public.nrr_contact_suppressions s on s.client_id = c.client_id and s.email = c.email and s.lifted_at is null
    where sm.segment_id = p_segment_id
      and (sm.excluded_at is not null) = coalesce(p_excluded, false)
      and (coalesce(btrim(p_search), '') = ''
           or c.email ilike '%' || btrim(p_search) || '%'
           or concat_ws(' ', c.first_name, c.last_name) ilike '%' || btrim(p_search) || '%'
           or c.customer_reference ilike '%' || btrim(p_search) || '%'
           or c.previous_service ilike '%' || btrim(p_search) || '%')
  ) r
  where p_bucket is null or r.bucket = p_bucket
  order by r.last_name nulls last, r.first_name nulls last, r.id;
$$;

/**
 * The audience of one campaign: its segment's current members by eligibility
 * bucket, and how many of its eligible members are also in the segment of
 * another active campaign for the same client (possible duplicate outreach).
 */
create function public.nrr_campaign_audience(p_campaign_id uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with camp as (
    select id, client_id, segment_id from public.nrr_campaigns where id = p_campaign_id
  ), mem as (
    select sm.contact_id,
           nrr_private.segment_bucket(c.eligibility_status, s.reason, c.followups_stopped, c.opt_out_exercised, c.email) bucket
    from camp
    join public.nrr_segment_members sm on sm.segment_id = camp.segment_id and sm.excluded_at is null
    join public.nrr_contacts c on c.id = sm.contact_id and c.client_id = sm.client_id
    left join public.nrr_contact_suppressions s on s.client_id = c.client_id and s.email = c.email and s.lifted_at is null
  )
  select case when not exists (select 1 from camp) then null
              when (select segment_id from camp) is null then jsonb_build_object('linked', false)
  else jsonb_build_object(
    'linked', true,
    'total', (select count(*) from mem),
    'eligible', (select count(*) from mem where bucket = 'eligible'),
    'unverified', (select count(*) from mem where bucket = 'unverified'),
    'ineligible', (select count(*) from mem where bucket = 'ineligible'),
    'suppressed', (select count(*) from mem where bucket = 'suppressed'),
    'excluded', (select count(*) from public.nrr_segment_members sm, camp where sm.segment_id = camp.segment_id and sm.excluded_at is not null),
    'overlaps', (
      select coalesce(jsonb_agg(jsonb_build_object('campaign_id', o.id, 'campaign_name', o.name, 'segment_id', o.segment_id,
               'has_brevo_draft', o.brevo_campaign_id is not null, 'has_synced_audience', o.synced,
               'overlap_total', o.n, 'overlap_eligible', o.e) order by o.n desc), '[]')
      from (
        select oc.id, oc.name, oc.segment_id, oc.brevo_campaign_id,
               (oc.audience -> 'brevo_sync' ->> 'list_id') is not null synced,
               count(*) n, count(*) filter (where mem.bucket = 'eligible') e
        from camp
        join public.nrr_campaigns oc on oc.client_id = camp.client_id and oc.id <> camp.id and oc.status = 'draft' and oc.segment_id is not null
        join public.nrr_segment_members om on om.segment_id = oc.segment_id and om.excluded_at is null
        join mem on mem.contact_id = om.contact_id
        group by oc.id, oc.name, oc.segment_id, oc.brevo_campaign_id, synced
      ) o
    )
  ) end;
$$;

/**
 * Reviewed audience for a manual Brevo list import: ONLY members who are
 * currently eligible (never unverified, ineligible, suppressed or excluded),
 * optionally leaving out anyone in the segments of the listed other campaigns.
 */
create function public.nrr_campaign_audience_export(p_campaign_id uuid, p_skip_campaign_ids uuid[] default '{}')
returns table (email text, first_name text, last_name text)
language sql stable security invoker set search_path = '' as $$
  select distinct on (lower(c.email)) c.email, c.first_name, c.last_name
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
  order by lower(c.email), c.email;
$$;

revoke all on function public.nrr_segmentation_facts(uuid), public.nrr_segment_apply_membership(uuid, jsonb),
  public.nrr_segment_summaries(uuid), public.nrr_segment_member_list(uuid, text, text, boolean),
  public.nrr_campaign_audience(uuid), public.nrr_campaign_audience_export(uuid, uuid[]),
  nrr_private.segment_bucket(public.nrr_eligibility_status, public.nrr_suppression_reason, boolean, boolean, text)
  from public, anon;
grant execute on function public.nrr_segmentation_facts(uuid), public.nrr_segment_apply_membership(uuid, jsonb),
  public.nrr_segment_summaries(uuid), public.nrr_segment_member_list(uuid, text, text, boolean),
  public.nrr_campaign_audience(uuid), public.nrr_campaign_audience_export(uuid, uuid[]),
  nrr_private.segment_bucket(public.nrr_eligibility_status, public.nrr_suppression_reason, boolean, boolean, text)
  to authenticated;

-- -----------------------------------------------------------------------------
-- Privileges and Row Level Security for the new table
-- -----------------------------------------------------------------------------
revoke all on table public.nrr_segment_members from anon, authenticated;
grant select, insert, update, delete on table public.nrr_segment_members to authenticated;
alter table public.nrr_segment_members enable row level security;

create policy "nrr staff view permitted client rows" on public.nrr_segment_members
  for select to authenticated using (nrr_private.can_view_client(client_id));
create policy "nrr staff insert for manageable clients" on public.nrr_segment_members
  for insert to authenticated with check (nrr_private.can_manage_client(client_id));
create policy "nrr staff update for manageable clients" on public.nrr_segment_members
  for update to authenticated using (nrr_private.can_manage_client(client_id)) with check (nrr_private.can_manage_client(client_id));
-- Only recalculation removes rows, and never an exclusion (the trigger also refuses).
create policy "nrr staff remove recalculated members" on public.nrr_segment_members
  for delete to authenticated using (nrr_private.can_manage_client(client_id) and excluded_at is null);
