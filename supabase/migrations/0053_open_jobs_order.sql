-- 0053_open_jobs_order.sql — F34: crew Open jobs sort the same way every time.
--
-- home_open_jobs() (0050) sorted by day || part only, so every open job on the same day and of
-- the same part tied. home_dashboard() takes the first 4 of that order for crew Home's Open jobs
-- card, and with ties Postgres may hand back a different 4 (and a different order) on each call:
-- the card could change between loads, and rls.sql's "first 4 of home_open_jobs()" check failed
-- on staging just after midnight Central, when the RLS test's "today" jobs shared a day with
-- seeded ones. The key now ends with the ticket id, so it is unique; the order by day and part
-- is unchanged. home_dashboard() already orders by this key, so it needs no change.
--
-- Same function body as 0050 otherwise. No new tables, no access change. Safe to run twice.
-- Run on staging first; supabase/tests/rls.sql must print RLS OK.

create or replace function public.home_open_jobs()
returns table (job jsonb, sort_key text)
language plpgsql stable security definer set search_path = public as $$
declare
  me uuid := public.my_person_id();
  p people%rowtype;
  roles text[];
  skills text[];
  test_ok boolean := public.show_test_tickets(); -- 0050: once, not per ticket
begin
  -- Crew only, like Home's Open jobs card. Owner, partner and unlinked logins get nothing.
  if me is null or public.is_owner() or public.is_partner() then return; end if;
  select * into p from people where id = me;
  select coalesce(pr.roles, '{}') into roles from profiles pr where pr.person_id = me;
  roles := coalesce(roles, '{}');
  skills := case when cardinality(p.skills) > 0 then p.skills else roles end;
  return query
                 select jsonb_build_object('ticket_id', t.id, 'group_id', t.group_id, 'shoot_id', t.shoot_id, 'part', t.part, 'kind', t.kind,
                          'title', public.public_title(coalesce(s.title, t.title), coalesce(c.private, false) or public.shoot_is_private(t.shoot_id), coalesce(s.kind, t.kind)),
                          'day', coalesce(s.day, t.day), 'due', t.due, 'start_time', coalesce(s.start_time, t.start_time),
                          'place', case when coalesce(c.private, false) or public.shoot_is_private(t.shoot_id) then null else coalesce(s.place, t.place) end,
                          'est_hours', t.est_hours,
                          -- A shoot I already hold that overlaps this one (the Grab button is off then).
                          'clash', case when t.part = 'shoot' then (
                             select public.public_title(hs.title, public.shoot_is_private(hs.id), hs.kind)
                               from tickets ht join shoots hs on hs.id = ht.shoot_id
                              where ht.person_id = me and ht.part = 'shoot' and ht.status in ('grabbed', 'in_progress')
                                and hs.status = 'scheduled' and hs.id is distinct from t.shoot_id
                                and public.shoot_window(hs.day, hs.start_time, hs.end_time, hs.est_hours)
                                    && public.shoot_window(coalesce(s.day, t.day), coalesce(s.start_time, t.start_time),
                                                           coalesce(s.end_time, t.end_time), coalesce(nullif(s.est_hours, 0), t.est_hours))
                              order by hs.day, hs.start_time limit 1) end) as j,
                        -- 0053: the ticket id makes the key unique, so ties on the same day and part sort the
                        -- same way every time (Home's first 4 and the full list agree).
                        coalesce(s.day, t.day, t.due, '9999-12-31'::date)::text || t.part || t.id::text as k
                   from tickets t left join shoots s on s.id = t.shoot_id left join clients c on c.id = t.client_id
                  where t.status = 'open' and (not t.is_test or test_ok)
                    -- 0050: same rules as shoot_on_hold() / is_current(), as set lookups
                    and not exists (select 1 from shoots h where h.id = t.shoot_id and h.status = 'tentative')
                    and t.group_id not in (select g from public.stale_job_groups() g)
                    and (cardinality(skills) = 0
                         or (t.part = 'edit' and 'Editing' = any (skills))
                         or (t.part = 'design' and 'Graphic design' = any (skills))
                         or (t.part = 'shoot' and exists (select 1 from unnest(skills) k
                               where k not in ('Editing', 'Graphic design')
                                 and (coalesce(t.kind, '') = '' or t.kind ilike '%' || split_part(k, ' ', 1) || '%'))));
end;
$$;
revoke execute on function public.home_open_jobs() from public, anon;
grant execute on function public.home_open_jobs() to authenticated, service_role;
