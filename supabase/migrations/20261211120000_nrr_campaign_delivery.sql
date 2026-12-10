-- =============================================================================
-- Revenue Recovery: live campaign delivery (Brevo draft -> approval -> send)
--
-- Adds, without changing any existing row:
--   * nrr_clients: the client's own sending identity (sender_name/sender_email).
--     Owner/admin only (nrr_set_client_sender). One address can't belong to two
--     clients. Brevo confirms it is a verified, active sender at draft and send.
--   * nrr_campaigns: what a LIVE Brevo draft was built from (its own Brevo list,
--     recipient count and audience fingerprint, sender, tagged Reply-To),
--     the final approval, and the send record (status, timestamps, Brevo errors
--     and statistics). Existing test-mode drafts keep working unchanged.
--   * Owner/admin functions that are the ONLY way to move a live campaign on:
--       nrr_record_live_brevo_draft, nrr_record_campaign_brevo_check,
--       nrr_approve_campaign_send, nrr_revoke_campaign_approval,
--       nrr_begin_campaign_send (atomic: a second send is refused),
--       nrr_finish_campaign_send.
--     Staff can't write these columns directly (trigger), any content,
--     audience or sender change withdraws the approval, and a campaign that has
--     been sent (or is being sent) can't be edited.
--
-- Nothing here sends anything: sending is done by the server (Brevo API) only
-- after nrr_begin_campaign_send, and only when the owner has switched it on.
-- Rollback: supabase/rollbacks/20261211120000_nrr_campaign_delivery.rollback.sql
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Client sending identity
-- -----------------------------------------------------------------------------
alter table public.nrr_clients
  add column sender_name       text check (sender_name is null or char_length(btrim(sender_name)) between 1 and 70),
  add column sender_email      text check (sender_email is null or (sender_email = lower(btrim(sender_email))
                                 and sender_email ~ '^[^@\s<>",;+]+@[^@\s<>",;]+\.[^@\s<>",;]+$' and char_length(sender_email) <= 254)),
  add column sender_updated_at timestamptz,
  add constraint nrr_clients_sender_complete check ((sender_name is null) = (sender_email is null));
create unique index nrr_clients_sender_email_idx on public.nrr_clients (sender_email) where sender_email is not null;
comment on column public.nrr_clients.sender_email is 'The client''s own verified Brevo sender. Set only by an owner/admin (nrr_set_client_sender); Brevo is checked at draft and send.';

create function nrr_private.guard_client_sender() returns trigger
language plpgsql set search_path = '' as $$
begin
  if current_user in ('authenticated', 'anon') and (
       (tg_op = 'INSERT' and (new.sender_email is not null or new.sender_name is not null))
    or (tg_op = 'UPDATE' and (new.sender_email, new.sender_name, new.sender_updated_at) is distinct from (old.sender_email, old.sender_name, old.sender_updated_at))) then
    raise exception 'A client''s campaign sender is set by an owner or admin in the sender settings' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger nrr_clients_guard_sender before insert or update on public.nrr_clients
  for each row execute function nrr_private.guard_client_sender();

-- -----------------------------------------------------------------------------
-- Campaign delivery record
-- -----------------------------------------------------------------------------
alter table public.nrr_campaigns drop constraint nrr_campaigns_brevo_campaign_status_check;
alter table public.nrr_campaigns drop constraint nrr_campaigns_brevo_consistent;
alter table public.nrr_campaigns
  add constraint nrr_campaigns_brevo_campaign_status_check check (brevo_campaign_status is null
    or brevo_campaign_status in ('draft', 'queued', 'in_process', 'scheduled', 'sent', 'suspended', 'archive')),
  add constraint nrr_campaigns_brevo_consistent check (
    (brevo_campaign_id is null and brevo_campaign_status is null and brevo_created_at is null)
    or (brevo_campaign_id is not null and brevo_campaign_status is not null and brevo_created_at is not null)),
  add column live_draft            boolean not null default false,
  add column brevo_list_id         bigint check (brevo_list_id is null or brevo_list_id > 0),
  add column sender_email          text check (sender_email is null or char_length(sender_email) <= 254),
  add column sender_name           text check (sender_name is null or char_length(sender_name) <= 70),
  add column reply_to              text check (reply_to is null or char_length(reply_to) <= 254),
  add column recipient_count       integer check (recipient_count is null or recipient_count >= 0),
  add column audience_sha256       text check (audience_sha256 is null or audience_sha256 ~ '^[0-9a-f]{64}$'),
  add column brevo_verified_at     timestamptz,
  add column approved_at           timestamptz,
  add column approved_by           uuid references public.nrr_staff (user_id) on delete set null,
  add column approval_fingerprint  text check (approval_fingerprint is null or approval_fingerprint ~ '^[0-9a-f]{64}$'),
  add column send_status           text check (send_status is null or send_status in ('sending', 'sent', 'failed', 'uncertain')),
  add column send_requested_at     timestamptz,
  add column send_requested_by     uuid references public.nrr_staff (user_id) on delete set null,
  add column sent_at               timestamptz,
  add column brevo_error           jsonb check (brevo_error is null or (jsonb_typeof(brevo_error) = 'object' and pg_column_size(brevo_error) <= 4096)),
  add column brevo_stats           jsonb check (brevo_stats is null or (jsonb_typeof(brevo_stats) = 'object' and pg_column_size(brevo_stats) <= 4096)),
  add column brevo_checked_at      timestamptz,
  add constraint nrr_campaigns_live_draft_complete check (not live_draft or (brevo_campaign_id is not null and brevo_list_id is not null
    and sender_email is not null and reply_to is not null and recipient_count is not null and audience_sha256 is not null)),
  add constraint nrr_campaigns_approval_complete check ((approved_at is null) = (approval_fingerprint is null) and (approved_at is null or live_draft)),
  add constraint nrr_campaigns_send_complete check (send_status is null or (live_draft and send_requested_at is not null)),
  add constraint nrr_campaigns_sent_at check ((send_status = 'sent') = (sent_at is not null));
create index nrr_campaigns_send_status_idx on public.nrr_campaigns (send_status) where send_status is not null;

/**
 * Staff (API roles) can't write the delivery record; only the owner/admin
 * functions below can. Content, audience or segment changes withdraw any
 * approval, and a campaign that is being or has been sent can't be edited.
 */
create function nrr_private.guard_campaign_delivery() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_api boolean := current_user in ('authenticated', 'anon');
begin
  if tg_op = 'INSERT' then
    if v_api and (new.live_draft or new.brevo_list_id is not null or new.sender_email is not null or new.reply_to is not null
        or new.recipient_count is not null or new.audience_sha256 is not null or new.brevo_verified_at is not null or new.approved_at is not null
        or new.approval_fingerprint is not null or new.send_status is not null or new.sent_at is not null or new.brevo_stats is not null) then
      raise exception 'A campaign''s delivery record is set only through its Brevo draft, approval and sending steps' using errcode = '42501';
    end if;
    return new;
  end if;

  if v_api then
    if (new.live_draft, new.brevo_list_id, new.sender_email, new.sender_name, new.reply_to, new.recipient_count, new.audience_sha256,
        new.brevo_verified_at, new.approved_at, new.approved_by, new.approval_fingerprint, new.send_status, new.send_requested_at,
        new.send_requested_by, new.sent_at, new.brevo_error, new.brevo_stats, new.brevo_checked_at)
       is distinct from
       (old.live_draft, old.brevo_list_id, old.sender_email, old.sender_name, old.reply_to, old.recipient_count, old.audience_sha256,
        old.brevo_verified_at, old.approved_at, old.approved_by, old.approval_fingerprint, old.send_status, old.send_requested_at,
        old.send_requested_by, old.sent_at, old.brevo_error, old.brevo_stats, old.brevo_checked_at) then
      raise exception 'A campaign''s delivery record is changed only through its Brevo draft, approval and sending steps' using errcode = '42501';
    end if;
    if old.live_draft and (new.brevo_campaign_id, new.brevo_campaign_status, new.brevo_created_at, new.brevo_content_fingerprint)
                          is distinct from (old.brevo_campaign_id, old.brevo_campaign_status, old.brevo_created_at, old.brevo_content_fingerprint) then
      raise exception 'A live Brevo draft is recorded only through the Brevo draft step' using errcode = '42501';
    end if;
    -- Staff record test-mode drafts only: any other Brevo status comes from the sending step or Brevo itself.
    if new.brevo_campaign_status is distinct from old.brevo_campaign_status and new.brevo_campaign_status is not null and new.brevo_campaign_status <> 'draft' then
      raise exception 'A campaign is marked as sent only by its sending step' using errcode = '23514';
    end if;
    -- The campaign's own Brevo list (NRR 05) is recorded only by an owner/admin.
    if (new.audience -> 'brevo_sync') is distinct from (old.audience -> 'brevo_sync') and not nrr_private.is_admin() then
      raise exception 'Only an owner or admin can sync a campaign''s Brevo audience' using errcode = '42501';
    end if;
  end if;

  if (new.name, new.subject, new.email_body, new.follow_up_email, new.call_to_action, new.target_segment, new.segment_id, new.audience)
     is distinct from (old.name, old.subject, old.email_body, old.follow_up_email, old.call_to_action, old.target_segment, old.segment_id, old.audience) then
    if old.send_status in ('sending', 'sent', 'uncertain') then
      raise exception 'This campaign has been sent (or a send is being checked), so it can no longer be changed' using errcode = 'P0001';
    end if;
    -- Anything approved no longer matches.
    new.approved_at := null; new.approved_by := null; new.approval_fingerprint := null;
  end if;
  return new;
end;
$$;
create trigger nrr_campaigns_guard_delivery before insert or update on public.nrr_campaigns
  for each row execute function nrr_private.guard_campaign_delivery();

-- -----------------------------------------------------------------------------
-- Owner/admin functions
-- -----------------------------------------------------------------------------
create function nrr_private.require_admin() returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if not nrr_private.is_admin() then
    raise exception 'Only an owner or admin can prepare, approve or send live campaigns' using errcode = '42501';
  end if;
end;
$$;

/** Tagged Reply-To addresses that route replies back to this campaign through the client's registered mailbox. */
create function nrr_private.campaign_reply_to_ok(p_campaign_id uuid, p_reply_to text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.nrr_campaigns c
    join public.nrr_reply_mailboxes m on m.client_id = c.client_id and m.status = 'active'
    where c.id = p_campaign_id and lower(btrim(p_reply_to)) in (
      split_part(m.reply_address, '@', 1) || '+nrr-' || c.reply_ref || '@' || split_part(m.reply_address, '@', 2),
      split_part(m.reply_address, '@', 1) || '+' || m.route_token || '-nrr-' || c.reply_ref || '@' || split_part(m.reply_address, '@', 2)));
$$;

create function public.nrr_set_client_sender(p_client_id uuid, p_sender_name text, p_sender_email text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_email text := nullif(lower(btrim(coalesce(p_sender_email, ''))), '');
  v_name text := nullif(btrim(coalesce(p_sender_name, '')), '');
  v_client public.nrr_clients;
begin
  perform nrr_private.require_admin();
  select * into v_client from public.nrr_clients where id = p_client_id for update;
  if v_client.id is null or v_client.status = 'archived' then raise exception 'Client not found or archived' using errcode = 'P0002'; end if;
  if (v_email is null) <> (v_name is null) then raise exception 'Give both a sender name and a sender email (or clear both)' using errcode = '22023'; end if;
  update public.nrr_clients set sender_name = v_name, sender_email = v_email, sender_updated_at = now() where id = p_client_id;
  -- Approvals built on the old sender no longer apply.
  update public.nrr_campaigns set approved_at = null, approved_by = null, approval_fingerprint = null
  where client_id = p_client_id and approved_at is not null and send_status is distinct from 'sent';
  perform nrr_private.audit(p_client_id, 'client', p_client_id::text, 'client_sender_set',
    case when v_email is null then 'Campaign sender removed.' else format('Campaign sender set to %s <%s>.', v_name, v_email) end);
  return jsonb_build_object('sender_name', v_name, 'sender_email', v_email);
end;
$$;

create function public.nrr_record_live_brevo_draft(
  p_campaign_id uuid, p_brevo_campaign_id text, p_list_id bigint, p_sender_email text, p_sender_name text, p_reply_to text,
  p_recipient_count integer, p_audience_sha256 text, p_content_fingerprint text, p_verified boolean)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare c public.nrr_campaigns; cl public.nrr_clients;
begin
  perform nrr_private.require_admin();
  select * into c from public.nrr_campaigns where id = p_campaign_id for update;
  if c.id is null or c.status <> 'draft' then raise exception 'Campaign not found or not a draft' using errcode = 'P0002'; end if;
  if c.send_status in ('sending', 'sent', 'uncertain') then raise exception 'This campaign has already been sent (or a send is being checked)' using errcode = 'P0001', detail = 'sent'; end if;
  if p_brevo_campaign_id is null or p_brevo_campaign_id !~ '^[0-9]{1,12}$' then raise exception 'Invalid Brevo campaign id' using errcode = '22023'; end if;
  if (c.audience -> 'brevo_sync' ->> 'list_id') is distinct from p_list_id::text then
    raise exception 'The Brevo list isn''t this campaign''s own synced list' using errcode = 'P0001', detail = 'list_mismatch';
  end if;
  if (c.audience -> 'brevo_sync' ->> 'recipients_sha256') is distinct from p_audience_sha256
     or (c.audience -> 'brevo_sync' ->> 'recipients') is distinct from p_recipient_count::text or p_recipient_count < 1 then
    raise exception 'The audience doesn''t match the last reviewed sync' using errcode = 'P0001', detail = 'audience_mismatch';
  end if;
  select * into cl from public.nrr_clients where id = c.client_id;
  if cl.sender_email is null or cl.sender_email <> lower(btrim(p_sender_email)) or cl.sender_name is distinct from btrim(p_sender_name) then
    raise exception 'The sender isn''t this client''s registered sender' using errcode = 'P0001', detail = 'sender_mismatch';
  end if;
  if not nrr_private.campaign_reply_to_ok(c.id, p_reply_to) then
    raise exception 'The Reply-To isn''t this campaign''s tagged reply address' using errcode = 'P0001', detail = 'reply_to_mismatch';
  end if;
  if p_content_fingerprint is null or char_length(p_content_fingerprint) > 100 then raise exception 'Invalid content fingerprint' using errcode = '22023'; end if;

  update public.nrr_campaigns set
    brevo_campaign_id = p_brevo_campaign_id, brevo_campaign_status = 'draft', brevo_created_at = now(), brevo_content_fingerprint = p_content_fingerprint,
    brevo_attempt = null, live_draft = true, brevo_list_id = p_list_id, sender_email = cl.sender_email, sender_name = cl.sender_name,
    reply_to = lower(btrim(p_reply_to)), recipient_count = p_recipient_count, audience_sha256 = p_audience_sha256,
    brevo_verified_at = case when p_verified then now() end, approved_at = null, approved_by = null, approval_fingerprint = null,
    send_status = null, send_requested_at = null, send_requested_by = null, sent_at = null, brevo_error = null, brevo_stats = null, brevo_checked_at = case when p_verified then now() end
  where id = c.id;
  perform nrr_private.audit(c.client_id, 'campaign', c.id::text, 'brevo_live_draft_recorded',
    format('Live Brevo draft %s prepared for "%s": list %s, %s recipients, sender %s, not sent.', p_brevo_campaign_id, c.name, p_list_id, p_recipient_count, cl.sender_email));
  return jsonb_build_object('status', 'recorded', 'verified', coalesce(p_verified, false));
end;
$$;

/** Brevo's view of the campaign (status, statistics), read by the server. Also resolves a send whose outcome was uncertain. */
create function public.nrr_record_campaign_brevo_check(
  p_campaign_id uuid, p_brevo_status text, p_verified boolean, p_stats jsonb, p_error jsonb, p_sent_at timestamptz)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare c public.nrr_campaigns; v_send text; v_sent_at timestamptz; v_clear boolean := false;
begin
  perform nrr_private.require_admin();
  select * into c from public.nrr_campaigns where id = p_campaign_id for update;
  if c.id is null or not c.live_draft then raise exception 'No live Brevo draft for this campaign' using errcode = 'P0002'; end if;
  if p_brevo_status is null or p_brevo_status not in ('draft', 'queued', 'in_process', 'scheduled', 'sent', 'suspended', 'archive') then
    raise exception 'Unknown Brevo status' using errcode = '22023';
  end if;
  v_send := c.send_status; v_sent_at := c.sent_at;
  if c.send_status = 'uncertain' or (c.send_status = 'sending' and c.send_requested_at < now() - interval '5 minutes') then
    if p_brevo_status in ('queued', 'in_process', 'sent') then v_send := 'sent'; v_sent_at := coalesce(p_sent_at, c.send_requested_at);
    elsif p_brevo_status = 'draft' then v_send := 'failed'; v_clear := true;
    end if;
  elsif c.send_status is null and p_brevo_status in ('queued', 'in_process', 'sent') then
    -- Sent from Brevo directly, outside NRR: record it so nothing sends it again.
    v_send := 'sent'; v_sent_at := coalesce(p_sent_at, now());
  end if;
  if not coalesce(p_verified, false) then v_clear := true; end if;

  update public.nrr_campaigns set
    brevo_campaign_status = p_brevo_status, brevo_checked_at = now(),
    brevo_stats = coalesce(p_stats, brevo_stats), brevo_error = p_error,
    brevo_verified_at = case when coalesce(p_verified, false) then coalesce(brevo_verified_at, now()) else null end,
    send_status = v_send, sent_at = case when v_send = 'sent' then v_sent_at else null end,
    send_requested_at = case when v_send is not null and send_requested_at is null then now() else send_requested_at end,
    approved_at = case when v_clear and v_send is distinct from 'sent' then null else approved_at end,
    approved_by = case when v_clear and v_send is distinct from 'sent' then null else approved_by end,
    approval_fingerprint = case when v_clear and v_send is distinct from 'sent' then null else approval_fingerprint end
  where id = c.id;
  if v_send is distinct from c.send_status or p_brevo_status is distinct from c.brevo_campaign_status then
    perform nrr_private.audit(c.client_id, 'campaign', c.id::text, 'brevo_status_checked',
      format('Brevo reports campaign %s as %s%s.', c.brevo_campaign_id, p_brevo_status,
        case when v_send is distinct from c.send_status then format(' (send recorded as %s)', coalesce(v_send, 'not sent')) else '' end));
  end if;
  return jsonb_build_object('brevo_status', p_brevo_status, 'send_status', v_send);
end;
$$;

create function public.nrr_approve_campaign_send(p_campaign_id uuid, p_approval_fingerprint text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare c public.nrr_campaigns;
begin
  perform nrr_private.require_admin();
  select * into c from public.nrr_campaigns where id = p_campaign_id for update;
  if c.id is null or c.status <> 'draft' then raise exception 'Campaign not found or not a draft' using errcode = 'P0002'; end if;
  if not c.live_draft or c.brevo_campaign_status <> 'draft' or c.brevo_verified_at is null then
    raise exception 'Create and verify the live Brevo draft first' using errcode = 'P0001', detail = 'not_ready';
  end if;
  if c.send_status in ('sending', 'sent', 'uncertain') then raise exception 'This campaign has already been sent (or a send is being checked)' using errcode = 'P0001', detail = 'sent'; end if;
  if p_approval_fingerprint is null or p_approval_fingerprint !~ '^[0-9a-f]{64}$' then raise exception 'Invalid approval' using errcode = '22023'; end if;
  update public.nrr_campaigns set approved_at = now(), approved_by = auth.uid(), approval_fingerprint = p_approval_fingerprint where id = c.id;
  perform nrr_private.audit(c.client_id, 'campaign', c.id::text, 'campaign_send_approved',
    format('Final approval given to send "%s" (Brevo %s) to %s recipients from %s.', c.name, c.brevo_campaign_id, c.recipient_count, c.sender_email));
  return jsonb_build_object('status', 'approved');
end;
$$;

create function public.nrr_revoke_campaign_approval(p_campaign_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare c public.nrr_campaigns;
begin
  perform nrr_private.require_admin();
  select * into c from public.nrr_campaigns where id = p_campaign_id for update;
  if c.id is null then raise exception 'Campaign not found' using errcode = 'P0002'; end if;
  if c.send_status in ('sending', 'sent', 'uncertain') then raise exception 'This campaign has already been sent (or a send is being checked)' using errcode = 'P0001', detail = 'sent'; end if;
  update public.nrr_campaigns set approved_at = null, approved_by = null, approval_fingerprint = null where id = c.id;
  perform nrr_private.audit(c.client_id, 'campaign', c.id::text, 'campaign_send_approval_withdrawn', format('Send approval withdrawn for "%s".', c.name));
  return jsonb_build_object('status', 'withdrawn');
end;
$$;

/** Atomically claims the one send of an approved campaign. A second call (double click, retry, other tab) is refused. */
create function public.nrr_begin_campaign_send(p_campaign_id uuid, p_approval_fingerprint text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare c public.nrr_campaigns;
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
  update public.nrr_campaigns set send_status = 'sending', send_requested_at = now(), send_requested_by = auth.uid(), brevo_error = null where id = c.id;
  perform nrr_private.audit(c.client_id, 'campaign', c.id::text, 'campaign_send_started',
    format('Send of "%s" (Brevo %s) to %s recipients requested.', c.name, c.brevo_campaign_id, c.recipient_count));
  return jsonb_build_object('status', 'sending', 'brevo_campaign_id', c.brevo_campaign_id);
end;
$$;

create function public.nrr_finish_campaign_send(p_campaign_id uuid, p_outcome text, p_error jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare c public.nrr_campaigns;
begin
  perform nrr_private.require_admin();
  if p_outcome not in ('sent', 'failed', 'uncertain') then raise exception 'Unknown outcome' using errcode = '22023'; end if;
  select * into c from public.nrr_campaigns where id = p_campaign_id for update;
  if c.id is null or c.send_status is distinct from 'sending' then raise exception 'No send in progress for this campaign' using errcode = 'P0001', detail = 'not_sending'; end if;
  update public.nrr_campaigns set
    send_status = p_outcome,
    sent_at = case when p_outcome = 'sent' then now() end,
    brevo_campaign_status = case when p_outcome = 'sent' then 'in_process' else brevo_campaign_status end,
    brevo_error = case when p_outcome = 'sent' then null else p_error end,
    approved_at = case when p_outcome = 'failed' then null else approved_at end,
    approved_by = case when p_outcome = 'failed' then null else approved_by end,
    approval_fingerprint = case when p_outcome = 'failed' then null else approval_fingerprint end
  where id = c.id;
  perform nrr_private.audit(c.client_id, 'campaign', c.id::text, 'campaign_send_' || p_outcome,
    case p_outcome
      when 'sent' then format('"%s" sent by Brevo (campaign %s) to %s recipients.', c.name, c.brevo_campaign_id, c.recipient_count)
      when 'failed' then format('Brevo refused to send "%s"; nothing was sent.', c.name)
      else format('The send of "%s" couldn''t be confirmed; check Brevo before doing anything else.', c.name) end,
    coalesce(p_error, '{}'::jsonb));
  return jsonb_build_object('status', p_outcome);
end;
$$;

revoke all on function nrr_private.guard_client_sender(), nrr_private.guard_campaign_delivery(), nrr_private.require_admin(),
  nrr_private.campaign_reply_to_ok(uuid, text) from public, anon, authenticated;
revoke all on function public.nrr_set_client_sender(uuid, text, text),
  public.nrr_record_live_brevo_draft(uuid, text, bigint, text, text, text, integer, text, text, boolean),
  public.nrr_record_campaign_brevo_check(uuid, text, boolean, jsonb, jsonb, timestamptz),
  public.nrr_approve_campaign_send(uuid, text), public.nrr_revoke_campaign_approval(uuid),
  public.nrr_begin_campaign_send(uuid, text), public.nrr_finish_campaign_send(uuid, text, jsonb) from public, anon;
grant execute on function public.nrr_set_client_sender(uuid, text, text),
  public.nrr_record_live_brevo_draft(uuid, text, bigint, text, text, text, integer, text, text, boolean),
  public.nrr_record_campaign_brevo_check(uuid, text, boolean, jsonb, jsonb, timestamptz),
  public.nrr_approve_campaign_send(uuid, text), public.nrr_revoke_campaign_approval(uuid),
  public.nrr_begin_campaign_send(uuid, text), public.nrr_finish_campaign_send(uuid, text, jsonb) to authenticated;
