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
end $$;
analyze;
