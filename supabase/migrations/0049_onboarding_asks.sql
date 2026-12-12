-- 0049_onboarding_asks.sql — every onboarding step that needs Zuhayr, on his Home (F26b).
--
-- Zuhayr (12/11): "any onboarding requests should be ported to my dash". onboarding_asks()
-- gives his Needs you one row per person per step, grouped as "Onboarding" in the app:
--   claim        a sign-in claiming a name, to approve            (name_claims, 0012)
--   mega_share   share Ninety9 Crew in MEGA                       (mega_share_todo(), 0043)
--   mega_remove  remove a deactivated person from Ninety9 Crew    (mega_share_todo(), 0043)
--   slack        signed in to Slate, no Slack yet: invite them    (this file)
--   skills       no skills set (people.skills and their setup roles both empty)
--   contract / w9 / shadowed   the onboarding steps only Zuhayr ticks (0023), crew only
--   pay_rate     crew with no hourly rate. Owner only; no amounts anywhere in here.
-- Owner only: everyone else gets no rows (the function checks is_owner()).
--
-- Slack: Zuhayr taps "Invited" (onboarding_marks 'slack_invited'). The row comes back after
-- 7 days if they still haven't joined. It goes for good once people.slack_id is set, which
-- happens on a Grab in Slack (slack-actions, by email or code), by hand on People, or now by
-- slack_invite_waiting() + users.lookupByEmail in notify-send (every few minutes) for people
-- Zuhayr marked invited.
--
-- MEGA: the sorter saves the Ninety9 Crew top folder's handle in app_config
-- ('mega_top_handle'); mega_me() now also returns top_url (https://mega.nz/fm/<handle>) so each
-- person has one link to the whole folder.
--
-- RLS on the new table with explicit policies and grants. Safe to run twice.

-- ---------------------------------------------------------------- marks Zuhayr sets

create table if not exists public.onboarding_marks (
  person_id  uuid not null references public.people (id) on delete cascade,
  mark       text not null check (mark in ('slack_invited')),
  at         timestamptz not null default now(),
  by         uuid references public.people (id) on delete set null,
  checked_at timestamptz,          -- last Slack lookup (server, at most every 15 minutes)
  primary key (person_id, mark)
);
alter table public.onboarding_marks enable row level security;
revoke all on public.onboarding_marks from anon;
drop policy if exists onboarding_marks_owner_all on public.onboarding_marks;
create policy onboarding_marks_owner_all on public.onboarding_marks for all to authenticated
  using (public.is_owner()) with check (public.is_owner());
grant select, insert, update, delete on public.onboarding_marks to authenticated;
grant all on public.onboarding_marks to service_role;

-- Owner: set or clear a mark (Invited, and its Undo).
create or replace function public.onboarding_mark(pid uuid, what text, flag boolean)
returns void
language plpgsql volatile security definer set search_path = public as $$
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  if what not in ('slack_invited') then raise exception 'BAD_MARK' using errcode = 'P0001'; end if;
  if flag then
    insert into onboarding_marks (person_id, mark, by) values (pid, what, public.my_person_id())
    on conflict (person_id, mark) do update set at = now(), by = excluded.by, checked_at = null;
  else
    delete from onboarding_marks where person_id = pid and mark = what;
  end if;
end;
$$;

-- ---------------------------------------------------------------- Zuhayr's onboarding rows

create or replace function public.onboarding_asks()
returns table (kind text, person_id uuid, name text, ref uuid, email text, phone text, since timestamptz, note text)
language sql stable security definer set search_path = public as $$
  with ppl as (
    select p.id, p.name, p.role, p.active, p.slack_id, p.auth_user_id, p.created_at,
           coalesce(u.email, p.email, pr.contact_email) as email, coalesce(pr.phone, p.phone) as phone,
           (cardinality(p.skills) > 0 or cardinality(coalesce(pr.roles, '{}')) > 0) as has_skills
      from people p
      left join profiles pr on pr.person_id = p.id
      left join auth.users u on u.id = p.auth_user_id
     where public.is_owner() and p.role <> 'owner'
  ),
  rows as (
    -- Name claims (0012): who signed in, and the name they picked.
    select 'claim'::text as kind, p.id as person_id, p.name, c.id as ref, c.email, null::text as phone, c.created_at as since, null::text as note, 1 as ord
      from name_claims c join people p on p.id = c.person_id
     where public.is_owner() and c.status = 'pending'
    union all
    select 'mega_' || t.kind, t.person_id, t.name, null, t.email, null, t.since, null, case t.kind when 'share' then 2 else 3 end
      from public.mega_share_todo() t
    union all
    -- Signed in to Slate, no Slack. Hidden for 7 days after Invited.
    select 'slack', p.id, p.name, null, p.email, p.phone, coalesce(m.at, p.created_at),
           case when m.at is not null then 'invited' end, 4
      from ppl p left join onboarding_marks m on m.person_id = p.id and m.mark = 'slack_invited'
     where p.active and p.auth_user_id is not null and p.slack_id is null
       and (m.at is null or m.at < now() - interval '7 days')
    union all
    select 'skills', p.id, p.name, null, null, null, p.created_at, null, 5
      from ppl p where p.active and not p.has_skills
    union all
    -- The steps only Zuhayr ticks (0023), crew only.
    select s.step, p.id, p.name, null, null, null, p.created_at, null, s.ord
      from ppl p cross join (values ('contract', 6), ('w9', 7), ('shadowed', 8)) s(step, ord)
     where p.active and p.role = 'crew'
       and not exists (select 1 from onboarding_steps o where o.person_id = p.id and o.step = s.step)
    union all
    -- No hourly rate yet (pay_rates is owner-only money; only the fact that there is none).
    select 'pay_rate', p.id, p.name, null, null, null, p.created_at, null, 9
      from ppl p where p.active and p.role = 'crew'
       and not exists (select 1 from pay_rates r where r.person_id = p.id)
  )
  select r.kind, r.person_id, r.name, r.ref, r.email, r.phone, r.since, r.note from rows r
   where public.is_owner()
   order by r.ord, r.name, r.since;
$$;

-- ---------------------------------------------------------------- Slack auto-link (server only)

-- People Zuhayr marked invited who still have no Slack: their emails, for users.lookupByEmail.
-- Each person at most every 15 minutes (checked_at), 20 per run.
create or replace function public.slack_invite_waiting()
returns table (person_id uuid, emails text[])
language sql volatile security definer set search_path = public as $$
  with due as (
    update onboarding_marks m set checked_at = now()
     where m.mark = 'slack_invited'
       and (m.checked_at is null or m.checked_at < now() - interval '15 minutes')
       and m.person_id in (select m2.person_id from onboarding_marks m2 join people p on p.id = m2.person_id
                            where m2.mark = 'slack_invited' and p.active and p.slack_id is null
                            order by m2.checked_at nulls first limit 20)
    returning m.person_id
  )
  select d.person_id, array_remove(array[lower(u.email), lower(p.email), lower(pr.contact_email)], null)
    from due d join people p on p.id = d.person_id
    left join auth.users u on u.id = p.auth_user_id
    left join profiles pr on pr.person_id = p.id;
$$;

-- ---------------------------------------------------------------- MEGA: one link to the whole folder

-- Same as 0043 plus top_url for anyone who has the folder or is about to accept it.
create or replace function public.mega_me()
returns jsonb
language sql stable security definer set search_path = public as $$
  select case
    when p.id is null then null
    when p.role = 'owner' then jsonb_build_object('applies', false, 'status', 'accepted', 'top_url', t.url)
    else jsonb_build_object('applies', true, 'status', coalesce(m.status, 'none'), 'email', m.email,
                            'shared_at', m.shared_at, 'accepted_at', m.accepted_at,
                            'top_url', case when m.status in ('shared', 'accepted') then t.url end)
  end
    from (select public.my_person_id() as pid) x
    left join people p on p.id = x.pid
    left join mega_access m on m.person_id = p.id
    cross join (select case when value ~ '^[A-Za-z0-9_-]{6,20}$' then 'https://mega.nz/fm/' || value end as url
                  from (select (select value from app_config where key = 'mega_top_handle') as value) v) t;
$$;

-- ---------------------------------------------------------------- grants

revoke execute on function public.onboarding_mark(uuid, text, boolean), public.onboarding_asks(),
  public.slack_invite_waiting(), public.mega_me() from public, anon;
grant execute on function public.onboarding_mark(uuid, text, boolean), public.onboarding_asks(), public.mega_me()
  to authenticated, service_role;
revoke execute on function public.slack_invite_waiting() from authenticated;
grant execute on function public.slack_invite_waiting() to service_role;
