-- 0081_speed.sql — F69: every screen's read under 300 ms on 3x heavy local data.
--
-- scripts/perf-home.sh now times every read RPC a screen calls (supabase/tests/local/perf_home.sql,
-- SCALE=3). Over 300 ms before this: search_all (crew ~2.1 s, owner ~0.7 s), team_week (~430 ms),
-- edit_board (partner ~350 ms). The time went to:
--   * JIT: the planner's row guesses for generate_series() and the RLS checks push the cost past
--     jit_above_cost, and compiling took longer than the query (team_week: 400 ms of 410).
--     jit off on the screen reads below; JIT never changes results.
--   * RLS helpers called once per row: policies wrote is_owner(), my_person_id() ... bare, so
--     Postgres called them for every row a policy checked (18,000 my_person_id() calls for one
--     crew search). Wrapped as (select is_owner()), Postgres asks once per query (the pattern
--     Supabase recommends). Same functions, same answers: no rule changes.
--   * search_all(): is_current(t) once per open ticket (1,800 calls); now one grouped pass.
--   * edit_board(): is_lead() twice per row; now asked once.
-- Output is byte-identical to before (every read RPC and table read as owner, partner and crew,
-- diffed in one transaction before and after this migration). No new tables. Safe to run twice.

-- ---------------------------------------------------------------- 1. RLS helpers once per query

-- Every policy in public that calls one of the no-argument helpers gets it wrapped in a sub-select.
-- Already wrapped calls (a second run) are left alone, so this is a no-op the second time.
-- Policies made by later migrations keep working either way; wrapping is only faster.
do $$
declare
  p record;
  fn constant text := '(?<!SELECT )\m(is_owner|is_partner|is_lead|my_person_id|show_test_tickets)\(\)';
  q text;
  c text;
begin
  for p in select schemaname, tablename, policyname, qual, with_check from pg_policies where schemaname = 'public' loop
    q := regexp_replace(p.qual, fn, '(SELECT \1() AS \1)', 'g');
    c := regexp_replace(p.with_check, fn, '(SELECT \1() AS \1)', 'g');
    if q is distinct from p.qual then
      execute format('alter policy %I on %I.%I using (%s)', p.policyname, p.schemaname, p.tablename, q);
    end if;
    if c is distinct from p.with_check then
      execute format('alter policy %I on %I.%I with check (%s)', p.policyname, p.schemaname, p.tablename, c);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------- 2. search_all (0027): is_current once

create or replace function public.search_all(q text, lim int default 8)
returns table (grp text, ref text, title text, sub text, tab text, section text, shoot_id uuid, person_id uuid, rank int)
language plpgsql stable security invoker set search_path = public as $$
#variable_conflict use_column
declare
  me    uuid := public.my_person_id();
  lead  boolean := public.is_lead();
  owner boolean := public.is_owner();
  qq    text := left(regexp_replace(trim(coalesce(q, '')), '\s+', ' ', 'g'), 80);
  terms text[];
  n     int := least(greatest(coalesce(lim, 8), 1), 20);
  day_fmt constant text := 'Dy, Mon FMDD';
begin
  -- Not signed in as a linked person, or too short to mean anything: nothing.
  if me is null or length(qq) < 2 then return; end if;
  terms := (select array_agg(w) from (select w from unnest(string_to_array(lower(qq), ' ')) w where w <> '' limit 5) x);

  -- Shoots. RLS: crew read shoots they're on or that have an open job (never tentative).
  -- Crew see and match the public title only; place only when allowed (same rule as shoot_page).
  return query
  select 'shoots', x.id::text, x.vt, concat_ws(' · ', to_char(x.day, day_fmt), x.start_time, x.vp, x.vc),
         'shoots', null::text, x.id, null::uuid, public.search_rank(x.vt, qq)
    from (select s.id, s.day, s.start_time,
                 case when lead then s.title else public.public_title(s.title, public.shoot_is_private(s.id), s.kind) end as vt,
                 -- 0081: the cheap private check first; holds_shoot() only for private shoots.
                 case when lead or not public.shoot_is_private(s.id) or public.holds_shoot(s.id) then s.place end as vp,
                 case when lead then c.name end as vc,
                 s.kind
            from shoots s left join clients c on c.id = s.client_id
           where s.status <> 'cancelled') x
   where public.search_hit(concat_ws(' ', x.vt, x.vp, x.vc, x.kind), terms)
   order by 9, abs(coalesce(x.day, public.central_today()) - public.central_today()), x.day
   limit n;

  -- People: public team card fields for everyone (team_cards, 0023). Never contact details or pay.
  return query
  select 'people', tc.id::text, tc.name,
         nullif(concat_ws(' · ', case tc.role when 'owner' then 'Owner' when 'partner' then 'Partner' end,
                          nullif(array_to_string(tc.skills[1:4], ', '), ''), tc.level), ''),
         'team', null::text, null::uuid, tc.id, public.search_rank(tc.name, qq)
    from public.team_cards() tc
   where public.search_hit(concat_ws(' ', tc.name, array_to_string(tc.skills, ' '), tc.level, tc.role_note), terms)
   order by 9, tc.name
   limit n;

  -- Jobs open to grab (current ones, like Hub). One row per job (shoot part first).
  -- Crew: public title, no client name, private place hidden.
  -- 0081: is_current(t) worked out once for every open group (stale = not current) instead of once per ticket.
  -- Same rule as is_current() (0016), read under the same RLS, so the same rows come back.
  return query
  with stale as (
    select g.group_id from tickets g
     where g.status = 'open' and g.group_id is not null
     group by g.group_id
    having case when bool_or(g.part = 'shoot')
                then bool_or(g.part = 'shoot' and (g.day is null or g.day < public.central_today()))
                else bool_or(g.due is not null and g.due < public.central_today()) end
  )
  select 'jobs', y.id::text, y.vt,
         concat_ws(' · ', y.parts, coalesce(to_char(y.d, day_fmt), 'No date yet'), y.vc),
         case when y.shoot_id is null then 'hub' else 'shoots' end,
         case when y.shoot_id is null then 'jobs' end,
         y.shoot_id, null::uuid, public.search_rank(y.vt, qq)
    from (select distinct on (t.group_id) t.id, t.shoot_id, coalesce(t.day, t.due) as d,
                 case when lead then t.title
                      else public.public_title(t.title,
                             coalesce(c.private, false) or (t.shoot_id is not null and public.shoot_is_private(t.shoot_id)),
                             t.kind) end as vt,
                 case when lead then c.name end as vc,
                 (select string_agg(distinct initcap(t2.part), ' + ') from tickets t2
                   where t2.group_id = t.group_id and t2.status = 'open') as parts,
                 t.kind
            from tickets t left join clients c on c.id = t.client_id
           where t.status = 'open' and (t.group_id is null or t.group_id not in (select stale.group_id from stale))
           order by t.group_id, case t.part when 'shoot' then 0 when 'edit' then 1 else 2 end) y
   where public.search_hit(concat_ws(' ', y.vt, y.vc, y.kind, y.parts), terms)
   order by 9, y.d nulls last
   limit n;

  -- Edits. RLS: crew their own, partner everyone but Zuhayr, owner all.
  -- Crew: public title and no private client name.
  return query
  select 'edits', z.id::text, z.vt, concat_ws(' · ', z.status, 'due ' || to_char(z.due, day_fmt), z.vc, z.who),
         case when z.person_id = me then 'edits' else 'creative' end,
         case when z.person_id = me then null else 'queue' end,
         null::uuid, null::uuid, public.search_rank(z.vt, qq)
    from (select e.id, e.status, e.due, e.person_id,
                 case when lead then e.project
                      else public.public_title(e.project, exists (select 1 from clients c where c.private and c.name = e.client_name), null::text) end as vt,
                 case when lead or not exists (select 1 from clients c where c.private and c.name = e.client_name)
                      then e.client_name end as vc,
                 case when lead and e.person_id <> me then (select split_part(p.name, ' ', 1) from people p where p.id = e.person_id) end as who
            from edits e) z
   where public.search_hit(concat_ws(' ', z.vt, z.vc, z.who), terms)
   order by 9, (z.status = 'Delivered'), z.due nulls last
   limit n;

  -- Resources: everyone signed in reads them (0023).
  return query
  select 'resources', r.id::text, r.title, r.category, 'resources', null::text, null::uuid, null::uuid,
         public.search_rank(r.title, qq)
    from resources r
   where public.search_hit(concat_ws(' ', r.title, r.category, r.body), terms)
   order by 9, r.pinned desc, r.sort, r.title
   limit n;

  -- Inbox: your own notifications only (RLS). Taps open what the notification links to.
  return query
  select 'inbox', nt.id::text, nt.title, concat_ws(' · ', to_char(nt.created_at at time zone 'America/Chicago', day_fmt), left(nt.body, 80)),
         coalesce(substring(nt.link from 'tab=([a-z][a-z0-9_]*)'), 'inbox'),
         substring(nt.link from 'section=([a-z0-9_-]+)'),
         null::uuid, null::uuid, public.search_rank(nt.title, qq)
    from notifications nt
   where nt.person_id = me and public.search_hit(concat_ws(' ', nt.title, nt.body), terms)
   order by 9, nt.created_at desc
   limit n;

  if not lead then return; end if;

  -- Quotes and shoot drafts. RLS: owner, and partner only with partner_money. No prices.
  return query
  select 'quotes', qt.ref, qt.vt, qt.sub, 'quote', qt.sec, null::uuid, null::uuid, public.search_rank(qt.vt, qq)
    from (select qo.id::text as ref, coalesce(nullif(qo.lead, ''), 'Quote') as vt,
                 concat_ws(' · ', 'Quote', to_char(qo.created_at at time zone 'America/Chicago', day_fmt), qo.picked) as sub,
                 'saved' as sec, concat_ws(' ', qo.lead, qo.picked, qo.message) as hay, qo.created_at as at
            from quotes qo
          union all
          select b.id::text, b.title,
                 concat_ws(' · ', 'Shoot draft', initcap(b.status), to_char(b.day, day_fmt), b.client),
                 'drafts', concat_ws(' ', b.title, b.client, b.kind, b.place), b.created_at
            from quote_bookings b) qt
   where public.search_hit(qt.hay, terms)
   order by 9, qt.at desc
   limit n;

  -- Booking intake. RLS: owner and partner. booking_intake_private (budgets, contacts) is never read.
  return query
  select 'booking', bi.notion_id, coalesce(nullif(bi.business, ''), nullif(bi.client, ''), 'Booking request'),
         concat_ws(' · ', bi.service, to_char(bi.day, day_fmt), bi.status),
         'booking', null::text, null::uuid, null::uuid,
         public.search_rank(coalesce(bi.business, bi.client), qq)
    from booking_intake bi
   where public.search_hit(concat_ws(' ', bi.client, bi.business, bi.service, bi.location, bi.what_for, bi.status), terms)
   order by 9, bi.submitted_at desc nulls last
   limit n;

  if not owner then return; end if;

  -- Office: decisions waiting, open handoffs and Zuhayr's tasks from the brain snapshot.
  -- RLS: owner only. Decision dollar amounts are not returned.
  return query
  select 'office', o.ref, o.vt, o.sub, 'office', o.sec, null::uuid, null::uuid, public.search_rank(o.vt, qq)
    from (select 'decision:' || (d->>'key') as ref, d->>'text' as vt, 'Decision waiting' as sub, 'decisions' as sec, 1 as ord
            from brain_snapshot bs, jsonb_array_elements(case when jsonb_typeof(bs.data->'decisions') = 'array' then bs.data->'decisions' else '[]' end) d
          union all
          select 'handoff:' || (hd->>'key'), hd->>'title',
                 concat_ws(' · ', 'Handoff', 'to ' || (hd->>'to'), hd->>'status'), 'handoffs', 2
            from brain_snapshot bs, jsonb_array_elements(case when jsonb_typeof(bs.data->'handoffs') = 'array' then bs.data->'handoffs' else '[]' end) hd
          union all
          select 'task:' || (tk->>'key'), tk->>'title', concat_ws(' · ', 'Task', 'due ' || (tk->>'due')), 'today', 3
            from brain_snapshot bs, jsonb_array_elements(case when jsonb_typeof(bs.data->'tasks'->'zuhayr') = 'array' then bs.data->'tasks'->'zuhayr' else '[]' end) tk) o
   where o.vt is not null and public.search_hit(o.vt, terms)
   order by 9, o.ord
   limit n;
end;
$$;

revoke execute on function public.search_all(text, int) from public, anon;
grant execute on function public.search_all(text, int) to authenticated, service_role;

-- ---------------------------------------------------------------- 3. edit_board (0028): helpers once

-- Same query as 0028; is_lead(), my_person_id() and is_owner() are sub-selects, asked once.
create or replace function public.edit_board(days int default 30)
returns table (id uuid, person_id uuid, editor text, title text, client text, due date, status text,
               revisions int, changes_requested boolean, review_link text, delivery_link text, note text,
               last_note text, est_hours numeric, ticket_id uuid, updated_at timestamptz)
language sql stable security definer set search_path = public as $fn$
  select e.id, e.person_id, split_part(p.name, ' ', 1),
         case when (select public.is_lead()) then e.project else public.public_title(e.project, x.priv, t.kind) end,
         case when (select public.is_lead()) or not x.priv then coalesce(e.client_name, c.name) end,
         e.due, e.status, e.revisions, e.changes_requested, e.review_link, e.mega_link, e.note,
         (select r.note from edit_reviews r where r.edit_id = e.id and r.decision = 'changes' order by r.at desc limit 1),
         t.est_hours, e.ticket_id, e.updated_at
    from edits e
    left join people p on p.id = e.person_id
    left join tickets t on t.id = e.ticket_id
    left join clients c on c.id = t.client_id
    cross join lateral (
      select coalesce(c.private, false)
          or exists (select 1 from clients c2 where c2.private and c2.name = e.client_name)
          or (t.shoot_id is not null and public.shoot_is_private(t.shoot_id)) as priv
    ) x
   where (select public.my_person_id()) is not null
     and (e.person_id = (select public.my_person_id()) or (select public.is_owner()) or public.partner_sees_person(e.person_id))
     and (e.status <> 'Delivered' or e.updated_at > now() - make_interval(days => least(greatest(days, 1), 90)))
   order by e.due nulls last, e.priority, e.created_at;
$fn$;
revoke execute on function public.edit_board(int) from public, anon;
grant execute on function public.edit_board(int) to authenticated, service_role;

-- ---------------------------------------------------------------- 4. jit off on the screen reads

-- Every read RPC the app's screens call (src/lib/net.ts READ_RPC plus the Home / Office calls).
-- A name that isn't there (yet) is skipped. Every overload gets it. Safe to run twice.
do $$
declare
  f regprocedure;
begin
  for f in
    select p.oid::regprocedure from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname = any (array[
         'agent_feed', 'agent_queues', 'assign_menu', 'assign_picker', 'autopilot_page', 'board_receipts', 'cockpit_panel',
         'cockpit_view', 'command_center', 'crew_flow', 'crew_reminders_panel', 'crew_workload', 'edit_board', 'edit_folders',
         'gear_desk', 'gear_shoots', 'home_briefs', 'home_dashboard', 'home_frame', 'hub_counts', 'job_brief', 'nav_badges',
         'onboarding_asks', 'pipeline_board', 'pipeline_deal', 'pipeline_stuck', 'remote_panel', 'research_stats', 'sales_desk',
         'sales_due', 'schedule_extras', 'schedule_lanes', 'schedule_shoots', 'search_all', 'stage_tags_page', 'stats_board',
         'team_board', 'team_cards', 'team_person_shoots', 'team_schedule', 'team_week', 'ticket_briefs', 'ticket_links',
         'tm_list', 'who_is_free'])
  loop
    execute format('alter function %s set jit = off', f);
  end loop;
end $$;
