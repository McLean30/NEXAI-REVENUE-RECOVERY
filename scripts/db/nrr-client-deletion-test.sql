-- =============================================================================
-- Permanent client deletion. Two fictional clients with data in every
-- client-owned table; one is deleted, the other must be byte-for-byte
-- unchanged. Same safety pattern as the other tests: one DO block that ALWAYS
-- ends by raising NRR_RLS_REPORT, so every fixture is rolled back.
-- LOCAL database only (see verify-migrations.sh). Fictional fixtures only.
-- =============================================================================
do $test$
declare
  u_owner uuid := gen_random_uuid(); u_op uuid := gen_random_uuid();
  ca uuid := gen_random_uuid(); cb uuid := gen_random_uuid(); c uuid;
  cl uuid[]; tag text; i int;
  imp uuid; bat uuid; k1 uuid; k2 uuid; seg uuid; segf uuid; an uuid; camp1 uuid; camp2 uuid; r1 uuid; m1 uuid;
  hash_b_before text; hash_b_after text; hash_a text;
  j jsonb; n int; ok boolean; v_text text;
  passed int := 0; failed int := 0; report text := '';
  tables text[] := array['nrr_revenue_entries','nrr_lead_activities','nrr_replies','nrr_inbound_messages','nrr_campaigns','nrr_segment_members',
    'nrr_segments','nrr_campaign_analyses','nrr_contact_events','nrr_contact_suppressions','nrr_contacts','nrr_eligibility_batches',
    'nrr_contact_import_rows','nrr_contact_imports','nrr_notification_events','nrr_client_access','nrr_audit_events','nrr_clients'];
  t text;
begin
  insert into auth.users (id, email, email_confirmed_at) values
    (u_owner, 'nrr-del-owner@nexai.test', now()), (u_op, 'nrr-del-op@nexai.test', now());
  perform nrr_private.grant_staff('nrr-del-owner@nexai.test', 'owner', 'Deletion Owner');
  perform nrr_private.grant_staff('nrr-del-op@nexai.test', 'operator', 'Deletion Operator');

  -- Fixtures: the same shape for both clients. Triggers are bypassed only to build them directly.
  set local session_replication_role = replica;
  cl := array[ca, cb];
  for i in 1..2 loop
    c := cl[i]; tag := case i when 1 then 'a' else 'b' end;
    imp := gen_random_uuid(); bat := gen_random_uuid(); k1 := gen_random_uuid(); k2 := gen_random_uuid();
    seg := gen_random_uuid(); segf := gen_random_uuid(); an := gen_random_uuid(); camp1 := gen_random_uuid(); camp2 := gen_random_uuid();
    r1 := gen_random_uuid(); m1 := gen_random_uuid();
    insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status, internal_notes)
      values (c, 'Deletion Test ' || upper(tag) || ' Ltd', 'Testing', 'Contact', 'contact@del-' || tag || '.test', 10, 'active', 'Private note');
    insert into public.nrr_client_access (client_id, user_id, access_level) values (c, u_op, 'manage');
    insert into public.nrr_contact_imports (id, client_id, file_name, file_size_bytes, file_sha256) values (imp, c, 'customers.csv', 100, repeat(tag, 64));
    insert into public.nrr_contact_import_rows (import_id, client_id, row_number, data) values (imp, c, 2, '{}');
    insert into public.nrr_eligibility_batches (id, client_id, action, selected_count, applied_count) values (bat, c, 'verify_eligible', 1, 1);
    insert into public.nrr_contacts (id, client_id, email, first_name, previous_service, eligibility_status, permission_basis, first_import_id, last_import_id, eligibility_batch_id)
      values (k1, c, 'one@del-' || tag || '.example', 'One', 'Website', 'verified_eligible', 'consent', imp, imp, bat),
             (k2, c, 'two@del-' || tag || '.example', 'Two', 'Website', 'unknown', 'not_recorded', imp, imp, null);
    insert into public.nrr_contact_suppressions (client_id, email, reason, import_id) values (c, 'two@del-' || tag || '.example', 'unsubscribed', imp);
    insert into public.nrr_contact_events (client_id, contact_id, event_type, summary) values (c, k1, 'note', 'Imported');
    insert into public.nrr_segments (id, client_id, name, kind, rule) values (seg, c, 'Website customers', 'membership', '{"basis":"service","match":"values","values":["website"]}');
    insert into public.nrr_segments (id, client_id, name, filters) values (segf, c, 'Old filter', '{}');
    insert into public.nrr_segment_members (segment_id, client_id, contact_id) values (seg, c, k1);
    insert into public.nrr_segment_members (segment_id, client_id, contact_id, excluded_at, exclusion_reason) values (seg, c, k2, now(), 'Testing exclusion');
    insert into public.nrr_campaign_analyses (id, client_id, target_customer, campaign_goal, result) values (an, c, 'Past customers', 'Win back', '{}');
    insert into public.nrr_campaigns (id, client_id, analysis_id, segment_id, name, target_segment, email_body, brevo_campaign_id, brevo_campaign_status, brevo_created_at, audience, campaign_strategy)
      values (camp1, c, an, seg, 'Segment campaign ' || tag, 'Website customers', 'Hello', case i when 1 then '901' else '902' end, 'draft', now(),
              jsonb_build_object('brevo_sync', jsonb_build_object('list_id', case i when 1 then 701 else 702 end, 'list_name', 'NRR | ' || tag)), 'Strategy');
    insert into public.nrr_campaigns (id, client_id, analysis_id, name, target_segment, email_body) values (camp2, c, an, 'Older campaign ' || tag, 'Past', 'Hello');
    insert into public.nrr_inbound_messages (id, client_id, message_key, provider, received_at, contact_match, campaign_match, purge_after, status, reply_id, campaign_id, contact_id)
      values (m1, c, repeat(tag, 64), 'test', now(), 'sender_email', 'reference', now() + interval '30 days', 'analysed', r1, camp1, k1);
    insert into public.nrr_replies (id, client_id, campaign_id, contact_id, campaign_name, reply_text, category, summary, recommended_action, source, inbound_message_id)
      values (r1, c, camp1, k1, 'Segment campaign', 'Yes please', 'interested', 'Interested', 'Call back', 'inbox', m1);
    insert into public.nrr_lead_activities (client_id, reply_id, contact_id, kind, occurred_at, summary) values (c, r1, k1, 'phone_call', now(), 'Called');
    insert into public.nrr_revenue_entries (client_id, reply_id, campaign_id, contact_id, description, sale_date, sale_amount_pence, commission_rate)
      values (c, r1, camp1, k1, 'Website rebuild', current_date, 250000, 10);
    insert into public.nrr_notification_events (user_id, client_id, event_key, type, title, body, url)
      values (u_op, c, 'new_reply:del-' || tag, 'new_reply', 'New reply', 'A reply arrived', '/replies/' || r1);
    insert into public.nrr_audit_events (client_id, entity, entity_id, action, summary, changes) values (c, 'client', c::text, 'client_created', 'Created', '{}');
  end loop;
  set local session_replication_role = origin;

  -- Fingerprint of everything client B owns.
  select md5(string_agg(x, '|' order by x)) into hash_b_before from (
    select 'cl' || r::text x from public.nrr_clients r where id = cb
    union all select 'ac' || r::text from public.nrr_client_access r where client_id = cb
    union all select 'im' || r::text from public.nrr_contact_imports r where client_id = cb
    union all select 'ir' || r::text from public.nrr_contact_import_rows r where client_id = cb
    union all select 'eb' || r::text from public.nrr_eligibility_batches r where client_id = cb
    union all select 'co' || r::text from public.nrr_contacts r where client_id = cb
    union all select 'su' || r::text from public.nrr_contact_suppressions r where client_id = cb
    union all select 'ce' || r::text from public.nrr_contact_events r where client_id = cb
    union all select 'sg' || r::text from public.nrr_segments r where client_id = cb
    union all select 'sm' || r::text from public.nrr_segment_members r where client_id = cb
    union all select 'an' || r::text from public.nrr_campaign_analyses r where client_id = cb
    union all select 'ca' || r::text from public.nrr_campaigns r where client_id = cb
    union all select 'in' || r::text from public.nrr_inbound_messages r where client_id = cb
    union all select 're' || r::text from public.nrr_replies r where client_id = cb
    union all select 'la' || r::text from public.nrr_lead_activities r where client_id = cb
    union all select 'rv' || r::text from public.nrr_revenue_entries r where client_id = cb
    union all select 'ne' || r::text from public.nrr_notification_events r where client_id = cb
    union all select 'au' || r::text from public.nrr_audit_events r where client_id = cb) s;

  -- 1. An operator can neither preview nor delete.
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  begin perform public.nrr_client_deletion_summary(ca); ok := false; exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[operator summary]'; end if;
  begin perform public.nrr_delete_client(ca, 'Deletion Test A Ltd'); ok := false; exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[operator delete]'; end if;
  -- ...and can't delete rows directly either.
  begin delete from public.nrr_clients where id = ca; get diagnostics n = row_count;
  exception when insufficient_privilege then n := 0; end;
  if n = 0 and exists (select 1 from public.nrr_clients where id = ca) then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[operator direct delete]'; end if;
  execute 'reset role';

  -- 2. anon can't call it.
  execute 'set local role anon';
  begin perform public.nrr_delete_client(ca, 'Deletion Test A Ltd'); ok := false; exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[anon delete]'; end if;
  execute 'reset role';

  -- 3. Owner preview: counts, totals and Brevo references.
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  j := public.nrr_client_deletion_summary(ca);
  if j ->> 'business_name' = 'Deletion Test A Ltd' and (j -> 'counts' ->> 'contacts')::int = 2 and (j -> 'counts' ->> 'campaigns')::int = 2
     and (j -> 'counts' ->> 'segments')::int = 2 and (j -> 'counts' ->> 'replies')::int = 1 and (j -> 'counts' ->> 'revenue_entries')::int = 1
     and (j -> 'revenue' ->> 'sales_pence')::bigint = 250000 and (j -> 'revenue' ->> 'commission_pence')::bigint = 25000
     and j -> 'brevo' -> 'draft_campaigns' -> 0 ->> 'brevo_campaign_id' = '901' and (j -> 'brevo' -> 'lists' -> 0 ->> 'list_id')::int = 701
  then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[summary ' || coalesce(j::text, 'null') || ']'; end if;
  if public.nrr_client_deletion_summary(gen_random_uuid()) is null then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[summary unknown]'; end if;

  -- 4. The wrong name deletes nothing.
  begin perform public.nrr_delete_client(ca, 'deletion test a ltd'); ok := false; exception when invalid_parameter_value then ok := true; end;
  if ok and exists (select 1 from public.nrr_clients where id = ca) then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[wrong name]'; end if;
  begin perform public.nrr_delete_client(ca, null); ok := false; exception when invalid_parameter_value then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[null name]'; end if;
  execute 'reset role';

  -- 5. A failure part-way leaves everything as it was (all or nothing).
  execute $f$create function pg_temp.fail_on_client_delete() returns trigger language plpgsql as 'begin raise exception ''simulated failure''; end'$f$;
  execute 'create trigger zz_fail before delete on public.nrr_clients for each row execute function pg_temp.fail_on_client_delete()';
  execute 'set local role authenticated';
  begin perform public.nrr_delete_client(ca, 'Deletion Test A Ltd'); ok := false; exception when others then ok := sqlerrm like '%simulated failure%'; end;
  execute 'reset role';
  execute 'drop trigger zz_fail on public.nrr_clients';
  select count(*) into n from public.nrr_contacts where client_id = ca;
  if ok and n = 2 and (select count(*) from public.nrr_revenue_entries where client_id = ca) = 1
     and (select count(*) from public.nrr_segment_members where client_id = ca) = 2 then passed := passed + 1;
  else failed := failed + 1; report := report || ' FAIL[rollback on failure ' || n || ']'; end if;

  -- 6. Another client's record pointing at this client blocks the deletion (and deletes nothing).
  -- (The attribution guard already forbids this; it is forced here to test the deletion's own safety net.)
  set local session_replication_role = replica;
  update public.nrr_revenue_entries set campaign_id = (select id from public.nrr_campaigns where client_id = ca and segment_id is not null)
   where client_id = cb returning 1 into n;
  set local session_replication_role = origin;
  execute 'set local role authenticated';
  begin perform public.nrr_delete_client(ca, 'Deletion Test A Ltd'); ok := false; exception when raise_exception then ok := sqlerrm like 'Another client%'; end;
  execute 'reset role';
  if ok and exists (select 1 from public.nrr_clients where id = ca) then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[cross-client guard]'; end if;
  -- Put B back exactly as it was.
  set local session_replication_role = replica;
  update public.nrr_revenue_entries e set campaign_id = (select id from public.nrr_campaigns where client_id = cb and segment_id is not null), updated_at = x.updated_at
    from (select id, updated_at from public.nrr_revenue_entries where client_id = cb) x where e.id = x.id;
  set local session_replication_role = origin;

  -- 7. The owner deletes client A: everything of A goes.
  execute 'set local role authenticated';
  j := public.nrr_delete_client(ca, '  Deletion Test A Ltd ');
  execute 'reset role';
  if (j ->> 'deleted')::boolean and (j -> 'counts' ->> 'contacts')::int = 2 and (j -> 'counts' ->> 'campaigns')::int = 2
     and (j -> 'counts' ->> 'segment_members')::int = 2 and j -> 'brevo' -> 'draft_campaigns' -> 0 ->> 'brevo_campaign_id' = '901'
  then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[delete result ' || j::text || ']'; end if;
  foreach t in array tables loop
    execute format('select count(*) from public.%I where %s = $1', t, case t when 'nrr_clients' then 'id' else 'client_id' end) into n using ca;
    if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || format(' FAIL[left %s=%s]', t, n); end if;
  end loop;
  select count(*) into n from public.nrr_notification_events where url like '%' || ca::text || '%';
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[notification url]'; end if;

  -- 8. Client B is untouched, byte for byte.
  select md5(string_agg(x, '|' order by x)) into hash_b_after from (
    select 'cl' || r::text x from public.nrr_clients r where id = cb
    union all select 'ac' || r::text from public.nrr_client_access r where client_id = cb
    union all select 'im' || r::text from public.nrr_contact_imports r where client_id = cb
    union all select 'ir' || r::text from public.nrr_contact_import_rows r where client_id = cb
    union all select 'eb' || r::text from public.nrr_eligibility_batches r where client_id = cb
    union all select 'co' || r::text from public.nrr_contacts r where client_id = cb
    union all select 'su' || r::text from public.nrr_contact_suppressions r where client_id = cb
    union all select 'ce' || r::text from public.nrr_contact_events r where client_id = cb
    union all select 'sg' || r::text from public.nrr_segments r where client_id = cb
    union all select 'sm' || r::text from public.nrr_segment_members r where client_id = cb
    union all select 'an' || r::text from public.nrr_campaign_analyses r where client_id = cb
    union all select 'ca' || r::text from public.nrr_campaigns r where client_id = cb
    union all select 'in' || r::text from public.nrr_inbound_messages r where client_id = cb
    union all select 're' || r::text from public.nrr_replies r where client_id = cb
    union all select 'la' || r::text from public.nrr_lead_activities r where client_id = cb
    union all select 'rv' || r::text from public.nrr_revenue_entries r where client_id = cb
    union all select 'ne' || r::text from public.nrr_notification_events r where client_id = cb
    union all select 'au' || r::text from public.nrr_audit_events r where client_id = cb) s;
  if hash_b_after = hash_b_before then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[client B changed]'; end if;
  -- Staff and their other access are kept.
  if exists (select 1 from public.nrr_staff where user_id = u_op) and exists (select 1 from public.nrr_client_access where client_id = cb and user_id = u_op)
  then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[staff kept]'; end if;

  -- 9. One anonymous record of the deletion: counts and Brevo ids, no name, no customer details.
  select count(*) into n from public.nrr_audit_events where action = 'client_deleted' and client_id is null
    and changes -> 'brevo_campaign_ids' ? '901' and changes -> 'brevo_list_ids' @> '[701]'
    and summary not like '%Deletion Test%' and changes::text not like '%Deletion Test%' and changes::text not like '%@%';
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[deletion record ' || n || ']'; end if;

  -- 10. Repeating the deletion is refused cleanly.
  execute 'set local role authenticated';
  begin perform public.nrr_delete_client(ca, 'Deletion Test A Ltd'); ok := false; exception when no_data_found then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[repeat delete]'; end if;
  if public.nrr_client_deletion_summary(ca) is null then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[repeat summary]'; end if;
  execute 'reset role';

  -- 11. Excluded members stay protected outside a client deletion.
  begin delete from public.nrr_segment_members where client_id = cb and excluded_at is not null; ok := false;
  exception when raise_exception then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[exclusion guard]'; end if;

  raise exception 'NRR_RLS_REPORT passed=% failed=% %', passed, failed, report;
end;
$test$;
