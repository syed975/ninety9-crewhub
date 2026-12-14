-- 0072_lead_cleanup.sql — F61: clean the pipeline data (Zuhayr 12/13 10:40 PM: "0 Research · 756 Contact
-- (629 stuck) · 28 Quoted · 20 Booked (3 stuck). Can we clean up this data").
--
--   1. Lead cleanup (Edge Function lead-cleanup, rules in _shared/lead_cleanup.ts), owner only:
--        stale       contacted, no sign of a reply / quote / deal / warm / referral, no follow-up date
--                    ahead, last touch over 30 days ago (Central) → Notion Status Lost, Notes
--                    "[LOST] No reply 30+ days (Slate cleanup <date>)".
--        duplicates  same business name (normalized), email, phone or business email domain → the
--                    oldest page keeps everything (Notes + missing Email / Phone / Contact), the others
--                    get Status Lost and "[LOST] Duplicate of <keeper> <url>". Groups where a newer page
--                    has its own reply or deal, or only a domain matches, go to a list for Zuhayr.
--      Never deletes a page, never adds a select option, never touches William Matheny, Mahnoor Khan,
--      Wood Sanchez / Nida Wood. Dry run first (counts + full lists); the real run logs every change
--      in lead_cleanup_log (status before / after, the text added) so it can be reviewed or undone.
--        * lead_cleanup_start(dry): Remote → Clean leads (asks first with the dry-run counts).
--        * lead_cleanup_nightly(): pg_cron 3:20 AM Central, only when the Autopilot switch
--          "Lead cleanup (nightly)" (autopilot_switches lead_cleanup) is on. Default OFF.
--   2. Pipeline counts that mean something (pipeline_rows):
--        * Stuck: follow-up date passed, or quiet 7+ days after a reply / quote / yes, or deposit /
--          balance overdue (and the crew / edit reasons from 0057). A cold contacted lead is never stuck.
--        * Research: leads researched in Notion and never messaged (new table lead_research, filled by
--          the leads sync; they stay out of leads_mirror, which everything reads as "contacted").
--        * Lost leads stay off the board (as before) and count in Stats only.
--   3. Stats (st_deals) follows: a lead the cleanup marked Lost still counts as contacted + lost after
--      it leaves the mirror; research leads count as researched. "Lost reason" reads "No reply 30+ days"
--      and "Duplicate" (st_lost_reason).
--
-- New tables (owner read only, server writes): lead_research, lead_cleanup_runs, lead_cleanup_log.
-- Safe to run twice. Staging first; supabase/tests/rls.sql (section 72) must print RLS OK.

-- ---------------------------------------------------------------- 1. tables

-- Researched, never messaged (no contact details, no notes).
create table if not exists public.lead_research (
  notion_id         text primary key check (length(notion_id) between 1 and 64),
  business          text not null check (length(business) <= 200),
  industry          text check (industry is null or length(industry) <= 100),
  source            text check (source is null or length(source) <= 60),
  owner_chat        text check (owner_chat is null or length(owner_chat) <= 60),
  url               text check (url is null or length(url) <= 300),
  notion_created_at timestamptz,
  synced_at         timestamptz not null default now()
);
create index if not exists lead_research_synced_idx on public.lead_research (synced_at);

-- One row per cleanup run (dry or real). detail: counts and the lists.
create table if not exists public.lead_cleanup_runs (
  id         uuid primary key default gen_random_uuid(),
  dry        boolean not null default true,
  status     text not null default 'running' check (status in ('running', 'ok', 'error')),
  by_person  uuid references public.people (id) on delete set null,   -- null = the nightly job
  chain      int not null default 0 check (chain between 0 and 30),   -- continuations so far
  result     text check (result is null or length(result) <= 400),
  detail     jsonb,
  started_at timestamptz not null default now(),
  done_at    timestamptz
);
create index if not exists lead_cleanup_runs_started_idx on public.lead_cleanup_runs (started_at desc);

-- Every Notion change the cleanup made. kind: stale (marked Lost), duplicate (marked Lost),
-- merge (the keeper got the duplicate's Notes / fields). fields_added: property names only, never values.
create table if not exists public.lead_cleanup_log (
  id                uuid primary key default gen_random_uuid(),
  run_id            uuid references public.lead_cleanup_runs (id) on delete set null,
  notion_id         text not null check (length(notion_id) between 1 and 64),
  business          text check (business is null or length(business) <= 200),
  url               text check (url is null or length(url) <= 300),
  kind              text not null check (kind in ('stale', 'duplicate', 'merge')),
  keeper_id         text check (keeper_id is null or length(keeper_id) <= 64),
  before_status     text check (before_status is null or length(before_status) <= 40),
  after_status      text check (after_status is null or length(after_status) <= 40),
  notes_added       text not null default '' check (length(notes_added) <= 2000),
  fields_added      text[] not null default '{}',
  notion_created_at timestamptz,
  source            text check (source is null or length(source) <= 60),
  owner_chat        text check (owner_chat is null or length(owner_chat) <= 60),
  at                timestamptz not null default now(),
  undone_at         timestamptz
);
create index if not exists lead_cleanup_log_notion_idx on public.lead_cleanup_log (notion_id, kind) where undone_at is null;
create index if not exists lead_cleanup_log_at_idx on public.lead_cleanup_log (at desc);
-- A page is marked Lost by the cleanup once (until undone).
create unique index if not exists lead_cleanup_log_once on public.lead_cleanup_log (notion_id) where kind in ('stale', 'duplicate') and undone_at is null;

do $$
declare t text;
begin
  foreach t in array array['lead_research', 'lead_cleanup_runs', 'lead_cleanup_log'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
    -- Zuhayr reads; nobody writes from the app (the server writes with the service role).
    execute format('drop policy if exists %I on public.%I', t || '_owner_read', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_owner())', t || '_owner_read', t);
    execute format('drop policy if exists %I on public.%I', t || '_no_insert', t);
    execute format('create policy %I on public.%I as restrictive for insert to authenticated with check (false)', t || '_no_insert', t);
    execute format('drop policy if exists %I on public.%I', t || '_no_update', t);
    execute format('create policy %I on public.%I as restrictive for update to authenticated using (false) with check (false)', t || '_no_update', t);
    execute format('drop policy if exists %I on public.%I', t || '_no_delete', t);
    execute format('create policy %I on public.%I as restrictive for delete to authenticated using (false)', t || '_no_delete', t);
  end loop;
end $$;

-- The Autopilot switch, default OFF (no key list on this table, 0059).
insert into public.autopilot_switches (key, enabled) values ('lead_cleanup', false) on conflict (key) do nothing;

-- ---------------------------------------------------------------- 1b. start / done / nightly

-- Zuhayr: start a cleanup run (dry by default). One real run at a time; a dry run at most every
-- 30 seconds. Returns the run id; the result lands in lead_cleanup_runs (lead_cleanup_state()).
create or replace function public.lead_cleanup_start(dry boolean default true)
returns uuid
language plpgsql security definer set search_path = public, vault as $$
declare
  rid uuid;
  d boolean := coalesce(lead_cleanup_start.dry, true);
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtext('lead_cleanup_start'));
  -- A run that never reported back (function down) stops counting after an hour.
  update lead_cleanup_runs set status = 'error', done_at = now(), result = 'No answer from the server.'
   where status = 'running' and started_at < now() - interval '60 minutes';
  if not d and exists (select 1 from lead_cleanup_runs r where not r.dry and r.status = 'running') then
    raise exception 'RUNNING' using errcode = 'P0001';
  end if;
  if d and exists (select 1 from lead_cleanup_runs r where r.dry and r.started_at > now() - interval '30 seconds') then
    raise exception 'TOO_SOON' using errcode = 'P0001';
  end if;
  insert into lead_cleanup_runs (dry, by_person) values (d, public.my_person_id()) returning id into rid;
  if (select value from app_config where key = 'functions_url') is null
     or not exists (select 1 from vault.decrypted_secrets where name = 'crewhub_cron_secret') then
    update lead_cleanup_runs set status = 'error', done_at = now(), result = 'Server functions are not set up on this project.' where id = rid;
    return rid;
  end if;
  perform public.call_crewhub_function('lead-cleanup', '?run=' || rid);
  return rid;
end;
$$;
revoke execute on function public.lead_cleanup_start(boolean) from public, anon;
grant execute on function public.lead_cleanup_start(boolean) to authenticated;

-- Server: the function reports back. more = it ran out of time and should go on (up to 30 times).
create or replace function public.lead_cleanup_done(run uuid, ok boolean, result text, detail jsonb default null, more boolean default false)
returns void
language plpgsql security definer set search_path = public as $$
declare r lead_cleanup_runs%rowtype;
begin
  select * into r from lead_cleanup_runs where id = run for update;
  if not found or r.status <> 'running' then return; end if;
  -- Keep the lists of the first pass of a real run (later passes only add what they did).
  update lead_cleanup_runs
     set result = left(coalesce(lead_cleanup_done.result, ''), 400),
         detail = case when r.detail is null then lead_cleanup_done.detail
                       else r.detail || jsonb_build_object('passes', coalesce(r.detail -> 'passes', '[]'::jsonb) || jsonb_build_array(lead_cleanup_done.detail -> 'done')) end
   where id = run;
  if coalesce(more, false) and not r.dry and r.chain < 30 then
    update lead_cleanup_runs set chain = chain + 1 where id = run;
    perform public.call_crewhub_function('lead-cleanup', '?run=' || run);
    return;
  end if;
  update lead_cleanup_runs set status = case when ok then 'ok' else 'error' end, done_at = now() where id = run;
  if r.by_person is null then perform public.ap2_ran('lead_cleanup', left(coalesce(lead_cleanup_done.result, ''), 300)); end if;
end;
$$;
revoke execute on function public.lead_cleanup_done(uuid, boolean, text, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.lead_cleanup_done(uuid, boolean, text, jsonb, boolean) to service_role;

-- pg_cron: a real run when the switch is on and none is running. Returns the run id or null.
create or replace function public.lead_cleanup_nightly()
returns uuid
language plpgsql security definer set search_path = public as $$
declare rid uuid;
begin
  if not public.ap2_on('lead_cleanup') then return null; end if;
  if exists (select 1 from lead_cleanup_runs r where not r.dry and r.status = 'running' and r.started_at > now() - interval '60 minutes') then return null; end if;
  insert into lead_cleanup_runs (dry, by_person) values (false, null) returning id into rid;
  perform public.call_crewhub_function('lead-cleanup', '?run=' || rid);
  return rid;
end;
$$;
revoke execute on function public.lead_cleanup_nightly() from public, anon, authenticated;
grant execute on function public.lead_cleanup_nightly() to service_role;

-- Zuhayr: the latest dry run, the latest real run, the switch and how many pages the cleanup has
-- changed. null for anyone else.
create or replace function public.lead_cleanup_state()
returns jsonb
language sql stable security definer set search_path = public as $$
  select case when not public.is_owner() then null else jsonb_build_object(
    'dry', (select to_jsonb(r) - 'by_person' from lead_cleanup_runs r where r.dry order by r.started_at desc limit 1),
    'real', (select to_jsonb(r) - 'by_person' - 'detail' from lead_cleanup_runs r where not r.dry order by r.started_at desc limit 1),
    'switch', (select to_jsonb(s) from autopilot_switches s where s.key = 'lead_cleanup'),
    'changed', (select jsonb_build_object('stale', count(*) filter (where kind = 'stale'), 'duplicate', count(*) filter (where kind = 'duplicate'))
                  from lead_cleanup_log where undone_at is null)) end
$$;
revoke execute on function public.lead_cleanup_state() from public, anon;
grant execute on function public.lead_cleanup_state() to authenticated, service_role;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'crewhub-lead-cleanup') then perform cron.unschedule('crewhub-lead-cleanup'); end if;
  -- 9:20 UTC = 3:20 AM Central in winter (4:20 in summer). Does nothing while the switch is off.
  perform cron.schedule('crewhub-lead-cleanup', '20 9 * * *', 'select public.lead_cleanup_nightly()');
end $$;

-- ---------------------------------------------------------------- 2. pipeline_rows (stuck, research)

-- 0057's pipeline_rows (see its comments) with F61 changes: stage 2/3 stuck rules, touch_at, research rows (rq_out).
create or replace function public.pipeline_rows(as_of timestamptz default null)
returns table (
  key text, lead_id text, shoot_id uuid, client text, stage int, sub text, since timestamptz,
  who_kind text, who_id text, who text, what text, what_nm text, stuck text, score int, money_why boolean,
  value numeric, owed numeric, pay_status text, agent_id uuid, agent text, source text, niche text,
  people uuid[], day date, url text, act text, act_ticket uuid, act_label text, recent boolean
)
language plpgsql stable security definer set search_path = public set plan_cache_mode = force_generic_plan as $$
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
    select distinct on (l.nid) l.nid, a.id as agent_id
      from lm l join sales_agents a on a.active and coalesce(trim(l.owner_chat), '') <> ''
       and exists (select 1 from unnest(a.owner_chat_match) m where trim(m) <> '' and position(lower(trim(m)) in lower(l.owner_chat)) > 0)
     order by l.nid, a.sort, a.name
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
  lead_rows as (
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
      lateral (select case when r.dep_late and r.stage between 3 and 7 then 1 when r.bal_late and r.stage >= 6 then 2 end as m) v,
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
        ) n0,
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

-- ---------------------------------------------------------------- 3. Stats: same rules

-- 0069's st_deals with two more sources (F61): cleanup-lost leads and research leads.
create or replace function public.st_deals()
returns table (id text, business text, src text, service text, value numeric, collected numeric, paid_on date, lead_cost numeric,
               came_at timestamptz, agent text, in_mirror boolean, replied boolean, quoted boolean, won boolean,
               quoted_at timestamptz, won_at timestamptz, lost_at timestamptz, first_won_at timestamptz, notes text)
language sql stable security definer set search_path = public as $$
  with rep as (
    select distinct on (coalesce(r.notion_id, 'r:' || r.id)) coalesce(r.notion_id, 'r:' || r.id) as k, r.notion_id, r.at, a.name as agent,
           coalesce(nullif(trim(r.data ->> 'source'), ''), nullif(trim(r.data ->> 'lane'), '')) as source
      from agent_reports r join sales_agents a on a.id = r.agent_id
     where r.kind = 'lead'
     order by coalesce(r.notion_id, 'r:' || r.id), r.at
  ),
  lg as (
    select g.lead_id,
           min(g.at) filter (where g.stage = 'Quoted') as q_at,
           min(g.at) filter (where g.stage in ('Deposit', 'Booked', 'Delivered', 'Closed-out')) as w_at,
           min(g.at) filter (where g.stage = 'Lost') as l_at
      from deal_stage_log g group by g.lead_id
  ),
  rk as (select distinct on (public.pl_nid(notion_id)) public.pl_nid(notion_id) as nid, at, agent
           from rep where notion_id is not null order by public.pl_nid(notion_id), at),
  sk as (  -- the latest shoot made from each lead (its Type, when the deal has none)
    select distinct on (public.pl_nid(sl.lead_notion_id)) public.pl_nid(sl.lead_notion_id) as nid, s.kind
      from shoot_leads sl join shoots s on s.id = sl.shoot_id
     order by public.pl_nid(sl.lead_notion_id), s.day desc nulls last
  ),
  oc as (  -- each owner chat → its agent (by sales_agents.owner_chat_match), once per chat, not per lead
    select c.owner_chat,
           (select x.name from sales_agents x where x.active
               and exists (select 1 from unnest(x.owner_chat_match) k where trim(k) <> '' and position(lower(trim(k)) in lower(c.owner_chat)) > 0)
             order by x.sort, x.name limit 1) as agent
      from (select distinct owner_chat from leads_mirror where coalesce(trim(owner_chat), '') <> '') c
  ),
  m as (
    select l.*, public.lead_last_tag(coalesce(l.note_tags, l.notes)) as tag, lg.q_at, lg.w_at, lg.l_at,
           rk.at as rep_at, rk.agent as rep_agent, sk.kind as shoot_kind, oc.agent as chat_agent
      from leads_mirror l
      left join oc on oc.owner_chat = l.owner_chat
      left join lg on lg.lead_id = l.notion_id
      left join rk on rk.nid = public.pl_nid(l.notion_id)
      left join sk on sk.nid = public.pl_nid(l.notion_id)
  ),
  d as (
    select m.notion_id as id, m.business, m.source as raw_src, public.st_service(coalesce(m.deal_type, m.shoot_kind)) as service,
           coalesce(m.job_value, 0) as value, coalesce(m.collected, 0) as collected, m.paid_on, m.lead_cost,
           coalesce(m.rep_at, m.notion_created_at, m.contacted_at, m.edited_at, m.synced_at) as came_at,
           coalesce(m.rep_agent, m.chat_agent) as agent,
           true as in_mirror,
           (m.tag in ('REPLIED', 'INTERESTED', 'CALL OWED', 'CALL BOOKED', 'PROPOSAL SENT', 'AGREED')
              or coalesce(m.stage, 0) >= 6 or m.status in ('Meeting booked', 'Proposal sent', 'Won') or m.deal_stage is not null) as replied,
           (m.deal_stage in ('Quoted', 'Yes', 'Approved', 'Signed', 'Deposit', 'Booked', 'Delivered', 'Closed-out')
              or m.status in ('Proposal sent', 'Won') or m.tag in ('PROPOSAL SENT', 'AGREED') or m.q_at is not null) as quoted,
           (m.deal_stage in ('Deposit', 'Booked', 'Delivered', 'Closed-out') or m.status = 'Won' or m.w_at is not null) as won,
           m.q_at as quoted_at,
           case when m.w_at is not null then m.w_at
                when m.deal_stage in ('Deposit', 'Booked', 'Delivered', 'Closed-out') or m.status = 'Won'
                  then coalesce(m.deal_date::timestamp at time zone 'America/Chicago', m.paid_on::timestamp at time zone 'America/Chicago', m.edited_at, m.synced_at) end as won_at,
           case when m.l_at is not null then m.l_at
                when m.deal_stage = 'Lost' or m.status = 'Lost' then coalesce(m.edited_at, m.synced_at) end as lost_at,
           m.notes
      from m
    union all
    select r.k, null, r.source, 'Other', 0, 0, null, null, r.at, r.agent, false, false, false, false, null, null, null, null
      from rep r
     where (r.notion_id is null or public.pl_nid(r.notion_id) not in (select public.pl_nid(x.notion_id) from leads_mirror x))
       and (r.notion_id is null or public.pl_nid(r.notion_id) not in (select public.pl_nid(c.notion_id) from lead_cleanup_log c where c.kind = 'stale' and c.undone_at is null))
    union all
    -- F61: a lead the cleanup marked Lost (no reply 30+ days) has left the mirror; it still counts as
    -- contacted and lost, on the day it was marked. Duplicates are not counted: they were the same lead.
    select c.notion_id, c.business, coalesce(r.source, c.source), 'Other', 0, 0, null, null, coalesce(rk.at, c.notion_created_at, c.at),
           coalesce(rk.agent, (select x.name from sales_agents x where x.active and coalesce(trim(c.owner_chat), '') <> ''
                                 and exists (select 1 from unnest(x.owner_chat_match) k where trim(k) <> '' and position(lower(trim(k)) in lower(c.owner_chat)) > 0)
                               order by x.sort, x.name limit 1)),
           true, false, false, false, null, null, c.at, c.notes_added
      from (select distinct on (public.pl_nid(notion_id)) * from lead_cleanup_log where kind = 'stale' and undone_at is null
             order by public.pl_nid(notion_id), at) c
      left join rk on rk.nid = public.pl_nid(c.notion_id)
      left join rep r on r.notion_id is not null and public.pl_nid(r.notion_id) = public.pl_nid(c.notion_id)
     where public.pl_nid(c.notion_id) not in (select public.pl_nid(x.notion_id) from leads_mirror x)
    union all
    -- F61: researched in Notion, never messaged, not already counted from an agent's report.
    select q.notion_id, q.business, q.source, 'Other', 0, 0, null, null, coalesce(q.notion_created_at, q.synced_at),
           (select x.name from sales_agents x where x.active and coalesce(trim(q.owner_chat), '') <> ''
              and exists (select 1 from unnest(x.owner_chat_match) k where trim(k) <> '' and position(lower(trim(k)) in lower(q.owner_chat)) > 0)
            order by x.sort, x.name limit 1),
           false, false, false, false, null, null, null, null
      from lead_research q
     where public.pl_nid(q.notion_id) not in (select public.pl_nid(x.notion_id) from leads_mirror x)
       and not exists (select 1 from rep r where r.notion_id is not null and public.pl_nid(r.notion_id) = public.pl_nid(q.notion_id))
  )
  select d.id, d.business,
         -- Repeat: a client who had won a deal before this one.
         case when d.won and d.won_at > min(d.won_at) over (partition by lower(coalesce(d.business, d.id))) then 'Repeat'
              else public.st_source(d.raw_src) end,
         d.service, d.value, d.collected, d.paid_on, d.lead_cost, d.came_at, d.agent, d.in_mirror, d.replied, d.quoted, d.won,
         d.quoted_at, d.won_at, d.lost_at, min(d.won_at) over (partition by lower(coalesce(d.business, d.id))), d.notes
    from d
$$;


-- "[LOST] No reply 30+ days (Slate cleanup 2026-12-13)" → "No reply 30+ days";
-- "[LOST] Duplicate of Acme https://…" → "Duplicate". Otherwise as 0069.
create or replace function public.st_lost_reason(notes text) returns text
language sql immutable as $$
  select case when x ~* '^duplicate of ' then 'Duplicate'
              else nullif(trim(both ' .-:–—' from regexp_replace(x, '\s*\(Slate cleanup[^)]*\)?', '', 'i')), '') end
    from (select nullif(trim(both ' .-:–—' from (regexp_match(coalesce(notes, ''), '\[\s*lost\s*\]\s*[:\-–—]?\s*([^\[\n]{2,80})', 'i'))[1]), '') as x) s
$$;

-- ---------------------------------------------------------------- 4. Onboarding list (coordinator 12/13)

-- Team → Onboarding showed Abdullah, Afan, Ebrahim, Hayyan, Huzaifa and Julian at 0%: people who
-- have worked shoots for weeks. 0043's checklist with three changes:
--   * active crew only: Zuhayr and Huzaifa are not onboarding; Julian is inactive since 0071,
--   * anyone already working (setup_done, any hours logged, or a shoot part / crew spot on a day
--     before today, Central) counts as onboarded: every step done (100%), so they leave the
--     "not done" counts and the Hub's own checklist card, and sort to the bottom of the list,
--   * everyone else (e.g. Siraj) shows the steps they really did.
create or replace function public.onboarding_progress()
returns table (person_id uuid, name text, color text, step text, ord int, done boolean, done_at timestamptz)
language sql stable security definer set search_path = public as $$
  with steps(step, ord) as (
    values ('installed', 1), ('notifications', 2), ('slack', 3), ('profile', 4), ('mega', 5),
           ('rules_read', 6), ('contract', 7), ('w9', 8), ('shadowed', 9)
  ),
  who as (
    select p.id, p.name, p.color, p.slack_id, p.setup_done, p.role,
           (p.setup_done
            or exists (select 1 from hours x where x.person_id = p.id)
            or exists (select 1 from tickets k where k.person_id = p.id and not k.is_test and k.status <> 'cancelled'
                         and coalesce(k.day, (k.created_at at time zone 'America/Chicago')::date) < public.central_today())
            or exists (select 1 from shoots s where p.id = any (coalesce(s.crew_ids, '{}')) and s.status <> 'cancelled'
                         and s.day < public.central_today())) as working
      from people p
     where p.active and p.role = 'crew'
       and (p.id = public.my_person_id() or public.is_owner() or public.partner_sees_person(p.id))
  )
  select w.id, w.name, w.color, s.step, s.ord,
         w.working or case s.step
           when 'notifications' then exists (select 1 from push_subscriptions ps where ps.person_id = w.id)
           when 'slack'         then w.slack_id is not null
           when 'profile'       then w.setup_done
           when 'mega'          then exists (select 1 from mega_access m where m.person_id = w.id and m.status = 'accepted')
           else o.person_id is not null
         end,
         case s.step
           when 'notifications' then (select min(ps.created_at) from push_subscriptions ps where ps.person_id = w.id)
           when 'slack'   then null
           when 'profile' then null
           when 'mega'    then (select m.accepted_at from mega_access m where m.person_id = w.id and m.status = 'accepted')
           else o.done_at
         end
    from who w
   cross join steps s
    left join onboarding_steps o on o.person_id = w.id and o.step = s.step
   order by w.name, s.ord;
$$;
revoke execute on function public.onboarding_progress() from public, anon;
grant execute on function public.onboarding_progress() to authenticated, service_role;
