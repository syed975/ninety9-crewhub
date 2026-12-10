#!/usr/bin/env node
// Nightly CrewHub digest for the brain: Logs/crewhub/<YYYY-MM-DD>.md (Central date).
// Counts only. NO pay, NO client prices, ever.
// Reads PROD through the Supabase Management API. Tables that don't exist yet are skipped.
// Run locally: SUPABASE_ACCESS_TOKEN=... BRAIN_DIR=/path/to/ninety9-brain node scripts/brain-digest.mjs

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const REF = 'oghbznqrrsslqutkgsaz';
const TOKEN = process.env.SUPABASE_ACCESS_TOKEN;
const BRAIN_DIR = process.env.BRAIN_DIR || 'brain';
if (!TOKEN) { console.error('SUPABASE_ACCESS_TOKEN is not set.'); process.exit(1); }

async function query(sql) {
  const res = await fetch(`https://api.supabase.com/v1/projects/${REF}/database/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: sql }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : [];
}

async function tableExists(name) {
  const r = await query(`select to_regclass('public.${name}') is not null as ok`);
  return !!r[0]?.ok;
}

// "Today" in Central time, as a date and as a SQL range.
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date());
const TODAY_SQL = `(now() at time zone 'America/Chicago')::date`;

const lines = [`# CrewHub digest, ${today}`, ''];

async function section(title, table, sql, render) {
  if (!(await tableExists(table))) { lines.push(`- ${title}: not built yet`); return; }
  try { lines.push(render(await query(sql))); }
  catch (e) { lines.push(`- ${title}: error (${e.message.slice(0, 80)})`); }
}

await section('Tickets', 'tickets', `
  select
    count(*) filter (where (created_at at time zone 'America/Chicago')::date = ${TODAY_SQL}) as new_today,
    count(*) filter (where status = 'grabbed' and (grabbed_at at time zone 'America/Chicago')::date = ${TODAY_SQL}) as grabbed_today,
    count(*) filter (where status = 'done' and (updated_at at time zone 'America/Chicago')::date = ${TODAY_SQL}) as done_today,
    count(*) filter (where status not in ('done','cancelled') and coalesce(due, day) < ${TODAY_SQL}) as late,
    count(*) filter (where status = 'open' and not coalesce(is_test, false)) as open_now
  from public.tickets`,
  ([r]) => `- Tickets: ${r.new_today} new, ${r.grabbed_today} grabbed, ${r.done_today} done today; ${r.open_now} open, ${r.late} late`);

await section('Inactive', 'people', `
  select name from public.people
  where active and (last_seen_at is null or last_seen_at < now() - interval '7 days')
  order by name`,
  (rows) => `- Inactive 7+ days: ${rows.length ? rows.map((r) => r.name).join(', ') : 'none'}`);

await section('Sync errors', 'sync_log', `
  select count(*) as n from public.sync_log
  where level = 'error' and (created_at at time zone 'America/Chicago')::date = ${TODAY_SQL}`,
  ([r]) => `- Sync errors today: ${r.n}`);

lines.push('', '_Written by the CrewHub nightly digest (GitHub Actions). Counts only: no pay, no client prices._', '');

const dir = join(BRAIN_DIR, 'Logs', 'crewhub');
await mkdir(dir, { recursive: true });
await writeFile(join(dir, `${today}.md`), lines.join('\n'));
console.log(lines.join('\n'));
