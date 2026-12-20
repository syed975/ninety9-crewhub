-- 0078_stats_speed.sql — F66: Stats loads in well under a second.
--
-- stats_board() took ~6.5 s on 3x heavy local data (scripts/perf-home.sh, SCALE=3). Almost all of it
-- was money_booked(): it ran once per window (8 times), and for every lead it matched shoot_leads by
-- pl_nid() row by row (2,400 leads x 900 links, per window). Same numbers, new plan:
--   * money_one_offs(): every confirmed one-off deal with its job date, worked out once with
--     grouped joins (shoot day per lead, first won stage per lead) instead of a lookup per lead.
--   * money_booked() reads it (Cockpit gets the speed-up too). Same rules, same output.
--   * stats_board(): one-offs and retainers read once (materialized), then summed per window in
--     the same pass; jit off (the plan is many small CTEs; JIT compile cost more than it saved).
-- No table changes, no new tables, no policy changes. Money stays owner-only: money_one_offs() is
-- server-only like money_booked(). Output of stats_board() is byte-identical to 0076's (diffed
-- for week / month / quarter / year / custom as owner, partner and crew before this went in).
-- Safe to run twice.

-- ---------------------------------------------------------------- 1. one-off deals, once

-- Every confirmed one-off deal (not a monthly plan) with its value and the day it counts on:
-- deal date, else the latest non-cancelled shoot made from it, else the first Deposit / Booked /
-- Delivered / Closed-out in the stage log (Central day), else paid on. day can be null (never booked).
create or replace function public.money_one_offs()
returns table (notion_id text, value numeric, day date)
language sql stable security definer set search_path = public set jit = off as $$
  with sd as (  -- latest shoot day per lead (ids compared without dashes)
    select public.pl_nid(sl.lead_notion_id) as nid, max(s.day) as day
      from shoot_leads sl join shoots s on s.id = sl.shoot_id
     where s.status <> 'cancelled'
     group by 1
  ),
  w as (  -- first booked stage per lead
    select g.lead_id, min(g.at) as at from deal_stage_log g
     where g.stage in ('Deposit', 'Booked', 'Delivered', 'Closed-out')
     group by g.lead_id
  )
  select l.notion_id, l.job_value,
         coalesce(l.deal_date, sd.day, (w.at at time zone 'America/Chicago')::date, l.paid_on)
    from leads_mirror l
    left join sd on sd.nid = public.pl_nid(l.notion_id)
    left join w on w.lead_id = l.notion_id
   where coalesce(l.job_value, 0) > 0
     and (l.deal_stage in ('Deposit', 'Booked', 'Delivered', 'Closed-out') or (l.status = 'Won' and coalesce(l.deal_stage, '') <> 'Lost'))
     and coalesce(l.deal_type, '') !~* 'month|retainer|plan'
$$;
revoke execute on function public.money_one_offs() from public, anon, authenticated;
grant execute on function public.money_one_offs() to service_role;

-- 0071's money_booked, same rules and output, one-offs from money_one_offs().
create or replace function public.money_booked(d0 date, d1 date)
returns table (retainers numeric, one_offs numeric, total numeric)
language sql stable security definer set search_path = public set jit = off as $$
  with mon as (
    select m::date as m0, (m + interval '1 month')::date - 1 as m1
      from generate_series(date_trunc('month', d0::timestamp), d1::timestamp, interval '1 month') m
     where m::date >= d0
  ),
  ret as (
    select coalesce(sum(r.monthly), 0) as v from mon join public.money_retainers() r on r.since <= mon.m1
  ),
  one as (
    select coalesce(sum(o.value), 0) as v from public.money_one_offs() o where o.day between d0 and d1
  )
  select ret.v, one.v, ret.v + one.v from ret, one
$$;
revoke execute on function public.money_booked(date, date) from public, anon, authenticated;
grant execute on function public.money_booked(date, date) to service_role;

-- ---------------------------------------------------------------- 2. stats_board

-- 0076's stats_board, same output. Changes: jit off; money_booked() per window replaced by one-offs
-- and retainers read once (ob, rt) and summed per window; money_retainers() read once.
create or replace function public.stats_board(p jsonb default '{}'::jsonb)
returns jsonb
language plpgsql stable security definer set search_path = public set jit = off as $$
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
  ob as materialized (select o.value, o.day from public.money_one_offs() o where o.day is not null),  -- booked one-offs
  rt as materialized (select r.monthly, r.since from public.money_retainers() r),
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
           (select coalesce(sum(r.monthly), 0) from rt r where r.since <= w.w1) as mrr,
           (select count(*) from rt r where r.since <= w.w1) as retainers
      from w
      -- money_booked(w0, w1), inline: each retainer once per month whose 1st is in the window, + one-offs.
      cross join lateral (
        select ret.v as retainers, one.v as one_offs, ret.v + one.v as total
          from (select coalesce(sum(r.monthly), 0) as v
                  from generate_series(date_trunc('month', w.w0::timestamp), w.w1::timestamp, interval '1 month') mo
                  join rt r on r.since <= (mo + interval '1 month')::date - 1
                 where mo::date >= w.w0) ret,
               (select coalesce(sum(ob.value), 0) as v from ob where ob.day between w.w0 and w.w1) one
      ) bk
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
    'retainers_due', round((select coalesce(sum(r.monthly), 0) from rt r) * v_months),
    'projected', round(coalesce((select booked_one_offs from m where i = 7), 0)
                       + (select coalesce(sum(r.monthly), 0) from rt r) * v_months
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
