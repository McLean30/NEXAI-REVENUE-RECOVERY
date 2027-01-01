-- =============================================================================
-- Follow-up corrections (January 2027). Bug fixes only.
--
-- 1. A follow-up sequence found no eligible customers right after its original
--    campaign was sent: the customer's "last emailed" date (set by that same
--    campaign) triggered the 14-day email cooldown and 3-day recent-contact
--    rule. The original campaign's own send and the sequence's own steps no
--    longer start a cooldown against that sequence. Every other message (other
--    campaigns, other sequences, imported contact dates) still does, and the
--    client's frequency limits now count the whole sequence, original included.
--    Applied identically at audience review, enrolment, evaluation, claim and
--    final dispatch (all use nrr_private.contact_protections with the sequence).
-- 2. New sequences time every step from the original send (Day 4, Day 8) rather
--    than from the previous step; existing sequences keep their timing. The
--    sequence must fit the client's contact policy before it can be approved
--    (explained, never overridden).
-- 3. Races: a reply, unsubscribe or stop recorded while a step was with the
--    provider is no longer undone when the provider's answer is recorded; a
--    finished enrolment is never sent to. A customer held by another message's
--    cooldown is enrolled and waits, and the scheduler rechecks them.
-- 4. Dispatch receives the client's registered sender (the server sends only
--    from it, after checking it in Brevo).
--
-- Unchanged: row-level security, grants, approvals, suppressions, consent,
-- complaints, safety, appointments, campaign conflicts, emergency stops,
-- quiet hours, duplicate protection and audit history. No rows are changed.
-- Rollback: supabase/rollbacks/20270103120000_nrr_followup_corrections.rollback.sql
-- =============================================================================

insert into nrr_private.replaced_functions (migration, signature, definition)
select '20270103120000', p.oid::regprocedure::text, pg_get_functiondef(p.oid)
from pg_proc p where p.oid in (
  'nrr_private.contact_protections(uuid, uuid, uuid)'::regprocedure,
  'nrr_private.followup_audience(uuid)'::regprocedure,
  'nrr_private.followup_check(public.nrr_followup_enrolments, timestamptz)'::regprocedure,
  'public.nrr_followup_audience(uuid)'::regprocedure,
  'public.nrr_followup_sequence_save(uuid, uuid, text, text, uuid, jsonb, jsonb)'::regprocedure,
  'public.nrr_followup_approve(uuid, integer, text, boolean)'::regprocedure,
  'public.nrr_followup_claim(uuid, integer, text, boolean)'::regprocedure,
  'public.nrr_followup_service_due(text, integer)'::regprocedure,
  'public.nrr_followup_dispatch_begin(text, uuid, text)'::regprocedure,
  'public.nrr_followup_dispatch_finish(text, uuid, text, text, text)'::regprocedure)
on conflict (migration, signature) do nothing;

-- -----------------------------------------------------------------------------
-- 1. Contact protections, with the follow-up sequence they are checked for
-- -----------------------------------------------------------------------------
-- The same rules as before for every existing caller (3 arguments). With a sequence (4th argument), its own
-- original send and steps don't start a cooldown against it, and its frequency count includes the original.
drop function nrr_private.contact_protections(uuid, uuid, uuid);
CREATE FUNCTION nrr_private.contact_protections(p_client uuid, p_contact uuid DEFAULT NULL::uuid, p_exclude_campaign uuid DEFAULT NULL::uuid, p_sequence uuid DEFAULT NULL::uuid)
 RETURNS TABLE(contact_id uuid, email_ok boolean, sms_ok boolean, blocked boolean, review boolean, reasons jsonb)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET jit TO 'off'
AS $function$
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
      bool_or(m.status in ('uncertain', 'unknown') and m.created_at > now() - interval '30 days') uncertain,
      max(m.created_at) filter (where m.sms_campaign_id is distinct from p_exclude_campaign) last_at
    from public.nrr_sms_messages m join public.nrr_sms_batches b on b.id = m.batch_id and not b.simulation join c on c.id = m.contact_id
    where m.status not in ('rejected', 'failed', 'queued') and m.created_at > now() - interval '90 days'
      and not exists (select 1 from public.nrr_contact_touches t where t.source_kind = 'sms_message' and t.source_id = m.id)
    group by m.contact_id
  ),
  email_recent as (
    select sm.contact_id, count(*) filter (where cp.sent_at > now() - interval '30 days') n30, count(*) n90,
      max(cp.sent_at) filter (where cp.id is distinct from p_exclude_campaign) last_at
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
      -- A follow-up sequence counts its original campaign too: the client's frequency limit covers the whole sequence.
      and (p_exclude_campaign is null or p_sequence is not null or t.source_id is distinct from p_exclude_campaign)
    group by t.contact_id
  ),
  -- Follow-up sequences only (p_sequence): the original campaign's own send and the sequence's own steps are
  -- this sequence's contact, so they don't start an email/SMS cooldown against it. Every OTHER message still does
  -- (another campaign, another sequence, imported contact dates), and frequency limits still count everything.
  seq_touch as (
    select t.contact_id, t.channel, t.source_kind,
      greatest(t.touched_at, coalesce(cp.sent_at, t.touched_at)) at,
      ((t.source_kind = 'email_campaign' and t.source_id = p_exclude_campaign)
        or (t.source_kind = 'sms_message' and exists (select 1 from public.nrr_sms_messages m where m.id = t.source_id and m.sms_campaign_id = p_exclude_campaign))
        or (t.source_kind = 'followup_step' and exists (select 1 from public.nrr_followup_attempts a where a.id = t.source_id and a.sequence_id = p_sequence))) own
    from public.nrr_contact_touches t join c on c.id = t.contact_id
    left join public.nrr_campaigns cp on t.source_kind = 'email_campaign' and cp.id = t.source_id
    where p_sequence is not null and t.client_id = p_client and t.status in ('sent', 'uncertain')
  ),
  seq_last as (
    select st.contact_id,
      max(st.at) filter (where st.own and st.channel = 'email') own_email, max(st.at) filter (where st.own and st.channel = 'sms') own_sms,
      max(st.at) filter (where not st.own and st.channel = 'email' and st.source_kind in ('email_campaign', 'followup_step')) other_email,
      max(st.at) filter (where not st.own and st.channel = 'sms' and st.source_kind in ('sms_message', 'followup_step')) other_sms
    from seq_touch st group by st.contact_id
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
      -- The last contact that counts for cooldowns. For a sequence: the recorded date unless it is the sequence's own
      -- message (within 5 minutes of it), plus any other recorded message.
      case when p_sequence is null then c.last_email_contact_at else greatest(
        case when c.last_email_contact_at > coalesce(sl.own_email, '-infinity'::timestamptz) + interval '5 minutes' then c.last_email_contact_at end,
        sl.other_email, er.last_at) end last_email_contact_at,
      case when p_sequence is null then c.last_sms_contact_at else greatest(
        case when c.last_sms_contact_at > coalesce(sl.own_sms, '-infinity'::timestamptz) + interval '5 minutes' then c.last_sms_contact_at end,
        sl.other_sms, sr.last_at) end last_sms_contact_at,
      c.followups_stopped,
      rep.complaint, rep.safety, rep.declined, rep.later, rep.question,
      appt.contact_id is not null has_appt, coalesce(sr.n30, 0) + coalesce(er.n30, 0) + coalesce(tr.n30, 0) n30, coalesce(sr.n90, 0) + coalesce(er.n90, 0) + coalesce(tr.n90, 0) n90,
      coalesce(sr.uncertain, false) or coalesce(tr.uncertain, false) uncertain, conflict.contact_id is not null conflict, dup.id is not null dup
    from c left join sup on sup.id = c.id left join rep on rep.contact_id = c.id left join appt on appt.contact_id = c.id
    left join sms_recent sr on sr.contact_id = c.id left join email_recent er on er.contact_id = c.id left join touch_recent tr on tr.contact_id = c.id
    left join conflict on conflict.contact_id = c.id left join dup on dup.id = c.id left join seq_last sl on sl.contact_id = c.id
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
      (coalesce(j.email_cool, false), 'email_cooldown', 'channel', format('Emailed%s in the last %s days (until %s).', case when p_sequence is not null then ' by another campaign or message' else '' end, j.email_cooldown_days, to_char((j.last_email_contact_at + make_interval(days => j.email_cooldown_days)) at time zone 'Europe/London', 'FMDD FMMonth HH24:MI'))),
      (coalesce(j.sms_cool, false), 'sms_cooldown', 'channel', format('Texted%s in the last %s days (until %s).', case when p_sequence is not null then ' by another campaign or message' else '' end, j.sms_cooldown_days, to_char((j.last_sms_contact_at + make_interval(days => j.sms_cooldown_days)) at time zone 'Europe/London', 'FMDD FMMonth HH24:MI'))),
      (coalesce(j.any_cool, false), 'recent_contact', 'channel', format('Contacted%s on any channel in the last %s days (until %s).', case when p_sequence is not null then ' by another campaign or message' else '' end, j.cross_channel_cooldown_days, to_char((greatest(j.last_email_contact_at, j.last_sms_contact_at) + make_interval(days => j.cross_channel_cooldown_days)) at time zone 'Europe/London', 'FMDD FMMonth HH24:MI'))),
      (coalesce(j.question, false), 'unanswered_question', 'review', 'Has an unanswered question.'),
      (j.dup, 'possible_duplicate', 'review', 'Shares an email or mobile with another customer record.'),
      (coalesce(j.followups_stopped, false), 'followups_stopped', 'review', 'Follow-ups are stopped for this customer.')
    ) v(hit, code, lvl, detail) where hit) z)
  from judged j;
$function$;
revoke all on function nrr_private.contact_protections(uuid, uuid, uuid, uuid) from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 2. Timing from the original send, and the client's contact policy, before approval
-- -----------------------------------------------------------------------------
/** When a step is due: from the original send ('from_original', new sequences), or from the previous step (older sequences). */
create function nrr_private.followup_step_due(s public.nrr_followup_sequences, p_step integer, p_from timestamptz) returns timestamptz
language sql stable security definer set search_path = '' as $$
  select case when s.settings ->> 'timing' = 'from_original'
              then coalesce((nrr_private.followup_origin_state(s) ->> 'sent_at')::timestamptz, p_from) else p_from end
         + make_interval(days => st.delay_days)
  from public.nrr_followup_steps st where st.sequence_id = s.id and st.step_no = p_step;
$$;

/**
 * The sequence against the client's approved contact policy, explained before approval: the original message plus
 * each step, counted in the client's 30- and 90-day frequency limits, and every step inside the sequence window.
 * The sequence's own messages are exempt from the email/SMS cooldowns between each other (that is what the
 * client approves here); every other message keeps its cooldown.
 */
create function nrr_private.followup_policy(p_sequence uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s public.nrr_followup_sequences; cfg public.nrr_intel_settings; st record; v_off int := 0; v_offs int[] := '{}'; v_prev int := 0;
  n30 int; n90 int; v_probs text[] := '{}'; v_timing text;
begin
  select * into s from public.nrr_followup_sequences where id = p_sequence;
  cfg := nrr_private.intel_settings(s.client_id);
  v_timing := coalesce(s.settings ->> 'timing', 'after_previous');
  for st in select step_no, delay_days from public.nrr_followup_steps where sequence_id = s.id order by step_no loop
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
$$;

revoke all on function nrr_private.followup_step_due(public.nrr_followup_sequences, integer, timestamptz) from public, anon, authenticated;
revoke all on function nrr_private.followup_policy(uuid) from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 3. Audience: the sequence's own contact doesn't exclude; another message's cooldown holds (enrolled, waits)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION nrr_private.followup_audience(p_sequence uuid)
 RETURNS TABLE(contact_id uuid, eligible boolean, reason text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET jit TO 'off'
AS $function$
declare s public.nrr_followup_sequences; v_origin jsonb; v_sent timestamptz; v_channels text[]; v_first text; v_basis text;
begin
  select * into s from public.nrr_followup_sequences where id = p_sequence;
  select channel into v_first from public.nrr_followup_steps where sequence_id = p_sequence and step_no = 1;
  v_origin := nrr_private.followup_origin_state(s);
  if not (v_origin ->> 'ok')::boolean then return; end if;
  v_sent := (v_origin ->> 'sent_at')::timestamptz;
  v_basis := case s.origin_kind when 'email_campaign' then (select personalisation_basis from public.nrr_campaigns where id = s.origin_campaign_id)
                                else (select personalisation_basis from public.nrr_sms_campaigns where id = s.origin_sms_campaign_id) end;
  select array_agg(distinct channel) into v_channels from public.nrr_followup_steps where sequence_id = s.id;
  return query
  with recipients as (
    select t.contact_id from public.nrr_contact_touches t
    where s.origin_kind = 'email_campaign' and t.source_kind = 'email_campaign' and t.source_id = s.origin_campaign_id and t.status = 'sent'
    union
    select m.contact_id from public.nrr_sms_messages m join public.nrr_sms_batches b on b.id = m.batch_id
    where s.origin_kind = 'sms_campaign' and m.sms_campaign_id = s.origin_sms_campaign_id and not b.simulation and m.status in ('sent', 'delivered') and m.contact_id is not null
  ),
  prot as (select * from nrr_private.contact_protections(s.client_id, null, coalesce(s.origin_campaign_id, s.origin_sms_campaign_id), s.id)),
  judged as (
    select r.contact_id, k.id kid, p.email_ok, p.sms_ok, p.reasons,
      (k.email is not null and k.eligibility_status = 'verified_eligible' and not coalesce(k.opt_out_exercised, false)
        and not exists (select 1 from public.nrr_contact_suppressions x where x.client_id = k.client_id and x.lifted_at is null and x.channel in ('email', 'all') and x.email = k.email)) email_channel,
      (nrr_private.contact_sms_number(k.mobile_e164, k.phone) is not null and k.sms_eligibility_status = 'verified_eligible'
        and not exists (select 1 from public.nrr_contact_suppressions x where x.client_id = k.client_id and x.lifted_at is null and x.channel in ('sms', 'all')
          and (x.phone_e164 = nrr_private.contact_sms_number(k.mobile_e164, k.phone) or (x.channel = 'all' and x.email = k.email)))) sms_channel,
      case
        when exists (select 1 from public.nrr_replies x where x.client_id = s.client_id and x.contact_id = r.contact_id and coalesce(x.received_at, x.created_at) >= v_sent)
          then 'Responded (email or SMS)'
        when k.followups_stopped then 'Follow-ups stopped for this customer'
        when nrr_private.phone_on_hold(k.mobile_e164) and 'sms' = any (v_channels) then 'Number on hold (shared number)'
        when p.blocked then 'Contact protection: ' || coalesce((select string_agg(x ->> 'code', ', ') from jsonb_array_elements(p.reasons) x where x ->> 'level' = 'block'), 'blocked')
        when not (nrr_private.personalisation_context(k.id, coalesce(v_basis, 'first_name')) ->> 'ok')::boolean
          then 'Needs personalisation review: ' || (nrr_private.personalisation_context(k.id, coalesce(v_basis, 'first_name')) ->> 'reason')
      end excl
    from recipients r
    join public.nrr_contacts k on k.id = r.contact_id and k.client_id = s.client_id
    left join prot p on p.contact_id = r.contact_id
  )
  select j.contact_id,
    coalesce(j.excl, case when v_first = 'email' and not j.email_channel then 'x' when v_first = 'sms' and not j.sms_channel then 'x' end) is null,
    coalesce(j.excl,
      case when v_first = 'email' and not j.email_channel then 'Not eligible for email (first step)'
           when v_first = 'sms' and not j.sms_channel then 'Not eligible for SMS (first step)' end,
      -- Enrolled, but another message's cooldown applies: each step waits until it ends (rechecked at every step).
      case when (v_first = 'email' and not coalesce(j.email_ok, false)) or (v_first = 'sms' and not coalesce(j.sms_ok, false))
           then 'Temporarily held: ' || coalesce((select string_agg(x ->> 'detail', ' ') from jsonb_array_elements(j.reasons) x where x ->> 'level' = 'channel'), 'another message''s cooldown') end)
  from judged j;
end;
$function$;

CREATE OR REPLACE FUNCTION public.nrr_followup_audience(p_sequence_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare s public.nrr_followup_sequences;
begin
  select * into s from public.nrr_followup_sequences where id = p_sequence_id;
  if s.id is null or not nrr_private.can_view_client(s.client_id) then raise exception 'Sequence not found' using errcode = 'P0002'; end if;
  return jsonb_build_object(
    'origin', nrr_private.followup_origin_state(s),
    'eligible', (select count(*) from nrr_private.followup_audience(s.id) a where a.eligible),
    'excluded', (select count(*) from nrr_private.followup_audience(s.id) a where not a.eligible),
    'reasons', coalesce((select jsonb_object_agg(reason, n) from (select reason, count(*) n from nrr_private.followup_audience(s.id) a where not a.eligible group by reason) x), '{}'),
    -- Eligible and enrolled, but waiting for another message's cooldown to end.
    'held', (select count(*) from nrr_private.followup_audience(s.id) a where a.eligible and a.reason is not null),
    'policy', nrr_private.followup_policy(s.id),
    'rows', coalesce((select jsonb_agg(jsonb_build_object('contact_id', a.contact_id, 'eligible', a.eligible, 'reason', a.reason)) from (select * from nrr_private.followup_audience(s.id) limit 200) a), '[]'));
end;
$function$;

-- -----------------------------------------------------------------------------
-- 4. The final check: the same own-sequence rule as the audience (used by evaluation, claim and dispatch)
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION nrr_private.followup_check(e nrr_followup_enrolments, p_now timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare s public.nrr_followup_sequences; st public.nrr_followup_steps; k public.nrr_contacts; p record; v_origin jsonb; v_hour int; v_conv public.nrr_conversations;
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

CREATE OR REPLACE FUNCTION public.nrr_followup_sequence_save(p_id uuid, p_client_id uuid, p_name text, p_origin_kind text, p_origin_id uuid, p_settings jsonb, p_steps jsonb)
 RETURNS nrr_followup_sequences
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare s public.nrr_followup_sequences; st jsonb; v_settings jsonb;
begin
  if p_id is null then
    if not nrr_private.can_manage_client(p_client_id) then raise exception 'Not permitted for this client' using errcode = '42501'; end if;
    if p_origin_kind = 'email_campaign' and not exists (select 1 from public.nrr_campaigns c where c.id = p_origin_id and c.client_id = p_client_id) then
      raise exception 'The original campaign belongs to another client' using errcode = '22023'; end if;
    if p_origin_kind = 'sms_campaign' and not exists (select 1 from public.nrr_sms_campaigns c where c.id = p_origin_id and c.client_id = p_client_id) then
      raise exception 'The original SMS campaign belongs to another client' using errcode = '22023'; end if;
    insert into public.nrr_followup_sequences (client_id, name, origin_kind, origin_campaign_id, origin_sms_campaign_id, created_by)
    values (p_client_id, btrim(p_name), p_origin_kind, case when p_origin_kind = 'email_campaign' then p_origin_id end,
            case when p_origin_kind = 'sms_campaign' then p_origin_id end, auth.uid()) returning * into s;
  else
    select * into s from public.nrr_followup_sequences where id = p_id for update;
    if s.id is null or not nrr_private.can_view_client(s.client_id) then raise exception 'Sequence not found' using errcode = 'P0002'; end if;
    if not nrr_private.can_manage_client(s.client_id) then raise exception 'Not permitted' using errcode = '42501'; end if;
    if s.status in ('active', 'cancelled', 'completed') then raise exception 'Pause the sequence before editing it (editing withdraws approval)' using errcode = 'P0001'; end if;
    if exists (select 1 from public.nrr_followup_enrolments e where e.sequence_id = s.id) and s.status = 'paused' then
      -- Editing a paused sequence: pending steps stay held until the new version is approved.
      update public.nrr_followup_enrolments set status = 'held', held_reason = 'Sequence edited: waiting for approval of the new version' where sequence_id = s.id and status in ('pending', 'due');
    end if;
    update public.nrr_followup_sequences set name = btrim(p_name), version = version + 1, status = 'draft', approved_by = null, approved_at = null, approved_version = null,
      approval_fingerprint = null, approved_audience = null, cross_channel_ack = false, updated_at = now() where id = s.id returning * into s;
  end if;
  -- New sequences: every step is timed from the original send (Day 4, Day 8…). Existing sequences keep their timing unless changed.
  v_settings := s.settings || case when p_id is null then '{"timing": "from_original"}'::jsonb else '{}'::jsonb end || coalesce(p_settings, '{}');
  if (v_settings ->> 'expiry_days')::int not between 1 and 120 or (v_settings ->> 'max_attempts')::int not between 1 and 5
     or (v_settings ->> 'quiet_start_hour')::int not between 0 and 23 or (v_settings ->> 'quiet_end_hour')::int not between 0 and 23
     or (v_settings ->> 'min_gap_hours')::int not between 24 and 720
     or coalesce(v_settings ->> 'timing', 'after_previous') not in ('from_original', 'after_previous') then
    raise exception 'Check the settings: expiry 1–120 days, 1–5 attempts, quiet hours 0–23, at least 24 hours between messages' using errcode = '22023';
  end if;
  update public.nrr_followup_sequences set settings = v_settings where id = s.id returning * into s;
  if p_steps is not null then
    if jsonb_typeof(p_steps) <> 'array' or jsonb_array_length(p_steps) not between 1 and 5 then raise exception 'A sequence has 1 to 5 steps' using errcode = '22023'; end if;
    if jsonb_array_length(p_steps) > (v_settings ->> 'max_attempts')::int then raise exception 'More steps than the maximum attempts' using errcode = '22023'; end if;
    delete from public.nrr_followup_steps where sequence_id = s.id;
    for st in select * from jsonb_array_elements(p_steps) loop
      insert into public.nrr_followup_steps (sequence_id, step_no, channel, delay_days, subject, body, sender_identity)
      values (s.id, (st ->> 'step_no')::int, st ->> 'channel', (st ->> 'delay_days')::int, nullif(btrim(st ->> 'subject'), ''), st ->> 'body', btrim(st ->> 'sender_identity'));
    end loop;
  end if;
  if v_settings ->> 'timing' = 'from_original' and exists (select 1 from public.nrr_followup_steps a join public.nrr_followup_steps b on b.sequence_id = a.sequence_id and b.step_no = a.step_no + 1
                                                    where a.sequence_id = s.id and b.delay_days <= a.delay_days) then
    raise exception 'Each step must be due later than the one before (days after the original send, e.g. Day 4 then Day 8)' using errcode = '22023';
  end if;
  return s;
end;
$function$;

CREATE OR REPLACE FUNCTION public.nrr_followup_approve(p_sequence_id uuid, p_version integer, p_fingerprint text, p_cross_channel_ack boolean DEFAULT false)
 RETURNS nrr_followup_sequences
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare s public.nrr_followup_sequences; v_origin jsonb; v_cross boolean; v_n int; v_pol jsonb;
begin
  select * into s from public.nrr_followup_sequences where id = p_sequence_id for update;
  if s.id is null or not nrr_private.can_view_client(s.client_id) then raise exception 'Sequence not found' using errcode = 'P0002'; end if;
  if not nrr_private.can_manage_client(s.client_id) then raise exception 'Not permitted' using errcode = '42501'; end if;
  if s.status <> 'draft' then raise exception 'Only a draft can be approved' using errcode = 'P0001'; end if;
  if s.version <> p_version then raise exception 'The sequence changed since you reviewed it' using errcode = 'P0001', detail = 'stale'; end if;
  if s.mode = 'auto' and not (select auto_mode_enabled from nrr_private.followup_config where id = 1) then
    raise exception 'Automatic mode is not enabled; use manual approval of each step' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.nrr_followup_steps where sequence_id = s.id) then raise exception 'Add at least one step' using errcode = '22023'; end if;
  v_origin := nrr_private.followup_origin_state(s);
  if not (v_origin ->> 'ok')::boolean then raise exception '%', v_origin ->> 'reason' using errcode = 'P0001'; end if;
  v_cross := exists (select 1 from public.nrr_followup_steps st where st.sequence_id = s.id
                     and st.channel <> case s.origin_kind when 'email_campaign' then 'email' else 'sms' end);
  if v_cross and not coalesce(p_cross_channel_ack, false) then
    raise exception 'This sequence follows up on a different channel from the original send. Confirm the cross-channel follow-up.' using errcode = 'P0001', detail = 'cross_channel';
  end if;
  if nrr_private.followup_fingerprint(s.id) is distinct from p_fingerprint then
    raise exception 'The steps or audience changed since you reviewed them. Review again.' using errcode = 'P0001', detail = 'stale';
  end if;
  v_pol := nrr_private.followup_policy(s.id);
  if not (v_pol ->> 'ok')::boolean then raise exception '%', v_pol -> 'problems' ->> 0 using errcode = 'P0001', detail = 'policy'; end if;
  select count(*) into v_n from nrr_private.followup_audience(s.id) where eligible;
  update public.nrr_followup_sequences set status = 'approved', approved_by = auth.uid(), approved_at = now(), approved_version = version,
    approval_fingerprint = p_fingerprint, approved_audience = v_n, cross_channel_ack = v_cross, updated_at = now() where id = s.id returning * into s;
  -- Enrol exactly the approved audience; due times run from the original send.
  insert into public.nrr_followup_enrolments (sequence_id, client_id, contact_id, next_step, next_due_at)
  select s.id, s.client_id, a.contact_id, 1, nrr_private.followup_step_due(s, 1, (v_origin ->> 'sent_at')::timestamptz)
  from nrr_private.followup_audience(s.id) a where a.eligible
  on conflict (sequence_id, contact_id) do update set status = 'pending', held_reason = null where public.nrr_followup_enrolments.status = 'held';
  perform nrr_private.audit(s.client_id, 'followup_sequence', s.id::text, 'followup_approved', format('Follow-up "%s" v%s approved for %s customers.', s.name, s.version, v_n), '{}'::jsonb);
  return s;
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
  if exists (select 1 from public.nrr_followup_attempts x where x.enrolment_id = e.id and x.step_no = p_step_no) then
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
    -- Live: the step is held by this claim until the dispatcher records the provider's answer.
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
           order by en.next_due_at limit least(greatest(p_limit, 1), 200) for update of en skip locked loop
    if exists (select 1 from public.nrr_followup_attempts x where x.enrolment_id = e.id and x.step_no = e.next_step) then continue; end if;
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

CREATE OR REPLACE FUNCTION public.nrr_followup_dispatch_begin(p_secret text, p_attempt_id uuid, p_device_ref text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare a public.nrr_followup_attempts; e public.nrr_followup_enrolments; s public.nrr_followup_sequences; st public.nrr_followup_steps; k public.nrr_contacts;
  chk jsonb; v_block text; v_dev uuid; ps jsonb; u jsonb; cfg nrr_private.followup_config;
begin
  perform nrr_private.check_integration_secret(p_secret);
  select * into a from public.nrr_followup_attempts where id = p_attempt_id for update;
  if a.id is null then raise exception 'Attempt not found' using errcode = 'P0002'; end if;
  if a.status <> 'claimed' or a.dispatch_started_at is not null then return jsonb_build_object('status', 'unchanged', 'attempt_status', a.status); end if;
  select * into e from public.nrr_followup_enrolments where id = a.enrolment_id for update;
  select * into s from public.nrr_followup_sequences where id = a.sequence_id;
  select * into st from public.nrr_followup_steps where sequence_id = s.id and step_no = a.step_no;
  select * into k from public.nrr_contacts where id = a.contact_id and client_id = a.client_id;
  select * into cfg from nrr_private.followup_config where id = 1;
  -- Final eligibility check immediately before dispatch: the same rules as evaluation and claim.
  if not cfg.dispatch_enabled then v_block := 'Follow-up dispatch was switched off.';
  elsif s.approved_version is distinct from s.version then v_block := 'The sequence changed after approval.';
  else
    chk := nrr_private.followup_check(e, now());
    if chk is not null then v_block := chk ->> 'reason'; end if;
  end if;
  if v_block is null and a.channel = 'sms' then
    select id into v_dev from public.nrr_sms_devices where device_ref = p_device_ref;
    ps := case when v_dev is null then jsonb_build_object('ok', false, 'reason', 'No SMS phone is configured.') else nrr_private.presend_state(v_dev, now()) end;
    if not (ps ->> 'ok')::boolean then v_block := ps ->> 'reason'; end if;
    if v_block is null then u := nrr_private.provider_usage('textbee', now()); if not (u ->> 'ok')::boolean then v_block := u ->> 'reason'; end if; end if;
  end if;
  if v_block is not null then
    update public.nrr_followup_attempts set status = 'withdrawn', error = left(v_block, 500), outcome_at = now() where id = a.id;
    update public.nrr_followup_enrolments set status = case when chk ->> 'action' in ('stop') then 'stopped' when chk ->> 'action' = 'expire' then 'expired' else 'held' end,
      stop_reason = case when chk ->> 'action' in ('stop', 'expire') then chk ->> 'reason' end,
      held_reason = case when coalesce(chk ->> 'action', 'hold') not in ('stop', 'expire') then left('Not sent: ' || v_block, 300) end, updated_at = now()
    where id = e.id and status in ('pending', 'due', 'held');
    return jsonb_build_object('status', 'blocked', 'reason', v_block);
  end if;
  update public.nrr_followup_attempts set dispatch_started_at = now(), provider = case a.channel when 'email' then 'brevo' else 'textbee' end,
    checks = checks || jsonb_build_object('dispatch_checked_at', now(), 'presend', ps, 'usage', u) where id = a.id;
  return jsonb_build_object('status', 'ready', 'attempt_id', a.id, 'request_id', a.id, 'client_id', a.client_id, 'client_name', (select business_name from public.nrr_clients where id = a.client_id),
    'customer_id', a.contact_id, 'sequence_id', s.id, 'step_no', a.step_no, 'channel', a.channel, 'campaign_id', s.origin_campaign_id, 'sms_campaign_id', s.origin_sms_campaign_id,
    'to', case a.channel when 'email' then lower(k.email) else k.mobile_e164 end, 'first_name', k.first_name, 'sender', st.sender_identity,
    -- The client's registered sender: follow-up emails are sent only from it (the server checks it in Brevo).
    'sender_email', (select lower(nullif(btrim(sender_email), '')) from public.nrr_clients where id = a.client_id),
    'sender_name', (select nullif(btrim(sender_name), '') from public.nrr_clients where id = a.client_id),
    'subject', st.subject, 'body_template', st.body, 'device_id', p_device_ref,
    -- The server renders the step from these verified facts only; it holds the step if it can't (nrr_followup_dispatch_hold).
    'personalisation', nrr_private.personalisation_context(k.id, coalesce(case s.origin_kind when 'email_campaign'
        then (select personalisation_basis from public.nrr_campaigns where id = s.origin_campaign_id)
        else (select personalisation_basis from public.nrr_sms_campaigns where id = s.origin_sms_campaign_id) end, 'first_name')));
end;
$function$;

CREATE OR REPLACE FUNCTION public.nrr_followup_dispatch_finish(p_secret text, p_attempt_id uuid, p_outcome text, p_provider_message_id text, p_error text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare a public.nrr_followup_attempts; st public.nrr_followup_steps; v_next public.nrr_followup_steps; v_conv uuid; s public.nrr_followup_sequences;
begin
  perform nrr_private.check_integration_secret(p_secret);
  if p_outcome not in ('accepted', 'sent', 'delivered', 'failed', 'uncertain') then raise exception 'Unknown outcome' using errcode = '22023'; end if;
  select * into a from public.nrr_followup_attempts where id = p_attempt_id for update;
  if a.id is null then raise exception 'Attempt not found' using errcode = 'P0002'; end if;
  if a.status <> 'claimed' or a.dispatch_started_at is null then return jsonb_build_object('status', 'unchanged', 'attempt_status', a.status); end if;
  if p_outcome in ('accepted', 'sent', 'delivered') and coalesce(btrim(p_provider_message_id), '') = '' then p_outcome := 'uncertain'; end if;
  update public.nrr_followup_attempts set status = p_outcome, provider_message_id = left(nullif(btrim(p_provider_message_id), ''), 300), error = left(p_error, 500), outcome_at = now()
  where id = a.id returning * into a;
  if p_outcome in ('accepted', 'sent', 'delivered') then
    select * into v_next from public.nrr_followup_steps where sequence_id = a.sequence_id and step_no = a.step_no + 1;
    select * into s from public.nrr_followup_sequences where id = a.sequence_id;
    -- If the customer replied, unsubscribed or was stopped while this email was with the provider, that stop stays.
    update public.nrr_followup_enrolments set next_step = a.step_no + 1,
      status = case when status in ('stopped', 'expired', 'completed', 'held') then status when v_next.step_no is null then 'completed' else 'pending' end,
      next_due_at = case when v_next.step_no is not null then nrr_private.followup_step_due(s, a.step_no + 1, now()) end,
      stop_reason = case when status in ('stopped', 'expired', 'completed') then stop_reason when v_next.step_no is null then 'All steps sent' end,
      held_reason = case when status = 'held' then held_reason end, updated_at = now() where id = a.enrolment_id;
    insert into public.nrr_contact_touches (client_id, contact_id, channel, source_kind, source_id, status) values (a.client_id, a.contact_id, a.channel, 'followup_step', a.id, 'sent') on conflict do nothing;
    if a.channel = 'email' then update public.nrr_contacts set last_email_contact_at = now() where id = a.contact_id;
    else update public.nrr_contacts set last_sms_contact_at = now() where id = a.contact_id; end if;
    select * into st from public.nrr_followup_steps where sequence_id = a.sequence_id and step_no = a.step_no;
    select id into v_conv from public.nrr_conversations where client_id = a.client_id and contact_id = a.contact_id;
    if v_conv is not null then
      insert into public.nrr_conversation_messages (conversation_id, client_id, direction, channel, kind, source_kind, source_id, subject, body_text, status, occurred_at, provider_message_id)
      values (v_conv, a.client_id, 'outbound', a.channel, 'followup', 'followup_attempt', a.id::text, st.subject, st.body, p_outcome, now(), a.provider_message_id) on conflict do nothing;
      perform nrr_private.conversation_refresh(v_conv);
    end if;
  else
    update public.nrr_followup_enrolments set status = 'held',
      held_reason = case p_outcome when 'failed' then 'Dispatch failed: review before any new attempt' else 'Outcome uncertain: reconcile; never retried automatically' end, updated_at = now()
    where id = a.enrolment_id and status in ('pending', 'due', 'held');
  end if;
  return jsonb_build_object('status', p_outcome);
end;
$function$;

