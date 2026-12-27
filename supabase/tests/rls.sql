-- supabase/tests/rls.sql — crew must never read money or other people's rows.
--
-- How to run: paste the whole file into the Supabase SQL editor (staging first) and run.
-- Everything happens inside a transaction that is rolled back, so no test data is left.
-- Success prints "RLS OK". Any failure raises an error naming the broken rule.

begin;

-- Live test mode (settings.show_test_tickets) lets crew see is_test tickets; the checks
-- below assume it's off. Turned off inside this rolled-back transaction only.
update public.settings set show_test_tickets = false where id = 1;

-- Test people (invited first, so the invite-only gate lets their auth accounts in).
insert into public.people (id, name, email, role) values
  ('00000000-0000-0000-0000-0000000000a1', 'Test Owner',   'rls-owner@example.test',   'owner'),
  ('00000000-0000-0000-0000-0000000000b1', 'Test Partner', 'rls-partner@example.test', 'partner'),
  ('00000000-0000-0000-0000-0000000000c1', 'Test Crew A',  'rls-crew-a@example.test',  'crew'),
  ('00000000-0000-0000-0000-0000000000c2', 'Test Crew B',  'rls-crew-b@example.test',  'crew');

insert into auth.users (id, email, aud, role) values
  ('00000000-0000-0000-0000-00000000aaaa', 'rls-owner@example.test',   'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-00000000bbbb', 'rls-partner@example.test', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-00000000cccc', 'rls-crew-a@example.test',  'authenticated', 'authenticated');

insert into public.pay_rates (person_id, hourly_rate) values
  ('00000000-0000-0000-0000-0000000000c1', 25),
  ('00000000-0000-0000-0000-0000000000c2', 30);

-- M2 test data (0005): a client, a shoot, tickets, hours, pay status, availability, edits.
insert into auth.users (id, email, aud, role) values
  ('00000000-0000-0000-0000-00000000dddd', 'rls-crew-b@example.test', 'authenticated', 'authenticated');
insert into public.clients (id, name) values ('00000000-0000-0000-0000-00000000c11e', 'RLS Test Client');
insert into public.shoots (id, client_id, title, day) values
  ('00000000-0000-0000-0000-0000000005a0', '00000000-0000-0000-0000-00000000c11e', 'RLS shoot', current_date + 3);
insert into public.tickets (id, group_id, shoot_id, client_id, part, title, status, person_id, is_test) values
  ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-00000000aa01', '00000000-0000-0000-0000-0000000005a0', '00000000-0000-0000-0000-00000000c11e', 'shoot', 'Job 1', 'open', null, false),
  ('00000000-0000-0000-0000-0000000000f2', '00000000-0000-0000-0000-00000000aa01', '00000000-0000-0000-0000-0000000005a0', '00000000-0000-0000-0000-00000000c11e', 'edit', 'Job 1 – edit', 'open', null, false),
  ('00000000-0000-0000-0000-0000000000f3', '00000000-0000-0000-0000-00000000aa03', null, '00000000-0000-0000-0000-00000000c11e', 'design', 'Job 3', 'open', null, false),
  ('00000000-0000-0000-0000-0000000000f4', '00000000-0000-0000-0000-00000000aa04', null, '00000000-0000-0000-0000-00000000c11e', 'edit', 'Job 4 (B has it)', 'grabbed', '00000000-0000-0000-0000-0000000000c2', false),
  ('00000000-0000-0000-0000-0000000000f5', '00000000-0000-0000-0000-00000000aa05', null, '00000000-0000-0000-0000-00000000c11e', 'shoot', 'Test ticket', 'open', null, true);
insert into public.hours (id, person_id, date, hours) values
  ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000c1', current_date, 2),
  ('00000000-0000-0000-0000-0000000000e2', '00000000-0000-0000-0000-0000000000c1', current_date, 1),
  ('00000000-0000-0000-0000-0000000000e3', '00000000-0000-0000-0000-0000000000c2', current_date, 5);
insert into public.hours_pay (hours_id, status, rate_at_time) values
  ('00000000-0000-0000-0000-0000000000e1', 'approved', 25),
  ('00000000-0000-0000-0000-0000000000e3', 'paid', 30);
insert into public.availability (person_id, day, slots) values
  ('00000000-0000-0000-0000-0000000000c2', current_date, '{"9":"free"}');
insert into public.edits (person_id, project) values ('00000000-0000-0000-0000-0000000000c2', 'B edit');
-- M2b test data (0006): a second shoot crew A doesn't hold, and shot-list items on both.
insert into public.shoots (id, client_id, title, day) values
  ('00000000-0000-0000-0000-0000000005a1', '00000000-0000-0000-0000-00000000c11e', 'Shoot A does not hold', current_date + 4);
insert into public.shot_list (id, shoot_id, item) values
  ('00000000-0000-0000-0000-0000000051a0', '00000000-0000-0000-0000-0000000005a0', 'Wide of the room'),
  ('00000000-0000-0000-0000-0000000051a1', '00000000-0000-0000-0000-0000000005a1', 'Other shoot item');
-- HUB test data (0009): a Tentative (Quoted) shoot crew A is pencilled on, with an open ticket
-- and one held by B; a private client's Scheduled shoot B holds; owner hours; profiles;
-- a deliverable B holds.
insert into public.clients (id, name, private) values ('00000000-0000-0000-0000-00000000c12e', 'Private Person', true);
insert into public.shoots (id, client_id, title, kind, day, place, status, est_hours, crew_ids) values
  ('00000000-0000-0000-0000-0000000005a2', '00000000-0000-0000-0000-00000000c11e', 'Quoted shoot', 'Video', public.central_today() + 2, 'Plano', 'tentative', 4, '{00000000-0000-0000-0000-0000000000c1}'),
  ('00000000-0000-0000-0000-0000000005a3', '00000000-0000-0000-0000-00000000c12e', 'Smith proposal', 'Photo', public.central_today() + 5, '1 Home St', 'scheduled', 3, '{}');
insert into public.tickets (id, group_id, shoot_id, client_id, part, title, kind, day, status, person_id, est_hours) values
  ('00000000-0000-0000-0000-0000000000f6', '00000000-0000-0000-0000-00000000aa06', '00000000-0000-0000-0000-0000000005a2', '00000000-0000-0000-0000-00000000c11e', 'shoot', 'Quoted shoot', 'Video', public.central_today() + 2, 'open', null, 4),
  ('00000000-0000-0000-0000-0000000000f7', '00000000-0000-0000-0000-00000000aa06', '00000000-0000-0000-0000-0000000005a2', '00000000-0000-0000-0000-00000000c11e', 'shoot', 'Quoted shoot', 'Video', public.central_today() + 2, 'grabbed', '00000000-0000-0000-0000-0000000000c2', 4),
  ('00000000-0000-0000-0000-0000000000f8', '00000000-0000-0000-0000-00000000aa08', '00000000-0000-0000-0000-0000000005a3', '00000000-0000-0000-0000-00000000c12e', 'shoot', 'Smith proposal', 'Photo', public.central_today() + 5, 'grabbed', '00000000-0000-0000-0000-0000000000c2', 3);
insert into public.hours (id, person_id, date, hours) values
  ('00000000-0000-0000-0000-0000000000e4', '00000000-0000-0000-0000-0000000000a1', current_date, 6);
insert into public.profiles (person_id, phone) values
  ('00000000-0000-0000-0000-0000000000a1', '555-0100'),
  ('00000000-0000-0000-0000-0000000000c2', '555-0102');
insert into public.deliverables (id, client, project, type, holder_id) values
  ('00000000-0000-0000-0000-0000000000d1', 'RLS Test Client', 'Reel', 'video', '00000000-0000-0000-0000-0000000000c2');
insert into public.needs (id, person_id, kind, body) values
  ('00000000-0000-0000-0000-0000000000a9', '00000000-0000-0000-0000-0000000000c1', 'Edit help', 'Need the LUT');

-- 1. Open sign-in (0012): a stranger gets a login, but it isn't linked to anyone.
-- Two crew rows with no email (names only), for the claim tests in section 6.
insert into public.people (id, name, role) values
  ('00000000-0000-0000-0000-0000000000c3', 'Test Nameonly',  'crew'),
  ('00000000-0000-0000-0000-0000000000c4', 'Test Nameonly2', 'crew');
insert into auth.users (id, email, aud, role) values
  ('00000000-0000-0000-0000-00000000eeee', 'rls-stranger@example.test',  'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-00000000ffff', 'rls-stranger2@example.test', 'authenticated', 'authenticated');
do $$
begin
  if exists (select 1 from public.people where auth_user_id in
             ('00000000-0000-0000-0000-00000000eeee', '00000000-0000-0000-0000-00000000ffff')) then
    raise exception 'FAIL: a stranger login got linked to a person';
  end if;
end $$;

-- 2. Crew A: sees only their own people row, no pay rates, no audit log, no settings.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
begin
  if (select count(*) from public.people) <> 1 then raise exception 'FAIL: crew can see other people rows'; end if;
  if (select count(*) from public.people where email = 'rls-crew-a@example.test') <> 1 then raise exception 'FAIL: crew cannot see own row'; end if;
  if (select count(*) from public.pay_rates) <> 0 then raise exception 'FAIL: crew can read pay_rates'; end if;
  if (select count(*) from public.audit_log) <> 0 then raise exception 'FAIL: crew can read audit_log'; end if;
  if (select count(*) from public.settings) <> 0 then raise exception 'FAIL: crew can read settings'; end if;
  if (select count(*) from public.current_person()) <> 1 then raise exception 'FAIL: current_person() did not return crew A'; end if;
  begin
    update public.people set role = 'owner' where email = 'rls-crew-a@example.test';
    if exists (select 1 from public.people where email = 'rls-crew-a@example.test' and role = 'owner') then
      raise exception 'FAIL: crew promoted themselves to owner';
    end if;
  end;
  begin
    insert into public.pay_rates (person_id, hourly_rate) values ('00000000-0000-0000-0000-0000000000c1', 999);
    raise exception 'FAIL: crew inserted a pay rate';
  exception when insufficient_privilege then null;
  end;
end $$;


-- 2b. Crew A and the M2 tables: no money, no one else's rows, grabs only via grab_ticket().
do $$
declare n int; s record;
begin
  if (select count(*) from public.hours_pay) <> 0 then raise exception 'FAIL: crew can read hours_pay'; end if;
  if (select count(*) from public.hours) <> 2 then raise exception 'FAIL: crew sees other people''s hours'; end if;
  if (select count(*) from public.availability) <> 0 then raise exception 'FAIL: crew sees other people''s availability'; end if;
  if (select count(*) from public.edits) <> 0 then raise exception 'FAIL: crew sees other people''s edits'; end if;
  -- Count only this test's tickets: prod also holds real open tickets crew may see.
  if (select count(*) from public.tickets where id::text like '00000000-0000-0000-0000-%') <> 3 then raise exception 'FAIL: crew should see exactly the 3 open non-test test tickets'; end if;
  if exists (select 1 from public.tickets where is_test or (status <> 'open' and person_id is distinct from public.my_person_id())) then raise exception 'FAIL: crew sees test tickets or tickets someone else holds'; end if;
  if exists (select 1 from public.tickets where id = '00000000-0000-0000-0000-0000000000f4') then raise exception 'FAIL: crew sees a ticket someone else grabbed'; end if;
  update public.tickets set title = 'hacked' where id = '00000000-0000-0000-0000-0000000000f3';
  if exists (select 1 from public.tickets where title = 'hacked') then raise exception 'FAIL: crew edited a ticket directly'; end if;
  -- hours already approved can't be changed by crew
  update public.hours set hours = 9 where id = '00000000-0000-0000-0000-0000000000e1';
  if (select hours from public.hours where id = '00000000-0000-0000-0000-0000000000e1') <> 2 then raise exception 'FAIL: crew changed approved hours'; end if;
  -- grab shoot + edit together
  n := public.grab_ticket('00000000-0000-0000-0000-0000000000f1', true);
  if n <> 2 then raise exception 'FAIL: grab_ticket(shoot, with_edit) claimed % parts, expected 2', n; end if;
  if (select count(*) from public.edits) <> 1 then raise exception 'FAIL: grabbing the edit part did not create my edit'; end if;
  if not exists (select 1 from public.shoots where id = '00000000-0000-0000-0000-0000000005a0') then raise exception 'FAIL: crew cannot see the shoot they grabbed'; end if;
  -- (prod has real shoots) crew may only see shoots with an open ticket or one they hold
  if exists (select 1 from public.shoots sh where not exists (select 1 from public.tickets t where t.shoot_id = sh.id and (t.status = 'open' or t.person_id = public.my_person_id()))) then raise exception 'FAIL: crew sees a shoot with no open or own ticket'; end if;
  -- already grabbed (by me or by someone else) -> TICKET_TAKEN
  begin
    perform public.grab_ticket('00000000-0000-0000-0000-0000000000f4', false);
    raise exception 'FAIL: grabbed a ticket someone else holds';
  exception when others then if sqlerrm not like '%TICKET_TAKEN%' then raise; end if;
  end;
  begin
    perform public.grab_ticket('00000000-0000-0000-0000-0000000000f1', false);
    raise exception 'FAIL: grabbed the same ticket twice';
  exception when others then if sqlerrm not like '%TICKET_TAKEN%' then raise; end if;
  end;
  -- my_pay_summary: only crew A's 3 hours at $25
  select * into s from public.my_pay_summary();
  if s.hours_total <> 3 or s.est_pay <> 75 or s.approved <> 50 then
    raise exception 'FAIL: my_pay_summary wrong or not own-only (hours %, pay %, approved %)', s.hours_total, s.est_pay, s.approved;
  end if;
end $$;

-- 2c. Crew A and 0006: shot lists, checks and RSVPs only for shoots they hold
-- (after 2b, crew A holds shoot 5a0 through ticket f1, and not 5a1).
do $$
begin
  if (select count(*) from public.shot_list where shoot_id = '00000000-0000-0000-0000-0000000005a0') <> 1 then
    raise exception 'FAIL: crew cannot read the shot list for a shoot they hold'; end if;
  if (select count(*) from public.shot_list where shoot_id = '00000000-0000-0000-0000-0000000005a1') <> 0 then
    raise exception 'FAIL: crew reads the shot list of a shoot they do not hold'; end if;
  insert into public.shot_checks (person_id, shoot_id, item, item_id, done) values
    ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000005a0', 'Wide of the room', '00000000-0000-0000-0000-0000000051a0', true);
  begin
    insert into public.shot_checks (person_id, shoot_id, item, item_id, done) values
      ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000005a1', 'Other shoot item', '00000000-0000-0000-0000-0000000051a1', true);
    raise exception 'FAIL: crew ticked a shot list on a shoot they do not hold';
  exception when insufficient_privilege then null;
  end;
  insert into public.rsvps (person_id, shoot_id, answer) values
    ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000005a0', 'yes');
  begin
    insert into public.rsvps (person_id, shoot_id, answer) values
      ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000005a1', 'yes');
    raise exception 'FAIL: crew answered RSVP for a shoot they do not hold';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.shot_list (shoot_id, item) values ('00000000-0000-0000-0000-0000000005a0', 'crew added');
    raise exception 'FAIL: crew wrote to a shot list';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.people (name, email, role) values ('Sneaky', 'sneaky@example.test', 'crew');
    raise exception 'FAIL: crew invited someone';
  exception when insufficient_privilege then null;
  end;
  if (select count(*) from public.reviews) <> 0 then raise exception 'FAIL: crew reads reviews that are not theirs'; end if;
  begin
    insert into public.reviews (person_id, stars) values ('00000000-0000-0000-0000-0000000000c1', 5);
    raise exception 'FAIL: crew wrote a review';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.gear (name) values ('crew gear');
    raise exception 'FAIL: crew added gear';
  exception when insufficient_privilege then null;
  end;
  perform * from public.gear_board(); -- crew can see who has what
end $$;

-- 2d. Crew and the M4 sync pieces (0008): no server config, no server-only functions.
do $$
begin
  begin
    if (select count(*) from public.app_config) <> 0 then raise exception 'FAIL: crew can read app_config'; end if;
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.grab_ticket_as('00000000-0000-0000-0000-00000000aaaa', '00000000-0000-0000-0000-0000000000f3', false);
    raise exception 'FAIL: crew can call grab_ticket_as';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.check_cron_secret('guess');
    raise exception 'FAIL: crew can call check_cron_secret';
  exception when insufficient_privilege then null;
  end;
end $$;

-- 2e. Crew A and the HUB (0009/0010): Tentative shoots hidden, private clients by job type,
-- no one else's page, no workload, no writes to modules / hub text / replies / deliverables.
do $$
declare n int;
begin
  -- Tentative (Quoted) shoots and their tickets never reach crew, even open ones.
  if exists (select 1 from public.shoots where id = '00000000-0000-0000-0000-0000000005a2') then raise exception 'FAIL: crew sees a Tentative shoot'; end if;
  if exists (select 1 from public.tickets where id = '00000000-0000-0000-0000-0000000000f6') then raise exception 'FAIL: crew sees an open ticket on a Tentative shoot'; end if;
  if exists (select 1 from public.team_board() where ticket_id = '00000000-0000-0000-0000-0000000000f7') then raise exception 'FAIL: team_board shows a Tentative shoot'; end if;
  begin
    perform public.grab_ticket('00000000-0000-0000-0000-0000000000f6', false);
    raise exception 'FAIL: crew grabbed a ticket on a Tentative shoot';
  exception when others then if sqlerrm not like '%TICKET_TAKEN%' then raise; end if;
  end;
  -- Team HUB schedule: Scheduled only; private client = job type, no name, no address.
  if not exists (select 1 from public.team_schedule(14) where shoot_id = '00000000-0000-0000-0000-0000000005a0' and client = 'RLS Test Client') then
    raise exception 'FAIL: team_schedule misses a confirmed shoot'; end if;
  if exists (select 1 from public.team_schedule(14) where shoot_id = '00000000-0000-0000-0000-0000000005a2') then raise exception 'FAIL: team_schedule shows a Tentative shoot'; end if;
  if exists (select 1 from public.team_schedule(14) where title = 'Smith proposal' or client = 'Private Person' or place = '1 Home St') then
    raise exception 'FAIL: team_schedule leaks a private client'; end if;
  if not exists (select 1 from public.team_schedule(14) where shoot_id = '00000000-0000-0000-0000-0000000005a3' and title = 'Photo' and crew = 'Test') then
    raise exception 'FAIL: team_schedule should show the private shoot as its job type with crew'; end if;
  if exists (select 1 from public.team_board() where title = 'Smith proposal' or client = 'Private Person') then raise exception 'FAIL: team_board leaks a private client'; end if;
  -- Team list: everyone, no money columns exist on it.
  if (select count(*) from public.team_list() where name in ('Test Owner', 'Test Partner', 'Test Crew A', 'Test Crew B')) <> 4 then raise exception 'FAIL: team_list incomplete'; end if;
  if exists (select 1 from information_schema.routines r join information_schema.parameters p on p.specific_name = r.specific_name
              where r.routine_name in ('team_list', 'team_schedule', 'team_board') and p.parameter_mode = 'OUT' and p.parameter_name ~ 'rate|pay|price') then
    raise exception 'FAIL: a team function returns money'; end if;
  -- Team pages: crew only open their own.
  if (select count(*) from public.profiles) <> 0 then raise exception 'FAIL: crew reads other people''s profiles'; end if;
  if (select count(*) from public.crew_workload(14)) <> 0 then raise exception 'FAIL: crew can read crew_workload (quoted hours)'; end if;
  if (select count(*) from public.deliverables) <> 0 then raise exception 'FAIL: crew reads deliverables they do not hold'; end if;
  begin
    insert into public.deliverables (project) values ('crew deliverable');
    raise exception 'FAIL: crew added a deliverable';
  exception when insufficient_privilege then null;
  end;
  -- Modules: crew read the registry, can't change it.
  if (select count(*) from public.modules) = 0 then raise exception 'FAIL: crew cannot read modules'; end if;
  update public.modules set enabled = false, roles = '{crew}' where key = 'pay';
  if exists (select 1 from public.modules where key = 'pay' and (not enabled or roles = '{crew}')) then raise exception 'FAIL: crew changed a module'; end if;
  -- 0019: crew can't move a tab into their bottom bar either (config is owner-only too).
  update public.modules set config = config || '{"primary":{"crew":1}}' where key = 'pay';
  if exists (select 1 from public.modules where key = 'pay' and config->'primary' ? 'crew') then raise exception 'FAIL: crew changed a bottom bar slot'; end if;
  begin
    insert into public.modules (key, label) values ('crewmod', 'Crew module');
    raise exception 'FAIL: crew added a module';
  exception when insufficient_privilege then null;
  end;
  -- Hub text: crew read, can't edit.
  if (select count(*) from public.hub_blocks) < 3 then raise exception 'FAIL: crew cannot read hub blocks'; end if;
  update public.hub_blocks set body = 'hacked' where key = 'rules';
  if exists (select 1 from public.hub_blocks where body = 'hacked') then raise exception 'FAIL: crew edited hub text'; end if;
  -- Requests: crew file their own, can't write a reply.
  if (select count(*) from public.needs) <> 1 then raise exception 'FAIL: crew should see only their own request'; end if;
  begin
    update public.needs set reply = 'self reply' where id = '00000000-0000-0000-0000-0000000000a9';
    raise exception 'FAIL: crew wrote a reply';
  exception when insufficient_privilege then null;
  end;
  insert into public.needs (person_id, kind, body) values ('00000000-0000-0000-0000-0000000000c1', 'Gear', 'Need a lav');
end $$;

-- 3. Partner: reads people, no money while partner_money is off.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
begin
  if (select count(*) from public.people) < 4 then raise exception 'FAIL: partner cannot read people'; end if;
  if (select count(*) from public.pay_rates) <> 0 then raise exception 'FAIL: partner reads pay_rates with partner_money off'; end if;
  if (select count(*) from public.audit_log) <> 0 then raise exception 'FAIL: partner can read audit_log'; end if;
end $$;


-- 3b. Partner and money: no hours_pay while partner_money is off; reads crew hours (no dollars).
do $$
begin
  if (select count(*) from public.hours_pay) <> 0 then raise exception 'FAIL: partner reads hours_pay with partner_money off'; end if;
  if (select count(*) from public.hours) < 3 then raise exception 'FAIL: partner cannot read crew hours'; end if;
end $$;

-- 3c. Partner can't write money or invite people, even when money is visible.
do $$
begin
  begin
    insert into public.pay_rates (person_id, hourly_rate) values ('00000000-0000-0000-0000-0000000000c1', 99);
    raise exception 'FAIL: partner wrote a pay rate';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.hours_pay (hours_id, status) values ('00000000-0000-0000-0000-0000000000e2', 'paid');
    raise exception 'FAIL: partner wrote pay status';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.people (name, email, role) values ('Partner invite', 'pi@example.test', 'crew');
    raise exception 'FAIL: partner invited someone';
  exception when insufficient_privilege then null;
  end;
  if (select count(*) from public.shot_list) < 2 then raise exception 'FAIL: partner cannot read shot lists'; end if;
end $$;

-- 3d. Partner and the HUB: opens crew pages (not Zuhayr's), hours only, workload in hours,
-- edits hub text and deliverables, replies to requests, can't touch modules.
do $$
declare w record;
begin
  if (select count(*) from public.hours where person_id = '00000000-0000-0000-0000-0000000000c1') <> 2 then raise exception 'FAIL: partner cannot open crew A''s hours'; end if;
  if exists (select 1 from public.hours where person_id = '00000000-0000-0000-0000-0000000000a1') then raise exception 'FAIL: partner reads Zuhayr''s hours'; end if;
  if exists (select 1 from public.profiles where person_id = '00000000-0000-0000-0000-0000000000a1') then raise exception 'FAIL: partner reads Zuhayr''s profile'; end if;
  if not exists (select 1 from public.profiles where person_id = '00000000-0000-0000-0000-0000000000c2') then raise exception 'FAIL: partner cannot open crew B''s profile'; end if;
  if exists (select 1 from public.crew_workload(14) where name = 'Test Owner') then raise exception 'FAIL: partner workload includes Zuhayr'; end if;
  select * into w from public.crew_workload(14) where person_id = '00000000-0000-0000-0000-0000000000c2';
  if w.booked <> 3 then raise exception 'FAIL: booked hours for B should be 3 (Scheduled only), got %', w.booked; end if;
  select * into w from public.crew_workload(14) where person_id = '00000000-0000-0000-0000-0000000000c1';
  if w.quoted <> 4 then raise exception 'FAIL: quoted hours for A should be 4, got %', w.quoted; end if;
  if not exists (select 1 from public.shoots where id = '00000000-0000-0000-0000-0000000005a2' and status = 'tentative') then raise exception 'FAIL: partner cannot see Quoted shoots'; end if;
  update public.hub_blocks set body = body || E'\nPartner line' where key = 'rules';
  if not exists (select 1 from public.hub_blocks where key = 'rules' and body like '%Partner line') then raise exception 'FAIL: partner cannot edit hub text'; end if;
  insert into public.deliverables (client, project, type) values ('RLS Test Client', 'Partner deliverable', 'photo');
  update public.deliverables set step = 'Editing' where id = '00000000-0000-0000-0000-0000000000d1';
  if (select step from public.deliverables where id = '00000000-0000-0000-0000-0000000000d1') <> 'Editing' then raise exception 'FAIL: partner cannot edit deliverables'; end if;
  update public.needs set reply = 'On it', replied_by = '00000000-0000-0000-0000-0000000000b1', replied_at = now(), status = 'done'
   where id = '00000000-0000-0000-0000-0000000000a9';
  if (select reply from public.needs where id = '00000000-0000-0000-0000-0000000000a9') is distinct from 'On it' then raise exception 'FAIL: partner cannot reply to a request'; end if;
  update public.edits set revisions = 2 where project = 'B edit';
  if (select revisions from public.edits where project = 'B edit') <> 2 then raise exception 'FAIL: partner cannot update the edit queue'; end if;
  update public.modules set enabled = false where key = 'hub';
  if exists (select 1 from public.modules where key = 'hub' and not enabled) then raise exception 'FAIL: partner changed a module'; end if;
  begin
    delete from public.hub_blocks where key = 'links';
    if not exists (select 1 from public.hub_blocks where key = 'links') then raise exception 'FAIL: partner deleted a hub block'; end if;
  end;
end $$;

-- 4. Owner: reads everything, and the audit log recorded the pay rates.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
begin
  if (select count(*) from public.pay_rates) < 2 then raise exception 'FAIL: owner cannot read pay_rates'; end if;
  if (select count(*) from public.audit_log where table_name = 'pay_rates') < 2 then raise exception 'FAIL: pay_rates changes not audited'; end if;
  if (select count(*) from public.audit_log where table_name = 'hours_pay') < 1 then raise exception 'FAIL: pay status changes not audited'; end if;
  insert into public.gear (name) values ('RLS camera'); -- owner edits gear
  if not exists (select 1 from public.gear_board() where name = 'RLS camera') then raise exception 'FAIL: gear_board missing gear'; end if;
end $$;

-- 4b. Owner runs the modules registry and sees everyone's workload; partner_money on lets
-- the partner read pay status (and only then).
do $$
begin
  update public.modules set enabled = true where key = 'sales';
  if not exists (select 1 from public.modules where key = 'sales' and enabled) then raise exception 'FAIL: owner cannot toggle a module'; end if;
  -- 0030 moves Command off slot 1 (Home takes it); 0032 moves its group from Admin to Office.
  if not exists (select 1 from public.modules where key = 'dash' and config->>'group' = 'Office' and config ? 'primary') then raise exception 'FAIL: 0019 bottom bar slots missing'; end if;
  if not exists (select 1 from public.modules where key = 'home' and config->'primary'->>'crew' = '1' and config->'primary'->>'owner' = '1') then raise exception 'FAIL: 0030 Home is not slot 1'; end if;
  if exists (select 1 from public.modules where key = 'hub' and 'crew' = any (roles)) then raise exception 'FAIL: 0030 Hub still a crew tab'; end if;
  if not exists (select 1 from public.crew_workload(14) where name = 'Test Owner') then raise exception 'FAIL: owner workload misses own row'; end if;
  if not exists (select 1 from public.hours where person_id = '00000000-0000-0000-0000-0000000000c1') then raise exception 'FAIL: owner cannot open crew pages'; end if;
  update public.settings set partner_money = true where id = 1;
end $$;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
begin
  if (select count(*) from public.hours_pay) < 2 then raise exception 'FAIL: partner cannot read pay status with partner_money on'; end if;
  begin
    update public.hours_pay set status = 'paid' where hours_id = '00000000-0000-0000-0000-0000000000e1';
    if exists (select 1 from public.hours_pay where hours_id = '00000000-0000-0000-0000-0000000000e1' and status = 'paid') then
      raise exception 'FAIL: partner changed pay status'; end if;
  end;
end $$;

-- 5. Signed out (anon): nothing.
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
begin
  begin
    perform 1 from public.people limit 1;
    raise exception 'FAIL: anon can query people';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.tickets limit 1;
    raise exception 'FAIL: anon can query tickets';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.hours_pay limit 1;
    raise exception 'FAIL: anon can query hours_pay';
  exception when insufficient_privilege then null;
  end;
  begin
    perform * from public.gear_board();
    raise exception 'FAIL: anon can call gear_board';

    perform 1 from public.app_config limit 1;
    raise exception 'FAIL: anon can query app_config';
  exception when insufficient_privilege then null;
  end;
end $$;

-- 5b. Anon and the HUB tables/functions (0009/0010).
do $$
begin
  begin
    perform 1 from public.modules limit 1;
    raise exception 'FAIL: anon can query modules';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.hub_blocks limit 1;
    raise exception 'FAIL: anon can query hub_blocks';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.deliverables limit 1;
    raise exception 'FAIL: anon can query deliverables';
  exception when insufficient_privilege then null;
  end;
  begin
    perform * from public.team_schedule(14);
    raise exception 'FAIL: anon can call team_schedule';
  exception when insufficient_privilege then null;
  end;
  begin
    perform * from public.crew_workload(14);
    raise exception 'FAIL: anon can call crew_workload';
  exception when insufficient_privilege then null;
  end;
end $$;

-- 6. Open sign-in and name claims (0012).
-- 6a. An unlinked login (stranger) reads NOTHING from any table, real prod data included.
reset role;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000eeee","email":"rls-stranger@example.test","role":"authenticated"}', true);
do $$
declare t text; n bigint; s record;
begin
  for t in select tablename from pg_tables where schemaname = 'public' order by tablename loop
    begin
      execute format('select count(*) from public.%I', t) into n;
      if n <> 0 then raise exception 'FAIL: unlinked login reads % row(s) of %', n, t; end if;
    exception when insufficient_privilege then null; -- no grant at all: also fine
    end;
  end loop;
  if (select count(*) from public.current_person()) <> 0 then raise exception 'FAIL: current_person() returns a row for an unlinked login'; end if;
  if (select count(*) from public.team_board()) <> 0 then raise exception 'FAIL: unlinked login reads team_board'; end if;
  if (select count(*) from public.gear_board()) <> 0 then raise exception 'FAIL: unlinked login reads gear_board'; end if;
  if (select count(*) from public.team_schedule(60)) <> 0 then raise exception 'FAIL: unlinked login reads team_schedule'; end if;
  if (select count(*) from public.team_list()) <> 0 then raise exception 'FAIL: unlinked login reads team_list'; end if;
  if (select count(*) from public.crew_workload(60)) <> 0 then raise exception 'FAIL: unlinked login reads crew_workload'; end if;
  select * into s from public.my_pay_summary();
  if s.hours_total <> 0 or s.rate is not null then raise exception 'FAIL: unlinked login reads pay'; end if;
  if public.is_owner() or public.is_partner() or public.my_person_id() is not null then raise exception 'FAIL: unlinked login has a role'; end if;
  begin
    perform public.grab_ticket('00000000-0000-0000-0000-0000000000f3', false);
    raise exception 'FAIL: unlinked login grabbed a ticket';
  exception when others then if sqlerrm not like '%NOT_INVITED%' then raise; end if;
  end;
  begin
    insert into public.needs (person_id, kind, body) values ('00000000-0000-0000-0000-0000000000c3', 'Other', 'hi');
    raise exception 'FAIL: unlinked login wrote a request';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.link_slack('ABCDEF');
    raise exception 'FAIL: unlinked login called link_slack';
  exception when insufficient_privilege then null;
  end;
end $$;

-- 6b. The stranger sees unclaimed names (names only) and claims one; can't claim owner,
-- partner or linked rows; can't write claims directly or approve them.
do $$
declare cid uuid; mc record;
begin
  if exists (select 1 from information_schema.routines r join information_schema.parameters p on p.specific_name = r.specific_name
              where r.routine_schema = 'public' and r.routine_name = 'unclaimed_names' and p.parameter_mode = 'OUT'
                and p.parameter_name not in ('id', 'name')) then
    raise exception 'FAIL: unclaimed_names returns more than id and name'; end if;
  if not exists (select 1 from public.unclaimed_names() where id = '00000000-0000-0000-0000-0000000000c3') then
    raise exception 'FAIL: unclaimed_names misses a name-only crew row'; end if;
  if exists (select 1 from public.unclaimed_names() where id in ('00000000-0000-0000-0000-0000000000a1',
             '00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000c1')) then
    raise exception 'FAIL: unclaimed_names lists owner, partner or a linked person'; end if;
  foreach cid in array array['00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000b1',
                             '00000000-0000-0000-0000-0000000000c1']::uuid[] loop
    begin
      perform public.claim_name(cid);
      raise exception 'FAIL: claimed owner/partner/linked row %', cid;
    exception when others then if sqlerrm not like '%NAME_TAKEN%' then raise; end if;
    end;
  end loop;
  begin
    insert into public.name_claims (auth_user_id, person_id) values ('00000000-0000-0000-0000-00000000eeee', '00000000-0000-0000-0000-0000000000c3');
    raise exception 'FAIL: unlinked login inserted a claim directly';
  exception when insufficient_privilege then null;
  end;
  perform public.claim_name('00000000-0000-0000-0000-0000000000c3');
  begin
    perform public.claim_name('00000000-0000-0000-0000-0000000000c4');
    raise exception 'FAIL: two pending claims for one login';
  exception when others then if sqlerrm not like '%CLAIM_PENDING%' then raise; end if;
  end;
  select * into mc from public.my_claim();
  if mc.status <> 'pending' or mc.name <> 'Test Nameonly' or mc.tries_left <> 2 then
    raise exception 'FAIL: my_claim wrong (% % %)', mc.status, mc.name, mc.tries_left; end if;
  if (select count(*) from public.name_claims) <> 1 then raise exception 'FAIL: claimant should read exactly their own claim'; end if;
  begin
    update public.name_claims set status = 'approved';
    raise exception 'FAIL: claimant approved their own claim';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.decide_claim((select id from public.name_claims limit 1), true);
    raise exception 'FAIL: claimant called decide_claim';
  exception when insufficient_privilege then null;
  end;
  -- 0014: the new claim waits for Zuhayr's alert, and the claimant can't mark it as sent
  -- (that would hide it from him) or call the alert trigger function.
  if (select alerted_at from public.name_claims limit 1) is not null then
    raise exception 'FAIL: new claim already marked alerted'; end if;
  begin
    update public.name_claims set alerted_at = now();
    raise exception 'FAIL: claimant marked their claim alerted';
  exception when insufficient_privilege then null;
  end;
  if has_function_privilege('authenticated', 'public.name_claims_alert_now()', 'execute') then
    raise exception 'FAIL: authenticated can run name_claims_alert_now'; end if;
  -- still nothing readable while pending
  if (select count(*) from public.people) <> 0 then raise exception 'FAIL: pending claimant reads people'; end if;
end $$;

-- 6c. Stranger 2: competes for the same name, and hits the 3-claim limit on another.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000ffff","email":"rls-stranger2@example.test","role":"authenticated"}', true);
do $$
begin
  if exists (select 1 from public.name_claims where auth_user_id <> auth.uid()) then raise exception 'FAIL: login reads someone else''s claim'; end if;
  perform public.claim_name('00000000-0000-0000-0000-0000000000c4'); perform public.cancel_my_claim();
  perform public.claim_name('00000000-0000-0000-0000-0000000000c4'); perform public.cancel_my_claim();
  perform public.claim_name('00000000-0000-0000-0000-0000000000c3'); -- 3rd claim: pending, same name as stranger 1
  perform public.cancel_my_claim();
  begin
    perform public.claim_name('00000000-0000-0000-0000-0000000000c4');
    raise exception 'FAIL: a 4th claim was allowed';
  exception when others then if sqlerrm not like '%TOO_MANY_CLAIMS%' then raise; end if;
  end;
  if (select tries_left from public.my_claim()) <> 0 then raise exception 'FAIL: tries_left should be 0'; end if;
end $$;

-- 6d. Crew and partner can't approve claims or see them.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
begin
  if (select count(*) from public.name_claims) <> 0 then raise exception 'FAIL: crew reads name claims'; end if;
  begin
    perform public.decide_claim((select id from public.name_claims limit 1), true);
    raise exception 'FAIL: crew approved a claim';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.new_slack_link_code('UCREW');
    raise exception 'FAIL: crew can make Slack link codes';
  exception when insufficient_privilege then null;
  end;
  if (select count(*) from public.slack_link_codes) <> 0 then raise exception 'FAIL: crew reads slack_link_codes'; end if;
end $$;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
begin
  if (select count(*) from public.name_claims) <> 0 then raise exception 'FAIL: partner reads name claims'; end if;
  begin
    perform public.decide_claim('00000000-0000-0000-0000-000000000000', true);
    raise exception 'FAIL: partner approved a claim';
  exception when insufficient_privilege then null;
  end;
end $$;

-- 6e. Owner approves stranger 1: the login is linked, the email filled in, audited.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
declare cid uuid;
begin
  select id into cid from public.name_claims
   where auth_user_id = '00000000-0000-0000-0000-00000000eeee' and status = 'pending';
  if cid is null then raise exception 'FAIL: owner cannot see the pending claim'; end if;
  perform public.decide_claim(cid, true);
  if not exists (select 1 from public.people where id = '00000000-0000-0000-0000-0000000000c3'
                  and auth_user_id = '00000000-0000-0000-0000-00000000eeee' and email = 'rls-stranger@example.test') then
    raise exception 'FAIL: approve did not link the login and email'; end if;
  if not exists (select 1 from public.audit_log where table_name = 'name_claims' and row_id = cid::text and action = 'UPDATE') then
    raise exception 'FAIL: claim approval not audited'; end if;
  begin
    perform public.decide_claim(cid, true);
    raise exception 'FAIL: approved the same claim twice';
  exception when others then if sqlerrm not like '%CLAIM_GONE%' then raise; end if;
  end;
end $$;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000eeee","email":"rls-stranger@example.test","role":"authenticated"}', true);
do $$
begin
  if (select count(*) from public.current_person() where id = '00000000-0000-0000-0000-0000000000c3') <> 1 then
    raise exception 'FAIL: approved login is not linked'; end if;
  if exists (select 1 from public.unclaimed_names() where id = '00000000-0000-0000-0000-0000000000c3') then
    raise exception 'FAIL: a claimed name is still listed'; end if;
  if (select count(*) from public.people) <> 1 then raise exception 'FAIL: newly linked crew reads other people'; end if;
end $$;

-- 6f. Slack link codes: made by the server, link only the caller, once, before they expire.
reset role;
set local role service_role;
create temp table _codes (k text, code text) on commit drop;
grant all on _codes to authenticated;
insert into _codes values ('a', public.new_slack_link_code('URLSTEST1'));
insert into _codes values ('old', public.new_slack_link_code('URLSTEST2'));
reset role;
update public.slack_link_codes set expires_at = now() - interval '1 minute' where slack_user_id = 'URLSTEST2';
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
begin
  if public.link_slack('ZZZZZZ') <> 'bad_code' then raise exception 'FAIL: wrong Slack code accepted'; end if;
  if public.link_slack((select code from _codes where k = 'old')) <> 'bad_code' then raise exception 'FAIL: expired Slack code accepted'; end if;
  if public.link_slack(lower((select code from _codes where k = 'a'))) <> 'linked' then raise exception 'FAIL: good Slack code refused'; end if;
  if (select slack_id from public.people where id = '00000000-0000-0000-0000-0000000000c1') <> 'URLSTEST1' then
    raise exception 'FAIL: link_slack did not set the caller''s slack_id'; end if;
end $$;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000dddd","email":"rls-crew-b@example.test","role":"authenticated"}', true);
do $$
begin
  if public.link_slack((select code from _codes where k = 'a')) <> 'bad_code' then raise exception 'FAIL: a used Slack code worked twice'; end if;
end $$;
reset role;
do $$
begin
  if (select count(*) from public.people where slack_id = 'URLSTEST1') <> 1
     or (select slack_id from public.people where id = '00000000-0000-0000-0000-0000000000c2') is not null then
    raise exception 'FAIL: link_slack touched someone other than the caller'; end if;
end $$;

-- 7. Easy join (0013).
-- 7a. A name-only partner row (like Huzaifa before he signs in) is on "Who are you?";
-- a new login claims it, Zuhayr approves, it stays partner and keeps its stored email.
reset role;
insert into public.people (id, name, email, role) values
  ('00000000-0000-0000-0000-0000000000b2', 'Test Partner2', 'rls-partner2@example.test', 'partner');
insert into auth.users (id, email, aud, role) values
  ('00000000-0000-0000-0000-000000009999', 'rls-stranger3@example.test', 'authenticated', 'authenticated');
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-000000009999","email":"rls-stranger3@example.test","role":"authenticated"}', true);
do $$
begin
  if not exists (select 1 from public.unclaimed_names() where id = '00000000-0000-0000-0000-0000000000b2') then
    raise exception 'FAIL: unclaimed_names misses an unlinked partner row'; end if;
  if exists (select 1 from public.unclaimed_names() u join public.people p on p.id = u.id where p.role = 'owner') then
    raise exception 'FAIL: unclaimed_names lists an owner'; end if;
  begin
    perform public.claim_name('00000000-0000-0000-0000-0000000000a1');
    raise exception 'FAIL: claimed the owner row';
  exception when others then if sqlerrm not like '%NAME_TAKEN%' then raise; end if;
  end;
  perform public.claim_name('00000000-0000-0000-0000-0000000000b2');
  if public.is_partner() or public.my_person_id() is not null then raise exception 'FAIL: partner claim linked before approval'; end if;
  if public.slack_invite_link() is not null then raise exception 'FAIL: unlinked login reads the Slack invite link'; end if;
end $$;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
begin
  begin
    perform public.decide_claim((select id from public.name_claims where person_id = '00000000-0000-0000-0000-0000000000b2' limit 1), true);
    raise exception 'FAIL: partner approved a partner claim';
  exception when insufficient_privilege then null;
  end;
end $$;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
begin
  perform public.decide_claim((select id from public.name_claims
    where person_id = '00000000-0000-0000-0000-0000000000b2' and status = 'pending'), true);
  if not exists (select 1 from public.people where id = '00000000-0000-0000-0000-0000000000b2'
                  and auth_user_id = '00000000-0000-0000-0000-000000009999' and role = 'partner'
                  and email = 'rls-partner2@example.test') then
    raise exception 'FAIL: partner claim approval changed role/email or did not link'; end if;
end $$;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-000000009999","email":"rls-stranger3@example.test","role":"authenticated"}', true);
do $$
begin
  if not public.is_partner() then raise exception 'FAIL: approved partner claim is not partner'; end if;
end $$;

-- 7b. Slack invite link: only the owner writes it; crew read that one value, not settings.
do $$
begin
  update public.settings set slack_invite_url = 'https://partner.example.test/x' where id = 1;
end $$;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
begin
  update public.settings set slack_invite_url = 'https://crew.example.test/x' where id = 1;
  if (select count(*) from public.settings) <> 0 then raise exception 'FAIL: crew can read settings'; end if;
end $$;
reset role;
do $$
begin
  if exists (select 1 from public.settings where slack_invite_url like '%.example.test/x') then
    raise exception 'FAIL: crew or partner wrote the Slack invite link'; end if;
end $$;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
begin
  update public.settings set slack_invite_url = 'https://join.slack.com/t/rls-test/shared_invite/abc' where id = 1;
  begin
    update public.settings set slack_invite_url = 'javascript:alert(1)' where id = 1;
    raise exception 'FAIL: a non-https Slack invite link was saved';
  exception when check_violation then null;
  end;
end $$;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
begin
  if public.slack_invite_link() is distinct from 'https://join.slack.com/t/rls-test/shared_invite/abc' then
    raise exception 'FAIL: crew cannot read the Slack invite link'; end if;
  begin
    perform * from public.slack_person_by_email('URLSTEST3', 'rls-stranger3@example.test');
    raise exception 'FAIL: crew can call slack_person_by_email';
  exception when insufficient_privilege then null;
  end;
end $$;

-- 7c. Slack auto-link by the CrewHub login email (auth.users), not only people.email.
reset role;
set local role service_role;
do $$
declare r record;
begin
  select * into r from public.slack_person_by_email('URLSTEST3', ' RLS-Stranger3@example.test ');
  if r.id is distinct from '00000000-0000-0000-0000-0000000000b2' then
    raise exception 'FAIL: Slack email did not match the login email'; end if;
  if exists (select 1 from public.slack_person_by_email('URLSTEST4', 'nobody-rls@example.test')) then
    raise exception 'FAIL: Slack email matched nobody but returned a person'; end if;
end $$;
reset role;
do $$
begin
  if (select slack_id from public.people where id = '00000000-0000-0000-0000-0000000000b2') is distinct from 'URLSTEST3' then
    raise exception 'FAIL: slack_person_by_email did not save slack_id'; end if;
end $$;

-- 8. Past and undated jobs (0016 is_current, team_board) and the default rate for new crew.
-- Test rows are checked by id only, so real prod tickets don't change the answers.
reset role;
update public.settings set partner_money = false where id = 1;
update public.pay_settings set default_rate = null where id = 1;
insert into public.tickets (id, group_id, client_id, part, title, day, due, status, person_id) values
  -- past shoot + its edit: not current
  ('00000000-0000-0000-0000-000000000f10', '00000000-0000-0000-0000-00000000aa10', '00000000-0000-0000-0000-00000000c11e', 'shoot', 'Past job', public.central_today() - 3, null, 'open', null),
  ('00000000-0000-0000-0000-000000000f11', '00000000-0000-0000-0000-00000000aa10', '00000000-0000-0000-0000-00000000c11e', 'edit', 'Past job – edit', public.central_today() - 3, null, 'open', null),
  -- future shoot: current (the shoot day decides, not the edit's due)
  ('00000000-0000-0000-0000-000000000f12', '00000000-0000-0000-0000-00000000aa12', '00000000-0000-0000-0000-00000000c11e', 'shoot', 'Next job', public.central_today() + 1, null, 'open', null),
  ('00000000-0000-0000-0000-000000000f13', '00000000-0000-0000-0000-00000000aa12', '00000000-0000-0000-0000-00000000c11e', 'edit', 'Next job – edit', public.central_today() + 1, public.central_today() - 1, 'open', null),
  -- edit only, due passed: not current; edit only, no due: current
  ('00000000-0000-0000-0000-000000000f14', '00000000-0000-0000-0000-00000000aa14', '00000000-0000-0000-0000-00000000c11e', 'edit', 'Late edit', null, public.central_today() - 1, 'open', null),
  ('00000000-0000-0000-0000-000000000f15', '00000000-0000-0000-0000-00000000aa15', '00000000-0000-0000-0000-00000000c11e', 'design', 'Flyer', null, null, 'open', null),
  -- undated shoot: not current
  ('00000000-0000-0000-0000-000000000f16', '00000000-0000-0000-0000-00000000aa16', '00000000-0000-0000-0000-00000000c11e', 'shoot', 'No date shoot', null, null, 'open', null),
  -- B held a shoot two days ago: not on the team board
  ('00000000-0000-0000-0000-000000000f17', '00000000-0000-0000-0000-00000000aa17', '00000000-0000-0000-0000-00000000c11e', 'shoot', 'Old held shoot', public.central_today() - 2, null, 'grabbed', '00000000-0000-0000-0000-0000000000c2'),
  -- shoot yesterday (B shot it), edit still open and due soon: the edit is current
  ('00000000-0000-0000-0000-000000000f18', '00000000-0000-0000-0000-00000000aa18', '00000000-0000-0000-0000-00000000c11e', 'shoot', 'Shot job', public.central_today() - 1, null, 'grabbed', '00000000-0000-0000-0000-0000000000c2'),
  ('00000000-0000-0000-0000-000000000f19', '00000000-0000-0000-0000-00000000aa18', '00000000-0000-0000-0000-00000000c11e', 'edit', 'Shot job – edit', public.central_today() - 1, public.central_today() + 3, 'open', null);
-- Two name-only crew rows and two new logins for the default-rate claim checks.
insert into public.people (id, name, role) values
  ('00000000-0000-0000-0000-0000000000c5', 'Test Nameonly5', 'crew'),
  ('00000000-0000-0000-0000-0000000000c6', 'Test Nameonly6', 'crew');
insert into auth.users (id, email, aud, role) values
  ('00000000-0000-0000-0000-000000007777', 'rls-stranger7@example.test', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-000000008888', 'rls-stranger8@example.test', 'authenticated', 'authenticated');

set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
declare cur boolean;
begin
  for cur in select t.is_current from public.tickets t where t.id in (
      '00000000-0000-0000-0000-000000000f10', '00000000-0000-0000-0000-000000000f11',
      '00000000-0000-0000-0000-000000000f14', '00000000-0000-0000-0000-000000000f16') loop
    if cur then raise exception 'FAIL: a past or undated open job counts as current'; end if;
  end loop;
  if (select count(*) from public.tickets t where t.is_current and t.id in (
      '00000000-0000-0000-0000-000000000f12', '00000000-0000-0000-0000-000000000f13',
      '00000000-0000-0000-0000-000000000f15', '00000000-0000-0000-0000-000000000f19')) <> 4 then
    raise exception 'FAIL: a current open job is hidden (is_current)'; end if;
  if exists (select 1 from public.team_board() where ticket_id in
      ('00000000-0000-0000-0000-000000000f17', '00000000-0000-0000-0000-000000000f18')) then
    raise exception 'FAIL: team_board shows past work'; end if;
  if not exists (select 1 from public.team_board() where ticket_id = '00000000-0000-0000-0000-0000000000f8') then
    raise exception 'FAIL: team_board misses upcoming work'; end if;
  -- crew still don't see tickets someone else holds (RLS unchanged)
  if exists (select 1 from public.tickets where id = '00000000-0000-0000-0000-000000000f17') then
    raise exception 'FAIL: crew sees a ticket someone else holds'; end if;
  -- default rate is money: crew read nothing and can't change it
  if (select count(*) from public.pay_settings) <> 0 then raise exception 'FAIL: crew can read the default rate'; end if;
  update public.pay_settings set default_rate = 99 where id = 1;
end $$;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
begin
  if (select count(*) from public.pay_settings) <> 0 then raise exception 'FAIL: partner reads the default rate with partner_money off'; end if;
  update public.pay_settings set default_rate = 98 where id = 1;
end $$;
reset role;
do $$
begin
  if (select default_rate from public.pay_settings where id = 1) is not null then
    raise exception 'FAIL: crew or partner changed the default rate'; end if;
end $$;

-- Claim approved with no default: no rate added. Then Zuhayr sets 40: the next one gets 40.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-000000007777","email":"rls-stranger7@example.test","role":"authenticated"}', true);
select public.claim_name('00000000-0000-0000-0000-0000000000c5');
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-000000008888","email":"rls-stranger8@example.test","role":"authenticated"}', true);
select public.claim_name('00000000-0000-0000-0000-0000000000c6');
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
begin
  if (select count(*) from public.pay_settings) <> 1 then raise exception 'FAIL: owner cannot read the default rate'; end if;
  perform public.decide_claim((select id from public.name_claims
    where person_id = '00000000-0000-0000-0000-0000000000c5' and status = 'pending'), true);
  if exists (select 1 from public.pay_rates where person_id = '00000000-0000-0000-0000-0000000000c5') then
    raise exception 'FAIL: approval added a rate with no default set'; end if;
  update public.pay_settings set default_rate = 40 where id = 1;
  perform public.decide_claim((select id from public.name_claims
    where person_id = '00000000-0000-0000-0000-0000000000c6' and status = 'pending'), true);
  if not exists (select 1 from public.pay_rates where person_id = '00000000-0000-0000-0000-0000000000c6'
                  and hourly_rate = 40 and from_date = public.central_today()) then
    raise exception 'FAIL: approval did not add the default rate'; end if;
  if not exists (select 1 from public.audit_log where table_name = 'pay_settings' and action = 'UPDATE') then
    raise exception 'FAIL: default rate change not audited'; end if;
  -- Cancel a past job: open parts only, nothing deleted.
  update public.tickets set status = 'cancelled' where group_id = '00000000-0000-0000-0000-00000000aa10' and status = 'open';
  if (select count(*) from public.tickets where group_id = '00000000-0000-0000-0000-00000000aa10' and status = 'cancelled') <> 2 then
    raise exception 'FAIL: owner cannot cancel a past job'; end if;
end $$;
-- With a default set: crew (including the one who just got it) and partner (money off) still read nothing.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-000000008888","email":"rls-stranger8@example.test","role":"authenticated"}', true);
do $$
begin
  if public.my_person_id() is distinct from '00000000-0000-0000-0000-0000000000c6' then raise exception 'FAIL: claim 8 not linked'; end if;
  if (select count(*) from public.pay_settings) <> 0 then raise exception 'FAIL: crew can read the default rate'; end if;
  if (select count(*) from public.pay_rates) <> 0 then raise exception 'FAIL: crew can read their own pay_rates row'; end if;
end $$;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
begin
  if (select count(*) from public.pay_settings) <> 0 then raise exception 'FAIL: partner reads the default rate with partner_money off'; end if;
end $$;
reset role;
update public.settings set partner_money = true where id = 1;
set local role authenticated;
do $$
begin
  if (select default_rate from public.pay_settings where id = 1) is distinct from 40 then
    raise exception 'FAIL: partner cannot read the default rate with partner_money on'; end if;
end $$;
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
begin
  begin
    perform 1 from public.pay_settings limit 1;
    raise exception 'FAIL: anon can query pay_settings';
  exception when insufficient_privilege then null;
  end;
end $$;

-- 10. Crew links (0018): brain_key / notion_aliases / role_note / level on people.
-- Owner writes them; crew read only their own row and can't change it; partner reads all.
-- Test rows by id; brain keys are prefixed so they can't clash with real ones.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
begin
  update public.people set brain_key = 'rls-test-a', notion_aliases = '{RlsTagA}', role_note = 'A note', level = 'Learning'
   where id = '00000000-0000-0000-0000-0000000000c1';
  update public.people set brain_key = 'rls-test-b', notion_aliases = '{RlsTagB}', role_note = 'B note'
   where id = '00000000-0000-0000-0000-0000000000c2';
  if (select brain_key from public.people where id = '00000000-0000-0000-0000-0000000000c2') is distinct from 'rls-test-b' then
    raise exception 'FAIL: owner cannot set brain_key'; end if;
  begin
    update public.people set brain_key = 'RLS-TEST-A' where id = '00000000-0000-0000-0000-0000000000c2';
    raise exception 'FAIL: two people share a brain_key';
  exception when unique_violation then null;
  end;
end $$;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
begin
  if (select brain_key from public.people where id = '00000000-0000-0000-0000-0000000000c1') is distinct from 'rls-test-a' then
    raise exception 'FAIL: crew cannot read own brain_key'; end if;
  if exists (select 1 from public.people where brain_key = 'rls-test-b' or 'RlsTagB' = any(notion_aliases) or role_note = 'B note') then
    raise exception 'FAIL: crew reads another person''s links'; end if;
  update public.people set brain_key = 'hacked', notion_aliases = '{Hacked}', level = 'Owner'
   where id = '00000000-0000-0000-0000-0000000000c1';
  if exists (select 1 from public.people where id = '00000000-0000-0000-0000-0000000000c1'
              and (brain_key = 'hacked' or 'Hacked' = any(notion_aliases) or level = 'Owner')) then
    raise exception 'FAIL: crew changed their own brain_key / notion tags / level'; end if;
end $$;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
begin
  if (select count(*) from public.people where brain_key in ('rls-test-a', 'rls-test-b')) <> 2 then
    raise exception 'FAIL: partner cannot read brain keys'; end if;
  update public.people set notion_aliases = '{PartnerEdit}' where id = '00000000-0000-0000-0000-0000000000c2';
  if exists (select 1 from public.people where id = '00000000-0000-0000-0000-0000000000c2' and 'PartnerEdit' = any(notion_aliases)) then
    raise exception 'FAIL: partner changed notion tags'; end if;
end $$;
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
begin
  begin
    perform brain_key from public.people limit 1;
    raise exception 'FAIL: anon can read brain keys';
  exception when insufficient_privilege then null;
  end;
end $$;

-- 11. Notifications, settings and board receipts (0021).
-- Each person reads only their own notifications and can only set read_at; nobody inserts
-- from the app. Prefs: own row only. Board reads: own rows; owner/partner read receipts.
reset role;
insert into public.notification_prefs (person_id, off_push) values ('00000000-0000-0000-0000-0000000000c2', '{board}')
  on conflict (person_id) do update set off_push = excluded.off_push;
insert into public.tickets (id, group_id, part, title, status) values
  ('00000000-0000-0000-0000-0000000000f9', '00000000-0000-0000-0000-00000000aa09', 'edit', 'RLS notify job', 'open');
set local role authenticated;
-- Owner: posts to the board (everyone else gets a notification), replies to A's request,
-- approves another of A's hours (merges into A's unread "Hours approved").
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
begin
  insert into public.board (id, author_id, body) values
    ('00000000-0000-0000-0000-0000000000b9', '00000000-0000-0000-0000-0000000000a1', 'RLS post');
  update public.needs set reply = 'On the shelf', replied_by = '00000000-0000-0000-0000-0000000000a1'
   where id = '00000000-0000-0000-0000-0000000000a9';
  insert into public.hours_pay (hours_id, status) values ('00000000-0000-0000-0000-0000000000e2', 'approved')
    on conflict (hours_id) do update set status = 'approved';
  if exists (select 1 from public.notifications) then
    raise exception 'FAIL: owner reads other people''s notifications'; end if;
end $$;
-- Partner moves B's edit along: B is told.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
begin
  update public.edits set status = 'In review' where project = 'B edit';
end $$;
-- Crew A.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
declare n int;
begin
  perform public.grab_ticket('00000000-0000-0000-0000-0000000000f9', false);
  if exists (select 1 from public.notifications where person_id <> '00000000-0000-0000-0000-0000000000c1') then
    raise exception 'FAIL: crew reads someone else''s notifications'; end if;
  if not exists (select 1 from public.notifications where kind = 'board' and ref = 'board:00000000-0000-0000-0000-0000000000b9') then
    raise exception 'FAIL: a board post did not notify crew'; end if;
  if not exists (select 1 from public.notifications where kind = 'reply' and title = 'Test replied' and body = 'On the shelf') then
    raise exception 'FAIL: a reply did not notify the person who asked'; end if;
  if (select count(*) from public.notifications where kind = 'grab' and ref = 'grab:00000000-0000-0000-0000-00000000aa01') <> 1 then
    raise exception 'FAIL: a shoot + edit grab should be one notification'; end if;
  if not exists (select 1 from public.notifications where kind = 'grab' and ref = 'grab:00000000-0000-0000-0000-00000000aa09' and link like '?tab=jobs&section=edit&ticket=%') /* exact link, 0051 */ then
    raise exception 'FAIL: grab_ticket did not notify'; end if;
  if (select body from public.notifications where kind = 'hours' and ref = 'hours:approved') <> '2 entries' then
    raise exception 'FAIL: hours approved together should merge into one notification'; end if;
  if exists (select 1 from public.notifications where body ~ '\$|25') then
    raise exception 'FAIL: a notification shows money'; end if;
  -- read_at is the only thing crew can change.
  update public.notifications set read_at = now() where kind = 'reply';
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'FAIL: crew cannot mark a notification read'; end if;
  begin
    update public.notifications set title = 'hacked';
    raise exception 'FAIL: crew can change a notification''s text';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.notifications (person_id, kind, title) values ('00000000-0000-0000-0000-0000000000c1', 'board', 'fake');
    raise exception 'FAIL: crew can insert notifications';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.notify('00000000-0000-0000-0000-0000000000c2', 'board', 'spam');
    raise exception 'FAIL: crew can call notify()';
  exception when insufficient_privilege then null;
  end;
  begin
    perform * from public.take_notifications(5);
    raise exception 'FAIL: crew can call take_notifications()';
  exception when insufficient_privilege then null;
  end;
  -- Prefs: own row only.
  insert into public.notification_prefs (person_id, off_slack) values ('00000000-0000-0000-0000-0000000000c1', '{grab}');
  if (select count(*) from public.notification_prefs) <> 1 then raise exception 'FAIL: crew reads someone else''s notification settings'; end if;
  begin
    insert into public.notification_prefs (person_id) values ('00000000-0000-0000-0000-0000000000c2')
      on conflict (person_id) do update set off_push = '{}';
    raise exception 'FAIL: crew can write someone else''s notification settings';
  exception when insufficient_privilege then null;
  end;
  -- Board: seen marks the notification read; Got it; no receipts for crew.
  perform public.board_seen(array['00000000-0000-0000-0000-0000000000b9']::uuid[]);
  if exists (select 1 from public.notifications where kind = 'board' and read_at is null) then
    raise exception 'FAIL: seeing a post did not mark its notification read'; end if;
  perform public.board_got_it('00000000-0000-0000-0000-0000000000b9');
  if (select got_it_at from public.board_reads where board_id = '00000000-0000-0000-0000-0000000000b9') is null then
    raise exception 'FAIL: Got it was not saved'; end if;
  if (select count(*) from public.board_receipts(array['00000000-0000-0000-0000-0000000000b9']::uuid[])) <> 0 then
    raise exception 'FAIL: crew reads board receipts'; end if;
  begin
    insert into public.board_reads (board_id, person_id) values ('00000000-0000-0000-0000-0000000000b9', '00000000-0000-0000-0000-0000000000c2');
    raise exception 'FAIL: crew can mark a post seen for someone else';
  exception when insufficient_privilege then null;
  end;
end $$;
-- Crew B (only has an auth account, reads their own): the edit change reached them.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000dddd","email":"rls-crew-b@example.test","role":"authenticated"}', true);
do $$
begin
  if not exists (select 1 from public.notifications where kind = 'edit' and title = 'B edit' and body like 'Status: In review%') then
    raise exception 'FAIL: an edit status change by the partner did not notify the editor'; end if;
  if exists (select 1 from public.board_reads) then raise exception 'FAIL: crew reads someone else''s board reads'; end if;
end $$;
-- Partner: receipts with names, out of everyone but the author.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
declare r record;
begin
  select * into r from public.board_receipts(array['00000000-0000-0000-0000-0000000000b9']::uuid[]);
  if r.seen <> 1 or not ('Test' = any (r.seen_by)) or not ('Test' = any (r.got_it_by)) or r.total < 3 then
    raise exception 'FAIL: board receipts wrong (seen %, total %)', r.seen, r.total; end if;
  if exists (select 1 from public.notification_prefs) then raise exception 'FAIL: partner reads crew notification settings'; end if;
end $$;
-- Server: take_notifications() hands out each row once and follows the settings.
reset role;
set local role service_role;
do $$
declare b_push boolean;
begin
  select push into b_push from public.take_notifications(200)
   where person_id = '00000000-0000-0000-0000-0000000000c2' and kind = 'board';
  if b_push is distinct from false then raise exception 'FAIL: push sent for a kind the person turned off'; end if;
  if exists (select 1 from public.take_notifications(200) where person_id in
             ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000c2')) then
    raise exception 'FAIL: take_notifications() handed out a row twice'; end if;
end $$;
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
begin
  begin
    perform 1 from public.notifications limit 1;
    raise exception 'FAIL: anon can query notifications';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.board_reads limit 1;
    raise exception 'FAIL: anon can query board_reads';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.notification_prefs limit 1;
    raise exception 'FAIL: anon can query notification_prefs';
  exception when insufficient_privilege then null;
  end;
end $$;

-- 12. Quotes (0024): price_book, quotes, quote_bookings hold client prices.
-- Owner all; partner only with partner_money (reads, saves own quotes, adds PENDING drafts);
-- crew and anon nothing; price_book is written only by service_role / the mirror workflow.
reset role;
insert into public.price_book (id, book, brain_sha) values (1, '{"status":"TEST"}', 'rls-test')
  on conflict (id) do nothing;
insert into public.quotes (id, created_by, lead, price, client_text) values
  ('00000000-0000-0000-0000-00000000a024', '00000000-0000-0000-0000-0000000000a1', 'RLS quote lead', 995, 'RLS client text');
insert into public.quote_bookings (id, quote_id, created_by, title, price) values
  ('00000000-0000-0000-0000-00000000b024', '00000000-0000-0000-0000-00000000a024', '00000000-0000-0000-0000-0000000000a1', 'RLS draft', 995);
update public.settings set partner_money = false where id = 1;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
begin
  if exists (select 1 from public.price_book) then raise exception 'FAIL: crew reads the price book'; end if;
  if exists (select 1 from public.quotes) then raise exception 'FAIL: crew reads quotes'; end if;
  if exists (select 1 from public.quote_bookings) then raise exception 'FAIL: crew reads quote bookings'; end if;
  begin
    insert into public.quotes (lead, price) values ('crew quote', 1);
    raise exception 'FAIL: crew saved a quote';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.quote_bookings (title) values ('crew draft');
    raise exception 'FAIL: crew added a shoot draft';
  exception when insufficient_privilege then null;
  end;
  update public.quote_bookings set status = 'confirmed' where id = '00000000-0000-0000-0000-00000000b024';
end $$;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
begin
  if exists (select 1 from public.price_book) then raise exception 'FAIL: partner reads the price book with partner_money off'; end if;
  if exists (select 1 from public.quotes) then raise exception 'FAIL: partner reads quotes with partner_money off'; end if;
  if exists (select 1 from public.quote_bookings) then raise exception 'FAIL: partner reads quote bookings with partner_money off'; end if;
  begin
    insert into public.quotes (lead, price) values ('partner quote, money off', 1);
    raise exception 'FAIL: partner saved a quote with partner_money off';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
update public.settings set partner_money = true where id = 1;
set local role authenticated;
do $$
begin
  if (select count(*) from public.price_book) <> 1 then raise exception 'FAIL: partner cannot read the price book with partner_money on'; end if;
  if not exists (select 1 from public.quotes where id = '00000000-0000-0000-0000-00000000a024') then raise exception 'FAIL: partner cannot read quotes with partner_money on'; end if;
  insert into public.quotes (id, lead, price) values ('00000000-0000-0000-0000-00000000a025', 'RLS partner quote', 445);
  insert into public.quote_bookings (id, quote_id, title) values
    ('00000000-0000-0000-0000-00000000b025', '00000000-0000-0000-0000-00000000a025', 'RLS partner draft');
  begin
    insert into public.quote_bookings (title, status) values ('partner confirmed draft', 'confirmed');
    raise exception 'FAIL: partner added an already-confirmed draft';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.quotes (lead, created_by) values ('as owner', '00000000-0000-0000-0000-0000000000a1');
    raise exception 'FAIL: partner saved a quote as someone else';
  exception when insufficient_privilege then null;
  end;
  update public.quote_bookings set status = 'confirmed' where id = '00000000-0000-0000-0000-00000000b024';
  update public.quotes set price = 1 where id = '00000000-0000-0000-0000-00000000a024';
  delete from public.quotes where id = '00000000-0000-0000-0000-00000000a024';
  begin
    update public.price_book set book = '{}' where id = 1;
    raise exception 'FAIL: partner changed the price book';
  exception when insufficient_privilege then null;
  end;
end $$;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
begin
  if (select status from public.quote_bookings where id = '00000000-0000-0000-0000-00000000b024') <> 'pending' then
    raise exception 'FAIL: crew or partner confirmed a shoot draft'; end if;
  if (select price from public.quotes where id = '00000000-0000-0000-0000-00000000a024') <> 995 then
    raise exception 'FAIL: partner changed or deleted a quote'; end if;
  if (select created_by from public.quotes where id = '00000000-0000-0000-0000-00000000a025') is distinct from '00000000-0000-0000-0000-0000000000b1' then
    raise exception 'FAIL: partner quote not saved as the partner'; end if;
  if (select count(*) from public.price_book) <> 1 then raise exception 'FAIL: owner cannot read the price book'; end if;
  update public.quote_bookings set status = 'confirmed', decided_at = now(), decided_by = public.my_person_id()
   where id = '00000000-0000-0000-0000-00000000b025';
  if (select status from public.quote_bookings where id = '00000000-0000-0000-0000-00000000b025') <> 'confirmed' then
    raise exception 'FAIL: owner cannot confirm a shoot draft'; end if;
  if not exists (select 1 from public.audit_log where table_name = 'quote_bookings' and row_id = '00000000-0000-0000-0000-00000000b025' and action = 'UPDATE') then
    raise exception 'FAIL: shoot draft decision not audited'; end if;
  begin
    update public.price_book set book = '{}' where id = 1;
    raise exception 'FAIL: the app can write the price book (only the mirror may)';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
begin
  begin
    perform 1 from public.price_book limit 1;
    raise exception 'FAIL: anon can query price_book';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.quotes limit 1;
    raise exception 'FAIL: anon can query quotes';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.quote_bookings limit 1;
    raise exception 'FAIL: anon can query quote_bookings';
  exception when insufficient_privilege then null;
  end;
end $$;

-- 13. Shoot pages, comments, check-ins and offers (0020). Test rows by fixed id.
-- Shoot 5a4 is today with one open shoot part (f20); crew A holds 5a0 (2b), crew B holds the
-- private shoot 5a3 (f8). Comments: Zuhayr on 5a0, B on 5a3.
reset role;
insert into public.shoots (id, client_id, title, kind, day, place, status) values
  ('00000000-0000-0000-0000-0000000005a4', '00000000-0000-0000-0000-00000000c11e', 'Offer shoot', 'Video', public.central_today(), 'Frisco', 'scheduled');
insert into public.tickets (id, group_id, shoot_id, client_id, part, title, kind, day, status) values
  ('00000000-0000-0000-0000-000000000f20', '00000000-0000-0000-0000-00000000aa20', '00000000-0000-0000-0000-0000000005a4', '00000000-0000-0000-0000-00000000c11e', 'shoot', 'Offer shoot', 'Video', public.central_today(), 'open');
insert into public.shoot_comments (id, shoot_id, person_id, body) values
  ('00000000-0000-0000-0000-00000000cc01', '00000000-0000-0000-0000-0000000005a0', '00000000-0000-0000-0000-0000000000a1', 'Park in back'),
  ('00000000-0000-0000-0000-00000000cc02', '00000000-0000-0000-0000-0000000005a3', '00000000-0000-0000-0000-0000000000c2', 'Private thread');
do $$
begin
  if public.public_title('Swapnil – event photos (Thumbtack SC)', false, null) <> 'Event photos' then raise exception 'FAIL: public_title marketplace'; end if;
  if public.public_title('Smith proposal', true, 'Photo') <> 'Photo job' then raise exception 'FAIL: public_title private'; end if;
  if public.public_title('MAS Dallas', false, 'Video') <> 'MAS Dallas' then raise exception 'FAIL: public_title plain'; end if;
  if public.shoot_start_at('2026-01-05', '2 PM') <> '2026-01-05 14:00:00 America/Chicago'::timestamptz then raise exception 'FAIL: shoot_start_at 2 PM'; end if;
  if public.shoot_start_at('2026-01-05', '9:30am') <> '2026-01-05 09:30:00 America/Chicago'::timestamptz then raise exception 'FAIL: shoot_start_at 9:30am'; end if;
  if public.shoot_start_at('2026-01-05', null) <> '2026-01-06 00:00:00 America/Chicago'::timestamptz then raise exception 'FAIL: shoot_start_at no time'; end if;
end $$;

-- 13a. Owner and partner make offers; crew can't.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
declare a uuid; b uuid;
begin
  a := public.offer_ticket('00000000-0000-0000-0000-000000000f20', '00000000-0000-0000-0000-0000000000c1');
  b := public.offer_ticket('00000000-0000-0000-0000-000000000f20', '00000000-0000-0000-0000-0000000000c1');
  if a is distinct from b then raise exception 'FAIL: offering twice made two open offers'; end if;
  begin
    perform public.offer_ticket('00000000-0000-0000-0000-0000000000f6', '00000000-0000-0000-0000-0000000000c1');
    raise exception 'FAIL: offered a part on a Quoted (tentative) shoot';
  exception when others then if sqlerrm not like '%SHOOT_ON_HOLD%' then raise; end if;
  end;
  if (public.shoot_page('00000000-0000-0000-0000-0000000005a3') ->> 'title') <> 'Smith proposal' then raise exception 'FAIL: owner does not get the real title'; end if;
  if (select count(*) from public.schedule_shoots(public.central_today(), public.central_today() + 7)
       where shoot_id in ('00000000-0000-0000-0000-0000000005a2', '00000000-0000-0000-0000-0000000005a3', '00000000-0000-0000-0000-0000000005a4')) <> 3 then
    raise exception 'FAIL: owner schedule misses test shoots'; end if;
  if (select count(*) from public.who_is_free(public.central_today()) where person_id = '00000000-0000-0000-0000-0000000000a1') <> 1 then
    raise exception 'FAIL: owner not in who_is_free'; end if;
end $$;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
begin
  perform public.offer_ticket('00000000-0000-0000-0000-000000000f20', '00000000-0000-0000-0000-0000000000c2');
  if (select count(*) from public.ticket_offers where ticket_id = '00000000-0000-0000-0000-000000000f20') <> 2 then
    raise exception 'FAIL: partner cannot read offers'; end if;
  if (select count(*) from public.shoot_comments where id in ('00000000-0000-0000-0000-00000000cc01', '00000000-0000-0000-0000-00000000cc02')) <> 2 then
    raise exception 'FAIL: partner cannot read shoot threads'; end if;
  if exists (select 1 from public.who_is_free(public.central_today()) where person_id = '00000000-0000-0000-0000-0000000000a1') then
    raise exception 'FAIL: partner sees Zuhayr in who_is_free'; end if;
  update public.ticket_offers set status = 'accepted' where ticket_id = '00000000-0000-0000-0000-000000000f20';
  if exists (select 1 from public.ticket_offers where ticket_id = '00000000-0000-0000-0000-000000000f20' and status <> 'offered') then
    raise exception 'FAIL: partner changed an offer directly'; end if;
end $$;

-- 13b. Crew A: threads only on their shoots; no direct offers or check-in times; sees own offer only.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
declare p jsonb;
begin
  if not exists (select 1 from public.shoot_comments where id = '00000000-0000-0000-0000-00000000cc01') then
    raise exception 'FAIL: crew cannot read the thread of a shoot they are on'; end if;
  if exists (select 1 from public.shoot_comments where id = '00000000-0000-0000-0000-00000000cc02') then
    raise exception 'FAIL: crew reads the thread of a shoot they are not on'; end if;
  insert into public.shoot_comments (shoot_id, person_id, body) values ('00000000-0000-0000-0000-0000000005a0', '00000000-0000-0000-0000-0000000000c1', 'On my way');
  begin
    insert into public.shoot_comments (shoot_id, person_id, body) values ('00000000-0000-0000-0000-0000000005a3', '00000000-0000-0000-0000-0000000000c1', 'hi');
    raise exception 'FAIL: crew posted on a shoot they are not on';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.shoot_comments (shoot_id, person_id, body) values ('00000000-0000-0000-0000-0000000005a0', '00000000-0000-0000-0000-0000000000c2', 'as B');
    raise exception 'FAIL: crew posted as someone else';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.ticket_offers (ticket_id, person_id, expires_at) values ('00000000-0000-0000-0000-0000000000f3', '00000000-0000-0000-0000-0000000000c1', now() + interval '1 day');
    raise exception 'FAIL: crew wrote an offer';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.offer_ticket('00000000-0000-0000-0000-000000000f20', '00000000-0000-0000-0000-0000000000c1');
    raise exception 'FAIL: crew made an offer';
  exception when others then if sqlerrm not like '%NOT_ALLOWED%' then raise; end if;
  end;
  if (select count(*) from public.ticket_offers where ticket_id = '00000000-0000-0000-0000-000000000f20') <> 1 then
    raise exception 'FAIL: crew sees offers made to others'; end if;
  if (select count(*) from public.my_offers() where ticket_id = '00000000-0000-0000-0000-000000000f20') <> 1 then
    raise exception 'FAIL: my_offers misses my offer'; end if;
  -- The offer made an in-app notification (0021 notify()), pointing at the offers on Hub, no place.
  if not exists (select 1 from public.notifications where kind = 'offer' and link = '?tab=hub&section=offers'
                  and body like 'Offer shoot%' and body not like '%Frisco%') then
    raise exception 'FAIL: no offer notification for the person offered'; end if;
  begin
    update public.rsvps set checked_in_at = now() where shoot_id = '00000000-0000-0000-0000-0000000005a0';
    raise exception 'FAIL: crew set a check-in time directly';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.check_in('00000000-0000-0000-0000-0000000005a0');
    raise exception 'FAIL: checked in on a day that is not the shoot day';
  exception when others then if sqlerrm not like '%NOT_TODAY%' then raise; end if;
  end;
  -- Pages: private shoot B holds is hidden; own page has no phones and no other people's offers.
  if public.shoot_page('00000000-0000-0000-0000-0000000005a3') is not null then raise exception 'FAIL: crew opens a private shoot they are not on'; end if;
  if public.shoot_page('00000000-0000-0000-0000-0000000005a2') is not null then raise exception 'FAIL: crew opens a Quoted shoot'; end if;
  p := public.shoot_page('00000000-0000-0000-0000-0000000005a0');
  if p is null then raise exception 'FAIL: crew cannot open their own shoot page'; end if;
  if exists (select 1 from jsonb_array_elements(p -> 'crew') c where c ->> 'phone' is not null) then raise exception 'FAIL: crew sees phone numbers'; end if;
  p := public.shoot_page('00000000-0000-0000-0000-0000000005a4');
  if jsonb_array_length(p -> 'offers') <> 1 or jsonb_array_length(p -> 'comments') <> 0 then
    raise exception 'FAIL: crew sees other offers or a thread before being on the shoot'; end if;
  if exists (select 1 from public.schedule_shoots(public.central_today() - 1, public.central_today() + 30)
             where shoot_id in ('00000000-0000-0000-0000-0000000005a2', '00000000-0000-0000-0000-0000000005a3')) then
    raise exception 'FAIL: crew schedule shows a Quoted shoot or a private shoot they are not on'; end if;
  if (select count(*) from public.who_is_free(public.central_today())) <> 0 then raise exception 'FAIL: crew reads who_is_free'; end if;
end $$;

-- 13c. Crew B: private shoot by job type; declines. Then A accepts (grabs) and checks in.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000dddd","email":"rls-crew-b@example.test","role":"authenticated"}', true);
do $$
declare p jsonb;
begin
  p := public.shoot_page('00000000-0000-0000-0000-0000000005a3');
  if p ->> 'title' <> 'Photo job' or p ->> 'client' is not null or p ->> 'place' is null then
    raise exception 'FAIL: private shoot page for crew on it: title %, client %', p ->> 'title', p ->> 'client'; end if;
  if jsonb_array_length(p -> 'comments') <> 1 then raise exception 'FAIL: crew on the shoot cannot read its thread'; end if;
  if public.respond_offer((select offer_id from public.my_offers() where ticket_id = '00000000-0000-0000-0000-000000000f20'), false) <> 'declined' then
    raise exception 'FAIL: decline'; end if;
end $$;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
begin
  if public.respond_offer((select offer_id from public.my_offers() where ticket_id = '00000000-0000-0000-0000-000000000f20'), true) <> 'accepted' then
    raise exception 'FAIL: accept'; end if;
  if not exists (select 1 from public.tickets where id = '00000000-0000-0000-0000-000000000f20' and person_id = public.my_person_id() and status = 'grabbed') then
    raise exception 'FAIL: accepting did not grab the ticket'; end if;
  if public.check_in('00000000-0000-0000-0000-0000000005a4') is null then raise exception 'FAIL: check_in'; end if;
  if not exists (select 1 from public.tickets where id = '00000000-0000-0000-0000-000000000f20' and status = 'in_progress') then
    raise exception 'FAIL: check_in did not start the shoot part'; end if;
end $$;
-- An offer past the shoot start can't be accepted.
reset role;
insert into public.tickets (id, group_id, part, title, day, status) values
  ('00000000-0000-0000-0000-000000000f21', '00000000-0000-0000-0000-00000000aa21', 'shoot', 'Old offer', public.central_today(), 'open');
insert into public.ticket_offers (id, ticket_id, person_id, expires_at) values
  ('00000000-0000-0000-0000-00000000ff21', '00000000-0000-0000-0000-000000000f21', '00000000-0000-0000-0000-0000000000c1', now() - interval '1 minute');
set local role authenticated;
do $$
begin
  if public.respond_offer('00000000-0000-0000-0000-00000000ff21', true) <> 'expired' then raise exception 'FAIL: expired offer accepted'; end if;
  if exists (select 1 from public.tickets where id = '00000000-0000-0000-0000-000000000f21' and person_id is not null) then
    raise exception 'FAIL: expired offer grabbed the ticket'; end if;
end $$;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
begin
  if (select (c ->> 'checked_in_at') from jsonb_array_elements(public.shoot_page('00000000-0000-0000-0000-0000000005a4') -> 'crew') c
       where c ->> 'person_id' = '00000000-0000-0000-0000-0000000000c1') is null then
    raise exception 'FAIL: owner does not see who checked in'; end if;
end $$;
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
begin
  begin
    perform 1 from public.shoot_comments limit 1;
    raise exception 'FAIL: anon can query shoot_comments';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.ticket_offers limit 1;
    raise exception 'FAIL: anon can query ticket_offers';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.shoot_page('00000000-0000-0000-0000-0000000005a0');
    raise exception 'FAIL: anon can call shoot_page';
  exception when insufficient_privilege then null;
  end;
end $$;

-- 22. Time and pay (0022): clock in/out, weekly timesheet, pay periods and pay lines.
-- Test rows by fixed id; the period is in 2001 so no real hours fall in it.
reset role;
update public.settings set partner_money = false where id = 1;
update public.pay_settings set default_rate = null where id = 1;
insert into public.tickets (id, group_id, client_id, part, title, day, status, person_id) values
  ('00000000-0000-0000-0000-0000000022f1', '00000000-0000-0000-0000-0000000022a1', '00000000-0000-0000-0000-00000000c11e', 'shoot', 'A clock job', public.central_today(), 'grabbed', '00000000-0000-0000-0000-0000000000c1'),
  ('00000000-0000-0000-0000-0000000022f2', '00000000-0000-0000-0000-0000000022a2', '00000000-0000-0000-0000-00000000c11e', 'shoot', 'B clock job', public.central_today(), 'grabbed', '00000000-0000-0000-0000-0000000000c2');
-- B has a running clock (A must not see it).
insert into public.time_clock (id, person_id, ticket_id, started_at) values
  ('00000000-0000-0000-0000-0000000022c2', '00000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-0000000022f2', now() - interval '1 hour');
-- Hours in the 2001 test period: A 3h approved at $25, A 2h pending, B 4h approved at $30,
-- A 1h approved with no locked rate (falls back to $25: no pay_rates row in 2001, no default).
insert into public.hours (id, person_id, date, hours) values
  ('00000000-0000-0000-0000-0000000022e1', '00000000-0000-0000-0000-0000000000c1', '2001-01-02', 3),
  ('00000000-0000-0000-0000-0000000022e2', '00000000-0000-0000-0000-0000000000c1', '2001-01-03', 2),
  ('00000000-0000-0000-0000-0000000022e3', '00000000-0000-0000-0000-0000000000c2', '2001-01-04', 4),
  ('00000000-0000-0000-0000-0000000022e4', '00000000-0000-0000-0000-0000000000c1', '2001-01-05', 1),
  ('00000000-0000-0000-0000-0000000022e6', '00000000-0000-0000-0000-0000000000c1', '2001-01-06', 5);
-- e6 is "needs footage": not approved, so closing must leave it out.
insert into public.hours_pay (hours_id, status, rate_at_time) values
  ('00000000-0000-0000-0000-0000000022e6', 'footage', 25),
  ('00000000-0000-0000-0000-0000000022e1', 'approved', 25),
  ('00000000-0000-0000-0000-0000000022e3', 'approved', 30),
  ('00000000-0000-0000-0000-0000000022e4', 'approved', null);

-- 22a. Crew A: no one else's clock, no direct clock writes, clock only own tickets, one at a time.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
begin
  if exists (select 1 from public.time_clock where person_id <> public.my_person_id()) then
    raise exception 'FAIL: crew reads another person''s time_clock'; end if;
  begin
    insert into public.time_clock (person_id) values ('00000000-0000-0000-0000-0000000000c1');
    raise exception 'FAIL: crew inserted into time_clock directly';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.clock_in('00000000-0000-0000-0000-0000000022f2', null);
    raise exception 'FAIL: crew clocked in on someone else''s ticket';
  exception when raise_exception then
    if sqlerrm not like 'NOT_YOURS%' then raise; end if;
  end;
  begin
    perform public.clock_out(null);
    raise exception 'FAIL: clock_out worked with no open clock';
  exception when raise_exception then
    if sqlerrm not like 'NOT_CLOCKED_IN%' then raise; end if;
  end;
  perform public.clock_in('00000000-0000-0000-0000-0000000022f1', 'Setup');
  begin
    perform public.clock_in(null, null);
    raise exception 'FAIL: crew opened two clocks';
  exception when raise_exception then
    if sqlerrm not like 'ALREADY_CLOCKED_IN%' then raise; end if;
  end;
  if (select count(*) from public.time_clock where person_id = public.my_person_id() and ended_at is null) <> 1 then
    raise exception 'FAIL: crew cannot read own running clock'; end if;
  begin
    update public.time_clock set started_at = now() - interval '10 hours' where person_id = public.my_person_id();
    raise exception 'FAIL: crew changed their clock start';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from public.time_clock where person_id = public.my_person_id();
    raise exception 'FAIL: crew deleted a clock row directly';
  exception when insufficient_privilege then null;
  end;
end $$;
-- Two hours and 5 minutes pass (moved back as the test runner, not as crew).
reset role;
update public.time_clock set started_at = now() - interval '125 minutes'
 where person_id = '00000000-0000-0000-0000-0000000000c1' and ended_at is null;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
create temp table if not exists _clock_out (hid uuid);
grant all on _clock_out to authenticated;
do $$
declare hid uuid; r record;
begin
  hid := public.clock_out('Ceremony');
  if hid is null then raise exception 'FAIL: clock_out logged nothing for 2h05m'; end if;
  insert into _clock_out values (hid);
  select * into r from public.hours where id = hid;
  if r.hours <> 2 or r.person_id <> public.my_person_id() or r.ticket_id <> '00000000-0000-0000-0000-0000000022f1' then
    raise exception 'FAIL: clock_out hours row wrong (% h, ticket %)', r.hours, r.ticket_id; end if;
  if r.date <> (select (started_at at time zone 'America/Chicago')::date from public.time_clock where hours_id = hid) then
    raise exception 'FAIL: clock_out dated the hours on the wrong day'; end if;
  if (select status from public.my_week(r.date - ((extract(isodow from r.date)::int) - 1)) where id = hid) <> 'pending' then
    raise exception 'FAIL: clock_out hours are not pending'; end if;
  if exists (select 1 from public.time_clock where person_id = public.my_person_id() and ended_at is null) then
    raise exception 'FAIL: clock still running after clock_out'; end if;
  -- A clock tapped by mistake can be thrown away; it logs nothing.
  perform public.clock_in(null, null);
  perform public.clock_cancel();
  if exists (select 1 from public.time_clock where person_id = public.my_person_id() and ended_at is null) then
    raise exception 'FAIL: clock_cancel left a clock running'; end if;
  -- A clock under 8 minutes rounds to 0 and adds no hours.
  perform public.clock_in(null, null);
  if public.clock_out(null) is not null then raise exception 'FAIL: a 0-minute clock logged hours'; end if;
  -- my_week: own rows only, with status and estimated pay.
  if exists (select 1 from public.my_week('2001-01-01') w
              where w.id in ('00000000-0000-0000-0000-0000000022e3')) then
    raise exception 'FAIL: my_week returned someone else''s hours'; end if;
  if (select count(*) from public.my_week('2001-01-01')) <> 4 then raise exception 'FAIL: my_week did not return my 4 test rows'; end if;
  if (select est_pay from public.my_week('2001-01-01') where id = '00000000-0000-0000-0000-0000000022e1') <> 75 then
    raise exception 'FAIL: my_week estimated pay wrong'; end if;
  if (select rate from public.my_week('2001-01-01') where id = '00000000-0000-0000-0000-0000000022e4') <> 25 then
    raise exception 'FAIL: my_week did not fall back to the $25 default'; end if;
  -- The month box uses the same rates as the timesheet: 3h + 2h + 1h + 5h, all at $25.
  if (select est_pay from public.my_pay_summary('2001-01-01')) <> 275
     or (select est_pay from public.my_pay_summary('2001-01-01'))
        <> (select sum(w.est_pay) from (select * from public.my_week('2001-01-01')) w) then
    raise exception 'FAIL: my_pay_summary and my_week disagree on estimated pay'; end if;
  if (select rate from public.my_pay_summary('2001-01-01')) is null then
    raise exception 'FAIL: my_pay_summary has no rate fallback'; end if;
end $$;
reset role;
do $$
begin
  -- The clock-out entry has no hours_pay row (pending) and crew can't approve it.
  if exists (select 1 from public.hours_pay where hours_id = (select hid from _clock_out)) then
    raise exception 'FAIL: clock_out created a pay status row'; end if;
end $$;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
begin
  begin
    insert into public.hours_pay (hours_id, status) select hid, 'approved' from _clock_out;
    raise exception 'FAIL: crew approved their own clock-out hours';
  exception when insufficient_privilege then null;
  end;
end $$;

-- 22b. Crew A and pay money: no pay_periods, no pay_lines, no payroll writes or functions.
do $$
begin
  if (select count(*) from public.pay_periods) <> 0 then raise exception 'FAIL: crew reads pay_periods'; end if;
  if (select count(*) from public.pay_lines) <> 0 then raise exception 'FAIL: crew reads pay_lines'; end if;
  if (select count(*) from public.pay_period_preview('00000000-0000-0000-0000-0000000022b1')) <> 0 then
    raise exception 'FAIL: crew reads a pay period preview'; end if;
  if public.payroll_ready_count() <> 0 then raise exception 'FAIL: crew gets the payroll ready count'; end if;
  begin
    insert into public.pay_periods (start_date, end_date) values ('2001-02-01', '2001-02-07');
    raise exception 'FAIL: crew made a pay period';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.pay_lines (period_id, person_id, hours, rate, amount)
    values (gen_random_uuid(), public.my_person_id(), 100, 100, 10000);
    raise exception 'FAIL: crew inserted a pay line';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.pay_rate_on(public.my_person_id(), current_date);
    raise exception 'FAIL: crew can call pay_rate_on';
  exception when insufficient_privilege then null;
  end;
end $$;

-- 22c. Owner: makes the period, overlap refused, sees it ready, closes it.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
declare n int;
begin
  insert into public.pay_periods (id, start_date, end_date, note) values ('00000000-0000-0000-0000-0000000022b1', '2001-01-01', '2001-01-07', 'RLS week');
  begin
    insert into public.pay_periods (start_date, end_date) values ('2001-01-05', '2001-01-10');
    raise exception 'FAIL: overlapping pay period allowed';
  exception when raise_exception then
    if sqlerrm not like 'PERIOD_OVERLAP%' then raise; end if;
  end;
  begin
    insert into public.pay_periods (start_date, end_date, status) values ('2001-03-01', '2001-03-07', 'paid');
    raise exception 'FAIL: owner made a period that starts as paid';
  exception when insufficient_privilege then null;
  end;
  if public.payroll_ready_count() < 1 then raise exception 'FAIL: ended period with approved hours not ready to close'; end if;
  if (select approved_hours from public.pay_period_preview('00000000-0000-0000-0000-0000000022b1')
       where person_id = '00000000-0000-0000-0000-0000000000c1') <> 4 then raise exception 'FAIL: preview approved hours wrong'; end if;
  if (select pending_hours from public.pay_period_preview('00000000-0000-0000-0000-0000000022b1')
       where person_id = '00000000-0000-0000-0000-0000000000c1') <> 7 then raise exception 'FAIL: preview waiting hours wrong (2 pending + 5 needs footage)'; end if;
  begin
    perform public.mark_pay_paid('00000000-0000-0000-0000-0000000022b1', null);
    raise exception 'FAIL: marked an open period paid';
  exception when raise_exception then
    if sqlerrm not like 'PERIOD_OPEN%' then raise; end if;
  end;
  n := public.close_pay_period('00000000-0000-0000-0000-0000000022b1');
  if (select status from public.pay_periods where id = '00000000-0000-0000-0000-0000000022b1') <> 'closed' then
    raise exception 'FAIL: period not closed'; end if;
  if (select sum(amount) from public.pay_lines where period_id = '00000000-0000-0000-0000-0000000022b1'
       and person_id = '00000000-0000-0000-0000-0000000000c1') <> 100 then raise exception 'FAIL: crew A pay line total wrong (expected 3h x 25 + 1h x 25)'; end if;
  if (select amount from public.pay_lines where period_id = '00000000-0000-0000-0000-0000000022b1'
       and person_id = '00000000-0000-0000-0000-0000000000c2') <> 120 then raise exception 'FAIL: crew B pay line wrong'; end if;
  if exists (select 1 from public.hours_pay where hours_id = '00000000-0000-0000-0000-0000000022e2') then
    raise exception 'FAIL: pending hours went into the period'; end if;
  if (select period_id from public.hours_pay where hours_id = '00000000-0000-0000-0000-0000000022e6') is not null then
    raise exception 'FAIL: needs-footage hours went into the period'; end if;
  if (select rate_at_time from public.hours_pay where hours_id = '00000000-0000-0000-0000-0000000022e4') <> 25 then
    raise exception 'FAIL: closing did not lock the rate'; end if;
  -- Closed: status can't be set by hand, hours in it are frozen outside Payroll.
  begin
    update public.pay_periods set status = 'paid' where id = '00000000-0000-0000-0000-0000000022b1';
    raise exception 'FAIL: owner set a period status by hand';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.hours_pay set status = 'pending' where hours_id = '00000000-0000-0000-0000-0000000022e1';
    raise exception 'FAIL: hours in a closed period changed outside Payroll';
  exception when raise_exception then
    if sqlerrm not like 'PERIOD_LOCKED%' then raise; end if;
  end;
  begin
    delete from public.hours where id = '00000000-0000-0000-0000-0000000022e3';
    raise exception 'FAIL: hours in a closed period deleted';
  exception when raise_exception then
    if sqlerrm not like 'PERIOD_LOCKED%' then raise; end if;
  end;
  begin
    perform public.close_pay_period('00000000-0000-0000-0000-0000000022b1');
    raise exception 'FAIL: closed a period twice';
  exception when raise_exception then
    if sqlerrm not like 'PERIOD_NOT_OPEN%' then raise; end if;
  end;
end $$;

-- 22d. Partner without partner_money: no periods, no lines, no preview, no payroll actions.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
begin
  if (select count(*) from public.pay_lines) <> 0 then raise exception 'FAIL: partner reads pay_lines with partner_money off'; end if;
  if (select count(*) from public.pay_periods) <> 0 then raise exception 'FAIL: partner reads pay_periods with partner_money off'; end if;
  if public.payroll_ready_count() <> 0 then raise exception 'FAIL: partner gets the payroll ready count'; end if;
  if (select count(*) from public.time_clock where id = '00000000-0000-0000-0000-0000000022c2') <> 1 then
    raise exception 'FAIL: partner cannot read crew clocks'; end if;
  begin
    perform public.mark_pay_paid('00000000-0000-0000-0000-0000000022b1', null);
    raise exception 'FAIL: partner marked pay paid';
  exception when insufficient_privilege then null;
  end;
end $$;

-- 22e. Crew statements: own rows only (A sees $100 unpaid, never B's $120).
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
begin
  if (select amount from public.my_pay_statements() where period_id = '00000000-0000-0000-0000-0000000022b1') <> 100 then
    raise exception 'FAIL: crew A statement wrong'; end if;
  if (select count(*) from public.my_pay_statements() where amount = 120) <> 0 then
    raise exception 'FAIL: crew A sees crew B''s statement'; end if;
  if (select count(*) from public.pay_lines) <> 0 then raise exception 'FAIL: crew reads pay_lines after close'; end if;
  begin
    perform public.mark_pay_paid('00000000-0000-0000-0000-0000000022b1', public.my_person_id());
    raise exception 'FAIL: crew marked their own pay paid';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.reopen_pay_period('00000000-0000-0000-0000-0000000022b1');
    raise exception 'FAIL: crew reopened a period';
  exception when insufficient_privilege then null;
  end;
end $$;

-- 22f. Owner pays A only, then everyone. Lines and hours flip to paid; then the period.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
begin
  perform public.mark_pay_paid('00000000-0000-0000-0000-0000000022b1', '00000000-0000-0000-0000-0000000000c1');
  if (select status from public.hours_pay where hours_id = '00000000-0000-0000-0000-0000000022e1') <> 'paid' then
    raise exception 'FAIL: paying A did not flip A''s hours'; end if;
  if (select status from public.hours_pay where hours_id = '00000000-0000-0000-0000-0000000022e3') <> 'approved' then
    raise exception 'FAIL: paying A flipped B''s hours'; end if;
  if (select status from public.pay_periods where id = '00000000-0000-0000-0000-0000000022b1') <> 'closed' then
    raise exception 'FAIL: period paid while B is unpaid'; end if;
end $$;
-- Notifications are read by their own person only, so check them as the test runner.
reset role;
do $$
begin
  -- 0021 notifications: A gets one 'pay' note (dates + hours, no dollars), no per-entry 'Hours paid'; B nothing yet.
  if (select count(*) from public.notifications where person_id = '00000000-0000-0000-0000-0000000000c1'
       and kind = 'pay' and ref = 'pay:00000000-0000-0000-0000-0000000022b1') <> 1 then
    raise exception 'FAIL: paying A did not send one pay notification'; end if;
  if exists (select 1 from public.notifications where person_id = '00000000-0000-0000-0000-0000000000c1'
              and kind = 'pay' and (body like '%$%' or title like '%$%' or body not like '%4h')) then
    raise exception 'FAIL: pay notification has dollars or the wrong hours'; end if;
  if exists (select 1 from public.notifications where person_id = '00000000-0000-0000-0000-0000000000c1'
              and kind = 'hours' and title = 'Hours paid') then
    raise exception 'FAIL: payroll also sent per-entry Hours paid notifications'; end if;
  if exists (select 1 from public.notifications where person_id = '00000000-0000-0000-0000-0000000000c2' and kind = 'pay') then
    raise exception 'FAIL: B got a pay notification before being paid'; end if;
end $$;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
begin
  begin
    perform public.reopen_pay_period('00000000-0000-0000-0000-0000000022b1');
    raise exception 'FAIL: reopened a period with paid lines';
  exception when raise_exception then
    if sqlerrm not like 'PERIOD_PAID%' then raise; end if;
  end;
  perform public.mark_pay_paid('00000000-0000-0000-0000-0000000022b1', null);
  if (select status from public.pay_periods where id = '00000000-0000-0000-0000-0000000022b1') <> 'paid' then
    raise exception 'FAIL: period not paid after paying everyone'; end if;
  if (select status from public.hours_pay where hours_id = '00000000-0000-0000-0000-0000000022e3') <> 'paid' then
    raise exception 'FAIL: paying the period did not flip B''s hours'; end if;
  begin
    delete from public.pay_periods where id = '00000000-0000-0000-0000-0000000022b1';
    if exists (select 1 from public.pay_periods where id = '00000000-0000-0000-0000-0000000022b1') then null;
    else raise exception 'FAIL: owner deleted a paid period'; end if;
  end;
end $$;
reset role;
do $$
begin
  if (select count(*) from public.notifications where kind = 'pay' and ref = 'pay:00000000-0000-0000-0000-0000000022b1') <> 2 then
    raise exception 'FAIL: paying everyone should leave one pay notification each for A and B'; end if;
end $$;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);

-- 22g. Reopen: a closed, unpaid period goes back to open and its hours are free again.
do $$
begin
  insert into public.hours (id, person_id, date, hours) values
    ('00000000-0000-0000-0000-0000000022e5', '00000000-0000-0000-0000-0000000000c2', '2001-01-10', 2);
end $$;
reset role;
insert into public.hours_pay (hours_id, status, rate_at_time) values ('00000000-0000-0000-0000-0000000022e5', 'approved', 30);
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
begin
  insert into public.pay_periods (id, start_date, end_date) values ('00000000-0000-0000-0000-0000000022b2', '2001-01-08', '2001-01-14');
  perform public.close_pay_period('00000000-0000-0000-0000-0000000022b2');
  perform public.reopen_pay_period('00000000-0000-0000-0000-0000000022b2');
  if (select status from public.pay_periods where id = '00000000-0000-0000-0000-0000000022b2') <> 'open' then
    raise exception 'FAIL: reopen did not open the period'; end if;
  if exists (select 1 from public.pay_lines where period_id = '00000000-0000-0000-0000-0000000022b2') then
    raise exception 'FAIL: reopen left pay lines'; end if;
  if (select period_id from public.hours_pay where hours_id = '00000000-0000-0000-0000-0000000022e5') is not null then
    raise exception 'FAIL: reopen left hours in the period'; end if;
end $$;

-- 22h. Partner with partner_money reads lines (read only); crew B sees only B.
reset role;
update public.settings set partner_money = true where id = 1;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
begin
  if (select count(*) from public.pay_lines where period_id = '00000000-0000-0000-0000-0000000022b1') <> 2 then
    raise exception 'FAIL: partner with partner_money cannot read pay lines'; end if;
  begin
    perform public.close_pay_period('00000000-0000-0000-0000-0000000022b2');
    raise exception 'FAIL: partner closed a pay period';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.pay_periods (start_date, end_date) values ('2001-04-01', '2001-04-07');
    raise exception 'FAIL: partner made a pay period';
  exception when insufficient_privilege then null;
  end;
end $$;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000dddd","email":"rls-crew-b@example.test","role":"authenticated"}', true);
do $$
begin
  if (select count(*) from public.pay_lines) <> 0 then raise exception 'FAIL: crew reads pay_lines with partner_money on'; end if;
  if (select count(*) from public.time_clock where person_id <> public.my_person_id()) <> 0 then
    raise exception 'FAIL: crew B reads other clocks'; end if;
  if (select amount from public.my_pay_statements() where period_id = '00000000-0000-0000-0000-0000000022b1') <> 120 then
    raise exception 'FAIL: crew B statement wrong'; end if;
  if (select count(*) from public.my_pay_statements() where period_id = '00000000-0000-0000-0000-0000000022b1') <> 1 then
    raise exception 'FAIL: crew B sees more than their own statement'; end if;
end $$;
reset role;
update public.settings set partner_money = false where id = 1;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
begin
  begin
    perform 1 from public.pay_lines limit 1;
    raise exception 'FAIL: anon can read pay_lines';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.time_clock limit 1;
    raise exception 'FAIL: anon can read time_clock';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.clock_in(null, null);
    raise exception 'FAIL: anon can clock in';
  exception when insufficient_privilege then null;
  end;
end $$;

-- 23. Onboarding, resources, team cards (0023). Test rows by fixed id.
reset role;
insert into public.resources (id, title, category, body) values
  ('00000000-0000-0000-0000-00000000e501', 'RLS test resource', 'Gear', '**Bring** two batteries');
insert into public.person_gear (id, person_id, item, note) values
  ('00000000-0000-0000-0000-00000000e601', '00000000-0000-0000-0000-0000000000c2', 'RLS B camera', 'B note');
insert into public.profiles (person_id, portfolio_url, instagram) values
  ('00000000-0000-0000-0000-0000000000c1', 'https://example.test/a', 'rls_a')
on conflict (person_id) do update set portfolio_url = excluded.portfolio_url, instagram = excluded.instagram;
update public.profiles set portfolio_url = 'https://example.test/b', instagram = 'rls_b'
 where person_id = '00000000-0000-0000-0000-0000000000c2';
do $$
begin
  if exists (select 1 from public.hub_blocks where key = 'rules')
     and not exists (select 1 from public.resources where hub_key = 'rules') then
    raise exception 'FAIL: Ground rules not seeded into resources'; end if;
  if exists (select 1 from public.hub_blocks where key = 'links')
     and not exists (select 1 from public.resources where hub_key = 'links' and category = 'Links') then
    raise exception 'FAIL: Links not seeded into the Links category'; end if;
  -- The public card function must not return contact details or money.
  if pg_get_function_result('public.team_cards(uuid)'::regprocedure) ~* '(email|phone|rate|pay|legal|ec_|slack)' then
    raise exception 'FAIL: team_cards returns private fields'; end if;
end $$;

-- Owner ticks contract for A and B.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
insert into public.onboarding_steps (person_id, step, done_by) values
  ('00000000-0000-0000-0000-0000000000c1', 'contract', '00000000-0000-0000-0000-0000000000a1'),
  ('00000000-0000-0000-0000-0000000000c2', 'w9',       '00000000-0000-0000-0000-0000000000a1');
do $$
begin
  if (select count(*) from public.onboarding_progress() where person_id = '00000000-0000-0000-0000-0000000000c2' and step = 'w9' and done) <> 1 then
    raise exception 'FAIL: owner cannot see crew onboarding'; end if;
  -- 0083: the owner has only the push step.
  if exists (select 1 from public.onboarding_progress() where person_id = '00000000-0000-0000-0000-0000000000a1' and step <> 'push') then
    raise exception 'FAIL: owner has an onboarding checklist'; end if;
end $$;

reset role;
do $$
begin
  if not exists (select 1 from public.notifications where person_id = '00000000-0000-0000-0000-0000000000c2'
                  and kind = 'onboarding' and body like '%W-9%') then
    raise exception 'FAIL: owner tick did not notify the person'; end if;
end $$;
set local role authenticated;

-- Crew A: own checklist only, can tick only self-serve steps, reads resources and gear,
-- can't write resources or anyone else's gear, card has no private fields.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
begin
  if exists (select 1 from public.onboarding_steps where person_id = '00000000-0000-0000-0000-0000000000c2') then
    raise exception 'FAIL: crew reads another person''s onboarding'; end if;
  if exists (select 1 from public.onboarding_progress() where person_id <> '00000000-0000-0000-0000-0000000000c1') then
    raise exception 'FAIL: onboarding_progress shows crew someone else'; end if;
  if not exists (select 1 from public.onboarding_progress() where step = 'contract' and done) then
    raise exception 'FAIL: crew cannot see their own contract tick'; end if;
  perform public.tick_onboarding('rules_read');
  if exists (select 1 from public.notifications where person_id = '00000000-0000-0000-0000-0000000000c1'
              and kind = 'onboarding' and body like '%ground rules%') then
    raise exception 'FAIL: crew got a notification for their own tick'; end if;
  if not exists (select 1 from public.onboarding_steps where person_id = '00000000-0000-0000-0000-0000000000c1' and step = 'rules_read') then
    raise exception 'FAIL: crew cannot tick ground rules'; end if;
  begin
    perform public.tick_onboarding('w9');
    raise exception 'FAIL: crew ticked their own W-9';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.onboarding_steps (person_id, step) values ('00000000-0000-0000-0000-0000000000c1', 'shadowed');
    raise exception 'FAIL: crew inserted an onboarding step directly';
  exception when insufficient_privilege then null;
  end;
  delete from public.onboarding_steps where person_id = '00000000-0000-0000-0000-0000000000c1' and step = 'contract';
  if not exists (select 1 from public.onboarding_steps where person_id = '00000000-0000-0000-0000-0000000000c1' and step = 'contract') then
    raise exception 'FAIL: crew removed Zuhayr''s contract tick'; end if;

  if not exists (select 1 from public.resources where id = '00000000-0000-0000-0000-00000000e501') then
    raise exception 'FAIL: crew cannot read resources'; end if;
  update public.resources set title = 'Hacked' where id = '00000000-0000-0000-0000-00000000e501';
  if exists (select 1 from public.resources where title = 'Hacked') then raise exception 'FAIL: crew edited a resource'; end if;
  begin
    insert into public.resources (title, category) values ('Crew resource', 'Gear');
    raise exception 'FAIL: crew added a resource';
  exception when insufficient_privilege then null;
  end;

  if not exists (select 1 from public.person_gear where id = '00000000-0000-0000-0000-00000000e601') then
    raise exception 'FAIL: crew cannot read team gear'; end if;
  update public.person_gear set item = 'Hacked' where id = '00000000-0000-0000-0000-00000000e601';
  delete from public.person_gear where id = '00000000-0000-0000-0000-00000000e601';
  if not exists (select 1 from public.person_gear where id = '00000000-0000-0000-0000-00000000e601' and item = 'RLS B camera') then
    raise exception 'FAIL: crew changed someone else''s gear'; end if;
  begin
    insert into public.person_gear (person_id, item) values ('00000000-0000-0000-0000-0000000000c2', 'Planted');
    raise exception 'FAIL: crew added gear to someone else';
  exception when insufficient_privilege then null;
  end;
  insert into public.person_gear (id, person_id, item) values
    ('00000000-0000-0000-0000-00000000e602', '00000000-0000-0000-0000-0000000000c1', 'RLS A lav');

  -- Teammate's public card: yes. Their profile row (phone, links): no.
  if not exists (select 1 from public.team_cards('00000000-0000-0000-0000-0000000000c2')
                  where portfolio_url = 'https://example.test/b' and 'RLS B camera' = any(gear)) then
    raise exception 'FAIL: crew cannot open a teammate''s public card'; end if;
  if exists (select 1 from public.profiles where person_id = '00000000-0000-0000-0000-0000000000c2') then
    raise exception 'FAIL: crew reads a teammate''s profile row'; end if;
  -- B's shoots: the confirmed private-client one shows as job type only, the quoted one not at all.
  if exists (select 1 from public.team_person_shoots('00000000-0000-0000-0000-0000000000c2')
              where shoot_id = '00000000-0000-0000-0000-0000000005a2'
                 or title = 'Smith proposal' or place is not null and shoot_id = '00000000-0000-0000-0000-0000000005a3') then
    raise exception 'FAIL: team_person_shoots leaks a quoted shoot or a private client'; end if;
  if not exists (select 1 from public.team_person_shoots('00000000-0000-0000-0000-0000000000c2')
                  where shoot_id = '00000000-0000-0000-0000-0000000005a3') then
    raise exception 'FAIL: team_person_shoots misses a confirmed shoot'; end if;
end $$;

-- Partner: reads crew onboarding, can't tick Zuhayr's steps, writes resources.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
begin
  if not exists (select 1 from public.onboarding_steps where person_id = '00000000-0000-0000-0000-0000000000c2' and step = 'w9') then
    raise exception 'FAIL: partner cannot read crew onboarding'; end if;
  begin
    insert into public.onboarding_steps (person_id, step) values ('00000000-0000-0000-0000-0000000000c2', 'contract');
    raise exception 'FAIL: partner ticked a contract';
  exception when insufficient_privilege then null;
  end;
  update public.resources set body = 'Partner edit' where id = '00000000-0000-0000-0000-00000000e501';
  if not exists (select 1 from public.resources where id = '00000000-0000-0000-0000-00000000e501' and body = 'Partner edit') then
    raise exception 'FAIL: partner cannot edit resources'; end if;
  update public.person_gear set item = 'Partner edit' where id = '00000000-0000-0000-0000-00000000e601';
  if exists (select 1 from public.person_gear where id = '00000000-0000-0000-0000-00000000e601' and item = 'Partner edit') then
    raise exception 'FAIL: partner changed crew gear'; end if;
end $$;

reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
begin
  begin
    perform 1 from public.resources limit 1;
    raise exception 'FAIL: anon can query resources';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.person_gear limit 1;
    raise exception 'FAIL: anon can query person_gear';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.onboarding_steps limit 1;
    raise exception 'FAIL: anon can query onboarding_steps';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.team_cards();
    raise exception 'FAIL: anon can call team_cards';
  exception when insufficient_privilege then null;
  end;
end $$;

-- 24. Office + Booking intake (0025). brain_snapshot, office_task_done, office_answers and
-- booking_intake_private are owner only; booking_intake (no money, no contacts) is owner +
-- partner. Crew and anon get nothing. Only the sync (service_role) writes the snapshot/intake.
reset role;
insert into public.brain_snapshot (id, data, brain_sha) values (1, '{"rls":"test"}', 'rls-test')
  on conflict (id) do nothing;
insert into public.office_task_done (task_key, title, done_by) values
  ('rls-test-task', 'RLS task', '00000000-0000-0000-0000-0000000000a1') on conflict (task_key) do nothing;
insert into public.office_answers (decision_key, decision, answer, answered_by) values
  ('rls-test-decision', 'RLS decision', 'Yes', '00000000-0000-0000-0000-0000000000a1') on conflict (decision_key) do nothing;
-- Submitted in the far future so it sorts first in Home's 3-row intake list, however many
-- real New bookings prod has (F24: no check may depend on real data).
insert into public.booking_intake (notion_id, client, service, status, submitted_at) values
  ('rls-test-intake', 'RLS Intake Client', 'Video', 'New', now() + interval '100 years') on conflict (notion_id) do nothing;
insert into public.booking_intake_private (notion_id, budget, email) values
  ('rls-test-intake', '$500 to $1000', 'rls-intake@example.test') on conflict (notion_id) do nothing;
update public.settings set partner_money = true where id = 1; -- even with money on, the partner gets no budgets
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
begin
  if exists (select 1 from public.brain_snapshot) then raise exception 'FAIL: crew reads brain_snapshot'; end if;
  if exists (select 1 from public.office_task_done) then raise exception 'FAIL: crew reads office_task_done'; end if;
  if exists (select 1 from public.office_answers) then raise exception 'FAIL: crew reads office_answers'; end if;
  if exists (select 1 from public.booking_intake) then raise exception 'FAIL: crew reads booking_intake'; end if;
  if exists (select 1 from public.booking_intake_private) then raise exception 'FAIL: crew reads booking_intake_private'; end if;
  begin
    insert into public.office_answers (decision_key, answer) values ('crew-answer', 'No');
    raise exception 'FAIL: crew answered a decision';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.office_task_done (task_key) values ('crew-task');
    raise exception 'FAIL: crew ticked an Office task';
  exception when insufficient_privilege then null;
  end;
end $$;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
begin
  if exists (select 1 from public.brain_snapshot) then raise exception 'FAIL: partner reads brain_snapshot'; end if;
  if exists (select 1 from public.office_task_done) then raise exception 'FAIL: partner reads office_task_done'; end if;
  if exists (select 1 from public.office_answers) then raise exception 'FAIL: partner reads office_answers'; end if;
  if exists (select 1 from public.booking_intake_private) then raise exception 'FAIL: partner reads intake budgets/contacts'; end if;
  if not exists (select 1 from public.booking_intake where notion_id = 'rls-test-intake') then
    raise exception 'FAIL: partner cannot read booking_intake'; end if;
  begin
    insert into public.office_answers (decision_key, answer) values ('partner-answer', 'No');
    raise exception 'FAIL: partner answered a decision';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.booking_intake set status = 'Booked' where notion_id = 'rls-test-intake';
    raise exception 'FAIL: partner changed booking_intake';
  exception when insufficient_privilege then null;
  end;
end $$;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
begin
  if not exists (select 1 from public.brain_snapshot where id = 1) then raise exception 'FAIL: owner cannot read brain_snapshot'; end if;
  if not exists (select 1 from public.booking_intake_private where notion_id = 'rls-test-intake') then
    raise exception 'FAIL: owner cannot read intake budgets'; end if;
  if not exists (select 1 from public.booking_intake where notion_id = 'rls-test-intake') then
    raise exception 'FAIL: owner cannot read booking_intake'; end if;
  insert into public.office_answers (decision_key, decision, answer) values ('rls-test-decision-2', 'RLS decision 2', 'Wait');
  update public.office_answers set answer = 'No' where decision_key = 'rls-test-decision';
  if (select answer from public.office_answers where decision_key = 'rls-test-decision') <> 'No' then
    raise exception 'FAIL: owner cannot change an answer'; end if;
  if (select answered_by from public.office_answers where decision_key = 'rls-test-decision-2') is distinct from '00000000-0000-0000-0000-0000000000a1' then
    raise exception 'FAIL: answer not saved as the owner'; end if;
  if not exists (select 1 from public.audit_log where table_name = 'office_answers' and action = 'UPDATE') then
    raise exception 'FAIL: answers not audited'; end if;
  insert into public.office_task_done (task_key, title) values ('rls-test-task-2', 'RLS task 2');
  update public.office_task_done set done = false where task_key = 'rls-test-task';
  begin
    update public.brain_snapshot set data = '{}' where id = 1;
    raise exception 'FAIL: the app can write brain_snapshot (only the sync may)';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.booking_intake (notion_id) values ('owner-made-intake');
    raise exception 'FAIL: the app can write booking_intake (only the sync may)';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
declare t text;
begin
  foreach t in array array['brain_snapshot', 'office_task_done', 'office_answers', 'booking_intake', 'booking_intake_private'] loop
    begin
      execute format('select 1 from public.%I limit 1', t);
      raise exception 'FAIL: anon can query %', t;
    exception when insufficient_privilege then null;
    end;
  end loop;
end $$;


-- 26. Look (0026): each person writes only their own style; the team default is owner-only
-- to change and readable by anyone linked through team_style().
reset role;
update public.settings set ui_style = 'tokyo', ui_color = 'auto' where id = 1;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
declare n int;
begin
  insert into public.profiles (person_id, ui_style, ui_color) values ('00000000-0000-0000-0000-0000000000c1', 'blackout', 'red')
    on conflict (person_id) do update set ui_style = excluded.ui_style, ui_color = excluded.ui_color;
  if (select ui_style from public.profiles where person_id = '00000000-0000-0000-0000-0000000000c1') <> 'blackout' then
    raise exception 'FAIL: crew cannot save their own style'; end if;
  update public.profiles set ui_style = 'y2k' where person_id = '00000000-0000-0000-0000-0000000000c2';
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL: crew changed another person''s style'; end if;
  update public.settings set ui_style = 'y2k' where id = 1;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL: crew changed the team default style'; end if;
  if (select ui_style from public.team_style()) is distinct from 'tokyo' then
    raise exception 'FAIL: crew cannot read the team default style'; end if;
  begin
    update public.profiles set ui_style = 'Bad Value!' where person_id = '00000000-0000-0000-0000-0000000000c1';
    raise exception 'FAIL: a style id with odd characters was saved';
  exception when check_violation then null;
  end;
end $$;
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
begin
  begin
    perform public.team_style();
    raise exception 'FAIL: anon can read the team style';
  exception when insufficient_privilege then null;
  end;
end $$;


-- 27. Global search (0027): search_all() runs with the caller's own permissions (security
-- invoker) and adds the public-title rule. Crew never get other people's pay, private client
-- names, quotes, booking intake or office rows; partner without money gets no quotes.
reset role;
insert into public.shoots (id, client_id, title, kind, day, place, status) values
  ('00000000-0000-0000-0000-0000000005b7', '00000000-0000-0000-0000-00000000c12e', 'Zedprivate – headshots', 'Photo',
   public.central_today() + 6, '9 Secret St', 'scheduled');
insert into public.tickets (id, group_id, shoot_id, client_id, part, kind, title, day, status) values
  ('00000000-0000-0000-0000-000000000fb7', '00000000-0000-0000-0000-00000000ab07', '00000000-0000-0000-0000-0000000005b7',
   '00000000-0000-0000-0000-00000000c12e', 'shoot', 'Photo', 'Zedprivate – headshots', public.central_today() + 6, 'open');
insert into public.edits (id, person_id, project, client_name) values
  ('00000000-0000-0000-0000-0000000ed027', '00000000-0000-0000-0000-0000000000c1', 'Zedprivate – reel edit', 'Private Person');
insert into public.notifications (id, person_id, kind, title, link) values
  ('00000000-0000-0000-0000-00000000aa27', '00000000-0000-0000-0000-0000000000c1', 'board', 'RLS search note A', '?tab=hub&section=board'),
  ('00000000-0000-0000-0000-00000000bb27', '00000000-0000-0000-0000-0000000000c2', 'board', 'RLS search note B', null);
update public.brain_snapshot set data = data
  || jsonb_build_object('decisions', coalesce(case when jsonb_typeof(data->'decisions') = 'array' then data->'decisions' end, '[]')
       || '[{"key":"rls-search","rank":1,"text":"RLS search decision","dollars":777,"options":[],"answer_in_chat":false}]'::jsonb)
 where id = 1;
create temp table _search (who text, grp text, ref text, title text, sub text, tab text, section text, shoot_id uuid, person_id uuid) on commit drop;
grant all on _search to authenticated;
update public.settings set partner_money = false where id = 1;
set local role authenticated;

-- Crew A
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
insert into _search select 'crew', grp, ref, title, sub, tab, section, shoot_id, person_id from public.search_all('zedprivate', 20);
insert into _search select 'crew', grp, ref, title, sub, tab, section, shoot_id, person_id from public.search_all('headshots', 20);
insert into _search select 'crew', grp, ref, title, sub, tab, section, shoot_id, person_id from public.search_all('reel', 20);
insert into _search select 'crew', grp, ref, title, sub, tab, section, shoot_id, person_id from public.search_all('RLS', 20);
insert into _search select 'crew', grp, ref, title, sub, tab, section, shoot_id, person_id from public.search_all('Test Crew', 20);
insert into _search select 'crew', grp, ref, title, sub, tab, section, shoot_id, person_id from public.search_all('Private Person', 20);
insert into _search select 'crew', grp, ref, title, sub, tab, section, shoot_id, person_id from public.search_all('Secret', 20);
do $$
begin
  if exists (select 1 from _search where who = 'crew' and grp in ('quotes', 'booking', 'office')) then
    raise exception 'FAIL: crew search returns quotes, booking intake or office rows'; end if;
  if exists (select 1 from _search where who = 'crew'
              and concat_ws(' ', title, sub) ~* '(zedprivate|private person|secret st|rls quote lead|rls intake client|rls search decision|rls search note b)') then
    raise exception 'FAIL: crew search leaks a private client name, place or someone else''s row'; end if;
  if exists (select 1 from _search where who = 'crew' and grp = 'people' and concat_ws(' ', title, sub) ~ '(25|30)') then
    raise exception 'FAIL: crew search shows pay on a team card'; end if;
  if not exists (select 1 from _search where who = 'crew' and grp = 'shoots' and shoot_id = '00000000-0000-0000-0000-0000000005b7' and title = 'Headshots') then
    raise exception 'FAIL: crew search misses a private shoot by its public title'; end if;
  if not exists (select 1 from _search where who = 'crew' and grp = 'jobs' and shoot_id = '00000000-0000-0000-0000-0000000005b7') then
    raise exception 'FAIL: crew search misses an open job'; end if;
  if not exists (select 1 from _search where who = 'crew' and grp = 'edits' and ref = '00000000-0000-0000-0000-0000000ed027' and tab = 'edits') then
    raise exception 'FAIL: crew search misses their own edit'; end if;
  if not exists (select 1 from _search where who = 'crew' and grp = 'resources' and ref = '00000000-0000-0000-0000-00000000e501') then
    raise exception 'FAIL: crew search misses a resource'; end if;
  if not exists (select 1 from _search where who = 'crew' and grp = 'inbox' and ref = '00000000-0000-0000-0000-00000000aa27'
                  and tab = 'hub' and section = 'board') then
    raise exception 'FAIL: crew search misses their own notification or its link'; end if;
  if not exists (select 1 from _search where who = 'crew' and grp = 'people' and person_id = '00000000-0000-0000-0000-0000000000c2') then
    raise exception 'FAIL: crew search misses a teammate''s card'; end if;
  if exists (select 1 from _search where who = 'crew' and grp = 'edits' and ref <> '00000000-0000-0000-0000-0000000ed027'
              and title = 'B edit') then
    raise exception 'FAIL: crew search returns someone else''s edit'; end if;
  if exists (select 1 from public.search_all('a', 8)) then raise exception 'FAIL: one-letter search returns rows'; end if;
end $$;

-- Partner, money off: booking intake yes, quotes and office no.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
insert into _search select 'partner', grp, ref, title, sub, tab, section, shoot_id, person_id from public.search_all('RLS', 20);
insert into _search select 'partner', grp, ref, title, sub, tab, section, shoot_id, person_id from public.search_all('RLS quote', 20);
do $$
begin
  if exists (select 1 from _search where who = 'partner' and grp in ('quotes', 'office')) then
    raise exception 'FAIL: partner without partner_money gets quotes (or office) in search'; end if;
  if not exists (select 1 from _search where who = 'partner' and grp = 'booking' and ref = 'rls-test-intake') then
    raise exception 'FAIL: partner search misses booking intake'; end if;
end $$;
reset role;
update public.settings set partner_money = true where id = 1;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
insert into _search select 'partner$', grp, ref, title, sub, tab, section, shoot_id, person_id from public.search_all('RLS quote', 20);
do $$
begin
  if not exists (select 1 from _search where who = 'partner$' and grp = 'quotes' and ref = '00000000-0000-0000-0000-00000000a024') then
    raise exception 'FAIL: partner with partner_money cannot find a quote'; end if;
  if exists (select 1 from _search where who = 'partner$' and concat_ws(' ', title, sub) ~ '995') then
    raise exception 'FAIL: search returns a quote price'; end if;
end $$;

-- Owner: everything, with real titles, still no prices or decision dollars.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
insert into _search select 'owner', grp, ref, title, sub, tab, section, shoot_id, person_id from public.search_all('RLS search decision', 20);
insert into _search select 'owner', grp, ref, title, sub, tab, section, shoot_id, person_id from public.search_all('zedprivate', 20);
insert into _search select 'owner', grp, ref, title, sub, tab, section, shoot_id, person_id from public.search_all('RLS quote lead', 20);
do $$
begin
  if not exists (select 1 from _search where who = 'owner' and grp = 'office' and ref = 'decision:rls-search' and section = 'decisions') then
    raise exception 'FAIL: owner search misses an office decision'; end if;
  if not exists (select 1 from _search where who = 'owner' and grp = 'shoots' and title = 'Zedprivate – headshots') then
    raise exception 'FAIL: owner search misses a shoot by its real title'; end if;
  if not exists (select 1 from _search where who = 'owner' and grp = 'quotes') then
    raise exception 'FAIL: owner search misses a quote'; end if;
  if exists (select 1 from _search where who = 'owner' and concat_ws(' ', title, sub) ~ '(995|777)') then
    raise exception 'FAIL: search returns a price or decision dollars'; end if;
end $$;

-- No linked person (service role) gets nothing; anon can't call it.
reset role;
set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
do $$
begin
  if exists (select 1 from public.search_all('RLS', 20)) then raise exception 'FAIL: search_all returns rows with no signed-in person'; end if;
end $$;
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
begin
  begin
    perform 1 from public.search_all('RLS', 8);
    raise exception 'FAIL: anon can call search_all';
  exception when insufficient_privilege then null;
  end;
end $$;

-- 29. Schedule lanes (0029): schedule_lanes() is owner/partner only, real titles (crew can't call it),
-- flags the same person on two overlapping timed shoots, and returns no money column.
reset role;
insert into public.shoots (id, client_id, title, kind, day, start_time, end_time, place, status, est_hours, crew_ids) values
  ('00000000-0000-0000-0000-0000000029a1', '00000000-0000-0000-0000-00000000c12e', 'Lanesecret – event photos', 'Photo',
   public.central_today() + 9, '2 PM', '5 PM', 'Frisco', 'scheduled', 3, '{}'),
  ('00000000-0000-0000-0000-0000000029a2', '00000000-0000-0000-0000-00000000c11e', 'RLS lanes overlap', 'Video',
   public.central_today() + 9, '4 PM', null, 'Plano', 'tentative', 2, '{00000000-0000-0000-0000-0000000000c2}'),
  ('00000000-0000-0000-0000-0000000029a3', '00000000-0000-0000-0000-00000000c11e', 'RLS lanes nobody', 'Video',
   public.central_today() + 9, 'morning', null, 'Plano', 'scheduled', 1, '{}');
insert into public.tickets (id, group_id, shoot_id, client_id, part, title, kind, day, status, person_id, est_hours) values
  ('00000000-0000-0000-0000-0000000029f1', '00000000-0000-0000-0000-0000000029ab', '00000000-0000-0000-0000-0000000029a1',
   '00000000-0000-0000-0000-00000000c12e', 'shoot', 'Lanesecret – event photos', 'Photo', public.central_today() + 9, 'grabbed',
   '00000000-0000-0000-0000-0000000000c2', 3);
do $$
begin
  if exists (select 1 from pg_proc where proname = 'schedule_lanes'
              and array_to_string(proargnames, ',') ~* '(price|rate|pay|amount|dollar)') then
    raise exception 'FAIL: schedule_lanes returns a money column'; end if;
end $$;
set local role authenticated;

-- Crew A: nothing.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
begin
  if exists (select 1 from public.schedule_lanes(public.central_today(), public.central_today() + 30)) then
    raise exception 'FAIL: crew can read schedule_lanes'; end if;
end $$;

-- Partner: every lane, real titles, the clash flagged, an untimed shoot never clashes.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
begin
  if not exists (select 1 from public.schedule_lanes(public.central_today(), public.central_today() + 13)
                  where shoot_id = '00000000-0000-0000-0000-0000000029a2' and person_id = '00000000-0000-0000-0000-0000000000c2' and clash) then
    raise exception 'FAIL: schedule_lanes misses a quoted shoot''s pencilled crew or its clash'; end if;
  if not exists (select 1 from public.schedule_lanes(public.central_today(), public.central_today() + 13)
                  where shoot_id = '00000000-0000-0000-0000-0000000029a1' and clash and title = 'Lanesecret – event photos') then
    raise exception 'FAIL: partner schedule_lanes misses the real title or the clash'; end if;
  if not exists (select 1 from public.schedule_lanes(public.central_today(), public.central_today() + 13)
                  where shoot_id = '00000000-0000-0000-0000-0000000029a3' and person_id is null and not clash and not timed) then
    raise exception 'FAIL: schedule_lanes misses a shoot with no crew'; end if;
end $$;

-- Owner: same rows, real titles.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
begin
  if not exists (select 1 from public.schedule_lanes(public.central_today() + 9, public.central_today() + 9)
                  where shoot_id = '00000000-0000-0000-0000-0000000029a1' and title = 'Lanesecret – event photos') then
    raise exception 'FAIL: owner schedule_lanes misses the real title'; end if;
  if (select count(*) from public.schedule_lanes(public.central_today() + 9, public.central_today() + 9)
       where shoot_id in ('00000000-0000-0000-0000-0000000029a1', '00000000-0000-0000-0000-0000000029a2', '00000000-0000-0000-0000-0000000029a3')) <> 3 then
    raise exception 'FAIL: owner schedule_lanes misses rows'; end if;
end $$;

-- No linked person gets nothing; anon can't call it.
reset role;
set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
do $$
begin
  if exists (select 1 from public.schedule_lanes(public.central_today(), public.central_today() + 30)) then
    raise exception 'FAIL: schedule_lanes returns rows with no signed-in person'; end if;
end $$;
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
begin
  begin
    perform 1 from public.schedule_lanes(current_date, current_date);
    raise exception 'FAIL: anon can call schedule_lanes';
  exception when insufficient_privilege then null;
  end;
end $$;

-- 28. Edit board and gear checkout (0028). Test rows by fixed id.
-- Crew A holds shoot 5a28 and its edit part (ed28a, private client). B has ed28b; Zuhayr has
-- ed28o (In review). Gear: lens (g28a), mic (g28b).
reset role;
-- rls_expect(sql, code): the statement must fail with an error naming code.
create or replace function pg_temp.rls_expect(q text, code text) returns void language plpgsql as $f$
begin
  begin
    execute q;
  exception when others then
    if sqlerrm like '%' || code || '%' then return; end if;
    raise exception 'FAIL: % gave "%" instead of %', q, sqlerrm, code;
  end;
  raise exception 'FAIL: % should fail with %', q, code;
end $f$;
grant execute on function pg_temp.rls_expect(text, text) to authenticated, anon, service_role;
insert into public.shoots (id, client_id, title, kind, day, status) values
  ('00000000-0000-0000-0000-000000005a28', '00000000-0000-0000-0000-00000000c12e', 'Smith – headshots (Thumbtack)', 'Photo', public.central_today() + 1, 'scheduled');
insert into public.tickets (id, group_id, shoot_id, client_id, part, title, kind, day, due, status, person_id) values
  ('00000000-0000-0000-0000-00000000f28a', '00000000-0000-0000-0000-00000000aa28', '00000000-0000-0000-0000-000000005a28', '00000000-0000-0000-0000-00000000c12e', 'shoot', 'Smith – headshots (Thumbtack)', 'Photo', public.central_today() + 1, null, 'grabbed', '00000000-0000-0000-0000-0000000000c1'),
  ('00000000-0000-0000-0000-00000000f28e', '00000000-0000-0000-0000-00000000aa28', '00000000-0000-0000-0000-000000005a28', '00000000-0000-0000-0000-00000000c12e', 'edit', 'Smith – headshots (Thumbtack) – edit', 'Photo editing', null, public.central_today() + 3, 'grabbed', '00000000-0000-0000-0000-0000000000c1');
insert into public.edits (id, ticket_id, person_id, project, client_name, due, status) values
  ('00000000-0000-0000-0000-0000000ed28a', '00000000-0000-0000-0000-00000000f28e', '00000000-0000-0000-0000-0000000000c1', 'Smith – headshots (Thumbtack) – edit', 'Private Person', public.central_today() + 3, 'Not started'),
  ('00000000-0000-0000-0000-0000000ed28b', null, '00000000-0000-0000-0000-0000000000c2', 'RLS B board edit', 'RLS Test Client', public.central_today() - 1, 'In progress'),
  ('00000000-0000-0000-0000-0000000ed28f', null, '00000000-0000-0000-0000-0000000000a1', 'RLS Zuhayr edit', 'RLS Test Client', null, 'In review');
insert into public.edit_reviews (id, edit_id, by_id, decision, link) values
  ('00000000-0000-0000-0000-0000000e1028', '00000000-0000-0000-0000-0000000ed28f', '00000000-0000-0000-0000-0000000000a1', 'sent', 'https://drive.google.com/file/d/x');
insert into public.gear (id, name) values
  ('00000000-0000-0000-0000-000000009a28', 'RLS lens'),
  ('00000000-0000-0000-0000-000000009b28', 'RLS mic');

-- 28a. Crew A: own edit only, public title, can't skip review, moves it forward with a good link.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
declare b record;
begin
  if exists (select 1 from public.edit_board(30) where id in ('00000000-0000-0000-0000-0000000ed28b', '00000000-0000-0000-0000-0000000ed28f')) then
    raise exception 'FAIL: crew sees other people''s edits on the board'; end if;
  select * into b from public.edit_board(30) where id = '00000000-0000-0000-0000-0000000ed28a';
  if b.id is null then raise exception 'FAIL: crew misses their own edit on the board'; end if;
  if b.title ~* 'smith|thumbtack' or b.client is not null then
    raise exception 'FAIL: board shows crew a private client (title %, client %)', b.title, b.client; end if;
  perform pg_temp.rls_expect($q$update public.edits set status = 'Delivered' where id = '00000000-0000-0000-0000-0000000ed28a'$q$, 'REVIEW_ONLY');
  perform pg_temp.rls_expect($q$update public.edits set revisions = 5 where id = '00000000-0000-0000-0000-0000000ed28a'$q$, 'REVIEW_ONLY');
  perform pg_temp.rls_expect($q$update public.edits set status = 'In review' where id = '00000000-0000-0000-0000-0000000ed28a'$q$, 'REVIEW_LINK');
  perform pg_temp.rls_expect($q$insert into public.edits (person_id, project, status) values ('00000000-0000-0000-0000-0000000000c1', 'Sneaky', 'Delivered')$q$, 'REVIEW_ONLY');
  perform pg_temp.rls_expect($q$select public.edit_start('00000000-0000-0000-0000-0000000ed28b')$q$, 'NOT_YOURS');
  perform public.edit_start('00000000-0000-0000-0000-0000000ed28a');
  if (select status from public.edits where id = '00000000-0000-0000-0000-0000000ed28a') <> 'In progress' then
    raise exception 'FAIL: Start did not move the edit to In progress'; end if;
  perform pg_temp.rls_expect($q$select public.edit_send_for_review('00000000-0000-0000-0000-0000000ed28a', 'http://app.frame.io/x')$q$, 'BAD_LINK');
  perform pg_temp.rls_expect($q$select public.edit_send_for_review('00000000-0000-0000-0000-0000000ed28a', 'https://evil.example/frame.io')$q$, 'BAD_LINK');
  perform public.edit_send_for_review('00000000-0000-0000-0000-0000000ed28a', 'https://app.frame.io/reviews/rls');
  if (select status from public.edits where id = '00000000-0000-0000-0000-0000000ed28a') <> 'In review' then
    raise exception 'FAIL: Send for review did not move the edit to In review'; end if;
  perform pg_temp.rls_expect($q$select public.edit_review('00000000-0000-0000-0000-0000000ed28a', 'approved', null, 'https://mega.nz/folder/x')$q$, 'NOT_LEAD');
  if (select count(*) from public.edit_reviews where edit_id = '00000000-0000-0000-0000-0000000ed28a') <> 1 then
    raise exception 'FAIL: crew cannot read their own edit''s reviews'; end if;
  if exists (select 1 from public.edit_reviews where edit_id <> '00000000-0000-0000-0000-0000000ed28a') then
    raise exception 'FAIL: crew reads other edits'' reviews'; end if;
  begin
    insert into public.edit_reviews (edit_id, by_id, decision) values ('00000000-0000-0000-0000-0000000ed28a', '00000000-0000-0000-0000-0000000000c1', 'approved');
    raise exception 'FAIL: crew wrote a review row';
  exception when insufficient_privilege then null;
  end;
end $$;

-- 28b. Partner: reviews crew edits (not Zuhayr's), a note is needed to ask for changes.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
begin
  if exists (select 1 from public.edit_board(30) where id = '00000000-0000-0000-0000-0000000ed28f') then
    raise exception 'FAIL: partner sees Zuhayr''s edit on the board'; end if;
  if not exists (select 1 from public.edit_board(30) where id = '00000000-0000-0000-0000-0000000ed28a' and title ~ 'Smith' and client = 'Private Person') then
    raise exception 'FAIL: partner board misses the real title'; end if;
  if exists (select 1 from public.edit_reviews where edit_id = '00000000-0000-0000-0000-0000000ed28f') then
    raise exception 'FAIL: partner reads reviews of Zuhayr''s edit'; end if;
  perform pg_temp.rls_expect($q$select public.edit_review('00000000-0000-0000-0000-0000000ed28f', 'approved', null, 'https://mega.nz/folder/x')$q$, 'NOT_LEAD');
  perform pg_temp.rls_expect($q$select public.edit_review('00000000-0000-0000-0000-0000000ed28a', 'changes', '  ')$q$, 'NOTE_NEEDED');
  perform public.edit_review('00000000-0000-0000-0000-0000000ed28a', 'changes', 'Trim the intro');
  if not exists (select 1 from public.edits where id = '00000000-0000-0000-0000-0000000ed28a'
                  and status = 'In progress' and revisions = 1 and changes_requested) then
    raise exception 'FAIL: Request changes did not add a revision and send it back'; end if;
end $$;

-- 28c. Crew A is told, sends it again; Zuhayr approves with a delivery link, the ticket closes.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
begin
  if not exists (select 1 from public.notifications where kind = 'edit' and ref = 'edit:00000000-0000-0000-0000-0000000ed28a'
                  and title like 'Changes requested%' and body like '%Trim the intro%') then
    raise exception 'FAIL: the editor was not told about requested changes'; end if;
  if (select last_note from public.edit_board(30) where id = '00000000-0000-0000-0000-0000000ed28a') is distinct from 'Trim the intro' then
    raise exception 'FAIL: board misses the change note'; end if;
  perform public.edit_send_for_review('00000000-0000-0000-0000-0000000ed28a', 'https://drive.google.com/file/d/rls2');
  if (select changes_requested from public.edits where id = '00000000-0000-0000-0000-0000000ed28a') then
    raise exception 'FAIL: sending again did not clear Changes requested'; end if;
end $$;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
begin
  if not exists (select 1 from public.notifications where kind = 'edit' and ref = 'review:00000000-0000-0000-0000-0000000ed28a') then
    raise exception 'FAIL: Zuhayr was not told an edit is ready for review'; end if;
  -- Since 0040 an empty link uses the delivered (review) link, so check a bad link instead.
  perform pg_temp.rls_expect($q$select public.edit_review('00000000-0000-0000-0000-0000000ed28a', 'approved', null, 'http://example.com/x')$q$, 'BAD_LINK');
  perform public.edit_review('00000000-0000-0000-0000-0000000ed28a', 'approved', null, 'https://mega.nz/folder/rls');
  if not exists (select 1 from public.edits where id = '00000000-0000-0000-0000-0000000ed28a' and status = 'Delivered' and mega_link = 'https://mega.nz/folder/rls') then
    raise exception 'FAIL: Approve did not deliver the edit with its link'; end if;
  if (select status from public.tickets where id = '00000000-0000-0000-0000-00000000f28e') <> 'done' then
    raise exception 'FAIL: Approve did not close the edit ticket'; end if;
  if (select count(*) from public.edit_reviews where edit_id = '00000000-0000-0000-0000-0000000ed28a') <> 4 then
    raise exception 'FAIL: review history should have 4 rows'; end if;
end $$;

-- 28d. Gear, crew A: checks out available gear only for a shoot they hold, for themselves.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
begin
  if not exists (select 1 from public.gear_shoots() where id = '00000000-0000-0000-0000-000000005a28' and title !~* 'smith') then
    raise exception 'FAIL: gear_shoots misses my shoot (or shows the private title)'; end if;
  if exists (select 1 from public.gear_shoots() where id = '00000000-0000-0000-0000-0000000005a1') then
    raise exception 'FAIL: gear_shoots lists a shoot crew A does not hold'; end if;
  perform pg_temp.rls_expect($q$select public.gear_check_out('00000000-0000-0000-0000-000000009a28', public.central_today() + 2, '00000000-0000-0000-0000-0000000005a1')$q$, 'NOT_YOUR_SHOOT');
  perform pg_temp.rls_expect($q$select public.gear_check_out('00000000-0000-0000-0000-000000009a28', public.central_today() + 2, null)$q$, 'NOT_YOUR_SHOOT');
  perform pg_temp.rls_expect($q$select public.gear_check_out('00000000-0000-0000-0000-000000009a28', public.central_today() + 2, '00000000-0000-0000-0000-000000005a28', '00000000-0000-0000-0000-0000000000c2')$q$, 'NOT_YOURS');
  perform pg_temp.rls_expect($q$select public.gear_check_out('00000000-0000-0000-0000-000000009a28', public.central_today() - 1, '00000000-0000-0000-0000-000000005a28')$q$, 'BAD_DATE');
  perform public.gear_check_out('00000000-0000-0000-0000-000000009a28', public.central_today() + 2, '00000000-0000-0000-0000-000000005a28');
  if (select holder_id from public.gear where id = '00000000-0000-0000-0000-000000009a28') is distinct from '00000000-0000-0000-0000-0000000000c1' then
    raise exception 'FAIL: checkout did not set the holder'; end if;
  perform pg_temp.rls_expect($q$select public.gear_check_out('00000000-0000-0000-0000-000000009a28', public.central_today() + 2, '00000000-0000-0000-0000-000000005a28')$q$, 'GEAR_OUT');
  if not exists (select 1 from public.gear_desk() where id = '00000000-0000-0000-0000-000000009a28' and holder = 'Test' and not overdue and shoot_title !~* 'smith') then
    raise exception 'FAIL: gear_desk does not show who has the lens'; end if;
  begin
    insert into public.gear_checkouts (gear_id, person_id, due_back) values ('00000000-0000-0000-0000-000000009b28', '00000000-0000-0000-0000-0000000000c1', current_date);
    raise exception 'FAIL: crew wrote a checkout row directly';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.gear (name) values ('crew gear 0028');
    raise exception 'FAIL: crew added gear';
  exception when insufficient_privilege then null;
  end;
  perform pg_temp.rls_expect($q$select public.gear_overdue_alerts()$q$, 'permission denied');
end $$;

-- 28e. Partner: adds gear, checks the mic out to B (no shoot needed), reads every checkout.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
begin
  insert into public.gear (name) values ('RLS partner light');
  perform public.gear_check_out('00000000-0000-0000-0000-000000009b28', public.central_today(), null, '00000000-0000-0000-0000-0000000000c2');
  if (select count(*) from public.gear_checkouts where gear_id in ('00000000-0000-0000-0000-000000009a28', '00000000-0000-0000-0000-000000009b28')) <> 2 then
    raise exception 'FAIL: partner cannot read every checkout'; end if;
end $$;
reset role;
update public.gear_checkouts set due_back = public.central_today() - 2 where gear_id = '00000000-0000-0000-0000-000000009b28';

-- 28f. Crew A: not B's checkout, returns their own with a condition note.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
declare b uuid;
begin
  if exists (select 1 from public.gear_checkouts where person_id <> '00000000-0000-0000-0000-0000000000c1') then
    raise exception 'FAIL: crew reads other people''s checkouts'; end if;
  if not exists (select 1 from public.gear_desk() where id = '00000000-0000-0000-0000-000000009b28' and overdue) then
    raise exception 'FAIL: gear_desk does not flag overdue gear'; end if;
  select checkout_id into b from public.gear_desk() where id = '00000000-0000-0000-0000-000000009b28';
  perform pg_temp.rls_expect(format('select public.gear_check_in(%L)', b), 'NOT_YOURS');
  select checkout_id into b from public.gear_desk() where id = '00000000-0000-0000-0000-000000009a28';
  perform public.gear_check_in(b, 'Scratch on the hood');
  if not exists (select 1 from public.gear_desk() where id = '00000000-0000-0000-0000-000000009a28'
                  and checkout_id is null and holder_id is null and last_condition = 'Scratch on the hood') then
    raise exception 'FAIL: check-in did not free the lens with its condition'; end if;
  perform pg_temp.rls_expect(format('select public.gear_check_in(%L)', b), 'NOT_OUT');
end $$;

-- 28g. The sync tells Zuhayr once per item per day.
reset role;
set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
do $$
begin
  if public.gear_overdue_alerts() < 1 then raise exception 'FAIL: overdue gear not alerted'; end if;
  perform public.gear_overdue_alerts();
  if (select count(*) from public.notifications where person_id = '00000000-0000-0000-0000-0000000000a1' and kind = 'gear'
       and ref like 'gear:%' and title = 'Gear overdue: RLS mic') <> 1 then
    raise exception 'FAIL: overdue gear should alert Zuhayr exactly once a day'; end if;
  if exists (select 1 from public.notifications where person_id in ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000c2') and kind = 'gear') then
    raise exception 'FAIL: overdue alert went to someone other than Zuhayr'; end if;
end $$;
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
begin
  perform pg_temp.rls_expect('select * from public.gear_desk()', 'permission denied');
  perform pg_temp.rls_expect('select * from public.edit_board(30)', 'permission denied');
  perform pg_temp.rls_expect('select * from public.gear_checkouts', 'permission denied');
  perform pg_temp.rls_expect('select * from public.edit_reviews', 'permission denied');
end $$;

-- 30. Home (0030): home_dashboard() returns one jsonb for the caller only. Crew get no one
-- else's pay, no client prices, no private client names, no quotes/office/booking intake;
-- partner without partner_money gets no $; anon can't call it; home_layout is own-row only.
reset role;
create temp table _home (who text, j jsonb) on commit drop;
grant all on _home to authenticated;
update public.settings set partner_money = false where id = 1;
set local role authenticated;

-- Clash: crew A holds a 10 AM–12 PM shoot today; an open 11 AM job the same day overlaps it.
reset role;
insert into public.shoots (id, client_id, title, kind, day, start_time, end_time, status) values
  ('00000000-0000-0000-0000-0000000030a1', '00000000-0000-0000-0000-00000000c11e', 'RLS home held', 'Video', public.central_today(), '10 AM', '12 PM', 'scheduled'),
  ('00000000-0000-0000-0000-0000000030a2', '00000000-0000-0000-0000-00000000c11e', 'RLS home open clash', 'Video', public.central_today(), '11 AM', null, 'scheduled'),
  ('00000000-0000-0000-0000-0000000030a3', '00000000-0000-0000-0000-00000000c11e', 'RLS home open later', 'Video', public.central_today(), '3 PM', null, 'scheduled');
insert into public.tickets (id, group_id, shoot_id, client_id, part, kind, title, day, start_time, status, person_id, est_hours) values
  ('00000000-0000-0000-0000-0000000030f1', '00000000-0000-0000-0000-0000000030b1', '00000000-0000-0000-0000-0000000030a1', '00000000-0000-0000-0000-00000000c11e', 'shoot', 'Video', 'RLS home held', public.central_today(), '10 AM', 'grabbed', '00000000-0000-0000-0000-0000000000c1', 2),
  ('00000000-0000-0000-0000-0000000030f2', '00000000-0000-0000-0000-0000000030b2', '00000000-0000-0000-0000-0000000030a2', '00000000-0000-0000-0000-00000000c11e', 'shoot', 'Video', 'RLS home open clash', public.central_today(), '11 AM', 'open', null, 2),
  ('00000000-0000-0000-0000-0000000030f3', '00000000-0000-0000-0000-0000000030b3', '00000000-0000-0000-0000-0000000030a3', '00000000-0000-0000-0000-00000000c11e', 'shoot', 'Video', 'RLS home open later', public.central_today(), '3 PM', 'open', null, 2);
set local role authenticated;

-- Crew A
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
insert into _home select 'crew', public.home_dashboard();
-- F24 (0041): the test jobs are checked in the FULL list (home_open_jobs()), not Home's first 4,
-- so real open jobs on prod can't push them out. Home's list must be that list's first 4.
do $$
declare j jsonb := (select j from _home where who = 'crew');
begin
  if not exists (select 1 from public.home_open_jobs() o
                  where o.job->>'ticket_id' = '00000000-0000-0000-0000-0000000030f2' and o.job->>'clash' = 'RLS home held') then
    raise exception 'FAIL: crew Home job that overlaps their own shoot has no clash'; end if;
  if not exists (select 1 from public.home_open_jobs() o where o.job->>'ticket_id' = '00000000-0000-0000-0000-0000000030f3')
     or exists (select 1 from public.home_open_jobs() o
                 where o.job->>'ticket_id' = '00000000-0000-0000-0000-0000000030f3' and o.job->>'clash' is not null) then
    raise exception 'FAIL: crew Home job that does not overlap is missing or shows a clash'; end if;
  if (j->'jobs'->>'n')::int <> (select count(*) from public.home_open_jobs())
     -- sort_key is unique since 0053 (ends with the ticket id); the extra tie-break keeps this
     -- check exact even if that ever changes.
     or j->'jobs'->'list' <> coalesce((select jsonb_agg(z.job order by z.sort_key, z.job->>'ticket_id')
                                         from (select * from public.home_open_jobs() o order by o.sort_key, o.job->>'ticket_id' limit 4) z), '[]'::jsonb) then
    raise exception 'FAIL: crew Home jobs card is not the first 4 of home_open_jobs()'; end if;
  if (select count(*) from public.home_open_jobs()) <> (select count(distinct o.sort_key) from public.home_open_jobs() o) then
    raise exception 'FAIL: home_open_jobs() sort_key is not unique (0053)'; end if;
  if exists (select 1 from public.home_open_jobs() o where o.job::text ~* '(zedprivate|private person|secret st|1 home st|\$500)') then
    raise exception 'FAIL: crew open jobs leak a private client name or place'; end if;
end $$;
do $$
declare j jsonb := (select j from _home where who = 'crew');
begin
  if j is null or j->>'role' <> 'crew' then raise exception 'FAIL: crew Home is empty'; end if;
  if j ?| array['needs', 'nums', 'decisions', 'intake', 'sync', 'crewnow', 'creative', 'load', 'sched', 'days'] then
    raise exception 'FAIL: crew Home has owner/partner cards (needs, numbers, decisions, intake, sync ...)'; end if;
  -- 995 (quote price) and 777 (decision dollars) as whole numbers only: random uuids and
  -- microsecond timestamps in the payload can contain those digits (flaky before).
  if j::text ~* '(zedprivate|private person|secret st|1 home st|smith proposal|rls intake client|rls search decision|rls quote lead|rls search note b|b edit|\m995\M|\m777\M|\$500)' then
    raise exception 'FAIL: crew Home leaks a private client, someone else''s row, a price or decision dollars'; end if;
  if (j->'week'->>'est_pay')::numeric is distinct from
     (select round(coalesce(sum(est_pay), 0), 2) from public.my_week((j->'week'->>'start')::date)) then
    raise exception 'FAIL: crew Home week pay is not the caller''s own my_week()'; end if;
  if not exists (select 1 from public.home_open_jobs() o
                  where o.job->>'shoot_id' = '00000000-0000-0000-0000-0000000005b7' and o.job->>'title' = 'Headshots' and o.job->>'place' is null) then
    raise exception 'FAIL: crew Home jobs miss a private job by its public title (or show its place)'; end if;
  if (j->'inbox'->>'unread')::int <> (select count(*) from public.notifications where person_id = public.my_person_id() and read_at is null) then
    raise exception 'FAIL: crew Home inbox count is not their own'; end if;
  if octet_length(j::text) > 16000 then raise exception 'FAIL: crew Home payload over 16 KB (%)', octet_length(j::text); end if;
  raise notice 'home payload crew: % bytes', octet_length(j::text);
end $$;

-- Layout: own row only, cleaned, read back through home_dashboard().
select public.set_home_layout('{"order":["week","next","BAD KEY","edits"],"hidden":["posts"],"extra":"x"}');
do $$
declare l jsonb := public.home_dashboard()->'layout';
begin
  if l->'order' <> '["week","next","edits"]'::jsonb or l->'hidden' <> '["posts"]'::jsonb or l ? 'extra' then
    raise exception 'FAIL: set_home_layout did not save a clean layout (%)', l; end if;
  update public.profiles set home_layout = '{"order":["x"]}' where person_id = '00000000-0000-0000-0000-0000000000c2';
  if exists (select 1 from public.profiles where person_id = '00000000-0000-0000-0000-0000000000c2' and home_layout is not null) then
    raise exception 'FAIL: crew changed someone else''s Home layout'; end if;
  begin
    perform public.set_home_layout('[1,2]');
    raise exception 'FAIL: set_home_layout took a non-object';
  exception when raise_exception then
    if sqlerrm like 'FAIL%' then raise; end if;
  end;
end $$;

-- Partner, money off: creative, load, schedule, intake; no $ and no owner cards.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
insert into _home select 'partner', public.home_dashboard();
do $$
declare j jsonb := (select j from _home where who = 'partner');
begin
  if not (j ?& array['creative', 'load', 'sched', 'intake', 'week']) then raise exception 'FAIL: partner Home misses its cards'; end if;
  if j ?| array['needs', 'nums', 'decisions', 'sync', 'crewnow'] then raise exception 'FAIL: partner Home has owner-only cards'; end if;
  if exists (select 1 from public.home_open_jobs()) then raise exception 'FAIL: home_open_jobs() returns jobs to the partner (crew only)'; end if;
  if (j->>'pay')::boolean or j->'week'->>'est_pay' is not null then raise exception 'FAIL: partner without partner_money gets $ on Home'; end if;
  if j::text ~* '(\$500|rls-intake@|\m995\M|\m777\M)' then raise exception 'FAIL: partner Home has a budget, contact, price or decision dollars'; end if;
  if not exists (select 1 from jsonb_array_elements(j->'intake'->'list') x where x->>'id' = 'rls-test-intake') then
    raise exception 'FAIL: partner Home misses booking intake'; end if;
  update public.profiles set home_layout = '{"order":["x"]}' where person_id = '00000000-0000-0000-0000-0000000000c1';
  if exists (select 1 from public.profiles where person_id = '00000000-0000-0000-0000-0000000000c1' and home_layout->'order' = '["x"]') then
    raise exception 'FAIL: partner changed crew''s Home layout'; end if;
  raise notice 'home payload partner: % bytes', octet_length(j::text);
end $$;
reset role;
update public.settings set partner_money = true where id = 1;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
begin
  if public.home_dashboard()->'week'->>'est_pay' is null then raise exception 'FAIL: partner with partner_money gets no week pay'; end if;
end $$;
reset role;
update public.settings set partner_money = false where id = 1;
set local role authenticated;

-- Owner: the Command cards; can't change someone else's layout either.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
insert into _home select 'owner', public.home_dashboard();
do $$
declare j jsonb := (select j from _home where who = 'owner');
begin
  if not (j ?& array['needs', 'nums', 'days', 'decisions', 'intake', 'crewnow', 'sync']) then raise exception 'FAIL: owner Home misses Command cards'; end if;
  if j ? 'jobs' or j ? 'week' then raise exception 'FAIL: owner Home has crew cards'; end if;
  if exists (select 1 from public.home_open_jobs()) then raise exception 'FAIL: home_open_jobs() returns jobs to the owner (crew only)'; end if;
  if j->'nums'->>'owed' is null then raise exception 'FAIL: owner Home has no pay owed'; end if;
  if j::text ~* '(\$500|rls-intake@)' then raise exception 'FAIL: owner Home carries intake budgets or contacts (Booking intake has them)'; end if;
  begin
    update public.profiles set home_layout = '{"order":["x"]}' where person_id = '00000000-0000-0000-0000-0000000000c2';
    raise exception 'FAIL: owner changed crew''s Home layout';
  exception when insufficient_privilege then null;
  end;
  raise notice 'home payload owner: % bytes', octet_length(j::text);
end $$;

-- No linked person gets null; anon can't call either function.
reset role;
set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
do $$
begin
  if public.home_dashboard() is not null then raise exception 'FAIL: home_dashboard returns data with no signed-in person'; end if;
end $$;
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
begin
  begin
    perform public.home_dashboard();
    raise exception 'FAIL: anon can call home_dashboard';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.set_home_layout('{}');
    raise exception 'FAIL: anon can call set_home_layout';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.home_open_jobs();
    raise exception 'FAIL: anon can call home_open_jobs';
  exception when insufficient_privilege then null;
  end;
end $$;

-- 30b. Setup isn't a sync error (0041). hub_counts() sync_errors goes up for a real failure,
-- not for setup waiting on Zuhayr. Counted as a difference, so real sync_log rows don't matter.
reset role;
create temp table _se (n int) on commit drop;
grant all on _se to authenticated;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
insert into _se select (public.hub_counts()->>'sync_errors')::int;
reset role;
insert into public.sync_log (source, ok, message) values
  ('mega', false, 'GH_DISPATCH_TOKEN is not set, so the MEGA sorter was not started'),
  ('notion_leads', false, 'error: Leads not shared with the CrewHub Notion connection'),
  ('notion', false, 'RLS real failure');
set local role authenticated;
do $$
begin
  if not public.sync_is_setup('GH_DISPATCH_TOKEN is not set') or public.sync_is_setup('permission denied for function is_lead')
     or public.sync_is_setup(null) then
    raise exception 'FAIL: sync_is_setup() patterns'; end if;
  if (public.hub_counts()->>'sync_errors')::int <> (select n from _se) + 1 then
    raise exception 'FAIL: hub_counts() counts setup as sync errors (or misses a real one)'; end if;
end $$;

-- 31. Field polish (0031): Got it on the call time, parking note, offline-safe clock and
-- check-in, the "Still clocked in?" nudge and the 8 PM not-confirmed alert. Test rows by fixed id.
-- Shoot 5a31 is tomorrow (A and B on it, call 1:30 PM). Shoot 5a3c ended an hour ago (A on it).
reset role;
update public.time_clock set ended_at = greatest(started_at, now())
 where person_id = '00000000-0000-0000-0000-0000000000c1' and ended_at is null;
insert into public.shoots (id, client_id, title, kind, day, start_time, call_time, status) values
  ('00000000-0000-0000-0000-000000005a31', '00000000-0000-0000-0000-00000000c11e', 'RLS call sheet shoot', 'Video', public.central_today() + 1, '2 PM', '1:30 PM', 'scheduled');
insert into public.shoots (id, client_id, title, kind, day, start_time, end_time, status) values
  ('00000000-0000-0000-0000-000000005a3c', '00000000-0000-0000-0000-00000000c11e', 'RLS ended shoot', 'Video',
   ((now() - interval '1 hour') at time zone 'America/Chicago')::date,
   to_char((now() - interval '3 hours') at time zone 'America/Chicago', 'FMHH12:MI AM'),
   to_char((now() - interval '1 hour') at time zone 'America/Chicago', 'FMHH12:MI AM'), 'scheduled');
insert into public.tickets (id, group_id, shoot_id, client_id, part, title, kind, day, status, person_id) values
  ('00000000-0000-0000-0000-00000000f31a', '00000000-0000-0000-0000-00000000aa31', '00000000-0000-0000-0000-000000005a31', '00000000-0000-0000-0000-00000000c11e', 'shoot', 'RLS call sheet shoot', 'Video', public.central_today() + 1, 'grabbed', '00000000-0000-0000-0000-0000000000c1'),
  ('00000000-0000-0000-0000-00000000f31b', '00000000-0000-0000-0000-00000000aa31', '00000000-0000-0000-0000-000000005a31', '00000000-0000-0000-0000-00000000c11e', 'shoot', 'RLS call sheet shoot', 'Video', public.central_today() + 1, 'grabbed', '00000000-0000-0000-0000-0000000000c2'),
  ('00000000-0000-0000-0000-00000000f31c', '00000000-0000-0000-0000-00000000aa3c', '00000000-0000-0000-0000-000000005a3c', '00000000-0000-0000-0000-00000000c11e', 'shoot', 'RLS ended shoot', 'Video', null, 'grabbed', '00000000-0000-0000-0000-0000000000c1');

-- 31a. Owner sets parking. Crew B confirms the call time.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
select public.set_shoot_parking('00000000-0000-0000-0000-000000005a31', 'Garage on 2nd St, level 3');
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000dddd","email":"rls-crew-b@example.test","role":"authenticated"}', true);
select public.shoot_confirm('00000000-0000-0000-0000-000000005a31');

-- 31b. Crew A: own confirm only, can't write rows or parking, Got it is safe to send twice.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
declare x jsonb;
begin
  if exists (select 1 from public.shoot_confirms where person_id <> '00000000-0000-0000-0000-0000000000c1') then
    raise exception 'FAIL: crew reads other people''s confirms'; end if;
  x := public.shoot_extras('00000000-0000-0000-0000-000000005a31');
  if not (x->>'must_confirm')::boolean or x->>'confirmed_at' is not null then
    raise exception 'FAIL: crew A should be asked for Got it (%)', x; end if;
  if x->'confirms' <> '[]'::jsonb then raise exception 'FAIL: crew sees who confirmed'; end if;
  if x->>'parking' is distinct from 'Garage on 2nd St, level 3' then raise exception 'FAIL: crew on the shoot misses the parking note'; end if;
  if public.shoot_extras('00000000-0000-0000-0000-0000000005a1') is not null then
    raise exception 'FAIL: shoot_extras opens a shoot crew A is not on'; end if;
  begin
    insert into public.shoot_confirms (shoot_id, person_id, call_time_seen) values ('00000000-0000-0000-0000-000000005a31', '00000000-0000-0000-0000-0000000000c2', 'x');
    raise exception 'FAIL: crew wrote a confirm row directly';
  exception when insufficient_privilege then null;
  end;
  perform pg_temp.rls_expect($q$select public.set_shoot_parking('00000000-0000-0000-0000-000000005a31', 'Street')$q$, 'NOT_ALLOWED');
  update public.shoots set parking = 'Street' where id = '00000000-0000-0000-0000-000000005a31';
  perform pg_temp.rls_expect($q$select public.shoot_confirm('00000000-0000-0000-0000-0000000005a1')$q$, 'NOT_YOURS');
  perform public.shoot_confirm('00000000-0000-0000-0000-000000005a31');
  perform public.shoot_confirm('00000000-0000-0000-0000-000000005a31');
  if (select count(*) from public.shoot_confirms where shoot_id = '00000000-0000-0000-0000-000000005a31') <> 1 then
    raise exception 'FAIL: Got it twice should leave one row'; end if;
  if public.shoot_extras('00000000-0000-0000-0000-000000005a31')->>'confirmed_at' is null then
    raise exception 'FAIL: Got it did not confirm'; end if;
end $$;
reset role;
do $$
begin
  if (select parking from public.shoots where id = '00000000-0000-0000-0000-000000005a31') <> 'Garage on 2nd St, level 3' then
    raise exception 'FAIL: crew changed the parking note'; end if;
end $$;

-- 31c. Partner reads all confirms; changing the call time resets them.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
declare x jsonb;
begin
  if (select count(*) from public.shoot_confirms where shoot_id = '00000000-0000-0000-0000-000000005a31') <> 2 then
    raise exception 'FAIL: partner cannot read every confirm'; end if;
  x := public.shoot_extras('00000000-0000-0000-0000-000000005a31');
  if (select count(*) from jsonb_array_elements(x->'confirms') e where (e->>'ok')::boolean) <> 2 then
    raise exception 'FAIL: partner should see 2 confirmed (%)', x->'confirms'; end if;
  perform public.set_shoot_info('00000000-0000-0000-0000-000000005a31', '1 PM', null);
  x := public.shoot_extras('00000000-0000-0000-0000-000000005a31');
  if exists (select 1 from jsonb_array_elements(x->'confirms') e where (e->>'ok')::boolean) then
    raise exception 'FAIL: a call time change did not reset the confirms'; end if;
  perform public.set_shoot_parking('00000000-0000-0000-0000-000000005a31', '  ');
  if (select parking from public.shoots where id = '00000000-0000-0000-0000-000000005a31') is not null then
    raise exception 'FAIL: partner could not clear the parking note'; end if;
end $$;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
begin
  if (select count(*) from public.shoot_confirms where shoot_id = '00000000-0000-0000-0000-000000005a31') <> 2 then
    raise exception 'FAIL: owner cannot read every confirm'; end if;
end $$;

-- 31d. Crew A: asked again after the change; an old offline Got it stays stale. Offline replay
-- of clock in/out and check-in is safe to send twice and keeps the tapped time.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
declare x jsonb; c uuid; h1 uuid; h2 uuid; t1 timestamptz; t2 timestamptz;
begin
  x := public.shoot_extras('00000000-0000-0000-0000-000000005a31');
  if x->>'confirmed_at' is not null or not (x->>'call_changed')::boolean then
    raise exception 'FAIL: crew A not asked again after the call time changed (%)', x; end if;
  perform public.shoot_confirm('00000000-0000-0000-0000-000000005a31', public.call_key(public.central_today() + 1, '1:30 PM', '2 PM'), now() - interval '1 hour');
  if public.shoot_extras('00000000-0000-0000-0000-000000005a31')->>'confirmed_at' is not null then
    raise exception 'FAIL: an offline Got it for the old call time counted'; end if;

  c := public.clock_in_at('00000000-0000-0000-0000-0000000031c1', now() - interval '2 hours');
  if c <> '00000000-0000-0000-0000-0000000031c1' or public.clock_in_at('00000000-0000-0000-0000-0000000031c1', now()) <> c then
    raise exception 'FAIL: clock_in_at twice should return the same clock'; end if;
  if (select count(*) from public.time_clock where person_id = public.my_person_id() and ended_at is null) <> 1 then
    raise exception 'FAIL: clock_in_at twice made two clocks'; end if;
  if (select started_at from public.time_clock where id = c) <> now() - interval '2 hours' then
    raise exception 'FAIL: clock_in_at did not keep the tapped time'; end if;
  perform pg_temp.rls_expect($q$select public.clock_in_at('00000000-0000-0000-0000-0000000031c9', now())$q$, 'ALREADY_CLOCKED_IN');
  h1 := public.clock_out_at('00000000-0000-0000-0000-0000000031d1', now() - interval '1 hour');
  h2 := public.clock_out_at('00000000-0000-0000-0000-0000000031d1', now());
  if h1 is null or h1 <> h2 then raise exception 'FAIL: clock_out_at twice should return the same hours row'; end if;
  if not exists (select 1 from public.hours where id = h1 and hours = 1 and note like '%sent offline%') then
    raise exception 'FAIL: offline clock out should log 1h marked sent offline'; end if;
  if (select count(*) from public.hours where person_id = public.my_person_id() and id = h1) <> 1 then
    raise exception 'FAIL: clock_out_at twice logged twice'; end if;
  -- A future time is clamped to now; a time days ago to 24 hours back.
  c := public.clock_in_at('00000000-0000-0000-0000-0000000031c2', now() - interval '5 days');
  if (select started_at from public.time_clock where id = c) <> now() - interval '24 hours' then
    raise exception 'FAIL: clock_in_at did not clamp an old time'; end if;
  perform public.clock_cancel();
  -- Check-in on the ended shoot (today), sent twice: the first time wins.
  -- Skip between midnight and 3 AM Central: 3 hours back is yesterday there (NOT_TODAY).
  if ((now() - interval '3 hours') at time zone 'America/Chicago')::date = public.central_today() then
    t1 := public.check_in_at('00000000-0000-0000-0000-000000005a3c', now() - interval '3 hours');
    t2 := public.check_in_at('00000000-0000-0000-0000-000000005a3c', now());
    if t1 <> t2 or t1 <> now() - interval '3 hours' then raise exception 'FAIL: check_in_at twice changed the time'; end if;
  end if;
  perform pg_temp.rls_expect($q$select public.check_in_at('00000000-0000-0000-0000-000000005a31', now())$q$, 'NOT_TODAY');
  -- Still clocked in from before the shoot ended: the nudge below finds this clock.
  perform public.clock_in_at('00000000-0000-0000-0000-0000000031c3', now() - interval '150 minutes');
  if exists (select 1 from public.field_alerts) then raise exception 'FAIL: crew reads field_alerts'; end if;
  perform pg_temp.rls_expect('select public.clock_nudges()', 'permission denied');
  perform pg_temp.rls_expect('select public.confirm_alerts()', 'permission denied');
end $$;

-- 31e. The sync: "Still clocked in?" once per clock; 8 PM alert to Zuhayr once per shoot per day.
reset role;
set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
do $$
declare eight timestamptz := (public.central_today() + time '20:05') at time zone 'America/Chicago';
begin
  perform public.clock_nudges();
  perform public.clock_nudges();
  if (select count(*) from public.notifications where person_id = '00000000-0000-0000-0000-0000000000c1' and kind = 'clock'
       and ref = 'clock:00000000-0000-0000-0000-0000000031c3' and link = '?tab=hours&section=clock') <> 1 then
    raise exception 'FAIL: Still clocked in? should go to crew A exactly once'; end if;
  if public.confirm_alerts(eight - interval '2 hours') <> 0 then raise exception 'FAIL: not-confirmed alert before 8 PM'; end if;
  perform public.confirm_alerts(eight);
  perform public.confirm_alerts(eight + interval '30 minutes');
  if (select count(*) from public.notifications where person_id = '00000000-0000-0000-0000-0000000000a1' and kind = 'shoot'
       and ref = 'confirm:00000000-0000-0000-0000-000000005a31:' || public.central_today()) <> 1 then
    raise exception 'FAIL: Zuhayr should hear once about unconfirmed crew'; end if;
  if not exists (select 1 from public.notifications where ref = 'confirm:00000000-0000-0000-0000-000000005a31:' || public.central_today()
                  and body like 'Not yet: Test, Test.%') then
    raise exception 'FAIL: not-confirmed alert should name both crew'; end if;
  if exists (select 1 from public.notifications where ref like 'confirm:00000000-0000-0000-0000-000000005a31:%'
              and person_id in ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000c2')) then
    raise exception 'FAIL: not-confirmed alert went to someone other than Zuhayr'; end if;
end $$;
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
begin
  perform pg_temp.rls_expect('select * from public.shoot_confirms', 'permission denied');
  perform pg_temp.rls_expect('select * from public.field_alerts', 'permission denied');
  perform pg_temp.rls_expect($q$select public.shoot_extras('00000000-0000-0000-0000-000000005a31')$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.shoot_confirm('00000000-0000-0000-0000-000000005a31')$q$, 'permission denied');
end $$;

-- 33. Slate (0033): each person saves only their own style + palette; the team default is
-- owner-only and readable through team_look(); home_frame() is for the caller only and
-- carries booked $ for the owner alone.
reset role;
update public.settings set ui_style = 'slate', ui_palette = 'ink-red' where id = 1;
insert into public.quote_bookings (id, title, day, price, status) values
  ('00000000-0000-0000-0000-00000000b033', 'RLS slate booking', public.central_today() + 1, 1234, 'confirmed')
  on conflict (id) do nothing;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
declare n int; f jsonb;
begin
  insert into public.profiles (person_id, ui_style, ui_palette) values ('00000000-0000-0000-0000-0000000000c1', 'callsheet', 'paper-red')
    on conflict (person_id) do update set ui_style = excluded.ui_style, ui_palette = excluded.ui_palette;
  if (select ui_palette from public.profiles where person_id = '00000000-0000-0000-0000-0000000000c1') <> 'paper-red' then
    raise exception 'FAIL: crew cannot save their own palette'; end if;
  update public.profiles set ui_palette = 'hi-vis' where person_id = '00000000-0000-0000-0000-0000000000c2';
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL: crew changed another person''s palette'; end if;
  update public.settings set ui_palette = 'hi-vis' where id = 1;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL: crew changed the team default palette'; end if;
  if (select ui_palette from public.team_look()) is distinct from 'ink-red' then
    raise exception 'FAIL: crew cannot read the team default look'; end if;
  begin
    update public.profiles set ui_palette = 'Bad Value!' where person_id = '00000000-0000-0000-0000-0000000000c1';
    raise exception 'FAIL: a palette id with odd characters was saved';
  exception when check_violation then null;
  end;
  f := public.home_frame();
  if f is null or jsonb_array_length(f -> 'strip') <> 7 then raise exception 'FAIL: crew home_frame has no 7-day strip'; end if;
  if f ? 'booked' or f ? 'queue' or f ? 'delivery' then raise exception 'FAIL: crew home_frame carries money or team edits'; end if;
  if not (f ? 'avail') then raise exception 'FAIL: crew home_frame has no availability flag'; end if;
end $$;
reset role;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
declare f jsonb := public.home_frame();
begin
  if f ? 'booked' then raise exception 'FAIL: partner home_frame carries booked $'; end if;
  if not (f ? 'queue') then raise exception 'FAIL: partner home_frame has no edit queue'; end if;
end $$;
reset role;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
declare f jsonb := public.home_frame();
begin
  if coalesce((f ->> 'booked')::numeric, 0) < 1234 then raise exception 'FAIL: owner home_frame misses booked $'; end if;
end $$;
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
begin
  perform pg_temp.rls_expect('select public.team_look()', 'permission denied');
  perform pg_temp.rls_expect('select public.home_frame()', 'permission denied');
end $$;

-- 32. Hubs and bars (0032). Own rows by fixed id, 20 days out so earlier sections' shoots
-- never overlap: crew A holds "RLS 32 held" (10 AM–12 PM); 32f2 is an open 11 AM shoot
-- (clash), 32f3 an open 3 PM shoot (no clash).
reset role;
update public.settings set partner_money = false where id = 1;
insert into public.shoots (id, client_id, title, kind, day, start_time, end_time, status) values
  ('00000000-0000-0000-0000-0000000032a1', '00000000-0000-0000-0000-00000000c11e', 'RLS 32 held', 'Video', public.central_today() + 20, '10 AM', '12 PM', 'scheduled'),
  ('00000000-0000-0000-0000-0000000032a2', '00000000-0000-0000-0000-00000000c11e', 'RLS 32 clash', 'Video', public.central_today() + 20, '11 AM', null, 'scheduled'),
  ('00000000-0000-0000-0000-0000000032a3', '00000000-0000-0000-0000-00000000c11e', 'RLS 32 later', 'Video', public.central_today() + 20, '3 PM', null, 'scheduled');
insert into public.tickets (id, group_id, shoot_id, client_id, part, kind, title, day, start_time, status, person_id, est_hours) values
  ('00000000-0000-0000-0000-0000000032f1', '00000000-0000-0000-0000-0000000032b1', '00000000-0000-0000-0000-0000000032a1', '00000000-0000-0000-0000-00000000c11e', 'shoot', 'Video', 'RLS 32 held', public.central_today() + 20, '10 AM', 'grabbed', '00000000-0000-0000-0000-0000000000c1', 2),
  ('00000000-0000-0000-0000-0000000032f2', '00000000-0000-0000-0000-0000000032b2', '00000000-0000-0000-0000-0000000032a2', '00000000-0000-0000-0000-00000000c11e', 'shoot', 'Video', 'RLS 32 clash', public.central_today() + 20, '11 AM', 'open', null, 2),
  ('00000000-0000-0000-0000-0000000032f3', '00000000-0000-0000-0000-0000000032b3', '00000000-0000-0000-0000-0000000032a3', '00000000-0000-0000-0000-00000000c11e', 'shoot', 'Video', 'RLS 32 later', public.central_today() + 20, '3 PM', 'open', null, 2);
set local role authenticated;

-- Crew A: grab of an overlapping shoot is refused with "Clashes with ..."; a later one goes through.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
begin
  begin
    perform public.grab_ticket('00000000-0000-0000-0000-0000000032f2', false);
    raise exception 'FAIL: crew grabbed a shoot that clashes with their own';
  exception when others then
    if sqlerrm like 'FAIL%' then raise; end if;
    if sqlerrm <> 'Clashes with RLS 32 held' then raise exception 'FAIL: clash refusal has the wrong text (%)', sqlerrm; end if;
  end;
  perform public.grab_ticket('00000000-0000-0000-0000-0000000032f3', false);
  if not exists (select 1 from public.tickets where id = '00000000-0000-0000-0000-0000000032f3' and person_id = public.my_person_id()) then
    raise exception 'FAIL: crew could not grab a shoot that does not clash'; end if;
  begin
    perform public.assign_ticket('00000000-0000-0000-0000-0000000032f2', '00000000-0000-0000-0000-0000000000c2');
    raise exception 'FAIL: crew can call assign_ticket';
  exception when others then
    if sqlerrm like 'FAIL%' then raise; end if;
  end;
  begin
    perform public.grab_clash('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000032f2');
    raise exception 'FAIL: crew can call grab_clash';
  exception when insufficient_privilege then null;
  end;
end $$;

-- Hub counts: crew get their own counts, no money, no lead or owner counts.
do $$
declare j jsonb := public.hub_counts();
begin
  if j is null or j->'money' <> 'null'::jsonb then raise exception 'FAIL: crew hub_counts has money counts (%)', j->'money'; end if;
  if j ?| array['people', 'onboarding', 'booking', 'on_now', 'crewhub', 'office', 'sync_errors'] then
    raise exception 'FAIL: crew hub_counts has lead or owner counts'; end if;
  if (j->>'inbox')::int <> (select count(*) from public.notifications where person_id = public.my_person_id() and read_at is null) then
    raise exception 'FAIL: crew hub_counts inbox is not their own'; end if;
end $$;

-- Slack grab (service role, grab_ticket_as): the same clash refusal.
reset role;
set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
do $$
begin
  begin
    perform public.grab_ticket_as('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000032f2', false);
    raise exception 'FAIL: Slack grab of a clashing shoot went through';
  exception when others then
    if sqlerrm like 'FAIL%' then raise; end if;
    if sqlerrm not like 'Clashes with %' then raise exception 'FAIL: Slack clash refusal has the wrong text (%)', sqlerrm; end if;
  end;
end $$;
reset role;

-- Partner: no money counts with partner_money off; money counts with it on.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
declare j jsonb := public.hub_counts();
begin
  if j->'money' <> 'null'::jsonb then raise exception 'FAIL: partner without partner_money gets Money hub counts'; end if;
  if not (j ? 'people' and j ? 'on_now') then raise exception 'FAIL: partner hub_counts misses the Crew hub counts'; end if;
  if j ?| array['crewhub', 'office', 'sync_errors'] then raise exception 'FAIL: partner hub_counts has owner-only counts'; end if;
  begin
    perform public.assign_ticket('00000000-0000-0000-0000-0000000032f2', '00000000-0000-0000-0000-0000000000c1');
    raise exception 'FAIL: partner can assign directly';
  exception when others then
    if sqlerrm like 'FAIL%' then raise; end if;
  end;
end $$;
reset role;
update public.settings set partner_money = true where id = 1;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
begin
  if jsonb_typeof(public.hub_counts()->'money') <> 'object' then raise exception 'FAIL: partner with partner_money gets no Money hub counts'; end if;
end $$;
reset role;
update public.settings set partner_money = false where id = 1;
set local role authenticated;

-- Owner: can still assign the clashing shoot; gets the clash back as a warning. Money counts on.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
declare w text;
begin
  w := public.assign_ticket('00000000-0000-0000-0000-0000000032f2', '00000000-0000-0000-0000-0000000000c1');
  if w is distinct from 'RLS 32 held' then raise exception 'FAIL: owner assign did not warn about the clash (%)', w; end if;
  if not exists (select 1 from public.tickets where id = '00000000-0000-0000-0000-0000000032f2'
                  and person_id = '00000000-0000-0000-0000-0000000000c1' and status = 'grabbed') then
    raise exception 'FAIL: owner could not assign a clashing shoot'; end if;
  if jsonb_typeof(public.hub_counts()->'money') <> 'object' or not (public.hub_counts() ? 'crewhub') then
    raise exception 'FAIL: owner hub_counts misses money or owner counts'; end if;
end $$;

-- Bars: rows at the old value get the new bar; a row Zuhayr changed by hand is left alone.
reset role;
update public.modules set config = jsonb_set(config, '{primary}', '{"owner":2}') where key = 'pay';
update public.modules set config = jsonb_set(config, '{primary}', '{"partner":4,"crew":3,"editor":2}') where key = 'edits';
update public.modules set config = jsonb_set(config, '{group}', '"My stuff"') where key = 'gear';
select public.nav_bars_0032();
do $$
begin
  if (select config->'primary' from public.modules where key = 'pay') <> '{"owner":2}'::jsonb then
    raise exception 'FAIL: 0032 bars overwrote a bar slot changed by hand'; end if;
  if (select config->>'group' from public.modules where key = 'gear') <> 'My stuff' then
    raise exception 'FAIL: 0032 overwrote a group changed by hand'; end if;
  if (select config->'primary' from public.modules where key = 'edits') <> '{"partner":3,"editor":2}'::jsonb then
    raise exception 'FAIL: 0032 bars did not update a row still at the 0030 value'; end if;
  if (select config->'primary' from public.modules where key = 'home') <> '{"owner":1,"partner":1,"crew":1,"editor":1}'::jsonb
     -- 0057 moved Jobs off the owner's bar (Pipeline has slot 3).
     or (select config->'primary' from public.modules where key = 'jobs') not in ('{"owner":3,"crew":3,"editor":3}'::jsonb, '{"crew":3,"editor":3}'::jsonb) then
    raise exception 'FAIL: 0032 bars missing on home or jobs'; end if;
end $$;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
begin
  begin
    perform public.nav_bars_0032();
    raise exception 'FAIL: crew can run nav_bars_0032';
  exception when insufficient_privilege then null;
  end;
end $$;

-- 34. Command in Slate (0034). command_center() is Zuhayr's only: crew, partner (with
-- partner_money on too), service_role get null, anon can't call it. leads_mirror,
-- deal_paid_marks and office_todos are owner only; the four writes refuse everyone else.
-- No crew payload (home_dashboard, home_frame, hub_counts) carries a lead or a deal.
-- Own rows by fixed id; the snapshot gets extra test items (rolled back).
reset role;
update public.settings set partner_money = false where id = 1;
insert into public.leads_mirror (notion_id, business, stage, status, warm, job_value, source, next_follow_up, url,
                                 deal_stage, owner_chat, deal_date, pay_status, deposit, pay_due) values
  ('rls-lead-1', 'RLS Lead Co', 10, 'Proposal sent', true, 900, 'Thumbtack', public.central_today() - 1, 'https://www.notion.so/rlslead1',
   'Deposit', 'Marketplace Closer', public.central_today() + 9, 'Deposit due', 450, public.central_today() + 2),
  ('rls-lead-2', 'RLS Booked Co', 12, 'Won', false, 1200, 'Referral', null, 'https://www.notion.so/rlslead2',
   'Booked', 'Zuhayr', public.central_today() + 3, null, null, null)
on conflict (notion_id) do nothing;
insert into public.office_todos (id, title) values ('00000000-0000-0000-0000-0000000034d1', 'RLS personal to-do')
on conflict (id) do nothing;
insert into public.brain_snapshot (id, data, brain_sha) values (1, '{}', 'rls-test') on conflict (id) do nothing;
update public.brain_snapshot set data = data
  || jsonb_build_object(
       'decisions', public.cc_list(data -> 'decisions')
         || '[{"key":"rls-cc-dec","rank":1,"text":"RLS cc decision","dollars":300,"options":[{"label":"Yes","hint":null},{"label":"No","hint":null}],"answer_in_chat":false}]'::jsonb,
       'tasks', jsonb_build_object(
         'zuhayr', public.cc_list(data -> 'tasks' -> 'zuhayr') || '[{"key":"rls-cc-task","title":"RLS cc task","source":"Tasks","due":null,"detail":null,"pri":1,"owner":"Zuhayr","link":null}]'::jsonb,
         'claude', public.cc_list(data -> 'tasks' -> 'claude')),
       'cc', jsonb_build_object(
         'retainers', '[{"client":"RLS Retainer","monthly_now":100,"monthly_jan":200,"status":"Active","since":"2026-12-20","note":null}]'::jsonb,
         'channels', '{"day":"2026-12-10","rows":[{"channel":"RLS","owner":null,"leads":1,"quotes":0,"replies":0,"bookings":1,"quoted":0,"booked":50,"spend":0}]}'::jsonb,
         'savings', '{"day":"2026-12-10","day_hours":1,"day_low":20,"day_high":25,"month_hours":1,"month_low":20,"month_high":25,"build_hours":0,"build_low":0,"build_high":0,"work":[]}'::jsonb,
         'board', '[]'::jsonb,
         'weather', jsonb_build_array(jsonb_build_object('date', public.central_today()::text, 'high', 60, 'low', 40, 'rain', 0, 'cond', 'clear')),
         'brainmap', '{"built":null,"notes":0,"links":0,"stuck":0,"open":0,"groups":{},"nodes":[],"edges":[],"github":"","vault":""}'::jsonb))
 where id = 1;
delete from public.office_answers where decision_key = 'rls-cc-dec';

-- Crew A and the partner (money off, then on): nothing.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
declare j text;
begin
  if public.command_center() is not null then raise exception 'FAIL: crew gets command_center()'; end if;
  if exists (select 1 from public.leads_mirror) then raise exception 'FAIL: crew reads leads_mirror'; end if;
  if exists (select 1 from public.deal_paid_marks) then raise exception 'FAIL: crew reads deal_paid_marks'; end if;
  if exists (select 1 from public.office_todos) then raise exception 'FAIL: crew reads office_todos'; end if;
  perform pg_temp.rls_expect($q$select public.cc_decide('rls-cc-dec', 'Yes', '')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.cc_task_done('rls-cc-task', true)$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.cc_deal_paid('rls-lead-1')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.cc_personal_todo('x')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.tidy_paid_marks()$q$, 'permission denied');
  perform pg_temp.rls_expect($q$insert into public.deal_paid_marks (lead_id) values ('rls-x')$q$, 'permission denied');
  perform pg_temp.rls_expect($q$insert into public.leads_mirror (notion_id, business) values ('rls-x', 'x')$q$, 'permission denied');
  -- No crew payload gains a lead or deal field.
  j := coalesce(public.home_dashboard()::text, '') || coalesce(public.home_frame()::text, '') || coalesce(public.hub_counts()::text, '');
  if j ~ 'RLS Lead Co|RLS Booked Co|"(deals|dealmoney|leads|ldphase|hot|pipeline)"' then
    raise exception 'FAIL: a crew payload carries a lead or deal field'; end if;
end $$;
reset role;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
declare j text;
begin
  if public.command_center() is not null then raise exception 'FAIL: partner gets command_center()'; end if;
  if exists (select 1 from public.leads_mirror) or exists (select 1 from public.deal_paid_marks) or exists (select 1 from public.office_todos) then
    raise exception 'FAIL: partner reads a Command table'; end if;
  perform pg_temp.rls_expect($q$select public.cc_decide('rls-cc-dec', 'Yes', '')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.cc_deal_paid('rls-lead-1')$q$, 'OWNER_ONLY');
  j := coalesce(public.home_dashboard()::text, '') || coalesce(public.home_frame()::text, '') || coalesce(public.hub_counts()::text, '');
  if j ~ 'RLS Lead Co|RLS Booked Co|"(deals|dealmoney|leads|ldphase)"' then raise exception 'FAIL: a partner payload carries a lead or deal'; end if;
end $$;
reset role;
update public.settings set partner_money = true where id = 1;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
begin
  if public.command_center() is not null then raise exception 'FAIL: partner with partner_money gets command_center()'; end if;
  if exists (select 1 from public.leads_mirror) or exists (select 1 from public.deal_paid_marks) then
    raise exception 'FAIL: partner with partner_money reads leads_mirror or deal_paid_marks'; end if;
  perform pg_temp.rls_expect($q$select public.cc_task_done('rls-cc-task', true)$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.cc_personal_todo('x')$q$, 'OWNER_ONLY');
end $$;
reset role;
update public.settings set partner_money = false where id = 1;

-- Anon: can't call anything or read the tables. service_role: command_center() is null.
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
begin
  perform pg_temp.rls_expect('select public.command_center()', 'permission denied');
  perform pg_temp.rls_expect('select count(*) from public.leads_mirror', 'permission denied');
  perform pg_temp.rls_expect('select count(*) from public.deal_paid_marks', 'permission denied');
  perform pg_temp.rls_expect('select count(*) from public.office_todos', 'permission denied');
  perform pg_temp.rls_expect($q$select public.cc_decide('rls-cc-dec', 'Yes', '')$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.cc_task_done('rls-cc-task', true)$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.cc_deal_paid('rls-lead-1')$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.cc_personal_todo('x')$q$, 'permission denied');
end $$;
reset role;
set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
do $$
begin
  if public.command_center() is not null then raise exception 'FAIL: service_role gets command_center()'; end if;
  perform pg_temp.rls_expect($q$select public.cc_decide('rls-cc-dec', 'Yes', '')$q$, 'OWNER_ONLY');
end $$;
reset role;

-- Owner: every key; the test lead, deal and decision show; the four writes work.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
declare
  c jsonb := public.command_center();
  k text;
  key text;
begin
  if c is null then raise exception 'FAIL: owner gets no command_center()'; end if;
  foreach k in array array['alerts', 'gauges', 'decisions', 'decided', 'tasks', 'cal', 'week', 'ahead', 'load', 'crew', 'deals',
                           'dealmoney', 'leads', 'ldphase', 'heat', 'sources', 'hot', 'mix', 'channels', 'saved', 'team',
                           'handoffs', 'brainmap', 'you', 'at'] loop
    if not (c ? k) then raise exception 'FAIL: command_center() has no "%"', k; end if;
  end loop;
  if (select count(*) from jsonb_object_keys(c)) <> 25 then raise exception 'FAIL: command_center() has extra keys (%)', (select string_agg(x, ',') from jsonb_object_keys(c) x); end if;
  if jsonb_array_length(c -> 'alerts') <> 5 then raise exception 'FAIL: command_center() alerts are not the five'; end if;
  if jsonb_array_length(c -> 'ahead') <> 8 or jsonb_array_length(c -> 'ldphase') <> 4 or jsonb_array_length(c -> 'heat') <> 6 then
    raise exception 'FAIL: command_center() ahead/ldphase/heat lengths'; end if;
  if not exists (select 1 from jsonb_array_elements(c -> 'deals') d where d ->> 'id' = 'rls-lead-1' and (d ->> 'owed')::numeric = 450
                   and d ->> 'group' = 'Closing' and d -> 'got_it' = 'null'::jsonb) then raise exception 'FAIL: owner deal row (rls-lead-1)'; end if;
  if not exists (select 1 from jsonb_array_elements(c -> 'leads') l where l ->> 'id' = 'rls-lead-1' and l ->> 'phase' = 'Hot' and (l ->> 'overdue')::boolean) then
    raise exception 'FAIL: owner lead row (rls-lead-1)'; end if;
  if not exists (select 1 from jsonb_array_elements(c -> 'hot') h where h ->> 'id' = 'rls-lead-1') then raise exception 'FAIL: hot list misses the open quote'; end if;
  if not exists (select 1 from jsonb_array_elements(c -> 'decisions') d where d ->> 'key' = 'rls-cc-dec') then raise exception 'FAIL: owner decisions miss the waiting one'; end if;
  if not exists (select 1 from jsonb_array_elements(c -> 'tasks' -> 'mine') t where t ->> 'key' = 'todo:00000000-0000-0000-0000-0000000034d1') then
    raise exception 'FAIL: personal to-do missing from tasks.mine'; end if;
  if (c -> 'mix' ->> 'now')::numeric < 100 or c -> 'you' -> 'weather' ->> 'cond' <> 'clear' or c -> 'you' -> 'lift' ->> 'today' is null then
    raise exception 'FAIL: owner mix / you from the snapshot'; end if;

  perform public.cc_decide('rls-cc-dec', 'Other', 'RLS own answer');
  if (select answer from public.office_answers where decision_key = 'rls-cc-dec') <> 'RLS own answer' then raise exception 'FAIL: cc_decide Other'; end if;
  perform public.cc_decide('rls-cc-dec', 'Yes', 'today');
  if (select answer || '|' || decision from public.office_answers where decision_key = 'rls-cc-dec') <> 'Yes — today|RLS cc decision' then
    raise exception 'FAIL: cc_decide option + note'; end if;
  c := public.command_center();
  if exists (select 1 from jsonb_array_elements(c -> 'decisions') d where d ->> 'key' = 'rls-cc-dec') then raise exception 'FAIL: answered decision still waiting'; end if;
  if not exists (select 1 from jsonb_array_elements(c -> 'decided') d where d ->> 'key' = 'rls-cc-dec' and not (d ->> 'acted')::boolean) then
    raise exception 'FAIL: answered decision not in decided'; end if;
  perform public.cc_decide('rls-cc-dec', null, null);
  if exists (select 1 from public.office_answers where decision_key = 'rls-cc-dec') then raise exception 'FAIL: cc_decide null did not reopen'; end if;
  perform pg_temp.rls_expect($q$select public.cc_decide('rls-cc-dec', 'Other', '  ')$q$, 'EMPTY_ANSWER');

  perform public.cc_task_done('rls-cc-task', true);
  if not (select done from public.office_task_done where task_key = 'rls-cc-task') then raise exception 'FAIL: cc_task_done'; end if;
  key := public.cc_personal_todo('  RLS new to-do  ');
  if key not like 'todo:%' or not exists (select 1 from public.office_todos where 'todo:' || id = key and title = 'RLS new to-do') then
    raise exception 'FAIL: cc_personal_todo'; end if;
  perform public.cc_task_done(key, true);
  perform pg_temp.rls_expect($q$select public.cc_task_done('todo:00000000-0000-0000-0000-000000000000', true)$q$, 'NOT_FOUND');

  perform public.cc_deal_paid('rls-lead-1');
  if (select amount from public.deal_paid_marks where lead_id = 'rls-lead-1') <> 450 then raise exception 'FAIL: cc_deal_paid amount'; end if;
  perform pg_temp.rls_expect($q$select public.cc_deal_paid('rls-lead-2')$q$, 'NOTHING_OWED');
  perform pg_temp.rls_expect($q$select public.cc_deal_paid('rls-nope')$q$, 'NOT_FOUND');
  c := public.command_center();
  if not exists (select 1 from jsonb_array_elements(c -> 'deals') d where d ->> 'id' = 'rls-lead-1' and d ->> 'got_it' is not null) then
    raise exception 'FAIL: Got it not shown on the deal'; end if;
end $$;
reset role;

-- Deal Desk marks it paid in Notion → the next sync clears the mark (service role only).
update public.leads_mirror set pay_status = 'Deposit paid', collected = 450 where notion_id = 'rls-lead-1';
set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
do $$
begin
  perform public.tidy_paid_marks();
  if exists (select 1 from public.deal_paid_marks where lead_id = 'rls-lead-1') then raise exception 'FAIL: tidy_paid_marks kept a paid mark'; end if;
end $$;

-- 35. MEGA folders (0035). shoot_storage: owner + partner read rows; crew read folder_url of
-- shoots they're on only through shoot_folder() / my_footage_folders() / edit_folders(), and
-- final_url only after Zuhayr shares it. Writes are service role only. mega_queue and
-- mega_share_final are owner only; mega_todo / mega_claim / mega_kick service role only.
-- Approving an edit with no link uses the shoot's final_url. Own rows by fixed id.
reset role;
insert into public.shoots (id, client_id, title, kind, day, status) values
  ('00000000-0000-0000-0000-000000005a35', '00000000-0000-0000-0000-00000000c11e', 'RLS 35 held', 'Video', public.central_today() + 1, 'scheduled'),
  ('00000000-0000-0000-0000-000000005a36', '00000000-0000-0000-0000-00000000c11e', 'RLS 35 not held', 'Video', public.central_today() + 1, 'scheduled'),
  ('00000000-0000-0000-0000-000000005a37', '00000000-0000-0000-0000-00000000c12e', 'Jones – headshots (Thumbtack)', 'Photo', public.central_today(), 'scheduled'),
  ('00000000-0000-0000-0000-000000005a38', '00000000-0000-0000-0000-00000000c11e', 'RLS 35 cancelled', 'Video', public.central_today() + 2, 'cancelled');
insert into public.tickets (id, group_id, shoot_id, client_id, part, title, kind, day, status, person_id) values
  ('00000000-0000-0000-0000-00000000f35a', '00000000-0000-0000-0000-00000000aa35', '00000000-0000-0000-0000-000000005a35', '00000000-0000-0000-0000-00000000c11e', 'shoot', 'RLS 35 held', 'Video', public.central_today() + 1, 'grabbed', '00000000-0000-0000-0000-0000000000c1'),
  ('00000000-0000-0000-0000-00000000f35e', '00000000-0000-0000-0000-00000000aa35', '00000000-0000-0000-0000-000000005a35', '00000000-0000-0000-0000-00000000c11e', 'edit', 'RLS 35 held – edit', 'Editing', null, 'in_progress', '00000000-0000-0000-0000-0000000000c1');
insert into public.edits (id, ticket_id, person_id, project, status, review_link) values
  ('00000000-0000-0000-0000-0000000ed35a', '00000000-0000-0000-0000-00000000f35e', '00000000-0000-0000-0000-0000000000c1', 'RLS 35 edit', 'In review', 'https://mega.nz/folder/rls35review');
insert into public.shoot_storage (shoot_id, status, folder_handle, folder_url, final_handle, final_url, made_at) values
  ('00000000-0000-0000-0000-000000005a35', 'made', 'rlsH35a', 'https://mega.nz/folder/rls35a#k1', 'rlsF35a', 'https://mega.nz/folder/rls35final#k2', now()),
  ('00000000-0000-0000-0000-000000005a36', 'made', 'rlsH36a', 'https://mega.nz/folder/rls36a#k1', 'rlsF36a', 'https://mega.nz/folder/rls36final#k2', now());
-- Already in the 0037 layout (layout 1 rows are moved by the sorter and so count as work).
update public.shoot_storage set layout = 2
 where shoot_id in ('00000000-0000-0000-0000-000000005a35', '00000000-0000-0000-0000-000000005a36');

-- Crew A: no rows; own shoot's folder_url only; nothing on other shoots; no writes, no owner or server calls.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
declare j jsonb;
begin
  if exists (select 1 from public.shoot_storage) then raise exception 'FAIL: crew reads shoot_storage rows'; end if;
  j := public.shoot_folder('00000000-0000-0000-0000-000000005a35');
  if j ->> 'folder_url' is distinct from 'https://mega.nz/folder/rls35a#k1' then raise exception 'FAIL: crew on the shoot does not get folder_url'; end if;
  if j ->> 'final_url' is not null or j ? 'status' or j ? 'error' then raise exception 'FAIL: crew gets final_url or status before it is shared'; end if;
  if public.shoot_folder('00000000-0000-0000-0000-000000005a36') is not null then raise exception 'FAIL: crew gets the folder of a shoot they are not on'; end if;
  j := public.my_footage_folders();
  if j ->> '00000000-0000-0000-0000-000000005a35' is null or j ? '00000000-0000-0000-0000-000000005a36' then raise exception 'FAIL: my_footage_folders'; end if;
  if j::text ~ 'final' then raise exception 'FAIL: my_footage_folders carries a final link'; end if;
  if not exists (select 1 from public.edit_folders(array['00000000-0000-0000-0000-0000000ed35a'::uuid]) f where f.folder_url is not null and f.final_url is null) then
    raise exception 'FAIL: edit_folders for crew'; end if;
  perform pg_temp.rls_expect($q$insert into public.shoot_storage (shoot_id) values ('00000000-0000-0000-0000-000000005a36')$q$, 'permission denied');
  perform pg_temp.rls_expect($q$update public.shoot_storage set final_shared = true$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.mega_queue('00000000-0000-0000-0000-000000005a35')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.mega_queue()$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.mega_share_final('00000000-0000-0000-0000-000000005a35', true)$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select * from public.mega_claim(5, false)$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.mega_kick()$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select * from public.mega_todo(false)$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.edit_review('00000000-0000-0000-0000-0000000ed35a', 'approved', null, null)$q$, 'NOT_LEAD');
end $$;
reset role;

-- Crew B (not on the shoot): nothing, even through the edit.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000dddd","email":"rls-crew-b@example.test","role":"authenticated"}', true);
do $$
begin
  if public.shoot_folder('00000000-0000-0000-0000-000000005a35') is not null then raise exception 'FAIL: crew B gets A''s shoot folder'; end if;
  if public.my_footage_folders() ? '00000000-0000-0000-0000-000000005a35' then raise exception 'FAIL: crew B my_footage_folders'; end if;
  if exists (select 1 from public.edit_folders(array['00000000-0000-0000-0000-0000000ed35a'::uuid])) then raise exception 'FAIL: crew B edit_folders'; end if;
end $$;
reset role;

-- Partner: reads every row and final_url; can't queue or share.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
begin
  if (select count(*) from public.shoot_storage where shoot_id in ('00000000-0000-0000-0000-000000005a35', '00000000-0000-0000-0000-000000005a36')) <> 2 then
    raise exception 'FAIL: partner does not read shoot_storage'; end if;
  if public.shoot_folder('00000000-0000-0000-0000-000000005a36') ->> 'final_url' is null then raise exception 'FAIL: partner shoot_folder final_url'; end if;
  perform pg_temp.rls_expect($q$select public.mega_queue('00000000-0000-0000-0000-000000005a35')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.mega_share_final('00000000-0000-0000-0000-000000005a35', true)$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$update public.shoot_storage set error = 'x'$q$, 'permission denied');
end $$;
reset role;

-- Owner: reads all, queues (not a cancelled shoot), shares the final link with the crew.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
begin
  if public.shoot_folder('00000000-0000-0000-0000-000000005a35') ->> 'status' <> 'made' then raise exception 'FAIL: owner shoot_folder status'; end if;
  perform pg_temp.rls_expect($q$select public.mega_queue('00000000-0000-0000-0000-000000005a38')$q$, 'NOT_BOOKED');
  perform pg_temp.rls_expect($q$insert into public.shoot_storage (shoot_id) values ('00000000-0000-0000-0000-000000005a37')$q$, 'permission denied');
  if public.mega_queue('00000000-0000-0000-0000-000000005a36') <> 1 then raise exception 'FAIL: mega_queue one shoot'; end if;
  if (select status from public.shoot_storage where shoot_id = '00000000-0000-0000-0000-000000005a36') <> 'queued' then raise exception 'FAIL: mega_queue status'; end if;
  perform public.mega_share_final('00000000-0000-0000-0000-000000005a35', true);
end $$;
reset role;

-- Crew A sees the final link once shared.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
begin
  if public.shoot_folder('00000000-0000-0000-0000-000000005a35') ->> 'final_url' is distinct from 'https://mega.nz/folder/rls35final#k2' then
    raise exception 'FAIL: crew does not get the shared final_url'; end if;
end $$;
reset role;

-- Anon: nothing.
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
begin
  perform pg_temp.rls_expect('select count(*) from public.shoot_storage', 'permission denied');
  perform pg_temp.rls_expect($q$select public.shoot_folder('00000000-0000-0000-0000-000000005a35')$q$, 'permission denied');
  perform pg_temp.rls_expect('select public.my_footage_folders()', 'permission denied');
  perform pg_temp.rls_expect('select public.mega_queue()', 'permission denied');
  perform pg_temp.rls_expect('select public.mega_kick()', 'permission denied');
end $$;
reset role;

-- Service role (the Edge Function): the private client's new shoot is on the work list with
-- its public title; once claimed it's locked, so a second run doesn't take it.
set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
do $$
declare r record;
begin
  if not exists (select 1 from public.mega_todo(false) where shoot_id = '00000000-0000-0000-0000-000000005a37') then
    raise exception 'FAIL: mega_todo misses a new booked shoot'; end if;
  if exists (select 1 from public.mega_todo(true) where shoot_id in ('00000000-0000-0000-0000-000000005a35', '00000000-0000-0000-0000-000000005a38')) then
    raise exception 'FAIL: mega_todo lists a made or cancelled shoot'; end if;
  select * into r from public.mega_claim(25, false) c where c.shoot_id = '00000000-0000-0000-0000-000000005a37';
  if found then
    if r.label <> 'Headshots' or r.kind <> 'Photo' then raise exception 'FAIL: mega_claim label % / %', r.label, r.kind; end if;
    if exists (select 1 from public.mega_todo(true) where shoot_id = '00000000-0000-0000-0000-000000005a37') then
      raise exception 'FAIL: a claimed shoot is still on the work list'; end if;
  end if;
  perform public.mega_kick();
end $$;
reset role;

-- Approve with no link: since 0040 the link the editor sent (review_link) is used first; the
-- shoot's Delivery / 04 Final link only when there is none.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
begin
  perform public.edit_review('00000000-0000-0000-0000-0000000ed35a', 'approved', null, null);
  if (select mega_link from public.edits where id = '00000000-0000-0000-0000-0000000ed35a') is distinct from 'https://mega.nz/folder/rls35review' then
    raise exception 'FAIL: approve did not use the delivered link'; end if;
end $$;
reset role;

-- 36. Crew tasks (0036). Crew read only their own tasks and can't write the table; they tick
-- Done / undo through set_task_done() on their own task only. Partner adds tasks for crew (not
-- for Zuhayr). The assignee gets a 'task' notification; the giver gets one when it's done.
-- Own rows by fixed id.
reset role;
insert into public.crew_tasks (id, title, person_id, due, created_by) values
  ('00000000-0000-0000-0000-0000000036a1', 'RLS 36 pick up gear', '00000000-0000-0000-0000-0000000000c1', public.central_today() + 1, '00000000-0000-0000-0000-0000000000a1'),
  ('00000000-0000-0000-0000-0000000036b1', 'RLS 36 cut a reel', '00000000-0000-0000-0000-0000000000c2', public.central_today() - 1, '00000000-0000-0000-0000-0000000000a1'),
  ('00000000-0000-0000-0000-0000000036c0', 'RLS 36 owner note', '00000000-0000-0000-0000-0000000000a1', null, '00000000-0000-0000-0000-0000000000a1');
do $$
begin
  if not exists (select 1 from public.notifications where person_id = '00000000-0000-0000-0000-0000000000c1'
                  and kind = 'task' and ref = 'task:00000000-0000-0000-0000-0000000036a1') then
    raise exception 'FAIL: new task does not notify the assignee'; end if;
end $$;

-- Crew A: own task only; no inserts or direct updates; Done + undo on own; not on B's.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
begin
  if exists (select 1 from public.crew_tasks where id in ('00000000-0000-0000-0000-0000000036b1', '00000000-0000-0000-0000-0000000036c0')) then
    raise exception 'FAIL: crew reads someone else''s task'; end if;
  if not exists (select 1 from public.crew_tasks where id = '00000000-0000-0000-0000-0000000036a1') then
    raise exception 'FAIL: crew does not read their own task'; end if;
  perform pg_temp.rls_expect($q$insert into public.crew_tasks (title, person_id) values ('x', '00000000-0000-0000-0000-0000000000c1')$q$, 'row-level security');
  update public.crew_tasks set title = 'changed' where id = '00000000-0000-0000-0000-0000000036a1';
  if (select title from public.crew_tasks where id = '00000000-0000-0000-0000-0000000036a1') <> 'RLS 36 pick up gear' then
    raise exception 'FAIL: crew changed a task directly'; end if;
  perform pg_temp.rls_expect($q$select public.set_task_done('00000000-0000-0000-0000-0000000036b1', true)$q$, 'NOT_YOURS');
  if public.set_task_done('00000000-0000-0000-0000-0000000036a1', true) <> 'done' then raise exception 'FAIL: set_task_done'; end if;
  if (select status from public.crew_tasks where id = '00000000-0000-0000-0000-0000000036a1') <> 'done' then raise exception 'FAIL: task not done'; end if;
  perform public.set_task_done('00000000-0000-0000-0000-0000000036a1', false);
  if (select done_at from public.crew_tasks where id = '00000000-0000-0000-0000-0000000036a1') is not null then raise exception 'FAIL: undo keeps done_at'; end if;
  perform public.set_task_done('00000000-0000-0000-0000-0000000036a1', true);
end $$;
reset role;
do $$
begin
  if not exists (select 1 from public.notifications where person_id = '00000000-0000-0000-0000-0000000000a1'
                  and kind = 'task' and ref = 'taskdone:00000000-0000-0000-0000-0000000036a1') then
    raise exception 'FAIL: Zuhayr is not told the task is done'; end if;
end $$;

-- Crew B: nothing of A's.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000dddd","email":"rls-crew-b@example.test","role":"authenticated"}', true);
do $$
begin
  if exists (select 1 from public.crew_tasks where id in ('00000000-0000-0000-0000-0000000036a1', '00000000-0000-0000-0000-0000000036c0'))
     or not exists (select 1 from public.crew_tasks where id = '00000000-0000-0000-0000-0000000036b1') then
    raise exception 'FAIL: crew B reads tasks that are not theirs'; end if;
end $$;
reset role;

-- Partner: reads crew tasks, not Zuhayr's; adds one for crew B; can't add one for Zuhayr.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
begin
  if exists (select 1 from public.crew_tasks where id = '00000000-0000-0000-0000-0000000036c0') then raise exception 'FAIL: partner reads Zuhayr''s task'; end if;
  if (select count(*) from public.crew_tasks where id in ('00000000-0000-0000-0000-0000000036a1', '00000000-0000-0000-0000-0000000036b1')) <> 2 then
    raise exception 'FAIL: partner does not read crew tasks'; end if;
  insert into public.crew_tasks (id, title, person_id, created_by) values
    ('00000000-0000-0000-0000-0000000036d1', 'RLS 36 partner task', '00000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-0000000000b1');
  perform pg_temp.rls_expect($q$insert into public.crew_tasks (title, person_id, created_by) values ('x', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000b1')$q$, 'row-level security');
  perform pg_temp.rls_expect($q$insert into public.crew_tasks (title, person_id, created_by) values ('x', '00000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-0000000000a1')$q$, 'row-level security');
end $$;
reset role;

-- Anon: nothing.
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
begin
  perform pg_temp.rls_expect('select count(*) from public.crew_tasks', 'permission denied');
  perform pg_temp.rls_expect($q$select public.set_task_done('00000000-0000-0000-0000-0000000036a1', true)$q$, 'permission denied');
end $$;
reset role;

-- 36b. MEGA client first + Rename folder (0036). Only Zuhayr renames, only a made folder;
-- the function (service role) gets the rename and the client folder name. Crew and partner
-- get no rename_to. Own rows by fixed id (shoot 5a35 has a made folder from section 35).
reset role;
insert into public.shoots (id, client_id, title, kind, day, status) values
  ('00000000-0000-0000-0000-000000005b36', '00000000-0000-0000-0000-00000000c11e', 'RLS 36 client first', 'Video', public.central_today() + 3, 'scheduled'),
  ('00000000-0000-0000-0000-000000005c36', '00000000-0000-0000-0000-00000000c12e', 'Lee – party photos (Thumbtack)', 'Photo', public.central_today() + 3, 'scheduled');
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
begin
  perform pg_temp.rls_expect($q$select public.mega_rename('00000000-0000-0000-0000-000000005a35', 'x')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect('select * from public.mega_ops()', 'permission denied');
  perform pg_temp.rls_expect($q$select * from public.mega_clients(array['00000000-0000-0000-0000-000000005c36']::uuid[])$q$, 'permission denied');
  if public.shoot_folder('00000000-0000-0000-0000-000000005a35') ? 'rename_to' then raise exception 'FAIL: crew gets rename_to'; end if;
end $$;
reset role;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
begin
  perform pg_temp.rls_expect($q$select public.mega_rename('00000000-0000-0000-0000-000000005a35', 'x')$q$, 'OWNER_ONLY');
end $$;
reset role;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
begin
  perform pg_temp.rls_expect($q$select public.mega_rename('00000000-0000-0000-0000-000000005b36', 'x')$q$, 'NOT_MADE');
  perform pg_temp.rls_expect($q$select public.mega_rename('00000000-0000-0000-0000-000000005a35', ' / ')$q$, 'EMPTY_NAME');
  perform public.mega_rename('00000000-0000-0000-0000-000000005a35', '2026-12-12 Jummah: final/cut');
  if public.shoot_folder('00000000-0000-0000-0000-000000005a35') ->> 'rename_to' <> '2026-12-12 Jummah- final-cut' then
    raise exception 'FAIL: mega_rename name %', public.shoot_folder('00000000-0000-0000-0000-000000005a35') ->> 'rename_to'; end if;
end $$;
reset role;
set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
do $$
declare r record;
begin
  if not exists (select 1 from public.mega_ops() where store = 'shoot' and ref = '00000000-0000-0000-0000-000000005a35' and folder_handle = 'rlsH35a') then
    raise exception 'FAIL: mega_ops misses the rename'; end if;
  for r in select * from public.mega_clients(array['00000000-0000-0000-0000-000000005b36', '00000000-0000-0000-0000-000000005c36']::uuid[]) loop
    if r.shoot_id = '00000000-0000-0000-0000-000000005b36' and r.client <> 'RLS Test Client' then raise exception 'FAIL: mega_clients %', r.client; end if;
    if r.shoot_id = '00000000-0000-0000-0000-000000005c36' and r.client <> 'Private clients' then
      raise exception 'FAIL: private client name in the folder: %', r.client; end if;
  end loop;
end $$;
reset role;

-- 36c. Every job has a folder (0036): edit-only tickets and tasks with "Needs a folder" are on
-- the function's list; crew read links only for their OWN tickets (ticket_folders), never
-- job_storage; Done uploading only on their own part, and Zuhayr is told; Move to client is
-- owner only. Own rows by fixed id.
reset role;
insert into public.tickets (id, group_id, shoot_id, client_id, part, title, kind, due, status, person_id) values
  ('00000000-0000-0000-0000-00000000f36a', '00000000-0000-0000-0000-00000000aa36', null, null, 'edit', 'RLS 36 reel – edit', 'Editing', public.central_today() + 2, 'grabbed', '00000000-0000-0000-0000-0000000000c1'),
  ('00000000-0000-0000-0000-00000000f36b', '00000000-0000-0000-0000-00000000ab36', null, '00000000-0000-0000-0000-00000000c11e', 'edit', 'RLS 36 B edit', 'Editing', public.central_today() + 2, 'grabbed', '00000000-0000-0000-0000-0000000000c2');
update public.crew_tasks set needs_folder = true where id = '00000000-0000-0000-0000-0000000036b1';
update public.crew_tasks set status = 'open' where id = '00000000-0000-0000-0000-0000000036b1';
set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
do $$
declare n int; m int; got int;
begin
  if not exists (select 1 from public.mega_job_todo(false) where ticket_id = '00000000-0000-0000-0000-00000000f36a') then raise exception 'FAIL: edit-only ticket not on the list'; end if;
  if not exists (select 1 from public.mega_job_todo(false) where task_id = '00000000-0000-0000-0000-0000000036b1') then raise exception 'FAIL: task with a folder not on the list'; end if;
  if exists (select 1 from public.mega_job_todo(false) where task_id = '00000000-0000-0000-0000-0000000036a1') then raise exception 'FAIL: task without Needs a folder on the list'; end if;
  -- Claim in batches of 25 until the queue is empty (F24): real queued jobs on prod can come
  -- before the test ones. Everything claimed here is rolled back with the rest of the test.
  n := 0;
  for i in 1..40 loop
    select count(*) filter (where (c.type = 'edit' and c.label = 'RLS 36 reel' and c.client is null)
                               or (c.type = 'edit' and c.label = 'RLS 36 B edit' and c.client = 'RLS Test Client')
                               or (c.type = 'task' and c.label = 'RLS 36 cut a reel')),
           count(*)
      into m, got from public.mega_job_claim(25, false) c;
    n := n + m;
    exit when got = 0 or n >= 3;
  end loop;
  if n <> 3 then raise exception 'FAIL: mega_job_claim rows (%)', n; end if;
  if exists (select 1 from public.mega_job_todo(false) where ticket_id = '00000000-0000-0000-0000-00000000f36a') then raise exception 'FAIL: claimed job still listed'; end if;
  update public.job_storage set status = 'made', folder_handle = 'rlsJ36a', folder_url = 'https://mega.nz/folder/rls36j#k', edits_url = 'https://mega.nz/folder/rls36e#k', folder_name = '_Inbox/x - Edit', locked_until = null
   where ticket_id in ('00000000-0000-0000-0000-00000000f36a', '00000000-0000-0000-0000-00000000f36b');
end $$;
reset role;

set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
declare r record;
begin
  if exists (select 1 from public.job_storage) then raise exception 'FAIL: crew reads job_storage'; end if;
  select * into r from public.ticket_folders(array['00000000-0000-0000-0000-00000000f36a', '00000000-0000-0000-0000-00000000f36b', '00000000-0000-0000-0000-00000000f35a']::uuid[]) f
   where f.ticket_id = '00000000-0000-0000-0000-00000000f36a';
  if r.edits_url is distinct from 'https://mega.nz/folder/rls36e#k' or r.folder_name is not null or r.store is not null then raise exception 'FAIL: crew ticket_folders own row'; end if;
  if exists (select 1 from public.ticket_folders(array['00000000-0000-0000-0000-00000000f36b']::uuid[])) then raise exception 'FAIL: crew reads B''s ticket folder'; end if;
  if not exists (select 1 from public.ticket_folders(array['00000000-0000-0000-0000-00000000f35a']::uuid[]) where folder_url is not null) then
    raise exception 'FAIL: crew shoot ticket folder'; end if;
  perform pg_temp.rls_expect($q$select public.done_uploading('00000000-0000-0000-0000-00000000f36b')$q$, 'NOT_YOURS');
  if public.done_uploading('00000000-0000-0000-0000-00000000f36a') is null then raise exception 'FAIL: done_uploading'; end if;
  if public.done_uploading(null, '00000000-0000-0000-0000-000000005a35') is null then raise exception 'FAIL: done_uploading by shoot'; end if;
  if (public.shoot_folder('00000000-0000-0000-0000-000000005a35') ->> 'uploaded_at') is null then raise exception 'FAIL: shoot_folder uploaded_at'; end if;
  perform pg_temp.rls_expect($q$select public.mega_move('job', '00000000-0000-0000-0000-000000000000', 'IANT')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect('select * from public.mega_job_claim(5, false)', 'permission denied');
  if exists (select 1 from public.task_folders() where task_id = '00000000-0000-0000-0000-0000000036b1') then raise exception 'FAIL: crew A reads B''s task folder'; end if;
end $$;
reset role;
do $$
begin
  if not exists (select 1 from public.notifications where person_id = '00000000-0000-0000-0000-0000000000a1' and kind = 'upload'
                  and ref = 'upload:00000000-0000-0000-0000-00000000f36a') then raise exception 'FAIL: Zuhayr not told about the upload'; end if;
end $$;

set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
declare j uuid;
begin
  select ref into j from public.ticket_folders(array['00000000-0000-0000-0000-00000000f36a']::uuid[]);
  if j is null then raise exception 'FAIL: owner gets no store ref'; end if;
  perform pg_temp.rls_expect(format($q$select public.mega_move('job', %L, '_Inbox')$q$, j), 'EMPTY_NAME');
  perform public.mega_move('job', j, 'IANT');
  if (select move_to from public.job_storage where id = j) <> 'IANT' then raise exception 'FAIL: mega_move'; end if;
end $$;
reset role;

-- 37. Folder sorter (0037). clients.kind: only the owner sets it (set_client_kind); crew and the
-- partner can't, and crew can't write clients at all. Crew get the Raw / Delivery links of
-- their OWN tickets only (ticket_links). mark_delivered: own edit tickets only, fills the
-- edit's review link with the right Delivery folder and tells Zuhayr. mega_runs: owner only.
-- The worker's lists (mega_pending, mega_claim) are service role only. Own rows by fixed id.
reset role;
do $$
begin
  if public.delivery_slot('edit', 'Editing', 'Ramadan reel – edit') is distinct from 'short' then raise exception 'FAIL: slot reel'; end if;
  if public.delivery_slot('shoot', 'Photo', 'ICF dinner') is distinct from 'photos' then raise exception 'FAIL: slot photo'; end if;
  if public.delivery_slot('edit', 'Video', 'Gala recap') is distinct from 'long' then raise exception 'FAIL: slot recap'; end if;
  if public.delivery_slot('design', null, 'Poster') is distinct from 'graphics' then raise exception 'FAIL: slot design'; end if;
  if public.delivery_slot('shoot', 'Photo + video', 'Wedding') is not null then raise exception 'FAIL: slot mixed'; end if;
  if public.delivery_slot('edit', null, 'History night') is not null then raise exception 'FAIL: slot story word'; end if;
end $$;
update public.shoot_storage set raw_url = 'https://mega.nz/folder/rls37raw#k', delivery_url = 'https://mega.nz/folder/rls37del#k', layout = 2
 where shoot_id = '00000000-0000-0000-0000-000000005a35';
update public.job_storage set raw_url = 'https://mega.nz/folder/rls37jraw#k', delivery_url = 'https://mega.nz/folder/rls37jdel#k',
       short_url = 'https://mega.nz/folder/rls37short#k', layout = 2
 where ticket_id in ('00000000-0000-0000-0000-00000000f36a', '00000000-0000-0000-0000-00000000f36b');
insert into public.edits (id, ticket_id, person_id, project, status) values
  ('00000000-0000-0000-0000-0000000ed37a', '00000000-0000-0000-0000-00000000f36a', '00000000-0000-0000-0000-0000000000c1', 'RLS 37 reel', 'In progress');
insert into public.mega_runs (ok, login_ms, total_ms, mem_mb, message, trigger) values (true, 41000, 52000, 310, 'RLS 37 run', 'rls');

-- Crew A: can't change kind; own links only; Delivered on own edit ticket only.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
declare r record; l text;
begin
  perform pg_temp.rls_expect($q$select public.set_client_kind('00000000-0000-0000-0000-00000000c11e', 'marketplace')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$update public.clients set kind = 'marketplace' where id = '00000000-0000-0000-0000-00000000c11e'$q$, 'permission denied');
  perform pg_temp.rls_expect($q$insert into public.clients (name) values ('RLS 37 crew client')$q$, 'permission denied');
  select * into r from public.ticket_links(array['00000000-0000-0000-0000-00000000f36a']::uuid[]);
  if r.raw_url is distinct from 'https://mega.nz/folder/rls37jraw#k' or r.short_url is distinct from 'https://mega.nz/folder/rls37short#k' or r.slot is distinct from 'short' then
    raise exception 'FAIL: crew own ticket links (%, %, %)', r.raw_url, r.short_url, r.slot; end if;
  if exists (select 1 from public.ticket_links(array['00000000-0000-0000-0000-00000000f36b']::uuid[])) then raise exception 'FAIL: crew reads B''s Raw / Delivery links'; end if;
  if not exists (select 1 from public.ticket_links(array['00000000-0000-0000-0000-00000000f35a']::uuid[]) where raw_url = 'https://mega.nz/folder/rls37raw#k') then
    raise exception 'FAIL: crew shoot ticket Raw link'; end if;
  if (public.shoot_folder('00000000-0000-0000-0000-000000005a36')) is not null then raise exception 'FAIL: crew gets a shoot folder they are not on'; end if;
  if exists (select 1 from public.mega_runs) then raise exception 'FAIL: crew reads mega_runs'; end if;
  perform pg_temp.rls_expect($q$select public.mark_delivered('00000000-0000-0000-0000-00000000f36b')$q$, 'NOT_YOURS');
  perform pg_temp.rls_expect($q$select public.mark_delivered('00000000-0000-0000-0000-00000000f35a')$q$, 'NOT_EDIT');
  l := public.mark_delivered('00000000-0000-0000-0000-00000000f36a');
  if l is distinct from 'https://mega.nz/folder/rls37short#k' then raise exception 'FAIL: mark_delivered link %', l; end if;
  perform pg_temp.rls_expect('select * from public.mega_sort_claim(5, false)', 'permission denied');
  perform pg_temp.rls_expect('select public.mega_pending(false)', 'permission denied');
end $$;
reset role;
do $$
begin
  if (select delivered_at from public.tickets where id = '00000000-0000-0000-0000-00000000f36a') is null then raise exception 'FAIL: delivered_at not set'; end if;
  if (select status || ' ' || review_link from public.edits where id = '00000000-0000-0000-0000-0000000ed37a') <> 'In review https://mega.nz/folder/rls37short#k' then
    raise exception 'FAIL: Delivered did not fill the edit'; end if;
  if not exists (select 1 from public.notifications where person_id = '00000000-0000-0000-0000-0000000000a1' and kind = 'delivered'
                  and ref = 'delivered:00000000-0000-0000-0000-00000000f36a:1' and body like '%rls37short%') then raise exception 'FAIL: Zuhayr not told with the link'; end if;
end $$;

-- Partner: can't set kind or read mega_runs.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
begin
  perform pg_temp.rls_expect($q$select public.set_client_kind('00000000-0000-0000-0000-00000000c11e', 'marketplace')$q$, 'OWNER_ONLY');
  if exists (select 1 from public.mega_runs) then raise exception 'FAIL: partner reads mega_runs'; end if;
end $$;
reset role;

-- Owner: sets kind (wins over the sync, re-sorts that client's folders), back to auto; reads the last run.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
begin
  perform public.set_client_kind('00000000-0000-0000-0000-00000000c11e', 'marketplace');
  if (select kind || '/' || kind_source from public.clients where id = '00000000-0000-0000-0000-00000000c11e') <> 'marketplace/owner' then
    raise exception 'FAIL: set_client_kind'; end if;
  if (select layout from public.shoot_storage where shoot_id = '00000000-0000-0000-0000-000000005a35') <> 1 then
    raise exception 'FAIL: kind change did not queue the re-sort'; end if;
  perform pg_temp.rls_expect($q$select public.set_client_kind('00000000-0000-0000-0000-00000000c11e', 'weekly')$q$, 'BAD_KIND');
  if not exists (select 1 from public.mega_runs where message = 'RLS 37 run') then raise exception 'FAIL: owner does not read mega_runs'; end if;
end $$;
reset role;

-- The sync (service role) skips owner picks: same filter as client_kind_step.ts.
set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
do $$
declare r record;
begin
  update public.clients set kind = 'retainer', kind_source = 'notion'
   where id = '00000000-0000-0000-0000-00000000c11e' and (kind_source is null or kind_source <> 'owner');
  if (select kind from public.clients where id = '00000000-0000-0000-0000-00000000c11e') <> 'marketplace' then raise exception 'FAIL: sync overwrote the owner pick'; end if;
  if public.mega_pending(false) < 1 then raise exception 'FAIL: mega_pending misses the re-sort'; end if;
  select * into r from public.mega_sort_claim(25, false) c where c.shoot_id = '00000000-0000-0000-0000-000000005a35';
  if not found or not r.relayout or r.client_kind <> 'marketplace' or r.client <> 'RLS Test Client' then
    raise exception 'FAIL: mega_claim re-sort row (%)', r; end if;
end $$;
reset role;

-- Owner: back to auto.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
begin
  perform public.set_client_kind('00000000-0000-0000-0000-00000000c11e', 'auto');
  if (select kind_source from public.clients where id = '00000000-0000-0000-0000-00000000c11e') is not null then raise exception 'FAIL: auto keeps owner'; end if;
end $$;
reset role;

-- Anon: nothing.
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
begin
  perform pg_temp.rls_expect('select count(*) from public.mega_runs', 'permission denied');
  perform pg_temp.rls_expect($q$select public.set_client_kind('00000000-0000-0000-0000-00000000c11e', 'retainer')$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.mark_delivered('00000000-0000-0000-0000-00000000f36a')$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select * from public.ticket_links(array['00000000-0000-0000-0000-00000000f36a']::uuid[])$q$, 'permission denied');
end $$;

reset role;

-- ---------------------------------------------------------------- 0038 sync updates tickets
-- The Notion sync (service role) must be able to update tickets: put a Notion crew member on
-- an open part, also on a Tentative shoot. Before 0038 the hold trigger called is_lead() as
-- service_role and every ticket update failed (Ebrahim missing from Elevation shoots).
-- Crew grabs on a Tentative shoot stay blocked (checked in 2e).
insert into public.shoots (id, title, day, start_time, status) values
  ('00000000-0000-0000-0000-00000020f0a0', 'RLS 38 two crew', current_date + 5, '7 PM', 'scheduled'),
  ('00000000-0000-0000-0000-00000020f0a1', 'RLS 38 quoted', current_date + 6, '7 PM', 'tentative');
insert into public.tickets (id, group_id, shoot_id, part, title, status, person_id) values
  ('00000000-0000-0000-0000-00000020f001', '00000000-0000-0000-0000-00000020f0b0', '00000000-0000-0000-0000-00000020f0a0', 'shoot', 'RLS 38 two crew', 'open', null),
  ('00000000-0000-0000-0000-00000020f002', '00000000-0000-0000-0000-00000020f0b1', '00000000-0000-0000-0000-00000020f0a1', 'shoot', 'RLS 38 quoted', 'open', null);
set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
do $$
begin
  update public.tickets set status = 'grabbed', person_id = '00000000-0000-0000-0000-0000000000c1', grabbed_at = now()
   where id = '00000000-0000-0000-0000-00000020f001';
  update public.tickets set person_id = '00000000-0000-0000-0000-0000000000c2'
   where id = '00000000-0000-0000-0000-00000020f002';
  update public.tickets set title = 'RLS 38 two crew (renamed)' where id = '00000000-0000-0000-0000-00000020f001';
  if (select person_id from public.tickets where id = '00000000-0000-0000-0000-00000020f001') is distinct from '00000000-0000-0000-0000-0000000000c1'
     or (select person_id from public.tickets where id = '00000000-0000-0000-0000-00000020f002') is distinct from '00000000-0000-0000-0000-0000000000c2' then
    raise exception 'FAIL: service role could not assign crew on tickets'; end if;
exception when insufficient_privilege then
  raise exception 'FAIL: service role ticket update: %', sqlerrm;
end $$;
reset role;

-- ---------------------------------------------------------------- 39. Sales desk (0039)
-- sales_agents, agent_commands and sales_finalizations are owner only (client prices): crew and
-- the partner (even with partner_money on) read nothing and can't call the writes; sales_desk()
-- is null for them; anon can't touch any of it. The owner's writes work and validate.
-- Own rows by fixed id (rolled back).
reset role;
insert into public.leads_mirror (notion_id, business, stage, status, warm, job_value, deal_stage, owner_chat, deal_date) values
  ('rls-lead-39', 'RLS Desk Co', 9, 'Interested', true, 800, 'Yes', 'Email Manager', public.central_today() + 7)
on conflict (notion_id) do nothing;
insert into public.sales_agents (id, name, kind, channel, owner_chat_match, sort) values
  ('00000000-0000-0000-0000-0000000039a1', 'RLS Agent 39', 'sales', 'RLS', '{RLS Agent 39}', 999)
on conflict (id) do nothing;
insert into public.agent_commands (id, agent_id, kind, body, lead_notion_id) values
  ('00000000-0000-0000-0000-0000000039c1', '00000000-0000-0000-0000-0000000039a1', 'command', 'RLS command 39', 'rls-lead-39')
on conflict (id) do nothing;
insert into public.sales_finalizations (id, lead_notion_id, business, day, hours, price, deposit) values
  ('00000000-0000-0000-0000-0000000039f1', 'rls-lead-39', 'RLS Desk Co', public.central_today() + 7, 2, 800, 400)
on conflict (id) do nothing;

-- Crew A, then the partner with partner_money off and on: nothing.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
begin
  if public.sales_desk() is not null then raise exception 'FAIL: crew gets sales_desk()'; end if;
  if exists (select 1 from public.sales_agents where id = '00000000-0000-0000-0000-0000000039a1') then raise exception 'FAIL: crew reads sales_agents'; end if;
  if exists (select 1 from public.agent_commands where id = '00000000-0000-0000-0000-0000000039c1') then raise exception 'FAIL: crew reads agent_commands'; end if;
  if exists (select 1 from public.sales_finalizations where id = '00000000-0000-0000-0000-0000000039f1') then raise exception 'FAIL: crew reads sales_finalizations'; end if;
  perform pg_temp.rls_expect($q$select public.cc_agent_command('RLS Agent 39', 'command', 'x')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.cc_sales_agent_save(null, 'RLS Crew Agent', 'sales', null, '{}')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.cc_sales_finalize('rls-lead-39', public.central_today() + 7, '14:00', 2, 'x', 'Video', '{}', 800, 400, null)$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.cc_sales_finalize_retry('00000000-0000-0000-0000-0000000039f1')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select * from public.sales_finalize_claim()$q$, 'permission denied');
  perform pg_temp.rls_expect($q$insert into public.agent_commands (agent_id, kind, body) values ('00000000-0000-0000-0000-0000000039a1', 'command', 'x')$q$, 'permission denied');
  perform pg_temp.rls_expect($q$update public.sales_agents set active = false$q$, 'permission denied');
end $$;
reset role;
do $$
declare pm boolean;
begin
  foreach pm in array array[false, true] loop
    update public.settings set partner_money = pm where id = 1;
    set local role authenticated;
    perform set_config('request.jwt.claims',
      '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
    if public.sales_desk() is not null then raise exception 'FAIL: partner gets sales_desk() (partner_money %)', pm; end if;
    if exists (select 1 from public.sales_agents) or exists (select 1 from public.agent_commands) or exists (select 1 from public.sales_finalizations) then
      raise exception 'FAIL: partner reads a Sales desk table (partner_money %)', pm; end if;
    perform pg_temp.rls_expect($q$select public.cc_agent_command('RLS Agent 39', 'outreach', 'x', null, true)$q$, 'OWNER_ONLY');
    perform pg_temp.rls_expect($q$select public.cc_sales_agent_save('00000000-0000-0000-0000-0000000039a1', 'RLS Agent 39', 'sales', null, '{}', false)$q$, 'OWNER_ONLY');
    perform pg_temp.rls_expect($q$select public.cc_sales_finalize('rls-lead-39', public.central_today() + 7, '14:00', 2, 'x', 'Video', '{}', 800, 400, null)$q$, 'OWNER_ONLY');
    perform pg_temp.rls_expect($q$select * from public.sales_finalize_claim()$q$, 'permission denied');
    reset role;
  end loop;
  update public.settings set partner_money = false where id = 1;
end $$;
reset role;

-- Owner: reads the screen, sends a command, edits an agent, finalizes once.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
declare
  j jsonb;
  cid uuid;
  fid uuid;
begin
  j := public.sales_desk();
  if j is null then raise exception 'FAIL: owner gets no sales_desk()'; end if;
  if not exists (select 1 from jsonb_array_elements(j -> 'agents') a where a ->> 'name' = 'RLS Agent 39') then raise exception 'FAIL: sales_desk agents'; end if;
  if not exists (select 1 from jsonb_array_elements(j -> 'agents') a where a ->> 'name' = 'Deal Desk' and a ->> 'kind' = 'desk') then raise exception 'FAIL: Deal Desk not seeded'; end if;
  if not exists (select 1 from jsonb_array_elements(j -> 'leads') l where l ->> 'id' = 'rls-lead-39' and (l ->> 'warming')::boolean
                   and l ->> 'agent_id' = (select id::text from public.sales_agents where name = 'Email Manager')) then
    raise exception 'FAIL: sales_desk lead not matched to Email Manager'; end if;
  if not exists (select 1 from jsonb_array_elements(j -> 'commands') c where c ->> 'id' = '00000000-0000-0000-0000-0000000039c1') then raise exception 'FAIL: sales_desk commands'; end if;
  cid := public.cc_agent_command('RLS Agent 39', 'outreach', '  Outreach now  ', null, true);
  if (select body from public.agent_commands where id = cid) <> 'Outreach now' or not (select urgent from public.agent_commands where id = cid) then
    raise exception 'FAIL: cc_agent_command row'; end if;
  perform pg_temp.rls_expect($q$select public.cc_agent_command('No Such Agent', 'command', 'x')$q$, 'NO_AGENT');
  perform pg_temp.rls_expect($q$select public.cc_agent_command('RLS Agent 39', 'command', '   ')$q$, 'EMPTY');
  perform pg_temp.rls_expect($q$select public.cc_agent_command('RLS Agent 39', 'command', 'x', 'rls-no-lead')$q$, 'NOT_FOUND');
  perform pg_temp.rls_expect($q$select public.cc_sales_agent_save(null, 'Bad/Name', 'sales', null, '{}')$q$, 'BAD_NAME');
  perform pg_temp.rls_expect($q$select public.cc_sales_agent_save(null, 'deal desk', 'desk', null, '{}')$q$, 'NAME_TAKEN');
  perform public.cc_sales_agent_save('00000000-0000-0000-0000-0000000039a1', 'RLS Agent 39', 'research', 'RLS 2', '{a,b}', false, 5);
  if (select kind from public.sales_agents where id = '00000000-0000-0000-0000-0000000039a1') <> 'research' then raise exception 'FAIL: agent edit'; end if;
  perform pg_temp.rls_expect($q$select public.cc_agent_command('RLS Agent 39', 'command', 'x')$q$, 'NO_AGENT'); -- inactive now
  -- The fixed test row already finalizes rls-lead-39.
  perform pg_temp.rls_expect($q$select public.cc_sales_finalize('rls-lead-39', public.central_today() + 7, '14:00', 2, 'x', 'Video', '{}', 800, 400, null)$q$, 'ALREADY');
exception when insufficient_privilege then
  raise exception 'FAIL: owner Sales desk: %', sqlerrm;
end $$;
reset role;
update public.sales_finalizations set status = 'error' where id = '00000000-0000-0000-0000-0000000039f1';
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
declare fid uuid;
begin
  perform pg_temp.rls_expect($q$select public.cc_sales_finalize('rls-lead-39', public.central_today() + 7, '14:00', 2, 'x', 'Video', '{}', 800, 900, null)$q$, 'BAD_DEPOSIT');
  perform pg_temp.rls_expect($q$select public.cc_sales_finalize('rls-lead-39', public.central_today() + 7, '25:00', 2, 'x', 'Video', '{}', 800, 400, null)$q$, 'BAD_TIME');
  fid := public.cc_sales_finalize('rls-lead-39', public.central_today() + 7, '14:00', 2, 'Plano', 'Video', '{}', 800, 400, 'Side door');
  if (select status from public.sales_finalizations where id = fid) <> 'queued' then raise exception 'FAIL: finalize not queued'; end if;
  if exists (select 1 from jsonb_array_elements(public.sales_desk() -> 'leads') l where l ->> 'id' = 'rls-lead-39' and (l ->> 'finalize')::boolean) then
    raise exception 'FAIL: a finalized lead still shows in Finalize'; end if;
exception when insufficient_privilege then
  raise exception 'FAIL: owner Sales desk: %', sqlerrm;
end $$;
reset role;

-- Service role: claims the queue.
set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
do $$
begin
  if not exists (select 1 from public.sales_finalize_claim() c where c.lead_notion_id = 'rls-lead-39' and c.status = 'working') then
    raise exception 'FAIL: sales_finalize_claim'; end if;
end $$;
reset role;

-- Anon: nothing.
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
begin
  perform pg_temp.rls_expect('select count(*) from public.sales_agents', 'permission denied');
  perform pg_temp.rls_expect('select count(*) from public.agent_commands', 'permission denied');
  perform pg_temp.rls_expect('select count(*) from public.sales_finalizations', 'permission denied');
  perform pg_temp.rls_expect('select public.sales_desk()', 'permission denied');
  perform pg_temp.rls_expect($q$select public.cc_agent_command('Deal Desk', 'command', 'x')$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.cc_sales_agent_save(null, 'X', 'sales', null, '{}')$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.cc_sales_finalize('rls-lead-39', public.central_today() + 7, '14:00', 2, 'x', 'Video', '{}', 800, 400, null)$q$, 'permission denied');
end $$;
reset role;

-- ---------------------------------------------------------------- 0040 delivery flow
-- 40. Delivery flow (0040). Crew read when MEGA last ran (time only; mega_runs stays owner-only).
-- mark_delivered: own tickets only, a bad pick is refused, delivering twice does nothing. Needs
-- changes clears delivered_at; delivering again is v2 and tells Zuhayr; crew can't approve;
-- approve with no link uses the delivered link. Fixed ids from section 37.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
declare l text;
begin
  if public.mega_last_run_at() is null then raise exception 'FAIL: crew gets no MEGA last run time'; end if;
  if exists (select 1 from public.mega_runs) then raise exception 'FAIL: crew reads mega_runs (40)'; end if;
  perform pg_temp.rls_expect($q$select public.mark_delivered('00000000-0000-0000-0000-00000000f36b', null)$q$, 'NOT_YOURS');
  perform pg_temp.rls_expect($q$select public.mark_delivered('00000000-0000-0000-0000-00000000f36a', 'banana')$q$, 'BAD_PICK');
  l := public.mark_delivered('00000000-0000-0000-0000-00000000f36a');
  if l is distinct from 'https://mega.nz/folder/rls37short#k' then raise exception 'FAIL: delivered twice link %', l; end if;
end $$;
reset role;
do $$
begin
  if (select count(*) from public.edit_reviews where edit_id = '00000000-0000-0000-0000-0000000ed37a' and decision = 'sent') <> 1 then
    raise exception 'FAIL: delivering twice made a second version'; end if;
end $$;

-- Owner: Needs changes, with a note.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
begin
  perform pg_temp.rls_expect($q$select public.edit_review('00000000-0000-0000-0000-0000000ed37a', 'changes', ' ')$q$, 'NOTE_NEEDED');
  perform public.edit_review('00000000-0000-0000-0000-0000000ed37a', 'changes', 'Tighter open');
end $$;
reset role;
do $$
begin
  if (select delivered_at from public.tickets where id = '00000000-0000-0000-0000-00000000f36a') is not null then
    raise exception 'FAIL: Needs changes kept delivered_at'; end if;
  if (select status || ' ' || changes_requested from public.edits where id = '00000000-0000-0000-0000-0000000ed37a') <> 'In progress true' then
    raise exception 'FAIL: Needs changes did not reopen the edit'; end if;
end $$;

-- Crew A: can't approve; delivers v2.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
declare l text;
begin
  l := public.mark_delivered('00000000-0000-0000-0000-00000000f36a', 'short');
  if l is distinct from 'https://mega.nz/folder/rls37short#k' then raise exception 'FAIL: v2 link %', l; end if;
  perform pg_temp.rls_expect($q$select public.edit_review('00000000-0000-0000-0000-0000000ed37a', 'approved')$q$, 'NOT_LEAD');
end $$;
reset role;
do $$
begin
  if (select status from public.edits where id = '00000000-0000-0000-0000-0000000ed37a') <> 'In review' then raise exception 'FAIL: v2 not in review'; end if;
  if (select delivered_at from public.tickets where id = '00000000-0000-0000-0000-00000000f36a') is null then raise exception 'FAIL: v2 delivered_at'; end if;
  if not exists (select 1 from public.notifications where person_id = '00000000-0000-0000-0000-0000000000a1' and kind = 'delivered'
                  and ref = 'delivered:00000000-0000-0000-0000-00000000f36a:2' and title like 'Delivered v2:%' and link like '?tab=deliv&edit=%') /* exact link, 0051 */ then
    raise exception 'FAIL: Zuhayr not told about v2'; end if;
end $$;

-- Owner: approve with no link uses the delivered link; the ticket is done.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
begin
  perform public.edit_review('00000000-0000-0000-0000-0000000ed37a', 'approved');
end $$;
reset role;
do $$
begin
  if (select status || ' ' || mega_link from public.edits where id = '00000000-0000-0000-0000-0000000ed37a') <> 'Delivered https://mega.nz/folder/rls37short#k' then
    raise exception 'FAIL: approve did not use the delivered link'; end if;
  if (select status from public.tickets where id = '00000000-0000-0000-0000-00000000f36a') <> 'done' then raise exception 'FAIL: approve left the ticket open'; end if;
end $$;

-- Anon: nothing.
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
begin
  perform pg_temp.rls_expect('select public.mega_last_run_at()', 'permission denied');
  perform pg_temp.rls_expect($q$select public.mark_delivered('00000000-0000-0000-0000-00000000f36a', null)$q$, 'permission denied');
end $$;
reset role;

-- ---------------------------------------------------------------- 0042 agents center
-- 42. Agents center (0042). New kinds ops/build stay owner only like the rest of section 39:
-- crew and the partner (partner_money off and on) can't read an ops/build agent or its commands,
-- and can't call cc_agent_broadcast(); anon can't either. Owner: the seeded agents exist with
-- their kinds, a build agent can be saved, and Tell everyone writes exactly one row per active
-- agent (checked on our fixed rows, never by global counts).
reset role;
insert into public.sales_agents (id, name, kind, channel, owner_chat_match, sort) values
  ('00000000-0000-0000-0000-0000000042a1', 'RLS Ops 42', 'ops', 'RLS', '{}', 998),
  ('00000000-0000-0000-0000-0000000042a2', 'RLS Build 42', 'build', 'RLS', '{}', 999)
on conflict (id) do nothing;
insert into public.sales_agents (id, name, kind, owner_chat_match, active, sort) values
  ('00000000-0000-0000-0000-0000000042a3', 'RLS Off 42', 'ops', '{}', false, 999)
on conflict (id) do nothing;
insert into public.agent_commands (id, agent_id, kind, body) values
  ('00000000-0000-0000-0000-0000000042c1', '00000000-0000-0000-0000-0000000042a1', 'command', 'RLS ops command 42')
on conflict (id) do nothing;

set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
begin
  if exists (select 1 from public.sales_agents where id in ('00000000-0000-0000-0000-0000000042a1', '00000000-0000-0000-0000-0000000042a2')) then
    raise exception 'FAIL: crew reads ops/build agents'; end if;
  if exists (select 1 from public.agent_commands where id = '00000000-0000-0000-0000-0000000042c1') then raise exception 'FAIL: crew reads ops commands'; end if;
  perform pg_temp.rls_expect($q$select public.cc_agent_broadcast('x')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.cc_agent_command('RLS Ops 42', 'command', 'x')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.cc_sales_agent_save(null, 'RLS Crew Ops', 'ops', null, '{}')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$insert into public.sales_agents (name, kind) values ('RLS Crew Build', 'build')$q$, 'permission denied');
end $$;
reset role;
do $$
declare pm boolean;
begin
  foreach pm in array array[false, true] loop
    update public.settings set partner_money = pm where id = 1;
    set local role authenticated;
    perform set_config('request.jwt.claims',
      '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
    if exists (select 1 from public.sales_agents where kind in ('ops', 'build')) or exists (select 1 from public.agent_commands) then
      raise exception 'FAIL: partner reads ops/build agents or commands (partner_money %)', pm; end if;
    perform pg_temp.rls_expect($q$select public.cc_agent_broadcast('x', null, true)$q$, 'OWNER_ONLY');
    perform pg_temp.rls_expect($q$select public.cc_sales_agent_save('00000000-0000-0000-0000-0000000042a2', 'RLS Build 42', 'build', null, '{}')$q$, 'OWNER_ONLY');
    reset role;
  end loop;
  update public.settings set partner_money = false where id = 1;
end $$;
reset role;

set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
declare
  j jsonb;
  n int;
  want int;
  nm text;
begin
  j := public.sales_desk();
  foreach nm in array array['Chief of Staff:ops', 'Systems Manager:ops', 'Contracts:ops', 'Slack Manager:ops', 'BRAIN 2:ops',
                            'Inbound Builder:build', 'BRAIN 3:build', 'CrewHub App Builder:build', 'Network Miner:research'] loop
    if not exists (select 1 from jsonb_array_elements(j -> 'agents') a where a ->> 'name' || ':' || (a ->> 'kind') = nm) then
      raise exception 'FAIL: agent % not seeded', nm; end if;
  end loop;
  if not exists (select 1 from jsonb_array_elements(j -> 'commands') c where c ->> 'id' = '00000000-0000-0000-0000-0000000042c1') then
    raise exception 'FAIL: sales_desk misses ops commands'; end if;
  perform pg_temp.rls_expect($q$select public.cc_sales_agent_save(null, 'RLS Bad 42', 'boss', null, '{}')$q$, 'BAD_KIND');
  perform public.cc_sales_agent_save('00000000-0000-0000-0000-0000000042a2', 'RLS Build 42', 'build', 'RLS 2', '{}', true, 999);
  if (select channel from public.sales_agents where id = '00000000-0000-0000-0000-0000000042a2') <> 'RLS 2' then raise exception 'FAIL: build agent save'; end if;
  perform pg_temp.rls_expect($q$select public.cc_agent_broadcast('   ')$q$, 'EMPTY');
  perform pg_temp.rls_expect($q$select public.cc_agent_broadcast(repeat('x', 2001))$q$, 'TOO_LONG');
  perform pg_temp.rls_expect($q$select public.cc_agent_broadcast('x', array['00000000-0000-0000-0000-0000000042a3']::uuid[])$q$, 'NO_AGENT'); -- off
  -- Everyone: one row per active agent, none for the inactive one.
  select count(*) into want from public.sales_agents where active;
  n := public.cc_agent_broadcast('  RLS tell everyone 42  ');
  if n <> want then raise exception 'FAIL: broadcast count % <> %', n, want; end if;
  if (select count(*) from public.agent_commands where body = 'RLS tell everyone 42') <> want then raise exception 'FAIL: broadcast rows'; end if;
  if (select count(*) from public.agent_commands where body = 'RLS tell everyone 42' and agent_id = '00000000-0000-0000-0000-0000000042a1') <> 1 then
    raise exception 'FAIL: broadcast not exactly once to RLS Ops 42'; end if;
  if exists (select 1 from public.agent_commands where body = 'RLS tell everyone 42' and agent_id = '00000000-0000-0000-0000-0000000042a3') then
    raise exception 'FAIL: broadcast reached an inactive agent'; end if;
  -- Picked list: only those, inactive ones skipped.
  n := public.cc_agent_broadcast('RLS picked 42', array['00000000-0000-0000-0000-0000000042a1', '00000000-0000-0000-0000-0000000042a3']::uuid[], true);
  if n <> 1 or (select count(*) from public.agent_commands where body = 'RLS picked 42' and urgent and kind = 'command') <> 1 then
    raise exception 'FAIL: broadcast to a picked list'; end if;
end $$;
reset role;

set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
begin
  perform pg_temp.rls_expect($q$select public.cc_agent_broadcast('x')$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.cc_sales_agent_save(null, 'X', 'ops', null, '{}')$q$, 'permission denied');
end $$;
reset role;

-- ---------------------------------------------------------------- 0043 MEGA onboarding
-- 43. MEGA folder share (0043). mega_access: crew read only their own row and change it only
-- through mega_give_email() / mega_accepted() (accepted only after Zuhayr marked Shared); they
-- can't set shared / removed or touch anyone else's. Partner reads nothing unless
-- settings.partner_mega (partner_money doesn't open it). Owner reads all, gets the Needs you
-- rows, marks Shared (the person is notified). anon nothing. The Slack steps (mega_nudge,
-- take_mega_ops) are server only and send each message once. Fixed test rows only.
reset role;
insert into public.people (id, name, email, role, active, slack_id) values
  ('00000000-0000-0000-0000-0000000043d1', 'RLS Gone 43', 'rls-gone-43@example.test', 'crew', false, null),
  ('00000000-0000-0000-0000-0000000043e1', 'RLS New 43', 'rls-new-43@example.test', 'crew', true, 'URLS43NEW')
on conflict (id) do nothing;
insert into public.mega_access (person_id, email, status, email_at) values
  ('00000000-0000-0000-0000-0000000000c2', 'rls-b@mega.test', 'email_given', now())
on conflict (person_id) do update set email = excluded.email, status = excluded.status;
insert into public.mega_access (person_id, email, status, shared_at, accepted_at, ops_posted_at) values
  ('00000000-0000-0000-0000-0000000043d1', 'rls-gone@mega.test', 'accepted', now() - interval '9 days', now() - interval '8 days', now())
on conflict (person_id) do update set status = excluded.status;
delete from public.mega_access where person_id in ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000043e1');

set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
declare j jsonb;
begin
  j := public.mega_me();
  if not (j ->> 'applies')::boolean or j ->> 'status' <> 'none' then raise exception 'FAIL: crew mega_me %', j; end if;
  if exists (select 1 from public.mega_access where person_id <> '00000000-0000-0000-0000-0000000000c1') then
    raise exception 'FAIL: crew reads someone else''s MEGA email'; end if;
  if exists (select 1 from public.mega_share_todo()) then raise exception 'FAIL: crew gets mega_todo rows'; end if;
  perform pg_temp.rls_expect($q$insert into public.mega_access (person_id, email, status) values ('00000000-0000-0000-0000-0000000000c1', 'x@y.co', 'accepted')$q$, 'row-level security');
  perform pg_temp.rls_expect($q$select public.mega_accepted()$q$, 'NOT_SHARED');
  perform pg_temp.rls_expect($q$select public.mega_give_email('not an email')$q$, 'BAD_EMAIL');
  perform public.mega_give_email('  RLS-A@Mega.test ');
  if (select email || ':' || status from public.mega_access where person_id = '00000000-0000-0000-0000-0000000000c1') <> 'rls-a@mega.test:email_given' then
    raise exception 'FAIL: mega_give_email'; end if;
  -- Direct writes don't get through (no update policy for crew).
  update public.mega_access set status = 'shared' where person_id = '00000000-0000-0000-0000-0000000000c1';
  update public.mega_access set email = 'hijack@mega.test' where person_id = '00000000-0000-0000-0000-0000000000c2';
  if (select status from public.mega_access where person_id = '00000000-0000-0000-0000-0000000000c1') <> 'email_given' then
    raise exception 'FAIL: crew set their own MEGA status'; end if;
  perform pg_temp.rls_expect($q$select public.mega_accepted()$q$, 'NOT_SHARED');
  perform pg_temp.rls_expect($q$select public.mega_mark('00000000-0000-0000-0000-0000000000c1', 'shared')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.mega_mark('00000000-0000-0000-0000-0000000000c2', 'removed')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.mega_set_email('00000000-0000-0000-0000-0000000000c2', 'x@y.co')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.mega_nudge(true)$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select * from public.take_mega_ops()$q$, 'permission denied');
  -- Test Crew A has logged hours, so since F61 (0072) every step reads done; the step is still there.
  if not exists (select 1 from public.onboarding_progress() where person_id = '00000000-0000-0000-0000-0000000000c1' and step = 'mega') then
    raise exception 'FAIL: crew onboarding has no MEGA step'; end if;
end $$;
reset role;
do $$
begin
  if (select email from public.mega_access where person_id = '00000000-0000-0000-0000-0000000000c2') <> 'rls-b@mega.test' then
    raise exception 'FAIL: crew changed someone else''s MEGA email'; end if;
end $$;

do $$
declare pm boolean;
begin
  foreach pm in array array[false, true] loop
    update public.settings set partner_money = pm, partner_mega = false where id = 1;
    set local role authenticated;
    perform set_config('request.jwt.claims',
      '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
    if exists (select 1 from public.mega_access where person_id in ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-0000000043d1')) then
      raise exception 'FAIL: partner reads MEGA emails without partner_mega (partner_money %)', pm; end if;
    if exists (select 1 from public.mega_share_todo()) then raise exception 'FAIL: partner gets mega_todo rows'; end if;
    perform pg_temp.rls_expect($q$select public.mega_mark('00000000-0000-0000-0000-0000000000c2', 'shared')$q$, 'OWNER_ONLY');
    update public.mega_access set status = 'shared' where person_id = '00000000-0000-0000-0000-0000000000c2';
    if exists (select 1 from public.onboarding_progress() where person_id = '00000000-0000-0000-0000-0000000000b1' and step = 'mega') then
      raise exception 'FAIL: partner has a MEGA onboarding step'; end if;
    reset role;
  end loop;
  -- partner_mega on: reads crew rows (read only).
  update public.settings set partner_money = false, partner_mega = true where id = 1;
  set local role authenticated;
  perform set_config('request.jwt.claims',
    '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
  if not exists (select 1 from public.mega_access where person_id = '00000000-0000-0000-0000-0000000000c2') then
    raise exception 'FAIL: partner_mega on, partner can''t read crew MEGA rows'; end if;
  perform pg_temp.rls_expect($q$insert into public.mega_access (person_id, status) values ('00000000-0000-0000-0000-0000000043e1', 'accepted')$q$, 'row-level security');
  reset role;
  update public.settings set partner_mega = false where id = 1;
  if (select status from public.mega_access where person_id = '00000000-0000-0000-0000-0000000000c2') <> 'email_given' then
    raise exception 'FAIL: partner changed a MEGA status'; end if;
end $$;
reset role;

set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
begin
  if not (public.mega_me() ->> 'applies')::boolean is false then raise exception 'FAIL: owner mega_me applies'; end if;
  if (select count(*) from public.mega_access where person_id in ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-0000000043d1')) <> 3 then
    raise exception 'FAIL: owner can''t read MEGA rows'; end if;
  if not exists (select 1 from public.mega_share_todo() where kind = 'share' and person_id = '00000000-0000-0000-0000-0000000000c1' and email = 'rls-a@mega.test') then
    raise exception 'FAIL: owner Needs you misses the share row'; end if;
  if not exists (select 1 from public.mega_share_todo() where kind = 'remove' and person_id = '00000000-0000-0000-0000-0000000043d1') then
    raise exception 'FAIL: owner Needs you misses the remove row'; end if;
  if exists (select 1 from public.mega_share_todo() where kind = 'share' and person_id = '00000000-0000-0000-0000-0000000043d1') then
    raise exception 'FAIL: share row for a deactivated person'; end if;
  perform pg_temp.rls_expect($q$select public.mega_mark('00000000-0000-0000-0000-0000000043e1', 'shared')$q$, 'NO_EMAIL');
  perform pg_temp.rls_expect($q$select public.mega_mark('00000000-0000-0000-0000-0000000000c1', 'boss')$q$, 'BAD_STEP');
  perform pg_temp.rls_expect($q$select public.mega_set_email('00000000-0000-0000-0000-0000000000c2', 'nope')$q$, 'BAD_EMAIL');
  perform public.mega_mark('00000000-0000-0000-0000-0000000000c1', 'shared');
  if (select status from public.mega_access where person_id = '00000000-0000-0000-0000-0000000000c1') <> 'shared' then raise exception 'FAIL: mega_mark shared'; end if;
  perform public.mega_mark('00000000-0000-0000-0000-0000000043d1', 'removed');
  -- Already had the folder before this step: Zuhayr ticks it, no email needed, then undoes it.
  if public.mega_mark('00000000-0000-0000-0000-0000000043e1', 'accepted') <> 'accepted' then raise exception 'FAIL: owner tick MEGA accepted'; end if;
  if public.mega_mark('00000000-0000-0000-0000-0000000043e1', 'none') <> 'none' then raise exception 'FAIL: owner untick MEGA'; end if;
  if exists (select 1 from public.mega_share_todo() where person_id in ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000043d1')) then
    raise exception 'FAIL: done MEGA rows still in Needs you'; end if;
end $$;
reset role;
do $$
begin
  if (select count(*) from public.notifications where person_id = '00000000-0000-0000-0000-0000000000c1' and kind = 'mega' and ref = 'mega:00000000-0000-0000-0000-0000000000c1') <> 1 then
    raise exception 'FAIL: no MEGA shared notification'; end if;
end $$;

set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
begin
  perform public.mega_accepted();
  if public.mega_me() ->> 'status' <> 'accepted' then raise exception 'FAIL: mega_accepted'; end if;
  if not exists (select 1 from public.onboarding_progress() where person_id = '00000000-0000-0000-0000-0000000000c1' and step = 'mega' and done) then
    raise exception 'FAIL: MEGA onboarding step not done after accept'; end if;
end $$;
reset role;

-- Server side: #ops once per accept; intro and reminder once per person.
do $$
declare n int;
begin
  if not exists (select 1 from public.take_mega_ops() where person_id = '00000000-0000-0000-0000-0000000000c1') then
    raise exception 'FAIL: take_mega_ops misses the accept'; end if;
  if exists (select 1 from public.take_mega_ops() where person_id = '00000000-0000-0000-0000-0000000000c1') then
    raise exception 'FAIL: #ops post would repeat'; end if;
  perform public.mega_nudge(true);
  perform public.mega_nudge(true);
  select count(*) into n from public.notifications where person_id = '00000000-0000-0000-0000-0000000043e1' and kind = 'mega';
  if n <> 1 then raise exception 'FAIL: MEGA intro sent % times', n; end if;
  update public.mega_access set intro_at = now() - interval '4 days' where person_id = '00000000-0000-0000-0000-0000000043e1';
  perform public.mega_nudge(true);
  perform public.mega_nudge(true);
  select count(*) into n from public.notifications where person_id = '00000000-0000-0000-0000-0000000043e1' and kind = 'mega';
  if n <> 2 then raise exception 'FAIL: MEGA email reminder count %', n; end if;
  -- Shared 3 days ago, not accepted: one reminder.
  update public.mega_access set email = 'rls-new@mega.test', status = 'shared', shared_at = now() - interval '3 days' where person_id = '00000000-0000-0000-0000-0000000043e1';
  perform public.mega_nudge(true);
  perform public.mega_nudge(true);
  select count(*) into n from public.notifications where person_id = '00000000-0000-0000-0000-0000000043e1' and kind = 'mega';
  if n <> 3 then raise exception 'FAIL: MEGA accept reminder count %', n; end if;
end $$;

set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
begin
  perform pg_temp.rls_expect($q$select public.mega_me()$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select 1 from public.mega_access$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.mega_give_email('a@b.co')$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select * from public.mega_share_todo()$q$, 'permission denied');
end $$;
reset role;

-- ---------------------------------------------------------------- 0044 crew flow
-- 44. Crew flow (0044). Test rows by fixed id, 40 days out (no earlier section's shoots there).
-- Zuhayr assigns crew A (marks + notification), A says Got it (B can't), a new holder clears
-- the marks; the picker and the week grid are lead only (partner without Zuhayr's row); the
-- nudges are service role only and go once.
reset role;
insert into public.shoots (id, client_id, title, kind, day, start_time, end_time, place, parking, status) values
  ('00000000-0000-0000-0000-0000000044a1', '00000000-0000-0000-0000-00000000c11e', 'RLS 44 shoot', 'Video', public.central_today() + 40, '10 AM', '12 PM', 'Plano', 'Lot B', 'scheduled'),
  ('00000000-0000-0000-0000-0000000044a2', '00000000-0000-0000-0000-00000000c11e', 'RLS 44 second', 'Video', public.central_today() + 40, '11 AM', null, 'Plano', null, 'scheduled');
insert into public.tickets (id, group_id, shoot_id, client_id, part, kind, title, day, start_time, status, person_id, est_hours) values
  ('00000000-0000-0000-0000-0000000044f1', '00000000-0000-0000-0000-0000000044b1', '00000000-0000-0000-0000-0000000044a1', '00000000-0000-0000-0000-00000000c11e', 'shoot', 'Video', 'RLS 44 shoot', public.central_today() + 40, '10 AM', 'open', null, 2),
  ('00000000-0000-0000-0000-0000000044f2', '00000000-0000-0000-0000-0000000044b2', '00000000-0000-0000-0000-0000000044a2', '00000000-0000-0000-0000-00000000c11e', 'shoot', 'Video', 'RLS 44 second', public.central_today() + 40, '10 AM', 'open', null, 2);
insert into public.availability (person_id, day, slots) values
  ('00000000-0000-0000-0000-0000000000c1', public.central_today() + 40, '{"10":"free","11":"free"}'),
  ('00000000-0000-0000-0000-0000000000c2', public.central_today() + 40, '{"10":"busy"}')
on conflict (person_id, day) do update set slots = excluded.slots;
set local role authenticated;

-- 44a. Owner: the picker ranks A (free) over B (busy); assign A; marks and the notification.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
declare a text; b text;
begin
  select free into a from public.assign_picker('00000000-0000-0000-0000-0000000044f1') where person_id = '00000000-0000-0000-0000-0000000000c1';
  select free into b from public.assign_picker('00000000-0000-0000-0000-0000000044f1') where person_id = '00000000-0000-0000-0000-0000000000c2';
  if a is distinct from 'free' or b is distinct from 'busy' then raise exception 'FAIL: picker free/busy (% / %)', a, b; end if;
  if (select array_agg(person_id order by ord) from (select person_id, row_number() over () ord from public.assign_picker('00000000-0000-0000-0000-0000000044f1')) x
       where person_id in ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000c2'))
     <> array['00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000c2']::uuid[] then
    raise exception 'FAIL: picker puts busy B before free A'; end if;
  if not exists (select 1 from public.assign_picker('00000000-0000-0000-0000-0000000044f1') where role = 'owner') then
    raise exception 'FAIL: owner picker leaves out Zuhayr'; end if;
  perform public.assign_ticket('00000000-0000-0000-0000-0000000044f1', '00000000-0000-0000-0000-0000000000c1');
  if not exists (select 1 from public.tickets where id = '00000000-0000-0000-0000-0000000044f1'
                   and assigned_by = '00000000-0000-0000-0000-0000000000a1' and assigned_at is not null and seen_at is null) then
    raise exception 'FAIL: assign_ticket did not set the assignment marks'; end if;
  if (select count(*) from public.team_week(public.central_today() + 40) where person_id = '00000000-0000-0000-0000-0000000000c1') <> 7 then
    raise exception 'FAIL: team_week is not 7 days per person'; end if;
  if (select booked->0->>'title' from public.team_week(public.central_today() + 40)
       where person_id = '00000000-0000-0000-0000-0000000000c1' and day = public.central_today() + 40) is distinct from 'RLS 44 shoot' then
    raise exception 'FAIL: team_week does not show the shoot A holds'; end if;
  if public.crew_flow() is not null then raise exception 'FAIL: crew_flow for the owner'; end if;
end $$;
reset role;
do $$
begin
  if (select count(*) from public.notifications where person_id = '00000000-0000-0000-0000-0000000000c1'
        and ref = 'grab:00000000-0000-0000-0000-0000000044b1' and title like '% put you on a shoot') <> 1 then
    raise exception 'FAIL: assign made no single "put you on a shoot" notification'; end if;
end $$;

-- 44b. Partner: picker and grid without Zuhayr's row; can't assign.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
begin
  if exists (select 1 from public.assign_picker('00000000-0000-0000-0000-0000000044f2') where role = 'owner') then
    raise exception 'FAIL: partner picker shows Zuhayr'; end if;
  if not exists (select 1 from public.assign_picker('00000000-0000-0000-0000-0000000044f2') where person_id = '00000000-0000-0000-0000-0000000000c1' and clash = 'RLS 44 shoot') then
    raise exception 'FAIL: picker misses the clash with the shoot A holds'; end if;
  if exists (select 1 from public.team_week(public.central_today()) where role = 'owner') then
    raise exception 'FAIL: partner team_week shows Zuhayr'; end if;
  perform pg_temp.rls_expect($q$select public.assign_ticket('00000000-0000-0000-0000-0000000044f2', '00000000-0000-0000-0000-0000000000c2')$q$, 'NOT_ALLOWED');
end $$;
reset role;

-- 44c. Crew: no picker, no grid, no nudges; B can't ack A's part; A sees it, says Got it once.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000dddd","email":"rls-crew-b@example.test","role":"authenticated"}', true);
do $$
begin
  perform pg_temp.rls_expect($q$select public.ack_ticket('00000000-0000-0000-0000-0000000044f1')$q$, 'NOT_YOURS');
  if jsonb_array_length(public.crew_flow()->'assigned') <> (select count(*) from public.tickets where person_id = public.my_person_id()
       and assigned_by is not null and seen_at is null and status in ('grabbed', 'in_progress')) then
    raise exception 'FAIL: crew_flow assigned is not B''s own'; end if;
end $$;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
declare j jsonb := public.crew_flow();
begin
  if exists (select 1 from public.assign_picker('00000000-0000-0000-0000-0000000044f2')) then raise exception 'FAIL: crew read assign_picker'; end if;
  if exists (select 1 from public.team_week(public.central_today())) then raise exception 'FAIL: crew read team_week'; end if;
  perform pg_temp.rls_expect($q$select public.crew_nudges()$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.skill_fits(public.my_person_id(), 'shoot', null)$q$, 'permission denied');
  -- No direct write: the update reaches no row (crew have no update policy on tickets).
  begin
    update public.tickets set seen_at = now() where id = '00000000-0000-0000-0000-0000000044f1';
  exception when insufficient_privilege then null;
  end;
  if exists (select 1 from public.tickets where id = '00000000-0000-0000-0000-0000000044f1' and seen_at is not null) then
    raise exception 'FAIL: crew wrote seen_at directly'; end if;
  if not exists (select 1 from jsonb_array_elements(j->'assigned') x where x->>'ticket_id' = '00000000-0000-0000-0000-0000000044f1' and x->>'by' = 'Test') then
    raise exception 'FAIL: crew_flow does not list the part Zuhayr assigned'; end if;
  if public.ack_ticket('00000000-0000-0000-0000-0000000044f1') <> 1 then raise exception 'FAIL: Got it did not mark the part'; end if;
  if public.ack_ticket('00000000-0000-0000-0000-0000000044f1') <> 0 then raise exception 'FAIL: Got it twice marked again'; end if;
  if exists (select 1 from jsonb_array_elements(public.crew_flow()->'assigned') x where x->>'ticket_id' = '00000000-0000-0000-0000-0000000044f1') then
    raise exception 'FAIL: crew_flow still lists a part after Got it'; end if;
end $$;
reset role;
do $$
begin
  if not exists (select 1 from public.tickets where id = '00000000-0000-0000-0000-0000000044f1' and seen_at is not null) then
    raise exception 'FAIL: seen_at not set'; end if;
  -- A new holder by any other path clears the marks.
  update public.tickets set person_id = '00000000-0000-0000-0000-0000000000c2' where id = '00000000-0000-0000-0000-0000000044f1';
  if exists (select 1 from public.tickets where id = '00000000-0000-0000-0000-0000000044f1' and (assigned_by is not null or seen_at is not null)) then
    raise exception 'FAIL: a new holder kept the assignment marks'; end if;
  update public.tickets set person_id = '00000000-0000-0000-0000-0000000000c1' where id = '00000000-0000-0000-0000-0000000044f1';
end $$;

-- 44d. The sync (service role): Sunday 7 PM empty-week nudge and the tomorrow card, once each.
set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
do $$
declare
  sun date := public.central_today() + 39 - (extract(isodow from public.central_today() + 39)::int % 7); -- the Sunday on or before day 39
  at timestamptz := (sun::timestamp + interval '19 hours') at time zone 'America/Chicago';
  ref_a text := 'avail:00000000-0000-0000-0000-0000000000c1:' || (sun + 1);
begin
  -- Before 6 PM nothing goes.
  if public.crew_nudges((sun::timestamp + interval '17 hours') at time zone 'America/Chicago') <> 0 then raise exception 'FAIL: nudges before 6 PM'; end if;
  -- Move the RLS 44 shoot to the Monday after that Sunday so it is "tomorrow"; A's week is empty.
  update public.shoots set day = sun + 1 where id = '00000000-0000-0000-0000-0000000044a1';
  delete from public.availability where person_id = '00000000-0000-0000-0000-0000000000c1' and day between sun + 1 and sun + 7;
  perform public.crew_nudges(at);
  if (select count(*) from public.notifications where person_id = '00000000-0000-0000-0000-0000000000c1' and kind = 'avail' and ref = ref_a) <> 1 then
    raise exception 'FAIL: no empty-week nudge to crew A'; end if;
  if (select count(*) from public.notifications where person_id = '00000000-0000-0000-0000-0000000000c1' and kind = 'shoot'
        and ref = 'tomorrow:00000000-0000-0000-0000-0000000044a1:00000000-0000-0000-0000-0000000000c1' and body like '%Parking: Lot B%') <> 1 then
    raise exception 'FAIL: no tomorrow card to crew A'; end if;
  perform public.crew_nudges(at);
  if (select count(*) from public.notifications where ref in (ref_a, 'tomorrow:00000000-0000-0000-0000-0000000044a1:00000000-0000-0000-0000-0000000000c1')) <> 2 then
    raise exception 'FAIL: nudges went twice'; end if;
  if exists (select 1 from public.notifications where kind = 'avail' and ref like 'avail:%:' || (sun + 1)
               and person_id in (select id from public.people where role <> 'crew')) then
    raise exception 'FAIL: empty-week nudge to a non-crew person'; end if;
end $$;
reset role;

set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
begin
  perform pg_temp.rls_expect($q$select public.crew_flow()$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.ack_ticket('00000000-0000-0000-0000-0000000044f1')$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select * from public.assign_picker('00000000-0000-0000-0000-0000000044f1')$q$, 'permission denied');
end $$;
reset role;

-- 46. Autopilot (0046). Every table is owner-only: crew and the partner (money on too) read
-- nothing and every write refuses them; the server functions refuse everyone signed in.
-- The deal clock makes each reminder once, only 8 AM–9 PM, and closes ones that stop applying.
-- Recurring rules skip dates already made or already in Notion. Got it marks Slate wrote to
-- Notion are kept 2 days for the brain. The digest carries no client names and no amounts.
-- Test rows by fixed id; the clock runs on prod data inside this rolled-back transaction.
reset role;
update public.autopilot_jobs set enabled = true where key in ('deal_clock', 'owner_brief');
insert into public.leads_mirror (notion_id, business, stage, status, warm, job_value, source, url, deal_stage, deal_date,
                                 pay_status, deposit, pay_due, edited_at) values
  ('rls-46-kick',  'RLS46 Kick Co',  10, 'Won', false, 400, 'RLS46src', 'https://www.notion.so/rls46a', 'Booked',    public.central_today() + 2, null, null, null, now()),
  ('rls-46-dep',   'RLS46 Dep Co',   10, 'Proposal sent', false, 500, 'RLS46src', 'https://www.notion.so/rls46b', 'Approved', public.central_today() + 20, 'Deposit due', 250, public.central_today() - 3, now()),
  ('rls-46-stall', 'RLS46 Stall Co',  8, 'Proposal sent', false, 300, 'RLS46src', 'https://www.notion.so/rls46c', 'Quoted',   null, null, null, null, now() - interval '10 days'),
  ('rls-46-lost',  'RLS46 Lost Co',   8, 'Lost', false, 300, 'RLS46src', 'https://www.notion.so/rls46d', 'Lost',     null, null, null, null, now())
on conflict (notion_id) do nothing;
insert into public.recurring_shoots (id, title, weekdays, start_time, hours, from_day) values
  ('00000000-0000-0000-0000-00000046a001', 'RLS46 weekly', '{1,2,3,4,5,6,7}', '18:00', 2, public.central_today());
insert into public.shoots (id, title, day, status) values
  ('00000000-0000-0000-0000-00000046a5a1', 'RLS46 weekly', public.central_today() + 1, 'scheduled');
insert into public.deal_paid_marks (lead_id, deal, pay_status, amount, url) values
  ('rls-46-dep', 'RLS46 Dep Co', 'Deposit due', 250, 'https://www.notion.so/rls46b');
insert into public.client_retainers (id, client, monthly) values ('00000000-0000-0000-0000-00000046c001', 'RLS46 Retainer', 900);

set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
do $$
declare
  ten timestamptz := (public.central_today()::timestamp + interval '10 hours') at time zone 'America/Chicago';
  six timestamptz := (public.central_today()::timestamp + interval '6 hours') at time zone 'America/Chicago';
  n int;
  j jsonb;
begin
  if public.deal_clock(six) <> 0 then raise exception 'FAIL: deal clock ran before 8 AM'; end if;
  if exists (select 1 from public.deal_reminders where lead_id like 'rls-46-%') then raise exception 'FAIL: reminders before 8 AM'; end if;
  perform public.deal_clock(ten);
  if (select count(*) from public.deal_reminders where lead_id = 'rls-46-kick' and kind = 'kickoff' and done_at is null) <> 1 then raise exception 'FAIL: no kickoff reminder'; end if;
  if (select count(*) from public.deal_reminders where lead_id = 'rls-46-dep' and kind = 'deposit_late') <> 1 then raise exception 'FAIL: no deposit overdue reminder'; end if;
  if (select count(*) from public.deal_reminders where lead_id = 'rls-46-stall' and kind = 'stalled') <> 1 then raise exception 'FAIL: no stalled reminder'; end if;
  if exists (select 1 from public.deal_reminders where lead_id = 'rls-46-lost') then raise exception 'FAIL: reminder for a Lost deal'; end if;
  if not exists (select 1 from public.notifications where person_id = public.ap_owner() and kind = 'deal'
                   and ref = 'dealclock:' || to_char(ten, 'YYYY-MM-DD HH24')) then raise exception 'FAIL: no deal push to Zuhayr'; end if;
  if exists (select 1 from public.notifications n join public.people p on p.id = n.person_id
              where n.kind = 'deal' and p.role <> 'owner') then raise exception 'FAIL: a deal reminder went to someone other than Zuhayr'; end if;
  n := (select count(*) from public.deal_reminders where lead_id like 'rls-46-%');
  perform public.deal_clock(ten + interval '5 minutes');
  if (select count(*) from public.deal_reminders where lead_id like 'rls-46-%') <> n then raise exception 'FAIL: deal clock repeated a reminder'; end if;
  -- Deposit paid in Notion → the overdue reminder closes itself.
  update public.leads_mirror set pay_status = 'Deposit paid' where notion_id = 'rls-46-dep';
  perform public.deal_clock(ten + interval '10 minutes');
  if not exists (select 1 from public.deal_reminders where lead_id = 'rls-46-dep' and kind = 'deposit_late' and done_how = 'auto') then
    raise exception 'FAIL: paid deposit reminder still open'; end if;
  update public.leads_mirror set pay_status = 'Deposit due' where notion_id = 'rls-46-dep';
  -- Stage log: entering a stage is logged.
  if not exists (select 1 from public.deal_stage_log where lead_id = 'rls-46-kick' and stage = 'Booked') then raise exception 'FAIL: stage not logged'; end if;
  -- Recurring: tomorrow already in Slate (existing), today not; marking removes a date.
  if not exists (select 1 from public.recurring_plan(public.central_today(), 3) where rule_id = '00000000-0000-0000-0000-00000046a001'
                   and day = public.central_today() + 1 and existing) then raise exception 'FAIL: recurring missed an existing shoot'; end if;
  perform public.recurring_mark('00000000-0000-0000-0000-00000046a001', public.central_today(), 'rls-page', 'made');
  if exists (select 1 from public.recurring_plan(public.central_today(), 3) where rule_id = '00000000-0000-0000-0000-00000046a001'
               and day = public.central_today()) then raise exception 'FAIL: recurring would make a date twice'; end if;
  if (select count(*) from public.recurring_plan(public.central_today(), 3) where rule_id = '00000000-0000-0000-0000-00000046a001') <> 2 then
    raise exception 'FAIL: recurring plan count'; end if;
  -- Got it → Notion: listed, written, kept 2 days though the Pay status moved on.
  if not exists (select 1 from public.paid_marks_to_write() where lead_id = 'rls-46-dep') then raise exception 'FAIL: mark not listed to write'; end if;
  perform public.paid_mark_written('rls-46-dep', null, 'Deposit paid', 'Deposit', 250);
  if (select pay_status from public.leads_mirror where notion_id = 'rls-46-dep') <> 'Deposit paid' then raise exception 'FAIL: mirror not updated'; end if;
  perform public.tidy_paid_marks();
  if not exists (select 1 from public.deal_paid_marks where lead_id = 'rls-46-dep' and notion_at is not null) then raise exception 'FAIL: written mark tidied too soon'; end if;
  if exists (select 1 from public.paid_marks_to_write() where lead_id = 'rls-46-dep') then raise exception 'FAIL: written mark listed again'; end if;
  -- Done-once keys.
  if not public.autopilot_claim('rls46:once') or public.autopilot_claim('rls46:once') then raise exception 'FAIL: claim not once'; end if;
  -- Brief and digest from the server; the digest has no names and no amounts.
  j := public.ap_brief(ten);
  if j is null or not (j ? 'open_tickets') then raise exception 'FAIL: brief missing'; end if;
  j := public.ap_digest(ten);
  if j is null or j::text ~ 'RLS46|\$' then raise exception 'FAIL: digest carries a name or amount'; end if;
  if public.autopilot_page() is not null or public.owner_brief() is not null or public.autopilot_numbers() is not null then
    raise exception 'FAIL: owner reads answer the service role'; end if;
end $$;
reset role;

-- Owner: the page, numbers, switches and lists.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
declare j jsonb; rid uuid; rem uuid;
begin
  j := public.autopilot_page();
  if j is null or jsonb_array_length(j -> 'jobs') < 5 then raise exception 'FAIL: owner autopilot_page'; end if;
  if not exists (select 1 from jsonb_array_elements(j -> 'retainers') r where r ->> 'client' = 'RLS46 Retainer') then raise exception 'FAIL: owner retainers'; end if;
  if not exists (select 1 from jsonb_array_elements(public.autopilot_numbers() -> 'sources') x where x ->> 'source' = 'RLS46src'
                   and (x ->> 'lost')::int >= 1) then raise exception 'FAIL: numbers by source'; end if;
  if (public.retainer_mix() ->> 'now')::numeric < 900 then raise exception 'FAIL: retainer mix'; end if;
  perform public.cc_autopilot_set('ops_digest', false);
  rid := public.cc_retainer_save(null, 'RLS46 Retainer 2', 100, 200, null, null, true);
  perform public.cc_retainer_delete(rid);
  rid := public.cc_recurring_save(null, 'RLS46 rule 2', '{3}', '17:30', 2);
  perform public.cc_recurring_save(rid, 'RLS46 rule 2', '{3,5}', '17:30', 3, 'Video', 'Plano', '{Julian}', null, null, false);
  if (select hours from public.recurring_shoots where id = rid) <> 3 then raise exception 'FAIL: recurring save'; end if;
  perform public.cc_recurring_delete(rid);
  select id into rem from public.deal_reminders where lead_id = 'rls-46-kick' limit 1;
  perform public.cc_reminder_done(rem);
  if (select done_how from public.deal_reminders where id = rem) <> 'owner' then raise exception 'FAIL: reminder done'; end if;
  perform pg_temp.rls_expect($q$insert into public.client_retainers (client) values ('x')$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.deal_clock()$q$, 'permission denied');
end $$;
reset role;

-- Crew A, then the partner with partner_money off and on: nothing at all.
create or replace function pg_temp.rls46_none(who text) returns void language plpgsql as $f$
begin
  if exists (select 1 from public.autopilot_jobs) or exists (select 1 from public.autopilot_marks)
     or exists (select 1 from public.deal_reminders) or exists (select 1 from public.deal_stage_log)
     or exists (select 1 from public.client_retainers) or exists (select 1 from public.recurring_shoots)
     or exists (select 1 from public.recurring_made) then raise exception 'FAIL: % reads an Autopilot table', who; end if;
  if public.autopilot_page() is not null or public.owner_brief() is not null or public.ops_digest() is not null
     or public.autopilot_numbers() is not null or public.retainer_mix() is not null then raise exception 'FAIL: % gets an Autopilot read', who; end if;
  perform pg_temp.rls_expect($q$select public.cc_autopilot_set('deal_clock', false)$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.cc_reminder_done('00000000-0000-0000-0000-000000000000')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.cc_retainer_save(null, 'x', 1)$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.cc_retainer_delete('00000000-0000-0000-0000-00000046c001')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.cc_recurring_save(null, 'x', '{1}', null, 1)$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.cc_recurring_delete('00000000-0000-0000-0000-00000046a001')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.ap_brief()$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.ap_digest()$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.deal_clock()$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select * from public.recurring_plan()$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select * from public.paid_marks_to_write()$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.paid_mark_written('rls-46-dep')$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.autopilot_claim('x')$q$, 'permission denied');
  perform pg_temp.rls_expect($q$insert into public.recurring_shoots (title, weekdays) values ('x', '{1}')$q$, 'permission denied');
  perform pg_temp.rls_expect($q$update public.autopilot_jobs set enabled = false$q$, 'permission denied');
end $f$;
grant execute on function pg_temp.rls46_none(text) to authenticated, anon;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
select pg_temp.rls46_none('crew');
reset role;
update public.settings set partner_money = false where id = 1;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
select pg_temp.rls46_none('partner');
reset role;
update public.settings set partner_money = true where id = 1;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
select pg_temp.rls46_none('partner with partner_money');
reset role;
update public.settings set partner_money = false where id = 1;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
begin
  perform pg_temp.rls_expect($q$select public.autopilot_page()$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select * from public.deal_reminders$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.retainer_mix()$q$, 'permission denied');
end $$;
reset role;

-- ---------------------------------------------------------------- 0049 onboarding asks
-- 49. Zuhayr's onboarding rows (0049). onboarding_asks() / onboarding_marks: owner only (crew and
-- partner get nothing, with partner_money on too; anon nothing). A fresh crew member gets one
-- row per step; Invited hides the Slack row for 7 days and a slack_id clears it; ticking a step
-- clears it. pay_rate carries no amount. slack_invite_waiting() is service only and asks once
-- per 15 minutes. mega_me() hands out the Ninety9 Crew link only once shared. Fixed rows only.
reset role;
insert into public.people (id, name, email, role, active) values
  ('00000000-0000-0000-0000-0000000049a1', 'RLS New 49', 'rls-new-49@example.test', 'crew', true)
on conflict (id) do nothing;
insert into auth.users (id, email, aud, role) values
  ('00000000-0000-0000-0000-00000049aaaa', 'rls-new-49@example.test', 'authenticated', 'authenticated')
on conflict (id) do nothing;
update public.people set auth_user_id = '00000000-0000-0000-0000-00000049aaaa', slack_id = null, skills = '{}'
 where id = '00000000-0000-0000-0000-0000000049a1';
delete from public.profiles where person_id = '00000000-0000-0000-0000-0000000049a1';
delete from public.pay_rates where person_id = '00000000-0000-0000-0000-0000000049a1';
delete from public.onboarding_steps where person_id = '00000000-0000-0000-0000-0000000049a1';
insert into public.app_config (key, value) values ('mega_top_handle', 'AbC123xy')
on conflict (key) do update set value = excluded.value;

set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
declare k text[];
begin
  select array_agg(kind order by kind) into k from public.onboarding_asks() where person_id = '00000000-0000-0000-0000-0000000049a1';
  if k is distinct from array['contract', 'pay_rate', 'shadowed', 'skills', 'slack', 'w9'] then raise exception 'FAIL: onboarding_asks for a new crew member: %', k; end if;
  if (select email from public.onboarding_asks() where person_id = '00000000-0000-0000-0000-0000000049a1' and kind = 'slack') <> 'rls-new-49@example.test' then
    raise exception 'FAIL: Slack row has no email'; end if;
  -- Invited: gone for 7 days, back after with a note; Undo puts it back at once.
  perform public.onboarding_mark('00000000-0000-0000-0000-0000000049a1', 'slack_invited', true);
  if exists (select 1 from public.onboarding_asks() where person_id = '00000000-0000-0000-0000-0000000049a1' and kind = 'slack') then raise exception 'FAIL: Slack row after Invited'; end if;
  perform public.onboarding_mark('00000000-0000-0000-0000-0000000049a1', 'slack_invited', false);
  if not exists (select 1 from public.onboarding_asks() where person_id = '00000000-0000-0000-0000-0000000049a1' and kind = 'slack') then raise exception 'FAIL: Undo Invited'; end if;
  perform public.onboarding_mark('00000000-0000-0000-0000-0000000049a1', 'slack_invited', true);
  update public.onboarding_marks set at = now() - interval '8 days' where person_id = '00000000-0000-0000-0000-0000000049a1';
  if (select note from public.onboarding_asks() where person_id = '00000000-0000-0000-0000-0000000049a1' and kind = 'slack') is distinct from 'invited' then
    raise exception 'FAIL: Slack row not back a week after Invited'; end if;
  perform pg_temp.rls_expect($q$select public.onboarding_mark('00000000-0000-0000-0000-0000000049a1', 'boss', true)$q$, 'BAD_MARK');
  -- Ticking a step clears its row.
  insert into public.onboarding_steps (person_id, step, done_by) values ('00000000-0000-0000-0000-0000000049a1', 'contract', '00000000-0000-0000-0000-0000000000a1');
  if exists (select 1 from public.onboarding_asks() where person_id = '00000000-0000-0000-0000-0000000049a1' and kind = 'contract') then raise exception 'FAIL: contract row after tick'; end if;
  -- Owner sees the top folder link too.
  if public.mega_me() ->> 'top_url' <> 'https://mega.nz/fm/AbC123xy' then raise exception 'FAIL: owner top_url %', public.mega_me(); end if;
end $$;
reset role;

-- Server: each invited person is asked about once per 15 minutes; Slack linked clears the row.
do $$
begin
  if not exists (select 1 from public.slack_invite_waiting() where person_id = '00000000-0000-0000-0000-0000000049a1' and 'rls-new-49@example.test' = any (emails)) then
    raise exception 'FAIL: slack_invite_waiting misses the invited person'; end if;
  if exists (select 1 from public.slack_invite_waiting() where person_id = '00000000-0000-0000-0000-0000000049a1') then
    raise exception 'FAIL: slack_invite_waiting asked twice within 15 minutes'; end if;
  perform public.slack_person_by_email('URLS49NEW', 'rls-new-49@example.test');
end $$;

set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
begin
  if exists (select 1 from public.onboarding_asks() where person_id = '00000000-0000-0000-0000-0000000049a1' and kind = 'slack') then
    raise exception 'FAIL: Slack row stays after the Slack link'; end if;
end $$;
reset role;

-- Crew: nothing, can't mark, can't read marks; their own top_url only once shared.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
begin
  if exists (select 1 from public.onboarding_asks()) then raise exception 'FAIL: crew get onboarding_asks rows'; end if;
  if exists (select 1 from public.onboarding_marks) then raise exception 'FAIL: crew read onboarding_marks'; end if;
  perform pg_temp.rls_expect($q$select public.onboarding_mark('00000000-0000-0000-0000-0000000000c1', 'slack_invited', true)$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$insert into public.onboarding_marks (person_id, mark) values ('00000000-0000-0000-0000-0000000000c1', 'slack_invited')$q$, 'row-level security');
  perform pg_temp.rls_expect($q$select * from public.slack_invite_waiting()$q$, 'permission denied');
  if (public.mega_me() ->> 'status') in ('shared', 'accepted') and public.mega_me() ->> 'top_url' <> 'https://mega.nz/fm/AbC123xy' then
    raise exception 'FAIL: crew with the share has no top_url'; end if;
end $$;
reset role;
do $$
begin
  -- Not shared yet: no link. A bad saved handle: no link for anyone.
  update public.mega_access set status = 'email_given' where person_id = '00000000-0000-0000-0000-0000000000c1';
  set local role authenticated;
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
  if public.mega_me() ->> 'top_url' is not null then raise exception 'FAIL: top_url before the share'; end if;
  reset role;
  update public.mega_access set status = 'accepted' where person_id = '00000000-0000-0000-0000-0000000000c1';
  update public.app_config set value = 'x"><script>' where key = 'mega_top_handle';
  set local role authenticated;
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
  if public.mega_me() ->> 'top_url' is not null then raise exception 'FAIL: top_url from a bad handle'; end if;
  reset role;
end $$;
reset role;

-- Partner: nothing, with partner_money off or on.
do $$
declare pm boolean;
begin
  foreach pm in array array[false, true] loop
    update public.settings set partner_money = pm where id = 1;
    set local role authenticated;
    perform set_config('request.jwt.claims',
      '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
    if exists (select 1 from public.onboarding_asks()) then raise exception 'FAIL: partner gets onboarding_asks rows (partner_money %)', pm; end if;
    if exists (select 1 from public.onboarding_marks) then raise exception 'FAIL: partner reads onboarding_marks'; end if;
    perform pg_temp.rls_expect($q$select public.onboarding_mark('00000000-0000-0000-0000-0000000049a1', 'slack_invited', true)$q$, 'OWNER_ONLY');
    reset role;
  end loop;
  update public.settings set partner_money = false where id = 1;
end $$;
reset role;

set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
begin
  perform pg_temp.rls_expect($q$select * from public.onboarding_asks()$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select 1 from public.onboarding_marks$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select * from public.slack_invite_waiting()$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.onboarding_mark('00000000-0000-0000-0000-0000000049a1', 'slack_invited', true)$q$, 'permission denied');
end $$;
reset role;

-- 48. Job brief (0048). Test rows by fixed id, 48 days out. A new shoot gets its template
-- (and follows a client kind change while untouched); Zuhayr saves it (contact, links checked),
-- crew A (shoot part) reads it with the contact and gets one "Brief updated" notice; crew B
-- (edit part) reads it without the contact; an open job shows a summary only; a shoot B isn't on
-- and a Quoted shoot show nothing; partner reads all but can't write; a Finalize draft lands
-- when the Shoot syncs in; Brief missing for Zuhayr; anon nothing.
reset role;
insert into public.clients (id, name) values ('00000000-0000-0000-0000-00000000c48e', 'RLS 48 Client');
insert into public.shoots (id, client_id, title, kind, day, start_time, place, status, est_hours) values
  ('00000000-0000-0000-0000-0000000048a1', '00000000-0000-0000-0000-00000000c48e', 'RLS 48 shoot', 'Video', public.central_today() + 48, '2 PM', '1 Main St, Plano', 'scheduled', 3),
  ('00000000-0000-0000-0000-0000000048a2', '00000000-0000-0000-0000-00000000c48e', 'RLS 48 open', 'Photo', public.central_today() + 48, '4 PM', '2 Main St, Plano', 'scheduled', 2),
  ('00000000-0000-0000-0000-0000000048a3', '00000000-0000-0000-0000-00000000c48e', 'RLS 48 quoted', 'Video', public.central_today() + 48, '6 PM', 'Plano', 'tentative', 2),
  ('00000000-0000-0000-0000-0000000048a4', '00000000-0000-0000-0000-00000000c48e', 'RLS 48 soon', 'Video', public.central_today() + 1, '11 PM', null, 'scheduled', 2);
insert into public.tickets (id, group_id, shoot_id, client_id, part, kind, title, day, start_time, status, person_id, grabbed_at) values
  ('00000000-0000-0000-0000-0000000048f1', '00000000-0000-0000-0000-0000000048b1', '00000000-0000-0000-0000-0000000048a1', '00000000-0000-0000-0000-00000000c48e', 'shoot', 'Video', 'RLS 48 shoot', public.central_today() + 48, '2 PM', 'grabbed', '00000000-0000-0000-0000-0000000000c1', now() - interval '1 day'),
  ('00000000-0000-0000-0000-0000000048f2', '00000000-0000-0000-0000-0000000048b1', '00000000-0000-0000-0000-0000000048a1', '00000000-0000-0000-0000-00000000c48e', 'edit', 'Video editing', 'RLS 48 shoot – edit', public.central_today() + 48, null, 'grabbed', '00000000-0000-0000-0000-0000000000c2', now() - interval '1 day'),
  ('00000000-0000-0000-0000-0000000048f3', '00000000-0000-0000-0000-0000000048b2', '00000000-0000-0000-0000-0000000048a2', '00000000-0000-0000-0000-00000000c48e', 'shoot', 'Photo', 'RLS 48 open', public.central_today() + 48, '4 PM', 'open', null, null),
  ('00000000-0000-0000-0000-0000000048f4', '00000000-0000-0000-0000-0000000048b3', '00000000-0000-0000-0000-0000000048a3', '00000000-0000-0000-0000-00000000c48e', 'shoot', 'Video', 'RLS 48 quoted', public.central_today() + 48, '6 PM', 'grabbed', '00000000-0000-0000-0000-0000000000c1', now() - interval '1 day'),
  ('00000000-0000-0000-0000-0000000048f5', '00000000-0000-0000-0000-0000000048b5', null, '00000000-0000-0000-0000-00000000c48e', 'edit', 'Editing', 'RLS 48 reel', null, null, 'grabbed', '00000000-0000-0000-0000-0000000000c2', now() - interval '1 day');
do $$
begin
  -- Template on insert: retainer client (no kind, not private) → Video / retainer, 5 short form.
  if not exists (select 1 from public.job_briefs jb join public.job_templates t on t.id = jb.template_id
                  where jb.shoot_id = '00000000-0000-0000-0000-0000000048a1' and jb.from_template
                    and t.type = 'Video' and t.client_kind = 'retainer' and jb.body->'deliverables'->0->>'count' = '5') then
    raise exception 'FAIL: new shoot did not get the Video retainer template'; end if;
  if not exists (select 1 from public.job_briefs where group_id = '00000000-0000-0000-0000-0000000048b5' and body->'deliverables'->0->>'kind' = 'Short form') then
    raise exception 'FAIL: shootless edit job got no Edit only brief'; end if;
  -- Client kind change: an untouched brief follows (marketplace → Long form).
  update public.clients set kind = 'marketplace' where id = '00000000-0000-0000-0000-00000000c48e';
  if not exists (select 1 from public.job_briefs where shoot_id = '00000000-0000-0000-0000-0000000048a1' and body->'deliverables'->0->>'kind' = 'Long form') then
    raise exception 'FAIL: client kind change did not refill the template brief'; end if;
end $$;
set local role authenticated;

-- 48a. Owner: bad link refused; save with contact; A told once, B (edit part) too; a second save
-- while unread tells no one again.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
declare r jsonb;
begin
  perform pg_temp.rls_expect($q$select public.save_job_brief('00000000-0000-0000-0000-0000000048a1', null, '{"refs":["http://x.test"]}')$q$, 'BAD_LINK');
  perform pg_temp.rls_expect($q$select public.save_job_brief('00000000-0000-0000-0000-0000000048a1', null, '{"deliverables":[{"kind":"Cake"}]}')$q$, 'BAD_DELIVERABLE');
  r := public.save_job_brief('00000000-0000-0000-0000-0000000048a1', null,
    '{"deliverables":[{"kind":"Short form","count":"3","aspect":"9:16"}],"refs":["https://example.test/ref"],"must_shots":"Ribbon cut","junk":"x","roles":{"00000000-0000-0000-0000-0000000000c1":"lead"}}',
    'Sara K', '555-0148', '1:30 PM');
  if (r->>'told')::int <> 2 then raise exception 'FAIL: first save told % people, not 2', r->>'told'; end if;
  r := public.save_job_brief('00000000-0000-0000-0000-0000000048a1', null, '{"deliverables":[{"kind":"Short form","count":"4"}],"must_shots":"Ribbon cut"}', 'Sara K', '555-0148');
  if (r->>'told')::int <> 0 then raise exception 'FAIL: second save while unread told again'; end if;
  if (public.job_brief('00000000-0000-0000-0000-0000000048a1')->'contact'->>'phone') is distinct from '555-0148' then
    raise exception 'FAIL: owner does not read the contact'; end if;
  if not exists (select 1 from public.briefs_missing(72) where shoot_id = '00000000-0000-0000-0000-0000000048a4'
                   and missing @> array['contact', 'address']) then
    raise exception 'FAIL: briefs_missing misses the shoot in 24h with no contact/address'; end if;
  if exists (select 1 from public.briefs_missing(72) where shoot_id = '00000000-0000-0000-0000-0000000048a1') then
    raise exception 'FAIL: briefs_missing lists a shoot 48 days out'; end if;
  if jsonb_array_length(public.home_briefs()->'missing') < 1 then raise exception 'FAIL: home_briefs missing empty for owner'; end if;
  if public.copy_last_brief('00000000-0000-0000-0000-0000000048a2')->'body'->>'must_shots' is distinct from 'Ribbon cut' then
    raise exception 'FAIL: copy_last_brief does not copy the client''s last brief'; end if;
  perform public.save_job_template((select id from public.job_templates where type = 'Headshots' and client_kind = 'retainer'),
    (select body from public.job_templates where type = 'Headshots' and client_kind = 'retainer'));
end $$;
reset role;
do $$
begin
  if exists (select 1 from public.job_briefs where shoot_id = '00000000-0000-0000-0000-0000000048a1' and (from_template or body ? 'junk' or version <> 2)) then
    raise exception 'FAIL: saved brief kept junk keys, from_template or wrong version'; end if;
  if (select call_time from public.shoots where id = '00000000-0000-0000-0000-0000000048a1') is distinct from '1:30 PM' then
    raise exception 'FAIL: save_job_brief did not set the call time'; end if;
  if (select count(*) from public.notifications where person_id = '00000000-0000-0000-0000-0000000000c1'
        and ref = 'brief:' || (select id from public.job_briefs where shoot_id = '00000000-0000-0000-0000-0000000048a1')) <> 1 then
    raise exception 'FAIL: crew A did not get exactly one Brief updated'; end if;
end $$;

-- 48b. Crew A (shoot part): reads the brief and the contact, badge until opened.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
declare j jsonb := public.job_brief('00000000-0000-0000-0000-0000000048a1');
begin
  if j->'body'->>'must_shots' is distinct from 'Ribbon cut' then raise exception 'FAIL: crew A cannot read the brief'; end if;
  if j->'contact'->>'name' is distinct from 'Sara K' then raise exception 'FAIL: crew A on the shoot does not get the contact'; end if;
  if (j->>'updated')::boolean is not true then raise exception 'FAIL: no Brief updated badge for A'; end if;
  if not exists (select 1 from public.job_brief_contacts ct join public.job_briefs jb on jb.id = ct.brief_id
                  where jb.shoot_id = '00000000-0000-0000-0000-0000000048a1') then raise exception 'FAIL: A cannot read the contact row'; end if;
  perform public.brief_seen((j->>'id')::uuid);
  if (public.job_brief('00000000-0000-0000-0000-0000000048a1')->>'updated')::boolean then raise exception 'FAIL: badge stays after opening'; end if;
  -- Quoted shoot A holds: nothing.
  if public.job_brief('00000000-0000-0000-0000-0000000048a3') is not null
     or exists (select 1 from public.job_briefs where shoot_id = '00000000-0000-0000-0000-0000000048a3') then
    raise exception 'FAIL: crew reads the brief of a Quoted shoot'; end if;
  if exists (select 1 from public.job_templates) or exists (select 1 from public.job_brief_drafts) then
    raise exception 'FAIL: crew reads templates or drafts'; end if;
  if exists (select 1 from public.job_brief_seen where person_id <> public.my_person_id()) then raise exception 'FAIL: crew reads others'' seen rows'; end if;
  if exists (select 1 from public.briefs_missing(72)) or public.home_briefs() ? 'missing' then raise exception 'FAIL: crew gets briefs_missing'; end if;
  perform pg_temp.rls_expect($q$select public.save_job_brief('00000000-0000-0000-0000-0000000048a1', null, '{}')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.copy_last_brief('00000000-0000-0000-0000-0000000048a1')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.save_job_template((select gen_random_uuid()), '{}')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$update public.job_briefs set body = '{}' where shoot_id = '00000000-0000-0000-0000-0000000048a1'$q$, 'permission denied');
  perform pg_temp.rls_expect($q$insert into public.job_brief_contacts (brief_id, name) values (gen_random_uuid(), 'x')$q$, 'permission denied');
end $$;
reset role;
do $$
begin
  if exists (select 1 from public.notifications where person_id = '00000000-0000-0000-0000-0000000000c1'
               and ref like 'brief:%' and read_at is null) then raise exception 'FAIL: opening the brief left its notice unread'; end if;
end $$;

-- 48c. Crew B: edit part on 48a1 → brief without contact; open job 48a2 → summary only;
-- 48a4 (nobody's) → nothing.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000dddd","email":"rls-crew-b@example.test","role":"authenticated"}', true);
do $$
declare j jsonb := public.job_brief('00000000-0000-0000-0000-0000000048a1');
begin
  if j->'body'->'deliverables' is null then raise exception 'FAIL: editor B cannot read deliverables'; end if;
  if j->'contact' is not null and j->'contact' <> 'null'::jsonb then raise exception 'FAIL: editor B (not on the shoot) gets the contact'; end if;
  if exists (select 1 from public.job_brief_contacts ct join public.job_briefs jb on jb.id = ct.brief_id
              where jb.shoot_id = '00000000-0000-0000-0000-0000000048a1') then raise exception 'FAIL: B reads the contact row'; end if;
  j := public.job_brief('00000000-0000-0000-0000-0000000048a2');
  if j is null or not (j ? 'summary') or j ? 'body' or j ? 'contact' then raise exception 'FAIL: open job is not summary only: %', j; end if;
  if exists (select 1 from public.job_briefs where shoot_id = '00000000-0000-0000-0000-0000000048a2') then raise exception 'FAIL: B reads the open job''s brief row'; end if;
  if public.job_brief('00000000-0000-0000-0000-0000000048a4') is not null then raise exception 'FAIL: B reads a brief of a shoot with no open part'; end if;
  if jsonb_array_length(public.ticket_briefs(array['00000000-0000-0000-0000-0000000048f1', '00000000-0000-0000-0000-0000000048f2', '00000000-0000-0000-0000-0000000048f5']::uuid[])) <> 2 then
    raise exception 'FAIL: ticket_briefs gives B other than her own tickets'; end if;
  perform pg_temp.rls_expect($q$select public.brief_seen((select id from public.job_briefs where false union all select '00000000-0000-0000-0000-000000000000'::uuid limit 1))$q$, 'NOT_YOURS');
end $$;
reset role;

-- 48d. Partner: reads briefs and contacts, can't write, no drafts.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
begin
  if not exists (select 1 from public.job_briefs where shoot_id = '00000000-0000-0000-0000-0000000048a3') then raise exception 'FAIL: partner cannot read briefs'; end if;
  if (public.job_brief('00000000-0000-0000-0000-0000000048a1')->'contact'->>'name') is distinct from 'Sara K' then raise exception 'FAIL: partner cannot read the contact'; end if;
  if not exists (select 1 from public.job_templates) then raise exception 'FAIL: partner cannot read templates'; end if;
  if exists (select 1 from public.job_brief_drafts) then raise exception 'FAIL: partner reads Finalize drafts'; end if;
  if exists (select 1 from public.briefs_missing(72)) then raise exception 'FAIL: partner gets briefs_missing'; end if;
  perform pg_temp.rls_expect($q$select public.save_job_brief('00000000-0000-0000-0000-0000000048a1', null, '{}')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.save_finalize_brief(gen_random_uuid(), '{}')$q$, 'OWNER_ONLY');
end $$;
reset role;

-- 48e. Finalize draft: saved before the Shoot exists, lands when it syncs in.
insert into public.sales_finalizations (id, lead_notion_id, business, service, day, hours, price) values
  ('00000000-0000-0000-0000-0000000048d1', 'rls-48-lead', 'RLS 48 Biz', 'Photo', public.central_today() + 48, 2, 300);
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
begin
  if public.save_finalize_brief('00000000-0000-0000-0000-0000000048d1', '{"must_people":"The bride''s grandparents"}', 'Planner Amy', '555-0199') then
    raise exception 'FAIL: draft applied with no shoot yet'; end if;
end $$;
reset role;
update public.sales_finalizations set shoot_notion_id = '48e00000-0000-0000-0000-0000000000aa' where id = '00000000-0000-0000-0000-0000000048d1';
insert into public.shoots (id, notion_id, title, kind, day, status) values
  ('00000000-0000-0000-0000-0000000048a5', '48e000000000000000000000000000aa', 'RLS 48 finalized', 'Photo', public.central_today() + 48, 'scheduled');
do $$
begin
  if not exists (select 1 from public.job_briefs jb join public.job_brief_contacts ct on ct.brief_id = jb.id
                  where jb.shoot_id = '00000000-0000-0000-0000-0000000048a5' and not jb.from_template
                    and jb.body->>'must_people' = 'The bride''s grandparents' and jb.body ? 'deliverables' and ct.name = 'Planner Amy') then
    raise exception 'FAIL: Finalize draft did not land on the new shoot''s brief'; end if;
end $$;

-- 48f. Service role reads briefs_missing (agents); anon nothing.
set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
do $$
begin
  if not exists (select 1 from public.briefs_missing(72) where shoot_id = '00000000-0000-0000-0000-0000000048a4') then
    raise exception 'FAIL: service role cannot read briefs_missing'; end if;
end $$;
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
begin
  perform pg_temp.rls_expect($q$select public.job_brief('00000000-0000-0000-0000-0000000048a1')$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select * from public.job_briefs$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select * from public.job_brief_contacts$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select * from public.job_templates$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.home_briefs()$q$, 'permission denied');
end $$;
reset role;

-- 0050: stale_job_groups() is only for other server functions (it reads every open ticket).
do $$
begin
  if has_function_privilege('authenticated', 'public.stale_job_groups()', 'execute')
     or has_function_privilege('anon', 'public.stale_job_groups()', 'execute') then
    raise exception 'FAIL: the app can run stale_job_groups'; end if;
end $$;

-- 51. Exact notification links and lead notes (0051).
-- exact_link() / can_open_shoot() are server only. A crew link names a shoot page only when
-- they hold a part on it. lead_notes() and shoot_leads are Zuhayr's only (crew never, partner
-- never, with or without partner_money); the Lead's notes stay in owner-only leads_mirror.
insert into public.shoots (id, title, day, status) values
  ('00000000-0000-0000-0000-0000000051a1', 'RLS 51 on it', public.central_today() + 1, 'scheduled'),
  ('00000000-0000-0000-0000-0000000051a2', 'RLS 51 not on it', public.central_today() + 1, 'scheduled')
on conflict (id) do nothing;
insert into public.tickets (id, group_id, shoot_id, part, title, status, person_id) values
  ('00000000-0000-0000-0000-0000000051f1', '00000000-0000-0000-0000-0000000051b1', '00000000-0000-0000-0000-0000000051a1', 'shoot', 'RLS 51 on it', 'grabbed', '00000000-0000-0000-0000-0000000000c1'),
  ('00000000-0000-0000-0000-0000000051f2', '00000000-0000-0000-0000-0000000051b2', '00000000-0000-0000-0000-0000000051a2', 'shoot', 'RLS 51 not on it', 'open', null),
  ('00000000-0000-0000-0000-0000000051f3', '00000000-0000-0000-0000-0000000051b3', null, 'edit', 'RLS 51 edit', 'grabbed', '00000000-0000-0000-0000-0000000000c1')
on conflict (id) do nothing;
insert into public.edits (id, ticket_id, person_id, project) values
  ('00000000-0000-0000-0000-0000000051e1', '00000000-0000-0000-0000-0000000051f3', '00000000-0000-0000-0000-0000000000c1', 'RLS 51 edit')
on conflict (id) do nothing;
insert into public.leads_mirror (notion_id, business, url, deal_stage, notes) values
  ('rls-51-lead', 'RLS 51 Lead', 'https://www.notion.so/rls51', 'Booked', '1) 2100 Legacy Dr 2) 6-9 PM')
on conflict (notion_id) do update set notes = excluded.notes;
insert into public.shoot_leads (shoot_id, lead_notion_id) values ('00000000-0000-0000-0000-0000000051a1', 'rls-51-lead')
on conflict (shoot_id) do update set lead_notion_id = excluded.lead_notion_id;
do $$
declare
  a uuid := '00000000-0000-0000-0000-0000000000c1';
  n uuid;
begin
  if public.exact_link(a, '?tab=home', 'grab:00000000-0000-0000-0000-0000000051b1') <> '?tab=schedule&shoot=00000000-0000-0000-0000-0000000051a1' then
    raise exception 'FAIL: grab link does not open the shoot'; end if;
  if public.exact_link(a, '?tab=home', 'tomorrow:00000000-0000-0000-0000-0000000051a2:' || a) <> '?tab=home' then
    raise exception 'FAIL: a crew link names a shoot they are not on'; end if;
  if public.exact_link(a, '?tab=edits', 'grab:00000000-0000-0000-0000-0000000051b3') <> '?tab=jobs&section=edit&ticket=00000000-0000-0000-0000-0000000051f3' then
    raise exception 'FAIL: edit grab link does not open the ticket'; end if;
  if public.exact_link(a, '?tab=jobs', 'edit:00000000-0000-0000-0000-0000000051e1') <> '?tab=jobs&section=edit&ticket=00000000-0000-0000-0000-0000000051f3' then
    raise exception 'FAIL: changes link does not open the ticket'; end if;
  if public.exact_link('00000000-0000-0000-0000-0000000000a1', '?tab=deliv', 'delivered:00000000-0000-0000-0000-0000000051f3:1') <> '?tab=deliv&edit=00000000-0000-0000-0000-0000000051e1' then
    raise exception 'FAIL: delivered link does not open the edit'; end if;
  if public.exact_link(a, '?tab=hub&section=board', 'board:not-a-uuid') <> '?tab=hub&section=board'
     or public.exact_link(a, '?tab=jobs', 'grab:not-a-uuid') <> '?tab=jobs' then
    raise exception 'FAIL: an unknown or bad ref changed the link'; end if;
  n := public.notify(a, 'shoot', 'Tomorrow: RLS 51', null, '?tab=home', 'tomorrow:00000000-0000-0000-0000-0000000051a1:' || a);
  if (select link from public.notifications where id = n) <> '?tab=schedule&shoot=00000000-0000-0000-0000-0000000051a1' then
    raise exception 'FAIL: notify() did not store the exact link'; end if;
  if has_function_privilege('authenticated', 'public.exact_link(uuid, text, text)', 'execute')
     or has_function_privilege('authenticated', 'public.can_open_shoot(uuid, uuid)', 'execute') then
    raise exception 'FAIL: the app can run exact_link / can_open_shoot'; end if;
end $$;

-- Owner reads the lead notes; crew and partner (money off and on) get nothing.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
begin
  if (public.lead_notes('00000000-0000-0000-0000-0000000051a1')->>'notes') is distinct from '1) 2100 Legacy Dr 2) 6-9 PM' then
    raise exception 'FAIL: owner cannot read the lead notes'; end if;
  if public.lead_notes('00000000-0000-0000-0000-0000000051a2') is not null then raise exception 'FAIL: lead notes for a shoot with no lead'; end if;
  if not exists (select 1 from public.shoot_leads where shoot_id = '00000000-0000-0000-0000-0000000051a1') then
    raise exception 'FAIL: owner cannot read shoot_leads'; end if;
end $$;
reset role;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
begin
  if public.lead_notes('00000000-0000-0000-0000-0000000051a1') is not null then raise exception 'FAIL: crew reads lead notes'; end if;
  if exists (select 1 from public.shoot_leads) then raise exception 'FAIL: crew reads shoot_leads'; end if;
  if exists (select 1 from public.leads_mirror) then raise exception 'FAIL: crew reads leads_mirror'; end if;
  if coalesce(public.job_brief('00000000-0000-0000-0000-0000000051a1')::text, '') ~ 'Legacy Dr|rls-51-lead' then
    raise exception 'FAIL: the crew brief carries the lead notes'; end if;
  perform pg_temp.rls_expect($q$insert into public.shoot_leads (shoot_id, lead_notion_id) values ('00000000-0000-0000-0000-0000000051a2', 'x')$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.exact_link(null, null, null)$q$, 'permission denied');
end $$;
reset role;
update public.settings set partner_money = true where id = 1;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
begin
  if public.lead_notes('00000000-0000-0000-0000-0000000051a1') is not null then raise exception 'FAIL: partner reads lead notes'; end if;
  if exists (select 1 from public.shoot_leads) then raise exception 'FAIL: partner reads shoot_leads'; end if;
end $$;
reset role;
update public.settings set partner_money = false where id = 1;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
begin
  perform pg_temp.rls_expect($q$select public.lead_notes('00000000-0000-0000-0000-0000000051a1')$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select * from public.shoot_leads$q$, 'permission denied');
end $$;
reset role;

-- 52. Remote control, booking proposals and Assign ▾ (0052).
-- remote_run / remote_runs / booking_proposals are Zuhayr's only: crew and partner (money off
-- and on) can't run an action or read a row, anon gets permission denied. The scan finds a
-- Lead yes with a date and no Shoot, skips one with a Shoot; the import caps the quote at 300
-- and is server only. Only SQL actions run here (scan, remind): a server action would call pg_net.
insert into public.leads_mirror (notion_id, business, deal_stage, deal_date) values
  ('rls-52-lead-a', 'Rlsfiftytwo Alpha', 'Yes', public.central_today() + 52),
  ('rls-52-lead-b', 'Rlsfiftytwob Beta', 'Booked', public.central_today() + 52)
on conflict (notion_id) do update set deal_stage = excluded.deal_stage, deal_date = excluded.deal_date;
insert into public.shoots (id, title, day, status, call_time) values
  ('00000000-0000-0000-0000-0000000052a1', 'RLS 52 Beta shoot', public.central_today() + 52, 'scheduled', null),
  ('00000000-0000-0000-0000-0000000052a2', 'RLS 52 call soon', public.central_today() + 1, 'scheduled', '10:00 AM')
on conflict (id) do nothing;
insert into public.shoot_leads (shoot_id, lead_notion_id) values ('00000000-0000-0000-0000-0000000052a1', 'rls-52-lead-b')
on conflict (shoot_id) do update set lead_notion_id = excluded.lead_notion_id;
insert into public.tickets (id, group_id, shoot_id, part, title, status, person_id) values
  ('00000000-0000-0000-0000-0000000052f1', '00000000-0000-0000-0000-0000000052b1', '00000000-0000-0000-0000-0000000052a2', 'shoot', 'RLS 52 call soon', 'grabbed', '00000000-0000-0000-0000-0000000000c1'),
  ('00000000-0000-0000-0000-0000000052f2', '00000000-0000-0000-0000-0000000052b1', '00000000-0000-0000-0000-0000000052a2', 'edit', 'RLS 52 call soon edit', 'open', null)
on conflict (id) do nothing;
delete from public.remote_runs where action in ('scan', 'remind') and started_at > now() - interval '3 minutes';
delete from public.field_alerts where ref = 'remind:00000000-0000-0000-0000-0000000000c1:' || public.central_today();

set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
declare
  r uuid;
  j jsonb;
begin
  r := public.remote_run('scan');
  if (select status from public.remote_runs where id = r) <> 'ok' then raise exception 'FAIL: scan run not ok'; end if;
  if not exists (select 1 from public.booking_proposals where source = 'Lead' and source_id = 'rls-52-lead-a' and status = 'open') then
    raise exception 'FAIL: scan missed a Lead yes with no Shoot'; end if;
  if exists (select 1 from public.booking_proposals where source_id = 'rls-52-lead-b') then
    raise exception 'FAIL: scan proposed a lead that has its Shoot'; end if;
  perform pg_temp.rls_expect($q$select public.remote_run('scan')$q$, 'TOO_SOON');
  perform pg_temp.rls_expect($q$select public.remote_run('drop tables')$q$, 'BAD_ACTION');
  if public.remote_state() -> 'runs' -> 'scan' ->> 'status' <> 'ok' then raise exception 'FAIL: remote_state misses the scan'; end if;
  j := public.booking_proposals_open();
  if not exists (select 1 from jsonb_array_elements(j) e where e ->> 'client' = 'Rlsfiftytwo Alpha') then
    raise exception 'FAIL: owner does not see the proposal'; end if;
  -- Remind: crew A holds a shoot tomorrow and hasn't confirmed the call time.
  if not exists (select 1 from jsonb_array_elements(public.remote_preview('remind')) e where e ->> 'name' = 'Test Crew A') then
    raise exception 'FAIL: remind preview misses crew A'; end if;
  r := public.remote_run('remind');
  -- Assign ▾: menu lists both parts; assign the edit, move it, take it off.
  if jsonb_array_length(public.assign_menu('00000000-0000-0000-0000-0000000052a2', null)) <> 2 then raise exception 'FAIL: assign_menu parts'; end if;
  perform public.owner_assign('00000000-0000-0000-0000-0000000052f2', '00000000-0000-0000-0000-0000000000c1');
  perform public.owner_assign('00000000-0000-0000-0000-0000000052f2', '00000000-0000-0000-0000-0000000000c2');
  if (select person_id from public.tickets where id = '00000000-0000-0000-0000-0000000052f2') <> '00000000-0000-0000-0000-0000000000c2' then
    raise exception 'FAIL: owner_assign did not move the part'; end if;
  if public.owner_unassign('00000000-0000-0000-0000-0000000052f2') <> '00000000-0000-0000-0000-0000000000c2' then raise exception 'FAIL: unassign'; end if;
  if (select status from public.tickets where id = '00000000-0000-0000-0000-0000000052f2') <> 'open' then raise exception 'FAIL: unassign left it held'; end if;
  perform public.booking_proposal_decide((select id from public.booking_proposals where source_id = 'rls-52-lead-a'), 'not_shoot');
end $$;
reset role;
do $$
begin
  if not exists (select 1 from public.notifications where person_id = '00000000-0000-0000-0000-0000000000c1' and title = 'Confirm your call time') then
    raise exception 'FAIL: remind did not reach crew A'; end if;
end $$;

-- The import: server only, quote capped, bad and past dates skipped.
do $$
begin
  if public.booking_proposals_import(jsonb_build_array(
       jsonb_build_object('source', 'Messages', 'who', 'Rls Msg Person', 'said', repeat('x', 900), 'date', (public.central_today() + 53)::text, 'time', '6 PM'),
       jsonb_build_object('source', 'Messages', 'who', 'Rls Bad Date', 'said', 'hi', 'date', 'next friday'),
       jsonb_build_object('source', 'Messages', 'who', 'Rls Past', 'said', 'hi', 'date', (public.central_today() - 3)::text),
       jsonb_build_object('source', 'Lead', 'who', 'Rls Wrong Source', 'date', (public.central_today() + 53)::text))) <> 1 then
    raise exception 'FAIL: import added the wrong rows'; end if;
  if (select length(quote) from public.booking_proposals where who = 'Rls Msg Person') <> 300 then raise exception 'FAIL: quote not capped at 300'; end if;
  if has_function_privilege('authenticated', 'public.booking_proposals_import(jsonb)', 'execute')
     or has_function_privilege('authenticated', 'public.booking_scan()', 'execute')
     or has_function_privilege('authenticated', 'public.remote_done(uuid, boolean, text, jsonb)', 'execute')
     or has_function_privilege('anon', 'public.remote_run(text)', 'execute') then
    raise exception 'FAIL: the app can run a server-only remote/booking function'; end if;
end $$;

set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
begin
  perform pg_temp.rls_expect($q$select public.remote_run('scan')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.remote_preview('remind')$q$, 'OWNER_ONLY');
  if exists (select 1 from public.remote_runs) then raise exception 'FAIL: crew reads remote_runs'; end if;
  if exists (select 1 from public.booking_proposals) then raise exception 'FAIL: crew reads booking_proposals'; end if;
  if public.remote_state() is not null then raise exception 'FAIL: crew gets remote_state'; end if;
  if public.booking_proposals_open() <> '[]'::jsonb then raise exception 'FAIL: crew gets proposals'; end if;
  if public.assign_menu('00000000-0000-0000-0000-0000000052a2', null) <> '[]'::jsonb then raise exception 'FAIL: crew gets assign_menu'; end if;
  perform pg_temp.rls_expect($q$select public.owner_assign('00000000-0000-0000-0000-0000000052f2', '00000000-0000-0000-0000-0000000000c1')$q$, 'NOT_ALLOWED');
  perform pg_temp.rls_expect($q$select public.booking_proposal_decide('00000000-0000-0000-0000-000000000000', 'booked')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$insert into public.booking_proposals (source, source_id, client) values ('Messages', 'x', 'x')$q$, 'permission denied');
end $$;
reset role;
update public.settings set partner_money = true where id = 1;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
begin
  perform pg_temp.rls_expect($q$select public.remote_run('remind')$q$, 'OWNER_ONLY');
  if exists (select 1 from public.remote_runs) then raise exception 'FAIL: partner reads remote_runs'; end if;
  if exists (select 1 from public.booking_proposals) then raise exception 'FAIL: partner reads booking_proposals'; end if;
  if public.booking_proposals_open() <> '[]'::jsonb then raise exception 'FAIL: partner gets proposals'; end if;
  if public.assign_menu('00000000-0000-0000-0000-0000000052a2', null) <> '[]'::jsonb then raise exception 'FAIL: partner gets assign_menu'; end if;
  perform pg_temp.rls_expect($q$select public.owner_unassign('00000000-0000-0000-0000-0000000052f1')$q$, 'NOT_ALLOWED');
  perform pg_temp.rls_expect($q$select public.booking_proposal_finalize('00000000-0000-0000-0000-000000000000', current_date, null, 2, '', '', '{}', 0)$q$, 'OWNER_ONLY');
end $$;
reset role;
update public.settings set partner_money = false where id = 1;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
begin
  perform pg_temp.rls_expect($q$select public.remote_run('scan')$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select * from public.remote_runs$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select * from public.booking_proposals$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.remote_state()$q$, 'permission denied');
end $$;
reset role;

-- 54. Agent feed, remote control v2, auto-book (0054).
-- agent_reports is Zuhayr's only. agent_feed_import is server only: checked and capped, upsert
-- on ref, unknown agents added and flagged new, tasks open, bookings go to booking_proposals and
-- a CONFIRMED one for a known client with no shoot that day is auto-booked (REQUEST and a
-- duplicate are not), Undo works. Remote v2 actions are owner only. Dates are 54+ days out, so
-- no check depends on the time of day.
update public.settings set auto_book = true where id = 1;
insert into public.clients (id, name) values
  ('00000000-0000-0000-0000-00000054c11a', 'Rlsfiftyfour Gamma'),
  ('00000000-0000-0000-0000-00000054c11b', 'Rlsfiftyfourd Delta'),
  ('00000000-0000-0000-0000-00000054c11c', 'Rlsfiftyfourr Request')
on conflict (id) do nothing;
insert into public.shoots (id, title, day, status) values
  ('00000000-0000-0000-0000-0000000054a1', 'Rlsfiftyfourd Delta shoot', public.central_today() + 54, 'scheduled')
on conflict (id) do nothing;
delete from public.remote_runs where action in ('dealclock', 'agent', 'tell') and started_at > now() - interval '3 minutes';

do $$
declare
  j jsonb;
  aid uuid;
begin
  if has_function_privilege('authenticated', 'public.agent_feed_import(jsonb)', 'execute')
     or has_function_privilege('anon', 'public.agent_feed_import(jsonb)', 'execute')
     or has_function_privilege('authenticated', 'public.auto_book_run()', 'execute')
     or has_function_privilege('authenticated', 'public.sales_cancel_todo()', 'execute') then
    raise exception 'FAIL: the app can run a server-only agent feed function'; end if;
  j := public.agent_feed_import(jsonb_build_array(
    jsonb_build_object('v', 1, 'agent', 'Researcher', 'kind', 'status', 'title', 'RLS54 status one', 'ref', 'rls54-status', '_file', 'a.json'),
    jsonb_build_object('v', 1, 'agent', 'Rls54 New Bot!!', 'kind', 'task', 'title', repeat('t', 500), 'link', 'http://not-https.example', 'ref', 'rls54-task'),
    jsonb_build_object('v', 2, 'agent', 'Researcher', 'kind', 'note', 'title', 'RLS54 wrong version'),
    jsonb_build_object('v', 1, 'agent', 'Researcher', 'kind', 'shout', 'title', 'RLS54 bad kind'),
    jsonb_build_object('v', 1, 'agent', '!!!', 'kind', 'note', 'title', 'RLS54 bad agent'),
    jsonb_build_object('v', 1, 'agent', 'Researcher', 'kind', 'lead', 'title', 'RLS54 lead', 'ref', 'rls54-lead',
                       'data', jsonb_build_object('notion_id', '0123ABCD-0123-0123-0123-0123456789ab')),
    jsonb_build_object('v', 1, 'agent', 'Researcher', 'kind', 'booking', 'title', 'RLS54 confirmed', 'ref', 'rls54-b1',
                       'data', jsonb_build_object('client', 'Rlsfiftyfour Gamma', 'date', (public.central_today() + 55)::text, 'time', '6 PM', 'confidence', 'CONFIRMED')),
    jsonb_build_object('v', 1, 'agent', 'Researcher', 'kind', 'booking', 'title', 'RLS54 request', 'ref', 'rls54-b2',
                       'data', jsonb_build_object('client', 'Rlsfiftyfourr Request', 'date', (public.central_today() + 56)::text, 'confidence', 'REQUEST')),
    jsonb_build_object('v', 1, 'agent', 'Researcher', 'kind', 'booking', 'title', 'RLS54 dup', 'ref', 'rls54-b3',
                       'data', jsonb_build_object('client', 'Rlsfiftyfourd Delta', 'date', (public.central_today() + 54)::text, 'time', '10 AM', 'confidence', 'CONFIRMED')),
    jsonb_build_object('v', 1, 'agent', 'Researcher', 'kind', 'booking', 'title', 'RLS54 stranger', 'ref', 'rls54-b4',
                       'data', jsonb_build_object('client', 'Zzrlsunknown Person', 'date', (public.central_today() + 57)::text, 'time', '1 PM', 'confidence', 'CONFIRMED'))));
  if (j ->> 'skipped')::int <> 3 then raise exception 'FAIL: agent_feed_import skipped % rows, wanted 3', j ->> 'skipped'; end if;
  if (j ->> 'added')::int <> 7 then raise exception 'FAIL: agent_feed_import added % rows, wanted 7', j ->> 'added'; end if;
  if not (j -> 'new_agents') ? 'Rls54 New Bot' then raise exception 'FAIL: unknown agent not added (%)', j -> 'new_agents'; end if;
  select id into aid from public.sales_agents where name = 'Rls54 New Bot' and active and is_new;
  if aid is null then raise exception 'FAIL: new agent not on and flagged new'; end if;
  if (select length(title) from public.agent_reports where ref = 'rls54-task') <> 200 then raise exception 'FAIL: title not capped at 200'; end if;
  if (select link from public.agent_reports where ref = 'rls54-task') is not null then raise exception 'FAIL: a non-https link was kept'; end if;
  if (select state from public.agent_reports where ref = 'rls54-task') <> 'open' then raise exception 'FAIL: task not open'; end if;
  if (select notion_id from public.agent_reports where ref = 'rls54-lead') is distinct from '0123abcd0123012301230123456789ab' then
    raise exception 'FAIL: lead notion_id not normalized'; end if;
  -- Re-send with the same ref: the same row, updated.
  j := public.agent_feed_import(jsonb_build_array(
    jsonb_build_object('v', 1, 'agent', 'researcher', 'kind', 'status', 'title', 'RLS54 status two', 'ref', 'rls54-status')));
  if (j ->> 'updated')::int <> 1 or (j ->> 'added')::int <> 0 then raise exception 'FAIL: re-send with a ref did not update (%)', j; end if;
  if (select count(*) from public.agent_reports where ref = 'rls54-status') <> 1
     or (select title from public.agent_reports where ref = 'rls54-status') <> 'RLS54 status two' then
    raise exception 'FAIL: upsert on ref'; end if;
  -- Auto-book: confirmed + known → added with a Finalize; request, duplicate and unknown wait.
  if (select status from public.booking_proposals where source = 'Agent' and client = 'Rlsfiftyfour Gamma') <> 'added'
     or not exists (select 1 from public.sales_finalizations f join public.booking_proposals p on p.finalization_id = f.id
                     where p.client = 'Rlsfiftyfour Gamma' and f.auto and f.start_time = '18:00' and f.price = 0) then
    raise exception 'FAIL: confirmed booking for a known client not auto-booked'; end if;
  if (select status from public.booking_proposals where client = 'Rlsfiftyfourr Request') <> 'open' then raise exception 'FAIL: a REQUEST was auto-booked'; end if;
  -- A client already on the schedule that day: no Finalize (the proposal itself is deduped too).
  if exists (select 1 from public.sales_finalizations where business = 'Rlsfiftyfourd Delta') then raise exception 'FAIL: a duplicate was auto-booked'; end if;
  -- The duplicate check inside auto_book_run (a proposal that got past the import's dedupe).
  insert into public.booking_proposals (source, source_id, client, day, start_time, confidence)
  values ('Agent', 'rls54-dup-direct', 'Rlsfiftyfourd Delta', public.central_today() + 54, '11 AM', 'CONFIRMED');
  perform public.auto_book_run();
  -- 0085: it is that Shoot, so the proposal is settled, not left grey.
  if (select status || '|' || shoot_id from public.booking_proposals where source_id = 'rls54-dup-direct') is distinct from 'booked|00000000-0000-0000-0000-0000000054a1'
     or exists (select 1 from public.sales_finalizations where business = 'Rlsfiftyfourd Delta') then
    raise exception 'FAIL: auto_book_run booked a client already on the schedule'; end if;
  if (select status from public.booking_proposals where client = 'Zzrlsunknown Person') <> 'open' then raise exception 'FAIL: an unknown client was auto-booked'; end if;
  if (select proposal_id from public.agent_reports where ref = 'rls54-b1') is null then raise exception 'FAIL: booking report not linked to its proposal'; end if;
  -- The scanner path: a Messages REQUEST, then CONFIRMED for the same client and day (another message) → booked.
  perform public.booking_proposals_import(jsonb_build_array(jsonb_build_object('source', 'Messages', 'id', 'rls54-m1', 'who', 'Rlsfiftyfourr Request',
    'said', 'can we do it', 'date', (public.central_today() + 58)::text, 'confidence', 'REQUEST')));
  if (select status from public.booking_proposals where source_id = 'rls54-m1') <> 'open' then raise exception 'FAIL: Messages REQUEST auto-booked'; end if;
  perform public.booking_proposals_import(jsonb_build_array(jsonb_build_object('source', 'Messages', 'id', 'rls54-m2', 'who', 'Rlsfiftyfourr Request',
    'said', 'confirmed see you then', 'date', (public.central_today() + 58)::text, 'time', '3:30 pm', 'confidence', 'CONFIRMED')));
  if (select status from public.booking_proposals where source_id = 'rls54-m1') <> 'added' then raise exception 'FAIL: confirm did not upgrade the open request'; end if;
  -- Off switch: nothing more is auto-booked.
  update public.settings set auto_book = false where id = 1;
  perform public.agent_feed_import(jsonb_build_array(jsonb_build_object('v', 1, 'agent', 'Researcher', 'kind', 'booking', 'title', 'RLS54 off', 'ref', 'rls54-b5',
    'data', jsonb_build_object('client', 'Rlsfiftyfour Gamma', 'date', (public.central_today() + 59)::text, 'time', '9 AM', 'confidence', 'CONFIRMED'))));
  if (select status from public.booking_proposals where client = 'Rlsfiftyfour Gamma' and day = public.central_today() + 59) <> 'open' then
    raise exception 'FAIL: auto-book ran with the switch off'; end if;
  update public.settings set auto_book = true where id = 1;
end $$;

set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
declare
  j jsonb;
  pid uuid;
  r uuid;
  aid uuid := (select id from public.sales_agents where name = 'Rls54 New Bot');
begin
  if not exists (select 1 from public.agent_reports where ref = 'rls54-task') then raise exception 'FAIL: owner cannot read agent_reports'; end if;
  j := public.agent_feed(null, 'task', 50);
  if not exists (select 1 from jsonb_array_elements(j -> 'reports') e where e ->> 'ref' = 'rls54-task') then raise exception 'FAIL: agent_feed misses the task'; end if;
  if not exists (select 1 from jsonb_array_elements(j -> 'agents') e where e ->> 'name' = 'Researcher' and e ->> 'health' = 'ok'
                   and e ->> 'last_status' = 'RLS54 status two') then raise exception 'FAIL: agent health / last status'; end if;
  j := public.feed_needs();
  if not exists (select 1 from jsonb_array_elements(j) e where e ->> 'type' = 'task') then raise exception 'FAIL: feed_needs misses the task'; end if;
  if not exists (select 1 from jsonb_array_elements(j) e where e ->> 'title' = 'New agent: Rls54 New Bot') then raise exception 'FAIL: feed_needs misses the new agent'; end if;
  select id into pid from public.booking_proposals where source = 'Agent' and client = 'Rlsfiftyfour Gamma' and status = 'added';
  if not exists (select 1 from jsonb_array_elements(j) e where e ->> 'type' = 'auto' and e ->> 'id' = pid::text) then raise exception 'FAIL: feed_needs misses the auto-booked row'; end if;
  -- Undo: the queued Finalize goes, the proposal waits for Zuhayr and is never auto-booked again.
  if public.auto_book_undo(pid) <> 'removed' then raise exception 'FAIL: undo of a queued finalize'; end if;
  if (select status from public.booking_proposals where id = pid) <> 'open' or (select auto_undone_at from public.booking_proposals where id = pid) is null then
    raise exception 'FAIL: undo did not reopen the proposal'; end if;
  perform pg_temp.rls_expect(format('select public.auto_book_undo(%L)', pid), 'NOT_FOUND');
  perform public.agent_report_set((select id from public.agent_reports where ref = 'rls54-task'), 'done');
  perform public.agent_new_ok(aid, false);
  if (select active or is_new from public.sales_agents where id = aid) then raise exception 'FAIL: agent_new_ok turn off'; end if;
  j := public.feed_needs();
  if exists (select 1 from jsonb_array_elements(j) e where e ->> 'type' in ('task', 'agent') and (e ->> 'title' like 'New agent: Rls54%' or e ->> 'title' like 'ttt%')) then
    raise exception 'FAIL: done task / handled agent still in Needs you'; end if;
  -- Remote v2.
  r := public.remote_agent((select id from public.sales_agents where name = 'Researcher'), null);
  if (select result from public.remote_runs where id = r) <> 'Queued for Researcher''s next run.' then raise exception 'FAIL: run agent result line'; end if;
  perform pg_temp.rls_expect(format('select public.remote_agent(%L)', (select id from public.sales_agents where name = 'Researcher')), 'TOO_SOON');
  perform pg_temp.rls_expect('select public.remote_agent(null, null)', 'EMPTY');
  r := public.remote_run('dealclock');
  if (select status from public.remote_runs where id = r) <> 'ok' then raise exception 'FAIL: dealclock run'; end if;
  if public.leads_fresh() is null then raise exception 'FAIL: owner gets no leads_fresh'; end if;
  j := public.remote_panel();
  if j is null or j -> 'counts' is null or j -> 'jobs' is null or not (j ? 'auto_book') or jsonb_array_length(j -> 'log') = 0 then
    raise exception 'FAIL: remote_panel shape'; end if;
  perform public.cc_auto_book_set(false);
  if (select auto_book from public.settings where id = 1) then raise exception 'FAIL: auto-book switch'; end if;
  perform public.cc_auto_book_set(true);
end $$;
reset role;

-- Crew and partner (money on): nothing.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
begin
  if exists (select 1 from public.agent_reports) then raise exception 'FAIL: crew reads agent_reports'; end if;
  if public.agent_feed() is not null then raise exception 'FAIL: crew gets agent_feed'; end if;
  if public.feed_needs() <> '[]'::jsonb then raise exception 'FAIL: crew gets feed_needs'; end if;
  if public.remote_panel() is not null then raise exception 'FAIL: crew gets remote_panel'; end if;
  if public.leads_fresh() is not null then raise exception 'FAIL: crew gets leads_fresh'; end if;
  perform pg_temp.rls_expect($q$select public.remote_run('leads')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.remote_agent(null, 'hi')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.cc_auto_book_set(false)$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.auto_book_undo('00000000-0000-0000-0000-000000000000')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.agent_report_set('00000000-0000-0000-0000-000000000000', 'done')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.agent_new_ok('00000000-0000-0000-0000-000000000000', true)$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.agent_feed_import('[]'::jsonb)$q$, 'permission denied');
  perform pg_temp.rls_expect($q$insert into public.agent_reports (agent_id, kind, title, src_key) select id, 'note', 'x', 'x' from public.sales_agents limit 1$q$, 'permission denied');
end $$;
reset role;
update public.settings set partner_money = true where id = 1;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
begin
  if exists (select 1 from public.agent_reports) then raise exception 'FAIL: partner reads agent_reports'; end if;
  if public.agent_feed() is not null then raise exception 'FAIL: partner gets agent_feed'; end if;
  if public.feed_needs() <> '[]'::jsonb then raise exception 'FAIL: partner gets feed_needs'; end if;
  if public.remote_panel() is not null then raise exception 'FAIL: partner gets remote_panel'; end if;
  if public.leads_fresh() is not null then raise exception 'FAIL: partner gets leads_fresh'; end if;
  perform pg_temp.rls_expect($q$select public.remote_run('dealclock')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.remote_agent(null, 'hi')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.cc_auto_book_set(false)$q$, 'OWNER_ONLY');
end $$;
reset role;
update public.settings set partner_money = false where id = 1;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
begin
  perform pg_temp.rls_expect($q$select * from public.agent_reports$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.agent_feed()$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.remote_panel()$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.feed_needs()$q$, 'permission denied');
end $$;

-- 55. Auto-book knows a client only by the full name (0055).
reset role;
set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
insert into public.clients (id, name) values ('00000000-0000-0000-0000-00000055c11a', 'Rlsfiftyfive Bakery')
on conflict (id) do nothing;
do $$
begin
  if not public.ab_known_client('rlsfiftyfive  bakery!') then raise exception 'FAIL: full name with other case/spacing not known'; end if;
  if public.ab_known_client('Rlsfiftyfive Khan') then raise exception 'FAIL: same first word, other client, counted as known'; end if;
  if public.ab_known_client('Rlsfiftyfive') then raise exception 'FAIL: first word alone counted as known'; end if;
  if has_function_privilege('authenticated', 'public.ab_known_client(text)', 'execute') then raise exception 'FAIL: app can call ab_known_client'; end if;
end $$;

-- 58. Auto-book fills price, deposit, lead and length from what Slate knows (0058).
reset role;
set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
insert into public.clients (id, name) values ('00000000-0000-0000-0000-00000058c11a', 'Rlsfiftyeight Studio')
on conflict (id) do nothing;
insert into public.leads_mirror (notion_id, business, job_value, deal_stage) values ('rls-58-lead', 'Rlsfiftyeight Studio', 800, 'Yes')
on conflict (notion_id) do update set job_value = excluded.job_value;
update public.settings set auto_book = true where id = 1;
do $$
declare f record;
begin
  perform public.booking_proposals_import(jsonb_build_array(
    jsonb_build_object('source', 'Messages', 'who', 'Rls58', 'client', 'Rlsfiftyeight Studio', 'type', 'Event video',
                       'date', (public.central_today() + 58)::text, 'time', '5 PM', 'confidence', 'CONFIRMED')));
  perform public.auto_book_run();
  select * into f from public.sales_finalizations where business = 'Rlsfiftyeight Studio' and auto order by created_at desc limit 1;
  if f.id is null then raise exception 'FAIL: 58 not auto-booked'; end if;
  if f.lead_notion_id is distinct from 'rls-58-lead' then raise exception 'FAIL: 58 lead not linked'; end if;
  if f.price <> 800 or f.deposit <> 400 then raise exception 'FAIL: 58 price/deposit % / %', f.price, f.deposit; end if;
  if f.hours <> 4 then raise exception 'FAIL: 58 event length %', f.hours; end if;
end $$;

reset role;

-- 56. AI duties moved to code (0056). New tables owner-only (crew, partner with money on, anon:
-- nothing). S1 Pay status moves are queued once and only written while the Lead still shows
-- the status we expect. S2 Nurture / Lost: owner only, closes the reminder, no new stalled flag
-- for 14 days. S3 intake: email beats phone beats name, once per intake, no client messages.
-- S4 follow-ups by agent. S5 status rows move last_report_at. S7 one reminder per open ticket,
-- 8 AM–9 PM, only to Zuhayr, closes itself once taken; the deal clock leaves it alone.
-- Fixed rows only; every time is passed in, so this is safe at any hour.
reset role;
update public.autopilot_jobs set enabled = true
 where key in ('deal_clock', 'pay_status', 'stalled_writes', 'intake_match', 'followup_list', 'team_last_log', 'ticket_escalation');
insert into public.leads_mirror (notion_id, business, stage, status, warm, job_value, collected, url, deal_stage, deal_date,
                                 pay_status, pay_due, next_follow_up, owner_chat, email_key, phone_key, edited_at) values
  ('rls-56-bal',   'RLS56 Balance Co',  10, 'Won', false, 1000, 300, 'https://www.notion.so/rls56a', 'Booked',   public.central_today() - 2, 'Deposit paid', public.central_today() - 20, null, null, null, null, now()),
  ('rls-56-dep',   'RLS56 Deposit Co',  10, 'Won', false, 800,  0,   'https://www.notion.so/rls56b', 'Approved', public.central_today() + 9, 'Deposit due',  public.central_today() - 1,  null, null, null, null, now()),
  ('rls-56-old',   'RLS56 OldDue Co',   10, 'Won', false, 800,  300, 'https://www.notion.so/rls56c', 'Booked',   public.central_today() - 2, 'Balance due',  public.central_today() - 20, null, null, null, null, now()),
  ('rls-56-stall', 'RLS56 Stall Co',     8, 'Proposal sent', false, 500, 0, 'https://www.notion.so/rls56d', 'Quoted', null, null, null, null, null, null, null, now() - interval '10 days'),
  ('rls-56-fu',    'RLS56 Follow Co',    6, 'Contacted', true, null, null, 'https://www.notion.so/rls56e', null, null, null, null, public.central_today() - 1, 'Email Manager', null, null, now()),
  ('rls-56-mail',  'RLS56 Mail Lead',    6, 'Contacted', true, null, null, 'https://www.notion.so/rls56f', null, null, null, null, null, null, public.ab_email_key(' Owner@RLS56.test'), null, now()),
  ('rls-56-phone', 'RLS56 Phone Lead',   6, 'Contacted', true, null, null, 'https://www.notion.so/rls56g', null, null, null, null, null, null, null, public.ab_phone_key('+1 (214) 555-0156'), now()),
  ('rls-56-name',  'RLS56 Name Bakery',  6, 'Contacted', true, null, null, 'https://www.notion.so/rls56h', null, null, null, null, null, null, null, null, now());
insert into public.booking_intake (notion_id, client, business, status, submitted_at) values
  ('rls-56-in-mail',  'Amy',  'RLS56 Name Bakery', 'New', '2000-01-01'),   -- email AND name match: email wins
  ('rls-56-in-phone', 'Bo',   'Somebody Else',     'New', '2000-01-01'),
  ('rls-56-in-name',  'Cy',   'rls56 name-bakery', 'New', '2000-01-01'),
  ('rls-56-in-none',  'Di',   'Nobody Known',      'New', '2000-01-01'),
  ('rls-56-in-done',  'Ed',   'RLS56 Name Bakery', 'Reviewed', '2000-01-01');
insert into public.booking_intake_private (notion_id, email, phone) values
  ('rls-56-in-mail',  'owner@rls56.test', '972 555 0100'),
  ('rls-56-in-phone', 'other@rls56.test', '214-555-0156'),
  ('rls-56-in-name',  null, null),
  ('rls-56-in-none',  'x@rls56.test', '469 555 0199');
insert into public.shoots (id, title, day, start_time, status) values
  ('00000000-0000-0000-0000-00000056a5a1', 'RLS56 soon shoot', public.central_today() + 2, '6 PM', 'scheduled'),
  ('00000000-0000-0000-0000-00000056a5a2', 'RLS56 far shoot',  public.central_today() + 20, '6 PM', 'scheduled');
insert into public.tickets (id, shoot_id, part, title, status, is_test, created_at) values
  ('00000000-0000-0000-0000-00000056f001', '00000000-0000-0000-0000-00000056a5a1', 'shoot', 'RLS56 soon', 'open', false, now()),
  ('00000000-0000-0000-0000-00000056f002', '00000000-0000-0000-0000-00000056a5a2', 'shoot', 'RLS56 old',  'open', false, now() - interval '3 days'),
  ('00000000-0000-0000-0000-00000056f003', '00000000-0000-0000-0000-00000056a5a2', 'shoot', 'RLS56 new',  'open', false, now());

set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
do $$
declare
  ten timestamptz := (public.central_today()::timestamp + interval '10 hours') at time zone 'America/Chicago';
  six timestamptz := (public.central_today()::timestamp + interval '6 hours') at time zone 'America/Chicago';
  n int;
  wid uuid;
  j jsonb;
begin
  -- Contact keys: the same vectors as _shared/ai_jobs_text_test.ts.
  if public.ab_email_key(' Owner@RLS56.test ') <> 'b80f16f5466ff808f2038fd254fc1a5432a49e26f10f04a5b592e14189d7c74c'
     or public.ab_phone_key('+1 (214) 555-0156') <> 'c52ef61da8ecf7fb319741cb4fd815ee605996c196d3c0f847dff9128b82f8dd'
     or public.ab_phone_key('555-0156') is not null or public.ab_email_key('nope') is not null then raise exception 'FAIL: contact keys'; end if;
  -- S1: what moves, queued once, written only while Notion still shows the old status.
  if not exists (select 1 from public.pay_status_due(ten) where lead_id = 'rls-56-bal' and to_status = 'Balance due') then raise exception 'FAIL: no Balance due'; end if;
  if not exists (select 1 from public.pay_status_due(ten) where lead_id = 'rls-56-dep' and to_status = 'Deposit overdue') then raise exception 'FAIL: no Deposit overdue'; end if;
  if exists (select 1 from public.pay_status_due(ten) where lead_id = 'rls-56-old') then raise exception 'FAIL: balance overdue from the deposit''s old date'; end if;
  perform public.pay_status_queue(ten);
  n := (select count(*) from public.lead_writes where lead_id like 'rls-56-%');
  if n <> 2 then raise exception 'FAIL: pay status queue count %', n; end if;
  perform public.pay_status_queue(ten + interval '5 minutes');
  if (select count(*) from public.lead_writes where lead_id like 'rls-56-%') <> n then raise exception 'FAIL: pay status queued twice'; end if;
  select id into wid from public.lead_writes_to_write('{pay_status}') where lead_id = 'rls-56-bal';
  if wid is null then raise exception 'FAIL: pay write not listed'; end if;
  if exists (select 1 from public.lead_writes_to_write('{nurture,lost}') where lead_id = 'rls-56-bal') then raise exception 'FAIL: kinds filter'; end if;
  perform public.lead_write_done(wid, 'Notion 500');
  if (select notion_tries from public.lead_writes where id = wid) <> 1 then raise exception 'FAIL: try not counted'; end if;
  perform public.lead_write_done(wid);
  if (select pay_status from public.leads_mirror where notion_id = 'rls-56-bal') <> 'Balance due' then raise exception 'FAIL: mirror not moved'; end if;
  if exists (select 1 from public.lead_writes_to_write('{pay_status}') where id = wid) then raise exception 'FAIL: written twice'; end if;
  -- Someone paid in Notion first: the queued write is set aside, never sent.
  update public.leads_mirror set pay_status = 'Deposit paid' where notion_id = 'rls-56-dep';
  if exists (select 1 from public.lead_writes_to_write('{pay_status}') where lead_id = 'rls-56-dep') then raise exception 'FAIL: wrote over a changed lead'; end if;
  if (select skipped from public.lead_writes where lead_id = 'rls-56-dep') is null then raise exception 'FAIL: changed lead not set aside'; end if;
end $$;
do $$
declare
  ten timestamptz := (public.central_today()::timestamp + interval '10 hours') at time zone 'America/Chicago';
  six timestamptz := (public.central_today()::timestamp + interval '6 hours') at time zone 'America/Chicago';
  n int;
  r uuid;
begin
  -- Switch off = nothing queued.
  update public.autopilot_jobs set enabled = false where key = 'pay_status';
  update public.leads_mirror set pay_status = 'Deposit due', pay_due = public.central_today() - 2 where notion_id = 'rls-56-old';
  if public.pay_status_queue(ten) <> 0 then raise exception 'FAIL: pay status ran while off'; end if;
  update public.autopilot_jobs set enabled = true where key = 'pay_status';

  -- S7: nothing before 8 AM; at 10 AM the soon and the old ticket, not the new far one.
  if public.ticket_escalate(six) <> 0 or exists (select 1 from public.deal_reminders where kind = 'ticket_open'
       and lead_id like '00000000-0000-0000-0000-00000056f%') then raise exception 'FAIL: ticket reminder before 8 AM'; end if;
  perform public.ticket_escalate(ten);
  if not exists (select 1 from public.deal_reminders where kind = 'ticket_open' and lead_id = '00000000-0000-0000-0000-00000056f001' and done_at is null)
     then raise exception 'FAIL: no reminder 72 h before the shoot'; end if;
  if not exists (select 1 from public.deal_reminders where kind = 'ticket_open' and lead_id = '00000000-0000-0000-0000-00000056f002' and done_at is null)
     then raise exception 'FAIL: no reminder 48 h after posting'; end if;
  if exists (select 1 from public.deal_reminders where kind = 'ticket_open' and lead_id = '00000000-0000-0000-0000-00000056f003')
     then raise exception 'FAIL: reminder for a fresh ticket'; end if;
  if not exists (select 1 from public.notifications where person_id = public.ap_owner() and kind = 'deal'
                   and ref = 'ticketopen:' || to_char(ten, 'YYYY-MM-DD HH24')) then raise exception 'FAIL: no ticket push to Zuhayr'; end if;
  if exists (select 1 from public.notifications x join public.people p on p.id = x.person_id
              where x.kind = 'deal' and p.role <> 'owner') then raise exception 'FAIL: a ticket reminder went to someone other than Zuhayr'; end if;
  perform public.ticket_escalate(ten + interval '1 hour');
  perform public.deal_clock(ten + interval '1 hour');
  if (select count(*) from public.deal_reminders where kind = 'ticket_open' and lead_id like '00000000-0000-0000-0000-00000056f%') <> 2
     then raise exception 'FAIL: ticket reminder not once per ticket'; end if;
  if exists (select 1 from public.deal_reminders where kind = 'ticket_open' and lead_id like '00000000-0000-0000-0000-00000056f%' and done_at is not null)
     then raise exception 'FAIL: the deal clock closed a ticket reminder'; end if;
  -- Taken → closes itself; given back later → still once.
  update public.tickets set status = 'grabbed', person_id = '00000000-0000-0000-0000-0000000000c1' where id = '00000000-0000-0000-0000-00000056f001';
  perform public.ticket_escalate(ten + interval '2 hours');
  if not exists (select 1 from public.deal_reminders where lead_id = '00000000-0000-0000-0000-00000056f001' and done_how = 'auto')
     then raise exception 'FAIL: taken ticket reminder still open'; end if;
  update public.tickets set status = 'open', person_id = null where id = '00000000-0000-0000-0000-00000056f001';
  perform public.ticket_escalate(ten + interval '3 hours');
  if (select count(*) from public.deal_reminders where lead_id = '00000000-0000-0000-0000-00000056f001') <> 1 then raise exception 'FAIL: ticket reminded twice'; end if;

  -- S3: email first, then phone, then the full name; once; nothing sent to anyone.
  n := (select count(*) from public.notifications);
  perform public.intake_match_run();
  if (select lead_id || '/' || how from public.intake_matches where intake_id = 'rls-56-in-mail') <> 'rls-56-mail/email' then raise exception 'FAIL: email match first'; end if;
  if (select lead_id || '/' || how from public.intake_matches where intake_id = 'rls-56-in-phone') <> 'rls-56-phone/phone' then raise exception 'FAIL: phone match'; end if;
  if (select lead_id || '/' || how from public.intake_matches where intake_id = 'rls-56-in-name') <> 'rls-56-name/name' then raise exception 'FAIL: full name match'; end if;
  if (select lead_id from public.intake_matches where intake_id = 'rls-56-in-none') is not null then raise exception 'FAIL: matched an unknown intake'; end if;
  if exists (select 1 from public.intake_matches where intake_id = 'rls-56-in-done') then raise exception 'FAIL: matched an intake that isn''t New'; end if;
  if (select title from public.desk_items where intake_id = 'rls-56-in-mail') <> 'Intake matched: RLS56 Name Bakery' then raise exception 'FAIL: matched desk item'; end if;
  if (select title from public.desk_items where intake_id = 'rls-56-in-none') <> 'New intake: Nobody Known' then raise exception 'FAIL: new intake desk item'; end if;
  perform public.intake_match_run();
  if (select count(*) from public.desk_items where intake_id like 'rls-56-in-%') <> 4 then raise exception 'FAIL: intake items not once'; end if;
  if (select count(*) from public.notifications) <> n then raise exception 'FAIL: the intake matcher sent a message'; end if;
  if exists (select 1 from public.agent_commands c where c.body ~ 'RLS56') then raise exception 'FAIL: the intake matcher told an agent'; end if;
  if not exists (select 1 from public.intake_matches_to_write() where intake_id = 'rls-56-in-mail') then raise exception 'FAIL: match not listed to write'; end if;
  if exists (select 1 from public.intake_matches_to_write() where intake_id = 'rls-56-in-none') then raise exception 'FAIL: unmatched intake listed to write'; end if;
  perform public.intake_match_written('rls-56-in-mail');
  if (select status from public.booking_intake where notion_id = 'rls-56-in-mail') <> 'Reviewed' then raise exception 'FAIL: intake not Reviewed'; end if;
  if exists (select 1 from public.intake_matches_to_write() where intake_id = 'rls-56-in-mail') then raise exception 'FAIL: intake written twice'; end if;

  -- S4: due follow-ups with the agent from Owner chat.
  if (select agent from public.followups_due(ten) where lead_id = 'rls-56-fu') <> 'Email Manager' then raise exception 'FAIL: follow-up agent'; end if;
  if exists (select 1 from public.followups_due(ten) where lead_id = 'rls-56-mail') then raise exception 'FAIL: lead with no follow-up listed'; end if;

  -- S5: a status row moves the agent's last report time.
  perform public.agent_feed_import(jsonb_build_array(jsonb_build_object('v', 1, 'agent', 'Email Manager', 'kind', 'status',
    'title', 'Last log 9:10 AM', 'ref', 'lastlog:rls56', 'at', '2026-01-02T15:10:00Z')));
  if (select last_report_at from public.sales_agents where name = 'Email Manager') < '2026-01-02T15:10:00Z'::timestamptz then
    raise exception 'FAIL: last_report_at not moved'; end if;

  -- S2 prep: the clock flags the stalled lead.
  perform public.deal_clock(ten);
  if not exists (select 1 from public.deal_reminders where lead_id = 'rls-56-stall' and kind = 'stalled' and done_at is null) then
    raise exception 'FAIL: no stalled reminder'; end if;
  select id into r from public.deal_reminders where lead_id = 'rls-56-stall' and kind = 'stalled';
  perform pg_temp.rls_expect(format($q$select public.cc_stalled_decide(%L, 'nurture')$q$, r), 'OWNER_ONLY');
  if public.sales_due() is not null or public.autopilot_more() is not null then raise exception 'FAIL: owner reads answer the service role'; end if;
end $$;
reset role;

-- Owner: Nurture 14 days, the desk, the extras.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
declare r uuid; j jsonb; i uuid;
begin
  select id into r from public.deal_reminders where lead_id = 'rls-56-stall' and kind = 'stalled';
  j := public.autopilot_more();
  if j is null or not exists (select 1 from jsonb_array_elements(j -> 'refs') x where x ->> 'id' = r::text and x ->> 'deal_stage' = 'Quoted')
     then raise exception 'FAIL: autopilot_more refs'; end if;
  if not exists (select 1 from jsonb_array_elements(j -> 'refs') x where x ->> 'ticket_id' = '00000000-0000-0000-0000-00000056f002'
                   and x ->> 'shoot_id' = '00000000-0000-0000-0000-00000056a5a2') then raise exception 'FAIL: ticket reminder refs'; end if;
  perform pg_temp.rls_expect(format($q$select public.cc_stalled_decide(%L, 'maybe')$q$, r), 'BAD_CHOICE');
  perform public.cc_stalled_decide(r, 'nurture');
  if (select done_how from public.deal_reminders where id = r) <> 'owner' then raise exception 'FAIL: stalled reminder not closed'; end if;
  if (select set_follow_up from public.lead_writes where once_key = 'stalled:' || r) <> public.central_today() + 14 then raise exception 'FAIL: nurture follow-up date'; end if;
  if (select expect_value from public.lead_writes where once_key = 'stalled:' || r) <> 'Quoted' then raise exception 'FAIL: nurture expected stage'; end if;
  perform pg_temp.rls_expect(format($q$select public.cc_stalled_decide(%L, 'lost')$q$, r), 'ALREADY');
  j := public.sales_due();
  if j is null or not exists (select 1 from jsonb_array_elements(j -> 'followups') x where x ->> 'lead_id' = 'rls-56-fu' and x ->> 'agent' = 'Email Manager')
     then raise exception 'FAIL: sales_due follow-ups'; end if;
  if j::text ~ '"job_value"|"collected"' then raise exception 'FAIL: sales_due carries money'; end if;
  select (x ->> 'id')::uuid into i from jsonb_array_elements(j -> 'items') x where x ->> 'title' = 'New intake: Nobody Known';
  if i is null then raise exception 'FAIL: sales_due items'; end if;
  perform public.cc_desk_item_done(i);
  if (select done_at from public.desk_items where id = i) is null then raise exception 'FAIL: desk item done'; end if;
  perform pg_temp.rls_expect($q$select public.intake_match_run()$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.ticket_escalate()$q$, 'permission denied');
end $$;
reset role;

-- Nurtured: the clock doesn't flag the same lead again (new edit date, same old stall).
set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
do $$
declare ten timestamptz := (public.central_today()::timestamp + interval '10 hours') at time zone 'America/Chicago';
begin
  update public.leads_mirror set edited_at = now() - interval '9 days' where notion_id = 'rls-56-stall';
  perform public.deal_clock(ten + interval '4 hours');
  if exists (select 1 from public.deal_reminders where lead_id = 'rls-56-stall' and kind = 'stalled' and done_at is null) then
    raise exception 'FAIL: nurtured lead flagged stalled again'; end if;
end $$;
reset role;

-- Crew A, then the partner (partner_money off and on), then anon: nothing.
create or replace function pg_temp.rls56_none(who text) returns void language plpgsql as $f$
begin
  if exists (select 1 from public.lead_writes) or exists (select 1 from public.intake_matches) or exists (select 1 from public.desk_items)
     then raise exception 'FAIL: % reads a 0056 table', who; end if;
  if public.sales_due() is not null or public.autopilot_more() is not null then raise exception 'FAIL: % gets a 0056 read', who; end if;
  perform pg_temp.rls_expect($q$select public.cc_stalled_decide('00000000-0000-0000-0000-000000000000', 'lost')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.cc_desk_item_done('00000000-0000-0000-0000-000000000000')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select * from public.pay_status_due()$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.pay_status_queue()$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select * from public.lead_writes_to_write('{pay_status}')$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select * from public.followups_due()$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select * from public.intake_matches_to_write()$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.ab_email_key('a@b.c')$q$, 'permission denied');
  perform pg_temp.rls_expect($q$insert into public.desk_items (kind, title) values ('intake_new', 'x')$q$, 'permission denied');
  perform pg_temp.rls_expect($q$update public.lead_writes set skipped = 'x'$q$, 'permission denied');
end $f$;
grant execute on function pg_temp.rls56_none(text) to authenticated, anon;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
select pg_temp.rls56_none('crew');
reset role;
update public.settings set partner_money = true where id = 1;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
select pg_temp.rls56_none('partner with partner_money');
reset role;
update public.settings set partner_money = false where id = 1;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
begin
  perform pg_temp.rls_expect($q$select * from public.lead_writes$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.sales_due()$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.autopilot_more()$q$, 'permission denied');
end $$;
reset role;

-- 57. Pipeline (0057): one board from research to paid. Owner sees everything; the partner
-- sees the board without money (no amounts, no pay status, money reasons hidden) unless
-- partner_money; crew and anon never. Stuck reasons: reply waiting on us, raw not uploaded,
-- balance overdue, no crew for tomorrow, edit late. Dates are whole days away, so no check
-- depends on the time of day.
insert into public.sales_agents (id, name, kind, owner_chat_match, sort)
values ('00000000-0000-0000-0000-00000057a6e1', 'Rls57 Agent', 'sales', '{rls57chat}', 1)
on conflict (id) do nothing;
insert into public.leads_mirror (notion_id, business, stage, status, warm, owner_chat, edited_at, next_follow_up)
values ('57000000-0000-0000-0000-00000000000a', 'Rls57 Alpha', 6, 'Replied', true, 'rls57chat', now() - interval '8 days', null);  -- F61: stuck after 7 quiet days
insert into public.leads_mirror (notion_id, business, stage, status, deal_stage, job_value, deposit, collected, pay_status, edited_at)
values ('57000000-0000-0000-0000-00000000000b', 'Rls57 Beta', 11, 'Won', 'Booked', 1500, 500, 500, 'Deposit paid', now() - interval '4 days'),
       ('57000000-0000-0000-0000-00000000000c', 'Rls57 Gamma', 11, 'Won', 'Delivered', 2000, 500, 500, 'Balance overdue', now() - interval '6 days');
update public.leads_mirror set pay_due = public.central_today() - 5 where notion_id = '57000000-0000-0000-0000-00000000000c';
insert into public.deal_reminders (lead_id, kind, ref_day, deal, title)
values ('57000000-0000-0000-0000-00000000000c', 'balance_late', public.central_today() - 5, 'Rls57 Gamma', 'Balance overdue: Rls57 Gamma $1,500 (due soon)')
on conflict do nothing;
insert into public.clients (id, name) values
  ('00000000-0000-0000-0000-00000057c11b', 'Rls57 Beta'), ('00000000-0000-0000-0000-00000057c11d', 'Rls57 Retainer')
on conflict (id) do nothing;
insert into public.shoots (id, client_id, title, day, status) values
  ('00000000-0000-0000-0000-0000000057b0', '00000000-0000-0000-0000-00000057c11b', 'Rls57 Beta shoot', public.central_today() - 3, 'done'),
  ('00000000-0000-0000-0000-0000000057d0', '00000000-0000-0000-0000-00000057c11d', 'Rls57 Retainer weekly', public.central_today() + 1, 'scheduled'),
  ('00000000-0000-0000-0000-0000000057e0', '00000000-0000-0000-0000-00000057c11d', 'Rls57 Retainer old', public.central_today() - 10, 'done');
insert into public.shoot_leads (shoot_id, lead_notion_id) values ('00000000-0000-0000-0000-0000000057b0', '57000000-0000-0000-0000-00000000000b');
insert into public.tickets (id, shoot_id, part, title, status, person_id, due, uploaded_at) values
  ('00000000-0000-0000-0000-0000000057b1', '00000000-0000-0000-0000-0000000057b0', 'shoot', 'Rls57 Beta shoot', 'grabbed', '00000000-0000-0000-0000-0000000000c1', null, null),
  ('00000000-0000-0000-0000-0000000057b2', '00000000-0000-0000-0000-0000000057b0', 'edit', 'Rls57 Beta edit', 'open', null, public.central_today() + 4, null),
  ('00000000-0000-0000-0000-0000000057d1', '00000000-0000-0000-0000-0000000057d0', 'shoot', 'Rls57 Retainer weekly', 'open', null, null, null),
  ('00000000-0000-0000-0000-0000000057e1', '00000000-0000-0000-0000-0000000057e0', 'shoot', 'Rls57 Retainer old', 'done', '00000000-0000-0000-0000-0000000000c1', null, now() - interval '9 days'),
  ('00000000-0000-0000-0000-0000000057e2', '00000000-0000-0000-0000-0000000057e0', 'edit', 'Rls57 Retainer old edit', 'in_progress', '00000000-0000-0000-0000-0000000000c2', public.central_today() - 2, null);
insert into public.agent_reports (agent_id, kind, title, src_key, data)
values ('00000000-0000-0000-0000-00000057a6e1', 'lead', 'Rls57 Lead Found', 'rls57-lead', '{"niche":"Dental","source":"Google Maps"}')
on conflict do nothing;

-- Prod has hundreds of real leads and the board shows the top 400 cards, so a test card can fall
-- below the cut on the full board. Look a card up stage by stage instead (rolled back anyway).
create or replace function pg_temp.pl_card(k text) returns jsonb language plpgsql as $f$
declare s int; c jsonb;
begin
  for s in 1..9 loop
    select e into c from jsonb_array_elements(public.pipeline_board(jsonb_build_object('stage', s::text)) -> 'cards') e where e ->> 'key' = k;
    if c is not null then return c; end if;
  end loop;
  return null;
end $f$;
do $$
declare
  b jsonb;
begin
  if has_function_privilege('authenticated', 'public.pipeline_rows(timestamptz)', 'execute')
     or has_function_privilege('authenticated', 'public.pl_stuck(timestamptz, boolean)', 'execute')
     or has_function_privilege('anon', 'public.pipeline_board(jsonb)', 'execute') then
    raise exception 'FAIL: the app can run a server-only pipeline function'; end if;
  b := public.ap_brief();
  if (b ->> 'stuck')::int < 5 or jsonb_array_length(b -> 'stuck_top') <> 3 then raise exception 'FAIL: brief stuck (%)', b -> 'stuck'; end if;
  if not exists (select 1 from public.modules where key = 'pipeline' and 'partner' = any (roles) and not ('crew' = any (roles))
                   and config -> 'primary' ->> 'owner' = '3') then raise exception 'FAIL: pipeline module row'; end if;
end $$;

set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
declare
  j jsonb;
  c jsonb;
  d jsonb;
  k text;
begin
  j := public.pipeline_board('{}');
  if not (j ->> 'money')::boolean or jsonb_array_length(j -> 'stages') <> 9 then raise exception 'FAIL: owner board shape'; end if;
  c := pg_temp.pl_card('l:5700000000000000000000000000000a');
  if c is null or (c ->> 'stage')::int <> 2 or c ->> 'sub' <> 'replied' or c ->> 'stuck' <> 'Reply waiting on us 8 days'
     or not (c ->> 'red')::boolean or c ->> 'who' <> 'Rls57 Agent' or c ->> 'act' <> 'queue' then raise exception 'FAIL: replied lead card %', c; end if;
  c := pg_temp.pl_card('l:5700000000000000000000000000000b');
  if c is null or (c ->> 'stage')::int <> 6 or c ->> 'stuck' <> 'Raw not uploaded' or c ->> 'act' <> 'nudge'
     or c ->> 'act_ticket' <> '00000000-0000-0000-0000-0000000057b1' or (c ->> 'value')::numeric <> 1500 or c ->> 'who' <> 'Test' then
    raise exception 'FAIL: raw not uploaded card %', c; end if;
  c := pg_temp.pl_card('l:5700000000000000000000000000000c');
  if c is null or (c ->> 'stage')::int <> 8 or c ->> 'stuck' <> 'Balance overdue' or c ->> 'act' <> 'notion' then raise exception 'FAIL: balance overdue card %', c; end if;
  c := pg_temp.pl_card('s:00000000-0000-0000-0000-0000000057d0');
  if c is null or (c ->> 'stage')::int <> 4 or c ->> 'stuck' <> 'No crew, shoot tomorrow' or c ->> 'act' <> 'assign'
     or c ->> 'client' <> 'Rls57 Retainer' then raise exception 'FAIL: no crew card %', c; end if;
  c := pg_temp.pl_card('s:00000000-0000-0000-0000-0000000057e0');
  if c is null or (c ->> 'stage')::int <> 7 or c ->> 'stuck' <> 'Edit late 2 days' or c ->> 'act_ticket' <> '00000000-0000-0000-0000-0000000057e2' then
    raise exception 'FAIL: edit late card %', c; end if;
  -- The board shows the top 400 cards; on prod (hundreds of real leads) a fresh researched lead can fall
  -- below that cut, so look it up with the stage + who filters instead of the full board.
  select e into c from jsonb_array_elements(public.pipeline_board(jsonb_build_object('stage', '1',
           'who', (select a.id::text from public.sales_agents a where a.name = 'Rls57 Agent' limit 1))) -> 'cards') e
   where e ->> 'client' = 'Rls57 Lead Found';
  if c is null or (c ->> 'stage')::int <> 1 or c ->> 'niche' <> 'Dental' or c ->> 'agent' <> 'Rls57 Agent' then raise exception 'FAIL: researched card %', c; end if;
  -- Stuck float to the top.
  if exists (select 1 from jsonb_array_elements(j -> 'cards') with ordinality a(e, i), jsonb_array_elements(j -> 'cards') with ordinality b(f, n)
              where a.i < b.n and (a.e ->> 'score')::int < (b.f ->> 'score')::int) then raise exception 'FAIL: cards not ordered stuck first'; end if;
  -- Filters.
  j := public.pipeline_board('{"stuck":true}');
  if exists (select 1 from jsonb_array_elements(j -> 'cards') e where e ->> 'stuck' is null) then raise exception 'FAIL: stuck filter'; end if;
  j := public.pipeline_board('{"stage":8}');
  if exists (select 1 from jsonb_array_elements(j -> 'cards') e where (e ->> 'stage')::int <> 8) then raise exception 'FAIL: stage filter'; end if;
  j := public.pipeline_board('{"who":"00000000-0000-0000-0000-0000000000c2"}');
  if not exists (select 1 from jsonb_array_elements(j -> 'cards') e where e ->> 'key' = 's:00000000-0000-0000-0000-0000000057e0')
     or exists (select 1 from jsonb_array_elements(j -> 'cards') e where e ->> 'key' = 's:00000000-0000-0000-0000-0000000057d0') then
    raise exception 'FAIL: who filter'; end if;
  j := public.pipeline_board('{"stage":"x","who":[1],"stuck":"maybe"}');
  if j is null then raise exception 'FAIL: a bad filter broke the board'; end if;
  -- One deal page.
  d := public.pipeline_deal('5700000000000000000000000000000b', null);
  if d is null or (d -> 'lead' ->> 'value')::numeric <> 1500 or jsonb_array_length(d -> 'shoots') <> 1
     or jsonb_array_length(d -> 'shoots' -> 0 -> 'tickets') <> 2 or d -> 'card' ->> 'stuck' <> 'Raw not uploaded' or d -> 'agents' is null then
    raise exception 'FAIL: owner deal page %', d; end if;
  d := public.pipeline_deal(null, '00000000-0000-0000-0000-0000000057d0');
  if d is null or jsonb_typeof(d -> 'lead') <> 'null' or d -> 'card' ->> 'stage' <> '4' then raise exception 'FAIL: shoot-only deal page %', d; end if;
  if public.pipeline_deal('nope', null) is not null then raise exception 'FAIL: unknown deal'; end if;
  -- Nudge: once per part per 6 hours.
  if public.pipeline_nudge('00000000-0000-0000-0000-0000000057b1') <> 'Test' then raise exception 'FAIL: nudge name'; end if;
  perform pg_temp.rls_expect($q$select public.pipeline_nudge('00000000-0000-0000-0000-0000000057b1')$q$, 'TOO_SOON');
  perform pg_temp.rls_expect($q$select public.pipeline_nudge('00000000-0000-0000-0000-0000000057d1')$q$, 'NOT_FOUND');
  j := public.pipeline_stuck();
  if (j ->> 'count')::int < 5 or jsonb_array_length(j -> 'top') <> 3 then raise exception 'FAIL: owner stuck %', j; end if;
end $$;
reset role;
do $$
begin
  if not exists (select 1 from public.notifications where person_id = '00000000-0000-0000-0000-0000000000c1' and kind = 'nudge'
                   and ref = 'pipe:00000000-0000-0000-0000-0000000057b1' and link = '?tab=jobs&ticket=00000000-0000-0000-0000-0000000057b1') then
    raise exception 'FAIL: nudge did not reach the crew member'; end if;
end $$;

-- Partner, money off: the board without money.
update public.settings set partner_money = false where id = 1;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
declare
  j jsonb;
  c jsonb;
  d jsonb;
begin
  j := public.pipeline_board('{}');
  if j is null or (j ->> 'money')::boolean then raise exception 'FAIL: partner board money flag'; end if;
  if exists (select 1 from jsonb_array_elements(j -> 'cards') e where e ->> 'value' is not null or e ->> 'stuck' like '%verdue%'
               or e ->> 'stuck' = 'Balance not paid' or e ->> 'what' like 'Collect%') then raise exception 'FAIL: partner sees money on a card'; end if;
  if exists (select 1 from jsonb_array_elements(j -> 'stages') e where e ->> 'value' is not null)
     or j -> 'month' ->> 'collected' is not null or j -> 'month' ->> 'booked_value' is not null then raise exception 'FAIL: partner sees money totals'; end if;
  c := pg_temp.pl_card('l:5700000000000000000000000000000c');
  if c is null or c ->> 'stuck' is not null or c ->> 'what' <> 'Close out with Zuhayr' or c ->> 'act' <> 'notion' then raise exception 'FAIL: partner balance card %', c; end if;
  c := pg_temp.pl_card('l:5700000000000000000000000000000b');
  if c ->> 'stuck' <> 'Raw not uploaded' then raise exception 'FAIL: partner misses a crew reason'; end if;
  d := public.pipeline_deal('57000000-0000-0000-0000-00000000000c', null);
  if d is null or d -> 'lead' ? 'value' or d -> 'lead' ? 'pay_status' or d -> 'lead' ->> 'notes' is not null
     or d -> 'card' ? 'value' or d -> 'card' ->> 'stuck' is not null or d -> 'agents' <> 'null'::jsonb
     or exists (select 1 from jsonb_array_elements(d -> 'reminders') e where e ->> 'title' like '%$%') then
    raise exception 'FAIL: partner deal page shows money %', d; end if;
  j := public.pipeline_stuck();
  if j is null or exists (select 1 from jsonb_array_elements(j -> 'top') e where e ->> 'reason' like '%verdue%') then raise exception 'FAIL: partner stuck'; end if;
  perform pg_temp.rls_expect($q$select public.pipeline_nudge('00000000-0000-0000-0000-0000000057e2')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select * from public.pipeline_rows(null)$q$, 'permission denied');
end $$;
reset role;

-- Partner, money on: amounts and money reasons.
update public.settings set partner_money = true where id = 1;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
declare
  c jsonb;
begin
  c := pg_temp.pl_card('l:5700000000000000000000000000000c');
  if c ->> 'stuck' <> 'Balance overdue' or (c ->> 'value')::numeric <> 2000 then raise exception 'FAIL: partner with money %', c; end if;
end $$;
reset role;
update public.settings set partner_money = false where id = 1;

-- Crew: nothing. Anon: no access.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
begin
  if public.pipeline_board('{}') is not null then raise exception 'FAIL: crew gets the pipeline board'; end if;
  if public.pipeline_deal('57000000-0000-0000-0000-00000000000b', null) is not null then raise exception 'FAIL: crew gets a deal page'; end if;
  if public.pipeline_stuck() is not null then raise exception 'FAIL: crew gets the stuck count'; end if;
  perform pg_temp.rls_expect($q$select public.pipeline_nudge('00000000-0000-0000-0000-0000000057e2')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select * from public.pipeline_rows(null)$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.pl_stuck(null, true)$q$, 'permission denied');
end $$;
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
begin
  perform pg_temp.rls_expect($q$select public.pipeline_board('{}')$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.pipeline_deal('x', null)$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.pipeline_stuck()$q$, 'permission denied');
end $$;

-- 60. Scanner rows: CONFIRMED / REQUEST read from the start of "said" (0060).
reset role;
set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
do $$
begin
  if public.bp_confidence('{"said":"CONFIRMED: see you Sat at 5"}') is distinct from 'CONFIRMED' then raise exception 'FAIL: said CONFIRMED not read'; end if;
  if public.bp_confidence('{"said":" request: can you do the 20th?"}') is distinct from 'REQUEST' then raise exception 'FAIL: said REQUEST not read'; end if;
  if public.bp_confidence('{"said":"maybe next week"}') is not null then raise exception 'FAIL: said with no tag read as something'; end if;
  if public.bp_confidence('{"confidence":"REQUEST","said":"CONFIRMED: x"}') is distinct from 'REQUEST' then raise exception 'FAIL: confidence field should win'; end if;
end $$;


-- 61. remote_done saves the result text (0061).
reset role;
set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
do $$
declare r uuid := '00000000-0000-0000-0000-0000000061a1';
begin
  insert into public.remote_runs (id, action, status) values (r, 'health', 'running') on conflict (id) do nothing;
  perform public.remote_done(r, true, 'All good.');
  if (select result from public.remote_runs where id = r) is distinct from 'All good.' then raise exception 'FAIL: remote_done lost the result'; end if;
  if (select status from public.remote_runs where id = r) <> 'ok' then raise exception 'FAIL: remote_done status'; end if;
end $$;

reset role;


-- 59. Last rules (0059): S6 Stage from tags (tag → Stage, never lower, job off by default, once
-- per lead + from + to, the mirror check), S8 Command channels from Slate, Research numbers and
-- each agent's queue. Owner sees all; the partner gets Research without money; crew and anon
-- nothing; the queue export is server only. Test rows by fixed id only.
insert into public.sales_agents (id, name, kind, owner_chat_match, sort)
values ('00000000-0000-0000-0000-00000059a6e1', 'Rls59 Agent', 'sales', '{rls59chat}', 1)
on conflict (id) do nothing;
insert into public.leads_mirror (notion_id, business, stage, status, owner_chat, industry, notes, edited_at, next_follow_up) values
  ('59000000-0000-0000-0000-00000000000a', 'Rls59 Alpha', 4, 'Contacted', 'rls59chat', 'Rls59 Niche', 'sent intro [replied] said maybe [Interested]', now(), public.central_today() - 1),
  ('59000000-0000-0000-0000-00000000000b', 'Rls59 Bravo', 7, 'Contacted', null, null, 'call notes [REPLIED]', now() - interval '2 days', null),
  ('59000000-0000-0000-0000-00000000000c', 'Rls59 Charlie', 9, 'Meeting booked', null, null, '[CALL BOOKED] then missed it [call  owed]', now() - interval '2 days', null),
  ('59000000-0000-0000-0000-00000000000d', 'Rls59 Delta', 5, 'Contacted', null, null, 'FOLLOW-UP sent, nothing yet', now() - interval '2 days', null),
  ('59000000-0000-0000-0000-00000000000e', 'Rls59 Echo', 6, 'Contacted', null, null, '[REPLIED] then [LOST] not now', now() - interval '2 days', null);
insert into public.leads_mirror (notion_id, business, stage, status, deal_stage, source, industry, job_value, lead_cost, edited_at)
values ('59000000-0000-0000-0000-00000000000f', 'Rls59 Foxtrot', 11, 'Contacted', 'Booked', 'Rls59 Src', 'Rls59 Niche', 900, 25, now());
insert into public.agent_reports (agent_id, kind, title, src_key, data, notion_id)
values ('00000000-0000-0000-0000-00000059a6e1', 'lead', 'Rls59 Alpha logged', 'rls59-alpha', '{"niche":"Rls59 Niche","source":"Cold email or DM"}', '5900000000000000000000000000000a')
on conflict do nothing;
insert into public.agent_reports (agent_id, kind, title, src_key, data)
select '00000000-0000-0000-0000-00000059a6e1', 'lead', 'Rls59 Dead ' || i, 'rls59-dead-' || i, '{"niche":"Rls59 Dead","source":"Rls59 Src"}'
  from generate_series(1, 30) i
on conflict do nothing;
insert into public.agent_commands (id, agent_id, kind, body)
values ('00000000-0000-0000-0000-0000000059c1', '00000000-0000-0000-0000-00000059a6e1', 'command', 'Rls59 do the thing')
on conflict (id) do nothing;
insert into public.sync_state (source, last_synced) values ('notion_leads', now())
on conflict (source) do update set last_synced = coalesce(public.sync_state.last_synced, now());
update public.autopilot_jobs set enabled = true where key = 'followup_list';

do $$
declare
  n int;
begin
  -- Tags: the last one by position wins, any case, extra spaces ok.
  if public.lead_last_tag('x [replied] y [Call  Owed] z') <> 'CALL OWED' or public.lead_last_tag('[CALL OWED] then [replied]') <> 'REPLIED'
     or public.lead_last_tag('[no reply]') <> 'NO REPLY' or public.lead_last_tag('no tag [maybe] REPLIED') is not null
     or public.lead_last_tag(null) is not null then raise exception 'FAIL: lead_last_tag'; end if;
  -- Tag + Status + Deal stage + contacted → Stage.
  if public.lead_stage_calc('Contacted', null, 'REPLIED', '', true) <> 6 or public.lead_stage_calc('Contacted', null, 'LOST', '', true) <> 0
     or public.lead_stage_calc('Won', null, 'LOST', '', true) <> 12 or public.lead_stage_calc('Contacted', null, 'NO REPLY', 'FOLLOW-UP 12/1', true) <> 5
     or public.lead_stage_calc('Proposal sent', null, 'REPLIED', '', true) <> 10 or public.lead_stage_calc('Contacted', 'Quoted', 'INTERESTED', '', true) <> 10
     or public.lead_stage_calc(null, null, 'AGREED', '', false) <> 11 or public.lead_stage_calc('New', null, null, '', false) <> 1
     or public.lead_stage_calc('Meeting booked', null, 'CALL OWED', '', true) <> 8 or public.lead_stage_calc('Meeting booked', null, 'REPLIED', '', true) <> 9 then
    raise exception 'FAIL: lead_stage_calc'; end if;
  -- Never lower, except to 0 or 9 → 8.
  if public.lead_stage_next(7, 6) is not null or public.lead_stage_next(6, 7) <> 7 or public.lead_stage_next(9, 8) <> 8
     or public.lead_stage_next(5, 0) <> 0 or public.lead_stage_next(null, 4) <> 4 or public.lead_stage_next(8, 8) is not null then
    raise exception 'FAIL: lead_stage_next'; end if;
  -- Due now: Alpha 4 → 7, Charlie 9 → 8, Echo 6 → 0. Bravo (would go down), Delta (no tag) never.
  if (select count(*) from public.lead_stage_due() where lead_id like '59000000-%') <> 3
     or not exists (select 1 from public.lead_stage_due() where lead_id = '59000000-0000-0000-0000-00000000000a' and calc = 7)
     or not exists (select 1 from public.lead_stage_due() where lead_id = '59000000-0000-0000-0000-00000000000c' and calc = 8)
     or not exists (select 1 from public.lead_stage_due() where lead_id = '59000000-0000-0000-0000-00000000000e' and calc = 0) then
    raise exception 'FAIL: lead_stage_due'; end if;
  -- Off by default: the column default, and nothing queued while off.
  if (select column_default from information_schema.columns where table_schema = 'public' and table_name = 'autopilot_switches' and column_name = 'enabled') <> 'false'
    then raise exception 'FAIL: stage_from_tags should default off'; end if;
  update public.autopilot_switches set enabled = false where key = 'stage_from_tags';
  if public.stage_tags_queue() is not null or exists (select 1 from public.stage_writes where lead_id like '59000000-%') then
    raise exception 'FAIL: queued while off'; end if;
  update public.autopilot_switches set enabled = true where key = 'stage_from_tags';
  perform public.stage_tags_queue();
  perform public.stage_tags_queue();
  if (select count(*) from public.stage_writes where lead_id like '59000000-%') <> 3 then raise exception 'FAIL: stage writes not once each'; end if;
  -- Changed in Notion since: set aside, never written.
  update public.leads_mirror set stage = 5 where notion_id = '59000000-0000-0000-0000-00000000000e';
  perform * from public.stage_writes_to_write();
  if (select skipped from public.stage_writes where lead_id = '59000000-0000-0000-0000-00000000000e') <> 'Changed in Notion' then
    raise exception 'FAIL: changed stage not skipped'; end if;
  perform public.stage_write_done((select id from public.stage_writes where lead_id = '59000000-0000-0000-0000-00000000000a'));
  if (select stage from public.leads_mirror where notion_id = '59000000-0000-0000-0000-00000000000a') <> 7 then raise exception 'FAIL: mirror not updated'; end if;
  perform public.stage_write_done((select id from public.stage_writes where lead_id = '59000000-0000-0000-0000-00000000000c'), 'Notion 500');
  if (select notion_tries from public.stage_writes where lead_id = '59000000-0000-0000-0000-00000000000c') <> 1 then raise exception 'FAIL: error not counted'; end if;
  -- Server-only functions.
  if has_function_privilege('authenticated', 'public.stage_tags_queue()', 'execute')
     or has_function_privilege('authenticated', 'public.stage_write_done(uuid, text, text)', 'execute')
     or has_function_privilege('authenticated', 'public.agent_queues_export()', 'execute')
     or has_function_privilege('authenticated', 'public.agq_build()', 'execute')
     or has_function_privilege('authenticated', 'public.ap2_ran(text, text)', 'execute')
     or has_function_privilege('anon', 'public.research_stats(int)', 'execute')
     or has_function_privilege('anon', 'public.channel_rows()', 'execute') then
    raise exception 'FAIL: the app can run a server-only 0059 function'; end if;
  if public.agent_queues_export() -> 'Rls59 Agent' is null then raise exception 'FAIL: export misses the agent'; end if;
  if not exists (select 1 from public.modules where key = 'research' and 'partner' = any (roles) and not ('crew' = any (roles))) then
    raise exception 'FAIL: research module row'; end if;
end $$;

set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
declare
  j jsonb;
  c jsonb;
begin
  if (select count(*) from public.stage_writes where lead_id like '59000000-%') <> 3 then raise exception 'FAIL: owner cannot read stage writes'; end if;
  j := public.stage_tags_page();
  if j is null or not (j ->> 'on')::boolean or jsonb_typeof(j -> 'writes') <> 'array' then raise exception 'FAIL: stage tags page %', j; end if;
  perform public.cc_switch_set('stage_from_tags', false);
  if public.ap2_on('stage_from_tags') then raise exception 'FAIL: switch off'; end if;
  perform pg_temp.rls_expect($q$select public.cc_switch_set('nope_nope', true)$q$, 'NOT_FOUND');
  -- Channels: Foxtrot came in today from Rls59 Src, booked today for $900 with $25 lead cost;
  -- 30 agent leads from the same source.
  j := public.channel_rows();
  select e into c from jsonb_array_elements(j -> 'rows') e where e ->> 'channel' = 'Rls59 Src';
  if j ->> 'src' <> 'slate' or c is null or (c ->> 'leads')::int <> 31 or (c ->> 'bookings')::int <> 1 or (c ->> 'booked')::numeric <> 900
     or (c ->> 'spend')::numeric <> 25 or c ->> 'owner' <> 'Rls59 Agent' then raise exception 'FAIL: owner channel row %', c; end if;
  -- Research.
  j := public.research_stats(90);
  if not (j ->> 'money')::boolean then raise exception 'FAIL: owner research money flag'; end if;
  select e into c from jsonb_array_elements(j -> 'niches') e where e ->> 'name' = 'Rls59 Niche';
  -- The niche list keeps the top 30 by leads; on prod the 2-lead fixture can fall off the end.
  if c is null and jsonb_array_length(j -> 'niches') >= 30 then
    raise notice 'rls59: niche list full on this database, fixture niche not shown (ok)';
  elsif c is null or (c ->> 'leads')::int <> 2 or (c ->> 'contacted')::int <> 2 or (c ->> 'replied')::int <> 2 or (c ->> 'booked')::int <> 1
     or (c ->> 'per_booked')::numeric <> 25 then raise exception 'FAIL: owner niche row %', c; end if;
  select e into c from jsonb_array_elements(j -> 'niches') e where e ->> 'name' = 'Rls59 Dead';
  if c is null or (c ->> 'leads')::int <> 30 or (c ->> 'replied')::int <> 0 or j ->> 'dead_line' not like '%Rls59 Dead (30 leads, 0 replies)%' then
    raise exception 'FAIL: dead niche % %', c, j ->> 'dead_line'; end if;
  select e into c from jsonb_array_elements(j -> 'per_day' -> 'agents') e where e ->> 'agent' = 'Rls59 Agent';
  if c is null or (c ->> 'total')::int <> 31 or jsonb_array_length(c -> 'counts') <> 14 or (c -> 'counts' ->> 13)::int <> 31 then
    raise exception 'FAIL: per day %', c; end if;
  if j ->> 'best_line' not like 'Best niche this month: %' then raise exception 'FAIL: best line'; end if;
  -- Queue: the command, Alpha's follow-up and Alpha's pipeline card.
  c := public.agent_queues() -> 'Rls59 Agent';
  if c is null or jsonb_array_length(c -> 'commands') <> 1 or c -> 'commands' -> 0 ->> 'body' <> 'Rls59 do the thing'
     or not exists (select 1 from jsonb_array_elements(c -> 'followups') e where e ->> 'business' = 'Rls59 Alpha')
     or not exists (select 1 from jsonb_array_elements(c -> 'pipeline') e where e ->> 'key' = 'l:5900000000000000000000000000000a') then
    raise exception 'FAIL: owner agent queue %', c; end if;
  perform pg_temp.rls_expect($q$select public.agent_queues_export()$q$, 'permission denied');
end $$;
reset role;

-- Partner: Research without money; nothing else.
update public.settings set partner_money = true where id = 1;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
declare
  j jsonb;
begin
  j := public.research_stats(90);
  if j is null or (j ->> 'money')::boolean or j -> 'totals' ->> 'cost' is not null
     or exists (select 1 from jsonb_array_elements(j -> 'niches') e where e ->> 'cost' is not null or e ->> 'per_booked' is not null)
     or exists (select 1 from jsonb_array_elements(j -> 'sources') e where e ->> 'cost' is not null or e ->> 'per_booked' is not null) then
    raise exception 'FAIL: partner research shows money'; end if;
  if public.channel_rows() is not null or public.agent_queues() is not null or public.stage_tags_page() is not null then
    raise exception 'FAIL: partner gets owner-only 0059 data'; end if;
  if exists (select 1 from public.stage_writes) or exists (select 1 from public.autopilot_switches) then raise exception 'FAIL: partner reads 0059 tables'; end if;
  perform pg_temp.rls_expect($q$select public.cc_switch_set('stage_from_tags', true)$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select * from public.lead_stage_due()$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.agent_queues_export()$q$, 'permission denied');
end $$;
reset role;
update public.settings set partner_money = false where id = 1;

-- Crew: nothing. Anon: no access.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
begin
  if public.research_stats(90) is not null or public.channel_rows() is not null or public.agent_queues() is not null
     or public.stage_tags_page() is not null then raise exception 'FAIL: crew gets 0059 data'; end if;
  if exists (select 1 from public.stage_writes) or exists (select 1 from public.autopilot_switches) then raise exception 'FAIL: crew reads 0059 tables'; end if;
  perform pg_temp.rls_expect($q$select public.cc_switch_set('stage_from_tags', true)$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.stage_tags_queue()$q$, 'permission denied');
end $$;
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
begin
  perform pg_temp.rls_expect($q$select public.research_stats(90)$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.channel_rows()$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.agent_queues()$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select * from public.stage_writes$q$, 'permission denied');
end $$;
reset role;

-- 62. Remote clean-up (0062): Sync everything (remote_run_all) and remote_panel v3.
-- Owner: starts the four jobs through remote_run, skips one that ran under 2 minutes ago (not an
-- error), logs one 'all' run, refuses a second tap within 2 minutes (TOO_SOON). remote_panel has
-- stuck, needs and switches. Crew and partner (money on): OWNER_ONLY and no panel. Anon: denied.
-- Server actions only queue pg_net calls, which this transaction rolls back.
delete from public.remote_runs where action in ('all', 'sync', 'leads', 'brain', 'autopilot') and started_at > now() - interval '3 minutes';
insert into public.remote_runs (id, action, status, result, started_at, done_at)
values ('00000000-0000-0000-0000-0000000062a1', 'leads', 'ok', 'RLS 62 leads a moment ago', now() - interval '30 seconds', now())
on conflict (id) do nothing;

set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
declare
  r uuid;
  d jsonb;
  j jsonb;
begin
  r := public.remote_run_all();
  select detail into d from public.remote_runs where id = r and action = 'all' and status = 'ok';
  if d is null then raise exception 'FAIL: remote_run_all logged no ok all run'; end if;
  if not (d -> 'runs' ? 'sync' and d -> 'runs' ? 'brain' and d -> 'runs' ? 'autopilot') then raise exception 'FAIL: remote_run_all missed a job'; end if;
  if d -> 'runs' ? 'leads' or not (d -> 'skipped') ? 'leads' then raise exception 'FAIL: remote_run_all ran leads inside its 2-minute guard'; end if;
  if not exists (select 1 from public.remote_runs where id = (d -> 'runs' ->> 'sync')::uuid and action = 'sync') then raise exception 'FAIL: all run points at no sync run'; end if;
  perform pg_temp.rls_expect($q$select public.remote_run_all()$q$, 'TOO_SOON');
  j := public.remote_panel();
  if not (j ? 'stuck' and j ? 'needs' and j ? 'switches') or jsonb_typeof(j -> 'needs') <> 'number' then raise exception 'FAIL: remote_panel v3 shape'; end if;
  if not exists (select 1 from jsonb_array_elements(j -> 'switches') e where e ->> 'key' = 'stage_from_tags') then raise exception 'FAIL: remote_panel misses stage_from_tags'; end if;
  if j -> 'runs' -> 'all' ->> 'id' <> r::text then raise exception 'FAIL: remote_panel misses the all run'; end if;
end $$;
reset role;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
begin
  perform pg_temp.rls_expect($q$select public.remote_run_all()$q$, 'OWNER_ONLY');
  if public.remote_panel() is not null then raise exception 'FAIL: crew gets remote_panel v3'; end if;
end $$;
reset role;
update public.settings set partner_money = true where id = 1;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
begin
  perform pg_temp.rls_expect($q$select public.remote_run_all()$q$, 'OWNER_ONLY');
  if public.remote_panel() is not null then raise exception 'FAIL: partner gets remote_panel v3'; end if;
end $$;
reset role;
update public.settings set partner_money = false where id = 1;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
begin
  perform pg_temp.rls_expect($q$select public.remote_run_all()$q$, 'permission denied');
end $$;
reset role;

-- 63. Owner Home in one call (0063, F49): home_dashboard() carries Zuhayr's extras (briefs, feed,
-- asks, proposals, stuck, tasks), the same answers as the separate RPCs. Partner (with or without
-- partner_money) and crew get none of these keys. home_dashboard_cards() is wrapper-only.
-- nav_badges(): inbox for anyone signed in, crewhub for the owner only.
reset role;
-- 0064: stuck now comes from pipeline_stuck_cache; clear what earlier sections cached so it matches.
delete from public.pipeline_stuck_cache;
insert into public.crew_tasks (id, title, person_id, due, status) values
  ('00000000-0000-0000-0000-0000000f4901', 'RLS f49 task', '00000000-0000-0000-0000-0000000000c1', public.central_today() - 1, 'open')
on conflict (id) do nothing;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
declare j jsonb := public.home_dashboard(); b jsonb := public.nav_badges();
begin
  if not (j ?& array['briefs', 'feed', 'asks', 'proposals', 'stuck', 'tasks']) then raise exception 'FAIL: owner home_dashboard misses the 0063 keys'; end if;
  if j -> 'feed' is distinct from public.feed_needs() then raise exception 'FAIL: owner home feed <> feed_needs()'; end if;
  if j -> 'proposals' is distinct from public.booking_proposals_open() then raise exception 'FAIL: owner home proposals <> booking_proposals_open()'; end if;
  if j -> 'stuck' is distinct from public.pipeline_stuck() then raise exception 'FAIL: owner home stuck <> pipeline_stuck()'; end if;
  if j -> 'briefs' is distinct from public.home_briefs() then raise exception 'FAIL: owner home briefs <> home_briefs()'; end if;
  if jsonb_array_length(j -> 'asks') <> (select count(*) from public.onboarding_asks()) then raise exception 'FAIL: owner home asks <> onboarding_asks()'; end if;
  if not exists (select 1 from jsonb_array_elements(j -> 'tasks') t where t ->> 'id' = '00000000-0000-0000-0000-0000000f4901' and t -> 'who' ->> 'name' is not null)
    then raise exception 'FAIL: owner home tasks miss the crew task'; end if;
  if not (j ?& array['needs', 'nums', 'days']) then raise exception 'FAIL: owner home lost its cards behind the 0063 wrapper'; end if;
  if not (b ? 'inbox' and b ? 'crewhub') then raise exception 'FAIL: owner nav_badges misses inbox or crewhub'; end if;
  perform pg_temp.rls_expect($q$select public.home_dashboard_cards()$q$, 'permission denied');
end $$;
reset role;
update public.settings set partner_money = true where id = 1;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
declare j jsonb := public.home_dashboard();
begin
  if j ?| array['briefs', 'feed', 'asks', 'proposals', 'stuck', 'tasks'] then raise exception 'FAIL: partner (partner_money on) gets owner Home keys'; end if;
  if public.nav_badges() ? 'crewhub' then raise exception 'FAIL: partner gets the owner crewhub badge'; end if;
end $$;
reset role;
update public.settings set partner_money = false where id = 1;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
begin
  if public.home_dashboard() ?| array['briefs', 'feed', 'asks', 'proposals', 'stuck', 'tasks'] then raise exception 'FAIL: partner gets owner Home keys'; end if;
end $$;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
declare j jsonb := public.home_dashboard(); b jsonb := public.nav_badges();
begin
  if j ?| array['briefs', 'feed', 'asks', 'proposals', 'stuck', 'tasks'] then raise exception 'FAIL: crew gets owner Home keys'; end if;
  if j::text like '%RLS f49 task%' then raise exception 'FAIL: crew Home carries the team task list'; end if;
  if not (b ? 'inbox') or b ? 'crewhub' then raise exception 'FAIL: crew nav_badges wrong: %', b; end if;
  perform pg_temp.rls_expect($q$select public.home_dashboard_cards()$q$, 'permission denied');
end $$;
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
begin
  perform pg_temp.rls_expect($q$select public.nav_badges()$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.home_dashboard_cards()$q$, 'permission denied');
end $$;
reset role;

-- 64. Remote panel diet (0064, F50): pipeline_stuck_cache is owner-read only, written by the server.
-- pipeline_stuck_cached(): a fresh row is returned as is (remote_panel and owner Home read it); a row
-- over 5 minutes old is worked out again and stored; no row is worked out and stored. The cron
-- refresh (pipeline_stuck_refresh, server only) stores pl_stuck. Partner (money on too) and crew:
-- no rows, null from the function, no writes. Anon: denied.
reset role;
delete from public.pipeline_stuck_cache;
do $$
begin
  if not exists (select 1 from cron.job where jobname = 'crewhub-pipeline-stuck' and command like '%pipeline_stuck_refresh%')
    then raise exception 'FAIL: no crewhub-pipeline-stuck cron job'; end if;
end $$;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
declare j jsonb;
begin
  -- No row: worked out and stored.
  j := public.pipeline_stuck_cached();
  if j is distinct from public.pipeline_stuck() then raise exception 'FAIL: pipeline_stuck_cached <> pipeline_stuck() with no cache'; end if;
  if not exists (select 1 from public.pipeline_stuck_cache where id = 1 and payload = j and at > clock_timestamp() - interval '1 minute')
    then raise exception 'FAIL: pipeline_stuck_cached stored nothing (or owner cannot read the cache)'; end if;
  perform pg_temp.rls_expect($q$update public.pipeline_stuck_cache set payload = '{}'$q$, 'permission denied');
  perform pg_temp.rls_expect($q$insert into public.pipeline_stuck_cache (id, payload) values (1, '{}') on conflict do nothing$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.pipeline_stuck_refresh()$q$, 'permission denied');
end $$;
reset role;
-- Fresh row: returned as is, by the function, remote_panel and owner Home.
update public.pipeline_stuck_cache set payload = '{"count": -64, "top": []}', at = clock_timestamp() - interval '4 minutes' where id = 1;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
begin
  if public.pipeline_stuck_cached() ->> 'count' <> '-64' then raise exception 'FAIL: pipeline_stuck_cached ignored a fresh cache'; end if;
  if public.remote_panel() -> 'stuck' ->> 'count' <> '-64' then raise exception 'FAIL: remote_panel does not read the stuck cache'; end if;
  if public.home_dashboard() -> 'stuck' ->> 'count' <> '-64' then raise exception 'FAIL: owner home_dashboard does not read the stuck cache'; end if;
end $$;
reset role;
-- Stale row: worked out again and stored.
update public.pipeline_stuck_cache set at = clock_timestamp() - interval '6 minutes' where id = 1;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
declare j jsonb;
begin
  j := public.pipeline_stuck_cached();
  if j ->> 'count' = '-64' or j is distinct from public.pipeline_stuck() then raise exception 'FAIL: pipeline_stuck_cached returned a stale cache'; end if;
  if not exists (select 1 from public.pipeline_stuck_cache where id = 1 and payload = j and at > clock_timestamp() - interval '1 minute')
    then raise exception 'FAIL: stale cache not stored again'; end if;
end $$;
reset role;
-- Server refresh (the cron job's call).
update public.pipeline_stuck_cache set payload = '{"count": -64, "top": []}' where id = 1;
set local role service_role;
do $$
declare j jsonb := public.pipeline_stuck_refresh();
begin
  if j is distinct from public.pl_stuck(null, true) then raise exception 'FAIL: pipeline_stuck_refresh payload <> pl_stuck'; end if;
  if (select payload ->> 'count' from public.pipeline_stuck_cache where id = 1) = '-64' then raise exception 'FAIL: pipeline_stuck_refresh stored nothing'; end if;
end $$;
reset role;
update public.settings set partner_money = true where id = 1;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
begin
  if exists (select 1 from public.pipeline_stuck_cache) then raise exception 'FAIL: partner (partner_money on) reads pipeline_stuck_cache'; end if;
  if public.pipeline_stuck_cached() is not null then raise exception 'FAIL: partner gets pipeline_stuck_cached'; end if;
  perform pg_temp.rls_expect($q$update public.pipeline_stuck_cache set payload = '{}'$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.pipeline_stuck_refresh()$q$, 'permission denied');
end $$;
reset role;
update public.settings set partner_money = false where id = 1;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
begin
  if exists (select 1 from public.pipeline_stuck_cache) then raise exception 'FAIL: crew reads pipeline_stuck_cache'; end if;
  if public.pipeline_stuck_cached() is not null then raise exception 'FAIL: crew gets pipeline_stuck_cached'; end if;
  perform pg_temp.rls_expect($q$delete from public.pipeline_stuck_cache$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.pipeline_stuck_refresh()$q$, 'permission denied');
end $$;
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
begin
  perform pg_temp.rls_expect($q$select count(*) from public.pipeline_stuck_cache$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.pipeline_stuck_cached()$q$, 'permission denied');
end $$;
reset role;

-- 65. Cockpit (0065, F52). remote_commands, agent_status, remote_runner and remote_hot are owner-only
-- (partner with money on, crew: zero rows, presses refused; anon denied). Presses: Run now hands the
-- agent a 'remote' command; guards (once a minute, pause and client-facing actions need confirm,
-- wake 8 AM–9 PM and once per deal per hour, reminders once per lead per 12 h); the router picks
-- the agent; Approve / Edit / Reject write the right rows and close the card; Who Owes Us answers at
-- once; the runner's envelopes (through agent_feed_import) move a press to running / done and fill
-- agent status; the agent closing its handoff closes the press. The brain export has no amounts.
-- Test rows by fixed id; leads 'rls65-*'.
reset role;
insert into public.leads_mirror (notion_id, business, status, job_value, deal_stage, owner_chat, pay_status, deposit, pay_due, edited_at) values
  ('rls65-owe', 'Rlssixtyfive Owes', 'Won', 900, 'Deposit', 'Deal Desk', 'Deposit due', 175, public.central_today() + 2, now()),
  ('rls65-deal', 'Rlssixtyfive Bigquote', 'Proposal sent', 2600, 'Quoted', 'Email Manager', null, null, null, now())
on conflict (notion_id) do update set pay_status = excluded.pay_status, deposit = excluded.deposit, deal_stage = excluded.deal_stage,
  job_value = excluded.job_value, edited_at = excluded.edited_at, owner_chat = excluded.owner_chat;
-- 0071: Approve only shows price-book prices; the $2,600 quote was saved from the Quotes engine.
insert into public.quotes (id, lead, price) values ('00000000-0000-0000-0000-0000006500c9', 'Rlssixtyfive Bigquote', 2600)
on conflict (id) do nothing;
insert into public.booking_proposals (id, source, source_id, client, day, start_time, confidence) values
  ('00000000-0000-0000-0000-0000006500b1', 'Agent', 'rls65-hot', 'Rlssixtyfive Hotlead', public.central_today() + 60, '5 PM', 'CONFIRMED')
on conflict (id) do nothing;
insert into public.agent_reports (id, agent_id, kind, title, src_key, data, state) values
  ('00000000-0000-0000-0000-0000006500a1', (select id from public.sales_agents where name = 'Email Manager'), 'task',
   'Approve the follow-up for Rlssixtyfive Dental', 'ref:rls65-approve',
   '{"approve": {"kind": "client_text", "to": "Dr. Rls", "text": "Hi Dr. Rls, following up on the video idea.", "owner_chat": "Email Manager"}}', 'open'),
  ('00000000-0000-0000-0000-0000006500a2', (select id from public.sales_agents where name = 'Email Manager'), 'task',
   'Approve the text for Rlssixtyfive Other', 'ref:rls65-reject',
   '{"approve": {"kind": "client_text", "to": "Other", "text": "Hello"}}', 'open')
on conflict (id) do nothing;
insert into public.agent_reports (id, agent_id, kind, title, src_key, data, state) values
  ('00000000-0000-0000-0000-0000006500a3', (select id from public.sales_agents where name = 'Deal Desk'), 'task',
   'Rlssixtyfive Diana: who shoots?', 'ref:rls65-decide', '{"options": ["Juvsionz", "Hadi", {"label": "Skip"}]}', 'open')
on conflict (id) do nothing;
-- Schedule: a grey ticket that clashes with a booked shoot, a shoot that needs crew with an agent's crew question.
insert into public.shoots (id, title, day, start_time, status) values
  ('00000000-0000-0000-0000-0000006500c1', 'Rlssixtyfive booked shoot', public.central_today() + 20, '6 PM', 'scheduled'),
  ('00000000-0000-0000-0000-0000006500c2', 'Rlssixtyfive needs crew', public.central_today() + 21, '2 PM', 'scheduled')
on conflict (id) do nothing;
insert into public.tickets (id, shoot_id, part, title, day, status) values
  ('00000000-0000-0000-0000-0000006500d2', '00000000-0000-0000-0000-0000006500c2', 'shoot', 'Rlssixtyfive needs crew', public.central_today() + 21, 'open')
on conflict (id) do nothing;
insert into public.availability (person_id, day, slots) values
  ('00000000-0000-0000-0000-0000000000c2', public.central_today() + 21, '{"14": "free"}')
on conflict (person_id, day) do update set slots = excluded.slots;
insert into public.booking_proposals (id, source, source_id, client, day, start_time, place, kind, who, quote, confidence) values
  ('00000000-0000-0000-0000-0000006500b2', 'Messages', 'whatsapp:rls65-grey', 'Rlssixtyfive Greyticket', public.central_today() + 20, '7 PM', 'Frisco', 'Photo', 'Rls Grey', 'can you do the 20th at 7', 'REQUEST')
on conflict (id) do nothing;
insert into public.agent_reports (id, agent_id, kind, title, src_key, data, state) values
  ('00000000-0000-0000-0000-0000006500a4', (select id from public.sales_agents where name = 'Deal Desk'), 'task',
   'Rlssixtyfive who shoots the crew one?', 'ref:rls65-crewq', jsonb_build_object('options', jsonb_build_array('Test Crew B', 'Skip'), 'shoot_id', '00000000-0000-0000-0000-0000006500c2'), 'open')
on conflict (id) do nothing;
-- The brain's questions (snapshot): one decision with options, one Needs Zuhayr item, one handoff from an agent Slate doesn't know.
update public.brain_snapshot set data = jsonb_set(jsonb_set(data, '{decisions}', coalesce(data -> 'decisions', '[]'::jsonb)
    || '[{"key": "rls65-adm", "rank": 1, "text": "Rls65 raise the retainer?", "dollars": 500, "options": [{"label": "Yes", "hint": null}, {"label": "No", "hint": null}], "answer_in_chat": false}]'::jsonb),
  '{tasks,zuhayr}', coalesce(data -> 'tasks' -> 'zuhayr', '[]'::jsonb)
    || '[{"key": "needs:rls65", "title": "Rls65 allow the preview sign-in", "source": "CrewHub", "due": null, "detail": null, "pri": 2, "owner": "Zuhayr", "link": null},
         {"key": "handoff:rls65.md", "title": "Rls65 pick the venue", "source": "Handoff", "due": null, "detail": "From Rls65 Unknown Chat", "pri": 2, "owner": "Zuhayr", "link": null}]'::jsonb)
 where id = 1;
insert into public.brain_snapshot (id, data) select 1, '{"decisions": [{"key": "rls65-adm", "rank": 1, "text": "Rls65 raise the retainer?", "dollars": 500, "options": [{"label": "Yes", "hint": null}]}],
  "tasks": {"zuhayr": [{"key": "needs:rls65", "title": "Rls65 allow the preview sign-in", "source": "CrewHub"}, {"key": "handoff:rls65.md", "title": "Rls65 pick the venue", "source": "Handoff", "detail": "From Rls65 Unknown Chat"}]}}'
 where not exists (select 1 from public.brain_snapshot where id = 1);

do $$
begin
  if has_function_privilege('authenticated', 'public.remote_import(jsonb)', 'execute')
     or has_function_privilege('authenticated', 'public.remote_fire_text(uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.remote_fired(uuid, boolean, text, text)', 'execute')
     or has_function_privilege('authenticated', 'public.remote_sync_kick()', 'execute')
     or has_function_privilege('authenticated', 'public.remote_hot_scan()', 'execute')
     or has_function_privilege('authenticated', 'public.remote_card(text)', 'execute')
     or has_function_privilege('authenticated', 'public.remote_hot_now()', 'execute')
     or has_function_privilege('authenticated', 'public.remote_decision(text)', 'execute')
     or has_function_privilege('authenticated', 'public.remote_decisions_export()', 'execute')
     or has_function_privilege('authenticated', 'public.agent_feed_import_core(jsonb)', 'execute')
     or has_function_privilege('anon', 'public.remote_press(text, text, jsonb)', 'execute')
     or has_function_privilege('anon', 'public.cockpit_panel()', 'execute')
     or has_function_privilege('anon', 'public.schedule_extras(date, date)', 'execute')
     or has_function_privilege('anon', 'public.booking_proposal_assign(uuid, uuid)', 'execute') then
    raise exception 'FAIL: the app (or anon) can run a server-only cockpit function'; end if;
  -- The router.
  if public.remote_route('Follow up with Justin about the deposit') ->> 'agent' <> 'Deal Desk'
     or public.remote_route('Answer the Thumbtack lead in Plano') ->> 'agent' <> 'Marketplace Closer'
     or public.remote_route('send 20 LinkedIn invites') ->> 'agent' <> 'LinkedIn'
     or public.remote_route('check the inbox for bounces') ->> 'agent' <> 'Email Manager'
     or public.remote_route('find 10 dental leads in Allen') ->> 'agent' <> 'Researcher'
     or public.remote_route('build the audit for Plano Dental') ->> 'agent' <> 'Audit Builder'
     or public.remote_route('what is our usage this week') ->> 'agent' <> 'Systems Manager'
     or public.remote_route('remind me to call mom') ->> 'agent' <> 'Chief of Staff'
     or public.remote_route('remind me to call mom') ->> 'why' is not null
     or public.remote_route('Follow up with Justin about the deposit') ->> 'why' <> 'deposit' then
    raise exception 'FAIL: remote_route picked the wrong agent'; end if;
  if not exists (select 1 from cron.job where jobname = 'crewhub-remote-hot' and command like '%remote_hot_scan%')
     or not exists (select 1 from cron.job where jobname = 'crewhub-remote-expire' and command like '%remote_commands_expire%')
     or not exists (select 1 from cron.job where jobname = 'crewhub-remote-sync' and command like '%remote_sync_kick%') then
    raise exception 'FAIL: cockpit cron jobs missing'; end if;
end $$;

set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
declare
  j jsonb;
  p jsonb;
  rid uuid;
  tk text;
  ac public.agent_commands%rowtype;
begin
  -- Run now: one remote_commands row and an urgent 'remote' handoff for that agent.
  j := public.remote_press('run', 'deal');
  rid := (j ->> 'id')::uuid;
  if j ->> 'status' <> 'queued' or j -> 'agents' <> '["Deal Desk"]'::jsonb then raise exception 'FAIL: run press %', j; end if;
  select * into ac from public.agent_commands where remote_id = rid;
  if ac.kind <> 'remote' or not ac.urgent or ac.agent_id <> (select id from public.sales_agents where name = 'Deal Desk')
     or (select agent_command_id from public.remote_commands where id = rid) <> ac.id then raise exception 'FAIL: run press did not hand off to Deal Desk'; end if;
  if (select payload from public.remote_commands where id = rid) ? '_body' then raise exception 'FAIL: the handoff body stayed in the payload'; end if;
  perform pg_temp.rls_expect($q$select public.remote_press('run', 'deal')$q$, 'TOO_SOON');
  perform pg_temp.rls_expect($q$select public.remote_press('run', 'nobody')$q$, 'NO_AGENT');
  -- Pause needs the flip-cover confirm; all = the eight agents; outreach = three.
  perform pg_temp.rls_expect($q$select public.remote_press('pause', 'all')$q$, 'CONFIRM');
  j := public.remote_press('pause', 'all', '{"confirm": "yes"}');
  if jsonb_array_length(j -> 'agents') <> 9 or not (j -> 'agents') ? 'Booking Scanner'
     or (select payload ->> 'scope' from public.remote_commands where id = (j ->> 'id')::uuid) <> 'everything' then raise exception 'FAIL: pause all is not everything %', j -> 'agents'; end if;
  j := public.remote_press('action', 'scan');
  if j -> 'agents' <> '["Booking Scanner"]'::jsonb or (select payload ->> 'label' from public.remote_commands where id = (j ->> 'id')::uuid) <> 'Full Chat Scan'
    then raise exception 'FAIL: full chat scan goes to the Booking Scanner %', j; end if;
  j := public.remote_press('resume', 'outreach');
  if j -> 'agents' <> '["Marketplace Closer", "Email Manager", "LinkedIn"]'::jsonb then raise exception 'FAIL: outreach agents %', j -> 'agents'; end if;
  if exists (select 1 from public.agent_commands where remote_id = (j ->> 'id')::uuid) then raise exception 'FAIL: resume wrote a handoff (runner only)'; end if;
  -- Client-facing actions need the confirm; Who Owes Us is answered at once.
  perform pg_temp.rls_expect($q$select public.remote_press('action', 'follow')$q$, 'CONFIRM');
  perform pg_temp.rls_expect($q$select public.remote_press('action', 'nope')$q$, 'BAD_ACTION');
  j := public.remote_press('action', 'follow', '{"confirm": "yes"}');
  if (select count(*) from public.agent_commands where remote_id = (j ->> 'id')::uuid) <> 2 then raise exception 'FAIL: follow-ups to Email + Closer'; end if;
  j := public.remote_press('action', 'owes');
  if j ->> 'status' <> 'done' or j ->> 'result' not like '%Rlssixtyfive Owes $175%' then raise exception 'FAIL: who owes us %', j; end if;
  -- COMMAND: the router, or Zuhayr's pick.
  j := public.remote_press('command', 'auto', '{"text": "send 20 LinkedIn invites today"}');
  if j ->> 'target' <> 'LinkedIn' or not exists (select 1 from public.agent_commands where remote_id = (j ->> 'id')::uuid and body = 'send 20 LinkedIn invites today')
    then raise exception 'FAIL: command not routed to LinkedIn %', j; end if;
  j := public.remote_press('command', 'Researcher', '{"text": "send 20 LinkedIn invites today"}');
  if j ->> 'target' <> 'Researcher' then raise exception 'FAIL: Zuhayr''s pick did not win %', j; end if;
  perform pg_temp.rls_expect($q$select public.remote_press('command', 'auto', '{"text": "  "}')$q$, 'EMPTY');
  -- The panel.
  p := public.cockpit_panel();
  if not (p ?& array['next', 'hot', 'approve', 'decisions', 'money', 'agents', 'actions', 'log', 'mac']) then raise exception 'FAIL: cockpit_panel keys %', p; end if;
  if jsonb_array_length(p -> 'agents') <> 8 or jsonb_array_length(p -> 'actions') <> 10 then raise exception 'FAIL: cockpit agents/actions'; end if;
  if (p -> 'log' -> 0 ->> 'kind') is null or jsonb_array_length(p -> 'log') > 50 then raise exception 'FAIL: cockpit log'; end if;
  if not exists (select 1 from jsonb_array_elements(p -> 'hot') x where x ->> 'key' = 'bp:00000000-0000-0000-0000-0000006500b1') then raise exception 'FAIL: confirmed proposal not hot'; end if;
  if not exists (select 1 from jsonb_array_elements(p -> 'approve') x where x ->> 'key' = 'rep:00000000-0000-0000-0000-0000006500a1' and x ->> 'type' = 'client_text') then raise exception 'FAIL: client text card missing'; end if;
  if not exists (select 1 from jsonb_array_elements(p -> 'approve') x where x ->> 'key' = 'deal:rls65-deal' and (x ->> 'amount')::numeric = 2600) then raise exception 'FAIL: $2,000+ quote card missing'; end if;
  if exists (select 1 from jsonb_array_elements(p -> 'approve') x where x ->> 'type' = 'crew' or x ->> 'key' like 'tk:%') then raise exception 'FAIL: crew cards are back'; end if;
  if exists (select 1 from jsonb_array_elements(p -> 'approve') x where x ->> 'key' = 'rep:00000000-0000-0000-0000-0000006500a3') then raise exception 'FAIL: a question landed in Approve'; end if;
  if not exists (select 1 from jsonb_array_elements(p -> 'decisions') x where x ->> 'key' = 'rep:00000000-0000-0000-0000-0000006500a3'
                   and x -> 'options' = '["Juvsionz", "Hadi", "Skip"]'::jsonb and x ->> 'agent' = 'Deal Desk') then raise exception 'FAIL: agent question missing %', p -> 'decisions'; end if;
  if not exists (select 1 from jsonb_array_elements(p -> 'decisions') x where x ->> 'key' = 'adm:rls65-adm' and x -> 'options' ? 'Yes')
     or not exists (select 1 from jsonb_array_elements(p -> 'decisions') x where x ->> 'key' = 'brain:needs:rls65' and x ->> 'agent' = 'CrewHub App Builder')
     or not exists (select 1 from jsonb_array_elements(p -> 'decisions') x where x ->> 'key' = 'brain:handoff:rls65.md' and x ->> 'agent' = 'Rls65 Unknown Chat')
    then raise exception 'FAIL: brain questions missing'; end if;
  if not exists (select 1 from jsonb_array_elements(p -> 'money' -> 'owes') x where x ->> 'id' = 'rls65-owe' and (x ->> 'owed')::numeric = 175) then raise exception 'FAIL: who owes us list'; end if;
  if (p -> 'money' ->> 'goal')::int <> 12000 then raise exception 'FAIL: goal is not $12K'; end if;
  -- Approve a client text: the agent gets the exact text, the card closes.
  j := public.remote_press('approve', 'rep:00000000-0000-0000-0000-0000006500a1');
  select * into ac from public.agent_commands where remote_id = (j ->> 'id')::uuid;
  if ac.agent_id <> (select id from public.sales_agents where name = 'Email Manager') or ac.body not like '%Hi Dr. Rls, following up on the video idea.%'
     or ac.body not like '%APPROVED%' then raise exception 'FAIL: approve handoff %', ac.body; end if;
  if (select state from public.agent_reports where id = '00000000-0000-0000-0000-0000006500a1') <> 'done' then raise exception 'FAIL: approved card still open'; end if;
  perform pg_temp.rls_expect($q$select public.remote_press('approve', 'rep:00000000-0000-0000-0000-0000006500a1')$q$, 'NOT_FOUND');
  -- Reject needs a reason; Edit needs the new words.
  perform pg_temp.rls_expect($q$select public.remote_press('reject', 'rep:00000000-0000-0000-0000-0000006500a2')$q$, 'REASON');
  perform pg_temp.rls_expect($q$select public.remote_press('edit', 'rep:00000000-0000-0000-0000-0000006500a2')$q$, 'EMPTY');
  j := public.remote_press('edit', 'rep:00000000-0000-0000-0000-0000006500a2', '{"text": "Hello, new words"}');
  if (select body from public.agent_commands where remote_id = (j ->> 'id')::uuid) not like '%Hello, new words%' then raise exception 'FAIL: edit handoff'; end if;
  j := public.remote_press('reject', 'deal:rls65-deal', '{"reason": "Too low"}');
  if (select body from public.agent_commands where remote_id = (j ->> 'id')::uuid) not like '%Reason: Too low%' then raise exception 'FAIL: reject handoff'; end if;
  if exists (select 1 from jsonb_array_elements(public.cockpit_panel() -> 'approve') x where x ->> 'key' in ('deal:rls65-deal', 'rep:00000000-0000-0000-0000-0000006500a2'))
    then raise exception 'FAIL: decided cards still in the inbox'; end if;
  -- Decide: the asking agent gets the answer (a handoff when Slate knows it; else the runner writes it); the question goes.
  perform pg_temp.rls_expect($q$select public.remote_press('decide', 'rep:00000000-0000-0000-0000-0000006500a3', '{}')$q$, 'EMPTY');
  j := public.remote_press('decide', 'rep:00000000-0000-0000-0000-0000006500a3', '{"choice": "Hadi"}');
  if (select body from public.agent_commands where remote_id = (j ->> 'id')::uuid and agent_id = (select id from public.sales_agents where name = 'Deal Desk'))
       not like '%who shoots?%Answer: Hadi%' then raise exception 'FAIL: decide handoff'; end if;
  if (select state from public.agent_reports where id = '00000000-0000-0000-0000-0000006500a3') <> 'done' then raise exception 'FAIL: answered question still open'; end if;
  perform pg_temp.rls_expect($q$select public.remote_press('decide', 'rep:00000000-0000-0000-0000-0000006500a3', '{"choice": "Skip"}')$q$, 'NOT_FOUND');
  j := public.remote_press('decide', 'brain:handoff:rls65.md', '{"choice": "OK"}');
  if exists (select 1 from public.agent_commands where remote_id = (j ->> 'id')::uuid) or j -> 'agents' <> '[]'::jsonb
     or (select payload ->> 'ask_agent' from public.remote_commands where id = (j ->> 'id')::uuid) <> 'Rls65 Unknown Chat' then raise exception 'FAIL: decide for an unknown chat %', j; end if;
  if exists (select 1 from jsonb_array_elements(public.cockpit_panel() -> 'decisions') x where x ->> 'key' in ('rep:00000000-0000-0000-0000-0000006500a3', 'brain:handoff:rls65.md'))
    then raise exception 'FAIL: answered questions still listed'; end if;
  -- Deposit reminder: confirm, then once per lead per 12 hours.
  perform pg_temp.rls_expect($q$select public.remote_press('remind', 'rls65-owe')$q$, 'CONFIRM');
  j := public.remote_press('remind', 'rls65-owe', '{"confirm": "yes"}');
  if (select body from public.agent_commands where remote_id = (j ->> 'id')::uuid) not like '%$175.00 (Deposit due)%' then raise exception 'FAIL: reminder handoff'; end if;
  perform pg_temp.rls_expect($q$select public.remote_press('remind', 'rls65-owe', '{"confirm": "yes"}')$q$, 'TOO_SOON');
  perform pg_temp.rls_expect($q$select public.remote_press('remind', 'rls65-deal', '{"confirm": "yes"}')$q$, 'NOT_OWED');
  -- Wake: any time of day, once per deal per hour.
  j := public.remote_press('wake', 'bp:00000000-0000-0000-0000-0000006500b1');
  if (select body from public.agent_commands where remote_id = (j ->> 'id')::uuid) not like 'HOT DEAL%Rlssixtyfive Hotlead%' then raise exception 'FAIL: wake handoff'; end if;
  perform pg_temp.rls_expect($q$select public.remote_press('wake', 'bp:00000000-0000-0000-0000-0000006500b1')$q$, 'TOO_SOON');
  -- Got it hides the banner (a wake already did; the call is safe again).
  perform public.remote_hot_seen('bp:00000000-0000-0000-0000-0000006500b1');
  if exists (select 1 from jsonb_array_elements(public.cockpit_panel() -> 'hot') x where x ->> 'key' = 'bp:00000000-0000-0000-0000-0000006500b1') then raise exception 'FAIL: Got it did not hide the banner'; end if;
  -- Schedule: the grey ticket (with its clash), the Needs crew row (suggestion + the agent's question), assign / edit.
  p := public.schedule_extras(public.central_today(), public.central_today() + 62);
  if not exists (select 1 from jsonb_array_elements(p -> 'grey') x where x ->> 'id' = '00000000-0000-0000-0000-0000006500b2'
                   and x ->> 'clash' like 'Clash: % 6 PM' and x ->> 'app' = 'whatsapp' and x ->> 'quote' like 'can you do%')
    then raise exception 'FAIL: grey ticket or its clash %', p -> 'grey'; end if;
  if not exists (select 1 from jsonb_array_elements(p -> 'crew') x where x ->> 'shoot_id' = '00000000-0000-0000-0000-0000006500c2'
                   and x ->> 'ticket_id' = '00000000-0000-0000-0000-0000006500d2'
                   and x -> 'asks' -> 0 ->> 'id' = '00000000-0000-0000-0000-0000006500a4') then raise exception 'FAIL: needs crew row %', p -> 'crew'; end if;
  if exists (select 1 from jsonb_array_elements(public.cockpit_panel() -> 'decisions') x where x ->> 'key' = 'rep:00000000-0000-0000-0000-0000006500a4')
    then raise exception 'FAIL: a crew question is in the Remote decisions'; end if;
  perform pg_temp.rls_expect($q$select public.schedule_extras(public.central_today(), public.central_today() + 90)$q$, 'BAD_RANGE');
  perform public.booking_proposal_assign('00000000-0000-0000-0000-0000006500b2', '00000000-0000-0000-0000-0000000000c2');
  if (select x -> 'person' ->> 'name' from jsonb_array_elements(public.schedule_extras(public.central_today(), public.central_today() + 62) -> 'grey') x
       where x ->> 'id' = '00000000-0000-0000-0000-0000006500b2') <> 'Test Crew B'
     or (select x -> 'person' ->> 'color' from jsonb_array_elements(public.schedule_extras(public.central_today(), public.central_today() + 62) -> 'grey') x
       where x ->> 'id' = '00000000-0000-0000-0000-0000006500b2') is null then raise exception 'FAIL: grey assign / color'; end if;
  perform public.booking_proposal_edit('00000000-0000-0000-0000-0000006500b2', public.central_today() + 22, '5 PM', 'Plano', 'Video');
  if (select place || kind from public.booking_proposals where id = '00000000-0000-0000-0000-0000006500b2') <> 'PlanoVideo' then raise exception 'FAIL: grey edit'; end if;
  perform pg_temp.rls_expect($q$select public.booking_proposal_assign('00000000-0000-0000-0000-0000006500b2', '00000000-0000-0000-0000-00000000dead')$q$, 'NO_PERSON');
  perform public.booking_proposal_assign('00000000-0000-0000-0000-0000006500b2', null);
  if exists (select 1 from public.people where active and (color is null or color = '')) then raise exception 'FAIL: someone has no color'; end if;
  if (select (public.cockpit_panel() ->> 'grey')::int) < 1 then raise exception 'FAIL: grey count'; end if;
  -- Owner reads the tables; can't change a press.
  if not exists (select 1 from public.remote_commands where id = rid) then raise exception 'FAIL: owner cannot read remote_commands'; end if;
  perform pg_temp.rls_expect(format($q$update public.remote_commands set status = 'done' where id = %L$q$, rid), 'permission denied');
  perform pg_temp.rls_expect($q$insert into public.agent_status (agent_id, state) select id, 'idle' from public.sales_agents limit 1$q$, 'permission denied');
  -- A plain insert works for the owner and is filled in by the server (status forced to queued).
  -- (0070: Refresh is answered at once, so this uses a helper press.)
  insert into public.remote_commands (kind, target, payload, status, result, link) values ('resume', 'research', '{}', 'done', 'fake', 'https://evil.test/x');
  if not exists (select 1 from public.remote_commands where kind = 'resume' and target = 'research' and status = 'queued' and result is null and link is null)
    then raise exception 'FAIL: direct insert not normalized'; end if;
end $$;
reset role;

-- The runner (through agent_feed_import, as brain-sync calls it) and the agent closing its handoff.
do $$
declare
  rid uuid := (select c.id from public.remote_commands c where c.kind = 'run' and c.target = 'deal' order by c.created_at desc limit 1);
  rid2 uuid := (select c.id from public.remote_commands c where c.kind = 'command' and c.target = 'Researcher' order by c.created_at desc limit 1);
  j jsonb;
  x jsonb;
begin
  j := public.agent_feed_import(jsonb_build_array(
    jsonb_build_object('v', 1, 'agent', 'Remote runner', 'kind', 'status', 'title', 'Firing Deal Desk', 'ref', 'remote-' || rid,
      'data', jsonb_build_object('command_id', rid, 'status', 'running', 'steps', jsonb_build_array('Firing Deal Desk', 'Deal Desk is running'))),
    jsonb_build_object('v', 1, 'agent', 'Remote runner', 'kind', 'status', 'title', 'Mac runner online', 'ref', 'remote-status',
      'data', jsonb_build_object('mac', 'online', 'agents', jsonb_build_array(
        jsonb_build_object('name', 'Deal Desk', 'state', 'running', 'last_run', '2026-12-13T15:00:00Z', 'next_run', '2026-12-13T17:15:00Z', 'last_result', '43 deals checked'),
        jsonb_build_object('name', 'Closer', 'state', 'paused'),
        jsonb_build_object('name', 'Nobody Real', 'state', 'running'))))));
  if (j -> 'remote' ->> 'commands')::int <> 1 or (j -> 'remote' ->> 'agents')::int <> 2 then raise exception 'FAIL: remote import %', j; end if;
  if exists (select 1 from public.sales_agents where lower(name) = 'remote runner') then raise exception 'FAIL: the runner became an agent'; end if;
  if (select status from public.remote_commands where id = rid) <> 'running'
     or (select steps from public.remote_commands where id = rid) <> '["Firing Deal Desk", "Deal Desk is running"]'::jsonb
     or (select picked_at from public.remote_commands where id = rid) is null then raise exception 'FAIL: running step not saved'; end if;
  if (select state from public.agent_status s join public.sales_agents a on a.id = s.agent_id where a.name = 'Marketplace Closer') <> 'paused'
     or (select next_run from public.agent_status s join public.sales_agents a on a.id = s.agent_id where a.name = 'Deal Desk') <> '2026-12-13T17:15:00Z'
     or (select seen_at from public.remote_runner) is null then raise exception 'FAIL: agent status / runner heartbeat'; end if;
  -- Done: result saved, Zuhayr pushed; a late "running" can't reopen it.
  perform public.agent_feed_import(jsonb_build_array(jsonb_build_object('v', 1, 'agent', 'Remote runner', 'kind', 'status', 'title', 'Deal Desk ran',
    'data', jsonb_build_object('command_id', rid, 'status', 'done', 'steps', jsonb_build_array('Firing Deal Desk', 'Done'), 'result', '43 deals checked, 1 deposit waiting'))));
  perform public.remote_import(jsonb_build_array(jsonb_build_object('v', 1, 'agent', 'Remote runner', 'kind', 'status', 'title', 'late',
    'data', jsonb_build_object('command_id', rid, 'status', 'running'))));
  if (select status || '|' || result from public.remote_commands where id = rid) <> 'done|43 deals checked, 1 deposit waiting' then raise exception 'FAIL: done not saved or reopened'; end if;
  if not exists (select 1 from public.notifications where ref = 'remote:' || rid and title like 'Done: Run deal%') then raise exception 'FAIL: no push on done'; end if;
  -- The agent closed its handoff (brain-sync sets done) → the press is done.
  update public.agent_commands set status = 'done', done_at = now() where remote_id = rid2;
  if (select status from public.remote_commands where id = rid2) <> 'done' then raise exception 'FAIL: handoff done did not close the press'; end if;
  -- What the runner is sent: the open press, no amounts, no handoff text.
  j := public.remote_fire_text((select c.id from public.remote_commands c where c.kind = 'remind' and c.target = 'rls65-owe' order by c.created_at desc limit 1));
  if j ->> 'kind' <> 'remind' or j -> 'agents' <> '["Deal Desk"]'::jsonb or jsonb_array_length(j -> 'handoffs') <> 1 then raise exception 'FAIL: fire text %', j; end if;
  -- Strip uuids and timestamps first: a random uuid can contain "175". "_" is a LIKE wildcard, so check the key literally.
  if regexp_replace(regexp_replace(j::text, '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', '', 'gi'),
       '[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9:.+-]+', '', 'g') ~ '(^|[^0-9])175([^0-9]|$)'
     or strpos(j::text, '"_body"') > 0 then raise exception 'FAIL: fire text carries amounts or the handoff body'; end if;
  if public.remote_fire_text(rid) is not null then raise exception 'FAIL: fire text for a press that is not queued'; end if;
  -- remote-fire's answer: picked with the run link, or failed with why. Only a queued press.
  perform public.remote_fired(rid2, true, 'https://claude.ai/code/session_x');
  select c.id into rid2 from public.remote_commands c where c.kind = 'command' and c.target = 'LinkedIn' order by c.created_at desc limit 1;
  -- 0070: a helper press stays queued (never "Runner started"); only a drop goes to the runner.
  perform public.remote_fired(rid2, true, 'https://claude.ai/code/session_rls65');
  if (select status from public.remote_commands where id = rid2) <> 'queued' or (select session_url from public.remote_commands where id = rid2) is not null
     or (select steps ->> 0 from public.remote_commands where id = rid2) not like 'Queued · helper runs at %' then raise exception 'FAIL: remote_fired picked a helper press'; end if;
  insert into public.remote_commands (kind, target, payload) values ('drop', 'runner', '{"text": "rls65 drop"}') returning id into rid2;
  perform public.remote_fired(rid2, true, 'https://claude.ai/code/session_rls65');
  if (select status || '|' || session_url from public.remote_commands where id = rid2) <> 'picked|https://claude.ai/code/session_rls65'
     or (select steps ->> 0 from public.remote_commands where id = rid2) <> 'Runner started' then raise exception 'FAIL: remote_fired ok'; end if;
  perform public.remote_fired(rid2, false, null, 'Remote runner not connected yet');
  if (select status from public.remote_commands where id = rid2) <> 'picked' then raise exception 'FAIL: remote_fired changed a picked press'; end if;
  select c.id into rid2 from public.remote_commands c where c.kind = 'action' and c.target = 'follow' order by c.created_at desc limit 1;
  perform public.remote_fired(rid2, false, null, 'Remote runner not connected yet');
  if (select status || '|' || error from public.remote_commands where id = rid2) <> 'failed|Remote runner not connected yet' then raise exception 'FAIL: remote_fired failed'; end if;
  -- While one is picked: the sync kick goes once, then waits 2 minutes.
  delete from public.app_config where key = 'remote_sync_at';
  if not public.remote_sync_kick() or public.remote_sync_kick() then raise exception 'FAIL: remote_sync_kick not once per 2 minutes'; end if;
  -- The decisions file for brain-sync.
  if not exists (select 1 from jsonb_array_elements(public.remote_decisions_export()) e where e ->> 'key' = 'rep:00000000-0000-0000-0000-0000006500a3' and e ->> 'choice' = 'Hadi')
    then raise exception 'FAIL: decisions export'; end if;
  -- Expire: a 7-hour-old press fails.
  update public.remote_commands set created_at = now() - interval '7 hours', helper_at = now() - interval '2 hours' where kind = 'pause' and target = 'all' and status = 'queued';
  perform public.remote_commands_expire();
  if (select status from public.remote_commands where kind = 'pause' and target = 'all' order by created_at desc limit 1) <> 'failed' then raise exception 'FAIL: old press not expired'; end if;
end $$;

-- Partner (money on too), crew: nothing; anon: denied.
update public.settings set partner_money = true where id = 1;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
begin
  if public.cockpit_panel() is not null then raise exception 'FAIL: partner gets cockpit_panel (money)'; end if;
  -- partner_money on: grey tickets, no crew rows; can't assign or edit.
  if not exists (select 1 from jsonb_array_elements(public.schedule_extras(public.central_today(), public.central_today() + 62) -> 'grey') x
                   where x ->> 'id' = '00000000-0000-0000-0000-0000006500b2') then raise exception 'FAIL: partner (money on) misses grey tickets'; end if;
  if public.schedule_extras(public.central_today(), public.central_today() + 62) -> 'crew' <> '[]'::jsonb then raise exception 'FAIL: partner gets Needs crew rows'; end if;
  perform pg_temp.rls_expect($q$select public.booking_proposal_assign('00000000-0000-0000-0000-0000006500b2', null)$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.booking_proposal_edit('00000000-0000-0000-0000-0000006500b2', null, null, null, null)$q$, 'OWNER_ONLY');
  if exists (select 1 from public.remote_commands) or exists (select 1 from public.agent_status) or exists (select 1 from public.remote_runner)
     or exists (select 1 from public.remote_hot) then raise exception 'FAIL: partner reads cockpit tables'; end if;
  perform pg_temp.rls_expect($q$select public.remote_press('run', 'deal')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.remote_hot_seen('bp:x')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$insert into public.remote_commands (kind, target) values ('refresh', 'all')$q$, 'OWNER_ONLY');
end $$;
reset role;
update public.settings set partner_money = false where id = 1;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
begin
  if public.schedule_extras(public.central_today(), public.central_today() + 7) is not null then raise exception 'FAIL: partner (money off) gets grey tickets'; end if;
end $$;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
begin
  if public.cockpit_panel() is not null then raise exception 'FAIL: crew gets cockpit_panel'; end if;
  if public.schedule_extras(public.central_today(), public.central_today() + 7) is not null then raise exception 'FAIL: crew gets grey tickets'; end if;
  perform pg_temp.rls_expect($q$select public.booking_proposal_assign('00000000-0000-0000-0000-0000006500b2', null)$q$, 'OWNER_ONLY');
  if exists (select 1 from public.remote_commands) or exists (select 1 from public.agent_status) or exists (select 1 from public.remote_hot)
    then raise exception 'FAIL: crew reads cockpit tables'; end if;
  perform pg_temp.rls_expect($q$select public.remote_press('action', 'owes')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$insert into public.remote_commands (kind, target) values ('action', 'owes')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.remote_import('[]')$q$, 'permission denied');
end $$;
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
begin
  perform pg_temp.rls_expect($q$select count(*) from public.remote_commands$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select count(*) from public.agent_status$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.cockpit_panel()$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.remote_press('run', 'deal')$q$, 'permission denied');
end $$;

-- 66. A press with no run link is queued for the Remote helper (0066).
reset role;
set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
do $$
declare r uuid := '00000000-0000-0000-0000-0000000066a1';
begin
  insert into public.remote_commands (id, kind, target, status) values (r, 'run', 'Deal Desk', 'queued') on conflict (id) do nothing;
  perform public.remote_fired(r, true, null, null);
  -- 0070: it stays queued with the helper's next run time.
  if (select status from public.remote_commands where id = r) <> 'queued'
     or (select steps ->> (jsonb_array_length(steps) - 1) from public.remote_commands where id = r) not like 'Queued · helper runs at %' then
    raise exception 'FAIL: helper press not queued'; end if;
end $$;

-- 67. Everything lands on the Schedule (0067, F55). Grey tickets carry a type; Deal Desk wins and drops
-- never auto-book (texts still do); Confirm on a retainer makes the client's retainer + recurring rule and
-- its planned cycles show; a meeting is an owner-only entry (no crew tickets, no money) with a reminder
-- 1 h before that the deal clock can't close; a drop press goes to the runner (no agent handoff) with its
-- files; a claude/* branch file imports once only; crew and partner refused, money stripped for the partner.
reset role;
update public.settings set auto_book = true where id = 1;
insert into public.clients (id, name) values
  ('00000000-0000-0000-0000-0000006700c1', 'Rlssixtyseven Won'), ('00000000-0000-0000-0000-0000006700c2', 'Rlssixtyseven Texter')
on conflict (id) do nothing;
do $$
declare r jsonb;
begin
  if has_function_privilege('authenticated', 'public.feed_branch_import(jsonb)', 'execute')
     or has_function_privilege('authenticated', 'public.feed_branch_seen(jsonb)', 'execute')
     or has_function_privilege('authenticated', 'public.meeting_remind()', 'execute')
     or has_function_privilege('authenticated', 'public.remote_drop_kick()', 'execute')
     or has_function_privilege('authenticated', 'public.recurring_dates(date, int)', 'execute')
     or has_function_privilege('authenticated', 'public.bp_import_one(jsonb, text, text)', 'execute')
     or has_function_privilege('anon', 'public.booking_proposal_retainer(uuid, text, int, text, date, numeric, text, numeric)', 'execute')
     or has_function_privilege('anon', 'public.booking_proposal_meeting(uuid, date, text, int, text, text)', 'execute')
     or has_function_privilege('anon', 'public.owner_meeting_cancel(uuid)', 'execute') then
    raise exception 'FAIL: the app (or anon) can run a server-only F55 function'; end if;
  if not exists (select 1 from cron.job where jobname = 'crewhub-remote-drop' and command like '%remote_drop_kick%')
     or not exists (select 1 from cron.job where jobname = 'crewhub-meeting-remind' and command like '%meeting_remind%') then
    raise exception 'FAIL: F55 cron jobs missing'; end if;
  r := public.agent_feed_import(jsonb_build_array(
    jsonb_build_object('v', 1, 'agent', 'Deal Desk', 'kind', 'booking', 'title', 'Won: Rlssixtyseven Won', 'ref', 'rls67-won',
      'data', jsonb_build_object('type', 'shoot', 'client', 'Rlssixtyseven Won', 'date', (public.central_today() + 30)::text, 'time', '5 PM',
        'confidence', 'CONFIRMED', 'price', 1500, 'deposit', 750, 'service', 'Photo')),
    jsonb_build_object('v', 1, 'agent', 'Booking Scanner', 'kind', 'booking', 'title', 'Rlssixtyseven Texter said yes', 'ref', 'rls67-text',
      'data', jsonb_build_object('client', 'Rlssixtyseven Texter', 'date', (public.central_today() + 31)::text, 'time', '6 PM', 'confidence', 'CONFIRMED')),
    jsonb_build_object('v', 1, 'agent', 'Slate Drop', 'kind', 'booking', 'title', 'Retainer: Rlssixtyseven Retainer', 'ref', 'rls67-ret',
      'data', jsonb_build_object('type', 'retainer', 'client', 'Rlssixtyseven Retainer', 'cadence', 'every 2 weeks', 'weekday', 'Tue', 'time', '10 AM',
        'deliverables', jsonb_build_array('4 reels', '20 photos'), 'confidence', 'CONFIRMED', 'price', 1200)),
    jsonb_build_object('v', 1, 'agent', 'Slate Drop', 'kind', 'booking', 'title', 'Meeting: Rlssixtyseven Meet', 'ref', 'rls67-meet',
      'data', jsonb_build_object('type', 'meeting', 'with', 'Rlssixtyseven Meet', 'date', (public.central_today() + 2)::text, 'time', '3 PM',
        'minutes', 45, 'link', 'https://meet.example.test/rls67')),
    jsonb_build_object('v', 1, 'agent', 'Slate Drop', 'kind', 'booking', 'title', 'Edit: Rlssixtyseven Edit', 'ref', 'rls67-edit',
      'data', jsonb_build_object('type', 'edit', 'client', 'Rlssixtyseven Edit', 'date', (public.central_today() + 5)::text))));
  if (select count(*) from public.booking_proposals where client like 'Rlssixtyseven %') <> 5 then raise exception 'FAIL: F55 bookings not all in: %', r; end if;
  if not exists (select 1 from public.booking_proposals where client = 'Rlssixtyseven Won' and source = 'Deal Desk' and status = 'added'
                   and kind_of = 'shoot' and price = 1500 and deposit = 750 and won_by = 'Deal Desk' and confidence = 'CONFIRMED') then
    raise exception 'FAIL: confirmed Deal Desk win not booked (0085)'; end if;
  if not exists (select 1 from public.sales_finalizations where business = 'Rlssixtyseven Won' and auto and price = 1500 and deposit = 750) then
    raise exception 'FAIL: Deal Desk price or deposit lost (0085)'; end if;
  -- Undone (as auto_book_undo leaves it): grey again for the card checks below, and never booked again.
  delete from public.sales_finalizations where business = 'Rlssixtyseven Won';
  update public.booking_proposals set status = 'open', finalization_id = null, decided_at = null, auto_undone_at = now() where client = 'Rlssixtyseven Won';
  if not exists (select 1 from public.booking_proposals where client = 'Rlssixtyseven Texter' and status = 'added' and auto_booked_at is not null) then
    raise exception 'FAIL: auto-book from texts stopped working'; end if;
  if not exists (select 1 from public.booking_proposals where client = 'Rlssixtyseven Retainer' and source = 'Drop' and status = 'open' and day is null
                   and kind_of = 'retainer' and cadence = 'biweekly' and weekday = 2 and deliverables = '4 reels, 20 photos') then
    raise exception 'FAIL: drop retainer fields'; end if;
  if not exists (select 1 from public.booking_proposals where client = 'Rlssixtyseven Meet' and kind_of = 'meeting' and meet_with = 'Rlssixtyseven Meet'
                   and minutes = 45 and link = 'https://meet.example.test/rls67' and status = 'open') then
    raise exception 'FAIL: drop meeting fields'; end if;
  if (select kind_of from public.booking_proposals where client = 'Rlssixtyseven Edit') <> 'edit' then raise exception 'FAIL: edit type'; end if;
  -- An undone win and a CONFIRMED retainer stay waiting when auto-book runs again (0085: only shoots book themselves).
  perform public.auto_book_run();
  if exists (select 1 from public.booking_proposals where client in ('Rlssixtyseven Won', 'Rlssixtyseven Retainer') and status <> 'open') then
    raise exception 'FAIL: an undone win or a retainer was auto-booked'; end if;
  -- recurring_dates: biweekly every other week, monthly once a month.
  if public.retainer_label('biweekly', 2) <> '2 weeks on Tuesday' or public.bp_cadence('Monthly') <> 'monthly' or public.bp_weekday('sunday') <> 7 then
    raise exception 'FAIL: F55 parsing helpers'; end if;
end $$;

-- Branch files: imported once by blob sha; a non-claude branch is refused.
set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
do $$
declare
  f jsonb := jsonb_build_array(jsonb_build_object('branch', 'claude/rls67', 'path', 'Inbox/Slate/drop-rls67.json', 'sha', repeat('a6', 20),
    'rows', jsonb_build_array(jsonb_build_object('v', 1, 'agent', 'Slate Drop', 'kind', 'booking', 'title', 'Rlssixtyseven Branch', 'ref', 'rls67-branch',
      'data', jsonb_build_object('client', 'Rlssixtyseven Branch', 'date', (public.central_today() + 40)::text, 'confidence', 'CONFIRMED')))),
    jsonb_build_object('branch', 'main', 'path', 'Inbox/Slate/x.json', 'sha', repeat('b6', 20), 'rows', '[]'::jsonb));
  r jsonb;
begin
  r := public.feed_branch_import(f);
  if (r ->> 'files')::int <> 1 or (r ->> 'bad')::int <> 1 then raise exception 'FAIL: branch import first run %', r; end if;
  r := public.feed_branch_import(f);
  if (r ->> 'files')::int <> 0 or (r ->> 'seen')::int <> 1 or r -> 'feed' <> 'null'::jsonb then raise exception 'FAIL: branch file imported twice %', r; end if;
  if (select count(*) from public.booking_proposals where client = 'Rlssixtyseven Branch' and source = 'Drop' and status = 'open') <> 1 then
    raise exception 'FAIL: branch booking not one open Drop grey ticket'; end if;
  if public.feed_branch_seen(jsonb_build_array(repeat('a6', 20), repeat('c6', 20))) <> jsonb_build_array(repeat('a6', 20)) then
    raise exception 'FAIL: feed_branch_seen'; end if;
end $$;

-- Owner: types on the Schedule, retainer confirm, meeting confirm, a drop press.
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
declare
  x jsonb;
  g jsonb;
  r jsonb;
  pid uuid;
  mid uuid;
  rid uuid;
  c jsonb;
begin
  x := public.schedule_extras(public.central_today(), public.central_today() + 60);
  select e into g from jsonb_array_elements(x -> 'grey') e where e ->> 'client' = 'Rlssixtyseven Won';
  if g is null or g ->> 'type' <> 'shoot' or (g ->> 'price')::numeric <> 1500 or g ->> 'won_by' <> 'Deal Desk' or g ->> 'app' <> 'Deal Desk' then
    raise exception 'FAIL: owner grey card for the win %', g; end if;
  select e into g from jsonb_array_elements(x -> 'grey') e where e ->> 'client' = 'Rlssixtyseven Retainer';
  if g is null or g ->> 'type' <> 'retainer' or g ->> 'cadence' <> 'biweekly' or g ->> 'app' <> 'Drop' then raise exception 'FAIL: retainer grey card %', g; end if;
  -- Retainer confirm → client_retainers + recurring rule; planned cycles show.
  pid := (select id from public.booking_proposals where client = 'Rlssixtyseven Retainer');
  r := public.booking_proposal_retainer(pid, null, null, null, null, 3, null, null);
  if r ->> 'text' <> 'Retainer set: every 2 weeks on Tuesday' then raise exception 'FAIL: retainer answer %', r; end if;
  rid := (r ->> 'retainer_id')::uuid;
  if (select monthly from public.client_retainers where id = rid) <> 1200 then raise exception 'FAIL: retainer monthly'; end if;
  if not exists (select 1 from public.recurring_shoots where id = (r ->> 'rule_id')::uuid and retainer_id = rid and cadence = 'biweekly'
                   and weekdays = array[2] and start_time = '10:00' and hours = 3 and deliverables = '4 reels, 20 photos' and active) then
    raise exception 'FAIL: retainer rule'; end if;
  if (select status from public.booking_proposals where id = pid) <> 'added' then raise exception 'FAIL: retainer ticket still open'; end if;
  -- Confirming again (another grey for the same client) updates the same retainer and rule.
  x := public.schedule_extras(public.central_today(), public.central_today() + 60);
  if (select count(*) from jsonb_array_elements(x -> 'planned') e where e ->> 'rule_id' = r ->> 'rule_id') not between 2 and 3
     or exists (select 1 from jsonb_array_elements(x -> 'planned') e where e ->> 'rule_id' = r ->> 'rule_id'
                  and ((e ->> 'day')::date > public.central_today() + 27 or extract(isodow from (e ->> 'day')::date) <> 2)) then
    raise exception 'FAIL: planned placeholders %', x -> 'planned'; end if;
  -- Meeting confirm → owner_meetings, no tickets, no finalize.
  pid := (select id from public.booking_proposals where client = 'Rlssixtyseven Meet');
  perform pg_temp.rls_expect(format($q$select public.booking_proposal_meeting(%L, public.central_today() + 2, 'soon', 30, null, null)$q$, pid), 'BAD_TIME');
  perform pg_temp.rls_expect(format($q$select public.booking_proposal_meeting(%L, public.central_today() + 2, '15:00', 30, null, 'http://x')$q$, pid), 'BAD_LINK');
  mid := public.booking_proposal_meeting(pid, public.central_today() + 2, '15:00', 45, 'Office', 'https://meet.example.test/rls67');
  if (select finalization_id from public.booking_proposals where id = pid) is not null
     or exists (select 1 from public.sales_finalizations f where f.business = 'Rlssixtyseven Meet')
     or exists (select 1 from public.tickets t where t.title like 'Rlssixtyseven Meet%') then raise exception 'FAIL: meeting made crew work'; end if;
  x := public.schedule_extras(public.central_today(), public.central_today() + 60);
  select e into c from jsonb_array_elements(x -> 'meetings') e where (e ->> 'id')::uuid = mid;
  if c is null or c ->> 'start_time' <> '15:00' or c ? 'price' or c ->> 'link' <> 'https://meet.example.test/rls67' then raise exception 'FAIL: meeting on the Schedule %', c; end if;
  -- Drop press: to the runner, files kept, no agent handoff; bad links and empty drops refused.
  r := public.remote_press('drop', 'anything', jsonb_build_object('text', 'Rls67 three bookings in here', 'files', jsonb_build_array(
         jsonb_build_object('name', 'chat<1>.png', 'mime', 'image/png', 'signed_url', 'https://rls.supabase.co/storage/v1/object/sign/drops/u/chat1.png?token=t'))));
  if r ->> 'kind' <> 'drop' or r ->> 'target' <> 'runner' or r -> 'agents' <> '[]'::jsonb then raise exception 'FAIL: drop press %', r; end if;
  if exists (select 1 from public.agent_commands a where a.remote_id = (r ->> 'id')::uuid) then raise exception 'FAIL: drop press made an agent handoff'; end if;
  if (select payload -> 'files' -> 0 ->> 'name' from public.remote_commands where id = (r ->> 'id')::uuid) <> 'chat1.png' then raise exception 'FAIL: drop file name not cleaned'; end if;
  perform pg_temp.rls_expect($q$select public.remote_press('drop', 'runner', '{"files": [{"name": "a", "signed_url": "https://evil.test/a"}]}'::jsonb)$q$, 'BAD_FILE');
  perform pg_temp.rls_expect($q$select public.remote_press('drop', 'runner', '{}'::jsonb)$q$, 'EMPTY');
end $$;
reset role;
do $$
declare
  r jsonb := (select to_jsonb(c) from public.remote_commands c where c.kind = 'drop' and c.payload ->> 'text' = 'Rls67 three bookings in here');
  m uuid;
  t timestamptz := now() + interval '30 minutes';
begin
  if public.remote_fire_text((r ->> 'id')::uuid) -> 'payload' -> 'files' -> 0 ->> 'signed_url' not like 'https://rls.supabase.co/storage/v1/object/sign/drops/%'
     or public.remote_label('drop', 'runner', r -> 'payload') <> 'Drop · 1 file' then raise exception 'FAIL: runner does not get the drop files'; end if;
  -- Meeting in 30 min → one reminder + push; the deal clock can't close it.
  insert into public.owner_meetings (id, title, meet_with, day, start_time, minutes)
  values ('00000000-0000-0000-0000-0000006700e1', 'Meeting: Rls67 Soon', 'Rls67 Soon', (t at time zone 'America/Chicago')::date,
          to_char(t at time zone 'America/Chicago', 'HH24:MI'), 30) on conflict (id) do nothing;
  perform public.meeting_remind();
  if not exists (select 1 from public.deal_reminders where lead_id = 'mtg:00000000-0000-0000-0000-0000006700e1' and kind = 'meeting' and done_at is null)
     or (select reminded_at from public.owner_meetings where id = '00000000-0000-0000-0000-0000006700e1') is null then
    raise exception 'FAIL: meeting reminder not made'; end if;
  update public.deal_reminders set done_at = now(), done_how = 'auto' where lead_id = 'mtg:00000000-0000-0000-0000-0000006700e1';
  if (select done_at from public.deal_reminders where lead_id = 'mtg:00000000-0000-0000-0000-0000006700e1') is not null then
    raise exception 'FAIL: the deal clock closed a meeting reminder'; end if;
  -- Storage (staging / prod only): the drops bucket is private with owner-only policies.
  if to_regclass('storage.buckets') is not null then
    if not exists (select 1 from storage.buckets where id = 'drops' and not public)
       or (select count(*) from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname like 'drops_owner_%'
             and coalesce(qual, with_check) like '%is_owner()%') <> 3 then
      raise exception 'FAIL: drops bucket not private / owner-only'; end if;
  end if;
end $$;

-- Partner with money on: grey tickets without price or who won; no meetings, no planned. Crew: nothing.
update public.settings set partner_money = true where id = 1;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
declare x jsonb := public.schedule_extras(public.central_today(), public.central_today() + 60);
begin
  if not exists (select 1 from jsonb_array_elements(x -> 'grey') e where e ->> 'client' = 'Rlssixtyseven Won' and e -> 'price' = 'null'::jsonb
                   and e -> 'won_by' = 'null'::jsonb and e -> 'deposit' = 'null'::jsonb) then raise exception 'FAIL: partner sees price on a grey ticket'; end if;
  if x -> 'meetings' <> '[]'::jsonb or x -> 'planned' <> '[]'::jsonb then raise exception 'FAIL: partner sees meetings or planned'; end if;
  if exists (select 1 from public.owner_meetings) or exists (select 1 from public.feed_branch_imports) then raise exception 'FAIL: partner reads F55 tables'; end if;
  perform pg_temp.rls_expect(format($q$select public.booking_proposal_retainer(%L, 'weekly', 1, null, null, null, null, null)$q$,
    (select id from public.booking_proposals where client = 'Rlssixtyseven Won')), 'OWNER_ONLY');
end $$;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
begin
  if public.schedule_extras(public.central_today(), public.central_today() + 60) is not null then raise exception 'FAIL: crew gets schedule extras'; end if;
  if exists (select 1 from public.owner_meetings) or exists (select 1 from public.feed_branch_imports)
     or exists (select 1 from public.booking_proposals) then raise exception 'FAIL: crew reads F55 rows'; end if;
  perform pg_temp.rls_expect($q$select public.booking_proposal_meeting('00000000-0000-0000-0000-000000000000', current_date + 1, '10:00', 30, null, null)$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.owner_meeting_cancel('00000000-0000-0000-0000-0000006700e1')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.remote_press('drop', 'runner', '{"text": "x"}'::jsonb)$q$, 'OWNER_ONLY');
end $$;
reset role;
update public.settings set partner_money = false where id = 1;

-- 68. Never miss a shoot (0068, F57). Reminders fire once, respect their hours and skip when there's
-- nothing; the calendar export is owner-only with no money; the .ics feed token works and rotates;
-- auto-book defaults to off; scanner sources and kind_of land grey; agent re-sends update one grey ticket.
-- Test shoots sit 300+ days out so live rows never get in the way.
reset role;
update public.autopilot_switches set enabled = true where key in ('night_before', 'unassigned_alarm', 'grey_nudge', 'call_time');
insert into public.shoots (id, client_id, title, kind, day, start_time, call_time, end_time, place, status) values
  ('00000000-0000-0000-0000-0000006805a1', '00000000-0000-0000-0000-00000000c11e', 'Rls68 night', 'Video', public.central_today() + 301, '2 PM', null, null, null, 'scheduled'),
  ('00000000-0000-0000-0000-0000006805a2', '00000000-0000-0000-0000-00000000c11e', 'Rls68 open', 'Photo', public.central_today() + 310, '3 PM', null, null, '9 Elm St', 'scheduled'),
  ('00000000-0000-0000-0000-0000006805a3', '00000000-0000-0000-0000-00000000c11e', 'Rls68 call', 'Video', public.central_today() + 320, '2 PM', '1 PM', null, '1 Main St, Plano TX', 'scheduled'),
  ('00000000-0000-0000-0000-0000006805a4', '00000000-0000-0000-0000-00000000c11e', 'Rls68 cal', 'Video', public.central_today() + 10, '2 PM', null, '4 PM', '5 Oak Ave', 'scheduled'),
  ('00000000-0000-0000-0000-0000006805a5', '00000000-0000-0000-0000-00000000c11e', 'Rls68 gone', 'Photo', public.central_today() + 11, '10 AM', null, null, null, 'cancelled')
on conflict (id) do nothing;
insert into public.tickets (id, shoot_id, client_id, part, title, day, status, person_id) values
  ('00000000-0000-0000-0000-0000006808f1', '00000000-0000-0000-0000-0000006805a1', '00000000-0000-0000-0000-00000000c11e', 'shoot', 'Rls68 night', public.central_today() + 301, 'open', null),
  ('00000000-0000-0000-0000-0000006808f2', '00000000-0000-0000-0000-0000006805a2', '00000000-0000-0000-0000-00000000c11e', 'shoot', 'Rls68 open', public.central_today() + 310, 'open', null),
  ('00000000-0000-0000-0000-0000006808f3', '00000000-0000-0000-0000-0000006805a3', '00000000-0000-0000-0000-00000000c11e', 'shoot', 'Rls68 call', public.central_today() + 320, 'grabbed', '00000000-0000-0000-0000-0000000000c1'),
  ('00000000-0000-0000-0000-0000006808f4', '00000000-0000-0000-0000-0000006805a4', '00000000-0000-0000-0000-00000000c11e', 'shoot', 'Rls68 cal', public.central_today() + 10, 'grabbed', '00000000-0000-0000-0000-0000000000c1')
on conflict (id) do nothing;
insert into public.owner_meetings (id, title, meet_with, day, start_time, minutes) values
  ('00000000-0000-0000-0000-0000006800e1', 'Meeting: Rls68 Bob', 'Rls68 Bob', public.central_today() + 301, '18:00', 30),
  ('00000000-0000-0000-0000-0000006800e2', 'Meeting: Rls68 Cal', 'Rls68 Cal', public.central_today() + 12, '09:30', 45)
on conflict (id) do nothing;
do $$
declare
  d date := public.central_today() + 300;          -- the night before shoot 5a1
  s2 timestamptz := (public.central_today() + 310 + time '15:00') at time zone 'America/Chicago';
  d3 date := public.central_today() + 320;
  g date := public.central_today() + 305;
  n jsonb;
  ev jsonb;
  e jsonb;
begin
  -- Server only, and the cron job.
  if has_function_privilege('authenticated', 'public.shoot_reminders(timestamptz)', 'execute')
     or has_function_privilege('authenticated', 'public.remind_night_before(timestamptz)', 'execute')
     or has_function_privilege('authenticated', 'public.remind_unassigned(timestamptz)', 'execute')
     or has_function_privilege('authenticated', 'public.remind_grey(timestamptz)', 'execute')
     or has_function_privilege('authenticated', 'public.remind_call_time(timestamptz)', 'execute')
     or has_function_privilege('authenticated', 'public.rm_send(text, text, text, text)', 'execute')
     or has_function_privilege('authenticated', 'public.cal_events(int)', 'execute')
     or has_function_privilege('authenticated', 'public.calendar_feed_events(text)', 'execute')
     or has_function_privilege('anon', 'public.calendar_export(int)', 'execute')
     or has_function_privilege('anon', 'public.calendar_feed_get()', 'execute') then
    raise exception 'FAIL: the app (or anon) can run a server-only F57 function'; end if;
  if not exists (select 1 from cron.job where jobname = 'crewhub-shoot-reminders' and command like '%shoot_reminders%') then
    raise exception 'FAIL: F57 cron job missing'; end if;
  -- Auto-book: off by default, turned off once (marked).
  if (select column_default from information_schema.columns where table_schema = 'public' and table_name = 'settings' and column_name = 'auto_book') <> 'false'
     or not exists (select 1 from public.autopilot_marks where key = 'f57:auto_book_off') then raise exception 'FAIL: auto_book not off by default'; end if;

  -- Night before: off → nothing; wrong hour → nothing; 8 PM → once; nothing tomorrow → skipped.
  update public.autopilot_switches set enabled = false where key = 'night_before';
  if public.remind_night_before((d + time '20:05') at time zone 'America/Chicago') <> 0 then raise exception 'FAIL: night-before ran while off'; end if;
  update public.autopilot_switches set enabled = true where key = 'night_before';
  if public.remind_night_before((d + time '19:05') at time zone 'America/Chicago') <> 0 then raise exception 'FAIL: night-before before 8 PM'; end if;
  if public.remind_night_before((d + time '20:05') at time zone 'America/Chicago') <> 1 then raise exception 'FAIL: night-before not sent'; end if;
  if public.remind_night_before((d + time '20:35') at time zone 'America/Chicago') <> 0 then raise exception 'FAIL: night-before sent twice'; end if;
  select to_jsonb(x) into n from public.notifications x
   where x.person_id = '00000000-0000-0000-0000-0000000000a1' and x.ref = 'nightbefore:' || (d + 1) order by created_at desc limit 1;
  if n is null or n ->> 'title' <> 'Tomorrow: 1 shoot, 1 meeting' or n ->> 'link' <> '?tab=schedule'
     or n ->> 'body' not like '2 PM RLS Test Client – missing no crew, no address, no brief. 6 PM Meeting with Rls68 Bob.%' then
    raise exception 'FAIL: night-before Inbox item %', n; end if;
  if public.remind_night_before((public.central_today() + 333 + time '20:05') at time zone 'America/Chicago') <> 0
     or exists (select 1 from public.autopilot_marks where key = 'nb:' || (public.central_today() + 334)) then raise exception 'FAIL: night-before sent for an empty day'; end if;

  -- Unassigned: 30 h before → once that day; again within 24 h; never at night.
  if public.remind_unassigned(s2 - interval '30 hours') <> 1 then raise exception 'FAIL: no-crew alarm not sent'; end if;
  if public.remind_unassigned(s2 - interval '29 hours') <> 0 then raise exception 'FAIL: no-crew alarm twice in a day'; end if;
  if public.remind_unassigned(s2 - interval '20 hours') <> 1 then raise exception 'FAIL: no-crew alarm not sent again at 24 h'; end if;
  if public.remind_unassigned(s2 - interval '19 hours') <> 0 then raise exception 'FAIL: 24 h alarm twice'; end if;
  if public.remind_unassigned(s2 - interval '12 hours') <> 0 then raise exception 'FAIL: no-crew alarm at 3 AM'; end if;
  if not exists (select 1 from public.notifications where person_id = '00000000-0000-0000-0000-0000000000a1'
                   and ref = 'unassigned:00000000-0000-0000-0000-0000006805a2' and link = '?tab=schedule&section=nc-00000000-0000-0000-0000-0000006805a2') then
    raise exception 'FAIL: no-crew alarm does not open the Needs crew row'; end if;

  -- Grey nudge: 10 AM and 6 PM only, once each; nothing older than 12 h → nothing.
  insert into public.booking_proposals (source, source_id, client, day, status, created_at)
  values ('Messages', 'rls68-old', 'Rlssixtyeight Old', public.central_today() + 40, 'open', now() - interval '13 hours') on conflict do nothing;
  if public.remind_grey((g + time '11:03') at time zone 'America/Chicago') <> 0 then raise exception 'FAIL: grey nudge at 11 AM'; end if;
  if public.remind_grey((g + time '10:03') at time zone 'America/Chicago') <> 1 then raise exception 'FAIL: grey nudge not sent'; end if;
  if public.remind_grey((g + time '10:33') at time zone 'America/Chicago') <> 0 then raise exception 'FAIL: grey nudge twice'; end if;
  if public.remind_grey((g + time '18:03') at time zone 'America/Chicago') <> 1 then raise exception 'FAIL: 6 PM grey nudge'; end if;
  if public.remind_grey(timestamptz '2020-01-01 10:03 America/Chicago') <> 0 then raise exception 'FAIL: grey nudge with nothing waiting'; end if;
  if not exists (select 1 from public.notifications where person_id = '00000000-0000-0000-0000-0000000000a1'
                   and ref = 'greynudge:' || g || ':am' and link = '?tab=schedule&section=grey' and body like 'Oldest: %') then
    raise exception 'FAIL: grey nudge text or link'; end if;

  -- Day-of: 2 h before the call time, once, with a maps link.
  if public.remind_call_time((d3 + time '10:30') at time zone 'America/Chicago') <> 0 then raise exception 'FAIL: call time reminder too early'; end if;
  if public.remind_call_time((d3 + time '11:30') at time zone 'America/Chicago') <> 1 then raise exception 'FAIL: call time reminder not sent'; end if;
  if public.remind_call_time((d3 + time '11:45') at time zone 'America/Chicago') <> 0 then raise exception 'FAIL: call time reminder twice'; end if;
  select to_jsonb(x) into n from public.notifications x where x.person_id = '00000000-0000-0000-0000-0000000000a1'
     and x.ref = 'calltime:00000000-0000-0000-0000-0000006805a3' order by created_at desc limit 1;
  if n ->> 'title' <> 'Call time 1 PM: RLS Test Client' or n ->> 'link' <> '?tab=schedule&shoot=00000000-0000-0000-0000-0000006805a3'
     or n ->> 'body' not like '%query=1%20Main%20St%2C%20Plano%20TX%' or n ->> 'body' not like '%Crew: Test%' then
    raise exception 'FAIL: call time reminder text %', n; end if;
  if jsonb_typeof(public.shoot_reminders()) <> 'object' then raise exception 'FAIL: shoot_reminders'; end if;

  -- Calendar export (server): confirmed + cancelled shoots and meetings, keyed n9:<id>, no money.
  ev := public.cal_events(60);
  select x into e from jsonb_array_elements(ev) x where x ->> 'key' = 'n9:00000000-0000-0000-0000-0000006805a4';
  if e is null or e ->> 'title' <> 'RLS Test Client · Video' or (e ->> 'cancelled')::boolean or e ->> 'location' <> '5 Oak Ave'
     or e ->> 'start' !~ ('^' || (public.central_today() + 10) || 'T14:00:00-0[56]:00$') or e ->> 'end' !~ 'T16:00:00-0[56]:00$'
     or e ->> 'description' not like '%Crew: Test%' or e ->> 'description' not like '%section=brief&shoot=00000000-0000-0000-0000-0000006805a4%' then
    raise exception 'FAIL: calendar shoot event %', e; end if;
  if not exists (select 1 from jsonb_array_elements(ev) x where x ->> 'key' = 'n9:00000000-0000-0000-0000-0000006805a5' and (x ->> 'cancelled')::boolean)
     or not exists (select 1 from jsonb_array_elements(ev) x where x ->> 'key' = 'n9:00000000-0000-0000-0000-0000006800e2' and x ->> 'kind' = 'meeting'
                      and x ->> 'title' = 'Rls68 Cal · Meeting' and x ->> 'end' like '%T10:15:00%') then raise exception 'FAIL: calendar cancelled or meeting'; end if;
  if exists (select 1 from jsonb_array_elements(ev) x where x ->> 'key' = 'n9:00000000-0000-0000-0000-0000006805a3') then raise exception 'FAIL: calendar past 60 days'; end if;
  if ev::text ~* '"(price|deposit|amount|rate|pay[a-z_]*|job_value|collected)"' or ev::text like '%$%' then raise exception 'FAIL: money in the calendar export'; end if;
end $$;

-- Owner: export, feed token (same twice, rotate changes it).
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
create temp table if not exists rls68_tok (k text primary key, tok text);
grant all on rls68_tok to authenticated, service_role;
do $$
declare a text; b text; c text;
begin
  if jsonb_typeof(public.calendar_export(30)) <> 'array' then raise exception 'FAIL: owner calendar export'; end if;
  a := public.calendar_feed_get(); b := public.calendar_feed_get();
  if a !~ '^[0-9a-f]{48}$' or a <> b then raise exception 'FAIL: feed token %/%', a, b; end if;
  c := public.calendar_feed_rotate();
  if c = a or c !~ '^[0-9a-f]{48}$' or (select token from public.owner_calendar_feed) <> c then raise exception 'FAIL: feed token rotate'; end if;
  insert into rls68_tok values ('old', a), ('new', c);
end $$;
reset role;
do $$
begin
  if public.calendar_feed_events((select tok from rls68_tok where k = 'old')) is not null then raise exception 'FAIL: old feed token still works'; end if;
  if jsonb_typeof(public.calendar_feed_events((select tok from rls68_tok where k = 'new'))) <> 'array' then raise exception 'FAIL: feed token refused'; end if;
  if public.calendar_feed_events('nope') is not null or public.calendar_feed_events(null) is not null
     or public.calendar_feed_events(upper(repeat('0', 48))) is not null then raise exception 'FAIL: bad feed token accepted'; end if;
end $$;
-- Partner and crew: no export, no token, no rows.
update public.settings set partner_money = true where id = 1;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
begin
  perform pg_temp.rls_expect($q$select public.calendar_export(60)$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.calendar_feed_get()$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.calendar_feed_rotate()$q$, 'OWNER_ONLY');
  if exists (select 1 from public.owner_calendar_feed) then raise exception 'FAIL: partner reads the feed token'; end if;
end $$;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
begin
  perform pg_temp.rls_expect($q$select public.calendar_export(60)$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.calendar_feed_get()$q$, 'OWNER_ONLY');
  if exists (select 1 from public.owner_calendar_feed) or exists (select 1 from public.autopilot_switches) then raise exception 'FAIL: crew reads F57 rows'; end if;
end $$;
reset role;
update public.settings set partner_money = false where id = 1;

-- Scanner sources and kind_of: grey, never auto-booked (even with auto-book on); a re-send moves the
-- same ticket. Agent bookings: agent + data.id is one ticket; same client + date from another agent too.
update public.settings set auto_book = true where id = 1;
do $$
declare
  d date := public.central_today() + 50;
  r jsonb;
  pid uuid;
begin
  perform public.booking_proposals_import(jsonb_build_array(
    jsonb_build_object('source', 'Gmail', 'id', 'rls68-gm', 'who', 'Rlssixtyeight Mail', 'date', d::text, 'time', '3 PM', 'said', 'CONFIRMED: see you then', 'kind_of', 'meeting'),
    jsonb_build_object('source', 'Thumbtack', 'id', 'rls68-tt', 'who', 'Rlssixtyeight Tack', 'date', (d + 1)::text, 'time', '5 PM', 'confidence', 'CONFIRMED', 'type', 'Headshots'),
    jsonb_build_object('source', 'Instagram', 'id', 'rls68-ig', 'who', 'Rlssixtyeight Gram', 'date', (d + 2)::text, 'kind_of', 'edit'),
    jsonb_build_object('source', 'Slack', 'id', 'rls68-sl', 'who', 'Rlssixtyeight Slack', 'date', (d + 3)::text),
    jsonb_build_object('source', 'WhatsApp', 'id', 'rls68-wa', 'who', 'Rlssixtyeight Whats', 'date', (d + 4)::text, 'kind_of', 'retainer'),
    jsonb_build_object('source', 'Lead', 'id', 'rls68-no', 'who', 'Rlssixtyeight Nope', 'date', (d + 5)::text)));
  if (select count(*) from public.booking_proposals where client like 'Rlssixtyeight %' and status = 'open'
        and source in ('Gmail', 'Thumbtack', 'Instagram', 'Slack', 'WhatsApp')) <> 5
     or exists (select 1 from public.booking_proposals where client = 'Rlssixtyeight Nope') then raise exception 'FAIL: scanner sources'; end if;
  if (select kind_of from public.booking_proposals where source = 'Gmail' and source_id = 'rls68-gm') <> 'meeting'
     or (select kind_of || '|' || kind from public.booking_proposals where source = 'Thumbtack' and source_id = 'rls68-tt') <> 'shoot|Headshots'
     or (select kind_of from public.booking_proposals where source = 'Instagram' and source_id = 'rls68-ig') <> 'edit'
     or (select kind_of from public.booking_proposals where source = 'WhatsApp' and source_id = 'rls68-wa') <> 'retainer' then raise exception 'FAIL: scanner kind_of'; end if;
  -- Re-send: same id, new time and place → the same ticket.
  perform public.booking_proposals_import(jsonb_build_array(
    jsonb_build_object('source', 'Thumbtack', 'id', 'rls68-tt', 'who', 'Rlssixtyeight Tack', 'date', (d + 1)::text, 'time', '6 PM', 'place', 'Frisco', 'confidence', 'CONFIRMED')));
  if (select count(*) from public.booking_proposals where client = 'Rlssixtyeight Tack') <> 1
     or (select start_time || '|' || place || '|' || status from public.booking_proposals where client = 'Rlssixtyeight Tack') <> '6 PM|Frisco|open' then
    raise exception 'FAIL: scanner re-send'; end if;
  -- Agents: data.id keys it; title, time and date can change.
  perform public.agent_feed_import(jsonb_build_array(jsonb_build_object('v', 1, 'agent', 'Closer', 'kind', 'booking', 'title', 'Rlssixtyeight Agent booked',
    'data', jsonb_build_object('id', 'rls68-a1', 'client', 'Rlssixtyeight Agent', 'date', (d + 10)::text, 'time', '1 PM'))));
  perform public.agent_feed_import(jsonb_build_array(jsonb_build_object('v', 1, 'agent', 'Closer', 'kind', 'booking', 'title', 'Rlssixtyeight Agent moved to 4',
    'data', jsonb_build_object('id', 'rls68-a1', 'client', 'Rlssixtyeight Agent', 'date', (d + 11)::text, 'time', '4 PM', 'type', 'meeting'))));
  if (select count(*) from public.booking_proposals where client = 'Rlssixtyeight Agent') <> 1
     or (select day || '|' || start_time || '|' || kind_of from public.booking_proposals where client = 'Rlssixtyeight Agent') <> (d + 11) || '|4 PM|meeting'
     or (select count(*) from public.agent_reports r join public.sales_agents a on a.id = r.agent_id where a.name = 'Closer' and r.ref = 'bk:rls68-a1') <> 1 then
    raise exception 'FAIL: agent re-send made a second ticket'; end if;
  -- Another agent, no data.id, same client and date → still one ticket.
  perform public.agent_feed_import(jsonb_build_array(jsonb_build_object('v', 1, 'agent', 'Email Manager', 'kind', 'booking', 'title', 'Rlssixtyeight Agent by email',
    'data', jsonb_build_object('client', 'Rlssixtyeight Agent', 'date', (d + 11)::text, 'confidence', 'CONFIRMED'))));
  if (select count(*) from public.booking_proposals where client = 'Rlssixtyeight Agent') <> 1
     or (select confidence from public.booking_proposals where client = 'Rlssixtyeight Agent') <> 'CONFIRMED' then raise exception 'FAIL: client + date dedupe'; end if;
  perform public.auto_book_run();
  if exists (select 1 from public.booking_proposals where client like 'Rlssixtyeight %' and source in ('Gmail', 'Thumbtack', 'Instagram', 'Slack', 'WhatsApp') and status <> 'open') then
    raise exception 'FAIL: a scanner row was auto-booked'; end if;
end $$;
update public.settings set auto_book = false where id = 1;


-- 69. Stats (0069, F58). stats_board(p): crew get null; the partner gets counts but no money unless
-- partner_money; the owner gets every key. Numbers checked on fixed fixtures in March 2001 (a custom
-- range nothing real falls in), incl. Central-time edges: a lead at 23:30 on Mar 31 counts in March,
-- one at 00:30 on Apr 1 does not. Period math: week / month / quarter windows for a known day.
reset role;
insert into public.leads_mirror (notion_id, business, status, warm, job_value, source, deal_stage, deal_type, collected, paid_on,
                                 lead_cost, notion_created_at, notes, edited_at) values
  ('rls69-alpha', 'Rls69 Alpha', 'Won', false, 2000, 'Thumbtack', 'Booked', 'Video', 2000, '2001-03-10', 50,
   '2001-03-02 10:00 America/Chicago', null, '2001-03-10 10:00 America/Chicago'),
  ('rls69-beta', 'Rls69 Beta', 'Lost', false, 1000, 'LinkedIn', 'Lost', 'Photo', null, null, null,
   '2001-03-04 10:00 America/Chicago', '[REPLIED] then [LOST] went with a cheaper studio', '2001-03-20 10:00 America/Chicago'),
  ('rls69-alpha-old', 'Rls69 Alpha', 'Won', false, 500, 'Referral', 'Closed-out', 'Photo', 500, '2001-01-20', null,
   '2001-01-02 10:00 America/Chicago', null, '2001-01-20 10:00 America/Chicago'),
  ('rls69-edge-in', 'Rls69 Edge In', 'Contacted', false, null, 'Cold email', null, null, null, null, null,
   '2001-03-31 23:30 America/Chicago', null, '2001-03-31 23:30 America/Chicago'),
  ('rls69-edge-out', 'Rls69 Edge Out', 'Contacted', false, null, 'Cold email', null, null, null, null, null,
   '2001-04-01 00:30 America/Chicago', null, '2001-04-01 00:30 America/Chicago')
on conflict (notion_id) do nothing;
insert into public.deal_stage_log (lead_id, stage, at) values
  ('rls69-alpha', 'Quoted', '2001-03-03 12:00 America/Chicago'), ('rls69-alpha', 'Booked', '2001-03-05 12:00 America/Chicago'),
  ('rls69-beta', 'Quoted', '2001-03-06 12:00 America/Chicago'), ('rls69-beta', 'Lost', '2001-03-20 12:00 America/Chicago'),
  ('rls69-alpha-old', 'Booked', '2001-01-15 12:00 America/Chicago');
insert into public.shoots (id, title, kind, day, status) values
  ('00000000-0000-0000-0000-0000006900a1', 'Rls69 Alpha shoot', 'Video', '2001-03-12', 'done') on conflict (id) do nothing;
insert into public.shoot_leads (shoot_id, lead_notion_id) values ('00000000-0000-0000-0000-0000006900a1', 'rls69-alpha') on conflict do nothing;
insert into public.tickets (id, group_id, shoot_id, part, title, day, due, status, person_id, delivered_at) values
  ('00000000-0000-0000-0000-0000006900f1', '00000000-0000-0000-0000-0000006900aa', '00000000-0000-0000-0000-0000006900a1', 'shoot', 'Rls69 shoot', '2001-03-12', null, 'done', '00000000-0000-0000-0000-0000000000c1', null),
  ('00000000-0000-0000-0000-0000006900f2', '00000000-0000-0000-0000-0000006900aa', null, 'edit', 'Rls69 edit', null, '2001-03-15', 'done', '00000000-0000-0000-0000-0000000000c1', '2001-03-14 15:00 America/Chicago')
on conflict (id) do nothing;
insert into public.hours (id, person_id, shoot_id, date, hours) values
  ('00000000-0000-0000-0000-0000006900e1', '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000006900a1', '2001-03-12', 4)
on conflict (id) do nothing;
insert into public.hours (id, person_id, ticket_id, date, hours) values
  ('00000000-0000-0000-0000-0000006900e2', '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000006900f2', '2001-03-13', 2)
on conflict (id) do nothing;
insert into public.hours_pay (hours_id, status, rate_at_time) values
  ('00000000-0000-0000-0000-0000006900e1', 'paid', 30), ('00000000-0000-0000-0000-0000006900e2', 'approved', 30)
on conflict (hours_id) do update set status = excluded.status, rate_at_time = excluded.rate_at_time;
do $$
begin
  if has_function_privilege('authenticated', 'public.st_deals()', 'execute') or has_function_privilege('authenticated', 'public.st_hours()', 'execute')
     or has_function_privilege('anon', 'public.stats_board(jsonb)', 'execute') or has_function_privilege('anon', 'public.stats_goal_set(numeric)', 'execute') then
    raise exception 'FAIL: the app (or anon) can run a server-only stats function'; end if;
  -- Period math (Central dates): Sun 2026-12-13.
  if (select row(d0, d1)::text from public.st_period('{"period":"week"}', '2026-12-13')) <> '(2026-12-07,2026-12-13)'
     or (select row(d0, d1)::text from public.st_period('{"period":"month"}', '2026-12-13')) <> '(2026-12-01,2026-12-31)'
     or (select row(d0, d1)::text from public.st_period('{"period":"quarter"}', '2026-12-13')) <> '(2026-10-01,2026-12-31)'
     or (select row(d0, d1)::text from public.st_period('{"period":"year"}', '2026-12-13')) <> '(2026-01-01,2026-12-31)' then
    raise exception 'FAIL: stats period math'; end if;
  if (select row(w0, w1)::text from public.st_windows('week', '2026-12-07', '2026-12-13') where i = 0) <> '(2026-10-19,2026-10-25)'
     or (select row(w0, w1)::text from public.st_windows('month', '2026-12-01', '2026-12-31') where i = 6) <> '(2026-11-01,2026-11-30)'
     or (select row(w0, w1)::text from public.st_windows('custom', '2001-03-01', '2001-03-31') where i = 6) <> '(2001-01-29,2001-02-28)' then
    raise exception 'FAIL: stats windows'; end if;
  perform pg_temp.rls_expect($q$select public.st_period('{"period":"custom","from":"2001-03-05","to":"2001-03-01"}', current_date)$q$, 'BAD_PERIOD');
  perform pg_temp.rls_expect($q$select public.st_period('{"period":"decade"}', current_date)$q$, 'BAD_PERIOD');
  if public.st_source('thumbtack lead') <> 'Thumbtack' or public.st_source('IG DM') <> 'Instagram' or public.st_service('Photo + video') <> 'Photo + video'
     or public.st_lost_reason('x [LOST] went cheaper.') <> 'went cheaper' then raise exception 'FAIL: stats helpers'; end if;
end $$;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
declare
  r jsonb := public.stats_board('{"period":"custom","from":"2001-03-01","to":"2001-03-31"}');
  c jsonb := r -> 'w' -> 7;
begin
  if r is null or not (r ? 'w' and r ? 'lists' and r ? 'now') or jsonb_array_length(r -> 'w') <> 8 or not (r ->> 'money')::boolean
     or r ->> 'from' <> '2001-03-01' or (r -> 'w' -> 6 ->> 'to') <> '2001-02-28' then raise exception 'FAIL: owner stats shape %', r - 'lists' - 'now'; end if;
  if not (c ? 'booked' and c ? 'profit' and c ? 'mrr' and r -> 'lists' ? 'top_clients' and r -> 'now' ? 'outstanding' and r -> 'now' ? 'projected') then
    raise exception 'FAIL: owner missing money keys'; end if;
  if (c ->> 'booked')::numeric <> 2000 or (c ->> 'won')::int <> 1 or (c ->> 'lost')::int <> 1 or (c ->> 'win_rate')::int <> 50
     or (c ->> 'lost_value')::numeric <> 1000 or (c ->> 'quoted')::int <> 2 or (c ->> 'avg_quote')::numeric <> 1500 or (c ->> 'close_days')::numeric <> 2.0
     or (c ->> 'collected')::numeric <> 2000 or (c ->> 'lead_cost')::numeric <> 50 or (c ->> 'avg_job')::numeric <> 2000 then
    raise exception 'FAIL: stats deal numbers %', c; end if;
  if (c ->> 'researched')::int <> 3 or (c ->> 'contacted')::int <> 3 or (c ->> 'replied')::int <> 2 or (c ->> 'q_cohort')::int <> 2
     or (c ->> 'won_cohort')::int <> 1 or (c ->> 'repeat_pct')::int <> 100 then raise exception 'FAIL: stats funnel / Central edges %', c; end if;
  if (c ->> 'hours')::numeric <> 6 or (c ->> 'crew_cost')::numeric <> 180 or (c ->> 'crew_paid')::numeric <> 120 or (c ->> 'crew_owed')::numeric <> 60
     or (c ->> 'profit')::numeric <> 1770 or (c ->> 'margin')::int <> 89 or (c ->> 'rate')::int <> 333 or (c ->> 'shoots')::int <> 1
     or (c ->> 'job_cost')::numeric <> 180 then raise exception 'FAIL: stats crew / profit numbers %', c; end if;
  if (c ->> 'delivered')::int <> 1 or (c ->> 'on_time')::int <> 100 or (c ->> 's2d')::numeric <> 2.0 then raise exception 'FAIL: stats delivery %', c; end if;
  if (r -> 'w' -> 6 ->> 'booked')::numeric <> 0 or (r -> 'w' -> 5 ->> 'booked')::numeric <> 500 then raise exception 'FAIL: stats earlier windows %', r -> 'w'; end if;
  if not exists (select 1 from jsonb_array_elements(r -> 'lists' -> 'by_source') e where e ->> 'name' = 'Repeat' and (e ->> 'value')::numeric = 2000)
     or not exists (select 1 from jsonb_array_elements(r -> 'lists' -> 'rate_service') e where e ->> 'name' = 'Video' and (e ->> 'rate')::int = 333)
     or not exists (select 1 from jsonb_array_elements(r -> 'lists' -> 'lost_reasons') e where e ->> 'reason' = 'went with a cheaper studio')
     or (r -> 'lists' -> 'top_clients' -> 0 ->> 'name') <> 'Rls69 Alpha' then raise exception 'FAIL: stats lists %', r -> 'lists'; end if;
  perform pg_temp.rls_expect($q$select public.stats_goal_set(5)$q$, 'BAD_GOAL');
  if public.stats_goal_set(15000) <> 15000 then raise exception 'FAIL: goal answer'; end if;
  if public.remote_goal() <> 15000 or (select revenue_goal from public.owner_money_settings where id = 1) <> 15000 then raise exception 'FAIL: goal not saved'; end if;
end $$;

-- Partner without money: counts, no money keys. With partner_money: money too.
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
declare r jsonb := public.stats_board('{"period":"custom","from":"2001-03-01","to":"2001-03-31"}');
begin
  if r is null or (r ->> 'money')::boolean or (r -> 'w' -> 7 ->> 'won')::int <> 1 then raise exception 'FAIL: partner stats counts'; end if;
  if exists (select 1 from jsonb_array_elements(r -> 'w') e where e ?| array['booked', 'collected', 'profit', 'crew_cost', 'mrr', 'avg_quote', 'won_value', 'rate'])
     or r -> 'lists' ?| array['top_clients', 'by_source', 'by_service', 'rate_service'] or r -> 'now' ?| array['outstanding', 'projected', 'goal']
     or r -> 'now' -> 'open_quotes' ? 'value' or r -> 'goal_month' <> 'null'::jsonb then raise exception 'FAIL: partner sees stats money'; end if;
  perform pg_temp.rls_expect($q$select public.stats_goal_set(20000)$q$, 'OWNER_ONLY');
  if exists (select 1 from public.owner_money_settings) then raise exception 'FAIL: partner reads owner_money_settings'; end if;
  perform pg_temp.rls_expect($q$update public.owner_money_settings set revenue_goal = 100$q$, 'permission denied');
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'settings' and column_name = 'revenue_goal') then
    raise exception 'FAIL: the goal is still on settings (partner can read settings)'; end if;
end $$;
reset role;
update public.settings set partner_money = true where id = 1;
set local role authenticated;
do $$
begin
  if not (public.stats_board('{"period":"custom","from":"2001-03-01","to":"2001-03-31"}') -> 'w' -> 7 ? 'booked') then
    raise exception 'FAIL: partner with partner_money gets no stats money'; end if;
  if exists (select 1 from public.owner_money_settings) then raise exception 'FAIL: partner (partner_money on) reads owner_money_settings'; end if;
end $$;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$
begin
  if public.stats_board('{"period":"month"}') is not null then raise exception 'FAIL: crew gets stats'; end if;
  if exists (select 1 from public.owner_money_settings) then raise exception 'FAIL: crew reads owner_money_settings'; end if;
  perform pg_temp.rls_expect($q$update public.owner_money_settings set revenue_goal = 100$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.stats_goal_set(20000)$q$, 'OWNER_ONLY');
end $$;
reset role;
update public.settings set partner_money = false where id = 1;
do $$ begin
  if (select revenue_goal from public.owner_money_settings where id = 1) <> 15000 then raise exception 'FAIL: partner or crew changed the goal'; end if;
end $$;


-- 70. Every Remote press finishes (0070, F59). Refresh, Who Owes Us, Schedule PDF, Morning Brief and
-- Usage Check are answered at once (done in the same call, result, push; the PDF link opens a
-- printable page through schedule_print, no money, anon with the token only). Agent presses wait for
-- the helper with "Queued · helper runs at <next :07 Central>" (after 11:05 PM: 8:07 AM), the helper's
-- envelopes move them to running → done with a push, the sweep fails stuck ones, the Mac line reads
-- online / offline / not seen yet. Owner only. Test rows: shoot ...7000c1, people from section 1.
reset role;
insert into public.shoots (id, title, day, start_time, status) values
  ('00000000-0000-0000-0000-0000007000c1', 'Rlsseventy print shoot', public.central_today() + 3, '2 PM', 'scheduled')
on conflict (id) do nothing;
do $$
declare ct text := 'America/Chicago';
begin
  if has_function_privilege('authenticated', 'public.remote_instant(uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.remote_instant_answer(text, text, uuid, uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.remote_sweep(boolean)', 'execute')
     or has_function_privilege('authenticated', 'public.remote_mac(timestamptz)', 'execute')
     or has_function_privilege('authenticated', 'public.remote_queue_export()', 'execute')
     or has_table_privilege('anon', 'public.remote_print_links', 'select') then
    raise exception 'FAIL: the app can run a server-only F59 function'; end if;
  -- The helper's next run: :07, at least 2 minutes away, 8:07 AM to 11:07 PM Central.
  if public.remote_helper_next(('2026-12-13 21:58'::timestamp at time zone ct)) <> ('2026-12-13 22:07'::timestamp at time zone ct)
     or public.remote_helper_next(('2026-12-13 22:06'::timestamp at time zone ct)) <> ('2026-12-13 23:07'::timestamp at time zone ct)
     or public.remote_helper_next(('2026-12-13 23:04'::timestamp at time zone ct)) <> ('2026-12-13 23:07'::timestamp at time zone ct)
     or public.remote_helper_next(('2026-12-13 23:10'::timestamp at time zone ct)) <> ('2026-12-14 08:07'::timestamp at time zone ct)
     or public.remote_helper_next(('2026-12-14 03:00'::timestamp at time zone ct)) <> ('2026-12-14 08:07'::timestamp at time zone ct)
     or public.remote_helper_next(('2026-12-14 08:06'::timestamp at time zone ct)) <> ('2026-12-14 09:07'::timestamp at time zone ct) then
    raise exception 'FAIL: remote_helper_next'; end if;
  if public.remote_helper_line(('2026-12-13 21:58'::timestamp at time zone ct)) <> 'Queued · helper runs at 10:07 PM'
     or public.remote_helper_line(('2026-12-13 23:30'::timestamp at time zone ct)) <> 'Queued · helper runs at 8:07 AM' then
    raise exception 'FAIL: helper line %', public.remote_helper_line(('2026-12-13 23:30'::timestamp at time zone ct)); end if;
  if public.remote_ago(now() - interval '12 minutes') <> '12m ago' or public.remote_ago(now() - interval '65 minutes') <> '1h 5m ago'
     or public.remote_ago(now()) <> 'just now' then raise exception 'FAIL: remote_ago'; end if;
  if not exists (select 1 from cron.job where jobname = 'crewhub-remote-expire' and schedule = '*/10 * * * *') then raise exception 'FAIL: sweep not every 10 minutes'; end if;
  -- Mac: none → online (seen 12m ago) → stale (offline with the time) → asleep (offline).
  delete from public.remote_runner;
  if public.remote_mac() ->> 'text' <> 'Mac: not seen yet' or public.remote_mac() ->> 'state' <> 'none' then raise exception 'FAIL: mac none %', public.remote_mac(); end if;
  perform public.agent_feed_import(jsonb_build_array(jsonb_build_object('v', 1, 'agent', 'Slate Remote helper', 'kind', 'status', 'title', 'Status',
    'data', jsonb_build_object('mac', 'online', 'mac_seen_at', to_char((now() - interval '12 minutes') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'agents', '[]'::jsonb))));
  if public.remote_mac() ->> 'text' <> 'Mac: online · seen 12m ago' then raise exception 'FAIL: mac online %', public.remote_mac(); end if;
  if public.remote_mac(now() + interval '3 hours') ->> 'state' <> 'offline'
     or public.remote_mac(now() + interval '3 hours') ->> 'text' not like 'Mac: offline · last seen %' then raise exception 'FAIL: mac stale %', public.remote_mac(now() + interval '3 hours'); end if;
  if exists (select 1 from public.sales_agents where lower(name) = 'slate remote helper') then raise exception 'FAIL: the helper became an agent'; end if;
  perform public.remote_import(jsonb_build_array(jsonb_build_object('v', 1, 'agent', 'Slate Remote helper', 'kind', 'status', 'title', 'Status',
    'data', jsonb_build_object('mac', 'asleep', 'mac_seen_at', to_char((now() - interval '40 minutes') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')))));
  if public.remote_mac() ->> 'state' <> 'offline' or public.remote_mac() ->> 'text' not like 'Mac: offline · last seen %' then raise exception 'FAIL: mac asleep %', public.remote_mac(); end if;
end $$;

set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
declare
  j jsonb;
  k text;
  tok text;
  pr jsonb;
begin
  -- Answered at once: done in this one call, with a result.
  foreach k in array array['pdf', 'brief', 'usage'] loop
    j := public.remote_press('action', k);
    if j ->> 'status' <> 'done' or nullif(j ->> 'result', '') is null or j ->> 'done_at' is null then raise exception 'FAIL: % not answered at once %', k, j; end if;
    if exists (select 1 from public.agent_commands a where a.remote_id = (j ->> 'id')::uuid) then raise exception 'FAIL: % handed off to an agent', k; end if;
  end loop;
  j := public.remote_press('refresh', 'all');
  if j ->> 'status' <> 'done' or j ->> 'result' not like 'Agents: %' or j ->> 'result' not like '%Mac: %' then raise exception 'FAIL: refresh %', j; end if;
  perform pg_temp.rls_expect($q$select public.remote_press('refresh', 'all')$q$, 'TOO_SOON');
  j := (select to_jsonb(c) from public.remote_commands c where c.kind = 'action' and c.target = 'brief' order by c.created_at desc limit 1);
  if j ->> 'result' not like 'Brief for %' or j ->> 'result' not like '%Today: %' then raise exception 'FAIL: brief %', j ->> 'result'; end if;
  j := (select to_jsonb(c) from public.remote_commands c where c.kind = 'action' and c.target = 'usage' order by c.created_at desc limit 1);
  if j ->> 'result' not like '%Remote presses today: %' or j ->> 'result' not like '%Agents that ran today: %' then raise exception 'FAIL: usage %', j ->> 'result'; end if;
  -- Schedule PDF: a print link for 24 h with the shoots, no money.
  j := (select to_jsonb(c) from public.remote_commands c where c.kind = 'action' and c.target = 'pdf' order by c.created_at desc limit 1);
  if j ->> 'link' !~ '^/print/schedule\?t=[0-9a-f]{48}$' or j ->> 'result' not like 'Schedule, next 14 days: %' then raise exception 'FAIL: pdf link %', j; end if;
  tok := substr(j ->> 'link', length('/print/schedule?t=') + 1);
  pr := public.schedule_print(tok);
  if pr is null or not exists (select 1 from jsonb_array_elements(pr -> 'events') e where e ->> 'title' like '%Rlsseventy%' or e ->> 'key' = 'n9:00000000-0000-0000-0000-0000007000c1')
    then raise exception 'FAIL: print page misses the shoot %', pr; end if;
  if pr::text ~* '"(price|deposit|pay|rate|amount|owed)"' then raise exception 'FAIL: print page carries money'; end if;
  if public.schedule_print(repeat('0', 48)) is not null then raise exception 'FAIL: wrong token opens the page'; end if;
  if public.schedule_print('nope') is not null then raise exception 'FAIL: bad token opens the page'; end if;
  perform set_config('rls70.tok', tok, true);
  -- A push for each instant answer.
  if (select count(*) from public.remote_commands c where public.remote_is_instant(c.kind, c.target) and c.status = 'done'
        and exists (select 1 from public.notifications n where n.ref = 'remote:' || c.id and n.title like 'Done: %')) < 4 then
    raise exception 'FAIL: instant answers without a push'; end if;
  -- An agent press waits for the helper: queued, its next run as the step, never "Runner started".
  j := public.remote_press('run', 'closer');
  if j ->> 'status' <> 'queued' or j -> 'steps' ->> 0 <> public.remote_helper_line(now())
     or (j ->> 'helper_at')::timestamptz <> public.remote_helper_next(now()) then raise exception 'FAIL: run press not queued for the helper %', j; end if;
  j := public.remote_press('command', 'auto', '{"text": "Rls70 check the inbox for bounces"}');
  if j ->> 'status' <> 'queued' or j -> 'steps' ->> 0 not like 'Queued · helper runs at %' then raise exception 'FAIL: command press %', j; end if;
  j := public.remote_press('pause', 'closer', '{"confirm": "yes"}');
  if j ->> 'status' <> 'queued' or j -> 'steps' ->> 0 not like 'Queued · helper runs at %' then raise exception 'FAIL: pause press %', j; end if;
  -- Owner reads the print links; can't write them.
  if not exists (select 1 from public.remote_print_links where token = tok) then raise exception 'FAIL: owner cannot read print links'; end if;
  perform pg_temp.rls_expect($q$delete from public.remote_print_links$q$, 'permission denied');
end $$;
reset role;

-- The helper's queue, its envelopes, the sweep.
do $$
declare
  rid uuid := (select c.id from public.remote_commands c where c.kind = 'run' and c.target = 'closer' order by c.created_at desc limit 1);
  cmd uuid := (select c.id from public.remote_commands c where c.kind = 'command' and c.payload ->> 'text' like 'Rls70%' order by c.created_at desc limit 1);
  pz uuid := (select c.id from public.remote_commands c where c.kind = 'pause' and c.target = 'closer' order by c.created_at desc limit 1);
  q jsonb := public.remote_queue_export();
begin
  if not exists (select 1 from jsonb_array_elements(q) e where e ->> 'id' = rid::text and e ->> 'label' = 'Run closer' and e ->> 'helper_at' is not null)
     or exists (select 1 from jsonb_array_elements(q) e where e ->> 'kind' in ('refresh', 'drop') or e ->> 'target' in ('owes', 'pdf', 'brief', 'usage')) then
    raise exception 'FAIL: helper queue %', q; end if;
  -- running (its steps) → done (result + push).
  perform public.agent_feed_import(jsonb_build_array(jsonb_build_object('v', 1, 'agent', 'Slate Remote helper', 'kind', 'status', 'title', 'Firing Closer',
    'data', jsonb_build_object('command_id', rid, 'status', 'running', 'steps', jsonb_build_array('Fired Marketplace Closer')))));
  if (select status || '|' || (steps ->> 0) from public.remote_commands where id = rid) <> 'running|Fired Marketplace Closer' then raise exception 'FAIL: helper running'; end if;
  perform public.agent_feed_import(jsonb_build_array(jsonb_build_object('v', 1, 'agent', 'Slate Remote helper', 'kind', 'status', 'title', 'Closer ran',
    'data', jsonb_build_object('command_id', rid, 'status', 'done', 'result', 'Closer ran: 2 replies'))));
  if (select status || '|' || result from public.remote_commands where id = rid) <> 'done|Closer ran: 2 replies'
     or not exists (select 1 from public.notifications where ref = 'remote:' || rid and title like 'Done: Run closer%') then raise exception 'FAIL: helper done'; end if;
  -- Sweep: running 2 h → failed; queued 2 h past its helper run → failed; a fresh one stays; pushes.
  update public.remote_commands set status = 'running', picked_at = now() - interval '2 hours' where id = cmd;
  update public.remote_commands set helper_at = now() - interval '2 hours' where id = pz;
  perform public.remote_sweep();
  if (select status || '|' || error from public.remote_commands where id = cmd) <> 'failed|Didn''t finish. Press again.'
     or (select status || '|' || error from public.remote_commands where id = pz) <> 'failed|The helper didn''t pick it up. Press again.'
     or not exists (select 1 from public.notifications where ref = 'remote:' || cmd and title like 'Failed: %') then raise exception 'FAIL: sweep'; end if;
end $$;

-- Partner and crew: no print links, no presses; anon: the print page with the token only.
update public.settings set partner_money = true where id = 1;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$ begin
  if exists (select 1 from public.remote_print_links) then raise exception 'FAIL: partner reads print links'; end if;
  perform pg_temp.rls_expect($q$select public.remote_press('action', 'pdf')$q$, 'OWNER_ONLY');
end $$;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$ begin
  if exists (select 1 from public.remote_print_links) then raise exception 'FAIL: crew reads print links'; end if;
  perform pg_temp.rls_expect($q$select public.remote_press('refresh', 'all')$q$, 'OWNER_ONLY');
end $$;
reset role;
update public.settings set partner_money = false where id = 1;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$ begin
  perform pg_temp.rls_expect($q$select count(*) from public.remote_print_links$q$, 'permission denied');
  if public.schedule_print(current_setting('rls70.tok', true)) is null then raise exception 'FAIL: the print link does not open without sign-in'; end if;
end $$;
reset role;
update public.remote_print_links set expires_at = now() - interval '1 minute';
do $$ begin
  if public.schedule_print(current_setting('rls70.tok', true)) is not null then raise exception 'FAIL: an expired print link still opens'; end if;
end $$;

reset role;

-- 71. Cleanup (0071, F60). Turning a person off: their login reads nothing, they're offered nowhere
-- (Who's free, assign picker, crew load, Needs crew suggestions), their future tickets go to the
-- person Notion names or back to open, past tickets / hours stay and Stats still lists them for that
-- period. Siraj is an unclaimed crew name. Booked for a fixed month = retainers (Slate + brain, once a
-- month) + confirmed one-offs on their job date; Cockpit and Stats agree. Approve hides prices that
-- aren't in the price book. A new brain snapshot replaces the decisions. The Today strip moves on
-- once a shoot's end passes. Test rows by fixed id ('...71..'), dates in 2002/2003 or from today.
reset role;
insert into public.people (id, name, role, active, notion_aliases) values
  ('00000000-0000-0000-0000-0000007100a1', 'Rls71 Gone', 'crew', true, '{}'),
  ('00000000-0000-0000-0000-0000007100a2', 'Rls71 Heir', 'crew', true, '{Rls71Heir}')
on conflict (id) do nothing;
insert into auth.users (id, email, aud, role) values
  ('00000000-0000-0000-0000-000000007171', 'rls71-gone@example.test', 'authenticated', 'authenticated') on conflict (id) do nothing;
update public.people set auth_user_id = '00000000-0000-0000-0000-000000007171' where id = '00000000-0000-0000-0000-0000007100a1';
insert into public.shoots (id, title, kind, day, start_time, status, notion_crew, crew_ids) values
  ('00000000-0000-0000-0000-0000007105a1', 'Rls71 handed on', 'Video', public.central_today() + 3, '1 PM', 'scheduled', '{Rls71Heir}', '{}'),
  ('00000000-0000-0000-0000-0000007105a2', 'Rls71 back to open', 'Video', public.central_today() + 4, '2 PM', 'scheduled', null, '{}'),
  ('00000000-0000-0000-0000-0000007105a3', 'Rls71 past', 'Video', public.central_today() - 3, '3 PM', 'scheduled', '{Rls71 Gone}', '{}'),
  ('00000000-0000-0000-0000-0000007105a4', 'Rls71 pencil', 'Photo', public.central_today() + 5, '4 PM', 'tentative', null,
   '{00000000-0000-0000-0000-0000007100a1,00000000-0000-0000-0000-0000007100a2}'),
  ('00000000-0000-0000-0000-0000007105a5', 'Rls71 needs crew', 'Photo', public.central_today() + 6, '10 AM', 'scheduled', null, '{}')
on conflict (id) do nothing;
insert into public.tickets (id, group_id, shoot_id, part, title, day, start_time, status, person_id, grabbed_at) values
  ('00000000-0000-0000-0000-0000007100f1', '00000000-0000-0000-0000-0000007100b1', '00000000-0000-0000-0000-0000007105a1', 'shoot', 'Rls71 handed on', public.central_today() + 3, '1 PM', 'grabbed', '00000000-0000-0000-0000-0000007100a1', now()),
  ('00000000-0000-0000-0000-0000007100f2', '00000000-0000-0000-0000-0000007100b2', '00000000-0000-0000-0000-0000007105a2', 'shoot', 'Rls71 back to open', public.central_today() + 4, '2 PM', 'grabbed', '00000000-0000-0000-0000-0000007100a1', now()),
  ('00000000-0000-0000-0000-0000007100f3', '00000000-0000-0000-0000-0000007100b3', '00000000-0000-0000-0000-0000007105a3', 'shoot', 'Rls71 past', public.central_today() - 3, '3 PM', 'grabbed', '00000000-0000-0000-0000-0000007100a1', now()),
  ('00000000-0000-0000-0000-0000007100f5', '00000000-0000-0000-0000-0000007100b5', '00000000-0000-0000-0000-0000007105a5', 'shoot', 'Rls71 needs crew', public.central_today() + 6, '10 AM', 'open', null, null)
on conflict (id) do nothing;
insert into public.ticket_offers (id, ticket_id, person_id, expires_at) values
  ('00000000-0000-0000-0000-0000007100c1', '00000000-0000-0000-0000-0000007100f5', '00000000-0000-0000-0000-0000007100a1', now() + interval '1 day')
on conflict (id) do nothing;
insert into public.hours (id, person_id, shoot_id, date, hours) values
  ('00000000-0000-0000-0000-0000007100e1', '00000000-0000-0000-0000-0000007100a1', '00000000-0000-0000-0000-0000007105a3', public.central_today() - 3, 3)
on conflict (id) do nothing;
insert into public.availability (person_id, day, slots) values
  ('00000000-0000-0000-0000-0000007100a1', public.central_today() + 6, '{"8":"free","9":"free","10":"free","11":"free"}'),
  ('00000000-0000-0000-0000-0000007100a2', public.central_today() + 6, '{"8":"free","9":"free","10":"free","11":"free"}')
on conflict do nothing;
update public.people set active = false where id = '00000000-0000-0000-0000-0000007100a1';
do $$
begin
  if (select row(status, person_id)::text from public.tickets where id = '00000000-0000-0000-0000-0000007100f1')
     <> row('grabbed', '00000000-0000-0000-0000-0000007100a2'::uuid)::text then raise exception 'FAIL: future shoot not handed to the person Notion names'; end if;
  if (select row(status, person_id)::text from public.tickets where id = '00000000-0000-0000-0000-0000007100f2') <> row('open', null::uuid)::text then
    raise exception 'FAIL: future shoot of an inactive person not back to open'; end if;
  if (select person_id from public.tickets where id = '00000000-0000-0000-0000-0000007100f3') <> '00000000-0000-0000-0000-0000007100a1' then
    raise exception 'FAIL: a past shoot lost its crew (history)'; end if;
  if (select hours from public.hours where id = '00000000-0000-0000-0000-0000007100e1') <> 3 then raise exception 'FAIL: hours of an inactive person changed'; end if;
  if (select status from public.ticket_offers where id = '00000000-0000-0000-0000-0000007100c1') <> 'expired' then raise exception 'FAIL: offer to an inactive person still open'; end if;
  if (select crew_ids from public.shoots where id = '00000000-0000-0000-0000-0000007105a4') <> '{00000000-0000-0000-0000-0000007100a2}'::uuid[] then
    raise exception 'FAIL: inactive person still pencilled on a Tentative shoot'; end if;
  -- Run twice: nothing more moves.
  if public.person_off_cleanup('00000000-0000-0000-0000-0000007100a1') <> 0 then raise exception 'FAIL: cleanup not safe to run twice'; end if;
  if public.person_off_cleanup('00000000-0000-0000-0000-0000007100a2') <> 0 then raise exception 'FAIL: cleanup touched an active person'; end if;
  -- Siraj (0071): an unclaimed crew name the Notion tag maps to; the four are off.
  if not exists (select 1 from public.people where lower(name) = 'siraj' and active and role in ('crew', 'partner', 'owner'))
     or public.crew_tag_person('Siraj') is null then raise exception 'FAIL: Siraj is not on the crew'; end if;
  if exists (select 1 from public.people where active and role = 'crew'
              and (lower(name) in ('julian', 'isa', 'areiq', 'josefa') or lower(coalesce(notion_user, '')) = 'juvsionz')) then
    raise exception 'FAIL: Julian / Isa / Areiq / Josefa still active'; end if;
  if public.crew_tag_person('Rls71 Gone') is not null then raise exception 'FAIL: a Notion tag maps to an inactive person'; end if;
  if has_function_privilege('authenticated', 'public.person_off_cleanup(uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.money_booked(date, date)', 'execute')
     or has_function_privilege('authenticated', 'public.money_retainers()', 'execute')
     or has_function_privilege('authenticated', 'public.price_in_book(numeric, boolean)', 'execute')
     or has_function_privilege('authenticated', 'public.remote_card_raw(text)', 'execute')
     or has_function_privilege('authenticated', 'public.cockpit_next(timestamptz)', 'execute')
     or has_function_privilege('anon', 'public.cockpit_view()', 'execute') then
    raise exception 'FAIL: the app (or anon) can run a server-only 0071 function'; end if;
end $$;

-- The inactive login reads nothing: every table the app can select from is empty for them.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000007171","email":"rls71-gone@example.test","role":"authenticated"}', true);
do $$
declare
  t record;
  n bigint;
  seen text[] := '{}';
begin
  for t in
    select c.relname from pg_class c join pg_namespace s on s.oid = c.relnamespace
     where s.nspname = 'public' and c.relkind in ('r', 'v', 'p')
       and has_table_privilege('authenticated', c.oid, 'select')
  loop
    execute format('select count(*) from public.%I', t.relname) into n;
    if n > 0 then seen := seen || t.relname; end if;
  end loop;
  -- modules: the tab list (names and roles, no data), the same for every login.
  seen := array(select x from unnest(seen) x where x not in ('modules'));
  if cardinality(seen) > 0 then raise exception 'FAIL: an inactive login reads %', seen; end if;
  if exists (select 1 from public.current_person()) or public.my_person_id() is not null then raise exception 'FAIL: inactive login is someone'; end if;
  if (select status from public.my_claim()) <> 'off' then raise exception 'FAIL: inactive login is not "off"'; end if;
  if exists (select 1 from public.team_list()) or public.cockpit_view() is not null or public.stats_board('{"period":"month"}') is not null then
    raise exception 'FAIL: inactive login gets team / cockpit / stats'; end if;
  perform pg_temp.rls_expect($q$select public.claim_name((select id from public.people limit 1))$q$, 'ALREADY_LINKED');
end $$;

-- Zuhayr: the inactive person is offered nowhere; Stats keeps them in the period they worked.
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
declare
  gone uuid := '00000000-0000-0000-0000-0000007100a1';
  x jsonb;
begin
  if exists (select 1 from public.team_week(public.central_today()) w where w.person_id = gone) then raise exception 'FAIL: inactive person in Who''s free'; end if;
  if exists (select 1 from public.assign_picker('00000000-0000-0000-0000-0000007100f5') p where p.person_id = gone)
     or not exists (select 1 from public.assign_picker('00000000-0000-0000-0000-0000007100f5') p where p.person_id = '00000000-0000-0000-0000-0000007100a2') then
    raise exception 'FAIL: assign picker offers an inactive person (or misses the active one)'; end if;
  if exists (select 1 from public.crew_workload(14) w where w.person_id = gone) then raise exception 'FAIL: inactive person in crew load'; end if;
  x := (select e from jsonb_array_elements(public.schedule_extras(public.central_today(), public.central_today() + 14) -> 'crew') e
         where e ->> 'shoot_id' = '00000000-0000-0000-0000-0000007105a5');
  -- The suggest list is capped, so on staging (many seeded crew) the fixture's active person can fall
  -- off the end. Only require them when the list isn't full.
  if x is null or exists (select 1 from jsonb_array_elements(x -> 'suggest') s where s ->> 'id' = gone::text)
     or (jsonb_array_length(x -> 'suggest') < 3
         and not exists (select 1 from jsonb_array_elements(x -> 'suggest') s where s ->> 'id' = '00000000-0000-0000-0000-0000007100a2')) then
    raise exception 'FAIL: Needs crew suggests an inactive person %', x; end if;
  perform pg_temp.rls_expect(format($q$select public.owner_assign('00000000-0000-0000-0000-0000007100f5', %L)$q$, gone), 'NO_PERSON');
  x := public.stats_board(jsonb_build_object('period', 'custom', 'from', public.central_today() - 3, 'to', public.central_today() - 3));
  if not exists (select 1 from jsonb_array_elements(x -> 'lists' -> 'crew') c where c ->> 'person_id' = gone::text and (c ->> 'hours')::numeric = 3) then
    raise exception 'FAIL: Stats dropped an inactive person from a period they worked'; end if;
  x := public.stats_board(jsonb_build_object('period', 'custom', 'from', public.central_today() + 10, 'to', public.central_today() + 12));
  if exists (select 1 from jsonb_array_elements(x -> 'lists' -> 'crew') c where c ->> 'person_id' = gone::text) then
    raise exception 'FAIL: Stats lists an inactive person going forward'; end if;
end $$;

-- Booked, February 2002: retainers Slate 1,000 (from Jan 15) + brain 300 (from Feb 10; the brain's
-- copy of the Slate client and an ended one don't count) + one-offs 600 (Booked, deal date) +
-- 300 (Deposit, shoot day) = 2,200. A Yes, a monthly plan, a Lost deal and March's job don't count.
reset role;
insert into public.client_retainers (id, client, monthly, since, active) values
  ('00000000-0000-0000-0000-0000007100d1', 'Rls71 Retainer', 1000, '2002-01-15', true),
  ('00000000-0000-0000-0000-0000007100d2', 'Rls71 Off', 500, '2002-01-01', false)
on conflict (id) do nothing;
insert into public.brain_snapshot (id, data) values (1, '{}') on conflict (id) do nothing;
update public.brain_snapshot set data = jsonb_set(coalesce(data, '{}'), '{cc}', coalesce(data -> 'cc', '{}') || jsonb_build_object('retainers',
  coalesce(data -> 'cc' -> 'retainers', '[]') || '[{"client": "Rls71 Brain", "monthly_now": 300, "since": "2002-02-10", "status": "Active"},
    {"client": "Rls71 retainer", "monthly_now": 999, "since": "2002-01-01", "status": "Active"},
    {"client": "Rls71 Ended", "monthly_now": 400, "since": "2002-01-01", "status": "Ended"},
    {"client": "Rls71 Off", "monthly_now": 500, "since": "2002-01-01", "status": "Active"}]'::jsonb)) where id = 1;
insert into public.leads_mirror (notion_id, business, status, job_value, deal_stage, deal_type, deal_date, edited_at) values
  ('rls71-booked', 'Rls71 Booked', 'Won', 600, 'Booked', 'Video', '2002-02-21', now() - interval '60 days'),
  ('rls71-deposit', 'Rls71 Deposit', 'Won', 300, 'Deposit', 'Photo', null, now() - interval '60 days'),
  ('rls71-yes', 'Rls71 Yes', 'Proposal sent', 700, 'Yes', 'Photo', '2002-02-12', now() - interval '60 days'),
  ('rls71-plan', 'Rls71 Plan', 'Won', 900, 'Booked', 'Monthly plan', '2002-02-01', now() - interval '60 days'),
  ('rls71-lost', 'Rls71 Lost', 'Lost', 800, 'Lost', 'Photo', '2002-02-05', now() - interval '60 days'),
  ('rls71-march', 'Rls71 March', 'Won', 450, 'Booked', 'Video', '2002-03-01', now() - interval '60 days')
on conflict (notion_id) do nothing;
insert into public.shoots (id, title, day, status) values ('00000000-0000-0000-0000-0000007105b1', 'Rls71 deposit shoot', '2002-02-28', 'done') on conflict (id) do nothing;
insert into public.shoot_leads (shoot_id, lead_notion_id) values ('00000000-0000-0000-0000-0000007105b1', 'rls71-deposit') on conflict do nothing;
do $$
declare b record;
begin
  select * into b from public.money_booked('2002-02-01', '2002-02-28');
  if b.retainers <> 1300 or b.one_offs <> 900 or b.total <> 2200 then raise exception 'FAIL: booked Feb 2002 = % / % / %', b.retainers, b.one_offs, b.total; end if;
  select * into b from public.money_booked('2002-01-01', '2002-01-31');
  if b.retainers <> 1000 or b.one_offs <> 0 then raise exception 'FAIL: booked Jan 2002 = % / %', b.retainers, b.one_offs; end if;
  select * into b from public.money_booked('2002-02-04', '2002-02-10');  -- a week without a 1st: no retainers
  if b.retainers <> 0 then raise exception 'FAIL: retainers counted in a week without the 1st'; end if;
  select * into b from public.money_booked('2002-03-01', '2002-03-31');
  if b.retainers <> 1300 or b.one_offs <> 450 then raise exception 'FAIL: booked Mar 2002 = % / %', b.retainers, b.one_offs; end if;
end $$;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
declare
  r jsonb := public.stats_board('{"period":"custom","from":"2002-02-01","to":"2002-02-28"}');
  p jsonb := public.cockpit_view();
begin
  if (r -> 'w' -> 7 ->> 'booked')::numeric <> 2200 or (r -> 'w' -> 7 ->> 'booked_retainers')::numeric <> 1300
     or (r -> 'w' -> 7 ->> 'booked_one_offs')::numeric <> 900 then raise exception 'FAIL: Stats booked Feb 2002 %', r -> 'w' -> 7; end if;
  if p is null or not (p ?& array['next', 'approve', 'decisions', 'money', 'log']) then raise exception 'FAIL: cockpit_view shape'; end if;
  -- Cockpit and Stats agree on this month.
  if (p -> 'money' ->> 'booked')::numeric <> (public.stats_board('{"period":"month"}') -> 'w' -> 7 ->> 'booked')::numeric
     or not (p -> 'money' ? 'booked_retainers') then raise exception 'FAIL: Cockpit and Stats disagree on booked %', p -> 'money'; end if;
end $$;
-- Partner: no cockpit; booked parts stripped from Stats without partner_money.
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
begin
  if public.cockpit_view() is not null then raise exception 'FAIL: partner gets the cockpit'; end if;
  if exists (select 1 from jsonb_array_elements(public.stats_board('{"period":"custom","from":"2002-02-01","to":"2002-02-28"}') -> 'w') e
              where e ?| array['booked', 'booked_retainers', 'booked_one_offs']) then raise exception 'FAIL: partner sees booked without partner_money'; end if;
end $$;

-- Approve: only price-book prices. Book: a $600 monthly plan, a $395 package, $200/hr video.
reset role;
update public.price_book set book = '{"status":"TEST","packages":{"plan":{"price":600,"monthly":true},"re":{"price":395}},"event_rates":{"video":200},"addons":{"recap":350,"recap_edit_hours":4}}' where id = 1;
insert into public.leads_mirror (notion_id, business, status, job_value, deal_stage, deal_type, owner_chat, edited_at) values
  ('rls71-plan-bad', 'Rls71 Fivestar', 'Proposal sent', 450, 'Quoted', 'Monthly plan', 'Deal Desk', now()),
  ('rls71-plan-ok', 'Rls71 Goodplan', 'Proposal sent', 600, 'Quoted', 'Monthly plan', 'Deal Desk', now()),
  ('rls71-plan-none', 'Rls71 Pulled', 'Proposal sent', null, 'Quoted', 'Monthly plan', 'Deal Desk', now()),
  ('rls71-quote-bad', 'Rls71 Bigq', 'Proposal sent', 2475, 'Quoted', 'Video', 'Deal Desk', now())
on conflict (notion_id) do nothing;
insert into public.agent_reports (id, agent_id, kind, title, src_key, data, state) values
  ('00000000-0000-0000-0000-0000007101a1', (select id from public.sales_agents where name = 'Deal Desk'), 'task',
   'Rls71 Velocity monthly plan $350', 'ref:rls71-plan', '{"approve": {"kind": "plan", "client": "Rls71 Velocity", "amount": "350", "text": "$350/mo plan"}}', 'open'),
  ('00000000-0000-0000-0000-0000007101a2', (select id from public.sales_agents where name = 'Deal Desk'), 'task',
   'Rls71 listing photos $395', 'ref:rls71-ok', '{"approve": {"kind": "client_text", "client": "Rls71 Realtor", "to": "Sam", "text": "Photos are $395."}}', 'open'),
  ('00000000-0000-0000-0000-0000007101a3', (select id from public.sales_agents where name = 'Deal Desk'), 'task',
   'Rls71 event text', 'ref:rls71-text', '{"approve": {"kind": "client_text", "client": "Rls71 Party", "to": "Kim", "amount": "275", "text": "It would be $275 for 2 hours."}}', 'open')
on conflict (id) do nothing;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
declare
  a jsonb := public.cockpit_view() -> 'approve';
  c jsonb;
begin
  if exists (select 1 from jsonb_array_elements(a) x where x ->> 'key' in ('deal:rls71-plan-bad', 'deal:rls71-plan-none', 'rep:00000000-0000-0000-0000-0000007101a1')) then
    raise exception 'FAIL: a plan card at a non-price-book price (or no price) is on Approve'; end if;
  if not exists (select 1 from jsonb_array_elements(a) x where x ->> 'key' = 'deal:rls71-plan-ok' and (x ->> 'amount')::numeric = 600) then
    raise exception 'FAIL: a $600 monthly plan (in the book) is missing'; end if;
  if not exists (select 1 from jsonb_array_elements(a) x where x ->> 'key' = 'rep:00000000-0000-0000-0000-0000007101a2' and x ->> 'title' = 'Rls71 listing photos $395') then
    raise exception 'FAIL: a card with a price-book price changed'; end if;
  c := (select x from jsonb_array_elements(a) x where x ->> 'key' = 'deal:rls71-quote-bad');
  if c is null or c ->> 'amount' is not null or c ->> 'title' <> 'Re-quote: Rls71 Bigq' then raise exception 'FAIL: non-book quote not a re-quote card %', c; end if;
  c := (select x from jsonb_array_elements(a) x where x ->> 'key' = 'rep:00000000-0000-0000-0000-0000007101a3');
  if c is null or c ->> 'amount' is not null or c ->> 'text' like '%$%' or c ->> 'title' <> 'Re-quote: Rls71 Party' then
    raise exception 'FAIL: non-book client text still shows a price %', c; end if;
  if exists (select 1 from jsonb_array_elements(a) x where x::text ~ '\$(450|350|2,475|275)\M') then raise exception 'FAIL: a non-book price is on Approve'; end if;
  perform pg_temp.rls_expect($q$select public.remote_press('approve', 'deal:rls71-plan-bad')$q$, 'NOT_FOUND');
end $$;

-- Decisions: a new snapshot replaces the list; a decision dropped from the brain leaves Remote.
reset role;
update public.brain_snapshot set data = jsonb_set(data, '{decisions}',
  '[{"key": "rls71-old", "text": "Rls71 old question", "dollars": 0, "options": [{"label": "Yes", "hint": null}]},
    {"key": "rls71-live", "text": "Rls71 live question", "dollars": 0, "options": []}]') where id = 1;
do $$ begin
  if (select count(*) from public.remote_decision(null) d where d.key in ('adm:rls71-old', 'adm:rls71-live')) <> 2 then raise exception 'FAIL: decisions from the snapshot'; end if;
end $$;
update public.brain_snapshot set data = jsonb_set(data, '{decisions}',
  '[{"key": "rls71-live", "text": "Rls71 live question", "dollars": 0, "options": []}]') where id = 1;
do $$ begin
  if exists (select 1 from public.remote_decision(null) d where d.key = 'adm:rls71-old')
     or not exists (select 1 from public.remote_decision(null) d where d.key = 'adm:rls71-live') then raise exception 'FAIL: a decision dropped from the brain is still on Remote'; end if;
end $$;

-- Today strip: the next shoot that hasn't ended (end time, else start + hours, else start + 2 h).
insert into public.shoots (id, title, day, start_time, end_time, est_hours, status) values
  ('00000000-0000-0000-0000-0000007105c1', 'Rls71 six to eight', '2003-05-10', '6 PM', '8 PM', 0, 'scheduled'),
  ('00000000-0000-0000-0000-0000007105c2', 'Rls71 seven for three', '2003-05-10', '7 PM', null, 3, 'scheduled'),
  ('00000000-0000-0000-0000-0000007105c3', 'Rls71 next morning', '2003-05-11', '9 AM', null, 0, 'scheduled'),
  ('00000000-0000-0000-0000-0000007105c4', 'Rls71 cancelled', '2003-05-10', '9 PM', '11 PM', 0, 'cancelled')
on conflict (id) do nothing;
do $$ begin
  if public.cockpit_next('2003-05-10 18:30 America/Chicago') ->> 'title' <> 'Rls71 six to eight' then raise exception 'FAIL: today strip during a shoot'; end if;
  if public.cockpit_next('2003-05-10 20:30 America/Chicago') ->> 'title' <> 'Rls71 seven for three' then raise exception 'FAIL: today strip after an end time'; end if;
  if public.cockpit_next('2003-05-10 22:30 America/Chicago') ->> 'title' <> 'Rls71 next morning' then raise exception 'FAIL: today strip after start + hours'; end if;
  if public.cockpit_next('2003-05-11 11:01 America/Chicago') is not null
     and public.cockpit_next('2003-05-11 11:01 America/Chicago') ->> 'title' like 'Rls71%' then raise exception 'FAIL: today strip after start + 2 h'; end if;
  if public.shoot_end_at('2003-05-10', '8 PM', '1 AM', 0) <> '2003-05-11 01:00 America/Chicago'::timestamptz
     or public.shoot_end_at('2003-05-10', '7 PM', null, 1.5) <> '2003-05-10 20:30 America/Chicago'::timestamptz
     or public.shoot_end_at('2003-05-10', null, null, 0) <> '2003-05-11 00:00 America/Chicago'::timestamptz then raise exception 'FAIL: shoot_end_at'; end if;
end $$;


-- ================================================================ 72 Lead cleanup (F61)
-- lead_research / lead_cleanup_runs / lead_cleanup_log: Zuhayr reads, nobody writes from the app.
-- Pipeline: a cold contacted lead is never stuck; after a reply / quote: follow-up passed or 7 quiet
-- days; research leads (lead_research) are stage 1; Lost stays off the board. Stats: a cleanup-lost
-- lead still counts as contacted + lost, a research lead as researched. Test rows by fixed id.
reset role;
insert into public.leads_mirror (notion_id, business, stage, status, warm, deal_stage, job_value, edited_at, next_follow_up) values
  ('72000000-0000-0000-0000-0000000000a1', 'Rls72 Cold', 4, 'Contacted', false, null, null, now() - interval '10 days', null),
  ('72000000-0000-0000-0000-0000000000a2', 'Rls72 Cold Late', 4, 'Contacted', false, null, null, now() - interval '2 days', public.central_today() - 3),
  ('72000000-0000-0000-0000-0000000000a3', 'Rls72 Replied Due', 6, 'Contacted', true, null, null, now() - interval '1 day', public.central_today() - 1),
  ('72000000-0000-0000-0000-0000000000a4', 'Rls72 Quote Fresh', 10, 'Proposal sent', true, 'Quoted', 900, now() - interval '3 days', null),
  ('72000000-0000-0000-0000-0000000000a5', 'Rls72 Quote Quiet', 10, 'Proposal sent', true, 'Quoted', 900, now() - interval '8 days', null),
  ('72000000-0000-0000-0000-0000000000a6', 'Rls72 Lost', 0, 'Lost', true, 'Lost', null, now() - interval '1 day', null),
  ('72000000-0000-0000-0000-0000000000a7', 'Rls72 New Stage4', 4, 'New', false, null, null, now() - interval '1 day', null)
on conflict (notion_id) do nothing;
insert into public.lead_research (notion_id, business, industry, source, url, notion_created_at) values
  ('72000000-0000-0000-0000-0000000000b1', 'Rls72 Research', 'Dental', 'Other', 'https://www.notion.so/rls72b1', now() - interval '2 days')
on conflict (notion_id) do nothing;
insert into public.lead_cleanup_runs (id, dry, status, result) values
  ('00000000-0000-0000-0000-0000007200c1', false, 'ok', 'Rls72 run')
on conflict (id) do nothing;
insert into public.lead_cleanup_log (id, run_id, notion_id, business, url, kind, before_status, after_status, notes_added, notion_created_at, source) values
  ('00000000-0000-0000-0000-0000007200d1', '00000000-0000-0000-0000-0000007200c1', '72000000-0000-0000-0000-0000000000e1', 'Rls72 Gone Quiet',
   'https://www.notion.so/rls72e1', 'stale', 'Contacted', 'Lost', '[LOST] No reply 30+ days (Slate cleanup 2003-01-31)', '2003-01-01', 'LinkedIn'),
  ('00000000-0000-0000-0000-0000007200d2', '00000000-0000-0000-0000-0000007200c1', '72000000-0000-0000-0000-0000000000e2', 'Rls72 Copy',
   'https://www.notion.so/rls72e2', 'duplicate', 'Contacted', 'Lost', '[LOST] Duplicate of Rls72 Keeper https://www.notion.so/x', '2003-01-02', null)
on conflict (id) do nothing;
do $$
declare d record;
begin
  if has_function_privilege('authenticated', 'public.lead_cleanup_done(uuid, boolean, text, jsonb, boolean)', 'execute')
     or has_function_privilege('authenticated', 'public.lead_cleanup_nightly()', 'execute')
     or has_function_privilege('anon', 'public.lead_cleanup_start(boolean)', 'execute')
     or has_function_privilege('anon', 'public.lead_cleanup_state()', 'execute') then raise exception 'FAIL: cleanup function grants'; end if;
  if (select enabled from public.autopilot_switches where key = 'lead_cleanup') then raise exception 'FAIL: nightly cleanup must start OFF'; end if;
  if public.lead_cleanup_nightly() is not null then raise exception 'FAIL: nightly ran with the switch off'; end if;
  -- Stats: the cleanup-lost lead counts as contacted + lost, the duplicate not at all, research as researched.
  select * into d from public.st_deals() x where x.id = '72000000-0000-0000-0000-0000000000e1';
  if d is null or not d.in_mirror or d.lost_at is null or d.replied or d.came_at <> '2003-01-01'::timestamptz then raise exception 'FAIL: cleanup-lost lead in Stats %', d; end if;
  if exists (select 1 from public.st_deals() x where x.id = '72000000-0000-0000-0000-0000000000e2') then raise exception 'FAIL: a duplicate counts in Stats'; end if;
  select * into d from public.st_deals() x where x.id = '72000000-0000-0000-0000-0000000000b1';
  if d is null or d.in_mirror or d.lost_at is not null then raise exception 'FAIL: research lead in Stats %', d; end if;
  if public.st_lost_reason('DM 11/1\n[LOST] No reply 30+ days (Slate cleanup 2026-12-13)') <> 'No reply 30+ days'
     or public.st_lost_reason('[LOST] Duplicate of Acme https://www.notion.so/x') <> 'Duplicate'
     or public.st_lost_reason('[LOST] went with someone cheaper') <> 'went with someone cheaper' then raise exception 'FAIL: st_lost_reason'; end if;
end $$;

-- The board caps cards at 400 per stage; prod has ~700 contacted leads, so read the rule results
-- straight from pipeline_rows for the fixtures (captured before switching to the owner role).
reset role;
create temp table rls72_rows as select r.key, to_jsonb(r) as j from public.pipeline_rows(null) r where r.key like 'l:72000000%' or r.key like 'q:72000000%';
grant select on rls72_rows to authenticated;
create or replace function pg_temp.r72(k text) returns jsonb language sql as $f$ select j from rls72_rows where key = k $f$;

-- Zuhayr: reads the log and runs; the board follows the new rules; start / state work.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
declare c jsonb; b jsonb; rid uuid;
begin
  if (select count(*) from public.lead_cleanup_log where id in ('00000000-0000-0000-0000-0000007200d1', '00000000-0000-0000-0000-0000007200d2')) <> 2
     or not exists (select 1 from public.lead_cleanup_runs where id = '00000000-0000-0000-0000-0000007200c1')
     or not exists (select 1 from public.lead_research where notion_id = '72000000-0000-0000-0000-0000000000b1') then raise exception 'FAIL: owner cannot read cleanup tables'; end if;
  perform pg_temp.rls_expect($q$insert into public.lead_cleanup_log (notion_id, kind) values ('rls72-x', 'stale')$q$, 'permission denied');
  perform pg_temp.rls_expect($q$delete from public.lead_cleanup_log where id = '00000000-0000-0000-0000-0000007200d1'$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.lead_cleanup_done('00000000-0000-0000-0000-0000007200c1', true, 'x')$q$, 'permission denied');
  c := pg_temp.r72('l:720000000000000000000000000000a1');
  if c is null or (c ->> 'stage')::int <> 2 or c ->> 'sub' <> 'contacted' or c ->> 'stuck' is not null then raise exception 'FAIL: cold contacted lead is stuck %', c; end if;
  c := pg_temp.r72('l:720000000000000000000000000000a2');
  if c is null or c ->> 'stuck' is not null then raise exception 'FAIL: cold lead with a passed follow-up is stuck %', c; end if;
  c := pg_temp.r72('l:720000000000000000000000000000a3');
  if c is null or c ->> 'sub' <> 'replied' or c ->> 'stuck' <> 'Follow-up was due yesterday' then raise exception 'FAIL: replied lead, follow-up passed %', c; end if;
  c := pg_temp.r72('l:720000000000000000000000000000a4');
  if c is null or (c ->> 'stage')::int <> 3 or c ->> 'stuck' is not null then raise exception 'FAIL: fresh quote is stuck %', c; end if;
  c := pg_temp.r72('l:720000000000000000000000000000a5');
  if c is null or c ->> 'stuck' <> 'Quote sent, quiet 8 days' then raise exception 'FAIL: quiet quote %', c; end if;
  if pg_temp.r72('l:720000000000000000000000000000a6') is not null then raise exception 'FAIL: a Lost lead is on the board'; end if;
  c := pg_temp.r72('l:720000000000000000000000000000a7');
  if c is null or (c ->> 'stage')::int <> 1 or c ->> 'stuck' is not null then raise exception 'FAIL: Status New at Stage 4 is not Research %', c; end if;
  c := pg_temp.r72('q:720000000000000000000000000000b1');
  if c is null or (c ->> 'stage')::int <> 1 or c ->> 'niche' <> 'Dental' or c ->> 'stuck' is not null or c ->> 'act' <> 'notion' then raise exception 'FAIL: research card %', c; end if;
  b := public.pipeline_board('{}');
  if (b -> 'stages' -> 0 ->> 'count')::int < 1 or (b -> 'stages' -> 0 ->> 'stuck')::int <> 0 then raise exception 'FAIL: research count %', b -> 'stages' -> 0; end if;
  -- Start: a dry run is recorded (here the server functions aren't set up, so it ends at once).
  rid := public.lead_cleanup_start(true);
  if not exists (select 1 from public.lead_cleanup_runs where id = rid and dry) then raise exception 'FAIL: dry run not recorded'; end if;
  perform pg_temp.rls_expect($q$select public.lead_cleanup_start(true)$q$, 'TOO_SOON');
  if public.lead_cleanup_state() -> 'dry' ->> 'id' <> rid::text or public.lead_cleanup_state() -> 'switch' ->> 'key' <> 'lead_cleanup'
     or (public.lead_cleanup_state() -> 'changed' ->> 'stale')::int < 1 then raise exception 'FAIL: cleanup state %', public.lead_cleanup_state(); end if;
end $$;
reset role;

-- Onboarding: active crew only. Working crew (hours, a past shoot crew spot, setup_done) read 100%;
-- Zuhayr, Huzaifa and inactive people never show; a new person shows the steps they really did.
reset role;
insert into public.people (id, name, role, active, setup_done) values
  ('00000000-0000-0000-0000-0000007200f1', 'Rls72 Veteran Hours', 'crew', true, false),
  ('00000000-0000-0000-0000-0000007200f2', 'Rls72 Veteran Shoot', 'crew', true, false),
  ('00000000-0000-0000-0000-0000007200f3', 'Rls72 Setup Done', 'crew', true, true),
  ('00000000-0000-0000-0000-0000007200f4', 'Rls72 Gone', 'crew', false, false),
  ('00000000-0000-0000-0000-0000007200f5', 'Rls72 Newbie', 'crew', true, false)
on conflict (id) do nothing;
insert into public.hours (person_id, date, hours) values ('00000000-0000-0000-0000-0000007200f1', public.central_today() - 20, 3);
insert into public.shoots (id, title, day, status, crew_ids) values
  ('00000000-0000-0000-0000-0000007200f9', 'Rls72 old shoot', public.central_today() - 10, 'done', '{00000000-0000-0000-0000-0000007200f2}')
on conflict (id) do nothing;
insert into public.onboarding_steps (person_id, step) values ('00000000-0000-0000-0000-0000007200f5', 'rules_read') on conflict do nothing;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
declare n int; d int;
begin
  if exists (select 1 from public.onboarding_progress() o where o.person_id = '00000000-0000-0000-0000-0000007200f4') then raise exception 'FAIL: inactive crew on the Onboarding list'; end if;
  -- 0083: working crew have every step but 'push' done (push needs a real subscription).
  if (select count(*) filter (where o.done) from public.onboarding_progress() o where o.step <> 'push' and o.person_id in ('00000000-0000-0000-0000-0000007200f1',
        '00000000-0000-0000-0000-0000007200f2', '00000000-0000-0000-0000-0000007200f3')) <> 24
     or exists (select 1 from public.onboarding_progress() o where o.step <> 'push' and o.person_id in ('00000000-0000-0000-0000-0000007200f1',
        '00000000-0000-0000-0000-0000007200f2', '00000000-0000-0000-0000-0000007200f3') and not o.done) then raise exception 'FAIL: working crew not at 100%%'; end if;
  if exists (select 1 from public.onboarding_progress() o join public.people p on p.id = o.person_id where p.role <> 'crew' and o.step <> 'push') then
    raise exception 'FAIL: owner or partner on the Onboarding list'; end if;
  select count(*), count(*) filter (where o.done) into n, d from public.onboarding_progress() o where o.person_id = '00000000-0000-0000-0000-0000007200f5';
  if n <> 9 or d <> 1 then raise exception 'FAIL: new crew member steps % done of %', d, n; end if;
end $$;
reset role;

-- Huzaifa and crew: nothing (test rows by fixed id). Anon: no access.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$ begin
  if exists (select 1 from public.lead_cleanup_log where id = '00000000-0000-0000-0000-0000007200d1')
     or exists (select 1 from public.lead_cleanup_runs where id = '00000000-0000-0000-0000-0000007200c1')
     or exists (select 1 from public.lead_research where notion_id = '72000000-0000-0000-0000-0000000000b1') then raise exception 'FAIL: partner reads cleanup tables'; end if;
  if public.lead_cleanup_state() is not null then raise exception 'FAIL: partner gets cleanup state'; end if;
  perform pg_temp.rls_expect($q$select public.lead_cleanup_start(true)$q$, 'OWNER_ONLY');
end $$;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$ begin
  if exists (select 1 from public.lead_cleanup_log where id = '00000000-0000-0000-0000-0000007200d1')
     or exists (select 1 from public.lead_research where notion_id = '72000000-0000-0000-0000-0000000000b1') then raise exception 'FAIL: crew reads cleanup tables'; end if;
  if public.lead_cleanup_state() is not null then raise exception 'FAIL: crew gets cleanup state'; end if;
  perform pg_temp.rls_expect($q$select public.lead_cleanup_start(false)$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$update public.lead_cleanup_runs set status = 'ok'$q$, 'permission denied');
end $$;
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$ begin
  perform pg_temp.rls_expect($q$select * from public.lead_cleanup_log$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.lead_cleanup_state()$q$, 'permission denied');
end $$;
reset role;

reset role;

-- ================================================================ 73 Slack posts once (lease)
-- slack_lock_take / slack_lock_drop: service role only. One holder at a time until it drops the lease
-- or it expires. slack_locks: Zuhayr reads, nobody writes from the app. Test lease names start rls73.
reset role;
set local role service_role;
do $$ begin
  if not public.slack_lock_take('rls73_sweep', '00000000-0000-0000-0000-0000007300a1', 60) then raise exception 'FAIL: free lease not taken'; end if;
  if public.slack_lock_take('rls73_sweep', '00000000-0000-0000-0000-0000007300a2', 60) then raise exception 'FAIL: second sweep got a held lease'; end if;
  if not public.slack_lock_take('rls73_sweep', '00000000-0000-0000-0000-0000007300a1', 60) then raise exception 'FAIL: holder could not renew'; end if;
  if public.slack_lock_drop('rls73_sweep', '00000000-0000-0000-0000-0000007300a2') then raise exception 'FAIL: other holder dropped the lease'; end if;
  if not public.slack_lock_drop('rls73_sweep', '00000000-0000-0000-0000-0000007300a1') then raise exception 'FAIL: holder could not drop'; end if;
  if not public.slack_lock_take('rls73_sweep', '00000000-0000-0000-0000-0000007300a2', 60) then raise exception 'FAIL: dropped lease not free'; end if;
  update public.slack_locks set expires_at = now() - interval '1 second' where name = 'rls73_sweep';
  if not public.slack_lock_take('rls73_sweep', '00000000-0000-0000-0000-0000007300a1', 60) then raise exception 'FAIL: expired lease not taken'; end if;
end $$;
reset role;
do $$ begin
  if has_function_privilege('authenticated', 'public.slack_lock_take(text, uuid, int)', 'execute')
     or has_function_privilege('anon', 'public.slack_lock_take(text, uuid, int)', 'execute')
     or has_function_privilege('authenticated', 'public.slack_lock_drop(text, uuid)', 'execute') then
    raise exception 'FAIL: app users can take the Slack lease'; end if;
end $$;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$ begin
  if not exists (select 1 from public.slack_locks where name = 'rls73_sweep') then raise exception 'FAIL: owner cannot read slack_locks'; end if;
  perform pg_temp.rls_expect($q$insert into public.slack_locks (name, holder, expires_at) values ('rls73_x', gen_random_uuid(), now())$q$, 'permission denied');
end $$;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$ begin
  if exists (select 1 from public.slack_locks where name = 'rls73_sweep') then raise exception 'FAIL: partner reads slack_locks'; end if;
end $$;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$ begin
  if exists (select 1 from public.slack_locks where name = 'rls73_sweep') then raise exception 'FAIL: crew reads slack_locks'; end if;
  perform pg_temp.rls_expect($q$select public.slack_lock_take('rls73_sweep', gen_random_uuid(), 60)$q$, 'permission denied');
  perform pg_temp.rls_expect($q$delete from public.slack_locks$q$, 'permission denied');
end $$;
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$ begin
  perform pg_temp.rls_expect($q$select * from public.slack_locks$q$, 'permission denied');
end $$;
reset role;

-- ================================================================ 74 Ticket manager (F62)
-- tm_*: Zuhayr edits, assigns, removes (cancelled, never deleted; hours kept; Undo), makes tickets from
-- the To-ticket inbox (source marked done) and every change queues a Notion write. Spots fill / trim open
-- shoot parts and never take a held one. Partner: tm_list only (no writes, no inbox). Crew: nothing.
-- Test rows by fixed id / Rls74 titles.
reset role;
insert into public.shoots (id, notion_id, title, kind, day, start_time, place, status, est_hours, notion_crew) values
  ('00000000-0000-0000-0000-0000007400a1', 'rls74-notion-page', 'Rls74 Elevation', 'Video', public.central_today() + 3, '6 PM', 'Frisco', 'scheduled', 2, '{}')
on conflict (id) do nothing;
insert into public.tickets (id, group_id, shoot_id, part, kind, title, day, start_time, place, est_hours, status) values
  ('00000000-0000-0000-0000-0000007400b1', '00000000-0000-0000-0000-0000007400ee', '00000000-0000-0000-0000-0000007400a1', 'shoot', 'Video', 'Rls74 Elevation', public.central_today() + 3, '6 PM', 'Frisco', 2, 'open'),
  ('00000000-0000-0000-0000-0000007400b2', '00000000-0000-0000-0000-0000007400ee', '00000000-0000-0000-0000-0000007400a1', 'edit', 'Video editing', 'Rls74 Elevation – edit', public.central_today() + 3, '6 PM', 'Frisco', 0, 'open')
on conflict (id) do nothing;
insert into public.booking_proposals (id, source, source_id, client, day, start_time, place, kind, who, quote) values
  ('00000000-0000-0000-0000-0000007400c1', 'Messages', 'rls74:1', 'Rls74 Texter', public.central_today() + 5, '2 PM', 'Plano', 'Video', 'Sam', 'yes book us'),
  ('00000000-0000-0000-0000-0000007400c2', 'Gmail', 'rls74:2', 'Rls74 Far Away', public.central_today() + 360, null, null, null, null, null),
  ('00000000-0000-0000-0000-0000007400c3', 'Slack', 'rls74:3', 'Rls74 Old Shoot', public.central_today() - 2, null, null, null, null, null)
on conflict (source, source_id) do nothing;
insert into public.sales_finalizations (id, lead_notion_id, business, service, day, hours, price, status, error) values
  ('00000000-0000-0000-0000-0000007400d1', null, 'Rls74 Stuck Win', 'Photo', public.central_today() + 8, 2, 500, 'error', 'Notion said no')
on conflict (id) do nothing;
do $$ begin
  if has_function_privilege('authenticated', 'public.shoot_writes_claim()', 'execute')
     or has_function_privilege('authenticated', 'public.tm_queue_write(uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.tm_fit_spots(uuid)', 'execute')
     or has_function_privilege('anon', 'public.tm_list(date, date)', 'execute')
     or has_function_privilege('anon', 'public.tm_save(jsonb)', 'execute') then raise exception 'FAIL: tm grants'; end if;
end $$;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
declare
  l jsonb; ib jsonb; r jsonb; sid uuid; g uuid; rid uuid; n int; hid uuid;
begin
  -- List + inbox.
  l := public.tm_list();
  if not exists (select 1 from jsonb_array_elements(l) e where e ->> 'id' = '00000000-0000-0000-0000-0000007400b1') then raise exception 'FAIL: owner tm_list misses the ticket'; end if;
  ib := public.tm_inbox();
  if not exists (select 1 from jsonb_array_elements(ib) e where e ->> 'id' = '00000000-0000-0000-0000-0000007400c1' and not (e ->> 'check_year')::boolean) then raise exception 'FAIL: inbox misses the texted booking'; end if;
  if not exists (select 1 from jsonb_array_elements(ib) e where e ->> 'id' = '00000000-0000-0000-0000-0000007400c2' and (e ->> 'check_year')::boolean) then raise exception 'FAIL: far date without check_year'; end if;
  if exists (select 1 from jsonb_array_elements(ib) e where e ->> 'id' = '00000000-0000-0000-0000-0000007400c3') then raise exception 'FAIL: a past shoot is in the inbox'; end if;
  if not exists (select 1 from jsonb_array_elements(ib) e where e ->> 'id' = '00000000-0000-0000-0000-0000007400d1' and e ->> 'from' = 'win') then raise exception 'FAIL: stuck win not in the inbox'; end if;
  if exists (select 1 from jsonb_array_elements(ib) e where e ? 'price') then raise exception 'FAIL: inbox carries a price'; end if;

  -- Edit: spots 2 → two live shoot parts, facts on every part, Notion write queued.
  r := public.tm_save(jsonb_build_object('group_id', '00000000-0000-0000-0000-0000007400ee', 'kind', 'Video', 'title', 'Rls74 Elevation Thu',
         'client', 'Rls74 Elevation Church', 'day', public.central_today() + 4, 'start_time', '7 PM', 'place', 'Allen', 'hours', 3, 'spots', 2,
         'due', public.central_today() + 9, 'note', 'Side door'));
  if (select count(*) from public.tickets where shoot_id = '00000000-0000-0000-0000-0000007400a1' and part = 'shoot' and status <> 'cancelled') <> 2 then raise exception 'FAIL: spots 2 not filled'; end if;
  if (select count(*) from public.tickets where shoot_id = '00000000-0000-0000-0000-0000007400a1' and status <> 'cancelled'
        and day = public.central_today() + 4 and place = 'Allen' and start_time = '7 PM') <> 3 then raise exception 'FAIL: edit not on every part'; end if;
  if (select title from public.tickets where id = '00000000-0000-0000-0000-0000007400b2') <> 'Rls74 Elevation Thu – edit'
     or (select due from public.tickets where id = '00000000-0000-0000-0000-0000007400b2') <> public.central_today() + 9 then raise exception 'FAIL: edit part title / due'; end if;
  if not (select client_locked and spots = 2 and title = 'Rls74 Elevation Thu' from public.shoots where id = '00000000-0000-0000-0000-0000007400a1') then raise exception 'FAIL: shoot not saved'; end if;
  if not exists (select 1 from public.shoot_writes where shoot_id = '00000000-0000-0000-0000-0000007400a1' and status = 'queued') then raise exception 'FAIL: no Notion write queued'; end if;

  -- Assign: held + write queued once (one waiting write per shoot). Spots down to 1 never takes the held one.
  perform public.tm_assign('00000000-0000-0000-0000-0000007400b1', '00000000-0000-0000-0000-0000000000c1');
  if (select person_id from public.tickets where id = '00000000-0000-0000-0000-0000007400b1') <> '00000000-0000-0000-0000-0000000000c1' then raise exception 'FAIL: assign'; end if;
  if (select count(*) from public.shoot_writes where shoot_id = '00000000-0000-0000-0000-0000007400a1' and status = 'queued') <> 1 then raise exception 'FAIL: writes not merged'; end if;
  r := public.tm_save(jsonb_build_object('group_id', '00000000-0000-0000-0000-0000007400ee', 'kind', 'Video', 'title', 'Rls74 Elevation Thu',
         'day', public.central_today() + 4, 'hours', 3, 'spots', 1));
  if (select count(*) from public.tickets where shoot_id = '00000000-0000-0000-0000-0000007400a1' and part = 'shoot' and status <> 'cancelled') <> 1
     or (select status from public.tickets where id = '00000000-0000-0000-0000-0000007400b1') <> 'grabbed' then raise exception 'FAIL: spots 1 trimmed the held spot'; end if;
  perform public.tm_unassign('00000000-0000-0000-0000-0000007400b1');
  if (select status from public.tickets where id = '00000000-0000-0000-0000-0000007400b1') <> 'open' then raise exception 'FAIL: unassign'; end if;

  -- Make ticket from the texted booking: shoot + 2 spots + edit part, crew A on spot 1, proposal done.
  r := public.tm_save(jsonb_build_object('kind', 'Video', 'title', 'Rls74 Texter – video', 'client', 'Rls74 Texter', 'day', public.central_today() + 5,
         'start_time', '2 PM', 'place', 'Plano', 'hours', 2, 'spots', 2, 'crew', jsonb_build_array('00000000-0000-0000-0000-0000000000c1'),
         'source', jsonb_build_object('from', 'proposal', 'id', '00000000-0000-0000-0000-0000007400c1')));
  sid := (r ->> 'shoot_id')::uuid; g := (r ->> 'group_id')::uuid;
  if (select status from public.booking_proposals where id = '00000000-0000-0000-0000-0000007400c1') <> 'added'
     or (select shoot_id from public.booking_proposals where id = '00000000-0000-0000-0000-0000007400c1') <> sid then raise exception 'FAIL: source not marked done'; end if;
  if (select count(*) from public.tickets where group_id = g and part = 'shoot') <> 2 or (select count(*) from public.tickets where group_id = g and part = 'edit') <> 1
     or (select count(*) from public.tickets where group_id = g and person_id = '00000000-0000-0000-0000-0000000000c1') <> 1 then raise exception 'FAIL: made tickets'; end if;
  if not exists (select 1 from public.shoot_writes where shoot_id = sid and status = 'queued') then raise exception 'FAIL: no Notion page queued'; end if;
  perform pg_temp.rls_expect(format($q$select public.tm_save('{"kind":"Video","day":"%s","source":{"from":"proposal","id":"00000000-0000-0000-0000-0000007400c1"}}')$q$, public.central_today() + 5), 'NOT_FOUND');
  perform pg_temp.rls_expect(format($q$select public.tm_save('{"kind":"Video","day":"%s"}')$q$, public.central_today() - 1), 'PAST_DATE');
  perform pg_temp.rls_expect($q$select public.tm_save('{"kind":"Video","day":"2099-01-01","spots":9}')$q$, 'BAD_SPOTS');

  -- Remove both spots (keep the edit): rows stay cancelled, hours stay, shoot Cancelled, edit taken off the shoot.
  insert into public.hours (person_id, ticket_id, date, hours) values ('00000000-0000-0000-0000-0000000000a1', (select id from public.tickets where group_id = g and person_id is not null), public.central_today(), 1) returning id into hid;
  rid := public.tm_remove(array(select id from public.tickets where group_id = g and part = 'shoot'), 'Client cancelled', false);
  if (select count(*) from public.tickets where group_id = g and part = 'shoot' and status = 'cancelled') <> 2 then raise exception 'FAIL: remove did not cancel'; end if;
  if not exists (select 1 from public.hours where id = hid) then raise exception 'FAIL: remove lost hours'; end if;
  if (select status from public.shoots where id = sid) <> 'cancelled' then raise exception 'FAIL: shoot not cancelled'; end if;
  if (select shoot_id from public.tickets where group_id = g and part = 'edit') is not null
     or (select status from public.tickets where group_id = g and part = 'edit') <> 'open' then raise exception 'FAIL: kept edit should be open and off the shoot'; end if;
  l := public.tm_list();
  if not exists (select 1 from jsonb_array_elements(l) e where e -> 'removal' ->> 'id' = rid::text) then raise exception 'FAIL: removal not offered for Undo'; end if;
  n := public.tm_undo(rid);
  if n <> 2 or (select status from public.shoots where id = sid) <> 'scheduled'
     or (select count(*) from public.tickets where group_id = g and status <> 'cancelled' and shoot_id = sid) <> 3
     or (select person_id from public.tickets where group_id = g and part = 'shoot' and person_id is not null) <> '00000000-0000-0000-0000-0000000000c1' then raise exception 'FAIL: undo'; end if;
  perform pg_temp.rls_expect(format('select public.tm_undo(%L)', rid), 'NOT_FOUND');
  -- Remove with the edit too.
  rid := public.tm_remove(array(select id from public.tickets where group_id = g and part = 'shoot'), null, true);
  if exists (select 1 from public.tickets where group_id = g and status <> 'cancelled') then raise exception 'FAIL: also_edit left a part'; end if;

  -- Repost and dismiss.
  perform public.tm_repost('00000000-0000-0000-0000-0000007400b1');
  perform public.tm_dismiss('win', '00000000-0000-0000-0000-0000007400d1', 'Already booked by hand');
  if exists (select 1 from jsonb_array_elements(public.tm_inbox()) e where e ->> 'id' = '00000000-0000-0000-0000-0000007400d1') then raise exception 'FAIL: dismissed win still in the inbox'; end if;
  perform public.tm_dismiss('proposal', '00000000-0000-0000-0000-0000007400c2', 'Spam');
  if (select status from public.booking_proposals where id = '00000000-0000-0000-0000-0000007400c2') <> 'not_shoot' then raise exception 'FAIL: dismiss proposal'; end if;
  -- The owner reads the queue and the removals; nobody writes them from the app.
  if not exists (select 1 from public.ticket_removals where id = rid) then raise exception 'FAIL: owner cannot read removals'; end if;
  perform pg_temp.rls_expect($q$delete from public.ticket_removals$q$, 'permission denied');
  perform pg_temp.rls_expect($q$update public.shoot_writes set status = 'done'$q$, 'permission denied');
end $$;
reset role;

-- The server: claims each waiting write once.
set local role service_role;
do $$ declare n int; begin
  select count(*) into n from public.shoot_writes_claim() w where w.shoot_id = '00000000-0000-0000-0000-0000007400a1';
  if n <> 1 then raise exception 'FAIL: claim %', n; end if;
  select count(*) into n from public.shoot_writes_claim() w where w.shoot_id = '00000000-0000-0000-0000-0000007400a1';
  if n <> 0 then raise exception 'FAIL: claimed twice'; end if;
  -- Died on its 3rd try: the next claim marks it error instead of leaving it working forever.
  update public.shoot_writes set tries = 3, locked_at = now() - interval '6 minutes' where shoot_id = '00000000-0000-0000-0000-0000007400a1';
  perform public.shoot_writes_claim();
  if not exists (select 1 from public.shoot_writes where shoot_id = '00000000-0000-0000-0000-0000007400a1' and status = 'error' and tries = 3) then
    raise exception 'FAIL: dead write still working'; end if;
end $$;
reset role;

-- Huzaifa: reads the list (no money in it), changes nothing, no inbox. Crew and anon: nothing.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$ begin
  if not exists (select 1 from jsonb_array_elements(public.tm_list()) e where e ->> 'id' = '00000000-0000-0000-0000-0000007400b1') then raise exception 'FAIL: partner tm_list'; end if;
  if public.tm_inbox() <> '[]'::jsonb then raise exception 'FAIL: partner gets the inbox'; end if;
  if exists (select 1 from public.shoot_writes where shoot_id = '00000000-0000-0000-0000-0000007400a1')
     or exists (select 1 from public.ticket_removals) then raise exception 'FAIL: partner reads tm tables'; end if;
  perform pg_temp.rls_expect($q$select public.tm_save('{"group_id":"00000000-0000-0000-0000-0000007400ee","spots":3}')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.tm_remove(array['00000000-0000-0000-0000-0000007400b1']::uuid[])$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.tm_assign('00000000-0000-0000-0000-0000007400b1', '00000000-0000-0000-0000-0000000000c1')$q$, 'OWNER_ONLY');
end $$;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$ begin
  if public.tm_list() is not null then raise exception 'FAIL: crew gets tm_list'; end if;
  if public.tm_inbox() <> '[]'::jsonb then raise exception 'FAIL: crew gets the inbox'; end if;
  if exists (select 1 from public.shoot_writes) or exists (select 1 from public.ticket_removals) then raise exception 'FAIL: crew reads tm tables'; end if;
  perform pg_temp.rls_expect($q$select public.tm_save('{"kind":"Video","day":"2099-01-01"}')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.tm_remove(array['00000000-0000-0000-0000-0000007400b1']::uuid[])$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.tm_unassign('00000000-0000-0000-0000-0000007400b1')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.tm_dismiss('proposal', '00000000-0000-0000-0000-0000007400c1')$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.tm_repost('00000000-0000-0000-0000-0000007400b1')$q$, 'OWNER_ONLY');
end $$;
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$ begin
  perform pg_temp.rls_expect($q$select * from public.shoot_writes$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.tm_list()$q$, 'permission denied');
end $$;
reset role;

-- ================================================================ 75 brain-sync tick (R63)
-- pg_cron kicks the full brain-sync every 20 min, 7 AM–midnight Central, prod only, 15-min gap.
do $$ begin
  if has_function_privilege('authenticated', 'public.brain_sync_tick()', 'execute')
     or has_function_privilege('anon', 'public.brain_sync_tick()', 'execute')
     or has_function_privilege('authenticated', 'public.brain_sync_tick_due(timestamptz, timestamptz)', 'execute') then raise exception 'FAIL: brain_sync_tick grants'; end if;
  if not exists (select 1 from cron.job where jobname = 'crewhub-brain-sync-tick' and command like '%brain_sync_tick()%') then
    raise exception 'FAIL: no crewhub-brain-sync-tick cron job'; end if;
  -- 7:02 AM and 11:42 PM CST run; 6:42 AM and 12:02 AM don't; summer time too; 10 min after a kick doesn't.
  if not public.brain_sync_tick_due('2026-12-18 13:02+00', null) or not public.brain_sync_tick_due('2026-12-19 05:42+00', null)
     or public.brain_sync_tick_due('2026-12-18 12:42+00', null) or public.brain_sync_tick_due('2026-12-19 06:02+00', null)
     or not public.brain_sync_tick_due('2026-07-01 12:02+00', null) or public.brain_sync_tick_due('2026-07-01 11:42+00', null)
     or public.brain_sync_tick_due('2026-12-18 18:00+00', '2026-12-18 17:50+00')
     or not public.brain_sync_tick_due('2026-12-18 18:00+00', '2026-12-18 17:44+00') then raise exception 'FAIL: brain_sync_tick_due rule'; end if;
end $$;
-- Not prod (local / staging functions_url): never kicks.
set local role service_role;
do $$ begin
  if (select value from public.app_config where key = 'functions_url') not like '%oghbznqrrsslqutkgsaz%' or not exists (select 1 from public.app_config where key = 'functions_url') then
    if public.brain_sync_tick() then raise exception 'FAIL: brain_sync_tick kicked off prod'; end if;
  end if;
end $$;
reset role;

-- ================================================================ 76 Polish (F64)
-- Agent asks: older than 7 days expire (still in the feed), Later hides one from Needs you, feed_needs
-- counts open + not snoozed only; snooze is owner only, expire is server only. Who owes us: short names
-- (Lead Contact, else "– Name,", else 40 characters), never the raw title. Pipeline functions run jit off.
-- Test rows by fixed id / Rls76 names.
reset role;
insert into public.sales_agents (id, name, kind, owner_chat_match, sort) values
  ('00000000-0000-0000-0000-0000007600a0', 'Rls76 Agent', 'sales', '{}', 900) on conflict (id) do nothing;
insert into public.agent_reports (id, agent_id, kind, title, src_key, at, state) values
  ('00000000-0000-0000-0000-0000007600a1', '00000000-0000-0000-0000-0000007600a0', 'task', 'Rls76 fresh ask', 'rls76:1', now() - interval '1 day', 'open'),
  ('00000000-0000-0000-0000-0000007600a2', '00000000-0000-0000-0000-0000007600a0', 'task', 'Rls76 old ask', 'rls76:2', now() - interval '8 days', 'open'),
  ('00000000-0000-0000-0000-0000007600a3', '00000000-0000-0000-0000-0000007600a0', 'task', 'Rls76 later ask', 'rls76:3', now() - interval '2 days', 'open')
on conflict (id) do nothing;
insert into public.leads_mirror (notion_id, business, pay_status, deposit, pay_due, deal_stage, lead_contact) values
  ('rls76-owe-a', 'Rls76 Birthday shoot – Dana Fixture, Dallas 12/12 extra words', 'Deposit overdue', 150, public.central_today() - 2, 'Booked', null),
  ('rls76-owe-b', 'Rls76 Wedding – Someone, Frisco', 'Deposit due', 200, public.central_today() + 3, 'Booked', 'Rls76 Contact Person')
on conflict (notion_id) do nothing;
do $$ begin
  if has_function_privilege('authenticated', 'public.agent_reports_expire()', 'execute')
     or has_function_privilege('anon', 'public.agent_report_snooze(uuid, int)', 'execute') then raise exception 'FAIL: 76 grants'; end if;
  if not exists (select 1 from cron.job where jobname = 'crewhub-agent-asks-expire' and command like '%agent_reports_expire()%') then
    raise exception 'FAIL: no crewhub-agent-asks-expire cron job'; end if;
  if public.owe_name('Rls76 Birthday shoot – Dana Fixture, Dallas', null) <> 'Dana Fixture'
     or public.owe_name('Whatever – Dana, Plano', 'Rls76 Contact') <> 'Rls76 Contact'
     or public.owe_name(repeat('x', 60), null) <> repeat('x', 40)
     or public.owe_line('A – Bo, C', null, 1500, '2026-12-21', 'Deposit due') <> 'Bo $1,500 · due Dec 21 · Deposit due' then raise exception 'FAIL: owe_name / owe_line'; end if;
  if not exists (select 1 from pg_proc where oid = 'public.pipeline_rows(timestamptz)'::regprocedure and 'jit=off' = any (proconfig))
     or not exists (select 1 from pg_proc where oid = 'public.pipeline_board(jsonb)'::regprocedure and 'jit=off' = any (proconfig)) then
    raise exception 'FAIL: pipeline jit not off'; end if;
end $$;
set local role service_role;
do $$ begin
  perform public.agent_reports_expire();
  if (select state from public.agent_reports where id = '00000000-0000-0000-0000-0000007600a2') <> 'expired' then raise exception 'FAIL: 8-day ask not expired'; end if;
  if (select state from public.agent_reports where id = '00000000-0000-0000-0000-0000007600a1') <> 'open' then raise exception 'FAIL: fresh ask expired'; end if;
end $$;
reset role;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
declare f jsonb; c jsonb; s jsonb; a jsonb;
begin
  perform public.agent_report_snooze('00000000-0000-0000-0000-0000007600a3', 24);
  f := public.feed_needs();
  if not exists (select 1 from jsonb_array_elements(f) e where e ->> 'id' = '00000000-0000-0000-0000-0000007600a1') then raise exception 'FAIL: fresh ask not on Needs you'; end if;
  if exists (select 1 from jsonb_array_elements(f) e where e ->> 'id' in ('00000000-0000-0000-0000-0000007600a2', '00000000-0000-0000-0000-0000007600a3')) then
    raise exception 'FAIL: expired or snoozed ask on Needs you'; end if;
  -- Expired stays in the agent's history.
  a := public.agent_feed('00000000-0000-0000-0000-0000007600a0', 'task', 60);
  if not exists (select 1 from jsonb_array_elements(a -> 'reports') e where e ->> 'id' = '00000000-0000-0000-0000-0000007600a2' and e ->> 'state' = 'expired') then
    raise exception 'FAIL: expired ask gone from the feed'; end if;
  perform pg_temp.rls_expect($q$select public.agent_report_snooze('00000000-0000-0000-0000-0000007600a2', 24)$q$, 'NOT_FOUND');
  -- Short names on the Remote money panel and Stats; never the raw title.
  c := public.cockpit_panel() -> 'money' -> 'owes';
  if not exists (select 1 from jsonb_array_elements(c) e where e ->> 'id' = 'rls76-owe-a' and e ->> 'client' = 'Dana Fixture')
     or not exists (select 1 from jsonb_array_elements(c) e where e ->> 'id' = 'rls76-owe-b' and e ->> 'client' = 'Rls76 Contact Person') then
    raise exception 'FAIL: cockpit owes not by short name: %', c; end if;
  if c::text like '%Rls76 Birthday shoot%' then raise exception 'FAIL: raw title in cockpit owes'; end if;
  s := public.stats_board('{"period":"month"}') -> 'now' -> 'outstanding' -> 'rows';
  if s::text like '%Rls76 Birthday shoot%' then raise exception 'FAIL: raw title in stats outstanding'; end if;
end $$;
reset role;
set local role service_role;
do $$ declare r text; begin
  r := public.remote_instant_answer('action', 'owes', null, null) ->> 'result';
  if r not like '%Dana Fixture $150 · due % · Deposit overdue%' or r like '%Rls76 Birthday shoot%' then raise exception 'FAIL: Who Owes Us line: %', r; end if;
  r := public.remote_instant_answer('action', 'brief', null, null) ->> 'result';
  if r like '%Rls76 Birthday shoot%' then raise exception 'FAIL: raw title in Morning Brief'; end if;
end $$;
reset role;

-- Crew and Huzaifa (no money): no snooze, no owes.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$ begin
  perform pg_temp.rls_expect($q$select public.agent_report_snooze('00000000-0000-0000-0000-0000007600a1', 24)$q$, 'OWNER_ONLY');
  if public.feed_needs() <> '[]'::jsonb then raise exception 'FAIL: crew feed_needs'; end if;
  if public.cockpit_panel() is not null then raise exception 'FAIL: crew cockpit'; end if;
  if exists (select 1 from public.agent_reports) or exists (select 1 from public.leads_mirror) then raise exception 'FAIL: crew reads 76 tables'; end if;
end $$;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$ begin
  perform pg_temp.rls_expect($q$select public.agent_report_snooze('00000000-0000-0000-0000-0000007600a1', 24)$q$, 'OWNER_ONLY');
  if public.cockpit_panel() is not null then raise exception 'FAIL: partner cockpit'; end if;
end $$;
reset role;

-- ================================================================ 77 Health alerts (F65)
-- health_checks: Zuhayr reads, nobody writes from the app. health_beat / health_inputs /
-- health_alerts_tick: server only. Beats never move backwards. The rules live in
-- supabase/functions/_shared/health_rules.ts (deno tests).
do $$ begin
  if has_function_privilege('authenticated', 'public.health_beat(text, timestamptz)', 'execute')
     or has_function_privilege('anon', 'public.health_beat(text, timestamptz)', 'execute')
     or has_function_privilege('authenticated', 'public.health_inputs()', 'execute')
     or has_function_privilege('anon', 'public.health_inputs()', 'execute')
     or has_function_privilege('authenticated', 'public.health_alerts_tick()', 'execute') then raise exception 'FAIL: health function grants'; end if;
  if not exists (select 1 from cron.job where jobname = 'crewhub-health-alerts' and command like '%health_alerts_tick()%') then
    raise exception 'FAIL: no crewhub-health-alerts cron job'; end if;
  if (select count(*) from public.health_checks where key in ('notion', 'brain', 'helper', 'slack', 'scanner', 'agents', 'calendar')) <> 7 then
    raise exception 'FAIL: the seven health checks are not seeded'; end if;
end $$;
set local role service_role;
do $$
declare j jsonb;
begin
  delete from public.app_config where key in ('health_beat:rls77', 'health_beat:brain_sync');
  perform public.health_beat('rls77', '2026-12-18 18:00+00');
  perform public.health_beat('rls77', '2026-12-18 17:00+00'); -- older: ignored
  if (select value::timestamptz from public.app_config where key = 'health_beat:rls77') <> '2026-12-18 18:00+00' then raise exception 'FAIL: health_beat moved backwards'; end if;
  perform public.health_beat('rls77', now() + interval '1 day'); -- future: capped at now
  if (select value::timestamptz from public.app_config where key = 'health_beat:rls77') > now() then raise exception 'FAIL: health_beat took a future time'; end if;
  perform public.health_beat('Bad Name!', now());
  if exists (select 1 from public.app_config where key = 'health_beat:Bad Name!') then raise exception 'FAIL: health_beat took a bad source'; end if;
  perform public.health_beat('brain_sync', '2026-12-18 18:00+00');
  j := public.health_inputs();
  if not (j ? 'now' and j ? 'notion' and j ? 'helper' and j ? 'slack' and j ? 'agents' and j ? 'calendar' and j ? 'scanner')
     or jsonb_typeof(j -> 'slack') <> 'array' or jsonb_typeof(j -> 'agents') <> 'array' or jsonb_typeof(j -> 'helper' -> 'late') <> 'array' then
    raise exception 'FAIL: health_inputs shape %', j; end if;
  if (j -> 'brain' ->> 'beat_at')::timestamptz < '2026-12-18 18:00+00' then raise exception 'FAIL: health_inputs brain beat'; end if;
  update public.health_checks set state = 'bad', detail = 'rls77 test', fails = 2 where key = 'slack';
end $$;
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$ begin
  if not exists (select 1 from public.health_checks where key = 'slack' and detail = 'rls77 test') then raise exception 'FAIL: owner cannot read health_checks'; end if;
  perform pg_temp.rls_expect($q$insert into public.health_checks (key, label) values ('rls77', 'x')$q$, 'permission denied');
  perform pg_temp.rls_expect($q$update public.health_checks set state = 'ok' where key = 'slack'$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.health_inputs()$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.health_beat('brain_sync', now())$q$, 'permission denied');
end $$;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$ begin
  if exists (select 1 from public.health_checks) then raise exception 'FAIL: partner reads health_checks'; end if;
end $$;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$ begin
  if exists (select 1 from public.health_checks) then raise exception 'FAIL: crew reads health_checks'; end if;
  perform pg_temp.rls_expect($q$delete from public.health_checks$q$, 'permission denied');
end $$;
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$ begin
  perform pg_temp.rls_expect($q$select * from public.health_checks$q$, 'permission denied');
end $$;
reset role;

-- ================================================================ 78 Stats speed (F66)
-- money_one_offs() is money: server only, like money_booked(). Its rows follow 0071's rules
-- (section 71's test leads: the deposit lead counts on its shoot's day; plans and Yes don't count).
reset role;
do $$ begin
  if has_function_privilege('authenticated', 'public.money_one_offs()', 'execute')
     or has_function_privilege('anon', 'public.money_one_offs()', 'execute') then
    raise exception 'FAIL: money_one_offs is callable by app users'; end if;
  if not exists (select 1 from public.money_one_offs() where notion_id = 'rls71-deposit' and value = 300 and day = '2002-02-28') then
    raise exception 'FAIL: money_one_offs: deposit lead not on its shoot day'; end if;
  if exists (select 1 from public.money_one_offs() where notion_id in ('rls71-plan', 'rls71-yes', 'rls71-lost')) then
    raise exception 'FAIL: money_one_offs counts a plan, a Yes or a Lost deal'; end if;
end $$;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$ begin
  perform pg_temp.rls_expect($q$select * from public.money_one_offs()$q$, 'permission denied');
end $$;
reset role;

-- 79. Crew reminders + Sunday scorecard (0079, F67). Each push fires once per key, respects its hours
-- (no crew push midnight–6 AM; early calls go at 9 PM the night before), re-sends when the call time
-- moves, stops once uploaded / delivered; crew see only their own; the scorecard goes to the owner
-- only (never partner or crew) and puts the caller's claims back. Test shoots sit 400+ days out.
reset role;
update public.autopilot_switches set enabled = true where key in ('crew_call', 'raw_nudge', 'edit_nudge', 'sunday_scorecard', 'call_time');
insert into public.shoots (id, client_id, title, kind, day, start_time, call_time, place, status) values
  ('00000000-0000-0000-0000-0000007905a1', '00000000-0000-0000-0000-00000000c11e', 'Rls79 day', 'Video', public.central_today() + 401, '2 PM', '1 PM', '1 Main St, Plano TX', 'scheduled'),
  ('00000000-0000-0000-0000-0000007905a2', '00000000-0000-0000-0000-00000000c11e', 'Rls79 early', 'Photo', public.central_today() + 410, '6 AM', null, null, 'scheduled'),
  ('00000000-0000-0000-0000-0000007905a3', '00000000-0000-0000-0000-00000000c11e', 'Rls79 uploaded', 'Video', public.central_today() + 412, '2 PM', null, null, 'scheduled'),
  ('00000000-0000-0000-0000-0000007905a4', '00000000-0000-0000-0000-00000000c12e', 'Private Person – Rls79 portraits', 'Photo', public.central_today() + 430, '2 PM', null, '9 Hidden Ln', 'scheduled')
on conflict (id) do nothing;
insert into public.tickets (id, shoot_id, client_id, part, title, day, due, status, person_id) values
  ('00000000-0000-0000-0000-0000007908f1', '00000000-0000-0000-0000-0000007905a1', '00000000-0000-0000-0000-00000000c11e', 'shoot', 'Rls79 day', public.central_today() + 401, null, 'grabbed', '00000000-0000-0000-0000-0000000000c1'),
  ('00000000-0000-0000-0000-0000007908f2', '00000000-0000-0000-0000-0000007905a1', '00000000-0000-0000-0000-00000000c11e', 'shoot', 'Rls79 day', public.central_today() + 401, null, 'grabbed', '00000000-0000-0000-0000-0000000000a1'),
  ('00000000-0000-0000-0000-0000007908f3', '00000000-0000-0000-0000-0000007905a2', '00000000-0000-0000-0000-00000000c11e', 'shoot', 'Rls79 early', public.central_today() + 410, null, 'grabbed', '00000000-0000-0000-0000-0000000000c1'),
  ('00000000-0000-0000-0000-0000007908f4', '00000000-0000-0000-0000-0000007905a3', '00000000-0000-0000-0000-00000000c11e', 'shoot', 'Rls79 uploaded', public.central_today() + 412, null, 'done', '00000000-0000-0000-0000-0000000000c1'),
  ('00000000-0000-0000-0000-0000007908f6', '00000000-0000-0000-0000-0000007905a4', '00000000-0000-0000-0000-00000000c12e', 'shoot', 'Private Person – Rls79 portraits', public.central_today() + 430, null, 'grabbed', '00000000-0000-0000-0000-0000000000c1'),
  ('00000000-0000-0000-0000-0000007908f5', null, '00000000-0000-0000-0000-00000000c11e', 'edit', 'Rls79 reel', null, public.central_today() + 420, 'grabbed', '00000000-0000-0000-0000-0000000000c2')
on conflict (id) do nothing;
update public.tickets set uploaded_at = now() where id = '00000000-0000-0000-0000-0000007908f4';
do $$
declare
  d1 date := public.central_today() + 401;
  d2 date := public.central_today() + 410;
  d3 date := public.central_today() + 412;
  de date := public.central_today() + 420;
  sun date := public.central_today() + 500 + ((7 - extract(dow from public.central_today() + 500)::int) % 7);
  ct timestamptz := (d1 + time '13:00') at time zone 'America/Chicago';
  c text;
  m record;
  j jsonb;
  cl text;
  f text := '00000000-0000-0000-0000-';
  n int;
begin
  -- Server only, and the cron job.
  if has_function_privilege('authenticated', 'public.crew_reminders(timestamptz)', 'execute')
     or has_function_privilege('authenticated', 'public.sunday_scorecard(timestamptz)', 'execute')
     or has_function_privilege('authenticated', 'public.sc_numbers(date)', 'execute')
     or has_function_privilege('authenticated', 'public.sc_moves(date)', 'execute')
     or has_function_privilege('authenticated', 'public.cn_plan(timestamptz, timestamptz)', 'execute')
     or has_function_privilege('anon', 'public.crew_reminders_panel()', 'execute') then
    raise exception 'FAIL: the app (or anon) can run a server-only F67 function'; end if;
  if not exists (select 1 from cron.job where jobname = 'crewhub-crew-reminders' and command like '%crew_reminders()%') then
    raise exception 'FAIL: F67 cron job missing'; end if;
  if (select count(*) from public.autopilot_switches where key in ('crew_call', 'raw_nudge', 'edit_nudge', 'sunday_scorecard')) <> 4 then
    raise exception 'FAIL: F67 switches missing'; end if;

  -- Text and time rules (same cases as _shared/crew_reminders_test.ts).
  select * into m from public.cn_call_text('ICF', '13:00', true, false, '1 Main St, Plano TX');
  if m.title <> 'ICF · call 1 PM' or m.body <> '1 Main St, Plano TX · https://www.google.com/maps/search/?api=1&query=1%20Main%20St%2C%20Plano%20TX · Brief in Slate' then
    raise exception 'FAIL: call text % / %', m.title, m.body; end if;
  select * into m from public.cn_call_text('ICF', '06:30', false, true, null);
  if m.title <> 'ICF · start 6:30 AM tomorrow' or m.body <> 'No address yet · Brief in Slate' then raise exception 'FAIL: early call text % / %', m.title, m.body; end if;
  select * into m from public.cn_raw_text('ICF', false);
  if m.title <> 'Raws not uploaded: ICF' or m.body <> 'Upload ur raws for ICF tn, the edit''s waiting' then raise exception 'FAIL: raw text %', m.body; end if;
  select * into m from public.cn_edit_text('ICF', 'Recap reel', false);
  if m.title <> 'Edit due tomorrow: ICF' or m.body <> 'Recap reel · Deliver it in Slate when it''s done' then raise exception 'FAIL: edit text %', m.title; end if;
  if public.cn_send_at(timestamptz '2026-12-20 14:00 America/Chicago') <> timestamptz '2026-12-20 12:00 America/Chicago'
     or public.cn_send_at(timestamptz '2026-12-20 07:30 America/Chicago') <> timestamptz '2026-12-19 21:00 America/Chicago'
     or public.cn_send_at(timestamptz '2026-12-20 08:00 America/Chicago') <> timestamptz '2026-12-20 06:00 America/Chicago' then
    raise exception 'FAIL: cn_send_at'; end if;
  select * into m from public.sc_text('{"wk":{"booked":3200,"collected":2100},"lw":{"booked":1800,"collected":2500},"mtd":6400,"goal":12000,"quotes":{"n":6,"value":9000},"win_rate":40,"moves":["Acme deposit $500 overdue","Kim quote $2,000 stuck 9 days","ICF Tue 12/22 has no crew"]}');
  if m.title <> 'Week: $3,200 booked · $2,100 collected'
     or m.body <> 'Last week $1,800 · $2,500. Month: $6,400 of $12K (53%). Pipeline: 6 quotes, $9,000 · win rate 40%. Moves: 1) Acme deposit $500 overdue 2) Kim quote $2,000 stuck 9 days 3) ICF Tue 12/22 has no crew.' then
    raise exception 'FAIL: scorecard text % / %', m.title, m.body; end if;

  -- Call time: off → nothing; too early → nothing; 2 h before → crew A only (Zuhayr has his own); once; a
  -- moved call time sends again.
  update public.autopilot_switches set enabled = false where key = 'crew_call';
  if (public.crew_reminders(ct - interval '115 minutes') ->> 'crew_call')::int <> 0 then raise exception 'FAIL: crew call ran while off'; end if;
  update public.autopilot_switches set enabled = true where key = 'crew_call';
  if (public.crew_reminders(ct - interval '125 minutes') ->> 'crew_call')::int <> 0 then raise exception 'FAIL: crew call too early'; end if;
  if (public.crew_reminders(ct - interval '115 minutes') ->> 'crew_call')::int <> 1 then raise exception 'FAIL: crew call not sent (or sent to Zuhayr too)'; end if;
  if (public.crew_reminders(ct - interval '100 minutes') ->> 'crew_call')::int <> 0 then raise exception 'FAIL: crew call sent twice'; end if;
  if not exists (select 1 from public.notifications where person_id = (f || '0000000000c1')::uuid and kind = 'nudge' and ref = 'crewcall:' || f || '0000007905a1'
                   and title = 'RLS Test Client · call 1 PM' and link = '?tab=schedule&shoot=' || f || '0000007905a1' and body like '1 Main St, Plano TX · https://www.google.com/maps/%') then
    raise exception 'FAIL: crew call push text or link'; end if;
  if exists (select 1 from public.notifications where person_id = (f || '0000000000a1')::uuid and ref = 'crewcall:' || f || '0000007905a1') then
    raise exception 'FAIL: Zuhayr got the crew call push while his own reminder is on'; end if;
  update public.shoots set call_time = '3 PM' where id = (f || '0000007905a1')::uuid;
  if (public.crew_reminders(ct + interval '5 minutes') ->> 'crew_call')::int <> 1 then raise exception 'FAIL: moved call time not sent again'; end if;
  update public.shoots set call_time = '1 PM' where id = (f || '0000007905a1')::uuid;

  -- Early call (6 AM): nothing at 2 AM / 4 AM, nothing at 8:55 PM, sent at 9:05 PM the night before.
  if (public.crew_reminders((d2 + time '04:00') at time zone 'America/Chicago') ->> 'crew_call')::int <> 0 then raise exception 'FAIL: crew push at 4 AM'; end if;
  if (public.crew_reminders((d2 - 1 + time '20:55') at time zone 'America/Chicago') ->> 'crew_call')::int <> 0 then raise exception 'FAIL: early call before 9 PM'; end if;
  if (public.crew_reminders((d2 - 1 + time '21:05') at time zone 'America/Chicago') ->> 'crew_call')::int <> 1 then raise exception 'FAIL: early call not sent at 9 PM'; end if;
  if (public.crew_reminders((d2 - 1 + time '22:00') at time zone 'America/Chicago') ->> 'crew_call')::int <> 0 then raise exception 'FAIL: early call sent twice'; end if;
  -- Call moved after the 9 PM push went out: sent again on the day, without "tomorrow".
  update public.shoots set call_time = '7 AM' where id = (f || '0000007905a2')::uuid;
  if (public.crew_reminders((d2 + time '06:05') at time zone 'America/Chicago') ->> 'crew_call')::int <> 1 then raise exception 'FAIL: moved early call not sent the same morning'; end if;
  select title into c from public.notifications where ref = 'crewcall:' || f || '0000007905a2' and title like '%7 AM%';
  if c is distinct from 'RLS Test Client · call 7 AM' then raise exception 'FAIL: same-day call push says %', c; end if;


  -- A private client's name never reaches crew.
  if (public.crew_reminders((public.central_today() + 430 + time '12:05') at time zone 'America/Chicago') ->> 'crew_call')::int <> 1 then raise exception 'FAIL: private shoot call push not sent'; end if;
  if not exists (select 1 from public.notifications where person_id = (f || '0000000000c1')::uuid and ref = 'crewcall:' || f || '0000007905a4' and title = 'Rls79 portraits · start 2 PM')
     or exists (select 1 from public.notifications where person_id = (f || '0000000000c1')::uuid and kind = 'nudge' and (title || coalesce(body, '')) like '%Private Person%') then
    raise exception 'FAIL: crew push shows a private client name'; end if;

  -- Raw: 11 PM on the day to both holders, once; one more next morning at 10; then stop. Uploaded → never.
  if (public.crew_reminders((d1 + time '22:55') at time zone 'America/Chicago') ->> 'raw_nudge')::int <> 0 then raise exception 'FAIL: raw nudge before 11 PM'; end if;
  if (public.crew_reminders((d1 + time '23:05') at time zone 'America/Chicago') ->> 'raw_nudge')::int <> 2 then raise exception 'FAIL: raw nudge not sent to the shoot crew'; end if;
  if (public.crew_reminders((d1 + time '23:35') at time zone 'America/Chicago') ->> 'raw_nudge')::int <> 0 then raise exception 'FAIL: raw nudge twice'; end if;
  if (public.crew_reminders((d1 + 1 + time '09:55') at time zone 'America/Chicago') ->> 'raw_nudge')::int <> 0 then raise exception 'FAIL: raw follow-up before 10 AM'; end if;
  if (public.crew_reminders((d1 + 1 + time '10:05') at time zone 'America/Chicago') ->> 'raw_nudge')::int <> 2 then raise exception 'FAIL: raw follow-up not sent'; end if;
  if (public.crew_reminders((d1 + 2 + time '10:05') at time zone 'America/Chicago') ->> 'raw_nudge')::int <> 0
     or (public.crew_reminders((d1 + 1 + time '23:05') at time zone 'America/Chicago') ->> 'raw_nudge')::int <> 0 then raise exception 'FAIL: raw nudge did not stop'; end if;
  if (public.crew_reminders((d3 + time '23:05') at time zone 'America/Chicago') ->> 'raw_nudge')::int <> 0 then raise exception 'FAIL: raw nudge for an uploaded shoot'; end if;
  if not exists (select 1 from public.notifications where person_id = (f || '0000000000c1')::uuid and kind = 'nudge' and ref = 'raw:' || f || '0000007905a1'
                   and body like 'Upload ur raws for RLS Test Client %, the edit''s waiting') then raise exception 'FAIL: raw nudge text'; end if;

  -- Edit due: 10 AM the day before and on the day, once each; delivered → nothing.
  if (public.crew_reminders((de - 1 + time '09:55') at time zone 'America/Chicago') ->> 'edit_nudge')::int <> 0 then raise exception 'FAIL: edit nudge before 10 AM'; end if;
  if (public.crew_reminders((de - 1 + time '10:05') at time zone 'America/Chicago') ->> 'edit_nudge')::int <> 1 then raise exception 'FAIL: edit nudge (day before) not sent'; end if;
  if (public.crew_reminders((de - 1 + time '10:35') at time zone 'America/Chicago') ->> 'edit_nudge')::int <> 0 then raise exception 'FAIL: edit nudge twice'; end if;
  if (public.crew_reminders((de + time '10:05') at time zone 'America/Chicago') ->> 'edit_nudge')::int <> 1 then raise exception 'FAIL: edit nudge (due day) not sent'; end if;
  if not exists (select 1 from public.notifications where person_id = (f || '0000000000c2')::uuid and kind = 'nudge' and ref = 'editdue:' || f || '0000007908f5'
                   and link = '?tab=jobs&section=edit&ticket=' || f || '0000007908f5' and title like 'Edit due % RLS Test Client') then raise exception 'FAIL: edit nudge text or link'; end if;
  -- A "(Thumbtack)" shoot with no private client: the editor's push has the job, not the person's name.
  insert into public.shoots (id, title, kind, day, status) values ((f || '0000007905a5')::uuid, 'Private Person (Thumbtack) – Rls79 recap', 'Video', de - 5, 'done') on conflict (id) do nothing;
  insert into public.tickets (id, shoot_id, part, title, due, status, person_id) values
    ((f || '0000007908f7')::uuid, (f || '0000007905a5')::uuid, 'edit', 'Private Person (Thumbtack) – Rls79 recap', de + 5, 'grabbed', (f || '0000000000c2')::uuid) on conflict (id) do nothing;
  perform public.crew_reminders((de + 5 + time '10:05') at time zone 'America/Chicago');
  if not exists (select 1 from public.notifications where ref = 'editdue:' || f || '0000007908f7')
     or exists (select 1 from public.notifications where ref = 'editdue:' || f || '0000007908f7' and (title || coalesce(body, '')) like '%Private Person%') then
    raise exception 'FAIL: edit push shows a private client name: %', (select title || ' / ' || body from public.notifications where ref = 'editdue:' || f || '0000007908f7' limit 1); end if;
  delete from public.autopilot_marks where key like 'ed0:' || f || '0000007908f5:%';
  update public.tickets set delivered_at = now() where id = (f || '0000007908f5')::uuid;
  if (public.crew_reminders((de + time '10:15') at time zone 'America/Chicago') ->> 'edit_nudge')::int <> 0 then raise exception 'FAIL: edit nudge after delivery'; end if;

  -- Scorecard: Sunday 6 PM only, once, owner only; the caller's claims come back unchanged.
  if public.sunday_scorecard((sun + time '17:05') at time zone 'America/Chicago') <> 0
     or public.sunday_scorecard((sun - 1 + time '18:05') at time zone 'America/Chicago') <> 0 then raise exception 'FAIL: scorecard at the wrong time'; end if;
  update public.autopilot_switches set enabled = false where key = 'sunday_scorecard';
  if public.sunday_scorecard((sun + time '18:05') at time zone 'America/Chicago') <> 0 then raise exception 'FAIL: scorecard ran while off'; end if;
  update public.autopilot_switches set enabled = true where key = 'sunday_scorecard';
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  if public.sunday_scorecard((sun + time '18:05') at time zone 'America/Chicago') <> 1 then raise exception 'FAIL: scorecard not sent'; end if;
  if current_setting('request.jwt.claims', true) <> '{"role":"service_role"}' then raise exception 'FAIL: scorecard left the owner claims set'; end if;
  if public.sunday_scorecard((sun + time '18:35') at time zone 'America/Chicago') <> 0 then raise exception 'FAIL: scorecard twice'; end if;
  if not exists (select 1 from public.notifications where person_id = (f || '0000000000a1')::uuid and kind = 'scorecard' and ref = 'scorecard:' || sun
                   and link = '?tab=stats' and title like 'Week: $% booked · $% collected' and body like 'Last week $%Month: $%Pipeline: %Moves: %') then
    raise exception 'FAIL: scorecard Inbox item'; end if;
  if exists (select 1 from public.notifications x join public.people p on p.id = x.person_id where x.kind = 'scorecard' and p.role <> 'owner') then
    raise exception 'FAIL: the scorecard (money) went to someone who is not the owner'; end if;
end $$;

-- Crew see only their own pushes; the panel is Zuhayr's.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$ begin
  if not exists (select 1 from public.notifications where kind = 'nudge' and ref = 'crewcall:00000000-0000-0000-0000-0000007905a1') then
    raise exception 'FAIL: crew A cannot read their own call push'; end if;
  if exists (select 1 from public.notifications where ref like 'editdue:%' or kind = 'scorecard') then raise exception 'FAIL: crew A reads someone else''s push'; end if;
  perform pg_temp.rls_expect($q$select public.crew_reminders_panel()$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.crew_reminders()$q$, 'permission denied');
end $$;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000dddd","email":"rls-crew-b@example.test","role":"authenticated"}', true);
do $$ begin
  if not exists (select 1 from public.notifications where kind = 'nudge' and ref = 'editdue:00000000-0000-0000-0000-0000007908f5') then
    raise exception 'FAIL: crew B cannot read their edit push'; end if;
  if exists (select 1 from public.notifications where ref like 'crewcall:00000000-0000-0000-0000-0000007905%' or ref like 'raw:%' or kind = 'scorecard') then
    raise exception 'FAIL: crew B reads crew A''s pushes'; end if;
end $$;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$ begin
  if exists (select 1 from public.notifications where kind = 'scorecard') then raise exception 'FAIL: partner reads the scorecard'; end if;
  perform pg_temp.rls_expect($q$select public.crew_reminders_panel()$q$, 'OWNER_ONLY');
  perform pg_temp.rls_expect($q$select public.sc_numbers()$q$, 'permission denied');
end $$;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
declare j jsonb;
begin
  j := public.crew_reminders_panel();
  if jsonb_array_length(j -> 'switches') <> 4 or jsonb_typeof(j -> 'next') <> 'array' then raise exception 'FAIL: crew_reminders_panel shape %', j; end if;
  if exists (select 1 from jsonb_array_elements(j -> 'next') e where e::text ~* '"(price|owed|deposit|collected|booked)"') then
    raise exception 'FAIL: crew_reminders_panel carries money'; end if;
end $$;
reset role;

-- ================================================================ 82 Agents board (F70)
-- agent_runs / agent_wins: owner + partner read, crew and anon never, only the server writes.
-- agent_progress_import: server only, strips $ amounts, idempotent (same file twice = no change),
-- needs opens one Needs you ask and a later file closes it, agent_status kept in step, stuck → Health.
reset role;
insert into public.sales_agents (id, name, kind, active, sort) values
  ('00000000-0000-0000-0000-0000008200a1', 'Rls82 Agent', 'sales', true, 982)
on conflict (id) do nothing;
do $$ begin
  if has_function_privilege('authenticated', 'public.agent_progress_import(jsonb)', 'execute')
     or has_function_privilege('anon', 'public.agent_progress_import(jsonb)', 'execute')
     or has_function_privilege('authenticated', 'public.agent_board_agents()', 'execute')
     or has_function_privilege('authenticated', 'public.agent_value(timestamptz, timestamptz)', 'execute')
     or has_function_privilege('authenticated', 'public.agent_progress_agent(text)', 'execute')
     or has_function_privilege('authenticated', 'public.agent_progress_tick()', 'execute')
     or has_function_privilege('authenticated', 'public.agent_progress_prune()', 'execute')
     or has_function_privilege('anon', 'public.agent_board()', 'execute')
     or has_function_privilege('anon', 'public.agent_detail(uuid)', 'execute') then
    raise exception 'FAIL: F70 server-only function callable by the app'; end if;
  if not exists (select 1 from cron.job where jobname = 'crewhub-agent-progress' and command like '%agent_progress_tick()%')
     or not exists (select 1 from cron.job where jobname = 'crewhub-agent-progress-prune' and command like '%agent_progress_prune()%') then
    raise exception 'FAIL: F70 cron jobs missing'; end if;
  -- Kick rule: 7 AM–midnight Central, not within 4 minutes of the last kick.
  if not public.agent_progress_tick_due('2026-12-18 18:00+00', null)
     or public.agent_progress_tick_due('2026-12-18 18:00+00', '2026-12-18 17:58+00')
     or not public.agent_progress_tick_due('2026-12-18 18:00+00', '2026-12-18 17:55+00')
     or public.agent_progress_tick_due('2026-12-18 10:00+00', null) then raise exception 'FAIL: agent_progress_tick_due'; end if;
  if public.agent_nomoney('Quoted Kim $1,200.50 and Bo $2k (deposit $300) or 400 dollars') <> 'Quoted Kim and Bo (deposit or' then
    raise exception 'FAIL: agent_nomoney: %', public.agent_nomoney('Quoted Kim $1,200.50 and Bo $2k (deposit $300) or 400 dollars'); end if;
end $$;
set local role service_role;
do $$
declare
  a uuid := '00000000-0000-0000-0000-0000008200a1';
  t1 timestamptz := now() - interval '20 minutes';
  t2 timestamptz := now() - interval '10 minutes';
  f1 jsonb; f2 jsonb; f3 jsonb; r jsonb; n int;
begin
  f1 := jsonb_build_object('at', t1, 'agent', 'rls82-agent', 'run', 'rls82-run', 'state', 'running', 'step', 'Writing follow-up 3 of 8 ($450 quote)',
          'progress', jsonb_build_object('done', 3, 'total', 8), 'needs', '', 'next_run', null,
          'wins', jsonb_build_array(jsonb_build_object('kind', 'email_sent', 'count', 2, 'label', 'Sent quote $1,500 to Kim'),
                                    jsonb_build_object('kind', 'weird', 'label', 'Something else')));
  r := public.agent_progress_import(jsonb_build_array(f1, jsonb_build_object('at', t1, 'agent', '!!!', 'run', 'x', 'state', 'running')));
  if (r ->> 'runs')::int <> 1 or (r ->> 'wins')::int <> 2 or (r ->> 'skipped')::int <> 1 or not (r -> 'unknown') ? '!!!' then
    raise exception 'FAIL: agent_progress_import first: %', r; end if;
  -- Same file again: nothing changes.
  r := public.agent_progress_import(jsonb_build_array(f1));
  if (r ->> 'runs')::int <> 0 or (r ->> 'wins')::int <> 0 then raise exception 'FAIL: agent_progress_import not idempotent: %', r; end if;
  if (select sum(count) from public.agent_wins where agent_id = a) <> 3 then raise exception 'FAIL: wins double counted'; end if;
  if exists (select 1 from public.agent_wins where agent_id = a and label like '%$%')
     or exists (select 1 from public.agent_runs where agent_id = a and (step like '%$%' or log::text like '%$%')) then
    raise exception 'FAIL: money in agent_runs / agent_wins'; end if;
  if not exists (select 1 from public.agent_wins where agent_id = a and kind = 'other' and label = 'Something else') then raise exception 'FAIL: unknown win kind not other'; end if;
  if not exists (select 1 from public.agent_status where agent_id = a and state = 'running') then raise exception 'FAIL: agent_status not in step'; end if;
  -- Waiting with a question: one open ask on Needs you.
  f2 := jsonb_build_object('at', t2, 'agent', 'Rls82 Agent', 'run', 'rls82-run', 'state', 'waiting', 'step', 'Waiting', 'needs', 'Send Kim the $300 package?');
  perform public.agent_progress_import(jsonb_build_array(f2));
  if not exists (select 1 from public.agent_reports where agent_id = a and src_key = 'progress:rls82-run' and state = 'open' and kind = 'task' and title = 'Send Kim the package?') then
    raise exception 'FAIL: needs did not open a money-free ask'; end if;
  if not exists (select 1 from public.agent_runs where agent_id = a and run = 'rls82-run' and state = 'waiting' and jsonb_array_length(log) = 2) then
    raise exception 'FAIL: run not at its newest file'; end if;
  -- An older file arriving late never rolls the state back.
  perform public.agent_progress_import(jsonb_build_array(f1 || jsonb_build_object('at', t1 - interval '1 minute', 'wins', '[]'::jsonb)));
  if not exists (select 1 from public.agent_runs where agent_id = a and run = 'rls82-run' and state = 'waiting' and jsonb_array_length(log) = 3) then
    raise exception 'FAIL: an older file changed the run state'; end if;
  -- Running again without needs: the ask closes. Then it stalls for 45+ min: stuck in Health.
  f3 := jsonb_build_object('at', now() - interval '50 minutes' + interval '45 minutes', 'agent', 'Rls82 Agent', 'run', 'rls82-run', 'state', 'running', 'step', 'Back at it');
  perform public.agent_progress_import(jsonb_build_array(f3));
  if not exists (select 1 from public.agent_reports where agent_id = a and src_key = 'progress:rls82-run' and state = 'done') then raise exception 'FAIL: ask not closed'; end if;
  update public.agent_runs set updated_at = now() - interval '50 minutes' where agent_id = a and run = 'rls82-run';
  if not exists (select 1 from jsonb_array_elements(public.health_inputs() -> 'agents') e where e ->> 'name' = 'Rls82 Agent' and (e ->> 'stuck')::boolean) then
    raise exception 'FAIL: stuck run not in health_inputs'; end if;
  update public.agent_runs set updated_at = now() - interval '5 minutes' where agent_id = a and run = 'rls82-run';
  -- Prune keeps fresh rows.
  r := public.agent_progress_prune();
  if not exists (select 1 from public.agent_runs where agent_id = a) then raise exception 'FAIL: prune removed a fresh run'; end if;
end $$;
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
declare b jsonb; g jsonb; d jsonb;
begin
  if not exists (select 1 from public.agent_runs where agent_id = '00000000-0000-0000-0000-0000008200a1') then raise exception 'FAIL: owner cannot read agent_runs'; end if;
  perform pg_temp.rls_expect($q$insert into public.agent_wins (agent_id, run, kind, at) values ('00000000-0000-0000-0000-0000008200a1', 'x', 'post', now())$q$, 'permission denied');
  perform pg_temp.rls_expect($q$update public.agent_runs set state = 'done'$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.agent_progress_import('[]'::jsonb)$q$, 'permission denied');
  b := public.agent_board();
  if b is null or not (b ->> 'money')::boolean or not (b ->> 'reported')::boolean then raise exception 'FAIL: owner agent_board %', b; end if;
  select e into g from jsonb_array_elements(b -> 'agents') e where e ->> 'name' = 'Rls82 Agent';
  if g is null or (g -> 'today' ->> 'email_sent')::int <> 2 or g ->> 'state' <> 'running' or (g ->> 'done')::int is not null and false then
    raise exception 'FAIL: owner board card %', g; end if;
  if not (g -> 'value' -> 'month' ? 'booked') then raise exception 'FAIL: owner board value has no $'; end if;
  d := public.agent_detail('00000000-0000-0000-0000-0000008200a1');
  if jsonb_array_length(d -> 'runs') < 1 or jsonb_array_length(d -> 'wins') <> 2 or jsonb_array_length(d -> 'per_day') <> 7 then raise exception 'FAIL: agent_detail %', d; end if;
  if public.agent_board_line() is null then raise exception 'FAIL: owner agent_board_line'; end if;
end $$;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
declare b jsonb;
begin
  if not exists (select 1 from public.agent_wins where agent_id = '00000000-0000-0000-0000-0000008200a1') then raise exception 'FAIL: partner cannot read agent_wins'; end if;
  b := public.agent_board();
  if b is null then raise exception 'FAIL: partner agent_board null'; end if;
  if not public.partner_sees_money() and ((b ->> 'money')::boolean or b::text like '%"booked"%' or b::text like '%"collected"%') then
    raise exception 'FAIL: partner without partner_money sees $ on the board'; end if;
  perform pg_temp.rls_expect($q$select public.agent_progress_import('[]'::jsonb)$q$, 'permission denied');
end $$;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$ begin
  if exists (select 1 from public.agent_runs) or exists (select 1 from public.agent_wins) then raise exception 'FAIL: crew reads agent_runs / agent_wins'; end if;
  if public.agent_board() is not null or public.agent_detail('00000000-0000-0000-0000-0000008200a1') is not null or public.agent_board_line() is not null then
    raise exception 'FAIL: crew gets the agents board'; end if;
  perform pg_temp.rls_expect($q$delete from public.agent_runs$q$, 'permission denied');
end $$;
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$ begin
  perform pg_temp.rls_expect($q$select * from public.agent_runs$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select * from public.agent_wins$q$, 'permission denied');
  perform pg_temp.rls_expect($q$select public.agent_board()$q$, 'permission denied');
end $$;
reset role;

-- ================================================================ 83 Perfect Slate (F71)
-- Health inputs carry next_run; board value: found / replied / meetings by their meaning (fixture);
-- onboarding 'push' step for crew, partner and owner (never ticked by "already working"); sync errors
-- count only the unresolved ones (Home and the Settings badge). Server-only helpers stay server only.
reset role;
do $$ begin
  if has_function_privilege('authenticated', 'public.sync_open_errors()', 'execute')
     or has_function_privilege('anon', 'public.sync_open_errors()', 'execute')
     or has_function_privilege('authenticated', 'public.hub_counts_base()', 'execute')
     or has_function_privilege('authenticated', 'public.agent_value(timestamptz, timestamptz)', 'execute')
     or has_function_privilege('anon', 'public.hub_counts()', 'execute') then
    raise exception 'FAIL: F71 server-only function callable by the app'; end if;
end $$;
-- Fixture: an agent that owns leads by Owner chat, five leads with known answers.
insert into public.sales_agents (id, name, kind, owner_chat_match, active, sort) values
  ('00000000-0000-0000-0000-0000008300a1', 'Rls83 Closer', 'sales', '{Rls83Chat}', true, 983)
on conflict (id) do nothing;
insert into public.leads_mirror (notion_id, business, status, deal_stage, owner_chat, notes, notion_created_at) values
  ('rls83-l1', 'Rls83 Quoted',   'Proposal sent',  'Quoted', 'Rls83Chat', null, now()),               -- replied, no meeting
  ('rls83-l2', 'Rls83 Lost',     'Lost',           'Lost',   'Rls83Chat', '[LOST] No reply', now()),  -- found only (was "replied")
  ('rls83-l3', 'Rls83 Meeting',  'Meeting booked', 'Warm',   'Rls83Chat', null, now()),               -- replied + meeting
  ('rls83-l4', 'Rls83 Cold',     'Contacted',      null,     'Rls83Chat', null, now()),               -- found only
  ('rls83-l5', 'Rls83 Ghosted',  'Lost',           'Lost',   'Rls83Chat', '[REPLIED] asked dates [LOST] went quiet', now()) -- replied, lost later
on conflict (notion_id) do nothing;
do $$
declare v record; i jsonb;
begin
  select * into v from public.agent_value(now() - interval '1 day', now() - interval '1 day') where agent = 'rls83 closer' and win = 'all';
  if v is null or v.found <> 5 or v.replied <> 3 or v.meetings <> 1 or v.won <> 0 then
    raise exception 'FAIL: agent_value funnel (want 5 found · 3 replied · 1 meeting): %', to_jsonb(v); end if;
  -- Health inputs: every agent row has next_run (null when not scheduled).
  insert into public.agent_status (agent_id, state, last_run, next_run, at)
  values ('00000000-0000-0000-0000-0000008300a1', 'idle', now() - interval '2 days', null, now())
  on conflict (agent_id) do update set next_run = null;
  select e into i from jsonb_array_elements(public.health_inputs() -> 'agents') e where e ->> 'name' = 'Rls83 Closer';
  if i is null or not (i ? 'next_run') or i ->> 'next_run' is not null then raise exception 'FAIL: health_inputs next_run %', i; end if;
end $$;
-- Sync errors: an error fixed by a later good run doesn't count; one with no good run after does.
do $$
declare n0 int := public.sync_open_errors();
begin
  insert into public.sync_log (source, ok, message, at) values
    ('rls83_src', false, 'Notion 502', now() - interval '3 hours'), ('rls83_src', true, 'ok', now() - interval '2 hours');
  if public.sync_open_errors() <> n0 then raise exception 'FAIL: a fixed sync error still counts'; end if;
  insert into public.sync_log (source, ok, message, at) values ('rls83_src2', false, 'Notion 502', now() - interval '1 hour');
  if public.sync_open_errors() <> n0 + 1 then raise exception 'FAIL: an open sync error is not counted'; end if;
end $$;
-- Push step: Test Crew A has logged hours (already working), still no push until a subscription exists.
delete from public.push_subscriptions where person_id in ('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000c1');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$ begin
  if exists (select 1 from public.onboarding_progress() o where o.person_id <> '00000000-0000-0000-0000-0000000000c1') then
    raise exception 'FAIL: crew sees someone else''s onboarding'; end if;
  if not exists (select 1 from public.onboarding_progress() o where o.step = 'push' and not o.done) then
    raise exception 'FAIL: crew push step missing or done without a subscription'; end if;
  if exists (select 1 from public.onboarding_progress() o where o.step = 'notifications') then raise exception 'FAIL: old notifications step still listed'; end if;
  insert into public.push_subscriptions (person_id, endpoint, p256dh, auth) values ('00000000-0000-0000-0000-0000000000c1', 'https://push.example.test/rls83', 'k', 'a');
  if not exists (select 1 from public.onboarding_progress() o where o.step = 'push' and o.done) then raise exception 'FAIL: push step not done with a subscription'; end if;
end $$;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
declare c jsonb; hd jsonb;
begin
  if (select array_agg(o.step) from public.onboarding_progress() o where o.person_id = '00000000-0000-0000-0000-0000000000a1') <> array['push']
     or (select array_agg(o.step) from public.onboarding_progress() o where o.person_id = '00000000-0000-0000-0000-0000000000b1') <> array['push'] then
    raise exception 'FAIL: owner / partner should have only the push step'; end if;
  if exists (select 1 from public.onboarding_progress() o where o.person_id = '00000000-0000-0000-0000-0000000000a1' and o.done) then
    raise exception 'FAIL: owner push done without a subscription'; end if;
  c := public.hub_counts();
  if c is null or (c ->> 'sync_errors')::int is distinct from (select count(*)::int from public.sync_log l where not l.ok and l.at > now() - interval '24 hours'
        and not public.sync_is_setup(l.message) and not exists (select 1 from public.sync_log k where k.ok and k.source = l.source and k.at > l.at)) then
    raise exception 'FAIL: hub_counts sync_errors not the unresolved count: %', c ->> 'sync_errors'; end if;
  hd := public.home_dashboard();
  if (hd -> 'sync' ->> 'errors_24h')::int is distinct from (c ->> 'sync_errors')::int then
    raise exception 'FAIL: Home errors_24h % <> %', hd -> 'sync' ->> 'errors_24h', c ->> 'sync_errors'; end if;
end $$;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$ begin
  if public.hub_counts() ? 'sync_errors' then raise exception 'FAIL: crew gets sync_errors'; end if;
  if public.home_dashboard() ? 'sync' then raise exception 'FAIL: crew gets Home sync'; end if;
  perform pg_temp.rls_expect($q$select public.sync_open_errors()$q$, 'permission denied');
end $$;
reset role;

-- 0084: agents board import. A bad row doesn't stop the others; an agent Slate doesn't know is added
-- once, off Needs you; health gets next_run. Server only.
reset role;
do $$
declare r jsonb; t timestamptz := now() - interval '5 minutes';
begin
  if has_function_privilege('authenticated', 'public.agent_progress_import(jsonb)', 'execute')
     or has_function_privilege('authenticated', 'public.agent_progress_import_core(jsonb)', 'execute')
     or has_function_privilege('anon', 'public.agent_progress_import_core(jsonb)', 'execute') then
    raise exception 'FAIL: the app can run the agent progress import'; end if;
  r := public.agent_progress_import(jsonb_build_array(
    jsonb_build_object('at', t, 'agent', 'Rls83 Scout', 'run', 'r1', 'state', 'done', 'next_run', '2026-02-30T10:00:00Z'),
    jsonb_build_object('at', t, 'agent', 'Rls83 Scout', 'run', 'r2', 'state', 'done', 'next_run', now() + interval '1 day'),
    jsonb_build_object('at', t, 'agent', 'rls83-scout', 'run', 'r3', 'state', 'idle')));
  if (r ->> 'runs')::int <> 2 or (r ->> 'skipped')::int <> 1 then raise exception 'FAIL: bad progress row stopped the import: %', r; end if;
  if (select count(*) from public.sales_agents where name ilike 'rls83%scout' and active and not is_new) <> 1 then raise exception 'FAIL: unknown progress agent not added once'; end if;
  if not exists (select 1 from jsonb_array_elements(public.health_inputs() -> 'agents') e where e ->> 'name' = 'Rls83 Scout' and e ->> 'next_run' is not null) then
    raise exception 'FAIL: health_inputs has no next_run'; end if;
end $$;

-- 0085: CONFIRMED books itself, once per deal; REQUEST waits.
update public.settings set auto_book = true where id = 1;
do $$
declare
  d date := public.central_today() + 70;
  n1 text := repeat('84a1', 8); n2 text := repeat('84a2', 8);
  b jsonb := jsonb_build_object('v', 1, 'agent', 'Deal Desk', 'kind', 'booking');
begin
  insert into public.leads_mirror (notion_id, business, job_value) values (n1, 'Rls84 Lead One', 400), (n2, 'Rls84 Lead Two', 900) on conflict (notion_id) do nothing;
  -- Deal Desk already made lead Two's Shoot: the same day under another title, so only the lead matches.
  insert into public.shoots (id, title, day, status) values ('00000000-0000-0000-0000-0000008500a1', 'Gala night', d + 1, 'scheduled') on conflict (id) do nothing;
  insert into public.shoot_leads (shoot_id, lead_notion_id) values ('00000000-0000-0000-0000-0000008500a1', n2) on conflict do nothing;
  perform public.agent_feed_import(jsonb_build_array(
    b || jsonb_build_object('title', 'one', 'ref', 'rls84-1', 'data', jsonb_build_object('client', 'Newname84 Person', 'notion_id', n1, 'date', d::text, 'time', '5 PM', 'confidence', 'CONFIRMED', 'said', 'yes $400 works')),
    b || jsonb_build_object('title', 'two', 'ref', 'rls84-2', 'data', jsonb_build_object('client', 'Othername84 Person', 'notion_id', n2, 'date', (d + 1)::text, 'confidence', 'CONFIRMED')),
    b || jsonb_build_object('title', 'three', 'ref', 'rls84-3', 'data', jsonb_build_object('client', 'Othername84 Person', 'notion_id', n2, 'date', (d + 5)::text, 'confidence', 'CONFIRMED')),
    b || jsonb_build_object('title', 'four', 'ref', 'rls84-4', 'data', jsonb_build_object('client', 'Rls84 Lead One', 'date', (d + 9)::text, 'confidence', 'REQUEST'))));
  if not exists (select 1 from public.sales_finalizations where business = 'Newname84 Person' and lead_notion_id = n1 and price = 400 and deposit = 200 and note not like '%$%') then
    raise exception 'FAIL: confirmed booking with a known lead not booked (0085)'; end if;
  if (select status || '|' || shoot_id from public.booking_proposals where client = 'Othername84 Person' and day = d + 1) is distinct from 'booked|00000000-0000-0000-0000-0000008500a1' then
    raise exception 'FAIL: a deal that already has its Shoot not settled (0085)'; end if;
  if (select status || '|' || auto_skip from public.booking_proposals where client = 'Othername84 Person' and day = d + 5) not like 'open|This deal is already on %' then
    raise exception 'FAIL: second Shoot for one deal (0085)'; end if;
  if (select status from public.booking_proposals where client = 'Rls84 Lead One') <> 'open' then raise exception 'FAIL: a REQUEST was booked (0085)'; end if;
  perform public.auto_book_run();
  if (select count(*) from public.sales_finalizations where business in ('Newname84 Person', 'Othername84 Person', 'Rls84 Lead One')) <> 1 then raise exception 'FAIL: booked twice (0085)'; end if;
end $$;
update public.settings set auto_book = false where id = 1;
-- ================================================================ 86 Focus list on Home (F72)
-- home_focus(): owner gets the focus list (from brain_snapshot) + the "Decided by agents" feed;
-- partner the feed only, no $ without partner_money; crew and anon nothing. nav_badges focus = items.
reset role;
insert into public.sales_agents (id, name, kind, active, sort) values
  ('00000000-0000-0000-0000-0000008600a1', 'Rls86 Agent', 'sales', true, 986)
on conflict (id) do nothing;
insert into public.brain_snapshot (id, data) values (1, '{}'::jsonb) on conflict (id) do nothing;
update public.brain_snapshot set data = data || jsonb_build_object(
  'focus', jsonb_build_object('updated', 'rls86', 'updated_at', null, 'items', jsonb_build_array(
    jsonb_build_object('n', 1, 'title', 'Rls86 first', 'detail', 'Call ($1,200/mo)'),
    jsonb_build_object('n', 2, 'title', 'Rls86 second', 'detail', null))),
  'decided', jsonb_build_array(
    jsonb_build_object('agent', 'Rls86 Agent', 'at', to_char(now() - interval '1 hour', 'YYYY-MM-DD"T"HH24:MI:SSOF'), 'text', 'Rls86 quoted $500 to a lead'),
    jsonb_build_object('agent', 'Rls86 Agent', 'at', to_char(now() - interval '3 days', 'YYYY-MM-DD"T"HH24:MI:SSOF'), 'text', 'Rls86 too old')))
 where id = 1;
insert into public.agent_reports (agent_id, kind, title, src_key, state, at, decided_at) values
  ('00000000-0000-0000-0000-0000008600a1', 'task', 'Rls86 closed by agent', 'progress:rls86-run', 'done', now() - interval '2 hours', now() - interval '2 hours'),
  ('00000000-0000-0000-0000-0000008600a1', 'task', 'Rls86 ran out', 'rls86-expired', 'expired', now() - interval '8 days', now() - interval '30 minutes'),
  ('00000000-0000-0000-0000-0000008600a1', 'task', 'Rls86 still open', 'rls86-open', 'open', now(), null);
do $$ begin
  if has_function_privilege('anon', 'public.home_focus()', 'execute') then raise exception 'FAIL: anon can call home_focus'; end if;
end $$;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
declare f jsonb; t text;
begin
  f := public.home_focus();
  if f is null or jsonb_array_length(f -> 'focus' -> 'items') <> 2 or f -> 'focus' -> 'items' -> 0 ->> 'title' <> 'Rls86 first' then
    raise exception 'FAIL: owner home_focus focus %', f -> 'focus'; end if;
  t := (f -> 'decided')::text;
  -- The feed keeps the newest 20. On prod, real rows and other sections' test rows (made at now())
  -- can push these out, so a missing row only fails while the feed still has room for it.
  if (t not like '%Rls86 quoted $500%' or t not like '%Sorted it out: Rls86 closed by agent%' or t not like '%Expired after 7 days: Rls86 ran out%')
     and (jsonb_array_length(f -> 'decided') < 20 or (f -> 'decided' -> 19 ->> 'at')::timestamptz < now() - interval '2 hours') then
    raise exception 'FAIL: owner decided feed %', t; end if;
  if t like '%Rls86 too old%' or t like '%Rls86 still open%' then raise exception 'FAIL: decided feed has old or open rows'; end if;
  if jsonb_array_length(f -> 'decided') > 20 then raise exception 'FAIL: decided feed over 20'; end if;
  if (public.nav_badges() ->> 'focus')::int <> 2 then raise exception 'FAIL: nav_badges focus %', public.nav_badges(); end if;
end $$;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
declare f jsonb;
begin
  f := public.home_focus();
  if f is null or f -> 'focus' <> 'null'::jsonb then raise exception 'FAIL: partner gets the focus list %', f -> 'focus'; end if;
  if (f -> 'decided')::text not like '%Rls86 quoted%' then raise exception 'FAIL: partner has no decided feed'; end if;
  if not public.partner_sees_money() and (f -> 'decided')::text like '%$500%' then raise exception 'FAIL: partner sees $ in decided'; end if;
  if public.nav_badges() ? 'focus' then raise exception 'FAIL: partner gets the focus badge'; end if;
end $$;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$ begin
  if public.home_focus() is not null then raise exception 'FAIL: crew gets home_focus'; end if;
  if public.nav_badges() ? 'focus' then raise exception 'FAIL: crew gets the focus badge'; end if;
  if exists (select 1 from public.brain_snapshot) then raise exception 'FAIL: crew reads brain_snapshot'; end if;
end $$;
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$ begin
  perform pg_temp.rls_expect($q$select public.home_focus()$q$, 'permission denied');
end $$;
reset role;

-- ================================================================ 87 Ticket restart (0087)
-- Archived tickets are off every board (is_current false, not in tm_list). The restart backup is
-- owner-only. restart_tickets / undo / archive_finished_tickets are server-only.
reset role;
insert into public.tickets (id, group_id, part, title, day, status, archived_at) values
  ('00000000-0000-0000-0000-0000008700f1', '00000000-0000-0000-0000-0000008700a1', 'shoot', 'Rls87 archived', public.central_today() + 2, 'open', now())
on conflict (id) do nothing;
insert into public.tickets_archive_20261224 (id, group_id, part, title, status) values
  ('00000000-0000-0000-0000-0000008700f2', '00000000-0000-0000-0000-0000008700a2', 'shoot', 'Rls87 backup row', 'open')
on conflict (id) do nothing;
do $$ begin
  if public.is_current((select t from public.tickets t where t.id = '00000000-0000-0000-0000-0000008700f1')) then raise exception 'FAIL: archived ticket is current'; end if;
  if has_function_privilege('authenticated', 'public.restart_tickets(text)', 'execute') then raise exception 'FAIL: users can call restart_tickets'; end if;
  if has_function_privilege('authenticated', 'public.restart_tickets_undo(text)', 'execute') then raise exception 'FAIL: users can call restart_tickets_undo'; end if;
  if has_function_privilege('authenticated', 'public.archive_finished_tickets()', 'execute') then raise exception 'FAIL: users can call archive_finished_tickets'; end if;
  if has_table_privilege('anon', 'public.tickets_archive_20261224', 'select') then raise exception 'FAIL: anon can read the ticket backup'; end if;
end $$;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$ begin
  if public.tm_list()::text like '%Rls87 archived%' then raise exception 'FAIL: tm_list shows an archived ticket'; end if;
  if not exists (select 1 from public.tickets_archive_20261224 where title = 'Rls87 backup row') then raise exception 'FAIL: owner cannot read the ticket backup'; end if;
  perform pg_temp.rls_expect($q$insert into public.tickets_archive_20261224 (id, group_id, part, title, status) values (gen_random_uuid(), gen_random_uuid(), 'shoot', 'x', 'open')$q$, 'permission denied');
end $$;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$ begin
  if exists (select 1 from public.tickets_archive_20261224) then raise exception 'FAIL: partner reads the ticket backup'; end if;
end $$;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$ begin
  if exists (select 1 from public.tickets_archive_20261224) then raise exception 'FAIL: crew reads the ticket backup'; end if;
  perform pg_temp.rls_expect($q$select public.restart_tickets('restart-2026-12-24')$q$, 'permission denied');
end $$;
reset role;

-- ================================================================ 88 Delivery message (0088)
-- A shoot going to done makes one owner-only delivery message (review link, testimonial ask, plan
-- for business clients). Partner and crew read none; only the owner marks it sent.
reset role;
-- (inside the test's transaction, rolled back) a known plan so the pitch line can be checked
insert into public.price_book (id, book) values (1, '{}') on conflict (id) do nothing;
update public.price_book set book = book || '{"packages":{"lawyer_monthly":{"price":1300,"label":"Rls88 law plan","includes":"x"}}}' where id = 1;
insert into public.clients (id, name) values ('00000000-0000-0000-0000-0000008800c1', 'Rls88 Law Office')
on conflict (id) do nothing;
insert into public.shoots (id, client_id, title, status) values
  ('00000000-0000-0000-0000-0000008800d1', '00000000-0000-0000-0000-0000008800c1', 'Rls88 shoot', 'scheduled')
on conflict (id) do nothing;
update public.shoots set status = 'done' where id = '00000000-0000-0000-0000-0000008800d1';
do $$ declare b text; begin
  select body into b from public.delivery_messages where shoot_id = '00000000-0000-0000-0000-0000008800d1';
  if b is null then raise exception 'FAIL: no delivery message for a delivered shoot'; end if;
  if b not like '%g.page/r/CeYRF6Weyu9UEBI/review%' then raise exception 'FAIL: delivery message has no review link'; end if;
  if b not like '%Rls88 law plan is $1300/mo%' then raise exception 'FAIL: law client gets no law plan line'; end if;
  if has_function_privilege('authenticated', 'public.make_delivery_message(uuid)', 'execute') then raise exception 'FAIL: users can call make_delivery_message'; end if;
  if has_table_privilege('anon', 'public.delivery_messages', 'select') then raise exception 'FAIL: anon can read delivery messages'; end if;
  -- made once: a second done -> done change does not add or rewrite it
  update public.shoots set status = 'scheduled' where id = '00000000-0000-0000-0000-0000008800d1';
  update public.shoots set status = 'done' where id = '00000000-0000-0000-0000-0000008800d1';
  if (select count(*) from public.delivery_messages where shoot_id = '00000000-0000-0000-0000-0000008800d1') <> 1 then raise exception 'FAIL: delivery message made twice'; end if;
end $$;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$ begin
  if exists (select 1 from public.delivery_messages) then raise exception 'FAIL: partner reads delivery messages'; end if;
  perform pg_temp.rls_expect($q$select public.mark_delivery_message('00000000-0000-0000-0000-0000008800d1', 'sent')$q$, 'permission denied');
end $$;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$ begin
  if exists (select 1 from public.delivery_messages) then raise exception 'FAIL: crew reads delivery messages'; end if;
  perform pg_temp.rls_expect($q$select public.mark_delivery_message('00000000-0000-0000-0000-0000008800d1', 'sent')$q$, 'permission denied');
end $$;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$ begin
  if not exists (select 1 from public.delivery_messages where shoot_id = '00000000-0000-0000-0000-0000008800d1') then raise exception 'FAIL: owner cannot read delivery messages'; end if;
  if not public.mark_delivery_message('00000000-0000-0000-0000-0000008800d1', 'sent') then raise exception 'FAIL: owner cannot mark a delivery message sent'; end if;
  perform pg_temp.rls_expect($q$update public.delivery_messages set body = 'x'$q$, 'permission denied');
end $$;
reset role;

-- ================================================================ 89 Client report (0089)
-- make_client_reports writes one owner-only monthly draft per retainer client with work that
-- month (shoots held, edits delivered); none for other clients; made once. Partner and crew read
-- none; only the owner marks it sent. Fixed November 2026 dates, so the check doesn't move.
reset role;
insert into public.clients (id, name, kind) values
  ('00000000-0000-0000-0000-0000008900c1', 'Rls89 Monthly Co', 'retainer'),
  ('00000000-0000-0000-0000-0000008900c2', 'Rls89 One-off', 'marketplace')
on conflict (id) do nothing;
insert into public.shoots (id, client_id, title, day, status) values
  ('00000000-0000-0000-0000-0000008900d1', '00000000-0000-0000-0000-0000008900c1', 'Rls89 Nov shoot', '2026-11-12', 'scheduled'),
  ('00000000-0000-0000-0000-0000008900d2', '00000000-0000-0000-0000-0000008900c1', 'Rls89 cancelled shoot', '2026-11-13', 'cancelled'),
  ('00000000-0000-0000-0000-0000008900d3', '00000000-0000-0000-0000-0000008900c2', 'Rls89 one-off shoot', '2026-11-14', 'scheduled')
on conflict (id) do nothing;
insert into public.tickets (id, group_id, shoot_id, part, title, status, delivered_at) values
  ('00000000-0000-0000-0000-0000008900e1', '00000000-0000-0000-0000-0000008900f1', '00000000-0000-0000-0000-0000008900d1', 'edit', 'Rls89 Nov reel', 'done', '2026-11-20 18:00+00'),
  ('00000000-0000-0000-0000-0000008900e2', '00000000-0000-0000-0000-0000008900f1', '00000000-0000-0000-0000-0000008900d1', 'edit', 'Rls89 Dec reel', 'done', '2026-12-01 07:00+00')
on conflict (id) do nothing;
do $$ declare b text; n int; begin
  n := public.make_client_reports('2026-11-15');
  if n < 1 then raise exception 'FAIL: make_client_reports made nothing'; end if;
  select body into b from public.client_reports where client_id = '00000000-0000-0000-0000-0000008900c1' and month = '2026-11-01';
  if b is null then raise exception 'FAIL: no client report for a retainer client with work'; end if;
  if b not like '%November 2026%' or b not like '%Rls89 Nov shoot%' or b not like '%Rls89 Nov reel%' then raise exception 'FAIL: client report is missing the month''s work'; end if;
  -- cancelled shoots and work from another month stay out (Dec 1 07:00 UTC = Dec 1 1 AM Central)
  if b like '%Rls89 cancelled shoot%' or b like '%Rls89 Dec reel%' then raise exception 'FAIL: client report lists the wrong work'; end if;
  if exists (select 1 from public.client_reports where client_id = '00000000-0000-0000-0000-0000008900c2') then raise exception 'FAIL: non-retainer client got a report'; end if;
  if public.make_client_reports('2026-11-15') <> 0 then raise exception 'FAIL: client report made twice'; end if;
  if has_function_privilege('authenticated', 'public.make_client_reports(date)', 'execute') then raise exception 'FAIL: users can call make_client_reports'; end if;
  if has_table_privilege('anon', 'public.client_reports', 'select') then raise exception 'FAIL: anon can read client reports'; end if;
end $$;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$ begin
  if exists (select 1 from public.client_reports) then raise exception 'FAIL: partner reads client reports'; end if;
  perform pg_temp.rls_expect($q$select public.mark_client_report('00000000-0000-0000-0000-0000008900c1', '2026-11-01', 'sent')$q$, 'permission denied');
end $$;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000cccc","email":"rls-crew-a@example.test","role":"authenticated"}', true);
do $$ begin
  if exists (select 1 from public.client_reports) then raise exception 'FAIL: crew reads client reports'; end if;
  perform pg_temp.rls_expect($q$select public.mark_client_report('00000000-0000-0000-0000-0000008900c1', '2026-11-01', 'sent')$q$, 'permission denied');
end $$;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$ begin
  if not exists (select 1 from public.client_reports where client_id = '00000000-0000-0000-0000-0000008900c1') then raise exception 'FAIL: owner cannot read client reports'; end if;
  if not public.mark_client_report('00000000-0000-0000-0000-0000008900c1', '2026-11-01', 'sent') then raise exception 'FAIL: owner cannot mark a client report sent'; end if;
  perform pg_temp.rls_expect($q$update public.client_reports set body = 'x'$q$, 'permission denied');
end $$;
reset role;

-- ===== Global guards (CLAUDE.md "RLS on every table") =====
-- Catches tables made by hand in the SQL editor (e.g. "create table x as select ...", which
-- starts with RLS off) and objects a migration forgot. Extension-owned objects are skipped.
do $$
declare bad text;
begin
  -- 1. every table in public has RLS on
  select string_agg(c.relname, ', ' order by c.relname) into bad
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity
    and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e');
  if bad is not null then raise exception 'FAIL: RLS is off on public tables: %', bad; end if;

  -- 2. no view in public that signed-in users or anon can read while it skips RLS
  --    (a view runs as its owner unless security_invoker is on)
  select string_agg(c.relname, ', ' order by c.relname) into bad
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind in ('v', 'm')
    and (has_table_privilege('authenticated', c.oid, 'select') or has_table_privilege('anon', c.oid, 'select'))
    and not coalesce((select bool_or(o in ('security_invoker=true', 'security_invoker=on', 'security_invoker=1'))
                      from unnest(c.reloptions) o), false)
    and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e');
  if bad is not null then raise exception 'FAIL: public views skip RLS: %', bad; end if;

  -- 3. every security definer function in public pins search_path
  select string_agg(p.proname, ', ' order by p.proname) into bad
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prosecdef
    and not coalesce((select bool_or(cfg like 'search_path=%') from unnest(p.proconfig) cfg), false)
    and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e');
  if bad is not null then raise exception 'FAIL: security definer functions without search_path: %', bad; end if;
end $$;

select 'RLS OK' as result;
rollback;
