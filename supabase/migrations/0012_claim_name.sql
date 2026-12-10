-- 0012_claim_name.sql — open sign-in, claim your name, link Slack with a code.
--
-- Zuhayr's call (12/10): crew don't have CrewHub emails or Slack accounts yet. Their names
-- are the IDs. When they sign up, Zuhayr approves which name is theirs and the login is
-- attached to that people row.
--
--   * people.email is optional now (a crew row can be just a name). Still unique when set.
--   * Seeds the crew names used as Shoots Crew tags in Notion (skips any that already exist).
--   * Anyone can create a login (Google or email link). The invite-only gate is removed.
--     A login that isn't linked to an active person can read NOTHING: every policy and
--     function keys off my_person_id() / is_owner() / is_partner(), which are null/false
--     for them. shoots_crew_read gets the same explicit check (it was only covered
--     indirectly, through the RLS on tickets).
--   * Linking still happens automatically when the login's email matches a person (0001).
--   * Otherwise: unclaimed_names() (names only) → claim_name() → Zuhayr approves in
--     Crew hub (decide_claim) → the login is linked → normal setup (finish_setup).
--   * Slack: a Slack user whose email doesn't match gets a 6-character code from the Grab
--     button (new_slack_link_code, server only) and enters it on Me (link_slack).
--
-- Rules (same as 0001/0005): RLS on every new table with explicit policies and grants.
-- No money here. Safe to run twice. Run on staging first; rls.sql must print RLS OK.

-- ---------------------------------------------------------------- people: email optional

-- 0001 required an email or a phone. Drop that check (whatever Postgres named it).
do $$
declare c text;
begin
  for c in
    select conname from pg_constraint
     where conrelid = 'public.people'::regclass and contype = 'c'
       and pg_get_constraintdef(oid) ilike '%email IS NOT NULL%phone IS NOT NULL%'
  loop
    execute format('alter table public.people drop constraint %I', c);
  end loop;
end $$;
-- Email stays unique when present: people_email_key (0001) is a partial unique index.

-- ---------------------------------------------------------------- seed the crew roster

-- Names match the Notion Shoots Crew tags. "Juvsionz" maps to Julian through
-- CREW_ALIASES in _shared/mapping.ts; notion_user records the tag too.
-- Skips a name if someone with that full or first name (or tag) is already on the list.
insert into public.people (name, role, active, notion_user)
select v.name, 'crew', true, v.tag
  from (values ('Ebrahim', null), ('Julian', 'Juvsionz'), ('Afan', null), ('Abdullah', null),
               ('Hayyan', null), ('Isa', null), ('Areiq', null), ('Josefa', null)) as v(name, tag)
 where not exists (
   select 1 from public.people p
    where lower(p.name) = lower(v.name)
       or lower(split_part(p.name, ' ', 1)) = lower(v.name)
       or (v.tag is not null and (lower(p.name) = lower(v.tag) or lower(coalesce(p.notion_user, '')) = lower(v.tag)))
 );

-- ---------------------------------------------------------------- open sign-in

-- Anyone may create a login now. The gate trigger is dropped; the function stays as a
-- no-op so nothing that references it breaks.
drop trigger if exists crewhub_gate_new_auth_user on auth.users;
create or replace function public.gate_new_auth_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  return new; -- open sign-in (0012). Unlinked logins see no data; see my_person_id().
end;
$$;
revoke execute on function public.gate_new_auth_user() from public, anon, authenticated;

-- shoots_crew_read didn't check for a linked person itself; it relied on tickets RLS
-- hiding every ticket from unlinked logins. Same rule as 0009, with the check made explicit.
drop policy if exists shoots_crew_read on public.shoots;
create policy shoots_crew_read on public.shoots for select to authenticated using (
  public.my_person_id() is not null
  and status <> 'tentative'
  and exists (select 1 from public.tickets t
               where t.shoot_id = shoots.id
                 and (t.person_id = public.my_person_id() or t.status = 'open'))
);

-- ---------------------------------------------------------------- name claims

-- "I'm this person": one row per tap on the Who are you? screen.
create table if not exists public.name_claims (
  id           uuid primary key default gen_random_uuid(),
  auth_user_id uuid not null references auth.users (id) on delete cascade,
  person_id    uuid not null references public.people (id) on delete cascade,
  email        text,  -- the email (or phone) they signed in with, shown to Zuhayr
  status       text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'cancelled')),
  created_at   timestamptz not null default now(),
  decided_at   timestamptz,
  decided_by   uuid references public.people (id) on delete set null
);
-- One pending claim per login; one approved claim per name.
create unique index if not exists name_claims_one_pending on public.name_claims (auth_user_id) where status = 'pending';
create unique index if not exists name_claims_one_approved on public.name_claims (person_id) where status = 'approved';

alter table public.name_claims enable row level security;
revoke all on public.name_claims from anon;

-- Owner reads all claims; the claimant reads their own. Nobody writes directly:
-- claim_name(), cancel_my_claim() and decide_claim() do every write.
drop policy if exists name_claims_owner_read on public.name_claims;
create policy name_claims_owner_read on public.name_claims for select to authenticated
  using (public.is_owner());
drop policy if exists name_claims_self_read on public.name_claims;
create policy name_claims_self_read on public.name_claims for select to authenticated
  using (auth_user_id = auth.uid());

revoke insert, update, delete on public.name_claims from authenticated;
grant select on public.name_claims to authenticated;
grant all on public.name_claims to service_role;

drop trigger if exists audit_name_claims on public.name_claims;
create trigger audit_name_claims after insert or update or delete on public.name_claims
  for each row execute function public.audit_row();

-- Names a new login can pick: active crew with no login yet. Names and ids only.
create or replace function public.unclaimed_names()
returns table (id uuid, name text)
language sql stable security definer set search_path = public as $$
  select p.id, p.name
    from people p
   where auth.uid() is not null
     and p.active and p.role = 'crew' and p.auth_user_id is null
     and not exists (select 1 from name_claims c where c.person_id = p.id and c.status = 'approved')
   order by p.name;
$$;

-- Where the signed-in login stands: off (linked but turned off), none, pending,
-- rejected or cancelled (their latest claim), with the name and how many tries are left.
create or replace function public.my_claim()
returns table (status text, name text, tries_left int)
language plpgsql stable security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  used int;
begin
  if me is null then return; end if;
  if exists (select 1 from people where auth_user_id = me) then
    return query select case when exists (select 1 from people where auth_user_id = me and active)
                             then 'linked' else 'off' end, null::text, 0;
    return;
  end if;
  select count(*) into used from name_claims where auth_user_id = me;
  return query
    select coalesce(c.status, 'none'), p.name, greatest(3 - used, 0)
      from (select 1) one
      left join lateral (select * from name_claims where auth_user_id = me order by created_at desc limit 1) c on true
      left join people p on p.id = c.person_id;
end;
$$;

-- Claim a name. Only active crew rows that nobody has linked or been approved for.
-- At most 3 claims per login (counting cancelled and rejected ones).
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
  -- Never the owner or partner rows, never a linked row, never an approved name.
  perform 1 from people p
   where p.id = person and p.active and p.role = 'crew' and p.auth_user_id is null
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

-- Picked the wrong name: take the pending claim back (it still counts toward the 3).
create or replace function public.cancel_my_claim()
returns void
language sql security definer set search_path = public as $$
  update name_claims set status = 'cancelled', decided_at = now()
   where auth_user_id = auth.uid() and status = 'pending';
$$;

-- Zuhayr approves or rejects a claim. Approve links the login to the person and fills in
-- their email if it's empty (and not used by someone else). Owner only.
-- Every change lands in audit_log (triggers on name_claims and people).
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

  perform 1 from people p where p.id = c.person_id and p.active and p.role = 'crew' and p.auth_user_id is null for update;
  if not found then raise exception 'NAME_TAKEN' using errcode = 'P0001'; end if;
  if exists (select 1 from people where auth_user_id = c.auth_user_id) then
    raise exception 'ALREADY_LINKED' using errcode = 'P0001';
  end if;

  update people p
     set auth_user_id = c.auth_user_id,
         email = case
                   when p.email is null and c.email like '%@%'
                    and not exists (select 1 from people o where lower(o.email) = lower(c.email))
                   then lower(c.email) else p.email end
   where p.id = c.person_id;
  update name_claims set status = 'approved', decided_at = now(), decided_by = boss where id = c.id;
  -- Anyone else waiting on the same name is turned down.
  update name_claims set status = 'rejected', decided_at = now(), decided_by = boss
   where person_id = c.person_id and status = 'pending';
end;
$$;

revoke execute on function public.unclaimed_names(), public.my_claim(), public.claim_name(uuid),
  public.cancel_my_claim(), public.decide_claim(uuid, boolean) from public, anon;
grant execute on function public.unclaimed_names(), public.my_claim(), public.claim_name(uuid),
  public.cancel_my_claim(), public.decide_claim(uuid, boolean) to authenticated;

-- ---------------------------------------------------------------- Slack link codes

-- Codes the Slack Grab button hands out to Slack users CrewHub doesn't know yet.
-- Server only: written by new_slack_link_code() (service role), used by link_slack().
create table if not exists public.slack_link_codes (
  code          text primary key check (code ~ '^[A-Z0-9]{6}$'),
  slack_user_id text not null,
  created_at    timestamptz not null default now(),
  expires_at    timestamptz not null default now() + interval '30 minutes',
  used_at       timestamptz,
  person_id     uuid references public.people (id) on delete set null
);

-- Wrong codes typed on Me, to slow down guessing (10 per hour per person).
create table if not exists public.slack_link_attempts (
  id        bigint generated always as identity primary key,
  person_id uuid not null references public.people (id) on delete cascade,
  at        timestamptz not null default now()
);

alter table public.slack_link_codes    enable row level security;
alter table public.slack_link_attempts enable row level security;
revoke all on public.slack_link_codes, public.slack_link_attempts from anon, authenticated;

-- Owner may look (SQL editor / future screen). Nobody else, not even partner.
drop policy if exists slack_link_codes_owner_read on public.slack_link_codes;
create policy slack_link_codes_owner_read on public.slack_link_codes for select to authenticated
  using (public.is_owner());
drop policy if exists slack_link_attempts_owner_read on public.slack_link_attempts;
create policy slack_link_attempts_owner_read on public.slack_link_attempts for select to authenticated
  using (public.is_owner());
grant select on public.slack_link_codes, public.slack_link_attempts to authenticated;
grant all on public.slack_link_codes, public.slack_link_attempts to service_role;
grant usage, select on all sequences in schema public to service_role;

-- New code for a Slack user (replaces any unused one they had). Service role only.
-- 32-letter alphabet without 0/O/1/I so it's easy to type.
create or replace function public.new_slack_link_code(slack_user text)
returns text
language plpgsql security definer set search_path = public as $$
declare
  abc constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  b bytea;
  out_code text;
begin
  if coalesce(trim(slack_user), '') = '' then raise exception 'NO_SLACK_USER' using errcode = 'P0001'; end if;
  delete from slack_link_codes where expires_at < now() - interval '1 day';
  delete from slack_link_codes where slack_user_id = slack_user and used_at is null;
  loop
    b := extensions.gen_random_bytes(6);
    out_code := '';
    for i in 0..5 loop
      out_code := out_code || substr(abc, (get_byte(b, i) % 32) + 1, 1);
    end loop;
    begin
      insert into slack_link_codes (code, slack_user_id) values (out_code, slack_user);
      return out_code;
    exception when unique_violation then
      -- same code already handed out: try another
    end;
  end loop;
end;
$$;

-- Me → Link Slack: links the CALLER's people row to the Slack user behind the code.
-- Returns 'linked', 'bad_code' (wrong, used or expired) or 'too_many'.
-- Doesn't raise on a wrong code, so the failed try is kept for the limit.
create or replace function public.link_slack(link_code text)
returns text
language plpgsql security definer set search_path = public as $$
declare
  me uuid := public.my_person_id();
  c slack_link_codes%rowtype;
begin
  if me is null then raise exception 'NOT_INVITED' using errcode = '42501'; end if;
  if (select count(*) from slack_link_attempts where person_id = me and at > now() - interval '1 hour') >= 10 then
    return 'too_many';
  end if;
  select * into c from slack_link_codes
   where code = upper(regexp_replace(coalesce(link_code, ''), '\s', '', 'g'))
     and used_at is null and expires_at > now()
   for update;
  if not found then
    insert into slack_link_attempts (person_id) values (me);
    return 'bad_code';
  end if;
  -- One CrewHub person per Slack account: move it if someone else had it.
  update people set slack_id = null where slack_id = c.slack_user_id and id <> me;
  update people set slack_id = c.slack_user_id where id = me;
  update slack_link_codes set used_at = now(), person_id = me where code = c.code;
  return 'linked';
end;
$$;

revoke execute on function public.new_slack_link_code(text) from public, anon, authenticated;
grant execute on function public.new_slack_link_code(text) to service_role;
revoke execute on function public.link_slack(text) from public, anon;
grant execute on function public.link_slack(text) to authenticated;

-- ---------------------------------------------------------------- realtime

-- The "Waiting for Zuhayr" screen updates the moment a claim is decided. RLS still applies.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables
                      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'name_claims') then
    alter publication supabase_realtime add table public.name_claims;
  end if;
end $$;
