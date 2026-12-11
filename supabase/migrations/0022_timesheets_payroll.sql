-- 0022_timesheets_payroll.sql — Time and pay: clock in/out, weekly timesheets, pay periods.
--
--   * time_clock: one running clock per person (started_at is stored, so it survives the app
--     closing). Crew never write it directly: clock_in() / clock_out() / clock_cancel() do.
--     clock_out() closes the clock and adds a PENDING hours row (no hours_pay row = pending),
--     rounded to the nearest 15 minutes, linked to the ticket. It can never make approved hours.
--     Crew read only their own clocks; partner reads all (not money); owner everything.
--   * pay_periods + pay_lines: MONEY. Owner reads and writes; partner reads only with
--     settings.partner_money (partner_sees_money()); crew never read either table. Crew get
--     their own statements through my_pay_statements() (own rows only, like my_pay_summary()).
--     Owner creates a period (status open), closes it (close_pay_period: approved hours up to
--     the end date that aren't in a period yet are locked to it and summed into pay_lines per
--     person and rate), and marks it paid, whole or per person (mark_pay_paid: lines and their
--     hours rows flip to paid). A closed period with nothing paid can be reopened.
--   * hours_pay.period_id: which period an approved hours row was paid in. Once set, the row
--     (and its hours row) can only change through the payroll functions (PERIOD_LOCKED).
--   * pay_rate_on(person, day): the rate on a day: pay_rates, else pay_settings.default_rate,
--     else $25. Internal only (not callable by signed-in users).
--   * my_week(): own hours for a Mon–Sun week with status and estimated pay.
--   * my_pay_summary() (0005) now uses the same rate fallback, so Hours' month box matches.
--   * payroll_ready_count(): owner "Needs you" count of periods that ended with approved
--     hours not yet in a period. 0 for everyone else.
--   * Notifications (0021): mark_pay_paid() sends one 'pay' notification per person paid
--     (period dates and hours, never dollars); notify_hours() stays quiet during payroll so
--     nobody also gets an 'Hours paid' per entry.
--   * Module row "payroll" (owner; partner listed, but the tab only shows with partner_money
--     and RLS returns nothing without it).
--
-- Safe to run twice. Run on staging first; supabase/tests/rls.sql must print RLS OK.

-- ---------------------------------------------------------------- tables

create table if not exists public.time_clock (
  id         uuid primary key default gen_random_uuid(),
  person_id  uuid not null references public.people (id) on delete cascade,
  ticket_id  uuid references public.tickets (id) on delete set null,
  started_at timestamptz not null default now(),
  ended_at   timestamptz,
  note       text check (note is null or length(note) <= 200),
  hours_id   uuid references public.hours (id) on delete set null, -- the hours row clock-out made
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ended_at is null or ended_at >= started_at)
);
-- One open clock per person.
create unique index if not exists time_clock_one_open on public.time_clock (person_id) where ended_at is null;
create index if not exists time_clock_person_idx on public.time_clock (person_id, started_at desc);

create table if not exists public.pay_periods (
  id         uuid primary key default gen_random_uuid(),
  start_date date not null,
  end_date   date not null,
  status     text not null default 'open' check (status in ('open', 'closed', 'paid')),
  closed_at  timestamptz,
  paid_at    timestamptz,
  note       text check (note is null or length(note) <= 200),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (end_date >= start_date)
);
create index if not exists pay_periods_end_idx on public.pay_periods (end_date desc);

-- One line per person and rate in a period (a rate change mid-period gives two lines).
create table if not exists public.pay_lines (
  id         uuid primary key default gen_random_uuid(),
  period_id  uuid not null references public.pay_periods (id) on delete cascade,
  person_id  uuid not null references public.people (id) on delete cascade,
  hours      numeric(7, 2) not null check (hours >= 0),
  rate       numeric(8, 2) not null check (rate >= 0),
  amount     numeric(10, 2) not null check (amount >= 0),
  status     text not null default 'unpaid' check (status in ('unpaid', 'paid')),
  paid_at    timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (period_id, person_id, rate)
);
create index if not exists pay_lines_person_idx on public.pay_lines (person_id);

alter table public.hours_pay add column if not exists period_id uuid references public.pay_periods (id) on delete set null;
create index if not exists hours_pay_period_idx on public.hours_pay (period_id);

-- ---------------------------------------------------------------- triggers

do $$
declare t text;
begin
  foreach t in array array['time_clock', 'pay_periods', 'pay_lines'] loop
    execute format('drop trigger if exists touch_%1$s on public.%1$s', t);
    execute format('create trigger touch_%1$s before update on public.%1$s
                    for each row execute function public.touch_updated_at()', t);
    execute format('drop trigger if exists audit_%1$s on public.%1$s', t);
    execute format('create trigger audit_%1$s after insert or update or delete on public.%1$s
                    for each row execute function public.audit_row()', t);
  end loop;
end;
$$;

-- Periods may not overlap.
create or replace function public.guard_pay_period_overlap() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from pay_periods o
              where o.id <> new.id and o.start_date <= new.end_date and o.end_date >= new.start_date) then
    raise exception 'PERIOD_OVERLAP' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
drop trigger if exists guard_pay_period_overlap on public.pay_periods;
create trigger guard_pay_period_overlap before insert or update of start_date, end_date on public.pay_periods
  for each row execute function public.guard_pay_period_overlap();

-- The payroll functions below set crewhub.payroll = 'on' for their own transaction.
create or replace function public.in_payroll() returns boolean
language sql stable as $$ select coalesce(current_setting('crewhub.payroll', true), '') = 'on'; $$;

-- Hours that are in a pay period are frozen: their hours_pay row (status, rate, period)
-- changes only through the payroll functions, never through the old Pay screen or by hand.
create or replace function public.guard_hours_pay_period() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if public.in_payroll() then return coalesce(new, old); end if;
  if tg_op in ('UPDATE', 'DELETE') and old.period_id is not null then
    raise exception 'PERIOD_LOCKED: this entry is in a closed pay period. Change it in Payroll.' using errcode = 'P0001';
  end if;
  if tg_op in ('INSERT', 'UPDATE') and new.period_id is not null then
    raise exception 'PERIOD_LOCKED: only Payroll puts hours in a pay period.' using errcode = 'P0001';
  end if;
  return coalesce(new, old);
end;
$$;
drop trigger if exists guard_hours_pay_period on public.hours_pay;
create trigger guard_hours_pay_period before insert or update or delete on public.hours_pay
  for each row execute function public.guard_hours_pay_period();

-- ...and so are the hours rows themselves (amount, date, person).
create or replace function public.guard_hours_in_period() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if public.in_payroll() then return coalesce(new, old); end if;
  if exists (select 1 from hours_pay p where p.hours_id = old.id and p.period_id is not null) then
    raise exception 'PERIOD_LOCKED: this entry is in a closed pay period. Change it in Payroll.' using errcode = 'P0001';
  end if;
  return coalesce(new, old);
end;
$$;
drop trigger if exists guard_hours_in_period on public.hours;
create trigger guard_hours_in_period before update of hours, date, person_id or delete on public.hours
  for each row execute function public.guard_hours_in_period();

-- Notifications (0021): same as 0021's notify_hours(), but quiet while the payroll functions
-- run, so marking a period paid sends one 'pay' notification per person, not one per entry.
create or replace function public.notify_hours() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  h hours%rowtype;
  n int;
begin
  -- 0022: Payroll sends one 'pay' notification per person instead (mark_pay_paid).
  if public.in_payroll() then return null; end if;
  if new.status not in ('approved', 'paid') or (tg_op = 'UPDATE' and old.status = new.status) then
    return null;
  end if;
  select * into h from hours where id = new.hours_id;
  if not found or h.person_id = public.my_person_id() then return null; end if;
  select count(*) into n from hours_pay hp join hours x on x.id = hp.hours_id
   where x.person_id = h.person_id and hp.status = new.status and hp.updated_at > now() - interval '10 minutes';
  perform public.notify(h.person_id, 'hours',
    case new.status when 'paid' then 'Hours paid' else 'Hours approved' end,
    case when n > 1 then n || ' entries'
         else to_char(h.date, 'Mon FMDD') || ' · ' || trim(to_char(h.hours, 'FM990.##'), '.') || 'h' end,
    '?tab=hours', 'hours:' || new.status);
  return null;
end;
$$;

-- ---------------------------------------------------------------- row-level security

alter table public.time_clock  enable row level security;
alter table public.pay_periods enable row level security;
alter table public.pay_lines   enable row level security;
revoke all on public.time_clock, public.pay_periods, public.pay_lines from anon, authenticated;

-- time_clock: owner everything; partner reads (no money in it); crew read their own.
-- No crew write policy: clock_in / clock_out / clock_cancel do the writes.
drop policy if exists time_clock_owner_all on public.time_clock;
create policy time_clock_owner_all on public.time_clock for all to authenticated
  using (public.is_owner()) with check (public.is_owner());
drop policy if exists time_clock_partner_read on public.time_clock;
create policy time_clock_partner_read on public.time_clock for select to authenticated
  using (public.is_partner());
drop policy if exists time_clock_self_read on public.time_clock;
create policy time_clock_self_read on public.time_clock for select to authenticated
  using (person_id = public.my_person_id());

-- pay_periods (money): owner reads, adds and deletes OPEN periods, edits an open period's
-- dates or note. Status only moves through the functions below. Partner reads with partner_money.
drop policy if exists pay_periods_owner_read on public.pay_periods;
create policy pay_periods_owner_read on public.pay_periods for select to authenticated
  using (public.is_owner());
drop policy if exists pay_periods_owner_insert on public.pay_periods;
create policy pay_periods_owner_insert on public.pay_periods for insert to authenticated
  with check (public.is_owner() and status = 'open' and closed_at is null and paid_at is null);
drop policy if exists pay_periods_owner_update on public.pay_periods;
create policy pay_periods_owner_update on public.pay_periods for update to authenticated
  using (public.is_owner() and status = 'open') with check (public.is_owner() and status = 'open');
drop policy if exists pay_periods_owner_delete on public.pay_periods;
create policy pay_periods_owner_delete on public.pay_periods for delete to authenticated
  using (public.is_owner() and status = 'open');
drop policy if exists pay_periods_partner_read on public.pay_periods;
create policy pay_periods_partner_read on public.pay_periods for select to authenticated
  using (public.partner_sees_money());

-- pay_lines (money): read only for the owner (and partner with partner_money). Only the
-- payroll functions write them.
drop policy if exists pay_lines_owner_read on public.pay_lines;
create policy pay_lines_owner_read on public.pay_lines for select to authenticated
  using (public.is_owner());
drop policy if exists pay_lines_partner_read on public.pay_lines;
create policy pay_lines_partner_read on public.pay_lines for select to authenticated
  using (public.partner_sees_money());

-- Grants (RLS still decides rows). pay_periods: status/closed_at/paid_at are not
-- updatable by anyone signed in, only by the functions.
grant select on public.time_clock to authenticated;
grant select, insert, delete on public.pay_periods to authenticated;
grant update (start_date, end_date, note) on public.pay_periods to authenticated;
grant select on public.pay_lines to authenticated;
grant all on public.time_clock, public.pay_periods, public.pay_lines to service_role;

-- ---------------------------------------------------------------- money helper (internal)

-- Rate on a day: newest pay_rates row on or before it, else the default for new crew, else $25.
create or replace function public.pay_rate_on(person uuid, day date) returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select r.hourly_rate from pay_rates r where r.person_id = person and r.from_date <= day
      order by r.from_date desc limit 1),
    (select s.default_rate from pay_settings s where s.id = 1),
    25.00);
$$;

-- ---------------------------------------------------------------- clock in / out (crew)

-- Start the clock. Optional ticket: must be one you hold. One open clock per person.
create or replace function public.clock_in(ticket uuid default null, note text default null)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  me uuid := public.my_person_id();
  id_ uuid;
begin
  if me is null then raise exception 'NOT_INVITED' using errcode = 'P0001'; end if;
  if ticket is not null and not exists (
    select 1 from tickets t where t.id = ticket and t.person_id = me and t.status <> 'cancelled') then
    raise exception 'NOT_YOURS' using errcode = 'P0001';
  end if;
  begin
    insert into time_clock (person_id, ticket_id, note) values (me, ticket, nullif(left(trim(note), 200), ''))
    returning id into id_;
  exception when unique_violation then
    raise exception 'ALREADY_CLOCKED_IN' using errcode = 'P0001';
  end;
  return id_;
end;
$$;

-- Stop the clock and add a PENDING hours row (nearest 15 minutes, at most 24h, dated the
-- day the clock started, Central). Under 8 minutes rounds to 0: the clock closes, no hours.
-- Returns the new hours id, or null when nothing was logged.
create or replace function public.clock_out(note text default null)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  me uuid := public.my_person_id();
  c time_clock%rowtype;
  t tickets%rowtype;
  stop timestamptz := now();
  qtrs numeric;
  hrs numeric;
  txt text;
  hid uuid;
begin
  if me is null then raise exception 'NOT_INVITED' using errcode = 'P0001'; end if;
  select * into c from time_clock where person_id = me and ended_at is null for update;
  if not found then raise exception 'NOT_CLOCKED_IN' using errcode = 'P0001'; end if;

  qtrs := round(extract(epoch from (stop - c.started_at)) / 900.0);
  hrs := least(qtrs * 0.25, 24);
  if c.ticket_id is not null then select * into t from tickets where id = c.ticket_id; end if;
  -- Note for Zuhayr's approval: the clock times, then what they typed.
  txt := left(concat_ws(' · ',
    'Clock ' || to_char(c.started_at at time zone 'America/Chicago', 'FMHH12:MI AM') || '–'
             || to_char(stop at time zone 'America/Chicago', 'FMHH12:MI AM'),
    nullif(trim(coalesce(note, c.note, '')), '')), 200);

  if hrs > 0 then
    -- No hours_pay row: the entry is pending until Zuhayr approves it.
    insert into hours (person_id, ticket_id, shoot_id, date, hours, note)
    values (me, c.ticket_id, t.shoot_id, (c.started_at at time zone 'America/Chicago')::date, hrs, txt)
    returning id into hid;
  end if;
  update time_clock set ended_at = stop, hours_id = hid,
         note = coalesce(nullif(left(trim(clock_out.note), 200), ''), time_clock.note)
   where id = c.id;
  return hid;
end;
$$;

-- Throw away a running clock (tapped by mistake). Logs nothing.
create or replace function public.clock_cancel()
returns void
language plpgsql security definer set search_path = public as $$
declare me uuid := public.my_person_id();
begin
  if me is null then raise exception 'NOT_INVITED' using errcode = 'P0001'; end if;
  delete from time_clock where person_id = me and ended_at is null;
  if not found then raise exception 'NOT_CLOCKED_IN' using errcode = 'P0001'; end if;
end;
$$;

-- ---------------------------------------------------------------- crew reads (own rows only)

-- Your hours for one week (Mon–Sun from week_start) with status and estimated pay.
create or replace function public.my_week(week_start date)
returns table (id uuid, date date, hours numeric, note text, ticket_id uuid, status text, rate numeric, est_pay numeric)
language sql stable security definer set search_path = public as $$
  select h.id, h.date, h.hours, h.note, h.ticket_id, coalesce(p.status, 'pending'), r.rate, round(h.hours * r.rate, 2)
    from hours h
    left join hours_pay p on p.hours_id = h.id
    cross join lateral (select coalesce(p.rate_at_time, public.pay_rate_on(h.person_id, h.date)) as rate) r
   where h.person_id = public.my_person_id()
     and h.date between week_start and week_start + 6
   order by h.date, h.created_at;
$$;

-- Your pay statements: one row per period you were paid in. Never anyone else's.
create or replace function public.my_pay_statements()
returns table (period_id uuid, start_date date, end_date date, hours numeric, amount numeric, status text, paid_at timestamptz)
language sql stable security definer set search_path = public as $$
  select p.id, p.start_date, p.end_date, sum(l.hours), sum(l.amount),
         case when bool_and(l.status = 'paid') then 'paid' else 'unpaid' end, max(l.paid_at)
    from pay_lines l
    join pay_periods p on p.id = l.period_id
   where l.person_id = public.my_person_id()
   group by p.id, p.start_date, p.end_date
   order by p.end_date desc
   limit 52;
$$;

-- This month's totals on Hours (0005's my_pay_summary): same columns, now with the same rate
-- fallback as my_week() (pay_rate_on), so the month box and the timesheet never disagree.
-- Still only the caller's own numbers.
create or replace function public.my_pay_summary(month date default date_trunc('month', current_date)::date)
returns table (hours_total numeric, est_pay numeric, paid numeric, approved numeric, pending numeric, rate numeric)
language sql stable security definer set search_path = public as $$
  with me as (select public.my_person_id() as id),
  r as (
    select h.hours,
           coalesce(p.rate_at_time, public.pay_rate_on(h.person_id, h.date)) as rate,
           coalesce(p.status, 'pending') as status
      from hours h
      join me on h.person_id = me.id
      left join hours_pay p on p.hours_id = h.id
     where h.date >= month and h.date < (month + interval '1 month')
  )
  select coalesce(sum(hours), 0),
         coalesce(sum(hours * rate), 0),
         coalesce(sum(hours * rate) filter (where status = 'paid'), 0),
         coalesce(sum(hours * rate) filter (where status = 'approved'), 0),
         coalesce(sum(hours * rate) filter (where status in ('pending', 'footage')), 0),
         (select public.pay_rate_on(me.id, public.central_today()) from me where me.id is not null)
    from r;
$$;

-- ---------------------------------------------------------------- payroll (owner)

-- Open period preview: approved hours that closing would take in (up to the end date, not in
-- a period yet), and pending hours in its dates still waiting for approval. Owner, or partner
-- with partner_money; empty for everyone else.
create or replace function public.pay_period_preview(period uuid)
returns table (person_id uuid, approved_hours numeric, amount numeric, pending_hours numeric)
language sql stable security definer set search_path = public as $$
  with p as (select * from pay_periods where id = period and status = 'open'
               and (public.is_owner() or public.partner_sees_money()))
  select h.person_id,
         coalesce(sum(h.hours) filter (where hp.status = 'approved' and hp.period_id is null), 0),
         coalesce(round(sum(h.hours * coalesce(hp.rate_at_time, public.pay_rate_on(h.person_id, h.date)))
                  filter (where hp.status = 'approved' and hp.period_id is null), 2), 0),
         coalesce(sum(h.hours) filter (where coalesce(hp.status, 'pending') in ('pending', 'footage')
                                         and h.date >= p.start_date), 0)
    from p
    join hours h on h.date <= p.end_date
    left join hours_pay hp on hp.hours_id = h.id
   where (hp.status = 'approved' and hp.period_id is null)
      or (coalesce(hp.status, 'pending') in ('pending', 'footage') and h.date >= p.start_date)
   group by h.person_id;
$$;

-- Owner "Needs you": open periods that have ended and have approved hours to pay.
create or replace function public.payroll_ready_count() returns int
language sql stable security definer set search_path = public as $$
  select case when not public.is_owner() then 0 else (
    select count(*)::int from pay_periods p
     where p.status = 'open' and p.end_date < public.central_today()
       and exists (select 1 from hours h join hours_pay hp on hp.hours_id = h.id
                    where hp.status = 'approved' and hp.period_id is null and h.date <= p.end_date)
  ) end;
$$;

-- Close a period: lock approved hours (up to the end date, not in a period yet) to it, lock
-- their rate, and write one pay line per person and rate. Returns the number of lines.
create or replace function public.close_pay_period(period uuid) returns int
language plpgsql security definer set search_path = public as $$
declare
  p pay_periods%rowtype;
  n int;
begin
  if not public.is_owner() then raise exception 'NOT_ALLOWED' using errcode = '42501'; end if;
  select * into p from pay_periods where id = period for update;
  if not found then raise exception 'PERIOD_GONE' using errcode = 'P0001'; end if;
  if p.status <> 'open' then raise exception 'PERIOD_NOT_OPEN' using errcode = 'P0001'; end if;

  perform set_config('crewhub.payroll', 'on', true);
  update hours_pay hp
     set period_id = p.id,
         rate_at_time = coalesce(hp.rate_at_time, public.pay_rate_on(h.person_id, h.date))
    from hours h
   where h.id = hp.hours_id and hp.status = 'approved' and hp.period_id is null and h.date <= p.end_date;
  insert into pay_lines (period_id, person_id, hours, rate, amount)
  select p.id, h.person_id, sum(h.hours), hp.rate_at_time, round(sum(h.hours * hp.rate_at_time), 2)
    from hours_pay hp join hours h on h.id = hp.hours_id
   where hp.period_id = p.id
   group by h.person_id, hp.rate_at_time;
  get diagnostics n = row_count;
  update pay_periods set status = 'closed', closed_at = now() where id = p.id;
  perform set_config('crewhub.payroll', 'off', true);
  return n;
end;
$$;

-- Undo a close while nothing in it is paid: lines go, hours go back to approved and unassigned.
create or replace function public.reopen_pay_period(period uuid) returns void
language plpgsql security definer set search_path = public as $$
declare p pay_periods%rowtype;
begin
  if not public.is_owner() then raise exception 'NOT_ALLOWED' using errcode = '42501'; end if;
  select * into p from pay_periods where id = period for update;
  if not found then raise exception 'PERIOD_GONE' using errcode = 'P0001'; end if;
  if p.status <> 'closed' then raise exception 'PERIOD_NOT_CLOSED' using errcode = 'P0001'; end if;
  if exists (select 1 from pay_lines where period_id = p.id and status = 'paid') then
    raise exception 'PERIOD_PAID' using errcode = 'P0001';
  end if;
  perform set_config('crewhub.payroll', 'on', true);
  delete from pay_lines where period_id = p.id;
  update hours_pay set period_id = null where period_id = p.id;
  update pay_periods set status = 'open', closed_at = null where id = p.id;
  perform set_config('crewhub.payroll', 'off', true);
end;
$$;

-- Mark a closed period paid, for everyone or one person. Their lines and hours rows flip to
-- paid. When every line is paid the period is paid. Returns the number of lines marked.
create or replace function public.mark_pay_paid(period uuid, person uuid default null) returns int
language plpgsql security definer set search_path = public as $$
declare
  p pay_periods%rowtype;
  n int;
  r record;
begin
  if not public.is_owner() then raise exception 'NOT_ALLOWED' using errcode = '42501'; end if;
  select * into p from pay_periods where id = period for update;
  if not found then raise exception 'PERIOD_GONE' using errcode = 'P0001'; end if;
  if p.status = 'open' then raise exception 'PERIOD_OPEN' using errcode = 'P0001'; end if;

  perform set_config('crewhub.payroll', 'on', true);
  update pay_lines set status = 'paid', paid_at = now()
   where period_id = p.id and status = 'unpaid' and (person is null or person_id = person);
  get diagnostics n = row_count;
  update hours_pay hp set status = 'paid', paid_at = now()
    from hours h
   where h.id = hp.hours_id and hp.period_id = p.id and hp.status <> 'paid'
     and (person is null or h.person_id = person);
  if not exists (select 1 from pay_lines where period_id = p.id and status = 'unpaid') then
    update pay_periods set status = 'paid', paid_at = coalesce(paid_at, now()) where id = p.id;
  end if;
  -- One notification per person paid just now (0021 notify()). Dates and hours, no dollars.
  for r in select l.person_id, sum(l.hours) as hrs from pay_lines l
            where l.period_id = p.id and l.status = 'paid' and l.paid_at = now()
              and (person is null or l.person_id = person)
            group by l.person_id loop
    perform public.notify(r.person_id, 'pay', 'Pay sent',
      to_char(p.start_date, 'Mon FMDD') || ' – ' || to_char(p.end_date, 'Mon FMDD') || ' · '
        || trim(to_char(r.hrs, 'FM9990.##'), '.') || 'h',
      '?tab=hours&section=statements', 'pay:' || p.id);
  end loop;
  perform set_config('crewhub.payroll', 'off', true);
  return n;
end;
$$;

-- ---------------------------------------------------------------- function grants

revoke execute on function public.pay_rate_on(uuid, date), public.in_payroll(),
  public.guard_pay_period_overlap(), public.guard_hours_pay_period(), public.guard_hours_in_period()
  from public, anon, authenticated;
grant execute on function public.pay_rate_on(uuid, date), public.in_payroll() to service_role;

revoke execute on function public.clock_in(uuid, text), public.clock_out(text), public.clock_cancel(),
  public.my_week(date), public.my_pay_statements(), public.pay_period_preview(uuid),
  public.payroll_ready_count(), public.close_pay_period(uuid), public.reopen_pay_period(uuid),
  public.mark_pay_paid(uuid, uuid)
  from public, anon;
grant execute on function public.clock_in(uuid, text), public.clock_out(text), public.clock_cancel(),
  public.my_week(date), public.my_pay_statements(), public.pay_period_preview(uuid),
  public.payroll_ready_count(), public.close_pay_period(uuid), public.reopen_pay_period(uuid),
  public.mark_pay_paid(uuid, uuid)
  to authenticated, service_role;

-- ---------------------------------------------------------------- module row

-- Payroll tab (Admin). Partner is listed, but the app shows the tab only with partner_money
-- and RLS returns no money without it. on conflict do nothing: never undoes Zuhayr's switches.
insert into public.modules (key, label, enabled, roles, sort, config) values
  ('payroll', 'Payroll', true, '{owner,partner}', 85, '{"group":"Admin","partner_needs":"partner_money"}')
on conflict (key) do nothing;
