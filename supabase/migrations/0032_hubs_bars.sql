-- 0032_hubs_bars.sql — Slate structure: 4-tab bars, Jobs and Team hub tabs, hub groups,
-- live hub counts, and a server-side clash check on grabs.
--
--   * Clash check. A crew grab (grab_ticket, also used by Accept on an offer and the All open
--     jobs list) and a Slack grab (grab_ticket_as) are refused when the shoot overlaps a shoot
--     the person already holds. Same timing rule as Home (shoot_window(), 0030). The error
--     text is "Clashes with <shoot>" (public title for crew and Slack), shown as is by the
--     app and by Slack. A BEFORE UPDATE trigger on tickets does it, so every grab path is
--     covered without copying grab_ticket(). Owner/partner edits and the Notion sync
--     (service role, no flag) are never blocked.
--   * assign_ticket(ticket, person): owner only. Puts someone on an open part directly. Not
--     blocked by a clash; it returns the clashing shoot's title so the app can warn.
--   * hub_counts(): one call with the live counts for the Me list, Jobs and the Team hub, for
--     the caller only. Money counts (hours to approve, payroll ready, quotes out) only for the
--     owner and the partner with settings.partner_money; everyone else gets "money": null.
--   * Modules: new tabs "jobs" (all roles) and "teamhub" (owner: Team, partner: Crew). Bottom
--     bars become 4 tabs:
--       owner   Home · Schedule · Jobs · Team
--       partner Home · Schedule · Edits · Crew
--       crew    Home · Schedule · Jobs · Me
--       editor  Home · Edits · Jobs · Me
--     Groups become the hubs: Shoots, Edits, Crew, Money, Office, You. Both are changed by
--     nav_bars_0032(), only where a row still has the value an earlier migration gave it (the
--     0030 guard), so anything Zuhayr changed by hand stays. "shoots" stays as a row; the app
--     sends ?tab=shoots to the Schedule tab.
--
-- RLS: no new tables. New functions are security definer and re-check the caller.
-- Safe to run twice. Run on staging first; supabase/tests/rls.sql must print RLS OK.

-- ---------------------------------------------------------------- clash check

-- The shoot `person` already holds that overlaps this ticket's shoot, or null.
-- Leads get the real title; crew and Slack get the public one (private clients by job type).
create or replace function public.grab_clash(person uuid, ticket uuid) returns text
language sql stable security definer set search_path = public as $$
  select case when public.is_lead() then hs.title else public.public_title(hs.title, public.shoot_is_private(hs.id), hs.kind) end
    from tickets t
    left join shoots s on s.id = t.shoot_id
    join tickets ht on ht.person_id = person and ht.part = 'shoot' and ht.status in ('grabbed', 'in_progress') and ht.id <> t.id
    join shoots hs on hs.id = ht.shoot_id
   where t.id = ticket and t.part = 'shoot'
     and hs.status = 'scheduled' and hs.id is distinct from t.shoot_id
     and public.shoot_window(hs.day, hs.start_time, hs.end_time, hs.est_hours)
         && public.shoot_window(coalesce(s.day, t.day), coalesce(s.start_time, t.start_time),
                                coalesce(s.end_time, t.end_time), coalesce(nullif(s.est_hours, 0), t.est_hours))
   order by hs.day, hs.start_time
   limit 1;
$$;
revoke execute on function public.grab_clash(uuid, uuid) from public, anon, authenticated;
grant execute on function public.grab_clash(uuid, uuid) to service_role;

-- Runs on every ticket update. Checks only grabs: a crew member taking a shoot part
-- (signed in, not owner/partner), or grab_ticket_as() from Slack (sets crewhub.grab_as).
create or replace function public.block_grab_clash() returns trigger
language plpgsql security definer set search_path = public as $$
declare c text;
begin
  if new.person_id is not null and new.person_id is distinct from old.person_id
     and new.part = 'shoot' and new.status in ('grabbed', 'in_progress')
     and ((auth.uid() is not null and not public.is_lead())
          or coalesce(current_setting('crewhub.grab_as', true), '') = 'on') then
    c := public.grab_clash(new.person_id, new.id);
    if c is not null then
      raise exception 'Clashes with %', c using errcode = 'P0001';
    end if;
  end if;
  return new;
end;
$$;
revoke execute on function public.block_grab_clash() from public, anon, authenticated;
drop trigger if exists block_grab_clash on public.tickets;
create trigger block_grab_clash before update on public.tickets
  for each row execute function public.block_grab_clash();

-- Slack grab: same as 0008, plus the flag that turns the clash check on for this call.
create or replace function public.grab_ticket_as(person uuid, ticket uuid, with_edit boolean default false)
returns int
language plpgsql security definer set search_path = public as $$
declare
  t tickets%rowtype;
  sib tickets%rowtype;
  n int := 0;
begin
  perform set_config('crewhub.grab_as', 'on', true);
  if not exists (select 1 from people where id = person and active) then
    raise exception 'NOT_INVITED' using errcode = 'P0001';
  end if;
  select * into t from tickets where id = ticket for update;
  if not found or t.status <> 'open' or t.is_test then
    raise exception 'TICKET_TAKEN' using errcode = 'P0001';
  end if;
  update tickets set status = 'grabbed', person_id = person, grabbed_at = now() where id = t.id;
  n := 1;
  if t.part in ('edit', 'design') then
    insert into edits (ticket_id, person_id, project, client_name, due, note)
    values (t.id, person, t.title, (select name from clients where id = t.client_id), coalesce(t.due, t.day), t.note);
  end if;
  if with_edit and t.part = 'shoot' then
    for sib in
      select * from tickets
       where group_id = t.group_id and id <> t.id and part in ('edit', 'design') and status = 'open'
       for update
    loop
      update tickets set status = 'grabbed', person_id = person, grabbed_at = now() where id = sib.id;
      insert into edits (ticket_id, person_id, project, client_name, due, note)
      values (sib.id, person, sib.title, (select name from clients where id = sib.client_id), coalesce(sib.due, sib.day), sib.note);
      n := n + 1;
    end loop;
  end if;
  perform set_config('crewhub.grab_as', '', true);
  return n;
end;
$$;
revoke execute on function public.grab_ticket_as(uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.grab_ticket_as(uuid, uuid, boolean) to service_role;

-- Owner: put someone on an open part. Returns the clashing shoot (a warning) or null.
create or replace function public.assign_ticket(ticket uuid, person uuid) returns text
language plpgsql security definer set search_path = public as $$
declare
  t tickets%rowtype;
  c text;
begin
  if not public.is_owner() then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  if not exists (select 1 from people where id = person and active) then
    raise exception 'NO_PERSON' using errcode = 'P0001';
  end if;
  select * into t from tickets where id = ticket for update;
  if not found or t.status <> 'open' then raise exception 'TICKET_TAKEN' using errcode = 'P0001'; end if;
  c := public.grab_clash(person, ticket);
  update tickets set status = 'grabbed', person_id = person, grabbed_at = now() where id = t.id;
  if t.part in ('edit', 'design') then
    insert into edits (ticket_id, person_id, project, client_name, due, note)
    values (t.id, person, t.title, (select name from clients where id = t.client_id), coalesce(t.due, t.day), t.note);
  end if;
  -- Anyone it was offered to can't take it now.
  update ticket_offers set status = 'expired' where ticket_id = t.id and status = 'offered';
  return c;
end;
$$;
revoke execute on function public.assign_ticket(uuid, uuid) from public, anon;
grant execute on function public.assign_ticket(uuid, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------- hub_counts()

create or replace function public.hub_counts() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  me uuid := public.my_person_id();
  own boolean := public.is_owner();
  lead boolean := public.is_lead();
  money boolean := public.is_owner() or public.partner_sees_money();
  d0 date := public.central_today();
  snap jsonb;
  out jsonb;
begin
  if me is null then return null; end if;
  -- Everyone: their own work.
  out := jsonb_build_object(
    'inbox', (select count(*) from notifications n where n.person_id = me and n.read_at is null),
    'jobs', (select count(distinct t.group_id) from tickets t
              where t.status = 'open' and (not t.is_test or public.show_test_tickets())
                and not public.shoot_on_hold(t.shoot_id) and public.is_current(t)),
    'offers', (select count(*) from public.my_offers()),
    'edits', (select count(*) from edits e where e.person_id = me and e.status <> 'Delivered'),
    'gear', (select count(*) from gear_checkouts g where g.person_id = me and g.back_at is null),
    'hours', (select count(*) from hours h left join hours_pay hp on hp.hours_id = h.id
               where h.person_id = me and coalesce(hp.status, 'pending') in ('pending', 'footage') and h.date >= d0 - 56),
    'money', null);

  if lead then
    out := out || jsonb_build_object(
      'people', (select count(*) from people p where p.active and p.role <> 'owner'),
      'onboarding', (select count(distinct o.person_id) from public.onboarding_progress() o where not o.done),
      'booking', (select count(*) from booking_intake b where coalesce(b.status, 'New') = 'New'),
      'taken', (select count(*) from tickets t where t.status in ('grabbed', 'in_progress') and not t.is_test and public.is_current(t)),
      'unstaffed', (select count(*) from shoots s
                     where s.status = 'scheduled' and s.day between d0 and d0 + 7 and cardinality(s.crew_ids) = 0
                       and not exists (select 1 from tickets t where t.shoot_id = s.id and t.part = 'shoot'
                                         and t.person_id is not null and t.status <> 'cancelled')),
      -- Who's on now: clocked in, or checked in on a shoot today. First names only.
      'on_now', coalesce((select jsonb_agg(distinct jsonb_build_object('id', x.id, 'name', x.name, 'what', x.what))
                            from (select pp.id, split_part(pp.name, ' ', 1) as name, 'Clocked in' as what
                                    from time_clock c join people pp on pp.id = c.person_id where c.ended_at is null
                                  union
                                  select pp.id, split_part(pp.name, ' ', 1), 'Checked in'
                                    from rsvps r join shoots s on s.id = r.shoot_id join people pp on pp.id = r.person_id
                                   where s.day = d0 and r.checked_in_at is not null
                                     and not exists (select 1 from time_clock c where c.person_id = pp.id and c.ended_at is null)) x), '[]'::jsonb));
  end if;

  if own then
    select data into snap from brain_snapshot where id = 1;
    out := out || jsonb_build_object(
      'crewhub', (select count(*) from name_claims c where c.status = 'pending') + (select count(*) from needs n where n.status = 'open'),
      'office', (select count(*) from jsonb_array_elements(case when jsonb_typeof(snap -> 'decisions') = 'array' then snap -> 'decisions' else '[]'::jsonb end) d
                  where not exists (select 1 from office_answers a where a.decision_key = d ->> 'key')),
      'sync_errors', (select count(*) from sync_log l where not l.ok and l.at > now() - interval '24 hours'));
  end if;

  if money then
    out := out || jsonb_build_object('money', jsonb_build_object(
      'hours_approve', (select count(*) from hours h left join hours_pay hp on hp.hours_id = h.id
                         where coalesce(hp.status, 'pending') = 'pending' and h.date >= d0 - 56),
      'payroll', public.payroll_ready_count(),
      -- Quotes out: priced in the last 30 days, no shoot draft made from them yet.
      'quotes', (select count(*) from quotes q where q.price is not null and q.created_at > now() - interval '30 days'
                   and not exists (select 1 from quote_bookings b where b.quote_id = q.id))));
  end if;
  return out;
end;
$$;
revoke execute on function public.hub_counts() from public, anon;
grant execute on function public.hub_counts() to authenticated, service_role;

-- ---------------------------------------------------------------- modules (UI only)

insert into public.modules (key, label, enabled, roles, sort, config) values
  ('jobs',    'Jobs', true, '{owner,partner,crew}', 3, '{"group":"Shoots","primary":{"owner":3,"crew":3,"editor":3},"built":"0032"}'),
  ('teamhub', 'Team', true, '{owner,partner}',      4, '{"group":"Crew","primary":{"owner":4,"partner":4},"built":"0032"}')
on conflict (key) do nothing;

-- Bars and groups. A row changes only while it still has the value an earlier migration
-- gave it (0019/0030 for slots; the old Work/Team/Admin/You/Other names for groups).
-- A function so rls.sql can check that a hand-edited row is left alone.
create or replace function public.nav_bars_0032() returns void
language plpgsql security definer set search_path = public as $$
begin
  update modules m set config = m.config || jsonb_build_object('primary', v.new_slots)
  from (values
    ('home',     '{"owner":1,"partner":2,"crew":1,"editor":1}'::jsonb, '{"owner":1,"partner":1,"crew":1,"editor":1}'::jsonb),
    ('schedule', '{}',                                     '{"owner":2,"partner":2,"crew":2}'),
    ('edits',    '{"partner":4,"crew":3,"editor":2}',      '{"partner":3,"editor":2}'),
    ('me',       '{}',                                     '{"crew":4,"editor":4}'),
    ('creative', '{"partner":1}',                          '{}'),
    ('crewhub',  '{"owner":2}',                            '{}'),
    ('shoots',   '{"owner":3,"partner":3,"crew":2}',       '{}'),
    ('deliv',    '{"editor":3}',                           '{}'),
    ('hours',    '{"crew":4,"editor":4}',                  '{}'),
    ('pay',      '{"owner":4}',                            '{}')
  ) as v(key, old_slots, new_slots)
  where m.key = v.key
    and (m.config -> 'primary' = v.old_slots or (v.old_slots = '{}'::jsonb and not (m.config ? 'primary')));

  update modules m set config = m.config || jsonb_build_object('group', v.grp)
  from (values
    ('schedule', 'Shoots'), ('shoots', 'Shoots'), ('gear', 'Shoots'), ('deliv', 'Shoots'), ('booking', 'Shoots'), ('jobs', 'Shoots'),
    ('edits', 'Edits'), ('creative', 'Edits'),
    ('teamhub', 'Crew'), ('team', 'Crew'), ('people', 'Crew'), ('avail', 'Crew'), ('hours', 'Crew'),
    ('resources', 'Crew'), ('crewhub', 'Crew'), ('hub', 'Crew'),
    ('pay', 'Money'), ('payroll', 'Money'), ('quote', 'Money'),
    ('office', 'Office'), ('log', 'Office'), ('settings', 'Office'), ('dash', 'Office'), ('sales', 'Office'),
    ('home', 'You'), ('inbox', 'You'), ('me', 'You')
  ) as v(key, grp)
  where m.key = v.key
    and (not (m.config ? 'group') or m.config ->> 'group' in ('Work', 'Team', 'Admin', 'You', 'Other'))
    and m.config ->> 'group' is distinct from v.grp;
end;
$$;
revoke execute on function public.nav_bars_0032() from public, anon, authenticated, service_role;

select public.nav_bars_0032();
