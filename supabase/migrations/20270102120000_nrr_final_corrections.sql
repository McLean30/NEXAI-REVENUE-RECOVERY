-- =============================================================================
-- Final production corrections (commissioning, January 2027). Bug fixes only.
--
-- 1. Individually personalised campaign emails.
--    - A recipient claimed by a batch that was interrupted (server timeout,
--      closed tab) stayed "claimed" for ever: never resent, but never shown as
--      needing a check either. After 15 minutes such a recipient becomes
--      "uncertain" (it may or may not have been sent); the owner checks Brevo's
--      logs and reconciles it. It is never sent again automatically.
--    - The campaign's own status never changed, however many emails were sent:
--      it stayed a "draft", so reports, quotation recovery and the campaign list
--      didn't know it had gone out. Once every recipient has an outcome, the
--      campaign becomes "sent" (at least one accepted or reconciled as sent,
--      sent_at = the first) or "uncertain" (none sent, some uncertain). The
--      existing send_status triggers then do what they do for Brevo campaigns.
--      Follow-ups still count a personalised campaign from its first accepted
--      email, exactly as before (unchanged).
--    - finish/reconcile lock the campaign before the recipient, in the same
--      order as claim, so two batches can never deadlock.
-- 2. Personalisation: the "completed service" context carries the next service
--    due date when it is RECORDED (the customer's next service due for that same
--    service) or can be worked out from the client's own catalogue interval for
--    that service and the recorded service date. Nothing is assumed: no
--    interval or no date means no due date, and a message that needs one is held.
-- 3. Reply routing for every client: one secret-gated lookup gives the server
--    the client's single active reply mailbox, its route token and the
--    campaign's reply reference, so replies and follow-up emails carry the
--    client's tagged Reply-To (no per-client mapping in Make).
--
-- Unchanged: row-level security, approvals, suppressions, consent checks,
-- cooldowns, emergency stops, duplicate protection and audit history.
-- No table or row is changed by this migration itself.
-- Rollback: supabase/rollbacks/20270102120000_nrr_final_corrections.rollback.sql
-- =============================================================================

insert into nrr_private.replaced_functions (migration, signature, definition)
select '20270102120000', p.oid::regprocedure::text, pg_get_functiondef(p.oid)
from pg_proc p where p.oid in (
  'nrr_private.personalisation_context(uuid, text)'::regprocedure,
  'public.nrr_personal_email_claim(uuid, text, integer)'::regprocedure,
  'public.nrr_personal_email_finish(uuid, text, text, text, text, text)'::regprocedure,
  'public.nrr_personal_email_reconcile(uuid, text, text)'::regprocedure)
on conflict (migration, signature) do nothing;

-- -----------------------------------------------------------------------------
-- 1. Individually personalised campaign emails
-- -----------------------------------------------------------------------------
-- A campaign's send status was only possible for a Brevo live draft. An approved
-- individually personalised campaign may now be "sent" or "uncertain" too.
alter table public.nrr_campaigns drop constraint nrr_campaigns_send_complete;
alter table public.nrr_campaigns add constraint nrr_campaigns_send_complete check (send_status is null or (live_draft and send_requested_at is not null)
  or (delivery_mode = 'individual_personalised' and individual_approved_at is not null and send_status in ('sent', 'uncertain')));

/** The campaign's status once every recipient has an outcome (caller holds the campaign lock). */
create function nrr_private.personal_email_settle(p_campaign_id uuid) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare c public.nrr_campaigns; n_open int; n_sent int; n_unc int; v_first timestamptz;
begin
  select * into c from public.nrr_campaigns where id = p_campaign_id;
  if c.id is null or c.delivery_mode <> 'individual_personalised' or c.send_status = 'sent' then return c.send_status; end if;
  select count(*) filter (where status in ('approved', 'claimed')), count(*) filter (where status in ('accepted', 'reconciled_sent')),
         count(*) filter (where status = 'uncertain'), min(finished_at) filter (where status in ('accepted', 'reconciled_sent'))
    into n_open, n_sent, n_unc, v_first
  from public.nrr_campaign_recipient_sends where campaign_id = c.id;
  if n_open > 0 then return c.send_status; end if;
  if n_sent > 0 then
    -- recipient_count = emails actually sent (reports add it up as "emails submitted").
    update public.nrr_campaigns set send_status = 'sent', sent_at = coalesce(v_first, now()), recipient_count = n_sent where id = c.id;
    perform nrr_private.audit(c.client_id, 'campaign', c.id::text, 'campaign_individual_sent',
      format('Individually personalised emails finished: %s sent%s.', n_sent, case when n_unc > 0 then format(', %s to check', n_unc) else '' end), '{}'::jsonb);
    return 'sent';
  elsif n_unc > 0 and c.send_status is distinct from 'uncertain' then
    update public.nrr_campaigns set send_status = 'uncertain' where id = c.id;
    return 'uncertain';
  elsif n_unc = 0 and c.send_status = 'uncertain' then
    -- Every uncertain email was confirmed NOT sent: nothing went, so the campaign is unsent again.
    update public.nrr_campaigns set send_status = null where id = c.id;
    return null;
  end if;
  -- Nobody was sent anything (all withdrawn or failed): the campaign stays as it was.
  return c.send_status;
end;
$$;

CREATE OR REPLACE FUNCTION public.nrr_personal_email_claim(p_campaign_id uuid, p_fingerprint text, p_limit integer DEFAULT 10)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET jit TO 'off'
AS $function$
declare c public.nrr_campaigns; v_ids uuid[]; v_out jsonb; v_stale int;
begin
  perform nrr_private.require_admin();
  if not (select enabled from nrr_private.personal_email_config where id = 1) then raise exception 'Individually personalised campaign emails are not enabled' using errcode = 'P0001', detail = 'disabled'; end if;
  if nrr_private.integration_paused('campaign_email') then raise exception 'Campaign email is paused (emergency stop)' using errcode = 'P0001', detail = 'paused'; end if;
  select * into c from public.nrr_campaigns where id = p_campaign_id for update;
  if c.id is null or c.delivery_mode <> 'individual_personalised' or c.individual_approved_at is null then raise exception 'Not approved for individual sending' using errcode = 'P0001'; end if;
  if c.individual_fingerprint is distinct from p_fingerprint then raise exception 'The campaign changed since approval. Review and approve again.' using errcode = 'P0001', detail = 'not_approved'; end if;
  -- An interrupted batch: its result was never recorded, so it may or may not have gone. Never resent.
  update public.nrr_campaign_recipient_sends set status = 'uncertain', finished_at = now(),
    error = 'The batch was interrupted before its result was recorded, so this email may or may not have been sent. Check Brevo''s transactional logs, then reconcile it.'
  where campaign_id = c.id and status = 'claimed' and claimed_at < now() - interval '15 minutes';
  get diagnostics v_stale = row_count;
  perform nrr_private.cap_lock(c.client_id);
  -- Withdraw anyone no longer in the final recipient set (opt-out, cooldown, reply, personalisation…).
  update public.nrr_campaign_recipient_sends s set status = 'withdrawn', error = 'No longer eligible at send time (eligibility, protections or personalisation changed).', finished_at = now()
  where s.campaign_id = c.id and s.status = 'approved'
    and not exists (select 1 from nrr_private.campaign_final_recipients(c.id) r where r.contact_id = s.contact_id);
  select array_agg(id) into v_ids from (select id from public.nrr_campaign_recipient_sends where campaign_id = c.id and status = 'approved'
    order by created_at, id limit least(greatest(coalesce(p_limit, 10), 1), 50) for update skip locked) z;
  if v_ids is null then
    perform nrr_private.personal_email_settle(c.id);
    return jsonb_build_object('claimed', '[]'::jsonb, 'interrupted', v_stale,
      'remaining', (select count(*) from public.nrr_campaign_recipient_sends where campaign_id = c.id and status in ('approved', 'claimed')));
  end if;
  update public.nrr_campaign_recipient_sends set status = 'claimed', claimed_at = now() where id = any (v_ids);
  select jsonb_agg(jsonb_build_object('send_id', s.id, 'request_id', s.request_id, 'contact_id', s.contact_id, 'email', s.email) order by s.created_at) into v_out
  from public.nrr_campaign_recipient_sends s where s.id = any (v_ids);
  return jsonb_build_object('claimed', v_out, 'client_id', c.client_id, 'basis', c.personalisation_basis, 'interrupted', v_stale);
end;
$function$;

CREATE OR REPLACE FUNCTION public.nrr_personal_email_finish(p_send_id uuid, p_outcome text, p_provider_message_id text, p_rendered_sha256 text, p_source_id text, p_error text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare s public.nrr_campaign_recipient_sends; v_campaign uuid; v_state text;
begin
  perform nrr_private.require_admin();
  if p_outcome not in ('accepted', 'failed', 'uncertain', 'withdrawn', 'released') then raise exception 'Unknown outcome' using errcode = '22023'; end if;
  -- Campaign first, then the recipient: the same order as the claim.
  select campaign_id into v_campaign from public.nrr_campaign_recipient_sends where id = p_send_id;
  if v_campaign is null then raise exception 'Unknown send' using errcode = 'P0002'; end if;
  perform 1 from public.nrr_campaigns where id = v_campaign for update;
  select * into s from public.nrr_campaign_recipient_sends where id = p_send_id for update;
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
  v_state := nrr_private.personal_email_settle(s.campaign_id);
  return jsonb_build_object('status', p_outcome, 'campaign_status', v_state);
end;
$function$;

CREATE OR REPLACE FUNCTION public.nrr_personal_email_reconcile(p_send_id uuid, p_result text, p_note text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare s public.nrr_campaign_recipient_sends; v_campaign uuid;
begin
  perform nrr_private.require_admin();
  if p_result not in ('sent', 'not_sent') or char_length(btrim(coalesce(p_note, ''))) < 5 then raise exception 'Choose sent or not sent and say how you checked' using errcode = '22023'; end if;
  select campaign_id into v_campaign from public.nrr_campaign_recipient_sends where id = p_send_id;
  if v_campaign is null then raise exception 'Unknown send' using errcode = 'P0002'; end if;
  perform 1 from public.nrr_campaigns where id = v_campaign for update;
  select * into s from public.nrr_campaign_recipient_sends where id = p_send_id for update;
  if s.status <> 'uncertain' then raise exception 'Only an uncertain email can be reconciled' using errcode = 'P0001'; end if;
  update public.nrr_campaign_recipient_sends set status = 'reconciled_' || p_result, error = left('Owner: ' || btrim(p_note), 500), finished_at = now() where id = s.id;
  if p_result = 'sent' then
    insert into public.nrr_contact_touches (client_id, contact_id, channel, source_kind, source_id, status) values (s.client_id, s.contact_id, 'email', 'email_campaign', s.campaign_id, 'sent') on conflict do nothing;
  end if;
  perform nrr_private.audit(s.client_id, 'campaign', s.campaign_id::text, 'campaign_individual_reconciled', format('Uncertain email reconciled as %s.', replace(p_result, '_', ' ')), '{}'::jsonb);
  -- An "uncertain" campaign becomes "sent" once any email is confirmed sent.
  perform nrr_private.personal_email_settle(s.campaign_id);
  return jsonb_build_object('status', 'reconciled_' || p_result);
end;
$function$;

-- -----------------------------------------------------------------------------
-- 2. Personalisation: next service due (recorded, or recorded date + catalogue interval)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION nrr_private.personalisation_context(p_contact uuid, p_basis text DEFAULT 'first_name'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare k public.nrr_contacts; v_business text; v_first text; v_hist jsonb; v_missing text[] := '{}'; v_reason text;
  q record; j record; v_due date; v_due_source text;
begin
  if p_basis is null or p_basis not in ('first_name', 'completed_service', 'quote') then raise exception 'Unknown personalisation basis' using errcode = '22023'; end if;
  select * into k from public.nrr_contacts where id = p_contact;
  if k.id is null then return jsonb_build_object('ok', false, 'missing', jsonb_build_array('no_customer'), 'reason', 'Customer not found.'); end if;
  select nullif(btrim(business_name), '') into v_business from public.nrr_clients where id = k.client_id;
  v_first := nrr_private.usable_first_name(k.first_name);
  if v_first is null then v_missing := v_missing || case when coalesce(btrim(k.first_name), '') = '' then 'no_first_name' else 'unusable_first_name' end; end if;
  if v_business is null then v_missing := v_missing || 'no_business_name'::text; end if;

  if p_basis = 'quote' then
    -- Only a quotation recorded for THIS customer of THIS client, never accepted work (that would be a job).
    select x.id, x.reference, nrr_private.usable_history_text(x.description) d, x.description raw, x.issued_on into q
    from public.nrr_quotations x
    where x.contact_id = k.id and x.client_id = k.client_id and x.status in ('outstanding', 'expired', 'lost')
    order by x.issued_on desc nulls last, x.created_at desc limit 1;
    if q.id is null then v_missing := v_missing || 'no_quote'::text;
    elsif q.d is null then v_missing := v_missing || 'quote_description_unusable'::text;
    else v_hist := jsonb_build_object('type', 'quote', 'description', q.d, 'date', q.issued_on, 'source_id', 'quotation:' || q.id, 'reference', q.reference); end if;
  elsif p_basis = 'completed_service' then
    -- Most reliable first: a completed job, then the customer record's last completed service, then imported purchase history.
    select x.id, nrr_private.usable_history_text(x.description) d, x.completed_on into j
    from public.nrr_jobs x
    where x.contact_id = k.id and x.client_id = k.client_id and x.stage in ('completed', 'invoiced', 'partially_paid', 'paid') and x.completed_on is not null
    order by x.completed_on desc limit 1;
    if j.id is not null and j.d is not null then
      v_hist := jsonb_build_object('type', 'completed_service', 'description', j.d, 'date', j.completed_on, 'source_id', 'job:' || j.id);
    elsif nrr_private.usable_history_text(k.last_completed_service) is not null then
      v_hist := jsonb_build_object('type', 'completed_service', 'description', nrr_private.usable_history_text(k.last_completed_service), 'date', k.last_service_date,
        'source_id', 'contact:' || k.id || ':last_completed_service');
    elsif nrr_private.usable_history_text(k.previous_service) is not null then
      v_hist := jsonb_build_object('type', 'completed_service', 'description', nrr_private.usable_history_text(k.previous_service), 'date', k.last_purchase_date,
        'source_id', 'contact:' || k.id || ':previous_service');
    elsif coalesce(btrim(k.last_completed_service), btrim(k.previous_service), '') <> '' then v_missing := v_missing || 'service_description_unusable'::text;
    else v_missing := v_missing || 'no_completed_service'::text; end if;
    -- Next service due for THAT service: the customer's recorded date (when the record's last service is the
    -- same service), otherwise the recorded service date plus the client's own approved catalogue interval.
    if v_hist is not null then
      if k.next_service_due is not null and nrr_private.service_text_match(k.last_completed_service, v_hist ->> 'description') then
        v_due := k.next_service_due; v_due_source := 'contact:' || k.id || ':next_service_due';
      elsif (v_hist ->> 'date') is not null then
        select ((v_hist ->> 'date')::date + make_interval(months => sc.repeat_interval_months))::date, 'catalogue:' || sc.id into v_due, v_due_source
        from public.nrr_service_catalogue sc
        where sc.client_id = k.client_id and sc.active and sc.approved_at is not null and sc.repeat_interval_months is not null
          and nrr_private.service_text_match(sc.name, v_hist ->> 'description')
        order by sc.repeat_interval_months, sc.id limit 1;
      end if;
      if v_due is not null then v_hist := v_hist || jsonb_build_object('next_due', v_due, 'next_due_source', v_due_source); end if;
    end if;
  end if;

  v_reason := case
    when 'no_first_name' = any (v_missing) then 'No first name on the customer record.'
    when 'unusable_first_name' = any (v_missing) then 'The first name doesn''t look like a real first name.'
    when 'no_business_name' = any (v_missing) then 'The client has no business name.'
    when 'no_quote' = any (v_missing) then 'No quotation is recorded for this customer.'
    when 'quote_description_unusable' = any (v_missing) then 'The quotation has no usable description (blank, or it contains a price, date or link).'
    when 'no_completed_service' = any (v_missing) then 'No completed service is recorded for this customer.'
    when 'service_description_unusable' = any (v_missing) then 'The service history can''t be used in a sentence (it contains a price, date or link).'
  end;
  return jsonb_build_object('ok', cardinality(v_missing) = 0, 'verified', cardinality(v_missing) = 0, 'missing', to_jsonb(v_missing), 'reason', v_reason,
    'client_id', k.client_id, 'customer_id', k.id, 'business_name', v_business, 'first_name', v_first, 'basis', p_basis,
    'history', v_hist, 'source_id', coalesce(v_hist ->> 'source_id', 'contact:' || k.id), 'checked_at', now());
end;
$function$;

-- -----------------------------------------------------------------------------
-- 3. Reply routing for every client (server only, integration secret)
-- -----------------------------------------------------------------------------
/**
 * The client's routing facts for an outgoing email: its ONE active reply
 * mailbox and route token, and the reply reference of the campaign (given, or
 * the campaign a follow-up sequence follows). Only the client's own campaign is
 * used; another client's campaign id is ignored.
 */
create function public.nrr_service_reply_routing(p_secret text, p_client_id uuid, p_campaign_id uuid default null, p_sequence_id uuid default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_campaign uuid := p_campaign_id; v_ref text; n int; mb public.nrr_reply_mailboxes;
begin
  perform nrr_private.check_integration_secret(p_secret);
  if p_client_id is null then raise exception 'Client required' using errcode = '22023'; end if;
  if v_campaign is null and p_sequence_id is not null then
    select origin_campaign_id into v_campaign from public.nrr_followup_sequences where id = p_sequence_id and client_id = p_client_id;
  end if;
  if v_campaign is not null then select reply_ref into v_ref from public.nrr_campaigns where id = v_campaign and client_id = p_client_id; end if;
  select count(*) into n from public.nrr_reply_mailboxes where client_id = p_client_id and status = 'active';
  if n = 0 then return jsonb_build_object('ok', false, 'reason', 'no_mailbox', 'reply_ref', v_ref); end if;
  if n > 1 then return jsonb_build_object('ok', false, 'reason', 'several_mailboxes', 'reply_ref', v_ref); end if;
  select * into mb from public.nrr_reply_mailboxes where client_id = p_client_id and status = 'active';
  return jsonb_build_object('ok', true, 'client_id', p_client_id, 'reply_address', lower(mb.reply_address), 'route_token', mb.route_token, 'reply_ref', v_ref);
end;
$$;

revoke all on function nrr_private.personal_email_settle(uuid) from public, anon, authenticated;
revoke all on function public.nrr_service_reply_routing(text, uuid, uuid, uuid) from public, anon, authenticated;
-- Same exposure as the other secret-gated service functions: only where they were activated.
do $$ begin
  if has_function_privilege('anon', 'public.nrr_reply_dispatch_begin(text, uuid, uuid, text)', 'execute') then
    grant execute on function public.nrr_service_reply_routing(text, uuid, uuid, uuid) to anon;
  end if;
end $$;
