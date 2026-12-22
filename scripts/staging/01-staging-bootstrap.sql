-- =============================================================================
-- NRR STAGING ONLY. Marks this database as the isolated staging copy and
-- confirms that every live switch is off. Run once, right after the migrations
-- (apply-to-staging.sh runs it for you). Refuses to run on a database that
-- looks like Production (existing clients, or nrr_backup_* schemas).
-- =============================================================================
do $bootstrap$
begin
  if exists (select 1 from pg_namespace where nspname like 'nrr\_backup\_%') then
    raise exception 'REFUSED: this database has nrr_backup_* schemas (it looks like Production). Nothing was changed.';
  end if;
  if exists (select 1 from public.nrr_clients) then
    raise exception 'REFUSED: this database already has clients. The staging marker is only set on an empty staging database.';
  end if;
  create table if not exists nrr_private.environment_marker (
    id int primary key default 1 check (id = 1),
    environment text not null check (environment = 'staging'),
    marked_at timestamptz not null default now()
  );
  revoke all on table nrr_private.environment_marker from public, anon, authenticated;
  insert into nrr_private.environment_marker (environment) values ('staging') on conflict (id) do nothing;

  -- Every live path stays off in staging (these are the migration defaults; asserted, not changed).
  if coalesce((select enabled from nrr_private.personal_email_config where id = 1), false)
     or coalesce((select enabled from nrr_private.reply_send_config where id = 1), false)
     or coalesce((select dispatch_enabled from nrr_private.followup_config where id = 1), false)
     or (select secret_sha256 from nrr_private.integration_config where id = 1) is not null then
    raise exception 'A live switch or the integration secret is set; staging expects all of them off.';
  end if;
  raise notice 'Staging marker set. All live switches are off; the integration secret is unset.';
end;
$bootstrap$;
