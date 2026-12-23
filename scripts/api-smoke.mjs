#!/usr/bin/env node
// API smoke test: runs every PostgREST query the app and the Edge Functions make
// against a real Supabase project, so schema problems show up before production.
// Catches what the local-Postgres RLS test can't see, e.g. PGRST201 "more than one
// relationship was found" on an embed (#19), PGRST200 missing relationship, 42703
// missing column, and RPCs that were renamed or lost an argument.
//
// How it works:
//   1. Scans src/**/*.ts and supabase/functions/**/*.ts for supabase-js chains:
//      .from('<table>') ... .select('<columns>')  and  .rpc('<name>', { args }).
//   2. For each table + select pair: GET /rest/v1/<table>?select=<columns>&limit=1.
//      GET is read-only. Rows are never printed.
//   3. For each rpc: checks the function and its argument names exist in PostgREST's
//      schema (the OpenAPI document at /rest/v1/). Functions in READ_ONLY_RPCS are also
//      called with GET, which PostgREST runs in a read-only transaction.
//
// Run:  SUPABASE_ACCESS_TOKEN=... node scripts/api-smoke.mjs            (staging)
//       node scripts/api-smoke.mjs --list                                (offline: print what would be checked)
// The service_role key is fetched at runtime from the Management API and never printed.

import { readdir, readFile } from 'node:fs/promises';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PROJECTS = { staging: 'jvwzybnmdsnmrefdjaaj', prod: 'oghbznqrrsslqutkgsaz' };
const SCAN_DIRS = ['src', 'supabase/functions'];

// Queries the scanner can't see (table or select built at runtime). Add them here by hand.
// Shape: { table: 'people', select: 'id, name', where: 'why it is dynamic' }
const EXTRA_SELECTS = [
  { table: 'crew_tasks', select: 'id, title, note, person_id, due, status, done_at, created_by, created_at, needs_folder, who:people!crew_tasks_person_id_fkey(name)', where: 'src/lib/tasks.ts COLS (0036)' },
];

// RPCs that are safe to call: stable, no side effects, and fine with no signed-in user.
// Value = sample arguments, matching what the app passes.
const READ_ONLY_RPCS = {
  team_list: {},
  team_board: {},
  team_schedule: { days: 7 },
  crew_workload: { days: 7 },
  gear_board: {},
  unclaimed_names: {},
  my_claim: {},
  my_pay_summary: { month: new Date().toISOString().slice(0, 8) + '01' },
  slack_invite_link: {},
  // 0020: shoot pages and Schedule (stable; return nothing without a signed-in person)
  schedule_shoots: { from_day: new Date().toISOString().slice(0, 10), to_day: new Date().toISOString().slice(0, 10) },
  who_is_free: { on_day: new Date().toISOString().slice(0, 10) },
  my_offers: {},
  shoot_page: { shoot: '00000000-0000-0000-0000-000000000000' },
  // 0022 time and pay: own rows only (or 0 / nothing when not signed in)
  my_week: { week_start: '2001-01-01' },
  my_pay_statements: {},
  payroll_ready_count: {},
  team_cards: {},
  team_person_shoots: { pid: '00000000-0000-0000-0000-000000000000', days: 30 },
  onboarding_progress: {},
  // 0027 global search: security invoker; returns nothing without a signed-in person
  search_all: { q: 'test', lim: 8 },
  // 0035 MEGA folders: stable; nothing without a signed-in person
  shoot_folder: { shoot: '00000000-0000-0000-0000-000000000000' },
  // 0036: stable; nothing without a signed-in person
  task_folders: {},
  my_footage_folders: {},
  // 0043 MEGA share: stable; nothing without a signed-in person
  mega_me: {},
  mega_share_todo: {},
  // 0049 onboarding asks: stable; owner only, nothing without a signed-in person
  onboarding_asks: {},
  // 0029 Schedule lanes: owner/partner only; nothing without a signed-in person
  schedule_lanes: { from_day: new Date().toISOString().slice(0, 10), to_day: new Date().toISOString().slice(0, 10) },
  // 0028 edit board + gear: stable; return nothing without a signed-in person
  edit_board: { days: 30 },
  gear_desk: {},
  gear_shoots: {},
  // 0030 Home: one jsonb for the caller; null without a signed-in person
  home_dashboard: {},
  // 0032 hubs: counts for the caller; null without a signed-in person
  hub_counts: {},
  // 0034 Command in Slate: owner only; null without a signed-in person
  command_center: {},
  // 0048 job brief: stable; null / [] without a signed-in person
  // Sent as a GET query string: null would arrive as the text "null" and [] as "", so leave
  // grp out (it has a default) and write the empty uuid[] as a Postgres array literal.
  job_brief: { shoot: '00000000-0000-0000-0000-000000000000' },
  ticket_briefs: { ids: '{}' },
  home_briefs: {},
  // 0051 lead notes: owner only; null without a signed-in person
  lead_notes: { shoot: '00000000-0000-0000-0000-000000000000' },
  // 0054 agent feed + remote v2: owner only; null / [] without a signed-in person
  agent_feed: {},
  feed_needs: {},
  remote_panel: {},
  // 0065 cockpit: stable; owner only, null without a signed-in person
  cockpit_panel: {},
  cockpit_view: {}, // 0071: cockpit_panel + money_booked + Today strip; null without the owner
  leads_fresh: {},
  // 0057 pipeline: owner / partner only; null without a signed-in person
  pipeline_board: { filter: '{}' },
  pipeline_deal: { lead: 'smoke' },
  pipeline_stuck: {},
  // 0059 research, channels, agent queue, stage from tags: owner (research: + partner); null without a signed-in person
  research_stats: { days: 30 },
  stats_board: { p: '{"period":"month"}' }, // 0069: null without a signed-in owner or partner
  channel_rows: {},
  agent_queues: {},
  stage_tags_page: {},
  // 0082 Agents board: owner / partner; null without a signed-in person
  agent_board: {},
  agent_board_line: {},
  agent_detail: { agent: '00000000-0000-0000-0000-000000000000' },
};

// ---------- scanner ----------

async function walk(dir) {
  const out = [];
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules') out.push(...(await walk(p))); }
    else if (e.name.endsWith('.ts') && !e.name.endsWith('_test.ts') && !e.name.endsWith('.d.ts')) out.push(p);
  }
  return out;
}

// Skip spaces and comments from i. Returns the next index of real code.
function skipSpace(s, i) {
  for (;;) {
    while (i < s.length && /\s/.test(s[i])) i++;
    if (s.startsWith('//', i)) { while (i < s.length && s[i] !== '\n') i++; continue; }
    if (s.startsWith('/*', i)) { const e = s.indexOf('*/', i + 2); i = e < 0 ? s.length : e + 2; continue; }
    return i;
  }
}

// s[i] is '('. Returns { end, args } where end is the index after the matching ')'
// and args is the raw text of each top-level argument.
function readCall(s, i) {
  const args = [];
  let depth = 0, start = i + 1;
  for (; i < s.length; i++) {
    const c = s[i];
    if (c === "'" || c === '"' || c === '`') {
      for (i++; i < s.length && s[i] !== c; i++) if (s[i] === '\\') i++;
    } else if (s.startsWith('//', i)) { while (i < s.length && s[i] !== '\n') i++; }
    else if (s.startsWith('/*', i)) { i = s.indexOf('*/', i + 2) + 1; }
    else if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) {
      depth--;
      if (depth === 0) { args.push(s.slice(start, i).trim()); return { end: i + 1, args: args.filter(Boolean) }; }
    } else if (c === ',' && depth === 1) { args.push(s.slice(start, i).trim()); start = i + 1; }
  }
  return { end: s.length, args };
}

// '...' or "..." literal -> its text. Template literal without ${} too. Else null.
function literal(a) {
  const m = /^(['"`])([\s\S]*)\1$/.exec(a ?? '');
  if (!m || (m[1] === '`' && m[2].includes('${'))) return null;
  return m[2];
}

// Top-level keys of an object literal like "{ ticket: id, with_edit: withEdit, days }".
function objectKeys(a) {
  if (!a) return []; // no arguments
  if (!a.startsWith('{')) return null; // a variable: can't see the keys
  const inner = readCall('(' + a + ')', 0).args[0].slice(1, -1);
  return readCall('(' + inner + ')', 0).args.map((p) => /^['"]?([A-Za-z_$][\w$]*)/.exec(p)?.[1]).filter(Boolean);
}

const lineOf = (s, i) => s.slice(0, i).split('\n').length;

export async function extract() {
  const files = (await Promise.all(SCAN_DIRS.map((d) => walk(join(ROOT, d))))).flat().sort();
  const selects = [], rpcs = [], dynamic = [];
  for (const file of files) {
    const s = await readFile(file, 'utf8');
    const rel = relative(ROOT, file);
    for (const m of s.matchAll(/\.(from|rpc)\s*\(/g)) {
      // Skip examples inside // line comments (e.g. supabase.ts documents a chain in a comment).
      const lineStart = s.lastIndexOf('\n', m.index) + 1;
      if (/^\s*\/\//.test(s.slice(lineStart, m.index))) continue;
      const open = m.index + m[0].length - 1;
      const call = readCall(s, open);
      const at = `${rel}:${lineOf(s, m.index)}`;
      const name = literal(call.args[0]);
      if (m[1] === 'from') {
        // Array.from(...) and the like: the first argument isn't a string table name.
        if (name === null) { if (/^['"`]/.test(call.args[0] ?? '')) dynamic.push({ at, what: `.from(${call.args[0]})` }); continue; }
        // Walk the chain: .eq(...).order(...).select(...) ...
        let i = call.end;
        for (;;) {
          i = skipSpace(s, i);
          if (s[i] !== '.') break;
          const id = /^\.\s*([A-Za-z_$][\w$]*)\s*/.exec(s.slice(i, i + 80));
          if (!id || s[i + id[0].length] !== '(') break;
          const link = readCall(s, i + id[0].length);
          if (id[1] === 'select') {
            const cols = link.args.length ? literal(link.args[0]) : '*';
            if (cols === null) dynamic.push({ at, what: `.from('${name}').select(${link.args[0]})` });
            else selects.push({ table: name, select: cols, at });
          }
          i = link.end;
        }
      } else {
        if (name === null) { dynamic.push({ at, what: `.rpc(${call.args[0]})` }); continue; }
        rpcs.push({ name, args: objectKeys(call.args[1]), at });
      }
    }
  }
  for (const e of EXTRA_SELECTS) selects.push({ ...e, at: `hand list (${e.where})` });
  return { selects: dedupe(selects, (q) => `${q.table}?${squash(q.select)}`), rpcs: dedupe(rpcs, (r) => `${r.name}(${(r.args ?? ['?']).join(',')})`), dynamic };
}

// Same as supabase-js: drop whitespace outside double quotes.
function squash(sel) {
  let quoted = false;
  return [...sel].filter((c) => { if (c === '"') quoted = !quoted; return quoted || !/\s/.test(c); }).join('');
}

function dedupe(list, key) {
  const map = new Map();
  for (const x of list) {
    const k = key(x);
    if (map.has(k)) map.get(k).at.push(x.at); else map.set(k, { ...x, at: [x.at] });
  }
  return [...map.values()];
}

// ---------- checks ----------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function mgmt(token, path, init = {}) {
  const res = await fetch(`https://api.supabase.com/v1${path}`, {
    ...init, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
  });
  const text = await res.text();
  // Never echo a successful body: for api-keys it holds the keys.
  if (!res.ok) throw new Error(`Management API ${path.split('?')[0]}: HTTP ${res.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}

async function serviceKey(token, ref) {
  const keys = await mgmt(token, `/projects/${ref}/api-keys?reveal=true`);
  const k = keys.find((x) => x.name === 'service_role')?.api_key ?? keys.find((x) => x.type === 'secret')?.api_key;
  if (!k) throw new Error('No service_role or secret key returned for the project.');
  // GitHub Actions: hide it from every later log line.
  if (process.env.GITHUB_ACTIONS) console.log(`::add-mask::${k}`);
  return k;
}

function restHeaders(key) {
  const h = { apikey: key, Accept: 'application/json' };
  if (key.startsWith('eyJ')) h.Authorization = `Bearer ${key}`; // legacy JWT keys; new sb_secret_ keys go in apikey only
  return h;
}

// Short error text from a PostgREST error body. Never the rows.
function pgrstError(status, text) {
  try {
    const e = JSON.parse(text);
    return [e.code, e.message, e.hint, e.details].filter(Boolean).join(' | ').slice(0, 400) || `HTTP ${status}`;
  } catch { return `HTTP ${status} ${text.slice(0, 200)}`; }
}

async function checkSelect(base, key, q) {
  const url = `${base}/rest/v1/${encodeURIComponent(q.table)}?${new URLSearchParams({ select: squash(q.select), limit: '1' })}`;
  const res = await fetch(url, { headers: restHeaders(key) });
  const text = await res.text();
  return res.ok ? null : pgrstError(res.status, text);
}

// Function name -> argument names, from PostgREST's OpenAPI document (its schema cache).
async function rpcCatalog(base, key, token, ref) {
  const res = await fetch(`${base}/rest/v1/`, { headers: { ...restHeaders(key), Accept: 'application/openapi+json' } });
  if (res.ok) {
    const doc = await res.json();
    const out = {};
    for (const [path, ops] of Object.entries(doc.paths ?? {})) {
      if (!path.startsWith('/rpc/')) continue;
      const props = ops.post?.parameters?.find((p) => p.in === 'body')?.schema?.properties;
      const query = (ops.get?.parameters ?? []).filter((p) => p.in === 'query').map((p) => p.name);
      out[path.slice(5)] = new Set([...Object.keys(props ?? {}), ...query]);
    }
    return { source: 'PostgREST OpenAPI', fns: out };
  }
  // OpenAPI turned off: fall back to the database catalog.
  const rows = await mgmt(token, `/projects/${ref}/database/query`, {
    method: 'POST',
    body: JSON.stringify({ query: "select p.proname as name, coalesce(p.proargnames, '{}') as args from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'" }),
  });
  const out = {};
  for (const r of rows) {
    const args = Array.isArray(r.args) ? r.args : String(r.args).replace(/[{}]/g, '').split(',').filter(Boolean);
    out[r.name] = new Set([...(out[r.name] ?? []), ...args]);
  }
  return { source: `pg_proc (OpenAPI gave HTTP ${res.status})`, fns: out };
}

async function checkRpc(base, key, catalog, r) {
  const fn = catalog.fns[r.name];
  if (!fn) return { status: 'FAIL', note: 'function not found in schema' };
  const missing = (r.args ?? []).filter((a) => !fn.has(a));
  if (missing.length) return { status: 'FAIL', note: `unknown argument(s): ${missing.join(', ')}` };
  if (!(r.name in READ_ONLY_RPCS)) return { status: 'ok', note: 'exists, not called' };
  const res = await fetch(`${base}/rest/v1/rpc/${r.name}?${new URLSearchParams(READ_ONLY_RPCS[r.name])}`, { headers: restHeaders(key) });
  const text = await res.text();
  if (res.ok) return { status: 'ok', note: 'called read-only' };
  // 42501 = no EXECUTE for service_role. These functions are granted to signed-in users only
  // (on purpose), so this proves the function and its plan exist; the call itself is skipped.
  if (text.includes('42501')) return { status: 'ok', note: 'exists, signed-in users only' };
  return { status: 'FAIL', note: pgrstError(res.status, text) };
}

function table(rows) {
  const w = rows[0].map((_, c) => Math.min(70, Math.max(...rows.map((r) => String(r[c]).length))));
  const fmt = (r) => r.map((v, c) => { const s = String(v); return (s.length > w[c] ? s.slice(0, w[c] - 1) + '…' : s).padEnd(w[c]); }).join('  ').trimEnd();
  return [fmt(rows[0]), w.map((n) => '-'.repeat(n)).join('  '), ...rows.slice(1).map(fmt)].join('\n');
}

async function main() {
  const args = process.argv.slice(2);
  const { selects, rpcs, dynamic } = await extract();

  if (args.includes('--list')) {
    console.log(table([['table', 'select', 'used at'], ...selects.map((q) => [q.table, squash(q.select), q.at.join(', ')])]));
    console.log('');
    console.log(table([['rpc', 'args', 'call', 'used at'], ...rpcs.map((r) => [r.name, r.args ? r.args.join(',') : '(not checked)', r.name in READ_ONLY_RPCS ? 'read-only' : 'exists only', r.at.join(', ')])]));
    for (const d of dynamic) console.log(`dynamic, add to EXTRA_SELECTS by hand: ${d.what} at ${d.at}`);
    console.log(`\n${selects.length} selects, ${rpcs.length} rpcs, ${dynamic.length} dynamic`);
    if (!selects.length || !rpcs.length) { console.error('Scanner found nothing. It is broken.'); process.exit(1); }
    return;
  }

  const pi = args.indexOf('--project');
  const target = pi >= 0 ? args[pi + 1] : 'staging';
  const ref = PROJECTS[target];
  const token = process.env.SUPABASE_ACCESS_TOKEN;
  if (!ref) { console.error(`Unknown project: ${target}`); process.exit(1); }
  // Same lock as apply-migrations.mjs: staging.yml sets CREWHUB_ONLY=staging.
  if (process.env.CREWHUB_ONLY && target !== process.env.CREWHUB_ONLY) { console.error(`CREWHUB_ONLY=${process.env.CREWHUB_ONLY}: refusing ${target}.`); process.exit(1); }
  if (!token) { console.error('SUPABASE_ACCESS_TOKEN is not set.'); process.exit(1); }
  if (dynamic.length) console.log(`Note: ${dynamic.length} dynamic call(s) not checked: ${dynamic.map((d) => d.at).join(', ')}`);

  const base = `https://${ref}.supabase.co`;
  const key = await serviceKey(token, ref);
  // Migrations just ran: make sure PostgREST has the new schema loaded.
  const reload = () => mgmt(token, `/projects/${ref}/database/query`, { method: 'POST', body: JSON.stringify({ query: "notify pgrst, 'reload schema'" }) });
  await reload();
  await sleep(3000);

  const run = async () => {
    const out = [];
    for (const q of selects) out.push(['select', q.table, squash(q.select), (await checkSelect(base, key, q)) ?? 'ok', q.at[0]]);
    const catalog = await rpcCatalog(base, key, token, ref);
    for (const r of rpcs) {
      const c = await checkRpc(base, key, catalog, r);
      out.push(['rpc', r.name, r.args ? r.args.join(',') : '', c.status === 'ok' ? `ok (${c.note})` : c.note, r.at[0]]);
    }
    return { out, source: catalog.source };
  };
  let { out, source } = await run();
  const bad = (rows) => rows.filter((r) => !String(r[3]).startsWith('ok'));
  if (bad(out).length) {
    // One retry in case the schema reload was still in flight.
    console.log(`${bad(out).length} failure(s); reloading schema and retrying once in 10s...`);
    await reload();
    await sleep(10000);
    ({ out, source } = await run());
  }

  console.log(`\nAPI smoke on ${target} (${ref}), rpc schema from ${source}\n`);
  console.log(table([['kind', 'target', 'select / args', 'result', 'first use'], ...out]));
  const failures = bad(out);
  console.log(`\n${out.length} checked: ${selects.length} selects, ${rpcs.length} rpcs. ${failures.length} failed.`);
  if (failures.length) {
    console.log('\nFailures:');
    for (const f of failures) console.log(`  ${f[0]} ${f[1]} ${f[2]}\n    ${f[3]}\n    at ${f[4]}`);
    process.exit(1);
  }
  console.log('API smoke OK');
}

main().catch((err) => { console.error(`FAILED: ${err.message}`); process.exit(1); });
