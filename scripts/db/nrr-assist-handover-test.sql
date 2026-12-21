-- =============================================================================
-- Knowledge, Atlas assistance records, classification corrections, qualification and handover (Build 3).
-- Ends with NRR_RLS_REPORT (everything rolls back). LOCAL database only. Fictional data.
-- =============================================================================
create temp table if not exists t_results (name text, ok boolean, detail text);
grant all on t_results to public;
create or replace function pg_temp.ck(p_name text, p_ok boolean, p_detail text default null) returns void language sql as $$
  insert into t_results values (p_name, coalesce(p_ok, false), p_detail);
$$;
create or replace function pg_temp.as_user(p uuid) returns void language plpgsql as $$
begin perform set_config('request.jwt.claim.sub', p::text, true); execute 'set local role authenticated'; end $$;

do $test$
declare
  u_owner uuid := gen_random_uuid(); u_op uuid := gen_random_uuid();
  ca uuid := gen_random_uuid(); cb uuid := gen_random_uuid(); ka uuid := gen_random_uuid(); kb uuid := gen_random_uuid();
  conv uuid; convb uuid; rep uuid; k1 public.nrr_client_knowledge; k2 public.nrr_client_knowledge; kb1 public.nrr_client_knowledge;
  tpl uuid; h public.nrr_handovers; h2 public.nrr_handovers; j jsonb; ok boolean; n int; v_job uuid; q uuid;
  passed int; failed int; report text;
begin
  insert into auth.users (id, email, email_confirmed_at) values (u_owner, 'nrr-ah-owner@nexai.test', now()), (u_op, 'nrr-ah-op@nexai.test', now());
  perform nrr_private.grant_staff('nrr-ah-owner@nexai.test', 'owner', 'AH Owner');
  perform nrr_private.grant_staff('nrr-ah-op@nexai.test', 'operator', 'AH Operator');
  insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status) values
    (ca, 'Clyde Boilers', 'Heating', 'Office', 'office@clyde.test', 10, 'active'), (cb, 'Kelvin Sparks', 'Electrical', 'Office', 'office@kelvin.test', 10, 'active');
  insert into public.nrr_client_access (client_id, user_id, access_level) values (ca, u_op, 'manage');
  insert into public.nrr_contacts (id, client_id, email, mobile_e164, first_name, postcode) values
    (ka, ca, 'eilidh@customer.test', '+447700900333', 'Eilidh', 'G12 8QQ'), (kb, cb, 'eilidh@customer.test', '+447700900333', 'Eilidh', 'G12 8QQ');
  insert into public.nrr_replies (client_id, contact_id, campaign_name, reply_text, category, summary, recommended_action, channel, received_at, classification)
  values (ca, ka, 'Boiler offer', 'How much for a new combi boiler? Please call me back Thursday.', 'interested', 'Reply', 'Review', 'sms', now() - interval '1 hour', 'quotation_requested')
  returning id into rep;
  insert into public.nrr_replies (client_id, contact_id, campaign_name, reply_text, category, summary, recommended_action, channel, received_at)
  values (cb, kb, 'Rewire', 'Hello', 'interested', 'Reply', 'Review', 'email', now());
  select id into conv from public.nrr_conversations where client_id = ca;
  select id into convb from public.nrr_conversations where client_id = cb;
  perform pg_temp.ck('same person, same number, two clients: two separate threads', conv is not null and convb is not null and conv <> convb);

  -- 1. Knowledge: draft -> review -> publish (admin) -> new version -> retire.
  perform pg_temp.as_user(u_op);
  k1 := public.nrr_knowledge_save(null, ca, 'price', 'boiler', 'Combi boiler supply and fit', 'Typical range for a like-for-like combi swap.', 180000, 260000);
  begin perform public.nrr_knowledge_save(null, ca, 'price', 'boiler', 'Bad range', 'x y', 300000, 100000); ok := false; exception when others then ok := true; end;
  perform pg_temp.ck('price range must be min <= max (integer pence)', ok);
  k1 := public.nrr_knowledge_transition(k1.id, 'submit');
  begin perform public.nrr_knowledge_transition(k1.id, 'publish'); ok := false; exception when others then ok := sqlstate = '42501'; end;
  perform pg_temp.ck('operators cannot publish knowledge', ok);
  begin perform public.nrr_knowledge_save(null, cb, 'faq', null, 'Other client', 'Not mine'); ok := false; exception when others then ok := sqlstate = '42501'; end;
  perform pg_temp.ck('cannot write another client''s knowledge', ok);
  execute 'reset role';
  perform pg_temp.as_user(u_owner);
  k1 := public.nrr_knowledge_transition(k1.id, 'publish');
  kb1 := public.nrr_knowledge_save(null, cb, 'faq', null, 'Kelvin FAQ', 'Only for Kelvin.');
  kb1 := public.nrr_knowledge_transition(kb1.id, 'submit'); kb1 := public.nrr_knowledge_transition(kb1.id, 'publish');
  k2 := public.nrr_knowledge_save(k1.id, ca, 'price', 'boiler', 'Combi boiler supply and fit', 'Updated range.', 190000, 270000);
  perform pg_temp.ck('editing a published record creates a new draft version', k2.version = 2 and k2.lineage_id = k1.lineage_id and k2.status = 'draft'
    and (select status from public.nrr_client_knowledge where id = k1.id) = 'published');
  k2 := public.nrr_knowledge_transition(k2.id, 'submit'); k2 := public.nrr_knowledge_transition(k2.id, 'publish');
  perform pg_temp.ck('publishing v2 retires v1', (select status from public.nrr_client_knowledge where id = k1.id) = 'retired');

  -- 2. Assistance records cite only this client's published knowledge.
  perform public.nrr_atlas_assist_record(conv, 'local_rules', '{"summary":"Wants a boiler price and a callback"}', array[k2.id]);
  begin perform public.nrr_atlas_assist_record(conv, 'mock_agent', '{"summary":"x"}', array[kb1.id]); ok := false; exception when others then ok := sqlerrm like '%not this client%'; end;
  perform pg_temp.ck('cannot cite another client''s knowledge', ok);
  begin perform public.nrr_atlas_assist_record(conv, 'mock_agent', '{"summary":"x"}', array[k1.id]); ok := false; exception when others then ok := true; end;
  perform pg_temp.ck('cannot cite retired knowledge', ok);
  execute 'reset role';
  begin update public.nrr_atlas_assists set output = '{}' where conversation_id = conv; ok := false; exception when others then ok := true; end;
  perform pg_temp.ck('assistance records are append-only', ok);

  -- 3. Classification correction: audited; a suggestion cannot downgrade safety.
  perform pg_temp.as_user(u_op);
  perform public.nrr_reply_classification_correct(rep, 'callback_requested', 'Customer asked for a call back on Thursday');
  execute 'reset role';
  perform pg_temp.ck('correction recorded and applied', exists (select 1 from public.nrr_classification_reviews where reply_id = rep and from_class = 'quotation_requested')
    and (select classification from public.nrr_replies where id = rep) = 'callback_requested');
  update public.nrr_replies set classification = 'potential_safety_emergency' where id = rep;
  perform pg_temp.as_user(u_op);
  begin perform public.nrr_reply_classification_correct(rep, 'interested', 'Atlas thinks fine', 'accepted_suggestion'); ok := false; exception when others then ok := sqlerrm like '%only be changed by a person%'; end;
  execute 'reset role';
  perform pg_temp.ck('Atlas suggestions cannot downgrade a safety classification', ok);
  update public.nrr_replies set classification = 'callback_requested', safety_emergency = false where id = rep;
  update public.nrr_conversations set needs_review = false, review_reason = null, priority = 'high' where id = conv;

  -- 4. Qualification and handover readiness.
  select id into tpl from public.nrr_qualification_templates where client_id is null and trade = 'heating';
  perform pg_temp.as_user(u_op);
  perform public.nrr_conversation_set_template(conv, tpl);
  j := public.nrr_handover_readiness(conv);
  perform pg_temp.ck('not ready: required facts missing', not (j ->> 'ready')::boolean and jsonb_array_length(j -> 'missing') >= 4, j::text);
  perform public.nrr_fact_record(conv, 'service', 'New combi boiler', null, 'customer_statement');
  perform public.nrr_fact_record(conv, 'location', 'G12', null, 'customer_statement');
  perform public.nrr_fact_record(conv, 'urgency', 'Within two weeks', null, 'customer_statement');
  perform public.nrr_fact_record(conv, 'preferred_contact', 'Phone call', null, 'customer_statement');
  perform public.nrr_fact_record(conv, 'requested_time', 'Thursday', (current_date + 3), 'customer_statement');
  j := public.nrr_handover_readiness(conv);
  perform pg_temp.ck('still missing job details', not (j ->> 'ready')::boolean and j -> 'missing' ? 'Job details', j::text);
  perform public.nrr_fact_record(conv, 'job_details', 'Replace 15-year-old combi in a 3-bed semi', null, 'operator_verified');
  j := public.nrr_handover_readiness(conv);
  perform pg_temp.ck('ready once required facts are recorded', (j ->> 'ready')::boolean, j::text);
  perform pg_temp.ck('customer statement and verified fact kept apart',
    (select count(*) from public.nrr_conversation_facts where conversation_id = conv and superseded_at is null and source = 'operator_verified') = 1);

  begin perform public.nrr_handover_prepare(conv, 'Customer wants a boiler price. Commission 10%.', '{}', true, null); ok := false; exception when others then ok := sqlerrm like '%must not include%'; end;
  perform pg_temp.ck('summary cannot carry commission or notes', ok);
  begin perform public.nrr_handover_prepare(conv, 'Customer wants a boiler price and a call back.', '{"internal_notes":"x"}', true, null); ok := false; exception when others then ok := sqlerrm like '%can only include%'; end;
  perform pg_temp.ck('handover details whitelist', ok);
  h := public.nrr_handover_prepare(conv, 'Eilidh would like a price for a new combi boiler and a call back on Thursday.',
    '{"customer_name":"Eilidh","contact_method":"phone","contact_value":"+447700900333","area":"G12","service":"New combi boiler","requested_time":"Thursday (preferred, not booked)"}', true,
    'Preferred day is not a booking. Technical details still to confirm.');
  perform pg_temp.ck('destination is the client''s approved address', h.destination_email = 'office@clyde.test');
  begin perform public.nrr_handover_confirm(h.id, false); ok := false; exception when others then ok := true; end;
  perform pg_temp.ck('explicit confirmation required', ok);
  h := public.nrr_handover_confirm(h.id, true);
  perform pg_temp.ck('confirmed: simulated dispatch recorded', h.status = 'dispatched' and h.dispatch_mode = 'simulated' and h.dispatch_attempts = 1 and h.client_update_due_at is not null);
  begin perform public.nrr_handover_prepare(conv, 'A second handover for the same lead please.', '{}', false, null); ok := false; exception when others then ok := sqlerrm like '%already been handed over%'; end;
  perform pg_temp.ck('no duplicate handover', ok);
  begin perform public.nrr_handover_confirm(h.id, true); ok := false; exception when others then ok := sqlerrm like '%Already handed over%'; end;
  perform pg_temp.ck('double confirmation refused', ok);

  -- 5. Outcomes link to the same client's Build 1 records; one job per handover.
  execute 'reset role';
  insert into public.nrr_quotations (client_id, contact_id, reference, issued_on, amount_pence, status) values (cb, kb, 'KQ-1', current_date, 100000, 'outstanding') returning id into q;
  perform pg_temp.as_user(u_op);
  begin perform public.nrr_handover_event(h.id, 'quoted', jsonb_build_object('quotation_id', q)); ok := false; exception when others then ok := sqlerrm like '%another client%'; end;
  perform pg_temp.ck('cannot link another client''s quotation', ok);
  h := public.nrr_handover_event(h.id, 'acknowledged');
  h := public.nrr_handover_event(h.id, 'job_created', '{"description":"Combi boiler replacement","estimated_value_pence":"240000"}');
  v_job := h.job_id;
  h := public.nrr_handover_event(h.id, 'job_created', '{}');
  execute 'reset role';
  perform pg_temp.ck('one job per handover, attributed to the reply', v_job is not null and h.job_id = v_job
    and (select attribution_source = 'reply' and reply_id = rep and client_id = ca from public.nrr_jobs where id = v_job)
    and (select count(*) from public.nrr_jobs where reply_id = rep) = 1);
  perform pg_temp.ck('unverified payment is not recovered revenue', not exists (select 1 from public.nrr_payments where job_id = v_job and verification_status = 'verified'));
  perform pg_temp.ck('handover audited', (select count(*) from public.nrr_audit_events where entity = 'handover' and entity_id = h.id::text) >= 3);

  select count(*) filter (where t.ok), count(*) filter (where not t.ok), coalesce(string_agg(' FAIL[' || t.name || coalesce(' ' || t.detail, '') || ']', '') filter (where not t.ok), '')
    into passed, failed, report from t_results t;
  raise exception 'NRR_RLS_REPORT passed=% failed=% %', passed, failed, report;
end;
$test$;
