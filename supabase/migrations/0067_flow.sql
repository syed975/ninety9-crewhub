-- 0067_flow.sql — F55: everything lands on the Schedule as grey tickets (Zuhayr 12/13 7:40 PM).
--
--   * booking_proposals.kind_of: shoot (default) | edit | retainer | meeting, with retainer fields
--     (cadence weekly/biweekly/monthly, weekday 1-7 = Mon-Sun, deliverables, start = day/start_time)
--     and meeting fields (meet_with, minutes, place, link). Deal Desk's won deals carry price,
--     deposit and won_by (owner only: the table is owner-read, schedule_extras strips them for the
--     partner). Agent feed `kind: booking` envelopes set them from data.type and the fields
--     (bp_import_one). Source 'Drop' = from a data drop (Remote → DROP), 'Deal Desk' = a won deal.
--   * Confirm on the Schedule:
--       shoot / edit  the existing Finalize path (booking_proposal_finalize), unchanged.
--       retainer      booking_proposal_retainer(): client_retainers row (made or updated) and its
--                     recurring_shoots rule (recurring_shoots.retainer_id, cadence, deliverables).
--                     F29's recurring_shoots job then makes each cycle's Notion Shoot + tickets.
--       meeting       booking_proposal_meeting(): an owner_meetings row (owner only: no crew tickets,
--                     no money) shown on the Schedule; meeting_remind() (pg_cron, 5 min) adds an owner
--                     reminder (deal_reminders kind 'meeting') + push about 1 h before.
--     schedule_extras() adds 'meetings' and 'planned' (each rule's cycles for the next 4 weeks that
--     have no shoot yet: light placeholders), both owner only.
--   * Auto-book stays for texts only: auto_book_run() now books only source Messages / Agent with
--     kind_of 'shoot'. Drops, Deal Desk wins, retainers and meetings always wait for Zuhayr.
--   * Data drops: remote_commands kind 'drop' (payload {text, files: [{name, signed_url, mime}]}).
--     Not a helper kind: remote-fire sends it to the API runner at once. Files sit in the private
--     Storage bucket `drops` (owner-only policies; the app signs each URL for 1 h). Picked → brain-sync
--     is dispatched, and every 2 minutes while a drop is open (remote_drop_kick).
--   * Runner files on claude/* branches: the runner can only push to claude/* branches, so brain-sync
--     also reads Inbox/Slate/*.json at each claude/* branch tip and hands them to
--     feed_branch_import(), which imports each file (by git blob sha) once only (feed_branch_imports,
--     owner read, server write). brain-sync never pushes to those branches.
-- Money stays owner-only. Safe to run twice. Staging first; supabase/tests/rls.sql must print RLS OK.

-- ---------------------------------------------------------------- booking_proposals: types

alter table public.booking_proposals drop constraint if exists booking_proposals_source_check;
alter table public.booking_proposals add constraint booking_proposals_source_check
  check (source in ('Lead', 'Intake', 'Deal Desk', 'Messages', 'Agent', 'Drop'));
alter table public.booking_proposals add column if not exists kind_of text not null default 'shoot'
  check (kind_of in ('shoot', 'edit', 'retainer', 'meeting'));
alter table public.booking_proposals add column if not exists cadence text check (cadence is null or cadence in ('weekly', 'biweekly', 'monthly'));
alter table public.booking_proposals add column if not exists weekday int check (weekday is null or weekday between 1 and 7);
alter table public.booking_proposals add column if not exists deliverables text check (deliverables is null or length(deliverables) <= 300);
alter table public.booking_proposals add column if not exists meet_with text check (meet_with is null or length(meet_with) <= 120);
alter table public.booking_proposals add column if not exists minutes int check (minutes is null or minutes between 5 and 600);
alter table public.booking_proposals add column if not exists link text check (link is null or (length(link) <= 500 and link ~ '^https://'));
-- Money (owner only, like the rest of this table).
alter table public.booking_proposals add column if not exists price numeric check (price is null or (price >= 0 and price < 1000000));
alter table public.booking_proposals add column if not exists deposit numeric check (deposit is null or (deposit >= 0 and deposit < 1000000));
alter table public.booking_proposals add column if not exists won_by text check (won_by is null or length(won_by) <= 120);

-- The drop runner's booking envelopes come from this agent name (no "New agent" flag).
insert into public.sales_agents (name, kind, channel, owner_chat_match, sort) values ('Slate Drop', 'ops', 'Remote DROP (runner)', '{}', 90)
on conflict (name) do nothing;

-- ---------------------------------------------------------------- owner_meetings

create table if not exists public.owner_meetings (
  id          uuid primary key default gen_random_uuid(),
  proposal_id uuid unique references public.booking_proposals (id) on delete set null,
  title       text not null check (length(title) between 1 and 200),
  meet_with   text check (meet_with is null or length(meet_with) <= 120),
  day         date not null,
  start_time  text not null check (start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),  -- Central
  minutes     int not null default 30 check (minutes between 5 and 600),
  place       text check (place is null or length(place) <= 300),
  link        text check (link is null or (length(link) <= 500 and link ~ '^https://')),
  status      text not null default 'scheduled' check (status in ('scheduled', 'cancelled')),
  reminded_at timestamptz,
  created_by  uuid references public.people (id) on delete set null,
  created_at  timestamptz not null default now()
);
create index if not exists owner_meetings_day_idx on public.owner_meetings (day) where status = 'scheduled';
alter table public.owner_meetings enable row level security;
revoke all on public.owner_meetings from public, anon, authenticated;
grant select on public.owner_meetings to authenticated;
grant select, insert, update, delete on public.owner_meetings to service_role;
drop policy if exists owner_meetings_owner_read on public.owner_meetings;
create policy owner_meetings_owner_read on public.owner_meetings for select to authenticated using (public.is_owner());
drop trigger if exists audit_owner_meetings on public.owner_meetings;
create trigger audit_owner_meetings after insert or update or delete on public.owner_meetings
  for each row execute function public.audit_row();

alter table public.booking_proposals add column if not exists meeting_id uuid references public.owner_meetings (id) on delete set null;

-- ---------------------------------------------------------------- recurring rules: cadence + retainer

alter table public.recurring_shoots add column if not exists cadence text not null default 'weekly' check (cadence in ('weekly', 'biweekly', 'monthly'));
alter table public.recurring_shoots add column if not exists retainer_id uuid references public.client_retainers (id) on delete set null;
alter table public.recurring_shoots add column if not exists deliverables text check (deliverables is null or length(deliverables) <= 300);
create unique index if not exists recurring_shoots_retainer_key on public.recurring_shoots (retainer_id) where retainer_id is not null;
alter table public.booking_proposals add column if not exists retainer_rule_id uuid references public.recurring_shoots (id) on delete set null;

-- Every date a rule wants in [f_day, f_day + n_days), made or not. weekly: each listed weekday;
-- biweekly: every other week counted from the rule's first day; monthly: the same week of the
-- month as the first day (1st..4th), on the listed weekday.
create or replace function public.recurring_dates(f_day date, n_days int)
returns table (rule_id uuid, day date)
language sql stable security definer set search_path = public as $$
  select r.id, g.d::date
    from recurring_shoots r
    cross join generate_series(f_day, f_day + least(greatest(n_days, 1), 90) - 1, interval '1 day') g(d)
   where r.active and extract(isodow from g.d)::int = any (r.weekdays)
     and g.d::date >= r.from_day and (r.until_day is null or g.d::date <= r.until_day)
     and case r.cadence
           when 'biweekly' then ((g.d::date - r.from_day) / 7) % 2 = 0
           when 'monthly' then ceil(extract(day from g.d) / 7.0) = least(ceil(extract(day from r.from_day) / 7.0), 4)
           else true end
$$;
revoke execute on function public.recurring_dates(date, int) from public, anon, authenticated;
grant execute on function public.recurring_dates(date, int) to service_role;

-- 0046's plan, now through recurring_dates (cadence aware). Same columns, so autopilot.ts is unchanged.
create or replace function public.recurring_plan(from_day date default null, days int default 42)
returns table (rule_id uuid, day date, title text, start_time text, hours numeric, kind text, place text, crew text[], existing boolean)
language sql stable security definer set search_path = public as $$
  select r.id, x.day, r.title, r.start_time, r.hours, r.kind, r.place, r.crew,
         exists (select 1 from shoots s where s.day = x.day and lower(trim(s.title)) = lower(trim(r.title)) and s.status <> 'cancelled')
    from public.recurring_dates(coalesce(recurring_plan.from_day, public.central_today()), days) x
    join recurring_shoots r on r.id = x.rule_id
   where not exists (select 1 from recurring_made m where m.rule_id = r.id and m.day = x.day)
   order by x.day, r.title;
$$;
revoke execute on function public.recurring_plan(date, int) from public, anon, authenticated;
grant execute on function public.recurring_plan(date, int) to service_role;

-- ---------------------------------------------------------------- feed parsing helpers

-- data.type → kind_of, or null when it's a kind of shoot ("Headshots") rather than one of the four.
create or replace function public.bp_type(t text) returns text
language sql immutable as $$
  select case lower(trim(coalesce(t, '')))
    when 'shoot' then 'shoot' when 'edit' then 'edit' when 'editing' then 'edit'
    when 'retainer' then 'retainer' when 'monthly' then 'retainer' when 'meeting' then 'meeting' when 'call' then 'meeting' end
$$;
-- "biweekly" / "every 2 weeks" / "monthly" … → the three cadences, else null.
create or replace function public.bp_cadence(t text) returns text
language sql immutable as $$
  select case
    when lower(coalesce(t, '')) ~ '(bi-?weekly|every (other|2|two) weeks?|fortnight)' then 'biweekly'
    when lower(coalesce(t, '')) ~ '(month)' then 'monthly'
    when lower(coalesce(t, '')) ~ '(week)' then 'weekly' end
$$;
-- 1-7, "Tue", "tuesday" → ISO weekday (1 = Monday), else null.
create or replace function public.bp_weekday(t text) returns int
language sql immutable as $$
  select case
    when trim(coalesce(t, '')) ~ '^[1-7]$' then trim(t)::int
    else (array_position(array['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], left(lower(trim(coalesce(t, ''))), 3))) end
$$;
-- A money field from an envelope: a number 0..999,999, else null.
create or replace function public.bp_money(t text) returns numeric
language sql immutable as $$
  select case when regexp_replace(coalesce(t, ''), '[$,\s]', '', 'g') ~ '^\d{1,6}(\.\d{1,2})?$'
              then regexp_replace(t, '[$,\s]', '', 'g')::numeric end
$$;
revoke execute on function public.bp_type(text), public.bp_cadence(text), public.bp_weekday(text), public.bp_money(text) from public, anon;
grant execute on function public.bp_type(text), public.bp_cadence(text), public.bp_weekday(text), public.bp_money(text) to authenticated, service_role;

-- ---------------------------------------------------------------- bp_import_one (0054 + types, Drop, Deal Desk)

-- Same as 0054, plus:
--   * an agent envelope from 'Slate Drop' (or data.source 'Drop') lands as source 'Drop'; one from
--     'Deal Desk' (or data.source 'Deal Desk') as source 'Deal Desk' with won_by, price, deposit
--     and the lead (data.notion_id). Both may come without a date (shown under "No date yet");
--   * data.type shoot|edit|retainer|meeting → kind_of (any other type is still the kind of shoot),
--     and the retainer / meeting fields.
create or replace function public.bp_import_one(x jsonb, src text, who_default text default null)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  d date;
  c text;
  sid text;
  seen timestamptz;
  conf text := public.bp_confidence(x);
  pid uuid;
  ty text := public.bp_type(x ->> 'type');
  fresh boolean;
  nid text;
begin
  if src = 'Agent' and (lower(trim(coalesce(who_default, ''))) = 'slate drop' or lower(trim(coalesce(x ->> 'source', ''))) = 'drop') then src := 'Drop';
  elsif src = 'Agent' and (lower(trim(coalesce(who_default, ''))) = 'deal desk' or lower(trim(coalesce(x ->> 'source', ''))) = 'deal desk') then src := 'Deal Desk';
  end if;
  if src not in ('Messages', 'Deal Desk', 'Agent', 'Drop') then return null; end if;
  begin
    d := (x ->> 'date')::date;
  exception when others then d := null;
  end;
  if d is not null and (d < public.central_today() or d > public.central_today() + 400) then return null; end if;
  -- Texts need a date; a drop, a won deal or a retainer may come without one (Zuhayr sets it).
  if d is null and not (src in ('Drop', 'Deal Desk') or coalesce(ty, '') = 'retainer') then return null; end if;
  c := coalesce(nullif(trim(x ->> 'client'), ''), nullif(trim(x ->> 'with'), ''), nullif(trim(x ->> 'who'), ''),
                case when src not in ('Drop', 'Deal Desk') then nullif(trim(who_default), '') end);
  if c is null then return null; end if;
  begin
    seen := (x ->> 'seen_at')::timestamptz;
  exception when others then seen := null;
  end;
  sid := coalesce(nullif(left(trim(x ->> 'id'), 200), ''),
                  md5(concat_ws('|', lower(c), d::text, x ->> 'time', left(x ->> 'said', 300))));
  fresh := public.bp_put(src, sid, c, d, x ->> 'time', x ->> 'place', case when ty is null then x ->> 'type' else x ->> 'service' end,
                         case when src in ('Messages', 'Agent', 'Drop') then coalesce(nullif(trim(x ->> 'who'), ''), who_default) end,
                         left(regexp_replace(coalesce(x ->> 'said', ''), '\s+', ' ', 'g'), 300),
                         null, x ->> 'url', seen);
  select bp.id into pid from booking_proposals bp where bp.source = src and bp.source_id = left(sid, 200);
  if pid is not null then
    -- Ours (new or re-sent): set the confidence, never down from CONFIRMED.
    update booking_proposals bp set confidence = case when bp.confidence = 'CONFIRMED' then 'CONFIRMED' else coalesce(conf, bp.confidence) end
     where bp.id = pid;
    -- F55: the type and its fields, while it's still waiting for Zuhayr.
    nid := nullif(replace(lower(trim(coalesce(x ->> 'notion_id', ''))), '-', ''), '');
    update booking_proposals bp set
      kind_of = coalesce(ty, bp.kind_of),
      cadence = coalesce(public.bp_cadence(x ->> 'cadence'), bp.cadence),
      weekday = coalesce(public.bp_weekday(x ->> 'weekday'), bp.weekday),
      deliverables = coalesce(left(nullif(trim(case when jsonb_typeof(x -> 'deliverables') = 'array'
                                                    then (select string_agg(e, ', ') from jsonb_array_elements_text(x -> 'deliverables') e)
                                                    else x ->> 'deliverables' end), ''), 300), bp.deliverables),
      meet_with = coalesce(left(nullif(trim(coalesce(x ->> 'with', '')), ''), 120), bp.meet_with),
      minutes = coalesce(case when (x ->> 'minutes') ~ '^\d{1,3}$' and (x ->> 'minutes')::int between 5 and 600 then (x ->> 'minutes')::int end, bp.minutes),
      link = coalesce(case when length(x ->> 'link') <= 500 and (x ->> 'link') ~ '^https://\S+$' then x ->> 'link' end, bp.link),
      price = coalesce(public.bp_money(x ->> 'price'), bp.price),
      deposit = coalesce(public.bp_money(x ->> 'deposit'), bp.deposit),
      won_by = case when src = 'Deal Desk' then coalesce(left(nullif(trim(coalesce(x ->> 'won_by', x ->> 'chat', '')), ''), 120), bp.won_by, left(who_default, 120)) else bp.won_by end,
      lead_notion_id = coalesce(bp.lead_notion_id, case when nid ~ '^[0-9a-f]{32}$' then nid end)
     where bp.id = pid and bp.status = 'open';
  elsif conf = 'CONFIRMED' and d is not null then
    -- Deduped against an open row for the same client and date: that one is now confirmed.
    update booking_proposals bp set confidence = 'CONFIRMED'
     where bp.status = 'open' and bp.day = d and public.bp_key(bp.client) = public.bp_key(c)
       and bp.source in ('Messages', 'Deal Desk', 'Agent', 'Drop')
    returning bp.id into pid;
  end if;
  return pid;
end;
$$;
revoke execute on function public.bp_import_one(jsonb, text, text) from public, anon, authenticated;
grant execute on function public.bp_import_one(jsonb, text, text) to service_role;

-- ---------------------------------------------------------------- auto-book: texts only

-- 0058's auto_book_run(), with one more rule: only shoots from texts (source Messages or an agent
-- reading chats). Drops, Deal Desk wins, edits, retainers and meetings always wait for Confirm.
create or replace function public.auto_book_run()
returns int
language plpgsql security definer set search_path = public as $$
declare
  today date := public.central_today();
  p record;
  t text;
  why text;
  fid uuid;
  owner_id uuid := public.ap_owner();
  n int := 0;
  ld record;   -- the matching Notion lead (full-name match), if any
  hrs numeric;
  price numeric;
begin
  if not coalesce((select s.auto_book from settings s where s.id = 1), true) then return 0; end if;
  for p in
    select * from booking_proposals bp
     where bp.status = 'open' and bp.confidence = 'CONFIRMED' and bp.auto_booked_at is null and bp.auto_undone_at is null
       and bp.source in ('Messages', 'Agent') and bp.kind_of = 'shoot'   -- F55: texts only
     order by bp.day nulls last, bp.created_at
     limit 50
     for update skip locked
  loop
    t := public.ab_time(p.start_time);
    why := case
      when p.day is null then 'No date'
      when p.day < today then 'Date has passed'
      when p.day > today + 400 then 'Date too far out'
      when p.day = today and (t is null or public.shoot_start_at(p.day, t) <= now()) then 'Today, time gone or not set'
      when not public.ab_known_client(p.client) then 'Client not in Slate yet'
      when exists (select 1 from shoots s where s.day = p.day and s.status <> 'cancelled'
                     and lower(s.title) like '%' || public.bp_key(p.client) || '%') then 'Already on the schedule that day'
      when exists (select 1 from sales_finalizations f where f.day = p.day and f.status <> 'error' and f.cancel_at is null
                     and public.bp_key(f.business) = public.bp_key(p.client)) then 'Already being added'
    end;
    if why is not null then
      update booking_proposals set auto_skip = why where id = p.id and auto_skip is distinct from why;
      continue;
    end if;
    select l.notion_id, l.job_value into ld from leads_mirror l
     where public.ab_name_key(l.business) = public.ab_name_key(p.client)
     order by (l.job_value is not null) desc, l.deal_date desc nulls last limit 1;
    price := coalesce(ld.job_value, 0);
    select s.est_hours into hrs from shoots s
     where s.est_hours > 0 and s.status <> 'cancelled' and lower(s.title) like '%' || public.bp_key(p.client) || '%'
     order by s.day desc limit 1;
    hrs := coalesce(hrs, case
      when p.kind ilike '%headshot%' then 1
      when p.kind ~* '(event|wedding|live|nikah|walima|conference|gala)' then 4
      else 2 end);
    insert into sales_finalizations (lead_notion_id, business, service, day, start_time, hours, place, crew, price, deposit, note, auto, created_by)
    values (ld.notion_id, p.client, nullif(left(trim(coalesce(p.kind, '')), 60), ''), p.day, t, least(hrs, 24), p.place, '{}',
            price, round(price * 0.5, 2),
            left(concat_ws(' · ', 'Auto-booked from ' || p.source || coalesce(' (' || p.who || ')', ''),
                           case when t is null then 'Time TBD' end,
                           case when ld.job_value is null then 'Price not set: no quote on the lead' end,
                           case when p.quote is not null then '"' || left(p.quote, 200) || '"' end), 1000),
            true, null)
    returning id into fid;
    update booking_proposals set status = 'added', finalization_id = fid, auto_booked_at = now(), decided_at = now(), auto_skip = null
     where id = p.id;
    if owner_id is not null then
      perform public.notify(owner_id, 'deal', 'Added to schedule',
        concat_ws(' · ', 'From ' || p.source || ': ' || p.client, to_char(p.day, 'Dy Mon FMDD') || coalesce(' ' || p.start_time, ' time TBD'),
                  case when ld.job_value is null then 'Set the price' else '$' || ld.job_value::text end,
                  'Undo on Home for 24 hours'), '?tab=home', 'autobook:' || p.id);
    end if;
    n := n + 1;
  end loop;
  if n > 0 then perform public.sales_desk_kick(); end if;
  return n;
end;
$$;
revoke execute on function public.auto_book_run() from public, anon, authenticated;
grant execute on function public.auto_book_run() to service_role;

-- Hot leads (0065): a won deal (Deal Desk), a drop, a retainer or a meeting isn't a "close it" lead.
create or replace function public.remote_hot_now()
returns table (key text, client text, why text, agent_id uuid, at timestamptz)
language sql stable security definer set search_path = public as $$
  select 'bp:' || p.id, p.client,
         'Said yes' || coalesce(' to ' || to_char(p.day, 'Dy Mon FMDD'), '') || coalesce(' ' || p.start_time, ''),
         coalesce(public.sales_agent_for(l.owner_chat), (select a.id from sales_agents a where a.kind = 'desk' and a.active order by a.sort limit 1)),
         p.created_at
    from booking_proposals p
    left join leads_mirror l on p.lead_notion_id is not null and public.bp_nid(l.notion_id) = public.bp_nid(p.lead_notion_id)
   where p.status = 'open' and p.confidence = 'CONFIRMED' and p.created_at > now() - interval '3 days'
     and p.source in ('Messages', 'Agent', 'Lead', 'Intake') and p.kind_of in ('shoot', 'edit')
     and (p.day is null or p.day >= public.central_today())
  union all
  select 'lead:' || m.notion_id, m.business,
         case when m.deal_stage in ('Yes', 'Approved', 'Signed', 'Deposit') then 'Deal stage ' || m.deal_stage else 'Agreed price and scope' end,
         coalesce(public.sales_agent_for(m.owner_chat), (select a.id from sales_agents a where a.kind = 'desk' and a.active order by a.sort limit 1)),
         coalesce((select max(g.at) from deal_stage_log g where g.lead_id = m.notion_id and g.stage = m.deal_stage), m.edited_at)
    from leads_mirror m
   where coalesce(m.deal_stage, '') not in ('Booked', 'Delivered', 'Closed-out', 'Lost')
     and coalesce(m.status, '') not in ('Won', 'Lost')
     and ((m.deal_stage in ('Yes', 'Approved', 'Signed', 'Deposit')
           and exists (select 1 from deal_stage_log g where g.lead_id = m.notion_id and g.stage = m.deal_stage and g.at > now() - interval '3 days'))
          or (public.lead_last_tag(m.note_tags) = 'AGREED' and m.edited_at > now() - interval '3 days'))
$$;
revoke execute on function public.remote_hot_now() from public, anon, authenticated;
grant execute on function public.remote_hot_now() to service_role;

-- ---------------------------------------------------------------- Confirm: retainer

-- "every week on Tuesday" … for the Confirm answer.
create or replace function public.retainer_label(cadence text, weekday int) returns text
language sql immutable as $$
  select case cadence when 'biweekly' then '2 weeks' when 'monthly' then 'month' else 'week' end
         || coalesce(' on ' || (array['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'])[weekday], '')
$$;
revoke execute on function public.retainer_label(text, int) from public, anon;
grant execute on function public.retainer_label(text, int) to authenticated, service_role;

-- Confirm a retainer grey ticket: the client's retainer (made or updated; monthly amount owner only)
-- and its recurring rule (one per retainer). The recurring_shoots job (F29) makes each cycle's Shoot
-- and open tickets from it. Returns { rule_id, retainer_id, text: "Retainer set: every …" }.
-- Errors: OWNER_ONLY, NOT_FOUND, BAD_CADENCE, BAD_TIME, BAD_HOURS, BAD_PRICE.
create or replace function public.booking_proposal_retainer(proposal uuid, cadence text, weekday int, start_time text,
                                                            start_day date, hours numeric, deliverables text, monthly numeric default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  p booking_proposals%rowtype;
  cad text;
  sd date;
  wd int;
  t text;
  rid uuid;
  rule uuid;
  who text;
  del text := left(nullif(trim(coalesce(booking_proposal_retainer.deliverables, '')), ''), 300);
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  select * into p from booking_proposals bp where bp.id = proposal for update;
  if not found or p.status <> 'open' then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
  if booking_proposal_retainer.cadence is not null and public.bp_cadence(booking_proposal_retainer.cadence) is null then
    raise exception 'BAD_CADENCE' using errcode = 'P0001'; end if;
  cad := coalesce(public.bp_cadence(booking_proposal_retainer.cadence), p.cadence, 'weekly');
  sd := greatest(coalesce(start_day, p.day, public.central_today()), public.central_today());
  wd := coalesce(booking_proposal_retainer.weekday, p.weekday, extract(isodow from sd)::int);
  if wd not between 1 and 7 then raise exception 'BAD_CADENCE' using errcode = 'P0001'; end if;
  t := public.ab_time(coalesce(nullif(trim(coalesce(booking_proposal_retainer.start_time, '')), ''), p.start_time));
  if nullif(trim(coalesce(booking_proposal_retainer.start_time, '')), '') is not null and t is null then raise exception 'BAD_TIME' using errcode = 'P0001'; end if;
  if hours is not null and (hours <= 0 or hours > 16) then raise exception 'BAD_HOURS' using errcode = 'P0001'; end if;
  if monthly is not null and (monthly < 0 or monthly >= 1000000) then raise exception 'BAD_PRICE' using errcode = 'P0001'; end if;
  del := coalesce(del, p.deliverables);

  insert into client_retainers (client, monthly, since, note, active)
  values (left(trim(p.client), 120), coalesce(monthly, p.price, 0), sd, left(concat_ws(' · ', 'From ' || p.source, del), 300), true)
  on conflict ((lower(trim(client)))) do update
     set active = true, monthly = coalesce(booking_proposal_retainer.monthly, client_retainers.monthly),
         note = coalesce(left(excluded.note, 300), client_retainers.note)
  returning id into rid;

  who := (select x.name from people x where x.id = p.person_id and x.active);
  select r.id into rule from recurring_shoots r where r.retainer_id = rid;
  if rule is null then
    insert into recurring_shoots (title, weekdays, start_time, hours, kind, place, crew, from_day, active, cadence, retainer_id, deliverables)
    values (left(trim(p.client) || ' retainer', 120), array[wd], t, coalesce(hours, 2), p.kind, p.place,
            case when who is not null then array[left(who, 60)] else '{}' end, sd, true, cad, rid, del)
    returning id into rule;
  else
    update recurring_shoots r set weekdays = array[wd], start_time = t, hours = coalesce(booking_proposal_retainer.hours, r.hours),
           kind = coalesce(p.kind, r.kind), place = coalesce(p.place, r.place),
           crew = case when who is not null then array[left(who, 60)] else r.crew end,
           from_day = sd, until_day = null, active = true, cadence = cad, deliverables = coalesce(del, r.deliverables)
     where r.id = rule;
  end if;

  update booking_proposals bp set status = 'added', kind_of = 'retainer', cadence = cad, weekday = wd, retainer_rule_id = rule,
         decided_at = now(), decided_by = public.my_person_id()
   where bp.id = p.id;
  return jsonb_build_object('rule_id', rule, 'retainer_id', rid, 'text', 'Retainer set: every ' || public.retainer_label(cad, wd));
end;
$$;
revoke execute on function public.booking_proposal_retainer(uuid, text, int, text, date, numeric, text, numeric) from public, anon;
grant execute on function public.booking_proposal_retainer(uuid, text, int, text, date, numeric, text, numeric) to authenticated;

-- ---------------------------------------------------------------- Confirm: meeting

-- Confirm a meeting grey ticket: an owner-only Schedule entry (no crew tickets, no money). Returns
-- the meeting id. Errors: OWNER_ONLY, NOT_FOUND, NO_DATE, PAST_DATE, BAD_TIME, BAD_LENGTH, BAD_LINK.
create or replace function public.booking_proposal_meeting(proposal uuid, day date, start_time text, minutes int, place text, link text)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  p booking_proposals%rowtype;
  t text := public.ab_time(start_time);
  lk text := nullif(trim(coalesce(link, '')), '');
  mid uuid;
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  select * into p from booking_proposals bp where bp.id = proposal for update;
  if not found or p.status <> 'open' then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
  if booking_proposal_meeting.day is null then raise exception 'NO_DATE' using errcode = 'P0001'; end if;
  if booking_proposal_meeting.day < public.central_today() then raise exception 'PAST_DATE' using errcode = 'P0001'; end if;
  if t is null then raise exception 'BAD_TIME' using errcode = 'P0001'; end if;
  if coalesce(minutes, 30) not between 5 and 600 then raise exception 'BAD_LENGTH' using errcode = 'P0001'; end if;
  if lk is not null and (length(lk) > 500 or lk !~ '^https://\S+$') then raise exception 'BAD_LINK' using errcode = 'P0001'; end if;
  insert into owner_meetings (proposal_id, title, meet_with, day, start_time, minutes, place, link, created_by)
  values (p.id, left('Meeting: ' || coalesce(p.meet_with, p.client), 200), coalesce(p.meet_with, left(p.client, 120)), booking_proposal_meeting.day, t,
          coalesce(minutes, 30), left(nullif(trim(coalesce(place, '')), ''), 300), lk, public.my_person_id())
  on conflict (proposal_id) do update set day = excluded.day, start_time = excluded.start_time, minutes = excluded.minutes,
         place = excluded.place, link = excluded.link, status = 'scheduled', reminded_at = null
  returning id into mid;
  update booking_proposals bp set status = 'added', kind_of = 'meeting', meeting_id = mid, decided_at = now(), decided_by = public.my_person_id()
   where bp.id = p.id;
  return mid;
end;
$$;
revoke execute on function public.booking_proposal_meeting(uuid, date, text, int, text, text) from public, anon;
grant execute on function public.booking_proposal_meeting(uuid, date, text, int, text, text) to authenticated;

-- Cancel a meeting on the Schedule. Owner only.
create or replace function public.owner_meeting_cancel(meeting uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  update owner_meetings m set status = 'cancelled' where m.id = meeting and m.status = 'scheduled';
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
  perform set_config('crewhub.meeting_close', 'on', true);
  update deal_reminders r set done_at = now(), done_how = 'auto' where r.lead_id = 'mtg:' || meeting and r.done_at is null;
  perform set_config('crewhub.meeting_close', 'off', true);
end;
$$;
revoke execute on function public.owner_meeting_cancel(uuid) from public, anon;
grant execute on function public.owner_meeting_cancel(uuid) to authenticated;

-- ---------------------------------------------------------------- meeting reminder (1 h before)

alter table public.deal_reminders drop constraint if exists deal_reminders_kind_check;
alter table public.deal_reminders add constraint deal_reminders_kind_check check (kind in (
  'kickoff', 'confirm', 'deposit_due', 'deposit_late', 'balance', 'balance_late', 'monthly_late',
  'review', 'plan_offer', 'stalled', 'ticket_open', 'meeting'));

-- The deal clock closes reminders that no longer apply; a meeting reminder isn't one of its own,
-- so only meeting_remind() / owner_meeting_cancel() (flag crewhub.meeting_close) or Zuhayr close it.
create or replace function public.deal_reminders_keep_meeting() returns trigger
language plpgsql set search_path = public as $$
begin
  if old.kind = 'meeting' and old.done_at is null and new.done_at is not null and new.done_how = 'auto'
     and coalesce(current_setting('crewhub.meeting_close', true), '') <> 'on' then
    new.done_at := null; new.done_how := null;
  end if;
  return new;
end;
$$;
revoke execute on function public.deal_reminders_keep_meeting() from public, anon, authenticated;
drop trigger if exists deal_reminders_keep_meeting on public.deal_reminders;
create trigger deal_reminders_keep_meeting before update on public.deal_reminders
  for each row execute function public.deal_reminders_keep_meeting();

-- pg_cron every 5 minutes: a meeting starting within the next 65 minutes gets one owner reminder
-- and one push; reminders of meetings over 3 hours ago close themselves. Returns how many new.
create or replace function public.meeting_remind() returns int
language plpgsql security definer set search_path = public as $$
declare
  m record;
  o record;
  n int := 0;
  msg text;
begin
  perform set_config('crewhub.meeting_close', 'on', true);
  update deal_reminders r set done_at = now(), done_how = 'auto'
   where r.kind = 'meeting' and r.done_at is null
     and exists (select 1 from owner_meetings x where 'mtg:' || x.id = r.lead_id
                   and public.shoot_start_at(x.day, x.start_time) < now() - interval '3 hours');
  perform set_config('crewhub.meeting_close', 'off', true);
  for m in select * from owner_meetings x
            where x.status = 'scheduled' and x.reminded_at is null
              and public.shoot_start_at(x.day, x.start_time) between now() and now() + interval '65 minutes'
            for update skip locked loop
    msg := left(concat_ws(' · ', 'Meeting with ' || coalesce(m.meet_with, m.title) || ' at ' || to_char(('2000-01-01 ' || m.start_time)::timestamp, 'FMHH12:MI AM'),
                          m.place, case when m.link is not null then 'Link in Slate' end), 300);
    insert into deal_reminders (lead_id, kind, ref_day, deal, title, url)
    values ('mtg:' || m.id, 'meeting', m.day, left(coalesce(m.meet_with, m.title), 200), msg, m.link)
    on conflict (lead_id, kind, ref_day) do nothing;
    update owner_meetings set reminded_at = now() where id = m.id;
    for o in select id from people where role = 'owner' and active loop
      perform public.notify(o.id, 'deal', 'Meeting in 1 hour', msg, '?tab=schedule', 'meeting:' || m.id);
    end loop;
    n := n + 1;
  end loop;
  return n;
end;
$$;
revoke execute on function public.meeting_remind() from public, anon, authenticated;
grant execute on function public.meeting_remind() to service_role;

-- ---------------------------------------------------------------- Schedule (0065 + types, meetings, planned)

create or replace function public.schedule_extras(from_day date, to_day date)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  owner boolean := public.is_owner();
  grey jsonb;
  crew jsonb;
  meets jsonb := '[]'::jsonb;
  planned jsonb := '[]'::jsonb;
  t0 date := public.central_today();
begin
  if not owner and not (public.is_partner() and coalesce((select s.partner_money from settings s where s.id = 1), false)) then return null; end if;
  if from_day is null or to_day is null or to_day < from_day or to_day - from_day > 62 then raise exception 'BAD_RANGE' using errcode = 'P0001'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'source', p.source, 'client', p.client, 'who', p.who, 'day', p.day, 'start_time', p.start_time,
           'place', p.place, 'kind', p.kind, 'quote', p.quote, 'confidence', p.confidence, 'created_at', p.created_at, 'lead_id', p.lead_notion_id,
           'person_id', p.person_id, 'person', (select jsonb_build_object('name', x.name, 'color', x.color) from people x where x.id = p.person_id),
           'app', case p.source when 'Messages' then coalesce(nullif(split_part(p.source_id, ':', 1), p.source_id), 'Texts') when 'Agent' then coalesce(p.who, 'Agent')
                                else p.source end,
           -- F55: the type and its fields. Price, deposit and who won it: Zuhayr only.
           'type', p.kind_of, 'cadence', p.cadence, 'weekday', p.weekday, 'deliverables', p.deliverables,
           'meet_with', p.meet_with, 'minutes', p.minutes, 'link', p.link,
           'won_by', case when owner then p.won_by end, 'price', case when owner then p.price end, 'deposit', case when owner then p.deposit end,
           'clash', (select 'Clash: ' || sh.title || coalesce(' ' || sh.start_time, '') from shoots sh
                      where sh.day = p.day and sh.status <> 'cancelled'
                        and (public.sched_hour(p.start_time) is null or public.sched_hour(sh.start_time) is null
                             or abs(public.sched_hour(sh.start_time) - public.sched_hour(p.start_time)) < 2)
                      order by sh.start_time limit 1),
           'no_crew', p.kind_of in ('shoot', 'retainer') and public.sched_hour(p.start_time) is not null
                      and exists (select 1 from availability a join people pp on pp.id = a.person_id and pp.active and pp.role = 'crew' where a.day = p.day)
                      and not exists (select 1 from availability a join people pp on pp.id = a.person_id and pp.active and pp.role = 'crew'
                                       where a.day = p.day and a.slots ->> public.sched_hour(p.start_time)::text = 'free'))
           order by p.day nulls first, p.start_time), '[]'::jsonb) into grey
    from booking_proposals p
   where p.status = 'open' and (p.day is null or p.day between greatest(from_day, t0) and to_day);
  if owner then
    select coalesce(jsonb_agg(jsonb_build_object('shoot_id', s.id, 'ticket_id', t.id, 'title', s.title, 'day', s.day, 'time', coalesce(s.call_time, s.start_time),
             'suggest', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'color', x.color)) from (
                 select p.id, p.name, p.color from people p join availability av on av.person_id = p.id and av.day = s.day
                  where p.active and p.role = 'crew'
                    and (case when public.sched_hour(s.start_time) is not null then av.slots ->> public.sched_hour(s.start_time)::text = 'free'
                              else exists (select 1 from jsonb_each_text(av.slots) e(k, v) where e.v = 'free') end)
                    and not exists (select 1 from tickets t2 join shoots s2 on s2.id = t2.shoot_id where t2.person_id = p.id and s2.day = s.day
                                      and t2.status in ('grabbed', 'in_progress', 'done') and s2.status <> 'cancelled')
                  order by (select count(*) from tickets t3 where t3.person_id = p.id and t3.part = 'shoot' and t3.status = 'done') desc, p.name
                  limit 3) x), '[]'::jsonb),
             'asks', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'title', r.title, 'agent', a.name,
                        'options', coalesce(r.data -> 'options', '[]'::jsonb)) order by r.at desc)
                 from agent_reports r join sales_agents a on a.id = r.agent_id
                where r.state = 'open' and r.kind = 'task' and r.data ->> 'shoot_id' = s.id::text), '[]'::jsonb))
             order by s.day, public.shoot_start_at(s.day, s.start_time) nulls last), '[]'::jsonb) into crew
      from shoots s
      cross join lateral (select k.id from tickets k where k.shoot_id = s.id and k.part = 'shoot' and k.status = 'open' and k.person_id is null and not k.is_test
                           order by k.created_at limit 1) t
     where s.status = 'scheduled' and s.day between greatest(from_day, t0) and to_day;
    -- F55: Zuhayr's meetings (no crew, no money).
    select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'title', m.title, 'with', m.meet_with, 'day', m.day, 'start_time', m.start_time,
             'minutes', m.minutes, 'place', m.place, 'link', m.link) order by m.day, m.start_time), '[]'::jsonb) into meets
      from owner_meetings m
     where m.status = 'scheduled' and m.day between greatest(from_day, t0) and to_day;
    -- F55: each recurring rule's cycles in the next 4 weeks that have no shoot yet (light placeholders).
    select coalesce(jsonb_agg(jsonb_build_object('rule_id', r.id, 'title', r.title, 'day', x.day, 'start_time', r.start_time, 'cadence', r.cadence,
             'client', cr.client, 'deliverables', r.deliverables, 'made', exists (select 1 from recurring_made m where m.rule_id = r.id and m.day = x.day))
             order by x.day, r.title), '[]'::jsonb) into planned
      from public.recurring_dates(greatest(schedule_extras.from_day, t0), least(schedule_extras.to_day, t0 + 27) - greatest(schedule_extras.from_day, t0) + 1) x
      join recurring_shoots r on r.id = x.rule_id
      left join client_retainers cr on cr.id = r.retainer_id
     where least(schedule_extras.to_day, t0 + 27) >= greatest(schedule_extras.from_day, t0)
       and not exists (select 1 from shoots s where s.day = x.day and lower(trim(s.title)) = lower(trim(r.title)) and s.status <> 'cancelled');
  end if;
  return jsonb_build_object('grey', grey, 'crew', case when owner then crew else '[]'::jsonb end,
    'meetings', meets, 'planned', planned,
    -- Crew questions from agents that name no shoot Slate knows (topic crew only): listed on their own.
    'asks', case when owner then coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'title', r.title, 'agent', a.name, 'options', coalesce(r.data -> 'options', '[]'::jsonb)) order by r.at desc)
                   from agent_reports r join sales_agents a on a.id = r.agent_id
                  where r.state = 'open' and r.kind = 'task' and public.remote_is_crew_q(r.data)
                    and not exists (select 1 from shoots s where s.id::text = r.data ->> 'shoot_id' and s.status = 'scheduled' and s.day >= t0)), '[]'::jsonb)
                else '[]'::jsonb end);
end;
$$;
revoke execute on function public.schedule_extras(date, date) from public, anon;
grant execute on function public.schedule_extras(date, date) to authenticated, service_role;

-- ---------------------------------------------------------------- data drops: remote_commands kind 'drop'

alter table public.remote_commands drop constraint if exists remote_commands_kind_check;
alter table public.remote_commands add constraint remote_commands_kind_check check (kind in ('run', 'pause', 'resume', 'refresh', 'action', 'command',
  'approve', 'edit', 'reject', 'wake', 'remind', 'decide', 'drop'));

-- BEFORE INSERT, before remote_commands_in (triggers fire by name): a drop keeps only its text and
-- up to 10 files, each a signed URL into the private `drops` bucket. No agent handoff: the runner does it.
create or replace function public.remote_commands_drop() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  f jsonb;
  files jsonb := '[]'::jsonb;
  txt text := nullif(trim(coalesce(new.payload ->> 'text', '')), '');
begin
  if new.kind <> 'drop' then return new; end if;
  if jsonb_typeof(new.payload -> 'files') = 'array' then
    if jsonb_array_length(new.payload -> 'files') > 10 then raise exception 'TOO_MANY' using errcode = 'P0001'; end if;
    for f in select e from jsonb_array_elements(new.payload -> 'files') e loop
      if jsonb_typeof(f) <> 'object' or coalesce(f ->> 'signed_url', '') !~ '^https://[^\s]+/storage/v1/object/sign/drops/[^\s]+$'
         or length(f ->> 'signed_url') > 1200 then raise exception 'BAD_FILE' using errcode = 'P0001'; end if;
      files := files || jsonb_build_object('name', left(coalesce(nullif(regexp_replace(coalesce(f ->> 'name', ''), '[^A-Za-z0-9 ._()-]+', '', 'g'), ''), 'file'), 120),
                                           'mime', left(coalesce(nullif(f ->> 'mime', ''), 'application/octet-stream'), 100),
                                           'signed_url', f ->> 'signed_url');
    end loop;
  end if;
  if txt is null and jsonb_array_length(files) = 0 then raise exception 'EMPTY' using errcode = 'P0001'; end if;
  new.target := 'runner';
  new.payload := jsonb_strip_nulls(jsonb_build_object('text', txt, 'files', files));
  return new;
end;
$$;
revoke execute on function public.remote_commands_drop() from public, anon, authenticated;
drop trigger if exists remote_commands_a_drop on public.remote_commands;
create trigger remote_commands_a_drop before insert on public.remote_commands for each row execute function public.remote_commands_drop();

-- What the runner is sent (0065) now includes a drop's files (signed links, no money).
create or replace function public.remote_payload_public(p jsonb) returns jsonb
language sql immutable as $$
  select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb)
    from jsonb_each(coalesce(p, '{}'::jsonb)) e
   where e.key in ('text', 'reason', 'client', 'agents', 'label', 'card', 'to', 'why', 'action', 'scope', 'question', 'choice', 'ask_agent', 'files')
$$;

-- 0065's labels plus "Drop".
create or replace function public.remote_label(k text, t text, p jsonb) returns text
language sql immutable as $$
  select case k
    when 'run' then 'Run ' || t
    when 'pause' then 'Pause ' || case lower(t) when 'all' then 'all' when 'outreach' then 'outreach' else t end
    when 'resume' then 'Resume ' || case lower(t) when 'all' then 'all' when 'outreach' then 'outreach' else t end
    when 'refresh' then 'Refresh'
    when 'action' then coalesce(p ->> 'label', t)
    when 'command' then 'Command to ' || t
    when 'approve' then 'Approve: ' || coalesce(p ->> 'client', p ->> 'card', 'card')
    when 'edit' then 'Edit: ' || coalesce(p ->> 'client', p ->> 'card', 'card')
    when 'reject' then 'Reject: ' || coalesce(p ->> 'client', p ->> 'card', 'card')
    when 'wake' then 'Close it: ' || coalesce(p ->> 'client', 'hot lead')
    when 'remind' then 'Deposit reminder: ' || coalesce(p ->> 'client', 'client')
    when 'decide' then 'Decided: ' || coalesce(p ->> 'choice', '')
    when 'drop' then 'Drop' || case when jsonb_array_length(coalesce(p -> 'files', '[]'::jsonb)) > 0
                                    then ' · ' || jsonb_array_length(p -> 'files') || case when jsonb_array_length(p -> 'files') = 1 then ' file' else ' files' end
                                    else '' end
    else k end
$$;
revoke execute on function public.remote_label(text, text, jsonb) from public, anon;
grant execute on function public.remote_label(text, text, jsonb) to authenticated, service_role;

-- A drop the runner picked: have brain-sync pull its answer (remote_sync_kick, at most once per 2 min).
create or replace function public.remote_drop_picked() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.kind = 'drop' and new.status = 'picked' and old.status = 'queued' then
    begin
      perform public.remote_sync_kick();
    exception when others then null; -- a kick must never undo the pick
    end;
  end if;
  return null;
end;
$$;
revoke execute on function public.remote_drop_picked() from public, anon, authenticated;
drop trigger if exists remote_commands_drop_picked on public.remote_commands;
create trigger remote_commands_drop_picked after update of status on public.remote_commands
  for each row execute function public.remote_drop_picked();

-- pg_cron every 2 minutes: while a drop is open, kick brain-sync. Returns true when it kicked.
create or replace function public.remote_drop_kick() returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from remote_commands c where c.kind = 'drop' and c.status in ('picked', 'running')
                   and c.created_at > now() - interval '6 hours') then return false; end if;
  return public.remote_sync_kick();
end;
$$;
revoke execute on function public.remote_drop_kick() from public, anon, authenticated;
grant execute on function public.remote_drop_kick() to service_role;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'crewhub-remote-drop') then perform cron.unschedule('crewhub-remote-drop'); end if;
  perform cron.schedule('crewhub-remote-drop', '*/2 * * * *', 'select public.remote_drop_kick()');
  if exists (select 1 from cron.job where jobname = 'crewhub-meeting-remind') then perform cron.unschedule('crewhub-meeting-remind'); end if;
  perform cron.schedule('crewhub-meeting-remind', '*/5 * * * *', 'select public.meeting_remind()');
end;
$$;

-- ---------------------------------------------------------------- Storage bucket `drops` (owner only)

-- Private bucket; Zuhayr uploads, reads (signs) and deletes; nobody else. Skipped where there is no
-- Storage (the local test database).
do $$
begin
  if to_regclass('storage.buckets') is null or to_regclass('storage.objects') is null then return; end if;
  insert into storage.buckets (id, name, public, file_size_limit)
  values ('drops', 'drops', false, 20971520)  -- 20 MB a file
  on conflict (id) do update set public = false;
  execute 'drop policy if exists drops_owner_read on storage.objects';
  execute $p$create policy drops_owner_read on storage.objects for select to authenticated using (bucket_id = 'drops' and public.is_owner())$p$;
  execute 'drop policy if exists drops_owner_insert on storage.objects';
  execute $p$create policy drops_owner_insert on storage.objects for insert to authenticated with check (bucket_id = 'drops' and public.is_owner())$p$;
  execute 'drop policy if exists drops_owner_delete on storage.objects';
  execute $p$create policy drops_owner_delete on storage.objects for delete to authenticated using (bucket_id = 'drops' and public.is_owner())$p$;
end;
$$;

-- ---------------------------------------------------------------- runner files on claude/* branches

create table if not exists public.feed_branch_imports (
  sha         text primary key check (sha ~ '^[0-9a-f]{40}$'),   -- git blob sha of the file
  branch      text not null check (branch ~ '^claude/' and length(branch) <= 200),
  path        text not null check (path ~ '^Inbox/Slate/[^/]+\.json$' and length(path) <= 300),
  rows        int not null default 0,
  imported_at timestamptz not null default now()
);
alter table public.feed_branch_imports enable row level security;
revoke all on public.feed_branch_imports from public, anon, authenticated;
grant select on public.feed_branch_imports to authenticated;
grant select, insert, update, delete on public.feed_branch_imports to service_role;
drop policy if exists feed_branch_imports_owner_read on public.feed_branch_imports;
create policy feed_branch_imports_owner_read on public.feed_branch_imports for select to authenticated using (public.is_owner());

-- Which of these blob shas were imported already (brain-sync skips reading them). Server only.
create or replace function public.feed_branch_seen(shas jsonb) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(f.sha), '[]'::jsonb) from feed_branch_imports f
   where jsonb_typeof(shas) = 'array' and f.sha in (select jsonb_array_elements_text(shas))
$$;
revoke execute on function public.feed_branch_seen(jsonb) from public, anon, authenticated;
grant execute on function public.feed_branch_seen(jsonb) to service_role;

-- files: [{ branch, path, sha, rows: [envelopes] }]. Each file is imported once (by sha): its rows go
-- to agent_feed_import() in the same transaction as its mark, so a failed import is retried next run.
-- At most 50 files and 200 rows a call. Returns { files, seen, bad, feed }.
create or replace function public.feed_branch_import(files jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  f jsonb;
  batch jsonb := '[]'::jsonb;
  nf int := 0;
  ns int := 0;
  nb int := 0;
  rs jsonb;
  base text;
  res jsonb := null;
begin
  if jsonb_typeof(files) <> 'array' then return jsonb_build_object('files', 0, 'seen', 0, 'bad', 0, 'feed', null); end if;
  for f in select e from jsonb_array_elements(files) with ordinality a(e, i) where i <= 50 loop
    if jsonb_typeof(f) <> 'object' or coalesce(f ->> 'sha', '') !~ '^[0-9a-f]{40}$' or coalesce(f ->> 'branch', '') !~ '^claude/'
       or length(f ->> 'branch') > 200 or coalesce(f ->> 'path', '') !~ '^Inbox/Slate/[^/]+\.json$' or length(f ->> 'path') > 300 then
      nb := nb + 1; continue; end if;
    rs := case when jsonb_typeof(f -> 'rows') = 'array' then f -> 'rows' else '[]'::jsonb end;
    if jsonb_array_length(batch) + jsonb_array_length(rs) > 200 then exit; end if; -- the rest wait for the next run
    insert into feed_branch_imports (sha, branch, path, rows) values (f ->> 'sha', f ->> 'branch', f ->> 'path', jsonb_array_length(rs))
    on conflict (sha) do nothing;
    if not found then ns := ns + 1; continue; end if;
    nf := nf + 1;
    -- Tagged with the plain file name, like a file read from main (a re-sent report updates the same row).
    base := regexp_replace(f ->> 'path', '^Inbox/Slate/', '');
    batch := batch || coalesce((select jsonb_agg(case when e ? '_file' then e else e || jsonb_build_object('_file', base) end)
                                  from jsonb_array_elements(rs) e where jsonb_typeof(e) = 'object'), '[]'::jsonb);
  end loop;
  if jsonb_array_length(batch) > 0 then res := public.agent_feed_import(batch); end if;
  return jsonb_build_object('files', nf, 'seen', ns, 'bad', nb, 'feed', res);
end;
$$;
revoke execute on function public.feed_branch_import(jsonb) from public, anon, authenticated;
grant execute on function public.feed_branch_import(jsonb) to service_role;
