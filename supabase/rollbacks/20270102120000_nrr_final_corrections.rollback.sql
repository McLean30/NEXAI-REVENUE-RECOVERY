-- =============================================================================
-- ROLLBACK for 20270102120000_nrr_final_corrections.sql (LOCAL rehearsal first).
-- Restores the four previous functions and removes the two new ones. Campaign
-- statuses already settled as "sent"/"uncertain" and recipients marked
-- "uncertain" after an interrupted batch are left as they are (they record
-- what happened; nothing is resent).
-- =============================================================================
begin;
do $$
declare r record;
begin
  for r in select definition from nrr_private.replaced_functions where migration = '20270102120000' loop
    execute r.definition;
  end loop;
end;
$$;
delete from nrr_private.replaced_functions where migration = '20270102120000';
drop function if exists public.nrr_service_reply_routing(text, uuid, uuid, uuid);
drop function if exists nrr_private.personal_email_settle(uuid);
-- The previous rule, for new rows only (an individual campaign already settled keeps its recorded outcome).
alter table public.nrr_campaigns drop constraint nrr_campaigns_send_complete;
alter table public.nrr_campaigns add constraint nrr_campaigns_send_complete check (send_status is null or (live_draft and send_requested_at is not null)) not valid;
commit;
