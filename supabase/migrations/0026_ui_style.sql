-- 0026_ui_style.sql — the app's look (style + color), saved per person.
--
--   * profiles.ui_style / ui_color: the style and color each person picked on Me. Written by
--     that person only (the existing profiles_self_all policy: person_id = my_person_id()).
--     The owner can write any row (profiles_owner_all). Not private and not money.
--   * settings.ui_style / ui_color: the team default for people who haven't picked one.
--     Owner writes (settings_owner_update). Crew can't read settings, so they read the
--     default through team_style() (style and color only, signed-in people only).
--
-- Values are short ids like 'tokyo' / 'purple' (the list lives in src/lib/theme.ts); the
-- check only keeps them short and plain so nothing odd ends up in a class name.
-- No new tables. Safe to run twice. Run on staging first; rls.sql must print RLS OK.

alter table public.profiles add column if not exists ui_style text;
alter table public.profiles add column if not exists ui_color text;
alter table public.settings add column if not exists ui_style text;
alter table public.settings add column if not exists ui_color text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'profiles_ui_style_ok') then
    alter table public.profiles add constraint profiles_ui_style_ok
      check (ui_style is null or ui_style ~ '^[a-z0-9]{1,24}$');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'profiles_ui_color_ok') then
    alter table public.profiles add constraint profiles_ui_color_ok
      check (ui_color is null or ui_color ~ '^[a-z0-9]{1,24}$');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'settings_ui_style_ok') then
    alter table public.settings add constraint settings_ui_style_ok
      check (ui_style is null or ui_style ~ '^[a-z0-9]{1,24}$');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'settings_ui_color_ok') then
    alter table public.settings add constraint settings_ui_color_ok
      check (ui_color is null or ui_color ~ '^[a-z0-9]{1,24}$');
  end if;
end $$;

-- Team default look, for anyone linked to a person. Nothing for logins that aren't linked.
create or replace function public.team_style()
returns table (ui_style text, ui_color text)
language sql stable security definer set search_path = public as $$
  select s.ui_style, s.ui_color
    from settings s
   where s.id = 1 and public.my_person_id() is not null;
$$;
revoke execute on function public.team_style() from public, anon;
grant execute on function public.team_style() to authenticated, service_role;
