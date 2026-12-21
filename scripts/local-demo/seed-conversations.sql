-- =============================================================================
-- FICTIONAL conversations data for the LOCAL populated demo only (Build 3).
-- Runs after seed-glasgow.sql and seed-customer-intelligence.sql. Numbers are
-- in the Ofcom drama range (+447700900xxx); addresses use .test domains.
-- NEVER run against a shared or Production database.
-- =============================================================================
\set ON_ERROR_STOP on

do $seed$
declare
  owner uuid := current_setting('demo.owner')::uuid;
  heat uuid := (select id from public.nrr_clients where business_name = 'Glasgow Heating Solutions');
  elec uuid := (select id from public.nrr_clients where business_name = 'Glasgow Electrical Services');
  k_price uuid := gen_random_uuid(); k_email uuid := gen_random_uuid(); k_gas uuid := gen_random_uuid(); k_shared_h uuid := gen_random_uuid(); k_shared_e uuid := gen_random_uuid();
  camp uuid := gen_random_uuid(); seq uuid := gen_random_uuid(); r uuid; f record; ids uuid[];
begin
  perform set_config('request.jwt.claim.sub', owner::text, true);

  -- Demo texting set-up for Glasgow Heating (simulated device; quiet hours 01:00-05:00 so the demo works in the evening).
  insert into public.nrr_sms_settings (client_id, sms_enabled, sender_label, quiet_start_hour, quiet_end_hour) values (heat, true, 'Glasgow Heating mobile', 1, 5)
  on conflict (client_id) do update set sms_enabled = true, sender_label = 'Glasgow Heating mobile', quiet_start_hour = 1, quiet_end_hour = 5;
  insert into public.nrr_intel_settings (client_id, email_cooldown_days, sms_cooldown_days, cross_channel_cooldown_days) values (heat, 2, 2, 1)
  on conflict (client_id) do update set email_cooldown_days = 2, sms_cooldown_days = 2, cross_channel_cooldown_days = 1;

  -- Published client knowledge (fictional figures, integer pence).
  insert into public.nrr_client_knowledge (client_id, lineage_id, kind, service_key, title, body, price_min_pence, price_max_pence, status, published_by, published_at, created_by) values
    (heat, gen_random_uuid(), 'price', 'boiler', 'Combi boiler supply and fit', 'Like-for-like combi replacement including removal of the old boiler. Final price after a free survey.', 185000, 265000, 'published', owner, now(), owner),
    (heat, gen_random_uuid(), 'price', 'boiler_service', 'Annual boiler service', 'Standard annual gas boiler service with flue gas analysis.', 8500, 9500, 'published', owner, now(), owner),
    (heat, gen_random_uuid(), 'coverage_area', null, 'Areas we cover', 'Glasgow G1-G5, G11-G15, G20-G23, G31-G33, G41-G46, East Dunbartonshire G61-G66.', null, null, 'published', owner, now(), owner),
    (heat, gen_random_uuid(), 'hours', null, 'Office hours', 'Monday to Friday 8am-5pm. Emergencies: call the office line.', null, null, 'published', owner, now(), owner),
    (heat, gen_random_uuid(), 'tone', null, 'Tone of voice', 'Friendly, plain, local. First names. No pressure selling.', null, null, 'published', owner, now(), owner),
    (heat, gen_random_uuid(), 'escalation', null, 'Office manager (Morven)', 'Complaints and anything urgent go to Morven, the office manager.', null, null, 'published', owner, now(), owner),
    (heat, gen_random_uuid(), 'exclusion', null, 'We don''t do oil boilers', 'We only work on gas and LPG systems.', null, null, 'published', owner, now(), owner),
    (heat, gen_random_uuid(), 'faq', null, 'Do you offer finance?', 'Not at the moment. Draft awaiting review.', null, null, 'in_review', null, null, owner);

  -- Customers for the flows.
  insert into public.nrr_contacts (id, client_id, email, first_name, last_name, mobile_e164, postcode) values
    (k_price, heat, 'eilidh.macrae@customer.test', 'Eilidh', 'MacRae', '+447700900501', 'G12 8QQ'),
    (k_email, heat, 'stuart.boyle@customer.test', 'Stuart', 'Boyle', '+447700900502', 'G41 2LP'),
    (k_gas,   heat, 'agnes.lennox@customer.test', 'Agnes', 'Lennox', '+447700900503', 'G20 6AB'),
    -- One household phone used by customers of two different clients.
    (k_shared_h, heat, 'the.pattersons@customer.test', 'Fiona', 'Patterson', '+447700900555', 'G42 9TT'),
    (k_shared_e, elec, 'd.patterson@customer.test', 'Derek', 'Patterson', '+447700900555', 'G42 9TT');
  update public.nrr_contacts set eligibility_status = 'verified_eligible', eligibility_reason = 'documented_consent', sms_eligibility_status = 'verified_eligible',
    sms_consent_source = 'Fictional job sheet', sms_consent_date = current_date - 200 where id in (k_price, k_email, k_gas, k_shared_h, k_shared_e);

  -- 1. Interested SMS: wants a boiler price and a call back.
  insert into public.nrr_replies (client_id, contact_id, campaign_name, reply_text, category, summary, recommended_action, channel, received_at, classification, priority)
  values (heat, k_price, 'Winter boiler check', 'Hi, how much would a new combi boiler be? Could you call me back on Thursday? I''m in G12.', 'interested',
          'Asks for a boiler price and a call back.', 'Reply with the approved price range and arrange a call.', 'sms', now() - interval '50 minutes', 'quotation_requested', 'high');

  -- 2. Email enquiry with quoted history.
  insert into public.nrr_replies (client_id, contact_id, campaign_name, reply_text, category, summary, recommended_action, channel, received_at, classification)
  values (heat, k_email, 'Winter boiler check', E'Yes please, the boiler is about 15 years old and keeps losing pressure. Is a service enough or does it need replacing?\n\nOn Tue, 15 Dec 2026, Glasgow Heating Solutions wrote:\n> Is your boiler ready for winter? Reply to book a check.',
          'question', 'Asks whether a service is enough.', 'Reply and qualify.', 'email', now() - interval '3 hours', 'customer_question');

  -- 3. Possible emergency by SMS.
  insert into public.nrr_replies (client_id, contact_id, campaign_name, reply_text, category, summary, recommended_action, channel, received_at, classification, priority, safety_emergency)
  values (heat, k_gas, 'Winter boiler check', 'There''s a smell of gas near the boiler cupboard, what should I do?', 'other',
          'Possible gas leak.', 'Phone the customer now.', 'sms', now() - interval '10 minutes', 'potential_safety_emergency', 'urgent', true);

  -- 4. Ambiguous STOP from the shared household number (both clients texted it).
  insert into public.nrr_inbound_sms (message_key, sender_e164, body, received_at, match_status, candidate_client_ids, opt_out)
  values (encode(sha256(convert_to('demo-shared-stop-1', 'UTF8')), 'hex'), '+447700900555', 'STOP', now() - interval '25 minutes', 'ambiguous', array[heat, elec], 'clear');

  -- 5. A genuinely SENT email campaign six days ago, for the non-responder follow-up flow.
  insert into public.nrr_campaigns (id, client_id, name, target_segment, subject, email_body) values (camp, heat, 'Winter boiler check', 'Past boiler customers', 'Is your boiler ready for winter?', 'Hi {{ contact.FIRSTNAME }}, ...');
  update public.nrr_campaigns set live_draft = true, brevo_campaign_id = '4401', brevo_campaign_status = 'sent', brevo_created_at = now() - interval '7 days',
    brevo_verified_at = now() - interval '7 days', brevo_list_id = 44, sender_email = 'office@glasgowheating.test', reply_to = 'replies@glasgowheating.test',
    recipient_count = 6, audience_sha256 = repeat('a', 64), approved_at = now() - interval '7 days', approval_fingerprint = repeat('b', 64),
    send_status = 'sent', send_requested_at = now() - interval '6 days', sent_at = now() - interval '6 days' where id = camp;
  -- Four genuine non-responders: allowed by every contact protection today, never replied, follow-ups not stopped.
  select array_agg(contact_id) into ids from (
    select p.contact_id from nrr_private.contact_protections(heat) p join public.nrr_contacts k on k.id = p.contact_id
    where not p.blocked and p.email_ok and not k.followups_stopped and k.id not in (k_shared_h, k_price, k_email, k_gas)
      and not exists (select 1 from public.nrr_replies r where r.contact_id = k.id)
    order by k.customer_reference nulls last limit 4) x;
  ids := ids || array[k_price, k_email, k_gas];
  insert into public.nrr_contact_touches (client_id, contact_id, channel, source_kind, source_id, status, touched_at)
  select heat, x, 'email', 'email_campaign', camp, 'sent', now() - interval '6 days' from unnest(ids) x on conflict do nothing;
  update public.nrr_contacts set last_email_contact_at = now() - interval '6 days' where id = any (ids);
  update public.nrr_replies set campaign_id = camp where contact_id in (k_price, k_email, k_gas);

  -- A DRAFT follow-up sequence (nothing is approved or active by default).
  insert into public.nrr_followup_sequences (id, client_id, name, origin_kind, origin_campaign_id, created_by, settings)
  values (seq, heat, 'Winter boiler check: non-responders', 'email_campaign', camp, owner, '{"expiry_days":30,"quiet_start_hour":1,"quiet_end_hour":5,"max_attempts":2,"min_gap_hours":48}');
  insert into public.nrr_followup_steps (sequence_id, step_no, channel, delay_days, subject, body, sender_identity) values
    (seq, 1, 'email', 3, 'Still thinking about your boiler check?', 'Hi {{first_name}}, just checking whether you''d like us to look at your boiler before the cold snap. Reply to this email and we''ll arrange a time.', 'office@glasgowheating.test'),
    (seq, 2, 'sms', 7, null, 'Glasgow Heating: still keen on a boiler check before winter? Reply and we''ll call. Reply STOP to opt out.', 'Glasgow Heating mobile');
end;
$seed$;
