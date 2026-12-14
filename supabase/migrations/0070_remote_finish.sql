-- 0070_remote_finish.sql — F59: every Remote press finishes (Zuhayr 12/13 9:51 PM: presses sat on
-- "Runner started" forever, "Mac: UNKNOWN").
--
--   * Answered by Slate at once (no Claude): Refresh, Who Owes Us, Schedule PDF, Morning Brief and
--     Usage Check. remote_instant() reads what Slate already has, and the press goes queued → running
--     → done in the same call, with a result card (lines, and a link for Schedule PDF) and a push.
--     Schedule PDF is a printable page: /print/schedule?t=<token> (remote_print_links, owner only,
--     24 hours; schedule_print(tok) gives the page its shoots and meetings, no money).
--   * Every other press except a drop waits for the hourly "Slate Remote helper" chat (:07 past,
--     8 AM–11 PM Central). It stays queued with the step "Queued · helper runs at 10:07 PM" (the next
--     :07 at least 2 minutes away; after 11:05 PM it says 8:07 AM) and helper_at. The helper's
--     envelopes (Inbox/Slate/remote-<id>.json) move it to running with its steps, then done / failed
--     with a push. It never says "Runner started". remote-fire (?sync=light) has brain-sync write
--     .tools/state/remote-queue.json within a minute of the press; remote_queue_export() is that list.
--   * Results come back fast: the light brain-sync run (.github/workflows/remote-sync.yml, every
--     15 minutes 8 AM–midnight, and on each press) imports only remote-*.json and writes the queue.
--   * Mac status: the helper's status envelope carries data.mac (online | asleep) and data.mac_seen_at
--     (the newest last run of a Mac-bound task). remote_runner.seen_at = when the Mac was last seen,
--     status_at = the helper's last status. remote_mac() is the line: "Mac: online · seen 12m ago",
--     "Mac: offline · last seen 4:10 PM", "Mac: not seen yet". Older than 2 hours = offline.
--   * Sweep (remote_sweep, pg_cron every 10 minutes through remote_commands_expire): picked / running
--     for 90 minutes with no result, or still queued 90 minutes after its helper run → failed
--     "Didn't finish. Press again." (+ push). The stuck "Runner started" presses on prod are cleared
--     once, here, without pushes.
--   * remote_sync_kick() only kicks for drops now (the API runner's files come in with the full sync).
-- Money: the result of Who Owes Us and Morning Brief carries amounts; remote_commands is owner-only.
-- The print page and the helper's queue carry none. Safe to run twice. Staging first; rls.sql must
-- print RLS OK.

-- ---------------------------------------------------------------- columns

alter table public.remote_commands add column if not exists link text;
alter table public.remote_commands drop constraint if exists remote_commands_link_check;
alter table public.remote_commands add constraint remote_commands_link_check
  check (link is null or (length(link) <= 300 and (link ~ '^https://' or link ~ '^/print/schedule\?t=[0-9a-f]{48}$')));
-- When the Remote helper is due to pick this press up (helper presses only).
alter table public.remote_commands add column if not exists helper_at timestamptz;
-- The helper's last status envelope (seen_at is now when the Mac itself was last seen).
alter table public.remote_runner add column if not exists status_at timestamptz;

-- ---------------------------------------------------------------- which press goes where

-- Answered by Slate at once.
create or replace function public.remote_is_instant(k text, t text) returns boolean
language sql immutable as $$ select coalesce(k = 'refresh' or (k = 'action' and t in ('owes', 'pdf', 'brief', 'usage')), false) $$;
-- Waits for the hourly helper chat: everything else but a drop (the API runner does drops).
create or replace function public.remote_for_helper(k text, t text) returns boolean
language sql immutable as $$ select coalesce(k <> 'drop', false) and not public.remote_is_instant(k, t) $$;
revoke execute on function public.remote_is_instant(text, text), public.remote_for_helper(text, text) from public, anon;
grant execute on function public.remote_is_instant(text, text), public.remote_for_helper(text, text) to authenticated, service_role;

-- Morning Brief and Usage Check no longer hand off to an agent (0065 sent them to Chief of Staff and
-- Systems Manager). Everything else as in 0065.
create or replace function public.remote_action_keys()
returns table (key text, label text, agents text[], risky boolean, sort int)
language sql immutable as $$
  values ('scan', 'Full Chat Scan', '{Booking Scanner}'::text[], false, 1), ('pdf', 'Schedule PDF', '{}'::text[], false, 2),
         ('leads', 'Find Leads', '{Researcher}'::text[], false, 3),
         ('follow', 'Send Follow-ups', '{Email Manager,Marketplace Closer}'::text[], true, 4),
         ('deposits', 'Chase Deposits', '{Deal Desk}'::text[], true, 5), ('audits', 'Build Audits', '{Audit Builder}'::text[], false, 6),
         ('owes', 'Who Owes Us', '{}'::text[], false, 7), ('callsheet', 'Crew Call Sheet', '{Chief of Staff}'::text[], true, 8),
         ('brief', 'Morning Brief', '{}'::text[], false, 9), ('usage', 'Usage Check', '{}'::text[], false, 10)
$$;
revoke execute on function public.remote_action_keys() from public, anon;
grant execute on function public.remote_action_keys() to authenticated, service_role;

-- ---------------------------------------------------------------- time helpers (Central)

-- The helper's next run after `at`: :07 past each hour, 8:07 AM to 11:07 PM Central, at least
-- 2 minutes away (the queue file has to reach the brain first).
create or replace function public.remote_helper_next(at timestamptz default now()) returns timestamptz
language plpgsql stable set search_path = public as $$
declare
  l timestamp := (at + interval '2 minutes') at time zone 'America/Chicago';
  c timestamp := date_trunc('hour', l) + interval '7 minutes';
begin
  if c < l then c := c + interval '1 hour'; end if;
  if extract(hour from c) < 8 then c := date_trunc('day', c) + interval '8 hours 7 minutes'; end if;
  return c at time zone 'America/Chicago';
end;
$$;

-- "10:07 PM" today, "Dec 12, 4:10 PM" another day (Central).
create or replace function public.remote_clock(ts timestamptz) returns text
language sql stable set search_path = public as $$
  select case when ts is null then null
              when (ts at time zone 'America/Chicago')::date = public.central_today() then to_char(ts at time zone 'America/Chicago', 'FMHH12:MI AM')
              else to_char(ts at time zone 'America/Chicago', 'Mon FMDD, FMHH12:MI AM') end
$$;

-- "just now", "12m ago", "1h 5m ago", "3d ago".
create or replace function public.remote_ago(ts timestamptz, at timestamptz default now()) returns text
language sql immutable as $$
  select case when m < 1 then 'just now' when m < 60 then m || 'm ago'
              when m < 1440 then (m / 60) || 'h' || case when m % 60 > 0 then ' ' || (m % 60) || 'm' else '' end || ' ago'
              else (m / 1440) || 'd ago' end
    from (select greatest(floor(extract(epoch from (at - ts)) / 60), 0)::int as m) x
$$;

-- The step a helper press shows while it waits.
create or replace function public.remote_helper_line(at timestamptz default now()) returns text
language sql stable set search_path = public as $$
  select 'Queued · helper runs at ' || to_char(public.remote_helper_next(at) at time zone 'America/Chicago', 'FMHH12:MI AM')
$$;
revoke execute on function public.remote_helper_next(timestamptz), public.remote_clock(timestamptz), public.remote_ago(timestamptz, timestamptz),
  public.remote_helper_line(timestamptz) from public, anon;
grant execute on function public.remote_helper_next(timestamptz), public.remote_clock(timestamptz), public.remote_ago(timestamptz, timestamptz),
  public.remote_helper_line(timestamptz) to authenticated, service_role;

-- ---------------------------------------------------------------- Mac status

-- { state: online | offline | none, text, seen_at }. Online = the helper said online, and both its
-- status and the Mac's last seen time are under 2 hours old. Server only (the instant answers);
-- the app draws the same rule from cockpit_panel().mac (src/lib/cockpit.ts macLine).
create or replace function public.remote_mac(at timestamptz default now()) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r remote_runner%rowtype;
begin
  select * into r from remote_runner where id = 1;
  if not found then return jsonb_build_object('state', 'none', 'text', 'Mac: not seen yet', 'seen_at', null); end if;
  if r.mac = 'online' and coalesce(r.status_at, r.seen_at) > at - interval '2 hours' and r.seen_at > at - interval '2 hours' then
    return jsonb_build_object('state', 'online', 'text', 'Mac: online · seen ' || public.remote_ago(r.seen_at, at), 'seen_at', r.seen_at);
  end if;
  return jsonb_build_object('state', 'offline', 'text', 'Mac: offline · last seen ' || public.remote_clock(r.seen_at), 'seen_at', r.seen_at);
end;
$$;
revoke execute on function public.remote_mac(timestamptz) from public, anon, authenticated;
grant execute on function public.remote_mac(timestamptz) to service_role;

-- The helper's envelopes may come from "Slate Remote helper" too: never an agent of their own.
create or replace function public.remote_is_runner(n text) returns boolean
language sql immutable as $$
  select lower(trim(coalesce(n, ''))) in ('remote runner', 'slate remote runner', 'mac runner', 'slate remote helper', 'remote helper')
$$;

-- ---------------------------------------------------------------- Schedule PDF: print links

create table if not exists public.remote_print_links (
  token      text primary key check (token ~ '^[0-9a-f]{48}$'),
  person_id  uuid not null references public.people (id) on delete cascade,
  cmd_id     uuid references public.remote_commands (id) on delete set null,
  days       int not null default 14 check (days between 1 and 31),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
alter table public.remote_print_links enable row level security;
revoke all on public.remote_print_links from public, anon, authenticated;
grant select on public.remote_print_links to authenticated;
grant select, insert, update, delete on public.remote_print_links to service_role;
drop policy if exists remote_print_links_owner_read on public.remote_print_links;
create policy remote_print_links_owner_read on public.remote_print_links for select to authenticated using (public.is_owner());

-- The print page's data for a link: { from, to, made_at, expires_at, events } (shoots and Zuhayr's
-- meetings, not cancelled, from cal_events: no money), or null when the token is unknown, expired or
-- its owner isn't an active owner. Anyone holding the link may open it (sign-in not needed: it is
-- opened in Safari to print), so the token is 192 random bits and lives 24 hours.
create or replace function public.schedule_print(tok text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare l remote_print_links%rowtype;
begin
  if coalesce(tok, '') !~ '^[0-9a-f]{48}$' then return null; end if;
  select x.* into l from remote_print_links x join people p on p.id = x.person_id
   where x.token = tok and x.expires_at > now() and p.active and p.role = 'owner';
  if not found then return null; end if;
  return jsonb_build_object('from', public.central_today(), 'to', public.central_today() + l.days - 1, 'made_at', l.created_at,
    'expires_at', l.expires_at,
    'events', coalesce((select jsonb_agg(e) from jsonb_array_elements(public.cal_events(l.days)) e where not coalesce((e ->> 'cancelled')::boolean, false)), '[]'::jsonb));
end;
$$;
revoke execute on function public.schedule_print(text) from public;
grant execute on function public.schedule_print(text) to anon, authenticated, service_role;

-- ---------------------------------------------------------------- the instant answers

-- One line per item, first line = the summary. Returns { result, link }. Server only.
create or replace function public.remote_instant_answer(k text, t text, cmd uuid, who uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  today date := public.central_today();
  t0 timestamptz := (public.central_today()::timestamp at time zone 'America/Chicago');
  r record;
  lines text[] := '{}';
  tok text;
  ev jsonb;
  n int;
  mac jsonb := public.remote_mac(now());
begin
  if k = 'action' and t = 'owes' then
    select count(*) as n, coalesce(sum(o.owed), 0) as total,
           string_agg(o.business || ' $' || to_char(o.owed, 'FM999,990'), ', ' order by o.owed desc) as who
      into r from (select l.business, public.cc_owed(l.pay_status, l.deposit, l.job_value, l.collected) as owed
                     from leads_mirror l
                    where coalesce(l.pay_status, '') ~ '(due|overdue)$' and coalesce(l.deal_stage, '') not in ('Lost', 'Closed-out')) o
     where o.owed > 0;
    return jsonb_build_object('result', case when r.n = 0 then 'Nobody owes us right now.'
                                             else '$' || to_char(r.total, 'FM999,990') || ' owed by ' || r.n || ': ' || r.who end);
  end if;

  if k = 'action' and t = 'pdf' then
    tok := encode(extensions.gen_random_bytes(24), 'hex');
    insert into remote_print_links (token, person_id, cmd_id, days, expires_at)
    values (tok, coalesce(who, (select p.id from people p where p.role = 'owner' and p.active order by p.created_at limit 1)), cmd, 14, now() + interval '24 hours');
    select coalesce(jsonb_agg(e), '[]'::jsonb) into ev from jsonb_array_elements(public.cal_events(14)) e where not coalesce((e ->> 'cancelled')::boolean, false);
    lines := array['Schedule, next 14 days: ' || (select count(*) from jsonb_array_elements(ev) e where e ->> 'kind' = 'shoot') || ' shoots, '
                   || (select count(*) from jsonb_array_elements(ev) e where e ->> 'kind' = 'meeting') || ' meetings. Open it, then Print or Save as PDF.'];
    lines := lines || array(select to_char(left(e ->> 'start', 10)::date, 'Dy Mon FMDD')
                                   || case when (e ->> 'all_day')::boolean then '' else ' · ' || public.remote_clock((e ->> 'start')::timestamptz) end
                                   || ' · ' || (e ->> 'title')
                              from jsonb_array_elements(ev) with ordinality x(e, i) where i <= 5 order by i);
    return jsonb_build_object('result', array_to_string(lines, E'\n'), 'link', '/print/schedule?t=' || tok);
  end if;

  if k = 'action' and t = 'brief' then
    for r in select d, case when d = today then 'Today' else 'Tomorrow' end as w,
                    (select count(*) from shoots s where s.day = d and s.status = 'scheduled') as n,
                    (select s.title || coalesce(' ' || coalesce(nullif(trim(s.call_time), ''), s.start_time), '') from shoots s
                      where s.day = d and s.status = 'scheduled' order by public.shoot_start_at(s.day, coalesce(nullif(trim(s.call_time), ''), s.start_time)) nulls last limit 1) as first
               from (values (today), (today + 1)) v(d) order by d loop
      lines := lines || (r.w || ': ' || case when r.n = 0 then 'no shoots' else r.n || case when r.n = 1 then ' shoot' else ' shoots' end || ' · first ' || r.first end);
    end loop;
    n := (select count(*) from booking_proposals p where p.status = 'open' and (p.day is null or p.day >= today));
    if n > 0 then lines := lines || ('Not confirmed on Schedule: ' || n); end if;
    n := (select count(*) from public.remote_hot_now() x where not exists (select 1 from remote_hot h where h.key = x.key and h.seen_at is not null));
    if n > 0 then lines := lines || ('Close it: ' || n || case when n = 1 then ' hot lead' else ' hot leads' end); end if;
    lines := lines || ('Waiting on you: ' || (select count(*) from public.remote_card(null)) || ' to approve, '
                       || (select count(*) from public.remote_decision(null)) || ' decisions');
    select count(*) as n, coalesce(sum(o.owed), 0) as total into r
      from (select public.cc_owed(l.pay_status, l.deposit, l.job_value, l.collected) as owed from leads_mirror l
             where coalesce(l.pay_status, '') ~ '(due|overdue)$' and coalesce(l.deal_stage, '') not in ('Lost', 'Closed-out')) o where o.owed > 0;
    lines := lines || case when r.n = 0 then 'Nobody owes us' else 'Owed: $' || to_char(r.total, 'FM999,990') || ' by ' || r.n end;
    lines := lines || (mac ->> 'text');
    return jsonb_build_object('result', 'Brief for ' || to_char(today, 'Dy Mon FMDD') || E'\n' || array_to_string(lines, E'\n'));
  end if;

  if k = 'action' and t = 'usage' then
    select count(*) as n, count(distinct x.agent_id) as a into r from agent_reports x where x.at >= t0;
    lines := lines || ('Agent reports today: ' || r.n || ' from ' || r.a || case when r.a = 1 then ' agent' else ' agents' end);
    lines := lines || ('Agents that ran today: ' || (select count(*) from agent_status s join sales_agents a on a.id = s.agent_id
                                                     join public.remote_agent_keys() kk on lower(kk.name) = lower(a.name) where s.last_run >= t0)
                       || ' of 8' || coalesce(' · last ' || (select string_agg(x.label || ' ' || public.remote_clock(x.last_run), ', ' order by x.last_run desc)
                            from (select kk.label, s.last_run from agent_status s join sales_agents a on a.id = s.agent_id
                                    join public.remote_agent_keys() kk on lower(kk.name) = lower(a.name)
                                   where s.last_run is not null order by s.last_run desc limit 3) x), ''));
    select count(*) as n, count(*) filter (where public.remote_is_instant(c.kind, c.target)) as i,
           count(*) filter (where public.remote_for_helper(c.kind, c.target)) as hp, count(*) filter (where c.status = 'failed') as f
      into r from remote_commands c where c.created_at >= t0 and c.id <> cmd;
    lines := lines || ('Remote presses today: ' || r.n || ' (' || r.i || ' answered here, ' || r.hp || ' for the helper, ' || r.f || ' failed)');
    select count(*) filter (where x.at >= t0) as n, max(x.at) as last into r
      from agent_reports x join sales_agents a on a.id = x.agent_id where a.name = 'Booking Scanner';
    lines := lines || ('Booking Scanner: ' || r.n || case when r.n = 1 then ' report today' else ' reports today' end
                       || coalesce(' · last ' || public.remote_clock(r.last), ''));
    lines := lines || ('Brain sync: ' || coalesce('last ' || public.remote_clock((select b.synced_at from brain_snapshot b where b.id = 1)), 'not yet'));
    lines := lines || (select 'Netlify credits: ' || left(c.value, 60) from app_config c where c.key = 'netlify_credits' and nullif(trim(c.value), '') is not null);
    lines := lines || (mac ->> 'text');
    return jsonb_build_object('result', array_to_string(array_remove(lines, null), E'\n'));
  end if;

  if k = 'refresh' then
    select count(*) filter (where s.state is distinct from 'paused') as on_, count(*) filter (where s.state = 'paused') as paused,
           count(*) filter (where s.state = 'failed') as failed, count(s.agent_id) as known, max(s.at) as last
      into r from public.remote_agent_keys() kk
      left join lateral (select a.id from sales_agents a where lower(a.name) = lower(kk.name) order by a.active desc, a.sort limit 1) a on true
      left join agent_status s on s.agent_id = a.id;
    lines := lines || case when r.known = 0 then 'Agents: no status from the helper yet'
                           else 'Agents: ' || r.on_ || ' on, ' || r.paused || ' paused' || case when r.failed > 0 then ', ' || r.failed || ' failed' else '' end end;
    lines := lines || ('Helper last reported: ' || coalesce(public.remote_ago(greatest(r.last, (select x.status_at from remote_runner x where x.id = 1))), 'never'));
    lines := lines || (mac ->> 'text');
    n := (select count(*) from remote_commands c where c.status in ('queued', 'picked', 'running') and public.remote_for_helper(c.kind, c.target));
    if n > 0 then lines := lines || ('Waiting for the helper: ' || n || ' · next run ' || to_char(public.remote_helper_next(now()) at time zone 'America/Chicago', 'FMHH12:MI AM')); end if;
    -- Pull any answers already in the brain (the light sync, about a minute).
    begin
      perform public.call_crewhub_function('remote-fire', '?sync=light');
    exception when others then null;
    end;
    return jsonb_build_object('result', array_to_string(lines, E'\n'));
  end if;
  return null;
end;
$$;
revoke execute on function public.remote_instant_answer(text, text, uuid, uuid) from public, anon, authenticated;
grant execute on function public.remote_instant_answer(text, text, uuid, uuid) to service_role;

-- Answer an instant press: running → done (result, link) or failed, and push Zuhayr either way.
create or replace function public.remote_instant(cmd uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  c remote_commands%rowtype;
  ans jsonb;
  o record;
begin
  select * into c from remote_commands x where x.id = cmd for update;
  if not found or c.status <> 'queued' then return; end if;
  update remote_commands x set status = 'running', picked_at = now(), steps = '["Reading it from Slate"]'::jsonb where x.id = cmd;
  begin
    ans := public.remote_instant_answer(c.kind, c.target, c.id, c.created_by);
    if ans is null or nullif(trim(coalesce(ans ->> 'result', '')), '') is null then raise exception 'EMPTY_ANSWER'; end if;
    update remote_commands x set status = 'done', done_at = now(), result = left(ans ->> 'result', 1000), link = ans ->> 'link',
           steps = '["Answered from Slate"]'::jsonb, payload = x.payload - '_body'
     where x.id = cmd;
  exception when others then
    update remote_commands x set status = 'failed', done_at = now(), error = 'Couldn''t read it. Press again.', payload = x.payload - '_body'
     where x.id = cmd;
  end;
  select * into c from remote_commands x where x.id = cmd;
  for o in select id from people where role = 'owner' and active loop
    perform public.notify(o.id, 'remote', case when c.status = 'done' then 'Done: ' else 'Failed: ' end || public.remote_label(c.kind, c.target, c.payload),
      left(replace(coalesce(case when c.status = 'done' then c.result else c.error end, ''), E'\n', ' · '), 200), '?tab=remote', 'remote:' || cmd);
  end loop;
end;
$$;
revoke execute on function public.remote_instant(uuid) from public, anon, authenticated;
grant execute on function public.remote_instant(uuid) to service_role;

-- BEFORE INSERT, after remote_commands_in (triggers fire by name): the server alone sets the new
-- columns (a plain owner insert can't bring its own link or helper time).
create or replace function public.remote_commands_z_reset() returns trigger
language plpgsql set search_path = public as $$
begin
  new.link := null;
  new.helper_at := null;
  return new;
end;
$$;
revoke execute on function public.remote_commands_z_reset() from public, anon, authenticated;
drop trigger if exists remote_commands_z_reset on public.remote_commands;
create trigger remote_commands_z_reset before insert on public.remote_commands for each row execute function public.remote_commands_z_reset();

-- ---------------------------------------------------------------- after insert (0065, routed)

-- 0065's AFTER INSERT with the routing: instant presses are answered here; helper presses get their
-- "Queued · helper runs at …" step and helper_at, and remote-fire (?sync=light) has brain-sync write
-- the queue file now; a drop still goes to the API runner (remote-fire ?cmd=). Handoffs, card closes
-- and the wake mark as before.
create or replace function public.remote_commands_after() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  body text := new.payload ->> '_body';
  nm text;
  cid uuid;
  first_id uuid;
  helper boolean := public.remote_for_helper(new.kind, new.target);
begin
  if public.remote_is_instant(new.kind, new.target) then
    perform public.remote_instant(new.id);
    return null;
  end if;

  if body is not null then
    for nm in select jsonb_array_elements_text(new.payload -> 'agents') loop
      insert into agent_commands (agent_id, kind, body, urgent, remote_id, created_by)
      select a.id, 'remote', left(body, 2000), true, new.id, new.created_by from sales_agents a where a.id = public.remote_agent_id(nm)
      returning id into cid;
      first_id := coalesce(first_id, cid);
    end loop;
  end if;

  -- An agent report card is closed once Zuhayr decides (Approve/Edit = done, Reject = dismissed).
  if new.kind in ('approve', 'edit', 'reject', 'decide') and new.target like 'rep:%' then
    update agent_reports set state = case when new.kind = 'reject' then 'dismissed' else 'done' end, decided_at = now()
     where id::text = substr(new.target, 5) and state = 'open';
  end if;
  if new.kind = 'wake' then
    insert into remote_hot (key, seen_at) values (new.target, now()) on conflict (key) do update set seen_at = now();
  end if;

  update remote_commands x set agent_command_id = first_id, payload = x.payload - '_body',
         helper_at = case when helper then public.remote_helper_next(now()) end,
         steps = case when helper then jsonb_build_array(public.remote_helper_line(now())) else x.steps end
   where x.id = new.id;
  begin
    if helper then perform public.call_crewhub_function('remote-fire', '?sync=light');
    else perform public.call_crewhub_function('remote-fire', '?cmd=' || new.id); end if;
  exception when others then null; -- a kick must never undo the press
  end;
  if first_id is not null then perform public.sales_desk_kick(); end if;
  return null;
end;
$$;
revoke execute on function public.remote_commands_after() from public, anon, authenticated;

-- remote-fire's answer (0066): only a drop is sent to the API runner now. A helper press stays
-- queued whatever an older remote-fire says (no "Runner started" for those).
create or replace function public.remote_fired(cmd uuid, ok boolean, session_url text default null, error text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  if ok then
    update remote_commands c set status = 'picked', picked_at = now(),
           session_url = case when remote_fired.session_url ~ '^https://' then left(remote_fired.session_url, 300) end,
           steps = c.steps || '["Runner started"]'::jsonb
     where c.id = cmd and c.status = 'queued' and not public.remote_for_helper(c.kind, c.target);
  else
    update remote_commands c set status = 'failed', done_at = now(), error = left(coalesce(remote_fired.error, 'The runner did not start.'), 500)
     where c.id = cmd and c.status = 'queued';
  end if;
end;
$$;
revoke execute on function public.remote_fired(uuid, boolean, text, text) from public, anon, authenticated;
grant execute on function public.remote_fired(uuid, boolean, text, text) to service_role;

-- The press RPC (0065) also returns steps, link, label, helper_at and done_at, so the app can show
-- the result card of an instant press and the helper time without a second read.
create or replace function public.remote_press(kind text, target text, payload jsonb default '{}'::jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  rid uuid;
  c remote_commands%rowtype;
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  insert into remote_commands (kind, target, payload)
  values (remote_press.kind, coalesce(nullif(trim(remote_press.target), ''), 'auto'), coalesce(remote_press.payload, '{}'::jsonb))
  returning id into rid;
  select * into c from remote_commands x where x.id = rid;
  return jsonb_build_object('id', c.id, 'kind', c.kind, 'target', c.target, 'status', c.status, 'agents', c.payload -> 'agents',
                            'label', public.remote_label(c.kind, c.target, c.payload), 'steps', c.steps, 'result', c.result, 'error', c.error,
                            'link', c.link, 'helper_at', c.helper_at, 'created_at', c.created_at, 'picked_at', c.picked_at, 'done_at', c.done_at);
end;
$$;
revoke execute on function public.remote_press(text, text, jsonb) from public, anon;
grant execute on function public.remote_press(text, text, jsonb) to authenticated;

-- ---------------------------------------------------------------- the helper's queue (brain-sync)

-- Open presses for the helper, oldest first: id, kind, target, label, payload (no amounts),
-- status, steps, helper_at, created_at. brain-sync writes it to .tools/state/remote-queue.json.
-- (brain-sync's own query asked for a `label` column that doesn't exist, which failed every prod run.)
create or replace function public.remote_queue_export() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'kind', c.kind, 'target', c.target, 'label', public.remote_label(c.kind, c.target, c.payload),
           'payload', public.remote_payload_public(c.payload), 'status', c.status, 'steps', c.steps,
           'helper_at', to_char(c.helper_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
           'created_at', to_char(c.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')) order by c.created_at), '[]'::jsonb)
    from remote_commands c
   where c.status in ('queued', 'picked', 'running') and public.remote_for_helper(c.kind, c.target)
     and c.created_at > now() - interval '2 days'
$$;
revoke execute on function public.remote_queue_export() from public, anon, authenticated;
grant execute on function public.remote_queue_export() to service_role;

-- ---------------------------------------------------------------- helper envelopes (0065, Mac)

-- 0065's remote_import with the Mac part: data.mac_seen_at (or the envelope time when the Mac is
-- online) is when the Mac was last seen; status_at is the helper's own last status.
create or replace function public.remote_import(rows jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  x jsonb;
  d jsonb;
  g jsonb;
  st text;
  cid uuid;
  aid uuid;
  ts timestamptz;
  ms timestamptz;
  mc text;
  stp jsonb;
  nc int := 0;
  na int := 0;
  nr int := 0;
  sk int := 0;
  c remote_commands%rowtype;
  o record;
begin
  if jsonb_typeof(rows) <> 'array' then return jsonb_build_object('commands', 0, 'agents', 0, 'runner', 0, 'skipped', 0); end if;
  for x in select e from jsonb_array_elements(rows) with ordinality a(e, i) where i <= 200 loop
    d := case when jsonb_typeof(x -> 'data') = 'object' then x -> 'data' else '{}'::jsonb end;
    begin ts := least(coalesce((x ->> 'at')::timestamptz, now()), now()); exception when others then ts := now(); end;

    -- The helper said how the Mac is.
    if d ? 'mac' then
      mc := case when d ->> 'mac' = 'asleep' then 'asleep' else 'online' end;
      begin ms := least((d ->> 'mac_seen_at')::timestamptz, now()); exception when others then ms := null; end;
      if ms is null and mc = 'online' then ms := ts; end if;
      insert into remote_runner (id, seen_at, mac, note, status_at)
      values (1, coalesce(ms, ts), mc, left(nullif(x ->> 'title', ''), 200), ts)
      on conflict (id) do update set
        seen_at = case when ms is not null then greatest(remote_runner.seen_at, ms) else remote_runner.seen_at end,
        mac = case when ts >= coalesce(remote_runner.status_at, remote_runner.seen_at) then mc else remote_runner.mac end,
        note = case when ts >= coalesce(remote_runner.status_at, remote_runner.seen_at) then left(nullif(x ->> 'title', ''), 200) else remote_runner.note end,
        status_at = greatest(coalesce(remote_runner.status_at, remote_runner.seen_at), ts);
      nr := nr + 1;
    end if;

    -- Agent status cards.
    if jsonb_typeof(d -> 'agents') = 'array' then
      for g in select e from jsonb_array_elements(d -> 'agents') with ordinality b(e, j) where j <= 20 loop
        aid := public.remote_agent_id(g ->> 'name');
        st := lower(coalesce(g ->> 'state', ''));
        if aid is null or st not in ('running', 'paused', 'failed', 'idle') then sk := sk + 1; continue; end if;
        insert into agent_status (agent_id, state, last_run, next_run, last_result, at)
        values (aid, st,
                case when (g ->> 'last_run') ~ '^\d{4}-\d{2}-\d{2}T' then (g ->> 'last_run')::timestamptz end,
                case when (g ->> 'next_run') ~ '^\d{4}-\d{2}-\d{2}T' then (g ->> 'next_run')::timestamptz end,
                left(nullif(trim(coalesce(g ->> 'last_result', '')), ''), 300), ts)
        on conflict (agent_id) do update set state = excluded.state, last_run = excluded.last_run, next_run = excluded.next_run,
                                             last_result = excluded.last_result, at = excluded.at
         where agent_status.at <= excluded.at;
        na := na + 1;
      end loop;
    end if;

    -- One press's progress.
    if (d ->> 'command_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      cid := (d ->> 'command_id')::uuid;
      st := lower(coalesce(d ->> 'status', ''));
      select * into c from remote_commands r where r.id = cid for update;
      if not found or st not in ('picked', 'running', 'done', 'failed') or c.status in ('done', 'failed') then sk := sk + 1; continue; end if;
      stp := case when jsonb_typeof(d -> 'steps') = 'array'
                  then (select coalesce(jsonb_agg(to_jsonb(left(s, 200)) order by n), '[]'::jsonb)
                          from jsonb_array_elements_text(d -> 'steps') with ordinality q(s, n) where n <= 20 and trim(s) <> '')
                  else c.steps end;
      update remote_commands r set
        status = st, steps = stp,
        picked_at = coalesce(r.picked_at, ts),
        done_at = case when st in ('done', 'failed') then ts end,
        result = case when st = 'done' then left(coalesce(nullif(trim(d ->> 'result'), ''), x ->> 'title'), 1000) else r.result end,
        error = case when st = 'failed' then left(coalesce(nullif(trim(d ->> 'error'), ''), x ->> 'title', 'Failed'), 500) else r.error end
       where r.id = cid;
      nc := nc + 1;
      if st in ('done', 'failed') then
        for o in select id from people where role = 'owner' and active loop
          perform public.notify(o.id, 'remote', case when st = 'done' then 'Done: ' else 'Failed: ' end || public.remote_label(c.kind, c.target, c.payload),
            left(coalesce(nullif(trim(d ->> case when st = 'done' then 'result' else 'error' end), ''), x ->> 'title', ''), 200), '?tab=remote', 'remote:' || cid);
        end loop;
      end if;
    end if;
  end loop;
  return jsonb_build_object('commands', nc, 'agents', na, 'runner', nr, 'skipped', sk);
end;
$$;
revoke execute on function public.remote_import(jsonb) from public, anon, authenticated;
grant execute on function public.remote_import(jsonb) to service_role;

-- ---------------------------------------------------------------- sweep stuck presses

-- Picked / running 90 minutes with no result, queued 90 minutes past its helper run, or (a drop)
-- queued 6 hours → failed, with a push unless quiet. Old print links go too. Returns how many failed.
create or replace function public.remote_sweep(quiet boolean default false) returns int
language plpgsql security definer set search_path = public as $$
declare
  r record;
  o record;
  n int := 0;
begin
  for r in
    update remote_commands c set status = 'failed', done_at = now(),
           error = case when c.status = 'queued' and c.helper_at is not null then 'The helper didn''t pick it up. Press again.'
                        when c.status = 'queued' then 'Didn''t start. Press again.'
                        else 'Didn''t finish. Press again.' end
     where (c.status in ('picked', 'running') and coalesce(c.picked_at, c.created_at) < now() - interval '90 minutes')
        or (c.status = 'queued' and c.helper_at is not null and c.helper_at < now() - interval '90 minutes')
        or (c.status = 'queued' and c.helper_at is null and c.created_at < now() - interval '6 hours')
    returning c.id, c.kind, c.target, c.payload, c.error
  loop
    n := n + 1;
    continue when quiet;
    for o in select id from people where role = 'owner' and active loop
      perform public.notify(o.id, 'remote', 'Failed: ' || public.remote_label(r.kind, r.target, r.payload), r.error, '?tab=remote', 'remote:' || r.id);
    end loop;
  end loop;
  delete from remote_print_links where expires_at < now() - interval '7 days';
  return n;
end;
$$;
revoke execute on function public.remote_sweep(boolean) from public, anon, authenticated;
grant execute on function public.remote_sweep(boolean) to service_role;

-- 0065's hourly expire becomes the sweep (same cron job name, every 10 minutes now).
create or replace function public.remote_commands_expire() returns int
language sql security definer set search_path = public as $$ select public.remote_sweep(false) $$;
revoke execute on function public.remote_commands_expire() from public, anon, authenticated;
grant execute on function public.remote_commands_expire() to service_role;

-- The full brain-sync kick (0065) is for drops only now: the API runner's answers sit on claude/*
-- branches, which only the full sync reads. Helper answers come in with the light sync.
create or replace function public.remote_sync_kick() returns boolean
language plpgsql security definer set search_path = public as $$
declare last timestamptz;
begin
  if not exists (select 1 from remote_commands c where c.kind = 'drop' and c.status in ('picked', 'running')
                   and c.created_at > now() - interval '6 hours') then return false; end if;
  perform pg_advisory_xact_lock(hashtext('remote_sync_kick'));
  select updated_at into last from app_config where key = 'remote_sync_at';
  if last is not null and last > now() - interval '2 minutes' then return false; end if;
  insert into app_config (key, value, updated_at) values ('remote_sync_at', now()::text, now())
  on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at;
  begin
    perform public.call_crewhub_function('remote-fire', '?sync=1');
  exception when others then null;
  end;
  return true;
end;
$$;
revoke execute on function public.remote_sync_kick() from public, anon, authenticated;
grant execute on function public.remote_sync_kick() to service_role;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'crewhub-remote-expire') then perform cron.unschedule('crewhub-remote-expire'); end if;
  perform cron.schedule('crewhub-remote-expire', '*/10 * * * *', 'select public.remote_commands_expire()');
end;
$$;

-- ---------------------------------------------------------------- clear today's stuck presses

-- Once, quietly (no pushes): presses the API runner "started" but can never finish, and anything
-- open past the sweep's limits. Helper presses still waiting get their helper time and step.
-- Safe to run twice (only open rows change).
update public.remote_commands c set status = 'failed', done_at = now(), error = 'Didn''t finish. Press again.'
 where c.status in ('queued', 'picked', 'running') and public.remote_for_helper(c.kind, c.target)
   and (c.session_url is not null or c.steps ? 'Runner started');
update public.remote_commands c set status = 'queued', picked_at = null, helper_at = public.remote_helper_next(now()),
       steps = jsonb_build_array(public.remote_helper_line(now()))
 where c.status in ('queued', 'picked') and public.remote_for_helper(c.kind, c.target) and c.helper_at is null
   and c.created_at > now() - interval '90 minutes';
update public.remote_commands c set helper_at = c.created_at
 where c.status in ('queued', 'picked') and public.remote_for_helper(c.kind, c.target) and c.helper_at is null;
select public.remote_sweep(true);
