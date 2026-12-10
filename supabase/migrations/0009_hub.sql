-- 0009_hub.sql — Team HUB, team pages, crew hub replies, the Creative dashboard and
-- Tentative (Quoted) shoots.
--
--   * clients.private: private clients (e.g. Thumbtack proposals) show to crew by job type only.
--   * shoots: 'tentative' status (Notion Stage Tentative = "Quoted"), plus est_hours and
--     crew_ids so owner/partner can see quoted hours. Crew never see tentative shoots or
--     their tickets, and nobody but owner/partner can claim a ticket on one.
--   * hub_blocks: Links, How a shoot runs, Ground rules. Everyone reads; owner/partner edit.
--   * team_schedule() / team_list(): the Team HUB's confirmed shoots and roster for everyone,
--     with no prices (none are stored), no rates and no private client names.
--   * Partner reads crew pages but not Zuhayr's own rows (hours, availability, edits, profile,
--     requests, reviews, checks, RSVPs). Money stays owner-only (partner via partner_money).
--   * needs.reply: owner/partner answer Ask Zuhayr requests. Crew can't write replies.
--   * edits.revisions + partner may update edits (queue steps, due, revisions; no money there).
--   * deliverables: Huzaifa's tracker. Owner and partner edit; crew read the rows they hold.
--   * crew_workload(): booked + quoted shoot HOURS per person for owner/partner. No dollars.
--
-- Rules (same as 0001/0005): RLS on every table with explicit policies here; explicit grants.
-- Safe to run twice. Run on staging first; supabase/tests/rls.sql must print RLS OK.

-- ---------------------------------------------------------------- columns

alter table public.clients add column if not exists private boolean not null default false;

alter table public.shoots add column if not exists est_hours numeric(6, 2) not null default 0;
alter table public.shoots add column if not exists crew_ids uuid[] not null default '{}';
alter table public.shoots drop constraint if exists shoots_status_check;
alter table public.shoots add constraint shoots_status_check
  check (status in ('tentative', 'scheduled', 'done', 'cancelled'));

alter table public.needs add column if not exists reply text;
alter table public.needs add column if not exists replied_by uuid references public.people (id) on delete set null;
alter table public.needs add column if not exists replied_at timestamptz;

alter table public.edits add column if not exists revisions int not null default 0;

-- ---------------------------------------------------------------- helpers

-- True when the shoot is Tentative in Notion (shown as "Quoted" to owner/partner only).
create or replace function public.shoot_on_hold(s uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select s is not null and exists (select 1 from shoots where id = s and status = 'tentative');
$$;

-- Partner may read this person's rows: anyone except the owner (Zuhayr's page stays his).
create or replace function public.partner_sees_person(pid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_partner() and exists (select 1 from people where id = pid and role <> 'owner');
$$;

-- "Today" in Central time (the database clock is UTC).
create or replace function public.central_today() returns date
language sql stable as $$ select (now() at time zone 'America/Chicago')::date; $$;

revoke execute on function public.shoot_on_hold(uuid), public.partner_sees_person(uuid), public.central_today() from public, anon;
grant execute on function public.shoot_on_hold(uuid), public.partner_sees_person(uuid), public.central_today() to authenticated, service_role;

-- ---------------------------------------------------------------- Tentative shoots stay off crew screens

drop policy if exists shoots_crew_read on public.shoots;
create policy shoots_crew_read on public.shoots for select to authenticated using (
  status <> 'tentative'
  and exists (select 1 from public.tickets t
               where t.shoot_id = shoots.id
                 and (t.person_id = public.my_person_id() or t.status = 'open'))
);

drop policy if exists tickets_crew_read on public.tickets;
create policy tickets_crew_read on public.tickets for select to authenticated using (
  public.my_person_id() is not null
  and not public.shoot_on_hold(shoot_id)
  and (
    person_id = public.my_person_id()
    or (status = 'open' and (not is_test or public.show_test_tickets()))
  )
);

-- grab_ticket() (crew) and grab_ticket_as() (Slack) can't claim a ticket on a tentative
-- shoot. Owner/partner may still assign one by hand.
create or replace function public.block_grab_on_hold() returns trigger
language plpgsql as $$
begin
  if new.person_id is not null and old.person_id is null
     and public.shoot_on_hold(new.shoot_id) and not public.is_lead() then
    raise exception 'TICKET_TAKEN' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
drop trigger if exists block_grab_on_hold on public.tickets;
create trigger block_grab_on_hold before update on public.tickets
  for each row execute function public.block_grab_on_hold();

-- Team board (0005): same columns, but no tentative shoots and no private client names.
create or replace function public.team_board()
returns table (ticket_id uuid, group_id uuid, title text, client text, part text, kind text,
               day date, due date, status text, person text)
language sql stable security definer set search_path = public as $$
  select t.id, t.group_id,
         case when c.private then coalesce(nullif(t.kind, ''), 'Private job') else t.title end,
         case when c.private then null else c.name end,
         t.part, t.kind, t.day, t.due, t.status,
         split_part(p.name, ' ', 1)
    from tickets t
    left join clients c on c.id = t.client_id
    left join people p on p.id = t.person_id
   where public.my_person_id() is not null
     and t.status in ('grabbed', 'in_progress')
     and not t.is_test
     and not public.shoot_on_hold(t.shoot_id)
     and coalesce(t.day, t.due, current_date) >= current_date - 14
   order by coalesce(t.day, t.due);
$$;

-- ---------------------------------------------------------------- Team HUB

-- Editable text blocks on the Hub. links: one per line, "Label | https://... | note".
create table if not exists public.hub_blocks (
  key        text primary key check (key ~ '^[a-z][a-z0-9_]*$'),
  title      text not null,
  body       text not null default '',
  sort       int not null default 0,
  updated_by uuid references public.people (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

insert into public.hub_blocks (key, title, sort, body) values
  ('links', 'Links', 10, E'Slack | https://ninety9-studios.slack.com | #shoots, #tickets, #edits, #crew-needs\nCrew guide | https://ninety9-studios.slack.com/docs/T0CR8KJ7H3K/F0CS14Y76L8 | The full how-to, in Slack\nMEGA | https://mega.nz | Footage backups and deliveries'),
  ('flow', 'How a shoot runs', 20, E'RSVP on the Shoots tab as soon as you''re put on a shoot.\nCheck the shoot and shot list the night before: call time, address, who''s on it.\nTap "I''m here" when you arrive.\nTick shots off the shot list as you get them.\nTap "Wrapped" when you''re done, then log your hours on the Hours tab.\nBack up the footage to MEGA the same day and paste the link under Deliveries.\nEdits live on the Edits tab: due date, status and the MEGA link.'),
  ('rules', 'Ground rules', 30, E'Never confirm a date or price to a client yourself. Zuhayr confirms.\nNo client prices or anyone''s pay in Slack channels or group chats.\nChanged your availability? Tap Save, or nobody sees it.\nNeed something (gear, a question, a day off)? Use Ask Zuhayr on the Me tab.\nTook a camera, lav or light? Tell Zuhayr so the gear list stays right.\nPay is an estimate until Zuhayr approves your hours.')
on conflict (key) do nothing;

-- Confirmed shoots (Stage Scheduled) for the next N days, for everyone signed in.
-- Private clients: job type only, no client name, no address.
create or replace function public.team_schedule(days int default 14)
returns table (shoot_id uuid, day date, start_time text, end_time text, title text, kind text,
               place text, client text, crew text)
language sql stable security definer set search_path = public as $$
  select s.id, s.day, s.start_time, s.end_time,
         case when c.private then coalesce(nullif(s.kind, ''), 'Private shoot') else s.title end,
         s.kind,
         case when c.private then null else s.place end,
         case when c.private then null else c.name end,
         (select string_agg(distinct split_part(p.name, ' ', 1), ', ')
            from tickets t join people p on p.id = t.person_id
           where t.shoot_id = s.id and t.part = 'shoot' and t.status in ('grabbed', 'in_progress', 'done'))
    from shoots s
    left join clients c on c.id = s.client_id
   where public.my_person_id() is not null
     and s.status = 'scheduled'
     and s.day between public.central_today() and public.central_today() + least(greatest(days, 1), 60)
   order by s.day, s.start_time;
$$;

-- The team list for everyone: name, role, skills, color. Never rates or contact details.
create or replace function public.team_list()
returns table (id uuid, name text, role text, skills text[], color text)
language sql stable security definer set search_path = public as $$
  select p.id, p.name, p.role,
         case when cardinality(p.skills) > 0 then p.skills else coalesce(pr.roles, '{}') end,
         p.color
    from people p
    left join profiles pr on pr.person_id = p.id
   where public.my_person_id() is not null and p.active
   order by case p.role when 'owner' then 0 when 'partner' then 1 else 2 end, p.name;
$$;

-- ---------------------------------------------------------------- Creative: workload in hours

-- Shoot hours per person for the next N days. booked = shoot tickets they hold on
-- Scheduled shoots; quoted = Tentative shoots Notion lists them on. Owner and partner
-- only; partner doesn't get Zuhayr's row. Hours only, never dollars.
create or replace function public.crew_workload(days int default 14)
returns table (person_id uuid, name text, color text, booked numeric, quoted numeric, next_day date, next_time text)
language sql stable security definer set search_path = public as $$
  with win as (select public.central_today() as d0, public.central_today() + least(greatest(days, 1), 60) as d1),
  held as (
    select t.person_id, s.day, s.start_time, t.est_hours
      from tickets t join shoots s on s.id = t.shoot_id, win
     where t.part = 'shoot' and t.status in ('grabbed', 'in_progress', 'done') and t.person_id is not null
       and s.status = 'scheduled' and s.day between win.d0 and win.d1
  ),
  quoted as (
    select x.pid as person_id, sum(s.est_hours) as h
      from shoots s cross join lateral unnest(s.crew_ids) as x(pid), win
     where s.status = 'tentative' and s.day between win.d0 and win.d1
     group by x.pid
  )
  select p.id, p.name, p.color,
         coalesce((select sum(est_hours) from held where held.person_id = p.id), 0),
         coalesce((select h from quoted where quoted.person_id = p.id), 0),
         (select min(day) from held where held.person_id = p.id),
         (select start_time from held where held.person_id = p.id order by day, start_time limit 1)
    from people p
   where public.is_lead() and p.active
     and (public.is_owner() or p.role <> 'owner')
   order by p.name;
$$;

-- ---------------------------------------------------------------- Creative: deliverables tracker

create table if not exists public.deliverables (
  id          uuid primary key default gen_random_uuid(),
  client      text,
  project     text not null check (length(trim(project)) > 0),
  deliverable text,
  type        text not null default 'video' check (type in ('photo', 'video', 'live', 'edit', 'graphics', 'web', 'other')),
  holder_id   uuid references public.people (id) on delete set null,
  step        text not null default 'Not started',
  due         date,
  notes       text,
  shoot_id    uuid references public.shoots (id) on delete set null,
  edit_id     uuid references public.edits (id) on delete set null,
  sort        int not null default 0,
  created_by  uuid references public.people (id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists deliverables_due_idx on public.deliverables (due);

-- ---------------------------------------------------------------- needs: replies are owner/partner only

-- Crew keep full control of their own requests (0005 needs_self_all) except the reply.
create or replace function public.guard_need_reply() returns trigger
language plpgsql as $$
begin
  if auth.uid() is not null and not public.is_lead() and (
       (tg_op = 'INSERT' and (new.reply is not null or new.replied_by is not null or new.replied_at is not null))
    or (tg_op = 'UPDATE' and (new.reply is distinct from old.reply or new.replied_by is distinct from old.replied_by
                              or new.replied_at is distinct from old.replied_at))) then
    raise exception 'Only Zuhayr or Huzaifa can reply' using errcode = '42501';
  end if;
  return new;
end;
$$;
drop trigger if exists guard_need_reply on public.needs;
create trigger guard_need_reply before insert or update on public.needs
  for each row execute function public.guard_need_reply();

-- ---------------------------------------------------------------- triggers

do $$
declare t text;
begin
  foreach t in array array['hub_blocks', 'deliverables'] loop
    execute format('drop trigger if exists touch_%1$s on public.%1$s', t);
    execute format('create trigger touch_%1$s before update on public.%1$s
                    for each row execute function public.touch_updated_at()', t);
  end loop;
end;
$$;

-- ---------------------------------------------------------------- row-level security

alter table public.hub_blocks   enable row level security;
alter table public.deliverables enable row level security;
revoke all on public.hub_blocks, public.deliverables from anon;

-- hub_blocks: everyone signed in reads; owner everything; partner adds and edits.
drop policy if exists hub_blocks_owner_all on public.hub_blocks;
create policy hub_blocks_owner_all on public.hub_blocks for all to authenticated
  using (public.is_owner()) with check (public.is_owner());
drop policy if exists hub_blocks_member_read on public.hub_blocks;
create policy hub_blocks_member_read on public.hub_blocks for select to authenticated
  using (public.my_person_id() is not null);
drop policy if exists hub_blocks_partner_insert on public.hub_blocks;
create policy hub_blocks_partner_insert on public.hub_blocks for insert to authenticated
  with check (public.is_partner());
drop policy if exists hub_blocks_partner_update on public.hub_blocks;
create policy hub_blocks_partner_update on public.hub_blocks for update to authenticated
  using (public.is_partner()) with check (public.is_partner());

-- deliverables: owner and partner everything; crew read the ones they hold.
drop policy if exists deliverables_owner_all on public.deliverables;
create policy deliverables_owner_all on public.deliverables for all to authenticated
  using (public.is_owner()) with check (public.is_owner());
drop policy if exists deliverables_partner_all on public.deliverables;
create policy deliverables_partner_all on public.deliverables for all to authenticated
  using (public.is_partner()) with check (public.is_partner());
drop policy if exists deliverables_holder_read on public.deliverables;
create policy deliverables_holder_read on public.deliverables for select to authenticated
  using (holder_id = public.my_person_id());

-- Board: owner pins/unpins (owner_all from 0005 already covers it; nothing new for crew).

-- Partner reads crew pages but not the owner's rows (replaces the broad 0005 policies).
do $$
declare t text;
begin
  foreach t in array array['profiles', 'edits', 'availability', 'hours', 'needs', 'reviews', 'shot_checks', 'rsvps'] loop
    execute format('drop policy if exists %1$s_partner_read on public.%1$s', t);
    execute format('create policy %1$s_partner_read on public.%1$s for select to authenticated
                    using (public.partner_sees_person(person_id))', t);
  end loop;
end;
$$;

-- Partner closes and replies to crew requests (not the owner's), and runs the edit queue.
drop policy if exists needs_partner_update on public.needs;
create policy needs_partner_update on public.needs for update to authenticated
  using (public.partner_sees_person(person_id)) with check (public.partner_sees_person(person_id));
drop policy if exists edits_partner_update on public.edits;
create policy edits_partner_update on public.edits for update to authenticated
  using (public.partner_sees_person(person_id)) with check (public.partner_sees_person(person_id));

-- ---------------------------------------------------------------- grants (RLS still decides rows)

grant select, insert, update, delete on public.hub_blocks, public.deliverables to authenticated;
grant all on public.hub_blocks, public.deliverables to service_role;

revoke execute on function public.team_schedule(int), public.team_list(), public.crew_workload(int) from public, anon;
grant execute on function public.team_schedule(int), public.team_list(), public.crew_workload(int) to authenticated;
revoke execute on function public.block_grab_on_hold(), public.guard_need_reply() from public, anon, authenticated;

-- ---------------------------------------------------------------- audit + realtime

do $$
declare t text;
begin
  foreach t in array array['hub_blocks', 'deliverables'] loop
    execute format('drop trigger if exists audit_%1$s on public.%1$s', t);
    execute format('create trigger audit_%1$s after insert or update or delete on public.%1$s
                    for each row execute function public.audit_row()', t);
  end loop;
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['needs', 'deliverables', 'hub_blocks'] loop
      if not exists (select 1 from pg_publication_tables
                      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end;
$$;
