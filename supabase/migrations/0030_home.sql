-- 0030_home.sql — Home: a personal dashboard everyone lands on.
--
--   * home_dashboard(): ONE call that returns everything the Home cards need, for the CALLER
--     only, as one jsonb. Security definer, so it re-checks who is asking inside
--     (my_person_id(), is_owner(), is_partner(), partner_sees_money()) and applies the same
--     rules as the screens' own reads:
--       - crew: only their own shoots, edits, hours, requests, offers, clock and notifications,
--         plus public team data (open jobs, posts). Private clients by job type only
--         (public_title(), 0020), no place for a private client's shoot they aren't on, first
--         names only. Never anyone else's pay, never client prices (none are stored anyway),
--         never quotes, office or booking intake.
--       - their own week: hours and estimated pay from my_week() (0022). Pay shows only to
--         crew (their own), the owner, and the partner when settings.partner_money is on.
--       - partner: creative queue, team load (hours only, crew_workload()), schedule, booking
--         intake (no budgets or contacts: booking_intake_private is never read).
--       - owner: the Command essentials (needs-you counts, today and next 7 days, key
--         numbers incl. pay owed, top decisions, booking intake, who is checked in / clocked
--         in, sync health).
--     Open jobs carry "clash": the title of a shoot the person already holds that overlaps
--     (shoot_window(), same timing rule as 0029), so Home can turn Grab off.
--     Lists are trimmed to what a card shows (3 to 12 rows) so the payload stays small.
--     No signed-in person (anon is refused; service_role gets null).
--   * profiles.home_layout: the person's card order and hidden cards ({order, hidden, at}).
--     Written only through set_home_layout() for your own row; a guard trigger stops anyone
--     (the owner included) changing someone else's layout from the app.
--   * Module row "home" (all roles, group Work). Bottom bar: slot 1 for owner, crew and
--     editors; slot 2 for the partner, who keeps Creative as home. Command (dash) stays as the
--     full page under Admin; the owner's Home shows its cards.
--   * Hub is folded into Home for crew (offers, jobs, posts, requests, getting started), so
--     the Hub tab is for owner and partner only; old ?tab=hub links land on Home. Bar and role
--     changes apply once (config.built), only where rows still have the 0019 values, so
--     anything Zuhayr changed by hand is never overwritten.
--   * Realtime: time_clock and booking_intake join the publication so Home can update live
--     (RLS still decides who gets which rows).
--
-- RLS: no new tables. One new column with a guard trigger. Safe to run twice.
-- Run on staging first; supabase/tests/rls.sql must print RLS OK.

-- ---------------------------------------------------------------- profiles.home_layout

alter table public.profiles add column if not exists home_layout jsonb;
alter table public.profiles drop constraint if exists profiles_home_layout_check;
alter table public.profiles add constraint profiles_home_layout_check
  check (home_layout is null or (jsonb_typeof(home_layout) = 'object' and pg_column_size(home_layout) <= 4096));

-- Only the person changes their own layout (the service role and SQL editor may).
create or replace function public.guard_home_layout() returns trigger
language plpgsql as $$
begin
  if auth.uid() is not null
     and new.person_id is distinct from public.my_person_id()
     and new.home_layout is distinct from (case when tg_op = 'UPDATE' then old.home_layout end) then
    raise exception 'Only you can change your Home layout' using errcode = '42501';
  end if;
  return new;
end;
$$;
drop trigger if exists guard_home_layout on public.profiles;
create trigger guard_home_layout before insert or update on public.profiles
  for each row execute function public.guard_home_layout();
revoke execute on function public.guard_home_layout() from public, anon, authenticated;

-- Save my layout. Keeps only "order" and "hidden": arrays of up to 30 card keys each.
-- null resets to the default order.
create or replace function public.set_home_layout(layout jsonb)
returns void
language plpgsql security definer set search_path = public as $$
declare
  me uuid := public.my_person_id();
  clean jsonb;
begin
  if me is null then raise exception 'NOT_INVITED' using errcode = 'P0001'; end if;
  if layout is not null and jsonb_typeof(layout) <> 'object' then
    raise exception 'BAD_LAYOUT' using errcode = 'P0001';
  end if;
  if layout is not null then
    clean := jsonb_build_object(
      'order', (select coalesce(jsonb_agg(k order by i), '[]'::jsonb) from (
                  select e.k, e.i from jsonb_array_elements_text(
                    case when jsonb_typeof(layout -> 'order') = 'array' then layout -> 'order' else '[]'::jsonb end
                  ) with ordinality as e(k, i)
                   where e.k ~ '^[a-z][a-z0-9_]{0,23}$' order by e.i limit 30) q),
      'hidden', (select coalesce(jsonb_agg(k order by i), '[]'::jsonb) from (
                  select e.k, e.i from jsonb_array_elements_text(
                    case when jsonb_typeof(layout -> 'hidden') = 'array' then layout -> 'hidden' else '[]'::jsonb end
                  ) with ordinality as e(k, i)
                   where e.k ~ '^[a-z][a-z0-9_]{0,23}$' order by e.i limit 30) q),
      'at', now());
  end if;
  insert into profiles (person_id, home_layout) values (me, clean)
  on conflict (person_id) do update set home_layout = excluded.home_layout;
end;
$$;

-- ---------------------------------------------------------------- shoot_window()

-- When a shoot runs, as a time range, by the same rule as schedule_lanes() (0029): timed =
-- start_time has a number in it; end = end_time when it reads as a later time, else start +
-- est. hours (at least one hour). Untimed: null (never clashes).
create or replace function public.shoot_window(d date, st text, en text, est numeric) returns tstzrange
language sql stable set search_path = public as $$
  select case when d is null or coalesce(st, '') !~ '\d' then null else
    tstzrange(public.shoot_start_at(d, st),
      case when coalesce(en, '') ~ '\d' and public.shoot_start_at(d, en) > public.shoot_start_at(d, st)
           then public.shoot_start_at(d, en)
           else public.shoot_start_at(d, st) + make_interval(mins => (greatest(coalesce(est, 0), 1) * 60)::int) end) end;
$$;
revoke execute on function public.shoot_window(date, text, text, numeric) from public, anon;
grant execute on function public.shoot_window(date, text, text, numeric) to authenticated, service_role;

-- ---------------------------------------------------------------- home_dashboard()

create or replace function public.home_dashboard()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  me uuid := public.my_person_id();
  is_own boolean := public.is_owner();
  is_par boolean := public.is_partner();
  lead boolean := public.is_owner() or public.is_partner();
  -- $ on Home: crew see their own estimate; partner only with partner_money.
  show_pay boolean := public.is_owner() or public.partner_sees_money() or not (public.is_owner() or public.is_partner());
  d0 date := public.central_today();
  wk date := public.central_today() - (extract(isodow from public.central_today())::int - 1); -- Monday
  p people%rowtype;
  roles text[];
  skills text[];
  editor boolean;
  layout jsonb;
  out jsonb;
  snap jsonb;
begin
  if me is null then return null; end if;
  select * into p from people where id = me;
  select coalesce(pr.roles, '{}'), pr.home_layout into roles, layout from profiles pr where pr.person_id = me;
  roles := coalesce(roles, '{}');
  skills := case when cardinality(p.skills) > 0 then p.skills else roles end;
  -- Same rule as the app's bottom bar: crew whose roles are only Editing / Graphic design.
  editor := p.role = 'crew' and cardinality(roles) > 0 and roles <@ array['Editing', 'Graphic design'];

  out := jsonb_build_object(
    'v', 1, 'at', now(), 'today', d0, 'role', p.role, 'first', split_part(p.name, ' ', 1),
    'editor', editor, 'pay', show_pay, 'layout', layout,
    -- the person's own color (team list), for the avatar ring and the greeting
    'color', case when p.color ~* '^#[0-9a-f]{3,8}$' then p.color end,
    'inbox', jsonb_build_object(
      'unread', (select count(*) from notifications n where n.person_id = me and n.read_at is null),
      'latest', coalesce((select jsonb_agg(jsonb_build_object('id', n.id, 'title', left(n.title, 90), 'link', n.link,
                                                              'read', n.read_at is not null, 'at', n.created_at) order by n.created_at desc)
                            from (select * from notifications x where x.person_id = me order by x.created_at desc limit 3) n), '[]'::jsonb)));

  -- ------------------------------------------------------------ crew and partner: their own work
  if not is_own then
    out := out || jsonb_build_object(
      -- Next shoot I'm on: countdown, call time, place, who else is on it.
      'next', (select jsonb_build_object(
                  'shoot_id', s.id, 'ticket_id', t.id,
                  'title', case when lead then s.title else public.public_title(s.title, public.shoot_is_private(s.id), s.kind) end,
                  'day', s.day, 'start_time', s.start_time, 'end_time', s.end_time, 'call_time', s.call_time,
                  'place', s.place, 'starts_at', public.shoot_start_at(s.day, s.start_time),
                  'is_today', s.day = d0,
                  'checked_in_at', (select r.checked_in_at from rsvps r where r.shoot_id = s.id and r.person_id = me),
                  'crew', coalesce((select jsonb_agg(distinct split_part(x.name, ' ', 1))
                                      from tickets o join people x on x.id = o.person_id
                                     where o.shoot_id = s.id and o.person_id <> me and o.status <> 'cancelled'), '[]'::jsonb))
                 from tickets t join shoots s on s.id = t.shoot_id
                where t.person_id = me and t.part = 'shoot' and t.status in ('grabbed', 'in_progress')
                  and s.status = 'scheduled' and s.day >= d0
                order by s.day, public.shoot_start_at(s.day, s.start_time)
                limit 1),
      -- My running clock (Hours, 0022).
      'clock', (select jsonb_build_object('started_at', c.started_at, 'ticket_id', c.ticket_id)
                  from time_clock c where c.person_id = me and c.ended_at is null),
      -- Offers waiting on me (my_offers() already applies the privacy rules).
      'offers', coalesce((select jsonb_agg(jsonb_build_object('offer_id', o.offer_id, 'shoot_id', o.shoot_id, 'title', o.title,
                                                              'part', o.part, 'kind', o.kind, 'day', o.day, 'start_time', o.start_time,
                                                              'place', o.place, 'offered_by', o.offered_by))
                            from (select * from public.my_offers() limit 3) o), '[]'::jsonb),
      -- Today: my shoots today and my edits due today.
      'day', coalesce((select jsonb_agg(x.j order by x.k) from (
                select jsonb_build_object('type', 'shoot', 'id', s.id,
                         'title', case when lead then s.title else public.public_title(s.title, public.shoot_is_private(s.id), s.kind) end,
                         'time', coalesce(s.call_time, s.start_time), 'place', s.place) as j,
                       coalesce(to_char(public.shoot_start_at(s.day, s.start_time) at time zone 'America/Chicago', 'HH24MI'), '9990') as k
                  from shoots s
                 where s.day = d0 and s.status = 'scheduled'
                   and exists (select 1 from tickets t where t.shoot_id = s.id and t.person_id = me and t.status <> 'cancelled')
                union all
                select jsonb_build_object('type', 'edit', 'id', e.id,
                         'title', case when lead then e.project else public.public_title(e.project,
                                    exists (select 1 from clients c where c.private and c.name = e.client_name), null::text) end,
                         'status', e.status), '9999'
                  from edits e
                 where e.person_id = me and e.due = d0 and e.status <> 'Delivered'
                 limit 8) x), '[]'::jsonb),
      -- My edits that aren't delivered: due soon / late first.
      'edits', jsonb_build_object(
          'n', (select count(*) from edits e where e.person_id = me and e.status <> 'Delivered'),
          'late', (select count(*) from edits e where e.person_id = me and e.status <> 'Delivered' and e.due < d0),
          'list', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'title', e.t, 'due', e.due, 'status', e.status,
                                                                'revisions', e.revisions) order by e.due nulls last, e.priority)
                              from (select x.*, case when lead then x.project else public.public_title(x.project,
                                             exists (select 1 from clients c where c.private and c.name = x.client_name), null::text) end as t
                                      from edits x where x.person_id = me and x.status <> 'Delivered'
                                     order by x.due nulls last, x.priority limit 4) e), '[]'::jsonb)),
      -- This week: hours logged, waiting, approved, and est. pay (only when show_pay).
      'week', (select jsonb_build_object('start', wk,
                  'hours', coalesce(sum(w.hours), 0),
                  'pending', coalesce(sum(w.hours) filter (where w.status in ('pending', 'footage')), 0),
                  'approved', coalesce(sum(w.hours) filter (where w.status in ('approved', 'paid')), 0),
                  'est_pay', case when show_pay then round(coalesce(sum(w.est_pay), 0), 2) end)
                 from public.my_week(wk) w),
      -- My Ask Zuhayr requests: open ones and replies from the last 14 days.
      'requests', jsonb_build_object(
          'open', (select count(*) from needs n where n.person_id = me and n.status = 'open'),
          'list', coalesce((select jsonb_agg(jsonb_build_object('id', n.id, 'kind', n.kind, 'body', left(n.body, 120), 'status', n.status,
                                                                'reply', left(n.reply, 160), 'at', n.created_at) order by n.created_at desc)
                              from (select * from needs x where x.person_id = me
                                       and (x.status = 'open' or x.replied_at > now() - interval '14 days')
                                     order by x.created_at desc limit 3) n), '[]'::jsonb)),
      -- From Zuhayr: pinned posts and posts from the last 14 days, with my "Got it".
      'posts', jsonb_build_object(
          'unseen', (select count(*) from board b where b.created_at > now() - interval '14 days' and b.author_id is distinct from me
                        and not exists (select 1 from board_reads r where r.board_id = b.id and r.person_id = me)),
          'list', coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'body', left(b.body, 280), 'pinned', b.pinned, 'at', b.created_at,
                                                                'by', coalesce((select split_part(a.name, ' ', 1) from people a where a.id = b.author_id), 'Zuhayr'),
                                                                'mine', b.author_id = me, 'got_it', r.got_it_at is not null, 'seen', r.board_id is not null)
                                              order by b.pinned desc, b.created_at desc)
                              from (select * from board x where x.pinned or x.created_at > now() - interval '14 days'
                                     order by x.pinned desc, x.created_at desc limit 3) b
                              left join board_reads r on r.board_id = b.id and r.person_id = me), '[]'::jsonb)));
  end if;

  -- ------------------------------------------------------------ crew only
  if not lead then
    out := out || jsonb_build_object(
      -- Open, current jobs that fit my skills (no skills set: every open job).
      'jobs', (with m as (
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
                        coalesce(s.day, t.day, t.due, '9999-12-31'::date)::text || t.part as k
                   from tickets t left join shoots s on s.id = t.shoot_id left join clients c on c.id = t.client_id
                  where t.status = 'open' and (not t.is_test or public.show_test_tickets())
                    and not public.shoot_on_hold(t.shoot_id) and public.is_current(t)
                    and (cardinality(skills) = 0
                         or (t.part = 'edit' and 'Editing' = any (skills))
                         or (t.part = 'design' and 'Graphic design' = any (skills))
                         or (t.part = 'shoot' and exists (select 1 from unnest(skills) k
                               where k not in ('Editing', 'Graphic design')
                                 and (coalesce(t.kind, '') = '' or t.kind ilike '%' || split_part(k, ' ', 1) || '%')))))
               select jsonb_build_object('n', (select count(*) from m),
                        -- every open job group (the Hub badge), not only the ones that fit
                        'groups', (select count(distinct t.group_id) from tickets t
                                    where t.status = 'open' and (not t.is_test or public.show_test_tickets())
                                      and not public.shoot_on_hold(t.shoot_id) and public.is_current(t)),
                        'list', coalesce((select jsonb_agg(z.j order by z.k) from (select * from m order by m.k limit 4) z), '[]'::jsonb))),
      -- Getting started (0023). Once every step is done it stays (as done) for 7 days, then goes.
      'onboarding', (select case when count(*) = 0 then null
                                 when bool_and(o.done) and coalesce(max(o.done_at), '-infinity') < now() - interval '7 days' then null
                                 else jsonb_build_object('done', count(*) filter (where o.done), 'total', count(*),
                                                         'next', (array_agg(o.step order by o.ord) filter (where not o.done))[1]) end
                       from public.onboarding_progress() o where o.person_id = me));
    if editor then
      out := out || jsonb_build_object(
        -- Review feedback (edit board, 0028): my edits in review or sent back, with the latest
        -- "Request changes" note.
        'review', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'title', e.t, 'status', e.status, 'revisions', e.revisions,
                                                                'changes', e.changes_requested, 'note', e.note, 'due', e.due)
                                             order by e.changes_requested desc, e.due nulls last)
                              from (select x.id, x.status, x.revisions, x.changes_requested, x.due,
                                           public.public_title(x.project, exists (select 1 from clients c where c.private and c.name = x.client_name), null::text) as t,
                                           (select left(r.note, 140) from edit_reviews r where r.edit_id = x.id and r.decision = 'changes'
                                             order by r.at desc limit 1) as note
                                      from edits x where x.person_id = me and x.status <> 'Delivered'
                                       and (x.status = 'In review' or x.changes_requested or x.revisions > 0)
                                     order by x.changes_requested desc, x.due nulls last limit 3) e), '[]'::jsonb),
        -- Links due: my edits due in the next 3 days (or late) with no review link sent yet,
        -- and deliverables I hold.
        'deliv', coalesce((select jsonb_agg(x.j order by x.k) from (
                   select jsonb_build_object('type', 'edit', 'id', e.id, 'title', public.public_title(e.project,
                            exists (select 1 from clients c where c.private and c.name = e.client_name), null::text),
                            'due', e.due, 'step', e.status) as j, e.due as k
                     from edits e where e.person_id = me and e.status in ('Not started', 'In progress')
                      and coalesce(e.review_link, '') = '' and e.due <= d0 + 3
                   union all
                   select jsonb_build_object('type', 'deliverable', 'id', d.id, 'title', public.public_title(d.project,
                            exists (select 1 from clients c where c.private and c.name = d.client), null::text),
                            'what', d.deliverable, 'due', d.due, 'step', d.step), coalesce(d.due, '9999-12-31'::date)
                     from deliverables d where d.holder_id = me and d.step <> 'Delivered'
                   limit 4) x), '[]'::jsonb));
    end if;
  end if;

  -- ------------------------------------------------------------ partner
  if is_par then
    out := out || jsonb_build_object(
      -- Creative needs you: edits due / in review / revisions (not Zuhayr's), creative requests.
      'creative', (select jsonb_build_object(
          'due', count(*) filter (where e.due <= d0 + 7),
          'late', count(*) filter (where e.due < d0),
          'review', count(*) filter (where e.status = 'In review'),
          'revisions', count(*) filter (where e.revisions > 0),
          'requests', (select count(*) from needs n where n.status = 'open' and n.kind in ('Shoot details', 'Edit help', 'Other')
                          and public.partner_sees_person(n.person_id)),
          'list', coalesce((select jsonb_agg(jsonb_build_object('id', q.id, 'title', q.project, 'who', q.who, 'due', q.due,
                                                                'status', q.status, 'revisions', q.revisions) order by q.due nulls last)
                              from (select x.id, x.project, x.due, x.status, x.revisions, split_part(pp.name, ' ', 1) as who
                                      from edits x join people pp on pp.id = x.person_id
                                     where x.status <> 'Delivered' and public.partner_sees_person(x.person_id)
                                     order by x.due nulls last limit 4) q), '[]'::jsonb))
          from edits e where e.status <> 'Delivered' and public.partner_sees_person(e.person_id)),
      -- Team load: shoot hours booked / quoted next 14 days (no dollars).
      'load', coalesce((select jsonb_agg(jsonb_build_object('id', w.person_id, 'name', split_part(w.name, ' ', 1), 'color', w.color,
                                                            'booked', w.booked, 'quoted', w.quoted) order by w.booked + w.quoted desc, w.name)
                          from public.crew_workload(14) w where w.booked + w.quoted > 0), '[]'::jsonb),
      -- Schedule, next 7 days.
      'sched', coalesce((select jsonb_agg(jsonb_build_object('shoot_id', s.shoot_id, 'day', s.day, 'start_time', s.start_time,
                                                             'title', s.title, 'status', s.status, 'open', s.open_slots,
                                                             'crew', (select coalesce(jsonb_agg(split_part(c ->> 'name', ' ', 1)), '[]'::jsonb)
                                                                        from jsonb_array_elements(s.crew) c)) order by s.day, s.start_time)
                           from (select * from public.schedule_shoots(d0, d0 + 7) limit 10) s), '[]'::jsonb));
  end if;

  -- ------------------------------------------------------------ owner and partner: booking intake (no budgets, no contacts)
  if lead then
    out := out || jsonb_build_object('intake', jsonb_build_object(
      'n', (select count(*) from booking_intake b where coalesce(b.status, 'New') = 'New'),
      'list', coalesce((select jsonb_agg(jsonb_build_object('id', b.notion_id, 'who', coalesce(nullif(b.business, ''), b.client),
                                                            'service', b.service, 'day', b.day) order by b.submitted_at desc nulls last)
                          from (select * from booking_intake x where coalesce(x.status, 'New') = 'New'
                                 order by x.submitted_at desc nulls last limit 3) b), '[]'::jsonb)));
  end if;

  -- ------------------------------------------------------------ owner: the Command essentials
  if is_own then
    select data into snap from brain_snapshot where id = 1;
    out := out || jsonb_build_object(
      'needs', jsonb_build_object(
        'claims', (select count(*) from name_claims c where c.status = 'pending'),
        'requests', (select count(*) from needs n where n.status = 'open'),
        'hours', (select count(*) from hours h left join hours_pay hp on hp.hours_id = h.id
                   where coalesce(hp.status, 'pending') = 'pending' and h.date >= d0 - 56),
        'hours_h', (select coalesce(sum(h.hours), 0) from hours h left join hours_pay hp on hp.hours_id = h.id
                     where coalesce(hp.status, 'pending') = 'pending' and h.date >= d0 - 56),
        'payroll', public.payroll_ready_count(),
        'unstaffed', (select count(*) from shoots s
                       where s.status = 'scheduled' and s.day between d0 and d0 + 3 and cardinality(s.crew_ids) = 0
                         and not exists (select 1 from tickets t where t.shoot_id = s.id and t.part = 'shoot' and t.person_id is not null
                                           and t.status <> 'cancelled')),
        'late_edits', (select count(*) from edits e where e.status <> 'Delivered' and e.due < d0),
        'past', (select count(distinct t.group_id) from tickets t where t.status = 'open' and not t.is_test and not public.is_current(t)),
        'decisions', (select count(*) from jsonb_array_elements(case when jsonb_typeof(snap -> 'decisions') = 'array' then snap -> 'decisions' else '[]'::jsonb end) d
                       where not exists (select 1 from office_answers a where a.decision_key = d ->> 'key'))),
      -- Today and the next 7 days: every shoot that isn't cancelled (Quoted = tentative).
      'days', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'day', s.day, 'start_time', s.start_time, 'title', s.title,
                                                            'place', s.place, 'client', s.client, 'status', s.status, 'crew', s.crew)
                                         order by s.day, s.st)
                          from (select x.id, x.day, x.start_time, x.title, x.place, x.status, c.name as client,
                                       public.shoot_start_at(x.day, x.start_time) as st,
                                       coalesce((select jsonb_agg(distinct split_part(pp.name, ' ', 1)) from people pp
                                                  where pp.id in (select t.person_id from tickets t where t.shoot_id = x.id and t.part = 'shoot'
                                                                    and t.person_id is not null and t.status <> 'cancelled')
                                                     or pp.id = any (x.crew_ids)), '[]'::jsonb) as crew
                                  from shoots x left join clients c on c.id = x.client_id
                                 where x.day between d0 and d0 + 7 and x.status in ('scheduled', 'tentative')
                                 order by x.day, public.shoot_start_at(x.day, x.start_time) limit 14) s), '[]'::jsonb),
      -- Key numbers (same rules as Command: last 8 weeks of hours).
      'nums', (select jsonb_build_object(
          'owed', round(coalesce(sum(h.hours * coalesce(hp.rate_at_time, public.pay_rate_on(h.person_id, h.date)))
                                 filter (where hp.status = 'approved'), 0), 2),
          'approved_h', coalesce(sum(h.hours) filter (where hp.status = 'approved'), 0),
          'pending_h', coalesce(sum(h.hours) filter (where coalesce(hp.status, 'pending') = 'pending'), 0),
          'open', (select count(*) from tickets t where t.status = 'open' and not t.is_test and public.is_current(t)),
          'live', (select count(*) from tickets t where t.status in ('open', 'grabbed') and not t.is_test and public.is_current(t)),
          'edits_due', (select count(*) from edits e where e.status <> 'Delivered' and e.due <= d0 + 7),
          'edits_all', (select count(*) from edits e where e.status <> 'Delivered'))
          from hours h left join hours_pay hp on hp.hours_id = h.id where h.date >= d0 - 56),
      -- Office: the top 3 decisions still waiting, with their one-tap options.
      'decisions', coalesce((select jsonb_agg(jsonb_build_object('key', d ->> 'key', 'text', left(d ->> 'text', 240),
                                                                 'dollars', d -> 'dollars', 'options', coalesce(d -> 'options', '[]'::jsonb))
                                              order by (d ->> 'rank')::numeric nulls last)
                               from (select d from jsonb_array_elements(case when jsonb_typeof(snap -> 'decisions') = 'array' then snap -> 'decisions' else '[]'::jsonb end) d
                                      where not exists (select 1 from office_answers a where a.decision_key = d ->> 'key')
                                      order by case when (d ->> 'rank') ~ '^[0-9.]+$' then (d ->> 'rank')::numeric end nulls last limit 3) q), '[]'::jsonb),
      -- Crew status: who checked in on a shoot today, who is clocked in now.
      'crewnow', jsonb_build_object(
        'checked_in', coalesce((select jsonb_agg(jsonb_build_object('name', split_part(pp.name, ' ', 1), 'shoot', s.title, 'at', r.checked_in_at)
                                                 order by r.checked_in_at)
                                  from rsvps r join shoots s on s.id = r.shoot_id join people pp on pp.id = r.person_id
                                 where s.day = d0 and r.checked_in_at is not null), '[]'::jsonb),
        'clocked_in', coalesce((select jsonb_agg(jsonb_build_object('name', split_part(pp.name, ' ', 1), 'since', c.started_at) order by c.started_at)
                                  from time_clock c join people pp on pp.id = c.person_id where c.ended_at is null), '[]'::jsonb),
        'on_today', (select count(distinct t.person_id) from tickets t join shoots s on s.id = t.shoot_id
                      where s.day = d0 and s.status = 'scheduled' and t.part = 'shoot' and t.person_id is not null and t.status <> 'cancelled')),
      -- Sync health: Notion, inbox, Slack.
      'sync', jsonb_build_object(
        'state', coalesce((select jsonb_agg(jsonb_build_object('source', x.source, 'last', x.last_synced, 'error', left(x.last_error, 120)) order by x.source)
                             from sync_state x), '[]'::jsonb),
        'errors_24h', (select count(*) from sync_log l where not l.ok and l.at > now() - interval '24 hours')));
  end if;

  return out;
end;
$$;

revoke execute on function public.home_dashboard(), public.set_home_layout(jsonb) from public, anon;
grant execute on function public.home_dashboard(), public.set_home_layout(jsonb) to authenticated, service_role;

-- ---------------------------------------------------------------- realtime (Home updates live)

do $$
declare t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['time_clock', 'booking_intake'] loop
      if not exists (select 1 from pg_publication_tables
                      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end;
$$;

-- ---------------------------------------------------------------- module row + bottom bar slots (UI only)

insert into public.modules (key, label, enabled, roles, sort, config) values
  ('home', 'Home', true, '{owner,partner,crew}', 1,
   '{"group":"Work","primary":{"owner":1,"partner":2,"crew":1,"editor":1},"built":"0030"}')
on conflict (key) do nothing;

-- Crew bar: Home, Shoots, Edits, Hours. Editors: Home, Edits, Deliveries, Hours.
-- Owner: Home, Crew hub, Shoots, Pay. Partner: Creative, Home, Shoots, Edits.
update public.modules m set config = m.config || jsonb_build_object('primary', v.new_slots)
from (values
  ('dash',  '{"owner":1}'::jsonb,                '{}'::jsonb),
  ('hub',   '{"partner":2,"crew":1,"editor":2}', '{}'),
  ('edits', '{"partner":4,"crew":3,"editor":1}', '{"partner":4,"crew":3,"editor":2}')
) as v(key, old_slots, new_slots)
where m.key = v.key and m.config -> 'primary' = v.old_slots;

-- Hub: owner and partner only from now on (once; Zuhayr can add crew back in Settings).
update public.modules
   set roles = array_remove(roles, 'crew'), config = config || '{"hub_crew":"0030"}'::jsonb
 where key = 'hub' and not (config ? 'hub_crew');
