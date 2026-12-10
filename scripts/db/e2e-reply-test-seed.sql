-- =============================================================================
-- Controlled end-to-end reply test: FICTIONAL fixtures in the shared database.
-- OWNER-APPROVED STEP ONLY. Run once in the Supabase SQL editor, BEFORE
-- activation. Creates, in one transaction and audited as the owner:
--   * client   "NRR E2E Test Client (fictional)" (separate from Nexai Digital)
--   * contacts "Test Customer 1..n", one per test CUSTOMER inbox (pending
--              review: they can never be marketed to or synced to Brevo). An
--              address may also be a contact of another client: that record is
--              not touched, and routing only matches customers of the routed
--              client.
--   * campaign "E2E test: boiler service (fictional)" (draft, no Brevo draft:
--              it can't be sent) with its own NRR- reply reference
--   * mailbox  your test REPLY inbox, with a new secret route token
-- Nothing is sent and no existing record is touched. Undo everything with
-- e2e-reply-test-cleanup.sql.
--
-- Replace the two placeholders:
--   <TEST_REPLY_INBOX>      the address test replies go to, without a "+tag".
--                           For test replies sent straight to the watched
--                           Microsoft 365 inbox, use info@nexai-digital.com
--                           (the test Gmail accounts then write to
--                           info+<route token>@nexai-digital.com).
--   <TEST_CUSTOMER_INBOXES> the test Gmail addresses the replies come from,
--                           comma-separated (1 to 10).
-- =============================================================================
begin;

create temp table e2e_params on commit drop as select
  lower(btrim('<TEST_REPLY_INBOX>'))    as reply_inbox,     -- the fictional business's reply address; forwards to the capture address
  array(select distinct lower(btrim(x)) from unnest(string_to_array('<TEST_CUSTOMER_INBOXES>', ',')) x where btrim(x) <> '') as customer_inboxes;

do $seed$
declare
  p e2e_params;
  v_owner uuid;
  v_client uuid;
  v_email text;
  i int := 0;
begin
  select * into p from e2e_params;
  if p.reply_inbox !~ '^[^@\s<>",;+]+@[^@\s<>",;]+\.[^@\s<>",;]+$'
     or coalesce(cardinality(p.customer_inboxes), 0) not between 1 and 10
     or exists (select 1 from unnest(p.customer_inboxes) e where e !~ '^[^@\s<>",;]+@[^@\s<>",;]+\.[^@\s<>",;]+$' or e = p.reply_inbox) then
    raise exception 'Replace both placeholders: one reply inbox (no + tag) and 1 to 10 different customer inboxes, comma-separated. Nothing was changed.';
  end if;
  if exists (select 1 from public.nrr_clients where business_name = 'NRR E2E Test Client (fictional)') then
    raise exception 'The E2E test client already exists. Run e2e-reply-test-cleanup.sql first. Nothing was changed.';
  end if;
  -- Isolation: the reply inbox must not be any client's registered mailbox or a customer.
  if exists (select 1 from public.nrr_reply_mailboxes where reply_address = p.reply_inbox and status <> 'retired')
     or exists (select 1 from public.nrr_contacts where email = p.reply_inbox) then
    raise exception 'The reply inbox is already a registered mailbox or a customer address. Nothing was changed.';
  end if;

  -- Act as the owner, so every row is audited and the owner-only checks apply.
  select user_id into v_owner from public.nrr_staff where role = 'owner' and is_active order by created_at limit 1;
  if v_owner is null then raise exception 'No active owner found. Nothing was changed.'; end if;
  perform set_config('request.jwt.claim.sub', v_owner::text, true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);

  insert into public.nrr_clients (business_name, industry, contact_name, contact_email, commission_rate, status, internal_notes, created_by)
  values ('NRR E2E Test Client (fictional)', 'Test (fictional)', 'Test Contact', 'e2e-test@nrr-fictional.test', 10, 'active',
          'Fictional client for the controlled reply-tracking test. Delete with scripts/db/e2e-reply-test-cleanup.sql.', v_owner)
  returning id into v_client;
  foreach v_email in array p.customer_inboxes loop
    i := i + 1;
    insert into public.nrr_contacts (client_id, email, first_name, last_name) values (v_client, v_email, 'Test Customer', i::text);
  end loop;
  insert into public.nrr_campaigns (client_id, name, target_segment, subject, email_body)
  values (v_client, 'E2E test: boiler service (fictional)', 'Fictional test segment',
          'E2E test: time for your boiler service', 'Fictional test campaign for reply tracking. Never sent.');
  perform public.nrr_register_reply_mailbox(v_client, 'E2E test replies', p.reply_inbox);
end
$seed$;

-- What the test needs (keep private: the route token makes the forwarding address).
select c.id as test_client_id,
       'NRR-' || cp.reply_ref as campaign_reference,
       mb.reply_address as reply_inbox,
       mb.route_token as route_token,
       split_part(mb.reply_address, '@', 1) || '+' || mb.route_token || '@' || split_part(mb.reply_address, '@', 2) as send_test_replies_to_if_reply_inbox_is_the_capture_inbox,
       (select count(*) from public.nrr_contacts k where k.client_id = c.id) as test_customers
from public.nrr_clients c
join public.nrr_campaigns cp on cp.client_id = c.id
join public.nrr_reply_mailboxes mb on mb.client_id = c.id and mb.status = 'active'
where c.business_name = 'NRR E2E Test Client (fictional)';

commit;
