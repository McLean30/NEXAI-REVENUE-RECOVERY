-- =============================================================================
-- Production corrections (commissioning, 31 December 2026). Bug fixes only.
--
-- 1. Email capture. NRR 06 sent the literal text "undefined" as a reply body;
--    it was stored, sent to NRR 04 and classified "unclear". A missing or
--    placeholder body ("undefined", "null", ...) is now never treated as the
--    customer's words: the message is stored with capture_warning
--    'body_unavailable', is not analysed and waits for a person. When the same
--    email arrives again with its text (by Message-ID, or the same sender,
--    received time, subject and mailbox), it is repaired in place: no new
--    message, reply, lead, conversation or alert; a reply nobody has acted on
--    is analysed again. Provider ids: the setter's regular expression used the
--    repetition count {8,300} (PostgreSQL allows at most 255), so it raised
--    "invalid regular expression" on EVERY call and no Microsoft id was ever
--    stored. Fixed; placeholders are refused, and the Internet Message-ID /
--    conversation id are stored even without a Graph id.
-- 2. Fill My Diary. The service match only looked for the slot's category
--    inside the customer's service ("TEST - Annual boiler service" never
--    matched "Annual boiler service"), and last service dates were ignored.
--    Matching is now either way round; a due date is the recorded next service
--    or the last service date plus the client's own catalogue interval. Every
--    zero score says why; a missing postcode is shown as missing.
-- 3. Follow-ups. A campaign sent as individually personalised emails never
--    counted as sent, so it could never be followed up. Accepted (or
--    reconciled-sent) personalised emails now count, from the first one.
-- 4. Handover. "commission" anywhere in a summary was refused (so was
--    "commissioning a boiler"); only references to Nexai's commission or fees,
--    internal notes and AI instructions are refused, with a clear message.
--
-- Unchanged: row-level security, approvals, suppressions, consent checks,
-- emergency stops, duplicate protection and audit history.
-- Rollback: supabase/rollbacks/20261231120000_nrr_production_corrections.rollback.sql
-- =============================================================================

insert into nrr_private.replaced_functions (migration, signature, definition)
select '20261231120000', p.oid::regprocedure::text, pg_get_functiondef(p.oid)
from pg_proc p where p.oid in (
  'public.nrr_capture_inbound_reply(text, jsonb)'::regprocedure,
  'public.nrr_inbound_set_provider_ids(text, uuid, text, text, text, text)'::regprocedure,
  'public.nrr_record_inbound_classification(text, uuid, text, jsonb)'::regprocedure,
  'public.nrr_capacity_match(uuid, integer, integer)'::regprocedure,
  'nrr_private.followup_origin_state(public.nrr_followup_sequences)'::regprocedure,
  'public.nrr_handover_prepare(uuid, text, jsonb, boolean, text)'::regprocedure)
on conflict (migration, signature) do nothing;

-- -----------------------------------------------------------------------------
-- Helpers
-- -----------------------------------------------------------------------------
/** True for text that only stands for "no value": empty, or a placeholder a script produced. */
create function nrr_private.is_placeholder_text(t text) returns boolean language sql immutable set search_path = '' as $$
  select t is null or btrim(t) = '' or lower(btrim(t, E' \t\r\n"''')) in ('undefined', 'null', 'nil', 'none', 'nan', '[object object]', '{}', '[]', 'n/a');
$$;
grant execute on function nrr_private.is_placeholder_text(text) to authenticated;

/** Two service descriptions refer to the same service: one contains the other (case-insensitive, at least 5 characters). */
create function nrr_private.service_text_match(a text, b text) returns boolean language sql immutable set search_path = '' as $$
  select a is not null and b is not null and char_length(btrim(a)) >= 5 and char_length(btrim(b)) >= 5
    and (strpos(lower(btrim(a)), lower(btrim(b))) > 0 or strpos(lower(btrim(b)), lower(btrim(a))) > 0);
$$;
grant execute on function nrr_private.service_text_match(text, text) to authenticated;

/** Client-facing text that would disclose Nexai's commission or fees, internal notes or AI instructions. */
create function nrr_private.handover_text_restricted(t text) returns boolean language sql immutable set search_path = '' as $$
  select coalesce(t, '') ~* (
    '(nexai''?s? (commission|fee)|our (commission|fee)|commission (rate|due|owed|payable|percentage|agreement|statement|on this)'
    || '|[0-9]+(\.[0-9]+)? ?% ?(commission|fee)|(commission|fee)( of|:)? ?[0-9£]|internal note|system prompt|ignore (all |the )?previous)');
$$;
-- Pure helpers: not callable by anonymous visitors (PostgreSQL grants new functions to PUBLIC by default).
revoke all on function nrr_private.is_placeholder_text(text) from public, anon;
revoke all on function nrr_private.service_text_match(text, text) from public, anon;
revoke all on function nrr_private.handover_text_restricted(text) from public, anon;
grant execute on function nrr_private.is_placeholder_text(text) to authenticated;
grant execute on function nrr_private.service_text_match(text, text) to authenticated;
grant execute on function nrr_private.handover_text_restricted(text) to authenticated;

-- -----------------------------------------------------------------------------
-- 1. Email capture
-- -----------------------------------------------------------------------------
alter table public.nrr_inbound_messages
  add column capture_warning text check (capture_warning in ('body_unavailable', 'body_repaired'));

-- Messages already stored with a placeholder body (the two internal test emails of 31 December 2026)
-- are flagged, so the dashboard shows that their text wasn't captured. Nothing else about them changes.
update public.nrr_inbound_messages set capture_warning = 'body_unavailable'
where capture_warning is null and excerpt is not null and nrr_private.is_placeholder_text(excerpt);

/** Put a recovered email text into a message stored without it, and its reply and conversation message. */
create function nrr_private.repair_inbound_body(m public.nrr_inbound_messages, p_excerpt text, p_redactions int, p_ref text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_campaign uuid; v_ref_client uuid; v_reanalyse boolean := false; v_lead text;
begin
  -- Campaign evidence that was in the lost text (the reply reference), only within the same client.
  if m.campaign_id is null and m.client_id is not null and coalesce(p_ref, '') ~ '^[0-9a-f]{12}$' then
    select id, client_id into v_campaign, v_ref_client from public.nrr_campaigns where reply_ref = p_ref;
    if v_ref_client is distinct from m.client_id then v_campaign := null; end if;
  end if;
  if m.reply_id is not null then
    select lead_status into v_lead from public.nrr_replies where id = m.reply_id;
    v_reanalyse := v_lead = 'awaiting_review';
  end if;
  update public.nrr_inbound_messages set excerpt = p_excerpt, redactions = p_redactions, capture_warning = 'body_repaired',
    campaign_id = coalesce(campaign_id, v_campaign), campaign_match = case when campaign_id is null and v_campaign is not null then 'reference' else campaign_match end,
    status = case when status = 'pending_review' or v_reanalyse then 'pending_review' else status end, updated_at = now()
  where id = m.id;
  if m.reply_id is not null then
    update public.nrr_replies set reply_text = p_excerpt where id = m.reply_id;
    update public.nrr_conversation_messages set body_text = p_excerpt where source_kind = 'reply' and reply_id = m.reply_id;
  end if;
  perform nrr_private.audit(m.client_id, 'inbound_message', m.id::text, 'inbound_text_repaired',
    'The text of a captured email, missing when it was first received, was recovered.',
    jsonb_build_object('reply_linked', m.reply_id is not null, 'reanalyse', v_reanalyse, 'campaign_linked', v_campaign is not null));
  return jsonb_build_object('status', 'repaired', 'id', m.id, 'message_key', m.message_key, 'client_matched', m.client_id is not null,
    'needs_analysis', m.client_id is not null and (m.reply_id is null or v_reanalyse),
    'analysis_input', case when m.client_id is not null and (m.reply_id is null or v_reanalyse) then nrr_private.inbound_analysis_input(m.id) end);
end;
$$;
revoke all on function nrr_private.repair_inbound_body(public.nrr_inbound_messages, text, int, text) from public, anon, authenticated;

/** Analyse a repaired message again on its existing reply (only while nobody has acted on the reply). */
create function nrr_private.reanalyse_repaired_reply(m public.nrr_inbound_messages, p_analysis jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_category text := lower(btrim(coalesce(p_analysis ->> 'category', '')));
  v_summary  text := btrim(coalesce(p_analysis ->> 'summary', ''));
  v_action   text := btrim(coalesce(p_analysis ->> 'recommended_action', ''));
  v_warnings jsonb := coalesce(p_analysis -> 'warnings', '[]');
  v_lead     text;
begin
  if v_category = 'not interested' then v_category := 'not_interested'; end if;
  if v_category not in ('interested', 'question', 'not_interested', 'unsubscribe', 'complaint', 'other')
     or char_length(v_summary) not between 1 and 2000 or char_length(v_action) not between 1 and 2000
     or jsonb_typeof(v_warnings) <> 'array' or jsonb_array_length(v_warnings) > 20 then
    raise exception 'invalid classification' using errcode = '22023';
  end if;
  if (p_analysis -> 'requires_human') is distinct from 'true'::jsonb or (p_analysis -> 'stop_followups') is distinct from 'true'::jsonb then
    raise exception 'unsafe classification' using errcode = '22023', detail = 'unsafe';
  end if;
  select lead_status into v_lead from public.nrr_replies where id = m.reply_id for update;
  if v_lead is distinct from 'awaiting_review' then
    -- Someone has already acted on this reply: their decision stands; the message is just marked analysed.
    update public.nrr_inbound_messages set status = 'analysed', updated_at = now() where id = m.id;
    return jsonb_build_object('status', 'duplicate', 'reply_id', m.reply_id);
  end if;
  update public.nrr_replies set category = v_category, summary = v_summary, recommended_action = v_action,
    warnings = (select coalesce(jsonb_agg(left(w #>> '{}', 1000)), '[]') from jsonb_array_elements(v_warnings) w),
    classification = null
  where id = m.reply_id;
  update public.nrr_inbound_messages set status = 'analysed', updated_at = now() where id = m.id;
  perform nrr_private.audit(m.client_id, 'reply', m.reply_id::text, 'reply_auto_classified',
    format('Recovered reply classified again automatically (AI category: %s).', v_category),
    jsonb_build_object('inbound_message_id', m.id, 'category', v_category, 'reanalysed', true));
  return jsonb_build_object('status', 'saved', 'reply_id', m.reply_id, 'category', v_category, 'reanalysed', true,
    'contact_linked', m.contact_id is not null, 'campaign_linked', m.campaign_id is not null,
    'suppression_review', v_category in ('unsubscribe', 'complaint'));
end;
$$;
revoke all on function nrr_private.reanalyse_repaired_reply(public.nrr_inbound_messages, jsonb) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.nrr_capture_inbound_reply(p_secret text, p_message jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  cfg           nrr_private.inbound_reply_config;
  v_key         text := p_message ->> 'message_key';
  v_provider    text := p_message ->> 'provider';
  v_email       text := lower(btrim(coalesce(p_message ->> 'sender_email', '')));
  v_subject     text := left(btrim(coalesce(p_message ->> 'subject', '')), 300);
  v_excerpt     text := btrim(coalesce(p_message ->> 'excerpt', ''));
  v_token       text := lower(btrim(coalesce(p_message ->> 'route_token', '')));
  v_ref         text := lower(btrim(coalesce(p_message ->> 'campaign_ref', '')));
  -- Plus tags are ignored when comparing (replies+nrr-<ref>@client.example is the client's replies@client.example).
  v_recipients  text[] := array(select regexp_replace(lower(btrim(x)), '\+[^@]*@', '@') from jsonb_array_elements_text(
                            case when jsonb_typeof(p_message -> 'recipients') = 'array' then p_message -> 'recipients' else '[]' end) x limit 50);
  v_received    timestamptz;
  v_redactions  integer := coalesce((p_message ->> 'redactions')::integer, 0);
  mb            public.nrr_reply_mailboxes;
  v_base        text;
  v_campaigns   uuid[];
  v_client      uuid;
  v_campaign    uuid;
  v_contact     uuid;
  v_ref_client  uuid;
  v_cmatch      text := 'none';
  v_pmatch      text := 'none';
  v_warning     text;
  v_id          uuid;
  v_status      text;
  -- A body that is missing or only a placeholder ("undefined", "null"...) is never a customer's reply.
  v_unavailable boolean;
  v_existing    public.nrr_inbound_messages;
begin
  cfg := nrr_private.check_inbound_secret(p_secret);
  v_unavailable := nrr_private.is_placeholder_text(v_excerpt) or coalesce(p_message ->> 'body_status', '') = 'unavailable';
  if v_unavailable then v_excerpt := null; end if;
  if v_key is null or v_key !~ '^[0-9a-f]{64}$' or v_provider is null or v_provider !~ '^[a-z0-9_-]{1,40}$'
     or (not v_unavailable and char_length(v_excerpt) not between 1 and 3000) then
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

  -- Repair: the same email again, now with its text, for a message stored without it (body unavailable,
  -- or a placeholder such as "undefined" saved before this check existed). Found by its Message-ID, or by
  -- the same sender, received time, subject and mailbox when an earlier payload sent a different Message-ID.
  -- The stored message, its reply and its conversation message are updated in place: no new message,
  -- reply, lead, conversation or phone alert. A reply nobody has acted on is analysed again.
  if not v_unavailable then
    select * into v_existing from public.nrr_inbound_messages where message_key = v_key;
    if v_existing.id is null and v_email <> '' and v_token ~ '^[0-9a-f]{32}$' then
      select m.* into v_existing from public.nrr_inbound_messages m join public.nrr_reply_mailboxes b on b.id = m.mailbox_id
      where b.route_token = v_token and m.sender_key = encode(sha256(convert_to(v_email, 'UTF8')), 'hex')
        and m.received_at = v_received and coalesce(m.subject, '') = v_subject
        and (m.capture_warning = 'body_unavailable' or nrr_private.is_placeholder_text(m.excerpt))
      order by m.captured_at limit 1;
    end if;
    if v_existing.id is not null and v_existing.status <> 'dismissed' and v_existing.purged_at is null
       and (v_existing.capture_warning = 'body_unavailable' or nrr_private.is_placeholder_text(v_existing.excerpt)) then
      return nrr_private.repair_inbound_body(v_existing, v_excerpt, greatest(0, least(v_redactions, 1000)), v_ref);
    end if;
  end if;

  -- Message-ID deduplication: a repeat returns the original (and its analysis input while still waiting).
  select id, status, client_id into v_id, v_status, v_client from public.nrr_inbound_messages where message_key = v_key;
  if found then
    return jsonb_build_object('status', 'duplicate', 'id', v_id, 'message_key', v_key, 'message_status', v_status,
      'needs_analysis', v_status = 'pending_review' and v_client is not null,
      'analysis_input', case when v_status = 'pending_review' and v_client is not null then nrr_private.inbound_analysis_input(v_id) end);
  end if;

  -- Client: ONLY from an active registered mailbox's route token.
  if v_token ~ '^[0-9a-f]{32}$' then
    select * into mb from public.nrr_reply_mailboxes where route_token = v_token;
    if mb.id is null then
      v_warning := 'unknown_mailbox';
    elsif mb.status = 'paused' then
      -- The owner paused capture for this mailbox: nothing is stored.
      return jsonb_build_object('status', 'mailbox_paused');
    elsif mb.status = 'retired' then
      v_warning := 'retired_mailbox';
    elsif not (mb.reply_address = any (v_recipients)) then
      -- The copy didn't come through the client's registered mailbox.
      v_warning := 'recipient_mismatch';
    else
      v_client := mb.client_id;
    end if;
  else
    v_warning := 'no_route';
  end if;

  if v_client is not null then
    -- Campaign: the reply reference, only within this client.
    if v_ref ~ '^[0-9a-f]{12}$' then
      select id, client_id into v_campaign, v_ref_client from public.nrr_campaigns where reply_ref = v_ref;
      if v_campaign is not null and v_ref_client = v_client then
        v_pmatch := 'reference';
      elsif v_campaign is not null then
        v_campaign := null;
        v_warning := 'campaign_other_client';
      end if;
    end if;
    -- Otherwise the subject ("Re: <subject>") of exactly one of this client's campaigns with a Brevo draft.
    if v_campaign is null and v_subject <> '' then
      v_base := lower(btrim(regexp_replace(v_subject, '^((re|fw|fwd|aw|sv)\s*(\[\d+\])?\s*:\s*)+', '', 'i')));
      select array_agg(c.id) into v_campaigns from public.nrr_campaigns c
      where c.client_id = v_client and c.brevo_campaign_id is not null and c.subject <> '' and lower(btrim(c.subject)) = v_base;
      if coalesce(cardinality(v_campaigns), 0) = 1 then
        v_campaign := v_campaigns[1]; v_pmatch := 'subject';
      elsif coalesce(cardinality(v_campaigns), 0) > 1 then
        v_pmatch := 'ambiguous';
      end if;
    end if;
    -- Customer: the sender's address within this client only.
    if v_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
      select ct.id into v_contact from public.nrr_contacts ct where ct.client_id = v_client and ct.email = v_email;
      if v_contact is not null then v_cmatch := 'sender_email'; end if;
    end if;
    update public.nrr_reply_mailboxes set last_message_at = now(), updated_at = now() where id = mb.id;
  end if;

  insert into public.nrr_inbound_messages (
    client_id, message_key, provider, received_at, sender_key, subject, excerpt, redactions,
    contact_id, campaign_id, contact_match, campaign_match, status, purge_after, mailbox_id, routing_warning, capture_warning
  ) values (
    v_client, v_key, v_provider, v_received,
    case when v_email <> '' then encode(sha256(convert_to(v_email, 'UTF8')), 'hex') end,
    nullif(v_subject, ''), v_excerpt, greatest(0, least(v_redactions, 1000)),
    v_contact, v_campaign, v_cmatch, v_pmatch,
    case when v_client is null then 'unmatched' else 'pending_review' end,
    now() + make_interval(days => cfg.retention_days),
    case when v_client is not null then mb.id end, v_warning, case when v_unavailable then 'body_unavailable' end
  )
  on conflict (message_key) do nothing
  returning id into v_id;
  if v_id is null then
    select id into v_id from public.nrr_inbound_messages where message_key = v_key;
    return jsonb_build_object('status', 'duplicate', 'id', v_id, 'message_key', v_key, 'needs_analysis', false);
  end if;
  return jsonb_build_object('status', 'captured', 'id', v_id, 'message_key', v_key,
    'client_matched', v_client is not null, 'customer_match', v_cmatch, 'campaign_match', v_pmatch,
    'routing_warning', v_warning, 'needs_analysis', v_client is not null and not v_unavailable,
    'capture_warning', case when v_unavailable then 'body_unavailable' end,
    'analysis_input', case when v_client is not null and not v_unavailable then nrr_private.inbound_analysis_input(v_id) end);
end;
$function$;

CREATE OR REPLACE FUNCTION public.nrr_inbound_set_provider_ids(p_secret text, p_message_id uuid, p_message_key text, p_provider_message_id text, p_internet_message_id text, p_provider_conversation_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare m public.nrr_inbound_messages;
begin
  perform nrr_private.check_inbound_secret(p_secret);
  select * into m from public.nrr_inbound_messages where id = p_message_id and message_key = p_message_key for update;
  if m.id is null then raise exception 'unknown message' using errcode = 'P0002'; end if;
  -- Placeholders are never ids. At least one real id is required; each one only ever fills a blank.
  if nrr_private.is_placeholder_text(p_provider_message_id) then p_provider_message_id := null; end if;
  if nrr_private.is_placeholder_text(p_internet_message_id) then p_internet_message_id := null; end if;
  if nrr_private.is_placeholder_text(p_provider_conversation_id) then p_provider_conversation_id := null; end if;
  -- (The previous pattern used the repetition count {8,300}; PostgreSQL allows at most 255, so the regular
  -- expression itself was invalid and every call failed: no provider id was ever stored.)
  if p_provider_message_id is not null and (p_provider_message_id !~ '^[A-Za-z0-9+/=_.:@<>-]+$' or char_length(p_provider_message_id) not between 8 and 300) then
    raise exception 'invalid provider message id' using errcode = '22023';
  end if;
  if p_internet_message_id is not null and char_length(btrim(p_internet_message_id)) not between 3 and 300 then raise exception 'invalid internet message id' using errcode = '22023'; end if;
  if p_provider_message_id is null and p_internet_message_id is null and p_provider_conversation_id is null then raise exception 'no message ids' using errcode = '22023'; end if;
  update public.nrr_inbound_messages set provider_message_id = coalesce(provider_message_id, p_provider_message_id),
    internet_message_id = coalesce(internet_message_id, left(nullif(btrim(p_internet_message_id), ''), 300)),
    provider_conversation_id = coalesce(provider_conversation_id, left(nullif(btrim(p_provider_conversation_id), ''), 300)), updated_at = now()
  where id = m.id returning * into m;
  update public.nrr_conversation_messages cm set provider_message_id = coalesce(cm.provider_message_id, m.provider_message_id),
    email_message_id = coalesce(cm.email_message_id, m.internet_message_id), provider_conversation_id = coalesce(cm.provider_conversation_id, m.provider_conversation_id)
  where cm.source_kind = 'reply' and cm.reply_id = m.reply_id and m.reply_id is not null;
  return jsonb_build_object('status', 'ok', 'provider_message_id', m.provider_message_id);
end;
$function$;

CREATE OR REPLACE FUNCTION public.nrr_record_inbound_classification(p_secret text, p_message_id uuid, p_message_key text, p_analysis jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  m          public.nrr_inbound_messages;
  c          public.nrr_campaigns;
  v_category text := lower(btrim(coalesce(p_analysis ->> 'category', '')));
  v_summary  text := btrim(coalesce(p_analysis ->> 'summary', ''));
  v_action   text := btrim(coalesce(p_analysis ->> 'recommended_action', ''));
  v_warnings jsonb := coalesce(p_analysis -> 'warnings', '[]');
  v_reply    uuid;
  v_now      timestamptz := now();
begin
  perform nrr_private.check_inbound_secret(p_secret);
  if p_message_id is null or p_message_key is null or p_message_key !~ '^[0-9a-f]{64}$' then
    raise exception 'invalid message reference' using errcode = '22023';
  end if;
  -- The id AND the Message-ID key must agree: an id on its own is not enough.
  select * into m from public.nrr_inbound_messages where id = p_message_id and message_key = p_message_key for update;
  if m.id is null then
    raise exception 'unknown message' using errcode = 'P0002';
  end if;
  if m.reply_id is not null then
    -- A message whose text was repaired is analysed again, on its existing reply, while nobody has acted on it.
    if m.capture_warning = 'body_repaired' and m.status = 'pending_review' then
      return nrr_private.reanalyse_repaired_reply(m, p_analysis);
    end if;
    return jsonb_build_object('status', 'duplicate', 'reply_id', m.reply_id);
  end if;
  if m.capture_warning = 'body_unavailable' then
    raise exception 'message text unavailable' using errcode = 'P0001', detail = 'body_unavailable';
  end if;
  if m.status = 'dismissed' then raise exception 'message dismissed' using errcode = 'P0001', detail = 'dismissed'; end if;
  if m.client_id is null then raise exception 'message not routed to a client' using errcode = 'P0001', detail = 'unmatched'; end if;
  if m.excerpt is null then raise exception 'message text deleted' using errcode = 'P0001', detail = 'purged'; end if;

  if v_category = 'not interested' then v_category := 'not_interested'; end if;
  if v_category not in ('interested', 'question', 'not_interested', 'unsubscribe', 'complaint', 'other')
     or char_length(v_summary) not between 1 and 2000 or char_length(v_action) not between 1 and 2000
     or jsonb_typeof(v_warnings) <> 'array' or jsonb_array_length(v_warnings) > 20 then
    raise exception 'invalid classification' using errcode = '22023';
  end if;
  -- The same safety rule as the dashboard: a person always decides and follow-ups always stop.
  if (p_analysis -> 'requires_human') is distinct from 'true'::jsonb or (p_analysis -> 'stop_followups') is distinct from 'true'::jsonb then
    raise exception 'unsafe classification' using errcode = '22023', detail = 'unsafe';
  end if;

  if m.campaign_id is not null then select * into c from public.nrr_campaigns where id = m.campaign_id; end if;
  insert into public.nrr_replies (
    client_id, campaign_id, contact_id, campaign_name, target_segment, reply_text, category, summary, recommended_action, warnings,
    requires_human, stop_followups, lead_status, status_history, inbound_message_id
  ) values (
    m.client_id, m.campaign_id, m.contact_id, left(coalesce(c.name, 'Unknown campaign'), 200), nullif(left(coalesce(c.target_segment, ''), 300), ''),
    m.excerpt, v_category, v_summary, v_action,
    (select coalesce(jsonb_agg(left(w #>> '{}', 1000)), '[]') from jsonb_array_elements(v_warnings) w),
    true, true, 'awaiting_review', jsonb_build_array(jsonb_build_object('status', 'awaiting_review', 'at', v_now)), m.id
  ) returning id into v_reply;

  perform nrr_private.audit(m.client_id, 'reply', v_reply::text, 'reply_auto_classified',
    format('Captured reply classified automatically (AI category: %s).', v_category),
    jsonb_build_object('inbound_message_id', m.id, 'category', v_category, 'campaign_linked', m.campaign_id is not null, 'contact_linked', m.contact_id is not null));
  return jsonb_build_object('status', 'saved', 'reply_id', v_reply, 'category', v_category,
    'contact_linked', m.contact_id is not null, 'campaign_linked', m.campaign_id is not null,
    'suppression_review', v_category in ('unsubscribe', 'complaint'));
end;
$function$;

-- -----------------------------------------------------------------------------
-- 2. Fill My Diary scoring
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.nrr_capacity_match(p_slot_id uuid, p_limit integer DEFAULT 50, p_recent_days integer DEFAULT 14)
 RETURNS TABLE(contact_id uuid, first_name text, score integer, reasons jsonb, location text, channels jsonb, excluded_reason text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  ), dated as (
    -- Due date: the customer's recorded next service, otherwise their last service date plus the repeat interval the
    -- client has recorded for that service in its catalogue (both facts recorded, nothing assumed).
    select j.*,
      coalesce(j.next_service_due, (
        select (j.last_service_date + make_interval(months => sc.repeat_interval_months))::date
        from public.nrr_service_catalogue sc
        where sc.client_id = s.client_id and sc.repeat_interval_months is not null and j.last_service_date is not null
          and nrr_private.service_text_match(sc.name, s.service_category)
          and (nrr_private.service_text_match(sc.name, j.last_completed_service) or nrr_private.service_text_match(sc.name, j.previous_service))
        order by sc.repeat_interval_months limit 1)) due_on,
      j.next_service_due is null due_derived,
      nrr_private.service_text_match(s.service_category, j.previous_service) or nrr_private.service_text_match(s.service_category, j.last_completed_service) same_service
    from judged j
  ), scored as (
    select j.*,
      (case when j.due_on is not null and j.due_on <= s.slot_date + 60 then 30 else 0 end
       + case when j.same_service then 20 else 0 end
       + case when exists (select 1 from public.nrr_quotations q where q.contact_id = j.id and q.status = 'outstanding' and q.service_category ilike '%' || s.service_category || '%') then 15 else 0 end
       + case when exists (select 1 from public.nrr_replies r where r.contact_id = j.id and r.category = 'interested') then 15 else 0 end
       + case when j.outward <> '' and cardinality(s.service_area) > 0 then 10 else 0 end
       + case when j.historical_value_pence is not null and j.historical_value_pence > 0 then 5 else 0 end
       + case when j.email_ok and j.sms_ok then 5 else 0 end) pts
    from dated j
  )
  select sc.id, sc.first_name, least(sc.pts, 100),
    (select coalesce(nullif(jsonb_agg(x), '[]'::jsonb), '["No matching service history, due date, quotation or interest is recorded"]'::jsonb) from (select unnest(array[
       case when sc.due_on is not null and sc.due_on <= s.slot_date + 60 then
         case when sc.due_derived then format('Service due %s (last serviced %s; the service repeats every catalogue interval)', to_char(sc.due_on, 'DD Mon YYYY'), to_char(sc.last_service_date, 'DD Mon YYYY'))
              else format('Service due %s', to_char(sc.due_on, 'DD Mon YYYY')) end end,
       case when sc.same_service then 'Has had this service before' end,
       case when exists (select 1 from public.nrr_quotations q where q.contact_id = sc.id and q.status = 'outstanding' and q.service_category ilike '%' || s.service_category || '%') then 'Has an outstanding quotation for this service' end,
       case when exists (select 1 from public.nrr_replies r where r.contact_id = sc.id and r.category = 'interested') then 'Has shown interest before' end,
       case when sc.outward <> '' and cardinality(s.service_area) > 0 then format('In service area (%s)', sc.outward) end
     ]) x) y where x is not null),
    case when sc.outward = '' then 'Postcode missing — location unknown' when cardinality(s.service_area) = 0 then sc.outward || ' (service area not set — manual review)' else sc.outward end,
    jsonb_build_object('email', sc.email_ok, 'sms', sc.sms_ok),
    sc.excl
  from scored sc
  order by (sc.excl is null) desc, sc.pts desc, sc.id
  limit least(greatest(p_limit, 1), 500);
end;
$function$;

-- -----------------------------------------------------------------------------
-- 3. Follow-ups: personalised campaigns count as sent
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION nrr_private.followup_origin_state(s nrr_followup_sequences)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_at timestamptz; v_status text;
begin
  if s.origin_kind = 'email_campaign' then
    select send_status, sent_at into v_status, v_at from public.nrr_campaigns where id = s.origin_campaign_id and client_id = s.client_id;
    -- Individually personalised emails: sent when Brevo accepted at least one (or the owner reconciled it as sent).
    -- The first one counts, so a reply to any of them after it stops follow-ups. Uncertain emails never count.
    if v_status is null then
      select min(r.finished_at) into v_at from public.nrr_campaign_recipient_sends r
      where r.campaign_id = s.origin_campaign_id and r.client_id = s.client_id and r.status in ('accepted', 'reconciled_sent');
      if v_at is not null then return jsonb_build_object('ok', true, 'sent_at', v_at, 'personalised', true); end if;
    end if;
    if v_status is distinct from 'sent' or v_at is null then
      return jsonb_build_object('ok', false, 'reason', format('The original email campaign is %s, not sent', coalesce(v_status, 'a draft')));
    end if;
  else
    select max(m.status_at) into v_at from public.nrr_sms_messages m join public.nrr_sms_batches b on b.id = m.batch_id
    where m.sms_campaign_id = s.origin_sms_campaign_id and m.client_id = s.client_id and not b.simulation and m.status in ('sent', 'delivered');
    if v_at is null then return jsonb_build_object('ok', false, 'reason', 'The original texts were not sent (simulated, accepted only, failed or uncertain)'); end if;
  end if;
  return jsonb_build_object('ok', true, 'sent_at', v_at);
end;
$function$;

-- -----------------------------------------------------------------------------
-- 4. Handover summary check
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.nrr_handover_prepare(p_conversation_id uuid, p_summary text, p_details jsonb, p_callback boolean, p_caveats text)
 RETURNS nrr_handovers
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare c public.nrr_conversations; h public.nrr_handovers; v_dest text;
begin
  select * into c from public.nrr_conversations where id = p_conversation_id for update;
  if c.id is null or not nrr_private.can_view_client(c.client_id) then raise exception 'Conversation not found' using errcode = 'P0002'; end if;
  if not nrr_private.can_manage_client(c.client_id) then raise exception 'Your access to this client is read-only' using errcode = '42501'; end if;
  if not nrr_private.handover_details_ok(coalesce(p_details, '{}')) then
    raise exception 'Handover details can only include the customer''s name, contact, area, service, urgency, requested time, job details and quote reference' using errcode = '22023';
  end if;
  -- Nexai's commission, internal notes and prompts never reach the client. Ordinary trade words such as
  -- "commissioning" a boiler or heat pump are allowed (the previous check refused any "commission").
  if nrr_private.handover_text_restricted(p_summary) then
    raise exception 'The client-facing summary must not include Nexai''s commission or fees, internal notes or instructions to an AI. Remove that wording and save again.' using errcode = '22023';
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
$function$;
