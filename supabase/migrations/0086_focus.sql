-- 0086_focus.sql — F72: Zuhayr's Home asks only what's on his focus list.
--
--   * Needs you (owner Home) = Sales/Zuhayr focus list.md, max 5, nothing else. brain-sync puts
--     the parsed list in brain_snapshot.data.focus (scripts/brain-focus.mjs): no new table, so it is
--     owner-only like the rest of the snapshot (0025).
--   * "Decided by agents" (Home under Needs you, and Remote → Agents): info only, no buttons.
--     home_focus() merges, last 48 hours, newest first, max 20, each { agent, at, text, by }:
--       brain   brain_snapshot.data.decided: decision lines from today's and yesterday's Logs/
--       agent   asks an agent closed itself (agent_reports task done by a later progress file, 0082)
--       zuhayr  asks Zuhayr answered: agent_reports done / dismissed, Remote → Decisions answers
--               (remote_commands kind 'decide'), Office answers (office_answers)
--       expired asks that ran out after 7 days (agent_reports_expire, 0076)
--       agent   meetings booked and deals won (agent_wins)
--   * home_focus(): owner gets focus + decided. Partner gets decided only, $ amounts stripped
--     (agent_nomoney, 0082) unless partner_money. Crew and anon: null.
--   * nav_badges(): the owner also gets 'focus' (the number of focus items) for the header bell.
-- Agent asks and decision cards stay on Remote → Sales → Decisions, answered there by Zuhayr as before.
-- No new tables. Safe to run twice. supabase/tests/rls.sql section 86 must print RLS OK.

create or replace function public.home_focus() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  own boolean := public.is_owner();
  money boolean := public.is_owner() or public.partner_sees_money();
  snap jsonb;
  since timestamptz := now() - interval '48 hours';
  feed jsonb;
begin
  if not (own or public.is_partner()) then return null; end if;
  select b.data into snap from brain_snapshot b where b.id = 1;

  with src as (
    -- Brain log lines (already the last 48 h when the snapshot was built; filtered again here).
    select left(coalesce(d ->> 'agent', 'Agent'), 60) as agent, (d ->> 'at')::timestamptz as at, left(d ->> 'text', 300) as text, 'brain' as by
      from jsonb_array_elements(case when jsonb_typeof(snap -> 'decided') = 'array' then snap -> 'decided' else '[]'::jsonb end) d
     where d ->> 'text' is not null and (d ->> 'at') ~ '^\d{4}-\d{2}-\d{2}T'
    union all
    -- Asks that were closed: by the agent (a later progress file), by Zuhayr, or by the 7-day expiry.
    select a.name,
           x.decided_at,
           case
             when x.state = 'expired' then 'Expired after 7 days: ' || x.title
             when x.state = 'dismissed' then 'Zuhayr dismissed: ' || x.title
             when x.src_key like 'progress:%' then 'Sorted it out: ' || x.title
             else 'Zuhayr marked done: ' || x.title
           end,
           case when x.state = 'expired' then 'expired' when x.state = 'done' and x.src_key like 'progress:%' then 'agent' else 'zuhayr' end
      from agent_reports x join sales_agents a on a.id = x.agent_id
     where x.kind = 'task' and x.state in ('done', 'dismissed', 'expired') and x.decided_at > since
    union all
    -- Answers from Remote → Decisions.
    select coalesce(nullif(c.payload ->> 'ask_agent', ''), 'Zuhayr'), c.created_at,
           'Zuhayr answered: ' || coalesce(c.payload ->> 'question', c.target) || ' → ' || coalesce(c.payload ->> 'choice', ''), 'zuhayr'
      from remote_commands c
     where c.kind = 'decide' and c.created_at > since
    union all
    select 'Office', o.answered_at, 'Zuhayr answered: ' || coalesce(o.decision, o.decision_key) || ' → ' || o.answer, 'zuhayr'
      from office_answers o
     where o.answered_at > since
    union all
    -- Wins that are decisions: meetings booked, deals won.
    select a.name, w.at,
           case when w.kind = 'deal_won' then 'Won: ' else 'Meeting booked: ' end || coalesce(nullif(w.label, ''), w.count || ' this run'),
           'agent'
      from agent_wins w join sales_agents a on a.id = w.agent_id
     where w.kind in ('meeting_booked', 'deal_won') and w.at > since
  ), kept as (
    select * from src where at > since and at <= now() + interval '1 hour' and text is not null
    order by at desc limit 20
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'agent', agent, 'at', at, 'by', by,
           'text', left(case when money then text else coalesce(public.agent_nomoney(text), '') end, 300)) order by at desc), '[]'::jsonb)
    into feed from kept;

  return jsonb_build_object(
    'focus', case when own and jsonb_typeof(snap -> 'focus') = 'object' then snap -> 'focus' end,
    'decided', feed,
    'synced_at', (select b.synced_at from brain_snapshot b where b.id = 1));
end;
$$;
revoke execute on function public.home_focus() from public, anon;
grant execute on function public.home_focus() to authenticated, service_role;

-- 0063's nav_badges plus 'focus' for the owner (the header bell on every tab, F72).
create or replace function public.nav_badges()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  me uuid := public.my_person_id();
  out jsonb;
begin
  if me is null then return null; end if;
  out := jsonb_build_object('inbox', (select count(*) from notifications n where n.person_id = me and n.read_at is null));
  if public.is_owner() then
    out := out || jsonb_build_object('crewhub', (select count(*) from name_claims c where c.status = 'pending')
                                               + (select count(*) from needs n where n.status = 'open'),
                                     'focus', (select least(5, coalesce(jsonb_array_length(case when jsonb_typeof(b.data -> 'focus' -> 'items') = 'array'
                                                then b.data -> 'focus' -> 'items' end), 0)) from brain_snapshot b where b.id = 1));
    out := out || jsonb_build_object('focus', coalesce((out ->> 'focus')::int, 0));
  end if;
  return out;
end;
$$;
revoke execute on function public.nav_badges() from public, anon;
grant execute on function public.nav_badges() to authenticated, service_role;

do $$ begin
  execute 'alter function public.home_focus() set jit = off';
  execute 'alter function public.nav_badges() set jit = off';
end $$;
