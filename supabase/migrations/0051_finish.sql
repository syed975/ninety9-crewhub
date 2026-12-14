-- 0051_finish.sql — F32 finish: notifications open the exact thing, lead notes in the brief.
--
--   * exact_link(): notify() (0021) now passes every link through it. From the notification's
--     ref it works out the exact thing the notification is about and adds it to the link:
--       ?tab=schedule[&section=brief]&shoot=<id>     a shoot page (shoot news, "Tomorrow:",
--                                                    "<name> put you on…", "Brief updated",
--                                                    footage uploaded, call time not confirmed)
--       ?tab=jobs&section=edit&ticket=<id>           an edit ticket on Jobs > To edit
--       ?tab=deliv&edit=<id> / ?tab=edits&edit=<id>  one edit on Deliveries / Edits
--       ?tab=autopilot&section=reminders&reminder=<id>  the deal reminder
--     A shoot page is only linked when this person can open it (owner, partner, or they hold a
--     part on it); otherwise the old tab link stays. Anything it can't work out keeps the old
--     link, and any error keeps the old link too: it never stops a notification. Old rows keep
--     their old links and still open their tab (src/lib/notelink.ts reads both).
--   * shoot_leads: the Shoot's Lead relation from Notion (one lead per shoot), mirrored by the
--     notion-sync. OWNER ONLY (crew read shoots, so it isn't a column there).
--   * leads_mirror.notes: the Lead's Notes (the client's intake answers, Sales/Quote and close.md).
--     leads_mirror is already owner only (0034); the partner never reads it.
--   * lead_notes(shoot): the Lead's business, Notes and Notion link for the brief editor's
--     "From the lead's notes" panel. Zuhayr only; everyone else gets null.
--
-- Safe to run twice. Staging first; supabase/tests/rls.sql must print RLS OK.

-- ---------------------------------------------------------------- exact links

-- The link check (0021) allows one item after the tab and section: shoot, ticket, edit, lead
-- or reminder. Every old link still passes.
alter table public.notifications drop constraint if exists notifications_link_check;
alter table public.notifications add constraint notifications_link_check check (link is null or link ~
  '^\?tab=[a-z][a-z0-9_]*(&section=[a-z0-9_-]+)?(&(shoot|ticket|edit|lead|reminder)=[A-Za-z0-9_-]{1,64})?$');

-- Can this person open this shoot's page? Same rule as the shoot page itself: owner and
-- partner always; crew when they hold a part on it.
create or replace function public.can_open_shoot(person uuid, shoot uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select shoot is not null and (
    exists (select 1 from people p where p.id = person and p.role in ('owner', 'partner'))
    or exists (select 1 from tickets t where t.shoot_id = shoot and t.person_id = person
                and t.status in ('grabbed', 'in_progress', 'done')));
$$;

create or replace function public.exact_link(person uuid, link text, ref text)
returns text
language plpgsql stable security definer set search_path = public as $$
declare
  kind text := split_part(coalesce(ref, ''), ':', 1);
  a text := split_part(coalesce(ref, ''), ':', 2);
  sid uuid;
  tid uuid;
  tpart text;
  eid uuid;
  shoot_link text;
begin
  if ref is null or a = '' then return link; end if;

  if kind = 'grab' then                          -- "It's yours" / "<name> put you on …" (ref = job group)
    select t.id, t.shoot_id, t.part into tid, sid, tpart from tickets t
     where t.group_id = a::uuid and t.person_id = person order by t.part = 'shoot' desc, t.created_at desc limit 1;
    if tpart = 'shoot' and public.can_open_shoot(person, sid) then shoot_link := '?tab=schedule&shoot=' || sid;
    elsif tid is not null then return '?tab=jobs&section=edit&ticket=' || tid;
    end if;
  elsif kind = 'brief' then                      -- "Brief updated" (ref = brief)
    select b.shoot_id into sid from job_briefs b where b.id = a::uuid;
    if sid is not null then
      if public.can_open_shoot(person, sid) then return '?tab=schedule&section=brief&shoot=' || sid; end if;
    else
      select t.id into tid from tickets t join job_briefs b on b.group_id = t.group_id
       where b.id = a::uuid and t.person_id = person order by t.created_at desc limit 1;
      if tid is not null then return '?tab=jobs&section=edit&ticket=' || tid; end if;
    end if;
  elsif kind in ('tomorrow', 'confirm') then     -- day-of card (0044), call time not confirmed (0031)
    sid := a::uuid;
    if public.can_open_shoot(person, sid) then shoot_link := '?tab=schedule&shoot=' || sid; end if;
  elsif kind = 'shoot' then                      -- shoot news from the Notion sync: Notion id or shoot id
    select s.id into sid from shoots s where s.notion_id = a or s.id::text = a limit 1;
    if public.can_open_shoot(person, sid) then shoot_link := '?tab=schedule&shoot=' || sid; end if;
  elsif kind = 'upload' then                     -- footage uploaded (ref = ticket)
    select t.shoot_id into sid from tickets t where t.id = a::uuid;
    if public.can_open_shoot(person, sid) then shoot_link := '?tab=schedule&shoot=' || sid; end if;
  elsif kind = 'delivered' then                  -- Delivered (ref = ticket[:version])
    select e.id into eid from edits e where e.ticket_id = a::uuid order by e.created_at desc limit 1;
    if eid is not null then return '?tab=deliv&edit=' || eid; end if;
  elsif kind in ('edit', 'review') then          -- edit status, approved, changes, ready for review
    select e.id, e.ticket_id into eid, tid from edits e where e.id = a::uuid;
    if eid is null then return link; end if;
    if link like '?tab=jobs%' then return '?tab=jobs&section=edit&ticket=' || tid; end if;
    return coalesce(substring(link from '^\?tab=[a-z][a-z0-9_]*(?:&section=[a-z0-9_-]+)?'), '?tab=edits') || '&edit=' || eid;
  elsif kind = 'dealclock' then                  -- deal reminders (0046): the first one, as in the text
    select r.id into eid from deal_reminders r
     where r.done_at is null and r.created_at = (select max(x.created_at) from deal_reminders x where x.done_at is null)
     order by r.title limit 1;
    if eid is not null then return '?tab=autopilot&section=reminders&reminder=' || eid; end if;
  end if;
  return coalesce(shoot_link, link);
exception when others then
  return link; -- a bad ref (not a uuid) or a missing table: the old link
end;
$$;

-- notify() as in 0021, with the link passed through exact_link().
create or replace function public.notify(person uuid, kind text, title text, body text default null,
                                         link text default null, ref text default null)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  prev uuid;
  k text := kind;
  r text := ref;
  l text := public.exact_link(person, link, ref);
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
      update notifications n set title = notify.title, body = notify.body, link = l where n.id = prev;
      return prev;
    end if;
  end if;
  insert into notifications (person_id, kind, title, body, link, ref)
  values (person, k, notify.title, left(notify.body, 300), l, r)
  returning id into prev;
  return prev;
end;
$$;

revoke execute on function public.notify(uuid, text, text, text, text, text), public.exact_link(uuid, text, text),
  public.can_open_shoot(uuid, uuid) from public, anon, authenticated;
grant execute on function public.notify(uuid, text, text, text, text, text), public.exact_link(uuid, text, text),
  public.can_open_shoot(uuid, uuid) to service_role;

-- ---------------------------------------------------------------- lead notes

alter table public.leads_mirror add column if not exists notes text;

create table if not exists public.shoot_leads (
  shoot_id       uuid primary key references public.shoots (id) on delete cascade,
  lead_notion_id text not null check (length(lead_notion_id) between 1 and 64),
  synced_at      timestamptz not null default now()
);
create index if not exists shoot_leads_lead_idx on public.shoot_leads (lead_notion_id);

alter table public.shoot_leads enable row level security;
revoke all on public.shoot_leads from anon, authenticated;
grant select on public.shoot_leads to authenticated;
grant select, insert, update, delete on public.shoot_leads to service_role;
-- No audit trigger: a mirror rewritten by the sync; Notion keeps the history.

drop policy if exists shoot_leads_owner_read on public.shoot_leads;
create policy shoot_leads_owner_read on public.shoot_leads
  for select to authenticated using (public.is_owner());

-- The Shoot's Lead for the brief editor: { business, notes, url }, or { missing: true } when the
-- shoot has a Lead that isn't in the mirror yet. null for a shoot with no Lead, and for anyone
-- but Zuhayr.
create or replace function public.lead_notes(shoot uuid)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  lid text;
  l leads_mirror%rowtype;
begin
  if not public.is_owner() then return null; end if;
  select sl.lead_notion_id into lid from shoot_leads sl where sl.shoot_id = shoot;
  if lid is null then return null; end if;
  select * into l from leads_mirror m where m.notion_id = lid;
  if not found then return jsonb_build_object('missing', true); end if;
  return jsonb_build_object('business', l.business, 'notes', l.notes, 'url', l.url);
end;
$$;
revoke execute on function public.lead_notes(uuid) from public, anon;
grant execute on function public.lead_notes(uuid) to authenticated, service_role;
