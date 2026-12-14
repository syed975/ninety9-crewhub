-- 0069_stats.sql — F58 Stats: Zuhayr's numbers page (money gauges, sales performance, delivery).
--
-- One call, stats_board(p jsonb), returns the whole page for a period:
--   p = {"period": "week" | "month" | "quarter" | "year"}            the one that holds today (Central)
--     | {"period": "custom", "from": "2026-11-01", "to": "2026-11-30"}  any range up to 731 days
-- The answer has 8 windows `w` (the period and the 7 before it, oldest first; w[7] is this period,
-- w[6] the one before, so every number has its change and an 8-point sparkline), `lists` for this
-- period and `now` (what's true today: who owes us, follow-ups, grey tickets, overdue edits).
--
-- Who sees what:
--   owner                 everything, and stats_goal_set() for the monthly goal
--   partner               work and sales counts; money only when settings.partner_money is on
--   crew, signed out      null (and no module row for crew)
--
-- Where the numbers come from (same rules as the screens that already show them):
--   deals      leads_mirror (Notion Leads) + deal_stage_log. Won = first Deposit / Booked / Delivered /
--              Closed-out in the log (Cockpit's "booked"), else Won by status / Deal stage with its deal
--              date. Contacted / replied / quoted / won for the funnel use research_stats()' rules (0059).
--              Collected = Collected on paid_on (Cockpit). Owed = cc_owed() (0034).
--   crew pay   hours × rate at the time (pay_rate_on, 0022); paid = hours_pay 'paid'. Zuhayr's own hours cost 0.
--   retainers  client_retainers (0046).   grey tickets  booking_proposals 'open' (0052/0067).
--   delivery   edit/design tickets: delivered_at against due; shoot day → delivered.
-- owner_money_settings.revenue_goal (default 12000, owner-only table) is the goal; remote_goal() (Cockpit's money
-- gauge) reads it now.
-- Safe to run twice. Staging first; supabase/tests/rls.sql (section 69) must print RLS OK.

-- ---------------------------------------------------------------- goal

-- Owner-only (money is owner-only; settings is readable by the partner). One row. Writes go through
-- stats_goal_set(); the partner and crew read nothing here, partner_money or not.
create table if not exists public.owner_money_settings (
  id           int primary key default 1 check (id = 1),
  revenue_goal numeric not null default 12000 check (revenue_goal between 100 and 10000000),
  updated_at   timestamptz not null default now()
);
insert into public.owner_money_settings (id) values (1) on conflict (id) do nothing;
alter table public.owner_money_settings enable row level security;
revoke all on public.owner_money_settings from public, anon, authenticated;
grant select on public.owner_money_settings to authenticated;
grant select, insert, update, delete on public.owner_money_settings to service_role;
drop policy if exists owner_money_settings_owner_read on public.owner_money_settings;
create policy owner_money_settings_owner_read on public.owner_money_settings for select to authenticated using (public.is_owner());
drop trigger if exists audit_owner_money_settings on public.owner_money_settings;
create trigger audit_owner_money_settings after insert or update or delete on public.owner_money_settings
  for each row execute function public.audit_row();

-- An earlier draft of this file put the goal on settings (never on staging or prod). Carry any value
-- over, then drop it: safe to run twice (no column, nothing to do).
do $$ begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'settings' and column_name = 'revenue_goal') then
    execute 'update public.owner_money_settings o set revenue_goal = s.revenue_goal from public.settings s where s.id = 1 and o.id = 1 and s.revenue_goal is not null';
    execute 'alter table public.settings drop column revenue_goal';
  end if;
end $$;

-- Cockpit's gauge line follows the goal Zuhayr sets on Stats.
create or replace function public.remote_goal() returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce((select revenue_goal from owner_money_settings where id = 1), 12000)::numeric
$$;
revoke execute on function public.remote_goal() from public, anon;
grant execute on function public.remote_goal() to authenticated, service_role;

create or replace function public.stats_goal_set(goal numeric) returns numeric
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  if goal is null or goal < 100 or goal > 10000000 then raise exception 'BAD_GOAL' using errcode = 'P0001'; end if;
  insert into owner_money_settings (id, revenue_goal) values (1, round(goal))
    on conflict (id) do update set revenue_goal = excluded.revenue_goal, updated_at = now();
  return round(goal);
end;
$$;
revoke execute on function public.stats_goal_set(numeric) from public, anon;
grant execute on function public.stats_goal_set(numeric) to authenticated, service_role;

-- ---------------------------------------------------------------- indexes (fast on Nano)

create index if not exists deal_stage_log_stage_idx on public.deal_stage_log (stage, lead_id, at);
create index if not exists hours_date_idx on public.hours (date);
create index if not exists tickets_delivered_idx on public.tickets (delivered_at) where delivered_at is not null;
create index if not exists shoot_leads_lead_idx on public.shoot_leads (lead_notion_id);

-- ---------------------------------------------------------------- small helpers (pure)

-- The period that holds `today`, or the custom range. Raises BAD_PERIOD on anything else.
create or replace function public.st_period(p jsonb, today date)
returns table (kind text, d0 date, d1 date)
language plpgsql immutable as $$
declare
  k text := lower(coalesce(nullif(trim(p ->> 'period'), ''), 'month'));
  f date; t date;
begin
  if k = 'custom' then
    begin f := (p ->> 'from')::date; t := (p ->> 'to')::date;
    exception when others then raise exception 'BAD_PERIOD' using errcode = 'P0001'; end;
    if f is null or t is null or t < f or t - f > 730 then raise exception 'BAD_PERIOD' using errcode = 'P0001'; end if;
    return query select k, f, t;
  elsif k in ('week', 'month', 'quarter', 'year') then
    f := date_trunc(k, today::timestamp)::date;
    t := (date_trunc(k, today::timestamp) + case k when 'week' then interval '1 week' when 'month' then interval '1 month'
                                               when 'quarter' then interval '3 months' else interval '1 year' end)::date - 1;
    return query select k, f, t;
  else
    raise exception 'BAD_PERIOD' using errcode = 'P0001';
  end if;
end;
$$;

-- The period and the 7 before it: i = 0 (oldest) .. 7 (this one). Custom ranges step back by their length.
create or replace function public.st_windows(kind text, d0 date, d1 date)
returns table (i int, w0 date, w1 date)
language sql immutable as $$
  select g.i,
         case when kind = 'custom' then d0 - (7 - g.i) * (d1 - d0 + 1)
              else (d0 - (7 - g.i) * case kind when 'week' then interval '1 week' when 'month' then interval '1 month'
                                               when 'quarter' then interval '3 months' else interval '1 year' end)::date end,
         case when kind = 'custom' then d1 - (7 - g.i) * (d1 - d0 + 1)
              else ((d0 - (6 - g.i) * case kind when 'week' then interval '1 week' when 'month' then interval '1 month'
                                                when 'quarter' then interval '3 months' else interval '1 year' end)::date - 1) end
    from generate_series(0, 7) g(i)
$$;

-- Lead source → the channels Zuhayr tracks.
create or replace function public.st_source(src text) returns text
language sql immutable as $$
  select case
    when src is null or trim(src) = '' then 'Other'
    when src ~* 'thumbtack' then 'Thumbtack'
    when src ~* 'refer|word of mouth|friend' then 'Referral'
    when src ~* 'repeat|returning|existing' then 'Repeat'
    when src ~* 'linked' then 'LinkedIn'
    when src ~* 'insta|\mig\M|\mdm\M' then 'Instagram'
    when src ~* 'market|facebook|\mfb\M|craigslist|nextdoor|yelp|gigsalad|bark|upwork|fiverr' then 'Marketplace'
    when src ~* 'email|cold|outreach|apollo' then 'Cold email'
    else 'Other' end
$$;

-- Deal type / shoot kind → service.
create or replace function public.st_service(t text) returns text
language sql immutable as $$
  select case
    when t is null or trim(t) = '' then 'Other'
    when t ~* 'retainer|month|plan' then 'Monthly plan'
    when t ~* 'wedding' then 'Wedding'
    when t ~* 'real ?estate|listing' then 'Real estate'
    when t ~* 'photo.*video|video.*photo|both' then 'Photo + video'
    when t ~* 'edit' then 'Edit only'
    when t ~* 'video|reel' then 'Video'
    when t ~* 'photo|headshot|portrait' then 'Photo'
    when t ~* 'design|graphic|flyer' then 'Design'
    when t ~* 'web|site' then 'Web'
    else 'Other' end
$$;

-- Service → the price list's hourly event rate key (price_book.book.event_rates).
create or replace function public.st_rate_key(service text) returns text
language sql immutable as $$
  select case service when 'Photo' then 'photo' when 'Video' then 'video' when 'Photo + video' then 'both' end
$$;

-- "[LOST] went with someone cheaper" → "went with someone cheaper". null when no reason was written.
create or replace function public.st_lost_reason(notes text) returns text
language sql immutable as $$
  select nullif(trim(both ' .-:–—' from (regexp_match(coalesce(notes, ''), '\[\s*lost\s*\]\s*[:\-–—]?\s*([^\[\n]{2,80})', 'i'))[1]), '')
$$;

revoke execute on function public.st_period(jsonb, date), public.st_windows(text, date, date), public.st_source(text),
  public.st_service(text), public.st_rate_key(text), public.st_lost_reason(text) from public, anon;
grant execute on function public.st_period(jsonb, date), public.st_windows(text, date, date), public.st_source(text),
  public.st_service(text), public.st_rate_key(text), public.st_lost_reason(text) to authenticated, service_role;

-- ---------------------------------------------------------------- base rows (server only)

-- Every lead once: the mirror row (Notion Leads) or an agent's lead report that isn't in the mirror yet.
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
     where r.notion_id is null or public.pl_nid(r.notion_id) not in (select public.pl_nid(x.notion_id) from leads_mirror x)
  )
  select d.id, d.business,
         -- Repeat: a client who had won a deal before this one.
         case when d.won and d.won_at > min(d.won_at) over (partition by lower(coalesce(d.business, d.id))) then 'Repeat'
              else public.st_source(d.raw_src) end,
         d.service, d.value, d.collected, d.paid_on, d.lead_cost, d.came_at, d.agent, d.in_mirror, d.replied, d.quoted, d.won,
         d.quoted_at, d.won_at, d.lost_at, min(d.won_at) over (partition by lower(coalesce(d.business, d.id))), d.notes
    from d
$$;

-- Every hours row with its cost and the shoot it belongs to (its own, its ticket's, or its ticket group's shoot).
create or replace function public.st_hours()
returns table (id uuid, person_id uuid, date date, hours numeric, amount numeric, paid boolean, shoot_id uuid)
language sql stable security definer set search_path = public as $$
  select h.id, h.person_id, h.date, h.hours,
         case when p.role = 'owner' then 0
              else round(h.hours * coalesce(hp.rate_at_time, public.pay_rate_on(h.person_id, h.date)), 2) end,
         coalesce(hp.status = 'paid', false),
         coalesce(h.shoot_id, t.shoot_id, (select t2.shoot_id from tickets t2 where t2.group_id = t.group_id and t2.shoot_id is not null limit 1))
    from hours h
    join people p on p.id = h.person_id
    left join hours_pay hp on hp.hours_id = h.id
    left join tickets t on t.id = h.ticket_id
$$;

revoke execute on function public.st_deals(), public.st_hours() from public, anon, authenticated;
grant execute on function public.st_deals(), public.st_hours() to service_role;

-- ---------------------------------------------------------------- stats_board (the screen's one call)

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
                          'avg_job', 'mrr', 'avg_quote', 'avg_won', 'won_value', 'lost_value', 'job_cost', 'goal'];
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
           coalesce(aw.booked, 0) as booked, coalesce(aw.won, 0) as won, coalesce(aw.booked, 0) as won_value, aw.avg_won, aw.close_days,
           coalesce(aw.won_clients, 0) as won_clients, coalesce(aw.repeat_clients, 0) as repeat_clients,
           coalesce(al.lost, 0) as lost, coalesce(al.lost_value, 0) as lost_value,
           coalesce(aq.quoted, 0) as quoted, aq.avg_quote,
           coalesce(ac.researched, 0) as researched, coalesce(ac.contacted, 0) as contacted, coalesce(ac.replied, 0) as replied,
           coalesce(ac.q_cohort, 0) as q_cohort, coalesce(ac.won_cohort, 0) as won_cohort, coalesce(ac.lead_cost, 0) as lead_cost,
           coalesce(ap.collected, 0) as collected,
           coalesce(ah.hours, 0) as hours, coalesce(ah.crew_cost, 0) as crew_cost, coalesce(ah.crew_paid, 0) as crew_paid, coalesce(ah.crew_owed, 0) as crew_owed,
           coalesce(ast.shoots, 0) as shoots, coalesce(ast.shoot_cost, 0) as shoot_cost,
           coalesce(av.delivered, 0) as delivered, coalesce(av.with_due, 0) as with_due, coalesce(av.on_time_n, 0) as on_time_n, av.s2d,
           (select coalesce(sum(r.monthly), 0) from client_retainers r where r.active and coalesce(r.since, r.created_at::date) <= w.w1) as mrr,
           (select count(*) from client_retainers r where r.active and coalesce(r.since, r.created_at::date) <= w.w1) as retainers
      from w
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
    select l.notion_id, l.business, l.pay_status, l.pay_due, l.url,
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
           'booked', booked, 'collected', collected, 'won', won, 'won_value', won_value, 'lost', lost, 'lost_value', lost_value,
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
                          where pp.active and pp.role in ('crew', 'partner', 'owner')) x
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
    'retainers_due', round((select coalesce(sum(r.monthly), 0) from client_retainers r where r.active) * v_months),
    'projected', round(coalesce((select booked from m where i = 7), 0)
                       + (select coalesce(sum(r.monthly), 0) from client_retainers r where r.active) * v_months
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
revoke execute on function public.stats_board(jsonb) from public, anon;
grant execute on function public.stats_board(jsonb) to authenticated, service_role;

-- ---------------------------------------------------------------- module row

-- Owner and partner (partner without money unless partner_money). Crew never get the tab.
insert into public.modules (key, label, enabled, roles, sort, config)
values ('stats', 'Stats', true, '{owner,partner}', 7, '{"group":"Money","built":"0069"}')
on conflict (key) do nothing;
