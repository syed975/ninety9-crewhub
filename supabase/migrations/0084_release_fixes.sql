-- 0084_release_fixes.sql — found while reviewing F67 (0079) and F70 (0082). A new file because staging
-- already ran those. No new tables or policies, no money. Safe to run twice.
-- (Item 3 was dropped on 12/21: 0083_perfect already gives Health each agent's next run.)
--   1. Crew call push sent on the day itself never says "tomorrow".
--   2. Edit due push: a "(Thumbtack)" style private shoot never shows crew the client's name.
--   4. Agents board import: one bad row (like a next_run of Feb 30) is skipped. Before, it failed the
--      whole light sync on every run, Remote presses included.
--   5. Agents board import: an agent Slate doesn't know yet is added (like agent_feed_import, 0054).
--      Before, its file was dropped and moved to done/. Not flagged as new: nothing to approve.

-- ---------------------------------------------------------------- 1 + 2. crew pushes (0079)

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
                                       -- 0083: private by client, by its shoot, or by a "(Thumbtack)" style title (0020).
                                       case when p.role not in ('owner', 'partner')
                                            then public.public_title(k.title, coalesce(cl.private, false) or public.shoot_is_private(k.shoot_id), k.kind)
                                            else k.title end, v.today) m
     where k.part in ('edit', 'design') and k.status in ('grabbed', 'in_progress') and k.delivered_at is null
       and not k.is_test and k.due between d.d0 and d.d1
  )
  select * from (select * from c union all select * from r union all select * from e) a
   where a.at >= t0 and a.at <= t1
$$;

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
        -- 0083: spot taken or call moved after the 9 PM push: this goes out on the day itself, so not "tomorrow".
        if x.kind = 'crew_call' and (x.till at time zone 'America/Chicago')::date = (t at time zone 'America/Chicago')::date then
          x.title := regexp_replace(x.title, ' tomorrow$', '');
        end if;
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

-- ---------------------------------------------------------------- 4 + 5. agents board import (0082)

-- 0082's function becomes agent_progress_import_core (one row at a time from here on). On a second
-- run 0082 may have put its own version back under the old name; it's simply replaced below.
do $$
begin
  if to_regprocedure('public.agent_progress_import_core(jsonb)') is null then
    alter function public.agent_progress_import(jsonb) rename to agent_progress_import_core;
  end if;
end $$;
revoke execute on function public.agent_progress_import_core(jsonb) from public, anon, authenticated;
grant execute on function public.agent_progress_import_core(jsonb) to service_role;

-- Same input and answer as 0082 (at most 200 rows). A row that errors counts as skipped.
create or replace function public.agent_progress_import(rows jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  x jsonb;
  r jsonb;
  nm text;
  n_runs int := 0;
  n_wins int := 0;
  n_skip int := 0;
  unknown jsonb := '[]'::jsonb;
begin
  if jsonb_typeof(rows) = 'array' then
    for x in select e from jsonb_array_elements(rows) with ordinality a(e, i) where i <= 200 order by i loop
      begin
        nm := public.agent_clean_name(x ->> 'agent');
        if nm is not null and lower(coalesce(x ->> 'state', '')) in ('running', 'waiting', 'done', 'failed', 'idle')
           and public.agent_progress_agent(x ->> 'agent') is null then
          -- A slug from the file name ("signal-scout") gets a readable name; both match later on.
          if nm ~ '^[a-z0-9-]+$' then nm := initcap(replace(nm, '-', ' ')); end if;
          insert into sales_agents (name, kind, channel, owner_chat_match, active, sort, is_new)
          values (nm, 'ops', 'Agent progress', '{}', true, 500, false) on conflict (name) do nothing;
        end if;
        r := public.agent_progress_import_core(jsonb_build_array(x));
        n_runs := n_runs + (r ->> 'runs')::int;
        n_wins := n_wins + (r ->> 'wins')::int;
        n_skip := n_skip + (r ->> 'skipped')::int;
        unknown := unknown || (r -> 'unknown');
      exception when others then
        n_skip := n_skip + 1;
        raise warning 'agent progress row skipped (%): %', left(x ->> 'agent', 60), sqlerrm;
      end;
    end loop;
  end if;
  return jsonb_build_object('runs', n_runs, 'wins', n_wins, 'skipped', n_skip, 'unknown', unknown);
end;
$$;
revoke execute on function public.agent_progress_import(jsonb) from public, anon, authenticated;
grant execute on function public.agent_progress_import(jsonb) to service_role;
