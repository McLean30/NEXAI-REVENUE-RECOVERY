-- =============================================================================
-- Phase 6: segment membership, exclusions, segment-linked campaigns, audience
-- counts and export. Same safety pattern as the other tests: one DO block that
-- ALWAYS ends by raising NRR_RLS_REPORT, so every fixture is rolled back.
-- LOCAL database only (see verify-migrations.sh). Fictional fixtures only.
-- =============================================================================
do $test$
declare
  u_op uuid := gen_random_uuid(); u_viewer uuid := gen_random_uuid(); u_op2 uuid := gen_random_uuid();
  c1 uuid := gen_random_uuid(); c2 uuid := gen_random_uuid();
  k_web1 uuid := gen_random_uuid(); k_web2 uuid := gen_random_uuid(); k_both uuid := gen_random_uuid();
  k_soft uuid := gen_random_uuid(); k_supp uuid := gen_random_uuid(); k_none uuid := gen_random_uuid(); k_other uuid := gen_random_uuid();
  seg_web uuid; seg_soft uuid; seg_filter uuid; seg_other uuid; camp_web uuid; camp_soft uuid; camp_legacy uuid;
  j jsonb; n int; failed_tmp int; ok boolean; v_text text;
  passed int := 0; failed int := 0; report text := '';
begin
  insert into auth.users (id, email, email_confirmed_at) values
    (u_op, 'nrr-p6-op@nexai.test', now()), (u_viewer, 'nrr-p6-viewer@nexai.test', now()), (u_op2, 'nrr-p6-op2@nexai.test', now());
  perform nrr_private.grant_staff('nrr-p6-op@nexai.test', 'operator', 'P6 Operator');
  perform nrr_private.grant_staff('nrr-p6-viewer@nexai.test', 'viewer', 'P6 Viewer');
  perform nrr_private.grant_staff('nrr-p6-op2@nexai.test', 'operator', 'P6 Operator Two');
  insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status) values
    (c1, 'P6 Digital', 'Digital services', 'Contact', 'contact@p6.test', 10, 'active'),
    (c2, 'P6 Plumbing', 'Plumbing', 'Contact', 'contact@p6b.test', 10, 'active');
  insert into public.nrr_client_access (client_id, user_id, access_level) values
    (c1, u_op, 'manage'), (c1, u_viewer, 'view'), (c2, u_op2, 'manage');

  -- Fixture customers (fictional). Triggers are bypassed only to create a verified contact directly.
  set local session_replication_role = replica;
  insert into public.nrr_contacts (id, client_id, email, first_name, previous_service, last_purchase_date, eligibility_status, permission_basis) values
    (k_web1, c1, 'web1@p6.example', 'Wendy', 'Professional Website', '2025-01-10', 'verified_eligible', 'consent'),
    (k_web2, c1, 'web2@p6.example', 'Will', 'professional website', '2023-05-01', 'unknown', 'not_recorded'),
    (k_both, c1, 'both@p6.example', 'Bo', 'Professional Website; Custom Software', '2024-02-02', 'verified_eligible', 'consent'),
    (k_soft, c1, 'soft@p6.example', 'Sam', 'Custom Software', null, 'pending_review', 'not_recorded'),
    (k_supp, c1, 'supp@p6.example', 'Sue', 'Professional Website', '2022-03-03', 'verified_eligible', 'consent'),
    (k_none, c1, 'none@p6.example', 'Nia', null, '2021-01-01', 'unknown', 'not_recorded'),
    (k_other, c2, 'web1@p6.example', 'Other', 'Boiler servicing', '2025-01-01', 'unknown', 'not_recorded');
  insert into public.nrr_contact_suppressions (client_id, email, reason) values (c1, 'supp@p6.example', 'unsubscribed');
  set local session_replication_role = origin;

  -- 1. Existing segments keep working: a plain filter segment defaults to kind 'filter'.
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  insert into public.nrr_segments (client_id, name, filters) values (c1, 'Old filter segment', '{"service":"website"}') returning id into seg_filter;
  select kind into v_text from public.nrr_segments where id = seg_filter;
  if v_text = 'filter' then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[default kind]'; end if;

  -- 2. A membership segment needs a rule.
  begin insert into public.nrr_segments (client_id, name, kind) values (c1, 'No rule', 'membership'); ok := false;
  exception when check_violation then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[membership without rule]'; end if;

  insert into public.nrr_segments (client_id, name, kind, rule, opportunity) values
    (c1, 'Website customers', 'membership', '{"basis":"service","match":"values","values":["professional website"]}', 'reactivation')
    returning id into seg_web;
  insert into public.nrr_segments (client_id, name, kind, rule) values
    (c1, 'Software customers', 'membership', '{"basis":"service","match":"values","values":["custom software"]}')
    returning id into seg_soft;

  -- 3. Grouping inputs: one row per customer with the right bucket.
  select count(*) into n from public.nrr_segmentation_facts(c1);
  if n = 6 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[facts count ' || n || ']'; end if;
  select count(*) filter (where bucket = 'eligible'), count(*) filter (where bucket = 'unverified') into n, failed_tmp from public.nrr_segmentation_facts(c1);
  if n = 2 and failed_tmp = 3 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[buckets ' || n || '/' || failed_tmp || ']'; end if;
  select bucket into v_text from public.nrr_segmentation_facts(c1) where id = k_supp;
  if v_text = 'suppressed' then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[suppressed bucket ' || coalesce(v_text, 'null') || ']'; end if;

  -- 4. Apply a membership (multi-service customer in both segments).
  j := public.nrr_segment_apply_membership(seg_web, jsonb_build_array(
    jsonb_build_object('contact_id', k_web1, 'values', jsonb_build_array('Professional Website')),
    jsonb_build_object('contact_id', k_web2, 'values', jsonb_build_array('professional website')),
    jsonb_build_object('contact_id', k_both, 'values', jsonb_build_array('Professional Website')),
    jsonb_build_object('contact_id', k_supp, 'values', jsonb_build_array('Professional Website'))));
  if (j ->> 'added')::int = 4 and (j ->> 'removed')::int = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[apply ' || j::text || ']'; end if;
  perform public.nrr_segment_apply_membership(seg_soft, jsonb_build_array(
    jsonb_build_object('contact_id', k_both, 'values', jsonb_build_array('Custom Software')),
    jsonb_build_object('contact_id', k_soft, 'values', jsonb_build_array('Custom Software'))));

  -- 5. Counts: suppressed never counted as eligible; buckets add up to the total.
  select s into j from jsonb_array_elements(public.nrr_segment_summaries(c1)) s where s ->> 'segment_id' = seg_web::text;
  if (j ->> 'total')::int = 4 and (j ->> 'eligible')::int = 2 and (j ->> 'suppressed')::int = 1 and (j ->> 'unverified')::int = 1
     and (j ->> 'eligible')::int + (j ->> 'unverified')::int + (j ->> 'ineligible')::int + (j ->> 'suppressed')::int = (j ->> 'total')::int
     and j ->> 'latest_purchase' = '2025-01-10' then passed := passed + 1;
  else failed := failed + 1; report := report || ' FAIL[summary ' || coalesce(j::text, 'null') || ']'; end if;
  -- Filter segments are not listed as membership segments.
  select count(*) into n from jsonb_array_elements(public.nrr_segment_summaries(c1));
  if n = 2 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[summary rows ' || n || ']'; end if;

  -- 6. Membership never changes eligibility.
  select count(*) into n from public.nrr_contacts where client_id = c1 and eligibility_status = 'verified_eligible';
  if n = 3 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[eligibility changed]'; end if;

  -- 7. A membership can't include another client's customer.
  begin perform public.nrr_segment_apply_membership(seg_web, jsonb_build_array(jsonb_build_object('contact_id', k_other))); ok := false;
  exception when foreign_key_violation or insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[cross-client member]'; end if;

  -- 8. Filter segments can't hold members.
  begin insert into public.nrr_segment_members (segment_id, client_id, contact_id) values (seg_filter, c1, k_web1); ok := false;
  exception when raise_exception then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[member of filter segment]'; end if;

  -- 9. Exclusion: recorded with who/when, survives recalculation, can't be deleted, is audited.
  update public.nrr_segment_members set excluded_at = now(), exclusion_reason = 'Test account' where segment_id = seg_web and contact_id = k_web2;
  select (excluded_by = u_op and excluded_at is not null) into ok from public.nrr_segment_members where segment_id = seg_web and contact_id = k_web2;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[exclusion not recorded]'; end if;
  j := public.nrr_segment_apply_membership(seg_web, jsonb_build_array(
    jsonb_build_object('contact_id', k_web1), jsonb_build_object('contact_id', k_both)));
  select count(*) into n from public.nrr_segment_members where segment_id = seg_web and contact_id = k_web2 and excluded_at is not null;
  if n = 1 and (j ->> 'removed')::int = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[exclusion lost on recalc ' || j::text || ']'; end if;
  delete from public.nrr_segment_members where segment_id = seg_web and contact_id = k_web2;
  select count(*) into n from public.nrr_segment_members where segment_id = seg_web and contact_id = k_web2;
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[exclusion deleted]'; end if;
  select (j2 ->> 'excluded')::int into n from jsonb_array_elements(public.nrr_segment_summaries(c1)) j2 where j2 ->> 'segment_id' = seg_web::text;
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[excluded count]'; end if;
  -- Restore the earlier membership for the campaign checks.
  perform public.nrr_segment_apply_membership(seg_web, jsonb_build_array(
    jsonb_build_object('contact_id', k_web1), jsonb_build_object('contact_id', k_both), jsonb_build_object('contact_id', k_supp)));

  -- 10. Member list: search and bucket filters; excluded shown separately.
  select count(*) into n from public.nrr_segment_member_list(seg_web, null, null, false);
  if n = 3 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[member list ' || n || ']'; end if;
  select count(*) into n from public.nrr_segment_member_list(seg_web, null, 'eligible', false);
  if n = 2 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[member list eligible ' || n || ']'; end if;
  select count(*) into n from public.nrr_segment_member_list(seg_web, 'wendy', null, false);
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[member search ' || n || ']'; end if;
  select count(*) into n from public.nrr_segment_member_list(seg_web, null, null, true);
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[excluded list ' || n || ']'; end if;

  -- 11. Campaigns: separate campaigns per segment, each permanently linked.
  insert into public.nrr_campaigns (client_id, name, target_segment, segment_id, campaign_strategy, subject_lines, subject, email_body, call_to_action)
  values (c1, 'Website refresh', 'Website customers', seg_web, 'Reactivate website customers', '["A"]', 'A', 'Hello', 'Reply') returning id into camp_web;
  insert into public.nrr_campaigns (client_id, name, target_segment, segment_id, subject_lines, subject, email_body, call_to_action)
  values (c1, 'Software check-in', 'Software customers', seg_soft, '["B"]', 'B', 'Hello', 'Reply') returning id into camp_soft;
  insert into public.nrr_campaigns (client_id, name, target_segment, subject_lines, subject, email_body, call_to_action)
  values (c1, 'Legacy campaign', 'Dormant', '["C"]', 'C', 'Hello', 'Reply') returning id into camp_legacy;
  begin update public.nrr_campaigns set segment_id = seg_soft where id = camp_web; ok := false;
  exception when raise_exception then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[segment link changed]'; end if;
  begin update public.nrr_campaigns set segment_id = null where id = camp_web; ok := false;
  exception when raise_exception then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[segment link cleared]'; end if;
  begin insert into public.nrr_campaigns (client_id, name, target_segment, segment_id, subject_lines, subject, email_body, call_to_action)
    values (c1, 'Bad', 'x', seg_filter, '[]', '', 'Hello', ''); ok := false;
  exception when raise_exception then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[campaign on filter segment]'; end if;
  -- An old campaign can be linked once, later.
  update public.nrr_campaigns set segment_id = seg_soft where id = camp_legacy;
  select segment_id into seg_other from public.nrr_campaigns where id = camp_legacy;
  if seg_other = seg_soft then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[legacy link]'; end if;

  -- 12. Audience: segment-only, suppressed excluded from eligible, overlap reported.
  j := public.nrr_campaign_audience(camp_web);
  if (j ->> 'total')::int = 3 and (j ->> 'eligible')::int = 2 and (j ->> 'suppressed')::int = 1 then passed := passed + 1;
  else failed := failed + 1; report := report || ' FAIL[audience ' || coalesce(j::text, 'null') || ']'; end if;
  select count(*) into n from jsonb_array_elements(j -> 'overlaps') o where (o ->> 'campaign_id')::uuid = camp_soft and (o ->> 'overlap_eligible')::int = 1;
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[overlap ' || (j -> 'overlaps')::text || ']'; end if;
  j := public.nrr_campaign_audience(camp_legacy);
  if (j ->> 'total')::int = 2 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[legacy audience]'; end if;

  -- 13. Export: eligible members only; never the suppressed one; never the whole database; overlap can be skipped.
  select string_agg(email, ',' order by email) into v_text from public.nrr_campaign_audience_export(camp_web, '{}');
  if v_text = 'both@p6.example,web1@p6.example' then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[export ' || coalesce(v_text, 'null') || ']'; end if;
  select string_agg(email, ',' order by email) into v_text from public.nrr_campaign_audience_export(camp_web, array[camp_soft]);
  if v_text = 'web1@p6.example' then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[export skip ' || coalesce(v_text, 'null') || ']'; end if;
  select count(*) into n from public.nrr_campaign_audience_export(camp_soft, '{}');
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[software export ' || n || ']'; end if;

  -- 14. Recording the reviewed audience on the campaign is allowed; it doesn't count as a content edit.
  update public.nrr_campaigns set audience = '{"recipients":2}' where id = camp_web;
  select content_edited_at is null into ok from public.nrr_campaigns where id = camp_web;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[audience counted as edit]'; end if;

  -- 14b. NRR 05: a synced campaign is flagged in overlaps, and a Brevo list can belong to one campaign only.
  -- (Since the campaign delivery update, only an owner/admin can record a Brevo list: the app's sync is owner/admin only.)
  begin update public.nrr_campaigns set audience = '{"brevo_sync":{"list_id":100}}' where id = camp_soft; ok := false;
  exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[operator records brevo list]'; end if;
  execute 'reset role';   -- the owner's sync (table owner here; RLS is not what this step tests)
  update public.nrr_campaigns set audience = '{"brevo_sync":{"list_id":101,"list_name":"NRR | Soft"}}' where id = camp_soft;
  select count(*) into n from jsonb_array_elements(public.nrr_campaign_audience(camp_web) -> 'overlaps') o
    where (o ->> 'campaign_id')::uuid = camp_soft and (o ->> 'has_synced_audience')::boolean;
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[synced overlap flag]'; end if;
  begin update public.nrr_campaigns set audience = '{"brevo_sync":{"list_id":101}}' where id = camp_web; ok := false;
  exception when unique_violation then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[shared brevo list]'; end if;
  update public.nrr_campaigns set audience = '{"brevo_sync":{"list_id":102}}' where id = camp_web;
  get diagnostics n = row_count;
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[own brevo list]'; end if;
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';

  -- 15. Recalculating an archived segment is refused.
  update public.nrr_segments set archived_at = now() where id = seg_soft;
  begin perform public.nrr_segment_apply_membership(seg_soft, '[]'); ok := false;
  exception when raise_exception then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[archived recalculated]'; end if;
  execute 'reset role';

  -- ---------------------------------------------------------------- viewer
  perform set_config('request.jwt.claim.sub', u_viewer::text, true);
  execute 'set local role authenticated';
  -- 16. A viewer sees counts but can't recalculate, exclude or remove.
  select count(*) into n from jsonb_array_elements(public.nrr_segment_summaries(c1));
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[viewer summaries ' || n || ']'; end if;
  begin perform public.nrr_segment_apply_membership(seg_web, '[]'); ok := false;
  exception when others then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[viewer recalculated]'; end if;
  update public.nrr_segment_members set excluded_at = now(), exclusion_reason = 'Viewer' where segment_id = seg_web;
  get diagnostics n = row_count;
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[viewer excluded]'; end if;
  delete from public.nrr_segment_members where segment_id = seg_web;
  get diagnostics n = row_count;
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[viewer deleted]'; end if;
  execute 'reset role';

  -- ---------------------------------------------------------------- other client
  perform set_config('request.jwt.claim.sub', u_op2::text, true);
  execute 'set local role authenticated';
  -- 17. Another client's staff see nothing of this client's segments or audiences.
  select count(*) into n from public.nrr_segment_members;
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[cross-client members ' || n || ']'; end if;
  select count(*) into n from public.nrr_campaign_audience_export(camp_web, '{}');
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[cross-client export ' || n || ']'; end if;
  if public.nrr_campaign_audience(camp_web) is null then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[cross-client audience]'; end if;
  execute 'reset role';

  -- 18. Exclusions are audited without customer details in the summary.
  select count(*) into n from public.nrr_audit_events where entity = 'segment' and entity_id = seg_web::text and action = 'segment_member_excluded'
    and summary not like '%@%';
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[exclusion audit ' || n || ']'; end if;

  -- 19. anon can't reach any of it.
  execute 'set local role anon';
  begin perform public.nrr_segment_summaries(c1); ok := false;
  exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[anon summaries]'; end if;
  begin perform count(*) from public.nrr_segment_members; ok := false;
  exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[anon members]'; end if;
  execute 'reset role';

  raise exception 'NRR_RLS_REPORT passed=% failed=% %', passed, failed, report;
end;
$test$;
