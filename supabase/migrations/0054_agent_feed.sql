-- 0054_agent_feed.sql — F36: one agent feed, remote control v2, leads always current, auto-book.
--
--   * agent_reports: one row per report an agent sent to Slate. Agents (Claude chats and
--     scheduled tasks) never hold a Supabase key: they write JSON files to Inbox/Slate/ in the
--     brain (format: brain Systems/Agent feed.md) and brain-sync passes them to
--     agent_feed_import(rows) (service role / postgres only), then moves the files to
--     Inbox/Slate/done/<day>/. Checked and capped row by row; re-sends with the same ref update
--     the same row. An unknown agent name is added to sales_agents (kind ops, on) and flagged
--     is_new, so Zuhayr sees "New agent: X" under Needs you.
--     By kind:  lead     stored only (Notion Leads stays the source of truth); data.notion_id links it
--               booking  through the booking_proposals path (source 'Agent'), like the scanner
--               task     a Needs you row for Zuhayr with Done / Dismiss
--               status   the agent's last status line on its card
--               note, metric  shown in the feed
--     OWNER ONLY (reports can carry client names and amounts). Partner, crew and anon never.
--   * Health on the Agents screen: last report under 26 h green, under 3 days amber, else red.
--   * Remote control v2: new actions 'leads' (Sync leads now), 'dealclock' (Re-check deal
--     clock), 'agent' (Run agent) and 'tell' (Tell everyone). The last two only queue an
--     agent_commands row for the agent's next run (brain-sync writes the handoff); nothing runs
--     at once and the result line says so. remote_panel() is the panel's one call: last runs,
--     a run log, the Autopilot switches, the auto-book switch, lead freshness and lead counts.
--   * Leads always current: leads_mirror.contacted_at (first seen in the mirror, which only keeps
--     stage 4+ = contacted and up) for "Contacted this week". A Leads sync error that isn't setup
--     (0041 sync_is_setup) is a Needs you row with the error.
--   * Auto-book: booking_proposals.confidence (CONFIRMED / REQUEST, from the scanner or an agent).
--     auto_book_run() turns an open CONFIRMED row with a future date, a known client and no shoot
--     that day for that client into a Finalize (sales_finalizations, auto = true), the same path as
--     "Add to schedule": the sales-desk function makes the Notion Shoot (Crew empty → open tickets).
--     No time → "Time TBD" in the note. Zuhayr gets a Needs you row with Undo for 24 hours
--     (auto_book_undo: the Shoot is set to Cancelled in Notion, the row goes back to waiting for him
--     and is never auto-booked again). settings.auto_book (default on) is the switch.
--   * feed_needs(): Zuhayr's Needs you rows from all of this (tasks, new agents, auto-booked,
--     lead sync error). [] / null for everyone else.
--   * Module row "remote" (owner, Office): the full remote control as its own screen.
--
-- No money is readable outside the owner. Safe to run twice. Staging first;
-- supabase/tests/rls.sql must print RLS OK.

-- ---------------------------------------------------------------- settings, agents, leads

alter table public.settings add column if not exists auto_book boolean not null default true;
alter table public.sales_agents add column if not exists is_new boolean not null default false;

alter table public.leads_mirror add column if not exists contacted_at timestamptz;
-- Set once, when the lead first comes into the mirror (an upsert's update keeps it).
create or replace function public.leads_contacted_at() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.contacted_at is null then new.contacted_at := least(coalesce(new.edited_at, now()), now()); end if;
  return new;
end;
$$;
drop trigger if exists leads_mirror_contacted on public.leads_mirror;
create trigger leads_mirror_contacted before insert on public.leads_mirror
  for each row execute function public.leads_contacted_at();
revoke execute on function public.leads_contacted_at() from public, anon, authenticated;
update public.leads_mirror set contacted_at = least(coalesce(edited_at, synced_at), now()) where contacted_at is null;

-- ---------------------------------------------------------------- booking_proposals (auto-book)

alter table public.booking_proposals drop constraint if exists booking_proposals_source_check;
alter table public.booking_proposals add constraint booking_proposals_source_check
  check (source in ('Lead', 'Intake', 'Deal Desk', 'Messages', 'Agent'));
alter table public.booking_proposals add column if not exists confidence text check (confidence is null or confidence in ('CONFIRMED', 'REQUEST'));
alter table public.booking_proposals add column if not exists auto_booked_at timestamptz;
alter table public.booking_proposals add column if not exists auto_seen_at timestamptz;   -- Zuhayr tapped OK on the row
alter table public.booking_proposals add column if not exists auto_undone_at timestamptz;
alter table public.booking_proposals add column if not exists auto_skip text check (auto_skip is null or length(auto_skip) <= 120);

-- An auto-booked Finalize: no price yet (Deal Desk confirms it), and Undo asks for the Shoot to go.
alter table public.sales_finalizations add column if not exists auto boolean not null default false;
alter table public.sales_finalizations add column if not exists cancel_at timestamptz;
alter table public.sales_finalizations add column if not exists cancelled_at timestamptz;

-- ---------------------------------------------------------------- agent_reports

create table if not exists public.agent_reports (
  id          uuid primary key default gen_random_uuid(),
  agent_id    uuid not null references public.sales_agents (id) on delete cascade,
  kind        text not null check (kind in ('lead', 'booking', 'task', 'note', 'status', 'metric')),
  title       text not null check (length(title) between 1 and 200),
  body        text check (body is null or length(body) <= 4000),
  link        text check (link is null or (length(link) <= 500 and link ~ '^https://')),
  ref         text check (ref is null or length(ref) between 1 and 200),
  -- The upsert key: 'ref:<ref>' when the agent gave one, else made from the file and the report.
  src_key     text not null check (length(src_key) between 1 and 220),
  data        jsonb not null default '{}'::jsonb check (jsonb_typeof(data) = 'object' and length(data::text) <= 8000),
  notion_id   text check (notion_id is null or notion_id ~ '^[0-9a-f]{32}$'),  -- a Notion Leads page, no dashes
  proposal_id uuid references public.booking_proposals (id) on delete set null,
  file        text check (file is null or length(file) <= 200),
  at          timestamptz not null default now(),
  -- task: open → done / dismissed. Every other kind: info.
  state       text not null default 'info' check (state in ('info', 'open', 'done', 'dismissed')),
  decided_at  timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (agent_id, src_key)
);
create index if not exists agent_reports_at_idx on public.agent_reports (at desc);
create index if not exists agent_reports_agent_idx on public.agent_reports (agent_id, at desc);
create index if not exists agent_reports_open_idx on public.agent_reports (at desc) where state = 'open';

alter table public.agent_reports enable row level security;
revoke all on public.agent_reports from anon, authenticated;
grant select on public.agent_reports to authenticated;
grant select, insert, update, delete on public.agent_reports to service_role;
drop policy if exists agent_reports_owner_read on public.agent_reports;
create policy agent_reports_owner_read on public.agent_reports for select to authenticated using (public.is_owner());

-- ---------------------------------------------------------------- small helpers

-- "6 PM", "6:30pm", "18:00", "10am" → "18:00" (24 h). null when there's no clear time.
create or replace function public.ab_time(t text) returns text
language plpgsql immutable set search_path = public as $$
declare
  m text[];
  hh int;
  mm int := 0;
begin
  m := regexp_match(lower(coalesce(t, '')), '^\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)?\y');
  if m is null then return null; end if;
  hh := m[1]::int;
  if m[2] is not null then mm := m[2]::int; end if;
  if m[3] like 'p%' and hh < 12 then hh := hh + 12;
  elsif m[3] like 'a%' and hh = 12 then hh := 0;
  elsif m[3] is null and m[2] is null then return null; -- a bare number isn't a time
  end if;
  if hh > 23 or mm > 59 then return null; end if;
  return lpad(hh::text, 2, '0') || ':' || lpad(mm::text, 2, '0');
end;
$$;

-- An agent name as the registry allows it (letters, numbers, space . & ' -; max 60), or null.
create or replace function public.agent_clean_name(n text) returns text
language sql immutable set search_path = public as $$
  select case when x ~ '^[A-Za-z0-9][A-Za-z0-9 .&''-]{0,59}$' then x end
    from (select trim(left(regexp_replace(regexp_replace(regexp_replace(coalesce(n, ''), '[^A-Za-z0-9 .&''-]+', ' ', 'g'),
                                                         '\s+', ' ', 'g'), '^[^A-Za-z0-9]+', ''), 60)) as x) s;
$$;

-- green under 26 h, amber under 3 days, red after; 'none' before the first report.
create or replace function public.agent_health(last_at timestamptz) returns text
language sql stable set search_path = public as $$
  select case when last_at is null then 'none' when last_at > now() - interval '26 hours' then 'ok'
              when last_at > now() - interval '3 days' then 'wn' else 'dg' end;
$$;

-- A client name Slate already knows: a client, a lead, or a booking intake (same first word,
-- at least 3 letters, not a filler word).
create or replace function public.ab_known_client(c text) returns boolean
language sql stable security definer set search_path = public as $$
  select k is not null and length(k) >= 3 and k not in ('the', 'and', 'mrs', 'miss', 'team', 'family', 'client') and (
    exists (select 1 from clients x where public.bp_key(x.name) = k)
    or exists (select 1 from leads_mirror l where public.bp_key(l.business) = k)
    or exists (select 1 from booking_intake b where public.bp_key(b.business) = k or public.bp_key(b.client) = k))
  from (select public.bp_key(c) as k) s;
$$;

revoke execute on function public.ab_time(text), public.agent_clean_name(text), public.agent_health(timestamptz) from public, anon;
grant execute on function public.ab_time(text), public.agent_clean_name(text), public.agent_health(timestamptz) to authenticated, service_role;
revoke execute on function public.ab_known_client(text) from public, anon, authenticated;
grant execute on function public.ab_known_client(text) to service_role;

-- ---------------------------------------------------------------- auto_book_run()

-- Open CONFIRMED proposals → a Finalize, like "Add to schedule". Server only (the imports call
-- it). Never: a past date, today with no time or a time already gone, an unknown client, or a
-- client that already has a shoot (or a Finalize) that day. A skipped row keeps waiting for
-- Zuhayr, with the reason in auto_skip. Returns how many were booked.
create or replace function public.auto_book_run()
returns int
language plpgsql security definer set search_path = public as $$
declare
  today date := public.central_today();
  p record;
  t text;
  why text;
  fid uuid;
  owner_id uuid := public.ap_owner();
  n int := 0;
begin
  if not coalesce((select s.auto_book from settings s where s.id = 1), true) then return 0; end if;
  for p in
    select * from booking_proposals bp
     where bp.status = 'open' and bp.confidence = 'CONFIRMED' and bp.auto_booked_at is null and bp.auto_undone_at is null
     order by bp.day nulls last, bp.created_at
     limit 50
     for update skip locked
  loop
    t := public.ab_time(p.start_time);
    why := case
      when p.day is null then 'No date'
      when p.day < today then 'Date has passed'
      when p.day > today + 400 then 'Date too far out'
      when p.day = today and (t is null or public.shoot_start_at(p.day, t) <= now()) then 'Today, time gone or not set'
      when not public.ab_known_client(p.client) then 'Client not in Slate yet'
      when exists (select 1 from shoots s where s.day = p.day and s.status <> 'cancelled'
                     and lower(s.title) like '%' || public.bp_key(p.client) || '%') then 'Already on the schedule that day'
      when exists (select 1 from sales_finalizations f where f.day = p.day and f.status <> 'error' and f.cancel_at is null
                     and public.bp_key(f.business) = public.bp_key(p.client)) then 'Already being added'
    end;
    if why is not null then
      update booking_proposals set auto_skip = why where id = p.id and auto_skip is distinct from why;
      continue;
    end if;
    insert into sales_finalizations (lead_notion_id, business, service, day, start_time, hours, place, crew, price, deposit, note, auto, created_by)
    values (null, p.client, nullif(left(trim(coalesce(p.kind, '')), 60), ''), p.day, t, 2, p.place, '{}', 0, 0,
            left(concat_ws(' · ', 'Auto-booked from ' || p.source || coalesce(' (' || p.who || ')', ''),
                           case when t is null then 'Time TBD' end, 'Length not set (2 h placeholder)',
                           case when p.quote is not null then '"' || left(p.quote, 200) || '"' end), 1000),
            true, null)
    returning id into fid;
    update booking_proposals set status = 'added', finalization_id = fid, auto_booked_at = now(), decided_at = now(), auto_skip = null
     where id = p.id;
    if owner_id is not null then
      perform public.notify(owner_id, 'deal', 'Added to schedule',
        concat_ws(' · ', 'From ' || p.source || ': ' || p.client, to_char(p.day, 'Dy Mon FMDD') || coalesce(' ' || p.start_time, ' time TBD'),
                  'Undo on Home for 24 hours'), '?tab=home', 'autobook:' || p.id);
    end if;
    n := n + 1;
  end loop;
  if n > 0 then perform public.sales_desk_kick(); end if;
  return n;
end;
$$;
revoke execute on function public.auto_book_run() from public, anon, authenticated;
grant execute on function public.auto_book_run() to service_role;

-- ---------------------------------------------------------------- booking_proposals_import() (0052 + confidence)

-- Same as 0052, plus: source 'Agent' (from agent_feed_import), confidence CONFIRMED / REQUEST
-- (field confidence, or status / kind holding one of those words), a CONFIRMED row upgrades an
-- open REQUEST for the same client and date, and auto_book_run() at the end.
-- Returns how many were added (auto-booked ones included).
create or replace function public.bp_confidence(x jsonb) returns text
language sql immutable set search_path = public as $$
  select case
    when upper(trim(coalesce(x ->> 'confidence', x ->> 'status', x ->> 'kind', ''))) in ('CONFIRMED', 'CONFIRM', 'BOOKED') then 'CONFIRMED'
    when upper(trim(coalesce(x ->> 'confidence', x ->> 'status', x ->> 'kind', ''))) in ('REQUEST', 'REQUESTED', 'ASK') then 'REQUEST'
  end;
$$;
revoke execute on function public.bp_confidence(jsonb) from public, anon, authenticated;
grant execute on function public.bp_confidence(jsonb) to service_role;

-- One row in (the body of the import), returning the proposal it landed on (new or the open one
-- it matched), or null when it was skipped.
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
begin
  if src not in ('Messages', 'Deal Desk', 'Agent') then return null; end if;
  begin
    d := (x ->> 'date')::date;
  exception when others then d := null;
  end;
  if d is null or d < public.central_today() or d > public.central_today() + 400 then return null; end if;
  c := coalesce(nullif(trim(x ->> 'client'), ''), nullif(trim(x ->> 'who'), ''), nullif(trim(who_default), ''));
  if c is null then return null; end if;
  begin
    seen := (x ->> 'seen_at')::timestamptz;
  exception when others then seen := null;
  end;
  sid := coalesce(nullif(left(trim(x ->> 'id'), 200), ''),
                  md5(concat_ws('|', lower(c), d::text, x ->> 'time', left(x ->> 'said', 300))));
  perform public.bp_put(src, sid, c, d, x ->> 'time', x ->> 'place', x ->> 'type',
                        case when src in ('Messages', 'Agent') then coalesce(nullif(trim(x ->> 'who'), ''), who_default) end,
                        left(regexp_replace(coalesce(x ->> 'said', ''), '\s+', ' ', 'g'), 300),
                        null, x ->> 'url', seen);
  select bp.id into pid from booking_proposals bp where bp.source = src and bp.source_id = left(sid, 200);
  if pid is not null then
    -- Ours (new or re-sent): set the confidence, never down from CONFIRMED.
    update booking_proposals bp set confidence = case when bp.confidence = 'CONFIRMED' then 'CONFIRMED' else coalesce(conf, bp.confidence) end
     where bp.id = pid;
  elsif conf = 'CONFIRMED' then
    -- Deduped against an open row for the same client and date: that one is now confirmed.
    update booking_proposals bp set confidence = 'CONFIRMED'
     where bp.status = 'open' and bp.day = d and public.bp_key(bp.client) = public.bp_key(c)
       and bp.source in ('Messages', 'Deal Desk', 'Agent')
    returning bp.id into pid;
  end if;
  return pid;
end;
$$;
revoke execute on function public.bp_import_one(jsonb, text, text) from public, anon, authenticated;
grant execute on function public.bp_import_one(jsonb, text, text) to service_role;

create or replace function public.booking_proposals_import(rows jsonb)
returns int
language plpgsql security definer set search_path = public as $$
declare
  x jsonb;
  before_n int := (select count(*) from booking_proposals);
begin
  if jsonb_typeof(rows) <> 'array' then return 0; end if;
  for x in select e from jsonb_array_elements(rows) with ordinality a(e, i) where jsonb_typeof(e) = 'object' and i <= 200 loop
    continue when (x ->> 'source') not in ('Messages', 'Deal Desk');
    perform public.bp_import_one(x, x ->> 'source');
  end loop;
  perform public.auto_book_run();
  return (select count(*) from booking_proposals) - before_n;
end;
$$;
revoke execute on function public.booking_proposals_import(jsonb) from public, anon, authenticated;
grant execute on function public.booking_proposals_import(jsonb) to service_role;

-- ---------------------------------------------------------------- agent_feed_import()

-- brain-sync's way in (Management API, postgres) or the service role. rows: a JSON array of
-- envelopes { v: 1, agent, kind, title, body?, link?, ref?, data?, at?, _file? } (see the
-- header). At most 200 a call; bad rows are skipped and counted. Returns
-- { added, updated, skipped, new_agents: [names], bookings, auto_booked }.
create or replace function public.agent_feed_import(rows jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  x jsonb;
  nm text;
  k text;
  ttl text;
  rf text;
  lnk text;
  dat jsonb;
  ts timestamptz;
  fl text;
  aid uuid;
  nid text;
  pid uuid;
  key text;
  ins boolean;
  added int := 0;
  updated int := 0;
  skipped int := 0;
  books int := 0;
  fresh text[] := '{}';
  auto_n int;
begin
  if jsonb_typeof(rows) <> 'array' then return jsonb_build_object('added', 0, 'updated', 0, 'skipped', 0, 'new_agents', '[]'::jsonb, 'bookings', 0, 'auto_booked', 0); end if;
  for x in select e from jsonb_array_elements(rows) with ordinality a(e, i) where i <= 200 loop
    if jsonb_typeof(x) <> 'object' or coalesce(x ->> 'v', '') <> '1' then skipped := skipped + 1; continue; end if;
    nm := public.agent_clean_name(x ->> 'agent');
    k := lower(trim(coalesce(x ->> 'kind', '')));
    ttl := left(nullif(trim(regexp_replace(coalesce(x ->> 'title', ''), '\s+', ' ', 'g')), ''), 200);
    if nm is null or k not in ('lead', 'booking', 'task', 'note', 'status', 'metric') or ttl is null then skipped := skipped + 1; continue; end if;
    rf := left(nullif(trim(coalesce(x ->> 'ref', '')), ''), 200);
    lnk := case when length(x ->> 'link') <= 500 and (x ->> 'link') ~ '^https://[^\s]+$' then x ->> 'link' end;
    dat := case when jsonb_typeof(x -> 'data') = 'object' and length((x -> 'data')::text) <= 8000 then x -> 'data' else '{}'::jsonb end;
    begin
      ts := (x ->> 'at')::timestamptz;
    exception when others then ts := null;
    end;
    ts := least(coalesce(ts, now()), now());
    fl := left(nullif(trim(coalesce(x ->> '_file', '')), ''), 200);
    nid := nullif(replace(lower(trim(coalesce(dat ->> 'notion_id', ''))), '-', ''), '');
    if nid is not null and nid !~ '^[0-9a-f]{32}$' then nid := null; end if;

    -- The agent: by name, any case. A new one is added, on, and flagged for Zuhayr.
    select a.id into aid from sales_agents a where lower(a.name) = lower(nm) order by a.created_at limit 1;
    if aid is null then
      insert into sales_agents (name, kind, channel, owner_chat_match, active, sort, is_new)
      values (nm, 'ops', 'Agent feed', '{}', true, 500, true)
      on conflict (name) do nothing
      returning id into aid;
      if aid is null then select a.id into aid from sales_agents a where a.name = nm; end if;
      if aid is null then skipped := skipped + 1; continue; end if;
      fresh := fresh || nm;
    end if;

    key := coalesce('ref:' || rf, 'file:' || md5(concat_ws('|', fl, k, ttl, x ->> 'at')));

    -- booking: into the proposals, like the scanner's rows (who = the agent when not given).
    pid := null;
    if k = 'booking' then
      pid := public.bp_import_one(dat || jsonb_build_object('id', 'agent:' || md5(lower(nm) || '|' || key),
                                                             'said', coalesce(dat ->> 'said', left(coalesce(x ->> 'body', ttl), 300))),
                                  'Agent', nm);
      if pid is not null then books := books + 1; end if;
    end if;

    insert into agent_reports (agent_id, kind, title, body, link, ref, src_key, data, notion_id, proposal_id, file, at, state)
    values (aid, k, ttl, left(nullif(trim(coalesce(x ->> 'body', '')), ''), 4000), lnk, rf, key, dat, nid, pid, fl, ts,
            case when k = 'task' then 'open' else 'info' end)
    on conflict (agent_id, src_key) do update
       set kind = excluded.kind, title = excluded.title, body = excluded.body, link = excluded.link, data = excluded.data,
           notion_id = excluded.notion_id, proposal_id = coalesce(excluded.proposal_id, agent_reports.proposal_id),
           file = coalesce(excluded.file, agent_reports.file), at = excluded.at, updated_at = now(),
           -- a task Zuhayr closed stays closed; one that changed kind gets the right state
           state = case when excluded.kind = 'task' then case when agent_reports.state = 'info' then 'open' else agent_reports.state end else 'info' end
    returning (xmax = 0) into ins;
    if ins then added := added + 1; else updated := updated + 1; end if;
  end loop;
  auto_n := public.auto_book_run();
  return jsonb_build_object('added', added, 'updated', updated, 'skipped', skipped, 'new_agents', to_jsonb(fresh),
                            'bookings', books, 'auto_booked', auto_n);
end;
$$;
revoke execute on function public.agent_feed_import(jsonb) from public, anon, authenticated;
grant execute on function public.agent_feed_import(jsonb) to service_role;

-- ---------------------------------------------------------------- owner reads

-- Sales desk → Agents → Feed: every agent with its last report and health, and the newest
-- reports (filter by agent and kind). null for anyone but Zuhayr.
create or replace function public.agent_feed(agent uuid default null, kind text default null, lim int default 60)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_owner() then return null; end if;
  return jsonb_build_object(
    'agents', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'kind', a.kind, 'active', a.active, 'is_new', a.is_new,
                 'last_at', r.last_at, 'health', public.agent_health(r.last_at), 'n', coalesce(r.n, 0),
                 'last_status', (select s.title from agent_reports s where s.agent_id = a.id and s.kind = 'status' order by s.at desc limit 1),
                 'status_at', (select max(s.at) from agent_reports s where s.agent_id = a.id and s.kind = 'status'))
               order by a.sort, a.name)
               from sales_agents a
               left join lateral (select max(x.at) as last_at, count(*) as n from agent_reports x where x.agent_id = a.id) r on true), '[]'::jsonb),
    'reports', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'agent_id', x.agent_id, 'agent', a.name, 'kind', x.kind, 'title', x.title,
                 'body', x.body, 'link', x.link, 'ref', x.ref, 'data', x.data, 'at', x.at, 'state', x.state,
                 'lead', l.business, 'lead_url', l.url, 'proposal_status', p.status) order by x.at desc, x.created_at desc)
               from (select * from agent_reports r
                      where (agent_feed.agent is null or r.agent_id = agent_feed.agent)
                        and (agent_feed.kind is null or r.kind = agent_feed.kind)
                      order by r.at desc, r.created_at desc
                      limit greatest(1, least(coalesce(lim, 60), 200))) x
               join sales_agents a on a.id = x.agent_id
               left join leads_mirror l on x.notion_id is not null and public.bp_nid(l.notion_id) = x.notion_id
               left join booking_proposals p on p.id = x.proposal_id), '[]'::jsonb));
end;
$$;
revoke execute on function public.agent_feed(uuid, text, int) from public, anon;
grant execute on function public.agent_feed(uuid, text, int) to authenticated, service_role;

-- Home → Needs you for Zuhayr: agent tasks, new agents, auto-booked shoots (24 h Undo) and a
-- Leads sync error that isn't setup. [] for everyone else.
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
revoke execute on function public.feed_needs() from public, anon;
grant execute on function public.feed_needs() to authenticated, service_role;

-- "Leads updated X min ago" (Sales desk, Remote): the Leads step's last good run and error.
-- null for anyone but Zuhayr.
create or replace function public.leads_fresh()
returns jsonb
language sql stable security definer set search_path = public as $$
  select case when public.is_owner() then (
    select jsonb_build_object('synced_at', s.last_synced, 'error', s.last_error, 'setup', coalesce(public.sync_is_setup(s.last_error), false),
                              'mirror_at', (select max(synced_at) from leads_mirror))
      from (select 1) one left join sync_state s on s.source = 'notion_leads') end;
$$;
revoke execute on function public.leads_fresh() from public, anon;
grant execute on function public.leads_fresh() to authenticated, service_role;

-- ---------------------------------------------------------------- owner writes

-- A task from an agent: done / dismissed, or open again (Undo).
create or replace function public.agent_report_set(id uuid, state text)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  if agent_report_set.state not in ('done', 'dismissed', 'open') then raise exception 'BAD_STATE' using errcode = 'P0001'; end if;
  update agent_reports r set state = agent_report_set.state, decided_at = case when agent_report_set.state = 'open' then null else now() end,
         updated_at = now()
   where r.id = agent_report_set.id and r.kind = 'task';
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
end;
$$;

-- "New agent: X": keep it (on) or turn it off. Either way it leaves Needs you.
create or replace function public.agent_new_ok(agent uuid, keep boolean)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  update sales_agents a set is_new = false, active = case when coalesce(keep, true) then a.active else false end, updated_at = now()
   where a.id = agent;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
end;
$$;

-- The auto-book switch (Remote → Sales).
create or replace function public.cc_auto_book_set(enabled boolean)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  update settings set auto_book = coalesce(cc_auto_book_set.enabled, false), updated_at = now() where id = 1;
end;
$$;

-- OK on an auto-booked row: off Needs you (it stays on the schedule).
create or replace function public.auto_book_seen(proposal uuid)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  update booking_proposals set auto_seen_at = now() where id = proposal and auto_booked_at is not null;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
end;
$$;

-- Undo an auto-booked shoot (24 hours). A Finalize not sent yet is removed; one that made its
-- Shoot gets cancel_at and the sales-desk function sets the Shoot to Cancelled in Notion (the
-- sync then takes it off the schedule and cancels its open tickets). Deal Desk is told when it
-- already had the finalize. The proposal goes back to waiting for Zuhayr, never auto again.
create or replace function public.auto_book_undo(proposal uuid)
returns text
language plpgsql security definer set search_path = public as $$
declare
  p booking_proposals%rowtype;
  f sales_finalizations%rowtype;
  desk uuid;
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  select * into p from booking_proposals bp where bp.id = proposal for update;
  if not found or p.auto_booked_at is null or p.status <> 'added' then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
  if p.auto_booked_at < now() - interval '24 hours' then raise exception 'TOO_LATE' using errcode = 'P0001'; end if;
  select * into f from sales_finalizations x where x.id = p.finalization_id for update;
  if found then
    if f.shoot_notion_id is null and f.status in ('queued', 'error') then
      delete from sales_finalizations where id = f.id;
    else
      update sales_finalizations set cancel_at = now() where id = f.id;
      if f.command_id is not null then
        select a.id into desk from sales_agents a where a.kind = 'desk' and a.active order by a.sort limit 1;
        if desk is not null then
          insert into agent_commands (agent_id, kind, body, urgent)
          values (desk, 'command', left('Undo from Zuhayr: ' || p.client || ' on ' || to_char(p.day, 'Dy Mon FMDD') ||
                  ' was auto-booked from ' || p.source || ' and is cancelled. Do not confirm it with the client.', 2000), true);
        end if;
      end if;
    end if;
  end if;
  update booking_proposals set status = 'open', finalization_id = null, decided_at = null, auto_undone_at = now(), auto_skip = 'Undone by Zuhayr'
   where id = p.id;
  perform public.sales_desk_kick();
  return case when f.id is null or (f.shoot_notion_id is null and f.status in ('queued', 'error')) then 'removed' else 'cancelling' end;
end;
$$;

revoke execute on function public.agent_report_set(uuid, text), public.agent_new_ok(uuid, boolean), public.cc_auto_book_set(boolean),
  public.auto_book_seen(uuid), public.auto_book_undo(uuid) from public, anon;
grant execute on function public.agent_report_set(uuid, text), public.agent_new_ok(uuid, boolean), public.cc_auto_book_set(boolean),
  public.auto_book_seen(uuid), public.auto_book_undo(uuid) to authenticated, service_role;

-- The sales-desk function's cancel queue: Shoots to set to Cancelled in Notion. Service role only.
create or replace function public.sales_cancel_todo()
returns setof public.sales_finalizations
language sql stable security definer set search_path = public as $$
  select * from sales_finalizations
   where cancel_at is not null and cancelled_at is null and shoot_notion_id is not null and status in ('done', 'error')
   order by cancel_at limit 10;
$$;
revoke execute on function public.sales_cancel_todo() from public, anon, authenticated;
grant execute on function public.sales_cancel_todo() to service_role;

-- ---------------------------------------------------------------- remote control v2

alter table public.remote_runs drop constraint if exists remote_runs_action_check;
alter table public.remote_runs add constraint remote_runs_action_check
  check (action in ('sync', 'mega', 'brain', 'scan', 'brief', 'autopilot', 'remind', 'nudge', 'health', 'leads', 'dealclock', 'agent', 'tell'));

-- 0052's remote_run with two more actions: 'leads' (Edge Function: the Leads step only) and
-- 'dealclock' (SQL: deal_clock() now). Same owner check and 2-minute guard.
create or replace function public.remote_run(action text)
returns uuid
language plpgsql security definer set search_path = public, vault as $$
declare
  me uuid := public.my_person_id();
  a text := remote_run.action;
  rid uuid;
  last timestamptz;
  n int;
  names text;
  r record;
  base text;
  secret text;
  hr int;
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  if a not in ('sync', 'mega', 'brain', 'scan', 'brief', 'autopilot', 'remind', 'nudge', 'health', 'leads', 'dealclock') then
    raise exception 'BAD_ACTION' using errcode = 'P0001';
  end if;
  -- One run of each action every 2 minutes (a run still going counts).
  perform pg_advisory_xact_lock(hashtext('remote_run:' || a));
  select max(x.started_at) into last from remote_runs x where x.action = a;
  if last is not null and last > now() - interval '2 minutes' then
    raise exception 'TOO_SOON:%', ceil(extract(epoch from (last + interval '2 minutes' - now())))::int using errcode = 'P0001';
  end if;
  insert into remote_runs (action, by_person) values (a, me) returning id into rid;

  if a = 'scan' then
    n := public.booking_scan();
    update remote_runs set status = 'ok', done_at = now(),
           result = case when n = 0 then 'Nothing new.' else n || ' new to add to the schedule.' end
                    || ' Messages, Deal Desk and agents come in with the brain sync.',
           detail = jsonb_build_object('new', n, 'open', (select count(*) from booking_proposals where status = 'open'))
     where id = rid;
    return rid;
  elsif a = 'dealclock' then
    hr := extract(hour from now() at time zone 'America/Chicago')::int;
    n := public.deal_clock();
    update remote_runs set status = 'ok', done_at = now(),
           result = case when not public.ap_on('deal_clock') then 'Deal clock is off in Autopilot.'
                         when hr < 8 or hr >= 21 then 'Deal clock only runs 8 AM to 9 PM.'
                         when n = 0 then 'No new reminders.'
                         else n || ' new ' || case when n = 1 then 'reminder' else 'reminders' end || '. See Autopilot.' end,
           detail = jsonb_build_object('new', n)
     where id = rid;
    return rid;
  elsif a = 'remind' then
    n := 0;
    for r in select l.person_id, min(l.shoot_id::text)::uuid as shoot_id, string_agg(l.title, ', ' order by l.day) as titles,
                    min(l.call) as call
               from public.remote_remind_list() l group by l.person_id
    loop
      insert into field_alerts (ref) values ('remind:' || r.person_id || ':' || public.central_today()) on conflict do nothing;
      continue when not found;
      perform public.notify(r.person_id, 'shoot', 'Confirm your call time',
        concat_ws(' · ', r.titles, 'Call ' || coalesce(r.call, 'time not set'), 'Tap Got it on the shoot'),
        '?tab=home', 'confirm:' || r.shoot_id);
      n := n + 1;
    end loop;
    select string_agg(distinct split_part(l.name, ' ', 1), ', ') into names from public.remote_remind_list() l;
    update remote_runs set status = 'ok', done_at = now(),
           result = case when names is null then 'Everyone has confirmed.'
                         when n = 0 then 'Already reminded today: ' || names || '.'
                         else 'Reminded ' || n || ': ' || names || '.' end,
           detail = jsonb_build_object('sent', n)
     where id = rid;
    return rid;
  elsif a = 'nudge' then
    n := 0;
    for r in select * from public.remote_nudge_list() loop
      insert into field_alerts (ref) values ('avail:' || r.person_id || ':' || r.week) on conflict do nothing;
      continue when not found;
      perform public.notify(r.person_id, 'avail', 'Set next week',
        'Your availability for next week is empty. Same as last week is one tap.', '?tab=avail', 'avail:' || r.person_id || ':' || r.week);
      n := n + 1;
    end loop;
    select string_agg(split_part(l.name, ' ', 1), ', ') into names from public.remote_nudge_list() l;
    update remote_runs set status = 'ok', done_at = now(),
           result = case when names is null then 'Everyone has next week set.'
                         when n = 0 then 'Already asked: ' || names || '.'
                         else 'Asked ' || n || ': ' || names || '.' end,
           detail = jsonb_build_object('sent', n)
     where id = rid;
    return rid;
  end if;

  if a = 'mega' then
    insert into shoot_storage (shoot_id, status)
    select sh.id, 'queued' from shoots sh
     where sh.status in ('scheduled', 'booked')
       and sh.day between public.central_today() and public.central_today() + 60
    on conflict on constraint shoot_storage_pkey do update set status = 'queued', tries = 0, locked_until = null
      where shoot_storage.status in ('dry-run', 'error', 'queued');
    get diagnostics n = row_count;
    update remote_runs set detail = jsonb_build_object('queued', n) where id = rid;
  end if;

  -- Everything else runs in the `remote` Edge Function.
  base := (select value from app_config where key = 'functions_url');
  secret := (select decrypted_secret from vault.decrypted_secrets where name = 'crewhub_cron_secret');
  if base is null or secret is null then
    update remote_runs set status = 'error', done_at = now(), result = 'Server functions are not set up on this project.' where id = rid;
    return rid;
  end if;
  perform public.call_crewhub_function('remote', '?run=' || rid);
  return rid;
end;
$$;
revoke execute on function public.remote_run(text) from public, anon;
grant execute on function public.remote_run(text) to authenticated;

-- Run agent (agent = its id) or Tell everyone (agent null, body required). Queues
-- agent_commands rows; the agent acts at its next run. Logged in remote_runs (owner only), one
-- per agent per minute. Returns the run id.
create or replace function public.remote_agent(agent uuid default null, body text default null)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  me uuid := public.my_person_id();
  a sales_agents%rowtype;
  rid uuid;
  last timestamptz;
  n int;
  b text := nullif(trim(coalesce(body, '')), '');
  act text := case when agent is null then 'tell' else 'agent' end;
  key text := coalesce(agent::text, 'all');
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  if b is not null and length(b) > 2000 then raise exception 'TOO_LONG' using errcode = 'P0001'; end if;
  if agent is not null then
    select * into a from sales_agents x where x.id = agent and x.active;
    if not found then raise exception 'NO_AGENT' using errcode = 'P0001'; end if;
  elsif b is null then
    raise exception 'EMPTY' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtext('remote_agent:' || key));
  select max(x.started_at) into last from remote_runs x where x.action = act and coalesce(x.detail ->> 'agent_id', 'all') = key;
  if last is not null and last > now() - interval '1 minute' then
    raise exception 'TOO_SOON:%', ceil(extract(epoch from (last + interval '1 minute' - now())))::int using errcode = 'P0001';
  end if;
  if agent is not null then
    insert into agent_commands (agent_id, kind, body, urgent)
    values (a.id, 'command', coalesce(b, 'Zuhayr tapped Run now in Slate: do your next scheduled step on this run, then report to Slate (write JSON to Inbox/Slate/, see Systems/Agent feed.md).'), true);
    n := 1;
  else
    insert into agent_commands (agent_id, kind, body, urgent)
    select x.id, 'command', b, false from sales_agents x where x.active;
    get diagnostics n = row_count;
    if n = 0 then raise exception 'NO_AGENT' using errcode = 'P0001'; end if;
  end if;
  insert into remote_runs (action, status, by_person, done_at, result, detail)
  values (act, 'ok', me, now(),
          case when agent is not null then 'Queued for ' || a.name || '''s next run.'
               else 'Queued for ' || n || ' agents. Each gets it at its next run.' end,
          jsonb_build_object('agent_id', key, 'agent', coalesce(a.name, 'everyone'), 'n', n))
  returning id into rid;
  perform public.sales_desk_kick();
  return rid;
end;
$$;
revoke execute on function public.remote_agent(uuid, text) from public, anon;
grant execute on function public.remote_agent(uuid, text) to authenticated;

-- The remote control's one call: remote_state() (0052) plus the run log, Autopilot switches,
-- the auto-book switch, lead freshness and counts, and the agents. null for anyone but Zuhayr.
create or replace function public.remote_panel()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  today date := public.central_today();
  wk date := today - (extract(isodow from today)::int - 1);
  ls sync_state%rowtype;
begin
  if not public.is_owner() then return null; end if;
  select * into ls from sync_state where source = 'notion_leads';
  return public.remote_state() || jsonb_build_object(
    'log', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'action', x.action,
               'status', case when x.status = 'running' and x.started_at < now() - interval '5 minutes' then 'error' else x.status end,
               'result', x.result, 'agent', x.detail ->> 'agent', 'started_at', x.started_at, 'done_at', x.done_at,
               'by', split_part(p.name, ' ', 1)) order by x.started_at desc)
             from (select * from remote_runs order by started_at desc limit 25) x left join people p on p.id = x.by_person), '[]'::jsonb),
    'agent_runs', coalesce((select jsonb_object_agg(k, v) from (
               select distinct on (x.detail ->> 'agent_id') x.detail ->> 'agent_id' as k,
                      jsonb_build_object('result', x.result, 'started_at', x.started_at,
                                         'wait_s', greatest(0, ceil(extract(epoch from (x.started_at + interval '1 minute' - now())))::int)) as v
                 from remote_runs x where x.action in ('agent', 'tell') and x.detail ? 'agent_id'
                order by x.detail ->> 'agent_id', x.started_at desc) q), '{}'::jsonb),
    'jobs', coalesce((select jsonb_agg(jsonb_build_object('key', j.key, 'enabled', j.enabled, 'last_run_at', j.last_run_at, 'last_result', j.last_result)
               order by array_position(array['deal_clock', 'paid_to_notion', 'recurring_shoots', 'owner_brief', 'ops_digest'], j.key))
             from autopilot_jobs j), '[]'::jsonb),
    'auto_book', coalesce((select s.auto_book from settings s where s.id = 1), true),
    'leads', jsonb_build_object('synced_at', ls.last_synced, 'error', ls.last_error,
               'setup', coalesce(public.sync_is_setup(ls.last_error), false), 'mirror_at', (select max(synced_at) from leads_mirror)),
    'counts', (select jsonb_build_object('total', count(*), 'warm', count(*) filter (where l.warm),
               'contacted_week', count(*) filter (where l.contacted_at >= (wk::timestamp at time zone 'America/Chicago')),
               'booked', count(*) filter (where l.deal_stage in ('Deposit', 'Booked')))
             from leads_mirror l),
    'agents', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'kind', a.kind, 'last_at', r.last_at,
               'health', public.agent_health(r.last_at)) order by a.sort, a.name)
             from sales_agents a left join lateral (select max(x.at) as last_at from agent_reports x where x.agent_id = a.id) r on true
            where a.active), '[]'::jsonb));
end;
$$;
revoke execute on function public.remote_panel() from public, anon;
grant execute on function public.remote_panel() to authenticated, service_role;

-- ---------------------------------------------------------------- module

-- The full remote control as its own screen (it also sits at the top of Home and Command).
insert into public.modules (key, label, enabled, roles, sort, config)
values ('remote', 'Remote', true, '{owner}', 7, '{"group":"Office","built":"0054"}')
on conflict (key) do nothing;
