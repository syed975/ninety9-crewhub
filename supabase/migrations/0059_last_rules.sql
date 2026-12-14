-- 0059_last_rules.sql — F43: the last rule-based duties move into Slate (brain
-- "Systems/CrewHub App/AI-to-code audit.md" S6, S8), research numbers, and each agent's queue.
--
--   S6 Stage from tags   Agents end a Leads Notes line with a fixed tag: [REPLIED], [INTERESTED],
--                        [CALL OWED], [CALL BOOKED], [PROPOSAL SENT], [AGREED], [NO REPLY], [LOST]
--                        (any case, anywhere in Notes; the last one in the text wins). The heat
--                        Stage (0-12, the Leads "Stage" description) is computed here from Status,
--                        Deal stage, that tag and the contacted / FOLLOW-UP evidence. Job
--                        "Stage from tags" (OFF by default until agents tag) queues a Stage write
--                        only for a lead with at least one tag whose Stage would change, never
--                        lower (except to 0 for Lost, or 9 → 8 for a missed call), once per lead +
--                        from + to. The 5-minute sync writes it (live project only) only if the
--                        Lead still shows the Stage we read, checked in the mirror AND on the page,
--                        3 tries, errors shown in Autopilot: the same path as F38's Pay status.
--                        The switch lives in a new autopilot_switches table (no key list, so later
--                        jobs add a row, not a constraint change: re-running 0056 must still pass).
--   S8 Brain-free Command channel_rows(): Command's Channels card (leads, replies, quotes,
--                        bookings, $ quoted / booked, spend by Source, today) from leads_mirror +
--                        deal_stage_log + agent lead reports. dash_inputs.json stays only for what
--                        Slate can't compute (hours saved, Claude's board) and for channels until
--                        the Leads sync has run once.
--   Research             research_stats(): leads added per agent per day (14 days), by niche and
--                        by source with how many reached Contacted / Replied / Quoted / Booked,
--                        cost per booked lead (Lead cost; owner only), best niche this month and
--                        dead niches (30+ leads, 0 replies). Owner; partner without money; crew
--                        and anon never. Module row "research" (owner + partner, Office).
--   Agent queue          agent_queues() (owner, Agents cards) and agent_queues_export() (server,
--                        brain-sync → .tools/state/agent-queues.json, prod only): per agent its
--                        queued Slate commands, its due follow-ups (F38 S4) and the pipeline cards
--                        where it has the next move (F39). No money in either.
--
-- leads_mirror gets Industry, Lead cost, the page's created time and note_tags (every tag in the
-- full Notes, in order, so a long Notes field cut at 4000 characters doesn't lose the last tag).
-- New tables (owner read only, server writes): autopilot_switches, stage_writes.
-- Safe to run twice. Staging first; supabase/tests/rls.sql must print RLS OK.

-- ---------------------------------------------------------------- leads_mirror columns

alter table public.leads_mirror add column if not exists industry text check (industry is null or length(industry) <= 100);
alter table public.leads_mirror add column if not exists lead_cost numeric;
alter table public.leads_mirror add column if not exists notion_created_at timestamptz;
alter table public.leads_mirror add column if not exists note_tags text check (note_tags is null or length(note_tags) <= 400);

-- ---------------------------------------------------------------- Autopilot switches (no key list)

create table if not exists public.autopilot_switches (
  key         text primary key check (key ~ '^[a-z][a-z0-9_]{2,39}$'),
  enabled     boolean not null default false,
  last_run_at timestamptz,
  last_result text check (last_result is null or length(last_result) <= 300),
  updated_at  timestamptz not null default now()
);
insert into public.autopilot_switches (key, enabled) values ('stage_from_tags', false) on conflict (key) do nothing;

-- Notion writes for S6. once_key: stage:<lead>:<from>><to>.
create table if not exists public.stage_writes (
  id           uuid primary key default gen_random_uuid(),
  lead_id      text not null check (length(lead_id) between 1 and 64),
  business     text check (business is null or length(business) <= 200),
  from_stage   numeric,                              -- what the Lead must still show
  to_stage     int not null check (to_stage between 0 and 12),
  tag          text not null check (length(tag) between 1 and 20),
  once_key     text not null unique check (length(once_key) between 1 and 160),
  created_at   timestamptz not null default now(),
  notion_at    timestamptz,
  notion_error text,
  notion_tries int not null default 0,
  skipped      text check (skipped is null or length(skipped) <= 120)
);
create index if not exists stage_writes_open_idx on public.stage_writes (created_at) where notion_at is null and skipped is null;

do $$
declare t text;
begin
  foreach t in array array['autopilot_switches', 'stage_writes'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
    execute format('drop policy if exists %I on public.%I', t || '_owner_read', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_owner())', t || '_owner_read', t);
  end loop;
end $$;

drop trigger if exists audit_autopilot_switches on public.autopilot_switches;
create trigger audit_autopilot_switches after update of enabled on public.autopilot_switches
  for each row execute function public.audit_row();

create or replace function public.ap2_on(k text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select enabled from autopilot_switches where key = k), false);
$$;

create or replace function public.ap2_ran(k text, result text) returns void
language sql security definer set search_path = public as $$
  update autopilot_switches set last_run_at = now(), last_result = left(result, 300) where key = k;
$$;

create or replace function public.cc_switch_set(k text, enabled boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  update autopilot_switches s set enabled = coalesce(cc_switch_set.enabled, false), updated_at = now() where s.key = k;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
end;
$$;

revoke execute on function public.ap2_on(text) from public, anon;
grant execute on function public.ap2_on(text) to authenticated, service_role;
revoke execute on function public.ap2_ran(text, text) from public, anon, authenticated;
grant execute on function public.ap2_ran(text, text) to service_role;
revoke execute on function public.cc_switch_set(text, boolean) from public, anon;
grant execute on function public.cc_switch_set(text, boolean) to authenticated, service_role;

-- ---------------------------------------------------------------- S6 tags → Stage (pure helpers)

-- The tag list. Keep in step with TAGS in supabase/functions/_shared/stage_tags_text.ts.
-- The last tag in the text (by position), upper case with single spaces, or null.
create or replace function public.lead_last_tag(t text) returns text
language sql immutable as $$
  select upper(regexp_replace(x.m[1], '\s+', ' ', 'g'))
    from regexp_matches(coalesce(t, ''),
           '\[\s*(replied|interested|call\s+owed|call\s+booked|proposal\s+sent|agreed|no\s+reply|lost)\s*\]', 'gi')
         with ordinality as x(m, i)
   order by x.i desc
   limit 1;
$$;

-- Heat for one tag (the Leads Stage description). LOST → 0, NO REPLY → 5 (followed up, no reply).
create or replace function public.lead_tag_stage(tag text) returns int
language sql immutable as $$
  select case tag when 'REPLIED' then 6 when 'INTERESTED' then 7 when 'CALL OWED' then 8 when 'CALL BOOKED' then 9
                  when 'PROPOSAL SENT' then 10 when 'AGREED' then 11 when 'NO REPLY' then 5 when 'LOST' then 0 end;
$$;

-- The Stage from the evidence: the highest stage any of it shows.
--   Lost (Status, Deal stage or the last tag) → 0, unless paid work (Status Won, Deal stage
--   Delivered / Closed-out) → 12.
--   Status: New 1, Contacted 4, Meeting booked 9 (4 when the last tag is CALL OWED: the call
--   was missed), Proposal sent 10.
--   Deal stage (Deal Desk): Warm 7, Quoted 10, Yes / Approved / Signed / Deposit / Booked 11.
--   The last tag (above). Contacted (in the mirror since contacted_at) 4; "FOLLOW-UP" in Notes 5.
create or replace function public.lead_stage_calc(status text, deal_stage text, tag text, notes text, contacted boolean) returns int
language sql immutable as $$
  select case
    when status = 'Won' or deal_stage in ('Delivered', 'Closed-out') then 12
    when status = 'Lost' or deal_stage = 'Lost' or tag = 'LOST' then 0
    else greatest(
      -- A CALL OWED tag after the meeting was booked = the call was missed: Meeting booked no longer counts.
      case status when 'New' then 1 when 'Contacted' then 4 when 'Proposal sent' then 10
                  when 'Meeting booked' then case when tag = 'CALL OWED' then 4 else 9 end else 0 end,
      case when deal_stage = 'Warm' then 7 when deal_stage = 'Quoted' then 10
           when deal_stage in ('Yes', 'Approved', 'Signed', 'Deposit', 'Booked') then 11 else 0 end,
      coalesce(public.lead_tag_stage(tag), 0),
      case when coalesce(contacted, false) then 4 else 0 end,
      case when coalesce(contacted, false) and coalesce(notes, '') ~ 'FOLLOW-UP' then 5 else 0 end)
  end;
$$;

-- The Stage to write, or null to leave it: only up, except down to 0 (Lost) or 9 → 8 (a booked
-- call that was missed: the last tag is CALL OWED again). Same rule as the Lead stage keeper.
create or replace function public.lead_stage_next(cur numeric, calc int) returns int
language sql immutable as $$
  select case
    when calc is null then null
    when cur is null then calc
    when calc > cur then calc
    when calc = 0 and cur <> 0 then 0
    when cur = 9 and calc = 8 then 8
  end;
$$;

revoke execute on function public.lead_last_tag(text), public.lead_tag_stage(text), public.lead_stage_calc(text, text, text, text, boolean),
  public.lead_stage_next(numeric, int) from public, anon;
grant execute on function public.lead_last_tag(text), public.lead_tag_stage(text), public.lead_stage_calc(text, text, text, text, boolean),
  public.lead_stage_next(numeric, int) to authenticated, service_role;

-- ---------------------------------------------------------------- S6 queue and writes (server)

-- Leads with a tag whose Stage should change now. Pure read of the mirror. Server only.
create or replace function public.lead_stage_due()
returns table (lead_id text, business text, cur numeric, calc int, tag text)
language sql stable security definer set search_path = public as $$
  select l.notion_id, l.business, l.stage, c.calc, t.tag
    from leads_mirror l,
         lateral (select public.lead_last_tag(coalesce(l.note_tags, l.notes)) as tag) t,
         lateral (select public.lead_stage_calc(l.status, l.deal_stage, t.tag, l.notes, true) as calc) c
   where t.tag is not null
     and public.lead_stage_next(l.stage, c.calc) is not null
     and public.lead_stage_next(l.stage, c.calc) is distinct from l.stage;
$$;

-- Queue the writes (once per lead + from + to). null when the job is off, else how many are new.
create or replace function public.stage_tags_queue() returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not public.ap2_on('stage_from_tags') then return null; end if;
  insert into stage_writes (lead_id, business, from_stage, to_stage, tag, once_key)
  select d.lead_id, left(d.business, 200), d.cur, public.lead_stage_next(d.cur, d.calc), d.tag,
         left('stage:' || d.lead_id || ':' || coalesce(d.cur::text, '-') || '>' || public.lead_stage_next(d.cur, d.calc), 160)
    from public.lead_stage_due() d
  on conflict (once_key) do nothing;
  get diagnostics n = row_count;
  return n;
end;
$$;

-- The writes to make now. One whose Lead no longer shows the Stage we read is set aside first.
create or replace function public.stage_writes_to_write()
returns table (id uuid, lead_id text, business text, from_stage numeric, to_stage int, tag text)
language plpgsql security definer set search_path = public as $$
begin
  update stage_writes w set skipped = 'Changed in Notion'
   where w.notion_at is null and w.skipped is null
     and not exists (select 1 from leads_mirror l where l.notion_id = w.lead_id and l.stage is not distinct from w.from_stage);
  return query
    select w.id, w.lead_id, w.business, w.from_stage, w.to_stage, w.tag
      from stage_writes w
     where w.notion_at is null and w.skipped is null and w.notion_tries < 3
     order by w.created_at
     limit 30;
end;
$$;

-- After the Notion write: error → try again (3 max); skipped → the page itself had moved on;
-- done → the mirror shows the new Stage at once.
create or replace function public.stage_write_done(id uuid, error text default null, skipped text default null)
returns void
language plpgsql security definer set search_path = public as $$
declare w stage_writes%rowtype;
begin
  select * into w from stage_writes x where x.id = stage_write_done.id;
  if not found then return; end if;
  if error is not null then
    update stage_writes x set notion_tries = x.notion_tries + 1, notion_error = left(error, 300) where x.id = w.id;
  elsif skipped is not null then
    update stage_writes x set skipped = left(stage_write_done.skipped, 120) where x.id = w.id;
  else
    update stage_writes x set notion_at = now(), notion_error = null where x.id = w.id;
    update leads_mirror l set stage = w.to_stage where l.notion_id = w.lead_id;
  end if;
end;
$$;

revoke execute on function public.lead_stage_due(), public.stage_tags_queue(), public.stage_writes_to_write(),
  public.stage_write_done(uuid, text, text) from public, anon, authenticated;
grant execute on function public.lead_stage_due(), public.stage_tags_queue(), public.stage_writes_to_write(),
  public.stage_write_done(uuid, text, text) to service_role;

-- Autopilot → Stage from tags: the switch, last run, how many would change now, the last writes.
-- Owner only.
create or replace function public.stage_tags_page()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare s autopilot_switches%rowtype;
begin
  if not public.is_owner() then return null; end if;
  select * into s from autopilot_switches where key = 'stage_from_tags';
  return jsonb_build_object(
    'on', coalesce(s.enabled, false), 'last_run_at', s.last_run_at, 'last_result', s.last_result,
    'tagged', (select count(*) from leads_mirror l where public.lead_last_tag(coalesce(l.note_tags, l.notes)) is not null),
    'due', (select count(*) from public.lead_stage_due()),
    'writes', coalesce((select jsonb_agg(jsonb_build_object('id', w.id, 'lead_id', w.lead_id, 'business', w.business,
                 'from', w.from_stage, 'to', w.to_stage, 'tag', w.tag, 'created_at', w.created_at, 'notion_at', w.notion_at,
                 'error', w.notion_error, 'tries', w.notion_tries, 'skipped', w.skipped) order by w.created_at desc)
               from (select * from stage_writes order by created_at desc limit 20) w), '[]'::jsonb));
end;
$$;
revoke execute on function public.stage_tags_page() from public, anon;
grant execute on function public.stage_tags_page() to authenticated, service_role;

-- ---------------------------------------------------------------- S8 channels from Slate

-- Command's Channels card, today (Central), by Source:
--   leads     leads that came into the mirror today (contacted) + agent lead reports today
--             that aren't in the mirror (the report's data.source or data.lane)
--   replies   leads edited today whose last tag is a reply (REPLIED ... AGREED)
--   quotes    leads that entered Deal stage Quoted today (deal_stage_log), $ = their Job value
--   bookings  leads that entered Deposit or Booked today, $ = their Job value
--   spend     Lead cost of today's leads
-- owner = the agent most of that source's leads came from. null for anyone but Zuhayr, and
-- before the Leads sync has run once (Command keeps the brain's numbers until then).
create or replace function public.channel_rows()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  d0 date := public.central_today();
  t0 timestamptz := (public.central_today()::timestamp at time zone 'America/Chicago');
begin
  if not public.is_owner() then return null; end if;
  if (select last_synced from sync_state where source = 'notion_leads') is null then return null; end if;
  return (
    with m as (
      select m.notion_id, coalesce(nullif(trim(m.source), ''), 'Unknown') as src, m.job_value, m.lead_cost, m.contacted_at, m.edited_at,
             public.lead_last_tag(coalesce(m.note_tags, m.notes)) as tag, a.name as agent
        from leads_mirror m
        left join lateral (select x.name from sales_agents x where x.active and coalesce(trim(m.owner_chat), '') <> ''
                             and exists (select 1 from unnest(x.owner_chat_match) k where trim(k) <> '' and position(lower(trim(k)) in lower(m.owner_chat)) > 0)
                            order by x.sort, x.name limit 1) a on true
    ),
    ev as (
      select src, 'lead' as k, agent, 0::numeric as v, lead_cost as cost from m where contacted_at >= t0
      union all
      select coalesce(nullif(trim(r.data ->> 'source'), ''), nullif(trim(r.data ->> 'lane'), ''), 'Unknown'), 'lead', a.name, 0, null
        from agent_reports r join sales_agents a on a.id = r.agent_id
       where r.kind = 'lead' and r.at >= t0
         and (r.notion_id is null or not exists (select 1 from leads_mirror x where public.pl_nid(x.notion_id) = r.notion_id))
      union all
      select src, 'reply', agent, 0, null from m
       where edited_at >= t0 and tag in ('REPLIED', 'INTERESTED', 'CALL OWED', 'CALL BOOKED', 'PROPOSAL SENT', 'AGREED')
      union all
      select m.src, 'quote', m.agent, coalesce(m.job_value, 0), null from m
       where exists (select 1 from deal_stage_log g where g.lead_id = m.notion_id and g.stage = 'Quoted' and g.at >= t0)
      union all
      select m.src, 'booking', m.agent, coalesce(m.job_value, 0), null from m
       where exists (select 1 from deal_stage_log g where g.lead_id = m.notion_id and g.stage in ('Deposit', 'Booked') and g.at >= t0)
    ),
    rows as (
      select e.src as channel,
             (select e2.agent from ev e2 where e2.src = e.src and e2.agent is not null group by e2.agent order by count(*) desc, e2.agent limit 1) as owner,
             count(*) filter (where k = 'lead') as leads, count(*) filter (where k = 'quote') as quotes,
             count(*) filter (where k = 'reply') as replies, count(*) filter (where k = 'booking') as bookings,
             coalesce(sum(v) filter (where k = 'quote'), 0) as quoted, coalesce(sum(v) filter (where k = 'booking'), 0) as booked,
             coalesce(sum(cost) filter (where k = 'lead'), 0) as spend
        from ev e group by e.src
    )
    select jsonb_build_object('day', d0, 'src', 'slate',
             'booked', coalesce((select sum(booked) from rows), 0), 'bookings', coalesce((select sum(bookings) from rows), 0),
             'rows', coalesce((select jsonb_agg(jsonb_build_object('channel', r.channel, 'owner', r.owner, 'leads', r.leads, 'quotes', r.quotes,
                        'replies', r.replies, 'bookings', r.bookings, 'quoted', r.quoted, 'booked', r.booked, 'spend', r.spend)
                        order by r.booked desc, r.bookings desc, r.leads desc, r.channel)
                        from (select * from rows order by booked desc, bookings desc, leads desc, channel limit 30) r), '[]'::jsonb)));
end;
$$;
revoke execute on function public.channel_rows() from public, anon;
grant execute on function public.channel_rows() to authenticated, service_role;

-- ---------------------------------------------------------------- Research numbers

-- Sales desk → Research (and the Research screen for Huzaifa). Owner; partner without money (no
-- Lead cost, no cost per booked lead); null for crew and unlinked logins. days: the window for
-- the niche / source tables and dead niches (7-365, default 90). A lead is counted once: an
-- agent's lead report (data.niche, data.source / data.lane, its first report = when it was
-- added) joined to the mirror by Notion id; the mirror's Industry / Source win when set.
--   contacted  in the mirror (Notion keeps stage 4+, live deals and warm leads there)
--   replied    a reply tag, Stage 6+, Meeting booked / Proposal sent / Won, or any Deal stage
--   quoted     Deal stage Quoted or later, Proposal sent / Won, a PROPOSAL SENT / AGREED tag
--   booked     Deal stage Deposit / Booked / Delivered / Closed-out, or Won
create or replace function public.research_stats(days int default 90)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_money boolean := public.is_owner();
  v_days int := least(365, greatest(7, coalesce(days, 90)));
  v_d0 date := public.central_today();
  v_since timestamptz := now() - make_interval(days => least(365, greatest(7, coalesce(days, 90))));
  v_m0 timestamptz := (date_trunc('month', public.central_today())::timestamp at time zone 'America/Chicago');
  v_out jsonb;
begin
  if not (public.is_owner() or public.is_partner()) then return null; end if;

  with rep as (  -- each lead's first report (or each report without a Notion id)
    select distinct on (coalesce(r.notion_id, 'r:' || r.id)) coalesce(r.notion_id, 'r:' || r.id) as k, r.at, a.name as agent,
           nullif(trim(r.data ->> 'niche'), '') as niche,
           coalesce(nullif(trim(r.data ->> 'source'), ''), nullif(trim(r.data ->> 'lane'), '')) as source
      from agent_reports r join sales_agents a on a.id = r.agent_id
     where r.kind = 'lead' and r.at >= v_since - interval '365 days'
     order by coalesce(r.notion_id, 'r:' || r.id), r.at
  ),
  mir as (
    select public.pl_nid(m.notion_id) as k, coalesce(m.notion_created_at, m.contacted_at, m.edited_at) as at,
           nullif(trim(m.industry), '') as niche, nullif(trim(m.source), '') as source, m.lead_cost, m.status, m.deal_stage, m.stage,
           public.lead_last_tag(coalesce(m.note_tags, m.notes)) as tag,
           exists (select 1 from deal_stage_log g where g.lead_id = m.notion_id and g.stage = 'Quoted') as was_quoted
      from leads_mirror m
  ),
  rs_u as materialized (
    select coalesce(r.k, x.k) as k, coalesce(r.at, x.at) as at, r.agent, coalesce(x.niche, r.niche) as niche, coalesce(x.source, r.source) as source,
         x.lead_cost as cost, x.k is not null as contacted,
         x.k is not null and (x.tag in ('REPLIED', 'INTERESTED', 'CALL OWED', 'CALL BOOKED', 'PROPOSAL SENT', 'AGREED')
                              or coalesce(x.stage, 0) >= 6 or x.status in ('Meeting booked', 'Proposal sent', 'Won') or x.deal_stage is not null) as replied,
         x.k is not null and (x.deal_stage in ('Quoted', 'Yes', 'Approved', 'Signed', 'Deposit', 'Booked', 'Delivered', 'Closed-out')
                              or x.status in ('Proposal sent', 'Won') or x.tag in ('PROPOSAL SENT', 'AGREED') or x.was_quoted) as quoted,
         x.k is not null and (x.deal_stage in ('Deposit', 'Booked', 'Delivered', 'Closed-out') or x.status = 'Won') as booked
      from rep r full join mir x on x.k = r.k
  ),
  w as (select * from rs_u where at >= v_since),
  grp as (  -- one row per niche and per source in the window
    select 'niche' as dim, lower(coalesce(niche, 'unknown')) as gk, min(coalesce(niche, 'Unknown')) as name,
           count(*) as leads, count(*) filter (where contacted) as contacted, count(*) filter (where replied) as replied,
           count(*) filter (where quoted) as quoted, count(*) filter (where booked) as booked, sum(cost) as cost
      from w group by 2
    union all
    select 'source', lower(coalesce(source, 'unknown')), min(coalesce(source, 'Unknown')),
           count(*), count(*) filter (where contacted), count(*) filter (where replied),
           count(*) filter (where quoted), count(*) filter (where booked), sum(cost)
      from w group by 2
  ),
  mon as (  -- this month, by niche (for "best niche")
    select min(coalesce(niche, 'Unknown')) as name, count(*) as leads, count(*) filter (where replied) as replied,
           count(*) filter (where booked) as booked
      from rs_u where at >= v_m0 and niche is not null group by lower(niche)
  ),
  best as (
    select * from mon where booked > 0 or (leads >= 5 and replied > 0)
     order by booked desc, (replied::numeric / leads) desc, leads desc, name limit 1
  ),
  dead as (select * from grp where dim = 'niche' and gk <> 'unknown' and leads >= 30 and replied = 0 order by leads desc, name),
  per_day as (  -- leads each agent added per Central day, last 14 days
    select a.name as agent, (r.at at time zone 'America/Chicago')::date as d, count(distinct coalesce(r.notion_id, r.id::text)) as n
      from agent_reports r join sales_agents a on a.id = r.agent_id
     where r.kind = 'lead' and r.at >= ((v_d0 - 13)::timestamp at time zone 'America/Chicago')
     group by 1, 2
  )
  select jsonb_build_object(
    'money', v_money, 'days', v_days, 'today', v_d0,
    'totals', (select jsonb_build_object('leads', count(*), 'contacted', count(*) filter (where contacted),
                 'replied', count(*) filter (where replied), 'quoted', count(*) filter (where quoted), 'booked', count(*) filter (where booked),
                 'cost', case when v_money then sum(cost) end) from w),
    'per_day', jsonb_build_object(
      'days', (select jsonb_agg(v_d0 - 13 + i order by i) from generate_series(0, 13) i),
      'agents', coalesce((select jsonb_agg(jsonb_build_object('agent', p.agent, 'total', p.total, 'counts', p.counts) order by p.total desc, p.agent)
                  from (select x.agent, sum(x.n) as total,
                               (select jsonb_agg(coalesce((select y.n from per_day y where y.agent = x.agent and y.d = v_d0 - 13 + i), 0) order by i)
                                  from generate_series(0, 13) i) as counts
                          from per_day x group by x.agent) p), '[]'::jsonb)),
    'niches', coalesce((select jsonb_agg(jsonb_build_object('name', g.name, 'leads', g.leads, 'contacted', g.contacted, 'replied', g.replied,
                 'quoted', g.quoted, 'booked', g.booked,
                 'cost', case when v_money then g.cost end,
                 'per_booked', case when v_money and g.booked > 0 and g.cost is not null then round(g.cost / g.booked) end)
                 order by g.leads desc, g.name)
               from (select * from grp where dim = 'niche' order by leads desc, name limit 30) g), '[]'::jsonb),
    'sources', coalesce((select jsonb_agg(jsonb_build_object('name', g.name, 'leads', g.leads, 'contacted', g.contacted, 'replied', g.replied,
                 'quoted', g.quoted, 'booked', g.booked,
                 'cost', case when v_money then g.cost end,
                 'per_booked', case when v_money and g.booked > 0 and g.cost is not null then round(g.cost / g.booked) end)
                 order by g.leads desc, g.name)
               from (select * from grp where dim = 'source' order by leads desc, name limit 30) g), '[]'::jsonb),
    'best', (select jsonb_build_object('name', b.name, 'leads', b.leads, 'replied', b.replied, 'booked', b.booked) from best b),
    'best_line', coalesce((select 'Best niche this month: ' || b.name || '. '
                  || case when b.booked > 0 then b.booked || ' booked from ' || b.leads || case when b.leads = 1 then ' lead.' else ' leads.' end
                          else b.replied || case when b.replied = 1 then ' reply' else ' replies' end || ' from ' || b.leads || ' leads, none booked yet.' end
                  from best b), 'Best niche this month: not clear yet. No niche has a booking, or 5+ leads with a reply.'),
    'dead', coalesce((select jsonb_agg(jsonb_build_object('name', d.name, 'leads', d.leads)) from dead d), '[]'::jsonb),
    'dead_line', coalesce('Dead niches: ' || (select string_agg(d.name || ' (' || d.leads || ' leads, 0 replies)', ', ' order by d.leads desc, d.name) from dead d) || '.',
                          'Dead niches: none. A niche shows here at 30+ leads with no reply.')
  ) into v_out from (select 1) one;
  return v_out;
end;
$$;
revoke execute on function public.research_stats(int) from public, anon;
grant execute on function public.research_stats(int) to authenticated, service_role;

-- ---------------------------------------------------------------- agent work queue

-- Per active agent (by name): Slate commands not done yet (queued, or in the brain waiting for
-- it), its follow-ups due (F38 S4; empty when that job is off) and the pipeline cards where it
-- has the next move (F39). No amounts: pipeline lines use the money-free wording and drop a
-- money reason. Server only; the two wrappers below are the ways in.
create or replace function public.agq_build()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  fu_on boolean := public.ap_on('followup_list');
begin
  return (
    with pr as materialized (select * from public.pipeline_rows(null) p where p.who_kind = 'agent' and p.agent_id is not null),
    fu as materialized (select * from public.followups_due() f where fu_on and f.agent_id is not null)
    select coalesce(jsonb_object_agg(a.name, jsonb_build_object(
      'agent_id', a.id,
      'commands', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'kind', c.kind, 'body', left(c.body, 400), 'urgent', c.urgent,
                     'status', c.status, 'created_at', c.created_at, 'handoff', c.handoff_path, 'lead', l.business, 'lead_url', l.url)
                     order by c.urgent desc, c.created_at)
                   from (select * from agent_commands x where x.agent_id = a.id and x.status in ('queued', 'exported')
                          order by x.urgent desc, x.created_at limit 20) c
                   left join leads_mirror l on l.notion_id = c.lead_notion_id), '[]'::jsonb),
      'followups', coalesce((select jsonb_agg(jsonb_build_object('lead_id', f.lead_id, 'business', f.business, 'follow_up', f.follow_up,
                     'days_late', f.days_late, 'status', f.status, 'deal_stage', f.deal_stage, 'next_move', f.next_move, 'url', f.url)
                     order by f.follow_up, f.business)
                   from (select * from fu where fu.agent_id = a.id order by fu.follow_up, fu.business limit 30) f), '[]'::jsonb),
      'pipeline', coalesce((select jsonb_agg(jsonb_build_object('key', p.key, 'lead_id', p.lead_id, 'client', p.client, 'stage', p.stage,
                     'stage_name', public.pl_stage_name(p.stage), 'what', p.what_nm, 'stuck', case when p.money_why then null else p.stuck end,
                     'since', p.since, 'url', p.url, 'niche', p.niche, 'source', p.source)
                     order by case when p.money_why then 0 else p.score end desc, p.since nulls last, p.key)
                   from (select * from pr where pr.agent_id = a.id order by pr.score desc, pr.since nulls last limit 30) p), '[]'::jsonb))
      order by a.sort, a.name), '{}'::jsonb)
      from sales_agents a where a.active);
end;
$$;

-- Agents cards (Sales desk). Owner only.
create or replace function public.agent_queues()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_owner() then return null; end if;
  return public.agq_build();
end;
$$;

-- brain-sync (Management API / service role) → .tools/state/agent-queues.json, prod only.
create or replace function public.agent_queues_export()
returns jsonb
language sql stable security definer set search_path = public as $$
  select public.agq_build();
$$;

revoke execute on function public.agq_build(), public.agent_queues_export() from public, anon, authenticated;
grant execute on function public.agq_build(), public.agent_queues_export() to service_role;
revoke execute on function public.agent_queues() from public, anon;
grant execute on function public.agent_queues() to authenticated, service_role;

-- ---------------------------------------------------------------- module row

insert into public.modules (key, label, enabled, roles, sort, config)
values ('research', 'Research', true, '{owner,partner}', 10, '{"group":"Office","built":"0059"}')
on conflict (key) do nothing;
