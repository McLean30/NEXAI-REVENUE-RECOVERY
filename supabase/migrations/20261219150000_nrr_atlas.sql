-- =============================================================================
-- Revenue Recovery: Atlas — AI Revenue Manager (conversations under NRR control)
--
-- STATUS: prepared and tested locally only. NOT applied to any shared database.
--
--   * nrr_atlas_conversations  one per operator per topic; scoped to ONE client,
--                              or to all clients (client_id null) for owners/admins only.
--   * nrr_atlas_messages       the operator's question and Atlas's structured,
--                              advisory answer. Append-only (no edits).
-- The operator id is always the signed-in user; the client scope always comes
-- from the conversation. Atlas can't act: these tables hold advice only.
--
-- Also re-declares nrr_delete_client so permanent client deletion removes the
-- new SMS, quotation and Atlas rows (all migrations of this branch).
-- ROLLBACK: supabase/rollbacks/20261219150000_nrr_atlas.rollback.sql
-- =============================================================================

create table public.nrr_atlas_conversations (
  id           uuid primary key default gen_random_uuid(),
  client_id    uuid references public.nrr_clients (id) on delete cascade,
  operator_id  uuid not null references public.nrr_staff (user_id) on delete cascade,
  title        text not null default 'New conversation' check (char_length(btrim(title)) between 1 and 120),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  archived_at  timestamptz,
  unique (id, client_id)
);
create index nrr_atlas_conversations_operator_idx on public.nrr_atlas_conversations (operator_id, updated_at desc);

create table public.nrr_atlas_messages (
  id               uuid primary key default gen_random_uuid(),
  conversation_id  uuid not null references public.nrr_atlas_conversations (id) on delete cascade,
  client_id        uuid,
  role             text not null check (role in ('operator', 'atlas')),
  request_id       uuid not null,
  request_type     text not null check (char_length(request_type) between 1 and 40),
  content          text not null check (char_length(content) between 1 and 4000),
  response         jsonb check (response is null or (jsonb_typeof(response) = 'object' and pg_column_size(response) <= 65536)),
  provider         text check (provider in ('mock', 'make')),
  simulation       boolean not null default true,
  created_at       timestamptz not null default now(),
  constraint nrr_atlas_messages_shape check ((role = 'atlas') = (response is not null and provider is not null)),
  unique (request_id, role)
);
create index nrr_atlas_messages_conversation_idx on public.nrr_atlas_messages (conversation_id, created_at);

create function nrr_private.guard_atlas_conversation() returns trigger
language plpgsql set search_path = '' as $$
begin
  if current_user in ('authenticated', 'anon') then
    if tg_op = 'INSERT' then
      new.operator_id := auth.uid();
      new.created_at := now();
    else
      new.operator_id := old.operator_id; new.created_at := old.created_at;
      if new.client_id is distinct from old.client_id then raise exception 'A conversation''s client can''t change' using errcode = 'P0001'; end if;
    end if;
  end if;
  new.updated_at := now();
  return new;
end;
$$;
create trigger nrr_atlas_conversations_guard before insert or update on public.nrr_atlas_conversations
  for each row execute function nrr_private.guard_atlas_conversation();

/** Messages take their client from the conversation; nothing can be edited. */
create function nrr_private.guard_atlas_message() returns trigger
language plpgsql security definer set search_path = '' as $$
declare conv public.nrr_atlas_conversations;
begin
  if tg_op = 'UPDATE' then raise exception 'Atlas messages can''t be edited' using errcode = 'P0001'; end if;
  select * into conv from public.nrr_atlas_conversations where id = new.conversation_id;
  if conv.id is null then raise exception 'Conversation not found' using errcode = 'P0002'; end if;
  if current_user in ('authenticated', 'anon') and conv.operator_id <> auth.uid() then
    raise exception 'This conversation belongs to another team member' using errcode = '42501';
  end if;
  new.client_id := conv.client_id;
  new.created_at := now();
  update public.nrr_atlas_conversations set updated_at = now() where id = conv.id;
  return new;
end;
$$;
create trigger nrr_atlas_messages_guard before insert or update on public.nrr_atlas_messages
  for each row execute function nrr_private.guard_atlas_message();

revoke all on table public.nrr_atlas_conversations, public.nrr_atlas_messages from anon, authenticated;
grant select, insert, update on table public.nrr_atlas_conversations to authenticated;
grant select, insert on table public.nrr_atlas_messages to authenticated;
alter table public.nrr_atlas_conversations enable row level security;
alter table public.nrr_atlas_messages enable row level security;

-- Each operator sees their own conversations, and only while they can still see the client.
create policy "nrr atlas own conversations" on public.nrr_atlas_conversations for select to authenticated
  using (operator_id = auth.uid() and ((client_id is null and nrr_private.is_admin()) or (client_id is not null and nrr_private.can_view_client(client_id))));
create policy "nrr atlas start conversation" on public.nrr_atlas_conversations for insert to authenticated
  with check (operator_id = auth.uid() and ((client_id is null and nrr_private.is_admin()) or (client_id is not null and nrr_private.can_view_client(client_id))));
create policy "nrr atlas rename or archive" on public.nrr_atlas_conversations for update to authenticated
  using (operator_id = auth.uid()) with check (operator_id = auth.uid());
create policy "nrr atlas read messages" on public.nrr_atlas_messages for select to authenticated
  using (exists (select 1 from public.nrr_atlas_conversations c where c.id = conversation_id and c.operator_id = auth.uid()
                 and ((c.client_id is null and nrr_private.is_admin()) or (c.client_id is not null and nrr_private.can_view_client(c.client_id)))));
create policy "nrr atlas add messages" on public.nrr_atlas_messages for insert to authenticated
  with check (exists (select 1 from public.nrr_atlas_conversations c where c.id = conversation_id and c.operator_id = auth.uid()
                      and ((c.client_id is null and nrr_private.is_admin()) or (c.client_id is not null and nrr_private.can_view_client(c.client_id)))));

revoke all on function nrr_private.guard_atlas_conversation(), nrr_private.guard_atlas_message() from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- Permanent client deletion: also remove the multichannel/SMS/Atlas rows.
-- (Same function as 20261208120000 with the extra deletes, in dependency order.)
-- -----------------------------------------------------------------------------
do $$
declare src text;
begin
  select pg_get_functiondef('public.nrr_delete_client(uuid, text)'::regprocedure) into src;
  if position('delete from public.nrr_revenue_entries where client_id = p_client_id;' in src) = 0
     or position('delete from public.nrr_replies where client_id = p_client_id;' in src) = 0 then
    raise exception 'nrr_delete_client has changed; update this migration';
  end if;
  src := replace(src, 'delete from public.nrr_revenue_entries where client_id = p_client_id;',
    'delete from public.nrr_atlas_conversations where client_id = p_client_id;
  delete from public.nrr_revenue_entries where client_id = p_client_id;');
  src := replace(src, 'delete from public.nrr_replies where client_id = p_client_id;',
    'delete from public.nrr_replies where client_id = p_client_id;
  delete from public.nrr_inbound_sms where client_id = p_client_id;
  delete from public.nrr_sms_delivery_events where client_id = p_client_id;
  delete from public.nrr_sms_messages where client_id = p_client_id;
  delete from public.nrr_sms_batches where client_id = p_client_id;
  delete from public.nrr_sms_campaigns where client_id = p_client_id;
  delete from public.nrr_sms_settings where client_id = p_client_id;
  delete from public.nrr_quotations where client_id = p_client_id;');
  execute src;
end;
$$;
