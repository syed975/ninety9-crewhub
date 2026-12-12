-- 0043_mega_onboarding.sql — crew get the Ninety9 Crew MEGA folder as part of onboarding (F26).
--
-- Why: the job links (ticket_links, shoot_folder, my_footage_folders) open the exact Raw /
-- Delivery subfolder, but only for someone who has accepted Zuhayr's folder share in MEGA.
-- Only the owner's MEGA account can share "Ninety9 Crew" (Read and write), so the steps are:
--
--   1. The person makes a free MEGA account and enters that email (mega_give_email()).
--      status none → email_given. Shown as "Connect MEGA" in Getting started and on Me.
--   2. Zuhayr gets a Needs you row "Share Ninety9 Crew with <name> (<email>)", shares it in
--      MEGA and taps Shared (mega_mark(pid, 'shared')). The person is notified (app + Slack DM).
--   3. The person accepts in MEGA → Shared items, then taps Done (mega_accepted()).
--      status shared → accepted. #ops gets one line (take_mega_ops(), notify-send).
--   4. Someone with the share is deactivated: Needs you "Remove <name> from Ninety9 Crew in
--      MEGA", then Removed (mega_mark(pid, 'removed')).
--
-- Storage: its own table, mega_access (one row per person), not columns on people. The
-- partner reads every people column (0001 people_partner_read), and these emails stay owner +
-- self unless Zuhayr turns on settings.partner_mega. No money anywhere in here.
--
-- Slack: notify() kind 'mega' (Slack DM through notify-send, _shared/notify_text.ts SLACK_HERE).
-- mega_nudge() runs hourly (pg_cron), 9 AM to 9 PM Central only, and sends each of these once
-- per person, tracked by a timestamp on the row:
--   intro_at          the "Connect MEGA" step, once Slack is linked (the onboarding DM)
--   email_nudged_at   no email 3 days after the intro
--   accept_nudged_at  shared but not accepted 2 days after shared_at
--
-- onboarding_progress() (0023) gains the step 'mega' for crew (not the partner): done when
-- accepted. It is worked out from mega_access, like notifications / slack / profile.
--
-- RLS on the new table with explicit policies; explicit grants. Safe to run twice.
-- Run on staging first; supabase/tests/rls.sql (section 43) must print RLS OK.

-- ---------------------------------------------------------------- settings

-- Partner reads crew MEGA emails / status only if Zuhayr turns this on. Off by default.
alter table public.settings add column if not exists partner_mega boolean not null default false;

create or replace function public.partner_sees_mega(pid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.partner_sees_person(pid) and coalesce((select partner_mega from settings where id = 1), false);
$$;

-- ---------------------------------------------------------------- table

create table if not exists public.mega_access (
  person_id        uuid primary key references public.people (id) on delete cascade,
  email            text check (email is null or (length(email) <= 254 and email ~* '^[^@\s]+@[^@\s]+\.[a-z]{2,}$')),
  status           text not null default 'none'
                   check (status in ('none', 'email_given', 'shared', 'accepted', 'removed')),
  email_at         timestamptz,
  shared_at        timestamptz,
  accepted_at      timestamptz,
  removed_at       timestamptz,
  -- Slack / app messages, each sent once (mega_nudge(), take_mega_ops()).
  intro_at         timestamptz,
  email_nudged_at  timestamptz,
  accept_nudged_at timestamptz,
  ops_posted_at    timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

drop trigger if exists touch_mega_access on public.mega_access;
create trigger touch_mega_access before update on public.mega_access
  for each row execute function public.touch_updated_at();

alter table public.mega_access enable row level security;
revoke all on public.mega_access from anon;

-- Owner: everything. Self: read own row. Partner: read crew rows only with partner_mega.
-- Crew and partner never write directly: mega_give_email() / mega_accepted() check each step.
drop policy if exists mega_access_owner_all on public.mega_access;
create policy mega_access_owner_all on public.mega_access for all to authenticated
  using (public.is_owner()) with check (public.is_owner());
drop policy if exists mega_access_self_read on public.mega_access;
create policy mega_access_self_read on public.mega_access for select to authenticated
  using (person_id = public.my_person_id());
drop policy if exists mega_access_partner_read on public.mega_access;
create policy mega_access_partner_read on public.mega_access for select to authenticated
  using (public.partner_sees_mega(person_id));

grant select, insert, update, delete on public.mega_access to authenticated;
grant all on public.mega_access to service_role;

-- ---------------------------------------------------------------- the person's own steps

-- The signed-in person's MEGA state for Me / Getting started / the job-link note.
-- applies = false for the owner (his account owns the folder: links always work for him).
create or replace function public.mega_me()
returns jsonb
language sql stable security definer set search_path = public as $$
  select case
    when p.id is null then null
    when p.role = 'owner' then jsonb_build_object('applies', false, 'status', 'accepted')
    else jsonb_build_object('applies', true, 'status', coalesce(m.status, 'none'), 'email', m.email,
                            'shared_at', m.shared_at, 'accepted_at', m.accepted_at)
  end
    from (select public.my_person_id() as pid) x
    left join people p on p.id = x.pid
    left join mega_access m on m.person_id = p.id;
$$;

-- Enter (or change) the email of my MEGA account. A changed email after a share goes back to
-- email_given: Zuhayr shared with the old address, so he shares again.
create or replace function public.mega_give_email(addr text)
returns text
language plpgsql volatile security definer set search_path = public as $$
declare
  me uuid := public.my_person_id();
  e text := lower(trim(coalesce(addr, '')));
  cur mega_access%rowtype;
begin
  if me is null then raise exception 'NOT_INVITED' using errcode = 'P0001'; end if;
  if length(e) > 254 or e !~* '^[^@\s]+@[^@\s]+\.[a-z]{2,}$' then raise exception 'BAD_EMAIL' using errcode = 'P0001'; end if;
  select * into cur from mega_access where person_id = me for update;
  if found and cur.email = e and cur.status in ('email_given', 'shared', 'accepted') then return cur.status; end if;
  insert into mega_access (person_id, email, status, email_at)
  values (me, e, 'email_given', now())
  on conflict (person_id) do update
     set email = excluded.email, status = 'email_given', email_at = now(),
         shared_at = null, accepted_at = null, removed_at = null, accept_nudged_at = null, ops_posted_at = null;
  return 'email_given';
end;
$$;

-- I accepted the share in MEGA. Only after Zuhayr marked it Shared.
create or replace function public.mega_accepted()
returns text
language plpgsql volatile security definer set search_path = public as $$
declare me uuid := public.my_person_id();
begin
  if me is null then raise exception 'NOT_INVITED' using errcode = 'P0001'; end if;
  update mega_access set status = 'accepted', accepted_at = now(), ops_posted_at = null
   where person_id = me and status in ('shared', 'accepted');
  if not found then raise exception 'NOT_SHARED' using errcode = 'P0001'; end if;
  return 'accepted';
end;
$$;

-- ---------------------------------------------------------------- Zuhayr's side

-- Owner sets anyone's MEGA email (typo fix, or he already knows it).
create or replace function public.mega_set_email(pid uuid, addr text)
returns text
language plpgsql volatile security definer set search_path = public as $$
declare e text := lower(trim(coalesce(addr, '')));
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  if not exists (select 1 from people where id = pid) then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
  if e = '' then
    update mega_access set email = null, status = 'none', email_at = null where person_id = pid;
    return 'none';
  end if;
  if length(e) > 254 or e !~* '^[^@\s]+@[^@\s]+\.[a-z]{2,}$' then raise exception 'BAD_EMAIL' using errcode = 'P0001'; end if;
  insert into mega_access (person_id, email, status, email_at) values (pid, e, 'email_given', now())
  on conflict (person_id) do update
     set email = excluded.email, email_at = now(),
         status = case when mega_access.email is distinct from excluded.email or mega_access.status = 'none'
                       then 'email_given' else mega_access.status end;
  return (select status from mega_access where person_id = pid);
end;
$$;

-- Owner marks a step: shared (tells the person), accepted (he checked it himself, or the person
-- had the folder before this app step existed; no #ops post), removed (after deactivation), or
-- none (start over).
create or replace function public.mega_mark(pid uuid, what text)
returns text
language plpgsql volatile security definer set search_path = public as $$
declare cur mega_access%rowtype;
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  if what not in ('shared', 'accepted', 'removed', 'none') then raise exception 'BAD_STEP' using errcode = 'P0001'; end if;
  select * into cur from mega_access where person_id = pid for update;
  if not found then
    -- Ticked on the Onboarding list for someone who already has the folder: no email needed.
    if what = 'accepted' and exists (select 1 from people where id = pid) then
      insert into mega_access (person_id, status, accepted_at, ops_posted_at) values (pid, 'accepted', now(), now());
      return 'accepted';
    end if;
    if what <> 'none' then raise exception 'NO_EMAIL' using errcode = 'P0001'; end if;
    return 'none';
  end if;
  if what = 'shared' then
    if cur.email is null then raise exception 'NO_EMAIL' using errcode = 'P0001'; end if;
    update mega_access set status = 'shared', shared_at = now(), accepted_at = null, removed_at = null, accept_nudged_at = null
     where person_id = pid;
    perform public.notify(pid, 'mega', 'MEGA folder shared',
      'Accept the Ninety9 Crew folder in MEGA, then tap Done in Slate',
      '?tab=me&section=mega', 'mega:' || pid);
  elsif what = 'accepted' then
    update mega_access set status = 'accepted', accepted_at = now(), ops_posted_at = coalesce(ops_posted_at, now())
     where person_id = pid;
  elsif what = 'removed' then
    update mega_access set status = 'removed', removed_at = now() where person_id = pid;
  else
    update mega_access set status = case when email is null then 'none' else 'email_given' end,
           shared_at = null, accepted_at = null, removed_at = null where person_id = pid;
  end if;
  return (select status from mega_access where person_id = pid);
end;
$$;

-- Owner's Needs you rows. share: active people who gave an email and wait for the share.
-- remove: deactivated people who still have it (shared or accepted). Empty for anyone else.
create or replace function public.mega_share_todo()
returns table (kind text, person_id uuid, name text, email text, since timestamptz)
language sql stable security definer set search_path = public as $$
  select 'share', p.id, p.name, m.email, m.email_at
    from mega_access m join people p on p.id = m.person_id
   where public.is_owner() and p.active and p.role <> 'owner' and m.status = 'email_given' and m.email is not null
  union all
  select 'remove', p.id, p.name, m.email, coalesce(m.accepted_at, m.shared_at)
    from mega_access m join people p on p.id = m.person_id
   where public.is_owner() and not p.active and m.status in ('shared', 'accepted')
   order by 1 desc, 5;
$$;

-- ---------------------------------------------------------------- Slack (server only)

-- Hourly, 9 AM to 9 PM Central. Each message once per person (timestamps on the row).
-- Crew only (the partner has no onboarding step). Nothing for people without Slack linked
-- for the intro; reminders go through notify() so they show in the app either way.
create or replace function public.mega_nudge(force boolean default false)
returns int
language plpgsql volatile security definer set search_path = public as $$
declare
  r record;
  n int := 0;
  hr int := extract(hour from now() at time zone 'America/Chicago');
begin
  if not force and (hr < 9 or hr >= 21) then return 0; end if;

  -- Intro (the onboarding DM's MEGA step): crew with Slack linked who haven't started.
  for r in
    select p.id from people p left join mega_access m on m.person_id = p.id
     where p.active and p.role = 'crew' and p.slack_id is not null
       and coalesce(m.status, 'none') = 'none' and m.intro_at is null
  loop
    insert into mega_access (person_id, intro_at) values (r.id, now())
    on conflict (person_id) do update set intro_at = now();
    perform public.notify(r.id, 'mega', 'Getting started: connect MEGA',
      'Make a free account at mega.nz, then enter the email you used in Slate',
      '?tab=me&section=mega', 'mega-intro:' || r.id);
    n := n + 1;
  end loop;

  -- No email 3 days after the intro: one reminder.
  for r in
    select m.person_id from mega_access m join people p on p.id = m.person_id
     where p.active and p.role = 'crew' and m.status = 'none'
       and m.intro_at < now() - interval '3 days' and m.email_nudged_at is null
  loop
    update mega_access set email_nudged_at = now() where person_id = r.person_id;
    perform public.notify(r.person_id, 'mega', 'Reminder: connect MEGA',
      'Enter the email of your MEGA account in Slate so Zuhayr can share the Ninety9 Crew folder',
      '?tab=me&section=mega', 'mega-email:' || r.person_id);
    n := n + 1;
  end loop;

  -- Shared 2 days ago and not accepted: one reminder.
  for r in
    select m.person_id from mega_access m join people p on p.id = m.person_id
     where p.active and m.status = 'shared'
       and m.shared_at < now() - interval '2 days' and m.accept_nudged_at is null
  loop
    update mega_access set accept_nudged_at = now() where person_id = r.person_id;
    perform public.notify(r.person_id, 'mega', 'Reminder: accept the MEGA folder',
      'Accept Zuhayr''s contact request in MEGA, then open Shared items → Incoming → Ninety9 Crew and tap Done in Slate',
      '?tab=me&section=mega', 'mega-accept:' || r.person_id);
    n := n + 1;
  end loop;
  return n;
end;
$$;

-- For notify-send: people who accepted and haven't been posted to #ops yet. Marked as taken,
-- so a failed post is not retried (never a pile of repeats). Accepts older than a day are
-- marked but not returned.
create or replace function public.take_mega_ops()
returns table (person_id uuid, name text)
language sql volatile security definer set search_path = public as $$
  with done as (
    update mega_access m set ops_posted_at = now()
     where m.status = 'accepted' and m.ops_posted_at is null
    returning m.person_id, m.accepted_at
  )
  select d.person_id, p.name from done d join people p on p.id = d.person_id
   where d.accepted_at > now() - interval '1 day'
   order by p.name;
$$;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'crewhub-mega-nudge') then
    perform cron.unschedule('crewhub-mega-nudge');
  end if;
  perform cron.schedule('crewhub-mega-nudge', '17 * * * *', 'select public.mega_nudge()');
end;
$$;

-- ---------------------------------------------------------------- onboarding step

-- Same as 0023 plus 'mega' (crew only), done once the person accepted the folder.
create or replace function public.onboarding_progress()
returns table (person_id uuid, name text, color text, step text, ord int, done boolean, done_at timestamptz)
language sql stable security definer set search_path = public as $$
  with steps(step, ord) as (
    values ('installed', 1), ('notifications', 2), ('slack', 3), ('profile', 4), ('mega', 5),
           ('rules_read', 6), ('contract', 7), ('w9', 8), ('shadowed', 9)
  ),
  who as (
    select p.id, p.name, p.color, p.slack_id, p.setup_done, p.role
      from people p
     where p.active and p.role <> 'owner'
       and (p.id = public.my_person_id() or public.is_owner() or public.partner_sees_person(p.id))
  )
  select w.id, w.name, w.color, s.step, s.ord,
         case s.step
           when 'notifications' then exists (select 1 from push_subscriptions ps where ps.person_id = w.id)
           when 'slack'         then w.slack_id is not null
           when 'profile'       then w.setup_done
           when 'mega'          then exists (select 1 from mega_access m where m.person_id = w.id and m.status = 'accepted')
           else o.person_id is not null
         end,
         case s.step
           when 'notifications' then (select min(ps.created_at) from push_subscriptions ps where ps.person_id = w.id)
           when 'slack'   then null
           when 'profile' then null
           when 'mega'    then (select m.accepted_at from mega_access m where m.person_id = w.id and m.status = 'accepted')
           else o.done_at
         end
    from who w
   cross join steps s
    left join onboarding_steps o on o.person_id = w.id and o.step = s.step
   where s.step <> 'mega' or w.role = 'crew'
   order by w.name, s.ord;
$$;

-- ---------------------------------------------------------------- grants

revoke execute on function public.partner_sees_mega(uuid), public.mega_me(), public.mega_give_email(text),
  public.mega_accepted(), public.mega_set_email(uuid, text), public.mega_mark(uuid, text), public.mega_share_todo(),
  public.mega_nudge(boolean), public.take_mega_ops(), public.onboarding_progress() from public, anon;
grant execute on function public.partner_sees_mega(uuid), public.mega_me(), public.mega_give_email(text),
  public.mega_accepted(), public.mega_set_email(uuid, text), public.mega_mark(uuid, text), public.mega_share_todo(),
  public.onboarding_progress() to authenticated, service_role;
-- Server only.
revoke execute on function public.mega_nudge(boolean), public.take_mega_ops() from authenticated;
grant execute on function public.mega_nudge(boolean), public.take_mega_ops() to service_role;
