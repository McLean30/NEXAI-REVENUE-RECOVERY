-- =============================================================================
-- Import equivalence scenario (LOCAL scratch databases only).
--
-- Runs the same awkward imports through nrr_stage_import_rows / nrr_commit_import
-- as a signed-in operator (row-level security on), then prints a normalised dump
-- of everything the imports wrote: customers, suppressions, quotations, history
-- events and import counters (no ids or timestamps). Run it on a database built
-- WITHOUT and one WITH 20261230120000_nrr_import_performance and diff the output:
-- the performance fix must not change a single result.
--
--   psql -d <scratch db> -At -v ON_ERROR_STOP=1 -f scripts/db/nrr-import-equivalence-scenario.sql > out.txt
-- =============================================================================
\set QUIET on
set client_min_messages = warning;
insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-4000-8000-0000000000a1', 'eq-owner@nexai.test', now()),
  ('00000000-0000-4000-8000-0000000000a2', 'eq-operator@nexai.test', now());
select nrr_private.grant_staff('eq-owner@nexai.test', 'owner', 'Eq Owner');
select nrr_private.grant_staff('eq-operator@nexai.test', 'operator', 'Eq Operator');
insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status) values
  ('00000000-0000-4000-8000-00000000c001', 'Eq Heating', 'Plumbing', 'Contact A', 'a@eq.test', 10, 'active'),
  ('00000000-0000-4000-8000-00000000c002', 'Eq Dental', 'Dental', 'Contact B', 'b@eq.test', 10, 'active');
insert into public.nrr_client_access (client_id, user_id, access_level) values
  ('00000000-0000-4000-8000-00000000c001', '00000000-0000-4000-8000-0000000000a2', 'manage');

-- Existing customers of client 1 (some fields blank, to be filled), and of client 2 sharing numbers.
insert into public.nrr_contacts (client_id, email, first_name, last_name, phone, mobile_e164, customer_reference, eligibility_status, permission_basis, postcode) values
  ('00000000-0000-4000-8000-00000000c001', 'ann@example.test', 'Ann', null, null, null, 'REF-ANN', 'unknown', 'not_recorded', null),
  ('00000000-0000-4000-8000-00000000c001', null, 'Phil', 'Phone', '+441414960001', null, null, 'unknown', 'not_recorded', null),
  ('00000000-0000-4000-8000-00000000c001', 'bob@example.test', 'Bob', 'Ref', null, null, 'REF-BOB', 'unknown', 'not_recorded', 'G1 1AA'),
  ('00000000-0000-4000-8000-00000000c001', 'mo@example.test', 'Mo', 'Mobile', null, '+447700900111', null, 'unknown', 'not_recorded', null),
  ('00000000-0000-4000-8000-00000000c002', 'ann@example.test', 'Other Ann', null, '+441414960009', '+447700900222', 'REF-OTHER', 'unknown', 'not_recorded', null),
  ('00000000-0000-4000-8000-00000000c002', null, 'Other Phone', null, '+441414960002', null, 'REF-NEW1', 'unknown', 'not_recorded', null);

create temp table eq_imports (n int, id uuid, strategy text, rows jsonb);
insert into eq_imports values
-- Import 1: fill blanks. Matches by email, phone, reference and mobile; fills empty fields; a later
-- row matches a telephone that was only just filled in; in-file duplicates; quotations; opt-outs.
(1, '00000000-0000-4000-8000-0000000e0001', 'fill_blanks', '[
 {"row_number":2,"email":"ANN@example.test ","last_name":"Smith","phone":"+441414960101","postcode":"g2 2bb","last_completed_service":"Boiler service","last_service_date":"2025-03-01","quote_refs":["Q-ANN"],"eligibility_status":"unknown","permission_basis":"not_recorded","additional_fields":{}},
 {"row_number":3,"email":null,"phone":"+441414960001","last_name":"Changed","postcode":"G3 3CC","mobile":"+447700900333","eligibility_status":"unknown","permission_basis":"not_recorded","additional_fields":{}},
 {"row_number":4,"email":null,"phone":"+441414960101","first_name":"Matches filled phone","eligibility_status":"unknown","permission_basis":"not_recorded","additional_fields":{}},
 {"row_number":5,"email":null,"customer_reference":"REF-BOB","phone":"+441414960555","first_name":"Bob by ref","quote_refs":["Q-BOB"],"eligibility_status":"unknown","permission_basis":"not_recorded","additional_fields":{}},
 {"row_number":6,"email":null,"mobile":"+447700900111","first_name":"Mo by mobile","historical_value_pence":12345,"eligibility_status":"unknown","permission_basis":"not_recorded","additional_fields":{}},
 {"row_number":7,"email":"new1@example.test","first_name":"New","phone":"+441414960002","customer_reference":"REF-NEW1","eligibility_status":"soft_opt_in_recorded","permission_basis":"soft_opt_in","consent_date":"2025-01-01","consent_source":"Invoice","quote_refs":["Q-N1","Q-N1B"],"additional_fields":{"Boiler":"Worcester"}},
 {"row_number":8,"email":"new1@example.test","first_name":"New duplicate","quote_refs":["Q-N1-DUP"],"eligibility_status":"unknown","permission_basis":"not_recorded","additional_fields":{}},
 {"row_number":9,"email":null,"phone":"+441414960777","first_name":"Phone only","quote_refs":["Q-PH"],"eligibility_status":"unknown","permission_basis":"not_recorded","additional_fields":{}},
 {"row_number":10,"email":null,"phone":"+441414960777","first_name":"Phone only dup","quote_refs":["Q-PH-DUP"],"eligibility_status":"unknown","permission_basis":"not_recorded","additional_fields":{}},
 {"row_number":11,"email":"optout@example.test","first_name":"Opted","suppress_reason":"unsubscribed","eligibility_status":"unknown","permission_basis":"not_recorded","additional_fields":{}},
 {"row_number":12,"email":"sms@example.test","mobile":"+447700900444","sms_eligibility_status":"consent_recorded","sms_consent_date":"2025-02-02","sms_consent_source":"Form","eligibility_status":"unknown","permission_basis":"not_recorded","additional_fields":{}},
 {"row_number":13,"email":"smsnoevidence@example.test","mobile":"+447700900445","sms_eligibility_status":"consent_recorded","eligibility_status":"unknown","permission_basis":"not_recorded","additional_fields":{}},
 {"row_number":14,"email":"smsout@example.test","mobile":"+447700900446","sms_opt_out":true,"eligibility_status":"unknown","permission_basis":"not_recorded","additional_fields":{}},
 {"row_number":15,"email":null,"mobile":"+447700900222","first_name":"Same mobile as other client","eligibility_status":"unknown","permission_basis":"not_recorded","additional_fields":{}},
 {"row_number":16,"email":null,"customer_reference":"REF-OTHER","phone":"+441414960888","first_name":"Same ref as other client","eligibility_status":"unknown","permission_basis":"not_recorded","additional_fields":{}},
 {"row_number":17,"email":"landline@example.test","phone":"+441414960999","sms_eligibility_status":"consent_recorded","sms_consent_date":"2025-02-02","sms_consent_source":"Form","eligibility_status":"unknown","permission_basis":"not_recorded","additional_fields":{}},
 {"row_number":18,"email":"mobphone@example.test","phone":"+447700900447","sms_opt_out":true,"eligibility_status":"unknown","permission_basis":"not_recorded","additional_fields":{}},
 {"row_number":19,"email":"objection@example.test","suppress_reason":"marketing_objection","eligibility_status":"unknown","permission_basis":"not_recorded","additional_fields":{}},
 {"row_number":20,"email":null,"phone":"+441414960002","first_name":"Matches client 2 phone only","eligibility_status":"unknown","permission_basis":"not_recorded","additional_fields":{}}
]'),
-- Import 2: skip existing. Existing customers are never touched; new ones are created.
(2, '00000000-0000-4000-8000-0000000e0002', 'skip', '[
 {"row_number":2,"email":"ann@example.test","last_name":"Should not apply","eligibility_status":"unknown","permission_basis":"not_recorded","additional_fields":{}},
 {"row_number":3,"email":"new2@example.test","first_name":"Second","quote_refs":["Q-ANN"],"eligibility_status":"unknown","permission_basis":"not_recorded","additional_fields":{}},
 {"row_number":4,"email":null,"phone":"+441414960777","first_name":"Now existing","quote_refs":["Q-PH2"],"eligibility_status":"unknown","permission_basis":"not_recorded","additional_fields":{}},
 {"row_number":5,"email":"optout@example.test","suppress_reason":"unsubscribed","eligibility_status":"unknown","permission_basis":"not_recorded","additional_fields":{}}
]');

-- Run both imports as the operator (row-level security applies).
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000a2', false);
grant select on eq_imports to authenticated;
create temp table eq_results (n int, result jsonb);
grant all on eq_results to authenticated;
set role authenticated;
do $$
declare i record; res jsonb;
begin
  for i in select * from eq_imports order by n loop
    insert into public.nrr_contact_imports (id, client_id, file_name, file_size_bytes, file_sha256, total_rows, existing_strategy)
    values (i.id, '00000000-0000-4000-8000-00000000c001', 'eq' || i.n || '.csv', 1000, encode(sha256(convert_to(i.id::text, 'UTF8')), 'hex'), jsonb_array_length(i.rows), i.strategy);
    perform public.nrr_stage_import_rows(i.id, i.rows);
    res := public.nrr_commit_import(i.id, jsonb_array_length(i.rows));
    insert into eq_results values (i.n, res);
  end loop;
end;
$$;
reset role;

\set QUIET off
select 'RESULT ' || n || ' ' || result::text from eq_results order by n;
select 'CONTACT ' || cl.business_name || ' | ' || concat_ws(' | ', c.email, c.first_name, c.last_name, c.phone, c.mobile_e164, c.customer_reference,
  c.postcode, c.last_completed_service, c.last_service_date, c.historical_value_pence, c.eligibility_status, c.permission_basis, c.consent_date,
  c.consent_source, c.sms_eligibility_status, c.sms_consent_date, c.sms_consent_source, array_to_string(c.outstanding_quote_refs, ','),
  c.additional_fields::text, (select n from eq_imports where id = c.first_import_id), c.first_import_row, (select n from eq_imports where id = c.last_import_id)) as line
from public.nrr_contacts c join public.nrr_clients cl on cl.id = c.client_id
order by line;
select 'SUPPRESSION ' || cl.business_name || ' | ' || concat_ws(' | ', s.channel, s.email, s.phone_e164, s.reason, s.source, (select n from eq_imports where id = s.import_id), s.notes) as line
from public.nrr_contact_suppressions s join public.nrr_clients cl on cl.id = s.client_id order by line;
select 'QUOTATION ' || cl.business_name || ' | ' || concat_ws(' | ', q.reference, q.source, coalesce(c.email, c.phone, c.mobile_e164, '(no customer)'), q.recovery_stage) as line
from public.nrr_quotations q join public.nrr_clients cl on cl.id = q.client_id left join public.nrr_contacts c on c.id = q.contact_id order by line;
select 'EVENT ' || cl.business_name || ' | ' || concat_ws(' | ', coalesce(c.email, c.phone, c.mobile_e164), e.event_type, e.summary, e.source, e.actor_name) as line
from public.nrr_contact_events e join public.nrr_clients cl on cl.id = e.client_id left join public.nrr_contacts c on c.id = e.contact_id order by line;
select 'IMPORT ' || concat_ws(' | ', (select n from eq_imports where id = i.id), i.status, i.created_count, i.updated_count, i.existing_skipped_count, i.suppressions_added) as line
from public.nrr_contact_imports i order by line;
select 'STAGED_LEFT ' || count(*) from public.nrr_contact_import_rows;
