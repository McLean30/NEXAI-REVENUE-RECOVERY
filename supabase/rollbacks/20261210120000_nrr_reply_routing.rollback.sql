-- Rollback for 20261210120000_nrr_reply_routing.sql
-- Restores the Phase 4 capture function and removes mailbox routing, campaign
-- reply references and the classification/retry functions. Captured messages
-- and leads are kept (their mailbox link and routing warning are dropped).
begin;

drop function if exists public.nrr_rotate_reply_mailbox(uuid);
drop function if exists public.nrr_set_reply_mailbox_status(uuid, text);
drop function if exists public.nrr_register_reply_mailbox(uuid, text, text);
drop function if exists public.nrr_inbound_awaiting_analysis(text, integer, integer);
drop function if exists public.nrr_record_inbound_classification(text, uuid, text, jsonb);

create or replace function public.nrr_capture_inbound_reply(p_secret text, p_message jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  cfg           record;
  v_key         text := p_message ->> 'message_key';
  v_provider    text := p_message ->> 'provider';
  v_email       text := lower(btrim(coalesce(p_message ->> 'sender_email', '')));
  v_subject     text := left(btrim(coalesce(p_message ->> 'subject', '')), 300);
  v_excerpt     text := btrim(coalesce(p_message ->> 'excerpt', ''));
  v_ref         text := p_message ->> 'campaign_reference';
  v_received    timestamptz;
  v_redactions  integer := coalesce((p_message ->> 'redactions')::integer, 0);
  v_base        text;
  v_campaigns   uuid[];
  v_contacts    uuid[];
  v_client      uuid;
  v_campaign    uuid;
  v_contact     uuid;
  v_cmatch      text := 'none';
  v_pmatch      text := 'none';
  v_id          uuid;
  v_candidates  integer := 0;
begin
  select * into cfg from nrr_private.inbound_reply_config where id = 1;
  if cfg.secret_sha256 is null or p_secret is null or length(p_secret) < 32
     or encode(sha256(convert_to(p_secret, 'UTF8')), 'hex') <> cfg.secret_sha256 then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not cfg.enabled then
    raise exception 'inbound capture is disabled' using errcode = '42501';
  end if;
  if v_key is null or v_key !~ '^[0-9a-f]{64}$' or v_provider is null or v_provider !~ '^[a-z0-9_-]{1,40}$'
     or char_length(v_excerpt) not between 1 and 3000 then
    raise exception 'invalid message' using errcode = '22023';
  end if;
  begin
    v_received := (p_message ->> 'received_at')::timestamptz;
  exception when others then
    raise exception 'invalid message' using errcode = '22023';
  end;
  if v_received is null or v_received > now() + interval '1 day' then
    raise exception 'invalid message' using errcode = '22023';
  end if;

  perform nrr_private.purge_inbound_messages();

  select id into v_id from public.nrr_inbound_messages where message_key = v_key;
  if found then
    return jsonb_build_object('status', 'duplicate', 'id', v_id);
  end if;

  -- Campaign: an explicit reference first, otherwise the subject ("Re: <subject>") of a campaign with a Brevo draft.
  if v_ref ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    select array_agg(c.id) into v_campaigns from public.nrr_campaigns c where c.id = v_ref::uuid and c.brevo_campaign_id is not null;
    if coalesce(cardinality(v_campaigns), 0) = 1 then v_pmatch := 'reference'; end if;
  end if;
  if v_pmatch = 'none' and v_subject <> '' then
    v_base := lower(btrim(regexp_replace(v_subject, '^((re|fw|fwd|aw|sv)\s*(\[\d+\])?\s*:\s*)+', '', 'i')));
    select array_agg(c.id) into v_campaigns from public.nrr_campaigns c
    where c.brevo_campaign_id is not null and c.subject <> '' and lower(btrim(c.subject)) = v_base;
    if coalesce(cardinality(v_campaigns), 0) >= 1 then v_pmatch := 'subject'; end if;
  end if;

  -- Customer: contacts with this address, in any client.
  if v_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    select array_agg(ct.id) into v_contacts from public.nrr_contacts ct where ct.email = v_email;
  end if;

  v_candidates := coalesce(cardinality(v_campaigns), 0);
  if v_candidates > 1 and coalesce(cardinality(v_contacts), 0) > 0 then
    -- Several campaigns share the subject: keep those whose client has this customer.
    select array_agg(c.id) into v_campaigns from public.nrr_campaigns c
    where c.id = any (v_campaigns) and exists (select 1 from public.nrr_contacts ct where ct.id = any (v_contacts) and ct.client_id = c.client_id);
  end if;

  if coalesce(cardinality(v_campaigns), 0) = 1 then
    v_campaign := v_campaigns[1];
    select client_id into v_client from public.nrr_campaigns where id = v_campaign;
  elsif v_candidates > 1 then
    -- Several campaigns fit and the sender doesn't single one out.
    v_pmatch := 'ambiguous';
  end if;

  if v_client is null and v_pmatch <> 'ambiguous' and coalesce(cardinality(v_contacts), 0) = 1 then
    select client_id into v_client from public.nrr_contacts where id = v_contacts[1];
  end if;

  if v_client is not null then
    select ct.id into v_contact from public.nrr_contacts ct where ct.client_id = v_client and ct.id = any (coalesce(v_contacts, '{}'));
    v_cmatch := case when v_contact is not null then 'sender_email' else 'none' end;
  elsif coalesce(cardinality(v_contacts), 0) > 1 then
    v_cmatch := 'ambiguous';
  end if;

  insert into public.nrr_inbound_messages (
    client_id, message_key, provider, received_at, sender_key, subject, excerpt, redactions,
    contact_id, campaign_id, contact_match, campaign_match, status, purge_after
  ) values (
    v_client, v_key, v_provider, v_received,
    case when v_email <> '' then encode(sha256(convert_to(v_email, 'UTF8')), 'hex') end,
    nullif(v_subject, ''), v_excerpt, greatest(0, least(v_redactions, 1000)),
    v_contact, v_campaign, v_cmatch, v_pmatch,
    case when v_client is null then 'unmatched' else 'pending_review' end,
    now() + make_interval(days => cfg.retention_days)
  )
  on conflict (message_key) do nothing
  returning id into v_id;
  if v_id is null then
    select id into v_id from public.nrr_inbound_messages where message_key = v_key;
    return jsonb_build_object('status', 'duplicate', 'id', v_id);
  end if;
  return jsonb_build_object('status', 'captured', 'id', v_id, 'client_matched', v_client is not null,
    'customer_match', v_cmatch, 'campaign_match', v_pmatch);
end;
$$;
revoke execute on function public.nrr_capture_inbound_reply(text, jsonb) from public, anon, authenticated;

drop function if exists nrr_private.inbound_analysis_input(uuid);
drop function if exists nrr_private.check_inbound_secret(text);

alter table public.nrr_inbound_messages drop column if exists routing_warning, drop column if exists mailbox_id;
drop trigger if exists nrr_campaigns_guard_reply_ref on public.nrr_campaigns;
drop function if exists nrr_private.guard_reply_ref();
alter table public.nrr_campaigns drop column if exists reply_ref;
drop table if exists public.nrr_reply_mailboxes;
drop function if exists nrr_private.random_hex(integer);

delete from supabase_migrations.schema_migrations where version = '20261210120000';

commit;
