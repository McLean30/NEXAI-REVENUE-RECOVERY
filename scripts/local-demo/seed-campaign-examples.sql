-- =============================================================================
-- FICTIONAL campaign examples for the isolated local demo and the staging
-- project ONLY (never the shared or Production database; never approved).
--
-- Two invented businesses, each with two individually personalised email
-- campaigns (the pilot route) built on the existing personalisation rules:
--   * a completed-service campaign (basis "completed_service");
--   * an outstanding-quotation campaign (basis "quote"), which can never be
--     described as completed work.
-- Each audience deliberately includes:
--   * customers with every verified fact (first name, business, a recorded
--     completed service or a recorded quotation);
--   * a customer EXCLUDED because a required fact is missing;
--   * a customer who has OPTED OUT, excluded from all marketing by suppression.
-- The wording uses only verified facts: no offers, discounts, prices or
-- appointments, and no "there" fallback (a missing first name holds the email).
-- The unsubscribe link is NOT written into the templates: on the individually
-- personalised route NRR adds each recipient's own signed link and one-click
-- header automatically. (The bulk Brevo route instead relies on Brevo's
-- {{ unsubscribe }} tag, added by NRR 03 and checked before any send.)
-- All addresses use the reserved .test domain. Run by setup-db.sh (local demo)
-- and included in scripts/staging/03-staging-seed.sql.
-- =============================================================================
\set ON_ERROR_STOP on

do $seed$
declare
  heat uuid := (select id from public.nrr_clients where business_name = 'Glasgow Heating Solutions');
  elec uuid := (select id from public.nrr_clients where business_name = 'Glasgow Electrical Services');
  -- Glasgow Heating Solutions
  h1 uuid := gen_random_uuid(); h2 uuid := gen_random_uuid(); h3 uuid := gen_random_uuid(); h4 uuid := gen_random_uuid(); h5 uuid := gen_random_uuid(); h6 uuid := gen_random_uuid();
  -- Glasgow Electrical Services
  e1 uuid := gen_random_uuid(); e2 uuid := gen_random_uuid(); e3 uuid := gen_random_uuid(); e4 uuid := gen_random_uuid(); e5 uuid := gen_random_uuid(); e6 uuid := gen_random_uuid();
  seg_hs uuid := gen_random_uuid(); seg_hq uuid := gen_random_uuid(); seg_es uuid := gen_random_uuid(); seg_eq uuid := gen_random_uuid();
  completed_tpl text := E'Hi {{first_name}},\n\nThank you for choosing us: {{history_sentence}}. If you need anything else, or would like us to take a look at something, just reply to this email.\n\nKind regards,\n{{business_name}}';
  quote_tpl text := E'Hi {{first_name}},\n\nJust a quick note: {{history_sentence}} (reference {{quote_reference}}), and we wanted to check whether you would still like to go ahead. If you have any questions, just reply to this email.\n\nKind regards,\n{{business_name}}';
begin
  if heat is null or elec is null or to_regprocedure('nrr_private.personalisation_context(uuid, text)') is null then return; end if;

  insert into public.nrr_contacts (id, client_id, email, first_name, last_name, last_completed_service, last_service_date) values
    -- completed services
    (h1, heat, 'fiona.campbell@example-heating.test', 'Fiona', 'Campbell', 'annual boiler service', current_date - 330),
    (h2, heat, 'gregor.wallace@example-heating.test', 'Gregor', 'Wallace', 'radiator power flush', current_date - 210),
    -- outstanding quotations (no completed work recorded)
    (h3, heat, 'hamish.grant@example-heating.test', 'Hamish', 'Grant', null, null),
    (h4, heat, 'isla.mcleod@example-heating.test', 'Isla', 'McLeod', null, null),
    -- excluded: no verified first name
    (h5, heat, 'no-first-name@example-heating.test', null, 'Ferguson', 'annual boiler service', current_date - 300),
    -- excluded: opted out of marketing
    (h6, heat, 'shona.boyd@example-heating.test', 'Shona', 'Boyd', 'annual boiler service', current_date - 360),
    (e1, elec, 'iain.murray@example-electrical.test', 'Iain', 'Murray', 'electrical installation condition report', current_date - 400),
    (e2, elec, 'mhairi.ross@example-electrical.test', 'Mhairi', 'Ross', 'outdoor lighting installation', current_date - 150),
    (e3, elec, 'kirsty.paterson@example-electrical.test', 'Kirsty', 'Paterson', null, null),
    (e4, elec, 'duncan.reid@example-electrical.test', 'Duncan', 'Reid', null, null),
    -- excluded: no recorded completed service (the campaign's required fact)
    (e5, elec, 'callum.kerr@example-electrical.test', 'Callum', 'Kerr', null, null),
    -- excluded: opted out of marketing
    (e6, elec, 'ailsa.munro@example-electrical.test', 'Ailsa', 'Munro', 'consumer unit replacement', current_date - 280);

  -- Fictional consent evidence (the seed runs as the database owner).
  update public.nrr_contacts set eligibility_status = 'verified_eligible', eligibility_reason = 'documented_consent', permission_basis = 'consent',
    consent_date = current_date - 500, consent_source = 'Fictional signed form (demo)'
  where id in (h1, h2, h3, h4, h5, h6, e1, e2, e3, e4, e5, e6);
  -- The opted-out customers: an active email suppression for their own business only.
  update public.nrr_contacts set opt_out_exercised = true where id in (h6, e6);
  insert into public.nrr_contact_suppressions (client_id, email, reason, source, channel, notes) values
    (heat, 'shona.boyd@example-heating.test', 'unsubscribed', 'manual', 'email', 'Fictional: unsubscribed from marketing emails.'),
    (elec, 'ailsa.munro@example-electrical.test', 'unsubscribed', 'manual', 'email', 'Fictional: unsubscribed from marketing emails.');

  -- Recorded quotations (outstanding). Amounts are stored on the record only; the emails never mention prices.
  insert into public.nrr_quotations (client_id, contact_id, reference, description, amount_pence, status, issued_on, source) values
    (heat, h3, 'GHS-CX-2041', 'replacement combi boiler', 210000, 'outstanding', current_date - 38, 'manual'),
    (heat, h4, 'GHS-CX-2047', 'bathroom radiator replacement', 46000, 'outstanding', current_date - 21, 'manual'),
    (elec, e3, 'GES-CX-3102', 'consumer unit replacement', 72000, 'outstanding', current_date - 45, 'manual'),
    (elec, e4, 'GES-CX-3110', 'electric vehicle charger installation', 98000, 'outstanding', current_date - 17, 'manual');

  insert into public.nrr_segments (id, client_id, name, kind, rule) values
    (seg_hs, heat, 'FICTIONAL: past service customers (example)', 'membership', '{"source":"demo"}'),
    (seg_hq, heat, 'FICTIONAL: open quotations (example)', 'membership', '{"source":"demo"}'),
    (seg_es, elec, 'FICTIONAL: past service customers (example)', 'membership', '{"source":"demo"}'),
    (seg_eq, elec, 'FICTIONAL: open quotations (example)', 'membership', '{"source":"demo"}');
  insert into public.nrr_segment_members (segment_id, client_id, contact_id)
    select seg_hs, heat, unnest(array[h1, h2, h5, h6]) union all
    select seg_hq, heat, unnest(array[h3, h4, h6]) union all
    select seg_es, elec, unnest(array[e1, e2, e5, e6]) union all
    select seg_eq, elec, unnest(array[e3, e4, e6]);

  -- Unapproved drafts on the individually personalised route.
  insert into public.nrr_campaigns (client_id, name, target_segment, subject, email_body, segment_id, personalisation_basis, delivery_mode) values
    (heat, 'FICTIONAL EXAMPLE: after a completed service', 'FICTIONAL: past service customers (example)', 'Thank you from Glasgow Heating Solutions', completed_tpl, seg_hs, 'completed_service', 'individual_personalised'),
    (heat, 'FICTIONAL EXAMPLE: open quotation follow-up', 'FICTIONAL: open quotations (example)', 'Your quotation from Glasgow Heating Solutions', quote_tpl, seg_hq, 'quote', 'individual_personalised'),
    (elec, 'FICTIONAL EXAMPLE: after a completed service', 'FICTIONAL: past service customers (example)', 'Thank you from Glasgow Electrical Services', completed_tpl, seg_es, 'completed_service', 'individual_personalised'),
    (elec, 'FICTIONAL EXAMPLE: open quotation follow-up', 'FICTIONAL: open quotations (example)', 'Your quotation from Glasgow Electrical Services', quote_tpl, seg_eq, 'quote', 'individual_personalised');
end;
$seed$;
