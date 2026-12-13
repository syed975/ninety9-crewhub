-- 0064_remote_diet.sql — Remote panel diet (F50).
-- Staging gate: the owner's remote_panel and home_dashboard hit 57014 (statement timeout) under load,
-- so Remote never drew. Both ran pipeline_stuck() (~60 ms, every pipeline row) on every load.
--   * pipeline_stuck_cache: one row, the owner's stuck payload and when it was worked out. Owner
--     reads it; only the server writes it. pg_cron refreshes it every 5 minutes.
--   * pipeline_stuck_cached(): owner only. The cached payload if under 5 minutes old, else works it
--     out and stores it. An advisory lock keeps two loads from both working it out: the second one
--     gets the older payload (or waits, if there is none yet).
--   * remote_panel() and the owner extras in home_dashboard() read the cache. Both are now volatile:
--     PostgREST runs stable functions in a read-only transaction, where the cache can't be stored.
--     pipeline_stuck() itself stays as it was for the Pipeline screen and the partner.
--   * remote_panel(): agent_runs and the per-agent last report read one index row per agent instead
--     of every agent run; the log reads a new remote_runs (started_at desc) index.
--   * remote_state(): the latest run per action through the (action, started_at desc) index (skip
--     scan) instead of sorting every run.
-- Money: the cached payload is the owner's (money reasons in); partner and crew never read it.
-- Safe to run twice: if not exists, create or replace, guarded cron.schedule.

-- ---------------------------------------------------------------- indexes

create index if not exists agent_reports_agent_idx on public.agent_reports (agent_id, at desc);
create index if not exists remote_runs_action_idx on public.remote_runs (action, started_at desc);
create index if not exists remote_runs_started_idx on public.remote_runs (started_at desc);
-- Last Run / Tell per agent (remote_panel agent_runs).
create index if not exists remote_runs_agent_idx on public.remote_runs ((detail ->> 'agent_id'), started_at desc)
  where action in ('agent', 'tell') and detail ? 'agent_id';

-- ---------------------------------------------------------------- stuck cache

create table if not exists public.pipeline_stuck_cache (
  id      int primary key default 1 check (id = 1),
  payload jsonb not null,
  at      timestamptz not null default now()
);
alter table public.pipeline_stuck_cache enable row level security;
revoke all on public.pipeline_stuck_cache from public, anon, authenticated;
grant select on public.pipeline_stuck_cache to authenticated;
grant select, insert, update, delete on public.pipeline_stuck_cache to service_role;
drop policy if exists pipeline_stuck_cache_owner_read on public.pipeline_stuck_cache;
create policy pipeline_stuck_cache_owner_read on public.pipeline_stuck_cache for select to authenticated using (public.is_owner());

-- Server: work the payload out and store it. Skips (returns null) when another session is already
-- doing it. Used by the cron job and by pipeline_stuck_cached().
create or replace function public.pipeline_stuck_refresh()
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  p jsonb;
begin
  if not pg_try_advisory_xact_lock(hashtext('pipeline_stuck_cache')) then return null; end if;
  p := public.pl_stuck(null, true);
  insert into pipeline_stuck_cache (id, payload, at) values (1, p, clock_timestamp())
  on conflict (id) do update set payload = excluded.payload, at = excluded.at;
  return p;
end;
$$;
revoke execute on function public.pipeline_stuck_refresh() from public, anon, authenticated;
grant execute on function public.pipeline_stuck_refresh() to service_role;

-- Owner: the stuck payload, at most 5 minutes old. null for everyone else.
create or replace function public.pipeline_stuck_cached()
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  p jsonb;
  t timestamptz;
begin
  if not public.is_owner() then return null; end if;
  select c.payload, c.at into p, t from pipeline_stuck_cache c where c.id = 1;
  if p is not null and t > clock_timestamp() - interval '5 minutes' then return p; end if;
  -- A read-only transaction can't store it: work it out for this load only.
  if current_setting('transaction_read_only') = 'on' then return public.pl_stuck(null, true); end if;
  if not pg_try_advisory_xact_lock(hashtext('pipeline_stuck_cache')) then
    -- Another load is working it out right now. The older payload is good enough for this one.
    if p is not null then return p; end if;
    perform pg_advisory_xact_lock(hashtext('pipeline_stuck_cache'));
  end if;
  -- Holding the lock. Someone may have stored it while we waited (new snapshot per statement).
  select c.payload, c.at into p, t from pipeline_stuck_cache c where c.id = 1;
  if p is not null and t > clock_timestamp() - interval '5 minutes' then return p; end if;
  return public.pipeline_stuck_refresh();  -- re-entrant lock: same session, so it goes ahead
end;
$$;
revoke execute on function public.pipeline_stuck_cached() from public, anon;
grant execute on function public.pipeline_stuck_cached() to authenticated, service_role;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'crewhub-pipeline-stuck') then
    perform cron.unschedule('crewhub-pipeline-stuck');
  end if;
  perform cron.schedule('crewhub-pipeline-stuck', '*/5 * * * *', 'select public.pipeline_stuck_refresh()');
end;
$$;

-- ---------------------------------------------------------------- remote_state (skip scan)

-- Same answer as 0052: the latest run of each action. Walks the (action, started_at desc) index one
-- action at a time instead of sorting every run.
create or replace function public.remote_state()
returns jsonb
language sql stable security definer set search_path = public as $$
  with recursive a as (
    (select r.action from remote_runs r order by r.action limit 1)
    union all
    select (select r.action from remote_runs r where r.action > a.action order by r.action limit 1) from a where a.action is not null
  )
  select case when not public.is_owner() then null else jsonb_build_object(
    'now', now(),
    'runs', coalesce((select jsonb_object_agg(x.action, jsonb_build_object(
               'id', x.id,
               'status', case when x.status = 'running' and x.started_at < now() - interval '5 minutes' then 'error' else x.status end,
               'result', case when x.status = 'running' and x.started_at < now() - interval '5 minutes'
                              then 'No answer from the server. Try again.' else x.result end,
               'detail', x.detail, 'started_at', x.started_at, 'done_at', x.done_at,
               'wait_s', greatest(0, ceil(extract(epoch from (x.started_at + interval '2 minutes' - now())))::int)))
             from a cross join lateral (select * from remote_runs r where r.action = a.action order by r.started_at desc limit 1) x
            where a.action is not null), '{}'::jsonb),
    'proposals', (select count(*) from booking_proposals p where p.status = 'open' and (p.day is null or p.day >= public.central_today())))
  end;
$$;
revoke execute on function public.remote_state() from public, anon;
grant execute on function public.remote_state() to authenticated, service_role;

-- ---------------------------------------------------------------- remote_panel v4

-- Same keys as 0062. stuck from the cache; agent_runs and agents one index row per agent.
create or replace function public.remote_panel()
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  today date := public.central_today();
  wk date := today - (extract(isodow from today)::int - 1);
  ls sync_state%rowtype;
  st jsonb;
begin
  if not public.is_owner() then return null; end if;
  select * into ls from sync_state where source = 'notion_leads';
  st := public.remote_state();
  return st || jsonb_build_object(
    'log', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'action', x.action,
               'status', case when x.status = 'running' and x.started_at < now() - interval '5 minutes' then 'error' else x.status end,
               'result', x.result, 'agent', x.detail ->> 'agent', 'started_at', x.started_at, 'done_at', x.done_at,
               'by', split_part(p.name, ' ', 1)) order by x.started_at desc)
             from (select * from remote_runs order by started_at desc limit 25) x left join people p on p.id = x.by_person), '[]'::jsonb),
    'agent_runs', coalesce((select jsonb_object_agg(a.id::text,
               jsonb_build_object('result', x.result, 'started_at', x.started_at,
                                  'wait_s', greatest(0, ceil(extract(epoch from (x.started_at + interval '1 minute' - now())))::int)))
             from sales_agents a
             cross join lateral (select r.result, r.started_at from remote_runs r
                                  where r.action in ('agent', 'tell') and r.detail ? 'agent_id' and r.detail ->> 'agent_id' = a.id::text
                                  order by r.started_at desc limit 1) x), '{}'::jsonb),
    'jobs', coalesce((select jsonb_agg(jsonb_build_object('key', j.key, 'enabled', j.enabled, 'last_run_at', j.last_run_at, 'last_result', j.last_result)
               order by coalesce(array_position(array['deal_clock', 'paid_to_notion', 'pay_status', 'intake_match', 'stalled_writes',
                 'followup_list', 'ticket_escalation', 'recurring_shoots', 'owner_brief', 'ops_digest', 'team_last_log'], j.key), 99), j.key)
             from autopilot_jobs j), '[]'::jsonb),
    'switches', coalesce((select jsonb_agg(jsonb_build_object('key', s.key, 'enabled', s.enabled, 'last_run_at', s.last_run_at, 'last_result', s.last_result)
               order by s.key) from autopilot_switches s), '[]'::jsonb),
    'auto_book', coalesce((select s.auto_book from settings s where s.id = 1), true),
    'leads', jsonb_build_object('synced_at', ls.last_synced, 'error', ls.last_error,
               'setup', coalesce(public.sync_is_setup(ls.last_error), false), 'mirror_at', (select max(synced_at) from leads_mirror)),
    'counts', (select jsonb_build_object('total', count(*), 'warm', count(*) filter (where l.warm),
               'contacted_week', count(*) filter (where l.contacted_at >= (wk::timestamp at time zone 'America/Chicago')),
               'booked', count(*) filter (where l.deal_stage in ('Deposit', 'Booked')))
             from leads_mirror l),
    'stuck', public.pipeline_stuck_cached(),
    'needs', jsonb_array_length(coalesce(public.feed_needs(), '[]'::jsonb)) + coalesce((st ->> 'proposals')::int, 0),
    'agents', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'kind', a.kind, 'last_at', r.last_at,
               'health', public.agent_health(r.last_at)) order by a.sort, a.name)
             from sales_agents a
             left join lateral (select x.at as last_at from agent_reports x where x.agent_id = a.id order by x.at desc limit 1) r on true
            where a.active), '[]'::jsonb));
end;
$$;
revoke execute on function public.remote_panel() from public, anon;
grant execute on function public.remote_panel() to authenticated, service_role;

-- ---------------------------------------------------------------- home_dashboard (0063 wrapper)

-- Same as 0063 (cards from home_dashboard_cards(), then the owner extras), with stuck from the
-- cache. Volatile so the cache can be stored on a Home load.
create or replace function public.home_dashboard()
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  out jsonb := public.home_dashboard_cards();
  x jsonb;
begin
  if out is null or not public.is_owner() then return out; end if;
  -- Each part on its own, like the separate calls were: one that errors leaves its key null and
  -- Home draws the rest. (A statement timeout is not caught: it still fails the whole call.)
  begin x := public.home_briefs(); exception when others then x := null; end;
  out := out || jsonb_build_object('briefs', x);
  begin x := public.feed_needs(); exception when others then x := null; end;
  out := out || jsonb_build_object('feed', x);
  begin
    select coalesce(jsonb_agg(to_jsonb(a) - 'n' order by a.n), '[]'::jsonb) into x
      from public.onboarding_asks() with ordinality as a(kind, person_id, name, ref, email, phone, since, note, n);
  exception when others then x := null; end;
  out := out || jsonb_build_object('asks', x);
  begin x := public.booking_proposals_open(); exception when others then x := null; end;
  out := out || jsonb_build_object('proposals', x);
  begin x := public.pipeline_stuck_cached(); exception when others then x := null; end;
  out := out || jsonb_build_object('stuck', x);
  begin
    select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'title', t.title, 'note', t.note, 'person_id', t.person_id, 'due', t.due,
                                                 'status', t.status, 'done_at', t.done_at, 'created_by', t.created_by, 'created_at', t.created_at,
                                                 'needs_folder', t.needs_folder, 'who', jsonb_build_object('name', p.name))
                              order by t.due nulls last), '[]'::jsonb) into x
      from (select * from crew_tasks c
             where c.status <> 'cancelled' and (c.status = 'open' or c.done_at >= public.central_today() - 7)
             order by c.due nulls last limit 200) t
      left join people p on p.id = t.person_id;
  exception when others then x := null; end;
  out := out || jsonb_build_object('tasks', x);
  return out;
end;
$$;
revoke execute on function public.home_dashboard() from public, anon;
grant execute on function public.home_dashboard() to authenticated, service_role;

-- Fill the cache now, so the first loads after this migration read it.
select public.pipeline_stuck_refresh();
