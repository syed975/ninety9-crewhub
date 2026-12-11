-- 0035_mega_folders.sql — MEGA footage folders, made by the app when a shoot is booked.
--
--   * shoot_storage: one row per shoot. The mega-folders Edge Function makes
--       /Ninety9 Crew/<YYYY-MM-DD> <public title or client> - <job type>/
--         01 Raw, 02 Selects, 03 Edits, 04 Final
--     in the Ninety9 MEGA account and keeps both node handles and two export links here:
--     folder_url (team view of the shoot folder) and final_url (04 Final, client delivery).
--     status: queued (waiting), made, error (with text), dry-run (no MEGA secrets set yet).
--   * Who reads what:
--       owner, partner: every row (no money in it).
--       crew on the shoot (holds_shoot): folder_url only, through shoot_folder() /
--         my_footage_folders() / edit_folders(). final_url only once Zuhayr turns on
--         final_shared for that shoot (mega_share_final()).
--       writes: service role only (the Edge Function). Zuhayr queues work through mega_queue().
--   * mega_queue(shoot) (owner only): "Make folders now". Marks the shoot (or, with no shoot,
--     every shoot that needs folders) queued and pokes the function through pg_net.
--   * mega_claim() (service role): the function's work list, locked so two runs never make the
--     same folder twice. mega_kick() (service role): the 5-minute sync's step; pokes the
--     function only when there is work.
--   * edit_review(): approving with no delivery link uses that shoot's final_url, if made.
--     review_link_ok() still applies.
--
-- RLS on, explicit policies and grants. Safe to run twice. Run on staging first;
-- supabase/tests/rls.sql must print RLS OK.

-- ---------------------------------------------------------------- table

create table if not exists public.shoot_storage (
  shoot_id      uuid primary key references public.shoots (id) on delete cascade,
  provider      text not null default 'mega' check (provider = 'mega'),
  folder_handle text check (folder_handle is null or length(folder_handle) <= 40),
  folder_url    text check (folder_url is null or folder_url ~ '^https://mega\.nz/folder/[^[:space:]]+$'),
  final_handle  text check (final_handle is null or length(final_handle) <= 40),
  final_url     text check (final_url is null or final_url ~ '^https://mega\.nz/folder/[^[:space:]]+$'),
  folder_name   text check (folder_name is null or length(folder_name) <= 200),
  status        text not null default 'queued' check (status in ('queued', 'made', 'error', 'dry-run')),
  error         text check (error is null or length(error) <= 500),
  made_at       timestamptz,
  final_shared  boolean not null default false,   -- crew may see final_url (owner turns on)
  tries         int not null default 0,           -- failed runs in a row; auto-retry stops at 5
  locked_until  timestamptz,                      -- a run is working on it (mega_claim)
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists shoot_storage_status_idx on public.shoot_storage (status);

alter table public.shoot_storage enable row level security;
revoke all on public.shoot_storage from anon, authenticated;
drop policy if exists shoot_storage_lead_read on public.shoot_storage;
create policy shoot_storage_lead_read on public.shoot_storage for select to authenticated
  using (public.is_lead());
-- No insert/update/delete policy or grant for signed-in people: only the service role writes.
grant select on public.shoot_storage to authenticated;
grant all on public.shoot_storage to service_role;

create or replace function public.touch_shoot_storage() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end;
$$;
revoke execute on function public.touch_shoot_storage() from public, anon, authenticated;
drop trigger if exists touch_shoot_storage on public.shoot_storage;
create trigger touch_shoot_storage before update on public.shoot_storage
  for each row execute function public.touch_shoot_storage();

-- ---------------------------------------------------------------- what needs folders

-- Shoots that need folders now. Booked (scheduled) with a date in the next 60 days and no
-- folder yet; or queued by Zuhayr (any date, still booked); errors retry hourly, 5 times.
-- with_dry: also dry-run rows (the function passes true once MEGA secrets are set).
create or replace function public.mega_todo(with_dry boolean default false)
returns table (shoot_id uuid)
language sql stable security definer set search_path = public as $$
  select sh.id
    from shoots sh
    left join shoot_storage st on st.shoot_id = sh.id
   where sh.status in ('scheduled', 'booked')
     and sh.day is not null
     and (st.locked_until is null or st.locked_until < now())
     and (
       st.status = 'queued' and sh.day >= public.central_today() - 7
       or (sh.day between public.central_today() and public.central_today() + 60
           and (st.shoot_id is null
                or (with_dry and st.status = 'dry-run')
                or (st.status = 'error' and st.tries < 5 and st.updated_at < now() - interval '1 hour')))
     )
   order by sh.day, sh.id;
$$;
revoke execute on function public.mega_todo(boolean) from public, anon, authenticated;
grant execute on function public.mega_todo(boolean) to service_role;

-- The function's work list: up to lim shoots, locked for 10 minutes. New shoots get a queued
-- row. label = public title for private clients (crew see these folder names), else the
-- title, else the client name. kind = job type.
create or replace function public.mega_claim(lim int default 8, with_dry boolean default false)
returns table (shoot_id uuid, day date, label text, kind text, status text, folder_handle text, final_handle text)
language plpgsql security definer set search_path = public as $$
declare
  ids uuid[];
begin
  select array_agg(t.shoot_id) into ids
    from (select m.shoot_id from public.mega_todo(with_dry) m limit least(greatest(coalesce(lim, 8), 1), 25)) t;
  if ids is null then return; end if;
  insert into shoot_storage (shoot_id, status, locked_until)
  select unnest(ids), 'queued', now() + interval '10 minutes'
  on conflict on constraint shoot_storage_pkey do update set locked_until = excluded.locked_until;
  return query
    select sh.id, sh.day,
           coalesce(nullif(trim(public.public_title(sh.title, public.shoot_is_private(sh.id), sh.kind)), ''), c.name, 'Shoot'),
           coalesce(nullif(trim(sh.kind), ''), 'Shoot'),
           st.status, st.folder_handle, st.final_handle
      from shoots sh
      join shoot_storage st on st.shoot_id = sh.id
      left join clients c on c.id = sh.client_id
     where sh.id = any (ids)
     order by sh.day, sh.id;
end;
$$;
revoke execute on function public.mega_claim(int, boolean) from public, anon, authenticated;
grant execute on function public.mega_claim(int, boolean) to service_role;

-- The 5-minute sync's step (and mega_queue's): poke mega-folders through pg_net when there is
-- work. Dry-run rows count at most once an hour, so a run picks them up soon after the MEGA
-- secrets are set without waking the function every 5 minutes. Returns the count it saw.
create or replace function public.mega_kick()
returns int
language plpgsql security definer set search_path = public as $$
declare
  n int;
  last timestamptz := (select nullif(value, '')::timestamptz from app_config where key = 'mega_last_kick');
  hourly boolean := last is null or last < now() - interval '1 hour';
begin
  select count(*) into n from public.mega_todo(hourly);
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

-- "Make folders now" (owner only). With a shoot: queue that one (made rows too: the function
-- reuses the folders and checks the links). With none: queue every shoot that needs folders,
-- plus dry-run and error rows. Returns how many are queued.
create or replace function public.mega_queue(shoot uuid default null)
returns int
language plpgsql security definer set search_path = public as $$
declare
  n int;
  s shoots%rowtype;
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = 'P0001'; end if;
  if shoot is not null then
    select * into s from shoots where id = shoot;
    if not found then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
    if s.status not in ('scheduled', 'booked') then raise exception 'NOT_BOOKED' using errcode = 'P0001'; end if;
    if s.day is null then raise exception 'NO_DATE' using errcode = 'P0001'; end if;
    insert into shoot_storage (shoot_id, status) values (shoot, 'queued')
    on conflict on constraint shoot_storage_pkey do update set status = 'queued', tries = 0, locked_until = null;
    n := 1;
  else
    insert into shoot_storage (shoot_id, status)
    select sh.id, 'queued' from shoots sh
     where sh.status in ('scheduled', 'booked')
       and sh.day between public.central_today() and public.central_today() + 60
    on conflict on constraint shoot_storage_pkey do update set status = 'queued', tries = 0, locked_until = null
      where shoot_storage.status in ('dry-run', 'error', 'queued');
    get diagnostics n = row_count;
  end if;
  perform public.call_crewhub_function('mega-folders');
  return n;
end;
$$;

-- Owner only: let the crew on this shoot see the 04 Final link (client delivery), or hide it.
create or replace function public.mega_share_final(shoot uuid, on_off boolean)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = 'P0001'; end if;
  update shoot_storage set final_shared = coalesce(on_off, false) where shoot_id = shoot;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
end;
$$;

revoke execute on function public.mega_queue(uuid), public.mega_share_final(uuid, boolean) from public, anon;
grant execute on function public.mega_queue(uuid), public.mega_share_final(uuid, boolean) to authenticated, service_role;

-- ---------------------------------------------------------------- reads

-- One shoot's folder for the shoot page. null when the caller isn't on the shoot (or lead).
-- Crew: folder_url (once made), final_url only if shared. Owner/partner: everything.
create or replace function public.shoot_folder(shoot uuid)
returns jsonb
language sql stable security definer set search_path = public as $$
  select case
    when public.my_person_id() is null then null
    when public.is_lead() then
      coalesce((select jsonb_build_object(
                  'status', st.status, 'error', st.error, 'made_at', st.made_at, 'folder_name', st.folder_name,
                  'folder_url', st.folder_url, 'final_url', st.final_url, 'final_shared', st.final_shared, 'lead', true)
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

-- Crew Home: folder links for the caller's own shoots from 2 days ago to tomorrow, so the
-- "Upload footage" button can open MEGA straight away. { "<shoot id>": "<folder url>" }.
create or replace function public.my_footage_folders()
returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_object_agg(st.shoot_id, st.folder_url), '{}'::jsonb)
    from shoot_storage st
    join shoots sh on sh.id = st.shoot_id
   where public.my_person_id() is not null
     and st.status = 'made' and st.folder_url is not null
     and sh.day between public.central_today() - 2 and public.central_today() + 1
     and exists (select 1 from tickets t where t.shoot_id = sh.id and t.person_id = public.my_person_id()
                    and t.status <> 'cancelled');
$$;

-- Edit board: the shoot folder (to send a cut for review) and, for reviewers, the final link
-- (to approve and deliver). Only edits the caller may see; folder_url only if they hold a
-- part of that shoot or lead; final_url only for owner/partner, or if Zuhayr shared it.
create or replace function public.edit_folders(ids uuid[])
returns table (edit_id uuid, folder_url text, final_url text)
language sql stable security definer set search_path = public as $$
  select e.id,
         case when public.is_lead() or public.holds_shoot(t.shoot_id) then st.folder_url end,
         case when public.is_lead() or (st.final_shared and public.holds_shoot(t.shoot_id)) then st.final_url end
    from edits e
    join tickets t on t.id = e.ticket_id
    join shoot_storage st on st.shoot_id = t.shoot_id and st.status = 'made'
   where e.id = any (coalesce(ids, '{}'))
     and public.can_see_edit(e.id)
   limit 500;
$$;

revoke execute on function public.shoot_folder(uuid), public.my_footage_folders(), public.edit_folders(uuid[]) from public, anon;
grant execute on function public.shoot_folder(uuid), public.my_footage_folders(), public.edit_folders(uuid[]) to authenticated, service_role;

-- ---------------------------------------------------------------- approve: prefill delivery

-- Same as 0028, plus: approving with no link uses the shoot's 04 Final link (made folders only).
-- The link still has to pass review_link_ok().
create or replace function public.edit_review(edit uuid, decision text, note text default null, link text default null)
returns void
language plpgsql security definer set search_path = public as $$
declare
  me uuid := public.my_person_id();
  e edits%rowtype;
  n text := nullif(trim(coalesce(note, '')), '');
  l text := nullif(trim(coalesce(link, '')), '');
begin
  if me is null then raise exception 'NOT_INVITED' using errcode = 'P0001'; end if;
  select * into e from edits where id = edit for update;
  if not found or not (public.is_owner() or public.partner_sees_person(e.person_id)) then
    raise exception 'NOT_LEAD' using errcode = 'P0001';
  end if;
  if e.status <> 'In review' then raise exception 'BAD_STEP' using errcode = 'P0001'; end if;
  if decision = 'approved' then
    if l is null then
      l := (select st.final_url from tickets t join shoot_storage st on st.shoot_id = t.shoot_id
             where t.id = e.ticket_id and st.status = 'made');
    end if;
    if l is null or not public.review_link_ok(l) then raise exception 'BAD_LINK' using errcode = 'P0001'; end if;
    update edits set status = 'Delivered', mega_link = l, changes_requested = false where id = edit;
    update tickets set status = 'done' where id = e.ticket_id and status in ('grabbed', 'in_progress');
    insert into edit_reviews (edit_id, by_id, decision, note, link) values (edit, me, 'approved', left(n, 1000), l);
    if e.person_id <> me then
      perform public.notify(e.person_id, 'edit', e.project, 'Approved by ' || public.first_name(me) || '. Delivered.',
        '?tab=edits', 'edit:' || e.id);
    end if;
  elsif decision = 'changes' then
    if n is null then raise exception 'NOTE_NEEDED' using errcode = 'P0001'; end if;
    update edits set status = 'In progress', revisions = revisions + 1, changes_requested = true where id = edit;
    insert into edit_reviews (edit_id, by_id, decision, note) values (edit, me, 'changes', left(n, 1000));
    if e.person_id <> me then
      perform public.notify(e.person_id, 'edit', 'Changes requested: ' || e.project,
        public.first_name(me) || ': ' || left(n, 240), '?tab=edits', 'edit:' || e.id);
    end if;
  else
    raise exception 'BAD_DECISION' using errcode = 'P0001';
  end if;
end;
$$;
revoke execute on function public.edit_review(uuid, text, text, text) from public, anon;
grant execute on function public.edit_review(uuid, text, text, text) to authenticated, service_role;
