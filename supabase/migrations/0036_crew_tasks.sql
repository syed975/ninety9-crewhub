-- 0036_crew_tasks.sql — crew tasks: work that isn't a shoot ("pick up gear", "cut a reel"),
-- given to ONE person with a due date (Essentials list, 12/11).
--
-- Why its own table and not a tickets part: tickets carry the grab flow, Slack posts, pay
-- estimates, the clash check and the Notion write-back. A task is never open to grab, never
-- posted and has no hours or pay, so it stays out of all of that.
--
--   * crew_tasks: title, note, who (person_id), due, status open / done / cancelled.
--     No money in this table.
--   * Who reads: the owner all; the partner tasks of anyone but the owner (the crew they run,
--     partner_sees_person(), 0009) and their own; crew ONLY their own.
--   * Who writes: the owner everything; the partner adds and changes tasks for people they see
--     (created_by must be them). Crew never write the table: they tick Done / undo through
--     set_task_done(), which only works on their own task.
--   * notify(): the assignee gets kind 'task' when a task is given to them (new or moved to
--     them); whoever gave it gets 'task' when it's done.
--
-- RLS + explicit policies + grants for the new table. Safe to run twice. Run on staging first;
-- supabase/tests/rls.sql must print RLS OK.

create table if not exists public.crew_tasks (
  id          uuid primary key default gen_random_uuid(),
  title       text not null check (length(trim(title)) between 1 and 120),
  note        text check (note is null or length(note) <= 1000),
  person_id   uuid not null references public.people (id) on delete cascade,
  due         date,
  status      text not null default 'open' check (status in ('open', 'done', 'cancelled')),
  done_at     timestamptz,
  created_by  uuid references public.people (id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists crew_tasks_person_idx on public.crew_tasks (person_id, status);
create index if not exists crew_tasks_due_idx on public.crew_tasks (due) where status = 'open';

drop trigger if exists touch_crew_tasks on public.crew_tasks;
create trigger touch_crew_tasks before update on public.crew_tasks
  for each row execute function public.touch_updated_at();
drop trigger if exists audit_crew_tasks on public.crew_tasks;
create trigger audit_crew_tasks after insert or update or delete on public.crew_tasks
  for each row execute function public.audit_row();

-- ---------------------------------------------------------------- row-level security

alter table public.crew_tasks enable row level security;
revoke all on public.crew_tasks from anon;

drop policy if exists crew_tasks_owner_all on public.crew_tasks;
create policy crew_tasks_owner_all on public.crew_tasks for all to authenticated
  using (public.is_owner()) with check (public.is_owner());

drop policy if exists crew_tasks_partner_read on public.crew_tasks;
create policy crew_tasks_partner_read on public.crew_tasks for select to authenticated
  using (public.partner_sees_person(person_id));
drop policy if exists crew_tasks_partner_insert on public.crew_tasks;
create policy crew_tasks_partner_insert on public.crew_tasks for insert to authenticated
  with check (public.partner_sees_person(person_id) and created_by = public.my_person_id());
drop policy if exists crew_tasks_partner_update on public.crew_tasks;
create policy crew_tasks_partner_update on public.crew_tasks for update to authenticated
  using (public.partner_sees_person(person_id)) with check (public.partner_sees_person(person_id));

drop policy if exists crew_tasks_self_read on public.crew_tasks;
create policy crew_tasks_self_read on public.crew_tasks for select to authenticated
  using (person_id = public.my_person_id());

grant select, insert, update, delete on public.crew_tasks to authenticated;
grant all on public.crew_tasks to service_role;

-- ---------------------------------------------------------------- Done / undo (crew)

-- The assignee (or the owner / the partner for people they see) marks a task done or open
-- again (Undo). Returns the new status. Raises NOT_YOURS for anyone else and TASK_CANCELLED
-- for a cancelled task.
create or replace function public.set_task_done(task uuid, done boolean default true)
returns text
language plpgsql security definer set search_path = public as $$
declare
  me uuid := public.my_person_id();
  t crew_tasks%rowtype;
begin
  if me is null then raise exception 'NOT_INVITED' using errcode = 'P0001'; end if;
  select * into t from crew_tasks where id = task for update;
  if not found or not (t.person_id = me or public.is_owner() or public.partner_sees_person(t.person_id)) then
    raise exception 'NOT_YOURS' using errcode = 'P0001';
  end if;
  if t.status = 'cancelled' then raise exception 'TASK_CANCELLED' using errcode = 'P0001'; end if;
  update crew_tasks
     set status = case when done then 'done' else 'open' end,
         done_at = case when done then coalesce(t.done_at, now()) else null end
   where id = t.id and status is distinct from case when done then 'done' else 'open' end;
  return case when done then 'done' else 'open' end;
end;
$$;

revoke execute on function public.set_task_done(uuid, boolean) from public, anon;
grant execute on function public.set_task_done(uuid, boolean) to authenticated;

-- ---------------------------------------------------------------- notifications

-- Given to someone (new, or moved to another person) → that person. Done → whoever gave it
-- (unless they gave it to themselves). Refs merge repeats within 10 minutes (notify(), 0021).
create or replace function public.notify_task() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'open' and (tg_op = 'INSERT' or new.person_id is distinct from old.person_id) then
    perform public.notify(new.person_id, 'task', 'New task',
      new.title || case when new.due is not null then ' · due ' || to_char(new.due, 'Mon FMDD') else '' end,
      '?tab=jobs&section=tasks', 'task:' || new.id);
  end if;
  if tg_op = 'UPDATE' and new.status = 'done' and old.status <> 'done'
     and new.created_by is not null and new.created_by <> new.person_id then
    perform public.notify(new.created_by, 'task', 'Task done',
      coalesce(public.first_name(new.person_id), 'Someone') || ': ' || new.title,
      '?tab=jobs&section=tasks', 'taskdone:' || new.id);
  end if;
  return null;
end;
$$;
drop trigger if exists notify_task on public.crew_tasks;
create trigger notify_task after insert or update of person_id, status on public.crew_tasks
  for each row execute function public.notify_task();
revoke execute on function public.notify_task() from public, anon, authenticated;

-- ---------------------------------------------------------------- realtime

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables
                      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'crew_tasks') then
    alter publication supabase_realtime add table public.crew_tasks;
  end if;
end;
$$;

-- ================================================================ MEGA: client first + Rename
--
--   * Layout (F18): /Ninety9 Crew/<Client>/<YYYY-MM-DD> <Shoot>/01 Raw ... 04 Final.
--     mega_clients() gives the function each claimed shoot's client folder: the client's name,
--     "Private clients" for private ones (crew see folder names in the shared folder), "No
--     client" when there is none.
--     shoot_storage.folder_name now holds "<Client>/<YYYY-MM-DD> <Shoot>".
--   * Links follow the folder's handle, so a folder renamed or moved inside MEGA keeps working
--     (the function reuses folder_handle every run; MEGA export links point at the node).
--   * Rename folder (owner): mega_rename() queues the new name in shoot_storage.rename_to and
--     pokes mega-folders through pg_net; the function renames by handle (service role) and
--     clears it. Never from the browser. mega_renames() is the function's list (service role).
--     mega_kick() also wakes the function when a rename is waiting.

alter table public.shoot_storage add column if not exists rename_to text
  check (rename_to is null or length(rename_to) between 1 and 120);

-- Client folder name per shoot, for the function after mega_claim() (0035 is left as it is,
-- so both migrations still run twice). Same privacy rule as mega_claim's label.
create or replace function public.mega_clients(ids uuid[])
returns table (shoot_id uuid, client text)
language sql stable security definer set search_path = public as $$
  select sh.id,
         case when public.shoot_is_private(sh.id) then 'Private clients'
              else coalesce(nullif(trim(c.name), ''), 'No client') end
    from shoots sh
    left join clients c on c.id = sh.client_id
   where sh.id = any (ids);
$$;
revoke execute on function public.mega_clients(uuid[]) from public, anon, authenticated;
grant execute on function public.mega_clients(uuid[]) to service_role;

-- Renames waiting (made folders only).
create or replace function public.mega_renames()
returns table (shoot_id uuid, folder_handle text, rename_to text)
language sql stable security definer set search_path = public as $$
  select st.shoot_id, st.folder_handle, st.rename_to
    from shoot_storage st
   where st.rename_to is not null and st.folder_handle is not null and st.status = 'made'
   order by st.updated_at
   limit 25;
$$;
revoke execute on function public.mega_renames() from public, anon, authenticated;
grant execute on function public.mega_renames() to service_role;

-- Owner: rename a shoot's MEGA folder. Name is the last part only (the shoot folder).
create or replace function public.mega_rename(shoot uuid, new_name text)
returns void
language plpgsql security definer set search_path = public as $$
declare
  nm text := left(btrim(regexp_replace(coalesce(new_name, ''), '[[:cntrl:]\\/:*?"<>|]+', '-', 'g'), ' .-'), 120);
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = 'P0001'; end if;
  if nm = '' then raise exception 'EMPTY_NAME' using errcode = 'P0001'; end if;
  update shoot_storage set rename_to = nm, error = null
   where shoot_id = shoot and status = 'made' and folder_handle is not null;
  if not found then raise exception 'NOT_MADE' using errcode = 'P0001'; end if;
  perform public.call_crewhub_function('mega-folders');
end;
$$;
revoke execute on function public.mega_rename(uuid, text) from public, anon;
grant execute on function public.mega_rename(uuid, text) to authenticated, service_role;

-- Same as 0035, plus a waiting rename counts as work.
create or replace function public.mega_kick()
returns int
language plpgsql security definer set search_path = public as $$
declare
  n int;
  last timestamptz := (select nullif(value, '')::timestamptz from app_config where key = 'mega_last_kick');
  hourly boolean := last is null or last < now() - interval '1 hour';
begin
  select count(*) into n from public.mega_todo(hourly);
  n := n + (select count(*) from shoot_storage where rename_to is not null and status = 'made');
  if n > 0 then
    insert into app_config (key, value, updated_at) values ('mega_last_kick', now()::text, now())
    on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at;
    perform public.call_crewhub_function('mega-folders');
  end if;
  return n;
end;
$$;
revoke execute on function public.mega_kick() from public, anon, authenticated;
grant execute on function public.mega_kick() to service_role;

-- Same as 0035, plus rename_to for owner / partner ("Renaming to ...").
create or replace function public.shoot_folder(shoot uuid)
returns jsonb
language sql stable security definer set search_path = public as $$
  select case
    when public.my_person_id() is null then null
    when public.is_lead() then
      coalesce((select jsonb_build_object(
                  'status', st.status, 'error', st.error, 'made_at', st.made_at, 'folder_name', st.folder_name,
                  'folder_url', st.folder_url, 'final_url', st.final_url, 'final_shared', st.final_shared, 'lead', true,
                  'rename_to', st.rename_to)
                  from shoot_storage st where st.shoot_id = shoot),
               jsonb_build_object('status', null, 'lead', true))
    when public.holds_shoot(shoot) then
      (select jsonb_build_object(
                'folder_url', case when st.status = 'made' then st.folder_url end,
                'final_url', case when st.status = 'made' and st.final_shared then st.final_url end,
                'lead', false)
         from shoot_storage st where st.shoot_id = shoot)
  end;
$$;
revoke execute on function public.shoot_folder(uuid) from public, anon;
grant execute on function public.shoot_folder(uuid) to authenticated, service_role;
