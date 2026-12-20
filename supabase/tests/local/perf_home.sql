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
    ['owner', 'select public.stats_board(''{"period":"month"}'')'], ['owner', 'select public.stats_board(''{"period":"year"}'')'], ['partner', 'select public.stats_board(''{"period":"month"}'')'], ['owner', 'select public.agent_board()'], ['partner', 'select public.agent_board()'], ['owner', 'select public.agent_board_line()'],
    ['crew', 'select public.home_dashboard()'], ['crew', 'select public.hub_counts()'],
    ['partner', 'select public.home_dashboard()'], ['partner', 'select public.hub_counts()'],
    -- F69: every other read RPC a screen calls (scripts/perf-home.sh at SCALE=3, limit 300 ms).
    ['owner', 'select public.agent_queues()'],
    ['owner', 'select public.agent_feed(null, null, 60)'],
    ['owner', 'select public.assign_menu((select id from public.shoots order by day desc limit 1), null)'],
    ['owner', 'select public.assign_picker((select id from public.tickets where shoot_id is not null order by day desc limit 1))'],
    ['owner', 'select public.autopilot_more()'],
    ['owner', 'select public.board_receipts((select array_agg(id) from (select id from public.board order by created_at desc limit 20) x))'],
    ['owner', 'select public.channel_rows()'],
    ['owner', 'select public.cockpit_view()'],
    ['owner', 'select public.copy_last_brief((select id from public.shoots order by day desc limit 1), null)'],
    ['owner', 'select public.crew_reminders_panel()'],
    ['owner', 'select public.crew_workload(14)'],
    ['owner', 'select public.current_person()'],
    ['owner', 'select public.edit_board(30)'],
    ['owner', 'select public.edit_folders((select array_agg(id) from (select id from public.edits order by created_at desc limit 40) x))'],
    ['owner', 'select public.feed_needs()'],
    ['owner', 'select public.gear_desk()'],
    ['owner', 'select public.gear_shoots()'],
    ['owner', 'select public.job_brief((select id from public.shoots order by day desc limit 1), null)'],
    ['owner', 'select public.job_brief(null, (select group_id from public.tickets where group_id is not null order by day desc limit 1))'],
    ['owner', 'select public.lead_cleanup_state()'],
    ['owner', 'select public.lead_notes((select id from public.shoots order by day desc limit 1))'],
    ['owner', 'select public.leads_fresh()'],
    
    ['owner', 'select public.mega_last_run_at()'],
    
    ['owner', 'select public.pay_period_preview((select id from public.pay_periods order by created_at desc limit 1))'],
    ['owner', 'select public.payroll_ready_count()'],
    ['owner', 'select public.research_stats(30)'],
    ['owner', 'select public.research_stats(365)'],
    ['owner', 'select public.retainer_mix()'],
    ['owner', 'select public.sales_due()'],
    ['owner', 'select public.schedule_lanes(public.central_today() - 7, public.central_today() + 41)'],
    ['owner', 'select public.schedule_shoots(public.central_today() - 7, public.central_today() + 41)'],
    ['owner', 'select public.search_all(''st'', 20)'],
    ['owner', 'select public.search_all(''wedding'', 20)'],
    ['owner', 'select public.shoot_extras((select id from public.shoots order by day desc limit 1))'],
    ['owner', 'select public.shoot_folder((select id from public.shoots order by day desc limit 1))'],
    ['owner', 'select public.shoot_page((select id from public.shoots order by day desc limit 1))'],
    ['owner', 'select public.stage_tags_page()'],
    ['owner', 'select public.task_folders()'],
    ['owner', 'select public.team_board()'],
    ['owner', 'select public.team_cards(null)'],
    ['owner', 'select public.team_cards((select id from public.people where role = ''crew'' order by name limit 1))'],
    ['owner', 'select public.team_list()'],
    ['owner', 'select public.team_look()'],
    ['owner', 'select public.team_person_shoots((select id from public.people where role = ''crew'' order by name limit 1), 30)'],
    ['owner', 'select public.team_schedule(14)'],
    ['owner', 'select public.team_week((public.central_today() - extract(isodow from public.central_today())::int + 1))'],
    ['owner', 'select public.ticket_briefs((select array_agg(id) from (select id from public.tickets order by day desc limit 40) x))'],
    ['owner', 'select public.ticket_links((select array_agg(id) from (select id from public.tickets order by day desc limit 40) x))'],
    ['owner', 'select public.tm_inbox()'],
    ['owner', 'select public.tm_list()'],
    ['owner', 'select public.unclaimed_names()'],
    ['owner', 'select public.who_is_free(public.central_today())'],
    ['partner', 'select public.schedule_lanes(public.central_today() - 7, public.central_today() + 41)'],
    ['partner', 'select public.edit_board(30)'],
    ['partner', 'select public.team_cards(null)'],
    ['partner', 'select public.tm_list()'],
    ['partner', 'select public.research_stats(30)'],
    ['crew', 'select public.current_person()'],
    ['crew', 'select public.my_offers()'],
    ['crew', 'select public.my_week((public.central_today() - extract(isodow from public.central_today())::int + 1))'],
    ['crew', 'select public.my_pay_summary(date_trunc(''month'', public.central_today())::date)'],
    ['crew', 'select public.my_pay_statements()'],
    ['crew', 'select public.my_footage_folders()'],
    ['crew', 'select public.mega_me()'],
    ['crew', 'select public.onboarding_progress()'],
    ['crew', 'select public.my_claim()'],
    ['crew', 'select public.crew_flow()'],
    ['crew', 'select public.home_briefs()'],
    ['crew', 'select public.feed_needs()'],
    ['crew', 'select public.schedule_shoots(public.central_today() - 7, public.central_today() + 41)'],
    ['crew', 'select public.edit_board(30)'],
    ['crew', 'select public.team_list()'],
    ['crew', 'select public.search_all(''st'', 20)'],
    ['crew', 'select public.gear_desk()'],
    ['owner', 'select public.calendar_feed_get()']];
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
    -- F69: a call that raises prints "err" (perf-home.sh fails on it) instead of stopping the run.
    begin
      for k in 0 .. 5 loop
        t0 := clock_timestamp();
        execute calls[i][2];
        ms := extract(epoch from clock_timestamp() - t0) * 1000;
        if k > 0 then best := least(coalesce(best, ms), ms); end if;
      end loop;
    exception when others then
      raise notice 'perf % % err:%', rpad(substring(calls[i][2] from 'public\.([a-z_]+)'), 20), rpad(calls[i][1], 8), sqlerrm;
      execute 'reset role';
      continue;
    end;
    execute 'reset role';
    raise notice 'perf % % %', rpad(substring(calls[i][2] from 'public\.([a-z_]+)'), 20), rpad(calls[i][1], 8), round(best, 1);
  end loop;
end $$;
