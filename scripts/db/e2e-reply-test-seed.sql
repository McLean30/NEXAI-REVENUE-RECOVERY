-- =============================================================================
-- Controlled end-to-end reply test: FICTIONAL fixtures in the shared database.
-- OWNER-APPROVED STEP ONLY. Run once in the Supabase SQL editor, BEFORE
-- activation. Creates, in one transaction and audited as the owner:
--   * client   "NRR E2E Test Client (fictional)" (separate from Nexai Digital)
--   * contact  "Alex Testcustomer" at your test CUSTOMER inbox (pending review:
--              it can never be marketed to or synced to Brevo)
--   * campaign "E2E test: boiler service (fictional)" (draft, no Brevo draft:
--              it can't be sent) with its own NRR- reply reference
--   * mailbox  your test REPLY inbox, with a new secret route token
-- Nothing is sent and no existing record is touched. Undo everything with
-- e2e-reply-test-cleanup.sql.
--
-- Replace the two placeholders with two DIFFERENT test inboxes you control,
-- neither used by a real client or contact. The reply inbox must not contain
-- a "+tag".
-- =============================================================================
begin;

create temp table e2e_params on commit drop as select
  lower(btrim('<TEST_REPLY_INBOX>'))    as reply_inbox,     -- the fictional business's reply address; forwards to the capture address
  lower(btrim('<TEST_CUSTOMER_INBOX>')) as customer_inbox;  -- the fictional customer's address the test reply is sent from

do $seed$
declare
  p e2e_params;
  v_owner uuid;
  v_client uuid;
begin
  select * into p from e2e_params;
  if p.reply_inbox !~ '^[^@\s<>",;+]+@[^@\s<>",;]+\.[^@\s<>",;]+$'
     or p.customer_inbox !~ '^[^@\s<>",;]+@[^@\s<>",;]+\.[^@\s<>",;]+$'
     or p.reply_inbox = p.customer_inbox then
    raise exception 'Replace both placeholders with two different test inboxes (the reply inbox without a + tag). Nothing was changed.';
  end if;
  if exists (select 1 from public.nrr_clients where business_name = 'NRR E2E Test Client (fictional)') then
    raise exception 'The E2E test client already exists. Run e2e-reply-test-cleanup.sql first. Nothing was changed.';
  end if;
  -- Isolation: the test addresses must not belong to any real client, contact or mailbox.
  if exists (select 1 from public.nrr_contacts where email in (p.reply_inbox, p.customer_inbox))
     or exists (select 1 from public.nrr_clients where lower(contact_email) in (p.reply_inbox, p.customer_inbox))
     or exists (select 1 from public.nrr_reply_mailboxes where reply_address in (p.reply_inbox, p.customer_inbox) and status <> 'retired') then
    raise exception 'A test address is already used by a real client, contact or mailbox. Use dedicated test inboxes. Nothing was changed.';
  end if;

  -- Act as the owner, so every row is audited and the owner-only checks apply.
  select user_id into v_owner from public.nrr_staff where role = 'owner' and is_active order by created_at limit 1;
  if v_owner is null then raise exception 'No active owner found. Nothing was changed.'; end if;
  perform set_config('request.jwt.claim.sub', v_owner::text, true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);

  insert into public.nrr_clients (business_name, industry, contact_name, contact_email, commission_rate, status, internal_notes, created_by)
  values ('NRR E2E Test Client (fictional)', 'Test (fictional)', 'Test Contact', p.reply_inbox, 10, 'active',
          'Fictional client for the controlled reply-tracking test. Delete with scripts/db/e2e-reply-test-cleanup.sql.', v_owner)
  returning id into v_client;
  insert into public.nrr_contacts (client_id, email, first_name, last_name)
  values (v_client, p.customer_inbox, 'Alex', 'Testcustomer');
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
       'Forward the reply inbox to: <capture local part>+' || mb.route_token || '@<capture domain>  (shown on the client page in Preview)' as forwarding_address
from public.nrr_clients c
join public.nrr_campaigns cp on cp.client_id = c.id
join public.nrr_reply_mailboxes mb on mb.client_id = c.id and mb.status = 'active'
where c.business_name = 'NRR E2E Test Client (fictional)';

commit;
