-- 0015_slack_posting_rule.sql — the #tickets posting rule (Zuhayr, 12/10).
--
--   * shoots.notion_crew: the Crew names exactly as typed in Notion. Any name means the
--     shoot is crewed, even before that person has a CrewHub login (crew_ids only holds
--     the names we could match to people). NULL = not synced since this column existed;
--     the sync treats NULL as "don't post" until it has re-read the page.
--   * Names only, no money. shoots RLS is unchanged (0005/0009): crew never see Tentative
--     shoots; nobody but the service role writes shoots.
--
-- No new tables. Safe to run twice.

alter table public.shoots add column if not exists notion_crew text[];

comment on column public.shoots.notion_crew is
  'Crew names from the Notion Shoot page. Non-empty = crewed (not posted to #tickets). NULL = not synced yet.';
