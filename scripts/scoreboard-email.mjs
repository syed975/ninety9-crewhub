#!/usr/bin/env node
// Monday scoreboard email (Sales automations backlog item 4, handoff 12/11).
// Every Monday morning: last week's numbers to the main inbox, so no chat has to compile them.
//
//   * Slate numbers for last week (Mon–Sun, Central), read from PROD through the Supabase
//     Management API: leads in, replies, quotes, wins, $ booked, $ collected, lead spend
//     (st_deals = the Notion Leads mirror), shoots held / delivered, edits delivered.
//   * The brain's Scoreboard.md: the goal lines at the top and the newest day entry, as written.
//   * Sent with Resend (domain mail.ninety9studios.com) to SCOREBOARD_TO.
//
// The email carries money, so it goes only to the owner's inbox. Without RESEND_API_KEY or
// SCOREBOARD_TO it sends nothing and the log shows counts only (no money: the Actions log is
// visible to repo collaborators).
//
// Run locally (prints the whole email, sends nothing):
//   SUPABASE_ACCESS_TOKEN=... BRAIN_DIR=/path/to/ninety9-brain node scripts/scoreboard-email.mjs --dry

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export const SCOREBOARD_FILE = 'Scoreboard.md';
export const FROM = 'Slate <scoreboard@mail.ninety9studios.com>';
const DAY_HEADING = /^## (Mon|Tue|Wed|Thu|Fri|Sat|Sun)\w* \d{4}-\d{2}-\d{2}/;

// ---------------------------------------------------------------- dates

// Central-time date (YYYY-MM-DD) for a JS Date.
export function centralDate(d) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(d);
}

// Last full week, Monday to Sunday, before the Central date of `now`.
// Run on a Monday → the 7 days that just ended. Run any other day → the last finished week.
export function lastWeek(now = new Date()) {
  const today = new Date(`${centralDate(now)}T12:00:00Z`); // noon UTC: no DST edge
  const dow = (today.getUTCDay() + 6) % 7; // Mon = 0
  const mon = new Date(today); mon.setUTCDate(today.getUTCDate() - dow - 7);
  const sun = new Date(mon); sun.setUTCDate(mon.getUTCDate() + 6);
  const iso = (d) => d.toISOString().slice(0, 10);
  return { from: iso(mon), to: iso(sun) };
}

// "12/14" from "2026-12-14".
const md = (iso) => `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}`;

// ---------------------------------------------------------------- brain Scoreboard.md

// Goal lines (bold lines above the first ## heading) and the newest day entry, as written.
export function scoreboardFrom(text) {
  if (!text) return { goals: [], heading: null, body: [] };
  const lines = text.split('\n');
  const firstH2 = lines.findIndex((l) => l.startsWith('## '));
  const top = firstH2 < 0 ? lines : lines.slice(0, firstH2);
  const goals = top.filter((l) => l.trim().startsWith('**')).map((l) => l.replace(/\*\*/g, '').trim());
  const i = lines.findIndex((l) => DAY_HEADING.test(l));
  if (i < 0) return { goals, heading: null, body: [] };
  const end = lines.findIndex((l, j) => j > i && l.startsWith('## '));
  const body = lines.slice(i + 1, end < 0 ? undefined : end).map((l) => l.trim()).filter(Boolean);
  return { goals, heading: lines[i].slice(3).trim(), body };
}

// ---------------------------------------------------------------- the email

const usd = (n) => `$${Math.round(Number(n) || 0).toLocaleString('en-US')}`;

// s = Slate numbers (see SLATE_SQL), b = scoreboardFrom(...). Plain text, no HTML.
export function buildEmail(week, s, b, { money = true } = {}) {
  const out = [];
  out.push(`Week of ${md(week.from)} to ${md(week.to)}`, '');
  if (b.goals.length) { out.push('Goals', ...b.goals.map((g) => `- ${g}`), ''); }
  if (s) {
    out.push('Sales (Notion Leads)');
    out.push(`- Leads in: ${s.leads}`);
    out.push(`- Replies: ${s.replied}`);
    out.push(`- Quotes: ${s.quoted}`);
    out.push(`- Won: ${s.won}${money ? ` (${usd(s.booked)} booked)` : ''}`);
    out.push(`- Lost: ${s.lost}`);
    if (money) {
      out.push(`- Collected: ${usd(s.collected)}`);
      out.push(`- Lead spend: ${usd(s.lead_cost)}`);
    }
    out.push('', 'Work (Slate)');
    out.push(`- Shoots held: ${s.shoots_held}`);
    out.push(`- Shoots delivered: ${s.shoots_done}`);
    out.push(`- Edits delivered: ${s.edits_delivered}`);
    out.push(`- Shoots booked next 7 days: ${s.shoots_next}`);
    out.push('');
  } else {
    out.push('Slate numbers: not available this week.', '');
  }
  if (b.heading) {
    out.push(`Latest scoreboard entry (${b.heading})`);
    out.push(...(money ? b.body : ['(left out of this log: it has money)']));
  }
  const subject = `Scoreboard, week of ${md(week.from)}`;
  return { subject, text: out.join('\n').trimEnd() + '\n' };
}

// One row. Days are Central. is_test rows are left out where the table has the flag.
export function slateSql(week) {
  const t0 = `'${week.from}'::date::timestamp at time zone 'America/Chicago'`;
  const t1 = `('${week.to}'::date + 1)::timestamp at time zone 'America/Chicago'`;
  return `
    with d as (select * from public.st_deals()),
    w as (select ${t0} as t0, ${t1} as t1, '${week.from}'::date as d0, '${week.to}'::date as d1)
    select
      (select count(*) from d, w where d.came_at >= w.t0 and d.came_at < w.t1)::int as leads,
      (select count(*) from d, w where d.replied and d.came_at >= w.t0 and d.came_at < w.t1)::int as replied,
      (select count(*) from d, w where d.quoted_at >= w.t0 and d.quoted_at < w.t1)::int as quoted,
      (select count(*) from d, w where d.won_at >= w.t0 and d.won_at < w.t1)::int as won,
      (select count(*) from d, w where d.lost_at >= w.t0 and d.lost_at < w.t1)::int as lost,
      (select coalesce(sum(d.value), 0) from d, w where d.won_at >= w.t0 and d.won_at < w.t1) as booked,
      (select coalesce(sum(d.collected), 0) from d, w where d.paid_on between w.d0 and w.d1) as collected,
      (select coalesce(sum(d.lead_cost), 0) from d, w where d.came_at >= w.t0 and d.came_at < w.t1) as lead_cost,
      (select count(*) from public.shoots s, w where s.status <> 'cancelled' and s.day between w.d0 and w.d1)::int as shoots_held,
      (select count(*) from public.shoots s, w where s.status = 'done' and s.updated_at >= w.t0 and s.updated_at < w.t1)::int as shoots_done,
      (select count(*) from public.tickets t, w where t.part in ('edit', 'design') and not t.is_test and t.status <> 'cancelled'
         and t.delivered_at >= w.t0 and t.delivered_at < w.t1)::int as edits_delivered,
      (select count(*) from public.shoots s, w where s.status = 'scheduled' and s.day between w.d1 + 1 and w.d1 + 7)::int as shoots_next`;
}

// ---------------------------------------------------------------- run

async function query(sql) {
  const res = await fetch('https://api.supabase.com/v1/projects/oghbznqrrsslqutkgsaz/database/query', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.SUPABASE_ACCESS_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: sql }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : [];
}

async function send({ subject, text }, to, key) {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: FROM, to: [to], subject, text }),
  });
  if (!res.ok) throw new Error(`Resend HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
}

async function main() {
  const dry = process.argv.includes('--dry');
  const { SUPABASE_ACCESS_TOKEN, RESEND_API_KEY, SCOREBOARD_TO, BRAIN_DIR = 'brain' } = process.env;
  const week = lastWeek();

  let slate = null;
  if (SUPABASE_ACCESS_TOKEN) {
    try { [slate] = await query(slateSql(week)); }
    catch (e) { console.error(`Slate numbers failed: ${e.message}`); }
  } else console.error('SUPABASE_ACCESS_TOKEN is not set: Slate numbers left out.');

  let board = scoreboardFrom('');
  try { board = scoreboardFrom(await readFile(join(BRAIN_DIR, SCOREBOARD_FILE), 'utf8')); }
  catch { console.error(`${SCOREBOARD_FILE} not found in ${BRAIN_DIR}.`); }

  const email = buildEmail(week, slate, board);
  if (dry) { console.log(`Subject: ${email.subject}\n\n${email.text}`); return; }

  // The log never shows money.
  console.log(buildEmail(week, slate, board, { money: false }).text);
  if (!RESEND_API_KEY || !SCOREBOARD_TO) {
    console.error('RESEND_API_KEY or SCOREBOARD_TO is not set: nothing sent.');
    process.exitCode = 1; // red run = Zuhayr sees it isn't set up
    return;
  }
  await send(email, SCOREBOARD_TO, RESEND_API_KEY);
  console.log('Sent.');
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
