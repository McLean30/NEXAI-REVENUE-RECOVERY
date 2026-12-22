-- =============================================================================
-- NRR commissioning: in-database backup BEFORE applying the 21 outstanding
-- migrations (20261219120000 … 20261225120000) and the grant script.
--
-- Run ONCE, as the database owner (Supabase SQL editor), immediately before
-- migrating. Copies every public.nrr_* table (data), the nrr_private config
-- tables, every NRR function definition and the applied-migration list into a
-- new schema nrr_backup_<YYYYMMDD>c, then prints a row-count manifest.
--
--  * Additive only: it creates one schema and changes nothing else.
--  * Refuses to run twice on the same day (the schema must not exist).
--  * The backup schema is closed to every API role (anon, authenticated).
--  * This is IN ADDITION to the platform backup: also take a dashboard backup
--    (Database > Backups) or `pg_dump` (see docs/commissioning/02-migration-procedure.md).
-- =============================================================================
do $backup$
declare
  v_schema text := 'nrr_backup_' || to_char(now() at time zone 'Europe/London', 'YYYYMMDD') || 'c';
  r record; n bigint;
begin
  if exists (select 1 from pg_namespace where nspname = v_schema) then
    raise exception 'Backup schema % already exists. Nothing was changed.', v_schema;
  end if;
  execute format('create schema %I', v_schema);
  execute format('revoke all on schema %I from public, anon, authenticated', v_schema);
  execute format('create table %I.backup_manifest (source text primary key, row_count bigint not null, copied_at timestamptz not null default now())', v_schema);

  for r in select n.nspname, c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where c.relkind in ('r', 'p') and ((n.nspname = 'public' and c.relname like 'nrr\_%') or n.nspname = 'nrr_private')
           order by n.nspname, c.relname loop
    execute format('create table %I.%I as table %I.%I', v_schema, r.nspname || '__' || r.relname, r.nspname, r.relname);
    execute format('select count(*) from %I.%I', r.nspname, r.relname) into n;
    execute format('insert into %I.backup_manifest (source, row_count) values (%L, %s)', v_schema, r.nspname || '.' || r.relname, n);
  end loop;

  execute format('create table %I.function_definitions as
    select n.nspname as schema_name, p.oid::regprocedure::text as signature, pg_get_functiondef(p.oid) as definition
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where p.prokind = ''f'' and (n.nspname = ''nrr_private'' or (n.nspname = ''public'' and p.proname like ''nrr\_%%''))', v_schema);
  execute format('create table %I.applied_migrations as select * from supabase_migrations.schema_migrations', v_schema);
  execute format('revoke all on all tables in schema %I from public, anon, authenticated', v_schema);
  raise notice 'Backup written to schema %', v_schema;
end;
$backup$;

-- Manifest (run separately if your SQL editor shows only the last result):
select nspname as backup_schema from pg_namespace where nspname like 'nrr_backup_%c' order by 1 desc limit 1;
