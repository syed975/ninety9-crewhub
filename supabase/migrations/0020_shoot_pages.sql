-- 0020_shoot_pages.sql — shoot pages, the Schedule screen, check-ins, comments and offers.
--
--   * shoots.call_time: when crew should arrive (free text like start_time). Owner/partner set
--     it with notes_for_crew through set_shoot_info(). The Notion sync never writes either.
--   * rsvps.checked_in_at: "I'm here" on the day, through check_in() only (a guard trigger
--     stops crew writing the time themselves). Owner/partner see who checked in.
--   * shoot_comments: a thread per shoot. Read and write: people on the shoot (holds_shoot,
--     0006), owner and partner. Crew can't read threads of shoots they're not on.
--   * ticket_offers: owner/partner offer an open slot to one person (offer_ticket()). The person
--     sees it at the top of Hub and answers with respond_offer(); Accept grabs the ticket
--     through grab_ticket() (0005), the same server-side path as the Grab buttons. Offers
--     expire when the shoot starts (shoot_start_at()). A new offer makes an 'offer'
--     notification with notify() (0021): in-app Inbox row, push, and a Slack DM if linked,
--     all sent by notify-send. The 5-minute sync marks offers past the shoot start expired.
--   * shoot_page(), schedule_shoots(), who_is_free(), my_offers(): what the screens read.
--     Crew get private clients by job type only (public_title(), same rule as team_board
--     and publicTitle() in _shared/mapping.ts), first names only, no phone numbers, and no
--     place for a private client's shoot they aren't on. No prices anywhere (none are stored).
--   * modules: "Schedule" (all roles, group Work, no bottom bar slot).
--
-- Rules (same as 0001/0005): RLS on every new table with explicit policies here; explicit
-- grants for authenticated and service_role. Safe to run twice. Staging first; rls.sql must
-- print RLS OK.

-- ---------------------------------------------------------------- columns

alter table public.shoots add column if not exists call_time text;
alter table public.rsvps add column if not exists checked_in_at timestamptz;

-- ---------------------------------------------------------------- helpers

-- When a shoot starts, in Central time. start_time is free text ("2 PM", "2:30pm", "14:00").
-- A bare 1–6 means afternoon. No readable time: the end of that day.
create or replace function public.shoot_start_at(d date, t text) returns timestamptz
language plpgsql stable set search_path = public as $$
declare
  m text[];
  hh int;
  mm int := 0;
  eod timestamptz := ((d + 1)::timestamp) at time zone 'America/Chicago';
begin
  if d is null then return null; end if;
  m := regexp_match(lower(coalesce(t, '')), '(\d{1,2})(?::(\d{2}))?\s*(a|p)?');
  if m is null then return eod; end if;
  hh := m[1]::int;
  if m[2] is not null then mm := m[2]::int; end if;
  if m[3] = 'p' and hh < 12 then hh := hh + 12;
  elsif m[3] = 'a' and hh = 12 then hh := 0;
  elsif m[3] is null and hh between 1 and 6 then hh := hh + 12;
  end if;
  if hh > 23 or mm > 59 then return eod; end if;
  return (d + make_time(hh, mm, 0)) at time zone 'America/Chicago';
end;
$$;

-- Title crew may see. Same rule as publicTitle() in _shared/mapping.ts:
-- "Swapnil – event photos (Thumbtack SC)" → "Event photos"; no " – " part → "Photo job".
create or replace function public.public_title(title text, is_private boolean, kind text) returns text
language sql immutable as $$
  select case
    when not coalesce(is_private, false)
         and title !~* '\((thumbtack|craigslist|gigsalad|yelp|nextdoor|bark)\M' then title
    else coalesce(
      (select nullif(upper(left(j, 1)) || substr(j, 2), '')
         from (select trim(regexp_replace(substring(title from '\s[–—-]\s(.*)$'), '\s*\(.*$', '')) as j) x),
      case when nullif(kind, '') is not null then kind || ' job' else 'Private job' end)
  end;
$$;

-- True when this client's jobs show to crew by type only.
create or replace function public.shoot_is_private(s uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select c.private or sh.title ~* '\((thumbtack|craigslist|gigsalad|yelp|nextdoor|bark)\M'
                     from shoots sh left join clients c on c.id = sh.client_id where sh.id = s), false);
$$;

revoke execute on function public.shoot_start_at(date, text), public.public_title(text, boolean, text) from public, anon;
grant execute on function public.shoot_start_at(date, text), public.public_title(text, boolean, text) to authenticated, service_role;

-- ---------------------------------------------------------------- shoot_comments

create table if not exists public.shoot_comments (
  id         uuid primary key default gen_random_uuid(),
  shoot_id   uuid not null references public.shoots (id) on delete cascade,
  person_id  uuid not null references public.people (id) on delete cascade,
  body       text not null check (length(trim(body)) between 1 and 2000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists shoot_comments_shoot_idx on public.shoot_comments (shoot_id, created_at);

-- ---------------------------------------------------------------- ticket_offers

create table if not exists public.ticket_offers (
  id           uuid primary key default gen_random_uuid(),
  ticket_id    uuid not null references public.tickets (id) on delete cascade,
  person_id    uuid not null references public.people (id) on delete cascade,
  status       text not null default 'offered' check (status in ('offered', 'accepted', 'declined', 'expired')),
  created_by   uuid references public.people (id) on delete set null,
  expires_at   timestamptz not null,
  responded_at timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists ticket_offers_person_idx on public.ticket_offers (person_id, status);
create index if not exists ticket_offers_ticket_idx on public.ticket_offers (ticket_id);
create unique index if not exists ticket_offers_one_open on public.ticket_offers (ticket_id, person_id) where status = 'offered';

-- ---------------------------------------------------------------- who may open a shoot page

-- Crew may open a shoot page: they're on it, it has an open job they could grab, or they
-- have an offer on it. Owner and partner: any shoot. (Defined here: it reads ticket_offers.)

create or replace function public.can_see_shoot(s uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.my_person_id() is not null and (
    public.is_lead()
    or public.holds_shoot(s)
    or exists (select 1 from shoots sh join tickets t on t.shoot_id = sh.id
                where sh.id = s and sh.status <> 'tentative' and t.status = 'open'
                  and (not t.is_test or public.show_test_tickets()))
    or exists (select 1 from ticket_offers o join tickets t on t.id = o.ticket_id
                where t.shoot_id = s and o.person_id = public.my_person_id() and o.status = 'offered')
  );
$$;
revoke execute on function public.shoot_is_private(uuid), public.can_see_shoot(uuid) from public, anon;
grant execute on function public.shoot_is_private(uuid), public.can_see_shoot(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------- triggers

do $$
declare t text;
begin
  foreach t in array array['shoot_comments', 'ticket_offers'] loop
    execute format('drop trigger if exists touch_%1$s on public.%1$s', t);
    execute format('create trigger touch_%1$s before update on public.%1$s
                    for each row execute function public.touch_updated_at()', t);
  end loop;
end;
$$;
drop trigger if exists audit_ticket_offers on public.ticket_offers;
create trigger audit_ticket_offers after insert or update or delete on public.ticket_offers
  for each row execute function public.audit_row();

-- Check-in time is only set by check_in() (or the owner). Crew keep writing their RSVP.
create or replace function public.guard_checked_in_at() returns trigger
language plpgsql as $$
begin
  if auth.uid() is not null and not public.is_owner()
     and coalesce(current_setting('crewhub.check_in', true), '') <> 'on'
     and new.checked_in_at is distinct from (case when tg_op = 'UPDATE' then old.checked_in_at end) then
    raise exception 'Use the I''m here button' using errcode = '42501';
  end if;
  return new;
end;
$$;
drop trigger if exists guard_checked_in_at on public.rsvps;
create trigger guard_checked_in_at before insert or update on public.rsvps
  for each row execute function public.guard_checked_in_at();
revoke execute on function public.guard_checked_in_at() from public, anon, authenticated;

-- A new offer: tell the person (Inbox + push + Slack DM through notify(), 0021). Crew-safe
-- text: private clients by job type, no place, no prices. notify() comes from 0021, which
-- runs after this file; nothing calls this before then. Errors are swallowed: an offer must
-- never fail because of a notification.
create or replace function public.ticket_offers_notify() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  what text;
  from_name text;
begin
  begin
    select public.public_title(coalesce(s.title, t.title), c.private or public.shoot_is_private(s.id), coalesce(s.kind, t.kind))
           || coalesce(' · ' || to_char(coalesce(s.day, t.day), 'Dy, Mon FMDD'), '')
           || coalesce(' · ' || coalesce(s.start_time, t.start_time), '')
      into what
      from tickets t left join shoots s on s.id = t.shoot_id left join clients c on c.id = t.client_id
     where t.id = new.ticket_id;
    select split_part(name, ' ', 1) into from_name from people where id = new.created_by;
    perform public.notify(new.person_id, 'offer', 'Shoot offer from ' || coalesce(from_name, 'Zuhayr'),
      what || '. Accept or decline on Hub.', '?tab=hub&section=offers', 'offer:' || new.id);
  exception when others then
    null;
  end;
  return null;
end;
$$;
revoke execute on function public.ticket_offers_notify() from public, anon, authenticated;
drop trigger if exists ticket_offers_alert_now on public.ticket_offers;
drop function if exists public.ticket_offers_alert_now();
drop trigger if exists ticket_offers_notify on public.ticket_offers;
create trigger ticket_offers_notify after insert on public.ticket_offers
  for each row execute function public.ticket_offers_notify();

-- ---------------------------------------------------------------- row-level security

alter table public.shoot_comments enable row level security;
alter table public.ticket_offers  enable row level security;
revoke all on public.shoot_comments, public.ticket_offers from anon;

-- shoot_comments: owner everything; partner reads all and posts as themselves; crew read and
-- post only on shoots they're on. Everyone may delete their own.
drop policy if exists shoot_comments_owner_all on public.shoot_comments;
create policy shoot_comments_owner_all on public.shoot_comments for all to authenticated
  using (public.is_owner()) with check (public.is_owner());
drop policy if exists shoot_comments_partner_read on public.shoot_comments;
create policy shoot_comments_partner_read on public.shoot_comments for select to authenticated
  using (public.is_partner());
drop policy if exists shoot_comments_crew_read on public.shoot_comments;
create policy shoot_comments_crew_read on public.shoot_comments for select to authenticated
  using (public.holds_shoot(shoot_id));
drop policy if exists shoot_comments_self_insert on public.shoot_comments;
create policy shoot_comments_self_insert on public.shoot_comments for insert to authenticated
  with check (person_id = public.my_person_id() and (public.is_partner() or public.holds_shoot(shoot_id)));
drop policy if exists shoot_comments_self_delete on public.shoot_comments;
create policy shoot_comments_self_delete on public.shoot_comments for delete to authenticated
  using (person_id = public.my_person_id());

-- ticket_offers: owner everything; partner reads all; crew read their own. Offers are made
-- and answered only through the functions below.
drop policy if exists ticket_offers_owner_all on public.ticket_offers;
create policy ticket_offers_owner_all on public.ticket_offers for all to authenticated
  using (public.is_owner()) with check (public.is_owner());
drop policy if exists ticket_offers_partner_read on public.ticket_offers;
create policy ticket_offers_partner_read on public.ticket_offers for select to authenticated
  using (public.is_partner());
drop policy if exists ticket_offers_self_read on public.ticket_offers;
create policy ticket_offers_self_read on public.ticket_offers for select to authenticated
  using (person_id = public.my_person_id());

grant select, insert, update, delete on public.shoot_comments, public.ticket_offers to authenticated;
grant all on public.shoot_comments, public.ticket_offers to service_role;

-- ---------------------------------------------------------------- shoot facts (owner/partner)

-- Call time and notes for crew. Owner and partner only. Empty text clears.
create or replace function public.set_shoot_info(shoot uuid, call_time text, notes text)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_lead() then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  update shoots s set call_time = nullif(trim(set_shoot_info.call_time), ''),
                      notes_for_crew = nullif(trim(notes), '')
   where s.id = shoot;
  if not found then raise exception 'NO_SHOOT' using errcode = 'P0001'; end if;
end;
$$;

-- ---------------------------------------------------------------- check-in

-- "I'm here" on the shoot day: RSVP here + time, and my grabbed shoot parts move to started.
-- Only for someone on the shoot, only on the day (Central). Returns the check-in time.
create or replace function public.check_in(shoot uuid)
returns timestamptz
language plpgsql security definer set search_path = public as $$
declare
  me uuid := public.my_person_id();
  d date;
  at timestamptz;
begin
  if me is null or not public.holds_shoot(shoot) then raise exception 'NOT_YOURS' using errcode = 'P0001'; end if;
  select day into d from shoots where id = shoot;
  if d is distinct from public.central_today() then raise exception 'NOT_TODAY' using errcode = 'P0001'; end if;
  perform set_config('crewhub.check_in', 'on', true);
  insert into rsvps (person_id, shoot_id, answer, checked_in_at) values (me, shoot, 'here', now())
  on conflict (person_id, shoot_id) do update
    set answer = case when rsvps.answer = 'wrapped' then rsvps.answer else 'here' end,
        checked_in_at = coalesce(rsvps.checked_in_at, now())
  returning checked_in_at into at;
  perform set_config('crewhub.check_in', '', true);
  update tickets set status = 'in_progress'
   where shoot_id = shoot and person_id = me and part = 'shoot' and status = 'grabbed';
  return at;
end;
$$;

-- ---------------------------------------------------------------- offers

-- Owner/partner: offer an open job part to one person. Expires when the shoot starts.
-- Offering the same part to the same person again returns the open offer.
create or replace function public.offer_ticket(ticket uuid, person uuid)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  t tickets%rowtype;
  s shoots%rowtype;
  ends timestamptz;
  oid uuid;
begin
  if not public.is_lead() then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  select * into t from tickets where id = ticket;
  if not found or t.status <> 'open' then raise exception 'TICKET_TAKEN' using errcode = 'P0001'; end if;
  if not exists (select 1 from people where id = person and active) then raise exception 'NO_PERSON' using errcode = 'P0001'; end if;
  if t.shoot_id is not null then select * into s from shoots where id = t.shoot_id; end if;
  if s.status = 'tentative' then raise exception 'SHOOT_ON_HOLD' using errcode = 'P0001'; end if;
  ends := public.shoot_start_at(coalesce(s.day, t.day, t.due), coalesce(s.start_time, t.start_time));
  if ends is null then raise exception 'NO_DATE' using errcode = 'P0001'; end if;
  if ends <= now() then raise exception 'SHOOT_STARTED' using errcode = 'P0001'; end if;
  select id into oid from ticket_offers where ticket_id = ticket and person_id = person and status = 'offered';
  if oid is not null then return oid; end if;
  insert into ticket_offers (ticket_id, person_id, created_by, expires_at)
  values (ticket, person, public.my_person_id(), ends)
  returning id into oid;
  return oid;
end;
$$;

-- The offered person: accept (grabs it, same path as the Grab button) or decline.
-- Raises OFFER_EXPIRED once the shoot has started or someone else has the part.
create or replace function public.respond_offer(offer uuid, accept boolean)
returns text
language plpgsql security definer set search_path = public as $$
declare
  me uuid := public.my_person_id();
  o ticket_offers%rowtype;
begin
  select * into o from ticket_offers where id = offer and person_id = me for update;
  if not found or o.status <> 'offered' then raise exception 'NOT_YOURS' using errcode = 'P0001'; end if;
  if o.expires_at <= now() or not exists (select 1 from tickets where id = o.ticket_id and status = 'open') then
    update ticket_offers set status = 'expired' where id = o.id;
    return 'expired';
  end if;
  if not accept then
    update ticket_offers set status = 'declined', responded_at = now() where id = o.id;
    return 'declined';
  end if;
  perform public.grab_ticket(o.ticket_id, false);
  update ticket_offers set status = 'accepted', responded_at = now() where id = o.id;
  -- Anyone else offered the same part can't take it now.
  update ticket_offers set status = 'expired' where ticket_id = o.ticket_id and id <> o.id and status = 'offered';
  return 'accepted';
end;
$$;

-- Owner/partner take an offer back.
create or replace function public.withdraw_offer(offer uuid)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_lead() then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  update ticket_offers set status = 'expired' where id = offer and status = 'offered';
end;
$$;

-- My open offers, for the top of Hub. Private clients by job type, no place until accepted.
create or replace function public.my_offers()
returns table (offer_id uuid, ticket_id uuid, shoot_id uuid, title text, part text, kind text,
               day date, start_time text, place text, expires_at timestamptz, offered_by text)
language sql stable security definer set search_path = public as $$
  select o.id, t.id, t.shoot_id,
         case when public.is_lead() then t.title
              else public.public_title(coalesce(s.title, t.title), c.private, coalesce(s.kind, t.kind)) end,
         t.part, t.kind, coalesce(s.day, t.day), coalesce(s.start_time, t.start_time),
         case when public.is_lead() or not (coalesce(c.private, false) or public.shoot_is_private(s.id))
              then coalesce(s.place, t.place) end,
         o.expires_at, split_part(p.name, ' ', 1)
    from ticket_offers o
    join tickets t on t.id = o.ticket_id
    left join shoots s on s.id = t.shoot_id
    left join clients c on c.id = t.client_id
    left join people p on p.id = o.created_by
   where o.person_id = public.my_person_id()
     and o.status = 'offered' and o.expires_at > now() and t.status = 'open'
   order by o.expires_at;
$$;

-- ---------------------------------------------------------------- shoot page

-- Everything for one shoot page, shaped for who's asking. Null when they can't see it.
-- Crew: public title, no private client name, first names, no phones, no other people's
-- check-ins, no offers; place only if they're on it or the client isn't private.
create or replace function public.shoot_page(shoot uuid)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  me uuid := public.my_person_id();
  lead boolean := public.is_lead();
  on_it boolean;
  priv boolean;
  s shoots%rowtype;
  cname text;
  out jsonb;
begin
  if not public.can_see_shoot(shoot) then return null; end if;
  select * into s from shoots where id = shoot;
  if not found then return null; end if;
  on_it := public.holds_shoot(shoot);
  priv := public.shoot_is_private(shoot);
  select name into cname from clients where id = s.client_id;

  out := jsonb_build_object(
    'id', s.id,
    'title', case when lead then s.title else public.public_title(s.title, priv, s.kind) end,
    'kind', s.kind, 'day', s.day, 'start_time', s.start_time, 'end_time', s.end_time,
    'call_time', s.call_time, 'status', s.status, 'est_hours', s.est_hours,
    'place', case when lead or on_it or not priv then s.place end,
    'client', case when lead or not priv then cname end,
    'private', priv,
    'notes', case when lead or on_it then s.notes_for_crew end,
    'on_shoot', on_it, 'lead', lead, 'me', me,
    'is_today', s.day = public.central_today(),
    'starts_at', public.shoot_start_at(s.day, s.start_time),
    -- Who's on it: one row per person, with what they're doing.
    'crew', coalesce((
      select jsonb_agg(x order by x->>'name') from (
        select jsonb_build_object(
          'person_id', p.id,
          'name', case when lead then p.name else split_part(p.name, ' ', 1) end,
          'color', p.color,
          'parts', array_agg(distinct t.part),
          'kinds', array_agg(distinct coalesce(t.kind, t.part)),
          'status', max(t.status),
          'phone', case when public.is_owner() or public.partner_sees_person(p.id)
                        then coalesce(pr.phone, p.phone) end,
          'rsvp', case when lead or p.id = me then r.answer end,
          'checked_in_at', case when lead or p.id = me then r.checked_in_at end) as x
          from tickets t
          join people p on p.id = t.person_id
          left join profiles pr on pr.person_id = p.id
          left join rsvps r on r.shoot_id = t.shoot_id and r.person_id = p.id
         where t.shoot_id = shoot and t.status <> 'cancelled' and (not t.is_test or lead or public.show_test_tickets())
         group by p.id, p.name, p.color, pr.phone, p.phone, r.answer, r.checked_in_at
      ) q), '[]'::jsonb),
    -- Open parts nobody holds yet.
    'open', coalesce((
      select jsonb_agg(jsonb_build_object('ticket_id', t.id, 'part', t.part, 'kind', t.kind, 'est_hours', t.est_hours,
                                          'group_id', t.group_id) order by t.part)
        from tickets t
       where t.shoot_id = shoot and t.status = 'open' and (not t.is_test or lead or public.show_test_tickets())), '[]'::jsonb),
    -- Gear held by the people on this shoot.
    'gear', case when lead or on_it then coalesce((
      select jsonb_agg(jsonb_build_object('name', g.name, 'holder', split_part(p.name, ' ', 1), 'note', g.note) order by g.name)
        from gear g join people p on p.id = g.holder_id
       where g.holder_id in (select person_id from tickets where shoot_id = shoot and status <> 'cancelled' and person_id is not null)
    ), '[]'::jsonb) else '[]'::jsonb end,
    -- Delivered edits for this job (MEGA links).
    'delivery', case when lead or on_it then coalesce((
      select jsonb_agg(distinct e.mega_link)
        from edits e join tickets t on t.id = e.ticket_id
       where e.status = 'Delivered' and e.mega_link is not null
         and (t.shoot_id = shoot or t.group_id in (select group_id from tickets where shoot_id = shoot))
    ), '[]'::jsonb) else '[]'::jsonb end,
    -- Comment thread: same people as the shoot_comments policies.
    'comments', case when lead or on_it then coalesce((
      select jsonb_agg(jsonb_build_object('id', c.id, 'person_id', c.person_id,
                                          'name', case when lead then p.name else split_part(p.name, ' ', 1) end,
                                          'color', p.color, 'body', c.body, 'at', c.created_at) order by c.created_at)
        from shoot_comments c join people p on p.id = c.person_id
       where c.shoot_id = shoot), '[]'::jsonb) else '[]'::jsonb end,
    -- Offers: owner/partner see all on this shoot; crew see their own open one.
    'offers', coalesce((
      select jsonb_agg(jsonb_build_object('id', o.id, 'ticket_id', o.ticket_id, 'person_id', o.person_id,
                                          'name', split_part(p.name, ' ', 1), 'status', o.status,
                                          'expires_at', o.expires_at) order by o.created_at desc)
        from ticket_offers o join tickets t on t.id = o.ticket_id join people p on p.id = o.person_id
       where t.shoot_id = shoot and (lead or (o.person_id = me and o.status = 'offered'))), '[]'::jsonb)
  );
  return out;
end;
$$;

-- ---------------------------------------------------------------- schedule

-- Shoots between two days for the Schedule screen. Owner/partner: every shoot that isn't
-- cancelled, full names. Crew: shoots they're on, plus confirmed ones with an open job they
-- could grab today or later. Same privacy rules as shoot_page().
create or replace function public.schedule_shoots(from_day date, to_day date)
returns table (shoot_id uuid, day date, start_time text, end_time text, call_time text, title text,
               kind text, place text, status text, mine boolean, open_slots int, crew jsonb)
language sql stable security definer set search_path = public as $$
  with me as (select public.my_person_id() as id, public.is_lead() as lead)
  select s.id, s.day, s.start_time, s.end_time, s.call_time,
         case when me.lead then s.title else public.public_title(s.title, public.shoot_is_private(s.id), s.kind) end,
         s.kind,
         case when me.lead or public.holds_shoot(s.id) or not public.shoot_is_private(s.id) then s.place end,
         s.status,
         public.holds_shoot(s.id),
         (select count(*)::int from tickets t where t.shoot_id = s.id and t.status = 'open'
             and (not t.is_test or me.lead or public.show_test_tickets())),
         coalesce((select jsonb_agg(distinct jsonb_build_object(
                     'id', p.id, 'name', case when me.lead then p.name else split_part(p.name, ' ', 1) end, 'color', p.color))
                     from tickets t join people p on p.id = t.person_id
                    where t.shoot_id = s.id and t.status <> 'cancelled'), '[]'::jsonb)
    from shoots s, me
   where me.id is not null
     and s.day between from_day and least(to_day, from_day + 62)
     and s.status <> 'cancelled'
     and (me.lead
          or public.holds_shoot(s.id)
          or (s.status = 'scheduled' and s.day >= public.central_today()
              and exists (select 1 from tickets t where t.shoot_id = s.id and t.status = 'open'
                            and (not t.is_test or public.show_test_tickets()))))
   order by s.day, s.start_time;
$$;

-- Owner/partner: who's free on a day, from Availability, and what they already hold that day.
-- Partner doesn't get Zuhayr's row (same as crew_workload).
create or replace function public.who_is_free(on_day date)
returns table (person_id uuid, name text, color text, free int[], busy int[], booked text[])
language sql stable security definer set search_path = public as $$
  select p.id, p.name, p.color,
         coalesce((select array_agg(k::int order by k::int) from jsonb_each_text(a.slots) e(k, v) where v = 'free' and k ~ '^\d+$'), '{}'),
         coalesce((select array_agg(k::int order by k::int) from jsonb_each_text(a.slots) e(k, v) where v = 'busy' and k ~ '^\d+$'), '{}'),
         coalesce((select array_agg(distinct s.title) from tickets t join shoots s on s.id = t.shoot_id
                    where t.person_id = p.id and s.day = on_day and t.status <> 'cancelled' and s.status <> 'cancelled'), '{}')
    from people p
    left join availability a on a.person_id = p.id and a.day = on_day
   where public.is_lead() and p.active
     and (public.is_owner() or p.role <> 'owner')
   order by p.name;
$$;

revoke execute on function public.set_shoot_info(uuid, text, text), public.check_in(uuid),
  public.offer_ticket(uuid, uuid), public.respond_offer(uuid, boolean), public.withdraw_offer(uuid),
  public.my_offers(), public.shoot_page(uuid), public.schedule_shoots(date, date), public.who_is_free(date)
  from public, anon;
grant execute on function public.set_shoot_info(uuid, text, text), public.check_in(uuid),
  public.offer_ticket(uuid, uuid), public.respond_offer(uuid, boolean), public.withdraw_offer(uuid),
  public.my_offers(), public.shoot_page(uuid), public.schedule_shoots(date, date), public.who_is_free(date)
  to authenticated;

-- ---------------------------------------------------------------- realtime

do $$
declare t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['shoot_comments', 'ticket_offers'] loop
      if not exists (select 1 from pg_publication_tables
                      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end;
$$;

-- ---------------------------------------------------------------- module row (UI only)

insert into public.modules (key, label, enabled, roles, sort, config) values
  ('schedule', 'Schedule', true, '{owner,partner,crew}', 25, '{"group":"Work"}')
on conflict (key) do nothing;
