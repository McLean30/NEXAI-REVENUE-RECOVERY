-- =============================================================================
-- NEXAI REVENUE RECOVERY — Permanent client deletion
-- =============================================================================
-- PURPOSE
--   An owner or admin can permanently delete one client and every record that
--   belongs to it, in a single transaction: either everything goes or nothing
--   changes. This is not archiving.
--
-- WHAT IS DELETED (rows of that client only)
--   nrr_revenue_entries, nrr_lead_activities, nrr_replies, nrr_inbound_messages,
--   nrr_campaigns, nrr_segment_members, nrr_segments, nrr_campaign_analyses,
--   nrr_contact_events, nrr_contact_suppressions, nrr_contacts,
--   nrr_eligibility_batches, nrr_contact_import_rows, nrr_contact_imports,
--   nrr_notification_events, nrr_client_access, nrr_audit_events, nrr_clients.
--
-- WHAT IS KEPT
--   Other clients' rows, staff, settings, push subscriptions, Marketing HQ
--   (hq_*) tables. One anonymous audit entry ("a client was deleted", counts and
--   numeric Brevo ids only; no name, no customer details) records that a
--   deletion happened and what may need removing in Brevo.
--
-- EXTERNAL DATA: Brevo lists and drafts live outside this database. Their ids
--   are returned so the dashboard can list them for manual or NRR 06 cleanup.
--
-- IMPACT: two new functions; guard_segment_member gains one narrowly scoped
--   exception (excluded members of the client being deleted may be removed).
--   No table, column, policy or existing row changes.
--
-- ROLLBACK: supabase/rollbacks/20261208120000_nrr_client_deletion.rollback.sql
-- =============================================================================

-- Segment members: excluded rows stay recorded, except while their whole
-- client is being deleted by nrr_delete_client (transaction-local flag).
create or replace function nrr_private.guard_segment_member() returns trigger
language plpgsql set search_path = '' as $$
declare v_kind text; v_archived timestamptz;
begin
  if tg_op = 'DELETE' then
    if old.excluded_at is not null
       and current_setting('nrr.deleting_client', true) is distinct from old.client_id::text then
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

-- -----------------------------------------------------------------------------
-- Brevo references held by a client's campaigns (ids only).
-- -----------------------------------------------------------------------------
create function nrr_private.client_brevo_refs(p_client_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'draft_campaigns', coalesce((
      select jsonb_agg(jsonb_build_object('brevo_campaign_id', c.brevo_campaign_id, 'campaign_name', c.name,
               'brevo_status', c.brevo_campaign_status, 'nrr_status', c.status) order by c.created_at)
      from public.nrr_campaigns c where c.client_id = p_client_id and c.brevo_campaign_id is not null), '[]'),
    'lists', coalesce((
      select jsonb_agg(jsonb_build_object('list_id', (c.audience -> 'brevo_sync' ->> 'list_id')::bigint,
               'list_name', c.audience -> 'brevo_sync' ->> 'list_name', 'campaign_name', c.name) order by c.created_at)
      from public.nrr_campaigns c where c.client_id = p_client_id and c.audience -> 'brevo_sync' ->> 'list_id' is not null), '[]'));
$$;

-- -----------------------------------------------------------------------------
-- What deleting this client would remove (owner/admin only). Null if not found.
-- -----------------------------------------------------------------------------
create function public.nrr_client_deletion_summary(p_client_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_client public.nrr_clients;
begin
  if not nrr_private.is_admin() then
    raise exception 'Only an owner or admin can delete a client' using errcode = '42501';
  end if;
  select * into v_client from public.nrr_clients where id = p_client_id;
  if v_client.id is null then return null; end if;
  return jsonb_build_object(
    'client_id', v_client.id, 'business_name', v_client.business_name, 'status', v_client.status,
    'counts', jsonb_build_object(
      'contacts', (select count(*) from public.nrr_contacts where client_id = p_client_id),
      'imports', (select count(*) from public.nrr_contact_imports where client_id = p_client_id),
      'eligibility_reviews', (select count(*) from public.nrr_eligibility_batches where client_id = p_client_id),
      'suppressions', (select count(*) from public.nrr_contact_suppressions where client_id = p_client_id),
      'segments', (select count(*) from public.nrr_segments where client_id = p_client_id),
      'analyses', (select count(*) from public.nrr_campaign_analyses where client_id = p_client_id),
      'campaigns', (select count(*) from public.nrr_campaigns where client_id = p_client_id),
      'replies', (select count(*) from public.nrr_replies where client_id = p_client_id),
      'lead_actions', (select count(*) from public.nrr_lead_activities where client_id = p_client_id),
      'inbound_messages', (select count(*) from public.nrr_inbound_messages where client_id = p_client_id),
      'revenue_entries', (select count(*) from public.nrr_revenue_entries where client_id = p_client_id)),
    'revenue', jsonb_build_object(
      'sales_pence', (select coalesce(sum(sale_amount_pence), 0) from public.nrr_revenue_entries where client_id = p_client_id and archived_at is null),
      'commission_pence', (select coalesce(sum(commission_pence), 0) from public.nrr_revenue_entries where client_id = p_client_id and archived_at is null)),
    'brevo', nrr_private.client_brevo_refs(p_client_id));
end;
$$;

-- -----------------------------------------------------------------------------
-- Permanently delete one client and all of its records (owner/admin only).
-- p_confirm_name must equal the client's business name exactly.
-- All or nothing: any failure rolls the whole deletion back.
-- -----------------------------------------------------------------------------
create function public.nrr_delete_client(p_client_id uuid, p_confirm_name text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_client public.nrr_clients;
  v_brevo jsonb;
  v_counts jsonb := '{}';
  v_campaigns uuid[];
  v_replies uuid[];
  n bigint;
begin
  if not nrr_private.is_admin() then
    raise exception 'Only an owner or admin can delete a client' using errcode = '42501';
  end if;
  -- Lock the client: a second, simultaneous request waits here, then finds nothing.
  select * into v_client from public.nrr_clients where id = p_client_id for update;
  if v_client.id is null then
    raise exception 'Client not found. It may already have been deleted.' using errcode = 'P0002';
  end if;
  if p_confirm_name is null or btrim(p_confirm_name) <> btrim(v_client.business_name) then
    raise exception 'The business name doesn''t match, so nothing was deleted.' using errcode = '22023';
  end if;

  select coalesce(array_agg(id), '{}') into v_campaigns from public.nrr_campaigns where client_id = p_client_id;
  select coalesce(array_agg(id), '{}') into v_replies from public.nrr_replies where client_id = p_client_id;

  -- Never touch another client's data: refuse if any of it points at this client.
  if exists (select 1 from public.nrr_replies where client_id <> p_client_id and campaign_id = any (v_campaigns))
     or exists (select 1 from public.nrr_revenue_entries where client_id <> p_client_id and (campaign_id = any (v_campaigns) or reply_id = any (v_replies)))
     or exists (select 1 from public.nrr_inbound_messages where client_id <> p_client_id and (campaign_id = any (v_campaigns) or reply_id = any (v_replies))) then
    raise exception 'Another client''s records refer to this client, so nothing was deleted. Contact support.' using errcode = 'P0001';
  end if;

  v_brevo := nrr_private.client_brevo_refs(p_client_id);
  perform set_config('nrr.deleting_client', p_client_id::text, true);

  -- Children first, so no foreign key action ever updates a row.
  delete from public.nrr_revenue_entries where client_id = p_client_id;
  get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('revenue_entries', n);
  delete from public.nrr_lead_activities where client_id = p_client_id;
  get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('lead_actions', n);
  -- Replies and captured messages refer to each other: unlink, then delete both.
  update public.nrr_inbound_messages set reply_id = null
   where reply_id = any (v_replies) or (client_id = p_client_id and reply_id is not null);
  delete from public.nrr_replies where client_id = p_client_id;
  get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('replies', n);
  delete from public.nrr_inbound_messages
   where client_id = p_client_id or (client_id is null and campaign_id = any (v_campaigns));
  get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('inbound_messages', n);
  delete from public.nrr_campaigns where client_id = p_client_id;
  get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('campaigns', n);
  delete from public.nrr_segment_members where client_id = p_client_id;
  get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('segment_members', n);
  delete from public.nrr_segments where client_id = p_client_id;
  get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('segments', n);
  delete from public.nrr_campaign_analyses where client_id = p_client_id;
  get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('analyses', n);
  delete from public.nrr_contact_events where client_id = p_client_id;
  get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('contact_events', n);
  delete from public.nrr_contact_suppressions where client_id = p_client_id;
  get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('suppressions', n);
  delete from public.nrr_contacts where client_id = p_client_id;
  get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('contacts', n);
  delete from public.nrr_eligibility_batches where client_id = p_client_id;
  get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('eligibility_reviews', n);
  delete from public.nrr_contact_import_rows where client_id = p_client_id;
  delete from public.nrr_contact_imports where client_id = p_client_id;
  get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('imports', n);
  delete from public.nrr_notification_events where client_id = p_client_id or url like '%' || p_client_id::text || '%';
  get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('notifications', n);
  delete from public.nrr_client_access where client_id = p_client_id;   -- its audit trigger writes rows removed next
  delete from public.nrr_audit_events where client_id = p_client_id or entity_id = p_client_id::text;
  get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('audit_events', n);
  delete from public.nrr_clients where id = p_client_id;

  -- One anonymous record that a deletion happened (no name, no customer details).
  insert into public.nrr_audit_events (actor_id, actor_name, client_id, entity, entity_id, action, summary, changes)
  values (auth.uid(), nrr_private.actor_name(), null, 'client', null, 'client_deleted',
          'A client and all of its Revenue Recovery records were permanently deleted.',
          jsonb_build_object('deleted', v_counts,
            'brevo_campaign_ids', (select coalesce(jsonb_agg(d -> 'brevo_campaign_id'), '[]') from jsonb_array_elements(v_brevo -> 'draft_campaigns') d),
            'brevo_list_ids', (select coalesce(jsonb_agg(l -> 'list_id'), '[]') from jsonb_array_elements(v_brevo -> 'lists') l)));

  return jsonb_build_object('deleted', true, 'business_name', v_client.business_name, 'counts', v_counts, 'brevo', v_brevo);
end;
$$;

revoke all on function nrr_private.client_brevo_refs(uuid) from public, anon, authenticated;
revoke all on function public.nrr_client_deletion_summary(uuid), public.nrr_delete_client(uuid, text) from public, anon;
grant execute on function public.nrr_client_deletion_summary(uuid), public.nrr_delete_client(uuid, text) to authenticated;
