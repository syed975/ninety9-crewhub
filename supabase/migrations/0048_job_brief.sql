-- 0048_job_brief.sql — Job brief on every shoot and edit ticket (F30).
--
-- Zuhayr (12/11): "we need more information to port to each shoot and edit ticket so they know
-- exactly what to do on each shoot". Notion Shoots keeps its properties (no new ones); the
-- brief lives here, written by Zuhayr in Slate.
--
--   * job_briefs: one per shoot (shoot_id), and one per job with no shoot (group_id of its
--     edit / design tickets). body is a cleaned jsonb (brief_clean(), field list below), no money.
--     Read: owner and partner all; crew only briefs of jobs they hold (not on Quoted shoots).
--     Writes only through save_job_brief() (owner).
--   * job_brief_contacts: the on-site contact (name + phone), a table of its own so RLS can keep
--     it to owner, partner and crew with a SHOOT part on that shoot. Never in open jobs, never to
--     crew not on it, never to editors.
--   * job_templates: defaults per Type (Photo, Video, Photo + Video, Live stream, Headshots,
--     Edit only) x client kind (retainer monthly / marketplace event). Seeded from the brain's
--     Pricing/price-book.json and Ninety9 rules. Owner and partner read; owner edits
--     (save_job_template(), audited). A new shoot gets its template on insert (trigger), marked
--     from_template until Zuhayr saves it; while from_template, a Type, client or client kind
--     change refills it.
--   * job_brief_drafts: the brief typed in the Finalize sheet (Sales desk), kept until the
--     Notion Shoot syncs in, then laid over the template. Owner only.
--   * job_brief_seen: per person, the brief version they last opened and the last one they were
--     told about. Crew get one "Brief updated" notification per update (none while the last one
--     is unread) and a badge until they open it. Own rows only; written by the functions.
--   * Functions: job_brief(), ticket_briefs(), home_briefs(), save_job_brief(), brief_seen(),
--     copy_last_brief(), save_job_template(), save_finalize_brief(), briefs_missing() ("Brief
--     missing: contact / address / deliverables" for shoots in the next 72 hours, owner + service
--     role only). No client messages anywhere.
--   * Module jobtemplates (Job templates, owner, Office).
--
-- body keys (all optional):
--   When/where  end_time, address (else the shoot's Location), parking, access, arrive_early (min)
--   What        package, deliverables [{kind Photos|Short form|Long form|Graphics|Raw, count,
--               length, aspect 9:16|16:9|1:1|4:5, format}], due (YYYY-MM-DD), platforms
--   Client      must_shots, must_people, featured, avoid, cultural
--   Style       refs [https links], music, brand, brand_link (https)
--   Crew        dress, gear [items], roles {person_id: lead|second}, rules
--   Editor      revisions, captions, logo_outro, editor_notes
--   Templates   due_days (due = shoot day + n when the template is applied)
-- The call time stays shoots.call_time (Got it, 0031); save_job_brief() writes it there.
--
-- Safe to run twice. Run on staging first; supabase/tests/rls.sql must print RLS OK.

-- ---------------------------------------------------------------- body cleaning

-- Keeps known keys only, trims and caps text, checks links (https only), deliverables, aspect
-- ratios and roles. Raises BAD_LINK / BAD_DELIVERABLE for what Zuhayr has to fix.
create or replace function public.brief_clean(b jsonb) returns jsonb
language plpgsql immutable set search_path = public as $$
declare
  o jsonb := '{}';
  caps constant jsonb := '{"address":300,"end_time":20,"parking":500,"access":300,"package":120,"platforms":200,
    "must_shots":2000,"must_people":1000,"featured":1000,"avoid":1000,"cultural":1000,"music":500,"brand":500,
    "dress":300,"rules":1000,"editor_notes":1000}';
  k text;
  cap jsonb;
  t text;
  x jsonb;
  arr jsonb;
  n int;
begin
  if b is null or jsonb_typeof(b) <> 'object' then return '{}'; end if;
  for k, cap in select * from jsonb_each(caps) loop
    t := nullif(trim(coalesce(b->>k, '')), '');
    if t is not null then o := o || jsonb_build_object(k, left(t, cap::text::int)); end if;
  end loop;
  -- numbers
  foreach k in array array['arrive_early', 'revisions', 'due_days'] loop
    t := trim(coalesce(b->>k, ''));
    if t ~ '^\d{1,3}$' then
      n := t::int;
      if (k = 'arrive_early' and n <= 240) or (k = 'revisions' and n <= 20) or (k = 'due_days' and n <= 60) then
        o := o || jsonb_build_object(k, n);
      end if;
    end if;
  end loop;
  -- yes / no
  foreach k in array array['captions', 'logo_outro'] loop
    if jsonb_typeof(b->k) = 'boolean' then o := o || jsonb_build_object(k, b->k); end if;
  end loop;
  t := trim(coalesce(b->>'due', ''));
  if t ~ '^\d{4}-\d{2}-\d{2}$' then o := o || jsonb_build_object('due', t); end if;
  t := nullif(trim(coalesce(b->>'brand_link', '')), '');
  if t is not null then
    if t !~ '^https://[^[:space:]]+$' or length(t) > 500 then raise exception 'BAD_LINK' using errcode = 'P0001'; end if;
    o := o || jsonb_build_object('brand_link', t);
  end if;
  -- reference links: https only, 10 max
  if jsonb_typeof(b->'refs') = 'array' then
    arr := '[]';
    for x in select * from jsonb_array_elements(b->'refs') loop
      t := nullif(trim(coalesce(x #>> '{}', '')), '');
      continue when t is null;
      if t !~ '^https://[^[:space:]]+$' or length(t) > 500 then raise exception 'BAD_LINK' using errcode = 'P0001'; end if;
      if jsonb_array_length(arr) < 10 then arr := arr || to_jsonb(t); end if;
    end loop;
    if jsonb_array_length(arr) > 0 then o := o || jsonb_build_object('refs', arr); end if;
  end if;
  -- gear checklist: 30 items max
  if jsonb_typeof(b->'gear') = 'array' then
    arr := '[]';
    for x in select * from jsonb_array_elements(b->'gear') loop
      t := nullif(trim(coalesce(x #>> '{}', '')), '');
      if t is not null and jsonb_array_length(arr) < 30 then arr := arr || to_jsonb(left(t, 80)); end if;
    end loop;
    if jsonb_array_length(arr) > 0 then o := o || jsonb_build_object('gear', arr); end if;
  end if;
  -- deliverables: 20 rows max
  if jsonb_typeof(b->'deliverables') = 'array' then
    arr := '[]';
    for x in select * from jsonb_array_elements(b->'deliverables') loop
      continue when jsonb_typeof(x) <> 'object';
      t := trim(coalesce(x->>'kind', ''));
      if t not in ('Photos', 'Short form', 'Long form', 'Graphics', 'Raw') then
        raise exception 'BAD_DELIVERABLE' using errcode = 'P0001';
      end if;
      if jsonb_array_length(arr) < 20 then
        arr := arr || jsonb_strip_nulls(jsonb_build_object(
          'kind', t,
          'count', nullif(left(trim(coalesce(x->>'count', '')), 20), ''),
          'length', nullif(left(trim(coalesce(x->>'length', '')), 40), ''),
          'aspect', case when x->>'aspect' in ('9:16', '16:9', '1:1', '4:5') then x->>'aspect' end,
          'format', nullif(left(trim(coalesce(x->>'format', '')), 60), '')));
      end if;
    end loop;
    if jsonb_array_length(arr) > 0 then o := o || jsonb_build_object('deliverables', arr); end if;
  end if;
  -- roles when 2+ crew: {person id: lead | second}
  if jsonb_typeof(b->'roles') = 'object' then
    x := '{}';
    for k, t in select * from jsonb_each_text(b->'roles') loop
      if k ~ '^[0-9a-f-]{36}$' and t in ('lead', 'second') then x := x || jsonb_build_object(k, t); end if;
    end loop;
    if x <> '{}' then o := o || jsonb_build_object('roles', x); end if;
  end if;
  return o;
end;
$$;

-- Notion Type → the six template types. null when the type says nothing.
create or replace function public.brief_type(kind text) returns text
language sql immutable as $$
  select case
    when k ~ '^edit' or k ~ 'edit(ing)? only' then 'Edit only'
    when k ~ 'live' then 'Live stream'
    when k ~ 'headshot' then 'Headshots'
    when k ~ 'photo' and k ~ 'video' then 'Photo + Video'
    when k ~ 'video|film|reel' then 'Video'
    when k ~ 'photo' then 'Photo'
  end
  from (select lower(coalesce(kind, '')) as k) x;
$$;

revoke execute on function public.brief_clean(jsonb), public.brief_type(text) from public, anon;
grant execute on function public.brief_clean(jsonb), public.brief_type(text) to authenticated, service_role;

-- ---------------------------------------------------------------- tables

create table if not exists public.job_templates (
  id          uuid primary key default gen_random_uuid(),
  type        text not null check (type in ('Photo', 'Video', 'Photo + Video', 'Live stream', 'Headshots', 'Edit only')),
  client_kind text not null check (client_kind in ('retainer', 'marketplace')),
  body        jsonb not null default '{}' check (jsonb_typeof(body) = 'object' and pg_column_size(body) < 20000),
  source      text check (source is null or length(source) <= 300),
  updated_by  uuid references public.people (id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (type, client_kind)
);

create table if not exists public.job_briefs (
  id            uuid primary key default gen_random_uuid(),
  shoot_id      uuid unique references public.shoots (id) on delete cascade,
  group_id      uuid unique,                  -- tickets.group_id of a job with no shoot
  template_id   uuid references public.job_templates (id) on delete set null,
  from_template boolean not null default true, -- false once Zuhayr saves it (or a Finalize draft lands)
  body          jsonb not null default '{}' check (jsonb_typeof(body) = 'object' and pg_column_size(body) < 20000),
  version       int not null default 0,
  edited_at     timestamptz,                  -- Zuhayr's last save
  edited_by     uuid references public.people (id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  check (num_nonnulls(shoot_id, group_id) = 1)
);

create table if not exists public.job_brief_contacts (
  brief_id   uuid primary key references public.job_briefs (id) on delete cascade,
  name       text check (name is null or length(name) <= 80),
  phone      text check (phone is null or length(phone) <= 40),
  updated_at timestamptz not null default now()
);

create table if not exists public.job_brief_seen (
  brief_id         uuid not null references public.job_briefs (id) on delete cascade,
  person_id        uuid not null references public.people (id) on delete cascade,
  seen_version     int not null default 0,
  seen_at          timestamptz,
  notified_version int not null default 0,
  notified_at      timestamptz,
  primary key (brief_id, person_id)
);
create index if not exists job_brief_seen_person_idx on public.job_brief_seen (person_id);

create table if not exists public.job_brief_drafts (
  finalization_id uuid primary key references public.sales_finalizations (id) on delete cascade,
  body            jsonb not null default '{}' check (jsonb_typeof(body) = 'object' and pg_column_size(body) < 20000),
  contact_name    text check (contact_name is null or length(contact_name) <= 80),
  contact_phone   text check (contact_phone is null or length(contact_phone) <= 40),
  applied_at      timestamptz,
  brief_id        uuid references public.job_briefs (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

do $$
declare t text;
begin
  foreach t in array array['job_templates', 'job_briefs', 'job_brief_contacts', 'job_brief_drafts'] loop
    execute format('drop trigger if exists touch_%1$s on public.%1$s', t);
    execute format('create trigger touch_%1$s before update on public.%1$s for each row execute function public.touch_updated_at()', t);
  end loop;
end;
$$;
drop trigger if exists audit_job_templates on public.job_templates;
create trigger audit_job_templates after insert or update or delete on public.job_templates
  for each row execute function public.audit_row();

-- ---------------------------------------------------------------- who holds a brief

-- The caller holds a ticket (not cancelled) on this brief's job. Quoted (tentative) shoots don't
-- count: crew never see those.
create or replace function public.holds_brief(brief uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.my_person_id() is not null and exists (
    select 1 from job_briefs jb
      join tickets t on (jb.shoot_id is not null and t.shoot_id = jb.shoot_id)
                     or (jb.group_id is not null and t.group_id = jb.group_id and t.shoot_id is null)
      left join shoots s on s.id = jb.shoot_id
     where jb.id = brief and t.person_id = public.my_person_id() and t.status <> 'cancelled'
       and coalesce(s.status, '') <> 'tentative');
$$;

-- The caller has a SHOOT part on this brief's shoot: the only crew who get the on-site contact.
create or replace function public.brief_contact_ok(brief uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.my_person_id() is not null and exists (
    select 1 from job_briefs jb join shoots s on s.id = jb.shoot_id
     where jb.id = brief and s.status <> 'tentative' and public.on_shoot_crew(s.id, public.my_person_id()));
$$;
revoke execute on function public.holds_brief(uuid), public.brief_contact_ok(uuid) from public, anon;
grant execute on function public.holds_brief(uuid), public.brief_contact_ok(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------- RLS

alter table public.job_templates enable row level security;
alter table public.job_briefs enable row level security;
alter table public.job_brief_contacts enable row level security;
alter table public.job_brief_seen enable row level security;
alter table public.job_brief_drafts enable row level security;

revoke all on public.job_templates, public.job_briefs, public.job_brief_contacts, public.job_brief_seen,
  public.job_brief_drafts from anon, authenticated;
-- Reads go through the policies below; every write goes through the functions (security definer).
grant select on public.job_templates, public.job_briefs, public.job_brief_contacts, public.job_brief_seen,
  public.job_brief_drafts to authenticated;
grant all on public.job_templates, public.job_briefs, public.job_brief_contacts, public.job_brief_seen,
  public.job_brief_drafts to service_role;

drop policy if exists job_templates_lead_read on public.job_templates;
create policy job_templates_lead_read on public.job_templates for select to authenticated
  using (public.is_lead());

drop policy if exists job_briefs_lead_read on public.job_briefs;
create policy job_briefs_lead_read on public.job_briefs for select to authenticated
  using (public.is_lead());
drop policy if exists job_briefs_holder_read on public.job_briefs;
create policy job_briefs_holder_read on public.job_briefs for select to authenticated
  using (public.holds_brief(id));

drop policy if exists job_brief_contacts_lead_read on public.job_brief_contacts;
create policy job_brief_contacts_lead_read on public.job_brief_contacts for select to authenticated
  using (public.is_lead());
drop policy if exists job_brief_contacts_crew_read on public.job_brief_contacts;
create policy job_brief_contacts_crew_read on public.job_brief_contacts for select to authenticated
  using (public.brief_contact_ok(brief_id));

drop policy if exists job_brief_seen_own_read on public.job_brief_seen;
create policy job_brief_seen_own_read on public.job_brief_seen for select to authenticated
  using (person_id = public.my_person_id() or public.is_owner());

drop policy if exists job_brief_drafts_owner_read on public.job_brief_drafts;
create policy job_brief_drafts_owner_read on public.job_brief_drafts for select to authenticated
  using (public.is_owner());

-- ---------------------------------------------------------------- templates (seed)

-- Ninety9 rules on every shoot: arrive 15 min early, black or neutral, back up cards before you
-- leave, Raw uploaded the same day. Deliverables from the brain's Pricing/price-book.json
-- (packages, event_rates, addons, edit_only, defaults), noted in source. Only new rows are
-- added (a template Zuhayr edited is never overwritten).
insert into public.job_templates (type, client_kind, body, source) values
  ('Photo', 'marketplace', $j${"package":"Event photos (hourly)","arrive_early":15,"dress":"Black or neutral, no logos",
    "deliverables":[{"kind":"Photos","format":"JPG, edited"},{"kind":"Raw","format":"All originals, flat in Raw"}],
    "must_shots":"Wide of the room, key people, details, group photo","gear":["Camera body + backup body","24-70 and 85 lenses","Flash + diffuser","Spare batteries","2 empty cards"],
    "rules":"Back up cards before you leave. Upload Raw the same day.","revisions":1}$j$,
   'price-book event_rates.photo, event_edit_hours_per_shoot_hour.photo; Ninety9 rules'),
  ('Video', 'marketplace', $j${"package":"Event video (hourly)","arrive_early":15,"dress":"Black or neutral, no logos",
    "deliverables":[{"kind":"Long form","count":"1","aspect":"16:9","format":"MP4 1080p"},{"kind":"Raw","format":"All clips, flat in Raw"}],
    "must_shots":"Establishing shots, speakers, crowd reactions, details","gear":["Camera + backup body","Gimbal","2 wireless mics","On-camera light","Tripod","Spare batteries","2 empty cards"],
    "rules":"Back up cards before you leave. Upload Raw the same day.","editor_notes":"Recap reel only if it was booked as an add-on.","revisions":1}$j$,
   'price-book event_rates.video, addons.recap (add-on only); Ninety9 rules'),
  ('Photo + Video', 'marketplace', $j${"package":"Event photo + video (hourly)","arrive_early":15,"dress":"Black or neutral, no logos",
    "deliverables":[{"kind":"Photos","format":"JPG, edited"},{"kind":"Long form","count":"1","aspect":"16:9","format":"MP4 1080p"},{"kind":"Raw","format":"All originals and clips, flat in Raw"}],
    "must_shots":"Wide of the room, key people, details, group photo","gear":["Camera bodies (photo + video)","Gimbal","2 wireless mics","Flash","Spare batteries","4 empty cards"],
    "rules":"Back up cards before you leave. Upload Raw the same day. With 2 crew: lead films, second shoots photos.","editor_notes":"Recap reel only if it was booked as an add-on.","revisions":1}$j$,
   'price-book event_rates.both, addons.recap (add-on only); Ninety9 rules'),
  ('Live stream', 'marketplace', $j${"package":"Live stream","arrive_early":45,"dress":"Black or neutral, no logos",
    "deliverables":[{"kind":"Long form","count":"1","aspect":"16:9","format":"Stream recording, MP4"}],"platforms":"Confirm with Zuhayr: YouTube or Facebook Live",
    "gear":["Laptop with OBS or the encoder","Capture card","Ethernet cable + adapter","Tripod","Power strip","Audio cable from the board"],
    "rules":"Arrive 45 min early to set up and run a test stream. Record locally as a backup. Upload the recording the same day."}$j$,
   'Not in the price book; Ninety9 rules (setup + test stream)'),
  ('Headshots', 'marketplace', $j${"package":"Headshots","arrive_early":15,"dress":"Black or neutral, no logos",
    "deliverables":[{"kind":"Photos","aspect":"4:5","format":"JPG, retouched"},{"kind":"Raw","format":"All originals, flat in Raw"}],
    "must_shots":"Shoulders-up and half-body for each person, 2 expressions","gear":["Camera + 85 lens","Backdrop + stands","Key light + softbox","Reflector","Spare batteries","2 empty cards"],
    "rules":"Back up cards before you leave. Upload Raw the same day.","revisions":1}$j$,
   'price-book packages.lawyer_bio (5 headshots), packages.lawyer_starter (10 headshots); Ninety9 rules'),
  ('Edit only', 'marketplace', $j${"package":"Reel under 60 sec","deliverables":[{"kind":"Short form","count":"1","length":"Under 60 sec","aspect":"9:16","format":"MP4 1080x1920"}],
    "platforms":"Instagram, TikTok","captions":true,"editor_notes":"Standard edit: cuts, music, captions, color, sound clean-up, b-roll. Footage comes from the client's shared folder."}$j$,
   'price-book edit_only.reel, edit_only.complexity_note (standard = defaults.edit_complexity)'),
  ('Photo', 'retainer', $j${"package":"Monthly plan","arrive_early":15,"dress":"Black or neutral, no logos",
    "deliverables":[{"kind":"Photos","count":"15","aspect":"4:5","format":"JPG, edited"},{"kind":"Raw","format":"All originals, flat in Raw"}],
    "must_shots":"Their top 3 services or menu items, the space, the team at work","gear":["Camera body","24-70 and 85 lenses","Flash","Spare batteries","2 empty cards"],
    "rules":"Back up cards before you leave. Upload Raw the same day.","revisions":2}$j$,
   'price-book packages.plan_starter (15 photos), packages.restaurant_launch (15 photos); Ninety9 rules'),
  ('Video', 'retainer', $j${"package":"Monthly plan","arrive_early":15,"dress":"Black or neutral, no logos",
    "deliverables":[{"kind":"Short form","count":"5","length":"15-60 sec","aspect":"9:16","format":"MP4 1080x1920"},{"kind":"Raw","format":"All clips, flat in Raw"}],
    "platforms":"Instagram, TikTok","must_shots":"Their top 3 services or menu items, the space, the team at work, 3 talking-head takes",
    "gear":["Camera + backup body","Gimbal","2 wireless mics","On-camera light","Tripod","Spare batteries","2 empty cards"],
    "rules":"Back up cards before you leave. Upload Raw the same day.","captions":true,"logo_outro":true,"revisions":2}$j$,
   'price-book packages.plan_starter (5 reels), lawyer_monthly (6 reels), restaurant_monthly (8 reels); Ninety9 rules'),
  ('Photo + Video', 'retainer', $j${"package":"Monthly plan","arrive_early":15,"dress":"Black or neutral, no logos",
    "deliverables":[{"kind":"Short form","count":"5","length":"15-60 sec","aspect":"9:16","format":"MP4 1080x1920"},{"kind":"Photos","count":"15","aspect":"4:5","format":"JPG, edited"},{"kind":"Raw","format":"All originals and clips, flat in Raw"}],
    "platforms":"Instagram, TikTok","must_shots":"Their top 3 services or menu items, the space, the team at work, 3 talking-head takes",
    "gear":["Camera bodies (photo + video)","Gimbal","2 wireless mics","Flash","Spare batteries","4 empty cards"],
    "rules":"Back up cards before you leave. Upload Raw the same day. With 2 crew: lead films, second shoots photos.","captions":true,"logo_outro":true,"revisions":2}$j$,
   'price-book packages.plan_starter (1 shoot, 5 reels, 15 photos); Ninety9 rules'),
  ('Live stream', 'retainer', $j${"package":"Live stream","arrive_early":45,"dress":"Black or neutral, no logos",
    "deliverables":[{"kind":"Long form","count":"1","aspect":"16:9","format":"Stream recording, MP4"}],"platforms":"Their usual channel (YouTube or Facebook Live)",
    "gear":["Laptop with OBS or the encoder","Capture card","Ethernet cable + adapter","Tripod","Power strip","Audio cable from the board"],
    "rules":"Arrive 45 min early to set up and run a test stream. Record locally as a backup. Upload the recording the same day."}$j$,
   'Not in the price book; Ninety9 rules (setup + test stream)'),
  ('Headshots', 'retainer', $j${"package":"Headshots","arrive_early":15,"dress":"Black or neutral, no logos",
    "deliverables":[{"kind":"Photos","aspect":"4:5","format":"JPG, retouched"},{"kind":"Raw","format":"All originals, flat in Raw"}],
    "must_shots":"Shoulders-up and half-body for each person, 2 expressions, match last time's backdrop","gear":["Camera + 85 lens","Backdrop + stands","Key light + softbox","Reflector","Spare batteries","2 empty cards"],
    "rules":"Back up cards before you leave. Upload Raw the same day.","revisions":2}$j$,
   'price-book packages.lawyer_bio (5 headshots), packages.lawyer_starter (10 headshots); Ninety9 rules'),
  ('Edit only', 'retainer', $j${"package":"Monthly plan reel","deliverables":[{"kind":"Short form","count":"1","length":"15-60 sec","aspect":"9:16","format":"MP4 1080x1920"}],
    "platforms":"Instagram, TikTok","captions":true,"logo_outro":true,"revisions":2,"editor_notes":"Standard edit: cuts, music, captions, color, sound clean-up, b-roll. Match the client's last reels."}$j$,
   'price-book edit_only.reel, packages.plan_starter (2 revision rounds as in packages.provider); Ninety9 rules')
on conflict (type, client_kind) do nothing;

-- ---------------------------------------------------------------- applying a template

-- The template for a Type and a client (no client = marketplace).
create or replace function public.brief_template(kind text, client uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select t.id from job_templates t
   where t.type = public.brief_type(kind)
     and t.client_kind = case when client is null then 'marketplace' else public.client_kind(client) end;
$$;

-- A template's body as a brief: due = shoot day + due_days.
create or replace function public.brief_from_template(tpl uuid, d date) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce((select case when (t.body ? 'due_days') and d is not null
                               then (t.body - 'due_days') || jsonb_build_object('due', (d + (t.body->>'due_days')::int)::text)
                               else t.body - 'due_days' end
                     from job_templates t where t.id = tpl), '{}');
$$;

-- Lay a Finalize draft (Sales desk) over a shoot's brief, once.
create or replace function public.brief_take_draft(shoot uuid) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  d job_brief_drafts%rowtype;
  b job_briefs%rowtype;
begin
  select dr.* into d from job_brief_drafts dr
    join sales_finalizations f on f.id = dr.finalization_id
    join shoots s on replace(lower(s.notion_id), '-', '') = replace(lower(f.shoot_notion_id), '-', '')
   where s.id = shoot and dr.applied_at is null
   order by dr.created_at desc limit 1;
  if not found then return false; end if;
  select * into b from job_briefs where shoot_id = shoot for update;
  if not found then return false; end if;
  update job_briefs set body = body || d.body, from_template = false, version = version + 1, edited_at = now()
   where id = b.id;
  if nullif(trim(coalesce(d.contact_name, '')), '') is not null or nullif(trim(coalesce(d.contact_phone, '')), '') is not null then
    insert into job_brief_contacts (brief_id, name, phone) values (b.id, d.contact_name, d.contact_phone)
    on conflict (brief_id) do update set name = excluded.name, phone = excluded.phone;
  end if;
  update job_brief_drafts set applied_at = now(), brief_id = b.id where finalization_id = d.finalization_id;
  return true;
end;
$$;

-- New shoot (Notion sync, Finalize): its template, then a Finalize draft if there is one.
create or replace function public.shoot_brief_new() returns trigger
language plpgsql security definer set search_path = public as $$
declare tpl uuid := public.brief_template(new.kind, new.client_id);
begin
  insert into job_briefs (shoot_id, template_id, body)
  values (new.id, tpl, public.brief_from_template(tpl, new.day))
  on conflict (shoot_id) do nothing;
  if new.notion_id is not null then perform public.brief_take_draft(new.id); end if;
  return null;
end;
$$;

-- Type, client or day changed: a brief still from its template follows (Zuhayr's edits never move).
create or replace function public.shoot_brief_refill() returns trigger
language plpgsql security definer set search_path = public as $$
declare tpl uuid;
begin
  if new.kind is not distinct from old.kind and new.client_id is not distinct from old.client_id and new.day is not distinct from old.day then
    return null;
  end if;
  tpl := public.brief_template(new.kind, new.client_id);
  update job_briefs set template_id = tpl, body = public.brief_from_template(tpl, new.day)
   where shoot_id = new.id and from_template;
  return null;
end;
$$;

-- Client kind changed (sync or Zuhayr on Clients): upcoming briefs still from a template follow.
create or replace function public.client_brief_refill() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.kind is not distinct from old.kind and new.private is not distinct from old.private then return null; end if;
  update job_briefs jb set template_id = x.tpl, body = public.brief_from_template(x.tpl, x.day)
    from (select s.id, s.day, public.brief_template(s.kind, s.client_id) as tpl from shoots s
           where s.client_id = new.id and (s.day is null or s.day >= public.central_today())) x
   where jb.shoot_id = x.id and jb.from_template;
  return null;
end;
$$;

-- A job with no shoot (Inbox / Command ticket): one brief per group. Edits get the Edit only
-- template; design gets a Graphics deliverable.
create or replace function public.ticket_brief_new() returns trigger
language plpgsql security definer set search_path = public as $$
declare tpl uuid;
begin
  if new.shoot_id is not null or new.part not in ('edit', 'design') then return null; end if;
  if new.part = 'edit' then
    tpl := public.brief_template('Edit only', new.client_id);
    insert into job_briefs (group_id, template_id, body) values (new.group_id, tpl, public.brief_from_template(tpl, new.due))
    on conflict (group_id) do nothing;
  else
    insert into job_briefs (group_id, body) values (new.group_id, '{"deliverables":[{"kind":"Graphics"}]}')
    on conflict (group_id) do nothing;
  end if;
  return null;
end;
$$;

-- Finalize's Shoot page id arrives after the draft: apply it if the shoot is already in.
create or replace function public.finalization_brief() returns trigger
language plpgsql security definer set search_path = public as $$
declare sid uuid;
begin
  if new.shoot_notion_id is null or new.shoot_notion_id is not distinct from old.shoot_notion_id then return null; end if;
  select s.id into sid from shoots s where replace(lower(s.notion_id), '-', '') = replace(lower(new.shoot_notion_id), '-', '');
  if sid is not null then perform public.brief_take_draft(sid); end if;
  return null;
end;
$$;

revoke execute on function public.brief_template(text, uuid), public.brief_from_template(uuid, date), public.brief_take_draft(uuid),
  public.shoot_brief_new(), public.shoot_brief_refill(), public.client_brief_refill(), public.ticket_brief_new(),
  public.finalization_brief() from public, anon, authenticated;
grant execute on function public.brief_template(text, uuid), public.brief_from_template(uuid, date), public.brief_take_draft(uuid)
  to service_role;

drop trigger if exists shoots_brief_new on public.shoots;
create trigger shoots_brief_new after insert on public.shoots for each row execute function public.shoot_brief_new();
drop trigger if exists shoots_brief_refill on public.shoots;
create trigger shoots_brief_refill after update of kind, client_id, day on public.shoots
  for each row execute function public.shoot_brief_refill();
drop trigger if exists clients_brief_refill on public.clients;
create trigger clients_brief_refill after update of kind, private on public.clients
  for each row execute function public.client_brief_refill();
drop trigger if exists tickets_brief_new on public.tickets;
create trigger tickets_brief_new after insert on public.tickets for each row execute function public.ticket_brief_new();
drop trigger if exists finalizations_brief on public.sales_finalizations;
create trigger finalizations_brief after update of shoot_notion_id on public.sales_finalizations
  for each row execute function public.finalization_brief();

-- Upcoming shoots and current shootless edit jobs get their template brief now (once).
insert into public.job_briefs (shoot_id, template_id, body)
select s.id, x.tpl, public.brief_from_template(x.tpl, s.day)
  from public.shoots s
  cross join lateral (select public.brief_template(s.kind, s.client_id) as tpl) x
 where s.status in ('scheduled', 'tentative') and (s.day is null or s.day >= public.central_today())
on conflict (shoot_id) do nothing;
insert into public.job_briefs (group_id, template_id, body)
select distinct on (t.group_id) t.group_id, x.tpl,
       case when t.part = 'design' then '{"deliverables":[{"kind":"Graphics"}]}'::jsonb else public.brief_from_template(x.tpl, t.due) end
  from public.tickets t
  cross join lateral (select case when t.part = 'edit' then public.brief_template('Edit only', t.client_id) end as tpl) x
 where t.shoot_id is null and t.part in ('edit', 'design') and t.status in ('open', 'grabbed', 'in_progress')
 order by t.group_id, t.created_at
on conflict (group_id) do nothing;

-- ---------------------------------------------------------------- reads

-- Folder links per deliverable kind for a job: the shoot's folders, or a shootless job's.
create or replace function public.brief_folders(shoot uuid, grp uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select jsonb_strip_nulls(jsonb_build_object('Raw', coalesce(st.raw_url, st.folder_url), 'Photos', st.photos_url, 'Short form', st.short_url,
              'Long form', st.long_url, 'Graphics', st.graphics_url, 'Delivery', st.delivery_url))
       from shoot_storage st where shoot is not null and st.shoot_id = shoot and st.status = 'made'),
    (select jsonb_strip_nulls(jsonb_build_object('Raw', coalesce(js.raw_url, js.folder_url), 'Photos', js.photos_url, 'Short form', js.short_url,
              'Long form', js.long_url, 'Graphics', js.graphics_url, 'Delivery', js.delivery_url))
       from job_storage js join tickets t on t.id = js.ticket_id
      where shoot is null and t.group_id = grp and t.shoot_id is null and js.status = 'made'
      order by js.created_at limit 1),
    '{}');
$$;
revoke execute on function public.brief_folders(uuid, uuid) from public, anon, authenticated;
grant execute on function public.brief_folders(uuid, uuid) to service_role;

-- One brief, shaped for the caller:
--   owner / partner  everything, the contact, template info, who has seen the latest version
--   holder           the brief, folders, "updated since you took it"; the contact only with a
--                    shoot part on it
--   open job         {summary: type, hours, deliverables}: no contact, no client, no address
--   anyone else      null
create or replace function public.job_brief(shoot uuid default null, grp uuid default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  me uuid := public.my_person_id();
  lead boolean := public.is_lead();
  b job_briefs%rowtype;
  s shoots%rowtype;
  tp job_templates%rowtype;
  since timestamptz;
  seen int := 0;
  holder boolean;
  tpl uuid;
  c jsonb;
begin
  if me is null or (shoot is null and grp is null) then return null; end if;
  if shoot is not null then
    select * into s from shoots where id = shoot;
    if not found then return null; end if;
    select * into b from job_briefs where shoot_id = shoot;
  else
    select * into b from job_briefs where group_id = grp;
  end if;
  select min(coalesce(t.assigned_at, t.grabbed_at, t.created_at)) into since from tickets t
   where t.person_id = me and t.status <> 'cancelled'
     and ((shoot is not null and t.shoot_id = shoot) or (shoot is null and t.group_id = grp and t.shoot_id is null));
  holder := since is not null and (shoot is null or s.status <> 'tentative');

  if not lead and not holder then
    if shoot is not null and b.id is not null and s.status <> 'tentative' and public.can_see_shoot(shoot) then
      return jsonb_build_object('summary', jsonb_build_object('type', public.brief_type(s.kind), 'hours', s.est_hours,
        'deliverables', (select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('kind', x->>'kind', 'count', x->>'count',
                                                   'length', x->>'length', 'aspect', x->>'aspect'))), '[]')
                           from jsonb_array_elements(coalesce(b.body->'deliverables', '[]')) x)));
    end if;
    return null;
  end if;

  if b.id is null then
    -- Owner / partner before any brief exists (an old job): the template it would get.
    if not lead then return null; end if;
    tpl := case when shoot is not null then public.brief_template(s.kind, s.client_id) else public.brief_template('Edit only', null) end;
    select * into tp from job_templates where id = tpl;
    return jsonb_build_object('id', null, 'version', 0, 'from_template', true, 'body', public.brief_from_template(tpl, s.day),
      'template', case when tp.id is null then null else jsonb_build_object('type', tp.type, 'client_kind', tp.client_kind) end,
      'contact', null, 'can_contact', true, 'lead', true, 'holder', false, 'updated', false,
      'folders', public.brief_folders(shoot, grp), 'seen', '[]'::jsonb,
      'shoot', case when shoot is null then null else jsonb_build_object('kind', s.kind, 'day', s.day, 'start_time', s.start_time,
        'end_time', s.end_time, 'call_time', s.call_time, 'place', s.place, 'parking', s.parking, 'est_hours', s.est_hours) end);
  end if;

  select coalesce(x.seen_version, 0) into seen from job_brief_seen x where x.brief_id = b.id and x.person_id = me;
  if lead or (shoot is not null and public.on_shoot_crew(shoot, me) and s.status <> 'tentative') then
    select jsonb_build_object('name', ct.name, 'phone', ct.phone) into c from job_brief_contacts ct where ct.brief_id = b.id;
  end if;
  select * into tp from job_templates where id = b.template_id;

  return jsonb_build_object(
    'id', b.id, 'version', b.version, 'from_template', b.from_template, 'edited_at', b.edited_at, 'body', b.body,
    'template', case when tp.id is null then null else jsonb_build_object('type', tp.type, 'client_kind', tp.client_kind) end,
    'contact', c,
    'can_contact', lead or (shoot is not null and public.on_shoot_crew(shoot, me)),
    'lead', lead, 'holder', holder,
    'updated', holder and not lead and b.edited_at is not null and b.edited_at > since and coalesce(seen, 0) < b.version,
    'folders', public.brief_folders(shoot, grp),
    'shoot', case when shoot is null then null else jsonb_build_object('kind', s.kind, 'day', s.day, 'start_time', s.start_time,
      'end_time', s.end_time, 'call_time', s.call_time, 'place', s.place, 'parking', s.parking, 'est_hours', s.est_hours) end,
    -- Owner / partner: who holds it and whether they've opened the latest version.
    'seen', case when not lead then '[]'::jsonb else coalesce((
      select jsonb_agg(jsonb_build_object('person_id', p.id, 'name', split_part(p.name, ' ', 1),
               'seen', coalesce(x.seen_version, 0) >= b.version, 'part', y.parts) order by p.name)
        from (select t.person_id, string_agg(distinct t.part, ', ') as parts from tickets t
               where t.person_id is not null and t.status <> 'cancelled'
                 and ((b.shoot_id is not null and t.shoot_id = b.shoot_id) or (b.group_id is not null and t.group_id = b.group_id and t.shoot_id is null))
               group by t.person_id) y
        join people p on p.id = y.person_id
        left join job_brief_seen x on x.brief_id = b.id and x.person_id = p.id), '[]') end);
end;
$$;

-- Briefs for ticket cards (Jobs → To shoot / To edit): only tickets the caller holds (owner /
-- partner: any). No contact here.
create or replace function public.ticket_briefs(ids uuid[])
returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('ticket_id', t.id, 'brief_id', jb.id, 'version', jb.version, 'body', jb.body,
           'folders', public.brief_folders(t.shoot_id, case when t.shoot_id is null then t.group_id end),
           'updated', t.person_id = public.my_person_id() and not public.is_lead() and jb.edited_at is not null
                      and jb.edited_at > coalesce(t.assigned_at, t.grabbed_at, t.created_at)
                      and coalesce((select x.seen_version from job_brief_seen x where x.brief_id = jb.id and x.person_id = t.person_id), 0) < jb.version)), '[]')
    from tickets t
    join job_briefs jb on (t.shoot_id is not null and jb.shoot_id = t.shoot_id) or (t.shoot_id is null and jb.group_id = t.group_id)
    left join shoots s on s.id = t.shoot_id
   where public.my_person_id() is not null and t.id = any (coalesce(ids, '{}')) and t.status <> 'cancelled'
     and (public.is_lead() or (t.person_id = public.my_person_id() and coalesce(s.status, '') <> 'tentative'))
   limit 200;
$$;

-- Shoots in the next `hours` (default 72) whose brief is missing the contact, the address or
-- the deliverables. Owner and the service role only (Needs you; agents). Edit only shoots need
-- deliverables only.
create or replace function public.briefs_missing(hours int default 72)
returns table (shoot_id uuid, title text, day date, start_time text, missing text[])
language plpgsql stable security definer set search_path = public as $$
begin
  if not (public.is_owner() or coalesce(auth.jwt()->>'role', '') = 'service_role') then return; end if;
  return query
  select s.id, s.title, s.day, s.start_time,
         array_remove(array[
           case when public.brief_type(s.kind) is distinct from 'Edit only' and not exists (
                  select 1 from job_brief_contacts ct where ct.brief_id = jb.id
                     and (nullif(trim(coalesce(ct.name, '')), '') is not null or nullif(trim(coalesce(ct.phone, '')), '') is not null))
                then 'contact' end,
           case when public.brief_type(s.kind) is distinct from 'Edit only'
                     and nullif(trim(coalesce(jb.body->>'address', s.place, '')), '') is null then 'address' end,
           case when jsonb_array_length(coalesce(jb.body->'deliverables', '[]')) = 0 then 'deliverables' end], null)
    from shoots s
    left join job_briefs jb on jb.shoot_id = s.id
   where s.status = 'scheduled' and s.day is not null
     and public.shoot_start_at(s.day, s.start_time) between now() and now() + make_interval(hours => greatest(1, least(coalesce(briefs_missing.hours, 72), 336)))
     and (jb.id is null
          or (public.brief_type(s.kind) is distinct from 'Edit only' and not exists (
                select 1 from job_brief_contacts ct where ct.brief_id = jb.id
                   and (nullif(trim(coalesce(ct.name, '')), '') is not null or nullif(trim(coalesce(ct.phone, '')), '') is not null)))
          or (public.brief_type(s.kind) is distinct from 'Edit only' and nullif(trim(coalesce(jb.body->>'address', s.place, '')), '') is null)
          or jsonb_array_length(coalesce(jb.body->'deliverables', '[]')) = 0)
   order by public.shoot_start_at(s.day, s.start_time)
   limit 50;
end;
$$;

-- Home extras (one call):
--   owner  {missing: [{shoot_id, title, day, start_time, missing}]} (briefs_missing, 72 h)
--   others {dayof: my next shoot today or tomorrow with its brief, contact if allowed and
--           updated; updated: briefs changed since I took the job that I haven't opened}
create or replace function public.home_briefs()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  me uuid := public.my_person_id();
  nx uuid;
  dayof jsonb;
begin
  if me is null then return null; end if;
  if public.is_owner() then
    return jsonb_build_object('missing', coalesce((select jsonb_agg(to_jsonb(m)) from public.briefs_missing(72) m), '[]'));
  end if;
  select s.id into nx from tickets t join shoots s on s.id = t.shoot_id
   where t.person_id = me and t.part = 'shoot' and t.status in ('grabbed', 'in_progress') and s.status = 'scheduled'
     and s.day between public.central_today() and public.central_today() + 1
   order by s.day, public.shoot_start_at(s.day, s.start_time) limit 1;
  if nx is not null then dayof := public.job_brief(nx, null); end if;
  return jsonb_build_object(
    'dayof', case when dayof is null or dayof->>'id' is null then null
                  else jsonb_build_object('shoot_id', nx, 'brief_id', dayof->>'id', 'body', dayof->'body', 'contact', dayof->'contact',
                                          'updated', dayof->'updated', 'shoot', dayof->'shoot') end,
    'updated', coalesce((
      select jsonb_agg(distinct jsonb_build_object('brief_id', jb.id, 'shoot_id', jb.shoot_id,
               'title', coalesce(public.public_title(s.title, public.shoot_is_private(s.id), s.kind), t.title)))
        from tickets t
        join job_briefs jb on (t.shoot_id is not null and jb.shoot_id = t.shoot_id) or (t.shoot_id is null and jb.group_id = t.group_id)
        left join shoots s on s.id = t.shoot_id
        left join job_brief_seen x on x.brief_id = jb.id and x.person_id = me
       where t.person_id = me and t.status in ('grabbed', 'in_progress') and coalesce(s.status, '') <> 'tentative'
         and jb.edited_at is not null and jb.edited_at > coalesce(t.assigned_at, t.grabbed_at, t.created_at)
         and coalesce(x.seen_version, 0) < jb.version), '[]'));
end;
$$;

-- ---------------------------------------------------------------- writes

-- Zuhayr saves a brief (shoot or shootless job). Cleans the body, sets the contact (empty
-- clears it) and, for shoots, the call time (when given). Crew holding the job get one
-- "Brief updated" notification; while that one is unread, more saves don't send another.
create or replace function public.save_job_brief(shoot uuid default null, grp uuid default null, body jsonb default '{}',
                                                 contact_name text default null, contact_phone text default null,
                                                 call_time text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  me uuid := public.my_person_id();
  clean jsonb := public.brief_clean(body) - 'due_days';
  s shoots%rowtype;
  b job_briefs%rowtype;
  title text;
  p uuid;
  sn job_brief_seen%rowtype;
  told int := 0;
  cn text := nullif(left(trim(coalesce(contact_name, '')), 80), '');
  cp text := nullif(left(trim(coalesce(contact_phone, '')), 40), '');
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  if num_nonnulls(shoot, grp) <> 1 then raise exception 'BAD_JOB' using errcode = 'P0001'; end if;
  if shoot is not null then
    select * into s from shoots where id = shoot;
    if not found then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
    insert into job_briefs (shoot_id, template_id) values (shoot, public.brief_template(s.kind, s.client_id)) on conflict (shoot_id) do nothing;
    select * into b from job_briefs where shoot_id = shoot for update;
    title := public.public_title(s.title, public.shoot_is_private(s.id), s.kind);
    if save_job_brief.call_time is not null and nullif(trim(save_job_brief.call_time), '') is distinct from s.call_time then
      update shoots set call_time = nullif(left(trim(save_job_brief.call_time), 20), '') where id = shoot;
    end if;
  else
    if not exists (select 1 from tickets t where t.group_id = grp and t.shoot_id is null) then
      raise exception 'NOT_FOUND' using errcode = 'P0001';
    end if;
    insert into job_briefs (group_id) values (grp) on conflict (group_id) do nothing;
    select * into b from job_briefs where group_id = grp for update;
    select t.title into title from tickets t where t.group_id = grp and t.shoot_id is null order by t.created_at limit 1;
  end if;

  update job_briefs set body = clean, from_template = false, version = version + 1, edited_at = now(), edited_by = me
   where id = b.id returning * into b;
  if cn is null and cp is null then
    delete from job_brief_contacts where brief_id = b.id;
  else
    insert into job_brief_contacts (brief_id, name, phone) values (b.id, cn, cp)
    on conflict (brief_id) do update set name = excluded.name, phone = excluded.phone;
  end if;

  for p in select distinct t.person_id from tickets t
            where t.person_id is not null and t.person_id <> me and t.status in ('grabbed', 'in_progress')
              and ((shoot is not null and t.shoot_id = shoot and s.status <> 'tentative') or (shoot is null and t.group_id = grp and t.shoot_id is null))
  loop
    select * into sn from job_brief_seen where brief_id = b.id and person_id = p;
    -- Unread notice already out (told about a version they haven't opened): no second one.
    continue when found and sn.notified_version > sn.seen_version;
    perform public.notify(p, 'shoot', 'Brief updated', coalesce(title, 'A job you have') || ': open it to see what changed.',
                          case when shoot is not null then '?tab=shoots' else '?tab=jobs' end, 'brief:' || b.id);
    insert into job_brief_seen (brief_id, person_id, notified_version, notified_at) values (b.id, p, b.version, now())
    on conflict (brief_id, person_id) do update set notified_version = excluded.notified_version, notified_at = excluded.notified_at;
    told := told + 1;
  end loop;
  return jsonb_build_object('id', b.id, 'version', b.version, 'told', told);
end;
$$;

-- The holder opened the brief: the badge goes, and its notification is read.
create or replace function public.brief_seen(brief uuid)
returns int
language plpgsql security definer set search_path = public as $$
declare
  me uuid := public.my_person_id();
  v int;
begin
  if me is null then raise exception 'NOT_ALLOWED' using errcode = '42501'; end if;
  if not public.holds_brief(brief) then
    if public.is_lead() then return 0; end if;
    raise exception 'NOT_YOURS' using errcode = 'P0001';
  end if;
  select version into v from job_briefs where id = brief;
  insert into job_brief_seen (brief_id, person_id, seen_version, seen_at) values (brief, me, v, now())
  on conflict (brief_id, person_id) do update set seen_version = greatest(job_brief_seen.seen_version, excluded.seen_version), seen_at = now();
  update notifications set read_at = now() where person_id = me and ref = 'brief:' || brief and read_at is null;
  return v;
end;
$$;

-- "Copy from last shoot for this client" (retainers repeat): the newest brief Zuhayr saved for
-- the same client, without its due date. Returns null when there is none. Nothing is saved.
create or replace function public.copy_last_brief(shoot uuid default null, grp uuid default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  cl uuid;
  r record;
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  if shoot is not null then select client_id into cl from shoots where id = shoot;
  else select client_id into cl from tickets where group_id = grp and shoot_id is null order by created_at limit 1; end if;
  if cl is null then return null; end if;
  select jb.id, jb.body, coalesce(s.title, t.title) as title, coalesce(s.day, t.due) as day, ct.name, ct.phone into r
    from job_briefs jb
    left join shoots s on s.id = jb.shoot_id
    left join lateral (select x.title, x.due, x.client_id from tickets x where jb.group_id is not null and x.group_id = jb.group_id
                         and x.shoot_id is null order by x.created_at limit 1) t on true
    left join job_brief_contacts ct on ct.brief_id = jb.id
   where not jb.from_template and coalesce(s.client_id, t.client_id) = cl
     and not (shoot is not null and jb.shoot_id = shoot) and not (grp is not null and jb.group_id = grp)
   order by jb.edited_at desc nulls last limit 1;
  if not found then return null; end if;
  return jsonb_build_object('body', r.body - 'due', 'contact_name', r.name, 'contact_phone', r.phone, 'title', r.title, 'day', r.day);
end;
$$;

-- Zuhayr edits a template (Job templates). Briefs already made keep their copy.
create or replace function public.save_job_template(tpl uuid, body jsonb)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  update job_templates set body = public.brief_clean(save_job_template.body), updated_by = public.my_person_id() where id = tpl;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
end;
$$;

-- The brief typed in the Finalize sheet. Lands on the shoot's brief when the Notion Shoot syncs in
-- (or now, if it already has).
create or replace function public.save_finalize_brief(fin uuid, body jsonb, contact_name text default null, contact_phone text default null)
returns boolean
language plpgsql security definer set search_path = public as $$
declare sid uuid;
begin
  if not public.is_owner() then raise exception 'OWNER_ONLY' using errcode = '42501'; end if;
  if not exists (select 1 from sales_finalizations where id = fin) then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
  insert into job_brief_drafts (finalization_id, body, contact_name, contact_phone)
  values (fin, public.brief_clean(save_finalize_brief.body) - 'due_days',
          nullif(left(trim(coalesce(contact_name, '')), 80), ''), nullif(left(trim(coalesce(contact_phone, '')), 40), ''))
  on conflict (finalization_id) do update set body = excluded.body, contact_name = excluded.contact_name,
    contact_phone = excluded.contact_phone, applied_at = null;
  select s.id into sid from sales_finalizations f join shoots s on replace(lower(s.notion_id), '-', '') = replace(lower(f.shoot_notion_id), '-', '')
   where f.id = fin;
  if sid is not null then return public.brief_take_draft(sid); end if;
  return false;
end;
$$;

revoke execute on function public.job_brief(uuid, uuid), public.ticket_briefs(uuid[]), public.briefs_missing(int), public.home_briefs(),
  public.save_job_brief(uuid, uuid, jsonb, text, text, text), public.brief_seen(uuid), public.copy_last_brief(uuid, uuid),
  public.save_job_template(uuid, jsonb), public.save_finalize_brief(uuid, jsonb, text, text) from public, anon;
grant execute on function public.job_brief(uuid, uuid), public.ticket_briefs(uuid[]), public.briefs_missing(int), public.home_briefs(),
  public.save_job_brief(uuid, uuid, jsonb, text, text, text), public.brief_seen(uuid), public.copy_last_brief(uuid, uuid),
  public.save_job_template(uuid, jsonb), public.save_finalize_brief(uuid, jsonb, text, text) to authenticated, service_role;

-- ---------------------------------------------------------------- module

insert into public.modules (key, label, enabled, roles, sort, config)
values ('jobtemplates', 'Job templates', true, '{owner}', 97, '{"group":"Office","built":"0048"}')
on conflict (key) do nothing;
