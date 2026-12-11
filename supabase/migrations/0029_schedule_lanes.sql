-- 0029_schedule_lanes.sql — Schedule screen: Master / Lanes / Load views for Zuhayr and Huzaifa.
--
--   * schedule_lanes(from_day, to_day): one row per person per shoot between two days (at most
--     62 days, same cap as schedule_shoots()). Owner and partner only; crew, unlinked logins
--     and service_role get nothing, anon can't call it.
--       - who's on a shoot: people holding a shoot ticket on it (any status but cancelled), and
--         for Quoted (tentative) shoots the people Notion pencils on (shoots.crew_ids). A shoot
--         with nobody gets one row with person_id null ("Needs crew").
--       - the real title: only Zuhayr and Huzaifa can call this, and they see real titles on
--         Shoots and shoot pages too (the public rule in public_title() is for crew).
--       - clash = the same person on two timed shoots that overlap. Timed = start_time has a
--         number in it. End = end_time when it reads as a later time, else start + est_hours
--         (at least one hour).
--       - hours only. No price, rate or pay column is read.
--
-- No new tables. Safe to run twice. Staging first; supabase/tests/rls.sql must print RLS OK.

create or replace function public.schedule_lanes(from_day date, to_day date)
returns table (shoot_id uuid, person_id uuid, name text, color text, day date, start_time text, end_time text,
               starts_at timestamptz, ends_at timestamptz, timed boolean, title text, kind text, place text,
               status text, est_hours numeric, clash boolean)
language sql stable security definer set search_path = public as $$
  with s as (
    select sh.id, sh.day, sh.start_time, sh.end_time, sh.title, sh.kind, sh.place, sh.status, sh.est_hours, sh.crew_ids,
           coalesce(sh.start_time, '') ~ '\d' as timed,
           public.shoot_start_at(sh.day, sh.start_time) as t0
      from shoots sh
     where public.is_lead() and public.my_person_id() is not null
       and sh.day between from_day and least(to_day, from_day + 62)
       and sh.status <> 'cancelled'
  ),
  st as (
    select s.*,
           case when not s.timed then null
                when coalesce(s.end_time, '') ~ '\d' and public.shoot_start_at(s.day, s.end_time) > s.t0
                  then public.shoot_start_at(s.day, s.end_time)
                else s.t0 + make_interval(mins => (greatest(s.est_hours, 1) * 60)::int)
           end as t1
      from s
  ),
  who as (
    select t.shoot_id, t.person_id
      from tickets t join st on st.id = t.shoot_id
     where t.part = 'shoot' and t.status <> 'cancelled' and t.person_id is not null
    union
    select st.id, x.pid
      from st cross join lateral unnest(st.crew_ids) as x(pid)
     where st.status = 'tentative'
  ),
  r as (
    select st.*, w.person_id from st left join who w on w.shoot_id = st.id
  )
  select r.id, r.person_id, p.name, p.color, r.day, r.start_time, r.end_time,
         case when r.timed then r.t0 end, r.t1, r.timed,
         r.title, r.kind, r.place, r.status, r.est_hours,
         r.person_id is not null and r.timed and exists (
           select 1 from r o
            where o.person_id = r.person_id and o.id <> r.id and o.timed and o.t0 < r.t1 and r.t0 < o.t1)
    from r left join people p on p.id = r.person_id
   order by r.day, r.t0, p.name nulls last;
$$;

revoke execute on function public.schedule_lanes(date, date) from public, anon;
grant execute on function public.schedule_lanes(date, date) to authenticated, service_role;
