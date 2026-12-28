# CrewHub (Slate)

The Ninety9 Studios crew app, live at **crewhub.ninety9studios.com**. People see it as **Slate**
(app name, icon, sign-in, emails, Slack messages); the repo, database, domain and Notion column
keep the CrewHub name.

Crew use it on their phones to see their shoots, grab tickets, set availability, track edits and log hours. It runs on its own: no Claude, no Mac, no AI needed. Zuhayr is the owner and Huzaifa is the partner and code reviewer.

This is v2. It replaces the v1 crew app, which was a Claude artifact.

## Stack

| Piece | What | Why |
|---|---|---|
| App | Vite + plain TypeScript, no framework | Small, fast on phones, easy to read |
| Hosting | Netlify site `ninety9-crewhub` (separate from the main website) | Live deploys are manual (`deploy.yml`, confirm `deploy-crewhub`); `next` and its PRs get free staging previews |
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
  modules/index.ts   the modules registry: tab key -> screen (see "How to add a module")
  lib/hub.ts         reads/writes for the HUB System screens
  styles/app.css     layout and base rules
  styles/themes.css  Slate tokens: 4 styles x 3 palettes, fonts. The only file with color values
  styles/slate.css   Slate components (cards, buttons, chips, nav, skeletons), loaded last
  lib/theme.ts       look picker logic; saved per person (profiles.ui_style/ui_palette, 0033)
public/              manifest, icon, robots.txt (no indexing)
supabase/
  migrations/        numbered SQL files, run in order
  tests/rls.sql      proves crew can't read money or other people
scripts/             seed, add-crew, test, export-hours
netlify.toml         build command, SPA redirect, security headers
```

## Auth and row-level security

1. **Open sign-in, claim your name (0012).** Anyone can create a login (Google or an email link). A login sees nothing until it's linked to an active row in `people`; every policy and function keys off `my_person_id()`, `is_owner()` or `is_partner()`, and `rls.sql` checks an unlinked login reads zero rows from every table.
2. **Linking.** If the login's email (or phone) matches a person, it links on its own (`crewhub_link_new_auth_user`, `current_person()`). Otherwise the app shows **Who are you?** with the unclaimed crew and partner names (`unclaimed_names()`: names and ids only; the partner row was added in 0013 so Huzaifa can claim his). Tapping one makes a `name_claims` row (one pending per login, 3 tries total, never the owner or a linked row). Approving keeps the row's role and its stored email. Zuhayr gets a Slack DM and a push when a claim comes in (0014, `claim-alerts`), and the Crew hub tab shows a count while any are waiting. He approves it in **Crew hub → Approvals** (`decide_claim()`, owner only, audited); the login is linked, the email filled in if empty, and they do the one-time setup. People rows can be a name only; email is optional and unique when set.
   **Slack (0013):** when a Slack user taps Grab, CrewHub links them on its own if their Slack email matches a person's email or the email of the CrewHub login linked to that person (`slack_person_by_email()`, server only). Otherwise the bot replies with a **Link my Slack** button that opens `/link-slack?code=XXXXXX` (30 minutes; the code is kept through sign-in) and one tap links it (`link_slack()`, links only the caller; 10 wrong codes an hour max). The code also works typed on **Me** as a fallback. Zuhayr can also type a Slack member ID on People, which shows Slack linked / not linked per person.
   **Slack invite link:** Zuhayr pastes the workspace invite link in **Settings** (`settings.slack_invite_url`, owner writes). Crew read only that value through `slack_invite_link()`. It shows in the setup Slack step and on Me as **Join our Slack**; with no link set, the setup Slack step is skipped.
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

See **Testing and releasing** below. In short: work goes to `next` (staging, free), production is a manual run of `deploy.yml` (15 Netlify credits, shared with the main website).

## Database changes

1. Add the next numbered file in `supabase/migrations/` (e.g. `0005_shoots.sql`). Write it so running it twice is harmless. Add RLS checks for any new private or money table to `supabase/tests/rls.sql`.
2. Merge to `main`. The `migrate` workflow applies it to **staging**, runs `rls.sql` (must print `RLS OK`), then runs `scripts/api-smoke.mjs` on staging (every `.from().select()` and `.rpc()` the app and functions make, through the real API), then does the same migrations + RLS test on **production**. If staging, the RLS test or the API smoke fails, production is not touched.
3. Applied files are recorded in `public._crewhub_migrations`.

Run it by hand (emergencies only): `SUPABASE_ACCESS_TOKEN=... node scripts/apply-migrations.mjs --dry-run` to see what's pending, then without `--dry-run` (or `--only staging`). API smoke by hand: `SUPABASE_ACCESS_TOKEN=... node scripts/api-smoke.mjs` (staging), or `node scripts/api-smoke.mjs --list` offline to see what it checks.

## Automation (GitHub Actions, free)

| Workflow | When | What | Secrets |
|---|---|---|---|
| `ci` | every push / PR | typecheck + build, check scripts parse, API smoke scanner (`--list`) | none |
| `staging` | push to `next`, PR into `next` | typecheck + build → migrations (staging only) → RLS test → Edge Functions (staging) → API smoke → seed fake data → Playwright E2E × 3 | `SUPABASE_ACCESS_TOKEN` |
| `preview` | push to `next`, PR into `next` (app files) | staging build → Netlify draft deploy (`preview--` / `pr--`), never `--prod` | `NETLIFY_AUTH_TOKEN`, `SUPABASE_ACCESS_TOKEN` |
| `deploy` | manual only, confirm `deploy-crewhub` | production build → Netlify `--prod` (15 credits) | `NETLIFY_AUTH_TOKEN` |
| `migrate` | push to `main` touching migrations | staging → RLS test → API smoke → prod → RLS test | `SUPABASE_ACCESS_TOKEN` |
| `functions` | push to `main` touching `supabase/functions` | deploy Edge Functions to staging, then prod (`supabase/config.toml` sets which skip JWT) | `SUPABASE_ACCESS_TOKEN` |
| `backup` | nightly 3:17 AM Central | dump prod (schema + data) to `syed975/ninety9-crewhub-backups`, keep 30 | `SUPABASE_ACCESS_TOKEN`, `SUPABASE_DB_PASSWORD`, `BRAIN_TOKEN` |
| `brain-digest` | nightly 10:37 PM Central | counts (tickets, inactive crew, sync errors) to the brain's `Logs/crewhub/<date>.md`. No pay, no prices | `SUPABASE_ACCESS_TOKEN`, `BRAIN_TOKEN` |
| `scoreboard-email` | Mondays 7:41 AM Central | last week's numbers (Notion Leads mirror, shoots, edits) + the brain Scoreboard's goals and newest entry, emailed to the main inbox with Resend. Log shows counts only | `SUPABASE_ACCESS_TOKEN`, `BRAIN_TOKEN`, `RESEND_API_KEY`, `SCOREBOARD_TO` |
| `price-book` | nightly 11:07 PM Central, by hand, or `repository_dispatch` `price-book` | copies the brain's `Pricing/price-book.json` into `price_book` (staging until released; then set repo variable `PRICE_BOOK_TARGET=both`) | `BRAIN_TOKEN`, `SUPABASE_ACCESS_TOKEN` |
| `brain-sync` | hourly 8 AM–11 PM Central, or by hand (~17 runs a day, about 520 Actions minutes a month at most; unchanged hours write nothing) | brain → `brain_snapshot` for Office (staging until released; then set repo variable `BRAIN_SYNC_TARGET=both`); writes Zuhayr's Office ticks and answers back to the brain from **prod only** (four `.tools/state/crewhub-*.json` files + new `Handoffs/` notes to Chief of Staff, nothing else); a staging run never writes to the brain | `BRAIN_TOKEN`, `SUPABASE_ACCESS_TOKEN` |
| `health` | daily 8:23 AM Central | calls the `health` function; fails the job if not ok | none |
| `mega-sorter` | `repository_dispatch` from `mega-folders`, every 2 hours 8 AM–10 PM Central, by hand | MEGA folder sorter (0037): exits at once when nothing is queued | `MEGA_EMAIL`, `MEGA_PASSWORD`, `SUPABASE_ACCESS_TOKEN` |

Secrets are set in GitHub → Settings → Secrets → Actions (names only shown here). Every workflow can also be run by hand from the Actions tab (Run workflow).

## Testing

- `scripts/test.sh`: typecheck + build.
- `scripts/test-rls-local.sh`: no keys needed. Starts a throwaway local Postgres, fakes the Supabase pieces (`supabase/tests/local/stubs.sql`: auth.users, auth.uid(), roles, vault, cron, net), applies every migration **twice** (proves they're safe to re-run), then runs `rls.sql` and checks for `RLS OK`. Needs Postgres 16 binaries (`PG_BIN`, default `/usr/lib/postgresql/16/bin`). Staging is still the real test before production.
- `supabase/tests/rls.sql`: paste into the SQL editor. It runs in a transaction and rolls back, and fails loudly if crew can read money or someone else's row.
- `deno test --node-modules-dir=none _shared/` (run inside `supabase/functions`): Slack signature check, Notion Shoot → ticket mapping, calendar feed. CI runs it.
- Playwright E2E (`e2e/`): see **Testing and releasing**.

## Testing and releasing

Three stages. Only the last one costs anything.

1. **`next` → staging (automatic, free).** Feature branches open PRs into `next`. Every PR into `next` and every push to `next` runs `staging.yml` in GitHub Actions:
   typecheck + build → new migrations applied to **staging only** → `rls.sql` must print `RLS OK` → every Edge Function deployed to staging → API smoke on staging → `scripts/seed-staging.mjs` → Playwright E2E, **three full runs**, phone (390×844) and laptop (1280×800).
   The Playwright report and screenshots are attached to the run (Artifacts), and the pass counts are on the run's summary page.
   Staging only: the scripts get `CREWHUB_ONLY=staging` and refuse prod; the seed script only knows the staging ref.
2. **Previews (automatic, free).** `preview.yml` builds against **staging** and publishes a Netlify draft deploy: PRs into `next` at https://pr--ninety9-crewhub.netlify.app (link commented on the PR), pushes to `next` at https://preview--ninety9-crewhub.netlify.app. Draft deploys use no credits. Never production data.
3. **Production (manual, 15 Netlify credits).** Only after `staging` is green on `next`: merge `next` → `main` (that runs `migrate.yml` and `functions.yml` for prod), then Actions → **deploy** → Run workflow, confirm `deploy-crewhub`. Any other text stops it before it builds.

**Staging test data** (`scripts/seed-staging.mjs`, safe to re-run): 6 fake clients (one private, Thumbtack-style), 6 fake crew at $25/h, 25 shoots from 10 days ago to 30 days out (one today, held by E2E Crew One) with tickets in every state, edits in every step, availability, hours (pending / approved / paid), requests, board posts, gear, deliverables, two Resources pages and one Booking intake request (its budget and contact in the owner-only table). Every email is `@example.test`; no real client or crew names. It also makes the E2E logins (owner, partner, two crew, one unlinked) with new random passwords each run, written to `e2e/.auth/accounts.json` (git-ignored, never printed).

**Staging and Slack / Notion:** staging has no `NOTION_TOKEN`, `SLACK_BOT_TOKEN` or `SLACK_SIGNING_SECRET` (the `health` function reports them missing), so nothing on staging can post to the real Slack or touch Notion. Second guard anyway: seeded tickets are marked as already posted, every trigger that calls `notify()` is paused while the seed writes, and `notify-send` and claim alerts never push or DM an `@example.test` person (the in-app Inbox row is still made).

**What E2E covers** (`e2e/*.spec.ts`, 66 tests × phone and laptop, each repeated E2E_REPEAT times (default 1); the main ones): owner lands on Command and every "Needs you" row opens the right screen; every owner tab loads (Office and Booking intake included); claim flow (new login picks a name → owner approves on Crew hub → setup → Hub); crew grab a ticket, log hours and send Ask Zuhayr; owner replies on Crew hub (crew get it in Inbox) and approves the hours on Pay; crew open today's shoot page from the Hub and check in; owner offers an open part on a shoot page and crew accept it from the Hub; clock in/out makes a pending timesheet entry; owner closes a pay period on Payroll and crew see only their own statement; Team cards show crew no phone or email; Resources are readable but not editable by crew (RLS checked directly too); partner lands on Creative and sees no `$` or pay wording on any screen or team page, no Quotes, Payroll or Office, and Booking intake without budget, Deal Desk notes or contact details; crew never see Command, Crew hub, Office, Booking intake, Pay, Payroll, Quotes, People or Settings, and see `$` only on their own Hours; Command task ticks (Undo sends nothing; without Undo it saves) on two fixed fixture tasks; MEGA folders: owner "Make folders now" queues the shoot and "MEGA has not run yet" shows to Zuhayr only (the sorter never runs for staging: no MEGA secrets), crew get the team folder link only for shoots they hold and the client link only while Zuhayr has it shared; crew tasks (New task sheet → crew Needs you → Done, Undo, Done; crew B can't see or tick it); crew get Raw / Delivery links only for their own tickets; Delivered on an edit moves it to In review with the Delivery link and tells Zuhayr; only Zuhayr changes a client's kind, and only he sees MEGA last run (empty on staging); Done uploading changes the chip and Home's button moves to Log hours; All tickets keeps its sort through a reload, Move to client only on _Inbox folders and only for Zuhayr; crew never see Tentative-shoot tickets and see private clients only as "Private clients"; the login page has no console errors under the live CSP; Agents (0042): #/command/agents opens Sales desk on Agents, grouped by kind, Tell everyone lists the active agents, crew and partner never get it; Availability (0044): a preset fills 14 days, nothing saved until Save, Save keeps exactly it; owner assigns from the picker, crew tap Got it on Home, owner sees "seen"; Connect MEGA (0043): email → Shared → accept steps → Done, crew one never sees the email; job brief (0048): owner edits, crew on the shoot get What to do with the contact and "Brief updated", crew not on it and open jobs never get the contact; Autopilot (0046) owner only; bottom bar on phones, sidebar on laptops; no console errors (a failed request shows its path); no sideways scrolling on phones. Each test makes its own rows (`E2E job/request/hours/period/Claim <tag>`) or resets the seeded row it uses, and cleans up.

Run E2E yourself (needs `SUPABASE_ACCESS_TOKEN`): `node scripts/seed-staging.mjs`, build with the staging URL + publishable key and `VITE_E2E=1`, then `npx playwright test`. `VITE_E2E=1` exposes the Supabase client on `window` so tests can sign in with a password; production builds never set it.

## Live sync (M4)

Edge Functions in `supabase/functions` (shared code in `_shared/`):

| Function | Called by | What it does |
|---|---|---|
| `notion-sync` | pg_cron every 5 min | Shoots → shoots + tickets, CrewHub Inbox requests, write-back to Notion, Slack posts and reminders |
| `notion-webhook` | Notion | Instant re-sync of one Shoot or Inbox page |
| `claim-alerts` | `name_claims` trigger (pg_net), and the 5-minute sync as backup | New name claim → Slack DM + push to Zuhayr; approval → push to the claimant if their phone is subscribed (0014) |
| `slack-actions` | Slack buttons | Grab shoot + edit / shoot / edit |
| `calendar` | Calendar apps | `/calendar/<calendar_token>.ics`, the person's own items |
| `dashboard-feed` | Ops dashboard artifact | JSON summary; needs `x-crewhub-key` |
| `mega-folders` | `mega_kick()` from the 5-minute sync, owner buttons (pg_net) | Dispatches the `mega-sorter` GitHub Actions workflow, which makes the MEGA folders and links (0035, 0037). Needs `GH_DISPATCH_TOKEN` |
| `health` | GitHub Actions, pg_cron | Self-check; `?post=ops` posts the daily status to #ops (14:23 UTC) |

**Autopilot (0046, Slate → Autopilot, owner only).** The 5-minute `notion-sync` also runs the jobs that used to need an AI chat (`_shared/autopilot.ts`), each with an on/off switch: the deal clock (owner reminders for kickoff, confirm, deposit, balance, review, plan offer, stalled deals; 8 AM–9 PM; never a client), Got it → Notion (the Lead's Pay status, Collected, Paid on), recurring shoots (rules → the next 6 weeks of Notion Shoots, once per rule + date), the 7:30 AM brief (push + Inbox, Slack DM counts only) and the 8:15 PM #ops digest (counts only; off by default until Slack Manager's digest is off). Jobs that write to Notion or Slack run on the live project only. Retainers kept in Autopilot replace the brain's `dash_inputs.json` list in Command once the list has a client.

Rules the sync follows: Notion wins for shoot facts (title, date, time, place); CrewHub wins for grabs, status and hours. Nothing is deleted in Notion or CrewHub; cancelled work is marked cancelled. Client prices are never read. Money only goes to #ops.

The schedule (`0008_sync_cron.sql`) uses pg_cron + pg_net inside Supabase. pg_cron sends a random secret kept in Supabase Vault (`crewhub_cron_secret`) as `x-cron-secret`; the functions check it with `check_cron_secret()`. No key is in the repo or in GitHub. The functions address is set in `app_config` by `scripts/apply-migrations.mjs`.

### Setup after the first deploy

1. Supabase secrets (prod; staging deliberately has no Notion or Slack secrets): `NOTION_TOKEN`, `SLACK_BOT_TOKEN`, `SLACK_SIGNING_SECRET`, `DASHBOARD_KEY_OWNER`, `DASHBOARD_KEY_PARTNER` (each dashboard key at least 16 random characters).
2. Notion webhook: in the CrewHub integration, add a webhook subscription to `https://<ref>.supabase.co/functions/v1/notion-webhook` for page events. Notion sends a verification token; read it as owner with `select value from app_config where key = 'notion_webhook_verification_token'` and paste it into Notion.
3. Slack app → Interactivity → Request URL: `https://<ref>.supabase.co/functions/v1/slack-actions`. Bot scopes: `chat:write`, `im:write`, `users:read`, `users:read.email`.
4. Optional: add a text property named `CrewHub` to the Shoots database. Until it exists the sync skips writing back to Notion.
5. Check the Shoots property names in `_shared/mapping.ts` (`SHOOT_PROPS`) match the real database.

## Secrets

Keys and tokens live **only** in Netlify (Site settings → Environment variables) and Supabase settings. Never in this repo, the brain or a chat. `.env.example` lists the names with blank values. The app needs only:

- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_ANON_KEY` (public by design; RLS protects the data)

Edge Function secrets (Supabase → Edge Functions → Secrets): `NOTION_TOKEN`, `SLACK_BOT_TOKEN`, `SLACK_SIGNING_SECRET`, `DASHBOARD_KEY_OWNER`, `DASHBOARD_KEY_PARTNER`, and `GH_DISPATCH_TOKEN` (starts the MEGA sorter workflow, 0037). `MEGA_EMAIL` / `MEGA_PASSWORD` live in GitHub Actions secrets, not Supabase. `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are provided by Supabase.

### Deploys
`deploy.yml` builds in GitHub Actions and publishes to Netlify with the CLI (secret `NETLIFY_AUTH_TOKEN`), only when run by hand with confirm `deploy-crewhub`. Netlify's own Git builds are stopped for this site because the free plan only builds commits by Netlify team members. Branches are checked by `ci.yml`. `next` and PRs into it get the staging previews from `preview.yml` (same Netlify site, never `--prod`).

## HUB System (M5)

Everything Zuhayr calls the HUB System, inside the app. Tabs and who sees them by default:

| Tab (module key) | Who | What |
|---|---|---|
| Command (`dash`) | owner | Zuhayr's home. **Needs you** (name claims, crew requests, hours to approve, shoots in 3 days with no crew, late edits, past/undated jobs; each row opens where it gets done), Today, Next 7 days, numbers (pay owed etc.), then folded: edits due, past or undated jobs, new ticket, sync, crew last seen. Sales/pipeline stay in the Command Center artifact for now. |
| Creative (`creative`) | owner, partner | Huzaifa's home. **Needs you** (edits due in 3 days, deliverables in revisions, creative requests), then edit queue (step, holder, due, revisions), crew workload in hours (booked + quoted, next 14 days), schedule next 30 days (Confirmed / Quoted), creative requests with replies, deliverables tracker. **No money anywhere.** |
| Crew hub (`crewhub`) | owner | Approvals, everyone's pages, Ask Zuhayr inbox with replies, shoot check-ins, hours waiting, feedback, edit queues, board pins, gear. Links to People / Pay / Shoots for the full screens. |
| Hub (`hub`) | everyone | Team HUB: posts (pinned first), open tickets to grab, confirmed shoots next 14 days, who has what, the team, Links / How a shoot runs / Ground rules (owner + partner edit). |
| Shoots, Availability, Edits, Deliveries, Hours, Me | everyone | Each person's own page. |
| People, Pay, Log, Settings | owner (Pay: partner too with `partner_money`) | Admin. |

**Team pages.** Zuhayr opens anyone's page read only from Hub → Team, People or Crew hub. Huzaifa opens any crew page except Zuhayr's. Crew only ever see their own. This is enforced in the database (0009 `partner_sees_person()`), not just hidden in the UI.

**Quoted shoots.** Notion Stage *Tentative* syncs as `shoots.status = 'tentative'`: no crew tickets, no #shoots post, invisible to crew (RLS on `shoots`, `tickets`, `team_board()`, `team_schedule()`), shown as "Quoted" to owner and partner. Hours for named crew count as quoted hours on Creative.

**Past and undated jobs (0016).** The app uses the same rule as Slack's `postable()`: an open job with a shoot part is current only if the shoot day is today or later (Central); an edit/design-only job is current if no open part's due date has passed. `is_current(tickets)` does this in SQL (a computed column: `select('*, is_current')`, runs under the caller's RLS). The Hub, Command counts and `dashboard-feed` only use current jobs; `team_board()` drops past work. Zuhayr sees the rest on Command under **Past or undated**, with Cancel (marks the open parts cancelled, never deletes).

**Default rate for new crew (0016).** `pay_settings.default_rate`, set in **Settings → Pay**. Money: owner reads/writes, partner reads only with `partner_money`, crew never. Empty by default. When set, approving a crew name claim adds a `pay_rates` row at that rate from that day, if the person has no rate yet.

**Private clients.** `clients.private = true` (set it in the SQL editor for now): crew see the job type only (no client name, no address) on the Hub.

## Navigation (0019)

- Opening the app always lands on the role's home: Zuhayr → Command, partner → Creative, crew → Hub, editor-only crew → Edits (`src/lib/nav.ts`). The open tab is remembered for the session only, and only if the app was used in the last 30 minutes. Links win: `/link-slack`, and `?tab=<module key>&section=<name>` (e.g. `?tab=crewhub&section=approvals`). Notification links (0051) can also name one thing: `&shoot=`, `&ticket=`, `&edit=`, `&lead=` or `&reminder=` (`src/lib/notelink.ts`; the server fills them in `exact_link()`), so Inbox, push and Slack open that shoot, ticket, edit, Sales desk lead or deal reminder.
- Phone (under 900px): bottom bar with 4 tabs + More. More opens a sheet with the rest, grouped. Laptop: left sidebar with every tab.
- Which 4 tabs: `modules.config.primary`, e.g. `{"owner":1,"partner":3,"crew":2}` (slot per role; `editor` = crew who only edit or design). Group: `modules.config.group` (`Work`, `Team`, `Admin`, `You`). Defaults for both are in `src/modules/index.ts`; 0019 writes them to the table once and never overwrites a changed value.
- Badges: Crew hub = name claims + open requests (owner). Hub = open jobs to grab (crew).
- First paint uses what the phone already has (saved module list, a read-only snapshot of the screen from last time, or skeleton rows), then fresh data replaces it. Snapshots live in the same IndexedDB store as the offline reads and are cleared on sign-out.
- Screens add `id="sec-<name>"` to sections that links and "Needs you" rows jump to.

## Time and pay (0022)

- **Clock in / out** (Hours, and on a shoot you hold on its day). The start time is stored in `time_clock`, so the timer keeps going if the app closes. One running clock per person. Clock out adds a **pending** hours entry rounded to the nearest 15 minutes (under 8 minutes logs nothing), with the clock times in the note. Crew only write clocks through `clock_in()`, `clock_out()`, `clock_cancel()`.
- **Timesheet** (Hours): Mon–Sun with status chips and estimated pay from `my_week()`, plus pay statements from `my_pay_statements()`. Both return only the caller's rows. Rate: `pay_rates`, else `pay_settings.default_rate`, else $25 (`pay_rate_on()`, server only).
- **Payroll** tab (owner; partner read only with `partner_money`): add a period, close it (approved hours up to the end date that aren't in a period yet become `pay_lines` per person and rate, rates locked), export CSV, mark paid for everyone or one person (lines and hours flip to paid; one `pay` notification per person with dates and hours, no dollars). A closed period with nothing paid can be reopened. Hours in a closed period can't be changed outside Payroll (`PERIOD_LOCKED`).
- Money rules: `pay_periods` and `pay_lines` are owner-only, partner with `partner_money`, crew never (they use the two functions above). Command shows "pay period ready to close" when a period has ended with approved hours not yet in a period.

## How to add a module

A module is one tab. Adding one = one screen file + one registry line + one migration row.

1. `scripts/new-module.sh invoices "Invoices" owner` (roles: any of `owner,partner,crew`). It makes:
   - `src/screens/invoices.ts` (a starter screen),
   - a line in `src/modules/index.ts` above `// new modules above this line`,
   - `supabase/migrations/NNNN_module_invoices.sql` (the `modules` row, switched **off**).
2. Build the screen. It gets a `Ctx` (`me`, `refresh`, `go`, `openPerson`, `partnerMoney`, `row`).
3. New tables go in the same migration: RLS on, explicit policies, explicit grants (copy 0009). Add checks to `supabase/tests/rls.sql` for anything private or money.
4. `scripts/test.sh` and `scripts/test-rls-local.sh`, push a branch, open a PR.
5. After it's merged and deployed, turn it on in **Settings** and pick who sees it.

Example: a 10-line screen.

```ts
// src/screens/invoices.ts — owner only (RLS on the invoices table does the real work).
import { h } from '../lib/dom';
import { supabase } from '../lib/supabase';
import type { Ctx } from '../modules/types';

export async function invoicesScreen(ctx: Ctx): Promise<HTMLElement> {
  const { data } = await supabase.from('invoices').select('id, client, status').order('created_at');
  return h('div', {}, h('h2', {}, 'Invoices'),
    ...(data ?? []).map((i) => h('div', { class: 'row' }, h('b', {}, i.client), h('span', { class: 'chip' }, i.status))));
}
```

and its registry line: `invoices: { label: 'Invoices', roles: ['owner'], sort: 300, off: true, load: (c) => invoicesScreen(c) },`

**Toggles are UI only.** Switching a module on, or giving a role access to it in Settings, only changes which tabs show. It never changes what data anyone can read: money and private tables are protected by row-level security on the tables themselves, whatever the toggles say. If the `modules` table is empty or can't be read, the app uses the defaults in `src/modules/index.ts`.

Stubs already in the table, switched off: `sales` (owner). The old `brain` stub is hidden for everyone since 0025 (Office replaces it; the row is kept).

## Office and Booking intake (0025)

**Office** (owner only, Admin): the brain, read in the app. One page with jump chips:
- **Today:** Zuhayr's tasks (open handoffs to Syed/Zuhayr, unticked items in `Systems/CrewHub App/Needs Zuhayr.md`, and `dash_inputs.json` `tasks` if Chief of Staff adds them) with a check box (`office_task_done`); Claude's tasks read only (dash_inputs `tasks` owner Claude, else open handoffs to chats due today or earlier).
- **Decisions:** `dash_inputs.json` `decisions` with one-tap options (split on " · ", text in brackets is the hint) and an "Other answer" box. Taps go to `office_answers` (audited). Command's "Needs you" shows the count still waiting.
- **Handoffs:** open `Handoffs/` notes, filter by role, late and due-today highlighted. Read only.
- **Chats:** each role in `Roles.md` with its newest `Logs/<date>.md` section line and time (CrewHub App Builder from its Progress.md), plus when the brain last synced.

Data: `brain_snapshot` (one row), built by `scripts/brain-snapshot.mjs` and written by `brain-sync.yml` / `scripts/brain-sync.mjs` after a shape check (a broken snapshot never replaces a good one). The workflow runs hourly 8 AM–11 PM Central with no npm install and a 3-minute cap; when the brain commit, day, ticks and answers hash matches `brain_snapshot.input_hash`, it writes nothing. **Expected cost: about 17 runs a day, each billed as 1 minute, so ~520 GitHub Actions minutes a month at most.** **Write-back is prod only:** staging is a test database, so a staging run reads the brain into staging's snapshot and writes nothing to the brain (`tests/brain/sync_test.ts` checks this). A prod run (`BRAIN_SYNC_TARGET=prod` or `both`) writes ticks to `.tools/state/crewhub-task-done.json` and answers to `.tools/state/crewhub-answers.json`, and adds one `Handoffs/<date> Zuhayr answered ... via CrewHub.md` note to Chief of Staff per new or changed answer. It never edits or deletes any other brain file; the workflow refuses to commit if anything else changed. All four tables are owner only.

**Command in Slate data** (0034, owner only): `command_center()` returns Zuhayr's whole command view in one call (shapes in `src/lib/command-types.ts`; crew, partner, even with `partner_money`, and service_role get null). Sources: `leads_mirror` (Notion Leads, mirrored every 5 minutes by `notion-sync`, `_shared/leads.ts` + `_shared/leads_map.ts`; only live deals, the warm pipeline and stage 4+, no contact details; needs the Leads database shared with the CrewHub Notion connection), the brain snapshot's `cc` part (`scripts/brain-command.mjs`: retainers, channels, hours saved, Claude's board, weather, brain map), `schedule_lanes()` and `crew_workload()`. Writes: `cc_decide` → `office_answers`, `cc_task_done` → `office_task_done`, `cc_personal_todo` → `office_todos`, `cc_deal_paid` → `deal_paid_marks` ("Got it"); brain-sync copies the last two to `.tools/state/crewhub-todos.json` and `crewhub-paygot.json` (prod only), and the notion-sync clears a mark once Deal Desk has moved that lead's Pay status on. Staging and local fixture rows: `supabase/fixtures/0034_command_center.sql` (made-up businesses; refuses to run where real leads exist).

**Booking intake** (owner + partner, Work): read-only list of the Notion Booking Intake form, mirrored every 5 minutes by `notion-sync` (`_shared/booking.ts`, mapping in `_shared/booking_map.ts`). `booking_intake` has no money or contact details (owner + partner read); budget, Deal Desk notes, email, phone and extra notes are in `booking_intake_private` (owner only, even with `partner_money` on). "Make quote" opens Quotes filled in from the request (shown to the partner only with `partner_money`). Nothing is written to Notion.

## Quotes (0024)

The Quotes tab prices a lead from the brain's price book. Owner; partner only while `partner_money` is on; crew never.
- **Prices come from the brain only.** `price-book.yml` mirrors `Pricing/price-book.json` into `price_book` (one row). Nobody edits prices in the app.
- **Engine:** `src/lib/quote.ts` is a port of the brain's `.tools/scripts/systems/quote.py`. If quote.py changes, change quote.ts the same way and run `python3 scripts/quote-cases.py <brain clone>` to refresh `tests/quote/` (cases come from quote.py's own output). `deno test --node-modules-dir=none tests/` checks they match to the cent (CI runs it).
- **Screen:** paste the lead's message and/or fill the fields → options with line items, Zuhayr-only cost/profit, OK / Needs Zuhayr → client text to copy → Save quote (`quotes`) → Create shoot draft (`quote_bookings`, pending until Zuhayr confirms). Nothing is sent to a client and nothing is written to Notion.


## Shoot pages and Schedule (0020)

- **Shoot page**: `?tab=shoots&shoot=<id>` (`src/screens/shoot.ts`, link state in `src/lib/shootlink.ts`). Opens from Shoots, Schedule, Hub (open jobs, confirmed shoots, offers) and Command (Today, Next 7 days). Shows title, date, call time, time, place with Apple / Google Maps, crew (color, what they're doing), open spots, shot list, gear held by the crew on it, notes, delivered MEGA links and a thread. Switching tabs closes it. Everything comes from `shoot_page()`, shaped per person: crew get private clients by job type (`public_title()`, same rule as `publicTitle()` in `_shared/mapping.ts`), first names, no phone numbers, and only their own check-in. No prices anywhere.
- **Check-in**: "I'm here" on the shoot day calls `check_in()`: RSVP "here" with the time (`rsvps.checked_in_at`, crew can't write it directly), and their shoot part moves to started. Zuhayr and Huzaifa see the time next to each name.
- **Call time and notes**: owner/partner edit them on the page (`set_shoot_info()`, `shoots.call_time` + `notes_for_crew`). The Notion sync never writes either.
- **Thread** (`shoot_comments`): read and write only by people on the shoot, Zuhayr and Huzaifa. Crew can't read threads of shoots they're not on (RLS).
- **Offers** (`ticket_offers`): from an open spot on a shoot page, owner/partner pick a person (free people that day first, from Availability) and tap Offer (`offer_ticket()`). The person gets an `offer` notification (Inbox + push + Slack DM if linked, through `notify()`, 0021) and sees it at the top of Hub. Accept grabs it through `grab_ticket()`, the same path as the Grab button (`respond_offer()`); Decline frees it. Offers expire when the shoot starts (`shoot_start_at()`: start time in Central, end of the day if there's no time); the 5-minute sync marks them expired (`_shared/offers.ts`). Not for Quoted shoots.
- **Schedule** tab (`schedule`, all roles, group Work, in More on phones): Agenda (default on phones), Week, Month (default on laptops). Crew see their shoots plus confirmed ones they can grab; owner/partner see all with crew colors and, in Week/Month, "Who's free" for the picked day (`who_is_free()`, partner doesn't get Zuhayr's row).

## MEGA folders (0035, folder sorter 0037)

When a job is booked, the app makes its MEGA folders and puts the right links on each ticket, so crew upload and deliver in the right place and the link reaches Zuhayr. The app never reads files.

**Account:** Zuhayr's main MEGA account (56 TB, 2-step off). `Ninety9 Crew` sits in its own Cloud Drive and he shares it once with each crew member's MEGA account (read and write). The F18 helper path still works if ever needed: the worker looks for `Ninety9 Crew` in the account's own drive first, then among its incoming shares.

**Layout** (`placeOf()` in `supabase/functions/_shared/mega.ts`):

```
/Ninety9 Crew/Retainers/<Client>/<YYYY-MM>/<YYYY-MM-DD> <Job>/     retainer clients
/Ninety9 Crew/Marketplace jobs/<Client>/<YYYY-MM-DD> <Job>/        marketplace clients (real client name)
/Ninety9 Crew/_Inbox/<YYYY-MM-DD> <Job>/                           no client yet (Move to client)
/Ninety9 Crew/_Tasks/<YYYY-MM-DD> <title>/                         tasks with "Needs a folder"

inside every job folder:
  Raw/                      footage, flat, don't rename
  Delivery/Photos/
  Delivery/Video/Short form/
  Delivery/Video/Long form/
  Delivery/Graphics/
```

Edit tickets on a shoot use the shoot's folder. Edit-only tickets get `<YYYY-MM-DD> <Project>` under the same client (and month) with the same tree. Private clients use their real name in MEGA (only Zuhayr and the crew on the job get links); the app still shows public titles to other crew.

**Client kind:** `clients.kind` is `retainer` or `marketplace` (0037). The 5-minute sync works it out (`_shared/client_kind.ts`): it finds the client's Notion lead by business name (best effort; the match is kept in `lead_id` / `lead_match`). The lead's **Deal type** comes first when set (Retainer → retainer, One-off → marketplace; mirrored as `leads_mirror.deal_type`), then its Source: Thumbtack, Craigslist, GigSalad, Yelp, Nextdoor, Eventective, Bark, Google LSA and Facebook Marketplace mean marketplace; any other source means retainer. With neither, private clients are marketplace and the rest retainer. Zuhayr can set it on **Clients** (Office, owner only, `set_client_kind()`); his pick wins over the sync, and **Auto** hands it back. Changing a client's kind moves its folders on the next MEGA run.

**Links on the ticket:** every ticket card (Jobs → To shoot / To edit, All tickets) and the shoot page show **Open Raw** and **Open Delivery/<folder>**. Which Delivery folder is picked from the ticket (`delivery_slot()` in SQL, `deliverySlot()` in TS, same rule): photo shoots and photo edits → Photos; reels, shorts, TikToks → Video/Short form; long videos and recaps → Video/Long form; graphics and flyers (and design tickets) → Graphics; anything else → Delivery. Crew get links for their own tickets only (`ticket_links()`, `shoot_folder()`). Steps on the card: "Footage → Raw (flat, don't rename)" and "Finished work → Delivery/<folder>, then tap Delivered."
- **Done uploading** (shoot tickets) is as before (`done_uploading()`).
- **Delivered** (edit and design tickets, `mark_delivered()`): sets `tickets.delivered_at`, fills the edit's review link with the Delivery link (the edit moves to In review), and tells Zuhayr (and Huzaifa for crew edits) with the link (`delivered` notification). "Send another link instead" stays for Frame.io / Drive.

**Who does the MEGA work: a GitHub Actions worker, not an Edge Function.** megajs loads and decrypts the whole account tree at login, and the main 56 TB account is too big for the Edge Functions' 2 s CPU / 256 MB limits.
- `.github/workflows/mega-sorter.yml` runs `scripts/mega-sorter/run.ts` (Node 22, `--experimental-strip-types`, megajs 1.3.10 pinned in `scripts/mega-sorter/package.json`). It reuses `_shared/mega.ts` and `_shared/mega_worker.ts`, which Deno tests with a fake MEGA account.
- Started by `repository_dispatch` (`mega-sorter`). The `mega-folders` Edge Function is now only a dispatcher: `mega_kick()` in the 5-minute sync calls it only when jobs are queued (`mega_pending()`), at most every 10 minutes; **Make folders now**, **Rename folder**, **Move to client** and a client kind change call it at once. Fallback cron every 2 hours, 8 AM to 10 PM Central.
- Cheap on minutes: the first step checks the queue with plain fetch (no npm install, no MEGA login) and the job ends there when nothing waits. 8 fallback runs a day at 1 billed minute each (about 225-240 minutes a month), plus one run per batch of work.
- Each run that does work logs one `mega_runs` row: ok / failed, login time, total time, memory, item count. Zuhayr sees "MEGA last run: ok, 42s" on **Clients** and on each shoot page (owner only, RLS).
- **Old folders:** F17/F18 folders (01 Raw ... 04 Final) are moved once, by handle, into the new path (`layout` 1 → 2). Their links keep working; the old 01-04 subfolders stay inside, untouched. Nothing outside `Ninety9 Crew` is ever moved, and nothing is deleted.
- **Idempotent:** the saved folder handle is reused first, then a folder with the same name; nothing is made twice. Two jobs with the same name get `(2)`. Rows are locked while a run works on them, so two runs never make the same folder.
- **Errors:** one job failing is marked `error` with the text and the rest go on; errors retry hourly, 5 times, or when queued again. A re-sort that fails keeps the old links working and shows "Not re-sorted: ..." to Zuhayr.
- **Secrets:** GitHub → Settings → Secrets → Actions: `MEGA_EMAIL`, `MEGA_PASSWORD` (typed in by Zuhayr; never printed, error text has them blanked out). `SUPABASE_ACCESS_TOKEN` (already there) lets the worker find each project's service key, which is masked in the log. Supabase → Edge Functions → Secrets: `GH_DISPATCH_TOKEN`, a fine-grained GitHub token for `syed975/ninety9-crewhub` with **Contents: read and write** (what `repository_dispatch` needs). Without the MEGA secrets every run is a dry run (logs what it would make, makes nothing).
- **Uploading:** MEGA export links are view only. Crew upload through the shared `Ninety9 Crew` folder in their own MEGA app. megajs can't make MEGA "file requests" (upload-only links).

## Look (Slate)

Slate has 12 looks: 4 styles (Slate, Glass, Grid, Call Sheet) x 3 palettes each, plus Auto (Call Sheet / Paper & Red when the phone is in light mode, Slate / Ink & Red when dark). Default: Slate / Ink & Red. Everyone picks theirs on **Me → Appearance**; it is saved on the phone and on their own profile row (`profiles.ui_style` + `ui_palette`, 0033), so it follows them. Zuhayr sets the team default in **Settings → Team look** (`settings.ui_style` + `ui_palette`, read by `team_look()`).

- `<html data-style="slate|glass|grid|callsheet" data-palette="...">`, set by `src/lib/theme.ts`. No inline styles (CSP).
- `src/styles/themes.css` (from the Slate design package in the brain) holds every color, font and radius token: `--bg --surface --surface2 --border --control-border --text --text2 --text3 --accent --accent-text --on-accent --success --warning --danger --info`, motion `--dur-* --ease-*`, `--touch-min` (44px, 52px in Call Sheet). It is the only CSS file with color values. Old names (`--panel --line --muted --err --radius`) are aliased.
- `src/styles/slate.css` draws the shared classes (`.card`, `.row`, `.job`, `.btn`, `.chip`, `.tabs`, nav, sheet, toast, skeletons) and each style's texture (Slate: clapper band on `.hero`; Glass: frosted bars; Grid: chamfers and `[ ]` labels; Call Sheet: 2px rules, outlined status chips). Screens use the tokens; no hex values in screen CSS or `src/screens/*.ts`.
- Status is a word plus a color: `.chip.ok` / `.wn` / `.dg` / `.in` (and `.chip.on` for done states).
- Loading uses stripe-shimmer skeletons (`.skel-row`, `.skel-block`), never spinners. Reduced motion turns them off.
- Fonts are self-hosted in `public/fonts` (Inter, Archivo, JetBrains Mono). No Google Fonts; the CSP allows `'self'` only.

## Home: Now, Next, Needs you

Home (`src/screens/homepage.ts` + `homeframe.ts`) opens first. Same frame for every role: glance header (date, Synced / Offline · saved, greeting, avatar), one hero card, three shortcuts, **Needs you** (max 3 rows by urgency, "See all (n)"), a context block (week strip for crew and owner, edit queue for the partner) and a smart button pinned above the tab bar. Crew's smart button follows the day: Call sheet → Directions (2h before call) → Check in (15 min before) → Upload footage (after wrap) → Log hours, else the top Needs you item or Grab a job. Every other Home card draws under the frame and keeps Edit home layout. Data: `home_dashboard()` (0030) and `home_frame()` (0033: 7-day strip, owner-only booked $, my next shoot's shot count / upload / hours state, empty availability, edit queue and next delivery for owner/partner).

## Remote control, Add to schedule?, Assign ▾ (0052)

**Remote** (Zuhayr only, top of Home and Command): Sync Notion now, Scan for bookings, Make MEGA
folders now, Sync brain now, Send my brief now, Run Autopilot now, Remind unconfirmed crew, Nudge
availability, Fill open jobs (Who's free, unfilled shoots), Tell all agents (Sales desk → Tell
everyone), Health check (secrets and the sync status list). Each button shows its last run and
result and is off while it runs. `remote_run(action)` (owner only) records a `remote_runs` row and
refuses the same action within 2 minutes. Scan, Remind and Nudge run in SQL at once; the rest run
in the `remote` Edge Function (pg_net with the cron secret), which reports back with
`remote_done()`. MEGA and brain need `GH_DISPATCH_TOKEN` to start at once; without it the button
says when they will run. Only Remind and Nudge (they message crew) ask first, listing who.

**Add to schedule?** (Home → Needs you): `booking_proposals`, owner only. Lead yeses with a Deal
date and no Shoot, Booking intake requests not booked, Deal Desk lines with a date
(Closer/Deals.md, open Deal update handoffs) and the outside scanner's messages
(`.tools/state/booking-proposals.json`, format in `scripts/README.md`). Scanned hourly by the sync
and by the button. Add to schedule opens Finalize filled in (a proposal with no lead makes the
Shoot with no lead); Not a shoot and Already booked have Undo. Nothing makes a shoot by itself.

**Assign ▾** (Zuhayr): on every ticket or shoot row (Jobs, All tickets, Schedule, shoot page,
Who's free, Home, Sales desk Finalized). Opens the F27 picker under the row: parts, holder and
seen, best fit first; one tap assigns or moves (`owner_assign`), a clash asks once, Unassign has
Undo (`owner_unassign`). Huzaifa keeps Offer.

## Speed and reliability (F69)

- First download: the app (~61 KB gzipped JS) and, in parallel, the Supabase client chunk (`src/lib/sbclient.ts`, preloaded by `index.html`). `src/lib/supabase.ts` hands out a stand-in that queues calls until the client is there, so code uses `supabase` as before. Every screen is its own chunk.
- `src/lib/net.ts`: identical reads in flight share one request; every good read answer is saved on the phone (IndexedDB, `offline.ts`) and used when the network fails, so every screen opens read only offline. Realtime events while the app is in the background wait for it to come back (`data.ts`).
- Releases: `vite.config.ts` stamps a build id into the app, `dist/version.json` and the service worker's cache name. The app checks `/version.json` on start, on coming back to the front and every 30 minutes, and shows "Update ready, tap to reload" (`src/lib/update.ts`). A screen that throws shows "Couldn't load." with Retry.

Checks:

- `npm run e2e:smoke` (F69): builds the app against a fake Supabase answered in the browser (`e2e/fake.ts`), then opens every role's Home and every tab on phone and laptop sizes. Fails on a console error, a blank screen or "Couldn't load". Also checks the "Update ready" bar and the Retry state. No keys. Without Playwright's browser download: `E2E_CHROME=/path/to/chrome npm run e2e:smoke`.
- `SCALE=3 LIMIT_MS=300 scripts/perf-home.sh`: times every read RPC a screen calls on 3x heavy local data (`supabase/tests/local/perf_home.sql`). F69 keeps them all under 300 ms; a call that errors fails the run too.
