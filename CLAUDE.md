# Rules for build runs in this repo

- Plan, progress and decisions live in the brain repo (syed975/ninety9-brain): `Systems/CrewHub App/Plan.md` and `Progress.md`. Log every session there.
- No secrets in this repo, ever. Only `.env.example` with blank values. Keys live in Netlify / Supabase settings.
- RLS on every table. Every new table gets explicit policies in the same migration.
- Money (pay rates, pay status, client prices) is owner-only. Partner only via `settings.partner_money`. Crew never.
- `supabase/tests/rls.sql` must print `RLS OK` on staging before any migration goes to production. Add a check there for every new money or private table.
- Migrations are numbered (`0003_...sql`), safe to run twice, run on staging first.
- Migrations are applied by `.github/workflows/migrate.yml` on merge to `main`, never by hand except emergencies (`scripts/apply-migrations.mjs`).
- `scripts/test.sh` (typecheck + build) must pass before every push.
- Plain copy. No taglines, no marketing lines, no AI-sounding text. Internal name is Zuhayr.
- Test on branches (free preview deploys). Merge to `main` in batches; each live deploy costs Netlify credits shared with the main website.
- Never touch the main website's Netlify site (01a51701-a6d0-4941-b04e-225c8b5b7742).
- Keep code small and commented where it isn't obvious. Huzaifa reviews it.
