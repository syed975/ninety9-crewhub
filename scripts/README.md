# scripts

| Script | What it does |
|---|---|
| `seed.sh` | Prints every migration in order, to paste into a fresh Supabase project's SQL editor. |
| `add-crew.sh "Name" email [crew\|partner] [Skills]` | Prints the SQL to invite one person. |
| `test.sh` | Typecheck + build. Run before every push. |
| `test-rls-local.sh` | Applies every migration twice to a throwaway local Postgres (Supabase bits faked by `supabase/tests/local/stubs.sql`), runs `supabase/tests/rls.sql`, checks for `RLS OK`. No keys. |
| `perf-home.sh` | Owner Home speed check: throwaway local Postgres with every migration, the prod-like day and a heavy year of data (`supabase/tests/local/heavy.sql`), then times each Home / Office call as the owner (and Home as crew and partner). Fails over `LIMIT_MS` (default 1000). `SCALE=5` loads the heavy data 5 times. No keys. |
| `api-smoke.mjs [--project staging] [--list]` | Runs every `.from().select()` and `.rpc()` in `src/` and `supabase/functions/` through PostgREST on staging (GET, `limit=1`, read-only). Fails on ambiguous embeds, missing relationships or columns, missing RPCs or arguments. Runs in `migrate.yml` before prod. `--list` prints what it checks, offline. Needs `SUPABASE_ACCESS_TOKEN`; the service key is fetched at runtime. |
| `new-module.sh <key> "<Label>" [roles]` | Scaffolds a new tab: screen file, registry line, numbered migration (module starts off). |
| `export-hours.sh` | Hours to CSV for payroll (M2). |

Coming: `import-v1` (M5, copies v1 crew-app data into Supabase).
