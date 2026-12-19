-- =============================================================================
-- Activate Atlas specialist tool access (/api/atlas/* with a request token). NOT RUN.
-- Run only after NRR 10's tools are configured to call the endpoints and the
-- owner approves:
--   psql ... -v tools_secret_sha256="<sha256 hex of NRR_ATLAS_TOOLS_DB_SECRET>" -f scripts/db/activate-atlas-tools.sql
-- =============================================================================
\set ON_ERROR_STOP on
begin;
update nrr_private.atlas_tool_config set secret_sha256 = :'tools_secret_sha256', enabled = true, updated_at = now() where id = 1;
grant execute on function public.nrr_atlas_tool_facts(text, uuid, text) to anon;
commit;
