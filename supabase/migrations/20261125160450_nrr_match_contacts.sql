-- =============================================================================
-- NEXAI REVENUE RECOVERY — Milestone 2B: pre-import duplicate/suppression check
-- Additive: one new SECURITY INVOKER function (RLS applies to the caller).
-- Returns only emails the caller supplied, flagged as existing and/or suppressed
-- for ONE client the caller is permitted to see.
-- =============================================================================
create function public.nrr_match_contacts(p_client_id uuid, p_emails text[])
returns table (email text, contact_exists boolean, suppression_reason public.nrr_suppression_reason)
language sql stable security invoker set search_path = '' as $$
  with input as (
    select distinct lower(btrim(e)) as email from unnest(p_emails[1:10000]) e where e is not null
  )
  select i.email,
         exists (select 1 from public.nrr_contacts c where c.client_id = p_client_id and c.email = i.email),
         (select s.reason from public.nrr_contact_suppressions s
           where s.client_id = p_client_id and s.email = i.email and s.lifted_at is null limit 1)
  from input i
  where exists (select 1 from public.nrr_contacts c where c.client_id = p_client_id and c.email = i.email)
     or exists (select 1 from public.nrr_contact_suppressions s where s.client_id = p_client_id and s.email = i.email and s.lifted_at is null);
$$;

revoke all on function public.nrr_match_contacts(uuid, text[]) from public, anon;
grant execute on function public.nrr_match_contacts(uuid, text[]) to authenticated;
