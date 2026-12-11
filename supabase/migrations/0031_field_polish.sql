-- 0031_field_polish.sql — field polish: call time "Got it", parking note, offline-safe clock and
-- check-in, "Still clocked in?" nudge, and the 8 PM "not confirmed" alert to Zuhayr.
--
--   * shoots.parking: a parking note for crew. Owner/partner set it with set_shoot_parking().
--     The Notion sync never writes it. Shown on the shoot page to the people on the shoot.
--   * shoot_confirms: one row per person per shoot, "Got it" on the call time. call_time_seen
--     is the call key the person saw (day + call time, or start time when no call time is
--     set; call_key()). When the call time or day changes the stored key no longer matches,
--     so the confirm counts as reset and the person is asked again. Crew read only their own
--     row; owner and partner read all. Rows are written only by shoot_confirm().
--   * shoot_extras(shoot): what the shoot page adds to shoot_page() (0020): parking, the call
--     key, my confirm, and for owner/partner who has and hasn't confirmed.
--   * Offline replay (src/lib/outbox.ts): the phone queues clock in/out, check-in and Got it
--     when there is no signal and sends them later, in order, with the time they were tapped.
--     The functions take that time (clamped to the last 24 hours, never the future) and are
--     safe to run twice:
--       clock_in_at(client_id, at, ...)  the client id becomes the time_clock id
--       clock_out_at(client_id, at, ...) time_clock.out_client_id remembers it
--       check_in_at(shoot, at)           first check-in time wins
--       shoot_confirm(shoot, seen, at)   one row per person per shoot
--     clock_out() and check_in() (0020, 0022) now call these with the server time.
--     Hours from a clock sent late say "sent offline" in the note Zuhayr approves.
--   * field_alerts: "already sent" marks for the two server nudges below. Owner reads,
--     service role writes. Run by the 5-minute sync (_shared/field.ts), service role only:
--       confirm_alerts()  from 8 PM Central: Zuhayr hears which crew haven't confirmed
--                         tomorrow's call time. Once per shoot per day.
--       clock_nudges()    30 min after a shoot's end time, crew on it with a running clock
--                         get "Still clocked in?" (kind 'clock', push), once per clock.
--
-- No money in this file. RLS on every new table with explicit policies; explicit grants.
-- Safe to run twice. Run on staging first; supabase/tests/rls.sql must print RLS OK.

-- ---------------------------------------------------------------- columns

alter table public.shoots add column if not exists parking text;
alter table public.shoots drop constraint if exists shoots_parking_len;
alter table public.shoots add constraint shoots_parking_len check (parking is null or length(parking) <= 500);

alter table public.time_clock add column if not exists out_client_id uuid;
create unique index if not exists time_clock_out_client_key on public.time_clock (out_client_id) where out_client_id is not null;

-- ---------------------------------------------------------------- helpers

-- What "the call time" is for a Got it: the day plus the call time (start time if no call
-- time). Any change to either makes old confirms stale.
create or replace function public.call_key(d date, call text, start text) returns text
language sql immutable as $$
  select coalesce(d::text, 'no day') || ' ' || coalesce(nullif(trim(call), ''), nullif(trim(start), ''), 'no time');
$$;

-- A time sent by the phone: never in the future, never more than 24 hours back.
create or replace function public.offline_at(at timestamptz) returns timestamptz
language sql stable as $$
  select least(now(), greatest(coalesce(at, now()), now() - interval '24 hours'));
$$;

-- True when this person has a shoot part (not cancelled) on this shoot.
create or replace function public.on_shoot_crew(s uuid, person uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from tickets t where t.shoot_id = s and t.person_id = person
                    and t.part = 'shoot' and t.status <> 'cancelled');
$$;

revoke execute on function public.call_key(date, text, text), public.offline_at(timestamptz),
  public.on_shoot_crew(uuid, uuid) from public, anon;
grant execute on function public.call_key(date, text, text), public.offline_at(timestamptz),
  public.on_shoot_crew(uuid, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------- tables

create table if not exists public.shoot_confirms (
  shoot_id       uuid not null references public.shoots (id) on delete cascade,
  person_id      uuid not null references public.people (id) on delete cascade,
  call_time_seen text not null check (length(call_time_seen) <= 120),
  at             timestamptz not null default now(),
  primary key (shoot_id, person_id)
);
create index if not exists shoot_confirms_person_idx on public.shoot_confirms (person_id);

create table if not exists public.field_alerts (
  ref text primary key check (length(ref) <= 200),
  at  timestamptz not null default now()
);

alter table public.shoot_confirms enable row level security;
alter table public.field_alerts enable row level security;
revoke all on public.shoot_confirms, public.field_alerts from anon;

-- shoot_confirms: crew read their own row; owner everything; partner reads all.
-- Nobody writes directly from the app: shoot_confirm() does (owner may fix rows by hand).
drop policy if exists shoot_confirms_owner_all on public.shoot_confirms;
create policy shoot_confirms_owner_all on public.shoot_confirms for all to authenticated
  using (public.is_owner()) with check (public.is_owner());
drop policy if exists shoot_confirms_partner_read on public.shoot_confirms;
create policy shoot_confirms_partner_read on public.shoot_confirms for select to authenticated
  using (public.is_partner());
drop policy if exists shoot_confirms_self_read on public.shoot_confirms;
create policy shoot_confirms_self_read on public.shoot_confirms for select to authenticated
  using (person_id = public.my_person_id());

-- field_alerts: owner reads (to see what went out). Written by the service role only.
drop policy if exists field_alerts_owner_read on public.field_alerts;
create policy field_alerts_owner_read on public.field_alerts for select to authenticated
  using (public.is_owner());

revoke insert, update, delete on public.shoot_confirms, public.field_alerts from authenticated;
grant select on public.shoot_confirms, public.field_alerts to authenticated;
grant all on public.shoot_confirms, public.field_alerts to service_role;

drop trigger if exists audit_shoot_confirms on public.shoot_confirms;
create trigger audit_shoot_confirms after insert or update or delete on public.shoot_confirms
  for each row execute function public.audit_row();

-- ---------------------------------------------------------------- parking (owner/partner)

create or replace function public.set_shoot_parking(shoot uuid, parking text)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_lead() then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  update shoots s set parking = nullif(left(trim(coalesce(set_shoot_parking.parking, '')), 500), '') where s.id = shoot;
  if not found then raise exception 'NO_SHOOT' using errcode = 'P0001'; end if;
end;
$$;

-- ---------------------------------------------------------------- Got it

-- The signed-in person confirms they saw the call time. seen: the call key the phone showed
-- (an offline tap sent later keeps what was on screen; if the call changed since, the
-- confirm is stale and they're asked again). Running it twice just updates the row.
-- Returns the current call key.
create or replace function public.shoot_confirm(shoot uuid, seen text default null, at timestamptz default null)
returns text
language plpgsql security definer set search_path = public as $$
declare
  me uuid := public.my_person_id();
  s shoots%rowtype;
  k text;
begin
  if me is null or not public.on_shoot_crew(shoot, me) then raise exception 'NOT_YOURS' using errcode = 'P0001'; end if;
  select * into s from shoots where id = shoot;
  k := public.call_key(s.day, s.call_time, s.start_time);
  insert into shoot_confirms (shoot_id, person_id, call_time_seen, at)
  values (shoot, me, coalesce(nullif(left(trim(coalesce(seen, '')), 120), ''), k), public.offline_at(at))
  on conflict (shoot_id, person_id) do update
    set call_time_seen = excluded.call_time_seen, at = excluded.at;
  return k;
end;
$$;

-- What the shoot page adds to shoot_page(): parking, Got it state, and (owner/partner) who
-- has confirmed the current call time. Null when the caller can't open the shoot.
create or replace function public.shoot_extras(shoot uuid)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  me uuid := public.my_person_id();
  lead boolean := public.is_lead();
  s shoots%rowtype;
  k text;
  mine shoot_confirms%rowtype;
begin
  if not public.can_see_shoot(shoot) then return null; end if;
  select * into s from shoots where id = shoot;
  if not found then return null; end if;
  k := public.call_key(s.day, s.call_time, s.start_time);
  select * into mine from shoot_confirms c where c.shoot_id = shoot and c.person_id = me;
  return jsonb_build_object(
    'parking', case when lead or public.holds_shoot(shoot) then s.parking end,
    'call_key', k,
    'must_confirm', public.on_shoot_crew(shoot, me),
    'confirmed_at', case when mine.call_time_seen = k then mine.at end,
    'call_changed', mine.call_time_seen is not null and mine.call_time_seen <> k,
    'confirms', case when lead then coalesce((
      select jsonb_agg(jsonb_build_object('person_id', p.id, 'name', split_part(p.name, ' ', 1),
                                          'ok', c.call_time_seen = k, 'at', c.at) order by p.name)
        from people p
        left join shoot_confirms c on c.shoot_id = shoot and c.person_id = p.id
       where p.id in (select t.person_id from tickets t where t.shoot_id = shoot and t.part = 'shoot'
                         and t.status <> 'cancelled' and t.person_id is not null)
    ), '[]'::jsonb) else '[]'::jsonb end);
end;
$$;

-- ---------------------------------------------------------------- check-in with a time

-- "I'm here", with the time it was tapped (offline taps arrive later). The day is checked
-- against that time, so a tap on the shoot day still counts when it's sent after midnight.
create or replace function public.check_in_at(shoot uuid, at timestamptz default null)
returns timestamptz
language plpgsql security definer set search_path = public as $$
declare
  me uuid := public.my_person_id();
  a timestamptz := public.offline_at(at);
  d date;
  got timestamptz;
begin
  if me is null or not public.holds_shoot(shoot) then raise exception 'NOT_YOURS' using errcode = 'P0001'; end if;
  select day into d from shoots where id = shoot;
  if d is distinct from (a at time zone 'America/Chicago')::date then raise exception 'NOT_TODAY' using errcode = 'P0001'; end if;
  perform set_config('crewhub.check_in', 'on', true);
  insert into rsvps (person_id, shoot_id, answer, checked_in_at) values (me, shoot, 'here', a)
  on conflict (person_id, shoot_id) do update
    set answer = case when rsvps.answer = 'wrapped' then rsvps.answer else 'here' end,
        checked_in_at = coalesce(rsvps.checked_in_at, a)
  returning checked_in_at into got;
  perform set_config('crewhub.check_in', '', true);
  update tickets set status = 'in_progress'
   where shoot_id = shoot and person_id = me and part = 'shoot' and status = 'grabbed';
  return got;
end;
$$;

-- Same name and answer as 0020; the server time.
create or replace function public.check_in(shoot uuid)
returns timestamptz
language sql security definer set search_path = public as $$
  select public.check_in_at(shoot, null);
$$;

-- ---------------------------------------------------------------- clock with a time

-- Clock in at a time. client_id (from the phone) becomes the clock's id, so sending it twice
-- returns the same clock instead of failing.
create or replace function public.clock_in_at(client_id uuid, at timestamptz default null,
                                              ticket uuid default null, note text default null)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  me uuid := public.my_person_id();
  owner_ uuid;
  id_ uuid;
begin
  if me is null then raise exception 'NOT_INVITED' using errcode = 'P0001'; end if;
  if client_id is not null then
    select person_id into owner_ from time_clock where id = client_id;
    if found then
      if owner_ = me then return client_id; end if;
      raise exception 'NOT_YOURS' using errcode = 'P0001';
    end if;
  end if;
  if ticket is not null and not exists (
    select 1 from tickets t where t.id = ticket and t.person_id = me and t.status <> 'cancelled') then
    raise exception 'NOT_YOURS' using errcode = 'P0001';
  end if;
  begin
    insert into time_clock (id, person_id, ticket_id, note, started_at)
    values (coalesce(client_id, gen_random_uuid()), me, ticket, nullif(left(trim(note), 200), ''), public.offline_at(at))
    returning id into id_;
  exception when unique_violation then
    raise exception 'ALREADY_CLOCKED_IN' using errcode = 'P0001';
  end;
  return id_;
end;
$$;

-- Clock out at a time (same rules as 0022 clock_out: pending hours, nearest 15 minutes, at
-- most 24h). client_id is remembered on the clock, so sending it twice returns the first
-- answer. The note says "sent offline" when either end was sent late.
create or replace function public.clock_out_at(client_id uuid, at timestamptz default null, note text default null)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  me uuid := public.my_person_id();
  c time_clock%rowtype;
  t tickets%rowtype;
  stop timestamptz;
  late boolean;
  qtrs numeric;
  hrs numeric;
  txt text;
  hid uuid;
begin
  if me is null then raise exception 'NOT_INVITED' using errcode = 'P0001'; end if;
  if client_id is not null then
    select * into c from time_clock where out_client_id = client_id and person_id = me;
    if found then return c.hours_id; end if;
  end if;
  select * into c from time_clock where person_id = me and ended_at is null for update;
  if not found then raise exception 'NOT_CLOCKED_IN' using errcode = 'P0001'; end if;

  stop := greatest(c.started_at, public.offline_at(at));
  late := stop < now() - interval '2 minutes' or c.started_at < c.created_at - interval '2 minutes';
  qtrs := round(extract(epoch from (stop - c.started_at)) / 900.0);
  hrs := least(qtrs * 0.25, 24);
  if c.ticket_id is not null then select * into t from tickets where id = c.ticket_id; end if;
  txt := left(concat_ws(' · ',
    'Clock ' || to_char(c.started_at at time zone 'America/Chicago', 'FMHH12:MI AM') || '–'
             || to_char(stop at time zone 'America/Chicago', 'FMHH12:MI AM'),
    case when late then 'sent offline' end,
    nullif(trim(coalesce(note, c.note, '')), '')), 200);

  if hrs > 0 then
    insert into hours (person_id, ticket_id, shoot_id, date, hours, note)
    values (me, c.ticket_id, t.shoot_id, (c.started_at at time zone 'America/Chicago')::date, hrs, txt)
    returning id into hid;
  end if;
  update time_clock set ended_at = stop, hours_id = hid, out_client_id = client_id,
         note = coalesce(nullif(left(trim(clock_out_at.note), 200), ''), time_clock.note)
   where id = c.id;
  return hid;
end;
$$;

-- Same name and answer as 0022; the server time.
create or replace function public.clock_out(note text default null)
returns uuid
language sql security definer set search_path = public as $$
  select public.clock_out_at(null, null, note);
$$;

-- ---------------------------------------------------------------- server nudges (sync)

-- From 8 PM Central: for each shoot tomorrow, tell Zuhayr who hasn't confirmed the current
-- call time. Once per shoot per day (field_alerts). Nothing when everyone has.
-- at: the time to act as (tests); the sync leaves it out.
create or replace function public.confirm_alerts(at timestamptz default null)
returns int
language plpgsql security definer set search_path = public as $$
declare
  t timestamptz := coalesce(at, now());
  d date := (t at time zone 'America/Chicago')::date;
  s record;
  o record;
  missing text;
  r text;
  n int := 0;
begin
  if extract(hour from t at time zone 'America/Chicago') < 20 then return 0; end if;
  for s in
    select x.* from shoots x where x.day = d + 1 and x.status = 'scheduled'
  loop
    r := 'confirm:' || s.id || ':' || d;
    continue when exists (select 1 from field_alerts where ref = r);
    select string_agg(split_part(p.name, ' ', 1), ', ' order by p.name) into missing
      from people p
     where p.active and p.role <> 'owner'
       and public.on_shoot_crew(s.id, p.id)
       and not exists (select 1 from shoot_confirms c where c.shoot_id = s.id and c.person_id = p.id
                          and c.call_time_seen = public.call_key(s.day, s.call_time, s.start_time));
    continue when missing is null;
    insert into field_alerts (ref) values (r) on conflict do nothing;
    continue when not found;
    for o in select id from people where role = 'owner' and active loop
      perform public.notify(o.id, 'shoot', 'Call time not confirmed: ' || s.title,
        'Not yet: ' || missing || '. Call ' || coalesce(nullif(trim(s.call_time), ''), nullif(trim(s.start_time), ''), 'not set') || ' tomorrow.',
        '?tab=shoots', r);
    end loop;
    n := n + 1;
  end loop;
  return n;
end;
$$;

-- 30 minutes after a shoot's end time: anyone on it whose clock is still running (started
-- before the end) gets "Still clocked in?" once per clock. Shoots without an end time are
-- skipped. Only shoots that ended in the last 12 hours.
create or replace function public.clock_nudges()
returns int
language plpgsql security definer set search_path = public as $$
declare
  r record;
  n int := 0;
begin
  for r in
    select distinct on (c.id) c.id as clock_id, c.person_id, s.end_time
      from time_clock c
      join tickets t on t.person_id = c.person_id and t.part = 'shoot' and t.status <> 'cancelled'
      join shoots s on s.id = t.shoot_id
      cross join lateral (select public.shoot_start_at(s.day, s.end_time) as ends) e
     where c.ended_at is null
       and s.status <> 'cancelled'
       and s.end_time ~ '\d'
       and s.day between public.central_today() - 1 and public.central_today()
       and e.ends + interval '30 minutes' <= now()
       and e.ends > now() - interval '12 hours'
       and c.started_at < e.ends
     order by c.id, e.ends
  loop
    insert into field_alerts (ref) values ('clock:' || r.clock_id) on conflict do nothing;
    continue when not found;
    perform public.notify(r.person_id, 'clock', 'Still clocked in?',
      'The shoot ended at ' || r.end_time || '. Clock out on Hours if you are done.',
      '?tab=hours&section=clock', 'clock:' || r.clock_id);
    n := n + 1;
  end loop;
  return n;
end;
$$;

-- ---------------------------------------------------------------- grants

revoke execute on function public.set_shoot_parking(uuid, text), public.shoot_confirm(uuid, text, timestamptz),
  public.shoot_extras(uuid), public.check_in_at(uuid, timestamptz), public.check_in(uuid),
  public.clock_in_at(uuid, timestamptz, uuid, text), public.clock_out_at(uuid, timestamptz, text),
  public.clock_out(text), public.confirm_alerts(timestamptz), public.clock_nudges()
  from public, anon;
grant execute on function public.set_shoot_parking(uuid, text), public.shoot_confirm(uuid, text, timestamptz),
  public.shoot_extras(uuid), public.check_in_at(uuid, timestamptz), public.check_in(uuid),
  public.clock_in_at(uuid, timestamptz, uuid, text), public.clock_out_at(uuid, timestamptz, text),
  public.clock_out(text)
  to authenticated, service_role;
revoke execute on function public.confirm_alerts(timestamptz), public.clock_nudges() from authenticated;
grant execute on function public.confirm_alerts(timestamptz), public.clock_nudges() to service_role;

-- ---------------------------------------------------------------- realtime

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables
                      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'shoot_confirms') then
    alter publication supabase_realtime add table public.shoot_confirms;
  end if;
end;
$$;
