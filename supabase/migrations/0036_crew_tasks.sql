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

-- ================================================================ MEGA: every job has a folder
--
-- Layout (F18, 12/11), sortable: ISO date first, subfolders 01-04, the exact client name.
--   shoot           /Ninety9 Crew/<Client>/<YYYY-MM-DD> <Shoot>/01 Raw, 02 Selects, 03 Edits, 04 Final
--   edit, no shoot  /Ninety9 Crew/<Client>/<YYYY-MM-DD> <Project> - Edit/03 Edits, 04 Final
--   crew task       /Ninety9 Crew/_Tasks/<YYYY-MM-DD> <title>/   (only when "Needs a folder" is ticked)
--   no client       /Ninety9 Crew/_Inbox/...   Zuhayr moves it with "Move to client".
--   Private clients (Thumbtack etc.) go under "Private clients" with the public title.
--
--   * shoot_storage (0035) keeps shoot folders; job_storage (new) keeps edit-only tickets and
--     tasks, one row per ticket or task. Both now also keep the 03 Edits link (edits_url) so
--     an editor opens straight at 03 Edits, plus rename_to / move_to for queued changes.
--   * Links follow the folder's node handle: renamed or moved inside MEGA, it keeps working.
--   * Rename (shoots) and Move to client (any folder) are owner-only RPCs that queue the change
--     and poke mega-folders; the function does it by handle (service role). Never the browser.
--   * Crew read links only through ticket_folders() / task_folders() / shoot_folder(), for their
--     own tickets and tasks. job_storage: owner + partner read, service role writes.
--   * tickets.uploaded_at: crew tap "Done uploading" (done_uploading()); Zuhayr gets 'upload'.

alter table public.shoot_storage add column if not exists rename_to text
  check (rename_to is null or length(rename_to) between 1 and 120);
alter table public.shoot_storage add column if not exists move_to text
  check (move_to is null or length(move_to) between 1 and 60);
alter table public.shoot_storage add column if not exists edits_handle text
  check (edits_handle is null or length(edits_handle) <= 40);
alter table public.shoot_storage add column if not exists edits_url text
  check (edits_url is null or edits_url ~ '^https://mega\.nz/folder/[^[:space:]]+$');

alter table public.crew_tasks add column if not exists needs_folder boolean not null default false;
alter table public.tickets add column if not exists uploaded_at timestamptz;

create table if not exists public.job_storage (
  id            uuid primary key default gen_random_uuid(),
  ticket_id     uuid unique references public.tickets (id) on delete cascade,
  task_id       uuid unique references public.crew_tasks (id) on delete cascade,
  folder_handle text check (folder_handle is null or length(folder_handle) <= 40),
  folder_url    text check (folder_url is null or folder_url ~ '^https://mega\.nz/folder/[^[:space:]]+$'),
  edits_handle  text check (edits_handle is null or length(edits_handle) <= 40),
  edits_url     text check (edits_url is null or edits_url ~ '^https://mega\.nz/folder/[^[:space:]]+$'),
  final_handle  text check (final_handle is null or length(final_handle) <= 40),
  final_url     text check (final_url is null or final_url ~ '^https://mega\.nz/folder/[^[:space:]]+$'),
  folder_name   text check (folder_name is null or length(folder_name) <= 200),
  status        text not null default 'queued' check (status in ('queued', 'made', 'error', 'dry-run')),
  error         text check (error is null or length(error) <= 500),
  made_at       timestamptz,
  tries         int not null default 0,
  locked_until  timestamptz,
  rename_to     text check (rename_to is null or length(rename_to) between 1 and 120),
  move_to       text check (move_to is null or length(move_to) between 1 and 60),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  check (num_nonnulls(ticket_id, task_id) = 1)
);
create index if not exists job_storage_status_idx on public.job_storage (status);
drop trigger if exists touch_job_storage on public.job_storage;
create trigger touch_job_storage before update on public.job_storage
  for each row execute function public.touch_shoot_storage();

alter table public.job_storage enable row level security;
revoke all on public.job_storage from anon, authenticated;
drop policy if exists job_storage_lead_read on public.job_storage;
create policy job_storage_lead_read on public.job_storage for select to authenticated using (public.is_lead());
grant select on public.job_storage to authenticated;
grant all on public.job_storage to service_role;

-- ---------------------------------------------------------------- the function's work lists

-- Client folder name per shoot, after mega_claim() (0035 stays as it is, so both migrations
-- still run twice). Private: "Private clients". No client: null (the function uses _Inbox).
create or replace function public.mega_clients(ids uuid[])
returns table (shoot_id uuid, client text)
language sql stable security definer set search_path = public as $$
  select sh.id,
         case when public.shoot_is_private(sh.id) then 'Private clients' else nullif(trim(c.name), '') end
    from shoots sh
    left join clients c on c.id = sh.client_id
   where sh.id = any (ids);
$$;
revoke execute on function public.mega_clients(uuid[]) from public, anon, authenticated;
grant execute on function public.mega_clients(uuid[]) to service_role;

-- Edit-only tickets (current, not test) and tasks with "Needs a folder" that need a folder now.
create or replace function public.mega_job_todo(with_dry boolean default false)
returns table (ticket_id uuid, task_id uuid)
language sql stable security definer set search_path = public as $$
  select t.id, null::uuid
    from tickets t
    left join job_storage js on js.ticket_id = t.id
   where t.shoot_id is null and t.part in ('edit', 'design') and not t.is_test
     and t.status in ('open', 'grabbed', 'in_progress')
     and (t.due is null or t.due >= public.central_today() - 7)
     and (js.locked_until is null or js.locked_until < now())
     and (js.id is null or js.status = 'queued' or (with_dry and js.status = 'dry-run')
          or (js.status = 'error' and js.tries < 5 and js.updated_at < now() - interval '1 hour'))
  union all
  select null::uuid, k.id
    from crew_tasks k
    left join job_storage js on js.task_id = k.id
   where k.needs_folder and k.status = 'open'
     and (js.locked_until is null or js.locked_until < now())
     and (js.id is null or js.status = 'queued' or (with_dry and js.status = 'dry-run')
          or (js.status = 'error' and js.tries < 5 and js.updated_at < now() - interval '1 hour'));
$$;
revoke execute on function public.mega_job_todo(boolean) from public, anon, authenticated;
grant execute on function public.mega_job_todo(boolean) to service_role;

-- Up to lim of them, locked for 10 minutes. id = job_storage row. type edit / task.
-- label: public title for private clients (crew see folder names); client null = _Inbox.
create or replace function public.mega_job_claim(lim int default 8, with_dry boolean default false)
returns table (id uuid, type text, day date, label text, client text, status text, folder_handle text, final_handle text)
language plpgsql security definer set search_path = public as $$
begin
  insert into job_storage (ticket_id, task_id, status, locked_until)
  select m.ticket_id, m.task_id, 'queued', now() + interval '10 minutes'
    from (select * from public.mega_job_todo(with_dry) limit least(greatest(coalesce(lim, 8), 1), 25)) m
  on conflict do nothing;
  -- Rows that already existed: lock them too.
  update job_storage js set locked_until = now() + interval '10 minutes'
    from public.mega_job_todo(with_dry) m
   where (js.ticket_id = m.ticket_id or js.task_id = m.task_id) and (js.locked_until is null or js.locked_until < now());
  return query
    select js.id,
           case when js.task_id is not null then 'task' else 'edit' end,
           coalesce(t.due, k.due, (coalesce(t.created_at, k.created_at) at time zone 'America/Chicago')::date),
           coalesce(nullif(trim(case when js.task_id is not null then k.title
                     else public.public_title(regexp_replace(t.title, '\s[–-]\s*edit$', '', 'i'),
                                              coalesce(c.private, false), t.kind) end), ''), 'Job'),
           case when js.task_id is not null then null
                when coalesce(c.private, false) then 'Private clients'
                else nullif(trim(c.name), '') end,
           js.status, js.folder_handle, js.final_handle
      from job_storage js
      left join tickets t on t.id = js.ticket_id
      left join clients c on c.id = t.client_id
      left join crew_tasks k on k.id = js.task_id
     where js.locked_until > now() and js.status in ('queued', 'dry-run', 'error')
     order by 3, 1
     limit least(greatest(coalesce(lim, 8), 1), 25);
end;
$$;
revoke execute on function public.mega_job_claim(int, boolean) from public, anon, authenticated;
grant execute on function public.mega_job_claim(int, boolean) to service_role;

-- Renames and moves waiting, from both tables (made folders only).
drop function if exists public.mega_renames();
create or replace function public.mega_ops()
returns table (store text, ref uuid, folder_handle text, rename_to text, move_to text)
language sql stable security definer set search_path = public as $$
  (select 'shoot', st.shoot_id, st.folder_handle, st.rename_to, st.move_to from shoot_storage st
    where (st.rename_to is not null or st.move_to is not null) and st.folder_handle is not null and st.status = 'made'
    order by st.updated_at limit 25)
  union all
  (select 'job', js.id, js.folder_handle, js.rename_to, js.move_to from job_storage js
    where (js.rename_to is not null or js.move_to is not null) and js.folder_handle is not null and js.status = 'made'
    order by js.updated_at limit 25);
$$;
revoke execute on function public.mega_ops() from public, anon, authenticated;
grant execute on function public.mega_ops() to service_role;

-- Same as 0035, plus edit-only tickets, tasks and waiting renames / moves count as work.
create or replace function public.mega_kick()
returns int
language plpgsql security definer set search_path = public as $$
declare
  n int;
  last timestamptz := (select nullif(value, '')::timestamptz from app_config where key = 'mega_last_kick');
  hourly boolean := last is null or last < now() - interval '1 hour';
begin
  select count(*) into n from public.mega_todo(hourly);
  n := n + (select count(*) from public.mega_job_todo(hourly)) + (select count(*) from public.mega_ops());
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

-- ---------------------------------------------------------------- owner actions

-- Folder name text: no path or reserved characters, no leading/trailing dots, dashes, spaces.
create or replace function public.mega_clean(s text, max int default 120) returns text
language sql immutable as $$
  select left(btrim(regexp_replace(coalesce(s, ''), '[[:cntrl:]\\/:*?"<>|]+', '-', 'g'), ' .-'), max);
$$;

-- Rename a shoot's folder (the last part only; the client folder stays).
create or replace function public.mega_rename(shoot uuid, new_name text)
returns void
language plpgsql security definer set search_path = public as $$
declare
  nm text := public.mega_clean(new_name);
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = 'P0001'; end if;
  if nm = '' then raise exception 'EMPTY_NAME' using errcode = 'P0001'; end if;
  update shoot_storage set rename_to = nm, error = null
   where shoot_id = shoot and status = 'made' and folder_handle is not null;
  if not found then raise exception 'NOT_MADE' using errcode = 'P0001'; end if;
  perform public.call_crewhub_function('mega-folders');
end;
$$;

-- Move a folder to a client's folder (from _Inbox, or anywhere). store: 'shoot' (ref = shoot
-- id) or 'job' (ref = job_storage id).
create or replace function public.mega_move(store text, ref uuid, client text)
returns void
language plpgsql security definer set search_path = public as $$
declare
  nm text := public.mega_clean(client, 60);
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = 'P0001'; end if;
  if nm = '' or nm ~* '^(_inbox|_tasks)$' then raise exception 'EMPTY_NAME' using errcode = 'P0001'; end if;
  if store = 'shoot' then
    update shoot_storage set move_to = nm, error = null where shoot_id = ref and status = 'made' and folder_handle is not null;
  elsif store = 'job' then
    update job_storage set move_to = nm, error = null where id = ref and status = 'made' and folder_handle is not null;
  else
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;
  if not found then raise exception 'NOT_MADE' using errcode = 'P0001'; end if;
  perform public.call_crewhub_function('mega-folders');
end;
$$;
revoke execute on function public.mega_rename(uuid, text), public.mega_move(text, uuid, text) from public, anon;
grant execute on function public.mega_rename(uuid, text), public.mega_move(text, uuid, text) to authenticated, service_role;

-- ---------------------------------------------------------------- reads

-- One row per ticket the caller may see the folder of: crew their OWN tickets only (team link
-- and 03 Edits link, once made); owner / partner every ticket, plus status, path, final link
-- and where to queue a move. Shoot tickets use the shoot's folder; edit-only tickets their own.
create or replace function public.ticket_folders(ids uuid[])
returns table (ticket_id uuid, folder_url text, edits_url text, final_url text, folder_name text,
               status text, error text, store text, ref uuid, uploaded_at timestamptz)
language sql stable security definer set search_path = public as $$
  with me as (select public.my_person_id() as pid, public.is_lead() as lead)
  select t.id,
         case when s.status = 'made' then s.folder_url end,
         case when s.status = 'made' then s.edits_url end,
         case when me.lead then s.final_url end,
         case when me.lead then s.folder_name end,
         case when me.lead then s.status end,
         case when me.lead then s.error end,
         case when me.lead then s.store end,
         case when me.lead then s.ref end,
         t.uploaded_at
    from tickets t
    cross join me
    cross join lateral (
      select 'shoot'::text as store, st.shoot_id as ref, st.status, st.folder_url, st.edits_url, st.final_url, st.folder_name, st.error
        from shoot_storage st where t.shoot_id is not null and st.shoot_id = t.shoot_id
      union all
      select 'job', js.id, js.status, js.folder_url, js.edits_url, js.final_url, js.folder_name, js.error
        from job_storage js where t.shoot_id is null and js.ticket_id = t.id
    ) s
   where me.pid is not null and t.id = any (coalesce(ids, '{}'))
     and (me.lead or t.person_id = me.pid)
   limit 500;
$$;

-- Task folders the caller may see (own tasks; owner all; partner the crew's).
create or replace function public.task_folders()
returns table (task_id uuid, folder_url text, folder_name text, status text)
language sql stable security definer set search_path = public as $$
  select k.id, case when js.status = 'made' then js.folder_url end,
         case when public.is_lead() then js.folder_name end, case when public.is_lead() then js.status end
    from crew_tasks k join job_storage js on js.task_id = k.id
   where public.my_person_id() is not null
     and (k.person_id = public.my_person_id() or public.is_owner() or public.partner_sees_person(k.person_id))
     and k.status <> 'cancelled';
$$;
revoke execute on function public.ticket_folders(uuid[]), public.task_folders() from public, anon;
grant execute on function public.ticket_folders(uuid[]), public.task_folders() to authenticated, service_role;

-- Same as 0035, plus edits_url, move_to and rename_to for owner / partner, and for the crew on
-- the shoot their own uploaded_at (Done uploading).
create or replace function public.shoot_folder(shoot uuid)
returns jsonb
language sql stable security definer set search_path = public as $$
  select case
    when public.my_person_id() is null then null
    when public.is_lead() then
      coalesce((select jsonb_build_object(
                  'status', st.status, 'error', st.error, 'made_at', st.made_at, 'folder_name', st.folder_name,
                  'folder_url', st.folder_url, 'edits_url', st.edits_url, 'final_url', st.final_url, 'final_shared', st.final_shared,
                  'lead', true, 'rename_to', st.rename_to, 'move_to', st.move_to)
                  from shoot_storage st where st.shoot_id = shoot),
               jsonb_build_object('status', null, 'lead', true))
    when public.holds_shoot(shoot) then
      (select jsonb_build_object(
                'folder_url', case when st.status = 'made' then st.folder_url end,
                'edits_url', case when st.status = 'made' then st.edits_url end,
                'final_url', case when st.status = 'made' and st.final_shared then st.final_url end,
                'uploaded_at', (select max(t.uploaded_at) from tickets t
                                 where t.shoot_id = shoot and t.part = 'shoot' and t.person_id = public.my_person_id()),
                'lead', false)
         from shoot_storage st where st.shoot_id = shoot)
  end;
$$;
revoke execute on function public.shoot_folder(uuid) from public, anon;
grant execute on function public.shoot_folder(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------- Done uploading

-- The holder (or owner / partner) says the files are in. ticket: that part; or shoot: the
-- caller's shoot part on that shoot. Sets uploaded_at once and tells Zuhayr ('upload').
create or replace function public.done_uploading(ticket uuid default null, shoot uuid default null)
returns timestamptz
language plpgsql security definer set search_path = public as $$
declare
  me uuid := public.my_person_id();
  t tickets%rowtype;
  o uuid;
begin
  if me is null then raise exception 'NOT_INVITED' using errcode = 'P0001'; end if;
  if ticket is not null then
    select * into t from tickets where id = ticket for update;
  else
    select * into t from tickets where shoot_id = shoot and part = 'shoot' and person_id = me
       and status in ('grabbed', 'in_progress', 'done') order by created_at limit 1 for update;
  end if;
  if not found or not (t.person_id = me or public.is_owner() or public.partner_sees_person(t.person_id)) then
    raise exception 'NOT_YOURS' using errcode = 'P0001';
  end if;
  if t.uploaded_at is null then
    update tickets set uploaded_at = now() where id = t.id returning uploaded_at into t.uploaded_at;
    for o in select id from people where role = 'owner' and active and id <> me loop
      perform public.notify(o, 'upload', 'Footage uploaded',
        coalesce(public.first_name(t.person_id), 'Someone') || ': ' || t.title,
        case when t.shoot_id is not null then '?tab=shoots' else '?tab=jobs' end, 'upload:' || t.id);
    end loop;
  end if;
  return t.uploaded_at;
end;
$$;
revoke execute on function public.done_uploading(uuid, uuid) from public, anon;
grant execute on function public.done_uploading(uuid, uuid) to authenticated;
