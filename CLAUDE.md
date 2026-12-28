# Rules for build runs in this repo

- Plan, progress and decisions live in the brain repo (syed975/ninety9-brain): `Systems/CrewHub App/Plan.md` and `Progress.md`. Log every session there.
- No secrets in this repo, ever. Only `.env.example` with blank values. Keys live in Netlify / Supabase settings.
- RLS on every table. Every new table gets explicit policies in the same migration.
- Money (pay rates, pay status, client prices) is owner-only. Partner only via `settings.partner_money`. Crew never.
- `supabase/tests/rls.sql` must print `RLS OK` on staging before any migration goes to production (`staging.yml` checks it on every push to `next`). Add a check there for every new money or private table.
- Migrations are numbered (`0003_...sql`), safe to run twice, run on staging first.
- Migrations reach staging through `.github/workflows/staging.yml` (push or PR to `next`) and production through `migrate.yml` on merge to `main`. Never by hand except emergencies (`scripts/apply-migrations.mjs`).
- `scripts/test.sh` (typecheck + build) must pass before every push.
- Plain copy. No taglines, no marketing lines, no AI-sounding text. Internal name is Zuhayr.
- Work goes to `next`: `staging.yml` (migrations, RLS, API smoke, seed, Playwright E2E × 3) and `preview.yml` (staging previews) are free. `staging` must be green before anything goes to `main`.
- Production is never automatic: `deploy.yml` runs only by hand with confirm `deploy-crewhub` (15 Netlify credits, shared with the main website). Batch releases.
- E2E data on staging is fake (`scripts/seed-staging.mjs`, `@example.test` only). Never seed or test against production.
- Never touch the main website's Netlify site (01a51701-a6d0-4941-b04e-225c8b5b7742).
- Keep code small and commented where it isn't obvious. Huzaifa reviews it.
