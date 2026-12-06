-- =============================================================================
-- Automatic reply tracking: mailbox routing, Message-ID deduplication,
-- classification write-back, retry list and client isolation. Same safety
-- pattern as the other tests: one DO block that ALWAYS ends by raising
-- NRR_RLS_REPORT, so every fixture is rolled back. LOCAL database only.
-- =============================================================================
do $test$
declare
  u_owner uuid := gen_random_uuid(); u_op2 uuid := gen_random_uuid();
  c1 uuid := gen_random_uuid(); c2 uuid := gen_random_uuid();
  k1 uuid := gen_random_uuid(); k2 uuid := gen_random_uuid();
  camp1 uuid; camp2 uuid; ref1 text; ref2 text;
  mb1 public.nrr_reply_mailboxes; mb2 public.nrr_reply_mailboxes; mb1b public.nrr_reply_mailboxes;
  secret text := repeat('s', 40);
  res jsonb; m1 uuid; key1 text := repeat('a', 64); n int; ok boolean; v_text text; rep uuid;
  safe jsonb := '{"category":"interested","summary":"Wants a quote","recommended_action":"Call them back","requires_human":true,"stop_followups":true,"warnings":["Check availability"]}';
  passed int := 0; failed int := 0; report text := '';
begin
  insert into auth.users (id, email, email_confirmed_at) values (u_owner, 'nrr-rr-owner@nexai.test', now()), (u_op2, 'nrr-rr-op2@nexai.test', now());
  perform nrr_private.grant_staff('nrr-rr-owner@nexai.test', 'owner', 'Routing Owner');
  perform nrr_private.grant_staff('nrr-rr-op2@nexai.test', 'operator', 'Client Two Operator');
  insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status) values
    (c1, 'RR Plumbing', 'Plumbing', 'Contact', 'contact@rr1.test', 10, 'active'), (c2, 'RR Digital', 'Digital', 'Contact', 'contact@rr2.test', 10, 'active');
  insert into public.nrr_client_access (client_id, user_id, access_level) values (c2, u_op2, 'manage');
  set local session_replication_role = replica;
  insert into public.nrr_contacts (id, client_id, email, first_name) values (k1, c1, 'ann@rr.example', 'Ann'), (k2, c2, 'zed@rr.example', 'Zed');
  set local session_replication_role = origin;

  -- 1. Campaigns get a random reply reference automatically (also when staff create them), and it can't change.
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  insert into public.nrr_campaigns (client_id, name, target_segment, subject, email_body) values (c1, 'Boiler reminder', 'Past boiler customers', 'Time for your boiler service', 'Hello') returning id, reply_ref into camp1, ref1;
  insert into public.nrr_campaigns (client_id, name, target_segment, subject, email_body) values (c2, 'Website refresh', 'Website customers', 'Time for your boiler service', 'Hello') returning id, reply_ref into camp2, ref2;
  if ref1 ~ '^[0-9a-f]{12}$' and ref2 ~ '^[0-9a-f]{12}$' and ref1 <> ref2 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[reply refs]'; end if;
  begin update public.nrr_campaigns set reply_ref = ref2 where id = camp1; ok := false; exception when raise_exception or unique_violation then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[reply ref changed]'; end if;
  execute 'reset role';
  -- Campaigns need a Brevo draft for subject matching (as in Phase 4).
  update public.nrr_campaigns set brevo_campaign_id = '701', brevo_campaign_status = 'draft', brevo_created_at = now() where id in (camp1, camp2);

  -- 2. Mailbox registration: owner/admin only; one live registration per address; staff see only their clients' mailboxes.
  perform set_config('request.jwt.claim.sub', u_op2::text, true);
  execute 'set local role authenticated';
  begin perform public.nrr_register_reply_mailbox(c2, 'Replies', 'replies@rr2.test'); ok := false; exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[operator registers]'; end if;
  begin insert into public.nrr_reply_mailboxes (client_id, label, reply_address, route_token) values (c2, 'x', 'x@rr2.test', repeat('2', 32)); ok := false;
  exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[direct mailbox insert]'; end if;
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  mb1 := public.nrr_register_reply_mailbox(c1, 'Campaign replies', 'Replies@RR1.test');
  mb2 := public.nrr_register_reply_mailbox(c2, 'Campaign replies', 'replies@rr2.test');
  if mb1.route_token ~ '^[0-9a-f]{32}$' and mb1.route_token <> mb2.route_token and mb1.reply_address = 'replies@rr1.test' and mb1.status = 'active' then passed := passed + 1;
  else failed := failed + 1; report := report || ' FAIL[register]'; end if;
  begin perform public.nrr_register_reply_mailbox(c2, 'Duplicate', 'replies@rr1.test'); ok := false; exception when unique_violation then ok := true; end;
  begin perform public.nrr_register_reply_mailbox(c2, 'Tagged', 'replies+x@rr2.test'); ok := ok and false; exception when check_violation then ok := ok and true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[address registered twice]'; end if;
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', u_op2::text, true);
  execute 'set local role authenticated';
  select count(*) into n from public.nrr_reply_mailboxes;
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[mailbox visibility ' || n || ']'; end if;
  execute 'reset role';

  -- 3. Closed by default: no API role may call the machine functions until activation.
  execute 'set local role anon';
  begin perform public.nrr_record_inbound_classification(secret, gen_random_uuid(), key1, safe); ok := false; exception when insufficient_privilege then ok := true; end;
  begin perform public.nrr_inbound_awaiting_analysis(secret, 5, 0); ok := false; exception when insufficient_privilege then ok := ok and true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[closed by default]'; end if;
  execute 'reset role';
  -- Documented activation: grant to anon (the server's key), store the secret's hash, enable.
  execute 'grant execute on function public.nrr_capture_inbound_reply(text, jsonb), public.nrr_record_inbound_classification(text, uuid, text, jsonb), public.nrr_inbound_awaiting_analysis(text, integer, integer) to anon';
  update nrr_private.inbound_reply_config set secret_sha256 = encode(sha256(convert_to(secret, 'UTF8')), 'hex'), enabled = false where id = 1;
  execute 'set local role anon';
  begin perform public.nrr_inbound_awaiting_analysis(secret, 5, 0); ok := false; exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[secret without enabling]'; end if;
  execute 'reset role';
  update nrr_private.inbound_reply_config set enabled = true where id = 1;
  execute 'set local role anon';
  begin perform public.nrr_record_inbound_classification(repeat('x', 40), gen_random_uuid(), key1, safe); ok := false; exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[wrong secret]'; end if;

  -- 4. Routed by the mailbox token, campaign by its reply reference, customer within that client.
  res := public.nrr_capture_inbound_reply(secret, jsonb_build_object('message_key', key1, 'provider', 'make', 'received_at', now(),
    'sender_email', 'ANN@rr.example', 'subject', 'Re: Time for your boiler service', 'excerpt', 'Yes please, can you quote?', 'route_token', mb1.route_token, 'recipients', jsonb_build_array('Replies@RR1.test', 'replies+' || mb1.route_token || '@capture.test'), 'campaign_ref', ref1));
  m1 := (res ->> 'id')::uuid;
  if res ->> 'status' = 'captured' and (res ->> 'needs_analysis')::boolean and res ->> 'campaign_match' = 'reference' and res ->> 'customer_match' = 'sender_email'
     and res -> 'analysis_input' ->> 'business_name' = 'RR Plumbing' and res -> 'analysis_input' ->> 'campaign_name' = 'Boiler reminder'
     and res -> 'analysis_input' ->> 'reply_text' = 'Yes please, can you quote?' and res ->> 'message_key' = key1
  then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[routed capture ' || res::text || ']'; end if;
  execute 'reset role';
  select (client_id = c1 and campaign_id = camp1 and contact_id = k1 and mailbox_id = mb1.id and routing_warning is null) into ok from public.nrr_inbound_messages where id = m1;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[stored routing]'; end if;
  execute 'set local role anon';

  -- 5. Another client's campaign reference can't pull a reply across clients; another client's customer isn't matched.
  res := public.nrr_capture_inbound_reply(secret, jsonb_build_object('message_key', repeat('b', 64), 'provider', 'make', 'received_at', now(),
    'sender_email', 'zed@rr.example', 'subject', 'Hello', 'excerpt', 'Interested.', 'route_token', mb1.route_token, 'recipients', jsonb_build_array('Replies@RR1.test', 'replies+' || mb1.route_token || '@capture.test'), 'campaign_ref', ref2));
  execute 'reset role';
  select (client_id = c1 and campaign_id is null and contact_id is null and routing_warning = 'campaign_other_client' and contact_match = 'none') into ok
    from public.nrr_inbound_messages where id = (res ->> 'id')::uuid;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[cross-client ref ' || res::text || ']'; end if;
  execute 'set local role anon';
  -- 5b. Subject matching stays inside the mailbox's client (client 2 has a campaign with the same subject).
  res := public.nrr_capture_inbound_reply(secret, jsonb_build_object('message_key', repeat('c', 64), 'provider', 'make', 'received_at', now(),
    'sender_email', 'someone@rr.example', 'subject', 'RE: Time for your boiler service', 'excerpt', 'How much?', 'route_token', mb2.route_token, 'recipients', jsonb_build_array('replies@rr2.test')));
  execute 'reset role';
  select (client_id = c2 and campaign_id = camp2 and campaign_match = 'subject') into ok from public.nrr_inbound_messages where id = (res ->> 'id')::uuid;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[subject within client]'; end if;
  execute 'set local role anon';

  -- 6. Unknown, missing or retired tokens are kept unmatched for an admin; a paused mailbox stores nothing.
  res := public.nrr_capture_inbound_reply(secret, jsonb_build_object('message_key', repeat('d', 64), 'provider', 'make', 'received_at', now(),
    'sender_email', 'ann@rr.example', 'excerpt', 'Hi', 'route_token', repeat('9', 32), 'campaign_ref', ref1));
  execute 'reset role';
  select (client_id is null and status = 'unmatched' and routing_warning = 'unknown_mailbox' and campaign_id is null and contact_id is null) into ok
    from public.nrr_inbound_messages where id = (res ->> 'id')::uuid;
  if ok and not (res ->> 'needs_analysis')::boolean and res -> 'analysis_input' = 'null'::jsonb then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[unknown token ' || res::text || ']'; end if;
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  perform public.nrr_set_reply_mailbox_status(mb2.id, 'paused');
  execute 'reset role';
  execute 'set local role anon';
  res := public.nrr_capture_inbound_reply(secret, jsonb_build_object('message_key', repeat('e', 64), 'provider', 'make', 'received_at', now(), 'excerpt', 'Paused?', 'route_token', mb2.route_token, 'recipients', jsonb_build_array('replies@rr2.test')));
  execute 'reset role';
  select count(*) into n from public.nrr_inbound_messages where message_key = repeat('e', 64);
  if res ->> 'status' = 'mailbox_paused' and n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[paused ' || res::text || ']'; end if;
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  perform public.nrr_set_reply_mailbox_status(mb2.id, 'active');
  mb1b := public.nrr_rotate_reply_mailbox(mb1.id);
  execute 'reset role';
  execute 'set local role anon';
  res := public.nrr_capture_inbound_reply(secret, jsonb_build_object('message_key', repeat('f', 64), 'provider', 'make', 'received_at', now(), 'excerpt', 'Old address', 'route_token', mb1.route_token));
  v_text := res ->> 'id';
  res := public.nrr_capture_inbound_reply(secret, jsonb_build_object('message_key', repeat('0', 64), 'provider', 'make', 'received_at', now(), 'excerpt', 'New address', 'route_token', mb1b.route_token, 'recipients', jsonb_build_array('replies@rr1.test')));
  execute 'reset role';
  select (select routing_warning = 'retired_mailbox' and client_id is null from public.nrr_inbound_messages where id = v_text::uuid)
     and (select client_id = c1 and mailbox_id = mb1b.id from public.nrr_inbound_messages where id = (res ->> 'id')::uuid) into ok;
  if ok and mb1b.route_token <> mb1.route_token then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[rotate]'; end if;
  execute 'set local role anon';

  -- 6a. A plus-addressed Reply-To (replies+nrr-<ref>@client) still counts as the client's registered mailbox.
  res := public.nrr_capture_inbound_reply(secret, jsonb_build_object('message_key', repeat('9', 64), 'provider', 'make', 'received_at', now(), 'excerpt', 'Via plus address',
    'route_token', mb1b.route_token, 'recipients', jsonb_build_array('replies+nrr-' || ref1 || '@rr1.test'), 'campaign_ref', ref1));
  execute 'reset role';
  select (client_id = c1 and campaign_id = camp1 and routing_warning is null) into ok from public.nrr_inbound_messages where id = (res ->> 'id')::uuid;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[plus-addressed recipient ' || res::text || ']'; end if;
  execute 'set local role anon';

  -- 6b. A valid token is not enough on its own: the client's mailbox must be an original recipient.
  res := public.nrr_capture_inbound_reply(secret, jsonb_build_object('message_key', repeat('8', 64), 'provider', 'make', 'received_at', now(), 'excerpt', 'Injected',
    'route_token', mb1b.route_token, 'recipients', jsonb_build_array('replies+' || mb1b.route_token || '@capture.test')));
  execute 'reset role';
  select (client_id is null and status = 'unmatched' and routing_warning = 'recipient_mismatch') into ok from public.nrr_inbound_messages where id = (res ->> 'id')::uuid;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[recipient mismatch ' || res::text || ']'; end if;
  execute 'set local role anon';

  -- 7. Message-ID deduplication: the same message again returns the original, still offering analysis.
  res := public.nrr_capture_inbound_reply(secret, jsonb_build_object('message_key', key1, 'provider', 'make', 'received_at', now(), 'excerpt', 'Different text', 'route_token', mb1b.route_token, 'recipients', jsonb_build_array('replies@rr1.test')));
  if res ->> 'status' = 'duplicate' and (res ->> 'id')::uuid = m1 and (res ->> 'needs_analysis')::boolean and res -> 'analysis_input' ->> 'reply_text' = 'Yes please, can you quote?'
  then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[duplicate ' || res::text || ']'; end if;

  -- 8. Retry list: routed, still unanalysed messages older than the minimum age.
  execute 'reset role';
  update public.nrr_inbound_messages set captured_at = now() - interval '10 minutes' where id = m1;
  execute 'set local role anon';
  res := public.nrr_inbound_awaiting_analysis(secret, 50, 300);
  select count(*) into n from jsonb_array_elements(res) x where (x ->> 'id')::uuid = m1 and x ->> 'message_key' = key1 and x -> 'analysis_input' ->> 'campaign_name' = 'Boiler reminder';
  if n = 1 and not exists (select 1 from jsonb_array_elements(res) x where x -> 'analysis_input' = 'null'::jsonb) then passed := passed + 1;
  else failed := failed + 1; report := report || ' FAIL[retry list ' || res::text || ']'; end if;

  -- 9. Classification needs the id AND its Message-ID key; unsafe or invalid results save nothing (message stays for retry).
  begin perform public.nrr_record_inbound_classification(secret, m1, repeat('b', 64), safe); ok := false; exception when no_data_found then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[id without key]'; end if;
  begin perform public.nrr_record_inbound_classification(secret, m1, key1, safe || '{"requires_human":false}'); ok := false; exception when invalid_parameter_value then ok := true; end;
  begin perform public.nrr_record_inbound_classification(secret, m1, key1, safe || '{"category":"buy_now"}'); ok := false; exception when invalid_parameter_value then ok := ok and true; end;
  execute 'reset role';
  if ok and exists (select 1 from public.nrr_inbound_messages where id = m1 and status = 'pending_review' and reply_id is null) then passed := passed + 1;
  else failed := failed + 1; report := report || ' FAIL[unsafe refused]'; end if;
  execute 'set local role anon';

  -- 10. A valid classification creates the lead once, linked to client, campaign and customer.
  res := public.nrr_record_inbound_classification(secret, m1, key1, safe);
  rep := (res ->> 'reply_id')::uuid;
  execute 'reset role';
  select (r.client_id = c1 and r.campaign_id = camp1 and r.contact_id = k1 and r.source = 'inbox' and r.category = 'interested' and r.lead_status = 'awaiting_review'
          and r.reply_text = 'Yes please, can you quote?' and r.campaign_name = 'Boiler reminder' and r.requires_human and r.stop_followups
          and m.status = 'analysed' and m.reply_id = r.id and r.received_at = m.received_at) into ok
    from public.nrr_replies r join public.nrr_inbound_messages m on m.id = r.inbound_message_id where r.id = rep;
  if res ->> 'status' = 'saved' and ok and not (res ->> 'suppression_review')::boolean then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[saved ' || res::text || ']'; end if;
  execute 'set local role anon';
  res := public.nrr_record_inbound_classification(secret, m1, key1, safe || '{"category":"complaint"}');
  if res ->> 'status' = 'duplicate' and (res ->> 'reply_id')::uuid = rep then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[classification repeat ' || res::text || ']'; end if;
  res := public.nrr_inbound_awaiting_analysis(secret, 50, 0);
  if not exists (select 1 from jsonb_array_elements(res) x where (x ->> 'id')::uuid = m1) then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[retry after save]'; end if;

  -- 11. Unmatched or dismissed messages can't be classified.
  begin perform public.nrr_record_inbound_classification(secret, v_text::uuid, repeat('f', 64), safe); ok := false;
  exception when raise_exception then ok := sqlerrm like '%not routed%'; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[unmatched classified]'; end if;

  -- 12. An unsubscribe is flagged for human review; nothing is suppressed or changed automatically.
  res := public.nrr_capture_inbound_reply(secret, jsonb_build_object('message_key', repeat('7', 64), 'provider', 'make', 'received_at', now(),
    'sender_email', 'ann@rr.example', 'excerpt', 'Please remove me from your list.', 'route_token', mb1b.route_token, 'recipients', jsonb_build_array('replies@rr1.test'), 'campaign_ref', ref1));
  res := public.nrr_record_inbound_classification(secret, (res ->> 'id')::uuid, repeat('7', 64), safe || '{"category":"Unsubscribe","summary":"Asks to be removed"}');
  execute 'reset role';
  if (res ->> 'suppression_review')::boolean and res ->> 'category' = 'unsubscribe'
     and not exists (select 1 from public.nrr_contact_suppressions where client_id = c1)
     and exists (select 1 from public.nrr_contacts where id = k1 and eligibility_status = 'unknown')
  then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[unsubscribe review ' || res::text || ']'; end if;

  -- 13. Client isolation: client 2's operator sees none of client 1's captured messages or leads.
  perform set_config('request.jwt.claim.sub', u_op2::text, true);
  execute 'set local role authenticated';
  select count(*) into n from public.nrr_inbound_messages where client_id = c1 or client_id is null;
  select n + count(*) into n from public.nrr_replies where client_id = c1;
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[cross-client visibility ' || n || ']'; end if;
  execute 'reset role';

  -- 14. Deleting a client still works with mailboxes and captured replies, and leaves the other client alone.
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  res := public.nrr_delete_client(c1, 'RR Plumbing');
  execute 'reset role';
  if (select count(*) from public.nrr_reply_mailboxes where client_id = c1) = 0 and (select count(*) from public.nrr_inbound_messages where client_id = c1) = 0
     and (select count(*) from public.nrr_reply_mailboxes where client_id = c2) = 1 then passed := passed + 1;
  else failed := failed + 1; report := report || ' FAIL[client deletion]'; end if;

  raise exception 'NRR_RLS_REPORT passed=% failed=% %', passed, failed, report;
end;
$test$;
