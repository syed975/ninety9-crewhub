-- 0019_nav_primary.sql — bottom bar slots and groups for the app's navigation.
--
-- On phones the app shows 4 tabs + More in a bottom bar; on laptops a sidebar with groups.
-- Each module row gets two config keys:
--   config.primary = {"<role>": slot}  slot 1-4 in that role's bottom bar. Roles: owner,
--                    partner, crew, and "editor" (crew who only edit or design).
--   config.group   = "Work" | "Team" | "Admin" | "You"   where it sits in More and the sidebar.
-- src/modules/index.ts has the same values as defaults, used when a row has no key.
--
-- UI only, like the rest of this table (0010): no data access changes. Writes stay owner-only
-- (modules_owner_all). Safe to run twice: a key is only added when the row doesn't have it,
-- so a slot Zuhayr changes later is never overwritten.

update public.modules m set config = m.config || jsonb_build_object('primary', v.slots)
from (values
  ('dash',     '{"owner":1}'::jsonb),
  ('creative', '{"partner":1}'),
  ('crewhub',  '{"owner":2}'),
  ('hub',      '{"partner":2,"crew":1,"editor":2}'),
  ('shoots',   '{"owner":3,"partner":3,"crew":2}'),
  ('avail',    '{}'),
  ('edits',    '{"partner":4,"crew":3,"editor":1}'),
  ('deliv',    '{"editor":3}'),
  ('hours',    '{"crew":4,"editor":4}'),
  ('people',   '{}'),
  ('pay',      '{"owner":4}'),
  ('log',      '{}'),
  ('settings', '{}'),
  ('me',       '{}')
) as v(key, slots)
where m.key = v.key and not (m.config ? 'primary');

update public.modules m set config = m.config || jsonb_build_object('group', v.grp)
from (values
  ('dash', 'Admin'), ('creative', 'Work'), ('crewhub', 'Team'), ('hub', 'Work'), ('shoots', 'Work'),
  ('avail', 'Team'), ('edits', 'Work'), ('deliv', 'Work'), ('hours', 'Team'), ('people', 'Team'),
  ('pay', 'Admin'), ('log', 'Admin'), ('settings', 'Admin'), ('me', 'You'),
  ('sales', 'Admin'), ('quote', 'Work'), ('booking', 'Admin'), ('brain', 'Admin')
) as v(key, grp)
where m.key = v.key and not (m.config ? 'group');
