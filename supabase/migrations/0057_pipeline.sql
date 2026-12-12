-- 0057_pipeline.sql — F39 Pipeline: one board from research to paid.
--
--   research → contacted / replied → quoted → booked → crew set → shot → editing → delivered → paid
--
-- No new tables. Everything is read from what Slate already has:
--   leads_mirror (+ deal_stage_log, deal_reminders, deal_paid_marks)   the Notion Lead
--   agent_reports kind 'lead'                                           leads agents found this week
--   booking_proposals, sales_finalizations                             a booking waiting / being added
--   shoot_leads (0051), else clients.lead_id (0037)                     shoot ↔ lead
--   tickets (+ edits, shoot_storage, job_briefs, deliverables)          crew, raw upload, edits, delivery
-- A shoot with no Lead (recurring retainer shoots) is its own row from Booked on, under the
-- client's name.
--
--   * pipeline_rows(as_of): one row per deal with its stage (1-9), who has the next move and
--     what it is, and the "stuck" reason when something is past its expected time. Server only:
--     it reads money. The screen, Home, Remote and the brief all read through it.
--   * pipeline_board(filter): the Pipeline screen's one call. Owner; partner without money unless
--     settings.partner_money (no amounts, no pay status, money reasons hidden); crew and anon never.
--   * pipeline_deal(lead, shoot): one deal page (lead, quotes, shoots, brief, tickets and who has
--     them, MEGA folders, deliveries, payments, reminders, agent notes). Same money rules.
--   * pipeline_stuck(): the "Stuck" count (+ top reasons) for Home and Remote.
--   * pipeline_nudge(ticket): "Nudge crew" from a card: one Inbox/push to whoever holds the part.
--     Owner only, once per part per 6 hours. Never messages a client.
--   * ap_brief(): the 7:30 brief adds stuck (count) and stuck_top (top 3 reasons).
--   * Module row "pipeline" (owner + partner, Office) in the owner's bar (slot 3); Jobs leaves the
--     owner's bar only if its slots are still the 0032 defaults (a hand edit is kept).
--
-- Safe to run twice. Staging first; supabase/tests/rls.sql must print RLS OK.

-- ---------------------------------------------------------------- indexes (keep the board fast)

create index if not exists deal_stage_log_lead_idx on public.deal_stage_log (lead_id, at desc);
create index if not exists agent_reports_lead_kind_idx on public.agent_reports (at desc) where kind = 'lead';
create index if not exists agent_reports_notion_idx on public.agent_reports (notion_id, at desc) where notion_id is not null;
create index if not exists deal_reminders_lead_idx on public.deal_reminders (lead_id, created_at desc);
create index if not exists booking_proposals_lead_idx on public.booking_proposals (lead_notion_id) where lead_notion_id is not null;
create index if not exists edits_ticket_idx on public.edits (ticket_id) where ticket_id is not null;
create index if not exists deliverables_shoot_idx on public.deliverables (shoot_id) where shoot_id is not null;
create index if not exists leads_mirror_paid_idx on public.leads_mirror (paid_on) where paid_on is not null;

-- ---------------------------------------------------------------- helpers

-- These helpers read no tables and have no search_path setting, so Postgres inlines them
-- (keeps the board under 150 ms).

-- Notion ids with or without dashes compare equal (bp_nid from 0052, inlinable).
create or replace function public.pl_nid(x text) returns text
language sql immutable as $$ select replace(lower(coalesce(x, '')), '-', '') $$;

-- "today" / "tomorrow" / "in 3 days" / "2 days ago" for a day relative to d0.
create or replace function public.pl_when(d date, d0 date) returns text
language sql immutable as $$
  select case when d is null then null when d = d0 then 'today' when d = d0 + 1 then 'tomorrow'
              when d = d0 - 1 then 'yesterday' when d > d0 then 'in ' || (d - d0) || ' days' else (d0 - d) || ' days ago' end;
$$;

-- "5 h" under two days, else "3 days".
create or replace function public.pl_age(since timestamptz, now_at timestamptz) returns text
language sql immutable as $$
  select case when since is null then null
              when now_at - since < interval '48 hours' then greatest(1, floor(extract(epoch from now_at - since) / 3600))::int || ' h'
              else floor(extract(epoch from now_at - since) / 86400)::int || ' days' end;
$$;

-- Dollar amounts out of a line ("Deposit due: Acme $500" → "Deposit due: Acme"), for anyone
-- who can't see money.
create or replace function public.pl_nomoney(t text) returns text
language sql immutable as $$
  select nullif(trim(regexp_replace(coalesce(t, ''), '\(?\$\s?[0-9][0-9,]*(\.[0-9]+)?\s?[kK]?\)?', '', 'g')), '');
$$;

revoke execute on function public.pl_nid(text), public.pl_when(date, date), public.pl_age(timestamptz, timestamptz), public.pl_nomoney(text) from public, anon;
grant execute on function public.pl_nid(text), public.pl_when(date, date), public.pl_age(timestamptz, timestamptz), public.pl_nomoney(text) to authenticated, service_role;

-- ---------------------------------------------------------------- pipeline_rows (server only)

-- One row per deal. stage: 1 Researched, 2 Contacted / Replied, 3 Quoted, 4 Booked, 5 Crew set,
-- 6 Shot, 7 Editing, 8 Delivered, 9 Paid. who_kind: agent | zuhayr | crew | slate | none.
-- stuck: the reason, or null; score orders stuck rows (higher = worse); money_why: the reason is
-- about money (hidden from anyone without money). act: the one "Next step" button.
-- A Lead with several shoots follows its focus shoot: the earliest one not delivered yet, else
-- the latest. Window: live deals any age; delivered / paid ones for 31 days; contacted leads
-- touched in the last 30 days or warm; shoots with no Lead from 75 days back to 60 ahead.
-- plpgsql (not sql) so the plan of this big query is cached per connection.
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
           case
             when l.deal_stage = 'Closed-out' then 9
             when l.deal_stage = 'Delivered' then 8
             when l.deal_stage in ('Deposit', 'Booked') or l.status = 'Won' or bp.n > 0 or fz.pending or fz.failed then 4
             when l.deal_stage in ('Quoted', 'Yes', 'Approved', 'Signed') or l.status = 'Proposal sent' or coalesce(l.heat, 0) >= 10 then 3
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
            when r.stage = 2 and r.sub = 'replied' and (r.next_follow_up is null or r.next_follow_up <= r.d0)
                 and r.edited_at < r.now_at - interval '24 hours' then 'Reply waiting on us ' || public.pl_age(r.edited_at, r.now_at)
            when r.stage = 2 and r.sub = 'contacted' and (r.next_follow_up is null or r.next_follow_up <= r.d0)
                 and r.edited_at < r.now_at - interval '3 days' then 'No reply ' || public.pl_age(r.edited_at, r.now_at)
            when r.stage = 3 and r.sub = 'yes' and r.since < r.now_at - interval '2 days' then 'Said yes ' || public.pl_age(r.since, r.now_at) || ' ago, not booked'
            when r.stage = 3 and (r.next_follow_up is null or r.next_follow_up <= r.d0)
                 and r.since < r.now_at - interval '5 days' then 'Quote sent ' || public.pl_age(r.since, r.now_at) || ', no answer'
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
  )
  select key, lead_id, shoot_id, client, stage, sub, since, who_kind, who_id, who, what, what_nm, stuck, score, money_why,
         value, owed, pay_status, agent_id, agent, source, niche, people, day, url, act, act_ticket, act_label, recent from lead_out
  union all
  select key, lead_id, shoot_id, client, stage, sub, since, who_kind, who_id, who, what, what_nm, stuck, score, money_why,
         value, owed, pay_status, agent_id, agent, source, niche, people, day, url, act, act_ticket, act_label, recent from shoot_out
  union all
  select key, lead_id, shoot_id, client, stage, sub, since, who_kind, who_id, who, what, what_nm, stuck, score, money_why,
         value, owed, pay_status, agent_id, agent, source, niche, people, day, url, act, act_ticket, act_label, recent from res_out;
end;
$$;
revoke execute on function public.pipeline_rows(timestamptz) from public, anon, authenticated;
grant execute on function public.pipeline_rows(timestamptz) to service_role;

-- ---------------------------------------------------------------- pipeline_board (owner, partner)

create or replace function public.pl_stage_name(s int) returns text
language sql immutable as $$
  select (array['Researched', 'Contacted / Replied', 'Quoted', 'Booked', 'Crew set', 'Shot', 'Editing', 'Delivered', 'Paid'])[s];
$$;
revoke execute on function public.pl_stage_name(int) from public, anon;
grant execute on function public.pl_stage_name(int) to authenticated, service_role;

-- filter: { stuck: bool, stage: 1-9, who: person / agent id or 'zuhayr', week: bool }.
-- Counts on top are for everything; the cards follow the filter (up to 400).
create or replace function public.pipeline_board(filter jsonb default '{}'::jsonb)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_money boolean := public.is_owner() or public.partner_sees_money();
  v_f jsonb := coalesce(filter, '{}'::jsonb);
  v_stage int := case when (v_f ->> 'stage') ~ '^[1-9]$' then (v_f ->> 'stage')::int end;
  v_who text := nullif(left(coalesce(v_f ->> 'who', ''), 64), '');
  v_stuck boolean := coalesce(v_f ->> 'stuck', '') = 'true';
  v_week boolean := coalesce(v_f ->> 'week', '') = 'true';
  v_d0 date := public.central_today();
  v_m0 timestamptz := (date_trunc('month', v_d0)::timestamp at time zone 'America/Chicago');
  v_out jsonb;
begin
  if not (public.is_owner() or public.is_partner()) then return null; end if;
  if jsonb_typeof(v_f) <> 'object' then v_f := '{}'::jsonb; end if;

  with r0 as materialized (select * from public.pipeline_rows(null)),
  -- Without money: money reasons and amounts never leave the function.
  rows as materialized (
    select r0.key, r0.lead_id, r0.shoot_id, r0.client, r0.stage, r0.sub, r0.since, r0.who_kind, r0.who_id, r0.who,
           case when v_money then r0.what else r0.what_nm end as what,
           case when v_money or not r0.money_why then r0.stuck end as stuck,
           case when v_money or not r0.money_why then r0.score else 0 end as score,
           case when v_money then r0.value end as value, r0.agent_id, r0.agent, r0.source, r0.niche, r0.people, r0.day, r0.url,
           case when not v_money and r0.money_why then 'notion' else r0.act end as act, r0.act_ticket,
           case when not v_money and r0.money_why then 'Open in Notion' else r0.act_label end as act_label, r0.recent
      from r0
  ),
  pick as (
    select * from rows r
     where (v_stage is null or r.stage = v_stage)
       and (not v_stuck or r.stuck is not null)
       and (not v_week or r.recent)
       and (v_who is null or r.who_id = v_who or r.agent_id::text = v_who
            or (v_who ~ '^[0-9a-f-]{36}$' and r.people @> array[v_who::uuid])
            or (v_who = 'zuhayr' and r.who_kind = 'zuhayr'))
     order by r.score desc, r.stage, r.since nulls last, r.key limit 400
  )
  select jsonb_build_object(
    'at', now(), 'money', v_money,
    'stages', (select jsonb_agg(jsonb_build_object('stage', g.s, 'label', public.pl_stage_name(g.s),
                 'count', (select count(*) from rows r where r.stage = g.s),
                 'stuck', (select count(*) from rows r where r.stage = g.s and r.stuck is not null),
                 'value', case when v_money then (select coalesce(sum(r.value), 0) from rows r where r.stage = g.s) end)
                 order by g.s) from generate_series(1, 9) g(s)),
    'stuck', (select count(*) from rows r where r.stuck is not null),
    'month', jsonb_build_object(
      'researched', (select count(*) from agent_reports x where x.kind = 'lead' and x.at >= v_m0),
      'contacted', (select count(*) from leads_mirror m where m.contacted_at >= v_m0),
      'quoted', (select count(distinct g.lead_id) from deal_stage_log g where g.stage = 'Quoted' and g.at >= v_m0),
      'booked', (select count(distinct g.lead_id) from deal_stage_log g where g.stage in ('Deposit', 'Booked') and g.at >= v_m0),
      'delivered', (select count(distinct g.lead_id) from deal_stage_log g where g.stage = 'Delivered' and g.at >= v_m0),
      'paid', (select count(*) from leads_mirror m where m.paid_on >= v_m0::date and (m.pay_status = 'Paid in full' or m.deal_stage = 'Closed-out')),
      'booked_value', case when v_money then (select coalesce(sum(m.job_value), 0) from leads_mirror m
                         where exists (select 1 from deal_stage_log g where g.lead_id = m.notion_id and g.stage in ('Deposit', 'Booked') and g.at >= v_m0)) end,
      'collected', case when v_money then (select coalesce(sum(m.collected), 0) from leads_mirror m where m.paid_on >= v_m0::date) end),
    'people', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'kind', x.kind) order by x.kind, x.name)
                          from (select distinct a.id::text as id, a.name, 'agent' as kind from rows r join sales_agents a on a.id = r.agent_id
                                union select distinct p.id::text, p.name, 'crew' from rows r join people p on p.id = any (r.people)) x), '[]'::jsonb),
    'cards', coalesce((select jsonb_agg(jsonb_build_object(
                 'key', r.key, 'lead_id', r.lead_id, 'shoot_id', r.shoot_id, 'client', r.client, 'stage', r.stage, 'sub', r.sub,
                 'since', r.since, 'who_kind', r.who_kind, 'who', r.who, 'what', r.what, 'stuck', r.stuck, 'score', r.score,
                 'value', r.value, 'agent', r.agent, 'source', r.source, 'niche', r.niche, 'day', r.day, 'url', r.url,
                 'act', r.act, 'act_ticket', r.act_ticket, 'act_label', r.act_label, 'recent', r.recent,
                 'red', r.sub = 'replied' and r.stuck is not null)
                 order by r.score desc, r.stage, r.since nulls last, r.key) from pick r), '[]'::jsonb)
  ) into v_out;
  return v_out;
end;
$$;
revoke execute on function public.pipeline_board(jsonb) from public, anon;
grant execute on function public.pipeline_board(jsonb) to authenticated, service_role;

-- ---------------------------------------------------------------- pipeline_deal (owner, partner)

-- One deal: by Lead (Notion id, with or without dashes) or by shoot. null when not found or for
-- anyone but Zuhayr and Huzaifa. Without money: no amounts, no pay status, no quotes' prices,
-- no intake notes, no agent note bodies; reminder lines lose their dollar amounts.
create or replace function public.pipeline_deal(lead text default null, shoot uuid default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_owner boolean := public.is_owner();
  v_money boolean := public.is_owner() or public.partner_sees_money();
  v_nid text := nullif(public.pl_nid(lead), '');
  v_l leads_mirror%rowtype;
  v_card jsonb;
  v_shoots uuid[];
begin
  if not (v_owner or public.is_partner()) then return null; end if;
  if v_nid is null and shoot is not null then
    select coalesce(public.pl_nid(sl.lead_notion_id), nullif(public.pl_nid(c.lead_id), '')) into v_nid
      from shoots s left join shoot_leads sl on sl.shoot_id = s.id left join clients c on c.id = s.client_id where s.id = shoot;
  end if;
  if v_nid is not null then select * into v_l from leads_mirror m where public.pl_nid(m.notion_id) = v_nid limit 1; end if;
  if v_l.notion_id is null and shoot is null then return null; end if;

  if v_l.notion_id is not null then
    select coalesce(array_agg(s.id order by s.day desc), '{}') into v_shoots
      from (select s.id, s.day from shoots s left join shoot_leads sl on sl.shoot_id = s.id left join clients c on c.id = s.client_id
             where s.status <> 'cancelled' and (public.pl_nid(sl.lead_notion_id) = v_nid or (sl.shoot_id is null and public.pl_nid(c.lead_id) = v_nid))
             order by s.day desc limit 20) s;
  else
    v_shoots := array[shoot];
  end if;
  if shoot is not null and not (shoot = any (v_shoots)) then v_shoots := array[shoot] || v_shoots; end if;

  select to_jsonb(r) into v_card from public.pipeline_rows(null) r
   where (v_l.notion_id is not null and r.lead_id = v_l.notion_id) or (v_l.notion_id is null and r.shoot_id = shoot) limit 1;
  if v_card is not null and not v_money then
    v_card := v_card - 'value' - 'owed' - 'pay_status' || jsonb_build_object('what', v_card -> 'what_nm');
    if (v_card ->> 'money_why')::boolean then v_card := v_card || jsonb_build_object('stuck', null, 'score', 0); end if;
  end if;
  if v_card is not null then v_card := (v_card - 'what_nm' - 'money_why' - 'who_id' - 'people') || jsonb_build_object('stage_label', public.pl_stage_name((v_card ->> 'stage')::int)); end if;

  return jsonb_build_object(
    'money', v_money, 'owner', v_owner, 'card', v_card,
    'lead', case when v_l.notion_id is not null then jsonb_build_object(
      'id', v_l.notion_id, 'business', v_l.business, 'url', v_l.url, 'status', v_l.status, 'deal_stage', v_l.deal_stage,
      'heat', v_l.stage, 'source', v_l.source, 'owner_chat', v_l.owner_chat, 'deal_type', v_l.deal_type,
      'agent', (select jsonb_build_object('id', a.id, 'name', a.name) from sales_agents a where a.id = public.sales_agent_for(v_l.owner_chat)),
      'deal_date', v_l.deal_date, 'next_follow_up', v_l.next_follow_up, 'next_move', case when v_money then v_l.next_move else public.pl_nomoney(v_l.next_move) end,
      'move_due', v_l.move_due, 'contacted_at', v_l.contacted_at, 'edited_at', v_l.edited_at,
      'notes', case when v_owner then v_l.notes end) end
      || case when v_money and v_l.notion_id is not null then jsonb_build_object(
      'value', v_l.job_value, 'pay_status', v_l.pay_status, 'deposit', v_l.deposit, 'pay_due', v_l.pay_due, 'collected', v_l.collected,
      'paid_on', v_l.paid_on, 'owed', public.cc_owed(v_l.pay_status, v_l.deposit, v_l.job_value, v_l.collected),
      'got_it', (select jsonb_build_object('at', g.marked_at, 'amount', g.amount, 'notion_at', g.notion_at) from deal_paid_marks g where g.lead_id = v_l.notion_id))
      else '{}'::jsonb end,
    'stages', coalesce((select jsonb_agg(jsonb_build_object('stage', g.stage, 'at', g.at) order by g.at)
                          from deal_stage_log g where v_l.notion_id is not null and g.lead_id = v_l.notion_id), '[]'::jsonb),
    'quotes', coalesce((select jsonb_agg(jsonb_build_object('id', q.id, 'at', q.created_at, 'picked', q.picked, 'status', q.book_status,
                          'price', case when v_money then q.price end) order by q.created_at desc)
                          from (select * from quotes q where v_l.notion_id is not null and public.bp_key(q.lead) = public.bp_key(v_l.business)
                                 order by q.created_at desc limit 5) q), '[]'::jsonb),
    'finalize', coalesce((select jsonb_agg(jsonb_build_object('id', f.id, 'status', f.status, 'day', f.day, 'service', f.service,
                          'shoot_url', f.shoot_url, 'error', f.error, 'auto', f.auto, 'at', f.created_at,
                          'price', case when v_money then f.price end, 'deposit', case when v_money then f.deposit end) order by f.created_at desc)
                          from sales_finalizations f where v_nid is not null and public.pl_nid(f.lead_notion_id) = v_nid and f.cancelled_at is null), '[]'::jsonb),
    'proposals', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'source', p.source, 'client', p.client, 'day', p.day, 'start_time', p.start_time,
                          'status', p.status, 'at', p.created_at, 'quote', case when v_money then p.quote else public.pl_nomoney(p.quote) end) order by p.created_at desc)
                          from booking_proposals p where v_nid is not null and public.pl_nid(p.lead_notion_id) = v_nid), '[]'::jsonb),
    'shoots', coalesce((select jsonb_agg(jsonb_build_object(
                 'id', s.id, 'title', s.title, 'day', s.day, 'start_time', s.start_time, 'call_time', s.call_time, 'place', s.place, 'status', s.status,
                 'brief', exists (select 1 from job_briefs b where b.shoot_id = s.id),
                 'folders', (select jsonb_strip_nulls(jsonb_build_object('folder', st.folder_url, 'raw', st.raw_url, 'edits', st.edits_url,
                               'delivery', st.delivery_url, 'final', st.final_url, 'status', st.status))
                               from shoot_storage st where st.shoot_id = s.id
                                and (v_owner or exists (select 1 from tickets k where k.shoot_id = s.id and public.partner_sees_mega(k.person_id)))),
                 'tickets', coalesce((select jsonb_agg(jsonb_build_object('id', k.id, 'part', k.part, 'kind', k.kind, 'title', k.title, 'status', k.status,
                               'person_id', k.person_id, 'holder', p.name, 'due', k.due, 'uploaded_at', k.uploaded_at, 'delivered_at', k.delivered_at,
                               'seen_at', k.seen_at, 'revisions', e.revisions, 'changes', e.changes_requested, 'review_link', e.review_link)
                               order by case k.part when 'shoot' then 0 else 1 end, k.created_at)
                               from tickets k left join people p on p.id = k.person_id
                               left join lateral (select e.revisions, e.changes_requested, e.review_link from edits e where e.ticket_id = k.id
                                                   order by e.updated_at desc limit 1) e on true
                              where k.shoot_id = s.id and not k.is_test and k.status <> 'cancelled'), '[]'::jsonb),
                 'deliverables', coalesce((select jsonb_agg(jsonb_build_object('id', d.id, 'deliverable', coalesce(d.deliverable, d.project), 'type', d.type,
                               'step', d.step, 'due', d.due, 'holder', public.first_name(d.holder_id)) order by d.sort, d.due nulls last)
                               from deliverables d where d.shoot_id = s.id), '[]'::jsonb))
                 order by s.day desc)
               from shoots s where s.id = any (v_shoots)), '[]'::jsonb),
    'reminders', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'kind', r.kind, 'at', r.created_at, 'done_at', r.done_at,
                          'title', case when v_money then r.title else public.pl_nomoney(r.title) end) order by r.done_at nulls first, r.created_at desc)
                          from (select * from deal_reminders r where v_l.notion_id is not null and r.lead_id = v_l.notion_id
                                 order by r.done_at nulls first, r.created_at desc limit 8) r), '[]'::jsonb),
    'notes', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'agent', a.name, 'kind', x.kind, 'at', x.at, 'link', x.link,
                          'title', case when v_money then x.title else public.pl_nomoney(x.title) end,
                          'body', case when v_owner then x.body end) order by x.at desc)
                          from (select * from agent_reports x where v_nid is not null and x.notion_id = v_nid order by x.at desc limit 10) x
                          join sales_agents a on a.id = x.agent_id), '[]'::jsonb),
    'agents', case when v_owner then coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name) order by a.sort, a.name)
                          from sales_agents a where a.active), '[]'::jsonb) end
  );
end;
$$;
revoke execute on function public.pipeline_deal(text, uuid) from public, anon;
grant execute on function public.pipeline_deal(text, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------- stuck count (Home, Remote, brief)

-- Server: { count, top: [{ reason, client, money }] } (top 3 by how bad).
create or replace function public.pl_stuck(as_of timestamptz default null, with_money boolean default true)
returns jsonb
language sql stable security definer set search_path = public as $$
  with r as (select * from public.pipeline_rows(as_of) r where r.stuck is not null and (with_money or not r.money_why))
  select jsonb_build_object('count', (select count(*) from r),
    'top', coalesce((select jsonb_agg(jsonb_build_object('reason', x.stuck, 'client', x.client, 'key', x.key) order by x.score desc, x.since nulls last, x.key)
                       from (select * from r order by r.score desc, r.since nulls last, r.key limit 3) x), '[]'::jsonb));
$$;
revoke execute on function public.pl_stuck(timestamptz, boolean) from public, anon, authenticated;
grant execute on function public.pl_stuck(timestamptz, boolean) to service_role;

-- The app: owner and partner (partner: money reasons left out unless partner_money). null for crew.
create or replace function public.pipeline_stuck()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not (public.is_owner() or public.is_partner()) then return null; end if;
  return public.pl_stuck(null, public.is_owner() or public.partner_sees_money());
end;
$$;
revoke execute on function public.pipeline_stuck() from public, anon;
grant execute on function public.pipeline_stuck() to authenticated, service_role;

-- ---------------------------------------------------------------- Nudge crew (owner)

-- One Inbox/push to whoever holds the part: upload the raw (shoot) or the edit's due date.
-- Once per part per 6 hours (TOO_SOON). Returns the first name.
create or replace function public.pipeline_nudge(ticket uuid)
returns text
language plpgsql security definer set search_path = public as $$
declare
  v_t tickets%rowtype;
  v_d0 date := public.central_today();
  v_ref text := 'pipe:' || ticket;
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  select * into v_t from tickets k where k.id = ticket;
  if not found or v_t.status not in ('grabbed', 'in_progress', 'done') then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
  if v_t.person_id is null then raise exception 'NO_PERSON' using errcode = 'P0001'; end if;
  if exists (select 1 from notifications n where n.person_id = v_t.person_id and n.kind = 'nudge' and n.ref = v_ref
               and n.created_at > now() - interval '6 hours') then
    raise exception 'TOO_SOON' using errcode = 'P0001';
  end if;
  if v_t.part = 'shoot' then
    perform public.notify(v_t.person_id, 'nudge', 'Upload the raw', 'Zuhayr: please upload the footage for ' || v_t.title || ' and tap Done uploading.',
                          '?tab=jobs&ticket=' || v_t.id, v_ref);
  else
    perform public.notify(v_t.person_id, 'nudge', 'Edit check-in',
                          'Zuhayr: how is ' || v_t.title || ' going?' || coalesce(' It is due ' || public.pl_when(v_t.due, v_d0) || '.', ''),
                          '?tab=edits&ticket=' || v_t.id, v_ref);
  end if;
  return public.first_name(v_t.person_id);
end;
$$;
revoke execute on function public.pipeline_nudge(uuid) from public, anon;
grant execute on function public.pipeline_nudge(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------- the 7:30 brief

-- ap_brief (0046) plus stuck and stuck_top. Everything else unchanged.
create or replace function public.ap_brief(at timestamptz default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  t timestamptz := coalesce(at, now());
  d0 date := (t at time zone 'America/Chicago')::date;
  out jsonb;
  st jsonb := public.pl_stuck(t, true);
begin
  with sh as (
    select s.id, s.title, s.day, s.start_time, s.call_time,
           (select string_agg(public.first_name(k.person_id), ' + ' order by public.first_name(k.person_id))
              from tickets k where k.shoot_id = s.id and k.part = 'shoot' and k.person_id is not null
               and k.status in ('grabbed', 'in_progress', 'done')) as crew
      from shoots s where s.status = 'scheduled' and s.day between d0 and d0 + 6
  ),
  unconf as (  -- crew on today's and tomorrow's shoots who haven't tapped Got it on the call time
    select distinct s.id, k.person_id from shoots s join tickets k on k.shoot_id = s.id and k.part = 'shoot'
       and k.person_id is not null and k.status in ('grabbed', 'in_progress')
     where s.status = 'scheduled' and s.day between d0 and d0 + 1
       and not exists (select 1 from shoot_confirms c where c.shoot_id = s.id and c.person_id = k.person_id
                         and c.call_time_seen = public.call_key(s.day, s.call_time, s.start_time))
  ),
  pay as (
    select l.*, public.cc_owed(l.pay_status, l.deposit, l.job_value, l.collected) as owed from leads_mirror l
     where coalesce(l.pay_status, '') ~ '(due|overdue)$' and coalesce(l.deal_stage, '') not in ('Lost', 'Closed-out')
  )
  select jsonb_build_object(
    'day', d0,
    'today', coalesce((select jsonb_agg(jsonb_build_object('title', title, 'time', coalesce(call_time, start_time), 'crew', crew)
                         order by public.shoot_start_at(day, start_time) nulls last) from sh where day = d0), '[]'::jsonb),
    'no_crew_week', (select count(*) from sh where crew is null),
    'unconfirmed', (select count(*) from unconf),
    'unconfirmed_names', coalesce((select string_agg(distinct public.first_name(person_id), ', ') from unconf), ''),
    'open_tickets', (select count(*) from tickets k where k.status = 'open' and not k.is_test
                       and coalesce(k.day, k.due, d0) >= d0),
    'deposits_due', (select count(*) from pay where pay_status like 'Deposit%' and coalesce(pay_due, d0) <= d0),
    'deposits_due_value', (select coalesce(sum(owed), 0) from pay where pay_status like 'Deposit%' and coalesce(pay_due, d0) <= d0),
    'money_late', (select count(*) from pay where pay_status like '%overdue' or pay_due < d0),
    'edits_due', (select count(*) from tickets k where k.part = 'edit' and not k.is_test
                    and k.status in ('open', 'grabbed', 'in_progress') and k.due between d0 and d0 + 2),
    'follow_ups', (select count(*) from leads_mirror l where l.warm and coalesce(l.status, '') not in ('Won', 'Lost')
                     and l.next_follow_up <= d0),
    'reminders', (select count(*) from deal_reminders r where r.done_at is null),
    'sync_problems', coalesce((select jsonb_agg(s.source order by s.source) from sync_state s where s.last_error is not null), '[]'::jsonb),
    'stuck', coalesce((st ->> 'count')::int, 0),
    'stuck_top', coalesce(st -> 'top', '[]'::jsonb)
  ) into out;
  return out;
end;
$$;
revoke execute on function public.ap_brief(timestamptz) from public, anon, authenticated;
grant execute on function public.ap_brief(timestamptz) to service_role;

-- ---------------------------------------------------------------- module

-- Owner and partner (the partner sees no money unless partner_money). In Zuhayr's bar at slot 3.
insert into public.modules (key, label, enabled, roles, sort, config)
values ('pipeline', 'Pipeline', true, '{owner,partner}', 6, '{"group":"Office","primary":{"owner":3},"built":"0057"}')
on conflict (key) do nothing;

-- Jobs leaves the owner's bar (Pipeline takes slot 3), only while it still has the 0032 slots.
update public.modules m set config = m.config || jsonb_build_object('primary', (m.config -> 'primary') - 'owner')
 where m.key = 'jobs' and m.config -> 'primary' = '{"owner":3,"crew":3,"editor":3}'::jsonb;
