-- 0068_never_miss.sql — F57: never miss a shoot (Zuhayr 12/13 8:35 PM: "it's hard to track tickets
-- and scheduling and I'm starting to miss things").
--
--   * Reminders to Zuhayr's phone (push + Inbox), each with an exact link into Slate. Four Autopilot
--     switches (autopilot_switches; Remote → Autopilot → Reminders), default ON, all run by pg_cron every 5 minutes through
--     shoot_reminders(). Once-only keys in autopilot_marks, so nothing sends twice:
--       night_before      8 PM Central: tomorrow's shoots and meetings (time, client, place, crew) and
--                         what's missing per shoot (crew, address, brief, deposit where known) plus
--                         tomorrow's grey tickets. Skipped when tomorrow is empty.    nb:<day>
--       unassigned_alarm  a confirmed shoot within 48 h with an open shoot part. Once per shoot per
--                         day, 8 AM–10 PM, and again once it is within 24 h.  ua:<shoot>:<day>, ua24:<shoot>
--                         Links to that shoot's Needs crew row (?tab=schedule&section=nc-<shoot>).
--       grey_nudge        grey tickets (open booking proposals) older than 12 h: how many + the
--                         oldest 3. 10 AM and 6 PM only.                           grey:<day>:am|pm
--       call_time         2 h before each confirmed shoot's call time (start when no call time):
--                         client, address + maps link, crew; opens the shoot page.  dayof:<shoot>:<day>
--     Meetings keep their 1 h reminder (meeting_remind, 0067).
--   * Google Calendar export: cal_events(days) = confirmed shoots + Zuhayr's meetings for the next
--     `days` days ({key "n9:<id>", title, start/end ISO Central, location, description, cancelled}).
--     No money. brain-sync (prod) writes it to .tools/state/calendar-sync.json for the hourly Remote
--     helper chat (Google Calendar connector). calendar_export(): the same for the owner app.
--   * Private read-only .ics feed: owner_calendar_feed holds Zuhayr's feed token (owner reads his own
--     row; server writes). calendar_feed_get() / calendar_feed_rotate() for Settings,
--     calendar_feed_events(token) for the `calendar-feed` Edge Function (server only).
--   * Texts no longer auto-book: settings.auto_book defaults to false and is turned off once on the
--     existing row (marked f57:auto_book_off, so a second run doesn't undo Zuhayr turning it back on).
--   * Booking scanner sources: rows from WhatsApp, Gmail, Thumbtack, Instagram and Slack (besides
--     Messages) with an optional kind_of (shoot|edit|retainer|meeting). Always grey (auto-book only
--     ever books Messages / Agent shoots).
--   * Agent bookings dedupe: a `kind: booking` envelope with data.id is keyed on agent + data.id, so
--     a re-send updates the same grey ticket; with no match on that key, an open grey ticket for the
--     same client and date is updated instead of adding another.
-- Money stays owner-only. Safe to run twice. Staging first; supabase/tests/rls.sql must print RLS OK.

-- ---------------------------------------------------------------- Reminder switches

-- In autopilot_switches (0059: no key list, so no CHECK to widen), default ON. Remote shows them
-- under Autopilot → Reminders.
insert into public.autopilot_switches (key, enabled) values
  ('night_before', true), ('unassigned_alarm', true), ('grey_nudge', true), ('call_time', true)
on conflict (key) do nothing;

-- ---------------------------------------------------------------- small helpers

-- Note a reminder job's check: last_run_at always moves; the result only when there is news, so
-- "Sent 8:00 PM: 2 shoots" stays on Remote until the next send.
create or replace function public.rm_ran(job text, result text default null) returns void
language sql security definer set search_path = public as $$
  update autopilot_switches set last_run_at = now(), last_result = coalesce(left(result, 300), last_result) where key = job;
$$;
-- Percent-encode for a URL query value.
create or replace function public.rm_urlq(s text) returns text
language sql immutable set search_path = public as $$
  select coalesce(string_agg(case when ch ~ '^[A-Za-z0-9_.~-]$' then ch
                                  else regexp_replace(upper(encode(convert_to(ch, 'UTF8'), 'hex')), '(..)', '%\1', 'g') end, '' order by i), '')
    from regexp_split_to_table(coalesce(s, ''), '') with ordinality t(ch, i)
$$;
-- When a shoot's crew must be there: call time, else start time (Central). null when neither reads as a time.
create or replace function public.rm_call_at(d date, call_time text, start_time text) returns timestamptz
language sql stable set search_path = public as $$
  select case when d is not null and public.ab_time(coalesce(public.ab_time(call_time), start_time)) is not null
              then (d + coalesce(public.ab_time(call_time), public.ab_time(start_time))::time) at time zone 'America/Chicago' end
$$;
-- "14:00" → "2 PM", "09:30" → "9:30 AM".
create or replace function public.rm_clock(hhmm text) returns text
language sql immutable as $$
  select case when hhmm ~ '^\d{2}:\d{2}$' then
    ((split_part(hhmm, ':', 1)::int + 11) % 12 + 1)::text
    || case when split_part(hhmm, ':', 2) <> '00' then ':' || split_part(hhmm, ':', 2) else '' end
    || case when split_part(hhmm, ':', 1)::int < 12 then ' AM' else ' PM' end end
$$;
-- The client's name for a shoot: the client row, else the title before " – ".
create or replace function public.rm_client(shoot uuid) returns text
language sql stable security definer set search_path = public as $$
  select coalesce(nullif(trim(c.name), ''), nullif(trim(split_part(s.title, ' – ', 1)), ''), s.title)
    from shoots s left join clients c on c.id = s.client_id where s.id = shoot
$$;
-- First names of the people holding a shoot part ("Ali, Sam"), or null.
create or replace function public.rm_crew(shoot uuid) returns text
language sql stable security definer set search_path = public as $$
  select string_agg(distinct split_part(p.name, ' ', 1), ', ')
    from tickets t join people p on p.id = t.person_id
   where t.shoot_id = shoot and t.part = 'shoot' and t.status in ('grabbed', 'in_progress', 'done') and not t.is_test
$$;
-- Open shoot parts nobody holds.
create or replace function public.rm_open_parts(shoot uuid) returns int
language sql stable security definer set search_path = public as $$
  select count(*)::int from tickets t
   where t.shoot_id = shoot and t.part = 'shoot' and t.status = 'open' and t.person_id is null and not t.is_test
$$;
-- What's missing on a shoot, in words: "no crew, 1 open, no address, no brief, deposit not paid".
create or replace function public.rm_missing(shoot uuid) returns text
language sql stable security definer set search_path = public as $$
  select nullif(concat_ws(', ',
      case when public.rm_crew(s.id) is null then 'no crew' when public.rm_open_parts(s.id) > 0 then public.rm_open_parts(s.id) || ' open' end,
      case when nullif(trim(coalesce(s.place, '')), '') is null then 'no address' end,
      -- A brief counts once Zuhayr saved it or a Finalize draft landed (from_template false, 0048).
      case when not exists (select 1 from job_briefs b where b.shoot_id = s.id and not b.from_template) then 'no brief' end,
      case when exists (select 1 from shoot_leads sl join leads_mirror l on l.notion_id = sl.lead_notion_id
                         where sl.shoot_id = s.id and l.pay_status in ('Deposit due', 'Deposit overdue')) then 'deposit not paid' end), '')
    from shoots s where s.id = shoot
$$;
revoke execute on function public.rm_ran(text, text), public.rm_client(uuid), public.rm_crew(uuid), public.rm_open_parts(uuid),
  public.rm_missing(uuid) from public, anon, authenticated;
grant execute on function public.rm_ran(text, text), public.rm_client(uuid), public.rm_crew(uuid), public.rm_open_parts(uuid),
  public.rm_missing(uuid) to service_role;
revoke execute on function public.rm_urlq(text), public.rm_call_at(date, text, text), public.rm_clock(text) from public, anon;
grant execute on function public.rm_urlq(text), public.rm_call_at(date, text, text), public.rm_clock(text) to authenticated, service_role;

-- Send one reminder to every active owner (Zuhayr). kind 'reminder'; the link is already exact.
create or replace function public.rm_send(title text, body text, link text, ref text) returns int
language plpgsql security definer set search_path = public as $$
declare
  o record;
  n int := 0;
begin
  for o in select id from people where role = 'owner' and active loop
    perform public.notify(o.id, 'reminder', title, body, link, ref);
    n := n + 1;
  end loop;
  return n;
end;
$$;
revoke execute on function public.rm_send(text, text, text, text) from public, anon, authenticated;
grant execute on function public.rm_send(text, text, text, text) to service_role;

-- ---------------------------------------------------------------- 1. night-before list (8 PM)

-- The list for a day, as text: "2 PM Acme, 1 Main St (Ali, Sam) – missing no brief. 6 PM Meeting with
-- Bob. Not confirmed: Zed, Kim." and the counts. Server only.
create or replace function public.rm_day_list(d date)
returns table (shoots int, meetings int, grey int, body text)
language sql stable security definer set search_path = public as $$
  with s as (
    select x.id, x.day, coalesce(public.ab_time(x.call_time), public.ab_time(x.start_time)) as hhmm,
           public.rm_client(x.id) as client, nullif(trim(split_part(coalesce(x.place, ''), ',', 1)), '') as place,
           public.rm_crew(x.id) as crew, public.rm_missing(x.id) as missing
      from shoots x where x.day = d and x.status = 'scheduled'
  ), m as (
    select x.start_time as hhmm, coalesce(x.meet_with, x.title) as who from owner_meetings x where x.day = d and x.status = 'scheduled'
  ), g as (
    select p.client from booking_proposals p where p.status = 'open' and p.day = d
  ), lines as (
    select hhmm, concat(coalesce(public.rm_clock(hhmm), 'No time'), ' ', client, coalesce(', ' || left(place, 40), ''),
                        coalesce(' (' || crew || ')', ''), coalesce(' – missing ' || missing, '')) as l from s
    union all
    select hhmm, concat(public.rm_clock(hhmm), ' Meeting with ', who) from m
  )
  select (select count(*)::int from s), (select count(*)::int from m), (select count(*)::int from g),
         concat_ws('. ', (select string_agg(l, '. ' order by hhmm nulls last, l) from lines),
                   (select 'Not confirmed: ' || string_agg(client, ', ' order by client) from g)) || '.'
$$;
revoke execute on function public.rm_day_list(date) from public, anon, authenticated;
grant execute on function public.rm_day_list(date) to service_role;

-- 8:00–8:59 PM Central, once a day: tomorrow's list. Nothing tomorrow → nothing sent. Returns 1 when sent.
create or replace function public.remind_night_before(at timestamptz default null) returns int
language plpgsql security definer set search_path = public as $$
declare
  t timestamptz := coalesce(at, now());
  loc timestamp := t at time zone 'America/Chicago';
  tmr date := (t at time zone 'America/Chicago')::date + 1;
  x record;
  ttl text;
begin
  if not public.ap2_on('night_before') then return 0; end if;
  if extract(hour from loc) <> 20 then perform public.rm_ran('night_before'); return 0; end if;
  select * into x from public.rm_day_list(tmr);
  if x.shoots + x.meetings + x.grey = 0 then perform public.rm_ran('night_before', 'Nothing tomorrow'); return 0; end if;
  if not public.autopilot_claim('nb:' || tmr) then perform public.rm_ran('night_before'); return 0; end if;
  ttl := 'Tomorrow: ' || concat_ws(', ',
    case when x.shoots > 0 then x.shoots || case when x.shoots = 1 then ' shoot' else ' shoots' end end,
    case when x.meetings > 0 then x.meetings || case when x.meetings = 1 then ' meeting' else ' meetings' end end,
    case when x.grey > 0 then x.grey || ' not confirmed' end);
  perform public.rm_send(ttl, x.body, '?tab=schedule', 'nightbefore:' || tmr);
  perform public.rm_ran('night_before', 'Sent ' || public.ap_day(tmr) || ' list: ' || substr(ttl, 11));
  return 1;
end;
$$;
revoke execute on function public.remind_night_before(timestamptz) from public, anon, authenticated;
grant execute on function public.remind_night_before(timestamptz) to service_role;

-- ---------------------------------------------------------------- 2. unassigned alarm

-- 8 AM–10 PM Central: each confirmed shoot starting within 48 h with an open shoot part gets one push
-- a day, and one more once it is within 24 h. Returns how many were sent.
create or replace function public.remind_unassigned(at timestamptz default null) returns int
language plpgsql security definer set search_path = public as $$
declare
  t timestamptz := coalesce(at, now());
  hr int := extract(hour from t at time zone 'America/Chicago')::int;
  today date := (t at time zone 'America/Chicago')::date;
  s record;
  n int := 0;
  late boolean;
  go boolean;
begin
  if not public.ap2_on('unassigned_alarm') then return 0; end if;
  if hr < 8 or hr >= 22 then perform public.rm_ran('unassigned_alarm'); return 0; end if;
  for s in
    select x.id, x.day, coalesce(public.rm_call_at(x.day, x.call_time, x.start_time), public.shoot_start_at(x.day, x.start_time)) as at_,
           public.rm_open_parts(x.id) as open_n, coalesce(public.ab_time(x.call_time), public.ab_time(x.start_time)) as hhmm
      from shoots x
     where x.status = 'scheduled' and x.day between today and today + 3
       and exists (select 1 from tickets k where k.shoot_id = x.id and k.part = 'shoot' and k.status = 'open' and k.person_id is null and not k.is_test)
  loop
    continue when s.at_ is null or s.at_ <= t or s.at_ > t + interval '48 hours';
    late := s.at_ <= t + interval '24 hours';
    go := false;
    if late and public.autopilot_claim('ua24:' || s.id) then
      go := true;
      perform public.autopilot_claim('ua:' || s.id || ':' || today); -- the daily one is covered
    elsif public.autopilot_claim('ua:' || s.id || ':' || today) then
      go := true;
    end if;
    continue when not go;
    perform public.rm_send(
      case when late then 'Still no crew: ' else 'No crew yet: ' end || public.rm_client(s.id),
      concat(public.ap_day(s.day), coalesce(' ' || public.rm_clock(s.hhmm), ''), ' · ', s.open_n,
             case when s.open_n = 1 then ' spot open' else ' spots open' end, '. Tap to pick from who''s free.'),
      '?tab=schedule&section=nc-' || s.id, 'unassigned:' || s.id);
    n := n + 1;
  end loop;
  perform public.rm_ran('unassigned_alarm', case when n > 0 then 'Sent ' || n || ' no-crew alarm(s)' end);
  return n;
end;
$$;
revoke execute on function public.remind_unassigned(timestamptz) from public, anon, authenticated;
grant execute on function public.remind_unassigned(timestamptz) to service_role;

-- ---------------------------------------------------------------- 3. grey ticket nudge

-- 10 AM and 6 PM Central: grey tickets waiting over 12 h → one push with the count and the oldest 3.
create or replace function public.remind_grey(at timestamptz default null) returns int
language plpgsql security definer set search_path = public as $$
declare
  t timestamptz := coalesce(at, now());
  hr int := extract(hour from t at time zone 'America/Chicago')::int;
  slot text := case hr when 10 then 'am' when 18 then 'pm' end;
  n int;
  oldest text;
begin
  if not public.ap2_on('grey_nudge') then return 0; end if;
  if slot is null then perform public.rm_ran('grey_nudge'); return 0; end if;
  select count(*) into n from booking_proposals p where p.status = 'open' and p.created_at < t - interval '12 hours';
  if n = 0 then perform public.rm_ran('grey_nudge', 'Nothing waiting'); return 0; end if;
  if not public.autopilot_claim('grey:' || (t at time zone 'America/Chicago')::date || ':' || slot) then perform public.rm_ran('grey_nudge'); return 0; end if;
  select string_agg(x.l, ', ' order by x.created_at) into oldest from (
    select p.created_at, p.client || ' ' || coalesce(public.ap_day(p.day), '') || case when p.day is null then '(no date)' else '' end as l
      from booking_proposals p where p.status = 'open' and p.created_at < t - interval '12 hours'
     order by p.created_at limit 3) x;
  perform public.rm_send(n || case when n = 1 then ' booking' else ' bookings' end || ' not confirmed',
                         'Oldest: ' || oldest || '. Confirm or dismiss on the Schedule.', '?tab=schedule&section=grey',
                         'greynudge:' || (t at time zone 'America/Chicago')::date || ':' || slot);
  perform public.rm_ran('grey_nudge', 'Sent: ' || n || ' waiting');
  return 1;
end;
$$;
revoke execute on function public.remind_grey(timestamptz) from public, anon, authenticated;
grant execute on function public.remind_grey(timestamptz) to service_role;

-- ---------------------------------------------------------------- 4. day-of call time (2 h before)

create or replace function public.remind_call_time(at timestamptz default null) returns int
language plpgsql security definer set search_path = public as $$
declare
  t timestamptz := coalesce(at, now());
  today date := (t at time zone 'America/Chicago')::date;
  s record;
  n int := 0;
  body text;
  maps text;
begin
  if not public.ap2_on('call_time') then return 0; end if;
  for s in
    select x.id, x.day, x.place, public.rm_call_at(x.day, x.call_time, x.start_time) as at_,
           coalesce(public.ab_time(x.call_time), public.ab_time(x.start_time)) as hhmm, x.call_time is not null and public.ab_time(x.call_time) is not null as is_call
      from shoots x where x.status = 'scheduled' and x.day between today and today + 1
  loop
    continue when s.at_ is null or s.at_ <= t or s.at_ > t + interval '2 hours';
    continue when not public.autopilot_claim('dayof:' || s.id || ':' || s.day);
    maps := case when nullif(trim(coalesce(s.place, '')), '') is not null
                 then 'https://www.google.com/maps/search/?api=1&query=' || public.rm_urlq(trim(s.place)) end;
    body := concat_ws(' · ', public.rm_client(s.id), nullif(trim(coalesce(s.place, '')), ''),
                      'Crew: ' || coalesce(public.rm_crew(s.id), 'nobody yet'), maps, 'Brief in Slate');
    if length(body) > 300 then -- a very long address: drop the maps link (the shoot page has it)
      body := concat_ws(' · ', public.rm_client(s.id), nullif(trim(coalesce(s.place, '')), ''),
                        'Crew: ' || coalesce(public.rm_crew(s.id), 'nobody yet'), 'Maps and brief in Slate');
    end if;
    perform public.rm_send(case when s.is_call then 'Call time ' else 'Shoot at ' end || public.rm_clock(s.hhmm) || ': ' || public.rm_client(s.id),
                           body, '?tab=schedule&shoot=' || s.id, 'calltime:' || s.id);
    n := n + 1;
  end loop;
  perform public.rm_ran('call_time', case when n > 0 then 'Sent ' || n || ' call time reminder(s)' end);
  return n;
end;
$$;
revoke execute on function public.remind_call_time(timestamptz) from public, anon, authenticated;
grant execute on function public.remind_call_time(timestamptz) to service_role;

-- pg_cron every 5 minutes: all four. One failing job never stops the others.
create or replace function public.shoot_reminders(at timestamptz default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  out jsonb := '{}'::jsonb;
  k text;
  n int;
begin
  foreach k in array array['night_before', 'unassigned_alarm', 'grey_nudge', 'call_time'] loop
    begin
      n := case k when 'night_before' then public.remind_night_before(at) when 'unassigned_alarm' then public.remind_unassigned(at)
                  when 'grey_nudge' then public.remind_grey(at) else public.remind_call_time(at) end;
      out := out || jsonb_build_object(k, n);
    exception when others then
      out := out || jsonb_build_object(k, 'error');
      begin perform public.ap2_ran(k, 'Error: ' || left(sqlerrm, 200)); exception when others then null; end;
    end;
  end loop;
  return out;
end;
$$;
revoke execute on function public.shoot_reminders(timestamptz) from public, anon, authenticated;
grant execute on function public.shoot_reminders(timestamptz) to service_role;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'crewhub-shoot-reminders') then perform cron.unschedule('crewhub-shoot-reminders'); end if;
  perform cron.schedule('crewhub-shoot-reminders', '*/5 * * * *', 'select public.shoot_reminders()');
end;
$$;

-- ---------------------------------------------------------------- calendar export (no money)

-- A Central timestamp as ISO with its offset: 2026-12-14T14:00:00-06:00.
create or replace function public.cal_iso(ts timestamptz) returns text
language sql stable set search_path = public as $$
  select to_char(ts at time zone 'America/Chicago', 'YYYY-MM-DD"T"HH24:MI:SS')
         || case when off < interval '0' then '-' else '+' end || to_char(abs(extract(epoch from off))::int / 3600, 'FM00') || ':'
         || to_char((abs(extract(epoch from off))::int % 3600) / 60, 'FM00')
    from (select (ts at time zone 'America/Chicago') - (ts at time zone 'UTC') as off) o
$$;
revoke execute on function public.cal_iso(timestamptz) from public, anon;
grant execute on function public.cal_iso(timestamptz) to authenticated, service_role;

-- Confirmed shoots and Zuhayr's meetings from today for `days` days (1..90), plus cancelled ones
-- (cancelled: true) so a calendar can drop them. Quoted (tentative) shoots that once were confirmed
-- come through as cancelled too. Each event: key, kind, title, all_day, start, end, location,
-- description, cancelled, updated. No prices, deposits or pay anywhere. Server only.
create or replace function public.cal_events(days int default 60) returns jsonb
language sql stable security definer set search_path = public as $$
  with t as (select public.central_today() as d0, least(greatest(coalesce(days, 60), 1), 90) as n),
  s as (
    select x.*, coalesce(public.ab_time(x.call_time), public.ab_time(x.start_time)) as hhmm,
           public.rm_call_at(x.day, x.call_time, x.start_time) as st,
           case when public.ab_time(x.end_time) is not null then (x.day + public.ab_time(x.end_time)::time) at time zone 'America/Chicago' end as en
      from shoots x, t where x.day between t.d0 and t.d0 + t.n - 1 and x.status in ('scheduled', 'cancelled', 'tentative')
  ),
  ev as (
    select 'n9:' || s.id as key, 'shoot' as kind, s.day,
           left(public.rm_client(s.id) || ' · ' || coalesce(nullif(trim(s.kind), ''), 'Shoot'), 200) as title,
           s.st is null as all_day,
           case when s.st is null then s.day::text else public.cal_iso(s.st) end as start_,
           case when s.st is null then (s.day + 1)::text
                else public.cal_iso(case when s.en > s.st then s.en
                                         when coalesce(s.est_hours, 0) > 0 then s.st + make_interval(mins => (s.est_hours * 60)::int)
                                         else s.st + interval '2 hours' end) end as end_,
           nullif(trim(coalesce(s.place, '')), '') as location,
           concat_ws(E'\n',
             case when public.ab_time(s.call_time) is not null and public.ab_time(s.start_time) is not null
                  then 'Call ' || public.rm_clock(public.ab_time(s.call_time)) || ' · Start ' || public.rm_clock(public.ab_time(s.start_time)) end,
             'Crew: ' || coalesce(public.rm_crew(s.id), 'nobody yet'),
             'Brief: https://crewhub.ninety9studios.com/?tab=schedule&section=brief&shoot=' || s.id,
             'Slate: https://crewhub.ninety9studios.com/?tab=schedule&shoot=' || s.id) as description,
           s.status <> 'scheduled' as cancelled, s.updated_at as updated
      from s
    union all
    select 'n9:' || m.id, 'meeting', m.day, left(coalesce(m.meet_with, m.title) || ' · Meeting', 200), false,
           public.cal_iso((m.day + m.start_time::time) at time zone 'America/Chicago'),
           public.cal_iso((m.day + m.start_time::time) at time zone 'America/Chicago' + make_interval(mins => m.minutes)),
           nullif(trim(coalesce(m.place, '')), ''),
           concat_ws(E'\n', 'Link: ' || m.link, 'Slate: https://crewhub.ninety9studios.com/?tab=schedule'),
           m.status <> 'scheduled', m.created_at
      from owner_meetings m, t where m.day between t.d0 and t.d0 + t.n - 1
  )
  select coalesce(jsonb_agg(jsonb_build_object('key', key, 'kind', kind, 'title', title, 'all_day', all_day, 'start', start_, 'end', end_,
           'location', location, 'description', description, 'cancelled', cancelled, 'updated', updated) order by day, start_, key), '[]'::jsonb)
    from ev
$$;
revoke execute on function public.cal_events(int) from public, anon, authenticated;
grant execute on function public.cal_events(int) to service_role;

-- The same for the owner app. Everyone else: OWNER_ONLY.
create or replace function public.calendar_export(days int default 60) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  return public.cal_events(days);
end;
$$;
revoke execute on function public.calendar_export(int) from public, anon;
grant execute on function public.calendar_export(int) to authenticated, service_role;

-- ---------------------------------------------------------------- private .ics feed token

create table if not exists public.owner_calendar_feed (
  person_id  uuid primary key references public.people (id) on delete cascade,
  token      text not null unique check (token ~ '^[0-9a-f]{48}$'),
  rotated_at timestamptz not null default now()
);
alter table public.owner_calendar_feed enable row level security;
revoke all on public.owner_calendar_feed from public, anon, authenticated;
grant select on public.owner_calendar_feed to authenticated;
grant select, insert, update, delete on public.owner_calendar_feed to service_role;
drop policy if exists owner_calendar_feed_own_read on public.owner_calendar_feed;
create policy owner_calendar_feed_own_read on public.owner_calendar_feed for select to authenticated
  using (public.is_owner() and person_id = public.my_person_id());

-- Zuhayr's feed token (made on first ask). Owner only.
create or replace function public.calendar_feed_get() returns text
language plpgsql security definer set search_path = public as $$
declare
  me uuid := public.my_person_id();
  tok text;
begin
  if not public.is_owner() or me is null then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  insert into owner_calendar_feed (person_id, token) values (me, encode(extensions.gen_random_bytes(24), 'hex')) on conflict (person_id) do nothing;
  select f.token into tok from owner_calendar_feed f where f.person_id = me;
  return tok;
end;
$$;
-- A new token: the old link stops working at once. Owner only.
create or replace function public.calendar_feed_rotate() returns text
language plpgsql security definer set search_path = public as $$
declare
  me uuid := public.my_person_id();
  tok text := encode(extensions.gen_random_bytes(24), 'hex');
begin
  if not public.is_owner() or me is null then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  insert into owner_calendar_feed (person_id, token) values (me, tok)
  on conflict (person_id) do update set token = excluded.token, rotated_at = now();
  return tok;
end;
$$;
revoke execute on function public.calendar_feed_get(), public.calendar_feed_rotate() from public, anon;
grant execute on function public.calendar_feed_get(), public.calendar_feed_rotate() to authenticated;

-- The feed's events for a token, or null when the token is unknown or its owner isn't an active owner
-- any more. Server only (the calendar-feed Edge Function).
create or replace function public.calendar_feed_events(tok text) returns jsonb
language sql stable security definer set search_path = public as $$
  select case when exists (select 1 from owner_calendar_feed f join people p on p.id = f.person_id
                            where f.token = lower(coalesce(tok, '')) and p.active and p.role = 'owner'
                              and coalesce(tok, '') ~* '^[0-9a-f]{48}$')
              then public.cal_events(60) end
$$;
revoke execute on function public.calendar_feed_events(text) from public, anon, authenticated;
grant execute on function public.calendar_feed_events(text) to service_role;

-- ---------------------------------------------------------------- texts no longer auto-book

alter table public.settings alter column auto_book set default false;
do $$
begin
  if public.autopilot_claim('f57:auto_book_off') then
    update public.settings set auto_book = false, updated_at = now() where id = 1;
  end if;
end;
$$;

-- ---------------------------------------------------------------- scanner sources + kind_of

alter table public.booking_proposals drop constraint if exists booking_proposals_source_check;
alter table public.booking_proposals add constraint booking_proposals_source_check
  check (source in ('Lead', 'Intake', 'Deal Desk', 'Messages', 'Agent', 'Drop', 'WhatsApp', 'Gmail', 'Thumbtack', 'Instagram', 'Slack'));

-- The sources a booking can arrive from (feed, scanner, Deal Desk, drops). Lead / Intake are the sync's own.
create or replace function public.bp_sources() returns text[]
language sql immutable as $$ select array['Messages', 'Deal Desk', 'Agent', 'Drop', 'WhatsApp', 'Gmail', 'Thumbtack', 'Instagram', 'Slack'] $$;
revoke execute on function public.bp_sources() from public, anon;
grant execute on function public.bp_sources() to authenticated, service_role;

-- 0067's bp_import_one, plus (F57):
--   * the scanner sources WhatsApp, Gmail, Thumbtack, Instagram, Slack (who = the person, like Messages);
--   * kind_of (shoot|edit|retainer|meeting) as well as data.type;
--   * a re-send with the same source + id updates the grey ticket's date, time, place and words while
--     it is still open; with no row on that id, an open grey ticket for the same client and date is
--     taken as the same booking (updated, never a second ticket).
create or replace function public.bp_import_one(x jsonb, src text, who_default text default null)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  d date;
  c text;
  sid text;
  seen timestamptz;
  conf text := public.bp_confidence(x);
  pid uuid;
  tyt text := public.bp_type(x ->> 'type');
  ty text := coalesce(public.bp_type(x ->> 'kind_of'), public.bp_type(x ->> 'type'));
  fresh boolean;
  own boolean := false;
  nid text;
  tm text;
begin
  if src = 'Agent' and (lower(trim(coalesce(who_default, ''))) = 'slate drop' or lower(trim(coalesce(x ->> 'source', ''))) = 'drop') then src := 'Drop';
  elsif src = 'Agent' and (lower(trim(coalesce(who_default, ''))) = 'deal desk' or lower(trim(coalesce(x ->> 'source', ''))) = 'deal desk') then src := 'Deal Desk';
  end if;
  if not (src = any (public.bp_sources())) then return null; end if;
  begin
    d := (x ->> 'date')::date;
  exception when others then d := null;
  end;
  if d is not null and (d < public.central_today() or d > public.central_today() + 400) then return null; end if;
  -- Texts need a date; a drop, a won deal or a retainer may come without one (Zuhayr sets it).
  if d is null and not (src in ('Drop', 'Deal Desk') or coalesce(ty, '') = 'retainer') then return null; end if;
  c := coalesce(nullif(trim(x ->> 'client'), ''), nullif(trim(x ->> 'with'), ''), nullif(trim(x ->> 'who'), ''),
                case when src not in ('Drop', 'Deal Desk') then nullif(trim(who_default), '') end);
  if c is null then return null; end if;
  begin
    seen := (x ->> 'seen_at')::timestamptz;
  exception when others then seen := null;
  end;
  sid := coalesce(nullif(left(trim(x ->> 'id'), 200), ''),
                  md5(concat_ws('|', lower(c), d::text, x ->> 'time', left(x ->> 'said', 300))));
  fresh := public.bp_put(src, sid, c, d, x ->> 'time', x ->> 'place', case when tyt is null then x ->> 'type' else x ->> 'service' end,
                         case when src not in ('Deal Desk') then coalesce(nullif(trim(x ->> 'who'), ''), who_default) end,
                         left(regexp_replace(coalesce(x ->> 'said', ''), '\s+', ' ', 'g'), 300),
                         null, x ->> 'url', seen);
  select bp.id into pid from booking_proposals bp where bp.source = src and bp.source_id = left(sid, 200);
  own := pid is not null;
  if pid is null and d is not null then
    -- Same client and date already waiting (from any booking source): the same booking.
    select bp.id into pid from booking_proposals bp
     where bp.status = 'open' and bp.day = d and public.bp_key(bp.client) = public.bp_key(c) and bp.source = any (public.bp_sources())
     order by bp.created_at limit 1;
  end if;
  if pid is not null then
    -- Set the confidence, never down from CONFIRMED.
    update booking_proposals bp set confidence = case when bp.confidence = 'CONFIRMED' then 'CONFIRMED' else coalesce(conf, bp.confidence) end
     where bp.id = pid;
    nid := nullif(replace(lower(trim(coalesce(x ->> 'notion_id', ''))), '-', ''), '');
    tm := left(nullif(trim(coalesce(x ->> 'time', '')), ''), 20);
    update booking_proposals bp set
      -- F57: a re-send of the same booking (same source + id) moves its date, time, place and words.
      day = case when own and not fresh and d is not null then d else bp.day end,
      start_time = case when own and not fresh and tm is not null then tm else bp.start_time end,
      place = case when own and not fresh and nullif(trim(coalesce(x ->> 'place', '')), '') is not null then left(trim(x ->> 'place'), 300) else bp.place end,
      quote = case when own and not fresh and nullif(trim(coalesce(x ->> 'said', '')), '') is not null
                   then left(regexp_replace(x ->> 'said', '\s+', ' ', 'g'), 300) else bp.quote end,
      kind_of = coalesce(ty, bp.kind_of),
      cadence = coalesce(public.bp_cadence(x ->> 'cadence'), bp.cadence),
      weekday = coalesce(public.bp_weekday(x ->> 'weekday'), bp.weekday),
      deliverables = coalesce(left(nullif(trim(case when jsonb_typeof(x -> 'deliverables') = 'array'
                                                    then (select string_agg(e, ', ') from jsonb_array_elements_text(x -> 'deliverables') e)
                                                    else x ->> 'deliverables' end), ''), 300), bp.deliverables),
      meet_with = coalesce(left(nullif(trim(coalesce(x ->> 'with', '')), ''), 120), bp.meet_with),
      minutes = coalesce(case when (x ->> 'minutes') ~ '^\d{1,3}$' and (x ->> 'minutes')::int between 5 and 600 then (x ->> 'minutes')::int end, bp.minutes),
      link = coalesce(case when length(x ->> 'link') <= 500 and (x ->> 'link') ~ '^https://\S+$' then x ->> 'link' end, bp.link),
      price = coalesce(public.bp_money(x ->> 'price'), bp.price),
      deposit = coalesce(public.bp_money(x ->> 'deposit'), bp.deposit),
      won_by = case when src = 'Deal Desk' then coalesce(left(nullif(trim(coalesce(x ->> 'won_by', x ->> 'chat', '')), ''), 120), bp.won_by, left(who_default, 120)) else bp.won_by end,
      lead_notion_id = coalesce(bp.lead_notion_id, case when nid ~ '^[0-9a-f]{32}$' then nid end)
     where bp.id = pid and bp.status = 'open';
  end if;
  return pid;
end;
$$;
revoke execute on function public.bp_import_one(jsonb, text, text) from public, anon, authenticated;
grant execute on function public.bp_import_one(jsonb, text, text) to service_role;

-- 0054's booking_proposals_import, taking the scanner's new sources too.
create or replace function public.booking_proposals_import(rows jsonb)
returns int
language plpgsql security definer set search_path = public as $$
declare
  x jsonb;
  before_n int := (select count(*) from booking_proposals);
begin
  if jsonb_typeof(rows) <> 'array' then return 0; end if;
  for x in select e from jsonb_array_elements(rows) with ordinality a(e, i) where jsonb_typeof(e) = 'object' and i <= 200 loop
    continue when coalesce(x ->> 'source', '') not in ('Messages', 'Deal Desk', 'WhatsApp', 'Gmail', 'Thumbtack', 'Instagram', 'Slack');
    perform public.bp_import_one(x, x ->> 'source');
  end loop;
  perform public.auto_book_run();
  return (select count(*) from booking_proposals) - before_n;
end;
$$;
revoke execute on function public.booking_proposals_import(jsonb) from public, anon, authenticated;
grant execute on function public.booking_proposals_import(jsonb) to service_role;

-- 0065's agent_feed_import, plus: a booking envelope with data.id is keyed on that id (ref bk:<id>),
-- so the same agent re-sending it updates the same report and the same grey ticket.
create or replace function public.agent_feed_import(rows jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  rem jsonb;
  rest jsonb;
  out jsonb;
begin
  if jsonb_typeof(rows) <> 'array' then return public.agent_feed_import_core(rows); end if;
  select coalesce(jsonb_agg(case when jsonb_typeof(e) = 'object' and lower(trim(coalesce(e ->> 'kind', ''))) = 'booking'
                                      and jsonb_typeof(e -> 'data') = 'object' and nullif(trim(coalesce(e -> 'data' ->> 'id', '')), '') is not null
                                 then e || jsonb_build_object('ref', 'bk:' || left(trim(e -> 'data' ->> 'id'), 190)) else e end order by i), '[]'::jsonb)
    into rows from jsonb_array_elements(rows) with ordinality a(e, i) where i <= 200;
  select coalesce(jsonb_agg(e order by i), '[]'::jsonb) into rem
    from jsonb_array_elements(rows) with ordinality a(e, i)
   where i <= 200 and jsonb_typeof(e) = 'object' and jsonb_typeof(e -> 'data') = 'object'
     and (e -> 'data' ? 'command_id' or e -> 'data' ? 'agents' or e -> 'data' ? 'mac');
  select coalesce(jsonb_agg(e order by i), '[]'::jsonb) into rest
    from jsonb_array_elements(rows) with ordinality a(e, i)
   where not (jsonb_typeof(e) = 'object' and public.remote_is_runner(e ->> 'agent')
              and (e -> 'data' ? 'command_id' or e -> 'data' ? 'agents' or e -> 'data' ? 'mac'));
  out := public.agent_feed_import_core(rest);
  if jsonb_array_length(rem) > 0 then out := out || jsonb_build_object('remote', public.remote_import(rem)); end if;
  return out;
end;
$$;
revoke execute on function public.agent_feed_import(jsonb) from public, anon, authenticated;
grant execute on function public.agent_feed_import(jsonb) to service_role;
