-- 0021_notifications.sql — in-app notifications (Inbox), notification settings, and board
-- read receipts + "Got it".
--
--   * notifications: one row per person per event. Each person reads only their own rows and
--     can only set read_at. Nobody inserts from the app: rows come from notify() (security
--     definer, server only), which the triggers below call where events already happen:
--       claim   name claim approved            → the claimant
--       grab    a ticket is taken (app, Slack)  → the person who has it
--       reply   a request gets a reply          → the person who asked
--       hours   hours approved or paid          → the person (no dollars in the text)
--       edit    owner/partner changes an edit's status → the editor
--       board   a new post on the Hub           → everyone active except the author
--     The Notion sync adds "shoot" rows (you're on / changed / cancelled) through the same
--     notify(), from _shared/notify.ts.
--     link is an in-app link like "?tab=hub&section=board". Push uses the same title, body
--     and link, so tapping a push opens the same screen.
--   * Sending: a new row calls the notify-send function through pg_net (same pattern as
--     claim alerts, 0014). It takes unsent rows with take_notifications() and sends push
--     (and Slack DMs for some kinds) if the person's settings allow. The 5-minute sync runs
--     the same step as a backup. In-app rows are always made.
--   * notification_prefs: one row per person, own row only. Lists the kinds turned OFF for
--     push and for Slack. No row = everything on.
--   * board_reads: who has seen a post and who tapped "Got it". Each person writes only their
--     own row (through board_seen() / board_got_it()); owner and partner read all of them
--     (board_receipts(): "Seen by 4 of 7" and names).
--   * Module row "inbox" (all roles, group You).
--
-- No money: hours notifications say "approved" / "paid" and the hours, never rates or pay.
-- RLS on every new table with explicit policies; explicit grants. Safe to run twice.
-- Run on staging first; supabase/tests/rls.sql must print RLS OK.

-- ---------------------------------------------------------------- tables

create table if not exists public.notifications (
  id         uuid primary key default gen_random_uuid(),
  person_id  uuid not null references public.people (id) on delete cascade,
  kind       text not null check (kind ~ '^[a-z][a-z_]*$'),
  title      text not null check (length(trim(title)) > 0),
  body       text,
  -- In-app link: ?tab=<module>[&section=<id>]. Checked so a row can't carry an outside URL.
  link       text check (link is null or link ~ '^\?tab=[a-z][a-z0-9_]*(&section=[a-z0-9_-]+)?$'),
  ref        text,          -- what it's about (e.g. "board:<id>"); repeats within 10 minutes merge
  read_at    timestamptz,
  sent_at    timestamptz,   -- push/Slack step done (server only)
  created_at timestamptz not null default now()
);
create index if not exists notifications_person_idx on public.notifications (person_id, created_at desc);
create index if not exists notifications_unsent_idx on public.notifications (created_at) where sent_at is null;

create table if not exists public.notification_prefs (
  person_id  uuid primary key references public.people (id) on delete cascade,
  off_push   text[] not null default '{}',
  off_slack  text[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.board_reads (
  board_id   uuid not null references public.board (id) on delete cascade,
  person_id  uuid not null references public.people (id) on delete cascade,
  seen_at    timestamptz not null default now(),
  got_it_at  timestamptz,
  primary key (board_id, person_id)
);
create index if not exists board_reads_person_idx on public.board_reads (person_id);

drop trigger if exists touch_notification_prefs on public.notification_prefs;
create trigger touch_notification_prefs before update on public.notification_prefs
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------- notify()

-- Make (or merge) one notification. Server only: triggers and the service role call it.
-- An unread row with the same person, kind and ref from the last 10 minutes is updated
-- instead of adding another (a shoot + edit grab, a batch of hours approved at once).
-- Inactive people get nothing. Returns the row id (null when skipped).
create or replace function public.notify(person uuid, kind text, title text, body text default null,
                                         link text default null, ref text default null)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  prev uuid;
  k text := kind;
  r text := ref;
begin
  if person is null or not exists (select 1 from people p where p.id = person and p.active) then
    return null;
  end if;
  if r is not null then
    select n.id into prev from notifications n
     where n.person_id = person and n.kind = k and n.ref = r and n.read_at is null
       and n.created_at > now() - interval '10 minutes'
     order by n.created_at desc limit 1
     for update;
    if found then
      update notifications n set title = notify.title, body = notify.body, link = notify.link where n.id = prev;
      return prev;
    end if;
  end if;
  insert into notifications (person_id, kind, title, body, link, ref)
  values (person, k, notify.title, left(notify.body, 300), notify.link, r)
  returning id into prev;
  return prev;
end;
$$;

-- Unsent rows for the notify-send step, marked sent as they're taken (two runs can't both
-- get one). Rows older than 6 hours are marked but not returned: no pile of old pushes after
-- an outage. push / slack say what this person's settings allow for the row's kind.
create or replace function public.take_notifications(batch int default 50)
returns table (id uuid, person_id uuid, kind text, title text, body text, link text,
               push boolean, slack boolean, slack_id text)
language sql volatile security definer set search_path = public as $$
  with picked as (
    select n.id from notifications n
     where n.sent_at is null
     order by n.created_at
     limit least(greatest(batch, 1), 200)
     for update skip locked
  ), done as (
    update notifications n set sent_at = now() from picked where n.id = picked.id
    returning n.*
  )
  select d.id, d.person_id, d.kind, d.title, d.body, d.link,
         not (d.kind = any (coalesce(pr.off_push, '{}'))),
         not (d.kind = any (coalesce(pr.off_slack, '{}'))),
         p.slack_id
    from done d
    join people p on p.id = d.person_id and p.active
    left join notification_prefs pr on pr.person_id = d.person_id
   where d.created_at > now() - interval '6 hours'
   order by d.created_at;
$$;

-- ---------------------------------------------------------------- send right away

-- After new rows, ask notify-send to deliver them now (pg_net sends after commit). Errors
-- are swallowed: an event must never fail because of a notification.
create or replace function public.notifications_send_now() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  begin
    perform public.call_crewhub_function('notify-send');
  exception when others then
    null; -- the 5-minute sync sends it
  end;
  return null;
end;
$$;
drop trigger if exists notifications_send_now on public.notifications;
create trigger notifications_send_now after insert on public.notifications
  for each statement execute function public.notifications_send_now();

-- ---------------------------------------------------------------- event triggers

-- First name of a person (for "Huzaifa replied").
create or replace function public.first_name(pid uuid) returns text
language sql stable security definer set search_path = public as $$
  select split_part(name, ' ', 1) from people where id = pid;
$$;

-- claim: approved → the claimant (the person row is theirs now).
create or replace function public.notify_claim() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'approved' and old.status is distinct from 'approved' then
    perform public.notify(new.person_id, 'claim', 'You''re approved', 'Open CrewHub to finish setup.', null, 'claim:' || new.id);
  end if;
  return null;
end;
$$;
drop trigger if exists notify_claim on public.name_claims;
create trigger notify_claim after update of status on public.name_claims
  for each row execute function public.notify_claim();

-- grab: a ticket gets a holder (grab_ticket in the app, grab_ticket_as from Slack, or
-- assigned by hand). Parts of one job merge into one notification (ref = the job).
create or replace function public.notify_grab() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.person_id is not null and old.person_id is null and new.status in ('grabbed', 'in_progress') then
    perform public.notify(new.person_id, 'grab', 'It''s yours',
      new.title || case when new.day is not null then ' · ' || to_char(new.day, 'Mon FMDD')
                        when new.due is not null then ' · due ' || to_char(new.due, 'Mon FMDD') else '' end,
      case when new.part = 'shoot' then '?tab=shoots' else '?tab=edits' end,
      'grab:' || new.group_id);
  end if;
  return null;
end;
$$;
drop trigger if exists notify_grab on public.tickets;
create trigger notify_grab after update of person_id on public.tickets
  for each row execute function public.notify_grab();

-- reply: owner or partner answers a request (needs.reply, 0009) → the person who asked.
create or replace function public.notify_reply() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  actor uuid := coalesce(new.replied_by, public.my_person_id());
begin
  if new.reply is not null and length(trim(new.reply)) > 0 and new.reply is distinct from old.reply
     and actor is distinct from new.person_id then
    perform public.notify(new.person_id, 'reply',
      coalesce(public.first_name(actor), 'Zuhayr') || ' replied',
      new.reply, '?tab=me&section=requests', 'need:' || new.id);
  end if;
  return null;
end;
$$;
drop trigger if exists notify_reply on public.needs;
create trigger notify_reply after update of reply on public.needs
  for each row execute function public.notify_reply();

-- hours: approved or paid → the person. Hours only, never dollars. A batch approved together
-- becomes one notification ("3 entries").
create or replace function public.notify_hours() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  h hours%rowtype;
  n int;
begin
  if new.status not in ('approved', 'paid') or (tg_op = 'UPDATE' and old.status = new.status) then
    return null;
  end if;
  select * into h from hours where id = new.hours_id;
  if not found or h.person_id = public.my_person_id() then return null; end if;
  select count(*) into n from hours_pay hp join hours x on x.id = hp.hours_id
   where x.person_id = h.person_id and hp.status = new.status and hp.updated_at > now() - interval '10 minutes';
  perform public.notify(h.person_id, 'hours',
    case new.status when 'paid' then 'Hours paid' else 'Hours approved' end,
    case when n > 1 then n || ' entries'
         else to_char(h.date, 'Mon FMDD') || ' · ' || trim(to_char(h.hours, 'FM990.##'), '.') || 'h' end,
    '?tab=hours', 'hours:' || new.status);
  return null;
end;
$$;
drop trigger if exists notify_hours on public.hours_pay;
create trigger notify_hours after insert or update of status on public.hours_pay
  for each row execute function public.notify_hours();

-- edit: owner or partner changes the status of someone else's edit → the editor.
create or replace function public.notify_edit() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  actor uuid := public.my_person_id();
begin
  if new.status is distinct from old.status and actor is not null and actor <> new.person_id
     and public.is_lead() then
    perform public.notify(new.person_id, 'edit', new.project, 'Status: ' || new.status || ' (by ' || public.first_name(actor) || ')',
      '?tab=edits', 'edit:' || new.id);
  end if;
  return null;
end;
$$;
drop trigger if exists notify_edit on public.edits;
create trigger notify_edit after update of status on public.edits
  for each row execute function public.notify_edit();

-- board: a new post → everyone active except the author.
create or replace function public.notify_board() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  p uuid;
  who text := coalesce(public.first_name(new.author_id), 'Zuhayr');
begin
  for p in select id from people where active and id is distinct from new.author_id loop
    perform public.notify(p, 'board', 'New post from ' || who,
      case when length(new.body) > 140 then left(new.body, 139) || '…' else new.body end,
      '?tab=hub&section=board', 'board:' || new.id);
  end loop;
  return null;
end;
$$;
drop trigger if exists notify_board on public.board;
create trigger notify_board after insert on public.board
  for each row execute function public.notify_board();

-- ---------------------------------------------------------------- board receipts

-- Mark posts as seen by me (the Hub calls this for the posts it shows). Also marks my
-- notifications about those posts read. Never changes a row that's already there.
create or replace function public.board_seen(posts uuid[])
returns void
language plpgsql security definer set search_path = public as $$
declare
  me uuid := public.my_person_id();
begin
  if me is null or posts is null then return; end if;
  insert into board_reads (board_id, person_id)
  select b.id, me from board b where b.id = any (posts)
  on conflict (board_id, person_id) do nothing;
  update notifications set read_at = now()
   where person_id = me and kind = 'board' and read_at is null
     and ref in (select 'board:' || x from unnest(posts) as x);
end;
$$;

-- "Got it" on a post: one tap, no undo. Seen is implied.
create or replace function public.board_got_it(post uuid)
returns void
language plpgsql security definer set search_path = public as $$
declare
  me uuid := public.my_person_id();
begin
  if me is null then raise exception 'NOT_INVITED' using errcode = 'P0001'; end if;
  if not exists (select 1 from board where id = post) then raise exception 'POST_GONE' using errcode = 'P0001'; end if;
  insert into board_reads (board_id, person_id, got_it_at) values (post, me, now())
  on conflict (board_id, person_id) do update set got_it_at = coalesce(board_reads.got_it_at, now());
end;
$$;

-- Owner/partner: per post, how many of the team have seen it and who. "Of" = active people
-- other than the author. Names are first names. Empty for crew.
create or replace function public.board_receipts(posts uuid[])
returns table (board_id uuid, seen int, total int, seen_by text[], got_it_by text[], not_seen text[])
language sql stable security definer set search_path = public as $$
  select b.id,
         (select count(*)::int from board_reads r join people p on p.id = r.person_id
           where r.board_id = b.id and p.active and p.id is distinct from b.author_id),
         (select count(*)::int from people p where p.active and p.id is distinct from b.author_id),
         coalesce((select array_agg(split_part(p.name, ' ', 1) order by r.seen_at) from board_reads r join people p on p.id = r.person_id
                    where r.board_id = b.id and p.active and p.id is distinct from b.author_id), '{}'),
         coalesce((select array_agg(split_part(p.name, ' ', 1) order by r.got_it_at) from board_reads r join people p on p.id = r.person_id
                    where r.board_id = b.id and r.got_it_at is not null and p.active and p.id is distinct from b.author_id), '{}'),
         coalesce((select array_agg(split_part(p.name, ' ', 1) order by p.name) from people p
                    where p.active and p.id is distinct from b.author_id
                      and not exists (select 1 from board_reads r where r.board_id = b.id and r.person_id = p.id)), '{}')
    from board b
   where public.is_lead() and b.id = any (posts);
$$;

-- ---------------------------------------------------------------- row-level security

alter table public.notifications      enable row level security;
alter table public.notification_prefs enable row level security;
alter table public.board_reads        enable row level security;
revoke all on public.notifications, public.notification_prefs, public.board_reads from anon, authenticated;

-- notifications: your own only. Read, and set read_at (column grant below). No inserts or
-- deletes from the app; notify() and the service role make them.
drop policy if exists notifications_self_read on public.notifications;
create policy notifications_self_read on public.notifications for select to authenticated
  using (person_id = public.my_person_id());
drop policy if exists notifications_self_update on public.notifications;
create policy notifications_self_update on public.notifications for update to authenticated
  using (person_id = public.my_person_id()) with check (person_id = public.my_person_id());
grant select on public.notifications to authenticated;
grant update (read_at) on public.notifications to authenticated;

-- notification_prefs: your own row only (everyone, the owner included).
drop policy if exists notification_prefs_self_all on public.notification_prefs;
create policy notification_prefs_self_all on public.notification_prefs for all to authenticated
  using (person_id = public.my_person_id()) with check (person_id = public.my_person_id());
grant select, insert, update, delete on public.notification_prefs to authenticated;

-- board_reads: your own rows; owner and partner read all (receipts). Writes go through
-- board_seen() / board_got_it(), but a direct write of your own row is harmless too.
drop policy if exists board_reads_self_all on public.board_reads;
create policy board_reads_self_all on public.board_reads for all to authenticated
  using (person_id = public.my_person_id()) with check (person_id = public.my_person_id());
drop policy if exists board_reads_lead_read on public.board_reads;
create policy board_reads_lead_read on public.board_reads for select to authenticated
  using (public.is_lead());
grant select, insert, update on public.board_reads to authenticated;

grant all on public.notifications, public.notification_prefs, public.board_reads to service_role;

-- ---------------------------------------------------------------- function grants

revoke execute on function public.notify(uuid, text, text, text, text, text), public.take_notifications(int),
  public.notifications_send_now(), public.first_name(uuid), public.notify_claim(), public.notify_grab(),
  public.notify_reply(), public.notify_hours(), public.notify_edit(), public.notify_board()
  from public, anon, authenticated;
grant execute on function public.notify(uuid, text, text, text, text, text), public.take_notifications(int) to service_role;

revoke execute on function public.board_seen(uuid[]), public.board_got_it(uuid), public.board_receipts(uuid[]) from public, anon;
grant execute on function public.board_seen(uuid[]), public.board_got_it(uuid), public.board_receipts(uuid[]) to authenticated, service_role;

-- ---------------------------------------------------------------- module row + realtime

insert into public.modules (key, label, enabled, roles, sort, config) values
  ('inbox', 'Inbox', true, '{owner,partner,crew}', 98, '{"group":"You","primary":{}}')
on conflict (key) do nothing;

-- Live unread count and Inbox list. RLS still applies (your own rows only).
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables
                      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'notifications') then
    alter publication supabase_realtime add table public.notifications;
  end if;
end;
$$;
