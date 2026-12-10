#!/usr/bin/env bash
# Rehearse the controlled end-to-end reply test on a throwaway LOCAL database,
# running the exact scripts used in Supabase: preflight -> seed -> activate ->
# capture / duplicate / classify / unsubscribe / unrouted / wrong secret (as the
# server's anon role) -> deactivate -> cleanup. A stand-in "real" client must be
# byte-for-byte unchanged at the end. Never point this at Supabase.
set -euo pipefail
cd "$(dirname "$0")/../.."
ADMIN_URL="${PGDATABASE_ADMIN_URL:-postgresql://postgres@localhost:5432/postgres}"
case "$ADMIN_URL" in *supabase.co*|*supabase.com*) echo "Refusing to run against a hosted Supabase database." >&2; exit 2;; esac
DB="nexai_rr_e2e_rehearsal"
DB_URL="${ADMIN_URL%/*}/$DB"
psql "$ADMIN_URL" -q -c "drop database if exists $DB" -c "create database $DB"
trap 'psql "$ADMIN_URL" -q -c "drop database if exists $DB" >/dev/null 2>&1 || true' EXIT
run() { psql "$DB_URL" -v ON_ERROR_STOP=1 -q "$@"; }
run -f scripts/db/supabase-auth-stub.sql
for f in supabase/migrations/*.sql; do run -f "$f"; done

SECRET="$(node -e 'console.log(require("crypto").randomBytes(32).toString("hex"))')"
HASH="$(node -e 'console.log(require("crypto").createHash("sha256").update(process.argv[1],"utf8").digest("hex"))' "$SECRET")"

# Owner and a stand-in "real" client (like Nexai Digital) with a contact, campaign and lead.
run -o /dev/null <<'SQL'
insert into auth.users (id, email, email_confirmed_at) values ('1a6b0870-2a58-4f17-a236-46c6a887c851', 'owner@nexai.test', now());
select nrr_private.grant_staff('owner@nexai.test', 'owner', 'Owner');
insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status)
values ('fb821ff1-cf58-4a79-879e-ac7554fd042c', 'Real Client Stand-in', 'Digital', 'Contact', 'hello@real.test', 10, 'active');
select set_config('request.jwt.claim.sub', '1a6b0870-2a58-4f17-a236-46c6a887c851', false);
insert into public.nrr_contacts (client_id, email, first_name) values ('fb821ff1-cf58-4a79-879e-ac7554fd042c', 'customer@real.test', 'Real');
insert into public.nrr_campaigns (client_id, name, target_segment, subject, email_body) values ('fb821ff1-cf58-4a79-879e-ac7554fd042c', 'Real campaign', 'Real segment', 'Real subject', 'Body');
SQL
FP_SQL="select md5(string_agg(t, '|' order by t)) from (
  select row_to_json(c)::text t from public.nrr_clients c where id = 'fb821ff1-cf58-4a79-879e-ac7554fd042c'
  union all select row_to_json(k)::text from public.nrr_contacts k where client_id = 'fb821ff1-cf58-4a79-879e-ac7554fd042c'
  union all select row_to_json(p)::text from public.nrr_campaigns p where client_id = 'fb821ff1-cf58-4a79-879e-ac7554fd042c') x"
FP_BEFORE="$(run -At -c "$FP_SQL")"

echo "preflight (before): $(run -At -F ' ' -f scripts/db/reply-tracking-preflight.sql)"
sed -e "s/<TEST_REPLY_INBOX>/replies@e2e-business.test/" -e "s/<TEST_CUSTOMER_INBOX>/alex@e2e-customer.test/" scripts/db/e2e-reply-test-seed.sql > /tmp/e2e-seed.sql
echo "seed: $(run -At -F ' ' -f /tmp/e2e-seed.sql | head -1 | cut -c1-120)"
sed "s/<SHA256_OF_NRR_INBOUND_DB_SECRET>/$HASH/" scripts/db/activate-reply-tracking.sql > /tmp/e2e-activate.sql
echo "activate check: $(run -At -F ' ' -f /tmp/e2e-activate.sql | tail -1)"
rm -f /tmp/e2e-activate.sql /tmp/e2e-seed.sql

run -v secret="$SECRET" <<'SQL'
\set ON_ERROR_STOP 1
select mb.route_token as token, cp.reply_ref as ref from public.nrr_reply_mailboxes mb
join public.nrr_campaigns cp on cp.client_id = mb.client_id
join public.nrr_clients c on c.id = mb.client_id and c.business_name = 'NRR E2E Test Client (fictional)' \gset
\o /dev/null
select set_config('e2e.secret', :'secret', false), set_config('e2e.token', :'token', false), set_config('e2e.ref', :'ref', false);
\o
set role anon;
do $t$
declare
  s text := current_setting('e2e.secret'); tok text := current_setting('e2e.token'); ref text := current_setting('e2e.ref');
  msg jsonb; r jsonb; r2 jsonb; c jsonb; ok boolean; passed int := 0; failed int := 0; report text := '';
  safe jsonb := '{"category":"interested","summary":"Wants a quote.","recommended_action":"Call back.","requires_human":true,"stop_followups":true,"warnings":[]}';
begin
  msg := jsonb_build_object('message_key', repeat('a', 64), 'provider', 'make-gmail', 'received_at', now()::text,
    'sender_email', 'alex@e2e-customer.test', 'subject', 'Re: E2E test: time for your boiler service', 'excerpt', 'Yes please, can you quote?',
    'redactions', 0, 'route_token', tok, 'campaign_ref', ref, 'recipients', jsonb_build_array('replies@e2e-business.test', 'replies+' || tok || '@capture.test'));
  r := public.nrr_capture_inbound_reply(s, msg);
  if r->>'status' = 'captured' and (r->>'client_matched')::boolean and r->>'campaign_match' = 'reference' and r->>'customer_match' = 'sender_email'
     and (r->>'needs_analysis')::boolean and r->'analysis_input'->>'business_name' = 'NRR E2E Test Client (fictional)' then passed := passed + 1;
  else failed := failed + 1; report := report || ' FAIL[capture ' || r::text || ']'; end if;
  r2 := public.nrr_capture_inbound_reply(s, msg);
  if r2->>'status' = 'duplicate' and r2->>'id' = r->>'id' then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[duplicate]'; end if;
  begin perform public.nrr_record_inbound_classification(s, (r->>'id')::uuid, repeat('b', 64), safe); ok := false; exception when no_data_found then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[wrong key]'; end if;
  c := public.nrr_record_inbound_classification(s, (r->>'id')::uuid, r->>'message_key', safe);
  if c->>'status' = 'saved' and (c->>'contact_linked')::boolean and (c->>'campaign_linked')::boolean and not (c->>'suppression_review')::boolean then passed := passed + 1;
  else failed := failed + 1; report := report || ' FAIL[classify ' || c::text || ']'; end if;
  if (public.nrr_record_inbound_classification(s, (r->>'id')::uuid, r->>'message_key', safe))->>'status' = 'duplicate' then passed := passed + 1;
  else failed := failed + 1; report := report || ' FAIL[classify duplicate]'; end if;
  -- Unsubscribe: human review only, nothing suppressed.
  r := public.nrr_capture_inbound_reply(s, msg || jsonb_build_object('message_key', repeat('c', 64), 'excerpt', 'Please remove me from your list.'));
  c := public.nrr_record_inbound_classification(s, (r->>'id')::uuid, r->>'message_key', safe || '{"category":"unsubscribe"}');
  if (c->>'suppression_review')::boolean then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[unsubscribe]'; end if;
  -- Unsafe analysis refused.
  r := public.nrr_capture_inbound_reply(s, msg || jsonb_build_object('message_key', repeat('d', 64)));
  begin perform public.nrr_record_inbound_classification(s, (r->>'id')::uuid, r->>'message_key', safe || '{"requires_human":false}'); ok := false;
  exception when invalid_parameter_value then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[unsafe accepted]'; end if;
  -- No route token: stored as unmatched, never analysed.
  r := public.nrr_capture_inbound_reply(s, (msg - 'route_token') || jsonb_build_object('message_key', repeat('e', 64), 'recipients', '[]'::jsonb));
  if not (r->>'client_matched')::boolean and r->>'routing_warning' = 'no_route' and not (r->>'needs_analysis')::boolean then passed := passed + 1;
  else failed := failed + 1; report := report || ' FAIL[unrouted ' || r::text || ']'; end if;
  -- Wrong secret refused.
  begin perform public.nrr_capture_inbound_reply(repeat('x', 64), msg); ok := false; exception when insufficient_privilege then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[wrong secret]'; end if;
  raise notice 'E2E_FLOW passed=% failed=% %', passed, failed, report;
end
$t$;
reset role;
SQL

echo "leads saved (awaiting review): $(run -At -c "select count(*) from public.nrr_replies where lead_status = 'awaiting_review'") | suppressions created: $(run -At -c "select count(*) from public.nrr_contact_suppressions")"
echo "deactivate check: $(run -At -F ' ' -f scripts/db/deactivate-reply-tracking.sql | tail -1)"
CLOSED=$(run -At -c "set role anon; select public.nrr_capture_inbound_reply('x', '{}')" 2>&1 | grep -c "permission denied" || true)
echo "anon blocked after deactivation: $([ "$CLOSED" -ge 1 ] && echo yes || echo NO)"
echo "cleanup check: $(run -At -F ' ' -f scripts/db/e2e-reply-test-cleanup.sql 2>&1 | tail -1)"
FP_AFTER="$(run -At -c "$FP_SQL")"
echo "stand-in real client unchanged: $([ "$FP_BEFORE" = "$FP_AFTER" ] && echo yes || echo NO)"
echo "preflight (after): $(run -At -F ' ' -f scripts/db/reply-tracking-preflight.sql)"
