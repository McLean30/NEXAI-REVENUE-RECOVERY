-- =============================================================================
-- Mandatory personalisation: verified context (first name, business, quote vs
-- completed service, source ids), cross-client isolation, campaign exclusions,
-- basis changes clearing approval, preview, follow-up audience and dispatch hold.
-- Ends with NRR_RLS_REPORT (all rolled back). LOCAL only.
-- =============================================================================
create temp table if not exists t_results (name text, ok boolean, detail text);
grant all on t_results to public;
create or replace function pg_temp.ck(p_name text, p_ok boolean, p_detail text default null) returns void language sql as $$ insert into t_results values (p_name, coalesce(p_ok, false), p_detail); $$;
create or replace function pg_temp.as_user(p uuid) returns void language plpgsql as $$ begin perform set_config('request.jwt.claim.sub', p::text, true); execute 'set local role authenticated'; end $$;
create or replace function pg_temp.raises(q text, pat text) returns boolean language plpgsql as $$ begin execute q; return false; exception when others then return sqlerrm ~* pat; end $$;

do $test$
declare
  sec text := 'personalisation-test-secret-0123456789ab';
  u_owner uuid := gen_random_uuid(); u_op uuid := gen_random_uuid(); u_out uuid := gen_random_uuid(); u_view uuid := gen_random_uuid();
  ca uuid := gen_random_uuid(); cb uuid := gen_random_uuid();
  k_sarah uuid := gen_random_uuid(); k_none uuid := gen_random_uuid(); k_john uuid := gen_random_uuid(); k_mr uuid := gen_random_uuid(); k_price uuid := gen_random_uuid();
  k_other uuid := gen_random_uuid(); k_acc uuid := gen_random_uuid();
  seg uuid := gen_random_uuid(); camp uuid := gen_random_uuid(); sent_camp uuid := gen_random_uuid(); q1 uuid := gen_random_uuid(); job1 uuid := gen_random_uuid();
  j jsonb; v jsonb; seq public.nrr_followup_sequences; en uuid; att uuid; n int; ok boolean;
  passed int; failed int; report text;
begin
  insert into auth.users (id, email, email_confirmed_at) values (u_owner, 'nrr-pz-owner@nexai.test', now()), (u_op, 'nrr-pz-op@nexai.test', now()),
    (u_out, 'nrr-pz-out@nexai.test', now()), (u_view, 'nrr-pz-view@nexai.test', now());
  perform nrr_private.grant_staff('nrr-pz-owner@nexai.test', 'owner', 'PZ Owner');
  perform nrr_private.grant_staff('nrr-pz-op@nexai.test', 'operator', 'PZ Operator');
  perform nrr_private.grant_staff('nrr-pz-out@nexai.test', 'operator', 'PZ Outsider');
  perform nrr_private.grant_staff('nrr-pz-view@nexai.test', 'operator', 'PZ Viewer');
  insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status) values
    (ca, 'Example Heating', 'Heating', 'Office', 'office@example-heating.test', 10, 'active'), (cb, 'Other Electrical', 'Electrical', 'Office', 'office@other.test', 10, 'active');
  insert into public.nrr_client_access (client_id, user_id, access_level) values (ca, u_op, 'manage'), (cb, u_out, 'manage'), (ca, u_view, 'view');
  insert into public.nrr_contacts (id, client_id, email, first_name, last_name, last_completed_service, last_service_date, previous_service, last_purchase_date) values
    (k_sarah, ca, 'sarah@pz.test', 'Sarah', 'Jones', null, null, null, null),
    (k_none, ca, 'none@pz.test', null, 'Smith', 'boiler service', '2026-03-12', null, null),
    (k_john, ca, 'john@pz.test', 'JOHN', 'Brown', 'boiler service', '2026-03-12', null, null),
    (k_mr, ca, 'mr@pz.test', 'Mr', 'Green', null, null, 'radiator flush', '2025-11-02'),
    (k_price, ca, 'price@pz.test', 'Priya', 'Patel', 'boiler service £85', '2026-01-10', null, null),
    (k_acc, ca, 'acc@pz.test', 'Adam', 'Reid', null, null, null, null),
    (k_other, cb, 'other@pz.test', 'Olivia', 'Grey', 'rewire', '2026-02-01', null, null);
  insert into public.nrr_quotations (id, client_id, contact_id, reference, description, amount_pence, status, issued_on) values
    (q1, ca, k_sarah, 'Q-PZ-1', 'new boiler installation', 240000, 'outstanding', '2026-09-01'),
    (gen_random_uuid(), ca, k_price, 'Q-PZ-2', 'Boiler £2,400 incl. VAT', 240000, 'outstanding', '2026-09-02'),
    (gen_random_uuid(), ca, k_acc, 'Q-PZ-3', 'consumer unit upgrade', 90000, 'accepted', '2026-08-01');
  insert into public.nrr_jobs (id, client_id, contact_id, description, stage, completed_on) values
    (job1, ca, k_john, 'annual boiler service', 'completed', '2026-03-14'),
    (gen_random_uuid(), ca, k_sarah, 'boiler installation (quote only)', 'quotation_issued', null);

  update public.nrr_contacts set eligibility_status = 'verified_eligible', eligibility_reason = 'documented_consent' where client_id = ca;
  update public.nrr_contacts set mobile_e164 = case when id = k_sarah then '+447700900711' else '+447700900712' end, sms_eligibility_status = 'verified_eligible',
    sms_consent_source = 'Fictional form', sms_consent_date = current_date - 20 where id in (k_sarah, k_none);

  -- 1. Names
  perform pg_temp.ck('first name kept', nrr_private.usable_first_name(' Sarah ') = 'Sarah');
  perform pg_temp.ck('capitals normalised (JOHN -> John), mixed case kept', nrr_private.usable_first_name('JOHN') = 'John' and nrr_private.usable_first_name('McDonald') = 'McDonald');
  perform pg_temp.ck('titles and placeholders are not first names', nrr_private.usable_first_name('Mr') is null and nrr_private.usable_first_name('Customer') is null
    and nrr_private.usable_first_name('') is null and nrr_private.usable_first_name('j.smith@x.test') is null and nrr_private.usable_first_name('{{first_name}}') is null);
  perform pg_temp.ck('history text with a price, date or link is unusable', nrr_private.usable_history_text('boiler service £85') is null
    and nrr_private.usable_history_text('service on 12/03/2026') is null and nrr_private.usable_history_text('see www.x.test') is null
    and nrr_private.usable_history_text('annual boiler service') = 'annual boiler service');

  -- 2. Contexts
  v := nrr_private.personalisation_context(k_sarah, 'first_name');
  perform pg_temp.ck('first-name basis: verified, no history needed', (v ->> 'ok')::boolean and v ->> 'first_name' = 'Sarah' and v ->> 'business_name' = 'Example Heating' and v -> 'history' = 'null'::jsonb, v::text);
  v := nrr_private.personalisation_context(k_none, 'completed_service');
  perform pg_temp.ck('no first name: not verified, history alone is not enough', not (v ->> 'ok')::boolean and v -> 'missing' ? 'no_first_name' and v ->> 'reason' ~ 'No first name', v::text);
  v := nrr_private.personalisation_context(k_sarah, 'quote');
  perform pg_temp.ck('quote basis: the outstanding quotation with its source id', (v ->> 'ok')::boolean and v -> 'history' ->> 'type' = 'quote'
    and v -> 'history' ->> 'description' = 'new boiler installation' and v ->> 'source_id' = 'quotation:' || q1 and v -> 'history' ->> 'date' = '2026-09-01', v::text);
  v := nrr_private.personalisation_context(k_sarah, 'completed_service');
  perform pg_temp.ck('a quotation is never treated as completed work', not (v ->> 'ok')::boolean and v -> 'missing' ? 'no_completed_service', v::text);
  v := nrr_private.personalisation_context(k_acc, 'quote');
  perform pg_temp.ck('an accepted quotation is not a quote to chase', not (v ->> 'ok')::boolean and v -> 'missing' ? 'no_quote', v::text);
  v := nrr_private.personalisation_context(k_john, 'completed_service');
  perform pg_temp.ck('completed job first (source job:<id>), name normalised', (v ->> 'ok')::boolean and v ->> 'first_name' = 'John'
    and v ->> 'source_id' = 'job:' || job1 and v -> 'history' ->> 'description' = 'annual boiler service' and v -> 'history' ->> 'date' = '2026-03-14', v::text);
  v := nrr_private.personalisation_context(k_mr, 'completed_service');
  perform pg_temp.ck('title as first name: held for review', not (v ->> 'ok')::boolean and v -> 'missing' ? 'unusable_first_name', v::text);
  v := nrr_private.personalisation_context(k_price, 'quote');
  perform pg_temp.ck('quotation description with a price: held, never quoted', not (v ->> 'ok')::boolean and v -> 'missing' ? 'quote_description_unusable', v::text);
  v := nrr_private.personalisation_context(k_price, 'completed_service');
  perform pg_temp.ck('service text with a price: held', not (v ->> 'ok')::boolean and v -> 'missing' ? 'service_description_unusable', v::text);
  perform pg_temp.ck('unknown basis refused', pg_temp.raises(format('select nrr_private.personalisation_context(%L, ''discount'')', k_sarah), 'Unknown personalisation basis'));

  -- 3. Isolation and service identity
  perform pg_temp.as_user(u_op);
  select count(*) into n from public.nrr_personalisation_contexts(ca, array[k_sarah, k_other], 'first_name');
  perform pg_temp.ck('another client''s customer is never returned (no mixing)', n = 1);
  perform pg_temp.ck('operators cannot call the internal context function', pg_temp.raises(format('select nrr_private.personalisation_context(%L)', k_sarah), 'permission denied'));
  execute 'reset role';
  perform pg_temp.as_user(u_out);
  perform pg_temp.ck('outsider refused for another client', pg_temp.raises(format('select * from public.nrr_personalisation_contexts(%L, array[%L]::uuid[])', ca, k_sarah), 'not found'));
  perform pg_temp.ck('outsider cannot preview another client''s campaign', pg_temp.raises(format('select public.nrr_personalisation_preview(''email_campaign'', %L)', camp), 'not found'));
  execute 'reset role';
  perform pg_temp.ck('service context needs the integration secret', pg_temp.raises(format('select public.nrr_service_personalisation(%L, %L, %L)', sec, ca, k_sarah), 'not permitted'));
  update nrr_private.integration_config set secret_sha256 = encode(sha256(convert_to(sec, 'UTF8')), 'hex');
  v := public.nrr_service_personalisation(sec, cb, k_sarah, 'first_name');
  perform pg_temp.ck('service context: wrong client is an identity mismatch', not (v ->> 'ok')::boolean and v -> 'missing' ? 'identity_mismatch' and v ->> 'first_name' is null, v::text);
  v := public.nrr_service_personalisation(sec, ca, k_sarah, 'quote');
  perform pg_temp.ck('service context: verified for the right client', (v ->> 'ok')::boolean and v ->> 'source_id' = 'quotation:' || q1);
  perform pg_temp.ck('service functions closed to API roles until activation', not has_function_privilege('anon', 'public.nrr_service_personalisation(text, uuid, uuid, text)', 'execute')
    and not has_function_privilege('authenticated', 'public.nrr_followup_dispatch_hold(text, uuid, text)', 'execute'));

  -- 4. Email campaign exclusions (send boundary) and basis changes
  insert into public.nrr_segments (id, client_id, name, kind, rule) values (seg, ca, 'PZ all', 'membership', '{"source":"test"}');
  insert into public.nrr_segment_members (segment_id, client_id, contact_id) select seg, ca, id from public.nrr_contacts where client_id = ca;
  insert into public.nrr_campaigns (id, client_id, name, target_segment, subject, email_body, segment_id) values (camp, ca, 'Quote chase', 'All', 'Your quote', 'Hi {{ contact.FIRSTNAME|default:"there" }}', seg);
  perform pg_temp.ck('default basis is first name', (select personalisation_basis from public.nrr_campaigns where id = camp) = 'first_name');
  select count(*) into n from nrr_private.campaign_protection_blocks(camp) b where b.reasons @> '[{"code":"missing_personalisation"}]';
  perform pg_temp.ck('first-name basis: customers without a usable first name are excluded', n = 2
    and exists (select 1 from nrr_private.campaign_protection_blocks(camp) where contact_id = k_none) and exists (select 1 from nrr_private.campaign_protection_blocks(camp) where contact_id = k_mr), n::text);
  perform pg_temp.ck('excluded customers are not final recipients', not exists (select 1 from nrr_private.campaign_final_recipients(camp) where contact_id in (k_none, k_mr))
    and exists (select 1 from nrr_private.campaign_final_recipients(camp) where contact_id = k_sarah));
  perform pg_temp.ck('one row per customer, reasons merged', (select count(*) from nrr_private.campaign_protection_blocks(camp)) = (select count(distinct contact_id) from nrr_private.campaign_protection_blocks(camp)));
  update public.nrr_campaigns set live_draft = true, brevo_campaign_id = '9100', brevo_campaign_status = 'draft', brevo_created_at = now(), brevo_list_id = 8, sender_email = 'office@example-heating.test', reply_to = 'r@example-heating.test', recipient_count = 1, audience_sha256 = repeat('d', 64), approved_at = now(), approval_fingerprint = repeat('c', 64) where id = camp;
  perform pg_temp.as_user(u_view);
  perform pg_temp.ck('view-only staff cannot change the basis', pg_temp.raises(format('select public.nrr_set_personalisation_basis(''email_campaign'', %L, ''quote'')', camp), 'not found'));
  execute 'reset role';
  perform pg_temp.as_user(u_op);
  j := public.nrr_set_personalisation_basis('email_campaign', camp, 'quote');
  execute 'reset role';
  perform pg_temp.ck('changing the basis clears the approval', (j ->> 'changed')::boolean and (select approved_at is null and approval_fingerprint is null from public.nrr_campaigns where id = camp));
  perform pg_temp.ck('quote basis: only Sarah (verified outstanding quote) remains', (select array_agg(contact_id) from nrr_private.campaign_final_recipients(camp)) = array[k_sarah],
    (select string_agg(contact_id::text, ',') from nrr_private.campaign_final_recipients(camp)));
  perform pg_temp.as_user(u_op);
  j := public.nrr_personalisation_preview('email_campaign', camp, 5);
  execute 'reset role';
  perform pg_temp.ck('preview: counts, a rendered-ready sample and named exclusions with reasons', (j ->> 'total')::int = 6 and (j ->> 'ready')::int = 1 and (j ->> 'excluded')::int = 5
    and j -> 'samples' -> 0 ->> 'first_name' = 'Sarah' and jsonb_array_length(j -> 'exclusions') = 5
    and exists (select 1 from jsonb_array_elements(j -> 'exclusions') x where x ->> 'label' = 'Adam R.' and x ->> 'reason' ~ 'No quotation')
    and (j -> 'missing_counts' ->> 'no_quote')::int >= 1, j::text);
  perform pg_temp.ck('preview never includes another client''s customers', not (j::text ~ k_other::text));
  -- An opted-out customer is listed as excluded (same rule as sending), never previewed as ready.
  insert into public.nrr_contact_suppressions (client_id, email, reason, source, channel) select ca, email, 'unsubscribed', 'manual', 'email' from public.nrr_contacts where id = k_sarah;
  perform pg_temp.as_user(u_op);
  j := public.nrr_personalisation_preview('email_campaign', camp, 5);
  execute 'reset role';
  perform pg_temp.ck('preview: an opted-out customer is excluded ("Opted out"), not ready, and still counted in the audience',
    (j ->> 'ready')::int = 0 and (j ->> 'total')::int = 6 and jsonb_array_length(j -> 'samples') = 0
    and exists (select 1 from jsonb_array_elements(j -> 'exclusions') x where x ->> 'customer_id' = k_sarah::text and x ->> 'reason' = 'Opted out of marketing emails.'), j::text);
  perform set_config('request.jwt.claim.sub', '', true);
  update public.nrr_contact_suppressions set lift_reason = 'Test clean-up: restore eligibility' where client_id = ca and lifted_at is null
    and email = (select email from public.nrr_contacts where id = k_sarah);
  insert into public.nrr_sms_campaigns (id, client_id, name, body, segment_id) values (gen_random_uuid(), ca, 'SMS', 'Hi {{first_name}}', seg) returning id into att;
  perform pg_temp.ck('SMS campaigns carry a basis too', (select personalisation_basis from public.nrr_sms_campaigns where id = att) = 'first_name');
  perform pg_temp.as_user(u_op);
  perform pg_temp.ck('SMS audience: no first name -> missing_personalisation, verified -> eligible',
    (select reason from public.nrr_sms_audience(att) where contact_id = k_none) = 'missing_personalisation'
    and (select reason from public.nrr_sms_audience(att) where contact_id = k_sarah) = 'eligible',
    (select string_agg(contact_id::text || '=' || reason, ',') from public.nrr_sms_audience(att)));
  perform pg_temp.ck('reason helper returns no facts and refuses other clients', nrr_private.personalisation_problem(k_none, 'first_name') = 'no_first_name'
    and nrr_private.personalisation_problem(k_other, 'first_name') = 'no_customer');
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', '', true);

  -- 5. Follow-ups: audience reason, raw template + verified context, hold
  insert into public.nrr_intel_settings (client_id, email_cooldown_days, sms_cooldown_days, cross_channel_cooldown_days) values (ca, 1, 1, 1)
    on conflict (client_id) do update set email_cooldown_days = 1, sms_cooldown_days = 1, cross_channel_cooldown_days = 1;
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', '', true);
  update public.nrr_contacts set last_email_contact_at = now() - interval '5 days' where client_id = ca;
  insert into public.nrr_campaigns (id, client_id, name, target_segment, subject, email_body, personalisation_basis) values (sent_camp, ca, 'Service send', 'All', 'S', 'B', 'completed_service');
  update public.nrr_campaigns set live_draft = true, brevo_campaign_id = '9101', brevo_campaign_status = 'sent', brevo_created_at = now() - interval '6 days', brevo_verified_at = now() - interval '6 days',
    brevo_list_id = 9, sender_email = 'office@example-heating.test', reply_to = 'r@example-heating.test', recipient_count = 2, audience_sha256 = repeat('a', 64), approved_at = now() - interval '6 days',
    approval_fingerprint = repeat('b', 64), send_status = 'sent', send_requested_at = now() - interval '5 days', sent_at = now() - interval '5 days' where id = sent_camp;
  insert into public.nrr_contact_touches (client_id, contact_id, channel, source_kind, source_id, status, touched_at) values
    (ca, k_john, 'email', 'email_campaign', sent_camp, 'sent', now() - interval '5 days'), (ca, k_none, 'email', 'email_campaign', sent_camp, 'sent', now() - interval '5 days');
  perform pg_temp.as_user(u_op);
  seq := public.nrr_followup_sequence_save(null, ca, 'Service FU', 'email_campaign', sent_camp, jsonb_build_object('quiet_start_hour', (extract(hour from now() at time zone 'Europe/London')::int + 2) % 24,
    'quiet_end_hour', (extract(hour from now() at time zone 'Europe/London')::int + 3) % 24),
    '[{"step_no":1,"channel":"email","delay_days":2,"subject":"Checking in","body":"Hi {{first_name}}, just checking in.","sender_identity":"office@example-heating.test"}]');
  execute 'reset role';
  perform pg_temp.ck('follow-up audience holds customers without verified facts, with the reason',
    exists (select 1 from nrr_private.followup_audience(seq.id) a where a.contact_id = k_none and not a.eligible and a.reason ~ '^Needs personalisation review: No first name')
    and exists (select 1 from nrr_private.followup_audience(seq.id) a where a.contact_id = k_john and a.eligible));
  perform pg_temp.as_user(u_op);
  seq := public.nrr_followup_approve(seq.id, seq.version, public.nrr_followup_fingerprint(seq.id), false);
  seq := public.nrr_followup_set_status(seq.id, 'activate');
  j := public.nrr_personalisation_preview('followup_sequence', seq.id, 5);
  execute 'reset role';
  perform pg_temp.ck('follow-up preview uses the origin campaign''s basis', j ->> 'basis' = 'completed_service' and (j ->> 'ready')::int = 1 and (j ->> 'excluded')::int = 1, j::text);
  perform pg_temp.ck('only the verified customer is enrolled', (select array_agg(contact_id) from public.nrr_followup_enrolments where sequence_id = seq.id) = array[k_john]);
  select id into en from public.nrr_followup_enrolments where sequence_id = seq.id;
  update nrr_private.followup_config set dispatch_enabled = true;
  perform pg_temp.as_user(u_op);
  att := (public.nrr_followup_claim(en, 1, 'pz-claim-0001', false) ->> 'attempt_id')::uuid;
  execute 'reset role';
  perform pg_temp.ck('hold refused before dispatch has begun', public.nrr_followup_dispatch_hold(sec, att, 'x') ->> 'status' = 'unchanged');
  j := public.nrr_followup_dispatch_begin(sec, att, null);
  perform pg_temp.ck('dispatch payload: raw template + verified context, no "there" fallback',
    j ->> 'status' = 'ready' and j ->> 'body_template' = 'Hi {{first_name}}, just checking in.' and j ->> 'body' is null
    and (j -> 'personalisation' ->> 'ok')::boolean and j -> 'personalisation' ->> 'first_name' = 'John' and j -> 'personalisation' ->> 'source_id' = 'job:' || job1, j::text);
  perform pg_temp.ck('hold needs the secret', pg_temp.raises(format('select public.nrr_followup_dispatch_hold(''wrong-wrong-wrong-wrong-wrong-wrong-1'', %L, ''x'')', att), 'not permitted'));
  j := public.nrr_followup_dispatch_hold(sec, att, 'Unresolved placeholder {{history_when}}');
  perform pg_temp.ck('hold: attempt withdrawn, enrolment held with the reason, nothing sent',
    j ->> 'status' = 'held' and (select status from public.nrr_followup_attempts where id = att) = 'withdrawn'
    and (select status = 'held' and held_reason ~ '^Needs personalisation review' from public.nrr_followup_enrolments where id = en)
    and not exists (select 1 from public.nrr_contact_touches where source_kind = 'followup_step' and source_id = att));
  perform pg_temp.ck('hold is one-shot', public.nrr_followup_dispatch_hold(sec, att, 'again') ->> 'status' = 'unchanged');
  perform pg_temp.ck('hold is audited', exists (select 1 from public.nrr_audit_events where action = 'followup_personalisation_hold' and entity_id = en::text));

  select count(*) filter (where t.ok), count(*) filter (where not t.ok), coalesce(string_agg(' FAIL[' || t.name || coalesce(' ' || t.detail, '') || ']', '') filter (where not t.ok), '')
    into passed, failed, report from t_results t;
  raise exception 'NRR_RLS_REPORT passed=% failed=% %', passed, failed, report;
end;
$test$;
