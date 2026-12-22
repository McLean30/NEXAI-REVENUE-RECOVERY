-- =============================================================================
-- NRR pre-pilot corrections (ADDITIVE; NOT applied to the shared DB)
--
-- 1. NRR 13 late confirmation: a bounded, READ-ONLY recheck of the original Make
--    execution of an UNCERTAIN email reply. It can only move "uncertain" to
--    "accepted" when the outgoing message's identifiers are proven; it never
--    resends, never decides "not sent", and never touches a reply an owner has
--    already reconciled. Every check is logged (append-only).
-- 2. Individually personalised campaign emails: an approved snapshot of
--    recipients, rendered by the server from each customer's verified facts and
--    sent one by one (Brevo transactional, per-message content, no shared
--    contact attributes). Off by default (database switch + server switch +
--    the campaign_email pause).
-- 3. Worker lease "reply_recheck" (one recheck worker at a time).
-- ROLLBACK: supabase/rollbacks/20261225120000_nrr_pilot_corrections.rollback.sql
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. NRR 13 late confirmation
-- -----------------------------------------------------------------------------
alter table public.nrr_reply_dispatches
  add column recheck_attempts               int not null default 0 check (recheck_attempts between 0 and 20),
  add column next_recheck_at                timestamptz,
  add column candidate_provider_message_id  text check (char_length(candidate_provider_message_id) <= 300),
  add column candidate_internet_message_id  text check (char_length(candidate_internet_message_id) <= 300),
  add column resolution                     text check (resolution in ('provider', 'late_confirmation', 'owner')),
  add column late_confirmed_at              timestamptz;

create table public.nrr_reply_recheck_log (
  id            bigint generated always as identity primary key,
  dispatch_id   uuid not null references public.nrr_reply_dispatches (id) on delete cascade,
  client_id     uuid not null,
  attempt       int not null,
  outcome       text not null check (outcome in ('confirmed', 'still_unknown', 'identifiers_rejected', 'not_sent_reported', 'skipped_human_decision', 'skipped_not_uncertain')),
  detail        text check (char_length(detail) <= 500),
  checked_at    timestamptz not null default now()
);
create index nrr_reply_recheck_log_dispatch_idx on public.nrr_reply_recheck_log (dispatch_id, checked_at desc);
create trigger nrr_reply_recheck_log_append_only before update or delete on public.nrr_reply_recheck_log for each row execute function nrr_private.append_only();
alter table public.nrr_reply_recheck_log enable row level security;
revoke all on table public.nrr_reply_recheck_log from anon, authenticated;
grant select on table public.nrr_reply_recheck_log to authenticated;
create policy "nrr staff view permitted client rows" on public.nrr_reply_recheck_log for select to authenticated using (nrr_private.can_view_client(client_id));

-- At most 6 checks, backing off: 5 min, 15 min, 1 h, 4 h, 12 h, 24 h after the uncertain outcome.
create function nrr_private.recheck_delay(p_attempt int) returns interval language sql immutable set search_path = '' as $$
  select case p_attempt when 0 then interval '5 minutes' when 1 then interval '15 minutes' when 2 then interval '1 hour'
                        when 3 then interval '4 hours' when 4 then interval '12 hours' else interval '24 hours' end;
$$;
create function nrr_private.recheck_max() returns int language sql immutable set search_path = '' as $$ select 6 $$;

-- Every new uncertain Microsoft 365 reply with a Make execution id becomes eligible for rechecks.
create function nrr_private.reply_dispatch_schedule_recheck() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.status = 'uncertain' and new.provider = 'm365' and new.execution_id is not null and new.next_recheck_at is null and new.recheck_attempts = 0 then
    new.next_recheck_at := now() + nrr_private.recheck_delay(0);
  end if;
  if new.status <> 'uncertain' then new.next_recheck_at := null; end if;
  return new;
end;
$$;
create trigger nrr_reply_dispatches_recheck before insert or update of status, execution_id on public.nrr_reply_dispatches
  for each row execute function nrr_private.reply_dispatch_schedule_recheck();

/** Service: identifiers an uncertain answer carried (e.g. pending_verification): kept for a read-only check, never treated as proof. */
create function public.nrr_reply_dispatch_candidate(p_secret text, p_request_id uuid, p_provider_message_id text, p_internet_message_id text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform nrr_private.check_integration_secret(p_secret);
  update public.nrr_reply_dispatches set candidate_provider_message_id = left(nullif(btrim(p_provider_message_id), ''), 300),
    candidate_internet_message_id = left(nullif(btrim(p_internet_message_id), ''), 300)
  where request_id = p_request_id and status = 'uncertain' and provider = 'm365';
  return jsonb_build_object('status', case when found then 'stored' else 'unchanged' end);
end;
$$;

/** Service: uncertain email replies due for a read-only recheck (none while email replies are paused). */
create function public.nrr_reply_recheck_due(p_secret text, p_limit int default 20, p_dispatch_id uuid default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform nrr_private.check_integration_secret(p_secret);
  if nrr_private.integration_paused('email_replies') then return '[]'::jsonb; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('dispatch_id', x.id, 'request_id', x.request_id, 'execution_id', x.execution_id, 'client_id', x.client_id,
      'attempt', x.recheck_attempts, 'candidate_provider_message_id', x.candidate_provider_message_id, 'candidate_internet_message_id', x.candidate_internet_message_id) order by x.next_recheck_at)
    from (select * from public.nrr_reply_dispatches x
          where x.status = 'uncertain' and x.provider = 'm365' and x.execution_id is not null and x.resolution is null
            and x.recheck_attempts < nrr_private.recheck_max()
            and (p_dispatch_id is not null and x.id = p_dispatch_id or p_dispatch_id is null and x.next_recheck_at <= now())
          order by x.next_recheck_at limit least(greatest(coalesce(p_limit, 20), 1), 100)) x), '[]'::jsonb);
end;
$$;

/**
 * Service: record one read-only recheck. "confirmed" moves an UNCERTAIN reply to
 * accepted only with outgoing identifiers that differ from the customer's
 * original message and aren't used by any other reply. Anything else is logged
 * and the reply stays uncertain. A reply an owner reconciled is never changed.
 */
create function public.nrr_reply_recheck_result(p_secret text, p_dispatch_id uuid, p_request_id uuid, p_outcome text, p_provider_message_id text, p_internet_message_id text, p_detail text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare x public.nrr_reply_dispatches; d public.nrr_reply_drafts; v_pid text := nullif(btrim(p_provider_message_id), ''); v_imid text := nullif(btrim(p_internet_message_id), '');
  v_outcome text := p_outcome; v_detail text := left(p_detail, 500); v_attempt int;
begin
  perform nrr_private.check_integration_secret(p_secret);
  if p_outcome not in ('confirmed', 'still_unknown', 'not_sent_reported') then raise exception 'Unknown recheck outcome' using errcode = '22023'; end if;
  select * into x from public.nrr_reply_dispatches where id = p_dispatch_id for update;
  if x.id is null or x.request_id <> p_request_id then raise exception 'Unknown dispatch' using errcode = 'P0002'; end if;
  v_attempt := x.recheck_attempts + 1;
  if x.status <> 'uncertain' or x.resolution is not null then
    insert into public.nrr_reply_recheck_log (dispatch_id, client_id, attempt, outcome, detail)
    values (x.id, x.client_id, x.recheck_attempts, case when x.status like 'reconciled_%' then 'skipped_human_decision' else 'skipped_not_uncertain' end, 'Status ' || x.status);
    return jsonb_build_object('status', 'unchanged', 'dispatch_status', x.status);
  end if;
  select * into d from public.nrr_reply_drafts where id = x.draft_id;
  if v_outcome = 'confirmed' then
    if v_pid is null or v_imid is null or char_length(v_pid) < 8 or v_imid !~ '^<[^<>\s]+@[^<>\s]+>$' then
      v_outcome := 'identifiers_rejected'; v_detail := 'Both the Graph id and the internet message id of the sent message are required.';
    elsif v_pid = d.provider_reply_to_id
       or exists (select 1 from public.nrr_conversation_messages m where m.conversation_id = d.conversation_id and m.direction = 'inbound'
                  and (m.provider_message_id = v_pid or lower(m.email_message_id) = lower(v_imid)))
       or exists (select 1 from public.nrr_inbound_messages i where i.provider_message_id = v_pid or lower(i.internet_message_id) = lower(v_imid)) then
      v_outcome := 'identifiers_rejected'; v_detail := 'The identifiers belong to the customer''s incoming email, not the sent reply.';
    elsif exists (select 1 from public.nrr_reply_dispatches o where o.id <> x.id and (o.provider_message_id = v_pid or lower(o.internet_message_id) = lower(v_imid))) then
      v_outcome := 'identifiers_rejected'; v_detail := 'Another reply already uses these identifiers.';
    end if;
  end if;
  insert into public.nrr_reply_recheck_log (dispatch_id, client_id, attempt, outcome, detail) values (x.id, x.client_id, v_attempt, v_outcome, v_detail);
  if v_outcome = 'confirmed' then
    update public.nrr_reply_dispatches set status = 'accepted', provider_message_id = left(v_pid, 300), internet_message_id = left(v_imid, 300), resolution = 'late_confirmation',
      late_confirmed_at = now(), recheck_attempts = v_attempt, error_code = null, error = null where id = x.id;
    update public.nrr_reply_drafts set status = 'accepted', provider_message_id = left(v_pid, 300), internet_message_id = left(v_imid, 300), outcome_at = now(), error = null, updated_at = now() where id = d.id;
    update public.nrr_conversation_messages set status = 'accepted', provider_message_id = left(v_pid, 300), email_message_id = left(v_imid, 300) where source_kind = 'reply_draft' and source_id = d.id::text;
    insert into public.nrr_contact_touches (client_id, contact_id, channel, source_kind, source_id, status) values (d.client_id, d.contact_id, d.channel, 'direct_reply', d.id, 'sent') on conflict do nothing;
    perform nrr_private.conversation_refresh(d.conversation_id);
    perform nrr_private.audit(d.client_id, 'reply_draft', d.id::text, 'reply_late_confirmed', format('Uncertain reply confirmed as sent from the original Make execution (check %s).', v_attempt), '{}'::jsonb);
    return jsonb_build_object('status', 'confirmed');
  end if;
  update public.nrr_reply_dispatches set recheck_attempts = v_attempt,
    next_recheck_at = case when v_attempt >= nrr_private.recheck_max() then null else now() + nrr_private.recheck_delay(v_attempt) end where id = x.id;
  if v_attempt >= nrr_private.recheck_max() or v_outcome = 'not_sent_reported' then
    perform nrr_private.audit(d.client_id, 'reply_draft', d.id::text, 'reply_recheck_' || case when v_outcome = 'not_sent_reported' then 'not_sent_reported' else 'exhausted' end,
      case when v_outcome = 'not_sent_reported' then 'The original Make execution reports nothing was sent. An owner must confirm before it is treated as not sent.'
           else 'Automatic checks finished without proof: the reply stays uncertain until an owner reconciles it.' end, '{}'::jsonb);
  end if;
  return jsonb_build_object('status', v_outcome, 'attempt', v_attempt);
end;
$$;

-- An owner's decision is recorded as the resolution (so automatic checks stop for good).
create function nrr_private.reply_dispatch_owner_resolution() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.status in ('reconciled_sent', 'reconciled_not_sent') and old.status = 'uncertain' then new.resolution := 'owner'; new.next_recheck_at := null; end if;
  if old.resolution = 'owner' and new.resolution is distinct from 'owner' then raise exception 'An owner''s reconciliation can''t be changed automatically' using errcode = 'P0001'; end if;
  return new;
end;
$$;
create trigger nrr_reply_dispatches_owner_resolution before update on public.nrr_reply_dispatches for each row execute function nrr_private.reply_dispatch_owner_resolution();

-- Worker lease for the recheck worker.
alter table public.nrr_worker_leases drop constraint nrr_worker_leases_name_check;
alter table public.nrr_worker_leases add constraint nrr_worker_leases_name_check check (name in ('followup_dispatch', 'alert_dispatch', 'daily_summary', 'reply_recheck', 'personal_email'));
alter table public.nrr_worker_runs drop constraint nrr_worker_runs_worker_check;
alter table public.nrr_worker_runs add constraint nrr_worker_runs_worker_check check (worker in ('followup_dispatch', 'alert_dispatch', 'daily_summary', 'reply_recheck', 'personal_email'));
insert into public.nrr_worker_leases (name) values ('reply_recheck'), ('personal_email') on conflict do nothing;

-- -----------------------------------------------------------------------------
-- 2. Individually personalised campaign emails (off)
-- -----------------------------------------------------------------------------
create table nrr_private.personal_email_config (
  id       int primary key default 1 check (id = 1),
  enabled  boolean not null default false
);
insert into nrr_private.personal_email_config (id) values (1);

alter table public.nrr_campaigns
  add column delivery_mode text not null default 'brevo_campaign' check (delivery_mode in ('brevo_campaign', 'individual_personalised')),
  add column individual_approved_at timestamptz,
  add column individual_approved_by uuid,
  add column individual_fingerprint text check (individual_fingerprint is null or individual_fingerprint ~ '^[0-9a-f]{64}$'),
  add column individual_count int check (individual_count is null or individual_count >= 0);
comment on column public.nrr_campaigns.delivery_mode is
  'brevo_campaign: one Brevo campaign, first name only per recipient. individual_personalised: one server-rendered email per recipient (verified history), sent through Brevo transactional; no contact attributes are written.';

create table public.nrr_campaign_recipient_sends (
  id                   uuid primary key default gen_random_uuid(),
  campaign_id          uuid not null references public.nrr_campaigns (id) on delete cascade,
  client_id            uuid not null references public.nrr_clients (id) on delete cascade,
  contact_id           uuid not null,
  email                text not null check (char_length(email) <= 320),
  status               text not null default 'approved' check (status in ('approved', 'claimed', 'accepted', 'failed', 'uncertain', 'withdrawn', 'reconciled_sent', 'reconciled_not_sent')),
  request_id           uuid not null unique default gen_random_uuid(),
  provider_message_id  text check (char_length(provider_message_id) <= 300),
  rendered_sha256      text check (rendered_sha256 is null or rendered_sha256 ~ '^[0-9a-f]{64}$'),
  source_id            text check (char_length(source_id) <= 120),
  error                text check (char_length(error) <= 500),
  claimed_at           timestamptz,
  finished_at          timestamptz,
  created_at           timestamptz not null default now(),
  unique (campaign_id, contact_id),
  foreign key (contact_id, client_id) references public.nrr_contacts (id, client_id) on delete cascade
);
create index nrr_campaign_recipient_sends_status_idx on public.nrr_campaign_recipient_sends (campaign_id, status);
alter table public.nrr_campaign_recipient_sends enable row level security;
revoke all on table public.nrr_campaign_recipient_sends from anon, authenticated;
grant select on table public.nrr_campaign_recipient_sends to authenticated;
create policy "nrr staff view permitted client rows" on public.nrr_campaign_recipient_sends for select to authenticated using (nrr_private.can_view_client(client_id));

create function public.nrr_set_delivery_mode(p_campaign_id uuid, p_mode text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare c public.nrr_campaigns;
begin
  perform nrr_private.require_admin();
  if p_mode not in ('brevo_campaign', 'individual_personalised') then raise exception 'Unknown delivery mode' using errcode = '22023'; end if;
  select * into c from public.nrr_campaigns where id = p_campaign_id for update;
  if c.id is null then raise exception 'Campaign not found' using errcode = 'P0002'; end if;
  if c.send_status is not null or exists (select 1 from public.nrr_campaign_recipient_sends s where s.campaign_id = c.id and s.status <> 'approved') then
    raise exception 'This campaign has already started sending' using errcode = 'P0001';
  end if;
  if c.delivery_mode = p_mode then return jsonb_build_object('changed', false); end if;
  delete from public.nrr_campaign_recipient_sends where campaign_id = c.id and status = 'approved';
  update public.nrr_campaigns set delivery_mode = p_mode, individual_approved_at = null, individual_approved_by = null, individual_fingerprint = null, individual_count = null where id = c.id;
  perform nrr_private.audit(c.client_id, 'campaign', c.id::text, 'campaign_delivery_mode', format('Delivery mode set to %s.', p_mode), '{}'::jsonb);
  return jsonb_build_object('changed', true);
end;
$$;

/**
 * Owner/admin approves the exact individual send: the server passes the
 * fingerprint of the template + subject + basis + recipients it previewed, and
 * the recipient count shown. The snapshot is the current final recipients
 * (eligibility, protections, cooldowns and personalisation all applied).
 */
create function public.nrr_personal_email_approve(p_campaign_id uuid, p_fingerprint text, p_confirmed_count int) returns jsonb
language plpgsql volatile security definer set search_path = '' set jit = off as $$
declare c public.nrr_campaigns; n int;
begin
  perform nrr_private.require_admin();
  select * into c from public.nrr_campaigns where id = p_campaign_id for update;
  if c.id is null or c.delivery_mode <> 'individual_personalised' then raise exception 'Campaign not found or not in individual mode' using errcode = 'P0002'; end if;
  if c.send_status is not null or exists (select 1 from public.nrr_campaign_recipient_sends s where s.campaign_id = c.id and s.status <> 'approved') then
    raise exception 'This campaign has already started sending' using errcode = 'P0001';
  end if;
  if p_fingerprint !~ '^[0-9a-f]{64}$' then raise exception 'Invalid fingerprint' using errcode = '22023'; end if;
  select count(*) into n from nrr_private.campaign_final_recipients(c.id);
  if n <> p_confirmed_count then raise exception 'The audience changed (now % recipients). Review it again.', n using errcode = 'P0001'; end if;
  if n = 0 then raise exception 'Nobody can receive this campaign' using errcode = 'P0001'; end if;
  delete from public.nrr_campaign_recipient_sends where campaign_id = c.id and status = 'approved';
  insert into public.nrr_campaign_recipient_sends (campaign_id, client_id, contact_id, email)
  select c.id, c.client_id, r.contact_id, r.email from nrr_private.campaign_final_recipients(c.id) r;
  update public.nrr_campaigns set individual_approved_at = now(), individual_approved_by = auth.uid(), individual_fingerprint = p_fingerprint, individual_count = n where id = c.id;
  perform nrr_private.audit(c.client_id, 'campaign', c.id::text, 'campaign_individual_approved', format('Individually personalised send approved for %s recipients.', n), '{}'::jsonb);
  return jsonb_build_object('approved', true, 'count', n);
end;
$$;

/**
 * Owner/admin claims the next batch. Each recipient is re-checked NOW against the
 * final recipient rules; anyone no longer allowed is withdrawn with a reason.
 * Needs the database switch, no campaign_email pause, the same approved
 * fingerprint, and holds the shared per-client cap lock while reserving.
 */
create function public.nrr_personal_email_claim(p_campaign_id uuid, p_fingerprint text, p_limit int default 10) returns jsonb
language plpgsql volatile security definer set search_path = '' set jit = off as $$
declare c public.nrr_campaigns; v_ids uuid[]; v_out jsonb;
begin
  perform nrr_private.require_admin();
  if not (select enabled from nrr_private.personal_email_config where id = 1) then raise exception 'Individually personalised campaign emails are not enabled' using errcode = 'P0001', detail = 'disabled'; end if;
  if nrr_private.integration_paused('campaign_email') then raise exception 'Campaign email is paused (emergency stop)' using errcode = 'P0001', detail = 'paused'; end if;
  select * into c from public.nrr_campaigns where id = p_campaign_id for update;
  if c.id is null or c.delivery_mode <> 'individual_personalised' or c.individual_approved_at is null then raise exception 'Not approved for individual sending' using errcode = 'P0001'; end if;
  if c.individual_fingerprint is distinct from p_fingerprint then raise exception 'The campaign changed since approval. Review and approve again.' using errcode = 'P0001', detail = 'not_approved'; end if;
  perform nrr_private.cap_lock(c.client_id);
  -- Withdraw anyone no longer in the final recipient set (opt-out, cooldown, reply, personalisation…).
  update public.nrr_campaign_recipient_sends s set status = 'withdrawn', error = 'No longer eligible at send time (eligibility, protections or personalisation changed).', finished_at = now()
  where s.campaign_id = c.id and s.status = 'approved'
    and not exists (select 1 from nrr_private.campaign_final_recipients(c.id) r where r.contact_id = s.contact_id);
  select array_agg(id) into v_ids from (select id from public.nrr_campaign_recipient_sends where campaign_id = c.id and status = 'approved'
    order by created_at, id limit least(greatest(coalesce(p_limit, 10), 1), 50) for update skip locked) z;
  if v_ids is null then return jsonb_build_object('claimed', '[]'::jsonb); end if;
  update public.nrr_campaign_recipient_sends set status = 'claimed', claimed_at = now() where id = any (v_ids);
  select jsonb_agg(jsonb_build_object('send_id', s.id, 'request_id', s.request_id, 'contact_id', s.contact_id, 'email', s.email) order by s.created_at) into v_out
  from public.nrr_campaign_recipient_sends s where s.id = any (v_ids);
  return jsonb_build_object('claimed', v_out, 'client_id', c.client_id, 'basis', c.personalisation_basis);
end;
$$;

/** Owner/admin records one recipient's outcome. Accepted needs Brevo's messageId; otherwise uncertain (never resent). */
create function public.nrr_personal_email_finish(p_send_id uuid, p_outcome text, p_provider_message_id text, p_rendered_sha256 text, p_source_id text, p_error text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare s public.nrr_campaign_recipient_sends;
begin
  perform nrr_private.require_admin();
  if p_outcome not in ('accepted', 'failed', 'uncertain', 'withdrawn', 'released') then raise exception 'Unknown outcome' using errcode = '22023'; end if;
  select * into s from public.nrr_campaign_recipient_sends where id = p_send_id for update;
  if s.id is null then raise exception 'Unknown send' using errcode = 'P0002'; end if;
  if s.status <> 'claimed' then return jsonb_build_object('status', 'unchanged', 'send_status', s.status); end if;
  -- Released: nothing was sent (a pre-send check couldn't run); back to the queue for the next batch.
  if p_outcome = 'released' then
    update public.nrr_campaign_recipient_sends set status = 'approved', claimed_at = null, error = left(p_error, 500) where id = s.id;
    return jsonb_build_object('status', 'released');
  end if;
  if p_outcome = 'accepted' and coalesce(btrim(p_provider_message_id), '') = '' then p_outcome := 'uncertain'; p_error := coalesce(p_error, 'Brevo returned no messageId'); end if;
  update public.nrr_campaign_recipient_sends set status = p_outcome, provider_message_id = left(nullif(btrim(p_provider_message_id), ''), 300),
    rendered_sha256 = case when p_rendered_sha256 ~ '^[0-9a-f]{64}$' then p_rendered_sha256 end, source_id = left(p_source_id, 120), error = left(p_error, 500), finished_at = now()
  where id = s.id;
  if p_outcome = 'accepted' then
    insert into public.nrr_contact_touches (client_id, contact_id, channel, source_kind, source_id, status) values (s.client_id, s.contact_id, 'email', 'email_campaign', s.campaign_id, 'sent') on conflict do nothing;
    update public.nrr_contacts set last_email_contact_at = now() where id = s.contact_id and client_id = s.client_id;
  end if;
  return jsonb_build_object('status', p_outcome);
end;
$$;

/** Owner/admin settles an uncertain individual email after checking Brevo's logs. Never resends. */
create function public.nrr_personal_email_reconcile(p_send_id uuid, p_result text, p_note text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare s public.nrr_campaign_recipient_sends;
begin
  perform nrr_private.require_admin();
  if p_result not in ('sent', 'not_sent') or char_length(btrim(coalesce(p_note, ''))) < 5 then raise exception 'Choose sent or not sent and say how you checked' using errcode = '22023'; end if;
  select * into s from public.nrr_campaign_recipient_sends where id = p_send_id for update;
  if s.status <> 'uncertain' then raise exception 'Only an uncertain email can be reconciled' using errcode = 'P0001'; end if;
  update public.nrr_campaign_recipient_sends set status = 'reconciled_' || p_result, error = left('Owner: ' || btrim(p_note), 500), finished_at = now() where id = s.id;
  if p_result = 'sent' then
    insert into public.nrr_contact_touches (client_id, contact_id, channel, source_kind, source_id, status) values (s.client_id, s.contact_id, 'email', 'email_campaign', s.campaign_id, 'sent') on conflict do nothing;
  end if;
  perform nrr_private.audit(s.client_id, 'campaign', s.campaign_id::text, 'campaign_individual_reconciled', format('Uncertain email reconciled as %s.', replace(p_result, '_', ' ')), '{}'::jsonb);
  return jsonb_build_object('status', 'reconciled_' || p_result);
end;
$$;

create function public.nrr_personal_email_summary(p_campaign_id uuid) returns jsonb language plpgsql stable security definer set search_path = '' set jit = off as $$
declare c public.nrr_campaigns;
begin
  select * into c from public.nrr_campaigns where id = p_campaign_id;
  if c.id is null or not nrr_private.can_view_client(c.client_id) then raise exception 'Campaign not found' using errcode = 'P0002'; end if;
  return jsonb_build_object('enabled', (select enabled from nrr_private.personal_email_config where id = 1), 'paused', nrr_private.integration_paused('campaign_email'),
    'delivery_mode', c.delivery_mode, 'approved_at', c.individual_approved_at, 'approved_count', c.individual_count, 'approved_fingerprint', c.individual_fingerprint,
    'final_recipients', (select count(*) from nrr_private.campaign_final_recipients(c.id)),
    'counts', coalesce((select jsonb_object_agg(status, n) from (select status, count(*) n from public.nrr_campaign_recipient_sends where campaign_id = c.id group by status) z), '{}'));
end;
$$;

-- -----------------------------------------------------------------------------
-- Grants
-- -----------------------------------------------------------------------------
revoke all on function nrr_private.recheck_delay(int), nrr_private.recheck_max(), nrr_private.reply_dispatch_schedule_recheck(), nrr_private.reply_dispatch_owner_resolution() from public, anon, authenticated;
revoke all on function public.nrr_reply_dispatch_candidate(text, uuid, text, text), public.nrr_reply_recheck_due(text, int, uuid),
  public.nrr_reply_recheck_result(text, uuid, uuid, text, text, text, text) from public, anon, authenticated;
revoke all on function public.nrr_set_delivery_mode(uuid, text), public.nrr_personal_email_approve(uuid, text, int), public.nrr_personal_email_claim(uuid, text, int),
  public.nrr_personal_email_finish(uuid, text, text, text, text, text), public.nrr_personal_email_reconcile(uuid, text, text), public.nrr_personal_email_summary(uuid) from public, anon;
grant execute on function public.nrr_set_delivery_mode(uuid, text), public.nrr_personal_email_approve(uuid, text, int), public.nrr_personal_email_claim(uuid, text, int),
  public.nrr_personal_email_finish(uuid, text, text, text, text, text), public.nrr_personal_email_reconcile(uuid, text, text), public.nrr_personal_email_summary(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- 4. Recipient-specific unsubscribe for promotional emails NRR sends itself
--    (individually personalised campaign emails and follow-up emails). The link
--    is signed by the server (NRR_UNSUBSCRIBE_SECRET); this function only acts
--    on the referenced send, and suppresses that email for THAT client only.
-- -----------------------------------------------------------------------------
create function public.nrr_unsubscribe(p_secret text, p_kind text, p_ref uuid, p_apply boolean, p_method text default 'link') returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare v_client uuid; v_email text; v_business text; v_already boolean; v_campaign text;
begin
  perform nrr_private.check_integration_secret(p_secret);
  if p_kind = 'campaign' then
    select s.client_id, lower(s.email), c.business_name, coalesce(camp.name, 'campaign') into v_client, v_email, v_business, v_campaign
    from public.nrr_campaign_recipient_sends s join public.nrr_clients c on c.id = s.client_id left join public.nrr_campaigns camp on camp.id = s.campaign_id
    where s.id = p_ref and s.status in ('claimed', 'accepted', 'uncertain', 'reconciled_sent');
  elsif p_kind = 'followup' then
    select a.client_id, lower(k.email), c.business_name, 'follow-up' into v_client, v_email, v_business, v_campaign
    from public.nrr_followup_attempts a join public.nrr_contacts k on k.id = a.contact_id and k.client_id = a.client_id join public.nrr_clients c on c.id = a.client_id
    where a.id = p_ref and a.channel = 'email';
  else raise exception 'Unknown unsubscribe kind' using errcode = '22023';
  end if;
  if v_client is null or v_email is null then return jsonb_build_object('status', 'not_found'); end if;
  v_already := exists (select 1 from public.nrr_contact_suppressions x where x.client_id = v_client and x.lifted_at is null
                       and x.channel in ('email', 'all') and lower(x.email) = v_email);
  if not p_apply or v_already then
    return jsonb_build_object('status', case when v_already then 'already_unsubscribed' else 'found' end, 'business_name', v_business);
  end if;
  insert into public.nrr_contact_suppressions (client_id, email, reason, source, channel, notes)
  values (v_client, v_email, 'unsubscribed', 'manual', 'email',
          left(format('Recipient used the unsubscribe link (%s) in a %s email.', case when p_method = 'one_click' then 'one-click' else 'link' end, v_campaign), 1000))
  on conflict do nothing;
  perform nrr_private.audit(v_client, 'suppression', p_ref::text, 'unsubscribe_link', format('Unsubscribed by the recipient (%s).', case when p_method = 'one_click' then 'one-click' else 'link' end), '{}'::jsonb);
  return jsonb_build_object('status', 'unsubscribed', 'business_name', v_business);
end;
$$;
revoke all on function public.nrr_unsubscribe(text, text, uuid, boolean, text) from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 5. NRR 07 per-recipient results (pre-pilot correction): an accepted text needs
--    its own Textbee message id (NRR 07 now looks them up); without one it is
--    "uncertain" (never resent; reconciled on the phone). The old definition is
--    saved and restored by the rollback.
-- -----------------------------------------------------------------------------
insert into nrr_private.replaced_functions (migration, signature, definition)
select '20261225120000', p.oid::regprocedure::text, pg_get_functiondef(p.oid)
from pg_proc p where p.oid = 'public.nrr_sms_record_submission(uuid, text, text, integer, jsonb)'::regprocedure
on conflict (migration, signature) do nothing;
create or replace function public.nrr_sms_record_submission(p_batch_id uuid, p_outcome text, p_note text, p_accepted int, p_results jsonb default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  b public.nrr_sms_batches; r jsonb; m public.nrr_sms_messages; v_status text; v_match text; v_seen uuid[] := '{}';
  v_acc int := 0; v_fail int := 0; v_unknown int := 0; v_final text;
begin
  select * into b from public.nrr_sms_batches where id = p_batch_id for update;
  if b.id is null then raise exception 'Batch not found' using errcode = 'P0002'; end if;
  if not nrr_private.can_manage_client(b.client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
  if p_outcome not in ('simulated', 'accepted', 'partially_accepted', 'rejected', 'disabled', 'failed', 'uncertain') then raise exception 'Invalid outcome' using errcode = '22023'; end if;
  if b.status not in ('prepared', 'submitted') then return jsonb_build_object('status', b.status, 'unchanged', true); end if;
  if p_results is not null and jsonb_typeof(p_results) <> 'array' then raise exception 'Invalid results' using errcode = '22023'; end if;

  if p_outcome in ('rejected', 'disabled', 'failed') and coalesce(jsonb_array_length(p_results), 0) = 0 then
    -- Refused before sending: release the recipients so a corrected run can include them.
    update public.nrr_sms_batches set status = p_outcome, response_note = left(p_note, 300), accepted_count = 0,
      submitted_at = coalesce(submitted_at, now()), resolved_at = now() where id = b.id;
    delete from public.nrr_sms_messages where batch_id = b.id;
    update public.nrr_sms_campaigns set state = 'failed' where id = b.sms_campaign_id;
    return jsonb_build_object('status', p_outcome);
  end if;

  if p_outcome = 'simulated' then
    update public.nrr_sms_messages set status = 'simulated', status_at = now() where batch_id = b.id;
    v_final := 'simulated';
  else
    -- (Pre-pilot correction) A batch "accepted" without a per-recipient list proves nothing per recipient:
    -- every recipient falls through to "uncertain" below and is never resent.
    for r in select * from jsonb_array_elements(coalesce(p_results, '[]')) loop
      select * into m from public.nrr_sms_messages
      where batch_id = b.id and contact_id::text = (r ->> 'customer_id') and phone_e164 = (r ->> 'phone_number');
      v_status := lower(coalesce(r ->> 'status', 'unknown'));
      if m.id is null then v_match := 'unmatched';
      elsif m.id = any(v_seen) then v_match := 'duplicate';
      elsif m.provider_message_id is not null and r ->> 'provider_message_id' is not null and m.provider_message_id <> r ->> 'provider_message_id' then v_match := 'conflict';
      else v_match := 'matched'; end if;
      insert into public.nrr_sms_provider_results (batch_id, client_id, message_id, claimed_customer_id, claimed_phone, provider_message_id, provider_status, match_status)
      values (b.id, b.client_id, m.id, left(r ->> 'customer_id', 100), left(r ->> 'phone_number', 40), left(r ->> 'provider_message_id', 200), left(v_status, 40), v_match);
      if v_match = 'matched' then
        v_seen := v_seen || m.id;
        update public.nrr_sms_messages set
          -- (Pre-pilot correction) Accepted needs that recipient's Textbee message id (NRR 07's lookup); without it: uncertain.
          status = case when v_status in ('accepted', 'queued', 'sent') and nullif(btrim(r ->> 'provider_message_id'), '') is null and m.provider_message_id is null then 'uncertain'
                        when v_status in ('accepted', 'queued', 'sent') then 'accepted' when v_status in ('rejected', 'invalid') then 'rejected'
                        when v_status in ('failed', 'error') then 'failed' else 'uncertain' end,
          provider_message_id = case when v_status in ('accepted', 'queued', 'sent') then coalesce(provider_message_id, left(r ->> 'provider_message_id', 200)) else provider_message_id end,
          status_at = now()
        where id = m.id;
      elsif v_match = 'conflict' then
        update public.nrr_sms_messages set status = 'uncertain', status_at = now() where id = m.id;
        v_seen := v_seen || m.id;
      end if;
    end loop;
    -- No (usable) result for a recipient: it may or may not have been sent.
    update public.nrr_sms_messages set status = 'uncertain', status_at = now() where batch_id = b.id and not (id = any(v_seen)) and status in ('queued');
    select count(*) filter (where status = 'accepted'), count(*) filter (where status in ('failed', 'rejected')), count(*) filter (where status = 'uncertain')
      into v_acc, v_fail, v_unknown from public.nrr_sms_messages where batch_id = b.id;
    v_final := case when v_unknown > 0 then 'uncertain' when v_acc > 0 and v_fail > 0 then 'partially_accepted' when v_acc > 0 then 'accepted' else 'failed' end;
    if p_outcome = 'uncertain' then v_final := 'uncertain'; end if;
  end if;

  update public.nrr_sms_batches set status = v_final, response_note = left(p_note, 300), accepted_count = case when v_final = 'simulated' then p_accepted else v_acc end,
    submitted_at = coalesce(submitted_at, now()), resolved_at = case when v_final = 'uncertain' then null else now() end
  where id = b.id;
  update public.nrr_sms_campaigns set state = case when v_final = 'uncertain' then 'uncertain' when v_final = 'failed' then 'failed' else 'sending' end,
    paused_reason = case when v_final = 'uncertain' then 'Some recipients have no confirmed result from the SMS gateway. Check the phone before doing anything else.' else paused_reason end
  where id = b.sms_campaign_id;
  return jsonb_build_object('status', v_final, 'accepted', v_acc, 'failed', v_fail, 'uncertain', v_unknown);
end;
$$;

-- -----------------------------------------------------------------------------
-- 6. Emergency stop coverage (pre-pilot correction): the Integration Control
--    Centre's stops now also block bulk Brevo campaign sends (campaign_email),
--    live SMS campaign batches (sms_campaigns) and scheduled jobs. "All" covers
--    each of them. The old definitions are saved and restored by the rollback.
-- -----------------------------------------------------------------------------
insert into nrr_private.replaced_functions (migration, signature, definition)
select '20261225120000', p.oid::regprocedure::text, pg_get_functiondef(p.oid)
from pg_proc p where p.oid in ('public.nrr_begin_campaign_send(uuid, text)'::regprocedure,
  'public.nrr_sms_prepare_batch(uuid, uuid, text, jsonb, integer, integer, text, boolean, uuid)'::regprocedure,
  'nrr_private.run_due_jobs(timestamptz)'::regprocedure)
on conflict (migration, signature) do nothing;
create or replace function public.nrr_begin_campaign_send(p_campaign_id uuid, p_approval_fingerprint text)
returns jsonb language plpgsql volatile security definer set search_path = '' set jit = off as $$
declare c public.nrr_campaigns; v_n int; v_sha text; v_blocked int;
begin
  perform nrr_private.require_admin();
  -- (Pre-pilot correction) The emergency stop covers bulk Brevo campaigns too.
  if nrr_private.integration_paused('campaign_email') then raise exception 'Campaign email is paused (emergency stop)' using errcode = 'P0001', detail = 'paused'; end if;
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

create or replace function public.nrr_sms_prepare_batch(p_sms_campaign_id uuid, p_request_id uuid, p_fingerprint text, p_bodies jsonb,
  p_batch_size int, p_daily_limit int, p_device_ref text, p_simulation boolean, p_schedule_id uuid default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  c public.nrr_sms_campaigns; s public.nrr_sms_settings; b public.nrr_sms_batches; dev public.nrr_sms_devices; ctl public.nrr_sms_controls;
  v_client_room int; v_device_room int; v_size int; v_no int; v_count int;
begin
  select * into b from public.nrr_sms_batches where request_id = p_request_id;
  if b.id is not null then
    if b.sms_campaign_id <> p_sms_campaign_id then raise exception 'Request id already used' using errcode = 'P0001'; end if;
    return jsonb_build_object('batch_id', b.id, 'repeat', true, 'status', b.status, 'messages',
      (select coalesce(jsonb_agg(jsonb_build_object('customer_id', m.contact_id, 'phone_number', m.phone_e164, 'message', m.body) order by m.created_at), '[]')
       from public.nrr_sms_messages m where m.batch_id = b.id));
  end if;
  select * into ctl from public.nrr_sms_controls where id = 1;
  if ctl.emergency_shutdown then raise exception 'SMS emergency shutdown is on: %', ctl.shutdown_reason using errcode = 'P0001'; end if;
  if not p_simulation and ctl.sending_paused then raise exception 'SMS sending is paused: %', ctl.paused_reason using errcode = 'P0001'; end if;
  -- (Pre-pilot correction) The Integration Control Centre's emergency stop (SMS campaigns, or All) blocks live batches.
  if not p_simulation and nrr_private.integration_paused('sms_campaigns') then raise exception 'SMS campaigns are paused (emergency stop)' using errcode = 'P0001'; end if;

  -- Lock order: device, then client settings, then campaign.
  select * into dev from public.nrr_sms_devices where device_ref = p_device_ref;
  if not p_simulation then
    if dev.id is null or not dev.authorised or dev.paused then raise exception 'The SMS device is not authorised or is paused' using errcode = 'P0001'; end if;
    perform 1 from public.nrr_sms_devices where id = dev.id for update;
    if not nrr_private.sms_device_available(dev.id) then
      raise exception 'No fresh availability check from the SMS phone (online, sending available, within 10 minutes). Run an availability check first.' using errcode = 'P0001';
    end if;
  end if;
  select * into c from public.nrr_sms_campaigns where id = p_sms_campaign_id;
  if c.id is null then raise exception 'SMS campaign not found' using errcode = 'P0002'; end if;
  if not nrr_private.can_manage_client(c.client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
  insert into public.nrr_sms_settings (client_id) values (c.client_id) on conflict (client_id) do nothing;
  select * into s from public.nrr_sms_settings where client_id = c.client_id for update;
  select * into c from public.nrr_sms_campaigns where id = p_sms_campaign_id for update;
  if c.approved_fingerprint is null or c.approved_fingerprint <> p_fingerprint then
    raise exception 'The campaign is not approved in its current form' using errcode = 'P0001';
  end if;
  if c.state not in ('approval', 'preparing', 'queued', 'sending') then raise exception 'The campaign is %', c.state using errcode = 'P0001'; end if;
  if exists (select 1 from public.nrr_sms_batches x where x.sms_campaign_id = c.id and x.status in ('uncertain', 'prepared', 'submitted')) then
    raise exception 'An earlier batch has not been resolved. Reconcile it before preparing another.' using errcode = 'P0001';
  end if;
  if not p_simulation then
    if not s.sms_enabled then raise exception 'SMS is not enabled for this client' using errcode = 'P0001'; end if;
    if nrr_private.in_quiet_hours(s.quiet_start_hour, s.quiet_end_hour) then
      raise exception 'No texts are sent between %:00 and %:00 (UK time)', s.quiet_start_hour, s.quiet_end_hour using errcode = 'P0001';
    end if;
  end if;
  v_client_room := case when p_simulation then 100 else least(s.daily_limit, p_daily_limit) - nrr_private.sms_used_today_client(c.client_id) end;
  v_device_room := case when p_simulation then 100 else dev.daily_limit - nrr_private.sms_used_today_device(dev.id) end;
  if v_client_room <= 0 then raise exception 'The daily SMS limit for this client has been reached' using errcode = 'P0001'; end if;
  if v_device_room <= 0 then raise exception 'The daily SMS limit for this phone has been reached' using errcode = 'P0001'; end if;
  v_size := least(p_batch_size, c.batch_size, s.batch_size, v_client_room, v_device_room, 100);
  select coalesce(max(batch_no), 0) + 1 into v_no from public.nrr_sms_batches where sms_campaign_id = c.id;

  insert into public.nrr_sms_batches (client_id, sms_campaign_id, request_id, batch_no, device_id, simulation, recipient_count, prepared_by, schedule_id)
  values (c.client_id, c.id, p_request_id, v_no, dev.id, p_simulation, v_size, auth.uid(), p_schedule_id) returning * into b;

  insert into public.nrr_sms_messages (client_id, sms_campaign_id, batch_id, contact_id, phone_e164, body)
  select c.client_id, c.id, b.id, a.contact_id, a.phone_e164, p_bodies ->> a.contact_id::text
  from public.nrr_sms_audience(c.id) a
  where a.reason = 'eligible' and (p_bodies ? a.contact_id::text)
    and not exists (select 1 from public.nrr_sms_messages m where m.sms_campaign_id = c.id and (m.contact_id = a.contact_id or m.phone_e164 = a.phone_e164))
    and (not c.test_mode or a.phone_e164 = any(c.test_numbers))
  order by a.contact_id
  limit v_size;
  get diagnostics v_count = row_count;
  if v_count = 0 then
    delete from public.nrr_sms_batches where id = b.id;
    update public.nrr_sms_campaigns set state = 'completed' where id = c.id and state in ('queued', 'sending');
    return jsonb_build_object('batch_id', null, 'done', true);
  end if;
  update public.nrr_sms_batches set recipient_count = v_count where id = b.id;
  update public.nrr_sms_campaigns set state = 'queued' where id = c.id and state in ('approval', 'preparing');
  return jsonb_build_object('batch_id', b.id, 'batch_no', v_no, 'repeat', false, 'status', 'prepared', 'messages',
    (select jsonb_agg(jsonb_build_object('customer_id', m.contact_id, 'phone_number', m.phone_e164, 'message', m.body) order by m.created_at)
     from public.nrr_sms_messages m where m.batch_id = b.id));
end;
$$;

create or replace function nrr_private.run_due_jobs(p_now timestamptz default now()) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare s public.nrr_job_schedules; out jsonb := '[]';
begin
  -- (Pre-pilot correction) The emergency stop for scheduled jobs (or All) skips every scheduled run.
  if nrr_private.integration_paused('scheduled_jobs') then return jsonb_build_object('at', p_now, 'runs', '[]'::jsonb, 'skipped', 'paused'); end if;
  for s in select * from public.nrr_job_schedules order by job loop
    if nrr_private.job_is_due(s, p_now) then
      out := out || jsonb_build_array(nrr_private.run_job(s.job, 'schedule', p_now));
    end if;
  end loop;
  return jsonb_build_object('at', p_now, 'runs', out);
end;
$$;

