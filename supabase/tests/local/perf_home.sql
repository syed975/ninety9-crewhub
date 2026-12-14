-- Timings for scripts/perf-home.sh (F31): each Home / Office call as the signed-in owner (and
-- home_dashboard / hub_counts as crew and partner), best of 5 after one warm-up run.
-- Prints one line per call: "perf <function> <role> <ms>". Local throwaway database only.
do $$
declare
  logins jsonb := '{"owner":"00000000-0000-0000-0000-0000000f3101","crew":"00000000-0000-0000-0000-0000000f3102","partner":"00000000-0000-0000-0000-0000000f3103"}';
  calls text[][] := array[
    ['owner', 'select public.home_dashboard()'], ['owner', 'select public.nav_badges()'], ['owner', 'select public.home_frame()'], ['owner', 'select public.hub_counts()'],
    ['owner', 'select public.command_center()'], ['owner', 'select public.sales_desk()'], ['owner', 'select public.autopilot_page()'],
    ['owner', 'select count(*) from public.briefs_missing()'], ['owner', 'select public.onboarding_asks()'],
    ['owner', 'select public.home_briefs()'], ['owner', 'select public.crew_flow()'], ['owner', 'select public.booking_proposals_open()'], ['owner', 'select public.remote_state()'], ['owner', 'select public.remote_panel()'], ['owner', 'select public.cockpit_panel()'], ['owner', 'select public.schedule_extras(public.central_today(), public.central_today() + 41)'],
    ['owner', 'select public.pipeline_board(''{}'')'], ['owner', 'select public.pipeline_stuck()'], ['owner', 'select public.pipeline_stuck_cached()'],
    ['owner', 'select public.pipeline_deal(null, (select shoot_id from public.shoot_leads limit 1))'],
    ['partner', 'select public.pipeline_board(''{}'')'],
    ['owner', 'select public.stats_board(''{"period":"month"}'')'], ['owner', 'select public.stats_board(''{"period":"year"}'')'], ['partner', 'select public.stats_board(''{"period":"month"}'')'],
    ['crew', 'select public.home_dashboard()'], ['crew', 'select public.hub_counts()'],
    ['partner', 'select public.home_dashboard()'], ['partner', 'select public.hub_counts()']];
  i int;
  k int;
  t0 timestamptz;
  ms numeric;
  best numeric;
begin
  for i in 1 .. array_length(calls, 1) loop
    perform set_config('request.jwt.claims', jsonb_build_object('sub', logins ->> calls[i][1], 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    best := null;
    for k in 0 .. 5 loop
      t0 := clock_timestamp();
      execute calls[i][2];
      ms := extract(epoch from clock_timestamp() - t0) * 1000;
      if k > 0 then best := least(coalesce(best, ms), ms); end if;
    end loop;
    execute 'reset role';
    raise notice 'perf % % %', rpad(substring(calls[i][2] from 'public\.([a-z_]+)'), 16), rpad(calls[i][1], 8), round(best, 1);
  end loop;
end $$;
