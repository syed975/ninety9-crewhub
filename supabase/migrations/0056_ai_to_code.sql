-- 0056_ai_to_code.sql — F38: the rest of the rule-based AI duties move into Slate (brain
-- "Systems/CrewHub App/AI-to-code audit.md", specs S1–S5 and S7). AI stays on sales and research.
-- Every new job has an Autopilot switch (Slate → Autopilot, and Remote's Autopilot group).
--
--   S1 pay_status         Notion Leads Pay status by code: Deposit paid + deal date passed →
--                         Balance due; Deposit due / Balance due past Pay due → Deposit overdue /
--                         Balance overdue. Queued once per lead + new status + date in lead_writes;
--                         the 5-minute sync writes it (live project only), only if the Lead still
--                         shows the status we expect (checked in the mirror AND on the Notion page),
--                         3 tries, errors shown in Autopilot. Default ON.
--   S2 stalled_writes     The stalled deal reminder gets "Nurture 14 days" / "Lost" (owner only,
--                         10 s Undo in the app before anything is sent). Nurture: Deal stage Nurture
--                         if Notion has that option (else the stage stays) and Next follow-up =
--                         today + 14; Lost: Deal stage Lost. Same lead_writes path and safety.
--   S3 intake_match       New Booking Intake rows → a Lead by email, then phone, then the full
--                         business name (ab_name_key, 0055). Match: the intake is set Reviewed in
--                         Notion (only while it still says New), linked to the lead, and Sales desk
--                         gets "Intake matched: <name>". No match: "New intake: <name>". Once per
--                         intake. Never replies to anyone. Lead email/phone are kept only as
--                         SHA-256 keys (leads_mirror.email_key / phone_key), never readable.
--   S4 followup_list      Sales desk → Due today: Leads with Next follow-up <= today, grouped by
--                         agent (Owner chat). brain-sync also writes .tools/state/followups-due.json
--                         (prod only) so the sales chats read one list.
--   S5 team_last_log      brain-sync reads "## <Role>, <time>" headers in today's and yesterday's
--                         Logs/ and sends one status row per role through agent_feed_import (0054);
--                         sales_agents.last_report_at keeps the newest report time.
--   S7 ticket_escalation  An open shoot ticket with no taker 48 h after posting, or 72 h before the
--                         shoot → one owner reminder (deal_reminders kind 'ticket_open') + push,
--                         8 AM–9 PM. Once per ticket; closes itself once someone has it.
--
-- New tables (owner read only, server writes): lead_writes, intake_matches, desk_items.
-- Money (pay status, deals) is owner only. Partner and crew never read any of it.
-- Safe to run twice. Staging first; supabase/tests/rls.sql must print RLS OK.

-- ---------------------------------------------------------------- 0055's name key (same body)

-- Same as 0055_autobook_full_name.sql, repeated so this file also works where 0055 hasn't run yet.
create or replace function public.ab_name_key(n text) returns text
language sql immutable set search_path = public as $$
  select nullif(regexp_replace(lower(coalesce(n, '')), '[^a-z0-9]+', '', 'g'), '');
$$;
revoke execute on function public.ab_name_key(text) from public, anon;
grant execute on function public.ab_name_key(text) to authenticated, service_role;

-- ---------------------------------------------------------------- Autopilot switches

alter table public.autopilot_jobs drop constraint if exists autopilot_jobs_key_check;
alter table public.autopilot_jobs add constraint autopilot_jobs_key_check check (key in (
  'deal_clock', 'paid_to_notion', 'recurring_shoots', 'owner_brief', 'ops_digest',
  'pay_status', 'stalled_writes', 'intake_match', 'followup_list', 'team_last_log', 'ticket_escalation'));
insert into public.autopilot_jobs (key, enabled) values
  ('pay_status', true), ('stalled_writes', true), ('intake_match', true), ('followup_list', true),
  ('team_last_log', true), ('ticket_escalation', true)
on conflict (key) do nothing;

alter table public.deal_reminders drop constraint if exists deal_reminders_kind_check;
alter table public.deal_reminders add constraint deal_reminders_kind_check check (kind in (
  'kickoff', 'confirm', 'deposit_due', 'deposit_late', 'balance', 'balance_late', 'monthly_late',
  'review', 'plan_offer', 'stalled', 'ticket_open'));

-- ---------------------------------------------------------------- contact keys (S3)

-- An email or phone as a match key: SHA-256 of the normal form, so the value itself is never
-- stored for leads. Email: trimmed, lower case, must have an @. Phone: the last 10 digits (US),
-- at least 10. The Edge Function makes the same keys (_shared/lead_keys.ts).
create or replace function public.ab_email_key(e text) returns text
language sql immutable set search_path = public as $$
  select case when x ~ '^[^@\s]+@[^@\s]+$' then encode(sha256(convert_to(x, 'UTF8')), 'hex') end
    from (select lower(trim(coalesce(e, ''))) as x) s;
$$;
create or replace function public.ab_phone_key(p text) returns text
language sql immutable set search_path = public as $$
  select case when length(d) >= 10 then encode(sha256(convert_to(right(d, 10), 'UTF8')), 'hex') end
    from (select regexp_replace(coalesce(p, ''), '[^0-9]', '', 'g') as d) s;
$$;
revoke execute on function public.ab_email_key(text), public.ab_phone_key(text) from public, anon, authenticated;
grant execute on function public.ab_email_key(text), public.ab_phone_key(text) to service_role;

alter table public.leads_mirror add column if not exists email_key text check (email_key is null or email_key ~ '^[0-9a-f]{64}$');
alter table public.leads_mirror add column if not exists phone_key text check (phone_key is null or phone_key ~ '^[0-9a-f]{64}$');
create index if not exists leads_mirror_email_key_idx on public.leads_mirror (email_key) where email_key is not null;
create index if not exists leads_mirror_phone_key_idx on public.leads_mirror (phone_key) where phone_key is not null;

-- ---------------------------------------------------------------- last report time (S5)

alter table public.sales_agents add column if not exists last_report_at timestamptz;

-- Every report (status rows from brain-sync included) moves the agent's last report time forward.
create or replace function public.agent_last_report() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update sales_agents a set last_report_at = new.at
   where a.id = new.agent_id and (a.last_report_at is null or a.last_report_at < new.at);
  return null;
end;
$$;
drop trigger if exists agent_reports_last_report on public.agent_reports;
create trigger agent_reports_last_report after insert or update of at on public.agent_reports
  for each row execute function public.agent_last_report();
revoke execute on function public.agent_last_report() from public, anon, authenticated;
update public.sales_agents a set last_report_at = r.last_at
  from (select agent_id, max(at) as last_at from public.agent_reports group by agent_id) r
 where r.agent_id = a.id and a.last_report_at is null;

-- ---------------------------------------------------------------- tables

-- Writes Slate makes to a Notion Lead (S1, S2). once_key makes each one happen once:
--   pay:<lead>:<new status>:<date>   (S1)      stalled:<reminder id>   (S2)
create table if not exists public.lead_writes (
  id             uuid primary key default gen_random_uuid(),
  lead_id        text not null check (length(lead_id) between 1 and 64),
  deal           text,
  kind           text not null check (kind in ('pay_status', 'nurture', 'lost')),
  expect_field   text not null check (expect_field in ('Pay status', 'Deal stage')),
  expect_value   text,                                 -- what the Lead must still show
  set_pay_status text check (set_pay_status is null or set_pay_status in ('Balance due', 'Deposit overdue', 'Balance overdue')),
  set_deal_stage text check (set_deal_stage is null or set_deal_stage in ('Lost')),
  set_follow_up  date,
  once_key       text not null unique check (length(once_key) between 1 and 160),
  reminder_id    uuid references public.deal_reminders (id) on delete set null,
  created_at     timestamptz not null default now(),
  notion_at      timestamptz,
  notion_stage   text,                                 -- Nurture when Notion had the option
  notion_error   text,
  notion_tries   int not null default 0,
  skipped        text check (skipped is null or length(skipped) <= 120)
);
create index if not exists lead_writes_open_idx on public.lead_writes (created_at) where notion_at is null and skipped is null;

-- One row per Booking Intake page the matcher has looked at (S3). The primary key is the
-- "once per intake".
create table if not exists public.intake_matches (
  intake_id    text primary key check (length(intake_id) between 1 and 64),
  lead_id      text check (lead_id is null or length(lead_id) between 1 and 64),
  how          text check (how is null or how in ('email', 'phone', 'name')),
  name         text not null,
  matched_at   timestamptz not null default now(),
  notion_at    timestamptz,
  notion_error text,
  notion_tries int not null default 0,
  skipped      text check (skipped is null or length(skipped) <= 120),
  check ((lead_id is null) = (how is null))
);

-- Sales desk items made by code (S3). Zuhayr taps Done.
create table if not exists public.desk_items (
  id         uuid primary key default gen_random_uuid(),
  kind       text not null check (kind in ('intake_matched', 'intake_new')),
  title      text not null check (length(title) between 1 and 200),
  intake_id  text check (intake_id is null or length(intake_id) <= 64),
  lead_id    text check (lead_id is null or length(lead_id) <= 64),
  created_at timestamptz not null default now(),
  done_at    timestamptz,
  unique (kind, intake_id)
);
create index if not exists desk_items_open_idx on public.desk_items (created_at desc) where done_at is null;

do $$
declare t text;
begin
  foreach t in array array['lead_writes', 'intake_matches', 'desk_items'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
    execute format('drop policy if exists %I on public.%I', t || '_owner_read', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_owner())', t || '_owner_read', t);
  end loop;
end $$;

-- ---------------------------------------------------------------- S1 Pay status by code

-- What Pay status each lead should move to now. Pure read of the mirror.
--   Deposit paid, deal date passed, money still owed       → Balance due     (date = deal date)
--   Deposit due, Pay due passed                            → Deposit overdue (date = pay due)
--   Balance due, Pay due passed (and not before the shoot) → Balance overdue (date = pay due)
-- The last rule ignores a Pay due older than the deal date: that is the deposit's old date.
create or replace function public.pay_status_due(at timestamptz default null)
returns table (lead_id text, deal text, from_status text, to_status text, ref_day date)
language sql stable security definer set search_path = public as $$
  with t as (select (coalesce(at, now()) at time zone 'America/Chicago')::date as d0),
  l as (select m.* from leads_mirror m where coalesce(m.deal_stage, '') not in ('Lost', 'Closed-out'))
  select l.notion_id, l.business, l.pay_status, 'Balance due', l.deal_date
    from l, t where l.pay_status = 'Deposit paid' and l.deal_date < t.d0
     and (l.job_value is null or l.job_value > coalesce(l.collected, 0))
  union all
  select l.notion_id, l.business, l.pay_status, 'Deposit overdue', l.pay_due
    from l, t where l.pay_status = 'Deposit due' and l.pay_due < t.d0
  union all
  select l.notion_id, l.business, l.pay_status, 'Balance overdue', l.pay_due
    from l, t where l.pay_status = 'Balance due' and l.pay_due < t.d0 and (l.deal_date is null or l.pay_due >= l.deal_date);
$$;

-- Server: queue the moves (once per lead + status + date). Returns how many are new.
create or replace function public.pay_status_queue(at timestamptz default null) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not public.ap_on('pay_status') then return 0; end if;
  insert into lead_writes (lead_id, deal, kind, expect_field, expect_value, set_pay_status, once_key)
  select d.lead_id, d.deal, 'pay_status', 'Pay status', d.from_status, d.to_status,
         left('pay:' || d.lead_id || ':' || d.to_status || ':' || d.ref_day, 160)
    from public.pay_status_due(at) d
  on conflict (once_key) do nothing;
  get diagnostics n = row_count;
  return n;
end;
$$;

-- ---------------------------------------------------------------- the Notion write queue (S1, S2)

-- Server: the writes to make now, for the kinds whose job is on (the Edge Function passes them).
-- A write whose Lead no longer shows the value we expect is set aside first ("Changed in Notion").
create or replace function public.lead_writes_to_write(kinds text[])
returns table (id uuid, lead_id text, deal text, kind text, expect_field text, expect_value text,
               set_pay_status text, set_deal_stage text, set_follow_up date)
language plpgsql security definer set search_path = public as $$
begin
  update lead_writes w set skipped = 'Changed in Notion'
   where w.notion_at is null and w.skipped is null
     and not exists (select 1 from leads_mirror l where l.notion_id = w.lead_id
                       and case w.expect_field when 'Pay status' then l.pay_status else l.deal_stage end is not distinct from w.expect_value);
  return query
    select w.id, w.lead_id, w.deal, w.kind, w.expect_field, w.expect_value, w.set_pay_status, w.set_deal_stage, w.set_follow_up
      from lead_writes w
     where w.notion_at is null and w.skipped is null and w.notion_tries < 3 and w.kind = any (coalesce(kinds, '{}'))
     order by w.created_at
     limit 30;
end;
$$;

-- Server: after the Notion write. error: try again next run (3 max). skipped: the Notion page
-- itself no longer showed the value. Done: the mirror shows the new values at once.
-- new_stage: the Deal stage actually written (Nurture only when Notion has that option).
create or replace function public.lead_write_done(id uuid, error text default null, skipped text default null, new_stage text default null)
returns void
language plpgsql security definer set search_path = public as $$
declare w lead_writes%rowtype;
begin
  select * into w from lead_writes x where x.id = lead_write_done.id;
  if not found then return; end if;
  if error is not null then
    update lead_writes x set notion_tries = x.notion_tries + 1, notion_error = left(error, 300) where x.id = w.id;
    return;
  end if;
  if skipped is not null then
    update lead_writes x set skipped = left(lead_write_done.skipped, 120) where x.id = w.id;
    return;
  end if;
  update lead_writes x set notion_at = now(), notion_error = null, notion_stage = new_stage where x.id = w.id;
  update leads_mirror l set pay_status = coalesce(w.set_pay_status, l.pay_status),
         deal_stage = coalesce(w.set_deal_stage, new_stage, l.deal_stage),
         next_follow_up = coalesce(w.set_follow_up, l.next_follow_up)
   where l.notion_id = w.lead_id;
end;
$$;

-- ---------------------------------------------------------------- S2 stalled → nurture / Lost

-- Owner: the stalled reminder's buttons. The app waits 10 s (Undo) before calling this. Closes
-- the reminder and queues the Notion write; the 5-minute sync sends it.
create or replace function public.cc_stalled_decide(reminder uuid, choice text) returns void
language plpgsql security definer set search_path = public as $$
declare
  r deal_reminders%rowtype;
  l leads_mirror%rowtype;
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  if choice not in ('nurture', 'lost') then raise exception 'BAD_CHOICE' using errcode = 'P0001'; end if;
  if not public.ap_on('stalled_writes') then raise exception 'JOB_OFF' using errcode = 'P0001'; end if;
  select * into r from deal_reminders x where x.id = reminder and x.kind = 'stalled' for update;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
  if r.done_at is not null then raise exception 'ALREADY' using errcode = 'P0001'; end if;
  select * into l from leads_mirror m where m.notion_id = r.lead_id;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
  insert into lead_writes (lead_id, deal, kind, expect_field, expect_value, set_deal_stage, set_follow_up, once_key, reminder_id)
  values (l.notion_id, l.business, choice, 'Deal stage', l.deal_stage,
          case when choice = 'lost' then 'Lost' end,
          case when choice = 'nurture' then public.central_today() + 14 end,
          'stalled:' || r.id, r.id)
  on conflict (once_key) do nothing;
  update deal_reminders x set done_at = now(), done_how = 'owner' where x.id = r.id;
end;
$$;

-- The deal clock (0046) with two changes: it leaves 'ticket_open' reminders alone (S7 closes
-- those), and it doesn't flag a lead as stalled again for 14 days after "Nurture 14 days".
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
   where r.done_at is null and r.kind not in ('review', 'plan_offer', 'ticket_open')
     and not exists (select 1 from public.deal_clock_due(t) d where d.lead_id = r.lead_id and d.kind = r.kind and d.ref_day = r.ref_day);

  with ins as (
    insert into deal_reminders (lead_id, kind, ref_day, deal, title, url, created_at)
    select d.lead_id, d.kind, d.ref_day, d.deal, left(d.title, 300), d.url, t from public.deal_clock_due(t) d
     where not (d.kind = 'stalled' and exists (select 1 from lead_writes w where w.lead_id = d.lead_id and w.kind = 'nurture'
                                                 and w.skipped is null and w.created_at > t - interval '14 days'))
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

-- ---------------------------------------------------------------- S7 ticket escalation

-- Open shoot tickets with no one, on a scheduled shoot that hasn't started.
create or replace function public.ticket_open_list(at timestamptz default null)
returns table (ticket_id uuid, shoot_id uuid, title text, day date, start_at timestamptz, posted_at timestamptz)
language sql stable security definer set search_path = public as $$
  select k.id, s.id, s.title, s.day, public.shoot_start_at(s.day, coalesce(s.start_time, k.start_time)), k.created_at
    from tickets k join shoots s on s.id = k.shoot_id
   where k.part = 'shoot' and k.status = 'open' and k.person_id is null and not k.is_test
     and s.status = 'scheduled' and s.day is not null
     and public.shoot_start_at(s.day, coalesce(s.start_time, k.start_time)) > coalesce(at, now());
$$;

-- Server: one owner reminder per ticket nobody took 48 h after posting, or with the shoot under
-- 72 h away. 8 AM–9 PM (closing works at any hour). One push per run. Returns how many are new.
create or replace function public.ticket_escalate(at timestamptz default null) returns int
language plpgsql security definer set search_path = public as $$
declare
  t timestamptz := coalesce(at, now());
  hr int := extract(hour from t at time zone 'America/Chicago')::int;
  owner_id uuid := public.ap_owner();
  n int := 0;
  first text;
  fid uuid;
begin
  if not public.ap_on('ticket_escalation') then return 0; end if;
  -- Taken, cancelled or started since: the reminder closes itself.
  update deal_reminders r set done_at = t, done_how = 'auto'
   where r.kind = 'ticket_open' and r.done_at is null
     and not exists (select 1 from public.ticket_open_list(t) x where x.ticket_id::text = r.lead_id);
  if hr < 8 or hr >= 21 then return 0; end if;

  with ins as (
    insert into deal_reminders (lead_id, kind, ref_day, deal, title, created_at)
    select x.ticket_id::text, 'ticket_open', x.day, left(x.title, 200),
           left('No one on ' || x.title || ' (' || public.ap_day(x.day) || '): ' ||
                case when x.start_at <= t + interval '72 hours'
                     then 'shoot in ' || greatest(1, floor(extract(epoch from x.start_at - t) / 3600))::int || ' h'
                     else 'posted ' || floor(extract(epoch from t - x.posted_at) / 86400)::int || ' days ago' end || '.', 300), t
      from public.ticket_open_list(t) x
     where (x.posted_at <= t - interval '48 hours' or x.start_at <= t + interval '72 hours')
       and not exists (select 1 from deal_reminders r where r.lead_id = x.ticket_id::text and r.kind = 'ticket_open')
    on conflict (lead_id, kind, ref_day) do nothing
    returning id, title
  )
  select count(*), min(title), (array_agg(id order by title))[1] into n, first, fid from ins;

  if n > 0 and owner_id is not null then
    perform public.notify(owner_id, 'deal', case when n = 1 then 'Open ticket' else n || ' open tickets' end,
                          case when n = 1 then first else first || ' And ' || (n - 1) || ' more.' end,
                          '?tab=autopilot&section=reminders&reminder=' || fid, 'ticketopen:' || to_char(t, 'YYYY-MM-DD HH24'));
  end if;
  perform public.autopilot_ran('ticket_escalation', n || ' new reminder(s)');
  return n;
end;
$$;

-- ---------------------------------------------------------------- S3 Booking Intake matcher

-- Server: every New intake not looked at yet → a lead by email, then phone, then the full
-- business name (newest lead first when several match). Each gets a Sales desk item. Nothing
-- is sent to anyone. Returns how many intakes were looked at.
create or replace function public.intake_match_run() returns int
language plpgsql security definer set search_path = public as $$
declare
  b record;
  lid text;
  how text;
  nm text;
  n int := 0;
begin
  if not public.ap_on('intake_match') then return 0; end if;
  for b in
    select i.notion_id, i.business, i.client, p.email, p.phone
      from booking_intake i left join booking_intake_private p on p.notion_id = i.notion_id
     where coalesce(i.status, 'New') = 'New'
       and not exists (select 1 from intake_matches m where m.intake_id = i.notion_id)
     order by i.submitted_at nulls last, i.notion_id
     limit 50
  loop
    lid := null; how := null;
    if public.ab_email_key(b.email) is not null then
      select l.notion_id into lid from leads_mirror l where l.email_key = public.ab_email_key(b.email)
       order by l.edited_at desc nulls last limit 1;
      if lid is not null then how := 'email'; end if;
    end if;
    if lid is null and public.ab_phone_key(b.phone) is not null then
      select l.notion_id into lid from leads_mirror l where l.phone_key = public.ab_phone_key(b.phone)
       order by l.edited_at desc nulls last limit 1;
      if lid is not null then how := 'phone'; end if;
    end if;
    if lid is null and length(coalesce(public.ab_name_key(b.business), '')) >= 4 then
      select l.notion_id into lid from leads_mirror l where public.ab_name_key(l.business) = public.ab_name_key(b.business)
       order by l.edited_at desc nulls last limit 1;
      if lid is not null then how := 'name'; end if;
    end if;
    nm := left(coalesce(nullif(trim(b.business), ''), nullif(trim(b.client), ''), 'Booking intake'), 120);
    insert into intake_matches (intake_id, lead_id, how, name) values (b.notion_id, lid, how, nm)
    on conflict (intake_id) do nothing;
    if found then
      insert into desk_items (kind, title, intake_id, lead_id)
      values (case when lid is null then 'intake_new' else 'intake_matched' end,
              case when lid is null then 'New intake: ' else 'Intake matched: ' end || nm, b.notion_id, lid)
      on conflict (kind, intake_id) do nothing;
      n := n + 1;
    end if;
  end loop;
  perform public.autopilot_ran('intake_match', n || ' intake(s) checked');
  return n;
end;
$$;

-- Server: matched intakes still to set Reviewed in Notion (still New in the mirror, 3 tries).
create or replace function public.intake_matches_to_write()
returns table (intake_id text, lead_id text, how text, name text, lead_business text, lead_url text)
language sql stable security definer set search_path = public as $$
  select m.intake_id, m.lead_id, m.how, m.name, l.business, l.url
    from intake_matches m join booking_intake i on i.notion_id = m.intake_id and coalesce(i.status, 'New') = 'New'
    left join leads_mirror l on l.notion_id = m.lead_id
   where m.lead_id is not null and m.notion_at is null and m.skipped is null and m.notion_tries < 3
   order by m.matched_at
   limit 20;
$$;

-- Server: after the Notion write (error: try again, 3 max; skipped: the page no longer said New).
create or replace function public.intake_match_written(intake text, error text default null, skipped text default null)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if error is not null then
    update intake_matches set notion_tries = notion_tries + 1, notion_error = left(error, 300) where intake_id = intake;
  elsif skipped is not null then
    update intake_matches set skipped = left(intake_match_written.skipped, 120) where intake_id = intake;
  else
    update intake_matches set notion_at = now(), notion_error = null where intake_id = intake;
    update booking_intake set status = 'Reviewed' where notion_id = intake and coalesce(status, 'New') = 'New';
  end if;
end;
$$;

-- ---------------------------------------------------------------- S4 follow-up list

-- Leads due a follow-up today or earlier, with the agent that owns them (Owner chat). No money.
create or replace function public.followups_due(at timestamptz default null)
returns table (agent text, agent_id uuid, owner_chat text, lead_id text, business text, follow_up date, days_late int,
               stage numeric, status text, deal_stage text, next_move text, url text)
language sql stable security definer set search_path = public as $$
  with t as (select (coalesce(at, now()) at time zone 'America/Chicago')::date as d0)
  select coalesce(a.name, 'Unassigned'), a.id, l.owner_chat, l.notion_id, l.business, l.next_follow_up, (t.d0 - l.next_follow_up)::int,
         l.stage, l.status, l.deal_stage, l.next_move, l.url
    from leads_mirror l cross join t
    left join sales_agents a on a.id = public.sales_agent_for(l.owner_chat)
   where l.next_follow_up <= t.d0
     and coalesce(l.status, '') not in ('Won', 'Lost') and coalesce(l.deal_stage, '') not in ('Lost', 'Closed-out')
   order by coalesce(a.sort, 1000), coalesce(a.name, 'Unassigned'), l.next_follow_up, l.business;
$$;

-- Sales desk → Due today: the follow-ups by agent and the open intake items. Owner only.
create or replace function public.sales_due()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_owner() then return null; end if;
  return jsonb_build_object(
    'today', public.central_today(),
    'on', public.ap_on('followup_list'),
    'intake_on', public.ap_on('intake_match'),
    'followups', case when public.ap_on('followup_list') then coalesce((select jsonb_agg(jsonb_build_object(
                   'agent', f.agent, 'agent_id', f.agent_id, 'owner_chat', f.owner_chat, 'lead_id', f.lead_id, 'business', f.business,
                   'follow_up', f.follow_up, 'days_late', f.days_late, 'stage', f.stage, 'status', f.status, 'deal_stage', f.deal_stage,
                   'next_move', f.next_move, 'url', f.url)) from public.followups_due() f), '[]'::jsonb) else '[]'::jsonb end,
    'items', coalesce((select jsonb_agg(jsonb_build_object('id', d.id, 'kind', d.kind, 'title', d.title, 'created_at', d.created_at,
                   'lead_id', d.lead_id, 'lead_url', l.url, 'intake_url', i.notion_url, 'how', m.how,
                   'reviewed', m.notion_at is not null, 'error', m.notion_error) order by d.created_at desc)
                 from (select * from desk_items where done_at is null order by created_at desc limit 50) d
                 left join leads_mirror l on l.notion_id = d.lead_id
                 left join booking_intake i on i.notion_id = d.intake_id
                 left join intake_matches m on m.intake_id = d.intake_id), '[]'::jsonb));
end;
$$;

create or replace function public.cc_desk_item_done(id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  update desk_items d set done_at = now() where d.id = cc_desk_item_done.id and d.done_at is null;
end;
$$;

-- ---------------------------------------------------------------- Autopilot screen extras

-- What the Autopilot screen needs on top of autopilot_page() (0046): the reminder buttons
-- (stalled: the lead's stage; ticket_open: the ticket and shoot), the Notion writes and the
-- intake matches with their errors. Owner only.
create or replace function public.autopilot_more()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_owner() then return null; end if;
  return jsonb_build_object(
    'stalled_on', public.ap_on('stalled_writes'),
    'refs', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'kind', r.kind, 'lead_id', r.lead_id,
               'deal_stage', l.deal_stage, 'ticket_id', k.id, 'shoot_id', k.shoot_id, 'ticket_title', k.title))
             from deal_reminders r
             left join leads_mirror l on r.kind = 'stalled' and l.notion_id = r.lead_id
             left join tickets k on r.kind = 'ticket_open' and k.id::text = r.lead_id
            where r.done_at is null and r.kind in ('stalled', 'ticket_open')), '[]'::jsonb),
    'writes', coalesce((select jsonb_agg(jsonb_build_object('id', w.id, 'kind', w.kind, 'deal', w.deal, 'to',
               coalesce(w.set_pay_status, w.set_deal_stage, w.notion_stage, 'Follow-up ' || to_char(w.set_follow_up, 'FMMM/FMDD')),
               'created_at', w.created_at, 'notion_at', w.notion_at, 'error', w.notion_error, 'tries', w.notion_tries, 'skipped', w.skipped)
               order by w.created_at desc)
             from (select * from lead_writes order by created_at desc limit 20) w), '[]'::jsonb),
    'intake', coalesce((select jsonb_agg(jsonb_build_object('intake_id', m.intake_id, 'name', m.name, 'how', m.how,
               'matched_at', m.matched_at, 'notion_at', m.notion_at, 'error', m.notion_error, 'tries', m.notion_tries, 'skipped', m.skipped)
               order by m.matched_at desc)
             from (select * from intake_matches order by matched_at desc limit 20) m), '[]'::jsonb));
end;
$$;

-- ---------------------------------------------------------------- grants

revoke execute on function public.pay_status_due(timestamptz), public.pay_status_queue(timestamptz),
  public.lead_writes_to_write(text[]), public.lead_write_done(uuid, text, text, text),
  public.deal_clock(timestamptz), public.ticket_open_list(timestamptz), public.ticket_escalate(timestamptz),
  public.intake_match_run(), public.intake_matches_to_write(), public.intake_match_written(text, text, text),
  public.followups_due(timestamptz)
  from public, anon, authenticated;
grant execute on function public.pay_status_due(timestamptz), public.pay_status_queue(timestamptz),
  public.lead_writes_to_write(text[]), public.lead_write_done(uuid, text, text, text),
  public.deal_clock(timestamptz), public.ticket_open_list(timestamptz), public.ticket_escalate(timestamptz),
  public.intake_match_run(), public.intake_matches_to_write(), public.intake_match_written(text, text, text),
  public.followups_due(timestamptz)
  to service_role;
revoke execute on function public.cc_stalled_decide(uuid, text), public.sales_due(), public.cc_desk_item_done(uuid),
  public.autopilot_more() from public, anon;
grant execute on function public.cc_stalled_decide(uuid, text), public.sales_due(), public.cc_desk_item_done(uuid),
  public.autopilot_more() to authenticated, service_role;
