-- 0004_migration_log.sql — remembers which migration files have been applied.
-- scripts/apply-migrations.mjs (run by .github/workflows/migrate.yml) reads and writes it.
-- Internal bookkeeping only: RLS on with no policies, and no access for app users.
-- Safe to run twice.

create table if not exists public._crewhub_migrations (
  name       text primary key,
  applied_at timestamptz not null default now()
);

alter table public._crewhub_migrations enable row level security;
revoke all on public._crewhub_migrations from anon, authenticated;

-- 0001–0003 were applied by hand in the SQL editor on 2026-12-10 (staging and prod).
insert into public._crewhub_migrations (name) values
  ('0001_core.sql'), ('0002_seed_owner.sql'), ('0003_grants.sql'), ('0004_migration_log.sql')
on conflict (name) do nothing;
