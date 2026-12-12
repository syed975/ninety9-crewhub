-- 0052_remote.sql — F33: Zuhayr's remote control, "Add to schedule?" and Assign ▾ on every ticket.
--
--   * remote_runs: one row per button tap on the remote control (Home and Command, owner only).
--     remote_run(action) checks the caller is Zuhayr, refuses the same action again within
--     2 minutes (server side, TOO_SOON), records the row and does the work:
--       in SQL, at once       scan (booking_scan), remind (unconfirmed call times), nudge
--                             (empty next week), and the queue half of mega
--       through pg_net        sync, mega (dispatch), brain, brief, autopilot, health: the
--                             `remote` Edge Function runs it and calls remote_done() with the
--                             result. A run with no answer after 5 minutes shows as failed.
--     remote_state() is what the buttons draw from: the last run of each action.
--     remote_preview(action) lists who a button would message (remind, nudge) for the confirm
--     sheet. Owner only; crew, partner and anon can't call remote_run or read remote_runs.
--   * booking_proposals: things that look like a booking but aren't on the schedule yet.
--     OWNER ONLY (client names, dates, what a client said). Sources:
--       Lead       Notion Leads (leads_mirror) with a Deal date, stage Yes / Approved / Signed /
--                  Deposit / Booked (or Status Won), no Shoot linked (shoot_leads), not finalized
--       Intake     Booking intake rows not Booked / Declined and not linked to a Shoot
--       Deal Desk  brain-sync: Closer/Deals.md rows and open "Deal update" handoffs with a date
--       Messages   brain-sync: .tools/state/booking-proposals.json (an outside scanner)
--     booking_scan() adds Lead and Intake rows (the button, and hourly from the 5-minute sync
--     through booking_scan_hourly()). booking_proposals_import(rows) is brain-sync's way in
--     (service role / postgres only): validated, length capped, quote at most 300 characters.
--     Dedupe: one row per (source, source_id), and none when another row has the same client
--     (first word) and date, or a shoot that day already has the client in its title.
--     Nothing here ever creates a shoot: Add to schedule opens Finalize, which does.
--   * booking_proposal_decide(): Not a shoot / Already booked (with the shoot) / back to open.
--   * booking_proposal_finalize(): Finalize from a proposal. A Lead proposal goes through
--     cc_sales_finalize() (0039) as before; any other source queues a Finalize with no lead
--     (sales_finalizations.lead_notion_id may now be empty: the sales-desk function then skips
--     the Lead update and still makes the Shoot and tells Deal Desk).
--   * Assign ▾ (owner): assign_menu(shoot, ticket) lists a job's parts with the holder and seen
--     state; owner_assign(ticket, person) assigns (moving it from the current holder first);
--     owner_unassign(ticket) takes the holder off (the app sends it after its 5-second Undo).
--     The partner keeps Offer only (assign_ticket is owner only since 0032; not widened).
--
-- No money in any new table or function. Safe to run twice. Run on staging first;
-- supabase/tests/rls.sql must print RLS OK.

-- ---------------------------------------------------------------- remote_runs

create table if not exists public.remote_runs (
  id         uuid primary key default gen_random_uuid(),
  action     text not null check (action in ('sync', 'mega', 'brain', 'scan', 'brief', 'autopilot', 'remind', 'nudge', 'health')),
  status     text not null default 'running' check (status in ('running', 'ok', 'error')),
  result     text check (result is null or length(result) <= 500),
  detail     jsonb check (detail is null or length(detail::text) <= 20000),
  started_at timestamptz not null default now(),
  done_at    timestamptz,
  by_person  uuid references public.people (id) on delete set null
);
create index if not exists remote_runs_action_idx on public.remote_runs (action, started_at desc);

alter table public.remote_runs enable row level security;
revoke all on public.remote_runs from anon, authenticated;
grant select on public.remote_runs to authenticated;
grant select, insert, update, delete on public.remote_runs to service_role;
drop policy if exists remote_runs_owner_read on public.remote_runs;
create policy remote_runs_owner_read on public.remote_runs for select to authenticated using (public.is_owner());

-- ---------------------------------------------------------------- booking_proposals

create table if not exists public.booking_proposals (
  id              uuid primary key default gen_random_uuid(),
  source          text not null check (source in ('Lead', 'Intake', 'Deal Desk', 'Messages')),
  source_id       text not null check (length(source_id) between 1 and 200),
  client          text not null check (length(client) between 1 and 120),
  day             date,
  start_time      text check (start_time is null or length(start_time) <= 20),
  place           text check (place is null or length(place) <= 300),
  kind            text check (kind is null or length(kind) <= 60),
  who             text check (who is null or length(who) <= 120),      -- Messages: who said it
  quote           text check (quote is null or length(quote) <= 300),  -- Messages: what they said
  lead_notion_id  text check (lead_notion_id is null or length(lead_notion_id) <= 64),
  url             text check (url is null or (length(url) <= 300 and url ~ '^https://')),
  seen_at         timestamptz,
  status          text not null default 'open' check (status in ('open', 'added', 'not_shoot', 'booked')),
  shoot_id        uuid references public.shoots (id) on delete set null,
  finalization_id uuid references public.sales_finalizations (id) on delete set null,
  created_at      timestamptz not null default now(),
  decided_at      timestamptz,
  decided_by      uuid references public.people (id) on delete set null,
  unique (source, source_id)
);
create index if not exists booking_proposals_open_idx on public.booking_proposals (day) where status = 'open';

alter table public.booking_proposals enable row level security;
revoke all on public.booking_proposals from anon, authenticated;
grant select on public.booking_proposals to authenticated;
grant select, insert, update, delete on public.booking_proposals to service_role;
drop policy if exists booking_proposals_owner_read on public.booking_proposals;
create policy booking_proposals_owner_read on public.booking_proposals for select to authenticated using (public.is_owner());

-- A Finalize without a lead (Intake, Deal Desk or Messages proposals).
alter table public.sales_finalizations alter column lead_notion_id drop not null;

-- ---------------------------------------------------------------- booking helpers

-- "Diana H. (birthday)" → "diana". The dedupe key for a client name.
create or replace function public.bp_key(c text) returns text
language sql immutable set search_path = public as $$
  select nullif(lower(split_part(regexp_replace(trim(coalesce(c, '')), '[^A-Za-z0-9 ]+', ' ', 'g'), ' ', 1)), '');
$$;

-- Notion ids with or without dashes compare equal.
create or replace function public.bp_nid(x text) returns text
language sql immutable set search_path = public as $$ select replace(lower(coalesce(x, '')), '-', '') $$;

-- True when this looks like something already handled: a proposal with the same client and
-- date (any status, any source), or a shoot that day with the client's name in its title.
create or replace function public.bp_seen(c text, d date) returns boolean
language sql stable security definer set search_path = public as $$
  select d is not null and public.bp_key(c) is not null and (
    exists (select 1 from booking_proposals p where p.day = d and public.bp_key(p.client) = public.bp_key(c))
    or exists (select 1 from shoots s where s.day = d and s.status <> 'cancelled'
                 and lower(s.title) like '%' || public.bp_key(c) || '%'));
$$;

-- One proposal in, if it's new. Returns true when a row was added.
create or replace function public.bp_put(src text, sid text, c text, d date, t text, pl text, k text,
                                         w text default null, q text default null, lead text default null,
                                         u text default null, seen timestamptz default null)
returns boolean
language plpgsql security definer set search_path = public as $$
begin
  c := left(nullif(trim(coalesce(c, '')), ''), 120);
  if c is null or sid is null then return false; end if;
  if exists (select 1 from booking_proposals p where p.source = src and p.source_id = left(sid, 200)) then return false; end if;
  if public.bp_seen(c, d) then return false; end if;
  insert into booking_proposals (source, source_id, client, day, start_time, place, kind, who, quote, lead_notion_id, url, seen_at)
  values (src, left(sid, 200), c, d, left(nullif(trim(coalesce(t, '')), ''), 20), left(nullif(trim(coalesce(pl, '')), ''), 300),
          left(nullif(trim(coalesce(k, '')), ''), 60), left(nullif(trim(coalesce(w, '')), ''), 120), left(nullif(trim(coalesce(q, '')), ''), 300),
          left(lead, 64), case when u ~ '^https://' then left(u, 300) end, seen)
  on conflict (source, source_id) do nothing;
  return found;
end;
$$;

revoke execute on function public.bp_key(text), public.bp_nid(text) from public, anon;
grant execute on function public.bp_key(text), public.bp_nid(text) to authenticated, service_role;
revoke execute on function public.bp_seen(text, date),
  public.bp_put(text, text, text, date, text, text, text, text, text, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.bp_seen(text, date),
  public.bp_put(text, text, text, date, text, text, text, text, text, text, text, timestamptz) to service_role;

-- ---------------------------------------------------------------- booking_scan()

-- Leads and Booking intake → new proposals. Also closes open ones that got their Shoot.
-- Returns how many are new. Server only (remote_run and the hourly sync step call it).
create or replace function public.booking_scan()
returns int
language plpgsql security definer set search_path = public as $$
declare
  today date := public.central_today();
  r record;
  n int := 0;
begin
  -- Notion Leads: a yes with a date and no Shoot yet (and not already finalized in Slate).
  for r in
    select l.* from leads_mirror l
     where l.deal_date >= today
       and (l.deal_stage in ('Yes', 'Approved', 'Signed', 'Deposit', 'Booked') or l.status = 'Won')
       and not exists (select 1 from shoot_leads sl where public.bp_nid(sl.lead_notion_id) = public.bp_nid(l.notion_id))
       and not exists (select 1 from sales_finalizations f where public.bp_nid(f.lead_notion_id) = public.bp_nid(l.notion_id) and f.status <> 'error')
     order by l.deal_date
     limit 200
  loop
    if public.bp_put('Lead', r.notion_id, r.business, r.deal_date, null, null, null, null, null, r.notion_id, r.url) then n := n + 1; end if;
  end loop;

  -- Booking intake: not booked, not declined, not linked to a Shoot.
  for r in
    select b.* from booking_intake b
     where b.day >= today and not b.shoot_linked
       and coalesce(b.status, 'New') not in ('Booked', 'Declined')
     order by b.day
     limit 200
  loop
    if public.bp_put('Intake', r.notion_id, coalesce(nullif(trim(r.business), ''), r.client), r.day, r.start_time, r.location, r.service,
                     null, null, null, r.notion_url) then n := n + 1; end if;
  end loop;

  -- Open proposals whose source now has its Shoot: booked (no tap needed).
  update booking_proposals p set status = 'booked', decided_at = now()
   where p.status = 'open' and (
     (p.source = 'Lead' and exists (select 1 from shoot_leads sl where public.bp_nid(sl.lead_notion_id) = public.bp_nid(p.lead_notion_id)))
     or (p.source = 'Intake' and exists (select 1 from booking_intake b where b.notion_id = p.source_id and (b.shoot_linked or b.status = 'Booked'))));

  insert into app_config (key, value, updated_at) values ('booking_scan_at', now()::text, now())
  on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at;
  return n;
end;
$$;

-- The 5-minute sync's step: scan once an hour.
create or replace function public.booking_scan_hourly()
returns text
language plpgsql security definer set search_path = public as $$
declare last timestamptz := (select nullif(value, '')::timestamptz from app_config where key = 'booking_scan_at');
begin
  if last is not null and last > now() - interval '55 minutes' then return 'waiting'; end if;
  return public.booking_scan() || ' new';
end;
$$;
revoke execute on function public.booking_scan(), public.booking_scan_hourly() from public, anon, authenticated;
grant execute on function public.booking_scan(), public.booking_scan_hourly() to service_role;

-- ---------------------------------------------------------------- booking_proposals_import()

-- brain-sync (Management API, postgres) or the service role. rows: a JSON array of
--   { source: "Messages" | "Deal Desk", id?, who?, client?, said?, date: "YYYY-MM-DD",
--     time?, place?, type?, seen_at? }
-- Each row is checked: a real date from today on, text trimmed and capped, the quote at most
-- 300 characters. Bad rows are skipped. At most 200 rows a call. Returns how many were added.
create or replace function public.booking_proposals_import(rows jsonb)
returns int
language plpgsql security definer set search_path = public as $$
declare
  x jsonb;
  src text;
  d date;
  c text;
  sid text;
  seen timestamptz;
  n int := 0;
begin
  if jsonb_typeof(rows) <> 'array' then return 0; end if;
  for x in select e from jsonb_array_elements(rows) with ordinality a(e, i) where jsonb_typeof(e) = 'object' and i <= 200 loop
    src := x ->> 'source';
    continue when src not in ('Messages', 'Deal Desk');
    begin
      d := (x ->> 'date')::date;
    exception when others then d := null;
    end;
    continue when d is null or d < public.central_today() or d > public.central_today() + 400;
    c := coalesce(nullif(trim(x ->> 'client'), ''), nullif(trim(x ->> 'who'), ''));
    continue when c is null;
    begin
      seen := (x ->> 'seen_at')::timestamptz;
    exception when others then seen := null;
    end;
    -- The scanner's own id, else one made from what was said (same message = same row).
    sid := coalesce(nullif(left(trim(x ->> 'id'), 200), ''),
                    md5(concat_ws('|', lower(c), d::text, x ->> 'time', left(x ->> 'said', 300))));
    if public.bp_put(src, sid, c, d, x ->> 'time', x ->> 'place', x ->> 'type',
                     case when src = 'Messages' then x ->> 'who' end, left(regexp_replace(coalesce(x ->> 'said', ''), '\s+', ' ', 'g'), 300),
                     null, x ->> 'url', seen) then
      n := n + 1;
    end if;
  end loop;
  return n;
end;
$$;
revoke execute on function public.booking_proposals_import(jsonb) from public, anon, authenticated;
grant execute on function public.booking_proposals_import(jsonb) to service_role;

-- ---------------------------------------------------------------- owner reads and writes

-- Home → Needs you → "Add to schedule?": open proposals from today on (and undated ones),
-- each with the shoots already on that day (for "Already booked"). [] for anyone but Zuhayr.
create or replace function public.booking_proposals_open()
returns jsonb
language sql stable security definer set search_path = public as $$
  select case when not public.is_owner() then '[]'::jsonb else coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', p.id, 'source', p.source, 'client', p.client, 'day', p.day, 'start_time', p.start_time,
             'place', p.place, 'kind', p.kind, 'who', p.who, 'quote', p.quote, 'lead_id', p.lead_notion_id,
             'url', p.url, 'seen_at', p.seen_at, 'created_at', p.created_at,
             'shoots', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'title', s.title, 'start_time', s.start_time) order by s.start_time)
                                   from shoots s where s.day = p.day and s.status <> 'cancelled'), '[]'::jsonb))
           order by p.day nulls last, p.created_at)
      from booking_proposals p
     where p.status = 'open' and (p.day is null or p.day >= public.central_today())), '[]'::jsonb) end;
$$;
revoke execute on function public.booking_proposals_open() from public, anon;
grant execute on function public.booking_proposals_open() to authenticated, service_role;

-- Not a shoot / Already booked (with the shoot, when there is one) / open again (Undo).
create or replace function public.booking_proposal_decide(proposal uuid, decision text, shoot uuid default null)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  if decision not in ('not_shoot', 'booked', 'open') then raise exception 'BAD_DECISION' using errcode = 'P0001'; end if;
  if shoot is not null and not exists (select 1 from shoots where id = shoot) then raise exception 'NO_SHOOT' using errcode = 'P0001'; end if;
  update booking_proposals p
     set status = decision,
         shoot_id = case when decision = 'booked' then shoot end,
         decided_at = case when decision = 'open' then null else now() end,
         decided_by = case when decision = 'open' then null else public.my_person_id() end
   where p.id = proposal and (p.status <> 'added' or decision <> 'open');
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
end;
$$;
revoke execute on function public.booking_proposal_decide(uuid, text, uuid) from public, anon;
grant execute on function public.booking_proposal_decide(uuid, text, uuid) to authenticated, service_role;

-- Add to schedule: Finalize from a proposal (same checks as cc_sales_finalize). Returns the
-- sales_finalizations id; the sales-desk function makes the Notion Shoot.
create or replace function public.booking_proposal_finalize(proposal uuid, day date, start_time text, hours numeric, place text,
                                                            service text, crew text[], price numeric, deposit numeric default 0, note text default null)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  p booking_proposals%rowtype;
  lead text;
  fid uuid;
  c text[] := array(select left(trim(x), 60) from unnest(coalesce(crew, '{}')) x where trim(x) <> '' limit 12);
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  select * into p from booking_proposals bp where bp.id = proposal for update;
  if not found or p.status <> 'open' then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
  select l.notion_id into lead from leads_mirror l
   where p.lead_notion_id is not null and public.bp_nid(l.notion_id) = public.bp_nid(p.lead_notion_id);
  if lead is not null then
    fid := public.cc_sales_finalize(lead, day, start_time, hours, place, service, crew, price, deposit, note);
  else
    if booking_proposal_finalize.day is null then raise exception 'NO_DATE' using errcode = 'P0001'; end if;
    if booking_proposal_finalize.day < public.central_today() then raise exception 'PAST_DATE' using errcode = 'P0001'; end if;
    if nullif(trim(coalesce(start_time, '')), '') is not null and trim(start_time) !~ '^([01]?\d|2[0-3]):[0-5]\d$' then
      raise exception 'BAD_TIME' using errcode = 'P0001';
    end if;
    if hours is null or hours <= 0 or hours > 24 then raise exception 'BAD_HOURS' using errcode = 'P0001'; end if;
    if price is null or price < 0 then raise exception 'BAD_PRICE' using errcode = 'P0001'; end if;
    if coalesce(deposit, 0) < 0 or coalesce(deposit, 0) > price then raise exception 'BAD_DEPOSIT' using errcode = 'P0001'; end if;
    insert into sales_finalizations (lead_notion_id, business, service, day, start_time, hours, place, crew, price, deposit, note)
    values (null, p.client, nullif(left(trim(coalesce(service, '')), 60), ''), booking_proposal_finalize.day,
            nullif(trim(coalesce(start_time, '')), ''), round(hours, 2), nullif(left(trim(coalesce(place, '')), 300), ''), c,
            round(price, 2), round(coalesce(deposit, 0), 2),
            nullif(left(trim(concat_ws(' · ', nullif(trim(coalesce(note, '')), ''), 'From ' || p.source)), 1000), ''))
    returning id into fid;
    perform public.sales_desk_kick();
  end if;
  update booking_proposals bp set status = 'added', finalization_id = fid, decided_at = now(), decided_by = public.my_person_id()
   where bp.id = p.id;
  return fid;
end;
$$;
revoke execute on function public.booking_proposal_finalize(uuid, date, text, numeric, text, text, text[], numeric, numeric, text) from public, anon;
grant execute on function public.booking_proposal_finalize(uuid, date, text, numeric, text, text, text[], numeric, numeric, text) to authenticated, service_role;

-- ---------------------------------------------------------------- remind / nudge

-- Crew on a shoot in the next 48 hours who haven't said Got it to its call time. One row per
-- person per shoot. Owner only (the confirm sheet) and the remote run.
create or replace function public.remote_remind_list()
returns table (person_id uuid, name text, shoot_id uuid, title text, day date, call text)
language sql stable security definer set search_path = public as $$
  select p.id, p.name, s.id, s.title, s.day, coalesce(nullif(trim(s.call_time), ''), nullif(trim(s.start_time), ''))
    from shoots s
    join tickets t on t.shoot_id = s.id and t.part = 'shoot' and t.status in ('grabbed', 'in_progress')
    join people p on p.id = t.person_id and p.active and p.role <> 'owner'
   where public.is_owner()
     and s.status = 'scheduled'
     and s.day between public.central_today() and public.central_today() + 2
     and public.shoot_start_at(s.day, coalesce(nullif(trim(s.call_time), ''), s.start_time)) between now() and now() + interval '48 hours'
     and not exists (select 1 from shoot_confirms c where c.shoot_id = s.id and c.person_id = p.id
                       and c.call_time_seen = public.call_key(s.day, s.call_time, s.start_time))
   group by p.id, p.name, s.id, s.title, s.day, s.call_time, s.start_time
   order by s.day, p.name;
$$;

-- Crew who signed in and have nothing set for next week (Monday after today).
create or replace function public.remote_nudge_list()
returns table (person_id uuid, name text, week date)
language sql stable security definer set search_path = public as $$
  select x.id, x.name, public.central_today() + (8 - extract(isodow from public.central_today())::int)
    from people x
   where public.is_owner() and x.active and x.role = 'crew' and x.auth_user_id is not null
     and not exists (select 1 from availability a where a.person_id = x.id
                       and a.day between public.central_today() + (8 - extract(isodow from public.central_today())::int)
                                     and public.central_today() + (14 - extract(isodow from public.central_today())::int)
                       and a.slots <> '{}'::jsonb)
   order by x.name;
$$;
revoke execute on function public.remote_remind_list(), public.remote_nudge_list() from public, anon;
grant execute on function public.remote_remind_list(), public.remote_nudge_list() to authenticated, service_role;

-- Who a button would message, for the confirm sheet: [{ name, what }].
create or replace function public.remote_preview(action text)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  if action = 'remind' then
    return coalesce((select jsonb_agg(jsonb_build_object('name', r.name,
             'what', r.title || ' · ' || to_char(r.day, 'Dy Mon FMDD') || coalesce(' · call ' || r.call, ''))
             order by r.day, r.name) from public.remote_remind_list() r), '[]'::jsonb);
  elsif action = 'nudge' then
    return coalesce((select jsonb_agg(jsonb_build_object('name', r.name, 'what', 'Week of ' || to_char(r.week, 'Mon FMDD')) order by r.name)
                       from public.remote_nudge_list() r), '[]'::jsonb);
  end if;
  return '[]'::jsonb;
end;
$$;
revoke execute on function public.remote_preview(text) from public, anon;
grant execute on function public.remote_preview(text) to authenticated, service_role;

-- ---------------------------------------------------------------- remote_run()

-- The server half (Edge Function `remote`) reports back here. Service role only.
create or replace function public.remote_done(run uuid, ok boolean, result text, detail jsonb default null)
returns void
language sql security definer set search_path = public as $$
  update remote_runs set status = case when ok then 'ok' else 'error' end, result = left(coalesce(result, ''), 500),
         detail = coalesce(remote_done.detail, remote_runs.detail), done_at = now()
   where id = run and status = 'running';
$$;
revoke execute on function public.remote_done(uuid, boolean, text, jsonb) from public, anon, authenticated;
grant execute on function public.remote_done(uuid, boolean, text, jsonb) to service_role;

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
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  if a not in ('sync', 'mega', 'brain', 'scan', 'brief', 'autopilot', 'remind', 'nudge', 'health') then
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
                    || ' Messages and Deal Desk come in with the brain sync.',
           detail = jsonb_build_object('new', n, 'open', (select count(*) from booking_proposals where status = 'open'))
     where id = rid;
    return rid;
  elsif a = 'remind' then
    n := 0;
    for r in select l.person_id, min(l.shoot_id::text)::uuid as shoot_id, string_agg(l.title, ', ' order by l.day) as titles,
                    min(l.call) as call
               from public.remote_remind_list() l group by l.person_id
    loop
      -- Once per person per day (a second tap the same day doesn't message them again).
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
      -- Same mark as the Sunday nudge (0044): nobody gets it twice for the same week.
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
    -- The queue half of mega_queue(null) (0035); the remote function dispatches the sorter.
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

-- The buttons: the last run of each action. A run with no answer for 5 minutes shows as
-- failed. null for anyone but Zuhayr.
create or replace function public.remote_state()
returns jsonb
language sql stable security definer set search_path = public as $$
  select case when not public.is_owner() then null else jsonb_build_object(
    'now', now(),
    'runs', coalesce((select jsonb_object_agg(x.action, jsonb_build_object(
               'id', x.id,
               'status', case when x.status = 'running' and x.started_at < now() - interval '5 minutes' then 'error' else x.status end,
               'result', case when x.status = 'running' and x.started_at < now() - interval '5 minutes'
                              then 'No answer from the server. Try again.' else x.result end,
               'detail', x.detail, 'started_at', x.started_at, 'done_at', x.done_at,
               'wait_s', greatest(0, ceil(extract(epoch from (x.started_at + interval '2 minutes' - now())))::int)))
             from (select distinct on (action) * from remote_runs order by action, started_at desc) x), '{}'::jsonb),
    'proposals', (select count(*) from booking_proposals p where p.status = 'open' and (p.day is null or p.day >= public.central_today())))
  end;
$$;
revoke execute on function public.remote_state() from public, anon;
grant execute on function public.remote_state() to authenticated, service_role;

-- ---------------------------------------------------------------- Assign ▾ (owner)

-- The parts of one job (a shoot's parts, or one ticket's job) with holder and seen state.
-- Owner only; everyone else gets [].
create or replace function public.assign_menu(shoot uuid default null, ticket uuid default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  g uuid;
begin
  if not public.is_owner() then return '[]'::jsonb; end if;
  if shoot is null and ticket is not null then
    select t.shoot_id, t.group_id into shoot, g from tickets t where t.id = ticket;
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'ticket_id', t.id, 'part', t.part, 'kind', t.kind, 'title', coalesce(s.title, t.title), 'status', t.status,
             'person_id', t.person_id, 'holder', p.name, 'assigned', t.assigned_by is not null, 'seen_at', t.seen_at,
             'day', coalesce(s.day, t.day), 'due', t.due, 'start_time', coalesce(s.start_time, t.start_time), 'tentative', s.status = 'tentative')
           order by case t.part when 'shoot' then 0 when 'edit' then 1 else 2 end, t.created_at)
      from tickets t
      left join shoots s on s.id = t.shoot_id
      left join people p on p.id = t.person_id
     where t.status in ('open', 'grabbed', 'in_progress')
       and coalesce(t.is_test, false) = false
       and ((shoot is not null and t.shoot_id = shoot) or (shoot is null and t.group_id = g))), '[]'::jsonb);
end;
$$;
revoke execute on function public.assign_menu(uuid, uuid) from public, anon;
grant execute on function public.assign_menu(uuid, uuid) to authenticated, service_role;

-- Take the holder off a part (open again). Tells them. Returns who had it.
create or replace function public.owner_unassign(ticket uuid)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  t tickets%rowtype;
begin
  if not public.is_owner() then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  select * into t from tickets x where x.id = ticket for update;
  if not found or t.status not in ('grabbed', 'in_progress') or t.person_id is null then
    raise exception 'NOT_HELD' using errcode = 'P0001';
  end if;
  update tickets set status = 'open', person_id = null, grabbed_at = null where id = t.id;
  delete from edits e where e.ticket_id = t.id and e.person_id = t.person_id and e.status = 'Not started';
  if t.person_id <> coalesce(public.my_person_id(), '00000000-0000-0000-0000-000000000000'::uuid) then
    perform public.notify(t.person_id, 'grab', public.first_name(public.my_person_id()) || ' took you off ' ||
      case t.part when 'shoot' then 'a shoot' when 'design' then 'a design' else 'an edit' end,
      concat_ws(' · ', public.public_title(t.title, public.shoot_is_private(t.shoot_id), t.kind),
                case when t.day is not null then to_char(t.day, 'Dy Mon FMDD') end),
      '?tab=jobs', 'grab:' || t.group_id);
  end if;
  return t.person_id;
end;
$$;

-- Assign from the dropdown: an open part goes straight to assign_ticket() (0044); a held part
-- is taken off its holder first. Returns the clash warning (or null), like assign_ticket().
create or replace function public.owner_assign(ticket uuid, person uuid)
returns text
language plpgsql security definer set search_path = public as $$
declare
  t tickets%rowtype;
begin
  if not public.is_owner() then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  select * into t from tickets x where x.id = ticket for update;
  if not found or t.status not in ('open', 'grabbed', 'in_progress') then raise exception 'TICKET_TAKEN' using errcode = 'P0001'; end if;
  if t.person_id = person then raise exception 'ALREADY_THEIRS' using errcode = 'P0001'; end if;
  if t.status <> 'open' then perform public.owner_unassign(ticket); end if;
  return public.assign_ticket(ticket, person);
end;
$$;
revoke execute on function public.owner_unassign(uuid), public.owner_assign(uuid, uuid) from public, anon;
grant execute on function public.owner_unassign(uuid), public.owner_assign(uuid, uuid) to authenticated, service_role;
