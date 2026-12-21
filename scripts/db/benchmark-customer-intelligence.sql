-- =============================================================================
-- LOCAL benchmark for Customer Intelligence: 10,000 fictional customers for one
-- client, with jobs, payments, quotations, replies and a catalogue. Times the
-- scan (full, repeat, incremental), protections, audit, overview, dynamic
-- segment preview and a profile. Everything rolls back.
-- Run: su postgres -c "psql -d <local scratch db> -f scripts/db/benchmark-customer-intelligence.sql"
-- =============================================================================
\set ON_ERROR_STOP on
\timing off
set client_min_messages = warning;
begin;
create temp table bench (step text, ms numeric, detail text);
do $bench$
declare
  c uuid := gen_random_uuid(); u uuid := gen_random_uuid(); today date := (now() at time zone 'Europe/London')::date;
  t0 timestamptz; j jsonb; n int; s_boiler uuid; s_install uuid; s_flush uuid; svc text[] := array['Boiler service', 'Boiler installation', 'Power flush', 'Radiator installation', 'Plumbing repair'];
begin
  insert into auth.users (id, email, email_confirmed_at) values (u, 'nrr-bench-owner@nexai.test', now());
  perform nrr_private.grant_staff('nrr-bench-owner@nexai.test', 'owner', 'Bench Owner');
  insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status)
    values (c, 'Benchmark Heating (fictional)', 'Heating', 'Contact', 'c@bench.test', 10, 'active');

  t0 := clock_timestamp();
  insert into public.nrr_contacts (client_id, email, mobile_e164, first_name, last_name, postcode, previous_service, last_purchase_date, historical_value_pence)
  select c, 'cust' || i || '@bench.test', case when i % 3 = 0 then '+4477009' || lpad((i % 100000)::text, 5, '0') end,
    'First' || i, 'Last' || i, case when i % 11 = 0 then null else 'G' || (1 + i % 80) || ' ' || (i % 9) || 'AB' end,
    case when i % 13 = 0 then null else svc[1 + i % 5] end,
    case when i % 17 = 0 then null else today - (30 + (i * 37) % 1500) end,
    case when i % 7 = 0 then null else 5000 + (i * 977) % 400000 end
  from generate_series(1, 10000) i;
  update public.nrr_contacts set eligibility_status = 'verified_eligible', eligibility_reason = 'documented_consent' where client_id = c and (hashtext(email) % 10) <> 0;
  insert into public.nrr_jobs (client_id, contact_id, description, service_category, lead_received_on, stage, completed_on, invoiced_value_pence, attribution_status)
  select c, k.id, 'Job', svc[1 + (row_number() over ()) % 5], today - 400, 'completed', today - (20 + (hashtext(k.id::text) & 1023) % 700), 10000 + (hashtext(k.id::text) & 65535), 'attributed'
  from public.nrr_contacts k where k.client_id = c and (hashtext(k.email) % 4) = 0;
  insert into public.nrr_payments (client_id, job_id, kind, amount_pence, received_on, verification_status)
  select c, j2.id, 'final', j2.invoiced_value_pence, j2.completed_on, 'verified' from public.nrr_jobs j2 where j2.client_id = c and (hashtext(j2.id::text) % 3) = 0;
  insert into public.nrr_quotations (client_id, contact_id, reference, amount_pence, status, issued_on, recovery_stage, service_category)
  select c, k.id, 'BQ-' || row_number() over (), 50000 + (hashtext(k.id::text) & 131071), 'outstanding', today - (hashtext(k.email) & 127), 'eligible', 'Boiler installation'
  from public.nrr_contacts k where k.client_id = c and (hashtext(k.email) % 25) = 0;
  insert into public.nrr_replies (client_id, contact_id, campaign_name, target_segment, reply_text, summary, recommended_action, category, classification, conversation_stage, channel, created_at)
  select c, k.id, 'Bench', 'All', 'Interested', 'Interested', 'Call', 'interested', 'interested', 'new', 'email', now() - interval '45 days'
  from public.nrr_contacts k where k.client_id = c and (hashtext(k.email) % 50) = 0;
  insert into bench values ('seed 10,000 customers + history', extract(epoch from clock_timestamp() - t0) * 1000,
    (select count(*) || ' jobs, ' from public.nrr_jobs where client_id = c) || (select count(*) || ' payments, ' from public.nrr_payments where client_id = c)
    || (select count(*) || ' quotations' from public.nrr_quotations where client_id = c));

  analyze public.nrr_contacts; analyze public.nrr_jobs; analyze public.nrr_payments; analyze public.nrr_quotations; analyze public.nrr_replies;
  perform set_config('request.jwt.claim.sub', u::text, true);
  perform public.nrr_service_catalogue_add_templates(c, 'heating');
  update public.nrr_service_catalogue set active = true, approved_at = now(), price_min_pence = 8000, price_max_pence = 15000 where client_id = c;
  select id into s_install from public.nrr_service_catalogue where client_id = c and name = 'Boiler installation';
  select id into s_flush from public.nrr_service_catalogue where client_id = c and name = 'Power flush';
  insert into public.nrr_cross_sell_rules (client_id, source_service_id, target_service_id, min_months, max_months, rationale, active)
    values (c, s_install, s_flush, 3, 36, 'Clean system after a new boiler (fictional rule).', true);
  update public.nrr_cross_sell_rules set approved_at = now() where client_id = c;

  analyze public.nrr_service_catalogue;
  t0 := clock_timestamp(); select count(*) into n from nrr_private.contact_protections(c);
  insert into bench values ('contact protections (all customers)', extract(epoch from clock_timestamp() - t0) * 1000, n || ' rows');
  t0 := clock_timestamp(); j := public.nrr_run_opportunity_scan(c, 'full', '{}');
  insert into bench values ('full scan (first)', extract(epoch from clock_timestamp() - t0) * 1000,
    (j -> 'scan' ->> 'discovered') || ' discovered, ' || (j -> 'scan' ->> 'analysed') || ' analysed');
  t0 := clock_timestamp(); j := public.nrr_run_opportunity_scan(c, 'full', '{}');
  insert into bench values ('full scan (repeat)', extract(epoch from clock_timestamp() - t0) * 1000,
    (j -> 'scan' ->> 'discovered') || ' discovered, ' || (j -> 'scan' ->> 'updated') || ' updated');
  set local session_replication_role = replica;
  update public.nrr_opportunity_scans set started_at = now() - interval '1 hour' where client_id = c;
  update public.nrr_contacts set updated_at = now() - interval '2 hours', created_at = now() - interval '2 hours' where client_id = c;
  update public.nrr_jobs set updated_at = now() - interval '2 hours' where client_id = c;
  update public.nrr_replies set updated_at = now() - interval '2 hours' where client_id = c;
  update public.nrr_quotations set updated_at = now() - interval '2 hours' where client_id = c;
  set local session_replication_role = origin;
  update public.nrr_contacts set postcode = 'G99 9ZZ' where client_id = c and email in (select 'cust' || i || '@bench.test' from generate_series(1, 50) i);
  t0 := clock_timestamp(); j := public.nrr_run_opportunity_scan(c, 'incremental', '{}');
  insert into bench values ('incremental scan (50 changed)', extract(epoch from clock_timestamp() - t0) * 1000, (j -> 'scan' ->> 'analysed') || ' analysed');
  t0 := clock_timestamp(); j := public.nrr_database_audit(c);
  insert into bench values ('database audit', extract(epoch from clock_timestamp() - t0) * 1000, 'score ' || (j -> 'health' ->> 'score'));
  t0 := clock_timestamp(); j := public.nrr_customer_intel_overview(c);
  insert into bench values ('overview', extract(epoch from clock_timestamp() - t0) * 1000, (j -> 'opportunities' ->> 'open') || ' open opportunities');
  t0 := clock_timestamp(); j := public.nrr_dynamic_segment_preview(c, '{"op":"and","rules":[{"field":"dormancy_months","cmp":"gte","value":12},{"op":"or","rules":[{"field":"value_pence","cmp":"gte","value":100000},{"field":"purchased_services","cmp":"contains","value":"boiler service"}]}]}', 10);
  insert into bench values ('dynamic segment preview (nested)', extract(epoch from clock_timestamp() - t0) * 1000, (j ->> 'matched') || ' matched');
  t0 := clock_timestamp(); j := public.nrr_customer_profile((select id from public.nrr_contacts where client_id = c and email = 'cust100@bench.test'));
  insert into bench values ('customer profile', extract(epoch from clock_timestamp() - t0) * 1000, jsonb_array_length(j -> 'timeline') || ' timeline items');
  t0 := clock_timestamp(); perform count(*) from (select id from public.nrr_opportunities where client_id = c and stage in ('new', 'under_review') order by priority desc limit 50) z;
  insert into bench values ('opportunity page (50 rows)', extract(epoch from clock_timestamp() - t0) * 1000, null);
  select count(*), count(distinct priority) into n from public.nrr_opportunities where client_id = c;
  insert into bench values ('opportunities stored', null, n || ' rows; priority spread ' || (select min(priority) || '–' || max(priority) || ', ' || count(distinct priority) || ' distinct values' from public.nrr_opportunities where client_id = c));
  insert into bench select 'by type: ' || type, null, count(*)::text from public.nrr_opportunities where client_id = c group by type;
  insert into bench select 'priority band: ' || b, null, count(*)::text from (select case when priority >= 70 then 'high (70–100)' when priority >= 40 then 'medium (40–69)' else 'low (0–39)' end b
    from public.nrr_opportunities where client_id = c) z group by b;
end;
$bench$;
select step, round(ms) as ms, detail from bench;
rollback;
