-- 0074_ticket_manager.sql — F62: Zuhayr's Tickets screen (manage, edit, assign, remove, make tickets).
--
-- Zuhayr 12/14: one place to remove tickets, edit them, and turn what the sales desk, agents and the
-- chat scan found into real tickets.
--
-- Data rule: tickets for Notion-backed shoots are re-planned from the Notion Shoots page on every sync
-- (mapping.ts planTickets). So every change made here is ALSO written back to the Notion Shoot (Title,
-- Date, Location, Hours, Type, Crew, Editor, Stage) through shoot_writes, a queue the sales-desk
-- function works through (kicked at once by sales_desk_kick(), and the 5-minute sync as backup).
-- While a shoot has a write waiting, the sync leaves that page alone (sync.ts), so it can't undo the
-- change. A shoot made here (Make ticket / New ticket) gets its Notion Shoots page the same way.
--
-- New columns:
--   shoots.spots          manual crew-spot count (1-4). null = the old rule (one spot per Notion crew name).
--                         planTickets fills exactly this many shoot parts (Elevation: 1).
--   shoots.client_locked  Zuhayr picked the client here: the sync keeps it instead of reading the title.
--   tickets.slack_old_*   Repost: the old #tickets post, deleted once the new one is up.
--   booking_proposals.dismiss_reason, sales_finalizations.ticket_shoot_id / dismissed_at / dismiss_reason.
-- New tables (owner read, writes only through the functions below or the server):
--   shoot_writes     the Notion write-back queue.
--   ticket_removals  what Remove changed, so Undo (24 h) puts it back. Rows are never deleted:
--                    a removed ticket is status cancelled; hours and pay history stay.
-- Functions (owner; tm_list also the partner, read only; crew nothing):
--   tm_list, tm_inbox, tm_save, tm_assign, tm_unassign, tm_remove, tm_undo, tm_repost, tm_dismiss.
-- Service only: shoot_writes_claim.
-- Safe to run twice. Staging first; supabase/tests/rls.sql (section 74) must print RLS OK.

-- ---------------------------------------------------------------- columns

alter table public.shoots add column if not exists spots int;
alter table public.shoots drop constraint if exists shoots_spots_check;
alter table public.shoots add constraint shoots_spots_check check (spots is null or spots between 1 and 4);
alter table public.shoots add column if not exists client_locked boolean not null default false;

alter table public.tickets add column if not exists slack_old_channel text;
alter table public.tickets add column if not exists slack_old_ts text;

alter table public.booking_proposals add column if not exists dismiss_reason text check (dismiss_reason is null or length(dismiss_reason) <= 200);

alter table public.sales_finalizations add column if not exists ticket_shoot_id uuid references public.shoots (id) on delete set null;
alter table public.sales_finalizations add column if not exists dismissed_at timestamptz;
alter table public.sales_finalizations add column if not exists dismiss_reason text check (dismiss_reason is null or length(dismiss_reason) <= 200);

-- ---------------------------------------------------------------- shoot_writes (Notion write-back queue)

create table if not exists public.shoot_writes (
  id         uuid primary key default gen_random_uuid(),
  shoot_id   uuid not null references public.shoots (id) on delete cascade,
  status     text not null default 'queued' check (status in ('queued', 'working', 'done', 'error')),
  tries      int not null default 0,
  locked_at  timestamptz,
  error      text check (error is null or length(error) <= 500),
  created_by uuid references public.people (id) on delete set null default public.my_person_id(),
  created_at timestamptz not null default now(),
  done_at    timestamptz
);
-- One waiting write per shoot: the server writes the shoot as it is when it runs, so one is enough.
create unique index if not exists shoot_writes_one_queued on public.shoot_writes (shoot_id) where status = 'queued';
create index if not exists shoot_writes_open_idx on public.shoot_writes (created_at) where status in ('queued', 'working');

-- ---------------------------------------------------------------- ticket_removals (Undo for 24 h)

create table if not exists public.ticket_removals (
  id          uuid primary key default gen_random_uuid(),
  ticket_ids  uuid[] not null,
  tickets     jsonb not null default '[]',  -- each ticket before: id, status, person_id, grabbed_at, assigned_by, assigned_at, shoot_id
  shoots      jsonb not null default '[]',  -- each shoot before: id, status, spots
  edits       jsonb not null default '[]',  -- "Not started" edit rows taken away with the tickets
  detached    jsonb not null default '[]',  -- edit parts taken off a cancelled shoot: id, shoot_id
  reason      text check (reason is null or length(reason) <= 200),
  removed_by  uuid references public.people (id) on delete set null default public.my_person_id(),
  removed_at  timestamptz not null default now(),
  undone_at   timestamptz
);
create index if not exists ticket_removals_at_idx on public.ticket_removals (removed_at desc);

-- ---------------------------------------------------------------- RLS: owner reads, nobody writes from the app

do $$
declare t text;
begin
  foreach t in array array['shoot_writes', 'ticket_removals'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
    execute format('drop policy if exists %I on public.%I', t || '_owner_read', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_owner())', t || '_owner_read', t);
  end loop;
end $$;

drop trigger if exists audit_ticket_removals on public.ticket_removals;
create trigger audit_ticket_removals after insert or update on public.ticket_removals
  for each row execute function public.audit_row();

-- ---------------------------------------------------------------- helpers

-- Queue a Notion write for this shoot (if it isn't a test shoot) and kick the sales-desk function.
create or replace function public.tm_queue_write(shoot uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if shoot is null then return; end if;
  insert into shoot_writes (shoot_id) values (shoot)
  on conflict (shoot_id) where status = 'queued' do nothing;
  perform public.sales_desk_kick();
end;
$$;
revoke execute on function public.tm_queue_write(uuid) from public, anon, authenticated;
grant execute on function public.tm_queue_write(uuid) to service_role;

-- Client row for a typed name: an existing one (any case), else a new one. null for an empty name.
create or replace function public.tm_client(name text) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  n text := left(nullif(trim(coalesce(name, '')), ''), 120);
  cid uuid;
begin
  if n is null then return null; end if;
  select c.id into cid from clients c where lower(c.name) = lower(n) order by c.created_at limit 1;
  if cid is null then insert into clients (name) values (n) returning id into cid; end if;
  return cid;
end;
$$;
revoke execute on function public.tm_client(text) from public, anon, authenticated;
grant execute on function public.tm_client(text) to service_role;

-- Shoot parts on a shoot that still count (not cancelled).
create or replace function public.tm_live_spots(shoot uuid) returns int
language sql stable security definer set search_path = public as $$
  select count(*)::int from tickets t where t.shoot_id = shoot and t.part = 'shoot' and t.status <> 'cancelled';
$$;
revoke execute on function public.tm_live_spots(uuid) from public, anon, authenticated;
grant execute on function public.tm_live_spots(uuid) to service_role;

-- Fill or trim a shoot's open spots to match spots. Never takes a spot from someone who holds it.
create or replace function public.tm_fit_spots(shoot uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  s shoots%rowtype;
  live int;
  g uuid;
  c uuid;
begin
  select * into s from shoots x where x.id = shoot;
  if not found or s.spots is null or s.status in ('cancelled', 'done') or coalesce(s.kind, '') ~* '^edit' then return; end if;
  live := public.tm_live_spots(shoot);
  if live < s.spots then
    select t.group_id, t.client_id into g, c from tickets t where t.shoot_id = shoot order by t.created_at limit 1;
    insert into tickets (group_id, shoot_id, client_id, part, kind, title, note, day, start_time, end_time, place, est_hours, status)
    select coalesce(g, gen_random_uuid()), s.id, coalesce(c, s.client_id), 'shoot', s.kind, s.title, s.notes_for_crew, s.day, s.start_time,
           s.end_time, s.place, coalesce(s.est_hours, 0), 'open'
      from generate_series(1, s.spots - live);
  elsif live > s.spots then
    update tickets set status = 'cancelled'
     where id in (select t.id from tickets t where t.shoot_id = shoot and t.part = 'shoot' and t.status = 'open' and t.person_id is null
                   order by t.created_at desc limit live - s.spots);
  end if;
end;
$$;
revoke execute on function public.tm_fit_spots(uuid) from public, anon, authenticated;
grant execute on function public.tm_fit_spots(uuid) to service_role;

-- ---------------------------------------------------------------- tm_list (owner + partner, read only)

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
         where not coalesce(t.is_test, false)
           and (coalesce(s.day, t.day, t.due) between d0 and d1
                or (coalesce(s.day, t.day, t.due) is null and t.created_at > now() - interval '60 days'))
         order by coalesce(s.day, t.day, t.due) nulls last
         limit 1500) r), '[]'::jsonb);
end;
$$;
revoke execute on function public.tm_list(date, date) from public, anon;
grant execute on function public.tm_list(date, date) to authenticated, service_role;

-- ---------------------------------------------------------------- tm_inbox (owner): what isn't a ticket yet

-- Open booking proposals (texts / WhatsApp / Gmail / Thumbtack / IG / Slack scan, drops, agent
-- booking envelopes, Deal Desk wins) and Finalize wins that never made a shoot. No prices.
-- Past dates only for edits; dates more than 11 months out carry check_year.
create or replace function public.tm_inbox()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  today date := public.central_today();
begin
  if not public.is_owner() then return '[]'::jsonb; end if;
  return coalesce((
    select jsonb_agg(x.j order by x.d nulls first, x.c)
      from (
        select p.day as d, p.created_at as c, jsonb_build_object(
                 'from', 'proposal', 'id', p.id, 'source', p.source, 'type', coalesce(p.kind_of, 'shoot'), 'client', p.client,
                 'day', p.day, 'start_time', p.start_time, 'place', p.place, 'kind', p.kind, 'who', p.who, 'quote', p.quote,
                 'app', case p.source when 'Messages' then coalesce(nullif(split_part(p.source_id, ':', 1), p.source_id), 'Texts')
                                      when 'Agent' then coalesce(p.who, 'Agent') else p.source end,
                 'confidence', p.confidence, 'person_id', p.person_id, 'created_at', p.created_at,
                 'cadence', p.cadence, 'weekday', p.weekday, 'deliverables', p.deliverables, 'meet_with', p.meet_with,
                 'minutes', p.minutes, 'link', p.link,
                 'check_year', p.day is not null and p.day > today + interval '11 months',
                 'past', p.day is not null and p.day < today) as j
          from booking_proposals p
         where p.status = 'open' and (p.day is null or p.day >= today or p.kind_of = 'edit')
        union all
        select f.day, f.created_at, jsonb_build_object(
                 'from', 'win', 'id', f.id, 'source', 'Deal Desk', 'type', 'shoot', 'client', f.business,
                 'day', f.day, 'start_time', f.start_time, 'place', f.place, 'kind', f.service, 'hours', f.hours,
                 'quote', f.error, 'app', 'Finalize', 'created_at', f.created_at, 'crew', to_jsonb(f.crew),
                 'check_year', f.day > today + interval '11 months', 'past', f.day < today)
          from sales_finalizations f
         where f.status = 'error' and f.shoot_notion_id is null and f.ticket_shoot_id is null and f.dismissed_at is null
           and f.cancel_at is null and f.day >= today) x), '[]'::jsonb);
end;
$$;
revoke execute on function public.tm_inbox() from public, anon;
grant execute on function public.tm_inbox() to authenticated, service_role;

-- ---------------------------------------------------------------- tm_save (owner): create or edit a job

-- p: { group_id (null = new), kind (Notion Type: Photo, Video, Photo + Video, Edit only...), title, client,
--      day, start_time ("2 PM"), end_time, place, call_time, hours, note, spots (1-4), due (editor due),
--      crew [person ids, new jobs only], source: { from: "proposal"|"win", id } }
-- New: a shoot + its shoot spots (+ an edit part when the Type has Photo or Video; Type "Edit only" →
-- an edit part, no shoot spots), the crew assigned in order, the source marked done, and the Notion
-- Shoots page queued. Edit: the shoot and every live part of the job, spots filled or trimmed, Notion
-- queued. Returns { group_id, shoot_id, kept }: kept = held spots left over when spots went down.
create or replace function public.tm_save(p jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  g uuid := nullif(p ->> 'group_id', '')::uuid;
  v_kind text := left(nullif(trim(coalesce(p ->> 'kind', '')), ''), 60);
  v_edit_only boolean := coalesce(v_kind, '') ~* '^edit';
  v_client text := left(nullif(trim(coalesce(p ->> 'client', '')), ''), 120);
  v_title text := left(nullif(trim(coalesce(p ->> 'title', '')), ''), 200);
  d date;
  v_due date;
  v_st text := left(nullif(trim(coalesce(p ->> 'start_time', '')), ''), 20);
  v_et text := left(nullif(trim(coalesce(p ->> 'end_time', '')), ''), 20);
  v_place text := left(nullif(trim(coalesce(p ->> 'place', '')), ''), 300);
  v_call text := left(nullif(trim(coalesce(p ->> 'call_time', '')), ''), 20);
  v_note text := left(nullif(trim(coalesce(p ->> 'note', '')), ''), 2000);
  v_hrs numeric;
  v_spots int;
  v_cid uuid;
  v_sid uuid;
  s shoots%rowtype;
  v_ids uuid[];
  v_crew uuid[];
  i int;
  v_src text := p -> 'source' ->> 'from';
  v_srcid uuid := nullif(p -> 'source' ->> 'id', '')::uuid;
  v_kept int := 0;
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  begin
    d := nullif(p ->> 'day', '')::date;
    v_due := nullif(p ->> 'due', '')::date;
    v_hrs := coalesce(nullif(p ->> 'hours', '')::numeric, 0);
    v_spots := coalesce(nullif(p ->> 'spots', '')::int, 1);
  exception when others then raise exception 'BAD_INPUT' using errcode = 'P0001';
  end;
  if v_hrs < 0 or v_hrs > 24 then raise exception 'BAD_HOURS' using errcode = 'P0001'; end if;
  if v_spots < 1 or v_spots > 4 then raise exception 'BAD_SPOTS' using errcode = 'P0001'; end if;
  v_cid := public.tm_client(v_client);

  if g is null then
    -- ---------------------------------------------------- new job
    if d is null and not v_edit_only then raise exception 'NO_DATE' using errcode = 'P0001'; end if;
    if d is not null and d < public.central_today() and not v_edit_only then raise exception 'PAST_DATE' using errcode = 'P0001'; end if;
    if v_title is null then v_title := coalesce(v_client, 'New job') || ' – ' || lower(coalesce(v_kind, 'shoot')); end if;
    v_crew := array(select x::uuid from jsonb_array_elements_text(coalesce(p -> 'crew', '[]'::jsonb)) x limit 4);
    if exists (select 1 from unnest(v_crew) c where not exists (select 1 from people x where x.id = c and x.active)) then
      raise exception 'NO_PERSON' using errcode = 'P0001';
    end if;
    -- The source must still be waiting (a second tap or another device can't make it twice).
    if v_src = 'proposal' and not exists (select 1 from booking_proposals b where b.id = v_srcid and b.status = 'open') then
      raise exception 'NOT_FOUND' using errcode = 'P0001';
    elsif v_src = 'win' and not exists (select 1 from sales_finalizations f where f.id = v_srcid and f.ticket_shoot_id is null and f.dismissed_at is null) then
      raise exception 'NOT_FOUND' using errcode = 'P0001';
    end if;
    g := gen_random_uuid();
    insert into shoots (title, kind, day, start_time, end_time, place, call_time, est_hours, notes_for_crew, status, client_id,
                        client_locked, spots, notion_crew, crew_ids)
    values (v_title, v_kind, d, v_st, v_et, v_place, v_call, v_hrs, v_note, 'scheduled', v_cid, v_cid is not null,
            case when v_edit_only then null else v_spots end, '{}', '{}')
    returning id into v_sid;
    if not v_edit_only then
      with ins as (
        insert into tickets (group_id, shoot_id, client_id, part, kind, title, note, day, start_time, end_time, place, est_hours, status)
        select g, v_sid, v_cid, 'shoot', v_kind, v_title, v_note, d, v_st, v_et, v_place, v_hrs, 'open' from generate_series(1, v_spots)
        returning id, created_at)
      select array_agg(id order by created_at, id) into v_ids from ins;
    end if;
    if v_edit_only or coalesce(v_kind, '') ~* '(photo|video)' then
      insert into tickets (group_id, shoot_id, client_id, part, kind, title, note, day, due, start_time, end_time, place, est_hours, status)
      values (g, v_sid, v_cid, 'edit', case when v_kind is null or v_edit_only then 'Editing' else v_kind || ' editing' end, v_title || ' – edit', v_note,
              d, v_due, v_st, v_et, v_place, 0, 'open');
    end if;
    -- Crew in order onto the shoot spots (assign_ticket tells them, like Assign).
    for i in 1 .. least(coalesce(array_length(v_crew, 1), 0), coalesce(array_length(v_ids, 1), 0)) loop
      perform public.assign_ticket(v_ids[i], v_crew[i]);
    end loop;
    if v_src = 'proposal' then
      update booking_proposals b set status = 'added', shoot_id = v_sid, decided_at = now(), decided_by = public.my_person_id() where b.id = v_srcid;
    elsif v_src = 'win' then
      update sales_finalizations f set ticket_shoot_id = v_sid where f.id = v_srcid;
    end if;
    perform public.tm_queue_write(v_sid);
    return jsonb_build_object('group_id', g, 'shoot_id', v_sid, 'kept', 0);
  end if;

  -- ------------------------------------------------------ edit a job
  if not exists (select 1 from tickets t where t.group_id = g) then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
  select t.shoot_id into v_sid from tickets t where t.group_id = g and t.shoot_id is not null order by t.created_at limit 1;
  if v_title is null then
    select coalesce(x.title, (select regexp_replace(t.title, ' [–-] edit$', '') from tickets t where t.group_id = g order by t.created_at limit 1))
      into v_title from shoots x where x.id = v_sid;
    v_title := coalesce(v_title, (select regexp_replace(t.title, ' [–-] edit$', '') from tickets t where t.group_id = g order by t.created_at limit 1));
  end if;
  update tickets t set
    title = case when t.part = 'shoot' then v_title else v_title || ' – edit' end,
    kind = case when t.part = 'shoot' then v_kind
                when v_kind is distinct from (select x.kind from shoots x where x.id = v_sid) then case when v_kind is null or v_edit_only then 'Editing' else v_kind || ' editing' end
                else t.kind end,
    day = d, start_time = v_st, end_time = v_et, place = v_place, note = v_note, client_id = v_cid,
    est_hours = case when t.part = 'shoot' then v_hrs else t.est_hours end,
    due = case when t.part = 'shoot' then t.due else v_due end
   where t.group_id = g and t.status <> 'cancelled';
  if v_sid is not null then
    update shoots x set title = v_title, kind = v_kind, day = d, start_time = v_st, end_time = v_et, place = v_place,
           call_time = v_call, est_hours = v_hrs, notes_for_crew = v_note, client_id = v_cid, client_locked = true,
           spots = case when v_edit_only then x.spots else v_spots end
     where x.id = v_sid;
    perform public.tm_fit_spots(v_sid);
    v_kept := greatest(0, public.tm_live_spots(v_sid) - (select coalesce(x.spots, 99) from shoots x where x.id = v_sid));
    perform public.tm_queue_write(v_sid);
  end if;
  return jsonb_build_object('group_id', g, 'shoot_id', v_sid, 'kept', v_kept);
end;
$$;
revoke execute on function public.tm_save(jsonb) from public, anon;
grant execute on function public.tm_save(jsonb) to authenticated, service_role;

-- ---------------------------------------------------------------- assign / unassign (owner)

-- The 0052 paths (tell the person, Got it on Home), then the Notion Crew / Editor write-back.
create or replace function public.tm_assign(ticket uuid, person uuid) returns text
language plpgsql security definer set search_path = public as $$
declare c text;
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  if not exists (select 1 from people x where x.id = person and x.active) then raise exception 'NO_PERSON' using errcode = 'P0001'; end if;
  c := public.owner_assign(ticket, person);
  perform public.tm_queue_write((select t.shoot_id from tickets t where t.id = ticket));
  return c;
end;
$$;
revoke execute on function public.tm_assign(uuid, uuid) from public, anon;
grant execute on function public.tm_assign(uuid, uuid) to authenticated, service_role;

create or replace function public.tm_unassign(ticket uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  perform public.owner_unassign(ticket);
  perform public.tm_queue_write((select t.shoot_id from tickets t where t.id = ticket));
end;
$$;
revoke execute on function public.tm_unassign(uuid) from public, anon;
grant execute on function public.tm_unassign(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------- remove + undo (owner)

-- Cancel tickets (never deleted). also_edit: a removed shoot spot takes its job's edit part with it.
-- A shoot with no live spot left goes Cancelled (Notion Stage Cancelled); an edit part that stays is
-- taken off the cancelled shoot so the sync doesn't cancel it too. Fewer spots → spots = what is left.
-- Holders are told. Returns the removal id (Undo for 24 hours).
create or replace function public.tm_remove(ids uuid[], reason text default null, also_edit boolean default false)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  ts uuid[];
  shoots_hit uuid[];
  b_tickets jsonb;
  b_shoots jsonb;
  b_edits jsonb;
  b_det jsonb := '[]';
  rid uuid;
  sh uuid;
  r record;
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  ts := array(select t.id from tickets t where t.id = any (coalesce(ids, '{}')) and t.status not in ('cancelled', 'done'));
  if coalesce(also_edit, false) then
    ts := ts || array(select e.id from tickets e
                       where e.part in ('edit', 'design') and e.status not in ('cancelled', 'done') and not (e.id = any (ts))
                         and e.group_id in (select t.group_id from tickets t where t.id = any (ts) and t.part = 'shoot'));
  end if;
  if coalesce(array_length(ts, 1), 0) = 0 then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
  shoots_hit := array(select distinct t.shoot_id from tickets t where t.id = any (ts) and t.shoot_id is not null);

  select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'status', t.status, 'person_id', t.person_id, 'grabbed_at', t.grabbed_at,
           'assigned_by', t.assigned_by, 'assigned_at', t.assigned_at, 'seen_at', t.seen_at, 'shoot_id', t.shoot_id)), '[]') into b_tickets
    from tickets t where t.id = any (ts);
  select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'status', s.status, 'spots', s.spots)), '[]') into b_shoots
    from shoots s where s.id = any (shoots_hit);
  select coalesce(jsonb_agg(to_jsonb(e)), '[]') into b_edits from edits e where e.ticket_id = any (ts) and e.status = 'Not started';
  delete from edits e where e.ticket_id = any (ts) and e.status = 'Not started';

  -- Tell whoever held them (not Zuhayr himself).
  for r in select t.id, t.person_id, t.title, t.part, t.shoot_id, t.kind, coalesce(t.day, t.due) as d from tickets t
            where t.id = any (ts) and t.person_id is not null and t.person_id <> coalesce(public.my_person_id(), '00000000-0000-0000-0000-000000000000'::uuid) loop
    perform public.notify(r.person_id, 'shoot', 'Cancelled',
      concat_ws(' · ', public.public_title(r.title, public.shoot_is_private(r.shoot_id), r.kind), to_char(r.d, 'Dy Mon FMDD'), 'Nothing to do on this one'),
      '?tab=jobs', 'cancel:' || r.id);
  end loop;

  update tickets set status = 'cancelled' where id = any (ts);

  foreach sh in array shoots_hit loop
    if exists (select 1 from tickets t where t.id = any (ts) and t.shoot_id = sh and t.part = 'shoot') then
      if public.tm_live_spots(sh) = 0 then
        update shoots set status = 'cancelled' where id = sh and status <> 'done';
        -- Edit parts that stay become their own job (no shoot), or the sync would cancel them too.
        b_det := b_det || coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'shoot_id', sh)) from tickets t
                                     where t.shoot_id = sh and t.part in ('edit', 'design') and t.status <> 'cancelled'), '[]');
        update tickets set shoot_id = null where shoot_id = sh and part in ('edit', 'design') and status <> 'cancelled';
      else
        update shoots set spots = public.tm_live_spots(sh) where id = sh;
      end if;
    end if;
    perform public.tm_queue_write(sh);
  end loop;

  insert into ticket_removals (ticket_ids, tickets, shoots, edits, detached, reason)
  values (ts, b_tickets, b_shoots, b_edits, b_det, left(nullif(trim(coalesce(reason, '')), ''), 200))
  returning id into rid;
  return rid;
end;
$$;
revoke execute on function public.tm_remove(uuid[], text, boolean) from public, anon;
grant execute on function public.tm_remove(uuid[], text, boolean) to authenticated, service_role;

-- Put a removal back (within 24 hours): tickets still cancelled get their status, holder and shoot back,
-- the shoots their status and spots, the edit rows come back. Notion is written again.
create or replace function public.tm_undo(removal uuid) returns int
language plpgsql security definer set search_path = public as $$
declare
  x ticket_removals%rowtype;
  t jsonb;
  n int := 0;
  k int;
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  select * into x from ticket_removals r where r.id = removal for update;
  if not found or x.undone_at is not null then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
  if x.removed_at < now() - interval '24 hours' then raise exception 'TOO_LATE' using errcode = 'P0001'; end if;
  for t in select e from jsonb_array_elements(x.shoots) e loop
    update shoots s set status = t ->> 'status', spots = nullif(t ->> 'spots', '')::int where s.id = (t ->> 'id')::uuid;
  end loop;
  perform set_config('crewhub.assigning', 'on', true); -- keep the assigned / seen marks as they were
  for t in select e from jsonb_array_elements(x.tickets) e loop
    update tickets k2 set status = t ->> 'status', person_id = nullif(t ->> 'person_id', '')::uuid,
           grabbed_at = nullif(t ->> 'grabbed_at', '')::timestamptz, assigned_by = nullif(t ->> 'assigned_by', '')::uuid,
           assigned_at = nullif(t ->> 'assigned_at', '')::timestamptz, seen_at = nullif(t ->> 'seen_at', '')::timestamptz,
           shoot_id = nullif(t ->> 'shoot_id', '')::uuid
     where k2.id = (t ->> 'id')::uuid and k2.status = 'cancelled';
    get diagnostics k = row_count;
    n := n + k;
  end loop;
  -- Edit parts the removal took off the shoot go back on it.
  update tickets k3 set shoot_id = (e ->> 'shoot_id')::uuid
    from jsonb_array_elements(x.detached) e
   where k3.id = (e ->> 'id')::uuid and k3.shoot_id is null;
  perform set_config('crewhub.assigning', '', true);
  insert into edits select * from jsonb_populate_recordset(null::edits, x.edits) on conflict (id) do nothing;
  update ticket_removals set undone_at = now() where id = x.id;
  perform public.tm_queue_write((e ->> 'id')::uuid) from jsonb_array_elements(x.shoots) e;
  return n;
end;
$$;
revoke execute on function public.tm_undo(uuid) from public, anon;
grant execute on function public.tm_undo(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------- repost to Slack (owner)

-- The job goes back through the #tickets claim path (0073): posted_at cleared, so the next sweep
-- (5-minute sync) posts it once; the old post is deleted when the new one is up (sync.ts).
-- Only open jobs that pass the posting rule: booked shoot, today or later, no crew in Notion.
create or replace function public.tm_repost(ticket uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  t tickets%rowtype;
  s shoots%rowtype;
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  select * into t from tickets x where x.id = ticket;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
  if not exists (select 1 from tickets x where x.group_id = t.group_id and x.status = 'open') then raise exception 'NOTHING_OPEN' using errcode = 'P0001'; end if;
  if t.shoot_id is not null then
    select * into s from shoots x where x.id = t.shoot_id;
    if s.status <> 'scheduled' then raise exception 'NOT_BOOKED' using errcode = 'P0001'; end if;
    if s.day is null or s.day < public.central_today() then raise exception 'PAST_DATE' using errcode = 'P0001'; end if;
    if coalesce(cardinality(s.notion_crew), 0) > 0 then raise exception 'CREWED' using errcode = 'P0001'; end if;
    if s.notion_crew is null then update shoots set notion_crew = '{}' where id = s.id; end if;
  end if;
  update tickets x set slack_old_channel = coalesce(x.slack_channel, x.slack_old_channel), slack_old_ts = coalesce(x.slack_ts, x.slack_old_ts),
         slack_channel = null, slack_ts = null, posted_at = null
   where x.group_id = t.group_id and x.status <> 'cancelled';
end;
$$;
revoke execute on function public.tm_repost(uuid) from public, anon;
grant execute on function public.tm_repost(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------- dismiss an inbox item (owner)

create or replace function public.tm_dismiss(item text, id uuid, reason text default null) returns void
language plpgsql security definer set search_path = public as $$
declare why text := left(nullif(trim(coalesce(reason, '')), ''), 200);
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  if item = 'proposal' then
    update booking_proposals p set status = 'not_shoot', dismiss_reason = why, decided_at = now(), decided_by = public.my_person_id()
     where p.id = tm_dismiss.id and p.status = 'open';
  elsif item = 'win' then
    update sales_finalizations f set dismissed_at = now(), dismiss_reason = why
     where f.id = tm_dismiss.id and f.dismissed_at is null and f.ticket_shoot_id is null;
  else
    raise exception 'BAD_ITEM' using errcode = 'P0001';
  end if;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
end;
$$;
revoke execute on function public.tm_dismiss(text, uuid, text) from public, anon;
grant execute on function public.tm_dismiss(text, uuid, text) to authenticated, service_role;

-- ---------------------------------------------------------------- server: claim writes

-- Up to 20 waiting writes, oldest first, one at a time per shoot. A write stuck in working for 5
-- minutes is taken again (3 tries, then the server marks it error and the sync stops waiting on it).
create or replace function public.shoot_writes_claim() returns setof public.shoot_writes
language plpgsql security definer set search_path = public as $$
begin
  -- A write whose function died on its 3rd try: give up, so the shoot syncs from Notion again.
  update shoot_writes set status = 'error', error = coalesce(error, 'Stopped after 3 tries'), locked_at = null
   where status = 'working' and tries >= 3 and locked_at < now() - interval '5 minutes';
  return query
    update shoot_writes w set status = 'working', tries = w.tries + 1, locked_at = now()
     where w.id in (
       select x.id from shoot_writes x
        where (x.status = 'queued' or (x.status = 'working' and x.locked_at < now() - interval '5 minutes' and x.tries < 3))
          and not exists (select 1 from shoot_writes y where y.shoot_id = x.shoot_id and y.id <> x.id
                            and y.status = 'working' and y.locked_at >= now() - interval '5 minutes')
        order by x.created_at limit 20 for update skip locked)
    returning w.*;
end;
$$;
revoke execute on function public.shoot_writes_claim() from public, anon, authenticated;
grant execute on function public.shoot_writes_claim() to service_role;

-- ---------------------------------------------------------------- the Tickets screen

insert into public.modules (key, label, enabled, roles, sort, config)
values ('tickets', 'Tickets', true, '{owner,partner}', 3, '{"group":"Shoots","built":"0074"}')
on conflict (key) do nothing;
