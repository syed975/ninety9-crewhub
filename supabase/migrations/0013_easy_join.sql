-- 0013_easy_join.sql — Huzaifa can claim his name, and Slack is easier to link.
--
-- Zuhayr's call (12/10): "give Huzaifa his ID as well, make the Slack integration easier to set up".
--
--   * The partner row (Huzaifa) is listed on "Who are you?" while nobody has linked it, so he
--     can sign in with any account and claim it. Zuhayr approves, same as crew (owner only).
--     The email auto-link (0001) still works. The owner row is never claimable.
--     unclaimed_names(), claim_name() and decide_claim() now accept role 'crew' or 'partner'.
--     Approving keeps the row's role and keeps its stored email (only an empty one is filled).
--   * settings.slack_invite_url: the Slack workspace invite link. Zuhayr sets it in Settings
--     (settings RLS: owner updates, owner/partner read). Crew read ONLY this value through
--     slack_invite_link().
--   * slack_person_by_email(): server only. The Slack Grab button links a Slack user with no
--     code when their Slack email matches a person's email OR the email of the CrewHub login
--     linked to that person (auth.users, through people.auth_user_id).
--
-- No new tables. No money here. Safe to run twice. Run on staging first; rls.sql must print RLS OK.

-- ---------------------------------------------------------------- claim names: crew + partner

-- Names a new login can pick: active crew or partner rows with no login yet. Names and ids only.
create or replace function public.unclaimed_names()
returns table (id uuid, name text)
language sql stable security definer set search_path = public as $$
  select p.id, p.name
    from people p
   where auth.uid() is not null
     and p.active and p.role in ('crew', 'partner') and p.auth_user_id is null
     and not exists (select 1 from name_claims c where c.person_id = p.id and c.status = 'approved')
   order by p.name;
$$;

-- Claim a name. Only active crew/partner rows that nobody has linked or been approved for.
-- At most 3 claims per login (counting cancelled and rejected ones). Never the owner.
create or replace function public.claim_name(person uuid)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  who text := coalesce(nullif(auth.jwt() ->> 'email', ''), nullif(auth.jwt() ->> 'phone', ''));
  new_id uuid;
begin
  if me is null then raise exception 'NOT_SIGNED_IN' using errcode = '42501'; end if;
  if exists (select 1 from people where auth_user_id = me) then
    raise exception 'ALREADY_LINKED' using errcode = 'P0001';
  end if;
  if exists (select 1 from name_claims where auth_user_id = me and status = 'pending') then
    raise exception 'CLAIM_PENDING' using errcode = 'P0001';
  end if;
  if (select count(*) from name_claims where auth_user_id = me) >= 3 then
    raise exception 'TOO_MANY_CLAIMS' using errcode = 'P0001';
  end if;
  perform 1 from people p
   where p.id = person and p.active and p.role in ('crew', 'partner') and p.auth_user_id is null
     and not exists (select 1 from name_claims c where c.person_id = p.id and c.status = 'approved');
  if not found then raise exception 'NAME_TAKEN' using errcode = 'P0001'; end if;

  if who is null then
    select coalesce(u.email, u.phone) into who from auth.users u where u.id = me;
  end if;
  insert into name_claims (auth_user_id, person_id, email) values (me, person, lower(who))
  returning id into new_id;
  return new_id;
end;
$$;

-- Zuhayr approves or rejects a claim. Owner only. Approve links the login to the person.
-- The role is not touched (a partner stays partner). The stored email is kept; it is only
-- filled in when empty and not used by someone else (email is unique).
create or replace function public.decide_claim(claim uuid, approve boolean)
returns void
language plpgsql security definer set search_path = public as $$
declare
  c name_claims%rowtype;
  boss uuid := public.my_person_id();
begin
  if not public.is_owner() then raise exception 'NOT_ALLOWED' using errcode = '42501'; end if;
  select * into c from name_claims where id = claim for update;
  if not found or c.status <> 'pending' then raise exception 'CLAIM_GONE' using errcode = 'P0001'; end if;

  if not approve then
    update name_claims set status = 'rejected', decided_at = now(), decided_by = boss where id = c.id;
    return;
  end if;

  perform 1 from people p where p.id = c.person_id and p.active and p.role in ('crew', 'partner') and p.auth_user_id is null for update;
  if not found then raise exception 'NAME_TAKEN' using errcode = 'P0001'; end if;
  if exists (select 1 from people where auth_user_id = c.auth_user_id) then
    raise exception 'ALREADY_LINKED' using errcode = 'P0001';
  end if;

  update people p
     set auth_user_id = c.auth_user_id,
         email = case
                   when nullif(trim(p.email), '') is null and c.email like '%@%'
                    and not exists (select 1 from people o where o.id <> p.id and lower(o.email) = lower(c.email))
                   then lower(c.email) else p.email end
   where p.id = c.person_id;
  update name_claims set status = 'approved', decided_at = now(), decided_by = boss where id = c.id;
  -- Anyone else waiting on the same name is turned down.
  update name_claims set status = 'rejected', decided_at = now(), decided_by = boss
   where person_id = c.person_id and status = 'pending';
end;
$$;

-- create or replace keeps grants, but restate them so this file stands on its own.
revoke execute on function public.unclaimed_names(), public.claim_name(uuid), public.decide_claim(uuid, boolean) from public, anon;
grant execute on function public.unclaimed_names(), public.claim_name(uuid), public.decide_claim(uuid, boolean) to authenticated;

-- ---------------------------------------------------------------- Slack invite link

-- Lives on the one settings row, so it gets the settings rules (0001): owner updates,
-- owner and partner read, every change audited. Only https links.
alter table public.settings add column if not exists slack_invite_url text;
do $$
begin
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.settings'::regclass and conname = 'settings_slack_invite_url_https') then
    alter table public.settings add constraint settings_slack_invite_url_https
      check (slack_invite_url is null or slack_invite_url ~ '^https://[^\s]+$');
  end if;
end $$;

-- Crew can't read settings, so this hands them the invite link and nothing else.
-- Linked, active people only (null for an unlinked login).
create or replace function public.slack_invite_link() returns text
language sql stable security definer set search_path = public as $$
  select case when public.my_person_id() is not null
              then (select nullif(trim(slack_invite_url), '') from settings where id = 1) end;
$$;
revoke execute on function public.slack_invite_link() from public, anon;
grant execute on function public.slack_invite_link() to authenticated;

-- ---------------------------------------------------------------- Slack auto-link by email

-- Server only (slack-actions, service role). Slack user's email → the one active person whose
-- people.email or CrewHub login email (auth.users) matches. Saves slack_id (moving it off
-- anyone else) and returns that person. No row when nobody or more than one person matches.
create or replace function public.slack_person_by_email(slack_user text, slack_email text)
returns table (id uuid, name text)
language plpgsql security definer set search_path = public as $$
declare
  e text := lower(trim(coalesce(slack_email, '')));
  hits uuid[];
begin
  if coalesce(trim(slack_user), '') = '' or e = '' then return; end if;
  select array_agg(distinct p.id) into hits
    from people p
    left join auth.users u on u.id = p.auth_user_id
   where p.active and (lower(p.email) = e or lower(u.email) = e);
  if coalesce(array_length(hits, 1), 0) <> 1 then return; end if;
  update people set slack_id = null where slack_id = slack_user and people.id <> hits[1];
  update people set slack_id = slack_user where people.id = hits[1];
  return query select p.id, p.name from people p where p.id = hits[1];
end;
$$;
revoke execute on function public.slack_person_by_email(text, text) from public, anon, authenticated;
grant execute on function public.slack_person_by_email(text, text) to service_role;
