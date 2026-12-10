# CrewHub

The Ninety9 Studios crew app, live at **crewhub.ninety9studios.com**.

Crew use it on their phones to see their shoots, grab tickets, set availability, track edits and log hours. It runs on its own: no Claude, no Mac, no AI needed. Zuhayr is the owner and Huzaifa is the partner and code reviewer.

This is v2. It replaces the v1 crew app, which was a Claude artifact.

## Stack

| Piece | What | Why |
|---|---|---|
| App | Vite + plain TypeScript, no framework | Small, fast on phones, easy to read |
| Hosting | Netlify site `ninety9-crewhub` (separate from the main website) | Push to `main` deploys live; branches get preview links |
| Database + login | Supabase: Postgres, Auth, row-level security | Real accounts, real database, rules enforced in the database |
| Install | PWA (manifest + service worker in M3) | Add to Home Screen on iPhone and Android |

## Folder layout

```
src/
  main.ts            picks the screen (login / not invited / signed in) and redraws on sign-in changes
  lib/supabase.ts    the one Supabase client
  lib/auth.ts        sign in (email link, Google), sign out, load "me"
  lib/dom.ts         tiny h() helper to build elements
  screens/           one file per screen
  styles/app.css     the Ninety9 look
public/              manifest, icon, robots.txt (no indexing)
supabase/
  migrations/        numbered SQL files, run in order
  tests/rls.sql      proves crew can't read money or other people
scripts/             seed, add-crew, test, export-hours
netlify.toml         build command, SPA redirect, security headers
```

## Auth and row-level security

1. **Invite-only.** Zuhayr adds a person (name + email or phone) to `people`. A database trigger on `auth.users` (`crewhub_gate_new_auth_user`) refuses to create a login for any email or phone that isn't an active person. That covers the email link and Google sign-in alike, so strangers can't even get an account.
2. **Linking.** When an invited person signs in the first time, `crewhub_link_new_auth_user` links their login to their `people` row. `current_person()` returns the signed-in person's own row, and the app shows "not invited" if it comes back empty (for example, after a deactivation).
3. **Row-level security is on for every table.** The browser only has the public anon key. What it can read is decided by policies in `0001_core.sql`:
   - **Owner:** everything.
   - **Partner:** reads people and settings. Money (`pay_rates`) only if the owner turns on `settings.partner_money`.
   - **Crew:** only their own `people` row. No money tables, no audit log, no other people.
   - **Signed out:** nothing.
4. **Audit log.** Triggers write every change to `people`, `pay_rates` and `settings` into `audit_log`, with who made it, before and after. Only the owner can read it, and nobody can write to it directly.
5. **Deactivate** a person by setting `active = false`. They're locked out on their next request.

## Run it locally

```bash
cp .env.example .env.local      # fill in the STAGING project's URL and anon key
npm install
npm run dev                     # http://localhost:5173
```

Add `http://localhost:5173` to the Supabase project's Auth → URL Configuration → Redirect URLs to sign in locally.

## Deploys

- Push to `main` = live at crewhub.ninety9studios.com.
- Push to any other branch = a Netlify preview link. Previews use the **staging** Supabase project (`crewhub-staging`), so nothing is tested on live crew.
- Live deploys cost Netlify credits shared with the main website (15 each), so batch changes and merge to `main` about twice a week.

## Database changes

1. Add the next numbered file in `supabase/migrations/` (e.g. `0005_shoots.sql`). Write it so running it twice is harmless. Add RLS checks for any new private or money table to `supabase/tests/rls.sql`.
2. Merge to `main`. The `migrate` workflow applies it to **staging**, runs `rls.sql` (must print `RLS OK`), then does the same on **production**. If staging or the RLS test fails, production is not touched.
3. Applied files are recorded in `public._crewhub_migrations`.

Run it by hand (emergencies only): `SUPABASE_ACCESS_TOKEN=... node scripts/apply-migrations.mjs --dry-run` to see what's pending, then without `--dry-run` (or `--only staging`).

## Automation (GitHub Actions, free)

| Workflow | When | What | Secrets |
|---|---|---|---|
| `ci` | every push / PR | typecheck + build, check scripts parse | none |
| `migrate` | push to `main` touching migrations | staging → RLS test → prod → RLS test | `SUPABASE_ACCESS_TOKEN` |
| `functions` | push to `main` touching `supabase/functions` | deploy Edge Functions to staging, then prod (`supabase/config.toml` sets which skip JWT) | `SUPABASE_ACCESS_TOKEN` |
| `backup` | nightly 3:17 AM Central | dump prod (schema + data) to `syed975/ninety9-crewhub-backups`, keep 30 | `SUPABASE_ACCESS_TOKEN`, `SUPABASE_DB_PASSWORD`, `BRAIN_TOKEN` |
| `brain-digest` | nightly 10:37 PM Central | counts (tickets, inactive crew, sync errors) to the brain's `Logs/crewhub/<date>.md`. No pay, no prices | `SUPABASE_ACCESS_TOKEN`, `BRAIN_TOKEN` |
| `health` | daily 8:23 AM Central | calls the `health` function; fails the job if not ok | none |

Secrets are set in GitHub → Settings → Secrets → Actions (names only shown here). Every workflow can also be run by hand from the Actions tab (Run workflow).

## Testing

- `scripts/test.sh`: typecheck + build.
- `supabase/tests/rls.sql`: paste into the SQL editor. It runs in a transaction and rolls back, and fails loudly if crew can read money or someone else's row.
- Playwright tests for owner / partner / crew come in M5.

## Secrets

Keys and tokens live **only** in Netlify (Site settings → Environment variables) and Supabase settings. Never in this repo, the brain or a chat. `.env.example` lists the names with blank values. The app needs only:

- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_ANON_KEY` (public by design; RLS protects the data)

### Deploys
`deploy.yml` builds `main` in GitHub Actions and publishes to Netlify with the CLI (secret `NETLIFY_AUTH_TOKEN`). Netlify's own Git builds are stopped for this site because the free plan only builds commits by Netlify team members. Branches are checked by `ci.yml`; there are no Netlify preview links.
