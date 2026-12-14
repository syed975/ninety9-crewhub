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
| `brain-bookings.mjs` | Booking proposals from the brain (0052), read by `brain-sync`: Closer/Deals.md rows and open Deal update handoffs with a date (Deal Desk), and `.tools/state/booking-proposals.json` (Messages, see below). |
| `export-hours.sh` | Hours to CSV for payroll (M2). |

Coming: `import-v1` (M5, copies v1 crew-app data into Supabase).

## booking-proposals.json (0052)

An outside scanner (a chat that reads Zuhayr's WhatsApp and texts) writes possible bookings to the
brain at `.tools/state/booking-proposals.json`. `brain-sync` reads it on its next run (hourly, or
**Sync brain now** on the remote) and sends the rows to `booking_proposals_import()`. They show on
Zuhayr's Home under **Needs you → Add to schedule?**. Nothing is ever booked from the file; Zuhayr
taps Add to schedule (Finalize), Not a shoot or Already booked.

```json
{
  "as_of": "2026-12-12T15:04:00Z",
  "rows": [
    { "source": "Messages", "who": "Sara K", "said": "can you do the 20th at 5, Frisco Commons",
      "date": "2027-01-20", "time": "5 PM", "place": "Frisco Commons", "type": "Photo",
      "seen_at": "2026-12-12T14:58:00Z" }
  ]
}
```

| Field | Rule |
|---|---|
| `source` | `"Messages"` (other values are ignored) |
| `who` | required, who said it, max 120 characters |
| `said` | what they said, cut to 300 characters; nothing else from the conversation |
| `date` | required, `YYYY-MM-DD`, today or later (Central); rows without a clear date are left out |
| `time`, `place`, `type` | optional; max 20 / 300 / 60 characters |
| `seen_at` | optional ISO time the message was seen |
| `id` | optional, the scanner's own id; without it the row is keyed on who + date + time + said |

A bare array of rows works too. At most 200 rows are read per run. A row that matches one already
there (same source and id, or the same client first name and date from any source), or a shoot
already on the schedule that day with that name in its title, is skipped. Messages rows go to the
live database only (staging gets the Deal Desk rows, which are already in the brain snapshot).
