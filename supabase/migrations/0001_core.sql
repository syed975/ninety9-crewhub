-- 0001_core.sql — CrewHub core: people, invites, pay rates, settings, audit log.
--
-- Rules this file enforces (see README "Auth and row-level security"):
--   * Invite-only: an auth account can only be created for an email/phone that is on
--     the active `people` list. Strangers are refused at sign-up, by the database.
--   * RLS is ON for every table. Nothing is readable without a policy below.
--   * Money tables (pay_rates) are owner-only. Partner gets them only if
--     settings.partner_money is turned on by the owner. Crew never.
--   * Every change to people and pay_rates is written to audit_log by a trigger.
--
-- Run once in the Supabase SQL editor (production and staging), then 0002_seed_owner.sql.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- tables

create table if not exists public.people (
  id             uuid primary key default gen_random_uuid(),
  auth_user_id   uuid unique references auth.users (id) on delete set null,
  name           text not null check (length(trim(name)) > 0),
  email          text,
  phone          text,
  role           text not null default 'crew' check (role in ('owner', 'partner', 'crew')),
  skills         text[] not null default '{}',
  color          text,
  active         boolean not null default true,
  setup_done     boolean not null default false,
  notion_user    text,
  slack_id       text,
  calendar_token text not null default encode(gen_random_bytes(16), 'hex'),
  last_seen_at   timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  check (email is not null or phone is not null)
);
create unique index if not exists people_email_key on public.people (lower(email)) where email is not null;
create unique index if not exists people_phone_key on public.people (phone) where phone is not null;

create table if not exists public.invites (
  id         uuid primary key default gen_random_uuid(),
  person_id  uuid not null references public.people (id) on delete cascade,
  channel    text not null check (channel in ('email', 'phone', 'google')),
  sent_at    timestamptz not null default now(),
  used_at    timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Money. Owner-only (see policies).
create table if not exists public.pay_rates (
  id          uuid primary key default gen_random_uuid(),
  person_id   uuid not null references public.people (id) on delete cascade,
  hourly_rate numeric(8, 2) not null check (hourly_rate >= 0),
  from_date   date not null default current_date,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (person_id, from_date)
);

-- One-row settings table.
create table if not exists public.settings (
  id            int primary key default 1 check (id = 1),
  partner_money boolean not null default false,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
insert into public.settings (id) values (1) on conflict (id) do nothing;

create table if not exists public.audit_log (
  id         bigint generated always as identity primary key,
  at         timestamptz not null default now(),
  actor_id   uuid,          -- people.id of whoever made the change (null = system/SQL editor)
  table_name text not null,
  row_id     text,
  action     text not null check (action in ('INSERT', 'UPDATE', 'DELETE')),
  before     jsonb,
  after      jsonb
);
create index if not exists audit_log_at_idx on public.audit_log (at desc);

-- ---------------------------------------------------------------- helpers
-- security definer: these read `people` without going through RLS, so policies
-- can call them without recursion. search_path is pinned for safety.

create or replace function public.is_owner() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from people
    where auth_user_id = auth.uid() and active and role = 'owner'
  );
$$;

create or replace function public.is_partner() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from people
    where auth_user_id = auth.uid() and active and role = 'partner'
  );
$$;

create or replace function public.partner_sees_money() returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_partner() and coalesce((select partner_money from settings where id = 1), false);
$$;

-- The signed-in person's own row. Links the auth account to the invited person
-- by email on first sign-in if the auth trigger didn't already do it.
create or replace function public.current_person()
returns table (id uuid, name text, email text, role text, active boolean)
language plpgsql volatile security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  my_email text := lower(coalesce(auth.jwt() ->> 'email', ''));
begin
  if me is null then
    return;
  end if;

  if not exists (select 1 from people p where p.auth_user_id = me) and my_email <> '' then
    update people p
       set auth_user_id = me
     where lower(p.email) = my_email and p.auth_user_id is null and p.active;
  end if;

  update people p set last_seen_at = now() where p.auth_user_id = me;

  return query
    select p.id, p.name, p.email, p.role, p.active
      from people p
     where p.auth_user_id = me and p.active;
end;
$$;

-- ---------------------------------------------------------------- invite-only gate on auth

-- Runs BEFORE Supabase creates an auth account (email link, Google, or phone).
-- If the email/phone isn't an active invited person, the sign-up is refused.
create or replace function public.gate_new_auth_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if exists (
    select 1 from people p
     where p.active
       and ((new.email is not null and lower(p.email) = lower(new.email))
         or (new.phone is not null and p.phone = new.phone))
  ) then
    return new;
  end if;
  raise exception 'CREWHUB_NOT_INVITED' using errcode = 'P0001';
end;
$$;

-- Runs AFTER the auth account exists: links it to the invited person.
create or replace function public.link_new_auth_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update people p
     set auth_user_id = new.id
   where p.auth_user_id is null
     and p.active
     and ((new.email is not null and lower(p.email) = lower(new.email))
       or (new.phone is not null and p.phone = new.phone));
  update invites i
     set used_at = now()
   where i.used_at is null
     and i.person_id in (select p.id from people p where p.auth_user_id = new.id);
  return new;
end;
$$;

drop trigger if exists crewhub_gate_new_auth_user on auth.users;
create trigger crewhub_gate_new_auth_user
  before insert on auth.users
  for each row execute function public.gate_new_auth_user();

drop trigger if exists crewhub_link_new_auth_user on auth.users;
create trigger crewhub_link_new_auth_user
  after insert on auth.users
  for each row execute function public.link_new_auth_user();

-- ---------------------------------------------------------------- updated_at + audit triggers

create or replace function public.touch_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create or replace function public.audit_row() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  actor uuid := (select p.id from people p where p.auth_user_id = auth.uid() limit 1);
begin
  insert into audit_log (actor_id, table_name, row_id, action, before, after)
  values (
    actor,
    tg_table_name,
    coalesce((case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end) ->> 'id', null),
    tg_op,
    case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end,
    case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) end
  );
  return coalesce(new, old);
end;
$$;

do $$
declare t text;
begin
  foreach t in array array['people', 'invites', 'pay_rates', 'settings'] loop
    execute format('drop trigger if exists touch_%1$s on public.%1$s', t);
    execute format('create trigger touch_%1$s before update on public.%1$s
                    for each row execute function public.touch_updated_at()', t);
  end loop;
  foreach t in array array['pay_rates', 'settings'] loop
    execute format('drop trigger if exists audit_%1$s on public.%1$s', t);
    execute format('create trigger audit_%1$s after insert or update or delete on public.%1$s
                    for each row execute function public.audit_row()', t);
  end loop;
end;
$$;

-- people: audit inserts/deletes, and updates except pure sign-in bookkeeping
-- (last_seen_at changes on every sign-in and would flood the log).
drop trigger if exists audit_people on public.people;
create trigger audit_people
  after insert or delete on public.people
  for each row execute function public.audit_row();
drop trigger if exists audit_people_update on public.people;
create trigger audit_people_update
  after update on public.people
  for each row
  when ((to_jsonb(new) - 'last_seen_at' - 'updated_at') is distinct from (to_jsonb(old) - 'last_seen_at' - 'updated_at'))
  execute function public.audit_row();

-- ---------------------------------------------------------------- row-level security

alter table public.people    enable row level security;
alter table public.invites   enable row level security;
alter table public.pay_rates enable row level security;
alter table public.settings  enable row level security;
alter table public.audit_log enable row level security;

-- Nobody signed out gets anything.
revoke all on public.people, public.invites, public.pay_rates, public.settings, public.audit_log from anon;

-- people: owner everything; partner reads everyone; crew read only themselves.
drop policy if exists people_owner_all on public.people;
create policy people_owner_all on public.people
  for all to authenticated using (public.is_owner()) with check (public.is_owner());

drop policy if exists people_partner_read on public.people;
create policy people_partner_read on public.people
  for select to authenticated using (public.is_partner());

drop policy if exists people_self_read on public.people;
create policy people_self_read on public.people
  for select to authenticated using (auth_user_id = auth.uid() and active);

-- invites: owner only.
drop policy if exists invites_owner_all on public.invites;
create policy invites_owner_all on public.invites
  for all to authenticated using (public.is_owner()) with check (public.is_owner());

-- pay_rates (money): owner; partner read only when the owner turns partner_money on.
drop policy if exists pay_rates_owner_all on public.pay_rates;
create policy pay_rates_owner_all on public.pay_rates
  for all to authenticated using (public.is_owner()) with check (public.is_owner());

drop policy if exists pay_rates_partner_read on public.pay_rates;
create policy pay_rates_partner_read on public.pay_rates
  for select to authenticated using (public.partner_sees_money());

-- settings: owner and partner read; owner changes.
drop policy if exists settings_read on public.settings;
create policy settings_read on public.settings
  for select to authenticated using (public.is_owner() or public.is_partner());

drop policy if exists settings_owner_update on public.settings;
create policy settings_owner_update on public.settings
  for update to authenticated using (public.is_owner()) with check (public.is_owner());

-- audit_log: owner reads. No insert/update/delete policy: only triggers write it.
drop policy if exists audit_owner_read on public.audit_log;
create policy audit_owner_read on public.audit_log
  for select to authenticated using (public.is_owner());

-- Functions: signed-in users may call the helpers; signed-out may not.
revoke execute on function public.is_owner(), public.is_partner(), public.partner_sees_money(),
  public.current_person() from public, anon;
grant execute on function public.is_owner(), public.is_partner(), public.partner_sees_money(),
  public.current_person() to authenticated;
revoke execute on function public.gate_new_auth_user(), public.link_new_auth_user(),
  public.audit_row() from public, anon, authenticated;
