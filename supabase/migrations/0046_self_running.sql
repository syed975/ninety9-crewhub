-- 0046_self_running.sql — F29 Self-running ops ("Autopilot"): rule-based agent work moved into
-- Slate code, so it runs without an AI chat. Owner only, all of it (money and deals).
--
--   * autopilot_jobs: one row per job with Zuhayr's on/off switch and the last run. The jobs:
--       deal_clock        Deal Desk's follow-through timing → deal_reminders + one push
--       paid_to_notion    "Got it" on a deal writes the Notion Lead (Pay status, Collected, Paid on)
--       recurring_shoots  recurring_shoots rules → the next 6 weeks of Notion Shoots pages
--       owner_brief       7:30 AM brief by code: push + Inbox (+ Slack DM, counts only)
--       ops_digest        8:15 PM #ops digest by code (counts only). Off until Slack Manager's
--                         nightly digest is switched off, so #ops never gets two.
--     The edge side is supabase/functions/_shared/autopilot.ts, run by the 5-minute notion-sync.
--     Jobs that write to Notion or Slack run on the live project only (staging skips them).
--   * autopilot_marks: "done once" keys (brief:<day>, digest:<day>, recurring:<day>). Server writes.
--   * deal_reminders: owner tasks from the deal clock. One row per lead + kind + date, so a
--     reminder never repeats. Closed by Zuhayr (Done) or by the clock once it no longer applies.
--     NEVER sent to a client: code only says when; the message stays with the sales chats.
--   * deal_stage_log: every Deal stage a lead enters (trigger on leads_mirror), for the numbers
--     (quoted / booked this week).
--   * client_retainers: Zuhayr's retainer list with the monthly amount (replaces the hand-kept
--     dash_inputs.json retainers once it has rows; Command falls back to the brain list).
--   * recurring_shoots + recurring_made: weekly retainer shoot rules and which dates were made.
--   * deal_paid_marks gains notion_at / notion_error / notion_tries (Got it → Notion).
--   * autopilot_page(): the owner screen's one call. owner_brief(), ops_digest(),
--     autopilot_numbers(), retainer_mix(): owner (or server) reads.
--   * Module row "autopilot" (owner, group Office).
--
-- Safe to run twice. Staging first; supabase/tests/rls.sql must print RLS OK.

-- ---------------------------------------------------------------- tables

create table if not exists public.autopilot_jobs (
  key          text primary key check (key in ('deal_clock', 'paid_to_notion', 'recurring_shoots', 'owner_brief', 'ops_digest')),
  enabled      boolean not null default true,
  last_run_at  timestamptz,
  last_result  text,
  updated_at   timestamptz not null default now()
);
insert into public.autopilot_jobs (key, enabled) values
  ('deal_clock', true), ('paid_to_notion', true), ('recurring_shoots', true), ('owner_brief', true), ('ops_digest', false)
on conflict (key) do nothing;

create table if not exists public.autopilot_marks (
  key     text primary key check (length(key) between 1 and 120),
  made_at timestamptz not null default now()
);

create table if not exists public.deal_reminders (
  id         uuid primary key default gen_random_uuid(),
  lead_id    text not null check (length(lead_id) between 1 and 64),
  kind       text not null check (kind in ('kickoff', 'confirm', 'deposit_due', 'deposit_late', 'balance',
                                           'balance_late', 'monthly_late', 'review', 'plan_offer', 'stalled')),
  ref_day    date not null,
  deal       text not null,
  title      text not null,
  url        text,
  created_at timestamptz not null default now(),
  done_at    timestamptz,
  done_how   text check (done_how is null or done_how in ('owner', 'auto')),
  unique (lead_id, kind, ref_day)
);
create index if not exists deal_reminders_open_idx on public.deal_reminders (created_at desc) where done_at is null;

create table if not exists public.deal_stage_log (
  id      bigint generated always as identity primary key,
  lead_id text not null,
  stage   text not null,
  at      timestamptz not null default now()
);
create index if not exists deal_stage_log_at_idx on public.deal_stage_log (at desc);

create table if not exists public.client_retainers (
  id           uuid primary key default gen_random_uuid(),
  client       text not null check (length(trim(client)) between 1 and 120),
  monthly      numeric not null default 0 check (monthly >= 0 and monthly < 1000000),
  monthly_next numeric check (monthly_next is null or (monthly_next >= 0 and monthly_next < 1000000)),
  since        date,
  note         text check (note is null or length(note) <= 300),
  active       boolean not null default true,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create unique index if not exists client_retainers_client_key on public.client_retainers (lower(trim(client)));

create table if not exists public.recurring_shoots (
  id         uuid primary key default gen_random_uuid(),
  title      text not null check (length(trim(title)) between 1 and 120),   -- the Notion Shoot title
  weekdays   int[] not null check (cardinality(weekdays) between 1 and 7 and weekdays <@ array[1,2,3,4,5,6,7]),  -- 1 = Monday
  start_time text check (start_time is null or start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),     -- "18:00", Central
  hours      numeric not null default 2 check (hours > 0 and hours <= 16),
  kind       text check (kind is null or length(kind) <= 60),            -- Notion Type
  place      text check (place is null or length(place) <= 300),
  crew       text[] not null default '{}' check (cardinality(crew) <= 6), -- Notion Crew names; empty = open tickets
  from_day   date not null default public.central_today(),
  until_day  date,
  active     boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (until_day is null or until_day >= from_day)
);

create table if not exists public.recurring_made (
  rule_id   uuid not null references public.recurring_shoots (id) on delete cascade,
  day       date not null,
  notion_id text,
  how       text not null check (how in ('made', 'existing')),
  made_at   timestamptz not null default now(),
  primary key (rule_id, day)
);

alter table public.deal_paid_marks add column if not exists notion_at timestamptz;
alter table public.deal_paid_marks add column if not exists notion_error text;
alter table public.deal_paid_marks add column if not exists notion_tries int not null default 0;

-- ---------------------------------------------------------------- RLS: owner reads, nobody writes directly

do $$
declare t text;
begin
  foreach t in array array['autopilot_jobs', 'autopilot_marks', 'deal_reminders', 'deal_stage_log',
                           'client_retainers', 'recurring_shoots', 'recurring_made'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
    execute format('drop policy if exists %I on public.%I', t || '_owner_read', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_owner())', t || '_owner_read', t);
  end loop;
end $$;
grant usage, select on sequence public.deal_stage_log_id_seq to service_role;

-- Audit the owner's settings and lists (not the clock's own rows).
drop trigger if exists audit_autopilot_jobs on public.autopilot_jobs;
create trigger audit_autopilot_jobs after update of enabled on public.autopilot_jobs
  for each row execute function public.audit_row();
drop trigger if exists audit_client_retainers on public.client_retainers;
create trigger audit_client_retainers after insert or update or delete on public.client_retainers
  for each row execute function public.audit_row();
drop trigger if exists audit_recurring_shoots on public.recurring_shoots;
create trigger audit_recurring_shoots after insert or update or delete on public.recurring_shoots
  for each row execute function public.audit_row();
drop trigger if exists touch_client_retainers on public.client_retainers;
create trigger touch_client_retainers before update on public.client_retainers
  for each row execute function public.touch_updated_at();
drop trigger if exists touch_recurring_shoots on public.recurring_shoots;
create trigger touch_recurring_shoots before update on public.recurring_shoots
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------- stage log (trigger)

-- Each new Deal stage a lead enters, as the 5-minute Leads sync sees it.
create or replace function public.log_deal_stage() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.deal_stage is not null and (tg_op = 'INSERT' or new.deal_stage is distinct from old.deal_stage) then
    insert into deal_stage_log (lead_id, stage) values (new.notion_id, new.deal_stage);
  end if;
  return null;
end;
$$;
drop trigger if exists leads_mirror_stage_log on public.leads_mirror;
create trigger leads_mirror_stage_log after insert or update of deal_stage on public.leads_mirror
  for each row execute function public.log_deal_stage();
revoke execute on function public.log_deal_stage() from public, anon, authenticated;

-- ---------------------------------------------------------------- small helpers

create or replace function public.ap_owner() returns uuid
language sql stable security definer set search_path = public as $$
  select id from people where role = 'owner' and active order by created_at limit 1;
$$;
create or replace function public.ap_usd(n numeric) returns text
language sql immutable as $$ select '$' || to_char(round(coalesce(n, 0)), 'FM999,999,990') $$;
create or replace function public.ap_day(d date) returns text
language sql immutable as $$ select case when d is null then '' else to_char(d, 'Dy') || ' ' || extract(month from d) || '/' || extract(day from d) end $$;
create or replace function public.ap_on(k text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select enabled from autopilot_jobs where key = k), false);
$$;
revoke execute on function public.ap_owner(), public.ap_usd(numeric), public.ap_day(date), public.ap_on(text) from public, anon;
grant execute on function public.ap_owner(), public.ap_usd(numeric), public.ap_day(date), public.ap_on(text) to authenticated, service_role;

-- Server: note a job's run (shown on the Autopilot screen).
create or replace function public.autopilot_ran(job text, result text) returns void
language sql security definer set search_path = public as $$
  update autopilot_jobs set last_run_at = now(), last_result = left(result, 300), updated_at = now() where key = job;
$$;
-- Server: take a "done once" key. True = this caller got it (do the work); false = already done.
create or replace function public.autopilot_claim(k text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  insert into autopilot_marks (key) values (k) on conflict (key) do nothing;
  return found;
end;
$$;
-- Server: give a key back after the work failed, so the next run tries again.
create or replace function public.autopilot_unclaim(k text) returns void
language sql security definer set search_path = public as $$ delete from autopilot_marks where key = k $$;
revoke execute on function public.autopilot_ran(text, text), public.autopilot_claim(text), public.autopilot_unclaim(text) from public, anon, authenticated;
grant execute on function public.autopilot_ran(text, text), public.autopilot_claim(text), public.autopilot_unclaim(text) to service_role;

-- ---------------------------------------------------------------- deal clock

-- What the clock says right now, one row per (lead, kind, ref_day). Pure read of the mirror.
create or replace function public.deal_clock_due(at timestamptz default null)
returns table (lead_id text, kind text, ref_day date, deal text, title text, url text)
language sql stable security definer set search_path = public as $$
  with t as (select coalesce(at, now()) as now_at, (coalesce(at, now()) at time zone 'America/Chicago')::date as d0),
  l as (
    select m.*, greatest(0, coalesce(m.job_value, 0) - coalesce(m.collected, 0)) as left_to_pay
      from leads_mirror m where m.deal_stage is not null and m.deal_stage <> 'Lost'
  )
  select l.notion_id, 'kickoff', l.deal_date, l.business,
         'Kickoff: ' || l.business || ' shoots ' || public.ap_day(l.deal_date) || '. Send time, spot and phone.', l.url
    from l, t where l.deal_stage in ('Approved', 'Signed', 'Deposit', 'Booked') and l.deal_date = t.d0 + 2
  union all
  select l.notion_id, 'confirm', l.deal_date, l.business, 'Confirm with ' || l.business || ' for tomorrow.', l.url
    from l, t where l.deal_stage in ('Approved', 'Signed', 'Deposit', 'Booked') and l.deal_date = t.d0 + 1
  union all
  select l.notion_id, 'deposit_due', l.pay_due, l.business, 'Deposit due today: ' || l.business || ' ' || public.ap_usd(l.deposit), l.url
    from l, t where l.pay_status = 'Deposit due' and l.pay_due = t.d0
  union all
  select l.notion_id, 'deposit_late', l.pay_due, l.business,
         'Deposit overdue: ' || l.business || ' ' || public.ap_usd(l.deposit) || ' (due ' || public.ap_day(l.pay_due) || ')', l.url
    from l, t where l.pay_status in ('Deposit due', 'Deposit overdue') and l.pay_due < t.d0
  union all
  select l.notion_id, 'balance', l.deal_date, l.business,
         'Ask ' || l.business || ' for the balance before delivery (' || public.ap_usd(l.left_to_pay) || ').', l.url
    from l, t where l.pay_status = 'Deposit paid' and l.deal_stage in ('Deposit', 'Booked') and l.deal_date < t.d0
  union all
  select l.notion_id, 'balance_late', l.pay_due, l.business,
         'Balance overdue: ' || l.business || ' ' || public.ap_usd(l.left_to_pay) || ' (due ' || public.ap_day(l.pay_due) || ')', l.url
    from l, t where l.pay_status in ('Balance due', 'Balance overdue') and l.pay_due < t.d0
  union all
  select l.notion_id, 'monthly_late', l.pay_due, l.business,
         'Monthly payment overdue: ' || l.business || ' (due ' || public.ap_day(l.pay_due) || ')', l.url
    from l, t where l.pay_status in ('Monthly due', 'Monthly overdue') and l.pay_due < t.d0
  union all
  select l.notion_id, 'review', coalesce(l.deal_date, date '2000-01-01'), l.business, 'Delivered: ask ' || l.business || ' for a review.', l.url
    from l where l.deal_stage = 'Delivered'
  union all
  -- 7 days after the review reminder, one-off clients only (deal type not Retainer).
  select l.notion_id, 'plan_offer', r.ref_day, l.business, 'Offer ' || l.business || ' a monthly plan.', l.url
    from l join deal_reminders r on r.lead_id = l.notion_id and r.kind = 'review', t
   where l.deal_stage in ('Delivered', 'Closed-out') and coalesce(l.deal_type, '') !~* 'retainer'
     and r.created_at <= t.now_at - interval '7 days'
  union all
  select l.notion_id, 'stalled', (l.edited_at at time zone 'America/Chicago')::date, l.business,
         'No move on ' || l.business || ' (' || l.deal_stage || ') in 7 days: nurture or Lost?', l.url
    from l, t where l.deal_stage in ('Warm', 'Quoted', 'Yes', 'Approved', 'Signed') and l.edited_at < t.now_at - interval '7 days';
$$;

-- Server: run the clock. 8 AM–9 PM Central only. New reminders → deal_reminders and ONE push
-- to Zuhayr per run. Open reminders that no longer apply close themselves (except review and
-- plan offer, which wait for Done). Returns how many are new.
create or replace function public.deal_clock(at timestamptz default null)
returns int
language plpgsql security definer set search_path = public as $$
declare
  t timestamptz := coalesce(at, now());
  hr int := extract(hour from t at time zone 'America/Chicago')::int;
  n int := 0;
  first text;
  owner_id uuid := public.ap_owner();
begin
  if not public.ap_on('deal_clock') then return 0; end if;
  if hr < 8 or hr >= 21 then return 0; end if;

  update deal_reminders r set done_at = t, done_how = 'auto'
   where r.done_at is null and r.kind not in ('review', 'plan_offer')
     and not exists (select 1 from public.deal_clock_due(t) d where d.lead_id = r.lead_id and d.kind = r.kind and d.ref_day = r.ref_day);

  with ins as (
    insert into deal_reminders (lead_id, kind, ref_day, deal, title, url, created_at)
    select d.lead_id, d.kind, d.ref_day, d.deal, left(d.title, 300), d.url, t from public.deal_clock_due(t) d
    on conflict (lead_id, kind, ref_day) do nothing
    returning title
  )
  select count(*), min(title) into n, first from ins;

  if n > 0 and owner_id is not null then
    perform public.notify(owner_id, 'deal', case when n = 1 then 'Deal reminder' else n || ' deal reminders' end,
                          case when n = 1 then first else first || ' And ' || (n - 1) || ' more.' end,
                          '?tab=autopilot', 'dealclock:' || to_char(t, 'YYYY-MM-DD HH24'));
  end if;
  perform public.autopilot_ran('deal_clock', n || ' new reminder(s)');
  return n;
end;
$$;
revoke execute on function public.deal_clock_due(timestamptz), public.deal_clock(timestamptz) from public, anon, authenticated;
grant execute on function public.deal_clock_due(timestamptz), public.deal_clock(timestamptz) to service_role;

-- ---------------------------------------------------------------- the brief and the digest

-- Zuhayr's morning brief, built from the database. ap_brief: server (no check); owner_brief:
-- the same for the owner screen, null for everyone else. at: the time to act as.
create or replace function public.ap_brief(at timestamptz default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  t timestamptz := coalesce(at, now());
  d0 date := (t at time zone 'America/Chicago')::date;
  out jsonb;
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
    'sync_problems', coalesce((select jsonb_agg(s.source order by s.source) from sync_state s where s.last_error is not null), '[]'::jsonb)
  ) into out;
  return out;
end;
$$;

-- The 8:15 PM #ops digest: counts only (no client names, no amounts). ap_digest: server;
-- ops_digest: owner.
create or replace function public.ap_digest(at timestamptz default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  t timestamptz := coalesce(at, now());
  d0 date := (t at time zone 'America/Chicago')::date;
  t0 timestamptz := d0::timestamp at time zone 'America/Chicago';
begin
  return jsonb_build_object(
    'day', d0,
    'shoots_today', (select count(*) from shoots s where s.day = d0 and s.status in ('scheduled', 'done')),
    'shoots_tomorrow', (select count(*) from shoots s where s.day = d0 + 1 and s.status = 'scheduled'),
    'tomorrow_no_crew', (select count(*) from shoots s where s.day = d0 + 1 and s.status = 'scheduled'
                           and not exists (select 1 from tickets k where k.shoot_id = s.id and k.part = 'shoot'
                                             and k.person_id is not null and k.status in ('grabbed', 'in_progress', 'done'))),
    'open_tickets', (select count(*) from tickets k where k.status = 'open' and not k.is_test and coalesce(k.day, k.due, d0) >= d0),
    'edits_due', (select count(*) from tickets k where k.part = 'edit' and not k.is_test
                    and k.status in ('open', 'grabbed', 'in_progress') and k.due between d0 and d0 + 2),
    'booked_today', (select count(distinct g.lead_id) from deal_stage_log g where g.stage = 'Booked' and g.at >= t0),
    'lost_today', (select count(distinct g.lead_id) from deal_stage_log g where g.stage = 'Lost' and g.at >= t0),
    'money_open', (select count(*) from leads_mirror l where coalesce(l.pay_status, '') ~ '(due|overdue)$'
                     and coalesce(l.deal_stage, '') not in ('Lost', 'Closed-out')),
    'reminders', (select count(*) from deal_reminders r where r.done_at is null),
    'sync_problems', coalesce((select jsonb_agg(s.source order by s.source) from sync_state s where s.last_error is not null), '[]'::jsonb));
end;
$$;
create or replace function public.owner_brief(at timestamptz default null) returns jsonb
language sql stable security definer set search_path = public as $$
  select case when public.is_owner() then public.ap_brief(at) end;
$$;
create or replace function public.ops_digest(at timestamptz default null) returns jsonb
language sql stable security definer set search_path = public as $$
  select case when public.is_owner() then public.ap_digest(at) end;
$$;
revoke execute on function public.ap_brief(timestamptz), public.ap_digest(timestamptz) from public, anon, authenticated;
grant execute on function public.ap_brief(timestamptz), public.ap_digest(timestamptz) to service_role;
revoke execute on function public.owner_brief(timestamptz), public.ops_digest(timestamptz) from public, anon;
grant execute on function public.owner_brief(timestamptz), public.ops_digest(timestamptz) to authenticated, service_role;

-- ---------------------------------------------------------------- numbers and retainers

-- Pipeline numbers from the Leads mirror and the stage log (Command's numbers without the
-- AI-kept JSON). Owner only; null for everyone else.
create or replace function public.autopilot_numbers(at timestamptz default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  t timestamptz := coalesce(at, now());
  d0 date := (t at time zone 'America/Chicago')::date;
  wk date := d0 - (extract(isodow from d0)::int - 1);
  wk0 timestamptz := wk::timestamp at time zone 'America/Chicago';
begin
  if not public.is_owner() then return null; end if;
  return jsonb_build_object(
    'week', wk,
    'stages', coalesce((select jsonb_agg(jsonb_build_object('stage', s.st, 'deals', s.n, 'value', s.v) order by s.i)
        from (select x.st, x.i, count(l.notion_id) as n, coalesce(sum(l.job_value), 0) as v
                from unnest(array['Warm', 'Quoted', 'Yes', 'Approved', 'Signed', 'Deposit', 'Booked', 'Delivered']) with ordinality as x(st, i)
                left join leads_mirror l on l.deal_stage = x.st
               group by x.st, x.i) s), '[]'::jsonb),
    'quoted_week', (select coalesce(sum(l.job_value), 0) from leads_mirror l
                     where exists (select 1 from deal_stage_log g where g.lead_id = l.notion_id and g.stage = 'Quoted' and g.at >= wk0)),
    'booked_week', (select coalesce(sum(l.job_value), 0) from leads_mirror l
                     where exists (select 1 from deal_stage_log g where g.lead_id = l.notion_id and g.stage = 'Booked' and g.at >= wk0)),
    'collected_week', (select coalesce(sum(l.collected), 0) from leads_mirror l where l.paid_on >= wk),
    -- Close rate by source: won = Booked / Delivered / Closed-out (or Status Won), lost = Lost.
    'sources', coalesce((select jsonb_agg(jsonb_build_object('source', x.src, 'won', x.won, 'lost', x.lost,
                  'rate', case when x.won + x.lost > 0 then round(100.0 * x.won / (x.won + x.lost)) end) order by x.won + x.lost desc, x.src)
        from (select coalesce(l.source, 'Unknown') as src,
                     count(*) filter (where l.deal_stage in ('Booked', 'Delivered', 'Closed-out') or l.status = 'Won') as won,
                     count(*) filter (where l.deal_stage = 'Lost' or l.status = 'Lost') as lost
                from leads_mirror l group by 1) x where x.won + x.lost > 0), '[]'::jsonb),
    'since', (select min(g.at) from deal_stage_log g));
end;
$$;

-- Retainers in the shape Command's money mix uses. null when the list is empty (Command then
-- keeps the brain's dash_inputs list). Owner only.
create or replace function public.retainer_mix()
returns jsonb
language sql stable security definer set search_path = public as $$
  select case when not public.is_owner() or not exists (select 1 from client_retainers where active) then null
    else jsonb_build_object(
      'now', (select coalesce(sum(monthly), 0) from client_retainers where active),
      'jan', (select coalesce(sum(coalesce(monthly_next, monthly)), 0) from client_retainers where active),
      'rows', (select jsonb_agg(jsonb_build_object('client', client, 'monthly_now', monthly, 'monthly_jan', coalesce(monthly_next, monthly),
                 'status', 'Active', 'since', since, 'note', note) order by monthly desc, client) from client_retainers where active)) end;
$$;
revoke execute on function public.autopilot_numbers(timestamptz), public.retainer_mix() from public, anon;
grant execute on function public.autopilot_numbers(timestamptz), public.retainer_mix() to authenticated, service_role;

-- ---------------------------------------------------------------- owner writes

create or replace function public.cc_autopilot_set(job text, enabled boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  update autopilot_jobs a set enabled = coalesce(cc_autopilot_set.enabled, false), updated_at = now() where a.key = job;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
end;
$$;

create or replace function public.cc_reminder_done(id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  update deal_reminders r set done_at = now(), done_how = 'owner' where r.id = cc_reminder_done.id and r.done_at is null;
end;
$$;

-- Add or change a retainer (id null = new). active false hides it from the totals.
create or replace function public.cc_retainer_save(id uuid, client text, monthly numeric, monthly_next numeric default null,
                                                   since date default null, note text default null, active boolean default true)
returns uuid
language plpgsql security definer set search_path = public as $$
declare rid uuid := cc_retainer_save.id;
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  if coalesce(trim(client), '') = '' then raise exception 'NO_CLIENT' using errcode = 'P0001'; end if;
  if rid is null then
    insert into client_retainers (client, monthly, monthly_next, since, note, active)
    values (trim(client), coalesce(monthly, 0), monthly_next, since, nullif(trim(coalesce(note, '')), ''), coalesce(active, true))
    returning client_retainers.id into rid;
  else
    update client_retainers r set client = trim(cc_retainer_save.client), monthly = coalesce(cc_retainer_save.monthly, 0),
           monthly_next = cc_retainer_save.monthly_next, since = cc_retainer_save.since,
           note = nullif(trim(coalesce(cc_retainer_save.note, '')), ''), active = coalesce(cc_retainer_save.active, true)
     where r.id = rid;
    if not found then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
  end if;
  return rid;
end;
$$;

create or replace function public.cc_retainer_delete(id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  delete from client_retainers r where r.id = cc_retainer_delete.id;
end;
$$;

-- Add or change a recurring shoot rule (id null = new). Already-made dates stay made.
create or replace function public.cc_recurring_save(id uuid, title text, weekdays int[], start_time text, hours numeric,
                                                    kind text default null, place text default null, crew text[] default '{}',
                                                    from_day date default null, until_day date default null, active boolean default true)
returns uuid
language plpgsql security definer set search_path = public as $$
declare rid uuid := cc_recurring_save.id;
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  if coalesce(trim(title), '') = '' then raise exception 'NO_TITLE' using errcode = 'P0001'; end if;
  if rid is null then
    insert into recurring_shoots (title, weekdays, start_time, hours, kind, place, crew, from_day, until_day, active)
    values (trim(title), weekdays, nullif(trim(coalesce(start_time, '')), ''), coalesce(hours, 2), nullif(trim(coalesce(kind, '')), ''),
            nullif(trim(coalesce(place, '')), ''), coalesce(crew, '{}'), coalesce(from_day, public.central_today()), until_day, coalesce(active, true))
    returning recurring_shoots.id into rid;
  else
    update recurring_shoots r set title = trim(cc_recurring_save.title), weekdays = cc_recurring_save.weekdays,
           start_time = nullif(trim(coalesce(cc_recurring_save.start_time, '')), ''), hours = coalesce(cc_recurring_save.hours, 2),
           kind = nullif(trim(coalesce(cc_recurring_save.kind, '')), ''), place = nullif(trim(coalesce(cc_recurring_save.place, '')), ''),
           crew = coalesce(cc_recurring_save.crew, '{}'), from_day = coalesce(cc_recurring_save.from_day, r.from_day),
           until_day = cc_recurring_save.until_day, active = coalesce(cc_recurring_save.active, true)
     where r.id = rid;
    if not found then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
  end if;
  return rid;
end;
$$;

create or replace function public.cc_recurring_delete(id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  delete from recurring_shoots r where r.id = cc_recurring_delete.id;  -- Notion pages already made stay
end;
$$;

revoke execute on function public.cc_autopilot_set(text, boolean), public.cc_reminder_done(uuid),
  public.cc_retainer_save(uuid, text, numeric, numeric, date, text, boolean), public.cc_retainer_delete(uuid),
  public.cc_recurring_save(uuid, text, int[], text, numeric, text, text, text[], date, date, boolean), public.cc_recurring_delete(uuid)
  from public, anon;
grant execute on function public.cc_autopilot_set(text, boolean), public.cc_reminder_done(uuid),
  public.cc_retainer_save(uuid, text, numeric, numeric, date, text, boolean), public.cc_retainer_delete(uuid),
  public.cc_recurring_save(uuid, text, int[], text, numeric, text, text, text[], date, date, boolean), public.cc_recurring_delete(uuid)
  to authenticated, service_role;

-- ---------------------------------------------------------------- recurring shoots (server)

-- Dates the rules want in the next `days` days that aren't made yet. existing = Slate already
-- has a shoot with that title on that day (typed into Notion by hand): marked, not made again.
create or replace function public.recurring_plan(from_day date default null, days int default 42)
returns table (rule_id uuid, day date, title text, start_time text, hours numeric, kind text, place text, crew text[], existing boolean)
language sql stable security definer set search_path = public as $$
  select r.id, g.d::date, r.title, r.start_time, r.hours, r.kind, r.place, r.crew,
         exists (select 1 from shoots s where s.day = g.d::date and lower(trim(s.title)) = lower(trim(r.title)) and s.status <> 'cancelled')
    from recurring_shoots r
    cross join generate_series(coalesce(recurring_plan.from_day, public.central_today()),
                               coalesce(recurring_plan.from_day, public.central_today()) + least(greatest(days, 1), 90) - 1, interval '1 day') g(d)
   where r.active and extract(isodow from g.d)::int = any (r.weekdays)
     and g.d::date >= r.from_day and (r.until_day is null or g.d::date <= r.until_day)
     and not exists (select 1 from recurring_made m where m.rule_id = r.id and m.day = g.d::date)
   order by g.d, r.title;
$$;

create or replace function public.recurring_mark(rule uuid, day date, notion_id text, how text) returns void
language sql security definer set search_path = public as $$
  insert into recurring_made (rule_id, day, notion_id, how) values (rule, day, notion_id, how)
  on conflict (rule_id, day) do nothing;
$$;
revoke execute on function public.recurring_plan(date, int), public.recurring_mark(uuid, date, text, text) from public, anon, authenticated;
grant execute on function public.recurring_plan(date, int), public.recurring_mark(uuid, date, text, text) to service_role;

-- ---------------------------------------------------------------- Got it → Notion (server)

-- Marks the sync should write to Notion: not written yet, fewer than 3 failed tries, and the
-- lead still shows the Pay status Zuhayr tapped on. With the lead's current values.
create or replace function public.paid_marks_to_write()
returns table (lead_id text, pay_status text, amount numeric, deal_stage text, collected numeric)
language sql stable security definer set search_path = public as $$
  select m.lead_id, m.pay_status, m.amount, l.deal_stage, l.collected
    from deal_paid_marks m join leads_mirror l on l.notion_id = m.lead_id and l.pay_status is not distinct from m.pay_status
   where m.notion_at is null and m.notion_tries < 3
   order by m.marked_at;
$$;

-- After the Notion write: the mark is done (kept 2 days so brain-sync still exports it), and
-- the mirror shows the new values at once. error: the write failed (tried again next run, 3 max).
create or replace function public.paid_mark_written(lead text, error text default null, new_status text default null,
                                                    new_stage text default null, new_collected numeric default null)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if error is not null then
    update deal_paid_marks set notion_tries = notion_tries + 1, notion_error = left(error, 300) where lead_id = lead;
    return;
  end if;
  update deal_paid_marks set notion_at = now(), notion_error = null where lead_id = lead;
  update leads_mirror set pay_status = coalesce(new_status, pay_status), deal_stage = coalesce(new_stage, deal_stage),
         collected = coalesce(new_collected, collected), paid_on = public.central_today()
   where notion_id = lead;
end;
$$;
revoke execute on function public.paid_marks_to_write(), public.paid_mark_written(text, text, text, text, numeric) from public, anon, authenticated;
grant execute on function public.paid_marks_to_write(), public.paid_mark_written(text, text, text, text, numeric) to service_role;

-- Clears "Got it" marks once the lead's Pay status has moved on, except marks Slate itself
-- wrote to Notion in the last 2 days (brain-sync exports those to the brain first).
create or replace function public.tidy_paid_marks() returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  delete from deal_paid_marks m
   where (m.notion_at is null or m.notion_at < now() - interval '2 days')
     and not exists (select 1 from leads_mirror l where l.notion_id = m.lead_id
                       and l.pay_status is not distinct from m.pay_status);
  get diagnostics n = row_count;
  return n;
end;
$$;
revoke execute on function public.tidy_paid_marks() from public, anon, authenticated;
grant execute on function public.tidy_paid_marks() to service_role;

-- ---------------------------------------------------------------- the screen's one call

create or replace function public.autopilot_page()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_owner() then return null; end if;
  return jsonb_build_object(
    'jobs', coalesce((select jsonb_agg(jsonb_build_object('key', j.key, 'enabled', j.enabled, 'last_run_at', j.last_run_at,
              'last_result', j.last_result) order by array_position(array['deal_clock', 'paid_to_notion', 'recurring_shoots', 'owner_brief', 'ops_digest'], j.key))
              from autopilot_jobs j), '[]'::jsonb),
    'reminders', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'kind', r.kind, 'deal', r.deal, 'title', r.title,
              'url', r.url, 'created_at', r.created_at) order by r.created_at desc)
              from (select * from deal_reminders where done_at is null order by created_at desc limit 60) r), '[]'::jsonb),
    'brief', public.owner_brief(),
    'numbers', public.autopilot_numbers(),
    'retainers', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'client', r.client, 'monthly', r.monthly,
              'monthly_next', r.monthly_next, 'since', r.since, 'note', r.note, 'active', r.active)
              order by r.active desc, r.monthly desc, r.client) from client_retainers r), '[]'::jsonb),
    'recurring', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'title', r.title, 'weekdays', to_jsonb(r.weekdays),
              'start_time', r.start_time, 'hours', r.hours, 'kind', r.kind, 'place', r.place, 'crew', to_jsonb(r.crew),
              'from_day', r.from_day, 'until_day', r.until_day, 'active', r.active,
              'made', (select count(*) from recurring_made m where m.rule_id = r.id),
              'last_day', (select max(m.day) from recurring_made m where m.rule_id = r.id))
              order by r.active desc, r.title) from recurring_shoots r), '[]'::jsonb),
    'paid', coalesce((select jsonb_agg(jsonb_build_object('lead_id', m.lead_id, 'deal', m.deal, 'notion_at', m.notion_at,
              'notion_error', m.notion_error, 'tries', m.notion_tries) order by m.marked_at desc)
              from deal_paid_marks m), '[]'::jsonb));
end;
$$;
revoke execute on function public.autopilot_page() from public, anon;
grant execute on function public.autopilot_page() to authenticated, service_role;

-- ---------------------------------------------------------------- module

insert into public.modules (key, label, enabled, roles, sort, config)
values ('autopilot', 'Autopilot', true, '{owner}', 11, '{"group":"Office","built":"0046"}')
on conflict (key) do nothing;
