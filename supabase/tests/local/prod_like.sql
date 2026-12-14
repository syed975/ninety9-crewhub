-- Prod-like data for scripts/test-rls-local.sh --prod-like (F24). Committed rows that look
-- like a busy live day: open jobs today for every part, other crew's shoots and edits, posts,
-- notifications, requests, hours, sync errors. rls.sql must still print RLS OK on top of them,
-- so no check can depend on "only test rows exist" (Home's 4-job list broke on prod, 12/11).
-- Local throwaway database only. Never run this on staging or prod.
do $$
declare
  own uuid := gen_random_uuid();
  cl uuid := gen_random_uuid();
  crew uuid[] := array[gen_random_uuid(), gen_random_uuid(), gen_random_uuid()];
  s uuid;
  i int;
  d0 date := public.central_today();
begin
  insert into public.people (id, name, role) values (own, 'Real Owner', 'owner');
  insert into public.people (id, name, role, skills) values
    (crew[1], 'Real Crew One', 'crew', '{Video}'), (crew[2], 'Real Crew Two', 'crew', '{Photo}'),
    (crew[3], 'Real Editor', 'crew', '{Editing}');
  insert into public.clients (id, name) values (cl, 'Real Client');
  for i in 0..11 loop
    s := gen_random_uuid();
    insert into public.shoots (id, client_id, title, kind, day, start_time, place, status)
      values (s, cl, 'Real shoot ' || i, case i % 3 when 0 then 'Video' when 1 then 'Photo' else null end,
              d0 + (i / 3), (8 + i % 9) || ' AM', 'Real place ' || i, 'scheduled');
    insert into public.tickets (shoot_id, client_id, part, kind, title, day, start_time, status, est_hours)
      values (s, cl, 'shoot', case i % 3 when 0 then 'Video' when 1 then 'Photo' else null end, 'Real shoot ' || i, d0 + (i / 3), (8 + i % 9) || ' AM', 'open', 2);
    insert into public.tickets (shoot_id, client_id, part, kind, title, day, start_time, status, person_id, est_hours)
      values (s, cl, 'shoot', 'Video', 'Real shoot ' || i, d0 + (i / 3), (8 + i % 9) || ' AM', 'grabbed', crew[1 + i % 3], 2);
    insert into public.tickets (client_id, part, title, due, status, est_hours)
      values (cl, case i % 2 when 0 then 'edit' else 'design' end, 'Real post job ' || i, d0 + (i / 4), 'open', 3);
    insert into public.edits (person_id, project, client_name, due, status)
      values (crew[1 + i % 3], 'Real edit ' || i, 'Real Client', d0 + (i % 5) - 1, case i % 3 when 0 then 'In review' else 'In progress' end);
    insert into public.board (author_id, body, pinned) values (own, 'Real post ' || i, i < 2);
    insert into public.needs (person_id, kind, body) values (crew[1 + i % 3], 'Other', 'Real request ' || i);
    insert into public.hours (person_id, date, hours) values (crew[1 + i % 3], d0 - (i % 7), 3);
    insert into public.crew_tasks (title, person_id, due, created_by) values ('Real task ' || i, crew[1 + i % 3], d0 + (i % 4) - 1, own);
  end loop;
  -- New bookings (Home shows 3) and a MEGA backlog bigger than one claim batch (25).
  insert into public.booking_intake (notion_id, client, service, status, submitted_at)
    select 'real-intake-' || g, 'Real Booker ' || g, 'Video', 'New', now() - make_interval(hours => g) from generate_series(1, 5) g;
  insert into public.tickets (client_id, part, title, due, status, person_id, est_hours)
    select cl, 'edit', 'Real backlog edit ' || g, d0 + 3, 'grabbed', crew[3], 2 from generate_series(1, 40) g;
  insert into public.sync_state (source, last_error) values ('notion_leads', 'Leads not shared with the CrewHub Notion connection')
    on conflict (source) do update set last_error = excluded.last_error;
  insert into public.sync_log (source, ok, message) select 'notion_leads', false, 'Leads not shared with the CrewHub Notion connection' from generate_series(1, 20);
end $$;
