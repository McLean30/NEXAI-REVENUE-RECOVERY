-- =============================================================================
-- FICTIONAL Customer Intelligence data for the LOCAL populated demo only
-- (runs after seed-glasgow.sql). Adds a third made-up business (Clyde Plumbing
-- & Bathrooms), service catalogues, cross-selling rules, job history, a scan,
-- reviewed opportunities, a dynamic segment, scenarios, an audit report and
-- two prospect audits. NEVER run against a shared or Production database.
-- =============================================================================
\set ON_ERROR_STOP on

do $seed$
declare
  owner uuid := current_setting('demo.owner')::uuid;
  today date := (now() at time zone 'Europe/London')::date;
  heat uuid := (select id from public.nrr_clients where business_name = 'Glasgow Heating Solutions');
  elec uuid := (select id from public.nrr_clients where business_name = 'Glasgow Electrical Services');
  plumb uuid := gen_random_uuid();
  first_names text[] := array['Agnes','Barry','Carol','Dougie','Effie','Finlay','Gail','Hector','Ishbel','Jamie','Kenny','Lorna','Malcolm','Nessa','Oscar','Peigi','Quentin','Rab','Senga','Tam','Una','Vari','Wilma','Xander','Yvonne','Zara','Angus','Bridget','Colin','Dot','Elspeth','Fergus','Gordon','Heather','Ivor','Jean','Kyle','Lesley','Murdo','Nan'];
  last_names text[] := array['Anderson','Brown','Cameron','Duncan','Elliot','Forbes','Gibson','Hunter','Innes','Johnston','Kelly','Logan','Mackay','Nicol','Ogilvie','Pollock','Quinn','Rankin','Scott','Tait','Urquhart','Vass','Watt','Young','Aitken','Black','Currie','Dewar','Ewing','Fyfe','Gemmell','Hay','Irvine','Jardine','Kidd','Laird','Mair','Neil','Orr','Petrie'];
  areas text[] := array['G1 1XQ','G3 8AB','G12 9LT','G20 7PE','G41 4HB','G42 8QS','G43 2EF','G44 5JD','G51 3TR','G52 1AA','G62 7BN','G64 2DE','G66 4UW','G69 6HR','G72 0LP'];
  svc text[] := array['Bathroom installation','Plumbing repair','Unvented cylinder service','Shower installation','Leak repair'];
  k uuid; i int; j int; c uuid; ids uuid[]; v jsonb; s_id uuid; t_id uuid; seg uuid; pa uuid;
begin
  perform set_config('request.jwt.claim.sub', owner::text, true);

  -- Consent evidence reviewed for the fictional customers (new records always start unverified).
  update public.nrr_contacts set eligibility_status = 'verified_eligible', eligibility_reason = 'documented_consent'
  where client_id in (heat, elec) and (substring(customer_reference from 5)::int % 9) <> 0;

  -- A third fictional business with older, mixed-quality history.
  insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status)
    values (plumb, 'Clyde Plumbing & Bathrooms', 'Plumbing', 'Shona Rae', 'jobs@clydeplumbing.test', 10, 'active');
  insert into public.nrr_commission_agreements (client_id, effective_from, commission_bps, payment_terms_days) values (plumb, today - 400, 1000, 30);
  for i in 1..40 loop
    insert into public.nrr_contacts (client_id, email, first_name, last_name, mobile_e164, postcode, previous_service, last_purchase_date, historical_value_pence, customer_reference)
    values (plumb,
      case when i % 11 = 0 then null else lower(first_names[i] || '.' || last_names[i]) || '@plumbing-customer.test' end,
      case when i % 13 = 0 then null else first_names[i] end, last_names[i],
      case when i % 3 = 0 and i % 11 <> 0 then null else '+4477009' || lpad((500 + i)::text, 5, '0') end,
      case when i % 8 = 0 then null else areas[1 + (i % 15)] end,
      case when i % 10 = 0 then null else svc[1 + (i % 5)] end,
      case when i % 7 = 0 then null else today - (90 + i * 37) end,
      case when i % 6 = 0 then null else (15000 + i * 9100)::bigint end,
      'CPB-' || lpad(i::text, 4, '0'))
    returning id into k;
    if i % 5 <> 0 then update public.nrr_contacts set eligibility_status = 'verified_eligible', eligibility_reason = 'documented_consent' where id = k and email is not null; end if;
    if i % 4 = 0 then update public.nrr_contacts set sms_eligibility_status = 'verified_eligible', sms_consent_source = 'Signed job sheet (fictional)', sms_consent_date = today - 100 where id = k and mobile_e164 is not null; end if;
  end loop;
  -- Two records that share a mobile (a possible duplicate to review).
  insert into public.nrr_contacts (client_id, email, first_name, last_name, mobile_e164, postcode, previous_service, last_purchase_date, customer_reference)
    values (plumb, 'agnes.anderson.work@plumbing-customer.test', 'Agnes', 'Anderson', '+447700900501', 'G3 8AB', 'Leak repair', today - 200, 'CPB-0041');

  -- Completed job history: repeat customers and services with known intervals.
  foreach c in array array[heat, elec, plumb] loop
    j := 0;
    for k in select id from public.nrr_contacts where client_id = c order by customer_reference limit 18 loop
      j := j + 1;
      insert into public.nrr_jobs (client_id, contact_id, description, service_category, lead_received_on, stage, completed_on, invoiced_value_pence, attribution_status)
      values (c, k, 'Earlier work (fictional)',
        case when c = heat then (array['Boiler service','Boiler replacement','Central heating repair'])[1 + j % 3]
             when c = elec then (array['EICR inspection','Consumer unit upgrade','Fault finding'])[1 + j % 3]
             else (array['Unvented cylinder service','Bathroom installation','Plumbing repair'])[1 + j % 3] end,
        today - (400 + j * 9), 'completed', today - (380 + j * 9), 12000 + j * 4100, 'not_attributed');
      if j % 3 = 0 then
        insert into public.nrr_jobs (client_id, contact_id, description, service_category, lead_received_on, stage, completed_on, invoiced_value_pence, attribution_status)
        values (c, k, 'Repeat work (fictional)', case when c = heat then 'Boiler service' when c = elec then 'Fault finding' else 'Plumbing repair' end,
          today - (200 + j * 5), 'completed', today - (190 + j * 5), 9000 + j * 2000, 'not_attributed');
      end if;
    end loop;
  end loop;

  -- Service catalogues from the starter templates, edited and approved.
  perform public.nrr_service_catalogue_add_templates(heat, 'heating');
  perform public.nrr_service_catalogue_add_templates(elec, 'electrical');
  perform public.nrr_service_catalogue_add_templates(plumb, 'plumbing');
  perform public.nrr_service_catalogue_add_templates(plumb, 'heating');
  update public.nrr_service_catalogue set active = true,
    price_min_pence = case template_key when 'heating:boiler_service' then 8500 when 'heating:boiler_install' then 220000 when 'heating:heating_maintenance' then 12000
      when 'heating:power_flush' then 45000 when 'heating:radiators' then 30000 when 'electrical:eicr' then 18000 when 'electrical:consumer_unit' then 55000
      when 'electrical:ev_charger' then 95000 when 'electrical:rewire' then 400000 when 'electrical:fault_finding' then 9000 when 'plumbing:plumbing_repair' then 9000
      when 'plumbing:bathroom' then 650000 when 'plumbing:water_heater' then 14000 end,
    price_max_pence = case template_key when 'heating:boiler_service' then 11000 when 'heating:boiler_install' then 380000 when 'heating:heating_maintenance' then 35000
      when 'heating:power_flush' then 65000 when 'heating:radiators' then 60000 when 'electrical:eicr' then 30000 when 'electrical:consumer_unit' then 85000
      when 'electrical:ev_charger' then 140000 when 'electrical:rewire' then 900000 when 'electrical:fault_finding' then 25000 when 'plumbing:plumbing_repair' then 30000
      when 'plumbing:bathroom' then 1200000 when 'plumbing:water_heater' then 20000 end,
    service_areas = case when client_id = elec then array['G1','G3','G11','G12','G13','G14','G20','G41','G42','G44','G46','G51','G61','G73','G77'] else '{}' end
  where client_id in (heat, elec, plumb) and template_key is not null and template_key <> 'heating:radiators';
  update public.nrr_service_catalogue set match_terms = match_terms || array['shower','leak'] where client_id = plumb and template_key = 'plumbing:plumbing_repair';
  update public.nrr_service_catalogue set approved_at = now(), approved_by = owner where client_id in (heat, elec, plumb) and active and template_key <> 'heating:boiler_install' or (client_id in (heat, elec, plumb) and template_key = 'heating:boiler_install');
  -- One template left as a draft to show the approval step.
  update public.nrr_service_catalogue set approved_at = null, approved_by = null where client_id = elec and template_key = 'electrical:rewire';

  -- Cross-selling rules (approved).
  select id into s_id from public.nrr_service_catalogue where client_id = heat and template_key = 'heating:boiler_install';
  select id into t_id from public.nrr_service_catalogue where client_id = heat and template_key = 'heating:power_flush';
  insert into public.nrr_cross_sell_rules (client_id, source_service_id, target_service_id, required_evidence, min_months, max_months, rationale, weight, active)
    values (heat, s_id, t_id, 'either', 3, 36, 'A system flush protects a newer boiler when the old system was never cleaned.', 70, true);
  select id into s_id from public.nrr_service_catalogue where client_id = elec and template_key = 'electrical:consumer_unit';
  select id into t_id from public.nrr_service_catalogue where client_id = elec and template_key = 'electrical:ev_charger';
  insert into public.nrr_cross_sell_rules (client_id, source_service_id, target_service_id, required_evidence, min_months, max_months, rationale, weight, active)
    values (elec, s_id, t_id, 'either', 1, 48, 'An upgraded consumer unit usually has the capacity for a home charger.', 60, true);
  select id into s_id from public.nrr_service_catalogue where client_id = plumb and template_key = 'plumbing:bathroom';
  select id into t_id from public.nrr_service_catalogue where client_id = plumb and template_key = 'plumbing:water_heater';
  insert into public.nrr_cross_sell_rules (client_id, source_service_id, target_service_id, required_evidence, min_months, max_months, rationale, weight, active)
    values (plumb, s_id, t_id, 'completed_job', 6, 60, 'New bathrooms often rely on the cylinder; a service keeps hot water reliable.', 50, true);
  update public.nrr_cross_sell_rules set approved_at = now(), approved_by = owner where client_id in (heat, elec, plumb);

  perform public.nrr_intel_settings_save(heat, '{"high_value_pence": 150000, "max_contacts_30_days": 3}');

  -- Customer notes and tags.
  for k in select id from public.nrr_contacts where client_id = heat order by customer_reference limit 4 loop
    perform public.nrr_contact_intel_save(k, array['landlord'], owner, 'Call about annual service', today + 3, 'Fictional note: prefers calls after 5pm.');
  end loop;

  -- Scan every client.
  foreach c in array array[heat, elec, plumb] loop perform public.nrr_run_opportunity_scan(c, 'full', '{}'); end loop;

  -- Review some opportunities: approve, snooze, dismiss; a draft from the approved ones.
  select coalesce(array_agg(id), '{}') into ids from (select id from public.nrr_opportunities where client_id = heat and stage = 'new' and not contact_blocked and type in ('service_overdue', 'service_due') order by priority desc limit 4) z;
  if cardinality(ids) > 0 then
    perform public.nrr_opportunity_move(ids, 'approved', 'Reviewed with the client (fictional)');
    v := public.nrr_opportunity_create_draft(heat, ids[1:2], 'email', 'Boiler service reminders (demo draft)', 'Time for your boiler service', 'Hello {{ contact.FIRSTNAME }}, our records show your boiler service is due.', null);
  end if;
  ids := array(select id from public.nrr_opportunities where client_id = heat and stage = 'new' and type like 'dormant%' order by priority limit 1);
  if cardinality(ids) > 0 then perform public.nrr_opportunity_move(ids, 'snoozed', 'Customer on holiday', today + 21); end if;
  ids := array(select id from public.nrr_opportunities where client_id = elec and stage = 'new' order by priority limit 1);
  if cardinality(ids) > 0 then perform public.nrr_opportunity_move(ids, 'dismissed', null, null, 'Customer has moved out of the area (fictional)'); end if;
  ids := array(select id from public.nrr_opportunities where client_id = plumb and stage = 'new' order by priority desc limit 3);
  if cardinality(ids) > 0 then perform public.nrr_opportunity_move(ids, 'under_review', 'Check details with Shona'); end if;
  ids := array(select id from public.nrr_opportunities where client_id = heat and stage = 'new' order by priority desc limit 5);
  if cardinality(ids) > 0 then perform public.nrr_opportunity_update(ids, true, owner, 'Phone before emailing', null, null); end if;

  -- A saved dynamic segment.
  perform public.nrr_dynamic_segment_save(heat, null, 'Dormant 12+ months, valuable', 'Fictional demo segment',
    '{"op":"and","rules":[{"field":"dormancy_months","cmp":"gte","value":12},{"op":"or","rules":[{"field":"value_pence","cmp":"gte","value":150000},{"field":"purchased_services","cmp":"contains","value":"boiler service"}]}]}');
  perform public.nrr_dynamic_segment_save(plumb, null, 'Missing purchase history', 'Customers to ask for their last job date',
    '{"op":"and","rules":[{"field":"dormancy_months","cmp":"is_null"}]}');

  -- Scenarios (illustrative) and an audit report awaiting review.
  perform public.nrr_scenario_save(null, heat, null, 'Conservative', 'conservative', '{"database_size":25,"eligible_audience":22,"response_rate_bps":500,"qualification_rate_bps":4000,"conversion_rate_bps":3000,"average_job_value_pence":35000,"refund_rate_bps":200,"commission_bps":1000,"running_costs_pence":15000,"campaign_costs_pence":0}', true);
  perform public.nrr_scenario_save(null, heat, null, 'Moderate', 'moderate', '{"database_size":25,"eligible_audience":22,"response_rate_bps":1500,"qualification_rate_bps":5000,"conversion_rate_bps":4000,"average_job_value_pence":35000,"refund_rate_bps":100,"commission_bps":1000,"running_costs_pence":15000,"campaign_costs_pence":0}', true);
  perform public.nrr_scenario_save(null, heat, null, 'Optimistic', 'optimistic', '{"database_size":25,"eligible_audience":22,"response_rate_bps":2500,"qualification_rate_bps":6000,"conversion_rate_bps":5000,"average_job_value_pence":40000,"refund_rate_bps":100,"commission_bps":1000,"running_costs_pence":15000,"campaign_costs_pence":0}', true);
  perform public.nrr_generate_audit_report(heat, false);

  -- Prospect audits: one from a (fictional) list, one from totals only.
  pa := public.nrr_prospect_audit_create('Bothwell Boilers (prospect)', 'heating', 'records', 'Fictional demo: signed data processing agreement dated last week.', true, false, 14);
  perform public.nrr_prospect_audit_add_rows(pa, (
    select jsonb_agg(jsonb_build_object('row_number', g, 'first_name', first_names[1 + g % 40], 'last_name', last_names[1 + (g * 7) % 40],
      'email', case when g % 9 = 0 then 'not-an-email' when g % 13 = 0 then null else 'prospect' || (g % 290) || '@bothwell-customer.test' end,
      'mobile', case when g % 3 = 0 then '07700 9' || lpad((g % 99999)::text, 5, '0') end,
      'postcode', case when g % 6 = 0 then null else areas[1 + g % 15] end,
      'last_date', case when g % 8 = 0 then null else to_char(today - (30 + g * 3), 'YYYY-MM-DD') end,
      'value_pence', case when g % 5 = 0 then null else (8000 + g * 517)::text end,
      'service', (array['Boiler service','Boiler repair','Power flush','Radiators'])[1 + g % 4]))
    from generate_series(1, 300) g));
  perform public.nrr_prospect_analyse(pa, 12);
  perform public.nrr_scenario_save(null, null, pa, 'Conservative', 'conservative', '{"database_size":300,"eligible_audience":150,"response_rate_bps":300,"qualification_rate_bps":4000,"conversion_rate_bps":3000,"average_job_value_pence":30000,"refund_rate_bps":200,"commission_bps":1000,"running_costs_pence":30000}', true);
  perform public.nrr_scenario_save(null, null, pa, 'Moderate', 'moderate', '{"database_size":300,"eligible_audience":150,"response_rate_bps":600,"qualification_rate_bps":5000,"conversion_rate_bps":4000,"average_job_value_pence":30000,"refund_rate_bps":100,"commission_bps":1000,"running_costs_pence":30000}', true);
  pa := public.nrr_prospect_audit_create('Paisley Sparks Ltd (prospect)', 'electrical', 'aggregate', 'Fictional demo: totals provided by the prospect by email; no records shared.', true, false, 7);
  perform public.nrr_prospect_audit_set_aggregate(pa, '{"total":2400,"duplicates":120,"with_email":1500,"with_mobile":1700,"with_both":1100,"with_postcode":2100,"with_history":2000,"active_12m":700,"dormant_12_24m":600,"dormant_24m_plus":700,"average_value_pence":42000}');
  perform public.nrr_prospect_analyse(pa, 12);
end;
$seed$;
