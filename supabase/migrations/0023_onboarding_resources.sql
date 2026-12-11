-- 0023_onboarding_resources.sql — onboarding checklist, resources library, team pages.
--
--   * onboarding_steps: one row per ticked step per person. Some steps tick themselves
--     (onboarding_progress() reads push_subscriptions, people.slack_id, people.setup_done);
--     the person ticks 'installed' and 'rules_read' through tick_onboarding(); Zuhayr ticks
--     contract, W-9 and first shoot shadowed. Tick only: no documents are stored.
--   * resources: How we shoot / Gear / Editing / Delivery / Policies / Templates / Links. Markdown body,
--     optional link. Owner and partner write, everyone signed in reads. Rows with hub_key show
--     the Hub block's text (hub_blocks stays the one copy of Links / How a shoot runs / Ground rules).
--   * person_gear: gear a person owns (item + note, no money). Everyone signed in reads it for
--     planning; a person edits only their own rows; the owner edits all.
--   * profiles.photo_url / portfolio_url / instagram: the public part of a team card. Set by the
--     person (profiles_self_all, 0005).
--   * team_cards(pid): public card fields for everyone signed in. Never email, phone, emergency
--     contact, legal name or pay. team_person_shoots(pid): one person's confirmed shoots, same
--     rules as team_schedule() (0009): no tentative shoots, private clients as job type only.
--   * When Zuhayr ticks a step for someone, they get a notification (notify(), 0021, kind
--     'onboarding', opens Hub → Getting started). Their own ticks don't notify them.
--   * modules rows: Team and Resources (all roles, group Team).
--
-- Rules (same as 0001/0005): RLS on every new table with explicit policies here; explicit grants.
-- Safe to run twice. Run on staging first; supabase/tests/rls.sql must print RLS OK.

-- ---------------------------------------------------------------- onboarding

create table if not exists public.onboarding_steps (
  person_id uuid not null references public.people (id) on delete cascade,
  step      text not null check (step in ('installed', 'notifications', 'slack', 'profile',
                                          'rules_read', 'contract', 'w9', 'shadowed')),
  done_at   timestamptz not null default now(),
  done_by   uuid references public.people (id) on delete set null,
  primary key (person_id, step)
);

-- Every active non-owner person's checklist with done/not done per step.
-- Owner: everyone. Partner: everyone but Zuhayr (who has no checklist anyway). Crew: themselves.
-- notifications / slack / profile come from the live data, so they can't be ticked by hand.
create or replace function public.onboarding_progress()
returns table (person_id uuid, name text, color text, step text, ord int, done boolean, done_at timestamptz)
language sql stable security definer set search_path = public as $$
  with steps(step, ord) as (
    values ('installed', 1), ('notifications', 2), ('slack', 3), ('profile', 4),
           ('rules_read', 5), ('contract', 6), ('w9', 7), ('shadowed', 8)
  ),
  who as (
    select p.id, p.name, p.color, p.slack_id, p.setup_done
      from people p
     where p.active and p.role <> 'owner'
       and (p.id = public.my_person_id() or public.is_owner() or public.partner_sees_person(p.id))
  )
  select w.id, w.name, w.color, s.step, s.ord,
         case s.step
           when 'notifications' then exists (select 1 from push_subscriptions ps where ps.person_id = w.id)
           when 'slack'         then w.slack_id is not null
           when 'profile'       then w.setup_done
           else o.person_id is not null
         end,
         case s.step
           when 'notifications' then (select min(ps.created_at) from push_subscriptions ps where ps.person_id = w.id)
           when 'slack'   then null
           when 'profile' then null
           else o.done_at
         end
    from who w
   cross join steps s
    left join onboarding_steps o on o.person_id = w.id and o.step = s.step
   order by w.name, s.ord;
$$;

-- The person ticks their own self-serve steps. Anything else is Zuhayr's.
create or replace function public.tick_onboarding(what text)
returns void
language plpgsql volatile security definer set search_path = public as $$
declare me uuid := public.my_person_id();
begin
  if me is null then raise exception 'Not signed in' using errcode = '42501'; end if;
  if what not in ('installed', 'rules_read') then
    raise exception 'Only Zuhayr can tick that step' using errcode = '42501';
  end if;
  insert into onboarding_steps (person_id, step, done_by) values (me, what, me)
  on conflict (person_id, step) do nothing;
end;
$$;

-- Zuhayr ticked a step for someone: tell them. Several ticks within 10 minutes merge into
-- one notification (same ref), showing the latest step.
create or replace function public.notify_onboarding() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.done_by is distinct from new.person_id then
    perform public.notify(new.person_id, 'onboarding', 'Getting started',
      'Zuhayr ticked: ' || case new.step
        when 'contract' then 'Contract signed' when 'w9' then 'W-9 received'
        when 'shadowed' then 'First shoot shadowed' when 'installed' then 'App on your home screen'
        when 'rules_read' then 'Read the ground rules' else new.step end,
      '?tab=hub&section=onboarding', 'onboarding:' || new.person_id);
  end if;
  return null;
end;
$$;
drop trigger if exists notify_onboarding on public.onboarding_steps;
create trigger notify_onboarding after insert on public.onboarding_steps
  for each row execute function public.notify_onboarding();
revoke execute on function public.notify_onboarding() from public, anon, authenticated;

-- ---------------------------------------------------------------- resources

create table if not exists public.resources (
  id         uuid primary key default gen_random_uuid(),
  title      text not null check (length(trim(title)) > 0),
  category   text not null default 'How we shoot',
  body       text not null default '',
  url        text check (url is null or url ~ '^https://\S+$'),
  pinned     boolean not null default false,
  sort       int not null default 100,
  hub_key    text unique references public.hub_blocks (key) on delete set null,
  updated_by uuid references public.people (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Categories as a named constraint so the list can change in a later migration.
alter table public.resources drop constraint if exists resources_category_check;
alter table public.resources add constraint resources_category_check
  check (category in ('How we shoot', 'Gear', 'Editing', 'Delivery', 'Policies', 'Templates', 'Links'));

-- The Hub's three blocks, as resources that point at them (the text stays in hub_blocks).
insert into public.resources (title, category, pinned, sort, hub_key)
select v.title, v.category, v.pinned, v.sort, v.hub_key
  from (values ('Ground rules', 'Policies', true, 10, 'rules'),
               ('How a shoot runs', 'How we shoot', true, 20, 'flow'),
               ('Links', 'Links', false, 30, 'links')) as v(title, category, pinned, sort, hub_key)
 where exists (select 1 from public.hub_blocks b where b.key = v.hub_key)
on conflict (hub_key) do nothing;

-- ---------------------------------------------------------------- gear people own

create table if not exists public.person_gear (
  id         uuid primary key default gen_random_uuid(),
  person_id  uuid not null references public.people (id) on delete cascade,
  item       text not null check (length(trim(item)) between 1 and 80),
  note       text check (note is null or length(note) <= 200),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists person_gear_person_idx on public.person_gear (person_id);

-- ---------------------------------------------------------------- public card fields

alter table public.profiles add column if not exists photo_url     text;
alter table public.profiles add column if not exists portfolio_url text;
alter table public.profiles add column if not exists instagram     text;

do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.profiles'::regclass and conname = 'profiles_card_links_check') then
    alter table public.profiles add constraint profiles_card_links_check check (
      (photo_url is null or photo_url ~ '^https://\S+$')
      and (portfolio_url is null or portfolio_url ~ '^https://\S+$')
      and (instagram is null or instagram ~ '^[A-Za-z0-9._]{1,30}$'));
  end if;
end $$;

-- Public team card: what any teammate may see. No email, phone, emergency contact,
-- legal name, Slack ID or pay. pid null = everyone active.
create or replace function public.team_cards(pid uuid default null)
returns table (id uuid, name text, role text, color text, skills text[], level text, role_note text,
               photo_url text, portfolio_url text, instagram text, gear text[])
language sql stable security definer set search_path = public as $$
  select p.id, p.name, p.role, p.color,
         case when cardinality(p.skills) > 0 then p.skills else coalesce(pr.roles, '{}') end,
         p.level, p.role_note, pr.photo_url, pr.portfolio_url, pr.instagram,
         coalesce((select array_agg(g.item order by g.item) from person_gear g where g.person_id = p.id), '{}')
    from people p
    left join profiles pr on pr.person_id = p.id
   where public.my_person_id() is not null and p.active
     and (pid is null or p.id = pid)
   order by case p.role when 'owner' then 0 when 'partner' then 1 else 2 end, p.name;
$$;

-- One person's confirmed shoots coming up (they hold the shoot ticket). Same exposure as
-- team_schedule(): Scheduled only, private clients as job type with no place or client.
create or replace function public.team_person_shoots(pid uuid, days int default 30)
returns table (shoot_id uuid, day date, start_time text, end_time text, title text, kind text, place text, client text)
language sql stable security definer set search_path = public as $$
  select s.id, s.day, s.start_time, s.end_time,
         case when c.private then coalesce(nullif(s.kind, ''), 'Private shoot') else s.title end,
         s.kind,
         case when c.private then null else s.place end,
         case when c.private then null else c.name end
    from shoots s
    left join clients c on c.id = s.client_id
   where public.my_person_id() is not null
     and s.status = 'scheduled'
     and s.day between public.central_today() and public.central_today() + least(greatest(days, 1), 60)
     and exists (select 1 from tickets t
                  where t.shoot_id = s.id and t.part = 'shoot' and t.person_id = pid
                    and t.status in ('grabbed', 'in_progress', 'done') and not t.is_test)
   order by s.day, s.start_time;
$$;

-- ---------------------------------------------------------------- triggers

do $$
declare t text;
begin
  foreach t in array array['resources', 'person_gear'] loop
    execute format('drop trigger if exists touch_%1$s on public.%1$s', t);
    execute format('create trigger touch_%1$s before update on public.%1$s
                    for each row execute function public.touch_updated_at()', t);
  end loop;
  -- Contract / W-9 ticks and resource edits show in the owner's Log.
  foreach t in array array['onboarding_steps', 'resources'] loop
    execute format('drop trigger if exists audit_%1$s on public.%1$s', t);
    execute format('create trigger audit_%1$s after insert or update or delete on public.%1$s
                    for each row execute function public.audit_row()', t);
  end loop;
end;
$$;

-- ---------------------------------------------------------------- row-level security

alter table public.onboarding_steps enable row level security;
alter table public.resources        enable row level security;
alter table public.person_gear      enable row level security;
revoke all on public.onboarding_steps, public.resources, public.person_gear from anon;

-- onboarding_steps: owner everything; partner reads crew rows; crew read their own.
-- Nobody but the owner writes directly; crew tick through tick_onboarding().
drop policy if exists onboarding_steps_owner_all on public.onboarding_steps;
create policy onboarding_steps_owner_all on public.onboarding_steps for all to authenticated
  using (public.is_owner()) with check (public.is_owner());
drop policy if exists onboarding_steps_partner_read on public.onboarding_steps;
create policy onboarding_steps_partner_read on public.onboarding_steps for select to authenticated
  using (public.partner_sees_person(person_id));
drop policy if exists onboarding_steps_self_read on public.onboarding_steps;
create policy onboarding_steps_self_read on public.onboarding_steps for select to authenticated
  using (person_id = public.my_person_id());

-- resources: everyone signed in reads; owner and partner write.
drop policy if exists resources_member_read on public.resources;
create policy resources_member_read on public.resources for select to authenticated
  using (public.my_person_id() is not null);
drop policy if exists resources_lead_all on public.resources;
create policy resources_lead_all on public.resources for all to authenticated
  using (public.is_lead()) with check (public.is_lead());

-- person_gear: everyone signed in reads (planning, no money); own rows editable; owner all.
drop policy if exists person_gear_member_read on public.person_gear;
create policy person_gear_member_read on public.person_gear for select to authenticated
  using (public.my_person_id() is not null);
drop policy if exists person_gear_self_all on public.person_gear;
create policy person_gear_self_all on public.person_gear for all to authenticated
  using (person_id = public.my_person_id()) with check (person_id = public.my_person_id());
drop policy if exists person_gear_owner_all on public.person_gear;
create policy person_gear_owner_all on public.person_gear for all to authenticated
  using (public.is_owner()) with check (public.is_owner());

-- ---------------------------------------------------------------- grants (RLS still decides rows)

grant select, insert, update, delete on public.onboarding_steps, public.resources, public.person_gear to authenticated;
grant all on public.onboarding_steps, public.resources, public.person_gear to service_role;

revoke execute on function public.onboarding_progress(), public.tick_onboarding(text),
  public.team_cards(uuid), public.team_person_shoots(uuid, int) from public, anon;
grant execute on function public.onboarding_progress(), public.tick_onboarding(text),
  public.team_cards(uuid), public.team_person_shoots(uuid, int) to authenticated, service_role;

-- ---------------------------------------------------------------- modules (UI only, 0010/0019)

insert into public.modules (key, label, enabled, roles, sort, config) values
  ('team',      'Team',      true, '{owner,partner,crew}', 72, '{"group":"Team","primary":{}}'),
  ('resources', 'Resources', true, '{owner,partner,crew}', 74, '{"group":"Team","primary":{}}')
on conflict (key) do nothing;
