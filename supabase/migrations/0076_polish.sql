-- 0076 F64 polish. Six fixes, no new tables.
--
--   1. Needs you (Home): agent asks (tasks agents sent to Slate) older than 7 days expire: state
--      'expired', decided_at set, still listed in the agent's feed (agent_feed). pg_cron runs
--      agent_reports_expire() hourly; feed_needs() also leaves them out at once. "Later" on an ask
--      (agent_report_snooze) hides it from Needs you for a day (snoozed_until). Home groups every
--      agent ask into one "Agents need you (N)" card; N counts open, not-snoozed asks only.
--   2. Who owes us: the client's short name instead of the raw Notion title. owe_name(): Lead
--      Contact (new leads_mirror.lead_contact, from the Leads "Lead Contact" property), else the
--      name inside "– Name," of the title, else its first 40 characters. Used by cockpit_panel()
--      (Remote money panel), stats_board() (Stats outstanding) and remote_instant_answer()
--      (Who Owes Us and Morning Brief, now one line per client: name, amount, due date, status).
--   4. Pipeline speed: pipeline_rows / pipeline_board / pipeline_stuck / pipeline_deal (and
--      autopilot_page) run with jit off. Locally at 3x data JIT compiling was ~2.6 s of the ~3 s;
--      the plan cost is high (many CASEs per row), the work is small. Same output. Plus
--      expression indexes on pl_nid(notion_id) for the Lead lookups by normalized id.
--   5. leads_mirror.notion_created_at: backfilled here from lead_cleanup_log / lead_research where
--      those have it; the leads sync now never writes null over a value and does one extra full
--      read on a day rows still lack it (leads.ts).
--   6. Notion Shoots "CrewHub" line: once, every upcoming shoot's crewhub_note is cleared so the
--      next sync writes the current line again (a stale "Abdullah (taken)" stayed after an unassign).
--      From now on the sync reads the page's line back into crewhub_note (sync.ts) and the Tickets
--      write path writes the line too (shoot_writes.ts).
--   (3 is in scripts/brain-bookings.mjs only.)
--
-- Money: owe_name() / owe_line() are plain text helpers; the amounts stay inside the owner-only
-- functions above. Safe to run twice. Staging first; supabase/tests/rls.sql (section 76) must print RLS OK.

-- ---------------------------------------------------------------- 1. agent asks: expire, snooze

alter table public.agent_reports add column if not exists snoozed_until timestamptz;
alter table public.agent_reports drop constraint if exists agent_reports_state_check;
alter table public.agent_reports add constraint agent_reports_state_check check (state in ('info', 'open', 'done', 'dismissed', 'expired'));

-- Open asks older than 7 days → expired. Returns how many. Server (pg_cron) only.
create or replace function public.agent_reports_expire() returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update agent_reports set state = 'expired', decided_at = now(), updated_at = now()
   where kind = 'task' and state = 'open' and at <= now() - interval '7 days';
  get diagnostics n = row_count;
  return n;
end;
$$;
revoke execute on function public.agent_reports_expire() from public, anon, authenticated;
grant execute on function public.agent_reports_expire() to service_role;

-- "Later": off Needs you for `hours` (1 to 168, default 24). Zuhayr only.
create or replace function public.agent_report_snooze(id uuid, hours int default 24) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  update agent_reports r set snoozed_until = now() + make_interval(hours => least(greatest(coalesce(agent_report_snooze.hours, 24), 1), 168)),
         updated_at = now()
   where r.id = agent_report_snooze.id and r.kind = 'task' and r.state = 'open';
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
end;
$$;
revoke execute on function public.agent_report_snooze(uuid, int) from public, anon;
grant execute on function public.agent_report_snooze(uuid, int) to authenticated, service_role;

-- 0054's feed_needs with the two filters (expired, snoozed).
create or replace function public.feed_needs()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  ls sync_state%rowtype;
begin
  if not public.is_owner() then return '[]'::jsonb; end if;
  select * into ls from sync_state where source = 'notion_leads';
  return coalesce((select jsonb_agg(r order by (r ->> 'rank')::numeric, r ->> 'at' desc) from (
    select jsonb_build_object('type', 'task', 'id', x.id, 'rank', 1, 'title', x.title, 'detail', concat_ws(' · ', a.name, left(x.body, 120)),
                              'link', x.link, 'at', x.at) as r
      from agent_reports x join sales_agents a on a.id = x.agent_id
     where x.state = 'open' and x.kind = 'task'
       and x.at > now() - interval '7 days'                              -- F64: older ones expire (cron below)
       and (x.snoozed_until is null or x.snoozed_until <= now())         -- F64: Later
    union all
    select jsonb_build_object('type', 'agent', 'id', a.id, 'rank', 2, 'title', 'New agent: ' || a.name,
                              'detail', 'Reported to Slate for the first time. Keep it on, or turn it off.', 'at', a.created_at)
      from sales_agents a where a.is_new
    union all
    select jsonb_build_object('type', 'auto', 'id', p.id, 'rank', 0.5,
                              'title', 'Added from ' || p.source || ': ' || p.client || ', ' || to_char(p.day, 'Dy Mon FMDD'),
                              'detail', concat_ws(' · ', coalesce(p.start_time, 'Time TBD'), p.place,
                                                  case f.status when 'done' then 'On the schedule' when 'error' then 'Notion said no: ' || left(f.error, 80)
                                                                else 'Adding to Notion' end),
                              'undo_until', p.auto_booked_at + interval '24 hours', 'at', p.auto_booked_at)
      from booking_proposals p left join sales_finalizations f on f.id = p.finalization_id
     where p.auto_booked_at > now() - interval '24 hours' and p.status = 'added' and p.auto_seen_at is null
    union all
    select jsonb_build_object('type', 'leads', 'id', 'notion_leads', 'rank', 0.8, 'title', 'Leads sync failed',
                              'detail', left(regexp_replace(ls.last_error, '^error:\s*', ''), 160) || '. Leads on Slate may be out of date.',
                              'at', ls.updated_at)
     where ls.last_error is not null and not public.sync_is_setup(ls.last_error)
  ) q), '[]'::jsonb);
end;
$$;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'crewhub-agent-asks-expire') then perform cron.unschedule('crewhub-agent-asks-expire'); end if;
  perform cron.schedule('crewhub-agent-asks-expire', '37 * * * *', 'select public.agent_reports_expire()');
end;
$$;
select public.agent_reports_expire();

-- ---------------------------------------------------------------- 2. Who owes us: short names

alter table public.leads_mirror add column if not exists lead_contact text check (lead_contact is null or length(lead_contact) <= 120);

-- The client's short name: Lead Contact, else "– Name," in the Leads title, else the title's first 40 characters.
create or replace function public.owe_name(title text, contact text) returns text
language sql immutable set search_path = public as $$
  select left(coalesce(nullif(trim(contact), ''),
                       nullif(trim(substring(coalesce(title, '') from '\s[–—-]\s*([^,–—]+?)\s*,')), ''),
                       nullif(trim(title), ''), 'Client'), 40)
$$;
-- "Diana $450 · due Dec 21 · Deposit overdue"
create or replace function public.owe_line(title text, contact text, owed numeric, due date, status text) returns text
language sql immutable set search_path = public as $$
  select public.owe_name(title, contact) || ' $' || to_char(coalesce(owed, 0), 'FM999,990')
         || coalesce(' · due ' || to_char(due, 'Mon FMDD'), '') || coalesce(' · ' || nullif(trim(status), ''), '')
$$;
revoke execute on function public.owe_name(text, text), public.owe_line(text, text, numeric, date, text) from public, anon;
grant execute on function public.owe_name(text, text), public.owe_line(text, text, numeric, date, text) to authenticated, service_role;

-- 0065's cockpit_panel: owes[].client = owe_name().
create or replace function public.cockpit_panel()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  today date := public.central_today();
  m0 timestamptz := (date_trunc('month', today)::timestamp at time zone 'America/Chicago');
  run remote_runner%rowtype;
begin
  if not public.is_owner() then return null; end if;
  select * into run from remote_runner where id = 1;
  return jsonb_build_object(
    'now', now(),
    -- The Mac as the runner last saw it (the Mac-bound agents need it on): online / offline / unknown.
    'mac', jsonb_build_object('seen_at', run.seen_at, 'note', run.note,
             'state', case when run.seen_at is null then 'unknown' when run.mac = 'asleep' then 'offline' else 'online' end),
    'runner', (select count(*) from remote_commands c where c.status in ('picked', 'running')),
    -- Full Chat Scan: proposals that came in since the last scan press ("N new on Schedule").
    'scan_new', (select count(*) from booking_proposals p where p.status = 'open'
                  and p.created_at >= (select max(c.created_at) from remote_commands c where c.kind = 'action' and c.target = 'scan')),
    'grey', (select count(*) from booking_proposals p where p.status = 'open' and (p.day is null or p.day >= today)),
    'next', (select jsonb_build_object('id', s.id, 'title', s.title, 'day', s.day, 'time', coalesce(s.call_time, s.start_time),
               'start', s.start_time, 'place', s.place, 'client', c.name,
               'crew', (select string_agg(public.first_name(k.person_id), ', ' order by public.first_name(k.person_id))
                          from tickets k where k.shoot_id = s.id and k.part = 'shoot' and k.person_id is not null
                           and k.status in ('grabbed', 'in_progress', 'done')),
               'open', (select count(*) from tickets k where k.shoot_id = s.id and k.part = 'shoot' and k.status = 'open'))
             from shoots s left join clients c on c.id = s.client_id
            where s.status = 'scheduled' and s.day between today and today + 30
              and (s.day > today or coalesce(public.shoot_start_at(s.day, s.start_time), now()) > now() - interval '3 hours')
            order by s.day, public.shoot_start_at(s.day, s.start_time) nulls last limit 1),
    'hot', coalesce((select jsonb_agg(jsonb_build_object('key', x.key, 'client', x.client, 'why', x.why, 'agent', a.name, 'at', x.at,
               'woke_at', (select max(c.created_at) from remote_commands c where c.kind = 'wake' and c.target = x.key))
               order by x.at desc)
             from public.remote_hot_now() x left join sales_agents a on a.id = x.agent_id
            where not exists (select 1 from remote_hot h where h.key = x.key and h.seen_at is not null)), '[]'::jsonb),
    'decisions', coalesce((select jsonb_agg(jsonb_build_object('key', d.key, 'source', d.source, 'question', d.question, 'detail', d.detail,
               'options', d.options, 'agent', d.agent, 'link', d.link, 'at', d.at) order by d.source = 'agent' desc, d.at desc)
             from (select * from public.remote_decision(null) limit 40) d), '[]'::jsonb),
    'approve', coalesce((select jsonb_agg(jsonb_build_object('key', r.key, 'type', r.type, 'title', r.title, 'client', r.client, 'to', r.to_who,
               'text', r.text, 'amount', r.amount, 'agent', r.agent, 'link', r.link, 'day', r.day, 'at', r.at)
               order by array_position(array['client_text', 'quote', 'plan', 'audit', 'task'], r.type), r.at desc)
             from (select * from public.remote_card(null) limit 30) r), '[]'::jsonb),
    'money', jsonb_build_object(
      'goal', public.remote_goal(),
      'month', to_char(today, 'Mon'),
      'booked', (select coalesce(sum(m.job_value), 0) from leads_mirror m
                  where exists (select 1 from deal_stage_log g where g.lead_id = m.notion_id and g.stage in ('Deposit', 'Booked') and g.at >= m0)),
      'collected', (select coalesce(sum(m.collected), 0) from leads_mirror m where m.paid_on >= today - (extract(day from today)::int - 1)),
      'owes', coalesce((select jsonb_agg(jsonb_build_object('id', o.notion_id, 'client', public.owe_name(o.business, o.lead_contact), 'owed', o.owed, 'pay_status', o.pay_status,
                 'pay_due', o.pay_due, 'url', o.url,
                 'reminded_at', (select max(c.created_at) from remote_commands c where c.kind = 'remind' and c.target = o.notion_id))
                 order by o.pay_due nulls last, o.owed desc)
               from (select l.*, public.cc_owed(l.pay_status, l.deposit, l.job_value, l.collected) as owed from leads_mirror l
                      where coalesce(l.pay_status, '') ~ '(due|overdue)$' and coalesce(l.deal_stage, '') not in ('Lost', 'Closed-out')) o
              where o.owed > 0), '[]'::jsonb)),
    'agents', coalesce((select jsonb_agg(jsonb_build_object('key', k.key, 'label', k.label, 'name', k.name, 'id', a.id,
               'state', s.state, 'last_run', s.last_run, 'next_run', s.next_run, 'last_result', s.last_result, 'status_at', s.at,
               'report_at', a.last_report_at, 'health', public.agent_health(a.last_report_at)) order by k.sort)
             from public.remote_agent_keys() k
             left join lateral (select x.* from sales_agents x where lower(x.name) = lower(k.name) order by x.active desc, x.sort limit 1) a on true
             left join agent_status s on s.agent_id = a.id), '[]'::jsonb),
    'actions', (select jsonb_agg(jsonb_build_object('key', k.key, 'label', k.label, 'risky', k.risky, 'agents', to_jsonb(k.agents)) order by k.sort)
                  from public.remote_action_keys() k),
    -- The last 50 presses, newest first, with live state (the LEDs and the activity log).
    'log', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'kind', c.kind, 'target', c.target, 'label', public.remote_label(c.kind, c.target, c.payload),
               'agents', c.payload -> 'agents', 'status', c.status, 'steps', c.steps, 'result', c.result, 'error', c.error,
               'session_url', c.session_url, 'created_at', c.created_at, 'picked_at', c.picked_at, 'done_at', c.done_at) order by c.created_at desc)
             from (select * from remote_commands order by created_at desc limit 50) c), '[]'::jsonb));
end;
$$;

-- 0070's remote_instant_answer: Who Owes Us and Morning Brief list each client by short name.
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
    -- F64: one line each: short name, amount, due date, status (no raw Notion titles).
    select count(*) as n, coalesce(sum(o.owed), 0) as total,
           string_agg(public.owe_line(o.business, o.lead_contact, o.owed, o.pay_due, o.pay_status), E'\n' order by o.pay_due nulls last, o.owed desc) as who
      into r from (select l.business, l.lead_contact, l.pay_due, l.pay_status, public.cc_owed(l.pay_status, l.deposit, l.job_value, l.collected) as owed
                     from leads_mirror l
                    where coalesce(l.pay_status, '') ~ '(due|overdue)$' and coalesce(l.deal_stage, '') not in ('Lost', 'Closed-out')) o
     where o.owed > 0;
    return jsonb_build_object('result', case when r.n = 0 then 'Nobody owes us right now.'
                                             else '$' || to_char(r.total, 'FM999,990') || ' owed by ' || r.n || E':\n' || r.who end);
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
    select count(*) as n, coalesce(sum(o.owed), 0) as total,
           -- F64: who, by short name, soonest due first (top 5).
           (array_agg(public.owe_line(o.business, o.lead_contact, o.owed, o.pay_due, o.pay_status) order by o.pay_due nulls last, o.owed desc))[1:5] as who
      into r
      from (select l.business, l.lead_contact, l.pay_due, l.pay_status, public.cc_owed(l.pay_status, l.deposit, l.job_value, l.collected) as owed from leads_mirror l
             where coalesce(l.pay_status, '') ~ '(due|overdue)$' and coalesce(l.deal_stage, '') not in ('Lost', 'Closed-out')) o where o.owed > 0;
    lines := lines || case when r.n = 0 then 'Nobody owes us' else 'Owed: $' || to_char(r.total, 'FM999,990') || ' by ' || r.n end;
    if r.n > 0 then lines := lines || array(select '· ' || x from unnest(r.who) x); end if;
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

-- 0071's stats_board: outstanding rows by short name.
create or replace function public.stats_board(p jsonb default '{}'::jsonb)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_owner boolean := public.is_owner();
  v_money boolean := public.is_owner() or public.partner_sees_money();
  v_today date := public.central_today();
  v_kind text; v_d0 date; v_d1 date;
  v_t0 timestamptz; v_t1 timestamptz;
  v_goal numeric := public.remote_goal();
  v_w jsonb; v_lists jsonb; v_now jsonb; v_rates jsonb;
  v_months numeric;
  -- Keys that are money (stripped for the partner without partner_money).
  k_money text[] := array['booked', 'collected', 'lead_cost', 'crew_cost', 'crew_paid', 'crew_owed', 'profit', 'margin', 'rate',
                          'avg_job', 'mrr', 'avg_quote', 'avg_won', 'won_value', 'lost_value', 'job_cost', 'goal',
                          'booked_retainers', 'booked_one_offs'];
begin
  if not (v_owner or public.is_partner()) then return null; end if;
  select x.kind, x.d0, x.d1 into v_kind, v_d0, v_d1 from public.st_period(coalesce(p, '{}'::jsonb), v_today) x;
  v_t0 := v_d0::timestamp at time zone 'America/Chicago';
  v_t1 := (v_d1 + 1)::timestamp at time zone 'America/Chicago';
  v_months := (v_d1 - v_d0 + 1) / 30.4375;
  select coalesce(book -> 'event_rates', '{}'::jsonb) into v_rates from price_book where id = 1;

  -- ------------------------------------------------------------ one statement: the 8 windows, this period's lists, today
  with w as (
    select x.i, x.w0, x.w1, x.w0::timestamp at time zone 'America/Chicago' as t0, (x.w1 + 1)::timestamp at time zone 'America/Chicago' as t1
      from public.st_windows(v_kind, v_d0, v_d1) x
  ),
  dl as materialized (select * from public.st_deals()),
  hr as materialized (select * from public.st_hours()),
  sh as materialized (
    select s.id, s.day from shoots s
     where s.day is not null and (s.status = 'done' or (s.status = 'scheduled' and s.day < v_today))
  ),
  dv as materialized (  -- delivered edit / design tickets, with their shoot day when there is one
    select (t.delivered_at at time zone 'America/Chicago')::date as dd, t.due,
           (select s.day from shoots s where s.id = coalesce(t.shoot_id,
              (select t2.shoot_id from tickets t2 where t2.group_id = t.group_id and t2.shoot_id is not null limit 1))) as shoot_day
      from tickets t
     where t.part in ('edit', 'design') and t.delivered_at is not null and not t.is_test and t.status <> 'cancelled'
  ),
  -- Each row's window for each thing that happened to it (null = outside the 8 windows), then one
  -- group-by per kind: one pass over the rows instead of one per window.
  wb as (select min(t0) as t0, max(t1) as t1, min(w0) as w0, max(w1) as w1 from w),
  db as (
    select dl.*,
           (select w.i from w where dl.won_at >= w.t0 and dl.won_at < w.t1) as wi,
           (select w.i from w where dl.lost_at >= w.t0 and dl.lost_at < w.t1) as li,
           (select w.i from w where dl.quoted_at >= w.t0 and dl.quoted_at < w.t1) as qi,
           (select w.i from w where dl.came_at >= w.t0 and dl.came_at < w.t1) as ci,
           (select w.i from w where dl.paid_on between w.w0 and w.w1) as pi,
           (select w.i from w where dl.first_won_at >= w.t0 and dl.first_won_at < w.t1) as fi
      from dl, wb
     where dl.won_at >= wb.t0 or dl.lost_at >= wb.t0 or dl.quoted_at >= wb.t0 or dl.came_at >= wb.t0 or dl.paid_on >= wb.w0
  ),
  a_won as (
    select wi as i, coalesce(sum(value), 0) as booked, count(*) as won, round(avg(value) filter (where value > 0)) as avg_won,
           round((avg(extract(epoch from won_at - quoted_at) / 86400) filter (where quoted_at <= won_at))::numeric, 1) as close_days,
           count(distinct lower(coalesce(business, id))) as won_clients,
           count(distinct lower(coalesce(business, id))) filter (where fi is distinct from wi) as repeat_clients
      from db where wi is not null group by wi
  ),
  a_lost as (select li as i, count(*) as lost, coalesce(sum(value), 0) as lost_value from db where li is not null group by li),
  a_q as (select qi as i, count(*) as quoted, round(avg(value) filter (where value > 0)) as avg_quote from db where qi is not null group by qi),
  a_c as (
    select ci as i, count(*) as researched, count(*) filter (where in_mirror) as contacted, count(*) filter (where replied) as replied,
           count(*) filter (where quoted) as q_cohort, count(*) filter (where won) as won_cohort, coalesce(sum(lead_cost), 0) as lead_cost
      from db where ci is not null group by ci
  ),
  a_p as (select pi as i, coalesce(sum(collected), 0) as collected from db where pi is not null group by pi),
  shw as (select sh.id, (select w.i from w where sh.day between w.w0 and w.w1) as i from sh, wb where sh.day >= wb.w0),
  a_h as (
    select x.i, sum(x.hours) as hours, sum(x.amount) as crew_cost, coalesce(sum(x.amount) filter (where x.paid), 0) as crew_paid,
           coalesce(sum(x.amount) filter (where not x.paid), 0) as crew_owed
      from (select hr.*, (select w.i from w where hr.date between w.w0 and w.w1) as i from hr, wb where hr.date >= wb.w0) x
     where x.i is not null group by x.i
  ),
  a_s as (
    select shw.i, count(*) as shoots, coalesce(sum(hs.cost), 0) as shoot_cost
      from shw left join (select shoot_id, sum(amount) as cost from hr where shoot_id is not null group by shoot_id) hs on hs.shoot_id = shw.id
     where shw.i is not null group by shw.i
  ),
  a_v as (
    select x.i, count(*) as delivered, count(*) filter (where x.due is not null) as with_due,
           count(*) filter (where x.due is not null and x.dd <= x.due) as on_time_n,
           round(avg(x.dd - x.shoot_day) filter (where x.shoot_day is not null and x.shoot_day <= x.dd), 1) as s2d
      from (select dv.*, (select w.i from w where dv.dd between w.w0 and w.w1) as i from dv, wb where dv.dd >= wb.w0) x
     where x.i is not null group by x.i
  ),
  m as (
    select w.i, w.w0, w.w1,
           bk.total as booked, bk.retainers as booked_retainers, bk.one_offs as booked_one_offs,
           coalesce(aw.won, 0) as won, coalesce(aw.booked, 0) as won_value, aw.avg_won, aw.close_days,
           coalesce(aw.won_clients, 0) as won_clients, coalesce(aw.repeat_clients, 0) as repeat_clients,
           coalesce(al.lost, 0) as lost, coalesce(al.lost_value, 0) as lost_value,
           coalesce(aq.quoted, 0) as quoted, aq.avg_quote,
           coalesce(ac.researched, 0) as researched, coalesce(ac.contacted, 0) as contacted, coalesce(ac.replied, 0) as replied,
           coalesce(ac.q_cohort, 0) as q_cohort, coalesce(ac.won_cohort, 0) as won_cohort, coalesce(ac.lead_cost, 0) as lead_cost,
           coalesce(ap.collected, 0) as collected,
           coalesce(ah.hours, 0) as hours, coalesce(ah.crew_cost, 0) as crew_cost, coalesce(ah.crew_paid, 0) as crew_paid, coalesce(ah.crew_owed, 0) as crew_owed,
           coalesce(ast.shoots, 0) as shoots, coalesce(ast.shoot_cost, 0) as shoot_cost,
           coalesce(av.delivered, 0) as delivered, coalesce(av.with_due, 0) as with_due, coalesce(av.on_time_n, 0) as on_time_n, av.s2d,
           (select coalesce(sum(r.monthly), 0) from public.money_retainers() r where r.since <= w.w1) as mrr,
           (select count(*) from public.money_retainers() r where r.since <= w.w1) as retainers
      from w
      cross join lateral public.money_booked(w.w0, w.w1) bk
      left join a_won aw on aw.i = w.i left join a_lost al on al.i = w.i left join a_q aq on aq.i = w.i
      left join a_c ac on ac.i = w.i left join a_p ap on ap.i = w.i left join a_h ah on ah.i = w.i
      left join a_s ast on ast.i = w.i left join a_v av on av.i = w.i
  ),
  -- ------------------------------------------------------------ lists for this period
  cur as (select * from dl where won_at >= v_t0 and won_at < v_t1),
  coh as (select * from dl where came_at >= v_t0 and came_at < v_t1),
  hrp as (select * from hr where date between v_d0 and v_d1),
  sv as (  -- each shoot's deal value (from the lead it was made from)
    select sl.shoot_id, max(l.job_value) as value from shoot_leads sl
      join leads_mirror l on public.pl_nid(l.notion_id) = public.pl_nid(sl.lead_notion_id) group by sl.shoot_id
  ),
  jobs as (  -- done shoots this period that came from a lead: value, hours, crew cost, service
    select s.id, public.st_service(s.kind) as service,
           sv.value,
           coalesce(hs.hours, 0) as hours, coalesce(hs.cost, 0) as cost
      from shoots s left join sv on sv.shoot_id = s.id
      left join (select shoot_id, sum(hours) as hours, sum(amount) as cost from hr where shoot_id is not null group by shoot_id) hs on hs.shoot_id = s.id
     where s.day between v_d0 and v_d1 and (s.status = 'done' or (s.status = 'scheduled' and s.day < v_today))
  ),
  funnel as (
    select 'agent' as dim, coalesce(agent, 'No agent') as name, count(*) as researched, count(*) filter (where in_mirror) as contacted,
           count(*) filter (where replied) as replied, count(*) filter (where quoted) as quoted, count(*) filter (where won) as won
      from coh group by 2
    union all
    select 'channel', src, count(*), count(*) filter (where in_mirror), count(*) filter (where replied),
           count(*) filter (where quoted), count(*) filter (where won)
      from coh group by 2
  ),
  -- ------------------------------------------------------------ what's true today
  ow as (
    select l.notion_id, public.owe_name(l.business, l.lead_contact) as business, l.pay_status, l.pay_due, l.url,
           public.cc_owed(l.pay_status, l.deposit, l.job_value, l.collected) as owed,
           greatest(0, v_today - coalesce(l.pay_due, v_today)) as late
      from leads_mirror l
     where coalesce(l.pay_status, '') ~ '(due|overdue)$' and coalesce(l.deal_stage, '') not in ('Lost', 'Closed-out')
  ),
  oq as (
    select coalesce(sum(coalesce(l.job_value, 0)), 0) as v, count(*) as n from leads_mirror l
     where (l.status = 'Proposal sent' or l.deal_stage = 'Quoted')
       and coalesce(l.status, '') not in ('Won', 'Lost') and coalesce(l.deal_stage, '') not in ('Lost', 'Deposit', 'Booked', 'Delivered', 'Closed-out')
  ),
  wr as (  -- win rate over the last 180 days: the projection's odds on open quotes
    select count(*) filter (where won_at >= now() - interval '180 days') as w, count(*) filter (where lost_at >= now() - interval '180 days') as l from dl
  ),
  ns as (  -- scheduled shoots in the next 7 days and whether anyone is on them
    select s.id, exists (select 1 from tickets k where k.shoot_id = s.id and k.part = 'shoot' and k.person_id is not null
                           and k.status in ('grabbed', 'in_progress', 'done')) as crewed
      from shoots s where s.status = 'scheduled' and s.day between v_today and v_today + 6
  )
  select
  (select jsonb_agg(jsonb_build_object(
           'i', i, 'from', w0, 'to', w1,
           'booked', booked, 'booked_retainers', booked_retainers, 'booked_one_offs', booked_one_offs, 'collected', collected, 'won', won, 'won_value', won_value, 'lost', lost, 'lost_value', lost_value,
           'quoted', quoted, 'avg_quote', avg_quote, 'avg_won', avg_won, 'close_days', close_days,
           'win_rate', case when won + lost > 0 then round(100.0 * won / (won + lost)) end,
           'avg_job', case when won > 0 then round(won_value / won) end,
           'lead_cost', lead_cost, 'crew_cost', crew_cost, 'crew_paid', crew_paid, 'crew_owed', crew_owed,
           'profit', collected - crew_cost - lead_cost,
           'margin', case when collected > 0 then round(100 * (collected - crew_cost - lead_cost) / collected) end,
           'hours', hours, 'rate', case when hours > 0 then round(collected / hours) end,
           'mrr', mrr, 'retainers', retainers,
           'researched', researched, 'contacted', contacted, 'replied', replied, 'q_cohort', q_cohort, 'won_cohort', won_cohort,
           'reply_rate', case when contacted > 0 then round(100.0 * replied / contacted) end,
           'won_clients', won_clients, 'repeat_clients', repeat_clients,
           'repeat_pct', case when won_clients > 0 then round(100.0 * repeat_clients / won_clients) end,
           'shoots', shoots, 'job_cost', case when shoots > 0 then round(shoot_cost / shoots) end,
           'delivered', delivered, 'with_due', with_due, 'on_time', case when with_due > 0 then round(100.0 * on_time_n / with_due) end,
           's2d', s2d) order by i)
    from m),
  (select jsonb_build_object(
    'by_service', coalesce((select jsonb_agg(jsonb_build_object('name', x.service, 'value', x.v, 'jobs', x.n) order by x.v desc, x.service)
                   from (select service, sum(value) as v, count(*) as n from cur group by service) x), '[]'::jsonb),
    'by_source', coalesce((select jsonb_agg(jsonb_build_object('name', x.src, 'value', x.v, 'jobs', x.n) order by x.v desc, x.src)
                   from (select src, sum(value) as v, count(*) as n from cur group by src) x), '[]'::jsonb),
    'top_clients', coalesce((select jsonb_agg(jsonb_build_object('name', x.name, 'value', x.v, 'jobs', x.n, 'repeat', x.rep) order by x.v desc, x.name)
                   from (select min(coalesce(business, 'Unknown')) as name, sum(value) as v, count(*) as n, bool_or(first_won_at < v_t0) as rep
                           from cur group by lower(coalesce(business, id)) order by sum(value) desc, min(coalesce(business, 'Unknown')) limit 5) x), '[]'::jsonb),
    'agents', coalesce((select jsonb_agg(to_jsonb(f) - 'dim' order by f.researched desc, f.name) from funnel f where f.dim = 'agent'), '[]'::jsonb),
    'channels', coalesce((select jsonb_agg(to_jsonb(f) - 'dim' order by f.researched desc, f.name) from funnel f where f.dim = 'channel'), '[]'::jsonb),
    'lost_reasons', coalesce((select jsonb_agg(jsonb_build_object('reason', x.r, 'n', x.n) order by x.n desc, x.r)
                   from (select min(public.st_lost_reason(notes)) as r, count(*) as n from dl
                          where lost_at >= v_t0 and lost_at < v_t1 and public.st_lost_reason(notes) is not null
                          group by lower(public.st_lost_reason(notes)) order by count(*) desc limit 8) x), '[]'::jsonb),
    'rate_service', coalesce((select jsonb_agg(jsonb_build_object('name', x.service, 'jobs', x.n, 'value', x.v, 'hours', x.hrs,
                       'rate', case when x.hrs > 0 then round(x.v / x.hrs) end,
                       'list', (v_rates ->> public.st_rate_key(x.service))::numeric) order by x.v desc, x.service)
                   from (select service, count(*) as n, sum(value) as v, sum(hours) as hrs from jobs where value > 0 group by service) x), '[]'::jsonb),
    'crew', coalesce((select jsonb_agg(jsonb_build_object('person_id', x.id, 'name', x.name, 'shifts', x.shifts, 'hours', x.hrs)
                       order by x.hrs desc, x.shifts desc, x.name)
                   from (select pp.id, case when pp.role = 'owner' then 'Zuhayr' else pp.name end as name,
                                coalesce(sf.n, 0) as shifts, coalesce(ph.hrs, 0) as hrs
                           from people pp
                           left join (select t.person_id, count(*) as n from tickets t where t.part = 'shoot' and not t.is_test
                                         and t.status in ('grabbed', 'in_progress', 'done') and t.day between v_d0 and v_d1 group by t.person_id) sf on sf.person_id = pp.id
                           left join (select hrp.person_id, sum(hrp.hours) as hrs from hrp group by hrp.person_id) ph on ph.person_id = pp.id
                          where (pp.active or sf.n > 0 or ph.hrs > 0) and pp.role in ('crew', 'partner', 'owner')) x
                  where x.shifts > 0 or x.hrs > 0 or x.name <> 'Zuhayr'), '[]'::jsonb)
  )),
  (select jsonb_build_object(
    'outstanding', jsonb_build_object(
      'total', (select coalesce(sum(owed), 0) from ow where owed > 0), 'count', (select count(*) from ow where owed > 0),
      'a30', (select coalesce(sum(owed), 0) from ow where owed > 0 and late <= 30),
      'a60', (select coalesce(sum(owed), 0) from ow where owed > 0 and late between 31 and 60),
      'a90', (select coalesce(sum(owed), 0) from ow where owed > 0 and late > 60),
      'rows', coalesce((select jsonb_agg(jsonb_build_object('id', o.notion_id, 'client', o.business, 'owed', o.owed, 'pay_status', o.pay_status,
                 'pay_due', o.pay_due, 'late', o.late) order by o.late desc, o.owed desc)
               from (select * from ow where owed > 0 order by late desc, owed desc limit 10) o), '[]'::jsonb)),
    'open_quotes', (select jsonb_build_object('n', n, 'value', v) from oq),
    'win_rate_180', (select case when w + l > 0 then round(100.0 * w / (w + l)) end from wr),
    'retainers_due', round((select coalesce(sum(r.monthly), 0) from public.money_retainers() r) * v_months),
    'projected', round(coalesce((select booked_one_offs from m where i = 7), 0)
                       + (select coalesce(sum(r.monthly), 0) from public.money_retainers() r) * v_months
                       + (select v from oq) * coalesce((select w::numeric / nullif(w + l, 0) from wr), 0)),
    'goal', round(v_goal * v_months),
    'followups', jsonb_build_object(
      'due', (select count(*) from leads_mirror l where l.warm and coalesce(l.status, '') not in ('Lost', 'Won') and l.next_follow_up = v_today),
      'overdue', (select count(*) from leads_mirror l where l.warm and coalesce(l.status, '') not in ('Lost', 'Won') and l.next_follow_up < v_today)),
    'grey', jsonb_build_object(
      'n', (select count(*) from booking_proposals b where b.status = 'open' and (b.day is null or b.day >= v_today)),
      'oldest_at', (select min(b.created_at) from booking_proposals b where b.status = 'open' and (b.day is null or b.day >= v_today))),
    'edits_overdue', (select count(*) from tickets t where t.part in ('edit', 'design') and not t.is_test
                       and t.status in ('open', 'grabbed', 'in_progress') and t.due < v_today),
    'upcoming', (select count(*) from shoots s where s.status = 'scheduled' and s.day between greatest(v_today, v_d0) and v_d1),
    'next7', (select count(*) from ns),
    'no_crew_7d', (select count(*) from ns where not crewed)
  ))
  into v_w, v_lists, v_now;

  if not v_money then
    v_w := (select jsonb_agg(e - k_money order by (e ->> 'i')::int) from jsonb_array_elements(v_w) e);
    v_lists := v_lists - array['by_service', 'by_source', 'top_clients', 'rate_service'];
    v_now := v_now - array['outstanding', 'retainers_due', 'projected', 'goal'];
    v_now := jsonb_set(v_now, '{open_quotes}', (v_now -> 'open_quotes') - 'value');
  end if;

  return jsonb_build_object(
    'v', 1, 'kind', v_kind, 'from', v_d0, 'to', v_d1, 'today', v_today,
    'money', v_money, 'owner', v_owner,
    'goal_month', case when v_money then v_goal end,
    'w', v_w, 'lists', v_lists, 'now', v_now);
end;
$$;

-- ---------------------------------------------------------------- 4. Pipeline speed

-- 0072's pipeline_rows, same output: jit off, the agent match as one join, the per-row CASE blocks
-- worked out once (offset 0 / materialized). 3x data locally: ~220 ms -> ~60 ms without JIT, ~3 s with it.
create or replace function public.pipeline_rows(as_of timestamptz default null)
returns table (
  key text, lead_id text, shoot_id uuid, client text, stage int, sub text, since timestamptz,
  who_kind text, who_id text, who text, what text, what_nm text, stuck text, score int, money_why boolean,
  value numeric, owed numeric, pay_status text, agent_id uuid, agent text, source text, niche text,
  people uuid[], day date, url text, act text, act_ticket uuid, act_label text, recent boolean
)
language plpgsql stable security definer set search_path = public set plan_cache_mode = force_generic_plan set jit = off as $$
#variable_conflict use_column
begin
  return query
  with t as (
    select x.now_at, x.d0, x.d0 - (extract(isodow from x.d0)::int - 1) as wk
      from (select coalesce(as_of, now()) as now_at, (coalesce(as_of, now()) at time zone 'America/Chicago')::date as d0) x
  ),
  lm as (
    select m.notion_id, m.business, m.stage as heat, m.status, m.warm, m.job_value, m.source, m.next_follow_up, m.url,
           m.deal_stage, m.owner_chat, m.deal_date, m.pay_status, m.deposit, m.pay_due, m.collected, m.paid_on, m.edited_at,
           m.contacted_at, public.pl_nid(m.notion_id) as nid,
           public.cc_owed(m.pay_status, m.deposit, m.job_value, m.collected) as owed_now
      from leads_mirror m, t
     where coalesce(m.deal_stage, '') <> 'Lost' and coalesce(m.status, '') <> 'Lost'
       and (
         (m.deal_stage is not null and m.deal_stage not in ('Delivered', 'Closed-out'))
         or (m.deal_stage in ('Delivered', 'Closed-out')
             and (public.cc_owed(m.pay_status, m.deposit, m.job_value, m.collected) > 0
                  or coalesce(m.paid_on, (m.edited_at at time zone 'America/Chicago')::date) >= t.d0 - 31))
         or (m.deal_stage is null and (m.warm or m.edited_at >= t.now_at - interval '30 days'
                                       or m.next_follow_up >= t.d0 - 14)))
  ),
  sh as (
    select s.id, s.title, s.day, s.start_time, s.est_hours, s.status, s.crew_ids, s.created_at,
           coalesce(c.name, s.title) as client_name,
           coalesce(public.pl_nid(sl.lead_notion_id), nullif(public.pl_nid(c.lead_id), '')) as nid
      from shoots s
      left join shoot_leads sl on sl.shoot_id = s.id
      left join clients c on c.id = s.client_id, t
     where s.status <> 'cancelled' and s.day between t.d0 - 75 and t.d0 + 60
  ),
  tk as (
    select k.shoot_id,
           count(*) filter (where k.part = 'shoot') as n_sh,
           count(*) filter (where k.part = 'shoot' and k.status = 'open') as open_sh,
           coalesce(array_agg(distinct k.person_id) filter (where k.part = 'shoot' and k.person_id is not null), '{}') as crew,
           coalesce(bool_or(k.uploaded_at is not null) filter (where k.part = 'shoot'), false) as uploaded,
           count(*) filter (where k.part <> 'shoot') as n_ed,
           count(*) filter (where k.part <> 'shoot' and k.status = 'open') as open_ed,
           count(*) filter (where k.part <> 'shoot' and k.delivered_at is null and k.status <> 'done') as left_ed,
           min(k.due) filter (where k.part <> 'shoot' and k.delivered_at is null and k.status <> 'done' and k.person_id is not null) as due_ed,
           coalesce(array_agg(distinct k.person_id) filter (where k.part <> 'shoot' and k.person_id is not null
                                                              and k.delivered_at is null and k.status <> 'done'), '{}') as editors,
           max(coalesce(k.delivered_at, k.updated_at)) filter (where k.part <> 'shoot' and (k.delivered_at is not null or k.status = 'done')) as delivered_at,
           (array_agg(k.id order by k.created_at) filter (where k.part = 'shoot' and k.status = 'open'))[1] as open_sh_ticket,
           (array_agg(k.id order by k.created_at) filter (where k.part <> 'shoot' and k.status = 'open'))[1] as open_ed_ticket,
           (array_agg(k.id order by k.due nulls last, k.created_at) filter (where k.part <> 'shoot' and k.person_id is not null
                                                              and k.delivered_at is null and k.status <> 'done'))[1] as edit_ticket,
           (array_agg(k.id order by k.created_at) filter (where k.part = 'shoot' and k.person_id is not null))[1] as raw_ticket,
           (array_agg(k.person_id order by k.created_at) filter (where k.part = 'shoot' and k.person_id is not null))[1] as raw_person
      from tickets k join sh on sh.id = k.shoot_id
     where not k.is_test and k.status <> 'cancelled'
     group by k.shoot_id
  ),
  ss as (
    select sh.*, tk.n_sh, tk.open_sh, tk.crew, tk.uploaded, tk.n_ed, tk.open_ed, tk.left_ed, tk.due_ed, tk.editors, tk.delivered_at,
           tk.open_sh_ticket, tk.open_ed_ticket, tk.edit_ticket, tk.raw_ticket, tk.raw_person,
           (sh.status = 'done' or sh.day < t.d0) as shot,
           case
             when not (sh.status = 'done' or sh.day < t.d0) then
               case when coalesce(tk.open_sh, 0) > 0 or (coalesce(tk.n_sh, 0) = 0 and cardinality(coalesce(sh.crew_ids, '{}')) = 0) then 4 else 5 end
             when coalesce(tk.n_ed, 0) > 0 and tk.left_ed = 0 then 8
             when coalesce(tk.n_ed, 0) > 0 and tk.left_ed > tk.open_ed then 7
             else 6
           end as st
      from sh left join tk on tk.shoot_id = sh.id, t
  ),
  fs as (  -- each Lead's focus shoot, and how many shoots it has
    select distinct on (ss.nid) ss.*, count(*) over (partition by ss.nid) as n_shoots
      from ss where ss.nid in (select lm.nid from lm)
     order by ss.nid, (ss.st >= 8), case when ss.st < 8 then ss.day end, ss.day desc
  ),
  ag as (  -- the agent on each lead (same rule as sales_agent_for, 0039)
    -- F64: each agent's match words unnested once, then one join (was a subquery per lead and agent).
    select distinct on (l.nid) l.nid, am.id as agent_id
      from lm l
      join (select a.id, a.sort, a.name, lower(trim(m)) as m from sales_agents a, unnest(a.owner_chat_match) m
             where a.active and trim(m) <> '') am on position(am.m in lower(l.owner_chat)) > 0
     where coalesce(trim(l.owner_chat), '') <> ''
     order by l.nid, am.sort, am.name
  ),
  bp as (
    select public.pl_nid(p.lead_notion_id) as nid, count(*) as n, min(p.created_at) as first_at
      from booking_proposals p where p.status = 'open' and p.lead_notion_id is not null group by 1
  ),
  fz as (
    select public.pl_nid(f.lead_notion_id) as nid,
           bool_or(f.status in ('queued', 'working')) as pending, bool_or(f.status = 'error') as failed
      from sales_finalizations f, t
     where f.cancelled_at is null and f.cancel_at is null and f.created_at > t.now_at - interval '30 days' group by 1
  ),
  rr as (
    select public.pl_nid(r.lead_id) as nid, min(r.created_at) as at0
      from deal_reminders r where r.kind = 'review' and r.done_at is null group by 1
  ),
  lg as (
    select g.lead_id, max(g.at) as last_at, max(g.at) filter (where g.stage = 'Quoted') as quoted_at
      from deal_stage_log g where g.lead_id in (select lm.notion_id from lm) group by 1
  ),
  -- Leads: the base facts, then the stage.
  lb as (
    select l.*, a.id as ag_id, a.name as ag_name, fs.id as f_id, fs.day as f_day, fs.start_time as f_time, fs.est_hours as f_hours,
           fs.st as f_st, fs.crew as f_crew, fs.uploaded as f_up, fs.n_ed as f_ned, fs.open_ed as f_oed, fs.due_ed as f_due,
           fs.editors as f_eds, fs.delivered_at as f_deliv, fs.open_sh as f_osh, fs.open_sh_ticket as f_osht,
           fs.open_ed_ticket as f_oedt, fs.edit_ticket as f_edt, fs.raw_ticket as f_rawt, fs.raw_person as f_rawp,
           coalesce(bp.n, 0) as bp_n, bp.first_at as bp_at, coalesce(fz.pending, false) as fz_pending, coalesce(fz.failed, false) as fz_failed,
           rr.at0 as review_at, coalesce(lg.last_at, l.edited_at) as moved_at, lg.quoted_at,
           greatest(l.edited_at, lg.last_at) as touch_at,  -- F61: last client / agent / stage touch
           case
             when l.deal_stage = 'Closed-out' then 9
             when l.deal_stage = 'Delivered' then 8
             when l.deal_stage in ('Deposit', 'Booked') or l.status = 'Won' or bp.n > 0 or fz.pending or fz.failed then 4
             when l.deal_stage in ('Quoted', 'Yes', 'Approved', 'Signed') or l.status = 'Proposal sent' or coalesce(l.heat, 0) >= 10 then 3
             -- F61: Status still New = researched, never messaged (34 New leads sit at Stage 4 on prod).
             when l.status = 'New' and l.deal_stage is null and not l.warm and coalesce(l.heat, 0) < 6 then 1
             when l.deal_stage = 'Warm' or l.warm or coalesce(l.heat, 0) >= 4
                  or l.status in ('Contacted', 'Replied', 'Interested', 'Meeting booked') then 2
             else 1
           end as pre,
           (l.warm or l.deal_stage = 'Warm' or coalesce(l.heat, 0) between 6 and 9
            or l.status in ('Replied', 'Interested', 'Meeting booked')) as replied
      from lm l
      left join ag on ag.nid = l.nid
      left join sales_agents a on a.id = ag.agent_id
      left join fs on fs.nid = l.nid
      left join bp on bp.nid = l.nid
      left join fz on fz.nid = l.nid
      left join rr on rr.nid = l.nid
      left join lg on lg.lead_id = l.notion_id
  ),
  ls as (
    select lb.*, case when x.s0 = 8 and lb.pay_status = 'Paid in full' then 9 else x.s0 end as st,
           (lb.pay_status in ('Deposit due', 'Deposit overdue') and (lb.pay_status = 'Deposit overdue' or lb.pay_due < t.d0)) as dep_late,
           (lb.pay_status in ('Balance due', 'Balance overdue', 'Monthly due', 'Monthly overdue')
            and (lb.pay_status like '%overdue' or lb.pay_due < t.d0)) as bal_late,
           (lb.f_id is not null and lb.f_st = 6 and not lb.f_up and lb.f_rawt is not null
            and public.shoot_start_at(lb.f_day, lb.f_time) + make_interval(hours => ceil(coalesce(lb.f_hours, 0))::int) + interval '24 hours' < t.now_at) as raw_late
      from lb, t, lateral (select greatest(lb.pre, coalesce(lb.f_st, 0)) as s0) x
  ),
  lead_rows as materialized (
    select 'l:' || l.nid as key, l.notion_id as lead_id, l.f_id as shoot_id, l.business as client, l.st as stage,
           case when l.st = 2 then case when l.replied then 'replied' else 'contacted' end
                when l.st = 3 then case when l.deal_stage in ('Yes', 'Approved', 'Signed') then 'yes' else 'quoted' end end as sub,
           case l.st when 2 then coalesce(l.edited_at, l.contacted_at) when 3 then coalesce(l.quoted_at, l.moved_at)
                     when 6 then public.shoot_start_at(l.f_day, l.f_time) when 8 then coalesce(l.f_deliv, l.moved_at)
                     else l.moved_at end as since,
           l.*, t.*
      from ls l, t
  ),
  lead_out as (
    select r.key, r.lead_id, r.shoot_id, r.client, r.stage, r.sub, r.since,
           n.who_kind, n.who_id, n.who, n.what, coalesce(n.what_nm, n.what) as what_nm, n.stuck, coalesce(n.score, 0) as score,
           coalesce(n.money_why, false) as money_why,
           r.job_value as value, r.owed_now as owed, r.pay_status, r.ag_id as agent_id, r.ag_name as agent, r.source, null::text as niche,
           (r.f_crew || r.f_eds) as people, coalesce(r.f_day, r.deal_date) as day, r.url, n.act, n.act_ticket, n.act_label,
           (r.since >= (r.wk::timestamp at time zone 'America/Chicago') or coalesce(r.f_day, r.deal_date) between r.wk and r.wk + 6) as recent
      from lead_rows r,
      lateral (select case when r.dep_late and r.stage between 3 and 7 then 1 when r.bal_late and r.stage >= 6 then 2 end as m offset 0) v,
        lateral (select
          case
            when v.m = 1 then 'zuhayr' when v.m = 2 then 'zuhayr'
            when r.stage = 1 then case when r.ag_id is not null then 'agent' else 'zuhayr' end
            when r.stage in (2, 3) and r.sub <> 'yes' then case when r.ag_id is not null then 'agent' else 'zuhayr' end
            when r.stage = 3 then 'zuhayr'
            when r.stage = 4 then case when r.fz_pending and r.f_id is null and r.bp_n = 0 then 'slate' else 'zuhayr' end
            when r.stage = 5 then 'crew'
            when r.stage = 6 then case when r.raw_late or (r.f_id is not null and not r.f_up and r.f_rawt is not null) then 'crew' else 'zuhayr' end
            when r.stage = 7 then 'crew'
            when r.stage = 8 then 'zuhayr'
            else 'none'
          end as who_kind,
          case
            when v.m = 1 then 'Collect the deposit' when v.m = 2 then 'Collect the balance'
            when r.stage = 1 then 'First message'
            when r.stage = 2 and r.sub = 'replied' then 'Reply to them'
            when r.stage = 2 then 'Follow up' || case when r.next_follow_up = r.d0 then ' today' when r.next_follow_up > r.d0 then ' ' || public.pl_when(r.next_follow_up, r.d0) else '' end
            when r.stage = 3 and r.sub = 'yes' then 'Book it: Finalize the shoot'
            when r.stage = 3 then 'Follow up on the quote'
            when r.stage = 4 and r.bp_n > 0 then 'Add to schedule?'
            when r.stage = 4 and r.fz_failed then 'Finalize failed: retry'
            when r.stage = 4 and r.fz_pending and r.f_id is null then 'Adding the shoot to Notion'
            when r.stage = 4 and r.f_id is null then 'Put the shoot on the schedule'
            when r.stage = 4 then 'Assign crew (' || r.f_osh || ' open)'
            when r.stage = 5 then 'Shoot ' || public.pl_when(r.f_day, r.d0)
            when r.stage = 6 and r.f_rawt is not null and not r.f_up then 'Upload the raw'
            when r.stage = 6 and coalesce(r.f_ned, 0) = 0 then 'Post the edit'
            when r.stage = 6 then 'Assign an editor'
            when r.stage = 7 then 'Edit' || coalesce(' due ' || public.pl_when(r.f_due, r.d0), '')
            when r.stage = 8 and r.owed_now > 0 then 'Collect the balance'
            when r.stage = 8 and r.review_at is not null then 'Ask for a review'
            when r.stage = 8 then 'Close out in Notion'
            else 'Done'
          end as what,
          case when v.m is not null or (r.stage = 8 and r.owed_now > 0) then 'Close out with Zuhayr' end as what_nm,
          case
            when v.m = 1 then 'Deposit overdue'
            when v.m = 2 then 'Balance overdue'
            -- F61: a cold contacted lead (no reply yet) is never stuck: the cleanup marks it Lost after
            -- 30 quiet days. After a reply, a quote or a yes: stuck when its follow-up date has passed,
            -- or nobody (client, agent, Deal Desk) has touched it for 7 days.
            when r.stage in (2, 3) and r.sub <> 'contacted' and r.next_follow_up < r.d0 then 'Follow-up was due ' || public.pl_when(r.next_follow_up, r.d0)
            when r.stage = 2 and r.sub = 'replied' and (r.next_follow_up is null or r.next_follow_up <= r.d0)
                 and r.touch_at < r.now_at - interval '7 days' then 'Reply waiting on us ' || public.pl_age(r.touch_at, r.now_at)
            when r.stage = 3 and r.sub = 'yes' and (r.next_follow_up is null or r.next_follow_up <= r.d0)
                 and r.touch_at < r.now_at - interval '7 days' then 'Said yes ' || public.pl_age(r.touch_at, r.now_at) || ' ago, not booked'
            when r.stage = 3 and (r.next_follow_up is null or r.next_follow_up <= r.d0)
                 and r.touch_at < r.now_at - interval '7 days' then 'Quote sent, quiet ' || public.pl_age(r.touch_at, r.now_at)
            when r.stage = 4 and r.fz_failed then 'Finalize failed'
            when r.stage = 4 and r.bp_n > 0 and r.bp_at < r.now_at - interval '24 hours' then 'Booking waiting on you'
            when r.stage = 4 and r.f_id is null and not r.fz_pending and r.bp_n = 0 and r.deal_date <= r.d0 + 3 then 'Not on the schedule'
            when r.stage = 4 and r.f_id is not null and r.f_day <= r.d0 + 3 then 'No crew, shoot ' || public.pl_when(r.f_day, r.d0)
            when r.stage = 6 and r.raw_late then 'Raw not uploaded'
            when r.stage = 6 and coalesce(r.f_ned, 0) = 0 and r.f_day < r.d0 - 1 then 'No edit posted'
            when r.stage = 6 and coalesce(r.f_ned, 0) > 0 and r.f_day < r.d0 - 1 then 'No editor'
            when r.stage = 7 and r.f_due < r.d0 then 'Edit late ' || (r.d0 - r.f_due) || case when r.d0 - r.f_due = 1 then ' day' else ' days' end
            when r.stage = 7 and r.f_due = r.d0 then 'Edit due today'
            when r.stage = 7 and r.f_due = r.d0 + 1 then 'Edit due tomorrow'
            when r.stage = 8 and r.owed_now > 0 and r.since < r.now_at - interval '3 days' then 'Balance not paid'
            when r.stage = 8 and r.review_at < r.now_at - interval '3 days' then 'Review ask pending ' || public.pl_age(r.review_at, r.now_at)
          end as stuck,
          case
            when v.m is not null then 65
            when r.stage = 4 and r.f_id is not null and r.f_day <= r.d0 + 3 then 75
            when r.stage = 6 and r.raw_late then 70
            when r.stage = 4 and r.fz_failed then 70
            when r.stage = 7 and r.f_due < r.d0 then 65
            when r.stage = 2 and r.sub = 'replied' then 60
            when r.stage = 6 then 55
            when r.stage = 4 then 50
            when r.stage = 3 and r.sub = 'yes' then 50
            when r.stage = 7 and r.f_due = r.d0 then 45
            when r.stage = 8 and r.owed_now > 0 then 40
            when r.stage = 7 then 35
            when r.stage = 3 then 30
            when r.stage = 2 then 20
            else 15
          end as score0,
          (v.m is not null or (r.stage = 8 and r.owed_now > 0)) as money_why,
          case
            when v.m is not null then 'notion'
            when r.stage in (1, 2, 3) and r.sub is distinct from 'yes' and r.ag_id is not null then 'queue'
            when r.stage = 3 and r.sub = 'yes' then 'finalize'
            when r.stage = 4 and (r.bp_n > 0) then 'proposal'
            when r.stage = 4 and r.fz_failed then 'finalize'
            when r.stage = 4 and r.f_id is not null then 'assign'
            when r.stage = 5 then 'shoot'
            when r.stage = 6 and r.f_rawt is not null and not r.f_up then 'nudge'
            when r.stage = 6 and r.f_oedt is not null then 'assign'
            when r.stage = 6 and r.f_id is not null then 'shoot'
            when r.stage = 7 and r.f_due <= r.d0 then 'nudge'
            when r.stage = 7 then 'delivered'
            when r.stage = 8 and r.owed_now > 0 then 'gotit'
            else 'notion'
          end as act,
          case
            when r.stage = 6 and r.f_rawt is not null and not r.f_up then r.f_rawt
            when r.stage = 6 then r.f_oedt
            when r.stage = 4 then r.f_osht
            when r.stage = 7 then r.f_edt
          end as act_ticket
        offset 0) n0,  -- F64: offset 0 = worked out once per row (inlined, n repeated each CASE many times)
        lateral (select n0.who_kind,
          case n0.who_kind when 'agent' then r.ag_id::text
                           when 'crew' then case when r.stage = 7 then r.f_eds[1]::text when r.stage = 6 then r.f_rawp::text else r.f_crew[1]::text end end as who_id,
          case n0.who_kind when 'agent' then r.ag_name when 'zuhayr' then 'Zuhayr' when 'slate' then 'Slate'
                           when 'crew' then coalesce((select string_agg(public.first_name(p), ' + ' order by public.first_name(p))
                                                       from unnest(case when r.stage = 7 then r.f_eds when r.stage = 6 then array[r.f_rawp] else r.f_crew end) p), 'Crew')
                           else null end as who,
          n0.what, n0.what_nm, n0.stuck, case when n0.stuck is not null then n0.score0 else 0 end as score, n0.money_why,
          n0.act, n0.act_ticket,
          case n0.act when 'queue' then 'Queue for ' || r.ag_name when 'finalize' then case when r.fz_failed then 'Retry Finalize' else 'Finalize' end
                      when 'proposal' then 'Review booking' when 'assign' then 'Assign' when 'shoot' then 'Open shoot'
                      when 'nudge' then case when r.stage = 7 then 'Nudge editor' else 'Nudge crew' end
                      when 'delivered' then 'Mark delivered' when 'gotit' then 'Got it' else 'Open in Notion' end as act_label
        ) n
  ),
  -- Shoots with no Lead in play (retainer shoots, or the Lead is gone): from Booked on.
  shoot_out as (
    select 's:' || s.id as key, null::text as lead_id, s.id as shoot_id, s.client_name as client, s.st as stage, null::text as sub,
           case s.st when 6 then public.shoot_start_at(s.day, s.start_time) when 8 then s.delivered_at else s.created_at end as since,
           case when s.st in (5, 7) or (s.st = 6 and s.raw_ticket is not null and not s.uploaded) then 'crew' when s.st = 8 then 'none' else 'zuhayr' end as who_kind,
           case when s.st = 7 then s.editors[1]::text when s.st = 6 then s.raw_person::text when s.st = 5 then s.crew[1]::text end as who_id,
           case when s.st = 8 then null
                when s.st in (5, 6, 7) and (s.st <> 6 or (s.raw_ticket is not null and not s.uploaded)) then
                  coalesce((select string_agg(public.first_name(p), ' + ' order by public.first_name(p))
                              from unnest(case when s.st = 7 then s.editors when s.st = 6 then array[s.raw_person] else s.crew end) p), 'Crew')
                else 'Zuhayr' end as who,
           x.what, x.what as what_nm, x.stuck, case when x.stuck is not null then x.score0 else 0 end as score, false as money_why,
           null::numeric as value, null::numeric as owed, null::text as pay_status, null::uuid as agent_id, null::text as agent,
           null::text as source, null::text as niche, (s.crew || s.editors) as people, s.day, null::text as url,
           x.act, x.act_ticket,
           case x.act when 'assign' then 'Assign' when 'nudge' then case when s.st = 7 then 'Nudge editor' else 'Nudge crew' end
                      when 'delivered' then 'Mark delivered' else 'Open shoot' end as act_label,
           (s.day between t.wk and t.wk + 6 or coalesce(s.delivered_at, s.created_at) >= (t.wk::timestamp at time zone 'America/Chicago')) as recent
      from ss s, t,
      lateral (select
        (s.st = 6 and not s.uploaded and s.raw_ticket is not null
         and public.shoot_start_at(s.day, s.start_time) + make_interval(hours => ceil(coalesce(s.est_hours, 0))::int) + interval '24 hours' < t.now_at) as raw_late) rl,
      lateral (select
        case
          when s.st = 4 then 'Assign crew (' || coalesce(s.open_sh, 0) || ' open)'
          when s.st = 5 then 'Shoot ' || public.pl_when(s.day, t.d0)
          when s.st = 6 and s.raw_ticket is not null and not s.uploaded then 'Upload the raw'
          when s.st = 6 and coalesce(s.n_ed, 0) = 0 then 'Post the edit'
          when s.st = 6 then 'Assign an editor'
          when s.st = 7 then 'Edit' || coalesce(' due ' || public.pl_when(s.due_ed, t.d0), '')
          else 'Done'
        end as what,
        case
          when s.st = 4 and s.day <= t.d0 + 3 then 'No crew, shoot ' || public.pl_when(s.day, t.d0)
          when s.st = 6 and rl.raw_late then 'Raw not uploaded'
          when s.st = 6 and coalesce(s.n_ed, 0) = 0 and s.day < t.d0 - 1 then 'No edit posted'
          when s.st = 6 and coalesce(s.n_ed, 0) > 0 and s.day < t.d0 - 1 then 'No editor'
          when s.st = 7 and s.due_ed < t.d0 then 'Edit late ' || (t.d0 - s.due_ed) || case when t.d0 - s.due_ed = 1 then ' day' else ' days' end
          when s.st = 7 and s.due_ed = t.d0 then 'Edit due today'
          when s.st = 7 and s.due_ed = t.d0 + 1 then 'Edit due tomorrow'
        end as stuck,
        case when s.st = 4 then 75 when rl.raw_late then 70 when s.st = 7 and s.due_ed < t.d0 then 65 when s.st = 6 then 55
             when s.st = 7 and s.due_ed = t.d0 then 45 else 35 end as score0,
        case
          when s.st = 4 then 'assign'
          when s.st = 6 and s.raw_ticket is not null and not s.uploaded then 'nudge'
          when s.st = 6 and s.open_ed_ticket is not null then 'assign'
          when s.st = 7 and s.due_ed <= t.d0 then 'nudge'
          when s.st = 7 then 'delivered'
          else 'shoot'
        end as act,
        case when s.st = 4 then s.open_sh_ticket when s.st = 6 and s.raw_ticket is not null and not s.uploaded then s.raw_ticket
             when s.st = 6 then s.open_ed_ticket when s.st = 7 then s.edit_ticket end as act_ticket
      ) x
     where (s.nid is null or s.nid not in (select lm.nid from lm))
       and not (s.st = 8 and s.day < t.d0 - 14)
  ),
  -- Leads an agent found this week that aren't in the mirror (Notion keeps cold leads out of it).
  res_out as (
    select 'r:' || r.id as key, null::text as lead_id, null::uuid as shoot_id,
           left(coalesce(nullif(trim(r.data ->> 'business'), ''), r.title), 200) as client, 1 as stage, null::text as sub, r.at as since,
           'agent' as who_kind, a.id::text as who_id, a.name as who, 'First message' as what, 'First message' as what_nm,
           null::text as stuck, 0 as score, false as money_why, null::numeric as value, null::numeric as owed, null::text as pay_status,
           a.id as agent_id, a.name as agent,
           left(coalesce(nullif(trim(r.data ->> 'source'), ''), nullif(trim(r.data ->> 'lane'), '')), 60) as source,
           left(nullif(trim(r.data ->> 'niche'), ''), 60) as niche,
           '{}'::uuid[] as people, null::date as day, r.link as url,
           'queue' as act, null::uuid as act_ticket, 'Queue for ' || a.name as act_label, true as recent
      from agent_reports r join sales_agents a on a.id = r.agent_id, t
     where r.kind = 'lead' and r.at >= (t.wk::timestamp at time zone 'America/Chicago')
       and (r.notion_id is null or not exists (select 1 from leads_mirror m where public.pl_nid(m.notion_id) = r.notion_id))
       and (r.notion_id is null or not exists (select 1 from lead_research q where public.pl_nid(q.notion_id) = r.notion_id))
  ),
  -- F61: researched in Notion, never messaged (lead_research, synced with the Leads mirror).
  rq_out as (
    select 'q:' || public.pl_nid(q.notion_id) as key, null::text as lead_id, null::uuid as shoot_id, left(q.business, 200) as client,
           1 as stage, null::text as sub, coalesce(q.notion_created_at, q.synced_at) as since,
           case when a.id is not null then 'agent' else 'zuhayr' end as who_kind, a.id::text as who_id, coalesce(a.name, 'Zuhayr') as who,
           'First message' as what, 'First message' as what_nm, null::text as stuck, 0 as score, false as money_why,
           null::numeric as value, null::numeric as owed, null::text as pay_status, a.id as agent_id, a.name as agent,
           left(q.source, 60) as source, left(nullif(trim(q.industry), ''), 60) as niche, '{}'::uuid[] as people, null::date as day, q.url,
           case when a.id is not null then 'queue' else 'notion' end as act, null::uuid as act_ticket,
           case when a.id is not null then 'Queue for ' || a.name else 'Open in Notion' end as act_label,
           coalesce(q.notion_created_at, q.synced_at) >= (t.wk::timestamp at time zone 'America/Chicago') as recent
      from lead_research q
      left join lateral (select x.id, x.name from sales_agents x where x.active and coalesce(trim(q.owner_chat), '') <> ''
                           and exists (select 1 from unnest(x.owner_chat_match) m where trim(m) <> '' and position(lower(trim(m)) in lower(q.owner_chat)) > 0)
                         order by x.sort, x.name limit 1) a on true, t
     where not exists (select 1 from leads_mirror m where public.pl_nid(m.notion_id) = public.pl_nid(q.notion_id))
  )
  select key, lead_id, shoot_id, client, stage, sub, since, who_kind, who_id, who, what, what_nm, stuck, score, money_why,
         value, owed, pay_status, agent_id, agent, source, niche, people, day, url, act, act_ticket, act_label, recent from lead_out
  union all
  select key, lead_id, shoot_id, client, stage, sub, since, who_kind, who_id, who, what, what_nm, stuck, score, money_why,
         value, owed, pay_status, agent_id, agent, source, niche, people, day, url, act, act_ticket, act_label, recent from shoot_out
  union all
  select key, lead_id, shoot_id, client, stage, sub, since, who_kind, who_id, who, what, what_nm, stuck, score, money_why,
         value, owed, pay_status, agent_id, agent, source, niche, people, day, url, act, act_ticket, act_label, recent from res_out
  union all
  select key, lead_id, shoot_id, client, stage, sub, since, who_kind, who_id, who, what, what_nm, stuck, score, money_why,
         value, owed, pay_status, agent_id, agent, source, niche, people, day, url, act, act_ticket, act_label, recent from rq_out;
end;
$$;
revoke execute on function public.pipeline_rows(timestamptz) from public, anon, authenticated;
grant execute on function public.pipeline_rows(timestamptz) to service_role;
alter function public.pipeline_board(jsonb) set jit = off;
alter function public.pipeline_stuck() set jit = off;
alter function public.pipeline_deal(text, uuid) set jit = off;
alter function public.autopilot_page() set jit = off;
create index if not exists leads_mirror_nid_idx on public.leads_mirror (public.pl_nid(notion_id));
create index if not exists lead_research_nid_idx on public.lead_research (public.pl_nid(notion_id));

-- ---------------------------------------------------------------- 5. notion_created_at backfill

update public.leads_mirror m set notion_created_at = x.at
  from (select public.pl_nid(notion_id) as k, min(notion_created_at) as at from public.lead_cleanup_log
         where notion_created_at is not null group by 1
        union all
        select public.pl_nid(notion_id), notion_created_at from public.lead_research where notion_created_at is not null) x
 where m.notion_created_at is null and public.pl_nid(m.notion_id) = x.k;

-- ---------------------------------------------------------------- 6. CrewHub line: write every upcoming one again, once

do $$
begin
  if not exists (select 1 from public.app_config where key = 'f64_crewhub_line_reset') then
    update public.shoots set crewhub_note = null where notion_id is not null and (day is null or day >= public.central_today() - 7);
    insert into public.app_config (key, value, updated_at) values ('f64_crewhub_line_reset', now()::text, now());
  end if;
end;
$$;
