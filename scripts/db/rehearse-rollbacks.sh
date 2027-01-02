#!/usr/bin/env bash
# LOCAL ONLY. Applies every migration to a scratch database, runs the Customer Intelligence, Revenue Intelligence and multichannel
# rollbacks in reverse order, then re-runs the pre-branch SQL suites. Never point this
# at a shared database. Run as postgres:  su postgres -c "cd $(pwd) && bash scripts/db/rehearse-rollbacks.sh"
DB=nrr_rollback_rehearsal
psql -q -d postgres -c "drop database if exists $DB" -c "create database $DB" 2>/dev/null
psql -q -v ON_ERROR_STOP=1 -d $DB -f scripts/db/supabase-auth-stub.sql >/dev/null
for f in supabase/migrations/*.sql; do psql -q -v ON_ERROR_STOP=1 -d $DB -f "$f" >/dev/null 2>&1 || { echo "MIGRATION FAILED $f"; exit 1; }; done
for r in 20270105120000_nrr_sms_gateway_availability; do
  out=$(psql -q -v ON_ERROR_STOP=1 -d $DB -f supabase/rollbacks/$r.rollback.sql 2>&1) && echo "OK   $r" || { echo "FAIL $r"; echo "$out" | grep -i error | head -3; }
done
# Replies, follow-ups and SMS batches work again on the restored (previous) pre-send rules.
for t in scripts/db/nrr-live-integration-test.sql scripts/db/nrr-sms-controls-test.sql scripts/db/nrr-followup-sms-strategies-test.sql; do
  echo "after gateway-availability rollback: $t: $(psql -q -d $DB -f $t 2>&1 | grep -oE 'NRR_RLS_REPORT.*|ERROR.*' | head -1)"
done
for r in 20270104120000_nrr_followup_sms_strategies; do
  out=$(psql -q -v ON_ERROR_STOP=1 -d $DB -f supabase/rollbacks/$r.rollback.sql 2>&1) && echo "OK   $r" || { echo "FAIL $r"; echo "$out" | grep -i error | head -3; }
done
# Follow-up timing, stops and dispatch work again on the restored (previous) functions.
for t in scripts/db/nrr-followup-timing-test.sql scripts/db/nrr-followup-e2e-test.sql scripts/db/nrr-followups-test.sql scripts/db/nrr-sms-foundations-test.sql; do
  echo "after sms-strategies rollback: $t: $(psql -q -d $DB -f $t 2>&1 | grep -oE 'NRR_RLS_REPORT.*|ERROR.*' | head -1)"
done
for r in 20270103120000_nrr_followup_corrections; do
  out=$(psql -q -v ON_ERROR_STOP=1 -d $DB -f supabase/rollbacks/$r.rollback.sql 2>&1) && echo "OK   $r" || { echo "FAIL $r"; echo "$out" | grep -i error | head -3; }
done
# Follow-ups, conversations and individual sends work again on the restored (previous) functions.
for t in scripts/db/nrr-followups-test.sql scripts/db/nrr-conversations-test.sql scripts/db/nrr-final-corrections-test.sql scripts/db/nrr-customer-intelligence-test.sql; do
  echo "after followup-corrections rollback: $t: $(psql -q -d $DB -f $t 2>&1 | grep -oE 'NRR_RLS_REPORT.*|ERROR.*' | head -1)"
done
for r in 20270102120000_nrr_final_corrections; do
  out=$(psql -q -v ON_ERROR_STOP=1 -d $DB -f supabase/rollbacks/$r.rollback.sql 2>&1) && echo "OK   $r" || { echo "FAIL $r"; echo "$out" | grep -i error | head -3; }
done
# Individual sends, personalisation and replies work again on the restored (previous) functions.
for t in scripts/db/nrr-pilot-corrections-test.sql scripts/db/nrr-personalisation-test.sql scripts/db/nrr-production-corrections-test.sql scripts/db/nrr-live-integration-test.sql; do
  echo "after final-corrections rollback: $t: $(psql -q -d $DB -f $t 2>&1 | grep -oE 'NRR_RLS_REPORT.*|ERROR.*' | head -1)"
done
for r in 20261231120000_nrr_production_corrections; do
  out=$(psql -q -v ON_ERROR_STOP=1 -d $DB -f supabase/rollbacks/$r.rollback.sql 2>&1) && echo "OK   $r" || { echo "FAIL $r"; echo "$out" | grep -i error | head -3; }
done
# Capture, Fill My Diary, follow-ups and handover work again on the restored (previous) functions.
for t in scripts/db/nrr-reply-routing-test.sql scripts/db/nrr-live-integration-test.sql scripts/db/nrr-revenue-intelligence-test.sql scripts/db/nrr-followups-test.sql scripts/db/nrr-assist-handover-test.sql scripts/db/nrr-import-performance-test.sql; do
  echo "after production-corrections rollback: $t: $(psql -q -d $DB -f $t 2>&1 | grep -oE 'NRR_RLS_REPORT.*|ERROR.*' | head -1)"
done
for r in 20261230120000_nrr_import_performance; do
  out=$(psql -q -v ON_ERROR_STOP=1 -d $DB -f supabase/rollbacks/$r.rollback.sql 2>&1) && echo "OK   $r" || { echo "FAIL $r"; echo "$out" | grep -i error | head -3; }
done
# Imports work again on the restored (previous) functions.
for t in scripts/db/nrr-phase2-test.sql scripts/db/nrr-multichannel-contacts-test.sql scripts/db/nrr-pilot-corrections-test.sql; do
  echo "after import-performance rollback: $t: $(psql -q -d $DB -f $t 2>&1 | grep -oE 'NRR_RLS_REPORT.*|ERROR.*' | head -1)"
done
for r in 20261225120000_nrr_pilot_corrections; do
  out=$(psql -q -v ON_ERROR_STOP=1 -d $DB -f supabase/rollbacks/$r.rollback.sql 2>&1) && echo "OK   $r" || { echo "FAIL $r"; echo "$out" | grep -i error | head -3; }
done
for t in scripts/db/nrr-personalisation-test.sql scripts/db/nrr-live-integration-test.sql; do
  echo "after pilot-corrections rollback: $t: $(psql -q -d $DB -f $t 2>&1 | grep -oE 'NRR_RLS_REPORT.*|ERROR.*' | head -1)"
done
for r in 20261224120000_nrr_personalisation_alignment; do
  out=$(psql -q -v ON_ERROR_STOP=1 -d $DB -f supabase/rollbacks/$r.rollback.sql 2>&1) && echo "OK   $r" || { echo "FAIL $r"; echo "$out" | grep -i error | head -3; }
done
# The live-integration and follow-up suites pass on the restored (pre-personalisation) functions.
for t in scripts/db/nrr-live-integration-test.sql scripts/db/nrr-followups-test.sql scripts/db/nrr-send-boundary-test.sql; do
  echo "after personalisation rollback: $t: $(psql -q -d $DB -f $t 2>&1 | grep -oE 'NRR_RLS_REPORT.*|ERROR.*' | head -1)"
done
for r in 20261223120000_nrr_live_integration; do
  out=$(psql -q -v ON_ERROR_STOP=1 -d $DB -f supabase/rollbacks/$r.rollback.sql 2>&1) && echo "OK   $r" || { echo "FAIL $r"; echo "$out" | grep -i error | head -3; }
done
for t in scripts/db/nrr-conversations-test.sql scripts/db/nrr-assist-handover-test.sql scripts/db/nrr-followups-test.sql; do
  echo "after live-integration rollback: $t: $(psql -q -d $DB -f $t 2>&1 | grep -oE 'NRR_RLS_REPORT.*|ERROR.*' | head -1)"
done
for r in 20261222160000_nrr_followups_alerts 20261222150000_nrr_assist_handover 20261222140000_nrr_conversations 20261222130000_nrr_scheduled_jobs 20261222120000_nrr_send_boundary; do
  out=$(psql -q -v ON_ERROR_STOP=1 -d $DB -f supabase/rollbacks/$r.rollback.sql 2>&1) && echo "OK   $r" || { echo "FAIL $r"; echo "$out" | grep -i error | head -3; }
done
# With the Build 3 send boundary rolled back, the Build 2 suites still pass on the restored functions.
for t in scripts/db/nrr-customer-intelligence-test.sql scripts/db/nrr-campaign-delivery-test.sql scripts/db/nrr-sms-controls-test.sql; do
  echo "after send-boundary rollback: $t: $(psql -q -d $DB -f $t 2>&1 | grep -oE 'NRR_RLS_REPORT.*|ERROR.*' | head -1)"
done
for r in 20261221130000_nrr_prospect_audits 20261221120000_nrr_customer_intelligence; do
  out=$(psql -q -v ON_ERROR_STOP=1 -d $DB -f supabase/rollbacks/$r.rollback.sql 2>&1) && echo "OK   $r" || { echo "FAIL $r"; echo "$out" | grep -i error | head -3; }
done
# With Customer Intelligence rolled back, the Build 1 suites still pass.
for t in scripts/db/nrr-revenue-intelligence-test.sql scripts/db/nrr-migration-review-test.sql scripts/db/nrr-client-deletion-test.sql scripts/db/nrr-phase6-test.sql; do
  echo "after Customer Intelligence rollback: $t: $(psql -q -d $DB -f $t 2>&1 | grep -oE 'NRR_RLS_REPORT.*|ERROR.*' | head -1)"
done
for r in 20261220170000_nrr_review_fixes 20261220160000_nrr_reports_overview 20261220150000_nrr_commission 20261220140000_nrr_jobs_payments 20261220130000_nrr_fill_my_diary 20261220120000_nrr_quotation_recovery; do
  out=$(psql -q -v ON_ERROR_STOP=1 -d $DB -f supabase/rollbacks/$r.rollback.sql 2>&1) && echo "OK   $r" || { echo "FAIL $r"; echo "$out" | grep -i error | head -3; }
done
# Mid-point: with Revenue Intelligence rolled back, the multichannel suites still pass.
for t in scripts/db/nrr-client-deletion-test.sql scripts/db/nrr-multichannel-contacts-test.sql scripts/db/nrr-sms-foundations-test.sql scripts/db/nrr-unified-inbox-test.sql scripts/db/nrr-atlas-test.sql scripts/db/nrr-sms-controls-test.sql; do
  echo "after Revenue Intelligence rollback: $t: $(psql -q -d $DB -f $t 2>&1 | grep -oE 'NRR_RLS_REPORT.*|ERROR.*' | head -1)"
done
for r in 20261219160000_nrr_sms_controls_and_integrations 20261219150000_nrr_atlas 20261219140000_nrr_unified_inbox 20261219130000_nrr_sms_foundations 20261219120000_nrr_multichannel_contacts; do
  out=$(psql -q -v ON_ERROR_STOP=1 -d $DB -f supabase/rollbacks/$r.rollback.sql 2>&1) && echo "OK   $r" || { echo "FAIL $r"; echo "$out" | grep -i error | head -3; }
done
for t in scripts/db/nrr-rls-test.sql scripts/db/nrr-contacts-rls-test.sql scripts/db/nrr-workflow-rls-test.sql scripts/db/nrr-owner-access-test.sql scripts/db/nrr-push-rls-test.sql scripts/db/nrr-phase2-test.sql scripts/db/nrr-phase3-test.sql scripts/db/nrr-phase4-test.sql scripts/db/nrr-phase5-test.sql scripts/db/nrr-phase6-test.sql scripts/db/nrr-client-deletion-test.sql scripts/db/nrr-simple-eligibility-test.sql scripts/db/nrr-reply-routing-test.sql scripts/db/nrr-campaign-delivery-test.sql scripts/db/nrr-reply-push-test.sql; do
  echo "after rollback: $t: $(psql -q -d $DB -f $t 2>&1 | grep -oE 'NRR_RLS_REPORT.*|ERROR.*' | head -1)"
done
psql -q -d postgres -c "drop database if exists $DB"
