-- 0063_home_diet.sql — Owner Home in one call (F49).
-- E2E on a freshly restarted staging: one owner Home load sent ~17 calls at once and each took 4–8 s
-- on the Nano database (57014). Each is fast alone; the pile-up is the problem. This folds the
-- owner's Home extras into home_dashboard(), so Home asks once instead of seven times:
--   briefs     home_briefs()              (0048)
--   feed       feed_needs()               (0054)
--   asks       onboarding_asks()          (0049), as a json array in the server's order
--   proposals  booking_proposals_open()   (0052)
--   stuck      pipeline_stuck()           (0057), the Remote summary on Home uses .count
--   tasks      crew tasks: open + done in the last 7 days (same rows as the app's listTasks())
-- Owner only: crew and partner get exactly what they got before (no new keys). Money: these are the
-- owner's own; nothing here is added for partner or crew. The old RPCs stay for other screens.
--
-- How: the 0050 home_dashboard() is renamed home_dashboard_cards() once (guarded, so this file is
-- safe to run twice), and home_dashboard() becomes a thin wrapper that adds the owner keys. To change
-- the cards later, change home_dashboard_cards(); a full "create or replace home_dashboard()" would
-- drop these keys (Home then falls back to the separate calls, see src/lib/home.ts).
--
-- Also nav_badges(): the tab badges (Inbox unread, Crew hub claims + requests) in one call for
-- screens other than Home (Home's payload already has them). No new tables.

do $$
begin
  if to_regprocedure('public.home_dashboard_cards()') is null then
    alter function public.home_dashboard() rename to home_dashboard_cards;
  end if;
end $$;
-- Only the wrapper (security definer) calls it.
revoke execute on function public.home_dashboard_cards() from public, anon, authenticated;
grant execute on function public.home_dashboard_cards() to service_role;

create or replace function public.home_dashboard()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  out jsonb := public.home_dashboard_cards();
  x jsonb;
begin
  if out is null or not public.is_owner() then return out; end if;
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
  begin x := public.pipeline_stuck(); exception when others then x := null; end;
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

-- Tab badges for the caller: inbox = own unread notifications; crewhub (owner only) = pending name
-- claims + open crew requests. Same numbers the app counted with three requests before.
create or replace function public.nav_badges()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  me uuid := public.my_person_id();
  out jsonb;
begin
  if me is null then return null; end if;
  out := jsonb_build_object('inbox', (select count(*) from notifications n where n.person_id = me and n.read_at is null));
  if public.is_owner() then
    out := out || jsonb_build_object('crewhub', (select count(*) from name_claims c where c.status = 'pending')
                                               + (select count(*) from needs n where n.status = 'open'));
  end if;
  return out;
end;
$$;
revoke execute on function public.nav_badges() from public, anon;
grant execute on function public.nav_badges() to authenticated, service_role;
