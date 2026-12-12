-- Heavy data for scripts/perf-home.sh (F31). Loaded on top of prod_like.sql in a throwaway local
-- database: about a year of work (300 shoots, ~2,000 tickets, 800 leads, 30 people, 5,000
-- notifications, 50,000 sync_log rows) so slow owner Home queries show up locally.
-- scripts/perf-home.sh loads it SCALE times (default 1; SCALE=5 is a few years of data).
-- Also links a sign-in to the prod-like owner, one crew and one partner for the timings.
-- Local throwaway database only. Never run this on staging or prod.
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000f3101', 'perf-owner@example.test'),
  ('00000000-0000-0000-0000-0000000f3102', 'perf-crew@example.test'),
  ('00000000-0000-0000-0000-0000000f3103', 'perf-partner@example.test')
on conflict (id) do nothing;

do $$
declare
  d0 date := public.central_today();
  own uuid := (select id from public.people where role = 'owner' and active order by created_at limit 1);
  ppl uuid[];
  cls uuid[];
  s uuid;
  g uuid;
  sday date;
  i int;
  b int;
  n int;
begin
  if own is null then
    insert into public.people (name, role) values ('Perf Owner', 'owner') returning id into own;
  end if;
  update public.people set auth_user_id = '00000000-0000-0000-0000-0000000f3101', email = 'perf-owner@example.test' where id = own;
  b := (select count(*) from public.clients where name = 'Perf Client 1'); -- earlier loads (perf-home.sh SCALE=n)

  insert into public.people (name, role, skills, color)
    select 'Perf Person ' || k, case when k <= 2 then 'partner' else 'crew' end,
           (case k % 4 when 0 then '{Video}' when 1 then '{Photo}' when 2 then '{Editing}' else '{Video,Photo}' end)::text[], '#336699'
      from generate_series(1, 26) k;
  if b = 0 then
    update public.people set auth_user_id = '00000000-0000-0000-0000-0000000f3102', email = 'perf-crew@example.test' where name = 'Perf Person 3';
    update public.people set auth_user_id = '00000000-0000-0000-0000-0000000f3103', email = 'perf-partner@example.test' where name = 'Perf Person 1';
  end if;
  select array_agg(id order by created_at desc, name) into ppl from (select id, created_at, name from public.people where role <> 'owner' order by created_at desc limit 28) x;
  insert into public.clients (name, private) select 'Perf Client ' || k, k % 8 = 0 from generate_series(1, 40) k;
  select array_agg(id order by created_at desc, name) into cls from (select id, created_at, name from public.clients order by created_at desc limit 40) x;

  -- 300 shoots from 5 months back to 2 months ahead. Each job: 4 shoot parts (one open) and
  -- 2 edit parts, sharing one group_id like real jobs.
  for i in 1..300 loop
    s := gen_random_uuid();
    g := gen_random_uuid();
    sday := d0 - 150 + (i * 7 / 10);
    insert into public.shoots (id, client_id, title, kind, day, start_time, place, status, crew_ids)
      values (s, cls[1 + i % 40], 'Perf shoot ' || i, case i % 2 when 0 then 'Video' else 'Photo' end, sday,
              (8 + i % 9) || ':00 AM', 'Perf place ' || i,
              case when i % 17 = 0 then 'cancelled' when sday < d0 then 'done' when i % 5 = 0 then 'tentative' else 'scheduled' end,
              case when i % 3 = 0 then array[ppl[1 + i % 28]] else '{}'::uuid[] end);
    for n in 1..4 loop
      insert into public.tickets (group_id, shoot_id, client_id, part, kind, title, day, start_time, status, person_id, est_hours, is_test)
        values (g, s, cls[1 + i % 40], 'shoot', 'Video', 'Perf shoot ' || i, sday, (8 + i % 9) || ':00 AM',
                case when n = 1 then 'open' when n = 4 and i % 4 = 0 then 'cancelled' else 'grabbed' end,
                case when n = 1 then null else ppl[1 + (i + n) % 28] end, 2, i % 23 = 0);
    end loop;
    insert into public.tickets (group_id, shoot_id, client_id, part, title, due, status, person_id, est_hours)
      select g, s, cls[1 + i % 40], 'edit', 'Perf edit ' || i || '-' || k, sday + 10,
             case when k = 1 then 'open' when sday < d0 - 20 then 'done' else 'in_progress' end,
             case when k = 1 then null else ppl[1 + (i + k) % 28] end, 3
        from generate_series(1, 2) k;
  end loop;
  -- The rest of ~2,000 tickets: post jobs on their own (no shoot).
  insert into public.tickets (client_id, part, title, due, status, person_id, est_hours)
    select cls[1 + k % 40], case k % 2 when 0 then 'edit' else 'design' end, 'Perf post ' || k, d0 - 100 + k / 2,
           case k % 5 when 0 then 'open' when 1 then 'grabbed' else 'done' end, case when k % 5 = 0 then null else ppl[1 + k % 28] end, 2
      from generate_series(1, 200) k;

  insert into public.edits (person_id, project, client_name, due, status, revisions)
    select ppl[1 + k % 28], 'Perf edit ' || k, 'Perf Client ' || (1 + k % 40), d0 - 120 + k / 3,
           case when k < 300 then 'Delivered' when k % 3 = 0 then 'In review' else 'In progress' end, k % 3
      from generate_series(1, 400) k;
  insert into public.hours (person_id, date, hours) select ppl[1 + k % 28], d0 - (k % 120), 1 + k % 5 from generate_series(1, 1500) k;
  insert into public.hours_pay (hours_id, status, rate_at_time)
    select h.id, case (row_number() over (order by h.id)) % 4 when 0 then 'pending' when 1 then 'approved' else 'paid' end, 25
      from public.hours h where not exists (select 1 from public.hours_pay x where x.hours_id = h.id);
  insert into public.rsvps (person_id, shoot_id, answer, checked_in_at)
    select distinct on (t.person_id, t.shoot_id) t.person_id, t.shoot_id, 'yes', case when t.day = d0 then now() end
      from public.tickets t where t.person_id is not null and t.shoot_id is not null
    on conflict do nothing;
  insert into public.needs (person_id, kind, body, status)
    select ppl[1 + k % 28], 'Other', 'Perf request ' || k, case k % 3 when 0 then 'open' else 'done' end from generate_series(1, 150) k;
  insert into public.booking_intake (notion_id, client, service, status, submitted_at)
    select 'perf-intake-' || b || '-' || k, 'Perf Booker ' || k, 'Video', case k % 2 when 0 then 'New' else 'Done' end, now() - make_interval(hours => k)
      from generate_series(1, 60) k;

  insert into public.leads_mirror (notion_id, business, stage, status, warm, job_value, source, next_follow_up, deal_stage,
                                   deal_date, move_due, pay_status, edited_at, synced_at)
    select 'perf-lead-' || b || '-' || k, 'Perf Biz ' || k, k % 6,
           case k % 4 when 0 then 'New' when 1 then 'Contacted' when 2 then 'Won' else 'Lost' end, k % 3 = 0, 500 + k, 'Cold email',
           d0 + (k % 30) - 15, case k % 5 when 0 then 'Booked' when 1 then 'Quoted' when 2 then 'Delivered' end,
           d0 + (k % 60) - 30, d0 + (k % 10) - 5, case k % 3 when 0 then 'Unpaid' when 1 then 'Paid' end,
           now() - make_interval(hours => k), now()
      from generate_series(1, 800) k;
  insert into public.notifications (person_id, kind, title, read_at, created_at)
    select case when k % 3 = 0 then own else ppl[1 + k % 28] end, 'perf', 'Perf note ' || k,
           case when k % 4 <> 0 then now() end, now() - make_interval(mins => k)
      from generate_series(1, 5000) k;
  insert into public.sync_log (source, ok, message, at)
    select case k % 4 when 0 then 'notion_leads' when 1 then 'notion_shoots' when 2 then 'brain' else 'slack' end, k % 7 <> 0,
           case when k % 7 = 0 then 'Perf error ' || (k % 13) else 'ok' end, now() - make_interval(mins => k)
      from generate_series(1, 50000) k;
end $$;
analyze;
