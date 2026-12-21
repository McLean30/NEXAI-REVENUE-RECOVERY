-- Rollback for 20261222120000_nrr_send_boundary.sql: restores the saved function definitions
-- and removes the contact touch ledger. LOCAL rehearsal first; never against Production without a backup.
begin;
drop trigger if exists nrr_sms_messages_touch on public.nrr_sms_messages;
drop trigger if exists nrr_campaigns_touch_outcome on public.nrr_campaigns;
drop function if exists nrr_private.sms_message_touch() cascade;
drop function if exists nrr_private.campaign_touch_outcome() cascade;
drop function if exists public.nrr_campaign_protection_blocks(uuid) cascade;
-- The export depends on the private function: restore the old export first.
do $$ declare d text; begin
  select definition into d from nrr_private.replaced_functions where migration = '20261222120000' and signature = 'public.nrr_campaign_audience_export(uuid, uuid[])';
  execute d;
end $$;
drop function if exists nrr_private.campaign_final_recipients(uuid) cascade;
drop function if exists nrr_private.campaign_protection_blocks(uuid) cascade;
drop function if exists nrr_private.contact_protections(uuid, uuid, uuid) cascade;
do $$ declare r record; begin
  for r in select signature, definition from nrr_private.replaced_functions where migration = '20261222120000' and signature <> 'public.nrr_campaign_audience_export(uuid, uuid[])' loop
    execute r.definition;
  end loop;
end $$;
revoke all on function nrr_private.contact_protections(uuid, uuid) from public, anon, authenticated;
drop function if exists nrr_private.cap_lock(uuid) cascade;
drop table if exists public.nrr_contact_touches cascade;
delete from nrr_private.replaced_functions where migration = '20261222120000';
commit;
