-- 0079_crew_reminders.sql — F67: reminders to the crew, and Zuhayr's Sunday scorecard.
--
--   Four Autopilot switches (autopilot_switches, Remote → Autopilot → Reminders and Office →
--   Autopilot → Crew reminders), default ON, run by pg_cron every 5 minutes through crew_reminders().
--   Once-only keys in autopilot_marks, so nothing sends twice.
--     crew_call         2 h before call time (start time when there's none), each person holding a
--                       shoot spot: "<client> · call 2 PM", "<address> · <maps link> · Brief in Slate",
--                       opens the shoot. Never midnight–6 AM: a shoot with a call before 8 AM is sent
--                       at 9 PM the night before instead. Key per person and call time, so a moved
--                       call time sends again.            cc:<shoot>:<person>:<call epoch>
--                       Zuhayr is left out while his own call_time reminder (0068) is on.
--     raw_nudge         11 PM on the shoot day when no shoot spot is marked uploaded (the Pipeline's
--                       "Raw not uploaded" state: tickets.uploaded_at), each holder: "Upload ur raws
--                       for <client> tn, the edit's waiting". One more at 10 AM the next morning if
--                       it's still missing, then it stops.   rn:<shoot>:<person>:<day>, rn2:<shoot>:<person>
--     edit_nudge        10 AM the day before an edit/design ticket's due date and 10 AM on the due
--                       date, to whoever holds it, while it isn't delivered.   ed1|ed0:<ticket>:<due>
--     sunday_scorecard  Sunday 6 PM Central, Zuhayr only (push + Inbox, never Slack): this week booked
--                       and collected vs last week, month to date vs the goal (owner_money_settings),
--                       open quotes $ and win rate, and the 3 biggest moves (overdue deposits by $,
--                       stuck quotes by $, shoots in the next 7 days with an open spot).  sc:<day>
--                       The numbers come from stats_board() (0069/0076), called as Zuhayr.
--   crew_reminders_panel(): Zuhayr's view of the four switches and the crew pushes due in the next
--   36 hours (who, when, the exact text). No money in it.
--   Crew pushes use notification kind 'nudge' (Slack DM when linked, can be turned off on Me);
--   the scorecard uses kind 'scorecard' (push only).
-- No new tables. Safe to run twice. Staging first; supabase/tests/rls.sql (section 79) must print RLS OK.

-- ---------------------------------------------------------------- switches

insert into public.autopilot_switches (key, enabled) values
  ('crew_call', true), ('raw_nudge', true), ('edit_nudge', true), ('sunday_scorecard', true)
on conflict (key) do nothing;

-- ---------------------------------------------------------------- time rules

-- When a call-time push goes out for a call at call_at: 2 h before, or 9 PM the night before when
-- the call is before 8 AM (so nothing lands between midnight and 6 AM).
create or replace function public.cn_send_at(call_at timestamptz) returns timestamptz
language sql stable set search_path = public as $$
  select case when (call_at at time zone 'America/Chicago')::time < time '08:00'
              then (((call_at at time zone 'America/Chicago')::date - 1) + time '21:00') at time zone 'America/Chicago'
              else call_at - interval '2 hours' end
$$;
-- Midnight to 6 AM Central: no crew pushes.
create or replace function public.cn_quiet(t timestamptz) returns boolean
language sql stable as $$ select extract(hour from t at time zone 'America/Chicago') < 6 $$;
-- Maps search link for an address.
create or replace function public.cn_maps(place text) returns text
language sql stable set search_path = public as $$
  select case when nullif(trim(coalesce(place, '')), '') is not null
              then 'https://www.google.com/maps/search/?api=1&query=' || public.rm_urlq(trim(place)) end
$$;
revoke execute on function public.cn_send_at(timestamptz), public.cn_quiet(timestamptz), public.cn_maps(text) from public, anon;
grant execute on function public.cn_send_at(timestamptz), public.cn_quiet(timestamptz), public.cn_maps(text) to authenticated, service_role;

-- ---------------------------------------------------------------- message text (mirrored in _shared/crew_reminders.ts)

-- Call-time push. hhmm "14:00"; is_call false → "start"; early → "tomorrow" (sent the night before).
create or replace function public.cn_call_text(client text, hhmm text, is_call boolean, early boolean, place text,
                                               out title text, out body text)
language plpgsql stable set search_path = public as $$
declare
  p text := nullif(trim(coalesce(place, '')), '');
begin
  title := left(coalesce(client, 'Shoot') || ' · ' || case when is_call then 'call ' else 'start ' end
                || coalesce(public.rm_clock(hhmm), hhmm) || case when early then ' tomorrow' else '' end, 120);
  body := concat_ws(' · ', coalesce(p, 'No address yet'), public.cn_maps(p), 'Brief in Slate');
  if length(body) > 300 then body := concat_ws(' · ', left(p, 200), 'Maps and brief in Slate'); end if; -- very long address
end;
$$;
-- Raw upload push: 11 PM (tn) or the next morning.
create or replace function public.cn_raw_text(client text, morning boolean, out title text, out body text)
language sql immutable as $$
  select case when morning then 'Raws still not uploaded' else 'Raws not uploaded' end || ': ' || coalesce(client, 'your shoot'),
         'Upload ur raws for ' || coalesce(client, 'the shoot') || case when morning then ' today' else ' tn' end || ', the edit''s waiting'
$$;
-- Edit due push: the day before (tomorrow) or on the day.
create or replace function public.cn_edit_text(client text, what text, today boolean, out title text, out body text)
language sql immutable as $$
  select 'Edit due ' || case when today then 'today' else 'tomorrow' end || ': ' || coalesce(client, what, 'your edit'),
         coalesce(nullif(trim(what), '') || ' · ', '') || 'Deliver it in Slate when it''s done'
$$;
revoke execute on function public.cn_call_text(text, text, boolean, boolean, text), public.cn_raw_text(text, boolean),
  public.cn_edit_text(text, text, boolean) from public, anon;
grant execute on function public.cn_call_text(text, text, boolean, boolean, text), public.cn_raw_text(text, boolean),
  public.cn_edit_text(text, text, boolean) to authenticated, service_role;

-- The client name this person may see: the real one for Zuhayr and the partner, and for crew unless
-- the client is private (then the same public title the shoot page shows crew, 0020).
create or replace function public.cn_client(shoot uuid, person uuid) returns text
language sql stable security definer set search_path = public as $$
  select case when exists (select 1 from people p where p.id = person and p.role in ('owner', 'partner')) or not public.shoot_is_private(s.id)
              then public.rm_client(s.id) else public.public_title(s.title, true, s.kind) end
    from shoots s where s.id = shoot
$$;
revoke execute on function public.cn_client(uuid, uuid) from public, anon, authenticated;
grant execute on function public.cn_client(uuid, uuid) to service_role;

-- ---------------------------------------------------------------- the plan

-- Every crew push due between t0 and t1: kind (crew_call | raw_nudge | edit_nudge = its switch),
-- once key, who, when it's due (at) and until when it may still go (till), the text and the link.
-- Uses today's state (uploaded / delivered / who holds the spot), so a fixed thing drops out.
-- Server only (crew_reminders sends from it, crew_reminders_panel shows it to Zuhayr).
create or replace function public.cn_plan(t0 timestamptz, t1 timestamptz)
returns table (kind text, key text, person_id uuid, at timestamptz, till timestamptz, title text, body text, link text, ref text)
language sql stable security definer set search_path = public as $$
  with d as (select (t0 at time zone 'America/Chicago')::date - 1 as d0, (t1 at time zone 'America/Chicago')::date + 2 as d1),
  -- who holds a shoot spot on each shoot (one row per person)
  held as (
    select distinct k.shoot_id, k.person_id from tickets k join people p on p.id = k.person_id and p.active
     where k.part = 'shoot' and k.status in ('grabbed', 'in_progress', 'done') and not k.is_test and k.person_id is not null
  ),
  calls as (
    select s.id, s.place, public.rm_call_at(s.day, s.call_time, s.start_time) as call_at,
           coalesce(public.ab_time(s.call_time), public.ab_time(s.start_time)) as hhmm,
           public.ab_time(s.call_time) is not null as is_call
      from shoots s, d where s.status = 'scheduled' and s.day between d.d0 and d.d1
  ),
  c as (
    select 'crew_call'::text as kind,
           'cc:' || x.id || ':' || h.person_id || ':' || extract(epoch from x.call_at)::bigint as key,
           h.person_id, public.cn_send_at(x.call_at) as at, x.call_at as till,
           m.title, m.body, '?tab=schedule&shoot=' || x.id as link, 'crewcall:' || x.id as ref
      from calls x join held h on h.shoot_id = x.id join people p on p.id = h.person_id,
           lateral public.cn_call_text(public.cn_client(x.id, h.person_id), x.hhmm, x.is_call,
                                       (x.call_at at time zone 'America/Chicago')::time < time '08:00', x.place) m
     where x.call_at is not null
       and not (p.role = 'owner' and public.ap2_on('call_time')) -- Zuhayr gets his own (0068)
  ),
  raws as (
    select s.id, s.day from shoots s, d
     where s.status in ('scheduled', 'done') and s.day between d.d0 and d.d1
       and not exists (select 1 from tickets k where k.shoot_id = s.id and k.part = 'shoot' and not k.is_test
                         and k.status <> 'cancelled' and k.uploaded_at is not null)
  ),
  r as (
    select 'raw_nudge'::text, v.key, h.person_id, v.at, v.at + interval '1 hour', m.title, m.body,
           '?tab=schedule&shoot=' || x.id, 'raw:' || x.id
      from raws x join held h on h.shoot_id = x.id,
           lateral (values
             ('rn:' || x.id || ':' || h.person_id || ':' || x.day, (x.day + time '23:00') at time zone 'America/Chicago', false),
             ('rn2:' || x.id || ':' || h.person_id, (x.day + 1 + time '10:00') at time zone 'America/Chicago', true)) v(key, at, morning),
           lateral public.cn_raw_text(public.cn_client(x.id, h.person_id), v.morning) m
  ),
  e as (
    select 'edit_nudge'::text, v.key, k.person_id, v.at, v.at + interval '1 hour', m.title, m.body,
           '?tab=jobs&section=edit&ticket=' || k.id, 'editdue:' || k.id
      from tickets k join people p on p.id = k.person_id and p.active
      left join clients cl on cl.id = k.client_id, d,
           lateral (values
             ('ed1:' || k.id || ':' || k.due, (k.due - 1 + time '10:00') at time zone 'America/Chicago', false),
             ('ed0:' || k.id || ':' || k.due, (k.due + time '10:00') at time zone 'America/Chicago', true)) v(key, at, today),
           lateral public.cn_edit_text(coalesce(case when k.shoot_id is not null then public.cn_client(k.shoot_id, k.person_id) end,
                                                case when not coalesce(cl.private, false) or p.role in ('owner', 'partner') then cl.name end),
                                       case when coalesce(cl.private, false) and p.role not in ('owner', 'partner')
                                            then public.public_title(k.title, true, k.kind) else k.title end, v.today) m
     where k.part in ('edit', 'design') and k.status in ('grabbed', 'in_progress') and k.delivered_at is null
       and not k.is_test and k.due between d.d0 and d.d1
  )
  select * from (select * from c union all select * from r union all select * from e) a
   where a.at >= t0 and a.at <= t1
$$;
revoke execute on function public.cn_plan(timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.cn_plan(timestamptz, timestamptz) to service_role;

-- ---------------------------------------------------------------- send

-- pg_cron every 5 minutes. Sends each due crew push once (switch on, at <= now < till, not
-- midnight–6 AM), then the Sunday scorecard. One failing part never stops the other.
-- Returns {"crew_call": n, "raw_nudge": n, "edit_nudge": n, "sunday_scorecard": 0|1}.
create or replace function public.crew_reminders(at timestamptz default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  t timestamptz := coalesce(at, now());
  x record;
  n jsonb := '{"crew_call": 0, "raw_nudge": 0, "edit_nudge": 0}'::jsonb;
  k text;
begin
  begin
    if not public.cn_quiet(t) then
      for x in select * from public.cn_plan(t - interval '1 day', t) p order by p.at loop
        continue when not public.ap2_on(x.kind) or t >= x.till;
        continue when not public.autopilot_claim(x.key);
        perform public.notify(x.person_id, 'nudge', x.title, x.body, x.link, x.ref);
        n := jsonb_set(n, array[x.kind], to_jsonb((n ->> x.kind)::int + 1));
      end loop;
    end if;
    foreach k in array array['crew_call', 'raw_nudge', 'edit_nudge'] loop
      perform public.rm_ran(k, case when (n ->> k)::int > 0 then 'Sent ' || (n ->> k) || ' ' || public.ap_day((t at time zone 'America/Chicago')::date)
                                                              || ' ' || to_char(t at time zone 'America/Chicago', 'FMHH12:MI AM') end);
    end loop;
  exception when others then
    n := n || '{"error": true}'::jsonb;
    begin perform public.ap2_ran('crew_call', 'Error: ' || left(sqlerrm, 200)); exception when others then null; end;
  end;
  begin
    n := n || jsonb_build_object('sunday_scorecard', public.sunday_scorecard(t));
  exception when others then
    n := n || '{"sunday_scorecard": "error"}'::jsonb;
    begin perform public.ap2_ran('sunday_scorecard', 'Error: ' || left(sqlerrm, 200)); exception when others then null; end;
  end;
  return n;
end;
$$;

-- ---------------------------------------------------------------- Sunday scorecard

-- "$12K" for round thousands, else "$12,500".
create or replace function public.sc_k(n numeric) returns text
language sql immutable set search_path = public as $$
  select case when n >= 1000 and round(n) % 1000 = 0 then '$' || (round(n) / 1000)::bigint || 'K' else public.ap_usd(n) end
$$;
-- The scorecard text from its numbers:
--   {"wk": {"booked", "collected"}, "lw": {...}, "mtd", "goal", "quotes": {"n", "value"}, "win_rate", "moves": [..]}
-- Mirrored in _shared/crew_reminders.ts (scorecardText) and unit tested there.
create or replace function public.sc_text(j jsonb, out title text, out body text)
language plpgsql immutable set search_path = public as $$
declare
  mv text;
  goal numeric := nullif((j ->> 'goal')::numeric, 0);
begin
  title := 'Week: ' || public.ap_usd((j -> 'wk' ->> 'booked')::numeric) || ' booked · '
           || public.ap_usd((j -> 'wk' ->> 'collected')::numeric) || ' collected';
  select string_agg(i || ') ' || m, ' ' order by i) into mv
    from jsonb_array_elements_text(coalesce(j -> 'moves', '[]'::jsonb)) with ordinality a(m, i);
  body := concat_ws(' ',
    'Last week ' || public.ap_usd((j -> 'lw' ->> 'booked')::numeric) || ' · ' || public.ap_usd((j -> 'lw' ->> 'collected')::numeric) || '.',
    'Month: ' || public.ap_usd((j ->> 'mtd')::numeric) || coalesce(' of ' || public.sc_k(goal)
      || ' (' || round(100 * coalesce((j ->> 'mtd')::numeric, 0) / goal) || '%)', '') || '.',
    'Pipeline: ' || coalesce((j -> 'quotes' ->> 'n')::int, 0) || case when coalesce((j -> 'quotes' ->> 'n')::int, 0) = 1 then ' quote, ' else ' quotes, ' end
      || public.ap_usd((j -> 'quotes' ->> 'value')::numeric) || coalesce(' · win rate ' || (j ->> 'win_rate') || '%', '') || '.',
    'Moves: ' || coalesce(mv, 'nothing urgent') || '.');
end;
$$;
revoke execute on function public.sc_k(numeric), public.sc_text(jsonb) from public, anon;
grant execute on function public.sc_k(numeric), public.sc_text(jsonb) to authenticated, service_role;

-- The 3 biggest moves today: the largest overdue deposit, the largest stuck quote (no change in
-- Notion for 7+ days) and the next shoot within 7 days with an open spot first, then the rest of
-- each list in that order until there are 3. Server only (money).
create or replace function public.sc_moves(today date default null) returns text[]
language sql stable security definer set search_path = public as $$
  with d as (select coalesce(today, public.central_today()) as d0),
  dep as (
    select left(public.owe_name(l.business, l.lead_contact), 24) || ' deposit ' || public.ap_usd(o.owed) || ' overdue' as line,
           row_number() over (order by o.owed desc, l.business) as rn
      from leads_mirror l, lateral (select public.cc_owed(l.pay_status, l.deposit, l.job_value, l.collected) as owed) o
     where l.pay_status = 'Deposit overdue' and coalesce(l.deal_stage, '') not in ('Lost', 'Closed-out') and o.owed > 0
  ),
  q as (
    select left(public.owe_name(l.business, l.lead_contact), 24) || ' quote ' || public.ap_usd(l.job_value) || ' stuck '
           || (d.d0 - (l.edited_at at time zone 'America/Chicago')::date) || ' days' as line,
           row_number() over (order by l.job_value desc nulls last, l.business) as rn
      from leads_mirror l, d
     where (l.status = 'Proposal sent' or l.deal_stage = 'Quoted')
       and coalesce(l.status, '') not in ('Won', 'Lost') and coalesce(l.deal_stage, '') not in ('Lost', 'Deposit', 'Booked', 'Delivered', 'Closed-out')
       and coalesce(l.job_value, 0) > 0 and l.edited_at < now() - interval '7 days'
  ),
  sh as (
    select left(public.rm_client(s.id), 24) || ' ' || public.ap_day(s.day) || ' has '
           || case when public.rm_crew(s.id) is null then 'no crew' else public.rm_open_parts(s.id) || ' open' end as line,
           row_number() over (order by s.day, public.shoot_start_at(s.day, s.start_time) nulls last, s.id) as rn
      from shoots s, d
     where s.status = 'scheduled' and s.day between d.d0 and d.d0 + 6 and public.rm_open_parts(s.id) > 0
  ),
  allm as (
    select line, rn, 1 as src from dep union all select line, rn, 2 from q union all select line, rn, 3 from sh
  )
  select coalesce(array_agg(line order by (rn > 1), rn, src), '{}') from (
    select line, rn, src from allm order by (rn > 1), rn, src limit 3) x
$$;
revoke execute on function public.sc_moves(date) from public, anon, authenticated;
grant execute on function public.sc_moves(date) to service_role;

-- The scorecard's numbers, from stats_board() as Zuhayr (it checks is_owner(), and pg_cron has no
-- signed-in user). The caller's claims are put back before returning. null when there's no owner
-- with a login. Server only.
create or replace function public.sc_numbers(today date default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid;
  old text := current_setting('request.jwt.claims', true);
  wk jsonb;
  mo jsonb;
begin
  select p.auth_user_id into uid from people p where p.role = 'owner' and p.active and p.auth_user_id is not null order by p.created_at limit 1;
  if uid is null then return null; end if;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', uid, 'role', 'authenticated')::text, true);
  begin
    wk := public.stats_board('{"period": "week"}'::jsonb);
    mo := public.stats_board('{"period": "month"}'::jsonb);
  exception when others then
    perform set_config('request.jwt.claims', coalesce(old, ''), true);
    raise;
  end;
  perform set_config('request.jwt.claims', coalesce(old, ''), true);
  if wk is null or mo is null then return null; end if;
  return jsonb_build_object(
    'wk', jsonb_build_object('booked', coalesce((wk -> 'w' -> 7 ->> 'booked')::numeric, 0), 'collected', coalesce((wk -> 'w' -> 7 ->> 'collected')::numeric, 0)),
    'lw', jsonb_build_object('booked', coalesce((wk -> 'w' -> 6 ->> 'booked')::numeric, 0), 'collected', coalesce((wk -> 'w' -> 6 ->> 'collected')::numeric, 0)),
    'mtd', coalesce((mo -> 'w' -> 7 ->> 'collected')::numeric, 0),
    'goal', coalesce((mo ->> 'goal_month')::numeric, public.remote_goal()),
    'quotes', jsonb_build_object('n', coalesce((wk -> 'now' -> 'open_quotes' ->> 'n')::int, 0), 'value', coalesce((wk -> 'now' -> 'open_quotes' ->> 'value')::numeric, 0)),
    'win_rate', wk -> 'now' -> 'win_rate_180',
    'moves', to_jsonb(public.sc_moves(today)));
end;
$$;
revoke execute on function public.sc_numbers(date) from public, anon, authenticated;
grant execute on function public.sc_numbers(date) to service_role;

-- Sunday 6:00–6:59 PM Central, once: the scorecard to every active owner (kind 'scorecard', opens
-- Stats). Returns 1 when sent.
create or replace function public.sunday_scorecard(at timestamptz default null) returns int
language plpgsql security definer set search_path = public as $$
declare
  t timestamptz := coalesce(at, now());
  loc timestamp := t at time zone 'America/Chicago';
  j jsonb;
  m record;
  o record;
begin
  if not public.ap2_on('sunday_scorecard') then return 0; end if;
  if extract(dow from loc) <> 0 or extract(hour from loc) <> 18 then perform public.rm_ran('sunday_scorecard'); return 0; end if;
  if exists (select 1 from autopilot_marks where key = 'sc:' || loc::date) then perform public.rm_ran('sunday_scorecard'); return 0; end if;
  j := public.sc_numbers(loc::date);
  if j is null then perform public.rm_ran('sunday_scorecard', 'No owner login to read Stats as'); return 0; end if;
  if not public.autopilot_claim('sc:' || loc::date) then return 0; end if;
  select * into m from public.sc_text(j);
  for o in select id from people where role = 'owner' and active loop
    perform public.notify(o.id, 'scorecard', m.title, m.body, '?tab=stats', 'scorecard:' || loc::date);
  end loop;
  perform public.rm_ran('sunday_scorecard', 'Sent ' || public.ap_day(loc::date) || ': ' || substr(m.title, 7));
  return 1;
end;
$$;
revoke execute on function public.sunday_scorecard(timestamptz), public.crew_reminders(timestamptz) from public, anon, authenticated;
grant execute on function public.sunday_scorecard(timestamptz), public.crew_reminders(timestamptz) to service_role;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'crewhub-crew-reminders') then perform cron.unschedule('crewhub-crew-reminders'); end if;
  perform cron.schedule('crewhub-crew-reminders', '*/5 * * * *', 'select public.crew_reminders()');
end;
$$;

-- ---------------------------------------------------------------- Zuhayr's panel

-- The four switches and the crew pushes from 6 h ago to 36 h ahead: when, who, kind, title, body,
-- sent (its once key is taken) and off (its switch is off). Owner only; no money.
create or replace function public.crew_reminders_panel() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  t timestamptz := now();
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  return jsonb_build_object(
    'switches', coalesce((select jsonb_agg(jsonb_build_object('key', s.key, 'enabled', s.enabled, 'last_run_at', s.last_run_at, 'last_result', s.last_result)
                           order by array_position(array['crew_call', 'raw_nudge', 'edit_nudge', 'sunday_scorecard'], s.key))
                           from autopilot_switches s where s.key in ('crew_call', 'raw_nudge', 'edit_nudge', 'sunday_scorecard')), '[]'::jsonb),
    'next', coalesce((select jsonb_agg(jsonb_build_object('at', p.at, 'kind', p.kind, 'who', public.first_name(p.person_id),
                        'title', p.title, 'body', p.body, 'link', p.link,
                        'sent', exists (select 1 from autopilot_marks m where m.key = p.key), 'off', not public.ap2_on(p.kind))
                        order by p.at, public.first_name(p.person_id))
                       from (select * from public.cn_plan(t - interval '6 hours', t + interval '36 hours') limit 60) p), '[]'::jsonb));
end;
$$;
revoke execute on function public.crew_reminders_panel() from public, anon;
grant execute on function public.crew_reminders_panel() to authenticated, service_role;
