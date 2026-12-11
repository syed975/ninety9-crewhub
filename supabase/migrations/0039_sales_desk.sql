-- 0039_sales_desk.sql — Sales desk (Command → Sales desk): Zuhayr runs the sales agents from Slate.
--
-- The agents are Claude scheduled tasks. They only talk through the brain: each run reads open
-- Handoffs/*.md with `to: <Agent name>`. Nothing here edits, fires or reschedules them.
--
--   * sales_agents: the registry. One row per agent; name must equal the handoff `to:` name.
--     owner_chat_match = strings that Notion Leads "Owner chat" may contain for this agent.
--     Every Sales desk section is drawn from this table, so a new row = a new agent everywhere.
--     Seeded with the six agents of 12/11 (insert ... on conflict do nothing).
--   * agent_commands: what Zuhayr tells an agent (command / outreach / finalize). brain-sync
--     (scripts/brain-sync-core.mjs, prod only) writes each queued row as a new handoff note
--     Handoffs/<day> Slate <kind> <short> (<Agent>).md, marks it exported, and marks it done
--     when the agent sets `status: done` in that note.
--   * sales_finalizations: the Finalize sheet. The sales-desk Edge Function (pg_net, cron
--     secret) creates the Notion Shoots page (Crew empty → open tickets), appends a line to the
--     Lead's Notes, sets Status Won, then queues a 'finalize' command to Deal Desk. The price
--     stays here and in that command; it never goes to Shoots or tickets.
--   ALL OWNER ONLY. The partner never reads them, not even with settings.partner_money on
--   (they carry client prices). Crew and anon never. Writes only through the cc_* functions.
--
--   * sales_desk(): one owner-only call with the whole screen (null for everyone else).
--   * cc_agent_command(), cc_sales_agent_save(), cc_sales_finalize(): the owner writes.
--   * sales_finalize_claim(): service role only (the Edge Function's queue).
--
-- Safe to run twice. Staging first; supabase/tests/rls.sql must print RLS OK.

-- ---------------------------------------------------------------- sales_agents

create table if not exists public.sales_agents (
  id               uuid primary key default gen_random_uuid(),
  -- Goes into handoff file names and front matter, so plain characters only.
  name             text not null unique check (name ~ '^[A-Za-z0-9][A-Za-z0-9 .&''-]{0,59}$'),
  kind             text not null default 'sales' check (kind in ('sales', 'research', 'desk')),
  channel          text check (channel is null or length(channel) <= 80),
  owner_chat_match text[] not null default '{}' check (cardinality(owner_chat_match) <= 10),
  active           boolean not null default true,
  sort             int not null default 100,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

drop trigger if exists audit_sales_agents on public.sales_agents;
create trigger audit_sales_agents after insert or update or delete on public.sales_agents
  for each row execute function public.audit_row();

alter table public.sales_agents enable row level security;
revoke all on public.sales_agents from anon, authenticated;
grant select on public.sales_agents to authenticated;
grant select, insert, update, delete on public.sales_agents to service_role;

drop policy if exists sales_agents_owner_read on public.sales_agents;
create policy sales_agents_owner_read on public.sales_agents
  for select to authenticated using (public.is_owner());

-- The six agents as of 12/11 (names exactly as the agents use them in handoffs).
insert into public.sales_agents (name, kind, channel, owner_chat_match, sort) values
  ('Email Manager',      'sales',    'Email',                       '{Email Manager,Email}', 10),
  ('LinkedIn',           'sales',    'LinkedIn',                    '{LinkedIn}', 20),
  ('Marketplace Closer', 'sales',    'Thumbtack, Craigslist, Yelp', '{Marketplace Closer,Marketplace,Thumbtack}', 30),
  ('Researcher',         'research', 'Research',                    '{Researcher}', 40),
  ('Audit Builder',      'research', 'Audits',                      '{Audit Builder}', 50),
  ('Deal Desk',          'desk',     'Deals desk',                  '{Deal Desk}', 60)
on conflict (name) do nothing;

-- ---------------------------------------------------------------- agent_commands

create table if not exists public.agent_commands (
  id             uuid primary key default gen_random_uuid(),
  agent_id       uuid not null references public.sales_agents (id) on delete restrict,
  kind           text not null check (kind in ('command', 'outreach', 'finalize')),
  body           text not null check (length(trim(body)) between 1 and 2000),
  lead_notion_id text check (lead_notion_id is null or length(lead_notion_id) between 1 and 64),
  urgent         boolean not null default false,
  status         text not null default 'queued' check (status in ('queued', 'exported', 'done')),
  created_at     timestamptz not null default now(),
  created_by     uuid references public.people (id) on delete set null default public.my_person_id(),
  exported_at    timestamptz,
  done_at        timestamptz,
  handoff_path   text check (handoff_path is null or handoff_path ~ '^Handoffs/[^/]+\.md$')
);
create index if not exists agent_commands_open_idx on public.agent_commands (status, created_at) where status <> 'done';
create index if not exists agent_commands_recent_idx on public.agent_commands (created_at desc);

drop trigger if exists audit_agent_commands on public.agent_commands;
create trigger audit_agent_commands after insert or update or delete on public.agent_commands
  for each row execute function public.audit_row();

alter table public.agent_commands enable row level security;
revoke all on public.agent_commands from anon, authenticated;
grant select on public.agent_commands to authenticated;
grant select, insert, update, delete on public.agent_commands to service_role;

drop policy if exists agent_commands_owner_read on public.agent_commands;
create policy agent_commands_owner_read on public.agent_commands
  for select to authenticated using (public.is_owner());

-- ---------------------------------------------------------------- sales_finalizations

create table if not exists public.sales_finalizations (
  id              uuid primary key default gen_random_uuid(),
  lead_notion_id  text not null check (length(lead_notion_id) between 1 and 64),
  business        text not null,
  service         text check (service is null or length(service) <= 60),     -- Shoot Type
  day             date not null,
  start_time      text check (start_time is null or start_time ~ '^\d{1,2}:\d{2}$'), -- 24 h "14:30", Central
  hours           numeric(5, 2) not null check (hours > 0 and hours <= 24),
  place           text check (place is null or length(place) <= 300),
  crew            text[] not null default '{}' check (cardinality(crew) <= 12),
  price           numeric(10, 2) not null check (price >= 0),
  deposit         numeric(10, 2) not null default 0 check (deposit >= 0),
  note            text check (note is null or length(note) <= 1000),
  status          text not null default 'queued' check (status in ('queued', 'working', 'done', 'error')),
  error           text,
  tries           int not null default 0,
  locked_at       timestamptz,
  shoot_notion_id text,
  shoot_url       text,
  lead_updated    boolean not null default false,
  command_id      uuid references public.agent_commands (id) on delete set null,
  created_at      timestamptz not null default now(),
  created_by      uuid references public.people (id) on delete set null default public.my_person_id(),
  done_at         timestamptz,
  check (deposit <= price)
);
create index if not exists sales_finalizations_lead_idx on public.sales_finalizations (lead_notion_id);
create index if not exists sales_finalizations_open_idx on public.sales_finalizations (created_at) where status in ('queued', 'working');

drop trigger if exists audit_sales_finalizations on public.sales_finalizations;
create trigger audit_sales_finalizations after insert or update or delete on public.sales_finalizations
  for each row execute function public.audit_row();

alter table public.sales_finalizations enable row level security;
revoke all on public.sales_finalizations from anon, authenticated;
grant select on public.sales_finalizations to authenticated;
grant select, insert, update, delete on public.sales_finalizations to service_role;

drop policy if exists sales_finalizations_owner_read on public.sales_finalizations;
create policy sales_finalizations_owner_read on public.sales_finalizations
  for select to authenticated using (public.is_owner());

-- ---------------------------------------------------------------- helpers

-- The active agent whose owner_chat_match is in this Leads "Owner chat" (first by sort).
create or replace function public.sales_agent_for(owner_chat text) returns uuid
language sql stable security definer set search_path = public as $$
  select a.id from sales_agents a
   where a.active and coalesce(trim(owner_chat), '') <> ''
     and exists (select 1 from unnest(a.owner_chat_match) m
                  where trim(m) <> '' and position(lower(trim(m)) in lower(owner_chat)) > 0)
   order by a.sort, a.name limit 1;
$$;
revoke execute on function public.sales_agent_for(text) from public, anon;
grant execute on function public.sales_agent_for(text) to authenticated, service_role;

-- Kick the sales-desk Edge Function (finalize queue + brain-sync dispatch). Does nothing until
-- functions_url is set (local tests, a fresh project).
create or replace function public.sales_desk_kick() returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.call_crewhub_function('sales-desk');
exception when others then
  null; -- a kick must never undo the write that asked for it
end;
$$;
revoke execute on function public.sales_desk_kick() from public, anon, authenticated;
grant execute on function public.sales_desk_kick() to service_role;

-- ---------------------------------------------------------------- owner writes

-- Tell an agent something. agent = its name (as in handoffs) or id. Returns the command id.
create or replace function public.cc_agent_command(agent text, kind text, body text, lead text default null, urgent boolean default false)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  aid uuid;
  nid uuid;
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  select a.id into aid from sales_agents a
   where a.active and (a.name = trim(cc_agent_command.agent) or a.id::text = trim(cc_agent_command.agent));
  if aid is null then raise exception 'NO_AGENT' using errcode = 'P0001'; end if;
  if cc_agent_command.kind not in ('command', 'outreach', 'finalize') then raise exception 'BAD_KIND' using errcode = 'P0001'; end if;
  if coalesce(trim(cc_agent_command.body), '') = '' then raise exception 'EMPTY' using errcode = 'P0001'; end if;
  if length(trim(cc_agent_command.body)) > 2000 then raise exception 'TOO_LONG' using errcode = 'P0001'; end if;
  if nullif(trim(coalesce(lead, '')), '') is not null and not exists (select 1 from leads_mirror where notion_id = trim(lead)) then
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;
  insert into agent_commands (agent_id, kind, body, lead_notion_id, urgent)
  values (aid, cc_agent_command.kind, trim(cc_agent_command.body), nullif(trim(coalesce(lead, '')), ''), coalesce(cc_agent_command.urgent, false))
  returning id into nid;
  perform public.sales_desk_kick();
  return nid;
end;
$$;

-- Add (id null) or edit an agent. Returns its id.
create or replace function public.cc_sales_agent_save(id uuid, name text, kind text, channel text, match text[], active boolean default true, sort int default 100)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  nid uuid;
  m text[] := array(select left(trim(x), 60) from unnest(coalesce(match, '{}')) x where trim(x) <> '' limit 10);
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  if coalesce(trim(name), '') !~ '^[A-Za-z0-9][A-Za-z0-9 .&''-]{0,59}$' then raise exception 'BAD_NAME' using errcode = 'P0001'; end if;
  if kind not in ('sales', 'research', 'desk') then raise exception 'BAD_KIND' using errcode = 'P0001'; end if;
  if exists (select 1 from sales_agents a where lower(a.name) = lower(trim(cc_sales_agent_save.name))
               and a.id is distinct from cc_sales_agent_save.id) then
    raise exception 'NAME_TAKEN' using errcode = 'P0001';
  end if;
  if cc_sales_agent_save.id is null then
    insert into sales_agents (name, kind, channel, owner_chat_match, active, sort)
    values (trim(name), kind, nullif(left(trim(coalesce(channel, '')), 80), ''), m, coalesce(active, true), coalesce(sort, 100))
    returning sales_agents.id into nid;
  else
    update sales_agents a set name = trim(cc_sales_agent_save.name), kind = cc_sales_agent_save.kind,
           channel = nullif(left(trim(coalesce(cc_sales_agent_save.channel, '')), 80), ''), owner_chat_match = m,
           active = coalesce(cc_sales_agent_save.active, true), sort = coalesce(cc_sales_agent_save.sort, a.sort), updated_at = now()
     where a.id = cc_sales_agent_save.id
    returning a.id into nid;
    if nid is null then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
  end if;
  return nid;
end;
$$;

-- Finalize a lead: queue the Shoot. The sales-desk function does Notion and the Deal Desk command.
create or replace function public.cc_sales_finalize(lead text, day date, start_time text, hours numeric, place text, service text,
                                                    crew text[], price numeric, deposit numeric default 0, note text default null)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  l leads_mirror%rowtype;
  nid uuid;
  c text[] := array(select left(trim(x), 60) from unnest(coalesce(crew, '{}')) x where trim(x) <> '' limit 12);
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  select * into l from leads_mirror where notion_id = cc_sales_finalize.lead;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
  -- A failed try that already made its Shoot is retried (cc_sales_finalize_retry), never redone.
  if exists (select 1 from sales_finalizations f where f.lead_notion_id = l.notion_id and (f.status <> 'error' or f.shoot_notion_id is not null)) then
    raise exception 'ALREADY' using errcode = 'P0001';
  end if;
  if cc_sales_finalize.day is null then raise exception 'NO_DATE' using errcode = 'P0001'; end if;
  if cc_sales_finalize.day < public.central_today() then raise exception 'PAST_DATE' using errcode = 'P0001'; end if;
  if nullif(trim(coalesce(start_time, '')), '') is not null and trim(start_time) !~ '^([01]?\d|2[0-3]):[0-5]\d$' then
    raise exception 'BAD_TIME' using errcode = 'P0001';
  end if;
  if hours is null or hours <= 0 or hours > 24 then raise exception 'BAD_HOURS' using errcode = 'P0001'; end if;
  if price is null or price < 0 then raise exception 'BAD_PRICE' using errcode = 'P0001'; end if;
  if coalesce(deposit, 0) < 0 or coalesce(deposit, 0) > price then raise exception 'BAD_DEPOSIT' using errcode = 'P0001'; end if;
  -- An earlier failed try for this lead is replaced by this one.
  delete from sales_finalizations f where f.lead_notion_id = l.notion_id and f.status = 'error' and f.shoot_notion_id is null;
  insert into sales_finalizations (lead_notion_id, business, service, day, start_time, hours, place, crew, price, deposit, note)
  values (l.notion_id, l.business, nullif(left(trim(coalesce(service, '')), 60), ''), cc_sales_finalize.day,
          nullif(trim(coalesce(start_time, '')), ''), round(hours, 2), nullif(left(trim(coalesce(place, '')), 300), ''), c,
          round(price, 2), round(coalesce(deposit, 0), 2), nullif(left(trim(coalesce(note, '')), 1000), ''))
  returning id into nid;
  perform public.sales_desk_kick();
  return nid;
end;
$$;

-- Try a failed finalize again (keeps the Shoot if it was already made).
create or replace function public.cc_sales_finalize_retry(id uuid)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  update sales_finalizations f set status = 'queued', tries = 0, locked_at = null, error = null
   where f.id = cc_sales_finalize_retry.id and f.status = 'error';
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
  perform public.sales_desk_kick();
end;
$$;

revoke execute on function public.cc_agent_command(text, text, text, text, boolean),
  public.cc_sales_agent_save(uuid, text, text, text, text[], boolean, int),
  public.cc_sales_finalize(text, date, text, numeric, text, text, text[], numeric, numeric, text),
  public.cc_sales_finalize_retry(uuid) from public, anon;
grant execute on function public.cc_agent_command(text, text, text, text, boolean),
  public.cc_sales_agent_save(uuid, text, text, text, text[], boolean, int),
  public.cc_sales_finalize(text, date, text, numeric, text, text, text[], numeric, numeric, text),
  public.cc_sales_finalize_retry(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------- the Edge Function's queue

-- Claim up to 5 finalizations to work on (queued, or stuck "working" for 5 minutes, 3 tries max).
create or replace function public.sales_finalize_claim()
returns setof public.sales_finalizations
language sql security definer set search_path = public as $$
  update sales_finalizations f set status = 'working', tries = f.tries + 1, locked_at = now()
   where f.id in (select x.id from sales_finalizations x
                   where x.status = 'queued' or (x.status = 'working' and x.locked_at < now() - interval '5 minutes' and x.tries < 3)
                   order by x.created_at limit 5 for update skip locked)
  returning f.*;
$$;
revoke execute on function public.sales_finalize_claim() from public, anon, authenticated;
grant execute on function public.sales_finalize_claim() to service_role;

-- ---------------------------------------------------------------- sales_desk()

create or replace function public.sales_desk()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  snap jsonb := coalesce((select data from brain_snapshot where id = 1), '{}'::jsonb);
  names text[];
begin
  if not public.is_owner() then return null; end if;
  select coalesce(array_agg(lower(name)), '{}') into names from sales_agents;
  return jsonb_build_object(
    'today', public.central_today(),
    'agents', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'kind', a.kind, 'channel', a.channel,
                         'match', to_jsonb(a.owner_chat_match), 'active', a.active, 'sort', a.sort) order by a.sort, a.name)
                        from sales_agents a), '[]'::jsonb),
    'leads_synced_at', (select max(synced_at) from leads_mirror),
    -- Warming (contacted and up, not won or lost) and Finalize (a live deal with no Shoot yet).
    'leads', coalesce((select jsonb_agg(x order by (x ->> 'stage')::numeric desc nulls last, x ->> 'business') from (
      select jsonb_build_object('id', l.notion_id, 'business', l.business, 'stage', l.stage, 'status', l.status, 'warm', l.warm,
               'value', l.job_value, 'deposit', l.deposit, 'source', l.source, 'follow_up', l.next_follow_up, 'url', l.url,
               'deal_stage', l.deal_stage, 'owner_chat', l.owner_chat, 'next_move', l.next_move, 'move_due', l.move_due,
               'deal_date', l.deal_date, 'agent_id', public.sales_agent_for(l.owner_chat),
               'warming', w.warming, 'finalize', fz.fin) as x
        from leads_mirror l
        cross join lateral (select coalesce(l.status, '') not in ('Won', 'Lost') and coalesce(l.deal_stage, '') not in ('Lost', 'Closed-out')
                                   and (l.warm or l.status in ('Contacted', 'Replied', 'Interested', 'Meeting booked', 'Proposal sent')) as warming) w
        cross join lateral (select coalesce(l.status, '') <> 'Lost'
                                   and l.deal_stage in ('Warm', 'Quoted', 'Yes', 'Approved', 'Signed', 'Deposit', 'Booked')
                                   and not exists (select 1 from sales_finalizations f where f.lead_notion_id = l.notion_id and (f.status <> 'error' or f.shoot_notion_id is not null))
                                   and not exists (select 1 from shoots s where s.status <> 'cancelled' and l.deal_date is not null
                                                     and s.day = l.deal_date and position(lower(l.business) in lower(s.title)) > 0) as fin) fz
       where w.warming or fz.fin) q), '[]'::jsonb),
    'commands', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'agent', a.name, 'agent_id', a.id, 'kind', c.kind, 'body', c.body,
                           'lead', l.business, 'lead_id', c.lead_notion_id, 'urgent', c.urgent, 'status', c.status, 'created_at', c.created_at,
                           'exported_at', c.exported_at, 'done_at', c.done_at, 'path', c.handoff_path) order by c.created_at desc)
                          from (select * from agent_commands order by created_at desc limit 50) c
                          join sales_agents a on a.id = c.agent_id
                          left join leads_mirror l on l.notion_id = c.lead_notion_id), '[]'::jsonb),
    'finals', coalesce((select jsonb_agg(jsonb_build_object('id', f.id, 'lead_id', f.lead_notion_id, 'business', f.business, 'service', f.service,
                         'day', f.day, 'start', f.start_time, 'hours', f.hours, 'place', f.place, 'price', f.price, 'deposit', f.deposit,
                         'status', f.status, 'error', f.error, 'shoot_url', f.shoot_url, 'created_at', f.created_at, 'done_at', f.done_at) order by f.created_at desc)
                        from (select * from sales_finalizations order by created_at desc limit 20) f), '[]'::jsonb),
    -- Open handoffs to the agents and each agent's last log, from the brain snapshot (0025).
    'handoffs', coalesce((select jsonb_agg(jsonb_build_object('to', x ->> 'to', 'from', x ->> 'from', 'title', x ->> 'title', 'file', x ->> 'file',
                           'due', x ->> 'due', 'overdue', coalesce((x ->> 'overdue')::boolean, false)))
                          from jsonb_array_elements(public.cc_list(snap -> 'handoffs')) x
                         where lower(x ->> 'to') = any (names)), '[]'::jsonb),
    'chats', coalesce((select jsonb_agg(jsonb_build_object('role', x ->> 'role', 'last_at', x ->> 'last_at', 'last_line', x ->> 'last_line'))
                       from jsonb_array_elements(public.cc_list(snap -> 'chats')) x
                      where lower(x ->> 'role') = any (names)), '[]'::jsonb),
    'brain_at', (select synced_at from brain_snapshot where id = 1),
    'dispatch', (select jsonb_build_object('state', value, 'at', updated_at) from app_config where key = 'sales_dispatch'),
    'types', coalesce((select value::jsonb from app_config where key = 'shoot_types' and value ~ '^\['),
                      nullif((select jsonb_agg(k order by k) from (select distinct kind k from shoots where coalesce(kind, '') <> '') t), null),
                      '["Video","Photo","Photo + video"]'::jsonb),
    'crew', coalesce((select jsonb_agg(p.name order by p.name) from people p where p.active), '[]'::jsonb)
  );
end;
$$;
revoke execute on function public.sales_desk() from public, anon;
grant execute on function public.sales_desk() to authenticated, service_role;

-- ---------------------------------------------------------------- the module

-- Owner only, next to Command in the Office hub. config.built marks the first run.
insert into public.modules (key, label, enabled, roles, sort, config)
values ('salesdesk', 'Sales desk', true, '{owner}', 9, '{"group":"Office","built":"0039"}')
on conflict (key) do nothing;
