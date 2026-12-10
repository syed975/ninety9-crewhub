-- 0006_m2b.sql — finishes M2: per-shoot shot lists, and tighter rules for shot checks
-- and RSVPs (crew may only tick or answer for shoots they actually hold).
--
-- Rules (same as 0001/0005): RLS on every table, explicit policies, money stays owner-only.
-- Safe to run twice. Run on staging first; supabase/tests/rls.sql must print RLS OK.

-- ---------------------------------------------------------------- helper

-- True when the signed-in person holds a (not cancelled) ticket on this shoot.
create or replace function public.holds_shoot(s uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from tickets t
     where t.shoot_id = s and t.person_id = public.my_person_id() and t.status <> 'cancelled'
  );
$$;
revoke execute on function public.holds_shoot(uuid) from public, anon;
grant execute on function public.holds_shoot(uuid) to authenticated;

-- ---------------------------------------------------------------- shot list (per shoot)

-- The items to capture on a shoot, written by Zuhayr / Huzaifa. Each crew member ticks
-- their own copy in shot_checks (item_id points here).
create table if not exists public.shot_list (
  id         uuid primary key default gen_random_uuid(),
  shoot_id   uuid not null references public.shoots (id) on delete cascade,
  item       text not null check (length(trim(item)) > 0),
  sort       int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists shot_list_shoot_idx on public.shot_list (shoot_id, sort);

alter table public.shot_checks add column if not exists item_id uuid references public.shot_list (id) on delete cascade;
create unique index if not exists shot_checks_person_item_key on public.shot_checks (person_id, item_id) where item_id is not null;

drop trigger if exists touch_shot_list on public.shot_list;
create trigger touch_shot_list before update on public.shot_list
  for each row execute function public.touch_updated_at();

alter table public.shot_list enable row level security;
revoke all on public.shot_list from anon;

drop policy if exists shot_list_owner_all on public.shot_list;
create policy shot_list_owner_all on public.shot_list for all to authenticated
  using (public.is_owner()) with check (public.is_owner());
-- Partner runs shoots too: may read and write shot lists.
drop policy if exists shot_list_partner_all on public.shot_list;
create policy shot_list_partner_all on public.shot_list for all to authenticated
  using (public.is_partner()) with check (public.is_partner());
-- Crew read the list only for shoots they hold.
drop policy if exists shot_list_crew_read on public.shot_list;
create policy shot_list_crew_read on public.shot_list for select to authenticated
  using (public.holds_shoot(shoot_id));

-- ---------------------------------------------------------------- shot checks + RSVPs

-- Replace the broad "own rows" policy from 0005: crew still only touch their own rows,
-- and now only for shoots they hold.
do $$
declare t text;
begin
  foreach t in array array['shot_checks', 'rsvps'] loop
    execute format('drop policy if exists %1$s_self_all on public.%1$s', t);
    execute format('drop policy if exists %1$s_self_read on public.%1$s', t);
    execute format('drop policy if exists %1$s_self_write on public.%1$s', t);
    execute format('drop policy if exists %1$s_self_change on public.%1$s', t);
    execute format('drop policy if exists %1$s_self_delete on public.%1$s', t);
    execute format('create policy %1$s_self_read on public.%1$s for select to authenticated
                    using (person_id = public.my_person_id())', t);
    execute format('create policy %1$s_self_write on public.%1$s for insert to authenticated
                    with check (person_id = public.my_person_id() and public.holds_shoot(shoot_id))', t);
    execute format('create policy %1$s_self_change on public.%1$s for update to authenticated
                    using (person_id = public.my_person_id())
                    with check (person_id = public.my_person_id() and public.holds_shoot(shoot_id))', t);
    execute format('create policy %1$s_self_delete on public.%1$s for delete to authenticated
                    using (person_id = public.my_person_id())', t);
  end loop;
end;
$$;

-- ---------------------------------------------------------------- gear board

-- Who has what, for everyone signed in. Crew can't read other people's rows, so this
-- returns first names only (same as team_board in 0005). Only the owner edits gear.
create or replace function public.gear_board()
returns table (id uuid, name text, holder_id uuid, holder text, note text)
language sql stable security definer set search_path = public as $$
  select g.id, g.name, g.holder_id, split_part(p.name, ' ', 1), g.note
    from gear g
    left join people p on p.id = g.holder_id
   where public.my_person_id() is not null
   order by g.name;
$$;
revoke execute on function public.gear_board() from public, anon;
grant execute on function public.gear_board() to authenticated;

-- ---------------------------------------------------------------- grants (RLS still decides rows)

grant select, insert, update, delete on public.shot_list to authenticated;
grant all on public.shot_list to service_role;

-- ---------------------------------------------------------------- audit

-- Pay status changes, gear moves and reviews show up in the owner's Log page.
-- audit_log stays owner-read-only (0001), so this doesn't leak pay to anyone.
do $$
declare t text;
begin
  foreach t in array array['hours_pay', 'gear', 'reviews'] loop
    execute format('drop trigger if exists audit_%1$s on public.%1$s', t);
    execute format('create trigger audit_%1$s after insert or update or delete on public.%1$s
                    for each row execute function public.audit_row()', t);
  end loop;
end;
$$;

-- ---------------------------------------------------------------- realtime

-- RSVPs, shot lists and gear redraw live like tickets do. RLS still applies.
do $$
declare t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['rsvps', 'shot_list', 'gear'] loop
      if not exists (select 1 from pg_publication_tables
                      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end;
$$;
