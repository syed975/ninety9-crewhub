-- 0062_remote_clean.sql — Remote tab clean-up (F47).
--   * remote_run_all(): "Sync everything" in one tap. Starts Sync Notion, Sync leads, Pull brain +
--     agent feed and Run Autopilot through remote_run(), so each keeps its own 2-minute guard; one
--     that ran a moment ago is skipped, not an error. Logged as one 'all' row in remote_runs with
--     the child run ids in detail.runs. Owner only, and itself once every 2 minutes (TOO_SOON).
--   * remote_panel() v3: 0054's panel plus everything the Remote tab used to fetch on its own:
--     'stuck' (pipeline_stuck()), 'needs' (Needs you rows + open booking proposals), 'switches'
--     (autopilot_switches, e.g. Stage from tags), and every Autopilot job in a fixed order.
-- No new tables. Safe to run twice: constraint drop/add and create or replace only.

alter table public.remote_runs drop constraint if exists remote_runs_action_check;
alter table public.remote_runs add constraint remote_runs_action_check
  check (action in ('sync', 'mega', 'brain', 'scan', 'brief', 'autopilot', 'remind', 'nudge', 'health', 'leads', 'dealclock',
                    'agent', 'tell', 'all'));

-- Sync everything. Returns the 'all' run id.
create or replace function public.remote_run_all()
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  me uuid := public.my_person_id();
  rid uuid;
  last timestamptz;
  a text;
  child uuid;
  m text;
  runs jsonb := '{}'::jsonb;
  started text[] := '{}';
  skipped text[] := '{}';
  label constant jsonb := '{"sync":"Notion","leads":"leads","brain":"brain","autopilot":"Autopilot"}';
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtext('remote_run:all'));
  select max(x.started_at) into last from remote_runs x where x.action = 'all';
  if last is not null and last > now() - interval '2 minutes' then
    raise exception 'TOO_SOON:%', ceil(extract(epoch from (last + interval '2 minutes' - now())))::int using errcode = 'P0001';
  end if;
  foreach a in array array['sync', 'leads', 'brain', 'autopilot'] loop
    begin
      child := public.remote_run(a);
      runs := runs || jsonb_build_object(a, child);
      started := started || (label ->> a);
    exception when others then
      -- A job that ran under 2 minutes ago is still fresh: skip it, keep going.
      get stacked diagnostics m = message_text;
      if m not like 'TOO_SOON:%' then raise; end if;
      skipped := skipped || (label ->> a);
    end;
  end loop;
  insert into remote_runs (action, status, by_person, done_at, result, detail)
  values ('all', 'ok', me, now(),
          concat_ws(' ',
            case when cardinality(started) > 0 then 'Started ' || array_to_string(started, ', ') || '.' end,
            case when cardinality(skipped) > 0 then 'Ran a moment ago: ' || array_to_string(skipped, ', ') || '.' end),
          jsonb_build_object('runs', runs, 'skipped', to_jsonb(skipped)))
  returning id into rid;
  return rid;
end;
$$;
revoke execute on function public.remote_run_all() from public, anon;
grant execute on function public.remote_run_all() to authenticated;

-- The Remote tab's one call. Same as 0054 plus stuck, needs, switches; jobs in group order.
create or replace function public.remote_panel()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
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
    'agent_runs', coalesce((select jsonb_object_agg(k, v) from (
               select distinct on (x.detail ->> 'agent_id') x.detail ->> 'agent_id' as k,
                      jsonb_build_object('result', x.result, 'started_at', x.started_at,
                                         'wait_s', greatest(0, ceil(extract(epoch from (x.started_at + interval '1 minute' - now())))::int)) as v
                 from remote_runs x where x.action in ('agent', 'tell') and x.detail ? 'agent_id'
                order by x.detail ->> 'agent_id', x.started_at desc) q), '{}'::jsonb),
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
    'stuck', public.pipeline_stuck(),
    'needs', jsonb_array_length(coalesce(public.feed_needs(), '[]'::jsonb)) + coalesce((st ->> 'proposals')::int, 0),
    'agents', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'kind', a.kind, 'last_at', r.last_at,
               'health', public.agent_health(r.last_at)) order by a.sort, a.name)
             from sales_agents a left join lateral (select max(x.at) as last_at from agent_reports x where x.agent_id = a.id) r on true
            where a.active), '[]'::jsonb));
end;
$$;
revoke execute on function public.remote_panel() from public, anon;
grant execute on function public.remote_panel() to authenticated, service_role;
