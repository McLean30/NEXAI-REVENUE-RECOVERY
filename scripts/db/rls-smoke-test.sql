-- RLS smoke test for the initial schema. Runs inside a transaction and rolls back.
-- Uses fictional UUIDs and data only.
\set ON_ERROR_STOP on
begin;

-- Fixtures (inserted as the superuser, bypassing RLS)
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'owner@nexai.example'),
  ('00000000-0000-0000-0000-0000000000b1', 'operator.one@nexai.example'),
  ('00000000-0000-0000-0000-0000000000c1', 'operator.two@nexai.example'),
  ('00000000-0000-0000-0000-0000000000d1', 'outsider@nexai.example');
insert into public.internal_users (id, full_name, email, role) values
  ('00000000-0000-0000-0000-0000000000a1', 'Demo Owner', 'owner@nexai.example', 'owner'),
  ('00000000-0000-0000-0000-0000000000b1', 'Operator One', 'operator.one@nexai.example', 'operator'),
  ('00000000-0000-0000-0000-0000000000c1', 'Operator Two', 'operator.two@nexai.example', 'operator');
-- (d1 has an auth account but no internal_users row: must see nothing.)
insert into public.clients (id, business_name, industry, commission_rate, status) values
  ('10000000-0000-0000-0000-000000000001', 'Client One Ltd', 'Dental', 10, 'active'),
  ('10000000-0000-0000-0000-000000000002', 'Client Two Ltd', 'Automotive', 7.5, 'active');
insert into public.client_staff_access (client_id, internal_user_id, access_level) values
  ('10000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000b1', 'manage'),
  ('10000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-0000000000c1', 'manage');
insert into public.campaigns (id, client_id, name) values
  ('20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'Client One campaign'),
  ('20000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000002', 'Client Two campaign');

create temp table results (check_name text, passed boolean);
grant all on results to authenticated, anon;

-- Commission arithmetic: £1,234.55 at 7.5% = £92.59125 -> £92.59 ; £100.10 at 12.5% = 1251.25p -> 1251p ; 333p at 50% = 166.5 -> 167p
insert into public.sales_records (id, client_id, enquiry_reference, sale_status, confirmed_amount_pence) values
  ('30000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'ENQ-1', 'sale_confirmed', 123455),
  ('30000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000001', 'ENQ-2', 'sale_confirmed', 10010),
  ('30000000-0000-0000-0000-000000000003', '10000000-0000-0000-0000-000000000001', 'ENQ-3', 'sale_confirmed', 333);
insert into public.commission_records (client_id, sales_record_id, commission_rate, sale_amount_pence) values
  ('10000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000001', 7.5, 123455),
  ('10000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000002', 12.5, 10010),
  ('10000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000003', 50, 333);
insert into results select 'commission rounding half-up', array_agg(commission_amount_pence order by sale_amount_pence desc) = array[9259, 1251, 167]::bigint[] from public.commission_records;

-- Composite FK: cannot attach Client Two's campaign to Client One
do $$ begin
  insert into public.campaign_events (campaign_id, client_id, event_type)
  values ('20000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000001', 'test');
  insert into results values ('composite FK blocks cross-client link', false);
exception when foreign_key_violation then
  insert into results values ('composite FK blocks cross-client link', true);
end $$;

-- Operator One
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000b1';
insert into results select 'operator sees only assigned client', array_agg(business_name order by business_name) = array['Client One Ltd'] from public.clients;
insert into results select 'operator sees only assigned campaigns', count(*) = 1 from public.campaigns;
update public.clients set internal_notes = 'tampered' where id = '10000000-0000-0000-0000-000000000002';
do $$ begin
  insert into public.campaigns (client_id, name) values ('10000000-0000-0000-0000-000000000002', 'Injected campaign');
  insert into results values ('operator cannot insert into other client by passing its client_id', false);
exception when insufficient_privilege then
  insert into results values ('operator cannot insert into other client by passing its client_id', true);
end $$;
do $$ begin
  delete from public.clients where id = '10000000-0000-0000-0000-000000000001';
  insert into results select 'clients cannot be deleted via API', not exists (select 1 from public.clients where id = '10000000-0000-0000-0000-000000000001') = false;
end $$;
insert into results select 'operator cannot read audit log', count(*) = 0 from public.audit_events;
-- Operator creates a new client and immediately has access to it (creator grant)
insert into public.clients (business_name, industry, commission_rate) values ('Operator Created Ltd', 'Retail', 5);
insert into results select 'operator can see client they created', exists (select 1 from public.clients where business_name = 'Operator Created Ltd');
do $$ begin
  insert into public.clients (business_name, industry, commission_rate, created_by)
  values ('Spoofed Creator Ltd', 'Retail', 5, '00000000-0000-0000-0000-0000000000c1');
  insert into results values ('created_by cannot be spoofed', false);
exception when insufficient_privilege then
  insert into results values ('created_by cannot be spoofed', true);
end $$;
reset role;

-- Outsider (auth account but not staff)
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000d1';
insert into results select 'non-staff account sees no clients', count(*) = 0 from public.clients;
do $$ begin
  insert into public.clients (business_name, industry, commission_rate) values ('Should Fail Ltd', 'Retail', 5);
  insert into results values ('non-staff cannot create clients', false);
exception when insufficient_privilege then
  insert into results values ('non-staff cannot create clients', true);
end $$;
reset role;

-- Anonymous
set local role anon;
do $$ begin
  perform 1 from public.clients;
  insert into results values ('anon has no table access', false);
exception when insufficient_privilege then
  insert into results values ('anon has no table access', true);
end $$;
reset role;

-- Owner sees all clients and the audit log
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000a1';
insert into results select 'owner sees all clients', count(*) = 3 from public.clients;
insert into results select 'other client unchanged by operator update attempt', internal_notes is distinct from 'tampered' from public.clients where id = '10000000-0000-0000-0000-000000000002';
insert into results select 'audit log captured changes', count(*) > 0 from public.audit_events;
reset role;

select check_name, case when passed then 'PASS' else 'FAIL' end as result from results;
select coalesce(bool_or(not passed), false) as has_failures from results \gset
rollback;
\if :has_failures
  do $$ begin raise exception 'RLS smoke test FAILED'; end $$;
\else
  \echo 'RLS smoke test passed'
\endif
