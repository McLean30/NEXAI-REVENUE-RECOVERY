-- =============================================================================
-- FICTIONAL personalisation demo for the LOCAL populated demo only.
-- A quotation follow-up email campaign and an SMS service reminder for Glasgow
-- Heating Solutions, each with a segment that mixes customers who have the
-- verified facts and customers who don't (no first name, a title as a first
-- name, a quote description with a price, no history). Requires migration
-- 20261224120000. NEVER run against a shared or Production database.
-- =============================================================================
\set ON_ERROR_STOP on

do $seed$
declare
  owner uuid := current_setting('demo.owner')::uuid;
  heat uuid := (select id from public.nrr_clients where business_name = 'Glasgow Heating Solutions');
  seg uuid := gen_random_uuid(); camp uuid := gen_random_uuid(); sms uuid := gen_random_uuid();
  k1 uuid := gen_random_uuid(); k2 uuid := gen_random_uuid(); k3 uuid := gen_random_uuid(); k4 uuid := gen_random_uuid(); k5 uuid := gen_random_uuid(); k6 uuid := gen_random_uuid();
begin
  if to_regprocedure('nrr_private.personalisation_context(uuid, text)') is null then return; end if;
  insert into public.nrr_contacts (id, client_id, email, first_name, last_name, last_completed_service, last_service_date, mobile_e164) values
    (k1, heat, 'eilidh.pz@example.test', 'Eilidh', 'Morrison', null, null, '+447700900811'),
    (k2, heat, 'callum.pz@example.test', 'CALLUM', 'Reid', 'annual boiler service', '2025-03-14', '+447700900812'),
    (k3, heat, 'no-name.pz@example.test', null, 'Fraser', 'radiator power flush', '2026-02-03', '+447700900813'),
    (k4, heat, 'title.pz@example.test', 'Mr', 'Kerr', null, null, null),
    (k5, heat, 'priya.pz@example.test', 'Priya', 'Nair', null, null, null),
    (k6, heat, 'ross.pz@example.test', 'Ross', 'Duncan', null, null, null);
  -- Fictional consent evidence (the seed runs as the database owner).
  update public.nrr_contacts set eligibility_status = 'verified_eligible', eligibility_reason = 'documented_consent', permission_basis = 'consent',
    consent_date = current_date - 200, consent_source = 'Fictional signed form' where id in (k1, k2, k3, k4, k5, k6);
  insert into public.nrr_quotations (client_id, contact_id, reference, description, amount_pence, status, issued_on, source) values
    (heat, k1, 'GHS-PZ-1001', 'new combi boiler installation', 235000, 'outstanding', current_date - 75, 'manual'),
    (heat, k4, 'GHS-PZ-1002', 'smart thermostat upgrade', 32000, 'expired', current_date - 140, 'manual'),
    (heat, k5, 'GHS-PZ-1003', 'Boiler £2,350 incl. VAT', 235000, 'outstanding', current_date - 30, 'manual');
  insert into public.nrr_segments (id, client_id, name, kind, rule) values (seg, heat, 'Personalisation demo', 'membership', '{"source":"demo"}');
  insert into public.nrr_segment_members (segment_id, client_id, contact_id) select seg, heat, unnest(array[k1, k2, k3, k4, k5, k6]);
  insert into public.nrr_campaigns (id, client_id, name, target_segment, subject, email_body, segment_id, personalisation_basis) values
    (camp, heat, 'Quotation follow-up (personalisation demo)', 'Personalisation demo', 'Your quotation from Glasgow Heating Solutions',
     E'Hi {{ contact.FIRSTNAME|default:"there" }},\n\nWe recently sent you a quotation and wanted to check whether you are still looking to get the work done. If you have any questions, just reply to this email.\n\nKind regards,\nGlasgow Heating Solutions',
     seg, 'quote');
  insert into public.nrr_sms_campaigns (id, client_id, name, body, segment_id, personalisation_basis) values
    (sms, heat, 'Service reminder (personalisation demo)', 'Hi {{first_name}}, {{history_sentence}}. Would you like us to check availability for this year''s service? Glasgow Heating Solutions. Reply STOP to opt out.', seg, 'completed_service');
end;
$seed$;
