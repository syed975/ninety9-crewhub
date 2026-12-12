-- 0055_autobook_full_name.sql — auto-book only for a client whose FULL name Slate already knows.
-- 0054 matched on the first word, so "Ahmed Khan" could be booked as a known client because
-- "Ahmed's Bakery" was in leads. Now the whole name must match (case, spaces and punctuation
-- ignored) a client, a lead's business, or a booking intake's business or client.
-- Safe to run twice: create or replace only.

create or replace function public.ab_name_key(n text) returns text
language sql immutable set search_path = public as $$
  select nullif(regexp_replace(lower(coalesce(n, '')), '[^a-z0-9]+', '', 'g'), '');
$$;

create or replace function public.ab_known_client(c text) returns boolean
language sql stable security definer set search_path = public as $$
  select k is not null and length(k) >= 4 and (
    exists (select 1 from clients x where public.ab_name_key(x.name) = k)
    or exists (select 1 from leads_mirror l where public.ab_name_key(l.business) = k)
    or exists (select 1 from booking_intake b where public.ab_name_key(b.business) = k or public.ab_name_key(b.client) = k))
  from (select public.ab_name_key(c) as k) s;
$$;

revoke execute on function public.ab_name_key(text) from public, anon;
grant execute on function public.ab_name_key(text) to authenticated, service_role;
revoke execute on function public.ab_known_client(text) from public, anon, authenticated;
grant execute on function public.ab_known_client(text) to service_role;
