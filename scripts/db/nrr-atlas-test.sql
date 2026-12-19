-- =============================================================================
-- Atlas conversations: ownership, client isolation, append-only messages, and
-- client deletion covering the new tables. Ends with NRR_RLS_REPORT (rollback).
-- LOCAL database only. Fictional data only.
-- =============================================================================
do $test$
declare
  u_owner uuid := gen_random_uuid(); u_op uuid := gen_random_uuid(); u_op2 uuid := gen_random_uuid();
  c1 uuid := gen_random_uuid(); c2 uuid := gen_random_uuid();
  conv uuid; conv_all uuid; n int; ok boolean; j jsonb; req uuid := gen_random_uuid();
  passed int := 0; failed int := 0; report text := '';
begin
  insert into auth.users (id, email, email_confirmed_at) values (u_owner, 'nrr-at-owner@nexai.test', now()), (u_op, 'nrr-at-op@nexai.test', now()), (u_op2, 'nrr-at-op2@nexai.test', now());
  perform nrr_private.grant_staff('nrr-at-owner@nexai.test', 'owner', 'Atlas Owner');
  perform nrr_private.grant_staff('nrr-at-op@nexai.test', 'operator', 'Atlas Operator');
  perform nrr_private.grant_staff('nrr-at-op2@nexai.test', 'operator', 'Atlas Operator Two');
  insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status) values
    (c1, 'AT Heating', 'Heating', 'Contact', 'contact@at1.test', 10, 'active'), (c2, 'AT Other', 'Other', 'Contact', 'contact@at2.test', 10, 'active');
  insert into public.nrr_client_access (client_id, user_id, access_level) values (c1, u_op, 'view'), (c1, u_op2, 'view');

  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';

  -- 1. Operator starts a conversation for a client they can see; operator_id is forced to themselves.
  insert into public.nrr_atlas_conversations (client_id, operator_id, title) values (c1, u_op2, 'Morning') returning id into conv;
  select count(*) into n from public.nrr_atlas_conversations where id = conv and operator_id = u_op;
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[operator forced]'; end if;

  -- 2. Not for a client they can't see, and not an all-clients conversation.
  begin insert into public.nrr_atlas_conversations (client_id) values (c2); ok := false; exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[other client]'; end if;
  begin insert into public.nrr_atlas_conversations (client_id) values (null); ok := false; exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[all clients operator]'; end if;

  -- 3. Messages take the conversation's client; atlas rows need a response; no edits.
  insert into public.nrr_atlas_messages (conversation_id, client_id, role, request_id, request_type, content) values (conv, c2, 'operator', req, 'chat', 'Hello');
  insert into public.nrr_atlas_messages (conversation_id, role, request_id, request_type, content, response, provider) values (conv, 'atlas', req, 'chat', 'Hi', '{"summary":"Hi"}', 'mock');
  select count(*) into n from public.nrr_atlas_messages where conversation_id = conv and client_id = c1;
  if n = 2 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[message client]'; end if;
  begin insert into public.nrr_atlas_messages (conversation_id, role, request_id, request_type, content) values (conv, 'atlas', gen_random_uuid(), 'chat', 'x'); ok := false;
  exception when check_violation then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[atlas needs response]'; end if;
  begin update public.nrr_atlas_messages set content = 'changed' where conversation_id = conv; ok := false;
  exception when insufficient_privilege or raise_exception then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[append only]'; end if;
  execute 'reset role';

  -- 4. Another operator with the same client access can't read or write this conversation.
  perform set_config('request.jwt.claim.sub', u_op2::text, true);
  execute 'set local role authenticated';
  select count(*) into n from public.nrr_atlas_messages where conversation_id = conv;
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[other operator read]'; end if;
  begin insert into public.nrr_atlas_messages (conversation_id, role, request_id, request_type, content) values (conv, 'operator', gen_random_uuid(), 'chat', 'x'); ok := false;
  exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[other operator write]'; end if;
  execute 'reset role';

  -- 5. Losing client access hides the conversation.
  delete from public.nrr_client_access where client_id = c1 and user_id = u_op;
  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';
  select count(*) into n from public.nrr_atlas_conversations where id = conv;
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[access revoked]'; end if;
  execute 'reset role';

  -- 6. Owners may hold an all-clients conversation.
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  insert into public.nrr_atlas_conversations (client_id) values (null) returning id into conv_all;
  select count(*) into n from public.nrr_atlas_conversations where id = conv_all;
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[owner all clients]'; end if;

  -- 7. Client deletion removes the new rows (SMS campaign, quotation, Atlas conversation).
  execute 'reset role';
  insert into public.nrr_quotations (client_id, reference) values (c1, 'Q-AT-1');
  insert into public.nrr_sms_campaigns (client_id, name) values (c1, 'AT SMS');
  insert into public.nrr_sms_settings (client_id) values (c1);
  perform set_config('request.jwt.claim.sub', u_owner::text, true);
  execute 'set local role authenticated';
  j := public.nrr_delete_client(c1, 'AT Heating');
  execute 'reset role';
  select count(*) into n from public.nrr_atlas_conversations where client_id = c1;
  select n + count(*) into n from public.nrr_sms_campaigns where client_id = c1;
  select n + count(*) into n from public.nrr_quotations where client_id = c1;
  if n = 0 and not exists (select 1 from public.nrr_clients where id = c1) then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[client deletion ' || n || ']'; end if;

  raise exception 'NRR_RLS_REPORT passed=% failed=% %', passed, failed, report;
end;
$test$;
