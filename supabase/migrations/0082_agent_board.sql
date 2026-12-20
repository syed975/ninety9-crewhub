-- 0082_agent_board.sql — F70: the Agents board (Remote → Agents). Answers four questions per agent:
-- what we did (wins), what happened (timeline), how far along (progress + queue) and what it's worth.
--
--   * Agents write Inbox/Slate/agent-<slug>-<YYYYMMDD-HHMMSS>.json to the brain while they run
--     (brain Rules.md "Progress while you run"):
--       {"at","agent","run","state":"running|waiting|done|failed|idle","step","progress":{"done","total"},
--        "wins":[{"kind","count","label"}],"needs","next_run","error"}
--     The light Remote sync (scripts/brain-sync-core.mjs remoteOnce) reads them and calls
--     agent_progress_import(rows) (server only), then moves the files to done/ like every feed file.
--   * agent_runs: one row per agent + run (latest state, step, progress, needs, error, a short log of
--     every file for the timeline). agent_wins: one row per win per file. Both idempotent: a file
--     imported twice changes nothing (runs keep the newest file; wins are unique on agent, run, at,
--     kind, label). agent_status (0065) is kept in step so Health and the old code keep working.
--   * Money never lands here: $ amounts are stripped from step, needs, error and win labels.
--   * "needs" also opens one agent ask (agent_reports task, src_key progress:<run>) so it shows in
--     Needs you, the one place asks are answered. The board only counts them and links there. A
--     later file of the same run with no needs closes it.
--   * agent_board(): the board in one call (owner + partner; crew and anon null). Value (leads found,
--     replied, meetings, deals won from st_deals(), 0069) per agent for this week / month / all time;
--     $ booked / collected only for the owner (partner with partner_money).
--     agent_detail(agent): the timeline, wins and 7-day chart for one agent. agent_board_line():
--     "3 running · 1 needs you · 1 failed" for Home's Remote strip.
--   * Live: pg_cron every 5 minutes, 7 AM–midnight Central, prod only, dispatches the light Remote
--     sync (remote-fire ?sync=light; a public-repo Action, free). Realtime on agent_runs / agent_wins.
--   * Stuck: a run still 'running' with no file for 45 minutes. Shown as Stuck on the board and red in
--     Health → Agents (health_inputs agents[].stuck).
--   * Prune (pg_cron daily 3:40 AM Central): wins older than 90 days, runs older than 30.
--   * Module row 'agents' for the partner only (Zuhayr has it inside Remote → Agents).
-- New tables: owner + partner read, crew never, only the server writes. Safe to run twice.
-- Staging first; supabase/tests/rls.sql section 82 must print RLS OK.

-- ---------------------------------------------------------------- tables

create table if not exists public.agent_runs (
  agent_id   uuid not null references public.sales_agents (id) on delete cascade,
  run        text not null check (length(run) between 1 and 80),
  state      text not null check (state in ('running', 'waiting', 'done', 'failed', 'idle')),
  step       text check (step is null or length(step) <= 200),
  done       int check (done is null or done between 0 and 100000),
  total      int check (total is null or total between 0 and 100000),
  needs      text check (needs is null or length(needs) <= 300),
  error      text check (error is null or length(error) <= 300),
  started_at timestamptz not null,
  updated_at timestamptz not null,
  next_run   timestamptz,
  -- One entry per file, oldest first, at most 40: {"at","state","step","needs","error","done","total"}
  log        jsonb not null default '[]'::jsonb check (jsonb_typeof(log) = 'array' and length(log::text) <= 20000),
  primary key (agent_id, run)
);
create index if not exists agent_runs_recent_idx on public.agent_runs (updated_at desc);
create index if not exists agent_runs_agent_idx on public.agent_runs (agent_id, updated_at desc);

create table if not exists public.agent_wins (
  id       uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.sales_agents (id) on delete cascade,
  run      text not null check (length(run) between 1 and 80),
  kind     text not null check (kind in ('email_sent', 'lead_found', 'reply', 'meeting_booked', 'deal_won', 'followup', 'post', 'research', 'other')),
  count    int not null default 1 check (count between 1 and 1000),
  label    text not null default '' check (length(label) <= 200),
  at       timestamptz not null,
  unique (agent_id, run, at, kind, label)
);
create index if not exists agent_wins_at_idx on public.agent_wins (at desc);
create index if not exists agent_wins_agent_idx on public.agent_wins (agent_id, at desc);
-- No audit triggers: rewritten every few minutes by the sync; the brain keeps the files.

alter table public.agent_runs enable row level security;
alter table public.agent_wins enable row level security;
revoke all on public.agent_runs, public.agent_wins from public, anon, authenticated;
grant select on public.agent_runs, public.agent_wins to authenticated;
grant select, insert, update, delete on public.agent_runs, public.agent_wins to service_role;
drop policy if exists agent_runs_lead_read on public.agent_runs;
create policy agent_runs_lead_read on public.agent_runs for select to authenticated using (public.is_owner() or public.is_partner());
drop policy if exists agent_wins_lead_read on public.agent_wins;
create policy agent_wins_lead_read on public.agent_wins for select to authenticated using (public.is_owner() or public.is_partner());
-- No insert / update / delete policy for authenticated: only the service role writes.

-- Live board: Realtime delivers changes (RLS applies: owner and partner only).
do $$
declare t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['agent_runs', 'agent_wins'] loop
      if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end;
$$;

-- ---------------------------------------------------------------- helpers

-- $ amounts (and "300 dollars" / "300 USD") out of a line; spaces tidied. null when nothing is left.
create or replace function public.agent_nomoney(t text) returns text
language sql immutable as $$
  select nullif(trim(regexp_replace(regexp_replace(
           regexp_replace(coalesce(t, ''), '\(?\$\s?[0-9][0-9,]*(\.[0-9]+)?\s?[kKmM]?\)?', '', 'g'),
           '\m[0-9][0-9,]*(\.[0-9]+)?\s?(dollars|usd)\M', '', 'gi'),
         '\s{2,}', ' ', 'g')), '')
$$;

-- An agent by its name in the file: a cockpit key / label / name (remote_agent_id), any sales agent
-- by name, or its slug ("email-manager"). null for anyone else (the file is skipped).
create or replace function public.agent_progress_agent(n text) returns uuid
language sql stable security definer set search_path = public as $$
  select coalesce(public.remote_agent_id(n),
    (select a.id from sales_agents a
      where regexp_replace(lower(a.name), '[^a-z0-9]+', '-', 'g') = trim(both '-' from regexp_replace(lower(trim(coalesce(n, ''))), '[^a-z0-9]+', '-', 'g'))
      order by a.active desc, a.sort limit 1))
$$;

revoke execute on function public.agent_nomoney(text) from public, anon;
grant execute on function public.agent_nomoney(text) to authenticated, service_role;
revoke execute on function public.agent_progress_agent(text) from public, anon, authenticated;
grant execute on function public.agent_progress_agent(text) to service_role;

-- ---------------------------------------------------------------- import (server only)

-- rows: the parsed files (scripts/brain-agents.mjs agentRows), at most 200 per call.
-- Returns {"runs": n, "wins": n, "skipped": n, "unknown": [names]}.
create or replace function public.agent_progress_import(rows jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  x jsonb; w jsonb;
  aid uuid; ts timestamptz; nr timestamptz;
  v_run text; st text; v_step text; v_needs text; v_err text; d int; tt int;
  r agent_runs%rowtype;
  ev jsonb; lg jsonb;
  n_runs int := 0; n_wins int := 0; n_skip int := 0; n int;
  unknown text[] := '{}';
  k text; c int; lbl text;
begin
  if jsonb_typeof(rows) <> 'array' then return jsonb_build_object('runs', 0, 'wins', 0, 'skipped', 0, 'unknown', '[]'::jsonb); end if;
  for x in select e from jsonb_array_elements(rows) with ordinality a(e, i) where i <= 200 loop
    if jsonb_typeof(x) <> 'object' then n_skip := n_skip + 1; continue; end if;
    aid := public.agent_progress_agent(x ->> 'agent');
    if aid is null then
      n_skip := n_skip + 1;
      if nullif(trim(coalesce(x ->> 'agent', '')), '') is not null and cardinality(unknown) < 20 then
        unknown := array(select distinct u from unnest(unknown || left(trim(x ->> 'agent'), 60)) u);
      end if;
      continue;
    end if;
    st := lower(trim(coalesce(x ->> 'state', '')));
    if st not in ('running', 'waiting', 'done', 'failed', 'idle') then n_skip := n_skip + 1; continue; end if;
    begin ts := (x ->> 'at')::timestamptz; exception when others then ts := null; end;
    if ts is null or ts < now() - interval '30 days' then n_skip := n_skip + 1; continue; end if;
    ts := least(ts, now());
    v_run := left(nullif(trim(coalesce(x ->> 'run', '')), ''), 80);
    if v_run is null then v_run := 'day-' || to_char(ts at time zone 'America/Chicago', 'YYYYMMDD'); end if;
    v_step := left(public.agent_nomoney(x ->> 'step'), 200);
    v_needs := left(public.agent_nomoney(x ->> 'needs'), 300);
    v_err := case when st = 'failed' then left(public.agent_nomoney(x ->> 'error'), 300) end;
    d := null; tt := null;
    begin
      if (x -> 'progress' ->> 'total') ~ '^\d{1,5}$' then tt := (x -> 'progress' ->> 'total')::int; end if;
      if (x -> 'progress' ->> 'done') ~ '^\d{1,5}$' then d := (x -> 'progress' ->> 'done')::int; end if;
    exception when others then d := null; tt := null;
    end;
    if tt is not null and d is not null and d > tt then d := tt; end if;
    if tt = 0 then tt := null; d := null; end if;
    nr := case when (x ->> 'next_run') ~ '^\d{4}-\d{2}-\d{2}T' then (x ->> 'next_run')::timestamptz end;
    ev := jsonb_strip_nulls(jsonb_build_object('at', ts, 'state', st, 'step', v_step, 'needs', v_needs, 'error', v_err, 'done', d, 'total', tt));

    select * into r from agent_runs where agent_id = aid and run = v_run for update;
    if not found then
      insert into agent_runs (agent_id, run, state, step, done, total, needs, error, started_at, updated_at, next_run, log)
      values (aid, v_run, st, v_step, d, tt, v_needs, v_err, ts, ts, nr, jsonb_build_array(ev));
      n_runs := n_runs + 1;
    elsif not exists (select 1 from jsonb_array_elements(r.log) e where (e ->> 'at')::timestamptz = ts) then
      -- A new file of a known run: newest one wins the state; the log keeps every file in time order.
      lg := (select coalesce(jsonb_agg(e order by (e ->> 'at')::timestamptz), '[]'::jsonb)
               from (select e from jsonb_array_elements(r.log || jsonb_build_array(ev)) e
                      order by (e ->> 'at')::timestamptz desc limit 40) q);
      if ts >= r.updated_at then
        update agent_runs set state = st, step = v_step, done = d, total = tt, needs = v_needs, error = v_err,
                              updated_at = ts, next_run = nr, log = lg, started_at = least(started_at, ts)
         where agent_id = aid and run = v_run;
      else
        update agent_runs set log = lg, started_at = least(started_at, ts) where agent_id = aid and run = v_run;
      end if;
      n_runs := n_runs + 1;
    end if;

    -- Wins of this file (only what this step achieved).
    if jsonb_typeof(x -> 'wins') = 'array' then
      for w in select e from jsonb_array_elements(x -> 'wins') with ordinality b(e, j) where j <= 20 loop
        if jsonb_typeof(w) <> 'object' then continue; end if;
        k := lower(trim(coalesce(w ->> 'kind', '')));
        if k not in ('email_sent', 'lead_found', 'reply', 'meeting_booked', 'deal_won', 'followup', 'post', 'research') then k := 'other'; end if;
        c := case when (w ->> 'count') ~ '^\d{1,4}$' then least(1000, greatest(1, (w ->> 'count')::int)) else 1 end;
        lbl := coalesce(left(public.agent_nomoney(w ->> 'label'), 200), '');
        insert into agent_wins (agent_id, run, kind, count, label, at) values (aid, v_run, k, c, lbl, ts)
        on conflict (agent_id, run, at, kind, label) do nothing;
        get diagnostics n = row_count;
        n_wins := n_wins + n;
      end loop;
    end if;

    -- The ask goes to Needs you (one place). A later file of the run without needs closes it.
    if v_needs is not null then
      insert into agent_reports (agent_id, kind, title, src_key, state, at, data)
      values (aid, 'task', left(v_needs, 200), 'progress:' || v_run, 'open', ts, jsonb_build_object('run', v_run, 'from', 'agent progress'))
      on conflict (agent_id, src_key) do update set title = excluded.title, at = greatest(agent_reports.at, excluded.at), updated_at = now()
       where agent_reports.state = 'open';
    elsif st in ('running', 'done', 'failed', 'idle') then
      update agent_reports set state = 'done', decided_at = now(), updated_at = now()
       where agent_id = aid and src_key = 'progress:' || v_run and state = 'open' and at < ts;
    end if;

    -- agent_status in step (Health, Remote): newer files only; a paused agent stays paused.
    insert into agent_status (agent_id, state, last_run, next_run, last_result, at)
    values (aid, case st when 'failed' then 'failed' when 'running' then 'running' when 'waiting' then 'running' else 'idle' end,
            (select started_at from agent_runs where agent_id = aid and run = v_run), nr,
            left(coalesce(v_err, v_step), 300), ts)
    on conflict (agent_id) do update set
      state = case when agent_status.state = 'paused' then 'paused' else excluded.state end,
      last_run = greatest(agent_status.last_run, excluded.last_run),
      next_run = coalesce(excluded.next_run, agent_status.next_run),
      last_result = coalesce(excluded.last_result, agent_status.last_result),
      at = excluded.at
     where agent_status.at <= excluded.at;
    update sales_agents set last_report_at = ts where id = aid and (last_report_at is null or last_report_at < ts);
  end loop;
  return jsonb_build_object('runs', n_runs, 'wins', n_wins, 'skipped', n_skip, 'unknown', to_jsonb(unknown));
end;
$$;
revoke execute on function public.agent_progress_import(jsonb) from public, anon, authenticated;
grant execute on function public.agent_progress_import(jsonb) to service_role;

-- ---------------------------------------------------------------- reads

-- The agents on the board: the cockpit's eight, the Booking Scanner, and any agent that reported a
-- run in the last 30 days. key / label as the cockpit shows them.
create or replace function public.agent_board_agents()
returns table (id uuid, key text, label text, name text, sort int)
language sql stable security definer set search_path = public as $$
  select a.id, coalesce(k.key, regexp_replace(lower(a.name), '[^a-z0-9]+', '-', 'g')), coalesce(k.label, a.name), a.name,
         coalesce(k.sort, 100 + a.sort)
    from sales_agents a
    left join public.remote_agent_keys() k on lower(k.name) = lower(a.name)
   where (k.key is not null and a.active) or (a.name = 'Booking Scanner' and a.active)
      or exists (select 1 from agent_runs r where r.agent_id = a.id and r.updated_at > now() - interval '30 days')
$$;
revoke execute on function public.agent_board_agents() from public, anon, authenticated;
grant execute on function public.agent_board_agents() to service_role;

-- Value per agent: leads found → replied → meetings → deals won (counts), $ booked / collected, for
-- this week (from w0), this month (from m0) and all time, in one pass over st_deals(). Attribution as
-- Stats (0069): the agent that reported the lead, else the lead's owner chat. Found / replied /
-- meetings count leads that came in during the window; won / booked count deals won in it; collected
-- counts payments in it. Server only; agent_board() decides who sees the $ keys.
create or replace function public.agent_value(w0 timestamptz, m0 timestamptz)
returns table (agent text, win text, found bigint, replied bigint, meetings bigint, won bigint, booked numeric, collected numeric)
language sql stable security definer set search_path = public set jit = off as $$
  with d as (
    select lower(x.agent) as agent, x.came_at, x.replied, x.won, x.won_at, x.value, x.collected,
           (x.paid_on::timestamp at time zone 'America/Chicago') as paid_at,
           x.quoted or x.won or coalesce(l.status, '') in ('Meeting booked', 'Proposal sent', 'Won')
             or public.lead_last_tag(coalesce(l.note_tags, l.notes)) in ('CALL BOOKED', 'PROPOSAL SENT', 'AGREED') as met
      from public.st_deals() x left join leads_mirror l on l.notion_id = x.id
     where x.agent is not null
  ),
  w (win, t0) as (values ('week', w0), ('month', m0), ('all', '-infinity'::timestamptz))
  select d.agent, w.win,
         count(*) filter (where came_at >= w.t0),
         count(*) filter (where came_at >= w.t0 and replied),
         count(*) filter (where came_at >= w.t0 and met),
         count(*) filter (where won and won_at >= w.t0),
         coalesce(sum(value) filter (where won and won_at >= w.t0), 0),
         coalesce(sum(collected) filter (where paid_at >= w.t0), 0)
    from d cross join w group by d.agent, w.win
$$;
revoke execute on function public.agent_value(timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.agent_value(timestamptz, timestamptz) to service_role;

-- The board in one call. Owner and partner; null for crew, anon and unlinked logins.
create or replace function public.agent_board() returns jsonb
language plpgsql stable security definer set search_path = public set jit = off as $$
declare
  v_money boolean := public.is_owner() or public.partner_sees_money();
  d0 date := public.central_today();
  t0 timestamptz := public.central_today()::timestamp at time zone 'America/Chicago';
  w0 timestamptz := date_trunc('week', public.central_today()::timestamp) at time zone 'America/Chicago';
  m0 timestamptz := date_trunc('month', public.central_today()::timestamp) at time zone 'America/Chicago';
  q jsonb := '{}'::jsonb;
  v_out jsonb;
begin
  if not (public.is_owner() or public.is_partner()) then return null; end if;
  begin q := coalesce(public.agq_build(), '{}'::jsonb); exception when others then q := '{}'::jsonb; end;

  with ag as materialized (select * from public.agent_board_agents()),
  lr as (  -- each agent's latest run
    select distinct on (r.agent_id) r.* from agent_runs r join ag on ag.id = r.agent_id order by r.agent_id, r.updated_at desc
  ),
  wk as materialized (select w.agent_id, w.kind, w.count, w.at from agent_wins w join ag on ag.id = w.agent_id where w.at >= least(t0 - interval '7 days', w0)),
  td as (select agent_id, kind, sum(count)::int as n from wk where at >= t0 group by 1, 2),
  wkk as (select agent_id, kind, sum(count)::int as n from wk where at >= w0 group by 1, 2),
  avg7 as (select agent_id, round(sum(count)::numeric / 7, 1) as a from wk where at >= t0 - interval '7 days' and at < t0 group by 1),
  asks as (select agent_id, count(*)::int as n from agent_reports where kind = 'task' and state = 'open' and src_key like 'progress:%' group by 1),
  v as materialized (select * from public.agent_value(w0, m0)),
  vw as (select * from v where win = 'week'),
  vm as (select * from v where win = 'month'),
  va as (select * from v where win = 'all'),
  val as (
    select ag.id,
           jsonb_build_object('week', public.agent_value_json(to_jsonb(vw), v_money), 'month', public.agent_value_json(to_jsonb(vm), v_money), 'all', public.agent_value_json(to_jsonb(va), v_money)) as v,
           coalesce(vm.booked, 0) as mb, coalesce(vm.won, 0) as mw, coalesce(vm.replied, 0) as mr, coalesce(vm.found, 0) as mf
      from ag
      left join vw on vw.agent = lower(ag.name)
      left join vm on vm.agent = lower(ag.name)
      left join va on va.agent = lower(ag.name)
  )
  select jsonb_build_object(
    'now', now(), 'today', d0, 'money', v_money,
    'reported', exists (select 1 from agent_runs),
    'needs', coalesce((select sum(n) from asks), 0),
    'totals', jsonb_build_object(
      'today', coalesce((select jsonb_object_agg(kind, n) from (select kind, sum(n)::int as n from td group by kind) z), '{}'::jsonb),
      'week', coalesce((select jsonb_object_agg(kind, n) from (select kind, sum(n)::int as n from wkk group by kind) z), '{}'::jsonb)),
    'agents', coalesce((select jsonb_agg(jsonb_build_object(
        'id', ag.id, 'key', ag.key, 'label', ag.label, 'name', ag.name,
        'paused', coalesce(s.state = 'paused', false),
        'state', case when lr.run is null then null
                      when lr.state = 'running' and lr.updated_at < now() - interval '45 minutes' then 'stuck'
                      else lr.state end,
        'run', lr.run, 'step', lr.step, 'done', lr.done, 'total', lr.total, 'needs', lr.needs, 'error', lr.error,
        'started_at', lr.started_at, 'updated_at', lr.updated_at,
        'next_run', coalesce(lr.next_run, s.next_run), 'last_run', s.last_run, 'last_result', s.last_result,
        'asks', coalesce(asks.n, 0),
        'queue', coalesce(jsonb_array_length(q -> ag.name -> 'commands'), 0) + coalesce(jsonb_array_length(q -> ag.name -> 'followups'), 0)
                 + coalesce(jsonb_array_length(q -> ag.name -> 'pipeline'), 0),
        'today', coalesce((select jsonb_object_agg(td.kind, td.n) from td where td.agent_id = ag.id), '{}'::jsonb),
        'week', coalesce((select jsonb_object_agg(wkk.kind, wkk.n) from wkk where wkk.agent_id = ag.id), '{}'::jsonb),
        'avg7', coalesce(avg7.a, 0),
        'value', val.v)
      order by val.mb desc, val.mw desc, val.mr desc, val.mf desc, ag.sort, ag.label)
      from ag
      left join lr on lr.agent_id = ag.id
      left join agent_status s on s.agent_id = ag.id
      left join asks on asks.agent_id = ag.id
      left join avg7 on avg7.agent_id = ag.id
      left join val on val.id = ag.id), '[]'::jsonb)
  ) into v_out;
  return v_out;
end;
$$;

-- One window's value as JSON (a row of agent_value(), or null); the $ keys only with money.
create or replace function public.agent_value_json(v jsonb, money boolean) returns jsonb
language sql immutable as $$
  select case when money then j else j - array['booked', 'collected'] end
    from (select case when v is null or v ->> 'agent' is null
                      then '{"found":0,"replied":0,"meetings":0,"won":0,"booked":0,"collected":0}'::jsonb
                      else v - array['agent', 'win'] end as j) z
$$;
revoke execute on function public.agent_value_json(jsonb, boolean) from public, anon, authenticated;
grant execute on function public.agent_value_json(jsonb, boolean) to service_role;
revoke execute on function public.agent_board() from public, anon;
grant execute on function public.agent_board() to authenticated, service_role;

-- One agent's detail: runs (with their log) and wins from today + the 7 days before, and wins per
-- day for the chart (7 days, oldest first). Owner and partner; null for anyone else.
create or replace function public.agent_detail(agent uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  d0 date := public.central_today();
  t7 timestamptz := (public.central_today() - 7)::timestamp at time zone 'America/Chicago';
begin
  if not (public.is_owner() or public.is_partner()) then return null; end if;
  if not exists (select 1 from sales_agents where id = agent) then return null; end if;
  return jsonb_build_object(
    'id', agent, 'today', d0,
    'runs', coalesce((select jsonb_agg(jsonb_build_object('run', r.run, 'state',
                 case when r.state = 'running' and r.updated_at < now() - interval '45 minutes' then 'stuck' else r.state end,
                 'step', r.step, 'done', r.done, 'total', r.total, 'needs', r.needs, 'error', r.error,
                 'started_at', r.started_at, 'updated_at', r.updated_at, 'next_run', r.next_run, 'log', r.log) order by r.updated_at desc)
               from (select * from agent_runs x where x.agent_id = agent and x.updated_at >= t7 order by x.updated_at desc limit 40) r), '[]'::jsonb),
    'wins', coalesce((select jsonb_agg(jsonb_build_object('kind', w.kind, 'count', w.count, 'label', w.label, 'at', w.at, 'run', w.run) order by w.at desc)
               from (select * from agent_wins x where x.agent_id = agent and x.at >= t7 order by x.at desc limit 200) w), '[]'::jsonb),
    'per_day', (select jsonb_agg(jsonb_build_object('day', d0 - 6 + i,
                   'n', coalesce((select sum(x.count) from agent_wins x where x.agent_id = agent
                                   and (x.at at time zone 'America/Chicago')::date = d0 - 6 + i), 0)) order by i)
                  from generate_series(0, 6) i));
end;
$$;
revoke execute on function public.agent_detail(uuid) from public, anon;
grant execute on function public.agent_detail(uuid) to authenticated, service_role;

-- "Agents: 3 running · 1 needs you · 1 failed" for Home's Remote strip (owner; partner too). Cheap.
create or replace function public.agent_board_line() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not (public.is_owner() or public.is_partner()) then return null; end if;
  return (with lr as (select distinct on (r.agent_id) r.* from agent_runs r where r.updated_at > now() - interval '7 days'
                       order by r.agent_id, r.updated_at desc)
    select jsonb_build_object(
      'running', count(*) filter (where state = 'running' and updated_at >= now() - interval '45 minutes'),
      'failed', count(*) filter (where state = 'failed' or (state = 'running' and updated_at < now() - interval '45 minutes')),
      'needs', (select count(*) from agent_reports where kind = 'task' and state = 'open' and src_key like 'progress:%'),
      'reported', exists (select 1 from agent_runs))
    from lr);
end;
$$;
revoke execute on function public.agent_board_line() from public, anon;
grant execute on function public.agent_board_line() to authenticated, service_role;

-- ---------------------------------------------------------------- Health: stuck counts red

-- 0077's inputs, plus agents[].stuck (latest run 'running' with no file for 45 minutes).
create or replace function public.health_inputs() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'now', now(),
    'notion', jsonb_build_object(
      'last_ok', greatest((select s.last_synced from sync_state s where s.source = 'notion'),
                          (select max(l.at) from sync_log l where l.source = 'notion' and l.ok and l.at > now() - interval '3 days')),
      'last_error', (select s.last_error from sync_state s where s.source = 'notion')),
    'brain', jsonb_build_object('beat_at', (select value from app_config where key = 'health_beat:brain_sync')),
    'calendar', jsonb_build_object('as_of', (select value from app_config where key = 'health_beat:calendar_export')),
    'helper', jsonb_build_object(
      'status_at', (select coalesce(r.status_at, r.seen_at) from remote_runner r where r.id = 1),
      'late', (select coalesce(jsonb_agg(jsonb_build_object('label', public.remote_label(c.kind, c.target, c.payload), 'helper_at', c.helper_at)
                                         order by c.helper_at), '[]'::jsonb)
                 from remote_commands c
                where c.helper_at is not null and c.helper_at < now() - interval '90 minutes'
                  and c.created_at > now() - interval '2 days'
                  and (c.status in ('queued', 'picked', 'running')
                       or (c.status = 'failed' and c.error like 'The helper didn%' and c.done_at > now() - interval '1 hour')))),
    'slack', (select coalesce(jsonb_agg(jsonb_build_object('at', l.at, 'ok', l.ok) order by l.at desc), '[]'::jsonb)
                from (select at, ok from sync_log where source = 'slack' and at > now() - interval '1 day' order by at desc limit 20) l),
    'scanner', (select jsonb_build_object('last_report_at', a.last_report_at, 'active', a.active,
                                          'state', s.state, 'last_run', s.last_run, 'next_run', s.next_run)
                  from sales_agents a left join agent_status s on s.agent_id = a.id
                 where a.name = 'Booking Scanner'),
    'agents', (select coalesce(jsonb_agg(jsonb_build_object('name', a.name, 'active', a.active, 'state', s.state, 'last_run', s.last_run,
                                         'stuck', coalesce((select r.state = 'running' and r.updated_at < now() - interval '45 minutes'
                                                              from agent_runs r where r.agent_id = a.id order by r.updated_at desc limit 1), false))
                                         order by a.sort, a.name), '[]'::jsonb)
                 from agent_status s join sales_agents a on a.id = s.agent_id
                where a.name <> 'Booking Scanner'))
$$;
revoke execute on function public.health_inputs() from public, anon, authenticated;
grant execute on function public.health_inputs() to service_role;

-- ---------------------------------------------------------------- live + prune (pg_cron)

-- Pure rule, tested in rls.sql: 7:00–23:59 Central, and no kick in the last 4 minutes.
create or replace function public.agent_progress_tick_due(at timestamptz, last_kick timestamptz) returns boolean
language sql immutable set search_path = public as $$
  select extract(hour from at at time zone 'America/Chicago') between 7 and 23
     and (last_kick is null or last_kick <= at - interval '4 minutes')
$$;
revoke execute on function public.agent_progress_tick_due(timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.agent_progress_tick_due(timestamptz, timestamptz) to service_role;

-- Every 5 minutes: dispatch the light Remote sync (remote-sync.yml) so agent files land within
-- minutes. Prod only (the workflow serves prod; a staging kick would only double the runs).
create or replace function public.agent_progress_tick() returns boolean
language plpgsql security definer set search_path = public as $$
declare last timestamptz;
begin
  if coalesce((select value from app_config where key = 'functions_url'), '') not like '%oghbznqrrsslqutkgsaz%' then return false; end if;
  perform pg_advisory_xact_lock(hashtext('agent_progress_tick'));
  select updated_at into last from app_config where key = 'agent_progress_tick_at';
  if not public.agent_progress_tick_due(now(), last) then return false; end if;
  insert into app_config (key, value, updated_at) values ('agent_progress_tick_at', now()::text, now())
  on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at;
  begin
    perform public.call_crewhub_function('remote-fire', '?sync=light');
  exception when others then null; -- a failed kick never breaks the cron; the workflow cron still runs
  end;
  return true;
end;
$$;
revoke execute on function public.agent_progress_tick() from public, anon, authenticated;
grant execute on function public.agent_progress_tick() to service_role;

-- Old rows out: wins after 90 days, runs after 30. Returns how many went.
create or replace function public.agent_progress_prune() returns jsonb
language plpgsql security definer set search_path = public as $$
declare a int; b int;
begin
  delete from agent_wins where at < now() - interval '90 days';
  get diagnostics a = row_count;
  delete from agent_runs where updated_at < now() - interval '30 days';
  get diagnostics b = row_count;
  return jsonb_build_object('wins', a, 'runs', b);
end;
$$;
revoke execute on function public.agent_progress_prune() from public, anon, authenticated;
grant execute on function public.agent_progress_prune() to service_role;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'crewhub-agent-progress') then perform cron.unschedule('crewhub-agent-progress'); end if;
  -- :01, :06, … every 5 minutes; the function keeps it to 7 AM–midnight Central (DST-proof).
  perform cron.schedule('crewhub-agent-progress', '1-59/5 * * * *', 'select public.agent_progress_tick()');
  if exists (select 1 from cron.job where jobname = 'crewhub-agent-progress-prune') then perform cron.unschedule('crewhub-agent-progress-prune'); end if;
  perform cron.schedule('crewhub-agent-progress-prune', '40 9 * * *', 'select public.agent_progress_prune()');
end;
$$;

-- ---------------------------------------------------------------- module row

-- Huzaifa's way in (counts only unless partner_money). Zuhayr has the board in Remote → Agents.
insert into public.modules (key, label, enabled, roles, sort, config)
values ('agents', 'Agents', true, '{partner}', 11, '{"group":"Office","built":"0082"}')
on conflict (key) do nothing;
