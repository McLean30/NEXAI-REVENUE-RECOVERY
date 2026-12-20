-- =============================================================================
-- Phase 4: reply attribution, lead actions, revenue attribution and the
-- (disabled) inbound reply capture. Same safety pattern as the other tests:
-- one DO block that ALWAYS ends by raising NRR_RLS_REPORT, so every fixture is
-- rolled back. LOCAL database only (see verify-migrations.sh). Fictional data.
-- =============================================================================
do $test$
declare
  u_owner uuid := gen_random_uuid(); u_op uuid := gen_random_uuid(); u_op2 uuid := gen_random_uuid(); u_viewer uuid := gen_random_uuid();
  c1 uuid := gen_random_uuid(); c2 uuid := gen_random_uuid();
  k1 uuid; k2 uuid; k_other uuid; k_supp uuid; camp1 uuid; camp1b uuid; camp2 uuid; rep1 uuid; rep2 uuid; rep3 uuid; rev1 uuid; rev2 uuid; act1 uuid;
  m1 uuid; m2 uuid; res jsonb; n int; ok boolean; v_text text; v_ts timestamptz; v_ts2 timestamptz; v_big bigint; v_bool boolean;
  secret text := repeat('s', 40);
  passed int := 0; failed int := 0; report text := '';
begin
  -- This suite tests the legacy ledger's own rules. Its history-only mode (20261220170000)
  -- is tested in nrr-migration-review-test.sql; switch it off here (rolled back at the end).
  if exists (select 1 from pg_trigger where tgname = 'nrr_revenue_entries_history_only') then
    execute 'alter table public.nrr_revenue_entries disable trigger nrr_revenue_entries_history_only';
  end if;
  insert into auth.users (id, email, email_confirmed_at) values
    (u_owner, 'nrr-p4-owner@nexai.test', now()), (u_op, 'nrr-p4-op@nexai.test', now()),
    (u_op2, 'nrr-p4-op2@nexai.test', now()), (u_viewer, 'nrr-p4-viewer@nexai.test', now());
  perform nrr_private.grant_staff('nrr-p4-owner@nexai.test', 'owner', 'P4 Owner');
  perform nrr_private.grant_staff('nrr-p4-op@nexai.test', 'operator', 'P4 Operator');
  perform nrr_private.grant_staff('nrr-p4-op2@nexai.test', 'operator', 'P4 Operator Two');
  perform nrr_private.grant_staff('nrr-p4-viewer@nexai.test', 'viewer', 'P4 Viewer');
  insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status) values
    (c1, 'P4 Heating', 'Plumbing', 'Contact', 'one@p4.test', 10, 'active'),
    (c2, 'P4 Garage', 'Automotive', 'Contact', 'two@p4.test', 8, 'active');
  insert into public.nrr_client_access (client_id, user_id, access_level) values
    (c1, u_op, 'manage'), (c2, u_op2, 'manage'), (c1, u_viewer, 'view');

  -- ---------------------------------------------------------------- fixtures as operator (client 1)
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  insert into public.nrr_contacts (client_id, email, first_name, previous_service) values (c1, 'ann@p4.example', 'Ann', 'Boiler service') returning id into k1;
  insert into public.nrr_contacts (client_id, email, first_name) values (c1, 'bob@p4.example', 'Bob') returning id into k2;
  insert into public.nrr_contacts (client_id, email, first_name) values (c1, 'sue@p4.example', 'Sue') returning id into k_supp;
  insert into public.nrr_contact_suppressions (client_id, email, reason, source) values (c1, 'sue@p4.example', 'unsubscribed', 'manual');
  insert into public.nrr_campaigns (client_id, name, target_segment, subject_lines, subject, email_body, call_to_action,
    brevo_campaign_id, brevo_campaign_status, brevo_created_at)
  values (c1, 'Winter reminder', 'Lapsed', '["Time for your boiler service"]', 'Time for your boiler service', 'Hello {{ contact.FIRSTNAME|default:"there" }},', 'Reply to book',
    '501', 'draft', now()) returning id into camp1;
  insert into public.nrr_campaigns (client_id, name, target_segment, subject_lines, subject, email_body, call_to_action)
  values (c1, 'Spring check', 'Recent', '["Spring check"]', 'Spring check', 'Hello,', 'Reply') returning id into camp1b;
  insert into public.nrr_replies (client_id, campaign_id, campaign_name, reply_text, category, summary, recommended_action, source, received_at)
  values (c1, camp1, 'Winter reminder', 'Yes please, next week works.', 'interested', 'Wants a service', 'Call them', 'inbox', now() - interval '2 hours')
  returning id into rep1;
  insert into public.nrr_replies (client_id, campaign_name, reply_text, category, summary, recommended_action)
  values (c1, 'Typed campaign', 'Please remove me.', 'unsubscribe', 'Unsubscribe', 'Record suppression') returning id into rep2;

  -- 1. A manual reply can't claim to come from the inbox; it starts unlinked to a customer.
  select source into v_text from public.nrr_replies where id = rep1;
  select (contact_id is null and contact_linked_at is null and campaign_linked_at is not null and received_at is not null) into ok from public.nrr_replies where id = rep1;
  if v_text = 'manual' and ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[reply defaults ' || v_text || ']'; end if;

  -- 2. Linking a reply to a customer of the same client records when, and a history entry on the customer.
  update public.nrr_replies set contact_id = k1 where id = rep1;
  select contact_linked_at into v_ts from public.nrr_replies where id = rep1;
  select count(*) into n from public.nrr_contact_events where contact_id = k1 and event_type = 'reply_recorded' and details ->> 'reply_id' = rep1::text;
  if v_ts is not null and n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[link reply to customer]'; end if;

  -- 3. ... and changes nothing about the customer's marketing permission.
  select (eligibility_status = 'unknown' and followups_stopped = false) into ok from public.nrr_contacts where id = k1;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[linking changed eligibility]'; end if;

  -- 4. The client can't forge the link time.
  update public.nrr_replies set contact_linked_at = now() - interval '9 days' where id = rep1;
  select contact_linked_at into v_ts2 from public.nrr_replies where id = rep1;
  if v_ts2 = v_ts then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[link time forged]'; end if;

  -- 5. A manual reply's origin can't be changed later.
  update public.nrr_replies set source = 'inbox' where id = rep2;
  select source into v_text from public.nrr_replies where id = rep2;
  if v_text = 'manual' then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[source changed]'; end if;

  -- 6. Linking an unsubscribe reply to a suppressed customer keeps the suppression and keeps them ineligible.
  update public.nrr_replies set contact_id = k_supp where id = rep2;
  select count(*) into n from public.nrr_contact_suppressions where client_id = c1 and email = 'sue@p4.example' and lifted_at is null;
  select nrr_private.is_marketing_eligible(c.eligibility_status, nrr_private.active_suppression_reason(c.client_id, c.email), c.followups_stopped, c.opt_out_exercised)
    into v_bool from public.nrr_contacts c where c.id = k_supp;
  if n = 1 and v_bool = false then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[suppression precedence on link]'; end if;

  -- 7. Resuming follow-ups on a suppressed customer still leaves them not eligible (suppression wins).
  update public.nrr_contacts set followups_stopped = false where id = k_supp;
  select nrr_private.is_marketing_eligible(c.eligibility_status, nrr_private.active_suppression_reason(c.client_id, c.email), c.followups_stopped, c.opt_out_exercised)
    into v_bool from public.nrr_contacts c where c.id = k_supp;
  if v_bool = false then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[followups resumed re-enabled]'; end if;
  execute 'reset role';

  -- ---------------------------------------------------------------- other client's records
  perform set_config('request.jwt.claim.sub', u_op2::text, true);
  execute 'set local role authenticated';
  insert into public.nrr_contacts (client_id, email, first_name) values (c2, 'ann@p4.example', 'Ann (garage)') returning id into k_other;
  insert into public.nrr_campaigns (client_id, name, target_segment, subject_lines, subject, email_body, call_to_action,
    brevo_campaign_id, brevo_campaign_status, brevo_created_at)
  values (c2, 'Garage winter', 'Lapsed', '["Time for your boiler service"]', 'Time for your boiler service', 'Hello,', 'Reply',
    '601', 'draft', now()) returning id into camp2;
  execute 'reset role';

  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';

  -- 8. A reply can't be linked to another client's customer.
  begin update public.nrr_replies set contact_id = k_other where id = rep1; ok := false;
  exception when foreign_key_violation then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[cross-client customer link]'; end if;

  -- 9. ... nor to another client's campaign.
  begin update public.nrr_replies set campaign_id = camp2 where id = rep1; ok := false;
  exception when raise_exception then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[cross-client campaign link]'; end if;

  -- 10. A viewer can't link anything.
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', u_viewer::text, true);
  execute 'set local role authenticated';
  update public.nrr_replies set contact_id = k2 where id = rep1;
  get diagnostics n = row_count;
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[viewer linked reply]'; end if;
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';

  -- ---------------------------------------------------------------- revenue attribution
  insert into public.nrr_revenue_entries (client_id, reply_id, description, sale_date, sale_amount_pence, commission_rate, verified_at)
  values (c1, rep1, 'Boiler service', '2026-12-01', 123455, 7.5, now() - interval '30 days') returning id into rev1;

  -- 11. A pending sale has no verified date, whatever the client sends; commission is still the fixed rule.
  select verified_at, commission_pence into v_ts, v_big from public.nrr_revenue_entries where id = rev1;
  if v_ts is null and v_big = 9259 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[pending verified_at/commission]'; end if;

  -- 12. Verifying sets the date; invoicing and paying keep it; returning to pending clears it.
  update public.nrr_revenue_entries set payment_status = 'verified' where id = rev1;
  select verified_at into v_ts from public.nrr_revenue_entries where id = rev1;
  update public.nrr_revenue_entries set payment_status = 'paid', paid_at = '2026-12-02' where id = rev1;
  select verified_at into v_ts2 from public.nrr_revenue_entries where id = rev1;
  ok := v_ts is not null and v_ts2 = v_ts;
  update public.nrr_revenue_entries set payment_status = 'pending_verification', paid_at = null where id = rev1;
  select verified_at is null into v_bool from public.nrr_revenue_entries where id = rev1;
  if ok and v_bool then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[verified_at lifecycle]'; end if;

  -- 13. Linking a customer and campaign changes no money and records when (audited).
  update public.nrr_revenue_entries set contact_id = k1, campaign_id = camp1 where id = rev1;
  select (sale_amount_pence = 123455 and commission_rate = 7.5 and commission_pence = 9259 and attribution_updated_at is not null) into ok
    from public.nrr_revenue_entries where id = rev1;
  select count(*) into n from public.nrr_audit_events where entity = 'revenue_entry' and entity_id = rev1::text and action = 'revenue_attribution_changed';
  if ok and n >= 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[sale attribution]'; end if;

  -- 14. A sale can't name a different customer or campaign from its linked reply.
  begin update public.nrr_revenue_entries set contact_id = k2 where id = rev1; ok := false;
  exception when raise_exception then ok := true; end;
  begin update public.nrr_revenue_entries set campaign_id = camp1b where id = rev1; ok := ok and false;
  exception when raise_exception then ok := ok and true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[sale vs reply attribution conflict]'; end if;

  -- 15. ... and the reply can't be re-linked away from what its sale says.
  begin update public.nrr_replies set contact_id = k2 where id = rep1; ok := false;
  exception when raise_exception then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[reply relink under a sale]'; end if;

  -- 16. A sale can't name another client's campaign or customer.
  begin insert into public.nrr_revenue_entries (client_id, campaign_id, description, sale_date, sale_amount_pence, commission_rate)
    values (c1, camp2, 'Wrong client', '2026-12-01', 100, 10); ok := false;
  exception when raise_exception then ok := true; end;
  begin insert into public.nrr_revenue_entries (client_id, contact_id, description, sale_date, sale_amount_pence, commission_rate)
    values (c1, k_other, 'Wrong client', '2026-12-01', 100, 10); ok := ok and false;
  exception when foreign_key_violation then ok := ok and true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[sale cross-client links]'; end if;

  -- 17. A manually attributed sale with no reply is allowed; an unattributed one too.
  insert into public.nrr_revenue_entries (client_id, contact_id, campaign_id, description, sale_date, sale_amount_pence, commission_rate, payment_status)
  values (c1, k2, camp1b, 'Phoned in after the spring email', '2026-12-01', 48000, 10, 'verified') returning id into rev2;
  insert into public.nrr_revenue_entries (client_id, description, sale_date, sale_amount_pence, commission_rate) values (c1, 'Walk-in', '2026-12-01', 10010, 12.5);
  select (verified_at is not null and commission_pence = 4800) into ok from public.nrr_revenue_entries where id = rev2;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[manual attribution]'; end if;

  -- ---------------------------------------------------------------- lead actions
  insert into public.nrr_lead_activities (client_id, reply_id, contact_id, kind, occurred_at, summary, created_by)
  values (c1, rep1, k2, 'phone_call', now() - interval '1 hour', 'Called, booked for Tuesday.', u_owner) returning id into act1;

  -- 18. The customer comes from the reply (not the request) and the author is the signed-in person.
  select (contact_id = k1 and created_by = u_op) into ok from public.nrr_lead_activities where id = act1;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[activity contact/author]'; end if;

  -- 19. The customer's history gets a short entry without the private summary.
  select count(*) into n from public.nrr_contact_events where contact_id = k1 and event_type = 'note'
    and details ->> 'lead_activity_id' = act1::text and summary not like '%Tuesday%';
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[activity contact history]'; end if;

  -- 20. Actions can't be in the future, and a scheduled time is only for appointments.
  begin insert into public.nrr_lead_activities (client_id, reply_id, kind, occurred_at, summary) values (c1, rep1, 'phone_call', now() + interval '2 days', 'Future call'); ok := false;
  exception when raise_exception or check_violation then ok := true; end;
  begin insert into public.nrr_lead_activities (client_id, reply_id, kind, occurred_at, scheduled_for, summary) values (c1, rep1, 'phone_call', now(), now() + interval '2 days', 'Call'); ok := ok and false;
  exception when check_violation then ok := ok and true; end;
  insert into public.nrr_lead_activities (client_id, reply_id, kind, occurred_at, scheduled_for, summary)
  values (c1, rep1, 'appointment_booked', now(), now() + interval '5 days', 'Service visit booked by the client.');
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[activity time rules]'; end if;

  -- 21. Recorded actions can't be edited; they can be voided once, with a reason.
  begin update public.nrr_lead_activities set summary = 'Changed' where id = act1; ok := false;
  exception when raise_exception then ok := true; end;
  update public.nrr_lead_activities set void_reason = 'Logged on the wrong lead' where id = act1;
  select (voided_at is not null and voided_by = u_op and summary = 'Called, booked for Tuesday.') into v_bool from public.nrr_lead_activities where id = act1;
  begin update public.nrr_lead_activities set void_reason = 'Again please' where id = act1; ok := ok and false;
  exception when raise_exception then ok := ok and true; end;
  if ok and v_bool then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[activity void rules]'; end if;

  -- 22. Actions can't be attached to another client's reply, and nobody can delete them.
  begin insert into public.nrr_lead_activities (client_id, reply_id, kind, occurred_at, summary) values (c2, rep1, 'other', now(), 'Wrong client'); ok := false;
  exception when raise_exception or insufficient_privilege then ok := true; end;
  begin delete from public.nrr_lead_activities where id = act1; ok := ok and false;
  exception when insufficient_privilege then ok := ok and true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[activity client/delete]'; end if;
  execute 'reset role';

  -- 23. A viewer can read actions but not record one.
  perform set_config('request.jwt.claim.sub', u_viewer::text, true);
  execute 'set local role authenticated';
  select count(*) into n from public.nrr_lead_activities where reply_id = rep1;
  begin insert into public.nrr_lead_activities (client_id, reply_id, kind, occurred_at, summary) values (c1, rep1, 'other', now(), 'Viewer note'); ok := false;
  exception when insufficient_privilege then ok := true; end;
  if ok and n = 2 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[viewer activity ' || n || ']'; end if;
  execute 'reset role';

  -- ---------------------------------------------------------------- inbound capture (disabled by default)
  -- Phase 5 revokes EXECUTE while replies are paused; these checks exercise the
  -- function as it behaves after the documented activation step (re-grant to anon).
  -- The grant is rolled back with every other fixture.
  execute 'grant execute on function public.nrr_capture_inbound_reply(text, jsonb) to anon';
  -- 24. Out of the box, capture is refused even to a caller with no secret configured.
  perform set_config('request.jwt.claim.sub', '', true);
  execute 'set local role anon';
  begin perform public.nrr_capture_inbound_reply(secret, '{}'); ok := false;
  exception when insufficient_privilege then ok := true; end;
  -- ... and anonymous callers can't read captured messages directly.
  begin select count(*) into n from public.nrr_inbound_messages; ok := ok and false;
  exception when insufficient_privilege then ok := ok and true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[capture not disabled]'; end if;
  execute 'reset role';

  -- 25. A secret alone isn't enough: capture must also be enabled.
  update nrr_private.inbound_reply_config set secret_sha256 = encode(sha256(convert_to(secret, 'UTF8')), 'hex') where id = 1;
  execute 'set local role anon';
  begin perform public.nrr_capture_inbound_reply(secret, '{}'); ok := false;
  exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[capture enabled by secret alone]'; end if;
  execute 'reset role';
  update nrr_private.inbound_reply_config set enabled = true where id = 1;
  -- Client 1's registered campaign reply mailbox (routing by its secret token; see the reply-routing migration).
  insert into public.nrr_reply_mailboxes (client_id, label, reply_address, route_token) values (c1, 'Replies', 'replies@p4client.example', repeat('1', 32));

  execute 'set local role anon';
  -- 26. A wrong secret is refused.
  begin perform public.nrr_capture_inbound_reply(repeat('x', 40), '{}'); ok := false;
  exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[wrong secret]'; end if;

  -- 27. A reply through client 1's mailbox with campaign 1's reply reference is matched to that client, customer and campaign.
  --     (Client 2 has a campaign with the same subject and a contact with the same address: the mailbox decides.)
  execute 'reset role';
  select reply_ref into v_text from public.nrr_campaigns where id = camp1;
  execute 'set local role anon';
  res := public.nrr_capture_inbound_reply(secret, jsonb_build_object(
    'message_key', repeat('a', 64), 'provider', 'test', 'received_at', now() - interval '1 hour', 'sender_email', 'Ann@P4.example',
    'subject', 'RE: Time for your boiler service', 'excerpt', 'Yes, please book me in.', 'route_token', repeat('1', 32), 'recipients', jsonb_build_array('replies@p4client.example'), 'campaign_ref', v_text));
  m1 := (res ->> 'id')::uuid;
  execute 'reset role';
  select (client_id = c1 and contact_id = k1 and campaign_id = camp1 and status = 'pending_review' and campaign_match = 'reference'
          and sender_key = encode(sha256(convert_to('ann@p4.example', 'UTF8')), 'hex')) into ok
    from public.nrr_inbound_messages where id = m1;
  if res ->> 'status' = 'captured' and ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[capture match ' || coalesce(res::text, 'null') || ']'; end if;

  -- 28. The sender's address itself is never stored.
  select count(*) into n from public.nrr_inbound_messages m where m.id = m1 and to_jsonb(m)::text ilike '%ann@p4.example%';
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[sender address stored]'; end if;

  execute 'set local role anon';
  -- 29. The same message again is a no-op (idempotent).
  res := public.nrr_capture_inbound_reply(secret, jsonb_build_object(
    'message_key', repeat('a', 64), 'provider', 'test', 'received_at', now(), 'sender_email', 'ann@p4.example', 'subject', 'Re: x', 'excerpt', 'Again'));
  if res ->> 'status' = 'duplicate' and (res ->> 'id')::uuid = m1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[duplicate ' || res::text || ']'; end if;

  -- 29b. Subject only, through client 1's mailbox: client 2's campaign with the same subject is never considered.
  res := public.nrr_capture_inbound_reply(secret, jsonb_build_object(
    'message_key', repeat('e', 64), 'provider', 'test', 'received_at', now(), 'sender_email', 'bob@p4.example',
    'subject', 'Fwd: Re: Time for your boiler service', 'excerpt', 'Can you call me?', 'route_token', repeat('1', 32), 'recipients', jsonb_build_array('replies@p4client.example')));
  execute 'reset role';
  select (client_id = c1 and contact_id = k2 and campaign_id = camp1 and campaign_match = 'subject' and contact_match = 'sender_email') into ok
    from public.nrr_inbound_messages where id = (res ->> 'id')::uuid;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[subject narrowing ' || res::text || ']'; end if;
  execute 'set local role anon';
  -- 29c. A received time far in the future is refused.
  begin perform public.nrr_capture_inbound_reply(secret, jsonb_build_object(
    'message_key', repeat('f', 64), 'provider', 'test', 'received_at', now() + interval '9 days', 'excerpt', 'Hi')); ok := false;
  exception when invalid_parameter_value then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[future received_at]'; end if;

  -- 30. Text containing an email address is refused (it must be minimised first).
  begin perform public.nrr_capture_inbound_reply(secret, jsonb_build_object(
    'message_key', repeat('b', 64), 'provider', 'test', 'received_at', now(), 'excerpt', 'Write to me at someone@else.example')); ok := false;
  exception when check_violation then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[excerpt with email accepted]'; end if;

  -- 31. No mailbox route: kept unmatched for an admin, never guessed from subjects or senders across clients.
  res := public.nrr_capture_inbound_reply(secret, jsonb_build_object(
    'message_key', repeat('c', 64), 'provider', 'test', 'received_at', now(), 'sender_email', 'nobody@p4.example',
    'subject', 'Re: Time for your boiler service', 'excerpt', 'Interested.'));
  m2 := (res ->> 'id')::uuid;
  execute 'reset role';
  select (client_id is null and status = 'unmatched' and campaign_match = 'none' and contact_match = 'none' and routing_warning = 'no_route') into ok from public.nrr_inbound_messages where id = m2;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[ambiguous capture]'; end if;

  -- 32. Staff can't insert captured messages directly.
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  begin insert into public.nrr_inbound_messages (message_key, provider, received_at, excerpt, contact_match, campaign_match, status, purge_after)
    values (repeat('d', 64), 'test', now(), 'Forged', 'none', 'none', 'unmatched', now()); ok := false;
  exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[direct insert]'; end if;

  -- 33. Unmatched messages are visible to the owner/admin but not to an operator.
  select count(*) into n from public.nrr_inbound_messages where id = m2;
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  select count(*) into v_big from public.nrr_inbound_messages where id in (m1, m2);
  if n = 1 and v_big = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[unmatched visibility ' || n || '/' || v_big || ']'; end if;

  -- 34. Staff can't rewrite the captured text; dismissing needs a reason.
  update public.nrr_inbound_messages set excerpt = 'Rewritten' where id = m1;
  select excerpt into v_text from public.nrr_inbound_messages where id = m1;
  begin update public.nrr_inbound_messages set status = 'dismissed' where id = m1; ok := false;
  exception when raise_exception then ok := true; end;
  if ok and v_text = 'Yes, please book me in.' then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[inbound edit rules]'; end if;

  -- 35. Analysing a captured message saves an inbox reply with the received time and marks the message analysed.
  insert into public.nrr_replies (client_id, campaign_id, contact_id, campaign_name, reply_text, category, summary, recommended_action, inbound_message_id)
  values (c1, camp1, k1, 'Winter reminder', 'Yes, please book me in.', 'interested', 'Wants booking', 'Call', m1) returning id into rep3;
  select (r.source = 'inbox' and r.received_at = m.received_at and m.status = 'analysed' and m.reply_id = rep3) into ok
    from public.nrr_replies r join public.nrr_inbound_messages m on m.id = r.inbound_message_id where r.id = rep3;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[analyse captured]'; end if;

  -- 36. The same captured message can't produce a second reply.
  begin insert into public.nrr_replies (client_id, campaign_name, reply_text, category, summary, recommended_action, inbound_message_id)
    values (c1, 'Winter reminder', 'Again', 'interested', 'x', 'y', m1); ok := false;
  exception when raise_exception or unique_violation then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[second reply from message]'; end if;
  execute 'reset role';

  -- 37. After the retention period the message text, subject and sender hash are cleared (the reply is kept).
  update public.nrr_inbound_messages set purge_after = now() - interval '1 minute' where id = m1;
  perform nrr_private.purge_inbound_messages();
  select (excerpt is null and subject is null and sender_key is null and purged_at is not null) into ok from public.nrr_inbound_messages where id = m1;
  select count(*) into n from public.nrr_replies where id = rep3;
  if ok and n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[purge]'; end if;

  -- 38. Every link change and action is in the audit log.
  select count(*) into n from public.nrr_audit_events where action in ('reply_attribution_changed', 'lead_action_recorded', 'lead_action_voided', 'inbound_captured');
  if n >= 6 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[audit ' || n || ']'; end if;

  raise exception 'NRR_RLS_REPORT passed=% failed=% %', passed, failed, report;
end;
$test$;
