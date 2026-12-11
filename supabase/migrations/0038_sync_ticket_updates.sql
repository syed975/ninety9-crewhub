-- 0038_sync_ticket_updates.sql — F20 post-launch fix: the Notion sync can update tickets again.
--
-- block_grab_on_hold (0009) is a BEFORE UPDATE trigger on tickets. It was not security
-- definer, so it ran as whoever made the update. It calls is_lead(), which is granted to
-- authenticated only (0005). Our projects don't give service_role EXECUTE on functions by
-- default, so every ticket UPDATE from an Edge Function (service role) failed with
-- "permission denied for function is_lead": the Notion sync could insert tickets but not
-- update them. On a shoot with two crew (Elevation: Ebrahim + Abdullah) the second person's
-- ticket is made by insert and worked; the first person's is a reused open part (update) and
-- failed every run, so Ebrahim never got his shoots and the open part stayed open.
--
-- Now: security definer (it can call is_lead / shoot_on_hold whoever updates), and the rule
-- only applies to a signed-in crew member or a Slack grab (crewhub.grab_as, 0032), the same
-- callers the clash check in 0032 covers. Owner/partner and the sync (service role, no
-- user) are never blocked, as before for owner/partner.
--
-- No new tables. Safe to run twice. Staging first; supabase/tests/rls.sql must print RLS OK.

create or replace function public.block_grab_on_hold() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.person_id is not null and old.person_id is null
     and ((auth.uid() is not null and not public.is_lead())
          or coalesce(current_setting('crewhub.grab_as', true), '') = 'on')
     and public.shoot_on_hold(new.shoot_id) then
    raise exception 'TICKET_TAKEN' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
revoke execute on function public.block_grab_on_hold() from public, anon, authenticated;

drop trigger if exists block_grab_on_hold on public.tickets;
create trigger block_grab_on_hold before update on public.tickets
  for each row execute function public.block_grab_on_hold();

-- The one-time full re-sync in _shared/sync.ts (RESYNC_VERSION 2026-12-11-f20) waits for this
-- row, so it can't run (and use up its version) before this trigger fix is in.
insert into public.app_config (key, value) values ('sync_ticket_updates', '0038')
on conflict (key) do nothing;
