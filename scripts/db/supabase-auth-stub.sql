-- Minimal stand-in for the parts of Supabase that the migrations depend on,
-- so they can be verified against a plain local PostgreSQL server.
-- NOT used in a real Supabase project (which provides these itself).
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end $$;

create schema if not exists auth;
create table if not exists auth.users (id uuid primary key, email text, email_confirmed_at timestamptz);

create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;

grant usage on schema auth to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;
grant usage on schema public to anon, authenticated, service_role;
-- Mirror Supabase's default privileges: API roles get table grants; RLS decides rows.
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
-- Supabase also grants EXECUTE on new public functions to the API roles (verified on the
-- live project's pg_default_acl). A migration must REVOKE from anon explicitly; revoking
-- from PUBLIC alone is not enough.
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;

-- Sessions and JWT claims (used by the owner-access migration).
create table if not exists auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz default now());
grant select on auth.sessions to postgres;
create or replace function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
$$;
grant execute on function auth.jwt() to anon, authenticated, service_role;
