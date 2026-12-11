#!/usr/bin/env node
// Mirror the brain's Pricing/price-book.json into the price_book table (one row, id = 1).
// The app reads prices from there; it never edits them. Run by .github/workflows/price-book.yml.
//
//   SUPABASE_ACCESS_TOKEN=... node scripts/price-book-sync.mjs --book brain/Pricing/price-book.json --sha <brain commit> --target staging
//   node scripts/price-book-sync.mjs --book ... --sha ... --dry-run      (print the SQL, send nothing)
//
// --target: staging (default), prod, or both. Uses the Management API SQL endpoint, like
// apply-migrations.mjs. The book is checked before anything is written: a broken file in the
// brain never replaces a good copy.
import { readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';

const PROJECTS = { staging: 'jvwzybnmdsnmrefdjaaj', prod: 'oghbznqrrsslqutkgsaz' };
const args = process.argv.slice(2);
const arg = (name, dflt) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : dflt; };
const dry = args.includes('--dry-run');
const bookPath = arg('book');
const sha = arg('sha', '');
const target = arg('target', 'staging');
const targets = target === 'both' ? ['staging', 'prod'] : [target];

function die(msg) { console.error(msg); process.exit(1); }
if (!bookPath) die('Missing --book <path to price-book.json>');
for (const t of targets) if (!PROJECTS[t]) die(`Unknown target: ${t} (staging, prod or both)`);
if (sha && !/^[0-9a-f]{7,40}$/.test(sha)) die('--sha must be a git commit hash');

// The parts src/lib/quote.ts needs. If any is missing, stop and keep yesterday's copy.
const book = JSON.parse(await readFile(bookPath, 'utf8'));
const NEED = ['costs', 'rules', 'event_rates', 'event_edit_hours_per_shoot_hour', 'addons', 'low_budget_package',
  'wedding', 'edit_only', 'packages', 'discounts', 'defaults'];
if (!book || typeof book !== 'object' || Array.isArray(book)) die('price-book.json is not a JSON object');
const missing = NEED.filter((k) => !book[k] || typeof book[k] !== 'object');
if (missing.length) die('price-book.json is missing: ' + missing.join(', '));

// Dollar-quoted JSON with a random tag that can't appear in the text.
const json = JSON.stringify(book);
let tag;
do tag = 'pb' + randomBytes(6).toString('hex'); while (json.includes(tag));
const q = (s) => `$${tag}$${s}$${tag}$`;
// The book and sha only change when the brain does; fetched_at moves on every run.
const sql = `insert into public.price_book (id, book, brain_sha, fetched_at)
values (1, ${q(json)}::jsonb, ${sha ? `'${sha}'` : 'null'}, now())
on conflict (id) do update set book = excluded.book, brain_sha = excluded.brain_sha, fetched_at = now();
select brain_sha, book ->> 'status' as status, fetched_at from public.price_book where id = 1;`;

if (dry) { console.log(sql); process.exit(0); }
const TOKEN = process.env.SUPABASE_ACCESS_TOKEN;
if (!TOKEN) die('SUPABASE_ACCESS_TOKEN is not set');

for (const t of targets) {
  const res = await fetch(`https://api.supabase.com/v1/projects/${PROJECTS[t]}/database/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: sql }),
  });
  const body = await res.text();
  if (!res.ok) die(`${t}: ${res.status} ${body.slice(0, 300)}`);
  console.log(`${t}: price book mirrored ${body.slice(0, 200)}`);
}
