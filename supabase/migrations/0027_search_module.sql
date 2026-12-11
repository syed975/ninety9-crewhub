-- 0027_search_module.sql — registry row for the Search tab (src/screens/search.ts).
-- Search has no table of its own: it reads through the same RLS-scoped helpers as
-- the other tabs, so it only finds what the signed-in person can already see.
-- This row just lets Zuhayr switch it off or change who sees it in Settings.
-- on conflict do nothing: re-running never undoes a toggle. Safe to run twice.
insert into public.modules (key, label, enabled, roles, sort, config) values
  ('search', 'Search', true, '{owner,partner,crew}', 97, '{"group":"You"}')
on conflict (key) do nothing;
