-- 0010_modules.sql — the modules registry: which tabs exist, who sees them, in what order.
--
-- The app's tab bar is built from this table (src/screens/shell.ts + src/modules/index.ts).
-- Zuhayr turns modules on/off and picks which roles see each one in Settings.
--
-- IMPORTANT: these toggles are UI only. They decide which tabs show, NOT what data anyone
-- can read. Money and private data stay protected by row-level security on their own
-- tables no matter what is switched on here.
--
-- Adding a module = one screen file + one line in src/modules/index.ts + one row here
-- (scripts/new-module.sh does all three). Safe to run twice.

create table if not exists public.modules (
  key        text primary key check (key ~ '^[a-z][a-z0-9_]*$'),
  label      text not null check (length(trim(label)) > 0),
  enabled    boolean not null default true,
  roles      text[] not null default '{owner,partner,crew}' check (roles <@ array['owner', 'partner', 'crew']),
  sort       int not null default 100,
  config     jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Every current tab, plus future modules switched off until they're built.
-- on conflict do nothing: re-running never undoes Zuhayr's toggles.
insert into public.modules (key, label, enabled, roles, sort, config) values
  ('dash',     'Command',        true,  '{owner}',               5,   '{}'),
  ('creative', 'Creative',       true,  '{owner,partner}',       6,   '{}'),
  ('crewhub',  'Crew hub',       true,  '{owner}',               7,   '{}'),
  ('hub',      'Hub',            true,  '{owner,partner,crew}',  10,  '{}'),
  ('shoots',   'Shoots',         true,  '{owner,partner,crew}',  20,  '{}'),
  ('avail',    'Availability',   true,  '{owner,partner,crew}',  30,  '{}'),
  ('edits',    'Edits',          true,  '{owner,partner,crew}',  40,  '{}'),
  ('deliv',    'Deliveries',     true,  '{owner,partner,crew}',  50,  '{}'),
  ('hours',    'Hours',          true,  '{owner,partner,crew}',  60,  '{}'),
  ('people',   'People',         true,  '{owner}',               70,  '{}'),
  ('pay',      'Pay',            true,  '{owner,partner}',       80,  '{"partner_needs":"partner_money"}'),
  ('log',      'Log',            true,  '{owner}',               90,  '{}'),
  ('settings', 'Settings',       true,  '{owner}',               95,  '{}'),
  ('me',       'Me',             true,  '{owner,partner,crew}',  100, '{}'),
  ('sales',    'Sales',          false, '{owner}',               200, '{"note":"Deal board and pipeline. Lives in the Command Center for now."}'),
  ('quote',    'Quotes',         false, '{owner,partner}',       210, '{"price_book":"Pricing/price-book.json"}'),
  ('booking',  'Booking intake', false, '{owner}',               220, '{"note":"Notion Booking Intake form to Shoots to tickets."}'),
  ('brain',    'Brain',          false, '{owner}',               230, '{"note":"Read-only views of the brain repo."}')
on conflict (key) do nothing;

drop trigger if exists touch_modules on public.modules;
create trigger touch_modules before update on public.modules
  for each row execute function public.touch_updated_at();
drop trigger if exists audit_modules on public.modules;
create trigger audit_modules after insert or update or delete on public.modules
  for each row execute function public.audit_row();

alter table public.modules enable row level security;
revoke all on public.modules from anon;

-- Everyone signed in reads the registry (the app needs it to draw tabs). Only the owner changes it.
drop policy if exists modules_member_read on public.modules;
create policy modules_member_read on public.modules for select to authenticated
  using (public.my_person_id() is not null);
drop policy if exists modules_owner_all on public.modules;
create policy modules_owner_all on public.modules for all to authenticated
  using (public.is_owner()) with check (public.is_owner());

grant select, insert, update, delete on public.modules to authenticated;
grant all on public.modules to service_role;
