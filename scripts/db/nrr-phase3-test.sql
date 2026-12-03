-- =============================================================================
-- Phase 3: campaign content-edit tracking. Same safety pattern as the other
-- tests: one DO block that ALWAYS ends by raising NRR_RLS_REPORT, so every
-- fixture is rolled back. LOCAL database only (see verify-migrations.sh).
-- Fictional fixtures only.
-- =============================================================================
do $test$
declare
  u_op uuid := gen_random_uuid(); u_viewer uuid := gen_random_uuid();
  c1 uuid := gen_random_uuid(); camp uuid;
  t1 timestamptz; t2 timestamptz; n int; ok boolean; v_status text;
  passed int := 0; failed int := 0; report text := '';
begin
  insert into auth.users (id, email, email_confirmed_at) values
    (u_op, 'nrr-p3-op@nexai.test', now()), (u_viewer, 'nrr-p3-viewer@nexai.test', now());
  perform nrr_private.grant_staff('nrr-p3-op@nexai.test', 'operator', 'P3 Operator');
  perform nrr_private.grant_staff('nrr-p3-viewer@nexai.test', 'viewer', 'P3 Viewer');
  insert into public.nrr_clients (id, business_name, industry, contact_name, contact_email, commission_rate, status)
    values (c1, 'P3 Heating', 'Plumbing', 'Contact', 'contact@p3.test', 10, 'active');
  insert into public.nrr_client_access (client_id, user_id, access_level) values (c1, u_op, 'manage'), (c1, u_viewer, 'view');

  perform set_config('request.jwt.claim.sub', u_op::text, true);
  execute 'set local role authenticated';

  -- A newly generated draft is not "edited", even if the client tries to say so.
  insert into public.nrr_campaigns (client_id, name, target_segment, subject_lines, subject, email_body, call_to_action, content_edited_at)
  values (c1, 'Winter reminder', 'Dormant', '["Hello"]', 'Hello', 'Hello {{ contact.FIRSTNAME|default:"there" }},', 'Reply', now())
  returning id into camp;
  select content_edited_at into t1 from public.nrr_campaigns where id = camp;
  if t1 is null then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[insert set edited]'; end if;

  -- A non-content update (NRR 03 preparation result) doesn't count as an edit.
  update public.nrr_campaigns set preparation = '{"outcome": "blocked"}' where id = camp;
  select content_edited_at into t1 from public.nrr_campaigns where id = camp;
  if t1 is null then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[preparation counted as edit]'; end if;

  -- Neither does recording an unsent Brevo draft.
  update public.nrr_campaigns set brevo_campaign_id = '99', brevo_campaign_status = 'draft', brevo_created_at = now() where id = camp;
  select content_edited_at into t1 from public.nrr_campaigns where id = camp;
  if t1 is null then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[brevo record counted as edit]'; end if;

  -- Editing each content field records an edit.
  update public.nrr_campaigns set call_to_action = 'Reply to book', preparation = null where id = camp;
  select content_edited_at into t1 from public.nrr_campaigns where id = camp;
  if t1 is not null then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[cta edit not recorded]'; end if;
  foreach v_status in array array['name', 'subject', 'email_body', 'follow_up_email'] loop
    update public.nrr_campaigns set content_edited_at = null where id = camp; -- ignored: keeps the stored value
    select content_edited_at into t2 from public.nrr_campaigns where id = camp;
    if t2 is not distinct from t1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[client cleared edited via ' || v_status || ']'; end if;
    execute format('update public.nrr_campaigns set %I = %I || %L where id = %L', v_status, v_status, ' (edited)', camp);
    select content_edited_at into t2 from public.nrr_campaigns where id = camp;
    if t2 is not null then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[' || v_status || ' edit not recorded]'; end if;
  end loop;

  -- The placeholder is stored exactly as written.
  select count(*) into n from public.nrr_campaigns where id = camp and email_body like 'Hello {{ contact.FIRSTNAME|default:"there" }},%';
  if n = 1 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[placeholder changed]'; end if;

  -- Still no approved or sent state.
  begin update public.nrr_campaigns set status = 'approved' where id = camp; ok := false;
  exception when check_violation then ok := true; end;
  if ok then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[approved status allowed]'; end if;

  -- A viewer still can't edit.
  perform set_config('request.jwt.claim.sub', u_viewer::text, true);
  update public.nrr_campaigns set subject = 'Viewer edit' where id = camp;
  get diagnostics n = row_count;
  if n = 0 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[viewer edited]'; end if;
  execute 'reset role';

  -- Edits are audited as before.
  select count(*) into n from public.nrr_audit_events where entity = 'campaign' and entity_id = camp::text and action = 'campaign_updated';
  if n >= 5 then passed := passed + 1; else failed := failed + 1; report := report || ' FAIL[audit ' || n || ']'; end if;

  raise exception 'NRR_RLS_REPORT passed=% failed=% %', passed, failed, report;
end;
$test$;
