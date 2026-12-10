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

-- 3. Partner: reads people, no money while partner_money is off.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000bbbb","email":"rls-partner@example.test","role":"authenticated"}', true);
do $$
begin
  if (select count(*) from public.people) < 4 then raise exception 'FAIL: partner cannot read people'; end if;
  if (select count(*) from public.pay_rates) <> 0 then raise exception 'FAIL: partner reads pay_rates with partner_money off'; end if;
  if (select count(*) from public.audit_log) <> 0 then raise exception 'FAIL: partner can read audit_log'; end if;
end $$;

-- 4. Owner: reads everything, and the audit log recorded the pay rates.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000aaaa","email":"rls-owner@example.test","role":"authenticated"}', true);
do $$
begin
  if (select count(*) from public.pay_rates) < 2 then raise exception 'FAIL: owner cannot read pay_rates'; end if;
  if (select count(*) from public.audit_log where table_name = 'pay_rates') < 2 then raise exception 'FAIL: pay_rates changes not audited'; end if;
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
end $$;

reset role;
select 'RLS OK' as result;
rollback;
