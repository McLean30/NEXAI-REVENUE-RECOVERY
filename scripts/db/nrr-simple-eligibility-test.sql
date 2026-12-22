-- =============================================================================
-- Simple marketing eligibility. Same safety pattern as the other tests: one DO
-- block that ALWAYS ends by raising NRR_RLS_REPORT, so every fixture is rolled
-- back. LOCAL database only (see verify-migrations.sh). Fictional data only.
-- =============================================================================
do $test$
declare
  u_owner uuid := gen_random_uuid(); u_op uuid := gen_random_uuid();
  c1 uuid := gen_random_uuid(); c2 uuid := gen_random_uuid();
  ids uuid[]; k1 uuid; k2 uuid; k_opt uuid := gen_random_uuid(); k_stop uuid := gen_random_uuid(); k_phone uuid := gen_random_uuid();
  k_other uuid := gen_random_uuid(); seg uuid; camp uuid;
  j jsonb; n int; ok boolean; v_text text; i int;
  passed int := 0; failed int := 0; report text := '';
begin
  insert into auth.users (id, email, email_confirmed_at) values (u_owner, 'nrr-se-owner@nexai.test', now()), (u_op, 'nrr-se-op@nexai.test', now());
  perform nrr_private.grant_staff('nrr-se-owner@nexai.test', 'owner', 'Simple Owner');
  perform nrr_private.grant_staff('nrr-se-op@nexai.test', 'operator', 'Simple Operator');
  insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status) values
    (c1, 'SE Digital', 'Digital', 'Contact', 'contact@se1.test', 10, 'active'), (c2, 'SE Other', 'Other', 'Contact', 'contact@se2.test', 10, 'active');
  insert into public.nrr_client_access (client_id, user_id, access_level) values (c1, u_op, 'manage');

  -- 15 contacts with consent evidence recorded earlier (like the live test client), plus edge cases.
  set local session_replication_role = replica;
  for i in 1..15 loop
    insert into public.nrr_contacts (client_id, email, first_name, previous_service, eligibility_status, permission_basis, consent_date, consent_source, eligibility_reviewed_at)
    values (c1, format('person%s@se1.example', i), (array['Amy','Ben','Cara','Dan','Eve','Finn','Gail','Hugh','Isla','Jack','Kate','Liam','Mia','Noah','Orla'])[i], case when i <= 5 then 'Website' else 'Software' end,
            'consent_recorded', 'consent', '2026-12-06', 'Signed form', '2026-12-06 10:32:15+00');
  end loop;
  insert into public.nrr_contacts (id, client_id, email, first_name, eligibility_status, opt_out_exercised) values (k_opt, c1, 'optout@se1.example', 'Opted', 'ineligible', true);
  insert into public.nrr_contacts (id, client_id, email, first_name, eligibility_status, followups_stopped) values (k_stop, c1, 'stopped@se1.example', 'Stopped', 'pending_review', true);
  insert into public.nrr_contacts (id, client_id, phone, first_name, eligibility_status) values (k_phone, c1, '07700900001', 'Phone', 'unknown');
  insert into public.nrr_contacts (id, client_id, email, first_name, eligibility_status) values (k_other, c2, 'other@se2.example', 'Other', 'unknown');
  set local session_replication_role = origin;
  select array_agg(id order by email) into ids from public.nrr_contacts where client_id = c1 and email like 'person%';
  select id into k1 from public.nrr_contacts where email = 'person1@se1.example';
  select id into k2 from public.nrr_contacts where email = 'person2@se1.example';

  -- 1. Existing data untouched by the migration: all 15 keep their status and evidence; shown as "Needs review".
  select count(*) into n from public.nrr_contacts where client_id = c1 and email like 'person%' and eligibility_status = 'consent_recorded'
    and consent_source = 'Signed form' and eligibility_reason is null;
  if n = 15 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[existing kept ' || n || ']'; end if;

  -- 2. Operators and anon can't change eligibility.
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  begin perform public.nrr_set_marketing_status(c1, array[k1], 'eligible', 'documented_consent'); ok := false;
  exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[operator change]'; end if;
  -- (the operator can still read the list)
  select count(*) into n from public.nrr_marketing_status_list(c1, 'needs_review', null);
  if n = 17 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[operator list ' || n || ']'; end if;
  execute 'reset role';
  execute 'set local role anon';
  begin perform public.nrr_set_marketing_status(c1, array[k1], 'not_eligible'); ok := false;
  exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[anon change]'; end if;
  execute 'reset role';

  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';

  -- 3. List and counts.
  j := public.nrr_marketing_status_counts(c1);
  if (j ->> 'total')::int = 18 and (j ->> 'needs_review')::int = 17 and (j ->> 'not_eligible')::int = 1 and (j ->> 'eligible')::int = 0 then passed := passed + 1;
  else failed := failed + 1; report := report || ' FAIL[counts ' || j::text || ']'; end if;
  select count(*) into n from public.nrr_marketing_status_list(c1, null, 'person1') where has_earlier_evidence;
  if n = 7 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[search/evidence ' || n || ']'; end if;

  -- 4. Single change: eligible needs a reason; with one it records reason, who and when.
  begin perform public.nrr_set_marketing_status(c1, array[k1], 'eligible', null); ok := false;
  exception when invalid_parameter_value then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[reason required]'; end if;
  j := public.nrr_set_marketing_status(c1, array[k1], 'eligible', 'documented_consent', 'Consent form on file');
  select count(*) into n from public.nrr_contacts where id = k1 and eligibility_status = 'verified_eligible' and eligibility_reason = 'documented_consent'
    and eligibility_reviewed_by = u_owner and eligibility_reviewed_at > now() - interval '1 minute' and eligibility_notes like '%Simple Owner: Consent form on file'
    and consent_source = 'Signed form';
  if (j ->> 'updated')::int = 1 and n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[single eligible ' || j::text || ']'; end if;
  select count(*) into n from public.nrr_contact_events where contact_id = k1 and event_type = 'eligibility_changed'
    and summary like '%Eligible for marketing (documented consent)%' and actor_name = 'Simple Owner' and details ->> 'reason' = 'documented_consent';
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[history entry]'; end if;
  select last_changed_by into v_text from public.nrr_marketing_status_list(c1, null, null) where id = k1;
  if v_text = 'Simple Owner' then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[last changed by ' || coalesce(v_text, 'null') || ']'; end if;

  -- 5. Bulk: all 15 as controlled test inboxes.
  j := public.nrr_set_marketing_status(c1, ids, 'eligible', 'controlled_test_inbox');
  j := j || jsonb_build_object('counts', public.nrr_marketing_status_counts(c1));
  if (j ->> 'updated')::int = 15 and (j -> 'counts' ->> 'eligible')::int = 15 and (j -> 'counts' ->> 'test_inboxes')::int = 15 then passed := passed + 1;
  else failed := failed + 1; report := report || ' FAIL[bulk 15 ' || j::text || ']'; end if;
  -- Same again: nothing changes.
  j := public.nrr_set_marketing_status(c1, ids, 'eligible', 'controlled_test_inbox');
  if (j ->> 'unchanged')::int = 15 and (j ->> 'updated')::int = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[idempotent ' || j::text || ']'; end if;

  -- 6. Segment and campaign audience follow immediately (test inboxes flagged).
  insert into public.nrr_segments (client_id, name, kind, rule) values (c1, 'Website', 'membership', '{"basis":"service","match":"values","values":["website"]}') returning id into seg;
  perform public.nrr_segment_apply_membership(seg, (select jsonb_agg(jsonb_build_object('contact_id', id, 'values', '["Website"]'::jsonb)) from public.nrr_contacts where client_id = c1 and previous_service = 'Website'));
  insert into public.nrr_campaigns (client_id, segment_id, name, target_segment, email_body) values (c1, seg, 'Website test', 'Website', 'Hello') returning id into camp;
  j := public.nrr_campaign_audience(camp);
  select count(*) filter (where test_inbox) into n from public.nrr_campaign_audience_export(camp, '{}');
  if (j ->> 'total')::int = 5 and (j ->> 'eligible')::int = 5 and (j ->> 'test_inboxes')::int = 5 and n = 5 then passed := passed + 1;
  else failed := failed + 1; report := report || ' FAIL[audience test ' || j::text || ' export ' || n || ']'; end if;
  select (s ->> 'eligible')::int into n from jsonb_array_elements(public.nrr_segment_summaries(c1)) s where (s ->> 'segment_id')::uuid = seg;
  if n = 5 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[segment count ' || n || ']'; end if;

  -- 7. Reversing: two marked not eligible leave the audience and the export at once.
  j := public.nrr_set_marketing_status(c1, array[k1, k2], 'not_eligible', null, 'Asked to pause');
  select count(*) into n from public.nrr_campaign_audience_export(camp, '{}');
  if (j ->> 'updated')::int = 2 and n = 3 and (public.nrr_campaign_audience(camp) ->> 'eligible')::int = 3
     and not exists (select 1 from public.nrr_contacts where id in (k1, k2) and (eligibility_status <> 'ineligible' or eligibility_reason is not null))
  then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[reverse ' || j::text || ' export ' || n || ']'; end if;
  j := public.nrr_set_marketing_status(c1, array[k1], 'needs_review');
  if exists (select 1 from public.nrr_contacts where id = k1 and eligibility_status = 'pending_review') then passed := passed + 1;
  else failed := failed + 1; report := report || ' FAIL[needs review]'; end if;

  -- 8. Notes are appended, dated and attributed; a note alone needs text.
  j := public.nrr_set_marketing_status(c1, array[k1, k2], 'note', null, 'Called on Monday');
  select count(*) into n from public.nrr_contacts where id in (k1, k2) and eligibility_notes like '%Simple Owner: Called on Monday';
  if (j ->> 'updated')::int = 2 and n = 2 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[notes]'; end if;
  begin perform public.nrr_set_marketing_status(c1, array[k1], 'note', null, '  '); ok := false;
  exception when invalid_parameter_value then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[empty note]'; end if;

  -- 9. Suppression: suppressing an eligible customer also marks them not eligible; marking eligible never overrides it.
  j := public.nrr_set_marketing_status(c1, array[ids[3]], 'suppress', 'unsubscribed', 'Replied STOP');
  select count(*) into n from public.nrr_contact_suppressions where client_id = c1 and email = (select email from public.nrr_contacts where id = ids[3]) and lifted_at is null and reason = 'unsubscribed';
  if (j ->> 'updated')::int = 1 and n = 1 and exists (select 1 from public.nrr_contacts where id = ids[3] and eligibility_status = 'ineligible')
  then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[suppress ' || j::text || ']'; end if;
  j := public.nrr_set_marketing_status(c1, ids || array[k_opt, k_stop, k_phone], 'eligible', 'documented_consent');
  if (j ->> 'skipped_suppressed')::int = 1 and (j ->> 'skipped_opted_out')::int = 1 and (j ->> 'skipped_followups_stopped')::int = 1 and (j ->> 'skipped_no_email')::int = 1
     and exists (select 1 from public.nrr_contacts where id = ids[3] and eligibility_status = 'ineligible')
     and (select status from public.nrr_marketing_status_list(c1, null, null) where id = ids[3]) = 'suppressed'
  then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[no override ' || j::text || ']'; end if;
  -- A note on the suppressed customer still works; suppressing again changes nothing.
  j := public.nrr_set_marketing_status(c1, array[ids[3]], 'suppress', 'unsubscribed');
  if (j ->> 'unchanged')::int = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[suppress twice]'; end if;
  -- Lifting stays a separate admin process with a reason; lifting doesn't make them eligible.
  update public.nrr_contact_suppressions set lift_reason = 'Customer re-subscribed via form ref 123' where client_id = c1 and lifted_at is null;
  if (select status from public.nrr_marketing_status_list(c1, null, null) where id = ids[3]) = 'not_eligible' then passed := passed + 1;
  else failed := failed + 1; report := report || ' FAIL[lift not eligible]'; end if;

  -- 10. Another client's customers are never touched.
  j := public.nrr_set_marketing_status(c1, array[k_other], 'eligible', 'documented_consent');
  if (j ->> 'updated')::int = 0 and exists (select 1 from public.nrr_contacts where id = k_other and eligibility_status = 'unknown') then passed := passed + 1;
  else failed := failed + 1; report := report || ' FAIL[cross-client]'; end if;

  -- 11. Bad input is refused.
  begin perform public.nrr_set_marketing_status(c1, array[k1], 'needs_review', 'documented_consent'); ok := false;
  exception when invalid_parameter_value then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[stray reason]'; end if;
  begin perform public.nrr_set_marketing_status(c1, '{}', 'not_eligible'); ok := false;
  exception when invalid_parameter_value then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[empty selection]'; end if;
  begin perform public.nrr_set_marketing_status(c1, array[k1], 'eligible', 'assumed'); ok := false;
  exception when invalid_parameter_value then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[bad reason]'; end if;

  -- 12. The old evidence path still works and still demands evidence when no simple reason is given.
  begin update public.nrr_contacts set eligibility_status = 'verified_eligible', permission_basis = 'not_recorded' where id = k_stop; ok := false;
  exception when raise_exception then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[evidence still required]'; end if;
  execute 'reset role';

  -- 13. An operator can't verify directly either.
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  begin update public.nrr_contacts set eligibility_status = 'verified_eligible', eligibility_reason = 'documented_consent' where id = k_stop; ok := false;
  exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[operator direct verify]'; end if;
  execute 'reset role';

  -- 14. An audit entry per change.
  select count(*) into n from public.nrr_audit_events where client_id = c1 and entity = 'contact' and action like 'marketing_status_%';
  if n >= 8 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[audit ' || n || ']'; end if;

  raise exception 'NRR_RLS_REPORT passed=% failed=% %', passed, failed, report;
end;
$test$;
