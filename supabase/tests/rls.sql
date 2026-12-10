-- supabase/tests/rls.sql — crew must never read money or other people's rows.
--
-- How to run: paste the whole file into the Supabase SQL editor (staging first) and run.
-- Everything happens inside a transaction that is rolled back, so no test data is left.
-- Success prints "RLS OK". Any failure raises an error naming the broken rule.

begin;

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

-- 1. A stranger cannot get an auth account.
do $$
begin
  begin
    insert into auth.users (id, email, aud, role)
    values (gen_random_uuid(), 'stranger@example.test', 'authenticated', 'authenticated');
    raise exception 'FAIL: a non-invited email got an auth account';
  exception when others then
    if sqlerrm not like '%CREWHUB_NOT_INVITED%' then raise; end if;
  end;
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
  if (select count(*) from public.tickets) <> 3 then raise exception 'FAIL: crew should see exactly the 3 open non-test tickets, saw %', (select count(*) from public.tickets); end if;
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
  if (select count(*) from public.shoots) <> 1 then raise exception 'FAIL: crew cannot see the shoot they grabbed'; end if;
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

reset role;
select 'RLS OK' as result;
rollback;
