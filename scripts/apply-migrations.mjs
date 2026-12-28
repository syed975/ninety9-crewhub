#!/usr/bin/env node
// Applies any supabase/migrations/*.sql not yet recorded in public._crewhub_migrations,
// first to STAGING, then runs supabase/tests/rls.sql there (must print "RLS OK"),
// then the same on PROD. Stops at the first failure, so prod never gets a migration
// that broke staging or the RLS test.
//
// Uses the Supabase Management API (no database password needed).
// Run locally:  SUPABASE_ACCESS_TOKEN=... node scripts/apply-migrations.mjs
// Options:      --only staging | --only prod   (default: staging then prod)
//               --dry-run                     (list what would run, change nothing)
// Lock:         CREWHUB_ONLY=staging refuses every other target, whatever the arguments say.
//               .github/workflows/staging.yml sets it so that workflow can never reach prod.

import { readdir, readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PROJECTS = { staging: 'jvwzybnmdsnmrefdjaaj', prod: 'oghbznqrrsslqutkgsaz' };
const TOKEN = process.env.SUPABASE_ACCESS_TOKEN;

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const onlyIdx = args.indexOf('--only');
const targets = onlyIdx >= 0 ? [args[onlyIdx + 1]] : ['staging', 'prod'];

if (!TOKEN) { console.error('SUPABASE_ACCESS_TOKEN is not set.'); process.exit(1); }
for (const t of targets) if (!PROJECTS[t]) { console.error(`Unknown target: ${t}`); process.exit(1); }
const lock = process.env.CREWHUB_ONLY;
if (lock && targets.some((t) => t !== lock)) {
  console.error(`CREWHUB_ONLY=${lock}: refusing to touch ${targets.filter((t) => t !== lock).join(', ')}.`);
  process.exit(1);
}

// Run SQL on a project. Returns the rows of the last statement.
async function query(ref, sql) {
  const res = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: sql }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 500)}`);
  return text ? JSON.parse(text) : [];
}

async function applied(ref) {
  // Before 0004 exists the table is missing: treat as "nothing recorded".
  const exists = await query(ref, "select to_regclass('public._crewhub_migrations') is not null as ok");
  if (!exists[0]?.ok) return new Set();
  const rows = await query(ref, 'select name from public._crewhub_migrations');
  return new Set(rows.map((r) => r.name));
}

async function rlsTest(ref, name) {
  const sql = await readFile(join(ROOT, 'supabase/tests/rls.sql'), 'utf8');
  const rows = await query(ref, sql);
  if (!JSON.stringify(rows).includes('RLS OK')) {
    throw new Error(`RLS test did not print "RLS OK" on ${name}: ${JSON.stringify(rows).slice(0, 300)}`);
  }
  console.log(`  RLS OK on ${name}`);
}

async function run(target) {
  const ref = PROJECTS[target];
  const files = (await readdir(join(ROOT, 'supabase/migrations'))).filter((f) => f.endsWith('.sql')).sort();
  const done = await applied(ref);
  // Projects set up by hand before 0004: 0001–0003 are already there.
  if (done.size === 0) ['0001_core.sql', '0002_seed_owner.sql', '0003_grants.sql'].forEach((f) => done.add(f));
  const todo = files.filter((f) => !done.has(f));

  console.log(`${target} (${ref}): ${todo.length ? 'to apply: ' + todo.join(', ') : 'up to date'}`);
  if (dryRun) return;
  for (const f of todo) {
    const sql = await readFile(join(ROOT, 'supabase/migrations', f), 'utf8');
    await query(ref, sql);
    await query(ref, `insert into public._crewhub_migrations (name) values ('${f.replace(/'/g, "''")}') on conflict do nothing`);
    console.log(`  applied ${f}`);
  }
  await rlsTest(ref, target);
  await setFunctionsUrl(ref);
}

// 0008's schedule calls Edge Functions at app_config('functions_url'). Not a secret: it is
// the project's public functions address, set here so pg_cron knows where to post.
async function setFunctionsUrl(ref) {
  const exists = await query(ref, "select to_regclass('public.app_config') is not null as ok");
  if (!exists[0]?.ok) return;
  await query(ref, `insert into public.app_config (key, value) values ('functions_url', 'https://${ref}.supabase.co/functions/v1')
    on conflict (key) do update set value = excluded.value, updated_at = now()`);
}

try {
  for (const t of targets) await run(t);
  console.log('Done.');
} catch (err) {
  console.error(`FAILED: ${err.message}`);
  process.exit(1);
}
