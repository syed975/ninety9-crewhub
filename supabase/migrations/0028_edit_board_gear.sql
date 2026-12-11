-- 0028_edit_board_gear.sql — the edit board (review flow) and gear check-out / check-in.
--
-- Edit board
--   * edits.review_link: where the cut is for review (https Frame.io, Google Drive or MEGA only).
--   * edits.changes_requested: true after "Request changes" until the editor sends it again.
--     edits.status keeps its four steps (Not started, In progress, In review, Delivered);
--     revisions stay the edits.revisions counter (0009).
--   * edit_reviews: one row per send / approve / request changes, with who, note and link.
--     The editor reads their own edit's rows; owner all; partner all but Zuhayr's own edits
--     (same rule as edits, partner_sees_person in 0009). Rows are written only by the
--     functions below (owner may fix rows by hand).
--   * edit_start / edit_send_for_review (the editor, or owner/partner), edit_review (owner, or
--     partner on crew edits): Approve -> Delivered with the delivery link (kept in mega_link so
--     Deliveries shows it, and the ticket is closed); Request changes -> revisions + 1, back to
--     In progress, the editor is told through notify().
--   * guard_edit_review: crew can't mark their own edit Delivered or change revisions /
--     changes_requested by a direct update; In review needs a review link.
--   * edit_board(): the board rows. Crew get the public title and no private client name.
--
-- Gear
--   * gear_checkouts: who took which item, for which shoot, when, due back, returned when and
--     in what condition. One open checkout per item. gear.holder_id follows it (gear_board()
--     and shoot pages keep working).
--   * gear_check_out (crew: available gear, for a shoot they hold, for themselves; owner/partner:
--     anything, for anyone), gear_check_in (crew: their own; owner/partner: any).
--   * gear_desk(): who has what with overdue flags, for everyone signed in. First names only,
--     public shoot titles for crew. gear_shoots(): the shoots the caller can check out for.
--   * Partner may add and edit gear items (before: owner only).
--   * gear_overdue_alerts(): run by the 5-minute sync; tells Zuhayr once per item per day.
--   * Module row "gear" (all roles, group Work).
--
-- No money anywhere in this file. RLS on every new table with explicit policies; explicit
-- grants. Safe to run twice. Run on staging first; supabase/tests/rls.sql must print RLS OK.

-- ---------------------------------------------------------------- edits: review columns

-- https links to Frame.io, Google Drive or MEGA only (review cuts and deliveries).
create or replace function public.review_link_ok(u text) returns boolean
language sql immutable as $$
  select u is not null and length(u) <= 500
     and u ~* '^https://([a-z0-9-]+\.)*(frame\.io|f\.io|drive\.google\.com|mega\.nz|mega\.io)(/[^[:space:]]*)?$';
$$;
revoke execute on function public.review_link_ok(text) from public, anon;
grant execute on function public.review_link_ok(text) to authenticated, service_role;

alter table public.edits add column if not exists review_link text;
alter table public.edits add column if not exists changes_requested boolean not null default false;
alter table public.edits drop constraint if exists edits_review_link_check;
alter table public.edits add constraint edits_review_link_check
  check (review_link is null or public.review_link_ok(review_link));

-- ---------------------------------------------------------------- edit_reviews

create table if not exists public.edit_reviews (
  id       uuid primary key default gen_random_uuid(),
  edit_id  uuid not null references public.edits (id) on delete cascade,
  by_id    uuid references public.people (id) on delete set null,
  decision text not null check (decision in ('sent', 'approved', 'changes')),
  note     text check (note is null or length(note) <= 1000),
  link     text check (link is null or public.review_link_ok(link)),
  at       timestamptz not null default now()
);
create index if not exists edit_reviews_edit_idx on public.edit_reviews (edit_id, at desc);

-- True when the signed-in person may see this edit: their own, owner, or partner on crew edits.
create or replace function public.can_see_edit(e uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from edits x
                  where x.id = e
                    and (x.person_id = public.my_person_id() or public.is_owner() or public.partner_sees_person(x.person_id)));
$$;
revoke execute on function public.can_see_edit(uuid) from public, anon;
grant execute on function public.can_see_edit(uuid) to authenticated, service_role;

alter table public.edit_reviews enable row level security;
revoke all on public.edit_reviews from anon;
drop policy if exists edit_reviews_owner_all on public.edit_reviews;
create policy edit_reviews_owner_all on public.edit_reviews for all to authenticated
  using (public.is_owner()) with check (public.is_owner());
-- Editor reads their own edit's reviews; partner reads crew edits' reviews (not Zuhayr's).
drop policy if exists edit_reviews_read on public.edit_reviews;
create policy edit_reviews_read on public.edit_reviews for select to authenticated
  using (public.can_see_edit(edit_id));
grant select, insert, update, delete on public.edit_reviews to authenticated;
grant all on public.edit_reviews to service_role;

-- ---------------------------------------------------------------- guard: review steps

-- Crew changing their own edit directly (RLS edits_self_all) can't skip the review: no
-- Delivered, no revisions or changes_requested, and In review needs a review link.
-- Owner/partner, the server (no auth.uid()) and the functions below (crewhub.edit_rpc) pass.
create or replace function public.guard_edit_review() returns trigger
language plpgsql as $$
begin
  if auth.uid() is null or public.is_lead() or current_setting('crewhub.edit_rpc', true) = 'on' then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.status in ('In review', 'Delivered') or new.revisions <> 0 or new.changes_requested then
      raise exception 'REVIEW_ONLY' using errcode = 'P0001';
    end if;
    return new;
  end if;
  if (new.status is distinct from old.status and (new.status = 'Delivered' or old.status = 'Delivered'))
     or new.revisions is distinct from old.revisions
     or new.changes_requested is distinct from old.changes_requested then
    raise exception 'REVIEW_ONLY' using errcode = 'P0001';
  end if;
  if new.status = 'In review' and old.status <> 'In review' and new.review_link is null then
    raise exception 'REVIEW_LINK' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
drop trigger if exists guard_edit_review on public.edits;
create trigger guard_edit_review before insert or update on public.edits
  for each row execute function public.guard_edit_review();
revoke execute on function public.guard_edit_review() from public, anon, authenticated;

-- ---------------------------------------------------------------- edit actions

-- Start: Not started -> In progress (the ticket goes in_progress too).
create or replace function public.edit_start(edit uuid)
returns void
language plpgsql security definer set search_path = public as $$
declare
  e edits%rowtype;
begin
  if public.my_person_id() is null then raise exception 'NOT_INVITED' using errcode = 'P0001'; end if;
  select * into e from edits where id = edit for update;
  if not found or not public.can_see_edit(edit) then raise exception 'NOT_YOURS' using errcode = 'P0001'; end if;
  if e.status <> 'Not started' then raise exception 'BAD_STEP' using errcode = 'P0001'; end if;
  perform set_config('crewhub.edit_rpc', 'on', true);
  update edits set status = 'In progress' where id = edit;
  update tickets set status = 'in_progress' where id = e.ticket_id and status = 'grabbed';
  perform set_config('crewhub.edit_rpc', '', true);
end;
$$;

-- Send for review: Not started / In progress -> In review, with the review link.
-- Zuhayr (and Huzaifa, for crew edits) are told.
create or replace function public.edit_send_for_review(edit uuid, link text)
returns void
language plpgsql security definer set search_path = public as $$
declare
  me uuid := public.my_person_id();
  e edits%rowtype;
  l text := trim(coalesce(link, ''));
  lead record;
begin
  if me is null then raise exception 'NOT_INVITED' using errcode = 'P0001'; end if;
  select * into e from edits where id = edit for update;
  if not found or not public.can_see_edit(edit) then raise exception 'NOT_YOURS' using errcode = 'P0001'; end if;
  if e.status not in ('Not started', 'In progress') then raise exception 'BAD_STEP' using errcode = 'P0001'; end if;
  if not public.review_link_ok(l) then raise exception 'BAD_LINK' using errcode = 'P0001'; end if;
  perform set_config('crewhub.edit_rpc', 'on', true);
  update edits set status = 'In review', review_link = l, changes_requested = false where id = edit;
  update tickets set status = 'in_progress' where id = e.ticket_id and status = 'grabbed';
  perform set_config('crewhub.edit_rpc', '', true);
  insert into edit_reviews (edit_id, by_id, decision, link) values (edit, me, 'sent', l);
  for lead in
    select p.id from people p
     where p.active and p.id <> me
       and (p.role = 'owner' or (p.role = 'partner' and exists (select 1 from people x where x.id = e.person_id and x.role <> 'owner')))
  loop
    perform public.notify(lead.id, 'edit', 'Ready for review: ' || e.project,
      public.first_name(e.person_id) || ' sent it for review', '?tab=edits&section=review', 'review:' || e.id);
  end loop;
end;
$$;

-- Review (owner, or partner on crew edits). decision: 'approved' (link = the delivery link,
-- required) or 'changes' (note required). The editor is told either way.
create or replace function public.edit_review(edit uuid, decision text, note text default null, link text default null)
returns void
language plpgsql security definer set search_path = public as $$
declare
  me uuid := public.my_person_id();
  e edits%rowtype;
  n text := nullif(trim(coalesce(note, '')), '');
  l text := nullif(trim(coalesce(link, '')), '');
begin
  if me is null then raise exception 'NOT_INVITED' using errcode = 'P0001'; end if;
  select * into e from edits where id = edit for update;
  if not found or not (public.is_owner() or public.partner_sees_person(e.person_id)) then
    raise exception 'NOT_LEAD' using errcode = 'P0001';
  end if;
  if e.status <> 'In review' then raise exception 'BAD_STEP' using errcode = 'P0001'; end if;
  if decision = 'approved' then
    if l is null or not public.review_link_ok(l) then raise exception 'BAD_LINK' using errcode = 'P0001'; end if;
    update edits set status = 'Delivered', mega_link = l, changes_requested = false where id = edit;
    update tickets set status = 'done' where id = e.ticket_id and status in ('grabbed', 'in_progress');
    insert into edit_reviews (edit_id, by_id, decision, note, link) values (edit, me, 'approved', left(n, 1000), l);
    if e.person_id <> me then
      perform public.notify(e.person_id, 'edit', e.project, 'Approved by ' || public.first_name(me) || '. Delivered.',
        '?tab=edits', 'edit:' || e.id);
    end if;
  elsif decision = 'changes' then
    if n is null then raise exception 'NOTE_NEEDED' using errcode = 'P0001'; end if;
    update edits set status = 'In progress', revisions = revisions + 1, changes_requested = true where id = edit;
    insert into edit_reviews (edit_id, by_id, decision, note) values (edit, me, 'changes', left(n, 1000));
    if e.person_id <> me then
      perform public.notify(e.person_id, 'edit', 'Changes requested: ' || e.project,
        public.first_name(me) || ': ' || left(n, 240), '?tab=edits', 'edit:' || e.id);
    end if;
  else
    raise exception 'BAD_DECISION' using errcode = 'P0001';
  end if;
end;
$$;

-- The board. Recent Delivered rows (last `days` days) plus everything not delivered.
-- Crew: public title and no private client name (same rule as search_all, 0027).
create or replace function public.edit_board(days int default 30)
returns table (id uuid, person_id uuid, editor text, title text, client text, due date, status text,
               revisions int, changes_requested boolean, review_link text, delivery_link text, note text,
               last_note text, est_hours numeric, ticket_id uuid, updated_at timestamptz)
language sql stable security definer set search_path = public as $$
  select e.id, e.person_id, split_part(p.name, ' ', 1),
         case when public.is_lead() then e.project else public.public_title(e.project, x.priv, t.kind) end,
         case when public.is_lead() or not x.priv then coalesce(e.client_name, c.name) end,
         e.due, e.status, e.revisions, e.changes_requested, e.review_link, e.mega_link, e.note,
         (select r.note from edit_reviews r where r.edit_id = e.id and r.decision = 'changes' order by r.at desc limit 1),
         t.est_hours, e.ticket_id, e.updated_at
    from edits e
    left join people p on p.id = e.person_id
    left join tickets t on t.id = e.ticket_id
    left join clients c on c.id = t.client_id
    cross join lateral (
      select coalesce(c.private, false)
          or exists (select 1 from clients c2 where c2.private and c2.name = e.client_name)
          or (t.shoot_id is not null and public.shoot_is_private(t.shoot_id)) as priv
    ) x
   where public.my_person_id() is not null
     and (e.person_id = public.my_person_id() or public.is_owner() or public.partner_sees_person(e.person_id))
     and (e.status <> 'Delivered' or e.updated_at > now() - make_interval(days => least(greatest(days, 1), 90)))
   order by e.due nulls last, e.priority, e.created_at;
$$;

revoke execute on function public.edit_start(uuid), public.edit_send_for_review(uuid, text),
  public.edit_review(uuid, text, text, text), public.edit_board(int) from public, anon;
grant execute on function public.edit_start(uuid), public.edit_send_for_review(uuid, text),
  public.edit_review(uuid, text, text, text), public.edit_board(int) to authenticated, service_role;

-- ---------------------------------------------------------------- gear_checkouts

create table if not exists public.gear_checkouts (
  id             uuid primary key default gen_random_uuid(),
  gear_id        uuid not null references public.gear (id) on delete cascade,
  person_id      uuid not null references public.people (id) on delete cascade,
  shoot_id       uuid references public.shoots (id) on delete set null,
  out_at         timestamptz not null default now(),
  out_by         uuid references public.people (id) on delete set null,
  due_back       date not null,
  back_at        timestamptz,
  back_by        uuid references public.people (id) on delete set null,
  condition_note text check (condition_note is null or length(condition_note) <= 500),
  note           text check (note is null or length(note) <= 300),
  alerted_on     date,           -- last day Zuhayr was told it's overdue (once a day)
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create unique index if not exists gear_checkouts_open_key on public.gear_checkouts (gear_id) where back_at is null;
create index if not exists gear_checkouts_person_idx on public.gear_checkouts (person_id, out_at desc);

drop trigger if exists touch_gear_checkouts on public.gear_checkouts;
create trigger touch_gear_checkouts before update on public.gear_checkouts
  for each row execute function public.touch_updated_at();

alter table public.gear_checkouts enable row level security;
revoke all on public.gear_checkouts from anon;
drop policy if exists gear_checkouts_owner_all on public.gear_checkouts;
create policy gear_checkouts_owner_all on public.gear_checkouts for all to authenticated
  using (public.is_owner()) with check (public.is_owner());
drop policy if exists gear_checkouts_partner_read on public.gear_checkouts;
create policy gear_checkouts_partner_read on public.gear_checkouts for select to authenticated
  using (public.is_partner());
drop policy if exists gear_checkouts_self_read on public.gear_checkouts;
create policy gear_checkouts_self_read on public.gear_checkouts for select to authenticated
  using (person_id = public.my_person_id());
grant select, insert, update, delete on public.gear_checkouts to authenticated;
grant all on public.gear_checkouts to service_role;

-- Partner adds and edits gear items too (owner_all from 0005 stays).
drop policy if exists gear_partner_all on public.gear;
create policy gear_partner_all on public.gear for all to authenticated
  using (public.is_partner()) with check (public.is_partner());

-- ---------------------------------------------------------------- gear actions

-- Check out one item. Crew: for themselves, available items only, for a shoot they hold.
-- Owner/partner: any item that isn't checked out, for anyone, shoot optional.
create or replace function public.gear_check_out(item uuid, due_back date, shoot uuid default null,
                                                 person uuid default null, note text default null)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  me uuid := public.my_person_id();
  who uuid := coalesce(person, public.my_person_id());
  g gear%rowtype;
  new_id uuid;
begin
  if me is null then raise exception 'NOT_INVITED' using errcode = 'P0001'; end if;
  if due_back is null or due_back < public.central_today() or due_back > public.central_today() + 60 then
    raise exception 'BAD_DATE' using errcode = 'P0001';
  end if;
  if not public.is_lead() then
    if who <> me then raise exception 'NOT_YOURS' using errcode = 'P0001'; end if;
    if shoot is null or not public.holds_shoot(shoot)
       or exists (select 1 from shoots s where s.id = shoot and s.status in ('cancelled', 'tentative')) then
      raise exception 'NOT_YOUR_SHOOT' using errcode = 'P0001';
    end if;
  elsif not exists (select 1 from people p where p.id = who and p.active) then
    raise exception 'NO_PERSON' using errcode = 'P0001';
  end if;
  select * into g from gear where id = item for update;
  if not found then raise exception 'GEAR_GONE' using errcode = 'P0001'; end if;
  if exists (select 1 from gear_checkouts c where c.gear_id = item and c.back_at is null)
     or (g.holder_id is not null and not public.is_lead()) then
    raise exception 'GEAR_OUT' using errcode = 'P0001';
  end if;
  insert into gear_checkouts (gear_id, person_id, shoot_id, due_back, out_by, note)
  values (item, who, shoot, gear_check_out.due_back, me, nullif(left(trim(coalesce(gear_check_out.note, '')), 300), ''))
  returning id into new_id;
  update gear set holder_id = who where id = item;
  return new_id;
end;
$$;

-- Check an item back in with an optional condition note. Crew: their own; owner/partner: any.
create or replace function public.gear_check_in(checkout uuid, condition text default null)
returns void
language plpgsql security definer set search_path = public as $$
declare
  me uuid := public.my_person_id();
  c gear_checkouts%rowtype;
begin
  if me is null then raise exception 'NOT_INVITED' using errcode = 'P0001'; end if;
  select * into c from gear_checkouts where id = checkout for update;
  if not found or c.back_at is not null then raise exception 'NOT_OUT' using errcode = 'P0001'; end if;
  if c.person_id <> me and not public.is_lead() then raise exception 'NOT_YOURS' using errcode = 'P0001'; end if;
  update gear_checkouts
     set back_at = now(), back_by = me, condition_note = nullif(left(trim(coalesce(condition, '')), 500), '')
   where id = checkout;
  update gear set holder_id = null where id = c.gear_id and holder_id = c.person_id;
end;
$$;

-- Who has what, for everyone signed in. First names only; crew get public shoot titles.
-- holder without a checkout = set by hand on the old gear list (shows as "has it", no due date).
create or replace function public.gear_desk()
returns table (id uuid, name text, note text, checkout_id uuid, holder_id uuid, holder text,
               shoot_id uuid, shoot_title text, shoot_day date, out_at timestamptz, due_back date,
               overdue boolean, last_condition text, last_back_at timestamptz)
language sql stable security definer set search_path = public as $$
  select g.id, g.name, g.note, c.id, coalesce(c.person_id, g.holder_id),
         split_part(p.name, ' ', 1),
         c.shoot_id,
         case when s.id is null then null
              when public.is_lead() then s.title
              else public.public_title(s.title, public.shoot_is_private(s.id), s.kind) end,
         s.day, c.out_at, c.due_back,
         coalesce(c.due_back < public.central_today(), false),
         l.condition_note, l.back_at
    from gear g
    left join gear_checkouts c on c.gear_id = g.id and c.back_at is null
    left join people p on p.id = coalesce(c.person_id, g.holder_id)
    left join shoots s on s.id = c.shoot_id
    left join lateral (select x.condition_note, x.back_at from gear_checkouts x
                        where x.gear_id = g.id and x.back_at is not null
                        order by x.back_at desc limit 1) l on true
   where public.my_person_id() is not null
   order by g.name;
$$;

-- Shoots the caller can check gear out for. Crew: shoots they hold (scheduled, from yesterday
-- on). Owner/partner: every scheduled or quoted shoot from yesterday to 60 days out.
create or replace function public.gear_shoots()
returns table (id uuid, day date, title text)
language sql stable security definer set search_path = public as $$
  select s.id, s.day,
         case when public.is_lead() then s.title
              else public.public_title(s.title, public.shoot_is_private(s.id), s.kind) end
    from shoots s
   where public.my_person_id() is not null
     and (s.day is null or s.day between public.central_today() - 1 and public.central_today() + 60)
     and ((public.is_lead() and s.status in ('scheduled', 'tentative'))
          or (s.status = 'scheduled' and public.holds_shoot(s.id)))
   order by s.day nulls last, s.start_time
   limit 100;
$$;

-- 5-minute sync step: tell Zuhayr about each overdue item, once per item per day.
create or replace function public.gear_overdue_alerts()
returns int
language plpgsql security definer set search_path = public as $$
declare
  d date := public.central_today();
  r record;
  o record;
  n int := 0;
begin
  for r in
    select c.id, c.due_back, g.name as item, split_part(p.name, ' ', 1) as who
      from gear_checkouts c
      join gear g on g.id = c.gear_id
      join people p on p.id = c.person_id
     where c.back_at is null and c.due_back < d and (c.alerted_on is null or c.alerted_on < d)
     for update of c skip locked
  loop
    for o in select id from people where role = 'owner' and active loop
      perform public.notify(o.id, 'gear', 'Gear overdue: ' || r.item,
        r.who || ' has it. Due back ' || to_char(r.due_back, 'Mon FMDD') || '.', '?tab=gear', 'gear:' || r.id || ':' || d);
    end loop;
    update gear_checkouts set alerted_on = d where id = r.id;
    n := n + 1;
  end loop;
  return n;
end;
$$;

revoke execute on function public.gear_check_out(uuid, date, uuid, uuid, text), public.gear_check_in(uuid, text),
  public.gear_desk(), public.gear_shoots(), public.gear_overdue_alerts() from public, anon;
grant execute on function public.gear_check_out(uuid, date, uuid, uuid, text), public.gear_check_in(uuid, text),
  public.gear_desk(), public.gear_shoots() to authenticated, service_role;
revoke execute on function public.gear_overdue_alerts() from authenticated;
grant execute on function public.gear_overdue_alerts() to service_role;

-- ---------------------------------------------------------------- audit, realtime, module row

do $$
declare t text;
begin
  foreach t in array array['edit_reviews', 'gear_checkouts'] loop
    execute format('drop trigger if exists audit_%1$s on public.%1$s', t);
    execute format('create trigger audit_%1$s after insert or update or delete on public.%1$s
                    for each row execute function public.audit_row()', t);
  end loop;
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['gear_checkouts'] loop
      if not exists (select 1 from pg_publication_tables
                      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end;
$$;

insert into public.modules (key, label, enabled, roles, sort, config) values
  ('gear', 'Gear', true, '{owner,partner,crew}', 45, '{"group":"Work","primary":{}}')
on conflict (key) do nothing;
