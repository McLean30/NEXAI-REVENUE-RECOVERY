-- =============================================================================
-- Phase 5: security hardening (privileges only; no tables, rows or policies change)
--
-- Supabase grants EXECUTE on every new public function to anon, authenticated
-- and service_role by default (pg_default_acl), so "revoke ... from public" in
-- earlier migrations did not stop anonymous callers. This migration narrows:
--
--   * public.nrr_session_check(): signed-in sessions only. It returned nothing
--     useful without auth.uid(), but anonymous callers had no reason to reach it.
--   * public.nrr_capture_inbound_reply(): nobody, while automatic reply capture
--     is paused. It was already secret-gated and disabled in the database; this
--     removes the endpoint entirely until the owner activates capture, which
--     must then re-grant EXECUTE to anon (see docs/phase5-security-audit.md).
--
-- nrr_login_throttle stays callable by anon: sign-in needs it before a session
-- exists, and it requires the server-only throttle secret.
-- Idempotent; safe to re-run. Rollback: supabase/rollbacks/20261206120000_*.
-- =============================================================================

revoke execute on function public.nrr_session_check() from public, anon;
grant execute on function public.nrr_session_check() to authenticated;

do $$
begin
  if to_regprocedure('public.nrr_capture_inbound_reply(text, jsonb)') is not null then
    execute 'revoke execute on function public.nrr_capture_inbound_reply(text, jsonb) from public, anon, authenticated';
  end if;
end $$;
