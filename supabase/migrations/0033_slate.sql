-- 0033_slate.sql — Slate: the app's new look (4 styles x 3 palettes, plus Auto) and the data
-- the "Now, Next, Needs you" Home frame needs on top of home_dashboard() (0030).
--
--   * profiles.ui_palette / settings.ui_palette: the palette that goes with ui_style.
--     ui_style now holds a Slate style id (slate, glass, grid, callsheet, auto). Old Command
--     Center values (tokyo, blackout, ...) are mapped to slate / ink-red once, here; ui_color
--     is no longer used and is cleared. Each person writes only their own row (the existing
--     profiles_self_all policy); the team default in settings is owner-only (settings policies).
--     The checks stay loose (short, plain ids) so a phone still on the old app can't break a
--     save; the app ignores anything it doesn't know and falls back to slate / ink-red.
--   * team_look(): the team default style + palette for anyone linked to a person (crew can't
--     read settings). team_style() (0026) is left as it was for old clients.
--   * home_frame(): what the Home frame adds, for the CALLER only, as one jsonb:
--       strip    7 days from today. Crew and partner: shoots I'm on per day. Owner: team
--                shoots per day (scheduled + quoted).
--       booked   owner only: confirmed quote bookings ($) in those 7 days. Never for crew;
--                not for the partner either (their Home has no money block).
--       mine     crew/partner: my next shoot's shot-list count, booked hours, my RSVP,
--                whether footage is in (an edit link or a started deliverable), whether hours
--                are logged for that day. Drives the crew smart button.
--       avail    crew: true when next week's availability is empty.
--       queue    owner/partner: edit counts To start / Editing / Review / Delivered (7 days),
--                the same edits the partner already sees (partner_sees_person()).
--       delivery owner/partner: the next edit due (title, editor first name, due, status,
--                version = review rounds sent, review link). No money.
--     Security definer, re-checks the caller inside. anon refused; no person = null.
--
-- No new tables. Safe to run twice. Run on staging first; supabase/tests/rls.sql must print RLS OK.

-- ---------------------------------------------------------------- look: palette column + mapping

alter table public.profiles add column if not exists ui_palette text;
alter table public.settings add column if not exists ui_palette text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'profiles_ui_palette_ok') then
    alter table public.profiles add constraint profiles_ui_palette_ok
      check (ui_palette is null or ui_palette ~ '^[a-z0-9-]{1,24}$');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'settings_ui_palette_ok') then
    alter table public.settings add constraint settings_ui_palette_ok
      check (ui_palette is null or ui_palette ~ '^[a-z0-9-]{1,24}$');
  end if;
end $$;

-- Old Command Center picks become Slate / Ink & Red. Rows already on a Slate style are left
-- alone (second run changes nothing). People who never picked stay null (team default).
update public.profiles
   set ui_style = 'slate', ui_palette = 'ink-red', ui_color = null
 where ui_style is not null and ui_style not in ('slate', 'glass', 'grid', 'callsheet', 'auto');
update public.profiles set ui_color = null where ui_color is not null;
update public.settings
   set ui_style = 'slate', ui_palette = 'ink-red', ui_color = null
 where id = 1 and (ui_style is null or ui_style not in ('slate', 'glass', 'grid', 'callsheet', 'auto'));

-- Team default look (style + palette) for anyone linked to a person.
create or replace function public.team_look()
returns table (ui_style text, ui_palette text)
language sql stable security definer set search_path = public as $$
  select s.ui_style, s.ui_palette
    from settings s
   where s.id = 1 and public.my_person_id() is not null;
$$;
revoke execute on function public.team_look() from public, anon;
grant execute on function public.team_look() to authenticated, service_role;

-- ---------------------------------------------------------------- home_frame()

create or replace function public.home_frame()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  me uuid := public.my_person_id();
  is_own boolean := public.is_owner();
  is_par boolean := public.is_partner();
  d0 date := public.central_today();
  mon date := public.central_today() - (extract(isodow from public.central_today())::int - 1) + 7; -- next Monday
  nx record;
  out jsonb;
begin
  if me is null then return null; end if;

  out := jsonb_build_object('v', 1,
    -- 7 days from today: my shoots (crew/partner) or the team's (owner).
    'strip', (select jsonb_agg(jsonb_build_object('day', g.d::date, 'n', (
                 select count(*) from shoots s
                  where s.day = g.d::date and s.status in ('scheduled', 'tentative')
                    and (is_own or exists (select 1 from tickets t where t.shoot_id = s.id and t.person_id = me
                                             and t.part = 'shoot' and t.status <> 'cancelled'))))
                order by g.d)
                from generate_series(d0, d0 + 6, interval '1 day') g(d)));

  -- Owner only: confirmed bookings ($) in the same 7 days.
  if is_own then
    out := out || jsonb_build_object('booked',
      (select coalesce(sum(b.price), 0) from quote_bookings b
        where b.status = 'confirmed' and b.day between d0 and d0 + 6));
  end if;

  -- Crew and partner: my next shoot (same pick as home_dashboard()'s "next").
  if not is_own then
    select s.id, s.day, t.id as ticket_id, t.est_hours into nx
      from tickets t join shoots s on s.id = t.shoot_id
     where t.person_id = me and t.part = 'shoot' and t.status in ('grabbed', 'in_progress')
       and s.status = 'scheduled' and s.day >= d0
     order by s.day, public.shoot_start_at(s.day, s.start_time)
     limit 1;
    if nx.id is not null then
      out := out || jsonb_build_object('mine', jsonb_build_object(
        'shoot_id', nx.id,
        'shots', (select count(*) from shot_list l where l.shoot_id = nx.id),
        'hours', coalesce(nx.est_hours, (select est_hours from shoots where id = nx.id), 0),
        'answer', (select r.answer from rsvps r where r.shoot_id = nx.id and r.person_id = me),
        'uploaded', exists (select 1 from edits e join tickets t on t.id = e.ticket_id
                             where t.shoot_id = nx.id and coalesce(e.mega_link, '') <> '')
                    or exists (select 1 from deliverables d where d.shoot_id = nx.id and d.holder_id = me
                                and d.step <> 'Not started'),
        'logged', exists (select 1 from hours h where h.person_id = me and h.date = nx.day)));
    end if;
    if not is_par then
      out := out || jsonb_build_object('avail', not exists (
        select 1 from availability a where a.person_id = me and a.day between mon and mon + 6
           and a.slots <> '{}'::jsonb));
    end if;
  end if;

  -- Owner and partner: the edit queue and the next delivery (no money).
  if is_own or is_par then
    out := out || jsonb_build_object(
      'queue', (select jsonb_build_object(
          'start', count(*) filter (where e.status = 'Not started'),
          'editing', count(*) filter (where e.status = 'In progress'),
          'review', count(*) filter (where e.status = 'In review'),
          'delivered', count(*) filter (where e.status = 'Delivered' and e.updated_at > now() - interval '7 days'))
          from edits e where is_own or public.partner_sees_person(e.person_id)),
      'delivery', (select jsonb_build_object('id', e.id, 'title', e.project, 'due', e.due, 'status', e.status,
                          'who', split_part(p.name, ' ', 1), 'review_link', e.review_link,
                          'version', (select count(*) from edit_reviews r where r.edit_id = e.id and r.decision = 'sent'))
                     from edits e join people p on p.id = e.person_id
                    where e.status <> 'Delivered' and (is_own or public.partner_sees_person(e.person_id))
                    order by e.due nulls last, e.priority
                    limit 1));
  end if;

  return out;
end;
$$;
revoke execute on function public.home_frame() from public, anon;
grant execute on function public.home_frame() to authenticated, service_role;
