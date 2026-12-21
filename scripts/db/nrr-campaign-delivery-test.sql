-- =============================================================================
-- Live campaign delivery: client sender, live Brevo draft record, approval,
-- atomic send claim, outcomes and Brevo status checks. Same safety pattern as
-- the other suites: one DO block that ALWAYS ends by raising NRR_RLS_REPORT, so
-- every fixture is rolled back. LOCAL database only. Fictional data.
-- =============================================================================
do $test$
declare
  u_owner uuid := gen_random_uuid(); u_op uuid := gen_random_uuid();
  c1 uuid := gen_random_uuid(); c2 uuid := gen_random_uuid();
  camp uuid; camp2 uuid; ref text; ref2 text; mb public.nrr_reply_mailboxes;
  h text; seg1 uuid := gen_random_uuid(); seg2 uuid := gen_random_uuid(); fp text := repeat('b', 64); fp2 text := repeat('c', 64);
  reply_plain text; reply_direct text;
  res jsonb; ok boolean; n int; st text;
  passed int := 0; failed int := 0; report text := '';
  sync jsonb;
begin
  insert into auth.users (id, email, email_confirmed_at) values (u_owner, 'nrr-cd-owner@nexai.test', now()), (u_op, 'nrr-cd-op@nexai.test', now());
  perform nrr_private.grant_staff('nrr-cd-owner@nexai.test', 'owner', 'Delivery Owner');
  perform nrr_private.grant_staff('nrr-cd-op@nexai.test', 'operator', 'Delivery Operator');
  insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status) values
    (c1, 'CD Plumbing', 'Plumbing', 'Contact', 'contact@cd1.test', 10, 'active'), (c2, 'CD Digital', 'Digital', 'Contact', 'contact@cd2.test', 10, 'active');
  insert into public.nrr_client_access (client_id, user_id, access_level) values (c1, u_op, 'manage');
  -- Each campaign targets a segment of three eligible (fictional) customers; the approved
  -- snapshot is their real fingerprint, which the send boundary recomputes.
  insert into public.nrr_segments (id, client_id, name, kind, rule) values (seg1, c1, 'CD1 all', 'membership', '{"source":"test"}'), (seg2, c2, 'CD2 all', 'membership', '{"source":"test"}');
  insert into public.nrr_contacts (client_id, email, first_name)
  select cl, e, 'Fictional' from unnest(array[c1, c2]) cl, unnest(array['a@cdt.test', 'b@cdt.test', 'c@cdt.test']) e;
  update public.nrr_contacts set eligibility_status = 'verified_eligible', eligibility_reason = 'documented_consent' where client_id in (c1, c2);
  insert into public.nrr_segment_members (segment_id, client_id, contact_id) select case client_id when c1 then seg1 else seg2 end, client_id, id from public.nrr_contacts where client_id in (c1, c2);
  h := encode(sha256(convert_to(E'a@cdt.test\nb@cdt.test\nc@cdt.test', 'UTF8')), 'hex');

  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  insert into public.nrr_campaigns (client_id, name, target_segment, subject, email_body) values (c1, 'Winter service', 'Past customers', 'Time for your boiler service', 'Hello {{ contact.FIRSTNAME }}') returning id, reply_ref into camp, ref;
  insert into public.nrr_campaigns (client_id, name, target_segment, subject, email_body) values (c2, 'Website refresh', 'Website customers', 'New website?', 'Hello') returning id, reply_ref into camp2, ref2;
  mb := public.nrr_register_reply_mailbox(c1, 'Campaign replies', 'replies@cd1.test');
  perform public.nrr_register_reply_mailbox(c2, 'Campaign replies', 'replies@cd2.test');
  reply_plain := 'replies+nrr-' || ref || '@cd1.test';
  reply_direct := 'replies+' || mb.route_token || '-nrr-' || ref || '@cd1.test';
  sync := jsonb_build_object('brevo_sync', jsonb_build_object('list_id', 41, 'list_name', 'CD list', 'recipients', 3, 'recipients_sha256', h, 'sync_id', 'x', 'synced_at', now()));
  update public.nrr_campaigns set audience = sync where id = camp;   -- owner may record the synced list
  execute 'reset role';
  update public.nrr_campaigns set segment_id = case client_id when c1 then seg1 else seg2 end where id in (camp, camp2);

  -- 1. Sender: owner/admin only, through the function; never by a direct update; one address per client.
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  begin update public.nrr_clients set sender_name = 'X', sender_email = 'x@cd1.test' where id = c1; ok := false; exception when insufficient_privilege then ok := true; end;
  begin perform public.nrr_set_client_sender(c1, 'CD Plumbing', 'hello@cd1.test'); ok := ok and false; exception when insufficient_privilege then ok := ok and true; end;
  -- Operators can't record a Brevo list or any delivery field either.
  begin update public.nrr_campaigns set audience = '{}'::jsonb where id = camp; ok := ok and false; exception when insufficient_privilege then ok := ok and true; end;
  execute 'reset role';
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[operator sender/list]'; end if;
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  res := public.nrr_set_client_sender(c1, ' CD Plumbing ', ' Hello@CD1.test ');
  begin perform public.nrr_set_client_sender(c2, 'Someone', 'hello@cd1.test'); ok := false; exception when unique_violation then ok := true; end;
  if ok and res->>'sender_email' = 'hello@cd1.test' then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[sender set/unique]'; end if;
  begin update public.nrr_clients set sender_email = 'other@cd1.test' where id = c1; ok := false; exception when insufficient_privilege then ok := true; end;
  begin update public.nrr_campaigns set live_draft = true where id = camp; ok := ok and false; exception when insufficient_privilege then ok := ok and true; end;
  begin update public.nrr_campaigns set approved_at = now(), approval_fingerprint = fp where id = camp; ok := ok and false; exception when insufficient_privilege then ok := ok and true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[direct delivery writes]'; end if;

  -- 2. Live draft: only this campaign's own list, reviewed audience, client sender and tagged Reply-To.
  ok := true;
  begin perform public.nrr_record_live_brevo_draft(camp, '17', 42, 'hello@cd1.test', 'CD Plumbing', reply_plain, 3, h, 'f1', true); ok := false;
  exception when raise_exception then ok := ok and sqlerrm like '%own synced list%'; end;
  begin perform public.nrr_record_live_brevo_draft(camp, '17', 41, 'hello@cd1.test', 'CD Plumbing', reply_plain, 3, fp, 'f1', true); ok := false;
  exception when raise_exception then ok := ok and sqlerrm like '%audience%'; end;
  begin perform public.nrr_record_live_brevo_draft(camp, '17', 41, 'hello@cd1.test', 'CD Plumbing', reply_plain, 4, h, 'f1', true); ok := false;
  exception when raise_exception then ok := ok and sqlerrm like '%audience%'; end;
  begin perform public.nrr_record_live_brevo_draft(camp, '17', 41, 'someone@cd2.test', 'CD Plumbing', reply_plain, 3, h, 'f1', true); ok := false;
  exception when raise_exception then ok := ok and sqlerrm like '%sender%'; end;
  begin perform public.nrr_record_live_brevo_draft(camp, '17', 41, 'hello@cd1.test', 'CD Plumbing', 'info@nexai.test', 3, h, 'f1', true); ok := false;
  exception when raise_exception then ok := ok and sqlerrm like '%Reply-To%'; end;
  begin perform public.nrr_record_live_brevo_draft(camp, '17', 41, 'hello@cd1.test', 'CD Plumbing', 'replies+nrr-' || ref2 || '@cd1.test', 3, h, 'f1', true); ok := false;
  exception when raise_exception then ok := ok and sqlerrm like '%Reply-To%'; end;
  begin perform public.nrr_record_live_brevo_draft(camp, '17', 41, 'hello@cd1.test', 'CD Plumbing', 'replies+nrr-' || ref || '@cd2.test', 3, h, 'f1', true); ok := false;
  exception when raise_exception then ok := ok and sqlerrm like '%Reply-To%'; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[live draft checks]'; end if;
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  begin perform public.nrr_record_live_brevo_draft(camp, '17', 41, 'hello@cd1.test', 'CD Plumbing', reply_plain, 3, h, 'f1', true); ok := false; exception when insufficient_privilege then ok := true; end;
  begin perform public.nrr_approve_campaign_send(camp, fp); ok := ok and false; exception when insufficient_privilege then ok := ok and true; end;
  begin perform public.nrr_begin_campaign_send(camp, fp); ok := ok and false; exception when insufficient_privilege then ok := ok and true; end;
  execute 'reset role';
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[operator live functions]'; end if;
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  -- Unverified draft (Brevo not checked): recorded but can't be approved.
  res := public.nrr_record_live_brevo_draft(camp, '17', 41, 'hello@cd1.test', 'CD Plumbing', reply_direct, 3, h, 'f1', false);
  begin perform public.nrr_approve_campaign_send(camp, fp); ok := false; exception when raise_exception then ok := sqlerrm like '%verify%'; end;
  if ok and res->>'status' = 'recorded' then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[unverified approval]'; end if;
  res := public.nrr_record_live_brevo_draft(camp, '18', 41, 'hello@cd1.test', 'CD Plumbing', reply_plain, 3, h, 'f1', true);
  select count(*) into n from public.nrr_campaigns where id = camp and live_draft and brevo_campaign_id = '18' and reply_to = reply_plain and recipient_count = 3 and brevo_verified_at is not null;
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[live draft recorded]'; end if;

  -- 3. Approval, then any content edit withdraws it.
  perform public.nrr_approve_campaign_send(camp, fp);
  update public.nrr_campaigns set subject = 'Time for your boiler service!' where id = camp;
  select count(*) into n from public.nrr_campaigns where id = camp and approved_at is null and approval_fingerprint is null;
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[edit withdraws approval]'; end if;

  -- 4. Send needs the exact approval; it is claimed once; a second claim is refused; nothing can be edited meanwhile.
  begin perform public.nrr_begin_campaign_send(camp, fp); ok := false; exception when raise_exception then ok := sqlerrm like '%approved%'; end;
  perform public.nrr_approve_campaign_send(camp, fp2);
  begin perform public.nrr_begin_campaign_send(camp, fp); ok := ok and false; exception when raise_exception then ok := ok and sqlerrm like '%approved%'; end;
  res := public.nrr_begin_campaign_send(camp, fp2);
  begin perform public.nrr_begin_campaign_send(camp, fp2); ok := ok and false; exception when raise_exception then ok := ok and sqlerrm like '%already%'; end;
  begin update public.nrr_campaigns set email_body = 'Changed' where id = camp; ok := ok and false; exception when raise_exception then ok := ok and sqlerrm like '%no longer be changed%'; end;
  if ok and res->>'status' = 'sending' then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[single send claim]'; end if;

  -- 5. A definite Brevo refusal: nothing sent, approval withdrawn; a retry needs a fresh approval.
  perform public.nrr_finish_campaign_send(camp, 'failed', '{"code":"brevo_rejected","status":400}');
  select send_status into st from public.nrr_campaigns where id = camp and approved_at is null and sent_at is null and brevo_error->>'code' = 'brevo_rejected';
  begin perform public.nrr_begin_campaign_send(camp, fp2); ok := false; exception when raise_exception then ok := sqlerrm like '%approved%'; end;
  if ok and st = 'failed' then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[failed send]'; end if;

  -- 6. Uncertain outcome: blocked until Brevo is checked; Brevo still "draft" -> not sent.
  perform public.nrr_approve_campaign_send(camp, fp2);
  perform public.nrr_begin_campaign_send(camp, fp2);
  perform public.nrr_finish_campaign_send(camp, 'uncertain', '{"code":"timeout"}');
  begin perform public.nrr_begin_campaign_send(camp, fp2); ok := false; exception when raise_exception then ok := sqlerrm like '%already%'; end;
  res := public.nrr_record_campaign_brevo_check(camp, 'draft', true, null, null, null);
  if ok and res->>'send_status' = 'failed' then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[uncertain->failed]'; end if;

  -- 7. Uncertain resolved as sent by Brevo; sent campaigns are final.
  perform public.nrr_approve_campaign_send(camp, fp2);
  perform public.nrr_begin_campaign_send(camp, fp2);
  perform public.nrr_finish_campaign_send(camp, 'uncertain', '{"code":"timeout"}');
  res := public.nrr_record_campaign_brevo_check(camp, 'sent', true, '{"delivered":3}', null, now());
  begin perform public.nrr_begin_campaign_send(camp, fp2); ok := false; exception when raise_exception then ok := sqlerrm like '%already%'; end;
  begin perform public.nrr_record_live_brevo_draft(camp, '19', 41, 'hello@cd1.test', 'CD Plumbing', reply_plain, 3, h, 'f1', true); ok := ok and false;
  exception when raise_exception then ok := ok and sqlerrm like '%already been sent%'; end;
  select count(*) into n from public.nrr_campaigns where id = camp and send_status = 'sent' and sent_at is not null and brevo_campaign_status = 'sent' and brevo_stats->>'delivered' = '3';
  if ok and n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[uncertain->sent]'; end if;

  -- 8. Test-mode drafts (not live) still record exactly as before; another client's campaign is untouched.
  update public.nrr_campaigns set brevo_campaign_id = '7', brevo_campaign_status = 'draft', brevo_created_at = now() where id = camp2;
  select count(*) into n from public.nrr_campaigns where id = camp2 and brevo_campaign_id = '7' and not live_draft and send_status is null;
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[test-mode draft]'; end if;
  begin perform public.nrr_record_campaign_brevo_check(camp2, 'draft', true, null, null, null); ok := false; exception when no_data_found then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[check on non-live]'; end if;

  -- 9. The normal path: approve -> claim -> Brevo accepted -> sent, with timestamps and audit trail.
  update public.nrr_campaigns set audience = sync || jsonb_build_object('brevo_sync', (sync->'brevo_sync') || '{"list_id": 43}') where id = camp2;
  perform public.nrr_set_client_sender(c2, 'CD Digital', 'hello@cd2.test');
  perform public.nrr_record_live_brevo_draft(camp2, '20', 43, 'hello@cd2.test', 'CD Digital', 'replies+nrr-' || ref2 || '@cd2.test', 3, h, 'f2', true);
  perform public.nrr_approve_campaign_send(camp2, fp);
  perform public.nrr_begin_campaign_send(camp2, fp);
  res := public.nrr_finish_campaign_send(camp2, 'sent', null);
  select count(*) into n from public.nrr_campaigns where id = camp2 and send_status = 'sent' and sent_at is not null and brevo_campaign_status = 'in_process' and send_requested_by = u_owner;
  select count(*) into ok from (select 1 from public.nrr_audit_events where entity_id = camp2::text and action in ('brevo_live_draft_recorded', 'campaign_send_approved', 'campaign_send_started', 'campaign_send_sent') having count(*) = 4) x;
  if n = 1 and ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[normal send]'; end if;
  begin perform public.nrr_finish_campaign_send(camp2, 'sent', null); ok := false; exception when raise_exception then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[finish twice]'; end if;
  execute 'reset role';
  raise exception 'NRR_RLS_REPORT passed=% failed=% %', passed, failed, report;
end
$test$;
