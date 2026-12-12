-- 0050_home_speed.sql — owner Home speed (F31).
--
-- E2E on staging (12/11): home_dashboard() for Zuhayr hit the statement timeout (57014) while the
-- other owner calls hung. Locally on a heavy data set (scripts/perf-home.sh, SCALE=5) the owner
-- Home / Office calls cost 100–700 ms each, all spent in a few spots:
--   - public.is_current(t) called once per ticket (3 scans in home_dashboard, 2 in hub_counts):
--     a SQL function with sub-selects is never inlined, so ~13,000 calls per Home load.
--     Now one pass over the open tickets (stale_job_groups()) and a hashed lookup.
--   - shoot_on_hold() / show_test_tickets() per ticket: now a not-exists / one variable.
--     Same change in home_open_jobs() (crew Home and Jobs card).
--   - no index on tickets.shoot_id, shoots.day, rsvps.shoot_id, edits.person_id, sync_log.at,
--     hours.date, leads_mirror.deal_date: seq scans repeated per shoot / per lead (sales_desk
--     matched every lead against every shoot, the partner Home did the same per person).
--   - schedule_lanes() (Command calendar) checked clashes with an exists() over every lane row
--     for every lane row; now one join on person.
-- No rule changes: who sees what is exactly as before (rls.sql unchanged and still RLS OK).
-- Only function bodies and indexes. Safe to run twice.

-- ---------------------------------------------------------------- indexes

create index if not exists tickets_shoot_idx on public.tickets (shoot_id) where shoot_id is not null;
-- is_current() / stale_job_groups() read only open tickets by group
create index if not exists tickets_open_group_idx on public.tickets (group_id) include (part, day, due) where status = 'open';
create index if not exists shoots_day_idx on public.shoots (day);
create index if not exists rsvps_shoot_idx on public.rsvps (shoot_id);
create index if not exists edits_person_idx on public.edits (person_id);
create index if not exists edits_open_due_idx on public.edits (due) where status <> 'Delivered';
create index if not exists sync_log_at_idx on public.sync_log (at desc);
create index if not exists hours_date_idx on public.hours (date);
create index if not exists leads_mirror_deal_date_idx on public.leads_mirror (deal_date) where deal_date is not null;

-- ---------------------------------------------------------------- stale_job_groups()

-- The groups whose open tickets public.is_current() (0016) calls not current, in one pass:
--   a group with an open shoot part is current only if every open shoot part has a day, today
--   or later; otherwise only if no open part is past its due date.
-- For any ticket t: is_current(t) = t.status <> 'open' or t.group_id not in stale_job_groups().
-- Only for other security definer functions; not callable from the app.
create or replace function public.stale_job_groups()
returns setof uuid
language sql stable security definer set search_path = public as $$
  select t.group_id from tickets t
   where t.status = 'open'
   group by t.group_id
  having case when bool_or(t.part = 'shoot')
              then bool_or(t.part = 'shoot' and (t.day is null or t.day < public.central_today()))
              else bool_or(t.due is not null and t.due < public.central_today()) end;
$$;
revoke execute on function public.stale_job_groups() from public, anon, authenticated;
grant execute on function public.stale_job_groups() to service_role;

-- ---------------------------------------------------------------- home_open_jobs() (0041, set lookups; crew Home)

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
                        coalesce(s.day, t.day, t.due, '9999-12-31'::date)::text || t.part as k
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

-- ---------------------------------------------------------------- home_dashboard() (0041, set lookups)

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
  test_ok boolean := public.show_test_tickets(); -- 0050: once, not per ticket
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
      'jobs', (with m as (select o.job as j, o.sort_key as k from public.home_open_jobs() o)
               select jsonb_build_object('n', (select count(*) from m),
                        -- every open job group (the Hub badge), not only the ones that fit
                        'groups', (select count(distinct t.group_id) from tickets t
                                    where t.status = 'open' and (not t.is_test or test_ok)
                                      -- 0050: same rules as shoot_on_hold() / is_current(), as set lookups
                                      and not exists (select 1 from shoots h where h.id = t.shoot_id and h.status = 'tentative')
                                      and t.group_id not in (select g from public.stale_job_groups() g)),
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
        -- 0050: open tickets that aren't current = groups in stale_job_groups()
        'past', (select count(distinct t.group_id) from tickets t where t.status = 'open' and not t.is_test
                   and t.group_id in (select g from public.stale_job_groups() g)),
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
          'open', (select count(*) from tickets t where t.status = 'open' and not t.is_test
                     and t.group_id not in (select g from public.stale_job_groups() g)),
          -- is_current() is always true for a ticket that isn't open
          'live', (select count(*) from tickets t where t.status in ('open', 'grabbed') and not t.is_test
                     and (t.status = 'grabbed' or t.group_id not in (select g from public.stale_job_groups() g))),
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
revoke execute on function public.home_dashboard() from public, anon;
grant execute on function public.home_dashboard() to authenticated, service_role;

-- ---------------------------------------------------------------- hub_counts() (0041, set lookups)

create or replace function public.hub_counts() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  me uuid := public.my_person_id();
  own boolean := public.is_owner();
  lead boolean := public.is_lead();
  money boolean := public.is_owner() or public.partner_sees_money();
  d0 date := public.central_today();
  test_ok boolean := public.show_test_tickets(); -- 0050: once, not per ticket
  snap jsonb;
  out jsonb;
begin
  if me is null then return null; end if;
  -- Everyone: their own work.
  out := jsonb_build_object(
    'inbox', (select count(*) from notifications n where n.person_id = me and n.read_at is null),
    'jobs', (select count(distinct t.group_id) from tickets t
              where t.status = 'open' and (not t.is_test or test_ok)
                -- 0050: same rules as shoot_on_hold() / is_current(), as set lookups
                and not exists (select 1 from shoots h where h.id = t.shoot_id and h.status = 'tentative')
                and t.group_id not in (select g from public.stale_job_groups() g)),
    'offers', (select count(*) from public.my_offers()),
    'edits', (select count(*) from edits e where e.person_id = me and e.status <> 'Delivered'),
    'gear', (select count(*) from gear_checkouts g where g.person_id = me and g.back_at is null),
    'hours', (select count(*) from hours h left join hours_pay hp on hp.hours_id = h.id
               where h.person_id = me and coalesce(hp.status, 'pending') in ('pending', 'footage') and h.date >= d0 - 56),
    'money', null);

  if lead then
    out := out || jsonb_build_object(
      'people', (select count(*) from people p where p.active and p.role <> 'owner'),
      'onboarding', (select count(distinct o.person_id) from public.onboarding_progress() o where not o.done),
      'booking', (select count(*) from booking_intake b where coalesce(b.status, 'New') = 'New'),
      -- is_current() is always true for a ticket that isn't open (0050: no per-row call)
      'taken', (select count(*) from tickets t where t.status in ('grabbed', 'in_progress') and not t.is_test),
      'unstaffed', (select count(*) from shoots s
                     where s.status = 'scheduled' and s.day between d0 and d0 + 7 and cardinality(s.crew_ids) = 0
                       and not exists (select 1 from tickets t where t.shoot_id = s.id and t.part = 'shoot'
                                         and t.person_id is not null and t.status <> 'cancelled')),
      -- Who's on now: clocked in, or checked in on a shoot today. First names only.
      'on_now', coalesce((select jsonb_agg(distinct jsonb_build_object('id', x.id, 'name', x.name, 'what', x.what))
                            from (select pp.id, split_part(pp.name, ' ', 1) as name, 'Clocked in' as what
                                    from time_clock c join people pp on pp.id = c.person_id where c.ended_at is null
                                  union
                                  select pp.id, split_part(pp.name, ' ', 1), 'Checked in'
                                    from rsvps r join shoots s on s.id = r.shoot_id join people pp on pp.id = r.person_id
                                   where s.day = d0 and r.checked_in_at is not null
                                     and not exists (select 1 from time_clock c where c.person_id = pp.id and c.ended_at is null)) x), '[]'::jsonb));
  end if;

  if own then
    select data into snap from brain_snapshot where id = 1;
    out := out || jsonb_build_object(
      'crewhub', (select count(*) from name_claims c where c.status = 'pending') + (select count(*) from needs n where n.status = 'open'),
      'office', (select count(*) from jsonb_array_elements(case when jsonb_typeof(snap -> 'decisions') = 'array' then snap -> 'decisions' else '[]'::jsonb end) d
                  where not exists (select 1 from office_answers a where a.decision_key = d ->> 'key')),
      -- F24: setup waiting on Zuhayr (a secret not set, Leads not shared) isn't counted as an error.
      'sync_errors', (select count(*) from sync_log l where not l.ok and l.at > now() - interval '24 hours'
                        and not public.sync_is_setup(l.message)));
  end if;

  if money then
    out := out || jsonb_build_object('money', jsonb_build_object(
      'hours_approve', (select count(*) from hours h left join hours_pay hp on hp.hours_id = h.id
                         where coalesce(hp.status, 'pending') = 'pending' and h.date >= d0 - 56),
      'payroll', public.payroll_ready_count(),
      -- Quotes out: priced in the last 30 days, no shoot draft made from them yet.
      'quotes', (select count(*) from quotes q where q.price is not null and q.created_at > now() - interval '30 days'
                   and not exists (select 1 from quote_bookings b where b.quote_id = q.id))));
  end if;
  return out;
end;
$$;
revoke execute on function public.hub_counts() from public, anon;
grant execute on function public.hub_counts() to authenticated, service_role;

-- ---------------------------------------------------------------- schedule_lanes() (0029, clash as a join)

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
  ),
  -- 0050: clashes as one join on person (was an exists() over all of r for every row).
  -- Same rule: same person, another timed shoot, the two windows overlap.
  clash as (
    select distinct a.id, a.person_id
      from r a join r o on o.person_id = a.person_id and o.id <> a.id
     where a.timed and o.timed and o.t0 < a.t1 and a.t0 < o.t1
  )
  select r.id, r.person_id, p.name, p.color, r.day, r.start_time, r.end_time,
         case when r.timed then r.t0 end, r.t1, r.timed,
         r.title, r.kind, r.place, r.status, r.est_hours,
         r.person_id is not null and (r.id, r.person_id) in (select c.id, c.person_id from clash c)
    from r left join people p on p.id = r.person_id
   order by r.day, r.t0, p.name nulls last;
$$;
revoke execute on function public.schedule_lanes(date, date) from public, anon;
grant execute on function public.schedule_lanes(date, date) to authenticated, service_role;
