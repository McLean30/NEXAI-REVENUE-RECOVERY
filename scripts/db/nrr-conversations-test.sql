-- =============================================================================
-- Unified conversations, review queue, shared-number holds and human-approved replies (Build 3).
-- Ends with NRR_RLS_REPORT (everything rolls back). LOCAL database only. Fictional data.
-- =============================================================================
create temp table if not exists t_results (name text, ok boolean, detail text);
grant all on t_results to public;
create or replace function pg_temp.ck(p_name text, p_ok boolean, p_detail text default null) returns void language sql as $$
  insert into t_results values (p_name, coalesce(p_ok, false), p_detail);
$$;
create or replace function pg_temp.as_user(p uuid) returns void language plpgsql as $$
begin perform set_config('request.jwt.claim.sub', p::text, true); execute 'set local role authenticated'; end $$;
create or replace function pg_temp.reply(p_client uuid, p_contact uuid, p_channel text, p_text text, p_at timestamptz, p_class text default null) returns uuid language plpgsql as $$
declare v uuid;
begin
  insert into public.nrr_replies (client_id, contact_id, campaign_name, reply_text, category, summary, recommended_action, channel, received_at, classification)
  values (p_client, p_contact, 'Winter service', p_text, coalesce(nrr_private.category_for(p_class), 'interested'), 'Reply', 'Review', p_channel, p_at, p_class) returning id into v;
  return v;
end $$;

do $test$
declare
  u_owner uuid := gen_random_uuid(); u_op uuid := gen_random_uuid(); u_op2 uuid := gen_random_uuid(); u_view uuid := gen_random_uuid();
  ca uuid := gen_random_uuid(); cb uuid := gen_random_uuid();
  ka uuid := gen_random_uuid(); kb uuid := gen_random_uuid(); ka2 uuid := gen_random_uuid();
  dev uuid := gen_random_uuid(); camp_a uuid := gen_random_uuid(); camp_b uuid := gen_random_uuid(); bat_a uuid := gen_random_uuid(); bat_b uuid := gen_random_uuid();
  conv uuid; conv2 uuid; r1 uuid; r2 uuid; d public.nrr_reply_drafts; j jsonb; ok boolean; n int; v text; item uuid; sms uuid; msg text;
  passed int; failed int; report text;
begin
  insert into auth.users (id, email, email_confirmed_at) values (u_owner, 'nrr-cv-owner@nexai.test', now()), (u_op, 'nrr-cv-op@nexai.test', now()),
    (u_op2, 'nrr-cv-op2@nexai.test', now()), (u_view, 'nrr-cv-view@nexai.test', now());
  perform nrr_private.grant_staff('nrr-cv-owner@nexai.test', 'owner', 'CV Owner');
  perform nrr_private.grant_staff('nrr-cv-op@nexai.test', 'operator', 'CV Operator');
  perform nrr_private.grant_staff('nrr-cv-op2@nexai.test', 'operator', 'CV Operator Two');
  perform nrr_private.grant_staff('nrr-cv-view@nexai.test', 'viewer', 'CV Viewer');
  insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status) values
    (ca, 'Clyde Boilers', 'Heating', 'Contact', 'a@clyde.test', 10, 'active'), (cb, 'Kelvin Sparks', 'Electrical', 'Contact', 'b@kelvin.test', 10, 'active');
  insert into public.nrr_client_access (client_id, user_id, access_level) values (ca, u_op, 'manage'), (ca, u_op2, 'manage'), (ca, u_view, 'view');
  -- Two clients each have a customer on the SAME (shared household) number.
  insert into public.nrr_contacts (id, client_id, email, mobile_e164, first_name) values
    (ka, ca, 'morag@customer.test', '+447700900111', 'Morag'), (kb, cb, 'morag.b@customer.test', '+447700900111', 'Morag'),
    (ka2, ca, 'iain@customer.test', '+447700900222', 'Iain');
  insert into public.nrr_sms_settings (client_id, sms_enabled, sender_label, quiet_start_hour, quiet_end_hour) values (ca, true, 'Clyde Boilers mobile', 21, 8);
  insert into public.nrr_sms_devices (id, device_ref, label, authorised) values (dev, 'cv-device-1', 'Shared test phone', true);
  insert into public.nrr_sms_campaigns (id, client_id, name, body) values (camp_a, ca, 'A texts', 'Hi'), (camp_b, cb, 'B texts', 'Hi');
  insert into public.nrr_sms_batches (id, client_id, sms_campaign_id, request_id, batch_no, recipient_count, device_id, simulation) values (bat_a, ca, camp_a, gen_random_uuid(), 1, 1, dev, true), (bat_b, cb, camp_b, gen_random_uuid(), 1, 1, dev, true);

  -- 1. Ambiguous STOP from a shared number: review item, hold on the number, nothing visible to operators.
  insert into public.nrr_inbound_sms (message_key, device_id, sender_e164, body, received_at, match_status, candidate_client_ids, opt_out)
  values (encode(sha256('cv-stop-1'::bytea), 'hex'), dev, '+447700900111', 'STOP', now() - interval '1 hour', 'ambiguous', array[ca, cb], 'clear') returning id into sms;
  select id into item from public.nrr_review_items where source_id = sms;
  perform pg_temp.ck('ambiguous STOP -> review item', (select reason from public.nrr_review_items where id = item) = 'ambiguous_opt_out');
  perform pg_temp.ck('ambiguous STOP -> number on hold', nrr_private.phone_on_hold('+447700900111'));
  update public.nrr_sms_batches set simulation = false where id in (bat_a, bat_b);
  begin
    insert into public.nrr_sms_messages (client_id, sms_campaign_id, batch_id, contact_id, phone_e164, body, status) values (cb, camp_b, bat_b, kb, '+447700900111', 'Offer', 'queued');
    ok := false;
  exception when others then ok := sqlerrm like '%on hold%'; end;
  perform pg_temp.ck('held number: real text refused for every client', ok);
  update public.nrr_sms_batches set simulation = true where id in (bat_a, bat_b);
  perform pg_temp.as_user(u_op);
  perform pg_temp.ck('operator cannot see the review queue or holds', not exists (select 1 from public.nrr_review_items) and not exists (select 1 from public.nrr_phone_holds));
  begin perform public.nrr_review_resolve(item, 'assign', ca, 'Operator guess'); ok := false; exception when others then ok := sqlstate = '42501'; end;
  execute 'reset role';
  perform pg_temp.ck('operator cannot resolve review items', ok);
  perform pg_temp.as_user(u_owner);
  begin perform public.nrr_review_resolve(item, 'assign', gen_random_uuid(), 'Not a candidate'); ok := false; exception when others then ok := sqlerrm like '%candidate%'; end;
  perform public.nrr_review_resolve(item, 'assign', ca, 'Morag confirmed by phone she is the Clyde Boilers customer');
  execute 'reset role';
  perform pg_temp.ck('assignment limited to candidate clients', ok);
  perform pg_temp.ck('assigned: lead and thread for client A only', exists (select 1 from public.nrr_conversations where client_id = ca and contact_id = ka)
    and not exists (select 1 from public.nrr_conversations where client_id = cb));
  perform pg_temp.ck('assigned STOP suppresses A''s number', exists (select 1 from public.nrr_contact_suppressions where client_id = ca and phone_e164 = '+447700900111' and lifted_at is null));
  perform pg_temp.ck('B is not suppressed by A''s customer''s STOP', not exists (select 1 from public.nrr_contact_suppressions where client_id = cb and phone_e164 = '+447700900111'));
  perform pg_temp.ck('hold released after resolution', not nrr_private.phone_on_hold('+447700900111'));
  perform pg_temp.ck('resolution audited', exists (select 1 from public.nrr_audit_events where entity = 'review_item' and entity_id = item::text));

  -- 2. Email thread: quoted history split, unread state, out-of-order arrival.
  r1 := pg_temp.reply(ca, ka2, 'email', E'Yes, please call me about a new boiler.\n\nOn Mon, 7 Dec 2026, Clyde Boilers wrote:\n> Is your boiler due a service?', now() - interval '2 hours', 'callback_requested');
  select id into conv from public.nrr_conversations where client_id = ca and contact_id = ka2;
  perform pg_temp.ck('email reply opens a thread', conv is not null);
  perform pg_temp.ck('quoted history kept separately', (select body_text = 'Yes, please call me about a new boiler.' and quoted_text like 'On Mon%' from public.nrr_conversation_messages where reply_id = r1));
  perform pg_temp.ck('new thread is unread', (select unread from public.nrr_conversations where id = conv));
  r2 := pg_temp.reply(ca, ka2, 'sms', 'Also can you text me a price?', now() - interval '30 minutes', 'quotation_requested');
  perform pg_temp.reply(ca, ka2, 'email', 'Older message captured late', now() - interval '5 hours');
  perform pg_temp.ck('email and SMS in one thread', (select count(*) from public.nrr_conversation_messages where conversation_id = conv) = 3
    and (select count(distinct channel) from public.nrr_conversation_messages where conversation_id = conv) = 2);
  perform pg_temp.ck('latest inbound is by send time, not capture order',
    (select m.reply_id from public.nrr_conversations c join public.nrr_conversation_messages m on m.id = c.latest_inbound_message_id where c.id = conv) = r2);
  perform pg_temp.as_user(u_op);
  perform public.nrr_conversation_mark(conv, true);
  execute 'reset role';
  perform pg_temp.ck('marked read', not (select unread from public.nrr_conversations where id = conv));

  -- 3. Spoofed scope and roles.
  perform pg_temp.as_user(u_op);
  perform pg_temp.ck('operator does not see client B threads', not exists (select 1 from public.nrr_conversations where client_id = cb));
  execute 'reset role';
  insert into public.nrr_contacts (id, client_id, email, first_name) values (gen_random_uuid(), cb, 'other@customer.test', 'Other');
  perform pg_temp.reply(cb, (select id from public.nrr_contacts where client_id = cb and email = 'other@customer.test'), 'email', 'Hello B', now());
  select id into conv2 from public.nrr_conversations where client_id = cb;
  perform pg_temp.as_user(u_op);
  begin perform public.nrr_reply_draft_save(conv2, 0, 'email', 'Re', 'Hi', 'operator', false); ok := false; exception when others then ok := sqlstate = 'P0002'; end;
  execute 'reset role';
  perform pg_temp.ck('cannot draft on another client''s thread', ok);
  perform pg_temp.as_user(u_view);
  begin perform public.nrr_reply_draft_save(conv, 0, 'email', 'Re', 'Hi', 'operator', false); ok := false; exception when others then ok := sqlstate = '42501'; end;
  execute 'reset role';
  perform pg_temp.ck('view-only access cannot draft', ok);

  -- 4. Drafts: versions, stale tabs, approval, new message invalidates approval.
  perform pg_temp.as_user(u_op);
  d := public.nrr_reply_draft_save(conv, 0, 'email', 'Your boiler enquiry', 'Hi Iain, thanks for getting in touch.', 'operator', false);
  perform pg_temp.ck('draft locked to the customer''s own address', d.to_address = 'iain@customer.test' and d.version = 1);
  d := public.nrr_reply_draft_save(conv, 1, 'email', 'Your boiler enquiry', 'Hi Iain, thanks. When suits you for a call?', 'operator', false);
  begin perform public.nrr_reply_draft_save(conv, 1, 'email', 'X', 'Overwrite from an old tab', 'operator', false); ok := false; exception when others then ok := sqlerrm like '%another tab%'; end;
  perform pg_temp.ck('stale tab refused', ok and d.version = 2);
  begin perform public.nrr_reply_draft_save(conv, 2, 'sms', null, 'Text instead', 'operator', false); ok := false; exception when others then ok := sqlerrm like '%Confirm the change of channel%'; end;
  perform pg_temp.ck('channel switch needs explicit confirmation', ok);
  begin perform public.nrr_reply_approve(d.id, 1); ok := false; exception when others then ok := sqlerrm like '%changed since you read it%'; end;
  perform pg_temp.ck('approving an old version refused', ok);
  d := public.nrr_reply_approve(d.id, 2);
  execute 'reset role';
  perform pg_temp.ck('approved exact version', d.status = 'approved' and d.approved_version = 2);
  perform pg_temp.reply(ca, ka2, 'sms', 'Actually Thursday is best', now() - interval '1 minute');
  perform pg_temp.ck('new customer message withdraws approval', (select status from public.nrr_reply_drafts where id = d.id) = 'draft');
  perform pg_temp.as_user(u_op);
  begin perform public.nrr_reply_send(d.id, 2, 'key-stale-0001', true); ok := false; exception when others then ok := sqlerrm like '%Approve%'; end;
  perform pg_temp.ck('cannot send a withdrawn approval', ok);
  begin perform public.nrr_reply_approve(d.id, 2); ok := false; exception when others then ok := sqlerrm like '%newer customer message%'; end;
  perform pg_temp.ck('must re-read before approving', ok);
  d := public.nrr_reply_draft_save(conv, 2, 'email', 'Your boiler enquiry', 'Hi Iain, Thursday works. We will call you then.', 'operator', false);
  d := public.nrr_reply_approve(d.id, d.version);

  -- 5. Real sending is disabled; simulation is idempotent and single.
  begin perform public.nrr_reply_send(d.id, d.version, 'key-real-00001', false); ok := false; exception when others then ok := sqlerrm like '%not enabled%'; end;
  perform pg_temp.ck('real reply refused while disabled', ok);
  j := public.nrr_reply_send(d.id, d.version, 'key-sim-000001', true);
  perform pg_temp.ck('simulated reply recorded', j ->> 'status' = 'simulated');
  j := public.nrr_reply_send(d.id, d.version, 'key-sim-000001', true);
  perform pg_temp.ck('same click again returns the same result', (j ->> 'duplicate')::boolean);
  begin perform public.nrr_reply_send(d.id, d.version, 'key-sim-000002', true); ok := false; exception when others then ok := sqlerrm like '%already been sent%'; end;
  perform pg_temp.ck('a second send is refused', ok);
  execute 'reset role';
  perform pg_temp.ck('one outbound message in the thread, marked simulated',
    (select count(*) from public.nrr_conversation_messages where conversation_id = conv and direction = 'outbound' and status = 'simulated') = 1);
  perform pg_temp.ck('simulated reply never touches the contact ledger', not exists (select 1 from public.nrr_contact_touches where contact_id = ka2));

  -- 6. Revocation after approval.
  perform pg_temp.as_user(u_op2);
  d := public.nrr_reply_draft_save(conv, 0, 'email', 'Follow-up', 'Hi Iain, just checking Thursday still suits.', 'operator', false);
  d := public.nrr_reply_approve(d.id, d.version);
  execute 'reset role';
  delete from public.nrr_client_access where client_id = ca and user_id = u_op2;
  perform pg_temp.as_user(u_owner);
  j := public.nrr_reply_send(d.id, d.version, 'key-revoke-001', true); ok := j ->> 'reason' = 'approver_revoked';
  execute 'reset role';
  perform pg_temp.ck('approval lapses when the approver loses access', ok and (select status from public.nrr_reply_drafts where id = d.id) = 'draft');
  perform pg_temp.as_user(u_owner);
  perform public.nrr_reply_draft_discard(d.id);
  execute 'reset role';

  -- 7. SMS permissions: opt-out, quiet hours; emergencies need review first.
  perform pg_temp.ck('opted-out number blocks an SMS reply', exists (select 1 from jsonb_array_elements_text(nrr_private.reply_permission(
    (select id from public.nrr_conversations where contact_id = ka), 'sms') -> 'reasons') r where r like '%opted out%'));
  perform pg_temp.ck('quiet hours at 22:30 UK time', exists (select 1 from jsonb_array_elements_text(nrr_private.reply_permission(conv, 'sms', '2026-12-21 22:30Z') -> 'reasons') r where r like 'Quiet hours%'));
  perform pg_temp.ck('daytime SMS allowed', (nrr_private.reply_permission(conv, 'sms', '2026-12-21 12:00Z') ->> 'ok')::boolean);
  perform pg_temp.reply(ca, ka2, 'sms', 'I can smell gas in the kitchen', now(), 'potential_safety_emergency');
  perform pg_temp.ck('emergency marks the thread urgent and for review', (select priority = 'urgent' and needs_review from public.nrr_conversations where id = conv));
  perform pg_temp.as_user(u_op);
  d := public.nrr_reply_draft_save(conv, 0, 'sms', null, 'Please leave the property and call the gas emergency line.', 'operator', false);
  begin perform public.nrr_reply_approve(d.id, d.version); ok := false; exception when others then ok := sqlerrm like '%Review needed first%'; end;
  begin perform public.nrr_conversation_clear_review(conv, 'Called the customer'); ok := ok and false; exception when others then ok := ok and sqlstate = '42501'; end;
  execute 'reset role';
  perform pg_temp.ck('review blocks replies; only owner/admin clears it', ok);
  perform pg_temp.as_user(u_owner);
  perform public.nrr_conversation_clear_review(conv, 'Owner phoned the customer and the client');
  execute 'reset role';
  perform pg_temp.ck('review cleared with a note', exists (select 1 from public.nrr_conversation_notes where conversation_id = conv and body like 'Review cleared:%'));

  -- 8. Real path (enabled only inside this test): acceptance is not delivery; events never go backwards.
  update nrr_private.reply_send_config set enabled = true;
  -- With the live-integration layer, each channel has its own switch too.
  if exists (select 1 from information_schema.columns where table_schema = 'nrr_private' and table_name = 'reply_send_config' and column_name = 'sms_enabled') then
    execute 'update nrr_private.reply_send_config set sms_enabled = true, email_enabled = true';
  end if;
  -- Move quiet hours away from the time this test happens to run.
  update public.nrr_sms_settings set quiet_start_hour = (extract(hour from now() at time zone 'Europe/London')::int + 2) % 24,
    quiet_end_hour = (extract(hour from now() at time zone 'Europe/London')::int + 3) % 24 where client_id = ca;
  perform pg_temp.as_user(u_op);
  d := public.nrr_reply_draft_save(conv, d.version, 'sms', null, 'We have passed your details to the engineer.', 'operator', false);
  d := public.nrr_reply_approve(d.id, d.version);
  j := public.nrr_reply_send(d.id, d.version, 'key-real-00002', false);
  perform pg_temp.ck('real path claims as queued', j ->> 'status' = 'queued');
  perform public.nrr_reply_record_outcome(d.id, 'accepted', 'prov-1');
  perform public.nrr_reply_record_outcome(d.id, 'delivered', 'prov-1');
  d := public.nrr_reply_record_outcome(d.id, 'accepted', 'prov-1');
  execute 'reset role';
  perform pg_temp.ck('late "accepted" never undoes "delivered"', d.status = 'delivered');
  update nrr_private.reply_send_config set enabled = false;

  -- 9. Notes are internal and append-only; reminders.
  perform pg_temp.as_user(u_op);
  perform public.nrr_conversation_note_add(conv, 'Customer prefers mornings.');
  perform public.nrr_conversation_reminder(conv, null, now() + interval '1 day', 'Call Iain back', false);
  execute 'reset role';
  begin update public.nrr_conversation_notes set body = 'changed' where conversation_id = conv; ok := false; exception when others then ok := true; end;
  perform pg_temp.ck('notes cannot be edited', ok);
  perform pg_temp.ck('notes never appear as messages', not exists (select 1 from public.nrr_conversation_messages where body_text like '%prefers mornings%'));
  perform pg_temp.ck('reminder set for the owner', exists (select 1 from public.nrr_conversation_reminders where conversation_id = conv and done_at is null));

  select count(*) filter (where t.ok), count(*) filter (where not t.ok), coalesce(string_agg(' FAIL[' || t.name || coalesce(' ' || t.detail, '') || ']', '') filter (where not t.ok), '')
    into passed, failed, report from t_results t;
  raise exception 'NRR_RLS_REPORT passed=% failed=% %', passed, failed, report;
end;
$test$;
