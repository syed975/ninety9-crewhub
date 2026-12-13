-- 0065_cockpit.sql — F52: the Remote screen becomes the cockpit (brain handoff "2026-12-13 Remote
-- Control + Command Center"). Owner only. Partner and crew never see any of it.
--
--   * remote_commands: one row per cockpit press. Zuhayr inserts (RLS: owner only, through
--     remote_press() or a plain insert; a trigger fills and checks every row).
--       kinds   run      Run now for one agent          pause / resume  agents (all, outreach, one)
--               refresh  the runner re-reports every agent   action   Schedule Scan, Find Leads, ...
--               command  free text, the keyword router picks the agent (remote_route)
--               approve / edit / reject  an Approve inbox card     wake  hot lead: wake the owner chat
--               remind   polite deposit reminder through the lead's owner chat
--               decide   an answer to a Decisions question (payload.choice)
--     Every press that needs an agent also writes an agent_commands row (kind 'remote', urgent):
--     brain-sync turns it into a handoff "from: Zuhayr (via Remote)" with remote_id, and the
--     agent's queue. When the agent sets status: done on it, the press is done too.
--   * Firing (no polling): on insert, pg_net calls the `remote-fire` Edge Function (?cmd=<id>).
--     It POSTs {"text": "<press JSON>"} once to the Remote runner (a Claude Code routine; Supabase
--     secrets REMOTE_RUNNER_URL / REMOTE_RUNNER_TOKEN) and calls remote_fired(): picked + the run's
--     claude_code_session_url, or failed ("Remote runner not connected yet" without the secrets).
--     Never retried by itself (each call starts a new run).
--   * Results: the runner writes Inbox/Slate/remote-<id>.json to the brain (agent feed kind status,
--     data.command_id / status / steps / result / error); brain-sync passes it to
--     agent_feed_import(), which now routes those envelopes to remote_import(). While a press is
--     picked / running, remote_sync_kick() (pg_cron every 5 minutes) has `remote-fire` dispatch
--     brain-sync, at most once per 2 minutes. The app re-reads every 10 s only while one is open.
--   * Guards (server side, all in remote_commands_in()): run / refresh / action once a minute per
--     target, wake once per deal per hour (any time of day, Zuhayr 12/13), remind once per lead per 12 h,
--     pause and the client-facing actions only with payload.confirm = 'yes'. Nothing here messages a
--     client: agents do, after Zuhayr's tap.
--   * agent_status (one row per agent) and remote_runner (one row: what the runner last said about
--     the Mac, which the Mac-bound agents need) from the runner's status envelopes (data.agents,
--     data.mac). Owner read, server write. The runner's own envelopes never become an agent.
--   * remote_hot: hot leads already pushed / dismissed (CLOSE IT banner). remote_hot_scan() (pg_cron,
--     every 5 minutes, any time) pushes Zuhayr once per new hot lead.
--   * Approve inbox (remote_card): every client text an agent drafted (data.approve.kind client_text),
--     $2,000+ quotes and monthly plans, the daily audits. Decisions (remote_decision): every open
--     question with its options as buttons: agent tasks with data.options, the brain's decisions
--     and Needs Zuhayr items and handoffs waiting on him (from brain_snapshot). Money goal $12K/month.
--   * Schedule (Zuhayr 12/13): schedule_extras(from, to) for the owner's Schedule tab, one call:
--       grey     every open booking proposal (Full Chat Scan → Booking Scanner, agent feed bookings,
--                Booking intake, Leads, Deal Desk) on its date: "From texts · not confirmed", with a
--                clash chip (a booked shoot within 2 hours, or nobody free at that hour). Confirm =
--                the existing Finalize path; Edit = booking_proposal_edit(); Not a shoot = decide.
--       crew     shoots with an open shoot part: up to 3 suggested people (free that day, nothing else
--                booked) and agent crew questions for that shoot (data.shoot_id / topic crew). Tapping
--                a name assigns through owner_assign (the app's Undo).
--     Grey tickets can be assigned before they're confirmed (booking_proposals.person_id, owner only:
--     booking_proposal_assign); the card takes that person's color and Finalize keeps them. Every
--     active person gets a stable color (people.color, filled once from the Slate palette where empty;
--     Zuhayr changes it on their team page).
--     Partner: grey tickets only with settings.partner_money (they carry no amounts). Crew: null.
--   * cockpit_panel(): the screen's one call. Today strip, hot leads, Approve inbox, money gauge,
--     agents with the runner's status, actions, master state, the last 50 presses. null for anyone
--     but Zuhayr. remote_route(text): which agent a COMMAND goes to.
-- Money (gauge, who owes us, quote amounts, reminder amounts) is in cockpit_panel(), remote_commands
-- and the agent's handoff only, all owner-only. What the runner is sent (remote_fire_text) has none.
-- Safe to run twice. Staging first; supabase/tests/rls.sql must print RLS OK.

-- ---------------------------------------------------------------- agent_commands: kind 'remote'

alter table public.agent_commands drop constraint if exists agent_commands_kind_check;
alter table public.agent_commands add constraint agent_commands_kind_check
  check (kind in ('command', 'outreach', 'finalize', 'remote'));
alter table public.agent_commands add column if not exists remote_id uuid;

-- ---------------------------------------------------------------- remote_commands

create table if not exists public.remote_commands (
  id               uuid primary key default gen_random_uuid(),
  kind             text not null check (kind in ('run', 'pause', 'resume', 'refresh', 'action', 'command',
                                                 'approve', 'edit', 'reject', 'wake', 'remind', 'decide')),
  target           text not null check (length(target) between 1 and 200),
  payload          jsonb not null default '{}'::jsonb check (jsonb_typeof(payload) = 'object' and length(payload::text) <= 8000),
  status           text not null default 'queued' check (status in ('queued', 'picked', 'running', 'done', 'failed')),
  -- Live progress lines from the runner or the agent, oldest first: ["Reading WhatsApp…", …]
  steps            jsonb not null default '[]'::jsonb check (jsonb_typeof(steps) = 'array' and length(steps::text) <= 6000),
  result           text check (result is null or length(result) <= 1000),
  error            text check (error is null or length(error) <= 500),
  agent_command_id uuid references public.agent_commands (id) on delete set null,
  -- The Remote runner's run for this press (Open run), from the routine's fire answer.
  session_url      text check (session_url is null or (length(session_url) <= 300 and session_url ~ '^https://')),
  created_by       uuid references public.people (id) on delete set null,
  created_at       timestamptz not null default now(),
  picked_at        timestamptz,
  done_at          timestamptz
);
create index if not exists remote_commands_recent_idx on public.remote_commands (created_at desc);
create index if not exists remote_commands_open_idx on public.remote_commands (created_at) where status in ('queued', 'picked', 'running');
create index if not exists remote_commands_target_idx on public.remote_commands (kind, target, created_at desc);

alter table public.agent_commands drop constraint if exists agent_commands_remote_id_fkey;
alter table public.agent_commands add constraint agent_commands_remote_id_fkey
  foreign key (remote_id) references public.remote_commands (id) on delete set null;

drop trigger if exists audit_remote_commands on public.remote_commands;
create trigger audit_remote_commands after insert or update or delete on public.remote_commands
  for each row execute function public.audit_row();

alter table public.remote_commands enable row level security;
revoke all on public.remote_commands from public, anon, authenticated;
grant select, insert on public.remote_commands to authenticated;
grant select, insert, update, delete on public.remote_commands to service_role;
drop policy if exists remote_commands_owner_read on public.remote_commands;
create policy remote_commands_owner_read on public.remote_commands for select to authenticated using (public.is_owner());
drop policy if exists remote_commands_owner_insert on public.remote_commands;
create policy remote_commands_owner_insert on public.remote_commands for insert to authenticated with check (public.is_owner());

-- ---------------------------------------------------------------- agent_status, remote_runner, remote_hot

create table if not exists public.agent_status (
  agent_id    uuid primary key references public.sales_agents (id) on delete cascade,
  state       text not null check (state in ('running', 'paused', 'failed', 'idle')),
  last_run    timestamptz,
  next_run    timestamptz,
  last_result text check (last_result is null or length(last_result) <= 300),
  at          timestamptz not null default now()
);
alter table public.agent_status enable row level security;
revoke all on public.agent_status from public, anon, authenticated;
grant select on public.agent_status to authenticated;
grant select, insert, update, delete on public.agent_status to service_role;
drop policy if exists agent_status_owner_read on public.agent_status;
create policy agent_status_owner_read on public.agent_status for select to authenticated using (public.is_owner());

create table if not exists public.remote_runner (
  id      int primary key default 1 check (id = 1),
  seen_at timestamptz not null,
  mac     text not null default 'online' check (mac in ('online', 'asleep')),
  note    text check (note is null or length(note) <= 200)
);
alter table public.remote_runner enable row level security;
revoke all on public.remote_runner from public, anon, authenticated;
grant select on public.remote_runner to authenticated;
grant select, insert, update, delete on public.remote_runner to service_role;
drop policy if exists remote_runner_owner_read on public.remote_runner;
create policy remote_runner_owner_read on public.remote_runner for select to authenticated using (public.is_owner());

create table if not exists public.remote_hot (
  key       text primary key check (length(key) between 1 and 80),   -- bp:<proposal id> | lead:<notion id>
  client    text check (client is null or length(client) <= 200),
  pushed_at timestamptz,
  seen_at   timestamptz                                             -- Zuhayr tapped Got it
);
alter table public.remote_hot enable row level security;
revoke all on public.remote_hot from public, anon, authenticated;
grant select on public.remote_hot to authenticated;
grant select, insert, update, delete on public.remote_hot to service_role;
drop policy if exists remote_hot_owner_read on public.remote_hot;
create policy remote_hot_owner_read on public.remote_hot for select to authenticated using (public.is_owner());

-- Live LEDs: Realtime delivers remote_commands changes (RLS applies: owner only).
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'remote_commands') then
    alter publication supabase_realtime add table public.remote_commands;
  end if;
end;
$$;

-- ---------------------------------------------------------------- the eight cockpit agents and the actions

-- Two more agents the cockpit names (0042 seeded both; on conflict keeps a renamed or existing row).
insert into public.sales_agents (name, kind, channel, owner_chat_match, sort) values
  ('Chief of Staff',  'ops', 'Main brain, Claude board', '{}', 70),
  ('Systems Manager', 'ops', 'System map, usage',        '{}', 80)
on conflict (name) do nothing;

-- key → the agent's name in sales_agents, the button label, order.
create or replace function public.remote_agent_keys()
returns table (key text, label text, name text, sort int)
language sql immutable as $$
  values ('closer', 'Closer', 'Marketplace Closer', 1), ('deal', 'Deal Desk', 'Deal Desk', 2), ('email', 'Email', 'Email Manager', 3),
         ('linkedin', 'LinkedIn', 'LinkedIn', 4), ('research', 'Researcher', 'Researcher', 5), ('audit', 'Audit Builder', 'Audit Builder', 6),
         ('cos', 'Chief of Staff', 'Chief of Staff', 7), ('systems', 'Systems', 'Systems Manager', 8)
$$;

-- ACTIONS: key → label, the agents it goes to (empty = the runner does it itself; 'owes' is
-- answered here at once), and whether it reaches clients or crew (confirm first).
create or replace function public.remote_action_keys()
returns table (key text, label text, agents text[], risky boolean, sort int)
language sql immutable as $$
  values ('scan', 'Full Chat Scan', '{Booking Scanner}'::text[], false, 1), ('pdf', 'Schedule PDF', '{}'::text[], false, 2),
         ('leads', 'Find Leads', '{Researcher}'::text[], false, 3),
         ('follow', 'Send Follow-ups', '{Email Manager,Marketplace Closer}'::text[], true, 4),
         ('deposits', 'Chase Deposits', '{Deal Desk}'::text[], true, 5), ('audits', 'Build Audits', '{Audit Builder}'::text[], false, 6),
         ('owes', 'Who Owes Us', '{}'::text[], false, 7), ('callsheet', 'Crew Call Sheet', '{Chief of Staff}'::text[], true, 8),
         ('brief', 'Morning Brief', '{Chief of Staff}'::text[], false, 9), ('usage', 'Usage Check', '{Systems Manager}'::text[], false, 10)
$$;
revoke execute on function public.remote_agent_keys(), public.remote_action_keys() from public, anon;
grant execute on function public.remote_agent_keys(), public.remote_action_keys() to authenticated, service_role;

-- What each action tells its agent (the handoff body).
create or replace function public.remote_action_body(k text) returns text
language sql immutable as $$
  select case k
    when 'scan' then 'Run a full chat scan now (all chats, today + next 7 days). Report every booking to Slate (kind booking) and your progress with data.command_id.'
    when 'leads' then 'Run a lead research round now (your normal round), log to Notion Leads, then report to Slate.'
    when 'follow' then 'Send the follow-ups that are due now (your due list in .tools/state/agent-queues.json). Normal rules: nothing new to a client without an OK''d template.'
    when 'deposits' then 'Chase the unpaid deposits now: a polite reminder to each client whose Pay status is Deposit due or overdue, through their owner chat. Never change a price.'
    when 'audits' then 'Build the next 5 audits now and hold them for Zuhayr''s OK.'
    when 'callsheet' then 'Post tomorrow''s crew call sheet in #shoots now (times, addresses, crew).'
    when 'brief' then 'Send Zuhayr''s morning brief now.'
    when 'usage' then 'Run a usage check now (limits, spend, heaviest runs) and report it to Slate.'
  end
$$;

-- ---------------------------------------------------------------- small helpers

-- The runner's own name in its envelopes (any of these, any case).
create or replace function public.remote_is_runner(n text) returns boolean
language sql immutable as $$ select lower(trim(coalesce(n, ''))) in ('remote runner', 'slate remote runner', 'mac runner') $$;

-- An agent by key ('closer'), cockpit label ('Closer') or name ('Marketplace Closer'), any case.
create or replace function public.remote_agent_id(x text) returns uuid
language sql stable security definer set search_path = public as $$
  select a.id from sales_agents a
   where lower(a.name) = lower(trim(coalesce(x, '')))
      or lower(a.name) = (select lower(k.name) from public.remote_agent_keys() k
                           where lower(k.key) = lower(trim(coalesce(x, ''))) or lower(k.label) = lower(trim(coalesce(x, ''))) limit 1)
   order by a.active desc, a.sort limit 1
$$;
revoke execute on function public.remote_agent_id(text) from public, anon, authenticated;
grant execute on function public.remote_agent_id(text) to service_role;

-- COMMAND's keyword router: which agent a free-text task goes to, and the word that decided it.
-- First match wins, top to bottom; nothing matched → Chief of Staff.
create or replace function public.remote_route(body text) returns jsonb
language sql immutable as $$
  with r(n, pat, agent) as (values
    (1, '\m(audits?)\M', 'Audit Builder'),
    (2, '\m(linkedin|connections?|invites?)\M', 'LinkedIn'),
    (3, '\m(thumbtack|craigslist|yelp|marketplace|bark|gigsalad)\M', 'Marketplace Closer'),
    (4, '\m(deposits?|invoices?|paid|pay|payment|owes?|owed|balance|zelle|contract|deal|deals)\M', 'Deal Desk'),
    (5, '\m(email|emails|inbox|gmail|bounces?|warmup|cold)\M', 'Email Manager'),
    (6, '\m(quote|quotes|book|booking|lead says|close)\M', 'Marketplace Closer'),
    (7, '\m(leads?|research|prospects?|niches?|find)\M', 'Researcher'),
    (8, '\m(usage|limits?|scheduled task|tasks? failed|system|systems|broken|fix)\M', 'Systems Manager'))
  select coalesce(
    (select jsonb_build_object('agent', r.agent, 'why', (regexp_match(lower(coalesce(body, '')), r.pat))[1])
       from r where lower(coalesce(body, '')) ~ r.pat order by r.n limit 1),
    jsonb_build_object('agent', 'Chief of Staff', 'why', null))
$$;
revoke execute on function public.remote_route(text) from public, anon;
grant execute on function public.remote_route(text) to authenticated, service_role;

-- What the runner is sent: the payload without amounts (the agent reads them in its handoff).
create or replace function public.remote_payload_public(p jsonb) returns jsonb
language sql immutable as $$
  select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb)
    from jsonb_each(coalesce(p, '{}'::jsonb)) e
   where e.key in ('text', 'reason', 'client', 'agents', 'label', 'card', 'to', 'why', 'action', 'scope', 'question', 'choice', 'ask_agent')
$$;

-- ---------------------------------------------------------------- hot leads

-- Hot right now: a CONFIRMED booking proposal still open, or a lead that reached Deal stage Yes /
-- Approved / Signed / Deposit (Deal Desk log, last 3 days) or an [AGREED] tag (edited in the last 3
-- days), not Booked or Lost yet. key, client, why, agent (the lead's owner chat, else Deal Desk).
create or replace function public.remote_hot_now()
returns table (key text, client text, why text, agent_id uuid, at timestamptz)
language sql stable security definer set search_path = public as $$
  select 'bp:' || p.id, p.client,
         'Said yes' || coalesce(' to ' || to_char(p.day, 'Dy Mon FMDD'), '') || coalesce(' ' || p.start_time, ''),
         coalesce(public.sales_agent_for(l.owner_chat), (select a.id from sales_agents a where a.kind = 'desk' and a.active order by a.sort limit 1)),
         p.created_at
    from booking_proposals p
    left join leads_mirror l on p.lead_notion_id is not null and public.bp_nid(l.notion_id) = public.bp_nid(p.lead_notion_id)
   where p.status = 'open' and p.confidence = 'CONFIRMED' and p.created_at > now() - interval '3 days'
     and (p.day is null or p.day >= public.central_today())
  union all
  select 'lead:' || m.notion_id, m.business,
         case when m.deal_stage in ('Yes', 'Approved', 'Signed', 'Deposit') then 'Deal stage ' || m.deal_stage else 'Agreed price and scope' end,
         coalesce(public.sales_agent_for(m.owner_chat), (select a.id from sales_agents a where a.kind = 'desk' and a.active order by a.sort limit 1)),
         coalesce((select max(g.at) from deal_stage_log g where g.lead_id = m.notion_id and g.stage = m.deal_stage), m.edited_at)
    from leads_mirror m
   where coalesce(m.deal_stage, '') not in ('Booked', 'Delivered', 'Closed-out', 'Lost')
     and coalesce(m.status, '') not in ('Won', 'Lost')
     and ((m.deal_stage in ('Yes', 'Approved', 'Signed', 'Deposit')
           and exists (select 1 from deal_stage_log g where g.lead_id = m.notion_id and g.stage = m.deal_stage and g.at > now() - interval '3 days'))
          or (public.lead_last_tag(m.note_tags) = 'AGREED' and m.edited_at > now() - interval '3 days'))
$$;
revoke execute on function public.remote_hot_now() from public, anon, authenticated;
grant execute on function public.remote_hot_now() to service_role;

-- Every 5 minutes (pg_cron): push Zuhayr once per new hot lead, any time. Returns how many.
create or replace function public.remote_hot_scan() returns int
language plpgsql security definer set search_path = public as $$
declare
  r record;
  o record;
  n int := 0;
begin
  for r in select x.* from public.remote_hot_now() x
            where not exists (select 1 from remote_hot h where h.key = x.key and h.pushed_at is not null) loop
    insert into remote_hot (key, client, pushed_at) values (r.key, left(r.client, 200), now())
    on conflict (key) do update set pushed_at = now(), client = excluded.client where remote_hot.pushed_at is null;
    continue when not found;
    for o in select id from people where role = 'owner' and active loop
      perform public.notify(o.id, 'hot_lead', 'CLOSE IT: ' || left(r.client, 80), r.why || '. Open Remote to wake the owner chat.', '?tab=remote', 'hot:' || r.key);
    end loop;
    n := n + 1;
  end loop;
  return n;
end;
$$;
revoke execute on function public.remote_hot_scan() from public, anon, authenticated;
grant execute on function public.remote_hot_scan() to service_role;

-- Got it on the banner: it stops showing. Owner only.
create or replace function public.remote_hot_seen(key text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  if key is null or length(key) > 80 then raise exception 'BAD_KEY' using errcode = 'P0001'; end if;
  insert into remote_hot (key, seen_at) values (remote_hot_seen.key, now())
  on conflict on constraint remote_hot_pkey do update set seen_at = now();
end;
$$;
revoke execute on function public.remote_hot_seen(text) from public, anon;
grant execute on function public.remote_hot_seen(text) to authenticated;

-- ---------------------------------------------------------------- insert: fill, check, hand off

-- BEFORE INSERT: the server decides status, steps, who and when; checks the guards; works out
-- the agents (payload.agents) and the agent handoff text (payload._body, taken out again after).
create or replace function public.remote_commands_in() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  p jsonb := coalesce(new.payload, '{}'::jsonb);
  t text := trim(new.target);
  last timestamptz;
  ag text[];
  body text;
  r record;
  aid uuid;
  txt text := nullif(trim(coalesce(new.payload ->> 'text', '')), '');
begin
  -- RLS also says owner only; refusing here first keeps a guard's answer (TOO_SOON…) from anyone else.
  -- current_setting('role') is the caller's role (the app's 'authenticated'), even in this definer function.
  if current_setting('role', true) in ('authenticated', 'anon') and not public.is_owner() then
    raise exception 'OWNER_ONLY' using errcode = '42501';
  end if;
  new.target := t;
  new.status := 'queued'; new.steps := '[]'::jsonb; new.result := null; new.error := null;
  new.picked_at := null; new.done_at := null; new.agent_command_id := null; new.session_url := null;
  new.created_at := now(); new.created_by := public.my_person_id();
  if txt is not null and length(txt) > 2000 then raise exception 'TOO_LONG' using errcode = 'P0001'; end if;
  -- One press at a time per kind + target (a double tap, two phones).
  perform pg_advisory_xact_lock(hashtext('remote_cmd:' || new.kind || ':' || t));

  if new.kind in ('run', 'refresh', 'action', 'command') then
    select max(c.created_at) into last from remote_commands c where c.kind = new.kind and c.target = t and c.created_at > now() - interval '1 minute';
    if last is not null and new.kind <> 'command' then
      raise exception 'TOO_SOON:%', ceil(extract(epoch from (last + interval '1 minute' - now())))::int using errcode = 'P0001';
    end if;
  end if;

  if new.kind = 'run' then
    aid := public.remote_agent_id(t);
    if aid is null then raise exception 'NO_AGENT' using errcode = 'P0001'; end if;
    ag := array[(select name from sales_agents where id = aid)];
    body := coalesce(txt, 'Zuhayr tapped Run now in Slate (Remote): do your next scheduled step on this run, then report to Slate (Inbox/Slate/, see Systems/Agent feed.md). Put data.command_id in your status report.');
  elsif new.kind in ('pause', 'resume') then
    if new.kind = 'pause' and coalesce(p ->> 'confirm', '') <> 'yes' then raise exception 'CONFIRM' using errcode = 'P0001'; end if;
    -- all = EVERYTHING (Zuhayr 12/13): every agent and the scanner; the runner pauses every scheduled task but itself.
    if lower(t) = 'all' then p := p || '{"scope": "everything"}'::jsonb; end if;
    ag := case lower(t) when 'all' then (select array_agg(k.name order by k.sort) from public.remote_agent_keys() k) || array['Booking Scanner']
                        when 'outreach' then array['Marketplace Closer', 'Email Manager', 'LinkedIn']
                        else (select array[a.name] from sales_agents a where a.id = public.remote_agent_id(t)) end;
    if ag is null then raise exception 'NO_AGENT' using errcode = 'P0001'; end if;
  elsif new.kind = 'refresh' then
    ag := (select array_agg(k.name order by k.sort) from public.remote_agent_keys() k);
  elsif new.kind = 'action' then
    select * into r from public.remote_action_keys() k where k.key = t;
    if not found then raise exception 'BAD_ACTION' using errcode = 'P0001'; end if;
    if r.risky and coalesce(p ->> 'confirm', '') <> 'yes' then raise exception 'CONFIRM' using errcode = 'P0001'; end if;
    ag := r.agents;
    body := public.remote_action_body(t);
    p := p || jsonb_build_object('label', r.label);
  elsif new.kind = 'command' then
    if txt is null then raise exception 'EMPTY' using errcode = 'P0001'; end if;
    -- The owner's pick wins; else the router.
    aid := public.remote_agent_id(coalesce(nullif(t, 'auto'), public.remote_route(txt) ->> 'agent'));
    if aid is null then aid := public.remote_agent_id(public.remote_route(txt) ->> 'agent'); end if;
    if aid is null then raise exception 'NO_AGENT' using errcode = 'P0001'; end if;
    ag := array[(select name from sales_agents where id = aid)];
    new.target := ag[1];
    body := txt;
  elsif new.kind in ('approve', 'edit', 'reject') then
    if new.kind = 'reject' and nullif(trim(coalesce(p ->> 'reason', '')), '') is null then raise exception 'REASON' using errcode = 'P0001'; end if;
    if new.kind = 'edit' and txt is null then raise exception 'EMPTY' using errcode = 'P0001'; end if;
    select * into r from public.remote_card(t);
    if not found then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
    p := p || jsonb_build_object('card', r.type, 'client', r.client, 'to', r.to_who);
    begin
      ag := array[coalesce((select name from sales_agents where id = r.agent_id), 'Deal Desk')];
      body := case new.kind
        when 'approve' then 'Zuhayr APPROVED in Slate (Remote): ' || r.title
                            || case when r.text is not null then E'\n\nSend exactly this' || coalesce(' to ' || r.to_who, '') || E':\n\n' || r.text else '' end
                            || E'\n\nDo it on this run, then report to Slate with data.command_id.'
        when 'edit' then 'Zuhayr EDITED it in Slate (Remote): ' || r.title || E'\n\nUse his wording instead' || coalesce(' (to ' || r.to_who || ')', '') || E':\n\n' || txt
                         || E'\n\nSend / do it with this wording on this run, then report to Slate with data.command_id.'
        else 'Zuhayr REJECTED in Slate (Remote): ' || r.title || E'\n\nReason: ' || trim(p ->> 'reason') || E'\n\nDo not send it. Drop it or rework it, then report to Slate with data.command_id.' end;
    end;
  elsif new.kind = 'wake' then
    select max(c.created_at) into last from remote_commands c where c.kind = 'wake' and c.target = t and c.created_at > now() - interval '1 hour';
    if last is not null then raise exception 'TOO_SOON:%', ceil(extract(epoch from (last + interval '1 hour' - now())))::int using errcode = 'P0001'; end if;
    select * into r from public.remote_hot_now() x where x.key = t;
    if not found then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
    ag := array[coalesce((select name from sales_agents where id = r.agent_id), 'Deal Desk')];
    p := p || jsonb_build_object('client', r.client, 'why', r.why);
    body := 'HOT DEAL, close it now: ' || r.client || ' (' || r.why || '). Zuhayr tapped CLOSE IT in Slate. Confirm in writing and ask for the deposit, per Sales/Quote and close.md. Report to Slate with data.command_id.';
  elsif new.kind = 'decide' then
    if nullif(trim(coalesce(p ->> 'choice', '')), '') is null then raise exception 'EMPTY' using errcode = 'P0001'; end if;
    if length(p ->> 'choice') > 300 then raise exception 'TOO_LONG' using errcode = 'P0001'; end if;
    select * into r from public.remote_decision(t);
    if not found then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
    p := p || jsonb_build_object('question', left(r.question, 300), 'ask_agent', r.agent, 'choice', left(trim(p ->> 'choice'), 300));
    -- An agent Slate knows gets the answer as a handoff (brain-sync); else the runner writes it.
    ag := case when public.remote_agent_id(r.agent) is not null then array[(select name from sales_agents where id = public.remote_agent_id(r.agent))] else '{}' end;
    if cardinality(ag) > 0 then
      body := 'Zuhayr decided in Slate (Remote): ' || r.question || E'\n\nAnswer: ' || trim(p ->> 'choice') || E'\n\nAct on it on this run, then report to Slate with data.command_id.';
    end if;
  elsif new.kind = 'remind' then
    if coalesce(p ->> 'confirm', '') <> 'yes' then raise exception 'CONFIRM' using errcode = 'P0001'; end if;
    select max(c.created_at) into last from remote_commands c where c.kind = 'remind' and c.target = t and c.created_at > now() - interval '12 hours';
    if last is not null then raise exception 'TOO_SOON:%', ceil(extract(epoch from (last + interval '12 hours' - now())))::int using errcode = 'P0001'; end if;
    select l.business, l.owner_chat, l.pay_status, l.pay_due, public.cc_owed(l.pay_status, l.deposit, l.job_value, l.collected) as owed into r
      from leads_mirror l where l.notion_id = t;
    if not found or coalesce(r.owed, 0) <= 0 then raise exception 'NOT_OWED' using errcode = 'P0001'; end if;
    ag := array[coalesce((select name from sales_agents where id = public.sales_agent_for(r.owner_chat)), 'Deal Desk')];
    p := p || jsonb_build_object('client', r.business);
    body := 'Send ' || r.business || ' a polite deposit reminder now: $' || to_char(r.owed, 'FM999,990.00') || ' (' || r.pay_status || ')'
            || coalesce(', due ' || to_char(r.pay_due, 'Mon FMDD'), '') || '. Use their thread, keep it short, never change the price. Report to Slate with data.command_id.';
  end if;

  new.payload := (p - 'confirm') || jsonb_build_object('agents', to_jsonb(coalesce(ag, '{}'::text[])))
                 || case when body is not null then jsonb_build_object('_body', body) else '{}'::jsonb end;
  return new;
end;
$$;
revoke execute on function public.remote_commands_in() from public, anon, authenticated;

-- AFTER INSERT: the agent handoffs, the instant answer (Who Owes Us) and the kick.
create or replace function public.remote_commands_after() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  body text := new.payload ->> '_body';
  nm text;
  cid uuid;
  first_id uuid;
  r record;
  msg text;
begin
  if body is not null then
    for nm in select jsonb_array_elements_text(new.payload -> 'agents') loop
      insert into agent_commands (agent_id, kind, body, urgent, remote_id, created_by)
      select a.id, 'remote', left(body, 2000), true, new.id, new.created_by from sales_agents a where a.id = public.remote_agent_id(nm)
      returning id into cid;
      first_id := coalesce(first_id, cid);
    end loop;
  end if;

  if new.kind = 'action' and new.target = 'owes' then
    select count(*) as n, coalesce(sum(o.owed), 0) as total,
           string_agg(o.business || ' $' || to_char(o.owed, 'FM999,990'), ', ' order by o.owed desc) as who
      into r from (select l.business, public.cc_owed(l.pay_status, l.deposit, l.job_value, l.collected) as owed
                     from leads_mirror l
                    where coalesce(l.pay_status, '') ~ '(due|overdue)$' and coalesce(l.deal_stage, '') not in ('Lost', 'Closed-out')) o
     where o.owed > 0;
    msg := case when r.n = 0 then 'Nobody owes us right now.'
                else '$' || to_char(r.total, 'FM999,990') || ' owed by ' || r.n || ': ' || r.who end;
    update remote_commands set status = 'done', done_at = now(), picked_at = now(), result = left(msg, 1000),
           payload = payload - '_body' where id = new.id;
    return null;
  end if;

  -- An agent report card is closed once Zuhayr decides (Approve/Edit = done, Reject = dismissed).
  if new.kind in ('approve', 'edit', 'reject', 'decide') and new.target like 'rep:%' then
    update agent_reports set state = case when new.kind = 'reject' then 'dismissed' else 'done' end, decided_at = now()
     where id::text = substr(new.target, 5) and state = 'open';
  end if;
  if new.kind = 'wake' then
    insert into remote_hot (key, seen_at) values (new.target, now()) on conflict (key) do update set seen_at = now();
  end if;

  update remote_commands set agent_command_id = first_id, payload = payload - '_body' where id = new.id;
  -- The Remote runner gets it now (remote-fire) and the handoffs reach the brain (brain-sync).
  begin
    perform public.call_crewhub_function('remote-fire', '?cmd=' || new.id);
  exception when others then null; -- a kick must never undo the press
  end;
  if first_id is not null then perform public.sales_desk_kick(); end if;
  return null;
end;
$$;
revoke execute on function public.remote_commands_after() from public, anon, authenticated;

drop trigger if exists remote_commands_in on public.remote_commands;
create trigger remote_commands_in before insert on public.remote_commands for each row execute function public.remote_commands_in();
drop trigger if exists remote_commands_after on public.remote_commands;
create trigger remote_commands_after after insert on public.remote_commands for each row execute function public.remote_commands_after();

-- The agent closed the handoff (status: done, brain-sync) → the press is done, unless the runner
-- or the agent already said so.
create or replace function public.remote_from_agent_command() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.remote_id is not null and new.status = 'done' and old.status is distinct from 'done' then
    update remote_commands c set status = 'done', done_at = now(),
           result = coalesce(c.result, 'Done by ' || (select a.name from sales_agents a where a.id = new.agent_id) || '.')
     where c.id = new.remote_id and c.status in ('queued', 'picked', 'running')
       and not exists (select 1 from agent_commands x where x.remote_id = c.id and x.id <> new.id and x.status <> 'done');
  end if;
  return null;
end;
$$;
revoke execute on function public.remote_from_agent_command() from public, anon, authenticated;
drop trigger if exists agent_commands_remote_done on public.agent_commands;
create trigger agent_commands_remote_done after update of status on public.agent_commands
  for each row execute function public.remote_from_agent_command();

-- ---------------------------------------------------------------- Approve inbox

-- Every decision waiting on Zuhayr, one row per card:
--   rep:<report id>          an agent task with data.approve = {kind: client_text|quote|plan|audit,
--                            to, text, amount, owner_chat}, or any open task from Audit Builder
--   deal:<notion id>         a Lead at Deal stage Quoted / Yes for $2,000+ or a monthly plan,
--                            edited in the last 30 days, not decided here in the last 30 days
-- (Crew picks are not here: Zuhayr 12/13.)
create or replace function public.remote_card(k text default null)
returns table (key text, type text, title text, client text, to_who text, text text, amount numeric, agent_id uuid,
               agent text, link text, day date, at timestamptz)
language sql stable security definer set search_path = public as $$
  with d as (  -- decided here recently
    select distinct c.target from remote_commands c
     where c.kind in ('approve', 'edit', 'reject') and c.created_at > now() - interval '30 days'
  ),
  rep as (
    select 'rep:' || x.id as key,
           coalesce(nullif(x.data -> 'approve' ->> 'kind', ''), case when a.name = 'Audit Builder' then 'audit' else 'task' end) as type,
           x.title, nullif(x.data -> 'approve' ->> 'client', '') as client, nullif(left(x.data -> 'approve' ->> 'to', 120), '') as to_who,
           nullif(left(x.data -> 'approve' ->> 'text', 2000), '') as text,
           case when (x.data -> 'approve' ->> 'amount') ~ '^\d+(\.\d+)?$' then (x.data -> 'approve' ->> 'amount')::numeric end as amount,
           coalesce(public.sales_agent_for(x.data -> 'approve' ->> 'owner_chat'), x.agent_id) as agent_id, x.link, null::date as day, x.at
      from agent_reports x join sales_agents a on a.id = x.agent_id
     where x.state = 'open' and x.kind = 'task'
       and ((x.data -> 'approve' ->> 'kind') in ('client_text', 'quote', 'plan', 'audit') or a.name = 'Audit Builder')
       and (k is null or 'rep:' || x.id = k)
  ),
  deal as (
    select 'deal:' || m.notion_id as key, case when coalesce(m.deal_type, '') ~* 'month|retainer|plan' then 'plan' else 'quote' end as type,
           case when coalesce(m.deal_type, '') ~* 'month|retainer|plan' then 'Monthly plan' else 'Quote' end
             || coalesce(' $' || to_char(m.job_value, 'FM999,990'), '') || ': ' || m.business as title,
           m.business as client, null::text as to_who, m.next_move as text, m.job_value as amount,
           coalesce(public.sales_agent_for(m.owner_chat), (select a.id from sales_agents a where a.kind = 'desk' and a.active order by a.sort limit 1)) as agent_id,
           m.url as link, m.deal_date as day, m.edited_at as at
      from leads_mirror m
     where m.deal_stage in ('Quoted', 'Yes')
       and (coalesce(m.job_value, 0) >= 2000 or coalesce(m.deal_type, '') ~* 'month|retainer|plan')
       and m.edited_at > now() - interval '30 days'
       and not exists (select 1 from d where d.target = 'deal:' || m.notion_id)
       and (k is null or 'deal:' || m.notion_id = k)
  )
  select r0.key, r0.type, r0.title, r0.client, r0.to_who, r0.text, r0.amount, r0.agent_id, a.name,
         r0.link, r0.day, r0.at
    from (select * from rep union all select * from deal) r0
    left join sales_agents a on a.id = r0.agent_id
$$;
revoke execute on function public.remote_card(text) from public, anon, authenticated;
grant execute on function public.remote_card(text) to service_role;

-- ---------------------------------------------------------------- Decisions

-- A crew question ("who shoots?"): data.topic 'crew' or a data.shoot_id. Those go to Schedule's
-- Needs crew row, never the Remote's Decisions (Zuhayr 12/13).
create or replace function public.remote_is_crew_q(d jsonb) returns boolean
language sql immutable as $$ select coalesce(d ->> 'topic', '') = 'crew' or coalesce(d ->> 'shoot_id', '') <> '' $$;

-- Every open question for Zuhayr, with its options (buttons):
--   rep:<report id>    an agent task with data.options (["Juvsionz", "Hadi", "Skip"] or [{label}]);
--                      the asking agent = the report's agent
--   adm:<key>          the brain's decisions (dash_inputs.json, Office → Decisions), options from it;
--                      Chief of Staff routes the answer. Not when answered in Office already.
--   brain:<task key>   Needs Zuhayr items and handoffs waiting on him (brain_snapshot tasks.zuhayr);
--                      options OK / Not now; asking agent = the handoff's From, else CrewHub App Builder.
--                      Not when ticked done in Office.
-- Answered here once (any 'decide' for the key) = gone.
create or replace function public.remote_decision(k text default null)
returns table (key text, source text, question text, detail text, options jsonb, agent text, link text, at timestamptz)
language sql stable security definer set search_path = public as $$
  with snap as (select b.data, b.synced_at from brain_snapshot b where b.id = 1),
  q as (
    select 'rep:' || x.id as key, 'agent' as source, x.title as question, left(x.body, 400) as detail,
           (select coalesce(jsonb_agg(to_jsonb(left(coalesce(o ->> 'label', o #>> '{}'), 60)) order by n), '[]'::jsonb)
              from jsonb_array_elements(x.data -> 'options') with ordinality e(o, n)
             where n <= 6 and coalesce(o ->> 'label', o #>> '{}') is not null) as options,
           a.name as agent, x.link, x.at
      from agent_reports x join sales_agents a on a.id = x.agent_id
     where x.state = 'open' and x.kind = 'task' and jsonb_typeof(x.data -> 'options') = 'array' and not (x.data ? 'approve')
       and not public.remote_is_crew_q(x.data)  -- crew questions go to Schedule (Zuhayr 12/13)
    union all
    select 'adm:' || (d ->> 'key'), 'brain', d ->> 'text',
           case when coalesce((d ->> 'dollars')::numeric, 0) > 0 then '$' || to_char((d ->> 'dollars')::numeric, 'FM999,990') || ' at stake' end,
           coalesce((select jsonb_agg(to_jsonb(left(o ->> 'label', 60)) order by n) from jsonb_array_elements(public.cc_list(d -> 'options')) with ordinality e(o, n)
                      where n <= 6 and o ->> 'label' is not null), '[]'::jsonb),
           'Chief of Staff', null, (select synced_at from snap)
      from snap cross join jsonb_array_elements(public.cc_list(snap.data -> 'decisions')) d
     where d ->> 'key' is not null and d ->> 'text' is not null
       and not exists (select 1 from office_answers oa where oa.decision_key = d ->> 'key')
    union all
    select 'brain:' || (t ->> 'key'), lower(coalesce(t ->> 'source', 'brain')), t ->> 'title', left(t ->> 'detail', 400), '["OK", "Not now"]'::jsonb,
           coalesce(substring(t ->> 'detail' from '^From (.+)$'), 'CrewHub App Builder'), t ->> 'link', (select synced_at from snap)
      from snap cross join jsonb_array_elements(public.cc_list(snap.data -> 'tasks' -> 'zuhayr')) t
     where t ->> 'key' is not null and t ->> 'title' is not null and coalesce(t ->> 'source', '') in ('Handoff', 'CrewHub')
       and not exists (select 1 from office_task_done od where od.task_key = t ->> 'key' and od.done)
  )
  select q.key, q.source, left(q.question, 400), q.detail, q.options, q.agent, q.link, q.at from q
   where (k is null or q.key = k) and length(q.key) <= 200
     and not exists (select 1 from remote_commands c where c.kind = 'decide' and c.target = q.key)
$$;
revoke execute on function public.remote_decision(text) from public, anon, authenticated;
grant execute on function public.remote_decision(text) to service_role;

-- brain-sync (prod) writes these to .tools/state/crewhub-decisions.json: every answer from the last
-- 30 days, so a chat that missed its handoff can still read it. Server only.
create or replace function public.remote_decisions_export() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'key', c.target, 'question', c.payload ->> 'question', 'choice', c.payload ->> 'choice',
           'agent', c.payload ->> 'ask_agent', 'status', c.status, 'at', c.created_at) order by c.created_at), '[]'::jsonb)
    from remote_commands c where c.kind = 'decide' and c.created_at > now() - interval '30 days'
$$;
revoke execute on function public.remote_decisions_export() from public, anon, authenticated;
grant execute on function public.remote_decisions_export() to service_role;

-- ---------------------------------------------------------------- the press (owner RPC)

-- What the cockpit sends. Returns { id, status, agents, result }. Errors: OWNER_ONLY, TOO_SOON:<s>,
-- CONFIRM, REASON, EMPTY, TOO_LONG, NOT_FOUND, NOT_OWED, NO_AGENT, BAD_ACTION.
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
                            'result', c.result, 'error', c.error, 'created_at', c.created_at);
end;
$$;
revoke execute on function public.remote_press(text, text, jsonb) from public, anon;
grant execute on function public.remote_press(text, text, jsonb) to authenticated;

-- ---------------------------------------------------------------- runner → Slate (server only)

-- The runner's envelopes from Inbox/Slate/remote-*.json (agent_feed_import routes them here):
--   data.command_id + data.status (picked|running|done|failed) + data.steps (["…"]) + data.result / data.error
--   data.agents [{name, state, last_run, next_run, last_result}]   data.mac 'online' | 'asleep'
-- Returns { commands, agents, runner, skipped }.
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

    -- The runner said how the Mac is.
    if d ? 'mac' then
      insert into remote_runner (id, seen_at, mac, note)
      values (1, ts, case when d ->> 'mac' = 'asleep' then 'asleep' else 'online' end, left(nullif(x ->> 'title', ''), 200))
      on conflict (id) do update set seen_at = greatest(remote_runner.seen_at, excluded.seen_at),
                                     mac = case when excluded.seen_at >= remote_runner.seen_at then excluded.mac else remote_runner.mac end,
                                     note = case when excluded.seen_at >= remote_runner.seen_at then excluded.note else remote_runner.note end;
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

-- A press's name for the log and pushes: "Run Deal Desk", "Schedule Scan", "Approve: …".
create or replace function public.remote_label(k text, t text, p jsonb) returns text
language sql immutable as $$
  select case k
    when 'run' then 'Run ' || t
    when 'pause' then 'Pause ' || case lower(t) when 'all' then 'all' when 'outreach' then 'outreach' else t end
    when 'resume' then 'Resume ' || case lower(t) when 'all' then 'all' when 'outreach' then 'outreach' else t end
    when 'refresh' then 'Refresh'
    when 'action' then coalesce(p ->> 'label', t)
    when 'command' then 'Command to ' || t
    when 'approve' then 'Approve: ' || coalesce(p ->> 'client', p ->> 'card', 'card')
    when 'edit' then 'Edit: ' || coalesce(p ->> 'client', p ->> 'card', 'card')
    when 'reject' then 'Reject: ' || coalesce(p ->> 'client', p ->> 'card', 'card')
    when 'wake' then 'Close it: ' || coalesce(p ->> 'client', 'hot lead')
    when 'remind' then 'Deposit reminder: ' || coalesce(p ->> 'client', 'client')
    when 'decide' then 'Decided: ' || coalesce(p ->> 'choice', '')
    else k end
$$;
revoke execute on function public.remote_label(text, text, jsonb) from public, anon;
grant execute on function public.remote_label(text, text, jsonb) to authenticated, service_role;

-- What remote-fire sends the runner: the press without amounts or handoff text. Server only.
create or replace function public.remote_fire_text(cmd uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('v', 1, 'id', c.id, 'kind', c.kind, 'target', c.target, 'label', public.remote_label(c.kind, c.target, c.payload),
           'agents', coalesce(c.payload -> 'agents', '[]'::jsonb), 'payload', public.remote_payload_public(c.payload) - 'agents',
           'handoffs', coalesce((select jsonb_agg(jsonb_build_object('agent', a.name, 'slate_id', x.id) order by a.name)
                                   from agent_commands x join sales_agents a on a.id = x.agent_id where x.remote_id = c.id), '[]'::jsonb),
           'created_at', c.created_at)
    from remote_commands c where c.id = cmd and c.status = 'queued'
$$;
revoke execute on function public.remote_fire_text(uuid) from public, anon, authenticated;
grant execute on function public.remote_fire_text(uuid) to service_role;

-- remote-fire's answer: the runner took it (picked, with its run link) or it didn't (failed, why).
create or replace function public.remote_fired(cmd uuid, ok boolean, session_url text default null, error text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  if ok then
    update remote_commands c set status = 'picked', picked_at = now(),
           session_url = case when remote_fired.session_url ~ '^https://' then left(remote_fired.session_url, 300) end,
           steps = c.steps || '["Runner started"]'::jsonb
     where c.id = cmd and c.status = 'queued';
  else
    update remote_commands c set status = 'failed', done_at = now(), error = left(coalesce(remote_fired.error, 'The runner did not start.'), 500)
     where c.id = cmd and c.status = 'queued';
  end if;
end;
$$;
revoke execute on function public.remote_fired(uuid, boolean, text, text) from public, anon, authenticated;
grant execute on function public.remote_fired(uuid, boolean, text, text) to service_role;

-- pg_cron every 5 minutes: while a press is picked or running, have remote-fire dispatch brain-sync
-- (GH_DISPATCH_TOKEN) so the runner's answer file is imported. At most once per 2 minutes.
-- Returns true when it kicked.
create or replace function public.remote_sync_kick() returns boolean
language plpgsql security definer set search_path = public as $$
declare last timestamptz;
begin
  if not exists (select 1 from remote_commands c where c.status in ('picked', 'running') and c.created_at > now() - interval '6 hours') then return false; end if;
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

-- Presses nobody answered: queued / picked / running for 6 hours → failed. pg_cron, hourly.
create or replace function public.remote_commands_expire() returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update remote_commands set status = 'failed', done_at = now(),
         error = case when status = 'queued' then 'The runner never started it (6 h).' else 'No answer from the runner in 6 h.' end
   where status in ('queued', 'picked', 'running') and created_at < now() - interval '6 hours';
  get diagnostics n = row_count;
  return n;
end;
$$;
revoke execute on function public.remote_commands_expire() from public, anon, authenticated;
grant execute on function public.remote_commands_expire() to service_role;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'crewhub-remote-hot') then perform cron.unschedule('crewhub-remote-hot'); end if;
  perform cron.schedule('crewhub-remote-hot', '*/5 * * * *', 'select public.remote_hot_scan()');
  if exists (select 1 from cron.job where jobname = 'crewhub-remote-expire') then perform cron.unschedule('crewhub-remote-expire'); end if;
  perform cron.schedule('crewhub-remote-expire', '23 * * * *', 'select public.remote_commands_expire()');
  if exists (select 1 from cron.job where jobname = 'crewhub-remote-sync') then perform cron.unschedule('crewhub-remote-sync'); end if;
  perform cron.schedule('crewhub-remote-sync', '*/5 * * * *', 'select public.remote_sync_kick()');
end;
$$;

-- ---------------------------------------------------------------- agent_feed_import routes runner envelopes

-- 0054's agent_feed_import becomes agent_feed_import_core (renamed once, so this file can run
-- twice). The new agent_feed_import sends every envelope with data.command_id, data.agents or
-- data.mac to remote_import(), and everything except the runner's own envelopes on to the core
-- as before (an agent's status line still lands on its card). Result: the core's plus 'remote'.
do $$
begin
  if to_regprocedure('public.agent_feed_import_core(jsonb)') is null then
    alter function public.agent_feed_import(jsonb) rename to agent_feed_import_core;
  end if;
end $$;
revoke execute on function public.agent_feed_import_core(jsonb) from public, anon, authenticated;
grant execute on function public.agent_feed_import_core(jsonb) to service_role;

create or replace function public.agent_feed_import(rows jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  rem jsonb;
  rest jsonb;
  out jsonb;
begin
  if jsonb_typeof(rows) <> 'array' then return public.agent_feed_import_core(rows); end if;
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

-- ---------------------------------------------------------------- Schedule: grey tickets, Needs crew

alter table public.booking_proposals add column if not exists person_id uuid references public.people (id) on delete set null;

-- A stable color for everyone (the Slate person palette), only where none is set yet.
update public.people p set color = (array['#FF6B5B', '#4FC3F7', '#7CE38B', '#FFB547', '#B46CFF', '#2EE6A6', '#FF8AD8', '#8AB4FF', '#F3D35B', '#5BD1C7'])
    [1 + ((x.n - 1) % 10)]
  from (select id, row_number() over (order by created_at, id) as n from public.people) x
 where x.id = p.id and (p.color is null or trim(p.color) = '');

-- New people get the next palette color too (trigger), so no one is ever colorless.
create or replace function public.people_color_default() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.color is null or trim(new.color) = '' then
    new.color := (array['#FF6B5B', '#4FC3F7', '#7CE38B', '#FFB547', '#B46CFF', '#2EE6A6', '#FF8AD8', '#8AB4FF', '#F3D35B', '#5BD1C7'])
                 [1 + ((select count(*) from people)::int % 10)];
  end if;
  return new;
end;
$$;
revoke execute on function public.people_color_default() from public, anon, authenticated;
drop trigger if exists people_color_default on public.people;
create trigger people_color_default before insert on public.people for each row execute function public.people_color_default();

-- Assign a grey ticket (still unconfirmed) to anyone, or unassign (person null). Owner only.
create or replace function public.booking_proposal_assign(proposal uuid, person uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  if person is not null and not exists (select 1 from people x where x.id = person and x.active) then raise exception 'NO_PERSON' using errcode = 'P0001'; end if;
  update booking_proposals p set person_id = person where p.id = proposal and p.status = 'open';
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
end;
$$;
revoke execute on function public.booking_proposal_assign(uuid, uuid) from public, anon;
grant execute on function public.booking_proposal_assign(uuid, uuid) to authenticated;

-- "6 PM" / "18:00" → 18, or null.
create or replace function public.sched_hour(t text) returns int
language sql immutable as $$ select nullif(split_part(public.ab_time(t), ':', 1), '')::int $$;

create or replace function public.schedule_extras(from_day date, to_day date)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  owner boolean := public.is_owner();
  grey jsonb;
  crew jsonb;
begin
  if not owner and not (public.is_partner() and coalesce((select s.partner_money from settings s where s.id = 1), false)) then return null; end if;
  if from_day is null or to_day is null or to_day < from_day or to_day - from_day > 62 then raise exception 'BAD_RANGE' using errcode = 'P0001'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'source', p.source, 'client', p.client, 'who', p.who, 'day', p.day, 'start_time', p.start_time,
           'place', p.place, 'kind', p.kind, 'quote', p.quote, 'confidence', p.confidence, 'created_at', p.created_at, 'lead_id', p.lead_notion_id,
           'person_id', p.person_id, 'person', (select jsonb_build_object('name', x.name, 'color', x.color) from people x where x.id = p.person_id),
           'app', case p.source when 'Messages' then coalesce(nullif(split_part(p.source_id, ':', 1), p.source_id), 'Texts') when 'Agent' then coalesce(p.who, 'Agent')
                                else p.source end,
           'clash', (select 'Clash: ' || sh.title || coalesce(' ' || sh.start_time, '') from shoots sh
                      where sh.day = p.day and sh.status <> 'cancelled'
                        and (public.sched_hour(p.start_time) is null or public.sched_hour(sh.start_time) is null
                             or abs(public.sched_hour(sh.start_time) - public.sched_hour(p.start_time)) < 2)
                      order by sh.start_time limit 1),
           'no_crew', public.sched_hour(p.start_time) is not null
                      and exists (select 1 from availability a join people pp on pp.id = a.person_id and pp.active and pp.role = 'crew' where a.day = p.day)
                      and not exists (select 1 from availability a join people pp on pp.id = a.person_id and pp.active and pp.role = 'crew'
                                       where a.day = p.day and a.slots ->> public.sched_hour(p.start_time)::text = 'free'))
           order by p.day nulls first, p.start_time), '[]'::jsonb) into grey
    from booking_proposals p
   where p.status = 'open' and (p.day is null or p.day between greatest(from_day, public.central_today()) and to_day);
  if owner then
    select coalesce(jsonb_agg(jsonb_build_object('shoot_id', s.id, 'ticket_id', t.id, 'title', s.title, 'day', s.day, 'time', coalesce(s.call_time, s.start_time),
             'suggest', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'color', x.color)) from (
                 select p.id, p.name, p.color from people p join availability av on av.person_id = p.id and av.day = s.day
                  where p.active and p.role = 'crew'
                    and (case when public.sched_hour(s.start_time) is not null then av.slots ->> public.sched_hour(s.start_time)::text = 'free'
                              else exists (select 1 from jsonb_each_text(av.slots) e(k, v) where e.v = 'free') end)
                    and not exists (select 1 from tickets t2 join shoots s2 on s2.id = t2.shoot_id where t2.person_id = p.id and s2.day = s.day
                                      and t2.status in ('grabbed', 'in_progress', 'done') and s2.status <> 'cancelled')
                  order by (select count(*) from tickets t3 where t3.person_id = p.id and t3.part = 'shoot' and t3.status = 'done') desc, p.name
                  limit 3) x), '[]'::jsonb),
             'asks', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'title', r.title, 'agent', a.name,
                        'options', coalesce(r.data -> 'options', '[]'::jsonb)) order by r.at desc)
                 from agent_reports r join sales_agents a on a.id = r.agent_id
                where r.state = 'open' and r.kind = 'task' and r.data ->> 'shoot_id' = s.id::text), '[]'::jsonb))
             order by s.day, public.shoot_start_at(s.day, s.start_time) nulls last), '[]'::jsonb) into crew
      from shoots s
      cross join lateral (select k.id from tickets k where k.shoot_id = s.id and k.part = 'shoot' and k.status = 'open' and k.person_id is null and not k.is_test
                           order by k.created_at limit 1) t
     where s.status = 'scheduled' and s.day between greatest(from_day, public.central_today()) and to_day;
  end if;
  return jsonb_build_object('grey', grey, 'crew', case when owner then crew else '[]'::jsonb end,
    -- Crew questions from agents that name no shoot Slate knows (topic crew only): listed on their own.
    'asks', case when owner then coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'title', r.title, 'agent', a.name, 'options', coalesce(r.data -> 'options', '[]'::jsonb)) order by r.at desc)
                   from agent_reports r join sales_agents a on a.id = r.agent_id
                  where r.state = 'open' and r.kind = 'task' and public.remote_is_crew_q(r.data)
                    and not exists (select 1 from shoots s where s.id::text = r.data ->> 'shoot_id' and s.status = 'scheduled' and s.day >= public.central_today())), '[]'::jsonb)
                else '[]'::jsonb end);
end;
$$;
revoke execute on function public.schedule_extras(date, date) from public, anon;
grant execute on function public.schedule_extras(date, date) to authenticated, service_role;

-- Edit a grey ticket before confirming it: date, time, place, type. Owner only, open rows only.
create or replace function public.booking_proposal_edit(proposal uuid, day date, start_time text, place text, kind text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  update booking_proposals p set day = booking_proposal_edit.day,
         start_time = left(nullif(trim(coalesce(booking_proposal_edit.start_time, '')), ''), 20),
         place = left(nullif(trim(coalesce(booking_proposal_edit.place, '')), ''), 300),
         kind = left(nullif(trim(coalesce(booking_proposal_edit.kind, '')), ''), 60)
   where p.id = proposal and p.status = 'open';
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
end;
$$;
revoke execute on function public.booking_proposal_edit(uuid, date, text, text, text) from public, anon;
grant execute on function public.booking_proposal_edit(uuid, date, text, text, text) to authenticated;

-- ---------------------------------------------------------------- cockpit_panel (the screen's one call)

-- The money gauge's goal line (Zuhayr 12/13: $12K a month).
create or replace function public.remote_goal() returns numeric
language sql immutable as $$ select 12000::numeric $$;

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
      'owes', coalesce((select jsonb_agg(jsonb_build_object('id', o.notion_id, 'client', o.business, 'owed', o.owed, 'pay_status', o.pay_status,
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
revoke execute on function public.cockpit_panel() from public, anon;
grant execute on function public.cockpit_panel() to authenticated, service_role;
