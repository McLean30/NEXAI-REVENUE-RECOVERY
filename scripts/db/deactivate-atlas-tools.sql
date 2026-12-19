-- Stop Atlas tool access immediately (safe to run at any time).
begin;
update nrr_private.atlas_tool_config set enabled = false, updated_at = now() where id = 1;
revoke execute on function public.nrr_atlas_tool_facts(text, uuid, text) from anon;
commit;
