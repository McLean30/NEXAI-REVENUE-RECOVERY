-- =============================================================================
-- FICTIONAL demonstration data for the LOCAL populated demo only.
-- Two made-up businesses (Glasgow Heating Solutions, Glasgow Electrical
-- Services) with invented customers (.test email domain, Ofcom drama-range
-- 07700 900xxx mobiles), quotations, availability, jobs, payments, refunds,
-- commission agreements, reports and outstanding client outcomes.
-- Dates are relative to the day the demo is built. NEVER run against a shared
-- or Production database: scripts/local-demo/run.sh refuses hosted URLs.
-- Variables: :owner_id, :owner_email
-- =============================================================================
\set ON_ERROR_STOP on
insert into auth.users (id, email, email_confirmed_at) values (:'owner_id', :'owner_email', now());
select nrr_private.grant_staff(:'owner_email', 'owner', 'Demo Owner');
select set_config('demo.owner', :'owner_id', false);

do $seed$
declare
  owner uuid := current_setting('demo.owner')::uuid;
  today date := (now() at time zone 'Europe/London')::date;
  heat uuid := gen_random_uuid(); elec uuid := gen_random_uuid();
  first_names text[] := array['Fiona','Callum','Morag','Euan','Isla','Ruaridh','Kirsty','Alasdair','Catriona','Hamish','Eilidh','Duncan','Ailsa','Fraser','Mhairi','Gregor','Shona','Lachlan','Iona','Craig','Rhona','Niall','Skye','Ross','Kenna'];
  last_names text[] := array['MacLeod','Campbell','Fraser','Stewart','Murray','Robertson','Thomson','Reid','Ross','Paterson','Kerr','Grant','Ferguson','Hamilton','Wallace','Crawford','Boyd','Munro','Sinclair','Baird','Drummond','Lindsay','Galbraith','Kennedy','Docherty'];
  areas text[] := array['G12 8QQ','G41 2PE','G73 4HJ','G20 6AB','G61 3NE','G42 9TX','G11 5RD','G13 1LF','G44 3BW','G77 6YH','G46 7SJ','G31 2DN','G14 0AA','G51 4UE','G15 8PL'];
  k uuid; i int; c uuid; rate_bps int; svc text[]; slot uuid; job uuid; pay uuid; rep uuid; camp uuid; q uuid;
  contacts uuid[]; quotes uuid[]; reps uuid[]; v_stage text; amount bigint; mult numeric;
begin
  perform set_config('request.jwt.claim.sub', owner::text, true);
  insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status) values
    (heat, 'Glasgow Heating Solutions', 'Heating & plumbing', 'Morven Gillies', 'office@glasgowheating.test', 10, 'active'),
    (elec, 'Glasgow Electrical Services', 'Electrical contracting', 'Iain Baxter', 'hello@glasgowelectrical.test', 12, 'active');

  foreach c in array array[heat, elec] loop
    mult := case when c = heat then 1 else 1.35 end;
    svc := case when c = heat then array['Boiler service','Boiler replacement','Central heating repair','Power flush','Radiator installation']
                else array['EICR inspection','Consumer unit upgrade','EV charger installation','Rewire','Fault finding'] end;
    contacts := '{}';
    for i in 1..25 loop
      insert into public.nrr_contacts (client_id, email, first_name, last_name, mobile_e164, postcode, eligibility_status, eligibility_reason,
        sms_eligibility_status, previous_service, last_purchase_date, next_service_due, historical_value_pence, customer_reference)
      values (c, lower(first_names[i] || '.' || last_names[i]) || case when c = heat then '@heating-customer.test' else '@electrical-customer.test' end,
        first_names[i], last_names[i], '+4477009' || lpad((case when c = heat then 100 else 300 end + i)::text, 5, '0'), areas[1 + (i % 15)],
        case when i % 9 = 0 then 'ineligible' else 'verified_eligible' end::public.nrr_eligibility_status, case when i % 9 = 0 then null else 'documented_consent' end,
        case when i % 4 = 0 then 'verified_eligible' else 'unknown' end, svc[1 + (i % 5)], today - (60 + i * 23), today + (i * 6 - 40), (20000 + i * 13700)::bigint,
        case when c = heat then 'GHS-' else 'GES-' end || lpad(i::text, 4, '0'))
      returning id into k;
      contacts := contacts || k;
    end loop;

    -- Email campaigns already sent (fictional Brevo ids; nothing is sent from the demo).
    insert into public.nrr_campaigns (client_id, name, target_segment, subject, email_body, live_draft, brevo_campaign_id, brevo_campaign_status, brevo_created_at,
      brevo_list_id, sender_email, reply_to, recipient_count, audience_sha256, send_requested_at, send_status, sent_at)
    values (c, case when c = heat then 'Winter boiler check-up' else 'Home electrical safety check' end, 'Past customers', 'A quick check before winter', 'Hello {{ contact.FIRSTNAME }}',
      true, '9' || (case when c = heat then 1 else 2 end), 'sent', now() - interval '40 days', 1, 'team@demo.test', 'replies@demo.test', 180, repeat('a', 64),
      now() - interval '38 days', 'sent', now() - interval '38 days')
    returning id into camp;

    -- Replies (classified), some handed over to the client.
    reps := '{}';
    for i in 1..12 loop
      insert into public.nrr_replies (client_id, contact_id, campaign_id, campaign_name, reply_text, category, summary, recommended_action, classification, received_at,
        qualification_status)
      values (c, contacts[i], camp, case when c = heat then 'Winter boiler check-up' else 'Home electrical safety check' end,
        (array['Yes please, can someone call me?','Could you send a price?','Not right now, maybe in spring','Is Thursday possible?','We moved house, sorry','Interested — what does it cost?'])[1 + i % 6],
        (array['interested','question','not_interested','interested','other','interested'])[1 + i % 6],
        (array['Wants a call back','Asked for a quotation','Not interested now','Asked for an appointment','Moved away','Interested, asked about price'])[1 + i % 6], 'Contact the customer',
        (array['callback_requested','quotation_requested','interested_later','appointment_requested','not_interested','interested'])[1 + i % 6],
        now() - make_interval(days => 3 + i * 4), case when i % 6 in (0, 1, 3) then 'qualified' else 'unqualified' end)
      returning id into rep;
      reps := reps || rep;
    end loop;
    update public.nrr_replies set handover_status = 'handed_over' where id = any(reps[1:7]);
    -- Some client outcomes already reported; others still outstanding.
    perform public.nrr_outcome_update((select id from public.nrr_lead_outcomes where reply_id = reps[1]), 'job_accepted', 'Booked in for next week', true, null, null);
    perform public.nrr_outcome_update((select id from public.nrr_lead_outcomes where reply_id = reps[2]), 'quote_provided', 'Quote sent by the client', false, null, null);
    update public.nrr_lead_outcomes set handed_over_at = now() - interval '25 days', next_review_on = today - 3 where reply_id = any(reps[4:7]);

    -- Quotations across the recovery stages.
    quotes := '{}';
    for i in 1..16 loop
      amount := case when i % 7 = 0 then null else round((85000 + i * 41500) * mult)::bigint end;
      insert into public.nrr_quotations (client_id, contact_id, reference, description, amount_pence, status, issued_on, expires_on, service_category, vat_treatment,
        salesperson, postcode, source, followup_attempts, loss_reason)
      values (c, contacts[(i % 25) + 1], (case when c = heat then 'GHS-Q' else 'GES-Q' end) || (2400 + i), svc[1 + (i % 5)] || ' for ' || first_names[(i % 25) + 1],
        amount, case when i in (15, 16) then 'declined' else 'outstanding' end, today - (20 + i * 9), today - (20 + i * 9) + 150, svc[1 + (i % 5)], 'inc_vat',
        (array['Morven','Iain','Stuart'])[1 + i % 3], areas[1 + (i % 15)], 'import', i % 3, case when i in (15, 16) then 'Went with another company' end)
      returning id into q;
      quotes := quotes || q;
      v_stage := (array['imported','awaiting_review','eligible','eligible','price_review_required','campaign_prepared','contacted','contacted','customer_replied',
                      'interested','revised_quote_requested','appointment_requested','accepted','job_booked','declined','lost'])[i];
      perform set_config('nrr.quotation_move', 'on', true);
      update public.nrr_quotations set recovery_stage = v_stage, price_review_required = (v_stage = 'price_review_required'),
        price_review_reason = case when v_stage = 'price_review_required' then 'Quoted price has expired' end where id = q;
      perform set_config('nrr.quotation_move', 'off', true);
      insert into public.nrr_quotation_events (quotation_id, client_id, kind, from_stage, to_stage, note, occurred_at)
        values (q, c, 'stage', 'imported', v_stage, 'Demo history', now() - make_interval(days => 30 - i));
    end loop;
    perform public.nrr_rescore_quotations(c, null);

    -- Availability for the next fortnight, with holds, bookings and a waiting list.
    for i in 0..13 loop
      if extract(isodow from today + i) between 1 and 5 or i = 5 then
        insert into public.nrr_capacity_slots (client_id, service_category, slot_date, start_time, end_time, duration_minutes, slots_total, engineer, service_area,
          min_notice_hours, hold_minutes, estimated_value_pence, notes)
        values (c, svc[1 + (i % 3)], today + i, (case when i % 2 = 0 then '08:30' else '13:00' end)::time, (case when i % 2 = 0 then '12:30' else '17:00' end)::time, 240,
          1 + (i % 3), (array['Davie','Gordon','Ewan'])[1 + i % 3], array['G11','G12','G13','G41','G42','G73'], 0, 240,
          case when c = heat then 12000 else 18000 end, case when i = 3 then 'Van restock in the morning' end)
        returning id into slot;
        if i between 1 and 9 then
          perform public.nrr_capacity_claim(slot, contacts[(i % 20) + 2], 'booking', 'Confirmed by phone');
          if i % 3 = 2 then perform public.nrr_capacity_claim(slot, contacts[(i % 20) + 3], 'hold', 'Customer checking their diary'); end if;
          if i = 4 then perform public.nrr_capacity_waitlist_add(slot, contacts[20]); end if;
        end if;
        if i = 11 then perform public.nrr_capacity_cancel(slot, 'Engineer on training course'); end if;
        -- Bookings above are seeded first; the usual 24-hour notice then applies to new claims.
        if i > 0 then update public.nrr_capacity_slots set min_notice_hours = 24 where id = slot; end if;
      end if;
    end loop;

    -- Commission agreements (versioned) and Nexai running charges.
    rate_bps := case when c = heat then 1000 else 1200 end;
    insert into public.nrr_commission_agreements (client_id, effective_from, commission_bps, monthly_charge_pence, setup_charge_pence, payment_terms_days, reference)
    values (c, (date_trunc('month', today) - interval '5 months')::date, rate_bps, case when c = heat then 15000 else 10000 end, case when c = heat then 0 else 25000 end, 14,
      case when c = heat then 'AGR-GHS-1' else 'AGR-GES-1' end);

    -- Jobs through the pipeline, with payments, a refund and discrepancies to review.
    for i in 1..12 loop
      insert into public.nrr_jobs (client_id, contact_id, reply_id, quotation_id, campaign_id, description, service_category, attribution_source, channel,
        lead_received_on, estimated_value_pence, accepted_value_pence, attribution_status, attribution_note, external_ref)
      values (c, contacts[i], case when i <= 7 then reps[i] end, case when i between 8 and 10 then quotes[12 + (i - 8)] end, case when i <= 7 then camp end,
        svc[1 + (i % 5)] || ' — ' || last_names[i] || ' household', svc[1 + (i % 5)],
        case when i <= 7 then 'reply' when i <= 10 then 'quotation_recovery' else 'fill_my_diary' end, case when i <= 7 then 'email' else 'phone' end,
        today - (95 - i * 6), (180000 + i * 52000)::bigint, case when i <= 9 then round((175000 + i * 50000) * mult)::bigint end,
        case when i = 11 then 'unreviewed' else 'attributed' end, case when i <> 11 then 'Customer confirmed they came through the campaign' end,
        (case when c = heat then 'GHS-J' else 'GES-J' end) || (700 + i))
      returning id into job;
      perform set_config('nrr.job_move', 'on', true);
      update public.nrr_jobs set stage = (array['paid','paid','paid','partially_paid','completed','invoiced','paid','job_booked','in_progress','paid','completed','appointment_arranged'])[i],
        completed_on = case when i <= 7 or i in (10, 11) then today - (70 - i * 5) end where id = job;
      perform set_config('nrr.job_move', 'off', true);
      insert into public.nrr_job_events (job_id, client_id, kind, from_stage, to_stage, note, occurred_at)
        values (job, c, 'stage', 'lead_received', (select stage from public.nrr_jobs where id = job), 'Demo history', now() - make_interval(days => 60 - i * 4));
      if i in (1, 2, 3, 7, 10) then
        insert into public.nrr_payments (client_id, job_id, kind, amount_pence, vat_treatment, received_on, verification_status, external_ref, evidence)
        values (c, job, 'final', round((175000 + i * 50000) * mult)::bigint, 'inc_vat', today - (64 - i * 5), 'verified', (case when c = heat then 'GHS-INV-' else 'GES-INV-' end) || (900 + i), 'Client remittance advice')
        returning id into pay;
        if i = 3 then
          insert into public.nrr_payments (client_id, job_id, kind, amount_pence, received_on, verification_status, refund_of, notes)
          values (c, job, 'refund', -40000, today - 20, 'verified', pay, 'Partial refund: one radiator not fitted');
        end if;
      elsif i = 4 then
        insert into public.nrr_payments (client_id, job_id, kind, amount_pence, received_on, verification_status, external_ref) values
          (c, job, 'deposit', round(60000 * mult)::bigint, today - 30, 'verified', (case when c = heat then 'GHS-DEP-' else 'GES-DEP-' end) || '904');
      elsif i = 6 then
        insert into public.nrr_payments (client_id, job_id, kind, amount_pence, received_on, verification_status, external_ref, notes) values
          (c, job, 'final', round(320000 * mult)::bigint, today - 6, 'unverified', (case when c = heat then 'GHS-INV-' else 'GES-INV-' end) || '906', 'Awaiting remittance from the client');
      elsif i = 11 then
        insert into public.nrr_payments (client_id, job_id, kind, amount_pence, received_on, verification_status) values (c, job, 'final', round(210000 * mult)::bigint, today - 9, 'verified');
      end if;
      if i <= 7 then update public.nrr_lead_outcomes set job_id = job where reply_id = reps[i]; end if;
    end loop;

    perform public.nrr_commission_sync(c);
    for i in 0..4 loop perform public.nrr_accrue_running_charges(c, (date_trunc('month', today) - make_interval(months => i))::date); end loop;
    perform public.nrr_commission_record(c, 'received', case when c = heat then 45000 else 60000 end, (date_trunc('month', today) - interval '1 month' + interval '9 days')::date,
      case when c = heat then 'BACS-GHS-1101' else 'BACS-GES-1101' end, 'Settlement for earlier months');
    insert into public.nrr_report_settings (client_id, monthly_enabled, generate_day) values (c, true, 3);
  end loop;

  -- Nexai operating costs (owner only).
  insert into public.nrr_operating_costs (category, description, amount_pence, incurred_on, estimated) values
    ('make', 'Make.com Core plan', 1690, date_trunc('month', today)::date, false),
    ('brevo', 'Brevo Starter', 2100, date_trunc('month', today)::date, false),
    ('sms', 'SMS gateway SIM bundle', 1000, date_trunc('month', today)::date + 1, false),
    ('ai', 'AI usage (estimate)', 1500, date_trunc('month', today)::date + 2, true),
    ('make', 'Make.com Core plan', 1690, (date_trunc('month', today) - interval '1 month')::date, false),
    ('brevo', 'Brevo Starter', 2100, (date_trunc('month', today) - interval '1 month')::date, false);

  -- An older sale on the legacy page (history only).
  insert into public.nrr_revenue_entries (client_id, description, sale_date, sale_amount_pence, commission_rate, payment_status, paid_at, notes)
    values (heat, 'Boiler replacement (recorded before Revenue Intelligence)', today - 120, 260000, 10, 'paid', today - 100, 'Historic record');

  -- Reports: last month approved and shared for Heating, awaiting review for Electrical; an earlier month approved.
  perform public.nrr_prepare_monthly_reports((date_trunc('month', today) - interval '1 month')::date);
  perform public.nrr_report_approve((select id from public.nrr_reports where client_id = heat and kind = 'monthly' and status = 'awaiting_review' order by period_start desc limit 1), 'Checked against the job list');
  perform public.nrr_report_record_distribution((select id from public.nrr_reports where client_id = heat and kind = 'monthly' and status = 'approved' order by period_start desc limit 1), 'PDF emailed to Morven Gillies by the account manager');
  perform public.nrr_generate_report(heat, 'quarterly', (date_trunc('month', today) - interval '3 months')::date, (date_trunc('month', today) - interval '1 day')::date);
end;
$seed$;
