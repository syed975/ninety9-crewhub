-- 0042_agents_center.sql — Agents center: every Ninety9 agent under Sales desk → Agents, not only sales.
--
-- Zuhayr 12/11: "create any agents need under this communication center section". The Sales
-- desk (0039) is that center. This adds:
--   * sales_agents.kind 'ops' and 'build' (Chief of Staff, Systems Manager … / BRAIN 3, CrewHub
--     App Builder …). They get a command box and a Status check, no Outreach button.
--   * The agents that read `to:` handoffs in the brain, seeded with the exact names they use
--     (brain Roles.md, Roles/*.md, 00 Ops Hub.md "Chat names", Handoffs/ `to:`). Not running
--     there (Graphic Design, Business Admin, Content, Client Ops) are not seeded.
--   * cc_agent_broadcast(): "Tell everyone". One agent_commands row per active agent (same body,
--     kind 'command'), so brain-sync writes one handoff note per agent like any other command.
--   cc_sales_agent_save() is replaced only to accept the new kinds. Same owner-only rules as 0039:
--   partner never (not even with partner_money), crew and anon never.
--
-- Safe to run twice. Staging first; supabase/tests/rls.sql must print RLS OK.

-- ---------------------------------------------------------------- kinds

alter table public.sales_agents drop constraint if exists sales_agents_kind_check;
alter table public.sales_agents add constraint sales_agents_kind_check
  check (kind in ('sales', 'research', 'desk', 'ops', 'build'));

-- ---------------------------------------------------------------- the agents (12/11)

-- Names exactly as in handoff `to:` / role cards. No Owner chat match: these don't own leads.
insert into public.sales_agents (name, kind, channel, owner_chat_match, sort) values
  ('Network Miner',       'research', 'Warm intros',             '{}', 55),
  ('Chief of Staff',      'ops',      'Main brain, Claude board', '{}', 70),
  ('Systems Manager',     'ops',      'System map, usage',        '{}', 80),
  ('Contracts',           'ops',      'Contracts',                '{}', 90),
  ('Slack Manager',       'ops',      'Slack',                    '{}', 100),
  ('BRAIN 2',             'ops',      'Claude board',             '{}', 110),
  ('Inbound Builder',     'build',    'Website, Google profile',  '{}', 120),
  ('BRAIN 3',             'build',    'Design',                   '{}', 130),
  ('CrewHub App Builder', 'build',    'Slate app',                '{}', 140)
on conflict (name) do nothing;

-- ---------------------------------------------------------------- agent save (new kinds)

create or replace function public.cc_sales_agent_save(id uuid, name text, kind text, channel text, match text[], active boolean default true, sort int default 100)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  nid uuid;
  m text[] := array(select left(trim(x), 60) from unnest(coalesce(match, '{}')) x where trim(x) <> '' limit 10);
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  if coalesce(trim(name), '') !~ '^[A-Za-z0-9][A-Za-z0-9 .&''-]{0,59}$' then raise exception 'BAD_NAME' using errcode = 'P0001'; end if;
  if kind not in ('sales', 'research', 'desk', 'ops', 'build') then raise exception 'BAD_KIND' using errcode = 'P0001'; end if;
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

-- ---------------------------------------------------------------- Tell everyone

-- One command to every active agent (or only the active ones in `agents`, the list the confirm
-- sheet showed). One row per agent, same body. Returns how many agents got it.
create or replace function public.cc_agent_broadcast(body text, agents uuid[] default null, urgent boolean default false)
returns int
language plpgsql security definer set search_path = public as $$
declare
  n int;
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  if coalesce(trim(cc_agent_broadcast.body), '') = '' then raise exception 'EMPTY' using errcode = 'P0001'; end if;
  if length(trim(cc_agent_broadcast.body)) > 2000 then raise exception 'TOO_LONG' using errcode = 'P0001'; end if;
  insert into agent_commands (agent_id, kind, body, urgent)
  select a.id, 'command', trim(cc_agent_broadcast.body), coalesce(cc_agent_broadcast.urgent, false)
    from sales_agents a
   where a.active and (cc_agent_broadcast.agents is null or a.id = any (cc_agent_broadcast.agents));
  get diagnostics n = row_count;
  if n = 0 then raise exception 'NO_AGENT' using errcode = 'P0001'; end if;
  perform public.sales_desk_kick();
  return n;
end;
$$;

revoke execute on function public.cc_sales_agent_save(uuid, text, text, text, text[], boolean, int),
  public.cc_agent_broadcast(text, uuid[], boolean) from public, anon;
grant execute on function public.cc_sales_agent_save(uuid, text, text, text, text[], boolean, int),
  public.cc_agent_broadcast(text, uuid[], boolean) to authenticated, service_role;
