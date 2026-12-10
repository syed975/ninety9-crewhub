-- 0005_m2_core.sql — everything the v1 screens need: clients, shoots, tickets, edits,
-- availability, hours, pay status, crew requests, gear, board, reviews, shot checks,
-- RSVPs, push subscriptions, the CrewHub Inbox mirror and sync bookkeeping.
--
-- Rules (same as 0001): RLS on every table; money (hours_pay, pay_rates) is owner-only,
-- partner only via settings.partner_money; crew see and change only their own rows.
-- Crew claim work only through grab_ticket(); they never update tickets directly.
-- Safe to run twice. Run on staging first, then supabase/tests/rls.sql must print RLS OK.

-- ---------------------------------------------------------------- helpers

-- people.id of the signed-in person (null if not invited / inactive).
create or replace function public.my_person_id() returns uuid
language sql stable security definer set search_path = public as $$
  select id from people where auth_user_id = auth.uid() and active limit 1;
$$;

-- owner or partner: the people who run the crew.
create or replace function public.is_lead() returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_owner() or public.is_partner();
$$;

alter table public.settings add column if not exists show_test_tickets boolean not null default false;

-- Policies can't read settings for crew (settings is lead-only), so this reads it for them.
create or replace function public.show_test_tickets() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select show_test_tickets from settings where id = 1), false);
$$;

-- ---------------------------------------------------------------- tables

-- Setup wizard answers. Contact details are private to the person and the leads.
create table if not exists public.profiles (
  person_id    uuid primary key references public.people (id) on delete cascade,
  legal_name   text,
  phone        text,
  contact_email text,
  ec_name      text,
  ec_phone     text,
  roles        text[] not null default '{}',
  shirt        text,
  slack_handle text,
  rules_ok     boolean not null default false,
  step         int not null default 0,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

-- Client NAMES only. Prices stay in Notion and never come into CrewHub.
create table if not exists public.clients (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  notion_id  text unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.shoots (
  id             uuid primary key default gen_random_uuid(),
  notion_id      text unique,
  client_id      uuid references public.clients (id) on delete set null,
  title          text not null,
  kind           text,                 -- Video / Photo / Photo + video
  day            date,
  start_time     text,                 -- free text like v1 ("2 PM")
  end_time       text,
  place          text,
  notes_for_crew text,
  status         text not null default 'scheduled' check (status in ('scheduled', 'done', 'cancelled')),
  last_synced    timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

-- One row per PART of a job (shoot / edit / design). Parts of the same job share group_id.
create table if not exists public.tickets (
  id          uuid primary key default gen_random_uuid(),
  group_id    uuid not null default gen_random_uuid(),
  shoot_id    uuid references public.shoots (id) on delete set null,
  client_id   uuid references public.clients (id) on delete set null,
  part        text not null check (part in ('shoot', 'edit', 'design')),
  kind        text,
  title       text not null check (length(trim(title)) > 0),
  note        text,
  day         date,
  due         date,
  start_time  text,
  end_time    text,
  place       text,
  est_hours   numeric(6, 2) not null default 0 check (est_hours >= 0),
  status      text not null default 'open' check (status in ('open', 'grabbed', 'in_progress', 'done', 'cancelled')),
  person_id   uuid references public.people (id) on delete set null,
  grabbed_at  timestamptz,
  is_test     boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists tickets_status_idx on public.tickets (status);
create index if not exists tickets_person_idx on public.tickets (person_id);
create index if not exists tickets_group_idx on public.tickets (group_id);

create table if not exists public.edits (
  id          uuid primary key default gen_random_uuid(),
  ticket_id   uuid references public.tickets (id) on delete set null,
  person_id   uuid not null references public.people (id) on delete cascade,
  project     text not null,
  client_name text,
  due         date,
  note        text,
  status      text not null default 'Not started' check (status in ('Not started', 'In progress', 'In review', 'Delivered')),
  priority    int not null default 1,
  mega_link   text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- slots: {"8": "free", "9": "busy", ...} for 8 AM–10 PM, like v1.
create table if not exists public.availability (
  person_id  uuid not null references public.people (id) on delete cascade,
  day        date not null,
  slots      jsonb not null default '{}',
  mode       text not null default 'shoot' check (mode in ('shoot', 'edit')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (person_id, day)
);

create table if not exists public.hours (
  id         uuid primary key default gen_random_uuid(),
  person_id  uuid not null references public.people (id) on delete cascade,
  ticket_id  uuid references public.tickets (id) on delete set null,
  shoot_id   uuid references public.shoots (id) on delete set null,
  date       date not null default current_date,
  hours      numeric(5, 2) not null check (hours > 0 and hours <= 24),
  note       text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists hours_person_date_idx on public.hours (person_id, date);

-- Money. Owner-only; partner read only with partner_money on. Crew NEVER read this table;
-- they get their own totals through my_pay_summary().
create table if not exists public.hours_pay (
  hours_id     uuid primary key references public.hours (id) on delete cascade,
  status       text not null default 'pending' check (status in ('pending', 'approved', 'paid', 'footage')),
  rate_at_time numeric(8, 2),
  paid_at      timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

-- Crew requests (v1 "Needs"): gear, shoot details, edit help, pay or hours, time off, other.
create table if not exists public.needs (
  id         uuid primary key default gen_random_uuid(),
  person_id  uuid not null references public.people (id) on delete cascade,
  kind       text not null default 'Other' check (kind in ('Gear', 'Shoot details', 'Edit help', 'Pay or hours', 'Time off', 'Other')),
  body       text not null check (length(trim(body)) > 0),
  status     text not null default 'open' check (status in ('open', 'done')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.gear (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  holder_id  uuid references public.people (id) on delete set null,
  note       text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Team HUB posts from Zuhayr / Huzaifa.
create table if not exists public.board (
  id         uuid primary key default gen_random_uuid(),
  author_id  uuid references public.people (id) on delete set null,
  body       text not null check (length(trim(body)) > 0),
  pinned     boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.reviews (
  id         uuid primary key default gen_random_uuid(),
  person_id  uuid not null references public.people (id) on delete cascade,
  shoot_id   uuid references public.shoots (id) on delete set null,
  stars      int check (stars between 1 and 5),
  note       text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.shot_checks (
  id         uuid primary key default gen_random_uuid(),
  person_id  uuid not null references public.people (id) on delete cascade,
  shoot_id   uuid not null references public.shoots (id) on delete cascade,
  item       text not null,
  done       boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.rsvps (
  person_id  uuid not null references public.people (id) on delete cascade,
  shoot_id   uuid not null references public.shoots (id) on delete cascade,
  answer     text not null check (answer in ('yes', 'no', 'maybe', 'here', 'wrapped')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (person_id, shoot_id)
);

create table if not exists public.push_subscriptions (
  id         uuid primary key default gen_random_uuid(),
  person_id  uuid not null references public.people (id) on delete cascade,
  endpoint   text not null unique,
  p256dh     text not null,
  auth       text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Mirror of the Notion "CrewHub Inbox" database. Written by server jobs (service role).
create table if not exists public.inbox (
  id         uuid primary key default gen_random_uuid(),
  notion_id  text unique,
  type       text,
  from_chat  text,
  request    text,
  details    text,
  status     text not null default 'New',
  app_note   text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.sync_state (
  source      text primary key,
  last_synced timestamptz,
  last_error  text,
  updated_at  timestamptz not null default now()
);

create table if not exists public.sync_log (
  id      bigint generated always as identity primary key,
  at      timestamptz not null default now(),
  source  text not null,
  ok      boolean not null,
  message text
);

-- ---------------------------------------------------------------- triggers

do $$
declare t text;
begin
  foreach t in array array['profiles','clients','shoots','tickets','edits','availability','hours','hours_pay',
                           'needs','gear','board','reviews','shot_checks','rsvps','push_subscriptions','inbox'] loop
    execute format('drop trigger if exists touch_%1$s on public.%1$s', t);
    execute format('create trigger touch_%1$s before update on public.%1$s
                    for each row execute function public.touch_updated_at()', t);
  end loop;
  foreach t in array array['tickets', 'hours', 'hours_pay'] loop
    execute format('drop trigger if exists audit_%1$s on public.%1$s', t);
    execute format('create trigger audit_%1$s after insert or update or delete on public.%1$s
                    for each row execute function public.audit_row()', t);
  end loop;
end;
$$;

-- ---------------------------------------------------------------- row-level security

do $$
declare t text;
begin
  foreach t in array array['profiles','clients','shoots','tickets','edits','availability','hours','hours_pay',
                           'needs','gear','board','reviews','shot_checks','rsvps','push_subscriptions','inbox',
                           'sync_state','sync_log'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    -- Owner can do everything everywhere.
    execute format('drop policy if exists %1$s_owner_all on public.%1$s', t);
    execute format('create policy %1$s_owner_all on public.%1$s for all to authenticated
                    using (public.is_owner()) with check (public.is_owner())', t);
  end loop;
end;
$$;

-- Partner reads crew data (no money tables, no inbox/sync internals).
do $$
declare t text;
begin
  foreach t in array array['profiles','clients','shoots','tickets','edits','availability','hours','needs',
                           'gear','board','reviews','shot_checks','rsvps'] loop
    execute format('drop policy if exists %1$s_partner_read on public.%1$s', t);
    execute format('create policy %1$s_partner_read on public.%1$s for select to authenticated
                    using (public.is_partner())', t);
  end loop;
end;
$$;

-- Tables where crew read and write ONLY their own rows (person_id = me).
do $$
declare t text;
begin
  foreach t in array array['profiles','edits','availability','needs','shot_checks','rsvps','push_subscriptions'] loop
    execute format('drop policy if exists %1$s_self_all on public.%1$s', t);
    execute format('create policy %1$s_self_all on public.%1$s for all to authenticated
                    using (person_id = public.my_person_id())
                    with check (person_id = public.my_person_id())', t);
  end loop;
end;
$$;

-- Partner may post to the board and close crew requests.
drop policy if exists board_partner_write on public.board;
create policy board_partner_write on public.board for insert to authenticated
  with check (public.is_partner() and author_id = public.my_person_id());
drop policy if exists needs_partner_update on public.needs;
create policy needs_partner_update on public.needs for update to authenticated
  using (public.is_partner()) with check (public.is_partner());

-- Everyone signed in reads client names, gear and the board.
drop policy if exists clients_member_read on public.clients;
create policy clients_member_read on public.clients for select to authenticated using (public.my_person_id() is not null);
drop policy if exists gear_member_read on public.gear;
create policy gear_member_read on public.gear for select to authenticated using (public.my_person_id() is not null);
drop policy if exists board_member_read on public.board;
create policy board_member_read on public.board for select to authenticated using (public.my_person_id() is not null);

-- Tickets: crew read OPEN tickets (test tickets only when the owner turns them on)
-- and their own. Nobody but the owner edits tickets directly.
drop policy if exists tickets_crew_read on public.tickets;
create policy tickets_crew_read on public.tickets for select to authenticated using (
  public.my_person_id() is not null and (
    person_id = public.my_person_id()
    or (status = 'open' and (not is_test or public.show_test_tickets()))
  )
);

-- Shoots: crew read shoots they hold a ticket on, or that still have an open ticket.
drop policy if exists shoots_crew_read on public.shoots;
create policy shoots_crew_read on public.shoots for select to authenticated using (
  exists (select 1 from public.tickets t
           where t.shoot_id = shoots.id
             and (t.person_id = public.my_person_id() or t.status = 'open'))
);

-- Reviews: crew read their own.
drop policy if exists reviews_self_read on public.reviews;
create policy reviews_self_read on public.reviews for select to authenticated using (person_id = public.my_person_id());

-- hours_pay: partner read only when the owner turns partner_money on.
drop policy if exists hours_pay_partner_read on public.hours_pay;
create policy hours_pay_partner_read on public.hours_pay for select to authenticated using (public.partner_sees_money());

-- Hours: crew read/add their own; change or delete only while not approved or paid.
-- hours_locked() reads hours_pay for them (crew can't read that table).
create or replace function public.hours_locked(h uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from hours_pay p where p.hours_id = h and p.status in ('approved', 'paid'));
$$;

drop policy if exists hours_self_all on public.hours;
drop policy if exists hours_self_read on public.hours;
create policy hours_self_read on public.hours for select to authenticated using (person_id = public.my_person_id());
drop policy if exists hours_self_insert on public.hours;
create policy hours_self_insert on public.hours for insert to authenticated with check (person_id = public.my_person_id());
drop policy if exists hours_self_change on public.hours;
create policy hours_self_change on public.hours for update to authenticated
  using (person_id = public.my_person_id() and not public.hours_locked(id))
  with check (person_id = public.my_person_id());
drop policy if exists hours_self_delete on public.hours;
create policy hours_self_delete on public.hours for delete to authenticated
  using (person_id = public.my_person_id() and not public.hours_locked(id));

-- ---------------------------------------------------------------- crew actions (security definer)

-- Claim an open ticket. With with_edit = true and a shoot part, also claims the job's open
-- edit/design part. Locks the rows so two people tapping at once can't both get it.
-- Raises TICKET_TAKEN if someone else got there first.
create or replace function public.grab_ticket(ticket uuid, with_edit boolean default false)
returns int
language plpgsql security definer set search_path = public as $$
declare
  me uuid := public.my_person_id();
  t tickets%rowtype;
  n int := 0;
  sib tickets%rowtype;
begin
  if me is null then raise exception 'NOT_INVITED' using errcode = 'P0001'; end if;

  select * into t from tickets where id = ticket for update;
  if not found or t.status <> 'open' then
    raise exception 'TICKET_TAKEN' using errcode = 'P0001';
  end if;

  update tickets set status = 'grabbed', person_id = me, grabbed_at = now() where id = t.id;
  n := 1;
  if t.part in ('edit', 'design') then
    insert into edits (ticket_id, person_id, project, client_name, due, note)
    values (t.id, me, t.title, (select name from clients where id = t.client_id), coalesce(t.due, t.day), t.note);
  end if;

  if with_edit and t.part = 'shoot' then
    for sib in
      select * from tickets
       where group_id = t.group_id and id <> t.id and part in ('edit', 'design') and status = 'open'
       for update
    loop
      update tickets set status = 'grabbed', person_id = me, grabbed_at = now() where id = sib.id;
      insert into edits (ticket_id, person_id, project, client_name, due, note)
      values (sib.id, me, sib.title, (select name from clients where id = sib.client_id), coalesce(sib.due, sib.day), sib.note);
      n := n + 1;
    end loop;
  end if;
  return n;
end;
$$;

-- Give a ticket back (only the person holding it, only before it's done).
create or replace function public.release_ticket(ticket uuid)
returns void
language plpgsql security definer set search_path = public as $$
declare me uuid := public.my_person_id();
begin
  update tickets set status = 'open', person_id = null, grabbed_at = null
   where id = ticket and person_id = me and status in ('grabbed', 'in_progress');
  if not found then raise exception 'NOT_YOURS' using errcode = 'P0001'; end if;
  delete from edits where ticket_id = ticket and person_id = me and status = 'Not started';
end;
$$;

-- Move your own ticket along: in_progress or done.
create or replace function public.set_my_ticket_status(ticket uuid, new_status text)
returns void
language plpgsql security definer set search_path = public as $$
declare me uuid := public.my_person_id();
begin
  if new_status not in ('in_progress', 'done') then raise exception 'BAD_STATUS' using errcode = 'P0001'; end if;
  update tickets set status = new_status where id = ticket and person_id = me and status <> 'cancelled';
  if not found then raise exception 'NOT_YOURS' using errcode = 'P0001'; end if;
end;
$$;

-- Your own hours and estimated pay for a month. Returns ONLY the caller's numbers,
-- so crew never need (or get) access to pay_rates or hours_pay.
create or replace function public.my_pay_summary(month date default date_trunc('month', current_date)::date)
returns table (hours_total numeric, est_pay numeric, paid numeric, approved numeric, pending numeric, rate numeric)
language sql stable security definer set search_path = public as $$
  with me as (select public.my_person_id() as id),
  r as (
    select h.hours,
           coalesce(p.rate_at_time,
                    (select pr.hourly_rate from pay_rates pr, me
                      where pr.person_id = me.id and pr.from_date <= h.date
                      order by pr.from_date desc limit 1), 0) as rate,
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
         (select pr.hourly_rate from pay_rates pr, me where pr.person_id = me.id order by pr.from_date desc limit 1)
    from r;
$$;

-- Team view for the Hub: who has which part of which job. First names only, no money.
create or replace function public.team_board()
returns table (ticket_id uuid, group_id uuid, title text, client text, part text, kind text,
               day date, due date, status text, person text)
language sql stable security definer set search_path = public as $$
  select t.id, t.group_id, t.title, c.name, t.part, t.kind, t.day, t.due, t.status,
         split_part(p.name, ' ', 1)
    from tickets t
    left join clients c on c.id = t.client_id
    left join people p on p.id = t.person_id
   where public.my_person_id() is not null
     and t.status in ('grabbed', 'in_progress')
     and not t.is_test
     and coalesce(t.day, t.due, current_date) >= current_date - 14
   order by coalesce(t.day, t.due);
$$;

-- Mark setup finished (people.setup_done is owner-only to write directly).
create or replace function public.finish_setup()
returns void
language sql security definer set search_path = public as $$
  update people set setup_done = true where id = public.my_person_id();
$$;

revoke execute on function public.my_person_id(), public.is_lead(), public.show_test_tickets(), public.hours_locked(uuid), public.grab_ticket(uuid, boolean),
  public.release_ticket(uuid), public.set_my_ticket_status(uuid, text), public.my_pay_summary(date),
  public.team_board(), public.finish_setup() from public, anon;
grant execute on function public.my_person_id(), public.is_lead(), public.show_test_tickets(), public.hours_locked(uuid), public.grab_ticket(uuid, boolean),
  public.release_ticket(uuid), public.set_my_ticket_status(uuid, text), public.my_pay_summary(date),
  public.team_board(), public.finish_setup() to authenticated;

-- ---------------------------------------------------------------- grants (RLS still decides rows)

grant select, insert, update, delete on
  public.profiles, public.clients, public.shoots, public.tickets, public.edits, public.availability,
  public.hours, public.hours_pay, public.needs, public.gear, public.board, public.reviews,
  public.shot_checks, public.rsvps, public.push_subscriptions, public.inbox
  to authenticated;
grant select on public.sync_state, public.sync_log to authenticated;
grant all on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;

-- ---------------------------------------------------------------- realtime

-- Live updates in the app (a grab shows on everyone's screen). RLS still applies.
do $$
declare t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['tickets', 'shoots', 'edits', 'hours', 'board'] loop
      if not exists (select 1 from pg_publication_tables
                      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end;
$$;
