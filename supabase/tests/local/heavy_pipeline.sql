-- Extra heavy data for the Pipeline (F39, 0057), loaded by scripts/perf-home.sh after heavy.sql:
-- links about half of the heavy shoots to heavy leads (shoot_leads), adds a stage history and
-- 300 agent lead reports this month. Local throwaway database only.
do $$
declare
  ag uuid;
begin
  insert into public.sales_agents (name, kind, owner_chat_match) values ('Perf Agent', 'research', '{perf}') on conflict (name) do nothing;
  ag := (select id from public.sales_agents where name = 'Perf Agent');
  update public.leads_mirror set owner_chat = 'perf chat' where notion_id like 'perf-lead-%' and owner_chat is null;
  insert into public.shoot_leads (shoot_id, lead_notion_id)
    select s.id, l.notion_id
      from (select id, row_number() over (order by day, id) as n from public.shoots where title like 'Perf shoot %') s
      join (select notion_id, row_number() over (order by notion_id) as n from public.leads_mirror where notion_id like 'perf-lead-%') l
        on l.n = s.n * 2
    on conflict (shoot_id) do nothing;
  insert into public.deal_stage_log (lead_id, stage, at)
    select l.notion_id, st, now() - make_interval(days => (k % 40))
      from public.leads_mirror l, unnest(array['Warm', 'Quoted', 'Booked']) st, generate_series(1, 2) k
     where l.notion_id like 'perf-lead-%';
  insert into public.agent_reports (agent_id, kind, title, src_key, data, at)
    select ag, 'lead', 'Perf found ' || k, 'perf-lead-report-' || k || '-' || gen_random_uuid(), jsonb_build_object('niche', 'Dental'),
           now() - make_interval(hours => k % 200)
      from generate_series(1, 300) k;
  -- F50: a year of Remote taps (remote_runs) and agent reports from every agent, so remote_panel's
  -- log, agent_runs and per-agent last report show their cost locally.
  insert into public.remote_runs (action, status, result, detail, started_at, done_at)
    select (array['sync', 'leads', 'brain', 'autopilot', 'agent', 'tell', 'all'])[1 + k % 7], 'ok', 'Perf run ' || k,
           case when k % 7 in (4, 5) then jsonb_build_object('agent_id', a.id, 'agent', a.name) end,
           now() - make_interval(mins => k * 25), now() - make_interval(mins => k * 25)
      from generate_series(1, 20000) k
      join (select id, name, row_number() over (order by id) - 1 as n, count(*) over () as c from public.sales_agents) a on a.n = k % a.c;
  insert into public.agent_reports (agent_id, kind, title, src_key, at)
    select a.id, 'note', 'Perf note ' || k, 'perf-note-' || k || '-' || gen_random_uuid(), now() - make_interval(mins => k * 30)
      from generate_series(1, 20000) k
      join (select id, row_number() over (order by id) - 1 as n, count(*) over () as c from public.sales_agents) a on a.n = k % a.c;
end $$;
analyze;
