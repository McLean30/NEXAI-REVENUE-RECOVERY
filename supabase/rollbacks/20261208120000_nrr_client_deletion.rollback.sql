-- Rollback for 20261208120000_nrr_client_deletion.sql
-- Removes the deletion functions and restores the Phase 6 segment-member guard.
-- Deleted clients cannot be brought back by this script (restore a backup for that).
begin;

drop function if exists public.nrr_delete_client(uuid, text);
drop function if exists public.nrr_client_deletion_summary(uuid);
drop function if exists nrr_private.client_brevo_refs(uuid);

create or replace function nrr_private.guard_segment_member() returns trigger
language plpgsql set search_path = '' as $$
declare v_kind text; v_archived timestamptz;
begin
  if tg_op = 'DELETE' then
    if old.excluded_at is not null then
      raise exception 'An excluded record stays recorded; include it again instead' using errcode = 'P0001';
    end if;
    return old;
  end if;
  select kind, archived_at into v_kind, v_archived from public.nrr_segments where id = new.segment_id;
  if v_kind is distinct from 'membership' then
    raise exception 'Only membership segments have members' using errcode = 'P0001';
  end if;
  if v_archived is not null then
    raise exception 'This segment is archived' using errcode = 'P0001';
  end if;
  if tg_op = 'INSERT' then
    new.added_at := now();
    if new.excluded_at is not null then new.excluded_at := now(); new.excluded_by := auth.uid(); end if;
    return new;
  end if;
  if (new.segment_id, new.client_id, new.contact_id) is distinct from (old.segment_id, old.client_id, old.contact_id) then
    raise exception 'A membership cannot be moved' using errcode = 'P0001';
  end if;
  new.added_at := old.added_at;
  if new.excluded_at is not null and old.excluded_at is null then
    new.excluded_at := now(); new.excluded_by := auth.uid();
  elsif new.excluded_at is null then
    new.excluded_by := null;
  else
    new.excluded_at := old.excluded_at; new.excluded_by := old.excluded_by;
  end if;
  return new;
end;
$$;
revoke all on function nrr_private.guard_segment_member() from public, anon, authenticated;

delete from supabase_migrations.schema_migrations where version = '20261208120000';

commit;
