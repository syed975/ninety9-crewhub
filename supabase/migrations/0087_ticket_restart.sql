-- 0087_ticket_restart.sql — Zuhayr 12/24: clean up the tickets and start over, recording and
-- editing as two separate rows (handoff "KEEP Slate ticket restart", brain Handoffs/).
--
--   * tickets.archived_at: set = off every board. Never a delete. is_current() is false for an
--     archived ticket, so every board that uses it drops it; listTickets() and tm_list() skip them.
--     Status is kept for done tickets (hours and pay still point at them).
--   * tickets_archive_20261224: a copy of every ticket row taken by restart_tickets() before it
--     archives anything. This is the undo (see restart_tickets_undo()). Owner reads it; nobody else.
--   * restart_tickets('restart-2026-12-24'): copies, then archives every ticket. Open / taken ones
--     become cancelled too. Run once on prod from the SQL editor after the 0087 functions are live,
--     so the Notion sync rebuilds tickets only for booked shoots dated today or later (mapping.ts).
--   * archive_finished_tickets(), daily: cancelled tickets after 1 day (keeps the 24 h Undo on the
--     Tickets screen), done edits 7 days after done, shoot parts 7 days after the shoot day.
-- No money in any of it. Safe to run twice. supabase/tests/rls.sql section 87 must print RLS OK.

alter table public.tickets add column if not exists archived_at timestamptz;
create index if not exists tickets_live_idx on public.tickets (status) where archived_at is null;

-- ---------------------------------------------------------------- is_current (0016) + archived

create or replace function public.is_current(t public.tickets) returns boolean
language sql stable security invoker set search_path = public as $$
  select case
    when t.archived_at is not null then false
    when t.status <> 'open' then true
    when exists (select 1 from tickets s where s.group_id = t.group_id and s.status = 'open' and s.part = 'shoot')
      -- every open shoot part must have a day, today or later (an undated shoot is not current)
      then not exists (select 1 from tickets s
                        where s.group_id = t.group_id and s.status = 'open' and s.part = 'shoot'
                          and (s.day is null or s.day < public.central_today()))
    else not exists (select 1 from tickets e
                      where e.group_id = t.group_id and e.status = 'open'
                        and e.due is not null and e.due < public.central_today())
  end;
$$;
revoke execute on function public.is_current(public.tickets) from public, anon;
grant execute on function public.is_current(public.tickets) to authenticated, service_role;

-- ---------------------------------------------------------------- the backup (the undo)

create table if not exists public.tickets_archive_20261224 (like public.tickets including defaults);
alter table public.tickets_archive_20261224 add column if not exists copied_at timestamptz not null default now();
create unique index if not exists tickets_archive_20261224_id on public.tickets_archive_20261224 (id);
alter table public.tickets_archive_20261224 enable row level security;
drop policy if exists tickets_archive_owner_read on public.tickets_archive_20261224;
create policy tickets_archive_owner_read on public.tickets_archive_20261224 for select to authenticated
  using ((select public.is_owner()));
revoke all on public.tickets_archive_20261224 from anon;
revoke insert, update, delete on public.tickets_archive_20261224 from authenticated;
grant select on public.tickets_archive_20261224 to authenticated; -- RLS above: owner rows only

-- ---------------------------------------------------------------- restart_tickets (one time)

-- Server only (SQL editor / service role). The confirm word stops a stray call.
-- Returns { copied, archived }. Running it again copies nothing new and archives what's new since.
create or replace function public.restart_tickets(confirm text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare n_copied int; n_archived int;
begin
  if confirm is distinct from 'restart-2026-12-24' then raise exception 'restart_tickets: wrong confirm word'; end if;
  insert into tickets_archive_20261224 select t.*, now() from tickets t on conflict (id) do nothing;
  get diagnostics n_copied = row_count;
  update tickets
     set status = case when status in ('done', 'cancelled') then status else 'cancelled' end,
         archived_at = now()
   where archived_at is null;
  get diagnostics n_archived = row_count;
  return jsonb_build_object('copied', n_copied, 'archived', n_archived);
end;
$$;
revoke execute on function public.restart_tickets(text) from public, anon, authenticated;
grant execute on function public.restart_tickets(text) to service_role;

-- Undo: every ticket the restart archived gets its old status back and comes off the archive.
-- Tickets the sync made after the restart stay; cancel those by hand if both are kept.
create or replace function public.restart_tickets_undo(confirm text) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if confirm is distinct from 'undo-2026-12-24' then raise exception 'restart_tickets_undo: wrong confirm word'; end if;
  update tickets t set status = a.status, archived_at = a.archived_at
    from tickets_archive_20261224 a
   where a.id = t.id and t.archived_at is not null;
  get diagnostics n = row_count;
  return n;
end;
$$;
revoke execute on function public.restart_tickets_undo(text) from public, anon, authenticated;
grant execute on function public.restart_tickets_undo(text) to service_role;

-- ---------------------------------------------------------------- daily archive

create or replace function public.archive_finished_tickets() returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update tickets set archived_at = now()
   where archived_at is null
     and ((status = 'cancelled' and updated_at < now() - interval '1 day')
       or (part <> 'shoot' and status = 'done' and coalesce(delivered_at, updated_at) < now() - interval '7 days')
       or (part = 'shoot' and day is not null and day < public.central_today() - 7));
  get diagnostics n = row_count;
  return n;
end;
$$;
revoke execute on function public.archive_finished_tickets() from public, anon, authenticated;
grant execute on function public.archive_finished_tickets() to service_role;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'crewhub-archive-tickets') then perform cron.unschedule('crewhub-archive-tickets'); end if;
  perform cron.schedule('crewhub-archive-tickets', '20 9 * * *', 'select public.archive_finished_tickets()'); -- 3:20 AM Central
end;
$$;

-- ---------------------------------------------------------------- tm_list (0074) without archived rows


-- Every ticket from 30 days back to 400 days ahead (and undated ones from the last 60 days), one row
-- per part, with its shoot's facts, holder and color, the Notion write state and the Undo window.
-- No money in it. Crew and signed-out: null.
create or replace function public.tm_list(from_day date default null, to_day date default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  d0 date := coalesce(from_day, public.central_today() - 30);
  d1 date := coalesce(to_day, public.central_today() + 400);
begin
  if not public.is_lead() then return null; end if;
  return coalesce((
    select jsonb_agg(r.j order by r.d nulls last, r.st nulls last, r.c)
      from (
        select coalesce(s.day, t.day, t.due) as d, public.shoot_start_at(coalesce(s.day, t.day), coalesce(s.start_time, t.start_time)) as st, t.created_at as c,
          jsonb_build_object(
            'id', t.id, 'group_id', t.group_id, 'shoot_id', t.shoot_id, 'part', t.part, 'status', t.status,
            'title', case when t.part = 'shoot' then coalesce(s.title, t.title) else t.title end,
            'job', coalesce(s.title, regexp_replace(t.title, ' [–-] edit$', '')),
            'kind', coalesce(s.kind, t.kind), 'part_kind', t.kind, 'client', cl.name,
            'day', coalesce(s.day, t.day), 'due', t.due, 'start_time', coalesce(s.start_time, t.start_time),
            'end_time', coalesce(s.end_time, t.end_time), 'place', coalesce(s.place, t.place), 'call_time', s.call_time,
            'hours', coalesce(nullif(s.est_hours, 0), t.est_hours), 'note', coalesce(t.note, s.notes_for_crew),
            'person', case when p.id is null then null else jsonb_build_object('id', p.id, 'name', p.name, 'color', p.color) end,
            'shoot_status', s.status, 'spots', s.spots, 'live_spots', case when s.id is null then null else public.tm_live_spots(s.id) end,
            'notion', s.notion_id is not null, 'posted', t.slack_ts is not null, 'created_at', t.created_at,
            'write', (select jsonb_build_object('status', w.status, 'error', w.error, 'at', w.created_at) from shoot_writes w
                       where w.shoot_id = s.id order by w.created_at desc limit 1),
            'removal', case when t.status = 'cancelled' then (
                select jsonb_build_object('id', x.id, 'reason', x.reason, 'at', x.removed_at) from ticket_removals x
                 where x.ticket_ids @> array[t.id] and x.undone_at is null and x.removed_at > now() - interval '24 hours'
                 order by x.removed_at desc limit 1) end
          ) as j
          from tickets t
          left join shoots s on s.id = t.shoot_id
          left join clients cl on cl.id = coalesce(t.client_id, s.client_id)
          left join people p on p.id = t.person_id
         where not coalesce(t.is_test, false) and t.archived_at is null
           and (coalesce(s.day, t.day, t.due) between d0 and d1
                or (coalesce(s.day, t.day, t.due) is null and t.created_at > now() - interval '60 days'))
         order by coalesce(s.day, t.day, t.due) nulls last
         limit 1500) r), '[]'::jsonb);
end;
$$;
revoke execute on function public.tm_list(date, date) from public, anon;
grant execute on function public.tm_list(date, date) to authenticated, service_role;
