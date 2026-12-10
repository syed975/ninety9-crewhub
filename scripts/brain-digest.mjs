#!/usr/bin/env node
// Nightly CrewHub digest for the brain: Logs/crewhub/<YYYY-MM-DD>.md (Central date).
// Counts only. NO pay, NO client prices, ever.
// Also writes .tools/crewhub-links.json: one row per active CrewHub person, keyed to the
// brain's .tools/crew.json, so CrewHub, the brain and Slack share one ID per person.
// Reads PROD through the Supabase Management API. Tables that don't exist yet are skipped.
// Run locally: SUPABASE_ACCESS_TOKEN=... BRAIN_DIR=/path/to/ninety9-brain node scripts/brain-digest.mjs

import { mkdir, readFile, writeFile } from 'node:fs/promises';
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

// ---------------------------------------------------------------- crewhub-links.json
// Per active person: ids, role and yes/no flags only. NO emails, phones, Slack ids, rates or money.
// Lists active people with no row in crew.json under missing_from_crew_json; crew.json itself
// is owned by another chat and is never edited here.
async function crewLinks() {
  const hasCol = (await query(`select count(*)::int as n from information_schema.columns
    where table_schema = 'public' and table_name = 'people' and column_name in ('brain_key', 'notion_aliases')`))[0]?.n === 2;
  const rows = await query(`
    select id, name, role, auth_user_id is not null as signed_in, setup_done,
           slack_id is not null as slack_linked, notion_user,
           ${hasCol ? 'brain_key, notion_aliases' : 'null::text as brain_key, null::text[] as notion_aliases'}
      from public.people where active order by name`);

  let brainPeople = null; // null = crew.json not readable, so don't guess what's missing
  try {
    const crew = JSON.parse(await readFile(join(BRAIN_DIR, '.tools', 'crew.json'), 'utf8'));
    brainPeople = new Set((crew.rows ?? []).map((r) => String(r.person ?? '').trim().toLowerCase()).filter(Boolean));
  } catch (e) { console.error(`crew.json not read: ${e.message}`); }

  const people = rows.map((r) => {
    const tags = [...(r.notion_aliases ?? [])];
    // notion_user can hold a Notion email; only plain tags are listed.
    if (r.notion_user && !r.notion_user.includes('@') && !tags.some((t) => t.toLowerCase() === r.notion_user.toLowerCase())) tags.push(r.notion_user);
    return {
      person: r.brain_key || r.name,
      crewhub_id: r.id,
      role: r.role,
      signed_in: !!r.signed_in,
      setup_done: !!r.setup_done,
      slack_linked: !!r.slack_linked,
      notion_tags: tags,
      in_brain: brainPeople ? brainPeople.has(String(r.brain_key || r.name).trim().toLowerCase()) : null,
    };
  });
  return {
    as_of: new Date().toISOString(),
    note: 'Written nightly by CrewHub (scripts/brain-digest.mjs). person = crew.json person when linked. No contact details, no money.',
    people: people.map(({ in_brain, ...p }) => p),
    missing_from_crew_json: brainPeople ? people.filter((p) => !p.in_brain).map((p) => ({ name: p.person, crewhub_id: p.crewhub_id, role: p.role })) : null,
  };
}

try {
  const links = await crewLinks();
  await mkdir(join(BRAIN_DIR, '.tools'), { recursive: true });
  await writeFile(join(BRAIN_DIR, '.tools', 'crewhub-links.json'), JSON.stringify(links, null, 2) + '\n');
  const missing = links.missing_from_crew_json;
  lines.push(`- Not in the brain crew list: ${missing === null ? 'crew.json not read' : missing.length ? missing.map((m) => m.name).join(', ') : 'none'}`);
} catch (e) {
  lines.push(`- Crew links: error (${e.message.slice(0, 80)})`);
}

lines.push('', '_Written by the CrewHub nightly digest (GitHub Actions). Counts only: no pay, no client prices._', '');

const dir = join(BRAIN_DIR, 'Logs', 'crewhub');
await mkdir(dir, { recursive: true });
await writeFile(join(dir, `${today}.md`), lines.join('\n'));
console.log(lines.join('\n'));
