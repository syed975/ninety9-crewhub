#!/usr/bin/env node
// Office sync CLI (0025), run by .github/workflows/brain-sync.yml hourly, 8 AM–11 PM Central.
// The work is in scripts/brain-sync-core.mjs (see its header). In short:
//   * the brain → brain_snapshot on the target database(s);
//   * Zuhayr's ticks/answers → the brain ONLY from prod (target "prod" or "both"). Target "staging"
//     (a test database) never writes anything to the brain.
//
//   SUPABASE_ACCESS_TOKEN=... node scripts/brain-sync.mjs --brain brain --sha <commit> --target staging --changed changed.txt
//   node scripts/brain-sync.mjs --brain ../ninety9-brain --dry-run       (build + check + print, send and write nothing)
//   ... --target both --remote-only --changed changed.txt   (F59: the light Remote sync only, remote-sync.yml)
import { writeFile } from 'node:fs/promises';
import { buildSnapshot, validateSnapshot } from './brain-snapshot.mjs';
import { plan, remoteOnce, syncOnce } from './brain-sync-core.mjs';
import { nodeGit } from './brain-branches.mjs';

const PROJECTS = { staging: 'jvwzybnmdsnmrefdjaaj', prod: 'oghbznqrrsslqutkgsaz' };
const args = process.argv.slice(2);
const arg = (name, dflt) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : dflt; };
const brain = arg('brain', 'brain');
const changedOut = arg('changed', '');
function die(msg) { console.error(msg); process.exit(1); }

if (args.includes('--dry-run')) {
  const snap = await buildSnapshot(brain);
  const bad = validateSnapshot(snap);
  if (bad.length) die('Snapshot shape is wrong:\n- ' + bad.join('\n- '));
  console.log(JSON.stringify(snap, null, 2).slice(0, 4000));
  process.exit(0);
}

const target = arg('target', 'staging');
try { plan(target); } catch (e) { die(e.message); }
const TOKEN = process.env.SUPABASE_ACCESS_TOKEN;
if (!TOKEN) die('SUPABASE_ACCESS_TOKEN is not set');

async function query(project, sql) {
  const res = await fetch(`https://api.supabase.com/v1/projects/${PROJECTS[project]}/database/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: sql }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${project}: HTTP ${res.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : [];
}

try {
  // git: read the claude/* branch tips the workflow fetched (runner files, 0067). Read only.
  const r = args.includes('--remote-only')
    ? await remoteOnce({ brain, target, query })
    : await syncOnce({ brain, sha: arg('sha', ''), target, query, git: nodeGit(brain) });
  if (changedOut) await writeFile(changedOut, r.changed.join('\n') + (r.changed.length ? '\n' : ''));
} catch (e) { die(e.message); }
