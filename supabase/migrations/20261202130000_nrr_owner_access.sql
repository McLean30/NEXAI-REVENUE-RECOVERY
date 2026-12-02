-- =============================================================================
-- NEXAI REVENUE RECOVERY — Live owner access: shared sign-in rate limiting and
-- session lifetime (absolute + inactivity)
-- =============================================================================
-- SAFETY: additive. Creates three tables in the PRIVATE nrr_private schema (not
-- reachable through the API) and four functions. Changes no existing table,
-- policy, function or row. Nothing belonging to other Nexai applications is
-- touched.
--
-- Why in the database: the dashboard runs on several Vercel server instances,
-- so in-memory counters are not shared. Postgres is already part of the stack,
-- so no extra service is needed.
--
--  * public.nrr_login_throttle(secret, key, action) — sign-in attempt counter
--    shared by every server instance. It must be called BEFORE sign-in (as the
--    anonymous API role), so it requires a server-only secret: only the
--    dashboard's server can use it, and nobody else can lock the owner out
--    through it. Only a SHA-256 hash of the secret is stored. Keys are HMACs of
--    client IP addresses computed by the server: no raw IP is stored.
--  * public.nrr_session_check() — for the signed-in user's CURRENT session
--    (identified by the verified JWT): records activity and returns its age and
--    idle time, from auth.sessions (written only by Supabase Auth) and a
--    last-seen table. The dashboard ends sessions over its limits.
--  * nrr_private.new_login_throttle_secret() — run once by a database
--    administrator in the SQL Editor; returns a new random secret (shown once)
--    for the NRR_LOGIN_THROTTLE_SECRET server setting.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Sign-in rate limiting (shared across server instances)
-- -----------------------------------------------------------------------------
create table nrr_private.login_throttle_config (
  id            smallint primary key default 1 check (id = 1),
  secret_sha256 text not null check (secret_sha256 ~ '^[0-9a-f]{64}$'),
  updated_at    timestamptz not null default now()
);

create table nrr_private.login_attempts (
  key          text primary key check (key = 'global' or key ~ '^[0-9a-f]{64}$'),
  failures     integer not null check (failures >= 0),
  window_start timestamptz not null
);

-- Limits: 5 failed attempts per client (IP) per 15 minutes; 50 across all
-- clients per 15 minutes. Returns the seconds to wait (0 = an attempt may be made).
create function public.nrr_login_throttle(p_secret text, p_key text, p_action text)
returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_hash   text;
  v_now    timestamptz := clock_timestamp();
  v_window constant interval := interval '15 minutes';
  v_wait   integer := 0;
begin
  select secret_sha256 into v_hash from nrr_private.login_throttle_config where id = 1;
  if v_hash is null or p_secret is null or length(p_secret) < 32
     or encode(sha256(convert_to(p_secret, 'UTF8')), 'hex') <> v_hash then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if p_key is null or p_key !~ '^[0-9a-f]{64}$' or p_action is null or p_action not in ('check', 'fail', 'success') then
    raise exception 'invalid request' using errcode = '22023';
  end if;

  -- Housekeeping: forget windows that ended long ago.
  delete from nrr_private.login_attempts where window_start < v_now - interval '1 day';

  if p_action = 'success' then
    delete from nrr_private.login_attempts where key = p_key;
    return 0;
  end if;

  if p_action = 'fail' then
    insert into nrr_private.login_attempts as a (key, failures, window_start)
    values (p_key, 1, v_now), ('global', 1, v_now)
    on conflict (key) do update
      set failures     = case when a.window_start <= v_now - v_window then 1 else a.failures + 1 end,
          window_start = case when a.window_start <= v_now - v_window then v_now else a.window_start end;
  end if;

  select greatest(
    coalesce((select ceil(extract(epoch from (a.window_start + v_window - v_now)))::integer
              from nrr_private.login_attempts a
              where a.key = p_key and a.failures >= 5 and a.window_start > v_now - v_window), 0),
    coalesce((select ceil(extract(epoch from (a.window_start + v_window - v_now)))::integer
              from nrr_private.login_attempts a
              where a.key = 'global' and a.failures >= 50 and a.window_start > v_now - v_window), 0)
  ) into v_wait;
  return v_wait;
end;
$$;

-- Run once by a database administrator (SQL Editor). Replaces any earlier secret.
create function nrr_private.new_login_throttle_secret()
returns text
language plpgsql security definer set search_path = '' as $$
declare
  -- 64 hex characters from two random (v4) UUIDs: about 244 bits from Postgres' strong random source.
  v_secret text := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
begin
  insert into nrr_private.login_throttle_config (id, secret_sha256, updated_at)
  values (1, encode(sha256(convert_to(v_secret, 'UTF8')), 'hex'), now())
  on conflict (id) do update set secret_sha256 = excluded.secret_sha256, updated_at = excluded.updated_at;
  delete from nrr_private.login_attempts;
  return v_secret;
end;
$$;

-- -----------------------------------------------------------------------------
-- Session lifetime: absolute age and inactivity, from server-side records
-- -----------------------------------------------------------------------------
create table nrr_private.session_activity (
  session_id uuid primary key,
  user_id    uuid not null,
  first_seen timestamptz not null,
  last_seen  timestamptz not null
);

-- For the CURRENT session only (from the verified JWT). Returns its age and the
-- idle time before this call, then records this call as activity.
-- Returns no row when there is no session (signed out / session already ended).
create function public.nrr_session_check()
returns table (age_seconds integer, idle_seconds integer)
language plpgsql security definer set search_path = '' as $$
declare
  v_uid     uuid := auth.uid();
  v_sid     uuid;
  v_created timestamptz;
  v_first   timestamptz;
  v_last    timestamptz;
  v_exists  boolean;
  v_now     timestamptz := clock_timestamp();
begin
  if v_uid is null then return; end if;
  begin
    v_sid := nullif(auth.jwt() ->> 'session_id', '')::uuid;
  exception when invalid_text_representation then
    return;
  end;
  if v_sid is null then return; end if;
  select true, s.created_at into v_exists, v_created from auth.sessions s where s.id = v_sid and s.user_id = v_uid;
  if v_exists is not true then return; end if;

  select a.first_seen, a.last_seen into v_first, v_last from nrr_private.session_activity a where a.session_id = v_sid;
  insert into nrr_private.session_activity as a (session_id, user_id, first_seen, last_seen)
  values (v_sid, v_uid, v_now, v_now)
  on conflict (session_id) do update set last_seen = excluded.last_seen;
  -- auth.sessions.created_at is nullable; if Supabase ever left it empty, count from first sight.
  v_created := coalesce(v_created, v_first, v_now);
  -- Housekeeping: drop activity rows for sessions that no longer exist.
  delete from nrr_private.session_activity a
  where a.last_seen < v_now - interval '31 days'
     or (a.user_id = v_uid and a.session_id <> v_sid and not exists (select 1 from auth.sessions s where s.id = a.session_id));

  age_seconds  := greatest(0, floor(extract(epoch from (v_now - v_created))))::integer;
  idle_seconds := greatest(0, floor(extract(epoch from (v_now - coalesce(v_last, v_created)))))::integer;
  return next;
end;
$$;

-- -----------------------------------------------------------------------------
-- Privileges
-- -----------------------------------------------------------------------------
revoke all on table nrr_private.login_throttle_config, nrr_private.login_attempts, nrr_private.session_activity
  from public, anon, authenticated;
revoke all on function public.nrr_login_throttle(text, text, text), public.nrr_session_check(),
  nrr_private.new_login_throttle_secret() from public;
-- Called by the dashboard's server before sign-in (anonymous API role); useless without the secret.
grant execute on function public.nrr_login_throttle(text, text, text) to anon, authenticated;
-- Only ever reports on the caller's own current session.
grant execute on function public.nrr_session_check() to authenticated;
-- new_login_throttle_secret remains executable only by the database owner (SQL Editor).
