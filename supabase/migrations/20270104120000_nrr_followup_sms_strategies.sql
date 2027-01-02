-- =============================================================================
-- Follow-up strategies: email only, SMS only, and email then SMS (January 2027).
--
-- Builds on 20270103120000 (own-sequence cooldowns, timing from the original).
-- 1. Each step needs the customer's own permission for THAT channel. A customer
--    without SMS permission, a valid mobile or with an SMS suppression never
--    gets an SMS step; the sequence ends for them with the reason shown, and
--    nothing is sent in its place. Email likewise. (Temporary reasons, such as
--    another message's cooldown or a shared number, still hold and recheck.)
-- 2. An unsubscribe or SMS STOP (any new suppression) stops every remaining step
--    for that customer of that client at once, on both channels.
-- 3. SMS steps must identify the business and carry STOP opt-out wording before
--    the sequence can be approved (explained in the policy check).
-- 4. The audience review counts who can receive each channel, with reasons.
-- 5. Textbee delivery reports for follow-up texts are recorded on the attempt
--    (accepted by the gateway vs delivered to the handset).
-- 6. A step that was withdrawn before any provider call (held by a check, or a
--    provider allowance reached) can be attempted again once the reason clears;
--    a step given to a provider is still never retried. The scheduler claims
--    in bounded batches and reports what is left for its next run.
--
-- Unchanged: row-level security, grants, approvals, consent, complaints, safety,
-- appointments, campaign conflicts, emergency stops, quiet hours, frequency limits
-- and audit history. No existing rows are changed.
-- Rollback: supabase/rollbacks/20270104120000_nrr_followup_sms_strategies.rollback.sql
-- =============================================================================

insert into nrr_private.replaced_functions (migration, signature, definition)
select '20270104120000', p.oid::regprocedure::text, pg_get_functiondef(p.oid)
from pg_proc p where p.oid in (
  'nrr_private.followup_check(public.nrr_followup_enrolments, timestamptz)'::regprocedure,
  'nrr_private.followup_policy(uuid)'::regprocedure,
  'public.nrr_followup_audience(uuid)'::regprocedure,
  'public.nrr_followup_claim(uuid, integer, text, boolean)'::regprocedure,
  'public.nrr_followup_service_due(text, integer)'::regprocedure,
  'public.nrr_sms_record_delivery(text, jsonb)'::regprocedure,
  'nrr_private.followups_on_suppression()'::regprocedure)
on conflict (migration, signature) do nothing;

-- -----------------------------------------------------------------------------
-- 1. Attempts: handset delivery, and a retry only for steps never given to a provider
-- -----------------------------------------------------------------------------
alter table public.nrr_followup_attempts
  add column if not exists delivery_status text check (delivery_status is null or delivery_status in ('sent', 'delivered', 'failed', 'expired', 'rejected')),
  add column if not exists delivery_status_at timestamptz;
comment on column public.nrr_followup_attempts.delivery_status is
  'SMS only: the latest Textbee delivery report (sent by the phone, delivered to the handset, or failed). Null: accepted by the gateway, no report yet.';

-- One live attempt per step, ever. A withdrawn attempt never reached a provider (withdrawn only before the
-- provider call), so the step may be attempted again once its reason clears; anything sent or uncertain never is.
alter table public.nrr_followup_attempts drop constraint nrr_followup_attempts_enrolment_id_step_no_key;
create unique index nrr_followup_attempts_one_live_idx on public.nrr_followup_attempts (enrolment_id, step_no) where status <> 'withdrawn';
create index nrr_followup_attempts_provider_msg_idx on public.nrr_followup_attempts (provider_message_id) where provider_message_id is not null and channel = 'sms';

-- -----------------------------------------------------------------------------
-- 2. Channel permission, per customer (permanent reasons only; cooldowns are separate)
-- -----------------------------------------------------------------------------
/** Whether a customer may receive marketing by email and by SMS at all, with the reason when not. */
create function nrr_private.followup_channel_state(k public.nrr_contacts) returns jsonb
language sql stable security definer set search_path = '' as $$
  with n as (select nrr_private.contact_sms_number(k.mobile_e164, k.phone) num),
  r as (
    select
      case when k.email is null then 'no email address'
           when coalesce(k.opt_out_exercised, false) then 'opted out of email'
           when exists (select 1 from public.nrr_contact_suppressions x where x.client_id = k.client_id and x.lifted_at is null and x.channel in ('email', 'all') and x.email = lower(k.email))
             then 'email suppressed (unsubscribed or blocked)'
           when k.eligibility_status is distinct from 'verified_eligible' then 'no recorded email marketing permission' end email_reason,
      case when n.num is null then 'no valid mobile number'
           when exists (select 1 from public.nrr_contact_suppressions x where x.client_id = k.client_id and x.lifted_at is null
                          and ((x.channel in ('sms', 'all') and x.phone_e164 = n.num) or (x.channel = 'all' and x.email = lower(k.email))))
             then 'SMS suppressed (STOP or blocked)'
           when k.sms_eligibility_status is distinct from 'verified_eligible' then 'no recorded SMS marketing permission' end sms_reason
    from n)
  select jsonb_build_object('email_ok', r.email_reason is null, 'email_reason', r.email_reason, 'sms_ok', r.sms_reason is null, 'sms_reason', r.sms_reason) from r;
$$;
revoke all on function nrr_private.followup_channel_state(public.nrr_contacts) from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 3. An unsubscribe or STOP stops every remaining step for that customer (this client only; existing trigger)
-- -----------------------------------------------------------------------------
-- Replaces the earlier trigger function (which matched the mobile field only and gave no channel).
create or replace function nrr_private.followups_on_suppression() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.lifted_at is not null then return null; end if;
  update public.nrr_followup_enrolments e set status = 'stopped', updated_at = now(),
    stop_reason = case new.channel when 'sms' then 'Opted out by SMS (STOP or SMS suppression): no further follow-ups'
                                   when 'email' then 'Opted out of email (unsubscribe or email suppression): no further follow-ups'
                                   else 'Opted out (all channels): no further follow-ups' end
  from public.nrr_contacts k
  where e.client_id = new.client_id and k.id = e.contact_id and k.client_id = new.client_id and e.status in ('pending', 'due', 'held')
    and ((new.channel in ('email', 'all') and new.email is not null and lower(k.email) = new.email)
      or (new.channel in ('sms', 'all') and new.phone_e164 is not null and nrr_private.contact_sms_number(k.mobile_e164, k.phone) = new.phone_e164));
  return null;
end;
$$;
revoke all on function nrr_private.followups_on_suppression() from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 4. Replaced functions
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION nrr_private.followup_check(e nrr_followup_enrolments, p_now timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare s public.nrr_followup_sequences; st public.nrr_followup_steps; k public.nrr_contacts; p record; v_origin jsonb; v_hour int; v_conv public.nrr_conversations; v_ch jsonb;
begin
  select * into s from public.nrr_followup_sequences where id = e.sequence_id;
  select * into st from public.nrr_followup_steps where sequence_id = s.id and step_no = e.next_step;
  select * into k from public.nrr_contacts where id = e.contact_id;
  v_origin := nrr_private.followup_origin_state(s);
  if st.step_no is null then return jsonb_build_object('action', 'complete', 'reason', 'No more steps'); end if;
  -- Already finished for this customer (a reply, unsubscribe or cancellation recorded first): never sent again.
  if e.status in ('stopped', 'expired', 'completed') then return jsonb_build_object('action', 'stop', 'reason', coalesce(e.stop_reason, 'Follow-ups finished for this customer')); end if;
  if nrr_private.integration_paused('followups') then return jsonb_build_object('action', 'wait', 'reason', 'Follow-ups are paused (emergency stop)'); end if;
  if s.status <> 'active' then return jsonb_build_object('action', 'wait', 'reason', format('Sequence is %s', s.status)); end if;
  if not (v_origin ->> 'ok')::boolean then return jsonb_build_object('action', 'hold', 'reason', v_origin ->> 'reason'); end if;
  if p_now > (v_origin ->> 'sent_at')::timestamptz + make_interval(days => (s.settings ->> 'expiry_days')::int) then
    return jsonb_build_object('action', 'expire', 'reason', 'Sequence window expired');
  end if;
  -- A genuine response on either channel stops; an uncertain one holds.
  if exists (select 1 from public.nrr_replies x where x.client_id = e.client_id and x.contact_id = e.contact_id and coalesce(x.received_at, x.created_at) >= (v_origin ->> 'sent_at')::timestamptz
             and coalesce(x.classification, '') not in ('unclear', 'manual_review_required')) then
    return jsonb_build_object('action', 'stop', 'reason', 'Customer responded');
  end if;
  if exists (select 1 from public.nrr_replies x where x.client_id = e.client_id and x.contact_id = e.contact_id and coalesce(x.received_at, x.created_at) >= (v_origin ->> 'sent_at')::timestamptz) then
    return jsonb_build_object('action', 'hold', 'reason', 'Uncertain reply: a person must review it');
  end if;
  if k.followups_stopped then return jsonb_build_object('action', 'stop', 'reason', 'Follow-ups stopped for this customer'); end if;
  if exists (select 1 from public.nrr_handovers h join public.nrr_conversations c on c.id = h.conversation_id
             where c.client_id = e.client_id and c.contact_id = e.contact_id and h.status not in ('draft', 'cancelled')) then
    return jsonb_build_object('action', 'stop', 'reason', 'Already handed over');
  end if;
  -- Coordinate with direct replies: an open or recent one-to-one reply pauses the sequence for this customer.
  select * into v_conv from public.nrr_conversations where client_id = e.client_id and contact_id = e.contact_id;
  if v_conv.id is not null and (exists (select 1 from public.nrr_reply_drafts d where d.conversation_id = v_conv.id and d.status in ('approved', 'queued', 'accepted', 'uncertain'))
     or v_conv.last_outbound_at > p_now - interval '72 hours') then
    return jsonb_build_object('action', 'hold', 'reason', 'A direct reply is in progress or was sent recently');
  end if;
  -- The step's own channel needs the customer's own permission for it: email permission never implies SMS
  -- permission (or the reverse). Without it this step isn't sent and nothing is sent in its place.
  v_ch := nrr_private.followup_channel_state(k);
  if not (v_ch ->> (st.channel || '_ok'))::boolean then
    return jsonb_build_object('action', 'stop', 'reason', format('Not eligible for %s (%s): the %s step isn''t sent, and nothing is sent in its place',
      case st.channel when 'sms' then 'SMS' else 'email' end, v_ch ->> (st.channel || '_reason'), case st.channel when 'sms' then 'SMS' else 'email' end));
  end if;
  if st.channel = 'sms' and nrr_private.phone_on_hold(k.mobile_e164) then return jsonb_build_object('action', 'hold', 'reason', 'Number on hold (shared number)'); end if;
  select * into p from nrr_private.contact_protections(e.client_id, e.contact_id, coalesce(s.origin_campaign_id, s.origin_sms_campaign_id), s.id);
  if p.blocked then
    return jsonb_build_object('action', case when exists (select 1 from jsonb_array_elements(p.reasons) x where x ->> 'code' in ('not_eligible', 'unresolved_complaint', 'safety', 'declined_recently'))
                                          then 'stop' else 'hold' end,
      'reason', 'Contact protection: ' || (select string_agg(x ->> 'code', ', ') from jsonb_array_elements(p.reasons) x where x ->> 'level' = 'block'));
  end if;
  if (st.channel = 'email' and not p.email_ok) or (st.channel = 'sms' and not p.sms_ok) then
    return jsonb_build_object('action', 'hold', 'reason', format('Not currently allowed by %s (cooldown or eligibility)', st.channel));
  end if;
  if exists (select 1 from public.nrr_followup_attempts a where a.enrolment_id = e.id and a.step_no <> e.next_step and a.claimed_at > p_now - make_interval(hours => (s.settings ->> 'min_gap_hours')::int)) then
    return jsonb_build_object('action', 'hold', 'reason', 'Too soon after the previous follow-up');
  end if;
  v_hour := extract(hour from p_now at time zone 'Europe/London')::int;
  if (case when (s.settings ->> 'quiet_start_hour')::int > (s.settings ->> 'quiet_end_hour')::int
           then v_hour >= (s.settings ->> 'quiet_start_hour')::int or v_hour < (s.settings ->> 'quiet_end_hour')::int
           else v_hour >= (s.settings ->> 'quiet_start_hour')::int and v_hour < (s.settings ->> 'quiet_end_hour')::int end) then
    return jsonb_build_object('action', 'wait', 'reason', 'UK quiet hours');
  end if;
  return null;
end;
$function$;

CREATE OR REPLACE FUNCTION nrr_private.followup_policy(p_sequence uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare s public.nrr_followup_sequences; cfg public.nrr_intel_settings; st record; v_off int := 0; v_offs int[] := '{}'; v_prev int := 0;
  n30 int; n90 int; v_probs text[] := '{}'; v_timing text; v_business text;
begin
  select * into s from public.nrr_followup_sequences where id = p_sequence;
  cfg := nrr_private.intel_settings(s.client_id);
  v_timing := coalesce(s.settings ->> 'timing', 'after_previous');
  select business_name into v_business from public.nrr_clients where id = s.client_id;
  for st in select step_no, delay_days, channel, body from public.nrr_followup_steps where sequence_id = s.id order by step_no loop
    -- A text must say who it is from and how to opt out (the inbound STOP handling suppresses the number).
    if st.channel = 'sms' and st.body !~* '\mstop\M' then
      v_probs := v_probs || format('Step %s (SMS) has no opt-out wording. Add "Reply STOP to opt out".', st.step_no);
    end if;
    if st.channel = 'sms' and st.body !~ '\{\{?\s*business_name\s*\}?\}' and (coalesce(btrim(v_business), '') = '' or strpos(lower(st.body), lower(btrim(v_business))) = 0) then
      v_probs := v_probs || format('Step %s (SMS) doesn''t say who it is from. Include {{business_name}} or "%s".', st.step_no, coalesce(v_business, 'the business name'));
    end if;
    v_off := case when v_timing = 'from_original' then st.delay_days else v_off + st.delay_days end;
    if v_timing = 'from_original' and st.step_no > 1 and st.delay_days <= v_prev then
      v_probs := v_probs || format('Step %s is due on day %s, not after step %s (day %s). Each step must come later than the one before.', st.step_no, st.delay_days, st.step_no - 1, v_prev);
    end if;
    if v_off >= (s.settings ->> 'expiry_days')::int then
      v_probs := v_probs || format('Step %s is due on day %s, but the sequence stops on day %s. Shorten the timing or extend "Stop after".', st.step_no, v_off, s.settings ->> 'expiry_days');
    end if;
    v_offs := v_offs || v_off; v_prev := st.delay_days;
  end loop;
  n30 := 1 + (select count(*) from unnest(v_offs) o where o < 30);
  n90 := 1 + (select count(*) from unnest(v_offs) o where o < 90);
  if cfg.max_contacts_30_days is not null and n30 > cfg.max_contacts_30_days then
    v_probs := v_probs || format('The client''s contact policy allows at most %s messages to a customer in 30 days, and this sequence sends %s (the original plus %s follow-up%s). Remove a step, or change the client''s policy first.',
      cfg.max_contacts_30_days, n30, n30 - 1, case when n30 - 1 = 1 then '' else 's' end);
  end if;
  if cfg.max_contacts_90_days is not null and n90 > cfg.max_contacts_90_days then
    v_probs := v_probs || format('The client''s contact policy allows at most %s messages to a customer in 90 days, and this sequence sends %s. Remove a step, or change the client''s policy first.', cfg.max_contacts_90_days, n90);
  end if;
  return jsonb_build_object('ok', cardinality(v_probs) = 0, 'problems', to_jsonb(v_probs), 'timing', v_timing, 'step_days', to_jsonb(v_offs),
    'messages_30_days', n30, 'max_30_days', cfg.max_contacts_30_days, 'messages_90_days', n90, 'max_90_days', cfg.max_contacts_90_days,
    'email_cooldown_days', cfg.email_cooldown_days, 'sms_cooldown_days', cfg.sms_cooldown_days, 'cross_channel_cooldown_days', cfg.cross_channel_cooldown_days);
end;
$function$;

CREATE OR REPLACE FUNCTION public.nrr_followup_audience(p_sequence_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare s public.nrr_followup_sequences; v_ch jsonb;
begin
  select * into s from public.nrr_followup_sequences where id = p_sequence_id;
  if s.id is null or not nrr_private.can_view_client(s.client_id) then raise exception 'Sequence not found' using errcode = 'P0002'; end if;
  -- Eligible customers by channel permission: a step on a channel they can't receive isn't sent (and isn't replaced).
  if s.id is not null and nrr_private.can_view_client(s.client_id) then
    with c as (select nrr_private.followup_channel_state(k) st from nrr_private.followup_audience(s.id) a join public.nrr_contacts k on k.id = a.contact_id where a.eligible)
    select jsonb_build_object('email_ok', (select count(*) from c where (c.st ->> 'email_ok')::boolean), 'sms_ok', (select count(*) from c where (c.st ->> 'sms_ok')::boolean),
      'email_reasons', coalesce((select jsonb_object_agg(r, n) from (select c.st ->> 'email_reason' r, count(*) n from c where c.st ->> 'email_reason' is not null group by 1) y), '{}'::jsonb),
      'sms_reasons', coalesce((select jsonb_object_agg(r, n) from (select c.st ->> 'sms_reason' r, count(*) n from c where c.st ->> 'sms_reason' is not null group by 1) y), '{}'::jsonb))
    into v_ch;
  end if;
  return jsonb_build_object(
    'origin', nrr_private.followup_origin_state(s),
    'eligible', (select count(*) from nrr_private.followup_audience(s.id) a where a.eligible),
    'excluded', (select count(*) from nrr_private.followup_audience(s.id) a where not a.eligible),
    'reasons', coalesce((select jsonb_object_agg(reason, n) from (select reason, count(*) n from nrr_private.followup_audience(s.id) a where not a.eligible group by reason) x), '{}'),
    -- Eligible and enrolled, but waiting for another message's cooldown to end.
    'held', (select count(*) from nrr_private.followup_audience(s.id) a where a.eligible and a.reason is not null),
    'policy', nrr_private.followup_policy(s.id),
    'channels', v_ch,
    'rows', coalesce((select jsonb_agg(jsonb_build_object('contact_id', a.contact_id, 'eligible', a.eligible, 'reason', a.reason)) from (select * from nrr_private.followup_audience(s.id) limit 200) a), '[]'));
end;
$function$;

CREATE OR REPLACE FUNCTION public.nrr_followup_claim(p_enrolment_id uuid, p_step_no integer, p_claim_key text, p_simulate boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare e public.nrr_followup_enrolments; s public.nrr_followup_sequences; st public.nrr_followup_steps; chk jsonb; a public.nrr_followup_attempts; v_next public.nrr_followup_steps;
  v_conv uuid; v_live boolean;
begin
  if coalesce(p_claim_key, '') !~ '^[A-Za-z0-9_-]{8,100}$' then raise exception 'Missing claim key' using errcode = '22023'; end if;
  select * into a from public.nrr_followup_attempts where claim_key = p_claim_key;
  if a.id is not null then return jsonb_build_object('status', a.status, 'attempt_id', a.id, 'duplicate', true); end if;
  select * into e from public.nrr_followup_enrolments where id = p_enrolment_id for update;
  if e.id is null or not nrr_private.can_view_client(e.client_id) then raise exception 'Enrolment not found' using errcode = 'P0002'; end if;
  if not nrr_private.can_manage_client(e.client_id) then raise exception 'Not permitted' using errcode = '42501'; end if;
  select * into s from public.nrr_followup_sequences where id = e.sequence_id for share;
  if s.status <> 'active' or s.approved_version is distinct from s.version then raise exception 'The sequence is not active and approved' using errcode = 'P0001'; end if;
  if e.next_step <> p_step_no then raise exception 'That step is not the next one for this customer' using errcode = 'P0001', detail = 'stale'; end if;
  if e.status not in ('due', 'pending', 'held') or e.next_due_at > now() then raise exception 'This step is not due' using errcode = 'P0001'; end if;
  if exists (select 1 from public.nrr_followup_attempts x where x.enrolment_id = e.id and x.step_no = p_step_no and x.status <> 'withdrawn') then
    raise exception 'This step was already attempted; it is never retried automatically' using errcode = 'P0001', detail = 'duplicate';
  end if;
  -- Immediately-before-dispatch recheck (the same rules as evaluation).
  chk := nrr_private.followup_check(e, now());
  if chk is not null then
    update public.nrr_followup_enrolments set status = case chk ->> 'action' when 'stop' then 'stopped' when 'expire' then 'expired' when 'complete' then 'completed'
        when 'wait' then 'pending' else 'held' end,
      stop_reason = case when chk ->> 'action' in ('stop', 'expire', 'complete') then chk ->> 'reason' end,
      held_reason = case when chk ->> 'action' = 'hold' then chk ->> 'reason' end, updated_at = now() where id = e.id;
    return jsonb_build_object('status', 'not_sent', 'reason', chk ->> 'reason', 'action', chk ->> 'action');
  end if;
  select dispatch_enabled into v_live from nrr_private.followup_config where id = 1;
  if not coalesce(p_simulate, true) and not v_live then raise exception 'Follow-up dispatch is not enabled. Use simulation.' using errcode = 'P0001', detail = 'disabled'; end if;
  if not coalesce(p_simulate, true) and s.mode = 'auto' and not (select auto_mode_enabled from nrr_private.followup_config where id = 1) then
    raise exception 'Automatic mode is not enabled' using errcode = 'P0001', detail = 'disabled';
  end if;
  select * into st from public.nrr_followup_steps where sequence_id = s.id and step_no = p_step_no;
  insert into public.nrr_followup_attempts (enrolment_id, sequence_id, client_id, contact_id, step_no, channel, claim_key, status, checks, claimed_by, outcome_at)
  values (e.id, s.id, e.client_id, e.contact_id, p_step_no, st.channel, p_claim_key, case when coalesce(p_simulate, true) then 'simulated' else 'claimed' end,
    jsonb_build_object('rechecked_at', now(), 'device', case when st.channel = 'sms' then 'simulated check' end), auth.uid(),
    case when coalesce(p_simulate, true) then now() end)
  returning * into a;
  if not coalesce(p_simulate, true) then
    -- Live: the step is held by this claim until the dispatcher records the provider's answer. A customer held earlier
    -- whose hold has now cleared is due again (so the provider's answer moves them on; a hold recorded during dispatch is kept).
    update public.nrr_followup_enrolments set status = 'due', held_reason = null, updated_at = now() where id = e.id and status = 'held';
    return jsonb_build_object('status', a.status, 'attempt_id', a.id, 'duplicate', false, 'channel', st.channel);
  end if;
  select * into v_next from public.nrr_followup_steps where sequence_id = s.id and step_no = p_step_no + 1;
  update public.nrr_followup_enrolments set next_step = p_step_no + 1,
    status = case when v_next.step_no is null then 'completed' else 'pending' end,
    next_due_at = case when v_next.step_no is not null then nrr_private.followup_step_due(s, p_step_no + 1, now()) end,
    stop_reason = case when v_next.step_no is null then 'All steps attempted' end, held_reason = null, updated_at = now() where id = e.id;
  select id into v_conv from public.nrr_conversations where client_id = e.client_id and contact_id = e.contact_id;
  if v_conv is not null then
    insert into public.nrr_conversation_messages (conversation_id, client_id, direction, channel, kind, source_kind, source_id, subject, body_text, status, occurred_at)
    values (v_conv, e.client_id, 'outbound', st.channel, 'followup', 'followup_attempt', a.id::text, st.subject, st.body, case when a.status = 'simulated' then 'simulated' else 'queued' end, now());
    perform nrr_private.conversation_refresh(v_conv);
  end if;
  return jsonb_build_object('status', a.status, 'attempt_id', a.id, 'duplicate', false, 'channel', st.channel);
end;
$function$;

CREATE OR REPLACE FUNCTION public.nrr_followup_service_due(p_secret text, p_limit integer DEFAULT 50)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare cfg nrr_private.followup_config; e public.nrr_followup_enrolments; chk jsonb; out jsonb := '[]'; a uuid; st public.nrr_followup_steps;
begin
  perform nrr_private.check_integration_secret(p_secret);
  select * into cfg from nrr_private.followup_config where id = 1;
  if not cfg.dispatch_enabled or not cfg.auto_mode_enabled or nrr_private.integration_paused('followups') then
    return jsonb_build_object('claimed', '[]'::jsonb, 'reason', 'disabled');
  end if;
  for e in select en.* from public.nrr_followup_enrolments en join public.nrr_followup_sequences s on s.id = en.sequence_id
           where s.status = 'active' and s.mode = 'auto' and s.approved_version = s.version and en.status in ('pending', 'due', 'held') and en.next_due_at <= now()
             -- A person must clear these first (the customer's facts, or a provider answer to reconcile).
             and not (en.status = 'held' and coalesce(en.held_reason, '') ~ '^(Needs personalisation review|Not sent: Needs personalisation review|Dispatch failed|Outcome uncertain|Uncertain reply|Sequence edited)')
             and not exists (select 1 from public.nrr_followup_attempts x where x.enrolment_id = en.id and x.step_no = en.next_step and x.status <> 'withdrawn')
           -- Held customers are rechecked after everyone else; the scan is wider than the batch so they never crowd it out.
           order by (en.status = 'held'), en.next_due_at limit 500 for update of en skip locked loop
    exit when jsonb_array_length(out) >= least(greatest(p_limit, 1), 200);
    chk := nrr_private.followup_check(e, now());
    if chk is not null then
      update public.nrr_followup_enrolments set status = case chk ->> 'action' when 'stop' then 'stopped' when 'expire' then 'expired' when 'complete' then 'completed' when 'wait' then 'pending' else 'held' end,
        stop_reason = case when chk ->> 'action' in ('stop', 'expire', 'complete') then chk ->> 'reason' end, held_reason = case when chk ->> 'action' = 'hold' then chk ->> 'reason' end, updated_at = now()
      where id = e.id;
      continue;
    end if;
    select * into st from public.nrr_followup_steps where sequence_id = e.sequence_id and step_no = e.next_step;
    insert into public.nrr_followup_attempts (enrolment_id, sequence_id, client_id, contact_id, step_no, channel, claim_key, status, checks)
    values (e.id, e.sequence_id, e.client_id, e.contact_id, e.next_step, st.channel, 'svc-' || replace(gen_random_uuid()::text, '-', ''), 'claimed', jsonb_build_object('claimed_by', 'service', 'at', now()))
    returning id into a;
    -- A customer held earlier whose hold has cleared: due again (a hold recorded during dispatch is then kept).
    update public.nrr_followup_enrolments set status = 'due', held_reason = null, updated_at = now() where id = e.id and status = 'held';
    out := out || jsonb_build_array(a);
  end loop;
  return jsonb_build_object('claimed', out);
end;
$function$;

CREATE OR REPLACE FUNCTION public.nrr_sms_record_delivery(p_secret text, p_event jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare m public.nrr_sms_messages; v_status text := p_event ->> 'status'; v_key text := p_event ->> 'event_key'; v_applied boolean := false; fa public.nrr_followup_attempts;
begin
  perform nrr_private.check_sms_secret(p_secret);
  if v_key is null or length(v_key) < 8 or nrr_private.sms_status_rank(v_status) < 0 or (p_event ->> 'occurred_at') is null then
    raise exception 'Invalid delivery event' using errcode = '22023';
  end if;
  if exists (select 1 from public.nrr_sms_delivery_events where event_key = v_key) then return jsonb_build_object('status', 'duplicate'); end if;
  select * into m from public.nrr_sms_messages
  where (p_event ? 'provider_message_id' and provider_message_id = p_event ->> 'provider_message_id')
     or (p_event ? 'message_id' and id::text = p_event ->> 'message_id')
  limit 1 for update;
  if m.id is not null and nrr_private.sms_status_rank(m.status) < 10
     and nrr_private.sms_status_rank(v_status) > nrr_private.sms_status_rank(m.status) then
    update public.nrr_sms_messages set status = v_status, status_at = now(),
      provider_message_id = coalesce(provider_message_id, p_event ->> 'provider_message_id') where id = m.id;
    v_applied := true;
  end if;
  -- A follow-up text sent one at a time: recorded on its attempt (gateway acceptance stays the attempt's outcome).
  if m.id is null and coalesce(p_event ->> 'provider_message_id', '') <> '' then
    select * into fa from public.nrr_followup_attempts where channel = 'sms' and provider_message_id = p_event ->> 'provider_message_id' limit 1 for update;
    if fa.id is not null then
      if v_status in ('sent', 'delivered', 'failed', 'expired', 'rejected')
         and (fa.delivery_status is null or (fa.delivery_status = 'sent' and v_status <> 'sent')) then
        update public.nrr_followup_attempts set delivery_status = v_status, delivery_status_at = (p_event ->> 'occurred_at')::timestamptz where id = fa.id;
        v_applied := true;
      end if;
      insert into public.nrr_sms_delivery_events (event_key, message_id, client_id, status, occurred_at, applied)
      values (v_key, null, fa.client_id, v_status, (p_event ->> 'occurred_at')::timestamptz, v_applied);
      return jsonb_build_object('status', case when v_applied then 'applied_followup' else 'ignored_out_of_order' end);
    end if;
  end if;
  insert into public.nrr_sms_delivery_events (event_key, message_id, client_id, status, occurred_at, applied)
  values (v_key, m.id, m.client_id, v_status, (p_event ->> 'occurred_at')::timestamptz, v_applied);
  return jsonb_build_object('status', case when m.id is null then 'unknown_message' when v_applied then 'applied' else 'ignored_out_of_order' end);
end;
$function$;

-- -----------------------------------------------------------------------------
-- 5. What the scheduler left for its next run (automatic mode)
-- -----------------------------------------------------------------------------
/** Due steps not yet claimed, and claimed steps not yet given to a provider: nothing is dropped, it waits for the next run. */
create function public.nrr_followup_service_backlog(p_secret text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform nrr_private.check_integration_secret(p_secret);
  return jsonb_build_object(
    'due_unclaimed', (select count(*) from public.nrr_followup_enrolments en join public.nrr_followup_sequences s on s.id = en.sequence_id
       where s.status = 'active' and s.mode = 'auto' and s.approved_version = s.version and en.status in ('pending', 'due') and en.next_due_at <= now()
         and not exists (select 1 from public.nrr_followup_attempts x where x.enrolment_id = en.id and x.step_no = en.next_step and x.status <> 'withdrawn')),
    'claimed_waiting', (select count(*) from public.nrr_followup_attempts where status = 'claimed' and dispatch_started_at is null));
end;
$$;
revoke all on function public.nrr_followup_service_backlog(text) from public, anon, authenticated;
grant execute on function public.nrr_followup_service_backlog(text) to service_role;
-- Reporting only: open to the server adapters' role exactly when the scheduler's own function already is (activated), never otherwise.
do $g$ begin
  if has_function_privilege('anon', 'public.nrr_followup_service_due(text, int)', 'execute') then
    grant execute on function public.nrr_followup_service_backlog(text) to anon;
  end if;
end $g$;

-- -----------------------------------------------------------------------------
-- 6. Manual or automatic mode, chosen before approval (the scheduler only ever sends automatic sequences)
-- -----------------------------------------------------------------------------
/** Change a draft's mode. The mode is part of the approval fingerprint, so any earlier review is stale and it must be approved again. */
create function public.nrr_followup_set_mode(p_sequence_id uuid, p_mode text) returns public.nrr_followup_sequences
language plpgsql volatile security definer set search_path = '' as $$
declare s public.nrr_followup_sequences;
begin
  select * into s from public.nrr_followup_sequences where id = p_sequence_id for update;
  if s.id is null or not nrr_private.can_view_client(s.client_id) then raise exception 'Sequence not found' using errcode = 'P0002'; end if;
  if not nrr_private.can_manage_client(s.client_id) then raise exception 'Not permitted' using errcode = '42501'; end if;
  if p_mode not in ('manual', 'auto') then raise exception 'Mode is manual or auto' using errcode = '22023'; end if;
  if s.mode = p_mode then return s; end if;
  if s.status <> 'draft' then raise exception 'Only a draft''s mode can change (pause and edit it first; it must then be approved again)' using errcode = 'P0001'; end if;
  update public.nrr_followup_sequences set mode = p_mode, version = version + 1, updated_at = now() where id = s.id returning * into s;
  perform nrr_private.audit(s.client_id, 'followup_sequence', s.id::text, 'followup_mode', format('Follow-up "%s" set to %s mode (needs approval).', s.name, case p_mode when 'auto' then 'automatic' else 'manual' end), '{}'::jsonb);
  return s;
end;
$$;
revoke all on function public.nrr_followup_set_mode(uuid, text) from public, anon;
grant execute on function public.nrr_followup_set_mode(uuid, text) to authenticated;
