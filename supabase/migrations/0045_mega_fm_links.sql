-- 0045_mega_fm_links.sql — F28: MEGA links can be in-MEGA folder addresses.
--
-- The sorter now saves https://mega.nz/fm/<handle> (the folder's place in MEGA) instead of a
-- public export link. Only the owner of a shared folder can export links (the helper account
-- got EACCESS), and export links are view-only, so crew couldn't upload through them anyway.
-- An /fm/ link opens the folder in the person's own MEGA, where the Ninety9 Crew share lets
-- them upload. Old /folder/ links stay valid.
--
-- Replaces every check on shoot_storage / job_storage that only allowed mega.nz/folder/.
-- No new tables, no access change. Safe to run twice.

do $$
declare c record; t text; col text;
begin
  for c in
    select conrelid::regclass::text as tbl, conname
      from pg_constraint
     where contype = 'c'
       and conrelid in ('public.shoot_storage'::regclass, 'public.job_storage'::regclass)
       and pg_get_constraintdef(oid) like '%mega\\.nz/folder/%'
  loop
    execute format('alter table %s drop constraint if exists %I', c.tbl, c.conname);
  end loop;

  foreach t in array array['shoot_storage', 'job_storage'] loop
    foreach col in array array['folder_url', 'edits_url', 'final_url', 'raw_url', 'delivery_url',
                               'photos_url', 'short_url', 'long_url', 'graphics_url'] loop
      if exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = t and column_name = col) then
        execute format('alter table public.%I drop constraint if exists %I', t, t || '_' || col || '_mega');
        execute format('alter table public.%I add constraint %I check (%I is null or %I ~ %L)',
                       t, t || '_' || col || '_mega', col, col,
                       '^https://mega\.nz/(folder|fm)/[^[:space:]]+$');
      end if;
    end loop;
  end loop;
end;
$$;
