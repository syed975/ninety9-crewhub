-- 0073_slack_once.sql — #tickets posts go out once (12/13 8:00 PM: every open ICF job posted 4-5 times
-- in the same second).
--
-- Why: slackSweep() (supabase/functions/_shared/sync.ts) runs at the end of the 5-minute notion-sync
-- AND after every Notion webhook event (notion-webhook), and also on Remote → Sync. Each run read the
-- tickets with posted_at null, posted them, then set posted_at. The 5-minute run's writeBack step edits
-- the "CrewHub" line on each Shoot page whose tickets changed; Notion sends one webhook per edited page,
-- so a batch of new jobs starts several sweeps at the same moment, and every one posted every job.
--
-- Fix (code): each #tickets post, grab notice, reminder and #shoots "Booked" line is claimed with a
-- conditional update before anything is sent (only the run whose update changed the row sends).
-- Fix (here): one lease for the whole sweep, so the once-a-week series rule (decided in memory per run)
-- can't race either. Advisory locks don't work through PostgREST (each call is its own transaction),
-- so the lease is a row with an expiry:
--   * slack_lock_take(name, holder, ttl_seconds) → true when this holder has the lease now.
--     Taken if free, expired, or already this holder's. Atomic (insert ... on conflict do update where).
--   * slack_lock_drop(name, holder) → gives it back early (only the holder's own lease).
-- Table slack_locks: owner read, server writes, nothing else. Service role only for the functions.
-- Safe to run twice. Staging first; supabase/tests/rls.sql (section 73) must print RLS OK.

create table if not exists public.slack_locks (
  name       text primary key check (length(name) between 1 and 100),
  holder     uuid not null,
  expires_at timestamptz not null
);

alter table public.slack_locks enable row level security;
revoke all on public.slack_locks from public, anon, authenticated;
grant select on public.slack_locks to authenticated;
grant select, insert, update, delete on public.slack_locks to service_role;
drop policy if exists slack_locks_owner_read on public.slack_locks;
create policy slack_locks_owner_read on public.slack_locks for select to authenticated using (public.is_owner());
drop policy if exists slack_locks_no_insert on public.slack_locks;
create policy slack_locks_no_insert on public.slack_locks as restrictive for insert to authenticated with check (false);
drop policy if exists slack_locks_no_update on public.slack_locks;
create policy slack_locks_no_update on public.slack_locks as restrictive for update to authenticated using (false) with check (false);
drop policy if exists slack_locks_no_delete on public.slack_locks;
create policy slack_locks_no_delete on public.slack_locks as restrictive for delete to authenticated using (false);

create or replace function public.slack_lock_take(p_name text, p_holder uuid, p_ttl_seconds int default 240) returns boolean
language plpgsql security definer set search_path = public as $$
declare got int;
begin
  -- A second caller blocks on the row until the first commits, then sees an unexpired lease
  -- held by someone else: the where is false, nothing changes, row_count 0.
  insert into slack_locks (name, holder, expires_at)
  values (p_name, p_holder, now() + make_interval(secs => greatest(10, least(coalesce(p_ttl_seconds, 240), 900))))
  on conflict (name) do update set holder = excluded.holder, expires_at = excluded.expires_at
   where slack_locks.expires_at < now() or slack_locks.holder = excluded.holder;
  get diagnostics got = row_count;
  return got > 0;
end;
$$;
revoke execute on function public.slack_lock_take(text, uuid, int) from public, anon, authenticated;
grant execute on function public.slack_lock_take(text, uuid, int) to service_role;

create or replace function public.slack_lock_drop(p_name text, p_holder uuid) returns boolean
language plpgsql security definer set search_path = public as $$
declare got int;
begin
  delete from slack_locks where name = p_name and holder = p_holder;
  get diagnostics got = row_count;
  return got > 0;
end;
$$;
revoke execute on function public.slack_lock_drop(text, uuid) from public, anon, authenticated;
grant execute on function public.slack_lock_drop(text, uuid) to service_role;
