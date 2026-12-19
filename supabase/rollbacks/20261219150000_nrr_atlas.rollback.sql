-- Rollback for 20261219150000_nrr_atlas.sql: removes Atlas conversations and messages.
-- Also restores nrr_delete_client as defined in 20261208120000_nrr_client_deletion.sql.
begin;
drop table if exists public.nrr_atlas_messages, public.nrr_atlas_conversations;
drop function if exists nrr_private.guard_atlas_message(), nrr_private.guard_atlas_conversation();

create or replace function public.nrr_delete_client(p_client_id uuid, p_confirm_name text)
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
commit;
