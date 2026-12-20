-- Rollback for 20261220140000_nrr_jobs_payments.sql: removes jobs, payment ledger, attribution queue, client outcomes and update links.
-- LOCAL rehearsal: scripts/db/rehearse-rollbacks.sh. Never run against Production without a backup and sign-off.
-- WARNING: drops the rows held in these tables. Payments and commission records should be exported first.
begin;
select set_config('nrr.deleting_client', 'rollback', true);
drop view if exists public.nrr_attribution_issues, public.nrr_outcomes_queue;
drop table if exists public.nrr_job_events, public.nrr_jobs, public.nrr_lead_outcomes, public.nrr_outcome_settings, public.nrr_outcome_tokens, public.nrr_payments, nrr_private.outcome_link_config cascade;
drop function if exists public.nrr_job_attribution(uuid,text,text) cascade;
drop function if exists public.nrr_job_move(uuid,text,text) cascade;
drop function if exists public.nrr_outcome_token_create(uuid,text,integer) cascade;
drop function if exists public.nrr_outcome_token_revoke(uuid) cascade;
drop function if exists public.nrr_outcome_token_submit(text,text,text,text,bigint) cascade;
drop function if exists public.nrr_outcome_token_view(text,text) cascade;
drop function if exists public.nrr_outcome_update(uuid,text,text,boolean,text,uuid) cascade;
drop function if exists nrr_private.guard_job() cascade;
drop function if exists nrr_private.guard_payment() cascade;
drop function if exists nrr_private.job_transition_allowed(text,text) cascade;
drop function if exists nrr_private.outcome_from_handover() cascade;
drop function if exists nrr_private.payment_history() cascade;
drop function if exists nrr_private.payment_recognised(uuid) cascade;
drop function if exists public.nrr_record_payment(jsonb) cascade;
commit;
