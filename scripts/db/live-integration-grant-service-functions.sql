-- =============================================================================
-- ACTIVATION STEP (NOT RUN). Opens the secret-gated live-integration service
-- functions to the API role the server adapters use (the publishable key = anon).
-- Every function still refuses without NRR_INTEGRATION_DB_SECRET's hash in
-- nrr_private.integration_config. Reverse: replace "grant" with "revoke".
-- =============================================================================
grant execute on function public.nrr_inbound_set_provider_ids(text, uuid, text, text, text, text), public.nrr_inbound_set_detailed_classification(text, uuid, text, text),
  public.nrr_sms_record_presend(text, text, uuid, jsonb), public.nrr_reply_dispatch_begin(text, uuid, uuid, text),
  public.nrr_reply_dispatch_finish(text, uuid, text, text, text, text, text, text), public.nrr_reply_delivery_event(text, text, text, text),
  public.nrr_worker_begin(text, text, uuid, text, int), public.nrr_worker_end(text, text, uuid, uuid, text, jsonb, text), public.nrr_followup_service_due(text, int),
  public.nrr_followup_service_pending(text, int), public.nrr_followup_dispatch_begin(text, uuid, text), public.nrr_followup_dispatch_finish(text, uuid, text, text, text),
  public.nrr_atlas_assist_context(text, uuid, text), public.nrr_handover_delivery_finish(text, uuid, text, text, text), public.nrr_alert_push_batch(text, int),
  public.nrr_alert_push_results(text, jsonb), public.nrr_alert_queue_daily_summary(text) to anon;

-- Reply routing for every client (20270102120000), when applied:
do $$ begin
  if to_regprocedure('public.nrr_service_reply_routing(text, uuid, uuid, uuid)') is not null then
    grant execute on function public.nrr_service_reply_routing(text, uuid, uuid, uuid) to anon;
  end if;
end $$;

-- Personalisation alignment (20261224120000), when applied:
do $$ begin
  if to_regprocedure('public.nrr_service_personalisation(text, uuid, uuid, text)') is not null then
    grant execute on function public.nrr_service_personalisation(text, uuid, uuid, text), public.nrr_followup_dispatch_hold(text, uuid, text) to anon;
  end if;
end $$;

-- Pre-pilot corrections (20261225120000), when applied: read-only late confirmation of uncertain email replies.
do $$ begin
  if to_regprocedure('public.nrr_reply_recheck_result(text, uuid, uuid, text, text, text, text)') is not null then
    grant execute on function public.nrr_reply_dispatch_candidate(text, uuid, text, text), public.nrr_reply_recheck_due(text, int, uuid),
      public.nrr_reply_recheck_result(text, uuid, uuid, text, text, text, text), public.nrr_unsubscribe(text, text, uuid, boolean, text) to anon;
  end if;
end $$;

-- SMS gateway availability (20270105120000), when applied: the phone's state and a send's channel (read-only).
do $$ begin
  if to_regprocedure('public.nrr_sms_service_gateway_state(text, text)') is not null then
    grant execute on function public.nrr_sms_service_gateway_state(text, text), public.nrr_service_send_channel(text, text, uuid) to anon;
  end if;
end $$;
