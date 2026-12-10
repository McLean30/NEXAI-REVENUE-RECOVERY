-- =============================================================================
-- Controlled end-to-end reply test: REMOVE all test data. Run in the Supabase
-- SQL editor after the test (after deactivate-reply-tracking.sql if the test
-- is over). Deletes, in one transaction:
--   * the fictional client "NRR E2E Test Client (fictional)" and everything
--     that belongs to it, through the app's own permanent client deletion
--     (contact, campaign, mailbox, captured messages, leads, activities,
--     notifications and audit rows);
--   * captured messages that were NOT routed to any client (client_id is null)
--     since the test client was created. While the test client's mailbox is the
--     only one registered, those can only be test or stray messages.
-- Nexai Digital and every other client are untouched (checked below).
-- =============================================================================
begin;

do $cleanup$
declare
  v_owner uuid;
  v_client uuid;
  v_since timestamptz;
  v_other_mailboxes bigint;
  n bigint;
begin
  select id, created_at into v_client, v_since from public.nrr_clients where business_name = 'NRR E2E Test Client (fictional)';
  if v_client is null then
    raise notice 'No E2E test client found; only checking for unrouted test messages.';
    v_since := now() - interval '30 days';
  end if;
  select count(*) into v_other_mailboxes from public.nrr_reply_mailboxes where client_id is distinct from v_client and status <> 'retired';
  if v_other_mailboxes > 0 then
    raise exception 'Other clients now have reply mailboxes, so unrouted messages may be real. Remove test messages individually instead. Nothing was changed.';
  end if;

  select user_id into v_owner from public.nrr_staff where role = 'owner' and is_active order by created_at limit 1;
  perform set_config('request.jwt.claim.sub', v_owner::text, true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);

  delete from public.nrr_inbound_messages where client_id is null and captured_at >= v_since;
  get diagnostics n = row_count;
  raise notice 'Unrouted test messages removed: %', n;

  if v_client is not null then
    perform public.nrr_delete_client(v_client, 'NRR E2E Test Client (fictional)');
  end if;
end
$cleanup$;

commit;

-- Check (expect e2e_client 0; the other counts as before the test).
select (select count(*) from public.nrr_clients where business_name = 'NRR E2E Test Client (fictional)') as e2e_client,
       (select count(*) from public.nrr_clients) as clients,
       (select count(*) from public.nrr_contacts) as contacts,
       (select count(*) from public.nrr_campaigns) as campaigns,
       (select count(*) from public.nrr_replies) as replies,
       (select count(*) from public.nrr_inbound_messages) as inbound_messages,
       (select count(*) from public.nrr_reply_mailboxes) as mailboxes;
