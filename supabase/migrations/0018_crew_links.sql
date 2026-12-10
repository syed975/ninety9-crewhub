-- 0018_crew_links.sql — one person, one ID across CrewHub, the brain and Notion.
--
--   * people.brain_key: the `person` value of this person's row in the brain's
--     .tools/crew.json (e.g. 'Julian'). Unique (case-insensitive) when set.
--   * people.notion_aliases: every Notion Shoots crew tag that means this person
--     (e.g. {Juvsionz,Julian}). matchCrew() in _shared/mapping.ts checks these.
--   * people.role_note: what they mostly do ("Thumbtack + retainer shoots").
--   * people.level: "Learning", "Solid", "Can lead a shoot".
--   * Seeds the crew.json values (as of 12/09) into matching rows, only where the column is
--     still empty, so it never overwrites what Zuhayr has typed on People.
--     Pay rates are NOT imported: money is set by Zuhayr in CrewHub only.
--
-- No money in these columns. No new tables. people RLS is unchanged (0001): owner writes,
-- partner reads all rows, crew read only their own row. Table grants (0003) cover new columns.
-- Safe to run twice. Run on staging first; supabase/tests/rls.sql must print RLS OK.

alter table public.people add column if not exists brain_key      text;
alter table public.people add column if not exists notion_aliases text[] not null default '{}';
alter table public.people add column if not exists role_note      text;
alter table public.people add column if not exists level          text;

create unique index if not exists people_brain_key_key
  on public.people (lower(brain_key)) where brain_key is not null;

do $$
begin
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.people'::regclass and conname = 'people_brain_key_not_blank') then
    alter table public.people add constraint people_brain_key_not_blank
      check (brain_key is null or length(trim(brain_key)) > 0);
  end if;
end $$;

comment on column public.people.brain_key is 'The person value of this row in the brain .tools/crew.json.';
comment on column public.people.notion_aliases is 'Notion Shoots crew tags that mean this person (matched case-insensitively).';

-- ---------------------------------------------------------------- seed from crew.json

-- One row per brain person. Matches a people row by full name or first name; exact name
-- wins, then the oldest row. Each column is filled only if it's empty.
-- Zuhayr's crew.json skills say "Owner", which isn't a skill, so his skills are left alone.
with crew (brain_key, color, aliases, role_note, skills, level) as (
  values
    ('Zuhayr',   '#b46cff', array['Syed', 'Zuhayr'],      'Owner, shooter, editor',         array[]::text[],                                            'Owner'),
    ('Huzaifa',  '#3da9ff', array['Huzaifa'],             'ICF + MAS videos, editing',      array['Video', 'Photo', 'Editing', 'Design'],               'Can lead a shoot'),
    ('Ebrahim',  '#ff9f43', array['Ebrahim', 'Ibrahim'],  'Elevation events',               array['Video', 'Photo'],                                    'Learning'),
    ('Julian',   '#2ee6a6', array['Juvsionz', 'Julian'],  'Thumbtack + retainer shoots',    array['Video', 'Photo', 'Editing', 'Social media', 'Design'], 'Solid'),
    ('Afan',     '#ffd23f', array['Afan'],                'Full-time editor, all clients',  array['Editing'],                                           'Solid'),
    ('Abdullah', '#ff6ad5', array['Abdullah'],            'Elevation events',               array['Video', 'Photo'],                                    'Learning'),
    ('Hayyan',   '#ff4d4d', array['Hayyan'],              'Crew',                           array['Video', 'Photo', 'Editing'],                         'Can lead a shoot')
),
pick as (
  select distinct on (c.brain_key) c.*, p.id as person_id
    from crew c
    join public.people p
      on lower(p.name) = lower(c.brain_key) or lower(split_part(p.name, ' ', 1)) = lower(c.brain_key)
   order by c.brain_key, (lower(p.name) = lower(c.brain_key)) desc, p.active desc, p.created_at
)
update public.people p
   set brain_key = case
         when p.brain_key is null
          and not exists (select 1 from public.people o where lower(o.brain_key) = lower(k.brain_key))
         then k.brain_key else p.brain_key end,
       color          = coalesce(p.color, k.color),
       notion_aliases = case when cardinality(p.notion_aliases) = 0 then k.aliases else p.notion_aliases end,
       role_note      = coalesce(p.role_note, k.role_note),
       skills         = case when cardinality(p.skills) = 0 then k.skills else p.skills end,
       level          = coalesce(p.level, k.level)
  from pick k
 where p.id = k.person_id;
