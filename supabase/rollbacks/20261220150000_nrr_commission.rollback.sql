-- Rollback for 20261220150000_nrr_commission.sql: removes commission agreements, commission ledger, statements, settlements, operating costs.
-- LOCAL rehearsal: scripts/db/rehearse-rollbacks.sh. Never run against Production without a backup and sign-off.
-- WARNING: drops the rows held in these tables. Payments and commission records should be exported first.
begin;
select set_config('nrr.deleting_client', 'rollback', true);
drop table if exists public.nrr_commission_agreements, public.nrr_commission_entries, public.nrr_operating_costs cascade;
drop function if exists public.nrr_accrue_running_charges(uuid,date) cascade;
drop function if exists public.nrr_commission_record(uuid,text,bigint,date,text,text) cascade;
drop function if exists public.nrr_commission_statement(uuid,date,date) cascade;
drop function if exists public.nrr_commission_sync(uuid) cascade;
drop function if exists public.nrr_owner_finance(date,date) cascade;
drop function if exists nrr_private.agreement_on(uuid,date) cascade;
drop function if exists nrr_private.balance_effect(text,bigint) cascade;
drop function if exists nrr_private.commission_target(uuid) cascade;
drop function if exists nrr_private.guard_agreement() cascade;
drop function if exists nrr_private.is_owner() cascade;
drop function if exists nrr_private.pct_of(bigint,integer) cascade;
drop function if exists public.nrr_settlement_queue() cascade;
commit;
