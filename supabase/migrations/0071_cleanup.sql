-- 0071_cleanup.sql — F60: crew and sales data cleanup (brain handoff "2026-12-13 Crew and sales data
-- cleanup - to CrewHub App Builder", Zuhayr 12/13 9:55 PM).
--
--   1. Off the crew, not deleted: Julian (Juvsionz), Isa, Areiq, Josefa → people.active = false.
--      Inactive was already enforced everywhere (my_person_id(), is_owner(), is_partner() and
--      current_person() all check active, so RLS shows an inactive login nothing, and every picker:
--      Who's free, assign picker, crew load, Needs crew suggestions, filters p.active). New here:
--        * person_off_cleanup() (trigger on people.active true → false, also run once below): their
--          open offers expire, their future grey-ticket picks and Tentative pencils (crew_ids) are
--          cleared, and every ticket they hold from today on (Central) is let go. A shoot part goes
--          straight to the person Notion now names on that shoot (shoots.notion_crew, active people
--          only), else back to open. Past tickets, hours and pay are never touched, so the William
--          Matheny 12/10 shoot keeps Julian (and a guard skips it by name too).
--        * Stats crew utilization lists active people plus anyone who worked in the period.
--   2. Siraj is crew: one people row (role crew, Notion tag "Siraj", no login yet). He signs in from
--      the Slate link, picks "Siraj" on "Who are you?" (unclaimed_names) and Zuhayr taps Approve.
--      The Notion sync matches the tag by name (_shared/mapping.ts matchCrew).
--   3. Money "Booked" = retainers + confirmed one-offs (money_booked(from, to)):
--        retainers  money_retainers(): Slate's client_retainers (0046) plus the brain list
--                   (dash_inputs.json retainers in brain_snapshot.cc) for clients Slate doesn't have,
--                   once for each month whose 1st is in the range, if it started by the month's end.
--        one-offs   leads_mirror deals at Deposit / Booked / Delivered / Closed-out (or status Won), not
--                   monthly plans, on their job date: Deal date, else the shoot made from the lead,
--                   else the day they were won, else paid on.
--      Why Cockpit said $0 for December: it summed only leads that ENTERED Deposit/Booked this month
--      (deal_stage_log) and no retainers. Catrice and Ryan were booked before 12/1, and retainers never
--      change stage. Cockpit (cockpit_view) and Stats (stats_board) now both use money_booked().
--   4. Approve cards only show price-book prices (price_in_book): the price book's packages, edit-only
--      prices, the low-budget package, event rates and add-ons, or a price saved from the Quotes engine
--      in the last 120 days. A monthly plan must be a monthly package. Otherwise: a plan card is dropped,
--      a quote or client text becomes "Re-quote: <client>" with every $ figure taken out. A deal card
--      with no price left (Notion Job value cleared) is dropped. Five Star Parks ($450 monthly) and
--      Velocity ($350 monthly) are cleared here. Nothing on the phone caches cards (the service worker
--      never caches Supabase; Cockpit keeps no cards in localStorage), so they don't come back.
--   5. Decisions closed 12/13 (Sunday clashes, Diana who shoots, Elevation 12/6 + 12/8, Gregory
--      confirm, Email Manager cadence): dropped from the stored snapshot and agent questions here; from
--      now on brain-sync keeps only the decisions still open in Today.md (scripts/brain-snapshot.mjs).
--   6. Today strip (Cockpit 01): the next shoot that hasn't ended. End = end time, else start + hours,
--      else start + 2 h, Central time (shoot_end_at, cockpit_next). Was "started under 3 h ago".
--
-- cockpit_view() is cockpit_panel() with money.booked and next replaced. It wraps instead of
-- redefining cockpit_panel, so the Remote work in 0070 keeps its own copy of that function.
-- No new tables. Money stays owner-only (partner only through stats_board with partner_money).
-- Safe to run twice. Staging first; supabase/tests/rls.sql (section 71) must print RLS OK.

-- ---------------------------------------------------------------- 1. off the crew

-- An active person a Notion crew tag means: full name, notion_user, an alias, or the first name.
create or replace function public.crew_tag_person(tag text) returns uuid
language sql stable security definer set search_path = public as $$
  select p.id from people p
   where p.active and coalesce(trim(tag), '') <> ''
     and (lower(p.name) = lower(trim(tag)) or lower(coalesce(p.notion_user, '')) = lower(trim(tag))
          or exists (select 1 from unnest(p.notion_aliases) a where lower(a) = lower(trim(tag)))
          or lower(split_part(p.name, ' ', 1)) = lower(trim(tag)))
   order by (lower(p.name) = lower(trim(tag))) desc, p.created_at
   limit 1
$$;

-- Let go of what an inactive person holds from today on. Returns how many tickets moved.
create or replace function public.person_off_cleanup(pid uuid) returns int
language plpgsql security definer set search_path = public as $$
declare
  today date := public.central_today();
  t record;
  heir uuid;
  n int := 0;
begin
  if pid is null or exists (select 1 from people where id = pid and active) then return 0; end if;

  update ticket_offers set status = 'expired', updated_at = now() where person_id = pid and status = 'offered';
  update booking_proposals set person_id = null where person_id = pid and status = 'open';
  update shoots set crew_ids = array_remove(crew_ids, pid)
   where pid = any(crew_ids) and (day is null or day >= today) and status <> 'done';

  for t in
    select k.id, k.part, k.shoot_id, s.notion_crew
      from tickets k left join shoots s on s.id = k.shoot_id
     where k.person_id = pid and k.status in ('grabbed', 'in_progress')
       and coalesce(k.day, s.day, k.due) >= today              -- never a past job (hours and pay stay)
       and not ((coalesce(k.title, '') || ' ' || coalesce(s.title, '')) ~* 'matheny' and coalesce(k.day, s.day) <= date '2026-12-10')
     for update of k
  loop
    heir := null;
    if t.part = 'shoot' and t.shoot_id is not null then
      -- the first person Notion names on this shoot who is active and not already on it
      select x.who into heir
        from (select public.crew_tag_person(u.c) as who, u.o from unnest(coalesce(t.notion_crew, '{}')) with ordinality u(c, o)) x
       where x.who is not null and x.who <> pid
         and not exists (select 1 from tickets k2 where k2.shoot_id = t.shoot_id and k2.part = 'shoot' and k2.person_id = x.who
                           and k2.status in ('grabbed', 'in_progress', 'done'))
       order by x.o limit 1;
    end if;
    if heir is not null then
      update tickets set person_id = heir, status = 'grabbed', grabbed_at = now(), grab_announced_at = now() where id = t.id;
    else
      update tickets set person_id = null, status = 'open', grabbed_at = null where id = t.id;
    end if;
    delete from edits e where e.ticket_id = t.id and e.person_id = pid and e.status = 'Not started';
    n := n + 1;
  end loop;
  return n;
end;
$$;
revoke execute on function public.crew_tag_person(text), public.person_off_cleanup(uuid) from public, anon, authenticated;
grant execute on function public.crew_tag_person(text), public.person_off_cleanup(uuid) to service_role;

create or replace function public.people_off_trigger() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.active and not new.active then perform public.person_off_cleanup(new.id); end if;
  return null;
end;
$$;
revoke execute on function public.people_off_trigger() from public, anon, authenticated;
drop trigger if exists people_off_cleanup on public.people;
create trigger people_off_cleanup after update of active on public.people
  for each row execute function public.people_off_trigger();

-- 2. Siraj: on the crew, ready for Zuhayr's Approve (no login linked yet). An existing row is
-- turned on and gets the tag; owner / partner rows are left as they are.
update public.people p
   set active = true,
       role = case when p.role in ('owner', 'partner') then p.role else 'crew' end,
       notion_aliases = case when exists (select 1 from unnest(p.notion_aliases) a where lower(a) = 'siraj') then p.notion_aliases
                             else p.notion_aliases || array['Siraj'] end,
       brain_key = coalesce(p.brain_key, case when not exists (select 1 from public.people o where lower(o.brain_key) = 'siraj') then 'Siraj' end)
 where lower(p.name) = 'siraj' or lower(split_part(p.name, ' ', 1)) = 'siraj';
insert into public.people (name, role, active, notion_aliases, brain_key, role_note)
select 'Siraj', 'crew', true, array['Siraj'],
       case when not exists (select 1 from public.people o where lower(o.brain_key) = 'siraj') then 'Siraj' end, 'Crew'
 where not exists (select 1 from public.people p where lower(p.name) = 'siraj' or lower(split_part(p.name, ' ', 1)) = 'siraj');

-- The four off the crew (by name, tag or alias; crew rows only). Siraj first, so Julian's future
-- shoots that Notion now gives to Siraj go straight to him. A second run finds nobody active.
update public.people p set active = false
 where p.active and p.role = 'crew'
   and (lower(p.name) in ('julian', 'juvsionz', 'isa', 'areiq', 'josefa')
        or lower(split_part(p.name, ' ', 1)) in ('julian', 'isa', 'areiq', 'josefa')
        or lower(coalesce(p.notion_user, '')) = 'juvsionz'
        or exists (select 1 from unnest(p.notion_aliases) a where lower(a) = 'juvsionz'));

-- ---------------------------------------------------------------- 3. money: booked

-- Every retainer: Slate's list, then the brain's list for clients Slate doesn't have (an inactive
-- Slate row hides the brain's row too). since = the day it started (null: the day it was added).
create or replace function public.money_retainers()
returns table (client text, monthly numeric, since date, source text)
language sql stable security definer set search_path = public as $$
  select r.client, r.monthly, coalesce(r.since, (r.created_at at time zone 'America/Chicago')::date), 'slate'
    from client_retainers r where r.active
  union all
  select b.client, b.monthly, coalesce(b.since, (b.synced_at at time zone 'America/Chicago')::date), 'brain'
    from (select left(trim(x ->> 'client'), 120) as client,
                 case when (x ->> 'monthly_now') ~ '^\d+(\.\d+)?$' then (x ->> 'monthly_now')::numeric else 0 end as monthly,
                 case when (x ->> 'since') ~ '^\d{4}-\d{2}-\d{2}$' then (x ->> 'since')::date end as since,
                 coalesce(x ->> 'status', '') as status, s.synced_at
            from brain_snapshot s cross join jsonb_array_elements(public.cc_list(s.data -> 'cc' -> 'retainers')) x
           where s.id = 1) b
   where coalesce(b.client, '') <> ''
     and b.status !~* '(ended|stopped|paused|cancel|inactive|lost)'
     and not exists (select 1 from client_retainers r where lower(trim(r.client)) = lower(b.client))
$$;

-- Booked for a date range: each retainer once per month whose 1st is in the range (if it started by
-- that month's end) + confirmed one-off deals on their job date. Cockpit and Stats both read this.
create or replace function public.money_booked(d0 date, d1 date)
returns table (retainers numeric, one_offs numeric, total numeric)
language sql stable security definer set search_path = public as $$
  with mon as (
    select m::date as m0, (m + interval '1 month')::date - 1 as m1
      from generate_series(date_trunc('month', d0::timestamp), d1::timestamp, interval '1 month') m
     where m::date >= d0
  ),
  ret as (
    select coalesce(sum(r.monthly), 0) as v from mon join public.money_retainers() r on r.since <= mon.m1
  ),
  one as (
    select coalesce(sum(l.job_value), 0) as v
      from leads_mirror l
      left join lateral (select max(s.day) as day from shoot_leads sl join shoots s on s.id = sl.shoot_id
                          where public.pl_nid(sl.lead_notion_id) = public.pl_nid(l.notion_id) and s.status <> 'cancelled') sd on true
      left join lateral (select min(g.at) as at from deal_stage_log g
                          where g.lead_id = l.notion_id and g.stage in ('Deposit', 'Booked', 'Delivered', 'Closed-out')) w on true
     where coalesce(l.job_value, 0) > 0
       and (l.deal_stage in ('Deposit', 'Booked', 'Delivered', 'Closed-out') or (l.status = 'Won' and coalesce(l.deal_stage, '') <> 'Lost'))
       and coalesce(l.deal_type, '') !~* 'month|retainer|plan'
       and coalesce(l.deal_date, sd.day, (w.at at time zone 'America/Chicago')::date, l.paid_on) between d0 and d1
  )
  select ret.v, one.v, ret.v + one.v from ret, one
$$;
revoke execute on function public.money_retainers(), public.money_booked(date, date) from public, anon, authenticated;
grant execute on function public.money_retainers(), public.money_booked(date, date) to service_role;

-- ---------------------------------------------------------------- 4. Approve: price-book prices only

create or replace function public.pb_obj(j jsonb) returns jsonb
language sql immutable as $$ select case when jsonb_typeof(j) = 'object' then j else '{}'::jsonb end $$;

-- Is this a price from the price book? plan = it must be a monthly package (or a saved quote).
create or replace function public.price_in_book(amount numeric, plan boolean default false) returns boolean
language sql stable security definer set search_path = public as $$
  with b as (select book from price_book where id = 1),
  prices as (
    select (p.value ->> 'price')::numeric as v, coalesce(p.value ->> 'monthly', '') = 'true' as plan_ok
      from b cross join jsonb_each(public.pb_obj(b.book -> 'packages')) p where jsonb_typeof(p.value -> 'price') = 'number'
    union all
    select (e.value ->> 'price')::numeric, false
      from b cross join jsonb_each(public.pb_obj(b.book -> 'edit_only')) e where jsonb_typeof(e.value -> 'price') = 'number'
    union all
    select (b.book -> 'low_budget_package' ->> 'price')::numeric, false
      from b where jsonb_typeof(b.book -> 'low_budget_package' -> 'price') = 'number'
    union all
    select r.value::text::numeric, false
      from b cross join jsonb_each(public.pb_obj(b.book -> 'event_rates')) r where jsonb_typeof(r.value) = 'number'
    union all
    select a.value::text::numeric, false
      from b cross join jsonb_each(public.pb_obj(b.book -> 'addons')) a where jsonb_typeof(a.value) = 'number' and a.key !~ '_hours$'
    union all  -- a price the Quotes engine worked out from the book and Zuhayr saved
    select q.price, true from quotes q where q.price is not null and q.created_at > now() - interval '120 days'
  )
  select coalesce(amount > 0 and exists (select 1 from prices x where x.v = amount and (not plan or x.plan_ok)), false)
$$;
revoke execute on function public.price_in_book(numeric, boolean) from public, anon, authenticated;
grant execute on function public.price_in_book(numeric, boolean) to service_role;
grant execute on function public.pb_obj(jsonb) to authenticated, service_role;

-- 0065's card list, unchanged, under a new name; remote_card() below applies the price rule to it.
create or replace function public.remote_card_raw(k text default null)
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

revoke execute on function public.remote_card_raw(text) from public, anon, authenticated;
grant execute on function public.remote_card_raw(text) to service_role;

-- What Approve shows (Cockpit) and what an Approve / Edit / Reject press looks up (remote_press).
-- A price on a card (its amount, or a $ figure in its title) must be in the price book:
--   monthly plan at another price   dropped (it goes back to Deal Desk to re-quote)
--   quote or client text            "Re-quote: <client>", no amount, $ figures taken out of the text
--   deal with no price left         dropped (Notion Job value cleared)
create or replace function public.remote_card(k text default null)
returns table (key text, type text, title text, client text, to_who text, text text, amount numeric, agent_id uuid,
               agent text, link text, day date, at timestamptz)
language sql stable security definer set search_path = public as $$
  with r as (
    select c.*, c.key like 'deal:%' as is_deal, c.type = 'plan' as is_plan,
           array(select replace(m[1], ',', '')::numeric
                   from regexp_matches(coalesce(c.title, ''), '\$\s?([0-9][0-9,]*(?:\.[0-9]{1,2})?)', 'g') m) as title_prices
      from public.remote_card_raw(k) c
  ),
  j as (
    select r.*,
           (r.amount is null or public.price_in_book(r.amount, r.is_plan))
           and not exists (select 1 from unnest(r.title_prices) v where not public.price_in_book(v, r.is_plan)) as ok
      from r
  )
  select j.key, j.type,
         case when j.ok then j.title
              else 'Re-quote: ' || coalesce(j.client, trim(regexp_replace(j.title, '\$\s?[0-9][0-9,]*(\.[0-9]{1,2})?', '', 'g'))) end,
         j.client, j.to_who,
         case when j.ok or j.text is null then j.text
              else 'Not a price-book price. ' || regexp_replace(j.text, '\$\s?[0-9][0-9,]*(\.[0-9]{1,2})?(\s*(/|per|a)\s*(mo|month|hr|hour))?',
                                                                  '(price to re-quote)', 'gi') end,
         case when j.ok then j.amount end,
         j.agent_id, j.agent, j.link, j.day, j.at
    from j
   where not (j.is_deal and j.amount is null)
     and not (j.is_plan and not j.ok)
$$;
revoke execute on function public.remote_card(text) from public, anon, authenticated;
grant execute on function public.remote_card(text) to service_role;

-- The two pulled monthly plans (Notion Job value cleared, Next move says re-quote): their agent cards
-- close and the mirror loses the old price now, before the next Notion sync.
update public.agent_reports r set state = 'dismissed', decided_at = now()
 where r.state = 'open' and r.kind = 'task' and r.data ? 'approve'
   and (coalesce(r.data -> 'approve' ->> 'client', '') || ' ' || r.title) ~* '(five star parks|velocity)'
   and ((r.data -> 'approve' ->> 'kind') in ('plan', 'quote')
        or (r.title || ' ' || coalesce(r.data -> 'approve' ->> 'text', '') || ' ' || coalesce(r.data -> 'approve' ->> 'amount', '')) ~ '\m(450|350)\M');
update public.leads_mirror m set job_value = null
 where m.business ~* '(five star parks|velocity)' and m.deal_stage in ('Quoted', 'Yes')
   and m.job_value in (450, 350) and coalesce(m.deal_type, '') ~* 'month|retainer|plan';

-- ---------------------------------------------------------------- 5. decisions closed 12/13

-- The brain's decision list in the stored snapshot (brain-sync replaces it on its next run, now
-- filtered by Today.md), and agent questions still open on the same topics.
update public.brain_snapshot b
   set data = jsonb_set(b.data, '{decisions}',
         coalesce((select jsonb_agg(d order by n) from jsonb_array_elements(b.data -> 'decisions') with ordinality e(d, n)
                    where coalesce(d ->> 'key', '') not in ('overlap-1212-1213', 'diana-1212', 'elevation-past')
                      and coalesce(d ->> 'text', '') !~* '(clashes behind the locked jobs|diana h\.?,? sat 12/12|elevation 12/6 and 12/8|confirm crew for gregory|email manager cadence)'), '[]'::jsonb))
 where b.id = 1 and jsonb_typeof(b.data -> 'decisions') = 'array';
update public.agent_reports r set state = 'dismissed', decided_at = now()
 where r.state = 'open' and r.kind = 'task' and jsonb_typeof(r.data -> 'options') = 'array'
   and r.title ~* '(sun(day)?\M.*clash|clash.*(12/13|sun(day)?\M)|diana.*(who shoots|shoot)|elevation.*12/(6|8)|gregory.*confirm|confirm.*gregory|email manager.*cadence|cadence.*email manager)';

-- ---------------------------------------------------------------- 6. today strip

-- When a shoot ends: its end time (past midnight allowed, up to 8 h), else start + hours, else
-- start + 2 h. No start time: the end of that day. Central time.
create or replace function public.shoot_end_at(d date, st text, en text, est numeric) returns timestamptz
language plpgsql stable set search_path = public as $$
declare
  s timestamptz;
  e timestamptz;
begin
  if d is null then return null; end if;
  if coalesce(st, '') !~ '\d' then return ((d + 1)::timestamp at time zone 'America/Chicago'); end if;
  s := public.shoot_start_at(d, st);
  if coalesce(en, '') ~ '\d' then
    e := public.shoot_start_at(d, en);
    if e > s and e < ((d + 1)::timestamp at time zone 'America/Chicago') then return e; end if;
    e := public.shoot_start_at(d + 1, en);
    if e > s and e <= s + interval '8 hours' then return e; end if;
  end if;
  if coalesce(est, 0) > 0 then return s + make_interval(mins => (est * 60)::int); end if;
  return s + interval '2 hours';
end;
$$;
grant execute on function public.shoot_end_at(date, text, text, numeric) to authenticated, service_role;

-- Cockpit's Today strip at a moment: the first Scheduled shoot in the next 30 days that hasn't ended.
create or replace function public.cockpit_next(p_at timestamptz default now()) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', s.id, 'title', s.title, 'day', s.day, 'time', coalesce(s.call_time, s.start_time),
           'start', s.start_time, 'end', s.end_time, 'place', s.place, 'client', c.name,
           'ends_at', public.shoot_end_at(s.day, s.start_time, s.end_time, s.est_hours),
           'crew', (select string_agg(public.first_name(k.person_id), ', ' order by public.first_name(k.person_id))
                      from tickets k where k.shoot_id = s.id and k.part = 'shoot' and k.person_id is not null
                       and k.status in ('grabbed', 'in_progress', 'done')),
           'open', (select count(*) from tickets k where k.shoot_id = s.id and k.part = 'shoot' and k.status = 'open'))
    from shoots s left join clients c on c.id = s.client_id
   where s.status = 'scheduled'
     and s.day between (p_at at time zone 'America/Chicago')::date and (p_at at time zone 'America/Chicago')::date + 30
     and public.shoot_end_at(s.day, s.start_time, s.end_time, s.est_hours) > p_at
   order by s.day, public.shoot_start_at(s.day, s.start_time) nulls last, s.title
   limit 1
$$;
revoke execute on function public.cockpit_next(timestamptz) from public, anon, authenticated;
grant execute on function public.cockpit_next(timestamptz) to service_role;

-- The Remote screen's one call now: cockpit_panel() (0065, and whatever 0070 makes of it) with
-- money.booked (+ its two parts) from money_booked() and next from cockpit_next(). Owner only.
create or replace function public.cockpit_view() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  p jsonb;
  today date := public.central_today();
  b record;
begin
  if not public.is_owner() then return null; end if;
  p := public.cockpit_panel();
  if p is null then return null; end if;
  select * into b from public.money_booked(date_trunc('month', today::timestamp)::date,
                                           (date_trunc('month', today::timestamp) + interval '1 month')::date - 1);
  if jsonb_typeof(p -> 'money') = 'object' then
    p := jsonb_set(p, '{money}', (p -> 'money') || jsonb_build_object('booked', b.total, 'booked_retainers', b.retainers, 'booked_one_offs', b.one_offs));
  end if;
  return p || jsonb_build_object('next', coalesce(public.cockpit_next(now()), 'null'::jsonb));
end;
$$;
revoke execute on function public.cockpit_view() from public, anon;
grant execute on function public.cockpit_view() to authenticated, service_role;

-- ---------------------------------------------------------------- Stats: same booked, crew history

-- stats_board (0069) with: booked = money_booked() per window (+ booked_retainers / booked_one_offs),
-- won_value still the deals won in the window; mrr / retainers / projected from money_retainers();
-- crew = active people plus anyone with shifts or hours in the period.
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
           (select coalesce(sum(r.monthly), 0) from public.money_retainers() r where r.since <= w.w1) as mrr,
           (select count(*) from public.money_retainers() r where r.since <= w.w1) as retainers
      from w
      cross join lateral public.money_booked(w.w0, w.w1) bk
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
    'retainers_due', round((select coalesce(sum(r.monthly), 0) from public.money_retainers() r) * v_months),
    'projected', round(coalesce((select booked_one_offs from m where i = 7), 0)
                       + (select coalesce(sum(r.monthly), 0) from public.money_retainers() r) * v_months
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
