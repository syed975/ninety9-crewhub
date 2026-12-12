-- 0044_crew_flow.sql — Crew flow (F27): availability, grab / assign, Got it, upload, day-of.
--
--   * tickets.assigned_by / assigned_at / seen_at: set by assign_ticket() when Zuhayr puts
--     someone on a part. seen_at is the holder's "Got it" (ack_ticket()), so Zuhayr sees
--     Seen / Not seen yet on the ticket. Any other change of holder (grab, release, the Notion
--     sync, an offer accepted) clears all three (trigger tickets_track_assign). No money.
--   * assign_ticket(ticket, person): same as 0032 (owner only, returns the clashing shoot as a
--     warning), plus the three columns and a plain "Zuhayr put you on ..." notification. It
--     merges into the "It's yours" row notify_grab() makes (same kind and ref).
--   * ack_ticket(ticket): the holder's Got it, for every part of that job assigned to them.
--   * assign_picker(ticket): owner and partner. Everyone who could take the part, best fit
--     first: no clash, free at that time (from Availability), skill fits, fewest jobs that
--     week. Partner doesn't get Zuhayr's row (same as who_is_free()).
--   * team_week(from_day): owner and partner. 7 days of Availability per person (free and busy
--     hours, shoot/edit mode) and the shoots they hold each day: the "Who's free" grid.
--   * crew_flow(): the caller's own Home extras (crew and partner): parts Zuhayr assigned that
--     they haven't said Got it to, the day-of details for today's or tomorrow's shoot
--     (parking, gear out with them, call time confirmed), and shoots that ended without
--     Done uploading (Raw link, booked hours, hours logged or not).
--   * crew_nudges(at): service role only, run by the 5-minute sync (_shared/field.ts):
--       Sunday from 6 PM Central  crew who signed in and have nothing set for next week get
--                                 "Set next week" (kind avail, push + Inbox, no Slack).
--       every day from 6 PM       everyone on a shoot tomorrow gets "Tomorrow: <shoot>" with
--                                 the call time, place and parking (kind shoot).
--     Once each, by field_alerts (0031).
--   * Module "free" (Who's free, owner + partner, Crew hub).
--
-- No new tables. New functions are security definer and re-check the caller.
-- Safe to run twice. Run on staging first; supabase/tests/rls.sql must print RLS OK.

-- ---------------------------------------------------------------- columns

alter table public.tickets add column if not exists assigned_by uuid references public.people (id) on delete set null;
alter table public.tickets add column if not exists assigned_at timestamptz;
alter table public.tickets add column if not exists seen_at timestamptz;

-- A new holder by any path but assign_ticket() is not an assignment: clear the marks.
create or replace function public.track_assign() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.person_id is distinct from old.person_id
     and coalesce(current_setting('crewhub.assigning', true), '') <> 'on' then
    new.assigned_by := null;
    new.assigned_at := null;
    new.seen_at := null;
  end if;
  return new;
end;
$$;
revoke execute on function public.track_assign() from public, anon, authenticated;
drop trigger if exists tickets_track_assign on public.tickets;
create trigger tickets_track_assign before update of person_id on public.tickets
  for each row execute function public.track_assign();

-- ---------------------------------------------------------------- assign_ticket() (0032 + marks + notification)

create or replace function public.assign_ticket(ticket uuid, person uuid) returns text
language plpgsql security definer set search_path = public as $$
declare
  t tickets%rowtype;
  s shoots%rowtype;
  c text;
  what text;
begin
  if not public.is_owner() then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  if not exists (select 1 from people where id = person and active) then
    raise exception 'NO_PERSON' using errcode = 'P0001';
  end if;
  select * into t from tickets where id = ticket for update;
  if not found or t.status <> 'open' then raise exception 'TICKET_TAKEN' using errcode = 'P0001'; end if;
  c := public.grab_clash(person, ticket);
  perform set_config('crewhub.assigning', 'on', true);
  update tickets set status = 'grabbed', person_id = person, grabbed_at = now(),
         assigned_by = public.my_person_id(), assigned_at = now(), seen_at = null
   where id = t.id;
  perform set_config('crewhub.assigning', '', true);
  if t.part in ('edit', 'design') then
    insert into edits (ticket_id, person_id, project, client_name, due, note)
    values (t.id, person, t.title, (select name from clients where id = t.client_id), coalesce(t.due, t.day), t.note);
  end if;
  -- Anyone it was offered to can't take it now.
  update ticket_offers set status = 'expired' where ticket_id = t.id and status = 'offered';

  -- "Zuhayr put you on a shoot": same kind + ref as notify_grab(), so it replaces that row.
  if t.shoot_id is not null then select * into s from shoots where id = t.shoot_id; end if;
  what := case t.part when 'shoot' then 'a shoot' when 'design' then 'a design' else 'an edit' end;
  perform public.notify(person, 'grab', public.first_name(public.my_person_id()) || ' put you on ' || what,
    concat_ws(' · ',
      public.public_title(coalesce(s.title, t.title), public.shoot_is_private(t.shoot_id)
                          or coalesce((select private from clients where id = t.client_id), false), coalesce(s.kind, t.kind)),
      case when coalesce(s.day, t.day) is not null then to_char(coalesce(s.day, t.day), 'Dy Mon FMDD')
           when t.due is not null then 'due ' || to_char(t.due, 'Mon FMDD') end,
      nullif(trim(coalesce(s.call_time, s.start_time, t.start_time, '')), ''),
      'Tap Got it on Home'),
    '?tab=home', 'grab:' || t.group_id);
  return c;
end;
$$;
revoke execute on function public.assign_ticket(uuid, uuid) from public, anon;
grant execute on function public.assign_ticket(uuid, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------- ack_ticket()

-- The holder's Got it. Marks every part of that job Zuhayr assigned to them and they haven't
-- seen. Returns how many were marked (0 = already seen; safe to send twice).
create or replace function public.ack_ticket(ticket uuid) returns int
language plpgsql security definer set search_path = public as $$
declare
  me uuid := public.my_person_id();
  g uuid;
  n int;
begin
  if me is null then raise exception 'NOT_INVITED' using errcode = 'P0001'; end if;
  select group_id into g from tickets where id = ticket and person_id = me;
  if g is null then raise exception 'NOT_YOURS' using errcode = 'P0001'; end if;
  update tickets set seen_at = now()
   where group_id = g and person_id = me and assigned_by is not null and seen_at is null;
  get diagnostics n = row_count;
  return n;
end;
$$;
revoke execute on function public.ack_ticket(uuid) from public, anon;
grant execute on function public.ack_ticket(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------- helpers

-- The Availability hours (8..22) a shoot window touches on its day.
create or replace function public.window_hours(d date, w tstzrange) returns int[]
language sql stable set search_path = public as $$
  select coalesce(array_agg(h order by h), '{}')
    from generate_series(8, 22) h
   where w is not null and d is not null
     and tstzrange((d::timestamp + make_interval(hours => h)) at time zone 'America/Chicago',
                   (d::timestamp + make_interval(hours => h + 1)) at time zone 'America/Chicago') && w;
$$;
revoke execute on function public.window_hours(date, tstzrange) from public, anon;
grant execute on function public.window_hours(date, tstzrange) to authenticated, service_role;

-- Same skill rule as home_open_jobs() (0041): skills, else setup roles; none set = fits all.
create or replace function public.skill_fits(person uuid, part text, kind text) returns boolean
language sql stable security definer set search_path = public as $$
  with k as (
    select case when cardinality(p.skills) > 0 then p.skills else coalesce(pr.roles, '{}') end as s
      from people p left join profiles pr on pr.person_id = p.id where p.id = person
  )
  select coalesce((select cardinality(k.s) = 0
         or (part = 'edit' and 'Editing' = any (k.s))
         or (part = 'design' and 'Graphic design' = any (k.s))
         or (part = 'shoot' and exists (select 1 from unnest(k.s) x
               where x not in ('Editing', 'Graphic design')
                 and (coalesce(kind, '') = '' or kind ilike '%' || split_part(x, ' ', 1) || '%')))
         from k), false);
$$;
revoke execute on function public.skill_fits(uuid, text, text) from public, anon, authenticated;
grant execute on function public.skill_fits(uuid, text, text) to service_role;

-- ---------------------------------------------------------------- assign_picker()

-- Owner/partner: who could take this part, best fit first. free:
--   free      every hour of the shoot is marked free      partial  some hours free
--   busy      an hour of it is marked busy                 unset    nothing set that day
--   edit      that day is set to edits only                none     edit / design part (no time)
-- clash: a shoot they hold that overlaps (title). week_jobs: parts they hold that week.
create or replace function public.assign_picker(ticket uuid)
returns table (person_id uuid, name text, color text, role text, fit boolean, free text, hours int[],
               clash text, week_jobs int, offered boolean)
language plpgsql stable security definer set search_path = public as $$
declare
  t tickets%rowtype;
  s shoots%rowtype;
  d date;
  w tstzrange;
  need int[];
  mon date;
begin
  if not public.is_lead() then return; end if;
  select * into t from tickets where id = ticket;
  if not found then return; end if;
  if t.shoot_id is not null then select * into s from shoots where id = t.shoot_id; end if;
  d := coalesce(s.day, t.day, t.due);
  w := case when t.part = 'shoot' then public.shoot_window(coalesce(s.day, t.day), coalesce(s.start_time, t.start_time),
                                                          coalesce(s.end_time, t.end_time), coalesce(nullif(s.est_hours, 0), t.est_hours)) end;
  need := public.window_hours(coalesce(s.day, t.day), w);
  mon := coalesce(d, public.central_today()) - (extract(isodow from coalesce(d, public.central_today()))::int - 1);
  return query
    with c as (
      select p.id, p.name, p.color, p.role,
             public.skill_fits(p.id, t.part, coalesce(s.kind, t.kind)) as fit,
             a.slots, a.mode,
             case when t.part = 'shoot' then public.grab_clash(p.id, t.id) end as clash,
             (select count(*)::int from tickets x left join shoots xs on xs.id = x.shoot_id
               where x.person_id = p.id and x.status in ('grabbed', 'in_progress', 'done') and x.id <> t.id
                 and coalesce(xs.day, x.day, x.due) between mon and mon + 6) as week_jobs,
             exists (select 1 from ticket_offers o where o.ticket_id = t.id and o.person_id = p.id and o.status = 'offered') as offered
        from people p
        left join availability a on a.person_id = p.id and a.day = coalesce(s.day, t.day)
       where p.active and (public.is_owner() or p.role <> 'owner')
    ), f as (
      select c.*,
             coalesce((select array_agg(k::int order by k::int) from jsonb_each_text(c.slots) e(k, v) where v = 'free' and k ~ '^\d+$'), '{}') as fr,
             coalesce((select array_agg(k::int order by k::int) from jsonb_each_text(c.slots) e(k, v) where v = 'busy' and k ~ '^\d+$'), '{}') as bz
        from c
    ), g as (
      select f.*,
             case
               when t.part <> 'shoot' then 'none'
               when f.slots is null or f.slots = '{}'::jsonb then 'unset'
               when f.mode = 'edit' then 'edit'
               when cardinality(need) = 0 then case when cardinality(f.fr) > 0 then 'free' when cardinality(f.bz) > 0 then 'busy' else 'unset' end
               when f.bz && need then 'busy'
               when need <@ f.fr then 'free'
               when f.fr && need then 'partial'
               else 'unset'
             end as st
        from f
    )
    select g.id, g.name, g.color, g.role, g.fit, g.st, g.fr, g.clash, g.week_jobs, g.offered
      from g
     order by (g.clash is not null),
              case g.st when 'free' then 0 when 'none' then 0 when 'partial' then 1 when 'unset' then 2 when 'edit' then 3 else 4 end,
              (not g.fit), g.week_jobs, (g.role = 'owner'), g.name;
end;
$$;
revoke execute on function public.assign_picker(uuid) from public, anon;
grant execute on function public.assign_picker(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------- team_week()

-- Owner/partner: 7 days from from_day, one row per active person per day. Partner doesn't
-- get Zuhayr's rows. booked: the shoots they hold that day (title + start), real titles.
create or replace function public.team_week(from_day date)
returns table (person_id uuid, name text, color text, role text, fit_shoot boolean, day date,
               free int[], busy int[], mode text, booked jsonb)
language sql stable security definer set search_path = public as $$
  select p.id, p.name, p.color, p.role,
         public.skill_fits(p.id, 'shoot', null),
         g.d::date,
         coalesce((select array_agg(k::int order by k::int) from jsonb_each_text(a.slots) e(k, v) where v = 'free' and k ~ '^\d+$'), '{}'),
         coalesce((select array_agg(k::int order by k::int) from jsonb_each_text(a.slots) e(k, v) where v = 'busy' and k ~ '^\d+$'), '{}'),
         coalesce(a.mode, 'shoot'),
         coalesce((select jsonb_agg(jsonb_build_object('shoot_id', s.id, 'title', s.title, 'start_time', s.start_time) order by public.shoot_start_at(s.day, s.start_time))
                     from shoots s
                    where s.day = g.d::date and s.status = 'scheduled'
                      and exists (select 1 from tickets t where t.shoot_id = s.id and t.person_id = p.id and t.part = 'shoot'
                                    and t.status in ('grabbed', 'in_progress', 'done'))), '[]'::jsonb)
    from people p
    cross join generate_series(from_day, from_day + 6, interval '1 day') g(d)
    left join availability a on a.person_id = p.id and a.day = g.d::date
   where public.is_lead() and from_day is not null and p.active
     and (public.is_owner() or p.role <> 'owner')
   order by (p.role = 'owner'), p.name, g.d;
$$;
revoke execute on function public.team_week(date) from public, anon;
grant execute on function public.team_week(date) to authenticated, service_role;

-- ---------------------------------------------------------------- crew_flow()

-- The caller's own Home extras. Crew and partner (Zuhayr assigns, he isn't assigned).
-- Crew get public titles for private clients, like the rest of Home.
create or replace function public.crew_flow()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  me uuid := public.my_person_id();
  lead boolean := public.is_lead();
  d0 date := public.central_today();
  nx record;
  out jsonb;
begin
  if me is null or public.is_owner() then return null; end if;

  out := jsonb_build_object('v', 1,
    -- Parts Zuhayr assigned to me that I haven't said Got it to.
    'assigned', coalesce((select jsonb_agg(jsonb_build_object(
          'ticket_id', t.id, 'group_id', t.group_id, 'shoot_id', t.shoot_id, 'part', t.part,
          'title', case when lead then coalesce(s.title, t.title) else public.public_title(coalesce(s.title, t.title),
                     public.shoot_is_private(t.shoot_id) or coalesce(c.private, false), coalesce(s.kind, t.kind)) end,
          'day', coalesce(s.day, t.day), 'due', t.due, 'start_time', coalesce(s.call_time, s.start_time, t.start_time),
          'place', coalesce(s.place, t.place), 'by', public.first_name(t.assigned_by), 'at', t.assigned_at)
          order by coalesce(s.day, t.day, t.due) nulls last)
        from tickets t left join shoots s on s.id = t.shoot_id left join clients c on c.id = t.client_id
       where t.person_id = me and t.assigned_by is not null and t.seen_at is null
         and t.status in ('grabbed', 'in_progress')), '[]'::jsonb),
    -- My shoots that ended (last 7 days) with no Done uploading yet.
    'uploads', coalesce((select jsonb_agg(jsonb_build_object(
          'ticket_id', t.id, 'shoot_id', s.id,
          'title', case when lead then s.title else public.public_title(s.title, public.shoot_is_private(s.id), s.kind) end,
          'day', s.day, 'raw_url', case when st.status = 'made' then coalesce(st.raw_url, st.folder_url) end,
          'hours', coalesce(nullif(t.est_hours, 0), s.est_hours, 0),
          'logged', exists (select 1 from hours h where h.person_id = me and (h.ticket_id = t.id or h.date = s.day)))
          order by s.day desc)
        from tickets t join shoots s on s.id = t.shoot_id left join shoot_storage st on st.shoot_id = s.id
       where t.person_id = me and t.part = 'shoot' and t.status in ('grabbed', 'in_progress', 'done')
         and t.uploaded_at is null and s.status in ('scheduled', 'done')
         and s.day between d0 - 7 and d0
         and coalesce(upper(public.shoot_window(s.day, s.start_time, s.end_time, s.est_hours)),
                      ((s.day + 1)::timestamp at time zone 'America/Chicago')) <= now()), '[]'::jsonb));

  -- Day-of: my next shoot today or tomorrow.
  select s.id, s.day, s.parking, s.call_time, s.start_time into nx
    from tickets t join shoots s on s.id = t.shoot_id
   where t.person_id = me and t.part = 'shoot' and t.status in ('grabbed', 'in_progress')
     and s.status = 'scheduled' and s.day between d0 and d0 + 1
   order by s.day, public.shoot_start_at(s.day, s.start_time)
   limit 1;
  if nx.id is not null then
    out := out || jsonb_build_object('dayof', jsonb_build_object(
      'shoot_id', nx.id, 'day', nx.day, 'parking', nx.parking,
      'gear', coalesce((select jsonb_agg(g.name order by g.name) from gear_checkouts k join gear g on g.id = k.gear_id
                         where k.person_id = me and k.back_at is null and (k.shoot_id = nx.id or k.shoot_id is null)), '[]'::jsonb),
      'confirmed', exists (select 1 from shoot_confirms c where c.shoot_id = nx.id and c.person_id = me
                             and c.call_time_seen = public.call_key(nx.day, nx.call_time, nx.start_time)),
      'call_key', public.call_key(nx.day, nx.call_time, nx.start_time)));
  end if;
  return out;
end;
$$;
revoke execute on function public.crew_flow() from public, anon;
grant execute on function public.crew_flow() to authenticated, service_role;

-- ---------------------------------------------------------------- crew_nudges() (the sync, service role)

-- at: the time to act as (tests); the sync leaves it out. Returns how many went out.
create or replace function public.crew_nudges(at timestamptz default null)
returns int
language plpgsql security definer set search_path = public as $$
declare
  t timestamptz := coalesce(at, now());
  d date := (t at time zone 'America/Chicago')::date;
  hr int := extract(hour from t at time zone 'America/Chicago')::int;
  mon date := d + 1;
  p record;
  r text;
  n int := 0;
begin
  if hr < 18 then return 0; end if;

  -- Sunday evening: next week's availability is empty (crew who have signed in).
  if extract(isodow from d) = 7 then
    for p in
      select x.id from people x
       where x.active and x.role = 'crew' and x.auth_user_id is not null
         and not exists (select 1 from availability a where a.person_id = x.id
                           and a.day between mon and mon + 6 and a.slots <> '{}'::jsonb)
    loop
      r := 'avail:' || p.id || ':' || mon;
      insert into field_alerts (ref) values (r) on conflict do nothing;
      continue when not found;
      perform public.notify(p.id, 'avail', 'Set next week',
        'Your availability for next week is empty. Same as last week is one tap.', '?tab=avail', r);
      n := n + 1;
    end loop;
  end if;

  -- Every evening: the day-of card for tomorrow, once per person per shoot.
  for p in
    select distinct on (s.id, x.id) s.id as shoot_id, x.id as person_id, x.role, s.title, s.kind, s.place, s.parking,
           coalesce(nullif(trim(s.call_time), ''), nullif(trim(s.start_time), '')) as call
      from shoots s
      join tickets tk on tk.shoot_id = s.id and tk.part = 'shoot' and tk.status in ('grabbed', 'in_progress')
      join people x on x.id = tk.person_id and x.active
     where s.day = d + 1 and s.status = 'scheduled'
  loop
    r := 'tomorrow:' || p.shoot_id || ':' || p.person_id;
    insert into field_alerts (ref) values (r) on conflict do nothing;
    continue when not found;
    perform public.notify(p.person_id, 'shoot',
      'Tomorrow: ' || case when p.role in ('owner', 'partner') then p.title
                           else public.public_title(p.title, public.shoot_is_private(p.shoot_id), p.kind) end,
      concat_ws(' · ', 'Call ' || coalesce(p.call, 'time not set'), p.place,
                case when p.parking is not null then 'Parking: ' || p.parking end),
      '?tab=home', r);
    n := n + 1;
  end loop;
  return n;
end;
$$;
revoke execute on function public.crew_nudges(timestamptz) from public, anon, authenticated;
grant execute on function public.crew_nudges(timestamptz) to service_role;

-- ---------------------------------------------------------------- module row (UI only)

insert into public.modules (key, label, enabled, roles, sort, config)
values ('free', 'Who''s free', true, '{owner,partner}', 31, '{"group":"Crew","built":"0044"}')
on conflict (key) do nothing;
