# scripts

| Script | What it does |
|---|---|
| `seed.sh` | Prints every migration in order, to paste into a fresh Supabase project's SQL editor. |
| `add-crew.sh "Name" email [crew\|partner] [Skills]` | Prints the SQL to invite one person. |
| `test.sh` | Typecheck + build. Run before every push. |
| `test-rls-local.sh` | Applies every migration twice to a throwaway local Postgres (Supabase bits faked by `supabase/tests/local/stubs.sql`), runs `supabase/tests/rls.sql`, checks for `RLS OK`. No keys. |
| `new-module.sh <key> "<Label>" [roles]` | Scaffolds a new tab: screen file, registry line, numbered migration (module starts off). |
| `export-hours.sh` | Hours to CSV for payroll (M2). |

Coming: `import-v1` (M5, copies v1 crew-app data into Supabase).
