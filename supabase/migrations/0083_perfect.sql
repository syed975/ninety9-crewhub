-- 0083_perfect.sql — F71: fixes from the first live days of Slate (12/20). No new tables. Safe to run twice.
--
--   1. Health → Agents only counts agents we expect to run: active, not paused, with a next run on
--      their schedule (agent_status.next_run, from the helper's envelope or the agent's progress
--      file; a next run more than 36 h in the past is a schedule that stopped). Retired or never
--      scheduled agents (Audit Builder, Systems Manager, Slack Manager digest) no longer turn it red;
--      the board shows them grey "Not scheduled". health_inputs() adds agents[].next_run; the rule is
--      in supabase/functions/_shared/health_rules.ts (deno tests there).
--   2. Agents board value: "replied" counted every lead with a Deal stage, so every lead the Closer
--      owns (Lost ones too) was "replied" (42 found · 42 replied). Now, per lead:
--        found     a lead tied to the agent (it reported the lead, else the lead's Owner chat), as before
--        replied   the lead answered: Status Replied / Interested / Meeting booked / Proposal sent / Won,
--                  a reply tag anywhere in its notes ([REPLIED] … [AGREED], also before a later [LOST]),
--                  a Deal stage past first contact (Warm … Closed-out; not Lost), quoted or won
--        meetings  a meeting was booked: Status Meeting booked, [CALL BOOKED] / [AGREED] anywhere in the
--                  notes, a Deal stage of Yes or later, or won. A proposal alone is not a meeting.
--      agent_board() and the agent sheet both read agent_value(), so this fixes both.
--   3. onboarding_progress(): a 'push' step for crew, partner and owner, done when the person has a
--      push_subscriptions row. It replaces the crew 'notifications' step and is NOT ticked by
--      "already working" (Siraj worked shoots, so his list said notifications were on). Owner and
--      partner get only this step.
--   4. Sync errors on Home ("1 error in 24h") and the Settings badge ("1 sync errors"): only errors
--      with no later good run of the same source (sync_open_errors()). The 12/20 1 PM notion_leads
--      error stopped counting at the next good run. home_dashboard() (0064 wrapper) and hub_counts()
--      (now a wrapper over hub_counts_base(), same pattern as 0063) swap in that number.
-- Money: nothing new. agent_value() stays server only; agent_board() still hides $ from anyone without money.
-- Staging first; supabase/tests/rls.sql section 83 must print RLS OK.

-- ---------------------------------------------------------------- 1. Health: agents[].next_run

-- 0082's inputs, plus agents[].next_run.
create or replace function public.health_inputs() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'now', now(),
    'notion', jsonb_build_object(
      'last_ok', greatest((select s.last_synced from sync_state s where s.source = 'notion'),
                          (select max(l.at) from sync_log l where l.source = 'notion' and l.ok and l.at > now() - interval '3 days')),
      'last_error', (select s.last_error from sync_state s where s.source = 'notion')),
    'brain', jsonb_build_object('beat_at', (select value from app_config where key = 'health_beat:brain_sync')),
    'calendar', jsonb_build_object('as_of', (select value from app_config where key = 'health_beat:calendar_export')),
    'helper', jsonb_build_object(
      'status_at', (select coalesce(r.status_at, r.seen_at) from remote_runner r where r.id = 1),
      'late', (select coalesce(jsonb_agg(jsonb_build_object('label', public.remote_label(c.kind, c.target, c.payload), 'helper_at', c.helper_at)
                                         order by c.helper_at), '[]'::jsonb)
                 from remote_commands c
                where c.helper_at is not null and c.helper_at < now() - interval '90 minutes'
                  and c.created_at > now() - interval '2 days'
                  and (c.status in ('queued', 'picked', 'running')
                       or (c.status = 'failed' and c.error like 'The helper didn%' and c.done_at > now() - interval '1 hour')))),
    'slack', (select coalesce(jsonb_agg(jsonb_build_object('at', l.at, 'ok', l.ok) order by l.at desc), '[]'::jsonb)
                from (select at, ok from sync_log where source = 'slack' and at > now() - interval '1 day' order by at desc limit 20) l),
    'scanner', (select jsonb_build_object('last_report_at', a.last_report_at, 'active', a.active,
                                          'state', s.state, 'last_run', s.last_run, 'next_run', s.next_run)
                  from sales_agents a left join agent_status s on s.agent_id = a.id
                 where a.name = 'Booking Scanner'),
    'agents', (select coalesce(jsonb_agg(jsonb_build_object('name', a.name, 'active', a.active, 'state', s.state, 'last_run', s.last_run,
                                         'next_run', s.next_run,
                                         'stuck', coalesce((select r.state = 'running' and r.updated_at < now() - interval '45 minutes'
                                                              from agent_runs r where r.agent_id = a.id order by r.updated_at desc limit 1), false))
                                         order by a.sort, a.name), '[]'::jsonb)
                 from agent_status s join sales_agents a on a.id = s.agent_id
                where a.name <> 'Booking Scanner'))
$$;
revoke execute on function public.health_inputs() from public, anon, authenticated;
grant execute on function public.health_inputs() to service_role;

-- ---------------------------------------------------------------- 2. Agents board value

-- Same columns and windows as 0082; replied and meetings as in the header.
create or replace function public.agent_value(w0 timestamptz, m0 timestamptz)
returns table (agent text, win text, found bigint, replied bigint, meetings bigint, won bigint, booked numeric, collected numeric)
language sql stable security definer set search_path = public set jit = off as $$
  with d0 as (
    select lower(x.agent) as agent, x.came_at, x.won, x.won_at, x.value, x.collected, x.quoted,
           (x.paid_on::timestamp at time zone 'America/Chicago') as paid_at,
           coalesce(l.status, '') as status, coalesce(l.deal_stage, '') as stage, coalesce(l.note_tags, '') || ' ' || coalesce(l.notes, '') as tags
      from public.st_deals() x left join leads_mirror l on l.notion_id = x.id
     where x.agent is not null
  ),
  d as (
    select d0.*,
           d0.won or d0.quoted
             or d0.status in ('Replied', 'Interested', 'Meeting booked', 'Proposal sent', 'Won')
             or d0.stage in ('Warm', 'Quoted', 'Yes', 'Approved', 'Signed', 'Deposit', 'Booked', 'Delivered', 'Closed-out')
             or d0.tags ~* '\[\s*(replied|interested|call\s+owed|call\s+booked|proposal\s+sent|agreed)\s*\]' as replied,
           d0.won
             or d0.status = 'Meeting booked'
             or d0.stage in ('Yes', 'Approved', 'Signed', 'Deposit', 'Booked', 'Delivered', 'Closed-out')
             or d0.tags ~* '\[\s*(call\s+booked|agreed)\s*\]' as met
      from d0
  ),
  w (win, t0) as (values ('week', w0), ('month', m0), ('all', '-infinity'::timestamptz))
  select d.agent, w.win,
         count(*) filter (where came_at >= w.t0),
         count(*) filter (where came_at >= w.t0 and replied),
         count(*) filter (where came_at >= w.t0 and met),
         count(*) filter (where won and won_at >= w.t0),
         coalesce(sum(value) filter (where won and won_at >= w.t0), 0),
         coalesce(sum(collected) filter (where paid_at >= w.t0), 0)
    from d cross join w group by d.agent, w.win
$$;
revoke execute on function public.agent_value(timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.agent_value(timestamptz, timestamptz) to service_role;

-- ---------------------------------------------------------------- 3. Onboarding: the push step

-- 0072's list with 'push' in place of 'notifications' (see the header), for crew, partner and owner.
create or replace function public.onboarding_progress()
returns table (person_id uuid, name text, color text, step text, ord int, done boolean, done_at timestamptz)
language sql stable security definer set search_path = public as $$
  with steps(step, ord, crew_only) as (
    values ('installed', 1, true), ('push', 2, false), ('slack', 3, true), ('profile', 4, true), ('mega', 5, true),
           ('rules_read', 6, true), ('contract', 7, true), ('w9', 8, true), ('shadowed', 9, true)
  ),
  who as (
    select p.id, p.name, p.color, p.slack_id, p.setup_done, p.role,
           p.role = 'crew' and
           (p.setup_done
            or exists (select 1 from hours x where x.person_id = p.id)
            or exists (select 1 from tickets k where k.person_id = p.id and not k.is_test and k.status <> 'cancelled'
                         and coalesce(k.day, (k.created_at at time zone 'America/Chicago')::date) < public.central_today())
            or exists (select 1 from shoots s where p.id = any (coalesce(s.crew_ids, '{}')) and s.status <> 'cancelled'
                         and s.day < public.central_today())) as working
      from people p
     where p.active and p.role in ('crew', 'partner', 'owner')
       and (p.id = public.my_person_id() or public.is_owner() or public.partner_sees_person(p.id))
  )
  select w.id, w.name, w.color, s.step, s.ord,
         case s.step
           -- Never ticked by "already working": this is how call times and edits reach them.
           when 'push'    then exists (select 1 from push_subscriptions ps where ps.person_id = w.id)
           else w.working or case s.step
             when 'slack'   then w.slack_id is not null
             when 'profile' then w.setup_done
             when 'mega'    then exists (select 1 from mega_access m where m.person_id = w.id and m.status = 'accepted')
             else o.person_id is not null
           end
         end,
         case s.step
           when 'push'    then (select min(ps.created_at) from push_subscriptions ps where ps.person_id = w.id)
           when 'slack'   then null
           when 'profile' then null
           when 'mega'    then (select m.accepted_at from mega_access m where m.person_id = w.id and m.status = 'accepted')
           else o.done_at
         end
    from who w
    join steps s on w.role = 'crew' or not s.crew_only
    left join onboarding_steps o on o.person_id = w.id and o.step = s.step
   order by w.name, s.ord;
$$;
revoke execute on function public.onboarding_progress() from public, anon;
grant execute on function public.onboarding_progress() to authenticated, service_role;

-- ---------------------------------------------------------------- 4. Sync errors: unresolved only

create index if not exists sync_log_ok_source_idx on public.sync_log (source, at desc) where ok;

-- Errors in the last 24 h that no later good run of the same source has fixed (setup asks left out,
-- as 0050's Settings count did). Server only: the wrappers below call it.
create or replace function public.sync_open_errors() returns int
language sql stable security definer set search_path = public as $$
  select count(*)::int from sync_log l
   where not l.ok and l.at > now() - interval '24 hours'
     and not public.sync_is_setup(l.message)
     and not exists (select 1 from sync_log k where k.ok and k.source = l.source and k.at > l.at)
$$;
revoke execute on function public.sync_open_errors() from public, anon, authenticated;
grant execute on function public.sync_open_errors() to service_role;

-- hub_counts(): 0050's body becomes hub_counts_base() once (guarded), and hub_counts() wraps it.
do $$
begin
  if to_regprocedure('public.hub_counts_base()') is null then
    alter function public.hub_counts() rename to hub_counts_base;
  end if;
end $$;
revoke execute on function public.hub_counts_base() from public, anon, authenticated;
grant execute on function public.hub_counts_base() to service_role;

create or replace function public.hub_counts() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare out jsonb := public.hub_counts_base();
begin
  if out ? 'sync_errors' then out := out || jsonb_build_object('sync_errors', public.sync_open_errors()); end if;
  return out;
end;
$$;
revoke execute on function public.hub_counts() from public, anon;
grant execute on function public.hub_counts() to authenticated, service_role;

-- home_dashboard(): 0064's wrapper, plus sync.errors_24h = sync_open_errors() (owner only key).
create or replace function public.home_dashboard()
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  out jsonb := public.home_dashboard_cards();
  x jsonb;
begin
  if out is null or not public.is_owner() then return out; end if;
  if jsonb_typeof(out -> 'sync') = 'object' then
    out := jsonb_set(out, '{sync,errors_24h}', to_jsonb(public.sync_open_errors()));
  end if;
  -- Each part on its own, like the separate calls were: one that errors leaves its key null and
  -- Home draws the rest. (A statement timeout is not caught: it still fails the whole call.)
  begin x := public.home_briefs(); exception when others then x := null; end;
  out := out || jsonb_build_object('briefs', x);
  begin x := public.feed_needs(); exception when others then x := null; end;
  out := out || jsonb_build_object('feed', x);
  begin
    select coalesce(jsonb_agg(to_jsonb(a) - 'n' order by a.n), '[]'::jsonb) into x
      from public.onboarding_asks() with ordinality as a(kind, person_id, name, ref, email, phone, since, note, n);
  exception when others then x := null; end;
  out := out || jsonb_build_object('asks', x);
  begin x := public.booking_proposals_open(); exception when others then x := null; end;
  out := out || jsonb_build_object('proposals', x);
  begin x := public.pipeline_stuck_cached(); exception when others then x := null; end;
  out := out || jsonb_build_object('stuck', x);
  begin
    select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'title', t.title, 'note', t.note, 'person_id', t.person_id, 'due', t.due,
                                                 'status', t.status, 'done_at', t.done_at, 'created_by', t.created_by, 'created_at', t.created_at,
                                                 'needs_folder', t.needs_folder, 'who', jsonb_build_object('name', p.name))
                              order by t.due nulls last), '[]'::jsonb) into x
      from (select * from crew_tasks c
             where c.status <> 'cancelled' and (c.status = 'open' or c.done_at >= public.central_today() - 7)
             order by c.due nulls last limit 200) t
      left join people p on p.id = t.person_id;
  exception when others then x := null; end;
  out := out || jsonb_build_object('tasks', x);
  return out;
end;
$$;
revoke execute on function public.home_dashboard() from public, anon;
grant execute on function public.home_dashboard() to authenticated, service_role;
