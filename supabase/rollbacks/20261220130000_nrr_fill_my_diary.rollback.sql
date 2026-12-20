-- Rollback for 20261220130000_nrr_fill_my_diary.sql: removes Fill My Diary (availability, holds, bookings, waitlist, releases).
-- LOCAL rehearsal: scripts/db/rehearse-rollbacks.sh. Never run against Production without a backup and sign-off.
-- WARNING: drops the rows held in these tables. Payments and commission records should be exported first.
begin;
select set_config('nrr.deleting_client', 'rollback', true);
drop table if exists public.nrr_capacity_claims, public.nrr_capacity_events, public.nrr_capacity_releases, public.nrr_capacity_slots, public.nrr_capacity_waitlist cascade;
drop function if exists public.nrr_capacity_cancel(uuid,text) cascade;
drop function if exists public.nrr_capacity_claim(uuid,uuid,text,text,uuid) cascade;
drop function if exists public.nrr_capacity_create(uuid,jsonb,text,integer) cascade;
drop function if exists public.nrr_capacity_mark_released(uuid) cascade;
drop function if exists public.nrr_capacity_match(uuid,integer,integer) cascade;
drop function if exists public.nrr_capacity_queue_release(uuid,uuid[],integer) cascade;
drop function if exists public.nrr_capacity_reopen(uuid,text) cascade;
drop function if exists public.nrr_capacity_update_claim(uuid,text,text) cascade;
drop function if exists public.nrr_capacity_waitlist_add(uuid,uuid) cascade;
drop function if exists public.nrr_diary_report(uuid,date,date) cascade;
drop function if exists nrr_private.capacity_after_change(uuid) cascade;
drop function if exists nrr_private.capacity_housekeeping(uuid) cascade;
drop function if exists nrr_private.capacity_remaining(uuid) cascade;
drop function if exists nrr_private.guard_capacity_slot() cascade;
commit;
