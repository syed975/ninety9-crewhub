-- Fixture rows for Command in Slate (0034): STAGING AND LOCAL ONLY. Made-up businesses,
-- no real lead data. Paste into the staging SQL editor after 0034 has run.
-- Refuses to run where leads_mirror already holds real (non-fixture) rows, i.e. production.
-- Safe to run twice (fixed ids, on conflict do update). Remove with:
--   delete from public.leads_mirror where notion_id like 'fixture-%';
do $$
begin
  if exists (select 1 from public.leads_mirror where notion_id not like 'fixture-%') then
    raise exception 'leads_mirror has real rows: this looks like production. Fixtures not loaded.';
  end if;
end $$;

insert into public.leads_mirror (notion_id, business, stage, status, warm, job_value, source, next_follow_up, url,
                                 deal_stage, owner_chat, deal_date, crew, next_move, move_due, pay_status, deposit, pay_due, collected, paid_on) values
  ('fixture-lead-01', 'Fixture Dental Studio', 10, 'Proposal sent', true, 900, 'Thumbtack', public.central_today() - 1, null,
   'Deposit', 'Marketplace Closer', public.central_today() + 9, 'Fixture Crew', 'Send the deposit link', public.central_today(), 'Deposit due', 450, public.central_today() + 2, null, null),
  ('fixture-lead-02', 'Fixture Gym Co', 12, 'Won', true, 1200, 'Referral', null, null,
   'Booked', 'Zuhayr', public.central_today() + 3, 'Fixture Crew', 'Confirm call time', public.central_today() + 1, 'Balance due', 600, public.central_today() + 3, 600, public.central_today() - 2),
  ('fixture-lead-03', 'Fixture Bakery', 8, 'Meeting booked', true, 500, 'Google Profile', public.central_today() + 2, null,
   'Quoted', 'Email Manager', public.central_today() + 20, null, 'Follow up on the quote', public.central_today() + 2, null, null, null, null, null),
  ('fixture-lead-04', 'Fixture Realty', 6, 'Contacted', true, null, 'LinkedIn', public.central_today() + 5, null,
   'Warm', 'LinkedIn', null, null, 'Ask for a call', public.central_today() + 4, null, null, null, null, null),
  ('fixture-lead-05', 'Fixture Masjid Event', 9, 'Meeting booked', true, 750, 'Referral', public.central_today(), null,
   'Yes', 'Zuhayr', public.central_today() + 12, '?', 'Send the contract', public.central_today() - 1, 'Deposit overdue', 375, public.central_today() - 1, null, null),
  ('fixture-lead-06', 'Fixture Coffee', 4, 'Contacted', false, null, 'Cold email or DM', public.central_today() + 3, null,
   null, null, null, null, null, null, null, null, null, null, null),
  ('fixture-lead-07', 'Fixture Wedding', 11, 'Proposal sent', true, 2400, 'Thumbtack', public.central_today() - 3, null,
   'Signed', 'Marketplace Closer', public.central_today() + 30, null, 'Book the crew', public.central_today() + 5, 'Deposit paid', 1200, null, 1200, public.central_today() - 1)
on conflict (notion_id) do update set
  business = excluded.business, stage = excluded.stage, status = excluded.status, warm = excluded.warm,
  job_value = excluded.job_value, source = excluded.source, next_follow_up = excluded.next_follow_up,
  deal_stage = excluded.deal_stage, owner_chat = excluded.owner_chat, deal_date = excluded.deal_date, crew = excluded.crew,
  next_move = excluded.next_move, move_due = excluded.move_due, pay_status = excluded.pay_status, deposit = excluded.deposit,
  pay_due = excluded.pay_due, collected = excluded.collected, paid_on = excluded.paid_on, synced_at = now();

-- Two fixed tasks for Zuhayr, so Tasks on staging never depends on what the brain sync wrote:
--   * 'fixture-task-01': a brain snapshot task (merged into brain_snapshot.tasks.zuhayr; the
--     row is made if staging has none). Keeps every other snapshot key as it is.
--   * 'todo:00000000-0000-4000-8000-00000000f034': a personal to-do (office_todos).
-- Both start not done on every seed. Remove with:
--   delete from public.office_task_done where task_key in ('fixture-task-01', 'todo:00000000-0000-4000-8000-00000000f034');
--   delete from public.office_todos where id = '00000000-0000-4000-8000-00000000f034';
--   update public.brain_snapshot set data = jsonb_set(data, '{tasks,zuhayr}', coalesce((select jsonb_agg(x)
--     from jsonb_array_elements(public.cc_list(data -> 'tasks' -> 'zuhayr')) x where x ->> 'key' <> 'fixture-task-01'), '[]')) where id = 1;
with t as (select jsonb_build_object('key', 'fixture-task-01', 'title', 'Fixture task: send the call sheet',
                                     'detail', 'Staging fixture', 'due', public.central_today()::text, 'pri', 1, 'source', 'Tasks') as task)
insert into public.brain_snapshot as b (id, data)
select 1, jsonb_build_object('tasks', jsonb_build_object('zuhayr', jsonb_build_array(t.task))) from t
on conflict (id) do update set data = jsonb_set(
  case when jsonb_typeof(b.data -> 'tasks') = 'object' then b.data
       else b.data || '{"tasks": {}}'::jsonb end,
  '{tasks,zuhayr}',
  coalesce((select jsonb_agg(x) from jsonb_array_elements(public.cc_list(b.data -> 'tasks' -> 'zuhayr')) x
             where x ->> 'key' <> 'fixture-task-01'), '[]'::jsonb) || jsonb_build_array((select task from t)));

insert into public.office_todos (id, title) values ('00000000-0000-4000-8000-00000000f034', 'Fixture to-do: charge the batteries')
on conflict (id) do update set title = excluded.title;

delete from public.office_task_done where task_key in ('fixture-task-01', 'todo:00000000-0000-4000-8000-00000000f034');
