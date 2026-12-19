-- 0075 brain-sync tick (R63, findings 1 + 2 of 12/14).
--
-- brain-sync should run about every 20 minutes from 7 AM to midnight Central (#110). The GitHub cron
-- alone doesn't do it: GitHub runs short schedules late (remote-sync's 15-minute cron came 65 to 150
-- minutes apart). So pg_cron on prod kicks it too, the same way drops do (remote_sync_kick, 0065):
-- remote-fire ?sync=1 sends the repository_dispatch "brain-sync" (GH_DISPATCH_TOKEN). The workflow
-- cron stays as a backup. A run with nothing new stops early (same input hash), so extra runs are cheap.
--
-- Only prod kicks: the workflow serves both databases (BRAIN_SYNC_TARGET "both"), so a staging tick
-- would only double the runs. Not again within 15 minutes of a kick from here or from a drop.
-- Safe to run twice. No new tables.

-- Pure rule, tested in rls.sql: inside 7:00–23:59 Central, and no kick in the last 15 minutes.
create or replace function public.brain_sync_tick_due(at timestamptz, last_kick timestamptz) returns boolean
language sql immutable set search_path = public as $$
  select extract(hour from at at time zone 'America/Chicago') between 7 and 23
     and (last_kick is null or last_kick <= at - interval '15 minutes')
$$;
revoke execute on function public.brain_sync_tick_due(timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.brain_sync_tick_due(timestamptz, timestamptz) to service_role;

-- pg_cron every 20 minutes. Returns true when it kicked.
create or replace function public.brain_sync_tick() returns boolean
language plpgsql security definer set search_path = public as $$
declare last timestamptz;
begin
  if coalesce((select value from app_config where key = 'functions_url'), '') not like '%oghbznqrrsslqutkgsaz%' then return false; end if;
  perform pg_advisory_xact_lock(hashtext('brain_sync_tick'));
  select max(updated_at) into last from app_config where key in ('brain_sync_tick_at', 'remote_sync_at');
  if not public.brain_sync_tick_due(now(), last) then return false; end if;
  insert into app_config (key, value, updated_at) values ('brain_sync_tick_at', now()::text, now())
  on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at;
  begin
    perform public.call_crewhub_function('remote-fire', '?sync=1');
  exception when others then null; -- a failed kick never breaks the cron; the workflow cron still runs
  end;
  return true;
end;
$$;
revoke execute on function public.brain_sync_tick() from public, anon, authenticated;
grant execute on function public.brain_sync_tick() to service_role;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'crewhub-brain-sync-tick') then perform cron.unschedule('crewhub-brain-sync-tick'); end if;
  -- :02, :22, :42 every hour; the function keeps it to 7 AM–midnight Central (DST-proof).
  perform cron.schedule('crewhub-brain-sync-tick', '2,22,42 * * * *', 'select public.brain_sync_tick()');
end;
$$;
