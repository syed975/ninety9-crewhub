-- 0037_folder_sorter.sql — MEGA folder sorter (F19, 12/11). Replaces the F18 client-first layout.
--
-- Layout under /Ninety9 Crew (built by the worker, supabase/functions/_shared/mega.ts placeOf()):
--   retainer clients     Retainers/<Client>/<YYYY-MM>/<YYYY-MM-DD> <Job>/
--   marketplace clients  Marketplace jobs/<Client>/<YYYY-MM-DD> <Job>/
--   no client            _Inbox/<YYYY-MM-DD> <Job>/        (Zuhayr: Move to client)
--   tasks (Needs a folder) _Tasks/<YYYY-MM-DD> <title>/
-- Inside every job folder: Raw/ (flat, footage) and Delivery/{Photos, Video/Short form,
-- Video/Long form, Graphics}. Private clients use the real client name in MEGA: only Zuhayr
-- and the crew on the job get links. The app still shows public titles to other crew.
--
--   * clients.kind ('retainer' / 'marketplace') + kind_source ('notion' / 'owner'). The
--     5-minute sync works it out from the matching Notion lead (_shared/client_kind.ts,
--     best-effort match on business name, kept in lead_id / lead_match): its Deal type first
--     (Retainer / One-off), then its Source, then private = true → marketplace. Zuhayr's pick
--     (set_client_kind) wins over the sync. leads_mirror gets deal_type for this.
--   * A client's kind changing re-sorts its made folders (layout back to 1): the worker moves
--     them by handle, so links keep working.
--   * shoot_storage / job_storage: layout (1 = F17/F18 01-04 layout, 2 = this one), the Raw and
--     Delivery links (raw_url, delivery_url, photos_url, short_url, long_url, graphics_url) and
--     client_override (where "Move to client" put an _Inbox folder). Made rows with layout 1
--     are moved into the new paths by handle (old 01-04 subfolders stay as they are; nothing
--     is deleted or read).
--   * ticket_links() (ticket_folders() plus the new links): crew get the Raw link and the Delivery link of THEIR OWN tickets only,
--     plus slot (which Delivery folder fits the ticket, delivery_slot()).
--   * mark_delivered(ticket): "Delivered" on edit / design tickets. Sets tickets.delivered_at,
--     fills the edit's review link with the Delivery link (and moves it to In review), and
--     tells Zuhayr with the link.
--   * The MEGA worker runs in GitHub Actions (mega-sorter.yml), not in an Edge Function (the
--     main 56 TB account's login is too big for the edge's 2 s CPU / 256 MB). mega_kick() and
--     the owner buttons still call the mega-folders function, which now only dispatches the
--     workflow. mega_kick() dispatches at most every 10 minutes. mega_pending() is the
--     worker's "anything to do?" check. mega_runs keeps each run's login time and memory.
--
-- RLS on every new table, explicit policies and grants. Safe to run twice. Run on staging
-- first; supabase/tests/rls.sql must print RLS OK.

-- ---------------------------------------------------------------- client kind

-- The lead's Deal type (Notion select: One-off / Retainer), mirrored by the leads sync (0034).
alter table public.leads_mirror add column if not exists deal_type text check (deal_type is null or length(deal_type) <= 40);

alter table public.clients add column if not exists kind text;
alter table public.clients add column if not exists kind_source text;
alter table public.clients add column if not exists lead_id text;
alter table public.clients add column if not exists lead_match text;
alter table public.clients drop constraint if exists clients_kind_check;
alter table public.clients add constraint clients_kind_check check (kind is null or kind in ('retainer', 'marketplace'));
alter table public.clients drop constraint if exists clients_kind_source_check;
alter table public.clients add constraint clients_kind_source_check check (kind_source is null or kind_source in ('notion', 'owner'));
alter table public.clients drop constraint if exists clients_lead_match_check;
alter table public.clients add constraint clients_lead_match_check
  check (lead_match is null or lead_match in ('exact', 'contains', 'private', 'none'));
-- clients keeps its 0005 policy (members read). No write policy for signed-in people: the
-- owner changes kind through set_client_kind(); the sync writes as the service role.
revoke insert, update, delete on public.clients from anon, authenticated;
grant all on public.clients to service_role;

-- The kind used for folders: the stored kind, else private → marketplace, else retainer.
create or replace function public.client_kind(c uuid) returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select coalesce(x.kind, case when x.private then 'marketplace' else 'retainer' end)
                     from clients x where x.id = c), 'retainer');
$$;
revoke execute on function public.client_kind(uuid) from public, anon;
grant execute on function public.client_kind(uuid) to authenticated, service_role;

-- Owner: set a client's kind ('retainer' / 'marketplace'), or 'auto' / null to hand it back
-- to the sync. An owner pick is never overwritten by the sync.
create or replace function public.set_client_kind(client uuid, new_kind text)
returns void
language plpgsql security definer set search_path = public as $$
declare
  k text := nullif(lower(trim(coalesce(new_kind, ''))), 'auto');
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = 'P0001'; end if;
  if k is not null and k not in ('retainer', 'marketplace') then raise exception 'BAD_KIND' using errcode = 'P0001'; end if;
  update clients set kind = k, kind_source = case when k is null then null else 'owner' end where id = client;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
  perform public.call_crewhub_function('mega-folders');
end;
$$;
revoke execute on function public.set_client_kind(uuid, text) from public, anon;
grant execute on function public.set_client_kind(uuid, text) to authenticated, service_role;

-- ---------------------------------------------------------------- storage columns

do $$
declare t text;
begin
  foreach t in array array['shoot_storage', 'job_storage'] loop
    execute format('alter table public.%I add column if not exists layout int not null default 1', t);
    execute format('alter table public.%I add column if not exists client_override text check (client_override is null or length(client_override) between 1 and 60)', t);
    execute format('alter table public.%I add column if not exists raw_handle text check (raw_handle is null or length(raw_handle) <= 40)', t);
    execute format('alter table public.%I add column if not exists delivery_handle text check (delivery_handle is null or length(delivery_handle) <= 40)', t);
    execute format($f$alter table public.%I add column if not exists raw_url text check (raw_url is null or raw_url ~ '^https://mega\.nz/folder/[^[:space:]]+$')$f$, t);
    execute format($f$alter table public.%I add column if not exists delivery_url text check (delivery_url is null or delivery_url ~ '^https://mega\.nz/folder/[^[:space:]]+$')$f$, t);
    execute format($f$alter table public.%I add column if not exists photos_url text check (photos_url is null or photos_url ~ '^https://mega\.nz/folder/[^[:space:]]+$')$f$, t);
    execute format($f$alter table public.%I add column if not exists short_url text check (short_url is null or short_url ~ '^https://mega\.nz/folder/[^[:space:]]+$')$f$, t);
    execute format($f$alter table public.%I add column if not exists long_url text check (long_url is null or long_url ~ '^https://mega\.nz/folder/[^[:space:]]+$')$f$, t);
    execute format($f$alter table public.%I add column if not exists graphics_url text check (graphics_url is null or graphics_url ~ '^https://mega\.nz/folder/[^[:space:]]+$')$f$, t);
  end loop;
end;
$$;

alter table public.tickets add column if not exists delivered_at timestamptz;

-- A client's kind changed: its made folders go back on the work list to be moved.
create or replace function public.client_kind_changed() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(new.kind, case when new.private then 'marketplace' else 'retainer' end)
     is distinct from coalesce(old.kind, case when old.private then 'marketplace' else 'retainer' end) then
    update shoot_storage st set layout = 1
      from shoots sh where sh.id = st.shoot_id and sh.client_id = new.id and st.layout <> 1;
    update job_storage js set layout = 1
      from tickets t where t.id = js.ticket_id and t.client_id = new.id and js.layout <> 1;
  end if;
  return null;
end;
$$;
revoke execute on function public.client_kind_changed() from public, anon, authenticated;
drop trigger if exists client_kind_changed on public.clients;
create trigger client_kind_changed after update of kind, private on public.clients
  for each row execute function public.client_kind_changed();

-- ---------------------------------------------------------------- which Delivery folder

-- Which Delivery subfolder fits a ticket: photos, short, long, graphics, or null (Delivery
-- itself). Same rule as deliverySlot() in _shared/mega.ts (tested there).
create or replace function public.delivery_slot(part text, kind text, title text) returns text
language sql immutable as $$
  select case
    when part = 'design' or t ~ '\m(graphics?|flyers?|posters?|thumbnails?|banners?|logos?|designs?)\M' then 'graphics'
    when t ~ '\m(reels?|shorts?|short form|tiktoks?|stor(y|ies))\M' then 'short'
    when t ~ '\m(long|long form|recaps?|highlights?|documentar(y|ies)|interviews?|youtube)\M' then 'long'
    when k ~ '\mphotos?\M' and k !~ '\mvideos?\M' then 'photos'
    when t ~ '\m(photos?|headshots?|portraits?)\M' and t !~ '\mvideos?\M' then 'photos'
  end
  from (select lower(coalesce(title, '')) as t, lower(coalesce(kind, '')) as k) x;
$$;
revoke execute on function public.delivery_slot(text, text, text) from public, anon;
grant execute on function public.delivery_slot(text, text, text) to authenticated, service_role;

-- ---------------------------------------------------------------- work lists (service role)

-- Shoots that need folders: as 0035, plus made folders still in the old layout (any date,
-- not cancelled) so the worker moves them.
create or replace function public.mega_todo(with_dry boolean default false)
returns table (shoot_id uuid)
language sql stable security definer set search_path = public as $$
  select sh.id
    from shoots sh
    left join shoot_storage st on st.shoot_id = sh.id
   where sh.day is not null
     and (st.locked_until is null or st.locked_until < now())
     and (
       (sh.status in ('scheduled', 'booked') and (
         st.status = 'queued' and sh.day >= public.central_today() - 7
         or (sh.day between public.central_today() and public.central_today() + 60
             and (st.shoot_id is null
                  or (with_dry and st.status = 'dry-run')
                  or (st.status = 'error' and st.tries < 5 and st.updated_at < now() - interval '1 hour')))))
       or (sh.status <> 'cancelled' and st.status = 'made' and st.layout < 2 and st.folder_handle is not null)
     )
   order by sh.day, sh.id;
$$;
revoke execute on function public.mega_todo(boolean) from public, anon, authenticated;
grant execute on function public.mega_todo(boolean) to service_role;

-- New names for the worker's lists and the ticket links (0035/0036's functions keep their
-- return types, so every migration still runs twice): mega_sort_claim, mega_sort_job_claim,
-- mega_sort_ops, ticket_links. The old ones stay for now and are no longer called.
--
-- The worker's shoot list. client / client_kind come with it (no second call). relayout:
-- an old-layout folder to move. label: the real title (MEGA is links-only, see the header).
create or replace function public.mega_sort_claim(lim int default 8, with_dry boolean default false)
returns table (shoot_id uuid, day date, label text, kind text, status text, folder_handle text, final_handle text,
               client text, client_kind text, relayout boolean)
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
           coalesce(nullif(trim(sh.title), ''), c.name, 'Shoot'),
           coalesce(nullif(trim(sh.kind), ''), 'Shoot'),
           st.status, st.folder_handle, st.final_handle,
           coalesce(st.client_override, nullif(trim(c.name), '')),
           case when st.client_override is not null
                then coalesce((select public.client_kind(x.id) from clients x where x.name = st.client_override limit 1), 'retainer')
                when c.id is null then null
                when c.kind is not null then c.kind
                when public.shoot_is_private(sh.id) then 'marketplace'
                else 'retainer' end,
           (st.status = 'made' and st.layout < 2)
      from shoots sh
      join shoot_storage st on st.shoot_id = sh.id
      left join clients c on c.id = sh.client_id
     where sh.id = any (ids)
     order by sh.day, sh.id;
end;
$$;
revoke execute on function public.mega_sort_claim(int, boolean) from public, anon, authenticated;
grant execute on function public.mega_sort_claim(int, boolean) to service_role;

-- Edit-only tickets and tasks: as 0036, plus made folders still in the old layout.
create or replace function public.mega_job_todo(with_dry boolean default false)
returns table (ticket_id uuid, task_id uuid)
language sql stable security definer set search_path = public as $$
  select t.id, null::uuid
    from tickets t
    left join job_storage js on js.ticket_id = t.id
   where t.shoot_id is null and t.part in ('edit', 'design') and not t.is_test
     and (js.locked_until is null or js.locked_until < now())
     and ((t.status in ('open', 'grabbed', 'in_progress')
           and (t.due is null or t.due >= public.central_today() - 7)
           and (js.id is null or js.status = 'queued' or (with_dry and js.status = 'dry-run')
                or (js.status = 'error' and js.tries < 5 and js.updated_at < now() - interval '1 hour')))
          or (t.status <> 'cancelled' and js.status = 'made' and js.layout < 2 and js.folder_handle is not null))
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

create or replace function public.mega_sort_job_claim(lim int default 8, with_dry boolean default false)
returns table (id uuid, type text, day date, label text, client text, client_kind text, status text,
               folder_handle text, final_handle text, relayout boolean)
language plpgsql security definer set search_path = public as $$
begin
  insert into job_storage (ticket_id, task_id, status, locked_until)
  select m.ticket_id, m.task_id, 'queued', now() + interval '10 minutes'
    from (select * from public.mega_job_todo(with_dry) limit least(greatest(coalesce(lim, 8), 1), 25)) m
  on conflict do nothing;
  update job_storage js set locked_until = now() + interval '10 minutes'
    from public.mega_job_todo(with_dry) m
   where (js.ticket_id = m.ticket_id or js.task_id = m.task_id) and (js.locked_until is null or js.locked_until < now());
  return query
    select js.id,
           case when js.task_id is not null then 'task' else 'edit' end,
           coalesce(t.due, k.due, (coalesce(t.created_at, k.created_at) at time zone 'America/Chicago')::date),
           coalesce(nullif(trim(case when js.task_id is not null then k.title
                     else regexp_replace(t.title, '\s[–-]\s*edit$', '', 'i') end), ''), 'Job'),
           case when js.task_id is not null then null
                else coalesce(js.client_override, nullif(trim(c.name), '')) end,
           case when js.task_id is not null then null
                when js.client_override is not null
                  then coalesce((select public.client_kind(x.id) from clients x where x.name = js.client_override limit 1), 'retainer')
                when c.id is null then null
                else public.client_kind(c.id) end,
           js.status, js.folder_handle, js.final_handle,
           (js.status = 'made' and js.layout < 2)
      from job_storage js
      left join tickets t on t.id = js.ticket_id
      left join clients c on c.id = t.client_id
      left join crew_tasks k on k.id = js.task_id
     where js.locked_until > now() and (js.status in ('queued', 'dry-run', 'error') or (js.status = 'made' and js.layout < 2))
     order by 3, 1
     limit least(greatest(coalesce(lim, 8), 1), 25);
end;
$$;
revoke execute on function public.mega_sort_job_claim(int, boolean) from public, anon, authenticated;
grant execute on function public.mega_sort_job_claim(int, boolean) to service_role;

-- Renames and moves waiting. For a move: the job's day and the target client's kind, so the
-- worker can build the full new path.
create or replace function public.mega_sort_ops()
returns table (store text, ref uuid, folder_handle text, rename_to text, move_to text, day date, move_kind text, type text)
language sql stable security definer set search_path = public as $$
  (select 'shoot', st.shoot_id, st.folder_handle, st.rename_to, st.move_to, sh.day,
          case when st.move_to is null then null
               else coalesce((select public.client_kind(x.id) from clients x where x.name = st.move_to limit 1), 'retainer') end,
          'shoot'
     from shoot_storage st join shoots sh on sh.id = st.shoot_id
    where (st.rename_to is not null or st.move_to is not null) and st.folder_handle is not null and st.status = 'made'
    order by st.updated_at limit 25)
  union all
  (select 'job', js.id, js.folder_handle, js.rename_to, js.move_to,
          coalesce(t.due, k.due, (coalesce(t.created_at, k.created_at) at time zone 'America/Chicago')::date),
          case when js.move_to is null then null
               else coalesce((select public.client_kind(x.id) from clients x where x.name = js.move_to limit 1), 'retainer') end,
          case when js.task_id is not null then 'task' else 'edit' end
     from job_storage js left join tickets t on t.id = js.ticket_id left join crew_tasks k on k.id = js.task_id
    where (js.rename_to is not null or js.move_to is not null) and js.folder_handle is not null and js.status = 'made'
    order by js.updated_at limit 25);
$$;
revoke execute on function public.mega_sort_ops() from public, anon, authenticated;
grant execute on function public.mega_sort_ops() to service_role;

-- The worker's first call: how much is waiting. 0 = exit at once (no MEGA login).
create or replace function public.mega_pending(with_dry boolean default false)
returns int
language sql stable security definer set search_path = public as $$
  select ((select count(*) from public.mega_todo(with_dry))
        + (select count(*) from public.mega_job_todo(with_dry))
        + (select count(*) from public.mega_sort_ops()))::int;
$$;
revoke execute on function public.mega_pending(boolean) from public, anon, authenticated;
grant execute on function public.mega_pending(boolean) to service_role;

-- The 5-minute sync's step: dispatch the worker when there is work, at most every 10 minutes
-- (each dispatch is a GitHub Actions run). Owner buttons dispatch at once.
create or replace function public.mega_kick()
returns int
language plpgsql security definer set search_path = public as $$
declare
  n int;
  last timestamptz := (select nullif(value, '')::timestamptz from app_config where key = 'mega_last_kick');
  hourly boolean := last is null or last < now() - interval '1 hour';
begin
  n := public.mega_pending(hourly);
  if n > 0 and (last is null or last < now() - interval '10 minutes') then
    insert into app_config (key, value, updated_at) values ('mega_last_kick', now()::text, now())
    on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at;
    perform public.call_crewhub_function('mega-folders');
  end if;
  return n;
end;
$$;
revoke execute on function public.mega_kick() from public, anon, authenticated;
grant execute on function public.mega_kick() to service_role;

-- ---------------------------------------------------------------- run log

create table if not exists public.mega_runs (
  id          bigint generated always as identity primary key,
  started_at  timestamptz not null default now(),
  ok          boolean not null,
  login_ms    int,
  total_ms    int,
  mem_mb      int,
  nodes       int,
  message     text check (message is null or length(message) <= 500),
  trigger     text check (trigger is null or length(trigger) <= 40)
);
create index if not exists mega_runs_started_idx on public.mega_runs (started_at desc);
alter table public.mega_runs enable row level security;
revoke all on public.mega_runs from anon, authenticated;
drop policy if exists mega_runs_owner_read on public.mega_runs;
create policy mega_runs_owner_read on public.mega_runs for select to authenticated using (public.is_owner());
grant select on public.mega_runs to authenticated;
grant all on public.mega_runs to service_role;

-- ---------------------------------------------------------------- reads

-- One row per ticket the caller may see the folder of (crew: their OWN tickets only).
-- Adds the Raw and Delivery links, slot (which Delivery folder fits) and delivered_at.
create or replace function public.ticket_links(ids uuid[])
returns table (ticket_id uuid, folder_url text, raw_url text, delivery_url text, photos_url text, short_url text,
               long_url text, graphics_url text, edits_url text, final_url text, folder_name text,
               status text, error text, store text, ref uuid, uploaded_at timestamptz, delivered_at timestamptz, slot text)
language sql stable security definer set search_path = public as $$
  with me as (select public.my_person_id() as pid, public.is_lead() as lead)
  select t.id,
         case when s.status = 'made' then s.folder_url end,
         case when s.status = 'made' then s.raw_url end,
         case when s.status = 'made' then s.delivery_url end,
         case when s.status = 'made' then s.photos_url end,
         case when s.status = 'made' then s.short_url end,
         case when s.status = 'made' then s.long_url end,
         case when s.status = 'made' then s.graphics_url end,
         case when s.status = 'made' then s.edits_url end,
         case when me.lead then s.final_url end,
         case when me.lead then s.folder_name end,
         case when me.lead then s.status end,
         case when me.lead then s.error end,
         case when me.lead then s.store end,
         case when me.lead then s.ref end,
         t.uploaded_at, t.delivered_at,
         public.delivery_slot(t.part, t.kind, t.title)
    from tickets t
    cross join me
    cross join lateral (
      select 'shoot'::text as store, st.shoot_id as ref, st.status, st.folder_url, st.raw_url, st.delivery_url, st.photos_url,
             st.short_url, st.long_url, st.graphics_url, st.edits_url, st.final_url, st.folder_name, st.error
        from shoot_storage st where t.shoot_id is not null and st.shoot_id = t.shoot_id
      union all
      select 'job', js.id, js.status, js.folder_url, js.raw_url, js.delivery_url, js.photos_url,
             js.short_url, js.long_url, js.graphics_url, js.edits_url, js.final_url, js.folder_name, js.error
        from job_storage js where t.shoot_id is null and js.ticket_id = t.id
    ) s
   where me.pid is not null and t.id = any (coalesce(ids, '{}'))
     and (me.lead or t.person_id = me.pid)
   limit 500;
$$;
revoke execute on function public.ticket_links(ids uuid[]) from public, anon;
grant execute on function public.ticket_links(ids uuid[]) to authenticated, service_role;

-- Shoot page: as 0036, plus the Raw and Delivery links (lead, and crew on the shoot).
create or replace function public.shoot_folder(shoot uuid)
returns jsonb
language sql stable security definer set search_path = public as $$
  select case
    when public.my_person_id() is null then null
    when public.is_lead() then
      coalesce((select jsonb_build_object(
                  'status', st.status, 'error', st.error, 'made_at', st.made_at, 'folder_name', st.folder_name,
                  'folder_url', st.folder_url, 'edits_url', st.edits_url, 'final_url', st.final_url, 'final_shared', st.final_shared,
                  'raw_url', st.raw_url, 'delivery_url', st.delivery_url, 'layout', st.layout,
                  'lead', true, 'rename_to', st.rename_to, 'move_to', st.move_to)
                  from shoot_storage st where st.shoot_id = shoot),
               jsonb_build_object('status', null, 'lead', true))
    when public.holds_shoot(shoot) then
      (select jsonb_build_object(
                'folder_url', case when st.status = 'made' then st.folder_url end,
                'edits_url', case when st.status = 'made' then st.edits_url end,
                'raw_url', case when st.status = 'made' then st.raw_url end,
                'delivery_url', case when st.status = 'made' then st.delivery_url end,
                'final_url', case when st.status = 'made' and st.final_shared then st.final_url end,
                'uploaded_at', (select max(t.uploaded_at) from tickets t
                                 where t.shoot_id = shoot and t.part = 'shoot' and t.person_id = public.my_person_id()),
                'lead', false)
         from shoot_storage st where st.shoot_id = shoot)
  end;
$$;
revoke execute on function public.shoot_folder(uuid) from public, anon;
grant execute on function public.shoot_folder(uuid) to authenticated, service_role;

-- Crew Home's Upload footage button opens Raw (the job folder until it has been re-sorted).
create or replace function public.my_footage_folders()
returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_object_agg(st.shoot_id, coalesce(st.raw_url, st.folder_url)), '{}'::jsonb)
    from shoot_storage st
    join shoots sh on sh.id = st.shoot_id
   where public.my_person_id() is not null
     and st.status = 'made' and st.folder_url is not null
     and sh.day between public.central_today() - 2 and public.central_today() + 1
     and exists (select 1 from tickets t where t.shoot_id = sh.id and t.person_id = public.my_person_id()
                    and t.status <> 'cancelled');
$$;
revoke execute on function public.my_footage_folders() from public, anon;
grant execute on function public.my_footage_folders() to authenticated, service_role;

-- ---------------------------------------------------------------- Delivered (edit tickets)

-- The holder (or owner / partner for people they see) says the finished work is in Delivery.
-- Edit / design tickets only. Sets delivered_at once, fills the edit's review link with the
-- Delivery link (Not started / In progress → In review, like Send for review), and tells
-- Zuhayr (and the partner for crew edits) with the link. Returns the link.
create or replace function public.mark_delivered(ticket uuid)
returns text
language plpgsql security definer set search_path = public as $$
declare
  me uuid := public.my_person_id();
  t tickets%rowtype;
  l text;
  e edits%rowtype;
  o record;
begin
  if me is null then raise exception 'NOT_INVITED' using errcode = 'P0001'; end if;
  select * into t from tickets where id = ticket for update;
  if not found or not (t.person_id = me or public.is_owner() or public.partner_sees_person(t.person_id)) then
    raise exception 'NOT_YOURS' using errcode = 'P0001';
  end if;
  if t.part = 'shoot' then raise exception 'NOT_EDIT' using errcode = 'P0001'; end if;
  select coalesce(case public.delivery_slot(t.part, t.kind, t.title)
                    when 'photos' then s.photos_url when 'short' then s.short_url
                    when 'long' then s.long_url when 'graphics' then s.graphics_url end,
                  s.delivery_url, s.edits_url, s.folder_url)
    into l
    from (select st.status, st.photos_url, st.short_url, st.long_url, st.graphics_url, st.delivery_url, st.edits_url, st.folder_url
            from shoot_storage st where t.shoot_id is not null and st.shoot_id = t.shoot_id
          union all
          select js.status, js.photos_url, js.short_url, js.long_url, js.graphics_url, js.delivery_url, js.edits_url, js.folder_url
            from job_storage js where t.shoot_id is null and js.ticket_id = t.id) s
   where s.status = 'made'
   limit 1;
  if l is null then raise exception 'NO_FOLDER' using errcode = 'P0001'; end if;
  if t.delivered_at is null then
    update tickets set delivered_at = now() where id = t.id;
    update tickets set status = 'in_progress' where id = t.id and status = 'grabbed';
    -- Fill the edit: the Delivery link is the review link (same steps as edit_send_for_review,
    -- without its notification: one message below instead of two).
    for e in select * from edits where ticket_id = t.id and status in ('Not started', 'In progress') loop
      perform set_config('crewhub.edit_rpc', 'on', true);
      update edits set status = 'In review', review_link = l, changes_requested = false where id = e.id;
      perform set_config('crewhub.edit_rpc', '', true);
      insert into edit_reviews (edit_id, by_id, decision, link) values (e.id, me, 'sent', l);
    end loop;
    for o in
      select p.id from people p
       where p.active and p.id <> me
         and (p.role = 'owner' or (p.role = 'partner' and t.person_id is not null
                                   and exists (select 1 from people x where x.id = t.person_id and x.role <> 'owner')))
    loop
      perform public.notify(o.id, 'delivered', 'Delivered: ' || regexp_replace(t.title, '\s[–-]\s*edit$', '', 'i'),
        coalesce(public.first_name(t.person_id), 'Someone') || ': ' || l, '?tab=edits&section=review', 'delivered:' || t.id);
    end loop;
  end if;
  return l;
end;
$$;
revoke execute on function public.mark_delivered(uuid) from public, anon;
grant execute on function public.mark_delivered(uuid) to authenticated;

-- ---------------------------------------------------------------- Clients screen (owner)

insert into public.modules (key, label, enabled, roles, sort, config)
values ('clients', 'Clients', true, '{owner}', 96, '{"group":"Office","built":"0037"}')
on conflict (key) do nothing;
