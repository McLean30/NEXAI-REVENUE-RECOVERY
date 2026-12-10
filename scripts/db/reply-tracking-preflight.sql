-- =============================================================================
-- Reply tracking PRE-FLIGHT. READ-ONLY: safe to run at any time in the
-- Supabase SQL editor. Shows whether automatic reply capture is active, who
-- can call the machine functions, and what it has stored. Changes nothing.
-- =============================================================================
select
  (select enabled from nrr_private.inbound_reply_config where id = 1)                       as capture_enabled,
  (select secret_sha256 is not null from nrr_private.inbound_reply_config where id = 1)     as secret_hash_stored,
  (select retention_days from nrr_private.inbound_reply_config where id = 1)                as retention_days,
  has_function_privilege('anon', 'public.nrr_capture_inbound_reply(text, jsonb)', 'execute')                         as anon_can_capture,
  has_function_privilege('anon', 'public.nrr_record_inbound_classification(text, uuid, text, jsonb)', 'execute')     as anon_can_classify,
  has_function_privilege('anon', 'public.nrr_inbound_awaiting_analysis(text, integer, integer)', 'execute')          as anon_can_list_pending,
  has_function_privilege('authenticated', 'public.nrr_capture_inbound_reply(text, jsonb)', 'execute')                as staff_can_capture,
  (select count(*) from public.nrr_reply_mailboxes where status = 'active')                 as active_mailboxes,
  (select count(*) from public.nrr_inbound_messages)                                        as inbound_messages,
  (select count(*) from public.nrr_inbound_messages where client_id is null)                as inbound_unmatched,
  (select count(*) from public.nrr_replies where source = 'inbox')                          as inbox_leads,
  (select count(*) from public.nrr_contact_suppressions)                                    as suppressions,
  (select count(*) from public.nrr_clients where business_name = 'NRR E2E Test Client (fictional)') as e2e_test_client_present;
