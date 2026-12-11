-- 0034_command_center.sql — Command in Slate: the data behind Zuhayr's command view.
--
--   * leads_mirror: read-only mirror of the Notion Leads database, filled by the 5-minute
--     notion-sync (supabase/functions/_shared/leads.ts). Only the fields Command uses (no email,
--     phone, contact or notes), and only leads Command shows: live deals, the warm pipeline and
--     stage 4+. OWNER ONLY: it holds job values and pay status. The partner never reads it,
--     not even with settings.partner_money on (this is Zuhayr's command view).
--   * deal_paid_marks: Zuhayr's "Got it" on a deal (money landed). brain-sync copies them to
--     the brain (.tools/state/crewhub-paygot.json); Deal Desk marks the Notion page paid on its
--     next run. A mark whose lead's Pay status has moved on is cleared by tidy_paid_marks().
--     OWNER ONLY, audited. Written only through cc_deal_paid().
--   * office_todos: Zuhayr's personal to-dos added in Command (You). Ticks live in
--     office_task_done (0025) under key 'todo:<id>'. brain-sync copies them to the brain
--     (.tools/state/crewhub-todos.json). OWNER ONLY. Written only through cc_personal_todo().
--   * command_center(): ONE owner-only call that returns the whole Command payload as jsonb
--     (shapes in src/lib/command-types.ts). Everyone else gets null: crew, the partner (with or
--     without partner_money), unlinked logins and service_role. anon can't call it. Reuses
--     schedule_lanes() (0029, calendar and clashes), crew_workload() (0009, crew load and next
--     shoot), the brain snapshot (0025) and office_answers / office_task_done (0025).
--   * cc_decide(), cc_task_done(), cc_deal_paid(), cc_personal_todo(): the four owner-only
--     writes. They only touch Supabase rows; brain-sync and Deal Desk carry them on. Nothing in
--     the browser calls Notion or GitHub.
--
-- Safe to run twice. Staging first; supabase/tests/rls.sql must print RLS OK.

-- ---------------------------------------------------------------- leads_mirror

create table if not exists public.leads_mirror (
  notion_id      text primary key,
  business       text not null,
  stage          numeric,                 -- heat 0-12
  status         text,                    -- New / Contacted / Meeting booked / Proposal sent / Won / Lost
  warm           boolean not null default false,  -- the "Warm leads" view filters on it
  job_value      numeric,
  source         text,
  next_follow_up date,
  url            text,
  deal_stage     text,                    -- Deal Desk: Warm ... Booked / Delivered / Closed-out / Lost
  owner_chat     text,
  deal_date      date,
  crew           text,
  next_move      text,
  move_due       date,
  pay_status     text,
  deposit        numeric,
  pay_due        date,
  collected      numeric,
  paid_on        date,
  edited_at      timestamptz,
  synced_at      timestamptz not null default now()
);
create index if not exists leads_mirror_deal_idx on public.leads_mirror (deal_stage) where deal_stage is not null;
create index if not exists leads_mirror_synced_idx on public.leads_mirror (synced_at);

alter table public.leads_mirror enable row level security;
revoke all on public.leads_mirror from anon, authenticated;
grant select on public.leads_mirror to authenticated;
grant select, insert, update, delete on public.leads_mirror to service_role;
-- No audit trigger: a mirror rewritten every 5 minutes; Notion keeps the history.

drop policy if exists leads_mirror_owner_read on public.leads_mirror;
create policy leads_mirror_owner_read on public.leads_mirror
  for select to authenticated using (public.is_owner());

-- ---------------------------------------------------------------- deal_paid_marks

create table if not exists public.deal_paid_marks (
  lead_id    text primary key check (length(lead_id) between 1 and 64),  -- Notion page id
  deal       text,
  pay_status text,                      -- the Pay status when Zuhayr tapped (cleared once it changes)
  amount     numeric,
  url        text,
  marked_at  timestamptz not null default now(),
  marked_by  uuid references public.people (id) on delete set null default public.my_person_id()
);

drop trigger if exists audit_deal_paid_marks on public.deal_paid_marks;
create trigger audit_deal_paid_marks after insert or update or delete on public.deal_paid_marks
  for each row execute function public.audit_row();

alter table public.deal_paid_marks enable row level security;
revoke all on public.deal_paid_marks from anon, authenticated;
grant select on public.deal_paid_marks to authenticated;
grant select, insert, update, delete on public.deal_paid_marks to service_role;

drop policy if exists deal_paid_marks_owner_read on public.deal_paid_marks;
create policy deal_paid_marks_owner_read on public.deal_paid_marks
  for select to authenticated using (public.is_owner());

-- ---------------------------------------------------------------- office_todos

create table if not exists public.office_todos (
  id         uuid primary key default gen_random_uuid(),
  title      text not null check (length(trim(title)) between 1 and 140),
  created_at timestamptz not null default now(),
  created_by uuid references public.people (id) on delete set null default public.my_person_id()
);

alter table public.office_todos enable row level security;
revoke all on public.office_todos from anon, authenticated;
grant select on public.office_todos to authenticated;
grant select, insert, update, delete on public.office_todos to service_role;

drop policy if exists office_todos_owner_read on public.office_todos;
create policy office_todos_owner_read on public.office_todos
  for select to authenticated using (public.is_owner());

-- ---------------------------------------------------------------- helpers

-- A jsonb value as a list ('[]' when it's missing or not a list). Snapshot reads use it so an
-- old or half-built snapshot can't break the call.
create or replace function public.cc_list(j jsonb) returns jsonb
language sql immutable as $$ select case when jsonb_typeof(j) = 'array' then j else '[]'::jsonb end $$;

-- What "Got it" would confirm for a lead, by Pay status: deposit, the balance, or the job.
create or replace function public.cc_owed(pay_status text, deposit numeric, job_value numeric, collected numeric) returns numeric
language sql immutable as $$
  select case when coalesce(pay_status, '') !~ '(due|overdue)$' then 0
              when pay_status like 'Deposit%' then coalesce(deposit, 0)
              when pay_status like 'Balance%' then greatest(0, coalesce(job_value, 0) - coalesce(collected, 0))
              else coalesce(job_value, 0) end;
$$;

-- Deal Desk stage → the board's four groups.
create or replace function public.cc_deal_group(stage text) returns text
language sql immutable as $$
  select case when stage = 'Warm' then 'Warm'
              when stage in ('Yes', 'Approved', 'Signed', 'Deposit') then 'Closing'
              when stage in ('Booked', 'Delivered') then 'Booked'
              else 'Quoted' end;
$$;

revoke execute on function public.cc_list(jsonb), public.cc_owed(text, numeric, numeric, numeric), public.cc_deal_group(text) from public, anon;
grant execute on function public.cc_list(jsonb), public.cc_owed(text, numeric, numeric, numeric), public.cc_deal_group(text) to authenticated, service_role;

-- Clears "Got it" marks once Deal Desk has moved the lead's Pay status on (or the lead is gone
-- from the mirror). Called by the notion-sync after the Leads step. Server only.
create or replace function public.tidy_paid_marks() returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  delete from deal_paid_marks m
   where not exists (select 1 from leads_mirror l where l.notion_id = m.lead_id
                       and l.pay_status is not distinct from m.pay_status);
  get diagnostics n = row_count;
  return n;
end;
$$;
revoke execute on function public.tidy_paid_marks() from public, anon, authenticated;
grant execute on function public.tidy_paid_marks() to service_role;

-- ---------------------------------------------------------------- the four writes (owner only)

-- Answer a decision (or put it back to waiting with choice null). The answer goes to
-- office_answers, so brain-sync writes the handoff to the Chief of Staff (same path as Office).
create or replace function public.cc_decide(id text, choice text, note text default '')
returns void
language plpgsql security definer set search_path = public as $$
declare
  q text;
  a text;
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  if coalesce(trim(cc_decide.id), '') = '' or length(cc_decide.id) > 200 then raise exception 'BAD_ID' using errcode = 'P0001'; end if;
  if choice is null or trim(choice) = '' then
    delete from office_answers where decision_key = cc_decide.id;
    return;
  end if;
  a := case when choice = 'Other' then trim(coalesce(note, ''))
            else trim(choice) || coalesce(' — ' || nullif(trim(coalesce(note, '')), ''), '') end;
  if a = '' then raise exception 'EMPTY_ANSWER' using errcode = 'P0001'; end if;
  select d ->> 'text' into q
    from brain_snapshot s, jsonb_array_elements(public.cc_list(s.data -> 'decisions')) d
   where s.id = 1 and d ->> 'key' = cc_decide.id limit 1;
  insert into office_answers (decision_key, decision, answer, answered_at)
  values (cc_decide.id, left(coalesce(q, cc_decide.id), 500), left(a, 2000), now())
  on conflict (decision_key) do update
    set decision = excluded.decision, answer = excluded.answer, answered_at = now();
end;
$$;

-- Tick or untick one of Zuhayr's tasks (snapshot tasks or a personal to-do 'todo:<id>').
create or replace function public.cc_task_done(id text, done boolean)
returns void
language plpgsql security definer set search_path = public as $$
declare t text;
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  if coalesce(trim(cc_task_done.id), '') = '' or length(cc_task_done.id) > 200 then raise exception 'BAD_ID' using errcode = 'P0001'; end if;
  if cc_task_done.id like 'todo:%' then
    select o.title into t from office_todos o where o.id::text = substr(cc_task_done.id, 6);
    if t is null then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
  else
    select x ->> 'title' into t
      from brain_snapshot s, jsonb_array_elements(public.cc_list(s.data -> 'tasks' -> 'zuhayr')) x
     where s.id = 1 and x ->> 'key' = cc_task_done.id limit 1;
  end if;
  insert into office_task_done (task_key, title, done, done_at)
  values (cc_task_done.id, left(coalesce(t, cc_task_done.id), 300), coalesce(cc_task_done.done, true), now())
  on conflict (task_key) do update set title = excluded.title, done = excluded.done, done_at = now();
end;
$$;

-- "Got it": the money for this deal landed. Refused when nothing is open on it.
create or replace function public.cc_deal_paid(lead_id text)
returns void
language plpgsql security definer set search_path = public as $$
declare
  l leads_mirror%rowtype;
  owed numeric;
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  select * into l from leads_mirror where notion_id = cc_deal_paid.lead_id;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
  owed := public.cc_owed(l.pay_status, l.deposit, l.job_value, l.collected);
  if owed <= 0 then raise exception 'NOTHING_OWED' using errcode = 'P0001'; end if;
  insert into deal_paid_marks (lead_id, deal, pay_status, amount, url, marked_at)
  values (l.notion_id, l.business, l.pay_status, owed, l.url, now())
  on conflict on constraint deal_paid_marks_pkey do update
    set deal = excluded.deal, pay_status = excluded.pay_status, amount = excluded.amount, url = excluded.url, marked_at = now();
end;
$$;

-- Add a personal to-do. Returns its task key ('todo:<id>').
create or replace function public.cc_personal_todo(text text)
returns text
language plpgsql security definer set search_path = public as $$
declare nid uuid;
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  if coalesce(trim(text), '') = '' then raise exception 'EMPTY' using errcode = 'P0001'; end if;
  insert into office_todos (title) values (left(trim(text), 140)) returning id into nid;
  return 'todo:' || nid;
end;
$$;

revoke execute on function public.cc_decide(text, text, text), public.cc_task_done(text, boolean),
  public.cc_deal_paid(text), public.cc_personal_todo(text) from public, anon;
grant execute on function public.cc_decide(text, text, text), public.cc_task_done(text, boolean),
  public.cc_deal_paid(text), public.cc_personal_todo(text) to authenticated, service_role;

-- ---------------------------------------------------------------- command_center()

create or replace function public.command_center()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  d0 date := public.central_today();
  wk date := public.central_today() - (extract(isodow from public.central_today())::int - 1); -- Monday
  m0 date := date_trunc('month', public.central_today())::date;
  snap jsonb;
  cc jsonb;
  synced timestamptz;
  out jsonb;
  dec jsonb;   -- decisions still waiting
  cal jsonb;   -- schedule_lanes rows, this month and next
  lift text[] := array['Upper', 'Lower', 'Rest'];
  n int;
begin
  -- Owner only. The partner gets nothing here even with partner_money on.
  if not public.is_owner() then return null; end if;

  select s.data, s.synced_at into snap, synced from brain_snapshot s where s.id = 1;
  snap := coalesce(snap, '{}'::jsonb);
  cc := coalesce(snap -> 'cc', '{}'::jsonb);

  dec := coalesce((select jsonb_agg(d order by case when (d ->> 'rank') ~ '^[0-9.]+$' then (d ->> 'rank')::numeric end nulls last)
                     from jsonb_array_elements(public.cc_list(snap -> 'decisions')) d
                    where not exists (select 1 from office_answers a where a.decision_key = d ->> 'key')), '[]'::jsonb);

  cal := coalesce((select jsonb_agg(jsonb_build_object(
            'shoot_id', l.shoot_id, 'person_id', l.person_id, 'name', l.name, 'color', l.color, 'day', l.day,
            'start_time', l.start_time, 'end_time', l.end_time, 'title', l.title, 'kind', l.kind, 'place', l.place,
            'status', l.status, 'est_hours', l.est_hours, 'clash', l.clash) order by l.day, l.starts_at nulls last, l.name)
          from public.schedule_lanes(m0, (m0 + interval '2 months')::date - 1) l), '[]'::jsonb);

  -- ------------------------------------------------------------ Sales: leads mirror
  -- pipeline = the Notion "Warm leads" view (Warm ticked, not Lost or Won).
  with pipe as (
    select * from leads_mirror where warm and coalesce(status, '') not in ('Lost', 'Won')
  ),
  cur as (  -- the old page's "current leads" query
    select l.*,
           case when l.status = 'Won' or l.stage >= 12 then 'Closed' when l.stage >= 9 then 'Hot'
                when l.stage >= 6 then 'Warm' else 'Cold' end as phase
      from leads_mirror l
     where coalesce(l.status, '') <> 'Lost' and coalesce(l.stage, 0) > 0
       and (l.stage >= 6 or (l.stage >= 4 and l.next_follow_up <= d0 + 7))
  ),
  live as (
    select l.*, public.cc_deal_group(l.deal_stage) as grp,
           public.cc_owed(l.pay_status, l.deposit, l.job_value, l.collected) as owed,
           (select m.marked_at from deal_paid_marks m where m.lead_id = l.notion_id
               and m.pay_status is not distinct from l.pay_status) as got_it
      from leads_mirror l
     where l.deal_stage is not null and l.deal_stage not in ('Lost', 'Closed-out')
  )
  select jsonb_build_object(
    'pipe_warm', (select count(*) from pipe),
    'pipe_overdue', (select count(*) from pipe where next_follow_up < d0),
    'quotes', jsonb_build_object('value', (select coalesce(sum(job_value), 0) from pipe where status = 'Proposal sent'),
                                 'count', (select count(*) from pipe where status = 'Proposal sent')),
    'leads', coalesce((select jsonb_agg(jsonb_build_object('id', c.notion_id, 'lead', c.business, 'stage', coalesce(c.stage, 0),
                         'phase', c.phase, 'status', c.status, 'value', coalesce(c.job_value, 0), 'source', c.source,
                         'follow_up', c.next_follow_up, 'url', c.url,
                         'overdue', c.next_follow_up < d0 and c.phase <> 'Closed')
                         order by c.stage desc nulls last, c.next_follow_up nulls last)
                       from (select * from cur order by stage desc nulls last, next_follow_up nulls last limit 100) c), '[]'::jsonb),
    'ldphase', (select jsonb_agg(jsonb_build_object('phase', p.ph, 'leads', (select count(*) from cur where cur.phase = p.ph),
                  'value', (select coalesce(sum(job_value), 0) from cur where cur.phase = p.ph)) order by p.i)
                  from unnest(array['Cold', 'Warm', 'Hot', 'Closed']) with ordinality as p(ph, i)),
    'heat', (select jsonb_agg(jsonb_build_object('stage', h.s, 'name', h.nm,
               'leads', (select count(*) from pipe where pipe.stage = h.s),
               'value', (select coalesce(sum(job_value), 0) from pipe where pipe.stage = h.s)) order by h.s)
               from (values (6, 'Replied'), (7, 'Interested'), (8, 'Wants call'), (9, 'Call booked'), (10, 'Proposal'), (11, 'Agreed')) as h(s, nm)),
    'sources', coalesce((select jsonb_agg(jsonb_build_object('source', x.src, 'leads', x.n) order by x.n desc, x.src)
                          from (select coalesce(source, 'Unknown') as src, count(*) as n from pipe group by 1 order by 2 desc, 1 limit 8) x), '[]'::jsonb),
    'hot', coalesce((select jsonb_agg(jsonb_build_object('id', x.notion_id, 'lead', x.business, 'value', coalesce(x.job_value, 0),
                      'source', x.source, 'follow_up', x.next_follow_up, 'overdue', coalesce(x.next_follow_up < d0, false), 'url', x.url)
                      order by x.job_value desc nulls last, x.next_follow_up nulls last)
                      from (select * from pipe where status = 'Proposal sent' order by job_value desc nulls last, next_follow_up nulls last limit 12) x), '[]'::jsonb),
    'deals', coalesce((select jsonb_agg(jsonb_build_object('id', v.notion_id, 'deal', v.business, 'stage', v.deal_stage, 'group', v.grp,
                        'owner', v.owner_chat, 'value', coalesce(v.job_value, 0), 'date', v.deal_date, 'crew', v.crew,
                        'move', v.next_move, 'due', v.move_due, 'url', v.url, 'pay_status', v.pay_status,
                        'deposit', coalesce(v.deposit, 0), 'pay_due', v.pay_due, 'collected', coalesce(v.collected, 0),
                        'paid_on', v.paid_on, 'owed', v.owed,
                        'pay_late', coalesce(v.pay_status, '') like '%overdue' or (v.owed > 0 and v.pay_due < d0),
                        'got_it', v.got_it)
                        order by v.move_due nulls last, v.job_value desc nulls last) from live v), '[]'::jsonb),
    'dealmoney', jsonb_build_object(
      'open', (select count(*) from live where coalesce(pay_status, '') ~ '(due|overdue)$'),
      'open_value', (select coalesce(sum(owed), 0) from live),
      'overdue', (select count(*) from live where coalesce(pay_status, '') ~ '(due|overdue)$'
                    and (pay_status like '%overdue' or pay_due < d0)),
      'collected_week', (select coalesce(sum(collected), 0) from live where paid_on >= wk),
      'groups', (select jsonb_agg(jsonb_build_object('group', g.grp, 'deals', (select count(*) from live where live.grp = g.grp),
                   'value', (select coalesce(sum(job_value), 0) from live where live.grp = g.grp)) order by g.i)
                   from unnest(array['Warm', 'Quoted', 'Closing', 'Booked']) with ordinality as g(grp, i))),
    -- Revenue on the calendar by deal date: Booked / Delivered = confirmed, other live stages
    -- except Warm = quoted. (Shoot prices aren't stored in Slate; see the PR.)
    'ahead', (select jsonb_agg(jsonb_build_object('week', w.mon,
                'confirmed', (select coalesce(sum(job_value), 0) from live where grp = 'Booked' and deal_date >= w.mon and deal_date < w.mon + 7),
                'quoted', (select coalesce(sum(job_value), 0) from live where grp in ('Quoted', 'Closing') and deal_date >= w.mon and deal_date < w.mon + 7))
                order by w.mon)
                from (select wk + 7 * i as mon from generate_series(0, 7) i) w),
    'ahead_sum', jsonb_build_object(
      'confirmed', (select coalesce(sum(job_value), 0) from live where grp = 'Booked' and deal_date between d0 and d0 + 55),
      'quoted', (select coalesce(sum(job_value), 0) from live where grp in ('Quoted', 'Closing') and deal_date between d0 and d0 + 55),
      'jobs', (select count(*) from live where grp = 'Booked' and deal_date between d0 and d0 + 55 and job_value > 0))
  ) into out;

  -- ------------------------------------------------------------ Money from the brain
  out := out || jsonb_build_object(
    'mix', jsonb_build_object(
      'now', (select coalesce(sum((r ->> 'monthly_now')::numeric), 0) from jsonb_array_elements(public.cc_list(cc -> 'retainers')) r),
      'jan', (select coalesce(sum((r ->> 'monthly_jan')::numeric), 0) from jsonb_array_elements(public.cc_list(cc -> 'retainers')) r),
      'rows', coalesce((select jsonb_agg(r order by (r ->> 'monthly_now')::numeric desc) from jsonb_array_elements(public.cc_list(cc -> 'retainers')) r), '[]'::jsonb)),
    'channels', jsonb_build_object(
      'day', cc -> 'channels' -> 'day',
      'booked', (select coalesce(sum((c ->> 'booked')::numeric), 0) from jsonb_array_elements(public.cc_list(cc -> 'channels' -> 'rows')) c),
      'bookings', (select coalesce(sum((c ->> 'bookings')::numeric), 0) from jsonb_array_elements(public.cc_list(cc -> 'channels' -> 'rows')) c),
      'rows', public.cc_list(cc -> 'channels' -> 'rows')),
    'saved', coalesce(cc -> 'savings', jsonb_build_object('day', null, 'day_hours', 0, 'day_low', 0, 'day_high', 0, 'month_hours', 0,
               'month_low', 0, 'month_high', 0, 'build_hours', 0, 'build_low', 0, 'build_high', 0, 'work', '[]'::jsonb)));

  -- ------------------------------------------------------------ gauges and alerts
  out := out || jsonb_build_object(
    'gauges', jsonb_build_object(
      'mrr', jsonb_build_object('now', out -> 'mix' -> 'now', 'jan', out -> 'mix' -> 'jan'),
      'retainers', jsonb_build_object(
        'new', (select count(*) from jsonb_array_elements(public.cc_list(cc -> 'retainers')) r
                 where r ->> 'since' >= '2026-12-09' and (r ->> 'monthly_now')::numeric > 0),
        'goal', 4, 'by', '2027-01-08', 'days_left', greatest(0, date '2027-01-08' - d0)),
      'quotes', out -> 'quotes',
      'ahead', out -> 'ahead_sum',
      'followups', jsonb_build_object('overdue', out -> 'pipe_overdue', 'warm', out -> 'pipe_warm'),
      'decisions', jsonb_build_object('count', jsonb_array_length(dec),
        'dollars', (select coalesce(sum((d ->> 'dollars')::numeric), 0) from jsonb_array_elements(dec) d))),
    'alerts', jsonb_build_array(
      jsonb_build_object('key', 'clashes', 'label', 'Crew clashes this week',
        'n', (select count(*) from jsonb_array_elements(cal) c where (c ->> 'clash')::boolean and (c ->> 'day')::date between d0 and d0 + 6)),
      jsonb_build_object('key', 'followups', 'label', 'Follow-ups overdue', 'n', out -> 'pipe_overdue'),
      jsonb_build_object('key', 'nocrew', 'label', 'Shoots this week with no crew',
        'n', (select count(distinct c ->> 'shoot_id') from jsonb_array_elements(cal) c
               where c ->> 'person_id' is null and (c ->> 'day')::date between d0 and d0 + 6)),
      jsonb_build_object('key', 'silent', 'label', 'Chats silent or stopped',
        'n', (select count(*) from jsonb_array_elements(public.cc_list(snap -> 'chats')) c
               where c ->> 'last_at' is null or coalesce(c ->> 'status', '') ~* 'stopped')),
      jsonb_build_object('key', 'handoffs', 'label', 'Handoffs overdue',
        'n', (select count(*) from jsonb_array_elements(public.cc_list(snap -> 'handoffs')) h where (h ->> 'overdue')::boolean))));
  out := out - 'pipe_warm' - 'pipe_overdue' - 'quotes' - 'ahead_sum';

  -- ------------------------------------------------------------ decisions and tasks
  out := out || jsonb_build_object(
    'decisions', coalesce((select jsonb_agg(jsonb_build_object('key', d ->> 'key', 'rank', d -> 'rank', 'text', d ->> 'text',
                            'dollars', coalesce(d -> 'dollars', '0'::jsonb), 'options', public.cc_list(d -> 'options'),
                            'answer_in_chat', coalesce((d ->> 'answer_in_chat')::boolean, false)))
                            from jsonb_array_elements(dec) d), '[]'::jsonb),
    'decided', coalesce((select jsonb_agg(jsonb_build_object('key', a.decision_key, 'text', coalesce(a.decision, a.decision_key),
                          'answer', a.answer, 'answered_at', a.answered_at,
                          'acted', not exists (select 1 from jsonb_array_elements(public.cc_list(snap -> 'decisions')) d
                                                where d ->> 'key' = a.decision_key))
                          order by a.answered_at desc)
                          from (select * from office_answers order by answered_at desc limit 30) a), '[]'::jsonb),
    'tasks', jsonb_build_object(
      'mine', coalesce((select jsonb_agg(t order by (t ->> 'done')::boolean, (t ->> 'pri')::int, t ->> 'due' nulls last) from (
          select jsonb_build_object('key', x ->> 'key', 'title', x ->> 'title', 'detail', x ->> 'detail', 'due', x ->> 'due',
                   'pri', least(3, greatest(1, coalesce((x ->> 'pri')::int, 3))), 'source', coalesce(x ->> 'source', 'Tasks'),
                   'link', x ->> 'link', 'done', coalesce(k.done, false)) as t
            from jsonb_array_elements(public.cc_list(snap -> 'tasks' -> 'zuhayr')) x
            left join office_task_done k on k.task_key = x ->> 'key'
           where not coalesce(k.done, false) or k.done_at > now() - interval '7 days'
          union all
          select jsonb_build_object('key', 'todo:' || o.id, 'title', o.title, 'detail', null, 'due', null, 'pri', 2,
                   'source', 'Personal', 'link', null, 'done', coalesce(k.done, false))
            from office_todos o left join office_task_done k on k.task_key = 'todo:' || o.id
           where not coalesce(k.done, false) or k.done_at > now() - interval '7 days') q), '[]'::jsonb),
      -- Claude's board: the Chief of Staff's task list when it writes one, else open handoffs due.
      'claude', case when jsonb_array_length(public.cc_list(cc -> 'board')) > 0 then cc -> 'board'
                     else coalesce((select jsonb_agg(jsonb_build_object('key', x ->> 'key', 'title', x ->> 'title', 'detail', x ->> 'detail',
                            'owner', coalesce(x ->> 'owner', 'Claude'), 'link', x ->> 'link', 'status', 'todo'))
                            from jsonb_array_elements(public.cc_list(snap -> 'tasks' -> 'claude')) x), '[]'::jsonb) end));

  -- ------------------------------------------------------------ schedule and crew
  out := out || jsonb_build_object(
    'cal', cal,
    'week', coalesce((select jsonb_agg(jsonb_build_object('shoot_id', w.shoot_id, 'day', w.day, 'start_time', w.start_time,
              'title', w.title, 'status', w.status, 'crew', w.crew, 'clash', w.clash, 'no_crew', jsonb_array_length(w.crew) = 0)
              order by w.day, w.t0 nulls last, w.title)
              from (select c ->> 'shoot_id' as shoot_id, (c ->> 'day')::date as day, min(c ->> 'start_time') as start_time,
                           min(c ->> 'title') as title, min(c ->> 'status') as status,
                           public.shoot_start_at((c ->> 'day')::date, min(c ->> 'start_time')) as t0,
                           coalesce(jsonb_agg(jsonb_build_object('person_id', c ->> 'person_id', 'name', c ->> 'name', 'color', c ->> 'color'))
                                      filter (where c ->> 'person_id' is not null), '[]'::jsonb) as crew,
                           bool_or((c ->> 'clash')::boolean) as clash
                      from jsonb_array_elements(cal) c
                     where (c ->> 'day')::date between d0 and d0 + 6
                     group by 1, 2) w), '[]'::jsonb),
    'ahead', out -> 'ahead',
    'load', coalesce((select jsonb_agg(jsonb_build_object('person_id', w.person_id, 'name', w.name, 'color', w.color,
              'booked', w.booked, 'quoted', w.quoted) order by w.booked + w.quoted desc, w.name)
              from public.crew_workload(14) w where w.booked + w.quoted > 0), '[]'::jsonb),
    'crew', coalesce((select jsonb_agg(jsonb_build_object('person_id', p.id, 'name', p.name, 'color', p.color, 'level', p.level,
              'skills', to_jsonb(p.skills), 'next_day', w.next_day, 'next_time', w.next_time,
              'shoots_30d', (select count(distinct s.id) from tickets t join shoots s on s.id = t.shoot_id
                              where t.person_id = p.id and t.part = 'shoot' and t.status in ('grabbed', 'in_progress', 'done')
                                and s.status = 'scheduled' and s.day between d0 and d0 + 30),
              'hours_month', (select coalesce(sum(h.hours), 0) from hours h where h.person_id = p.id and h.date >= m0))
              order by w.next_day nulls last, p.name)
              from people p left join public.crew_workload(60) w on w.person_id = p.id
             where p.active and p.role <> 'owner'), '[]'::jsonb));

  -- ------------------------------------------------------------ team, brain, you
  n := d0 - date '2026-12-10'; -- 2026-12-10 was a Lower day (the old page's anchor)
  out := out || jsonb_build_object(
    'team', public.cc_list(snap -> 'chats'),
    'handoffs', jsonb_build_object(
      'open', jsonb_array_length(public.cc_list(snap -> 'handoffs')),
      'overdue', (select count(*) from jsonb_array_elements(public.cc_list(snap -> 'handoffs')) h where (h ->> 'overdue')::boolean),
      'list', coalesce((select jsonb_agg(jsonb_build_object('key', h ->> 'key', 'title', h ->> 'title', 'to', h ->> 'to', 'from', h ->> 'from',
                         'due', h ->> 'due', 'opened', h ->> 'opened', 'overdue', coalesce((h ->> 'overdue')::boolean, false)))
                         from (select h from jsonb_array_elements(public.cc_list(snap -> 'handoffs')) h limit 60) q), '[]'::jsonb)),
    'brainmap', case when jsonb_typeof(cc -> 'brainmap') = 'object' then cc -> 'brainmap' else 'null'::jsonb end,
    'you', jsonb_build_object(
      'lift', jsonb_build_object('today', lift[((1 + n) % 3 + 3) % 3 + 1], 'tomorrow', lift[((2 + n) % 3 + 3) % 3 + 1]),
      'weather', (select w from jsonb_array_elements(public.cc_list(cc -> 'weather')) w where w ->> 'date' = d0::text limit 1),
      'forecast', coalesce((select jsonb_agg(w order by w ->> 'date') from jsonb_array_elements(public.cc_list(cc -> 'weather')) w
                             where w ->> 'date' >= d0::text), '[]'::jsonb),
      'todos', coalesce((select jsonb_agg(jsonb_build_object('key', 'todo:' || o.id, 'title', o.title, 'done', coalesce(k.done, false))
                           order by coalesce(k.done, false), o.created_at)
                           from office_todos o left join office_task_done k on k.task_key = 'todo:' || o.id
                          where not coalesce(k.done, false) or k.done_at > now() - interval '1 day'), '[]'::jsonb)),
    'at', jsonb_build_object('now', now(), 'brain', synced,
            'leads', (select x.last_synced from sync_state x where x.source = 'notion_leads')));

  return out;
end;
$$;

revoke execute on function public.command_center() from public, anon;
grant execute on function public.command_center() to authenticated, service_role;
