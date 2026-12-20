-- 0077_health_alerts.sql — F65: tell Zuhayr when the plumbing breaks.
--
-- Every 15 minutes pg_cron calls the health Edge Function (?alerts=1, x-cron-secret). It reads
-- health_inputs() (one call, everything below), runs the rules in supabase/functions/_shared/
-- health_rules.ts (deno tests there) and writes one health_checks row per check.
--
--   notion    Notion sync: last good run > 20 min ago (7 AM–midnight Central) or last_error set
--   brain     brain-sync: last run > 75 min ago in waking hours (health_beat('brain_sync'), written
--             by scripts/brain-sync-core.mjs on every run, the "nothing new" ones too)
--   helper    Remote helper: no status envelope (remote-status.json) for 2 h, 8 AM–midnight, or a
--             helper press 90 min past its helper_at
--   slack     Slack: the last 2 sync runs both logged an error
--   scanner   Booking Scanner: no report 2 h after its scheduled run (agent_status.next_run)
--   agents    an active, not paused agent whose task is 'failed' or hasn't run in 36 h
--   calendar  calendar-sync.json older than 3 h in waking hours (health_beat('calendar_export'))
--
-- Pushes: ONE push per run, only when a check is red twice in a row, at most once per check per
-- 6 hours while it stays red, and one "fixed" push when a check that pushed goes green. No pushes
-- midnight–7 AM Central; a fix overnight is told at 7 AM if nothing broke again.
--
-- health_checks: Zuhayr reads (Remote → Health, the sync dot). Only the server writes. No money.
-- health_beat(): brain-sync's way in (Management API, postgres) or the service role; it stores the
-- time in app_config ('health_beat:<source>'). Safe to run twice. Staging first; rls.sql section 77.

-- ---------------------------------------------------------------- health_checks

create table if not exists public.health_checks (
  key         text primary key check (key ~ '^[a-z][a-z_]{0,30}$'),
  label       text not null check (length(label) between 1 and 60),
  state       text not null default 'unknown' check (state in ('ok', 'bad', 'unknown')),
  detail      text check (detail is null or length(detail) <= 300),
  since       timestamptz not null default now(),   -- when it went to this state
  fails       int not null default 0 check (fails >= 0),  -- red runs in a row
  alerted     boolean not null default false,       -- a "broken" push went out and no "fixed" yet
  alerted_at  timestamptz,                          -- the last "broken" push
  checked_at  timestamptz not null default now(),
  sort        int not null default 100
);

alter table public.health_checks enable row level security;
revoke all on public.health_checks from public, anon, authenticated;
grant select on public.health_checks to authenticated;
grant select, insert, update, delete on public.health_checks to service_role;
-- No audit trigger: rewritten every 15 minutes; the pushes are the record.

drop policy if exists health_checks_owner_read on public.health_checks;
create policy health_checks_owner_read on public.health_checks for select to authenticated using (public.is_owner());
-- No insert / update / delete policy for authenticated: only the service role writes.

-- The seven checks, grey until the first run.
insert into public.health_checks (key, label, sort) values
  ('notion', 'Notion sync', 1), ('brain', 'Brain sync', 2), ('helper', 'Remote helper', 3), ('slack', 'Slack', 4),
  ('scanner', 'Booking scanner', 5), ('agents', 'Agents', 6), ('calendar', 'Calendar export', 7)
on conflict (key) do nothing;

-- ---------------------------------------------------------------- beats

-- brain-sync says it ran (source 'brain_sync'), or how old the calendar file is ('calendar_export',
-- at = the file's as_of). Never moves backwards. Server only.
create or replace function public.health_beat(src text, at timestamptz default now()) returns void
language plpgsql security definer set search_path = public as $$
declare t timestamptz := least(coalesce(at, now()), now());
begin
  if src is null or src !~ '^[a-z][a-z_]{0,30}$' then return; end if;
  insert into app_config (key, value, updated_at) values ('health_beat:' || src, t::text, now())
  on conflict (key) do update set value = case when app_config.value is null or app_config.value::timestamptz < t
                                               then excluded.value else app_config.value end,
                                  updated_at = now();
end;
$$;
revoke execute on function public.health_beat(text, timestamptz) from public, anon, authenticated;
grant execute on function public.health_beat(text, timestamptz) to service_role;

-- ---------------------------------------------------------------- inputs

-- Everything the rules need, in one call. Raw facts only; the rules decide. Server only.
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
      -- Helper presses 90 min past their run: still open, or just failed by remote_sweep for it.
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
    'agents', (select coalesce(jsonb_agg(jsonb_build_object('name', a.name, 'active', a.active, 'state', s.state, 'last_run', s.last_run)
                                         order by a.sort, a.name), '[]'::jsonb)
                 from agent_status s join sales_agents a on a.id = s.agent_id
                where a.name <> 'Booking Scanner'))
$$;
revoke execute on function public.health_inputs() from public, anon, authenticated;
grant execute on function public.health_inputs() to service_role;

-- ---------------------------------------------------------------- schedule

-- pg_cron every 15 minutes (:04, :19, :34, :49, away from the :00 rush). Does nothing until
-- app_config.functions_url is set (call_crewhub_function, 0008).
create or replace function public.health_alerts_tick() returns void
language plpgsql security definer set search_path = public as $$
begin
  begin
    perform public.call_crewhub_function('health', '?alerts=1');
  exception when others then null; -- a failed call never breaks the cron
  end;
end;
$$;
revoke execute on function public.health_alerts_tick() from public, anon, authenticated;
grant execute on function public.health_alerts_tick() to service_role;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'crewhub-health-alerts') then perform cron.unschedule('crewhub-health-alerts'); end if;
  perform cron.schedule('crewhub-health-alerts', '4,19,34,49 * * * *', 'select public.health_alerts_tick()');
end;
$$;
