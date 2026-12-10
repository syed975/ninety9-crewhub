# scripts

| Script | What it does |
|---|---|
| `seed.sh` | Prints every migration in order, to paste into a fresh Supabase project's SQL editor. |
| `add-crew.sh "Name" email [crew\|partner] [Skills]` | Prints the SQL to invite one person. |
| `test.sh` | Typecheck + build. Run before every push. |
| `export-hours.sh` | Hours to CSV for payroll (M2). |

Coming: `import-v1` (M5, copies v1 crew-app data into Supabase).
