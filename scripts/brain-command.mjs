// The Command in Slate parts of the brain snapshot (0034), added to brain_snapshot.data.cc by
// scripts/brain-snapshot.mjs. Read-only: nothing here writes files. These are the files the
// Chief of Staff already keeps for the old Command Center page:
//
//   retainers  .tools/dash_inputs.json → retainers   {client, monthly_now, monthly_jan, status, since, note}
//   channels   .tools/dash_inputs.json → channels    rows of the latest date only
//   savings    .tools/dash_inputs.json → work, builds, work_rates (same maths as build_dashboard_data.py)
//   board      .tools/dash_inputs.json → tasks owned by Claude, with status doing / todo / done
//   weather    .tools/weather.json                    Frisco, {date, high, low, rain, cond}
//   brainmap   every .md note in the vault (same groups and rules as .tools/build_3d_map.py)
//
// Every list is checked and trimmed here so a bad row in the brain can't break the app.
import { readFile, readdir } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const str = (v, n = 200) => (v == null || v === '' ? null : String(v).replace(/\s+/g, ' ').trim().slice(0, n));
const day = (v) => (/^\d{4}-\d{2}-\d{2}/.test(String(v ?? '')) ? String(v).slice(0, 10) : null);
const arr = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);

export function retainersFrom(inputs) {
  return arr(inputs?.retainers).filter((r) => str(r.client)).slice(0, 50).map((r) => ({
    client: str(r.client, 80), monthly_now: num(r.monthly_now), monthly_jan: num(r.monthly_jan),
    status: str(r.status, 40), since: day(r.since), note: str(r.note, 200),
  }));
}

/** Only the latest day's rows (the old page showed "today"). */
export function channelsFrom(inputs) {
  const rows = arr(inputs?.channels).filter((c) => str(c.channel) && day(c.date));
  const last = rows.reduce((m, c) => (day(c.date) > m ? day(c.date) : m), '');
  return {
    day: last || null,
    rows: rows.filter((c) => day(c.date) === last).slice(0, 30).map((c) => ({
      channel: str(c.channel, 60), owner: str(c.owner, 60), leads: num(c.leads), quotes: num(c.quotes), replies: num(c.replies),
      bookings: num(c.bookings), quoted: num(c.quoted), booked: num(c.booked), spend: num(c.spend),
    })),
  };
}

/** Port of build_dashboard_data.py's savings rows, then the totals the old page's calcs made. */
export function savingsFrom(inputs) {
  const r = { daily_low: 20, daily_high: 25, build_low: 50, build_high: 75, ...(inputs?.work_rates ?? {}) };
  const round2 = (x) => Math.round(x * 100) / 100;
  const daily = arr(inputs?.work).filter((w) => day(w.date) && str(w.work)).map((w) => {
    const h = round2(num(w.units) * num(w.minutes_each) / 60);
    return { date: day(w.date), work: str(w.work, 120), owner: str(w.owner, 60) ?? '', units: num(w.units), unit: str(w.unit, 30) ?? '',
      hours: h, low: Math.round(h * num(r.daily_low)), high: Math.round(h * num(r.daily_high)) };
  });
  const builds = arr(inputs?.builds).filter((b) => str(b.work)).map((b) => ({
    hours: num(b.hours), low: Math.round(num(b.hours) * num(r.build_low)), high: Math.round(num(b.hours) * num(r.build_high)) }));
  const last = daily.reduce((m, x) => (x.date > m ? x.date : m), '');
  const dayRows = daily.filter((x) => x.date === last);
  const monRows = daily.filter((x) => x.date.slice(0, 7) === last.slice(0, 7));
  const sum = (rows, k) => rows.reduce((a, x) => a + x[k], 0);
  const h1 = (x) => Math.round(x * 10) / 10;
  return {
    day: last || null,
    day_hours: h1(sum(dayRows, 'hours')), day_low: sum(dayRows, 'low'), day_high: sum(dayRows, 'high'),
    month_hours: h1(sum(monRows, 'hours')), month_low: sum(monRows, 'low'), month_high: sum(monRows, 'high'),
    build_hours: h1(sum(builds, 'hours')), build_low: sum(builds, 'low'), build_high: sum(builds, 'high'),
    work: dayRows.sort((a, b) => b.hours - a.hours).slice(0, 30).map(({ date, ...w }) => w),
  };
}

/** Claude's board: dash_inputs tasks owned by Claude with their status (done = last 12). */
export function boardFrom(inputs) {
  const rows = arr(inputs?.tasks).filter((t) => /^claude$/i.test(String(t.owner ?? '')) && str(t.title));
  const status = (s) => (s === 'doing' || s === 'done' ? s : 'todo');
  const out = rows.map((t, i) => ({
    key: 'task:' + (t.id ? String(t.id) : 'c' + i), title: str(t.title, 200), detail: str(t.note ?? t.why, 300),
    owner: 'Claude', link: /^https:\/\//.test(String(t.link ?? '')) ? String(t.link) : null, status: status(t.status),
    at: str(t.at ?? t.done_at, 40), order: num(t.order),
  }));
  const done = out.filter((t) => t.status === 'done').sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 12);
  return [...out.filter((t) => t.status !== 'done').sort((a, b) => a.order - b.order), ...done].map(({ at, order, ...t }) => t);
}

export function weatherFrom(rows) {
  return arr(rows).filter((w) => day(w.date)).slice(0, 14).map((w) => ({
    date: day(w.date), high: num(w.high), low: num(w.low), rain: num(w.rain), cond: str(w.cond, 30) ?? '' }));
}

// ---------------------------------------------------------------- brain map

// Same groups and colors as .tools/build_3d_map.py.
const GROUPS = {
  hub: ['Home', '#E8B23A'], role: ['Chats', '#4C8DF0'], client: ['Clients', '#E0578C'], crew: ['Crew', '#D69A3A'],
  channel: ['Channels', '#25B8AE'], handoff: ['Open handoffs', '#F06A3F'], done: ['Done handoffs', '#7A5A4E'],
  ops: ['Today & numbers', '#38B877'], ref: ['Rules & reference', '#9A6BE0'], log: ['Logs', '#8A93A3'], other: ['Other', '#B8BEC8'],
};
function group(p, fm) {
  const b = p.split('/').pop().slice(0, -3);
  if (['Dashboard', 'Syed', '00 Ops Hub'].includes(b)) return 'hub';
  if (p.startsWith('Roles/') || b === 'Roles') return 'role';
  if (p.startsWith('Clients/') || b === 'Clients') return 'client';
  if (p.startsWith('Crew/') || b === 'Crew') return 'crew';
  if (p.startsWith('Channels/') || b === 'Channels') return 'channel';
  if (p.startsWith('Handoffs/')) return isClosed(fm.status) ? 'done' : 'handoff';
  if (p.startsWith('Logs/')) return 'log';
  if (['Today', 'Scoreboard', 'Decisions'].includes(b)) return 'ops';
  if (['Rules', 'Prices', 'Notion map'].includes(b) || p.startsWith('Admin/')) return 'ref';
  return 'other';
}

/** Handoff status that counts as finished: done (also "done (sent 12/24)"), closed, superseded.
 *  Same as CLOSED in .tools/build_3d_map.py. Used for the map groups and the Office handoff list. */
export const isClosed = (status) => /^(done|closed|superseded)\b/i.test(String(status ?? '').trim());

// The map is the biggest part of the snapshot and the brain grows every day (12/29: 1,400 notes,
// 790 KB, which pushed the snapshot past its 900 KB guard and failed brain-sync every run).
// Over this budget, trimBrainMap() first blanks the preview text of done handoffs and logs,
// then drops done handoffs, oldest first. Open handoffs, roles, clients etc. always stay.
export const BRAINMAP_BUDGET = 450_000;
const MAX_FILES = 2500;

async function mdFiles(root, dir = root, out = []) {
  let entries = [];
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.name.startsWith('.') || e.name === 'Templates' || e.name === 'node_modules') continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) await mdFiles(root, p, out);
    else if (e.name.endsWith('.md')) out.push(relative(root, p).split(sep).join('/'));
  }
  return out;
}

/** Nodes (one per note), [source, target] wiki links, open-handoff age and the 48 h "stuck" flag. */
export async function brainMapFrom(brain, now, today) {
  // Cap the file count, but cut done handoffs and old logs (sorted oldest first) before anything else.
  let files = (await mdFiles(brain)).sort();
  if (files.length > MAX_FILES) {
    const extra = (p) => p.startsWith('Logs/') || p.startsWith('Handoffs/');
    const keep = files.filter((p) => !extra(p));
    files = [...keep, ...files.filter(extra).slice(-(MAX_FILES - keep.length))].sort().slice(0, MAX_FILES);
  }
  if (!files.length) return null;
  const notes = new Map();
  for (const p of files) { try { notes.set(p, await readFile(join(brain, p), 'utf8')); } catch { /* skip */ } }
  const byBase = new Map();
  for (const p of notes.keys()) { const b = p.split('/').pop().slice(0, -3).toLowerCase(); byBase.set(b, [...(byBase.get(b) ?? []), p]); }
  const resolve = (t) => {
    t = t.split('|')[0].split('#')[0].trim();
    if (!t) return null;
    const k = t.endsWith('.md') ? t : t + '.md';
    if (notes.has(k)) return k;
    const c = byBase.get(t.split('/').pop().toLowerCase()) ?? [];
    return c.length === 1 ? c[0] : null;
  };
  const nodes = [];
  const edges = [];
  const seen = new Set();
  for (const [p, s] of notes) {
    const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(s);
    const fm = {};
    if (m) for (const line of m[1].split(/\r?\n/)) { const i = line.indexOf(':'); if (i > 0) fm[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }
    const body = m ? s.slice(m[0].length) : s;
    for (const [, t] of s.matchAll(/\[\[([^\]]+)\]\]/g)) {
      const r = resolve(t);
      if (r && r !== p && !seen.has(p + '\n' + r)) { seen.add(p + '\n' + r); edges.push([p, r]); }
    }
    const text = body.replace(/!\[\[[^\]]*\]\]/g, '').replace(/\[\[([^\]|]+\|)?([^\]]+)\]\]/g, (_, a, b) => b.split('/').pop())
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[#*`>|]/g, '').replace(/\s+/g, ' ').trim();
    const name = p.split('/').pop().slice(0, -3);
    const h = /^# (.+)$/m.exec(body);
    const g = group(p, fm);
    const opened = g === 'handoff' ? /^Handoffs\/(\d{4}-\d{2}-\d{2})/.exec(p)?.[1] : null;
    const age = opened ? Math.max(0, Math.round((Date.parse(today) - Date.parse(opened)) / 36e5)) : null;
    nodes.push({
      id: p, name, head: (h ? h[1].trim() : name).slice(0, 160), g, text: text.slice(0, 200),
      stuck: age !== null && age > 48, age_h: age,
      to: fm.to || null, from: fm.from || null, status: fm.status || null, due: day(fm.due),
    });
  }
  return trimBrainMap({
    built: now.toISOString(),
    notes: nodes.length, links: edges.length,
    stuck: nodes.filter((n) => n.stuck).length, open: nodes.filter((n) => n.g === 'handoff').length,
    groups: Object.fromEntries(Object.entries(GROUPS).map(([k, [label, color]]) => [k, { label, color }])),
    nodes, edges,
    github: 'https://github.com/syed975/ninety9-brain/blob/main/',
    vault: 'Ninety9 Brain',
  });
}

/**
 * Shrinks a map that is over `budget` bytes of JSON (see BRAINMAP_BUDGET). Returns the same object.
 * @template T
 * @param {T} bm
 * @returns {T}
 */
export function trimBrainMap(bm, budget = BRAINMAP_BUDGET) {
  const size = () => JSON.stringify(bm).length;
  if (size() <= budget) return bm;
  for (const n of bm.nodes) if (n.g === 'done' || n.g === 'log') n.text = '';
  if (size() <= budget) return bm;
  // Done handoffs by file name = by date, oldest first. Drop in steps of 25, then fix edges and counts.
  const done = bm.nodes.filter((n) => n.g === 'done').map((n) => n.id).sort();
  const gone = new Set();
  while (done.length && size() > budget) {
    for (const id of done.splice(0, 25)) gone.add(id);
    bm.nodes = bm.nodes.filter((n) => !gone.has(n.id));
    bm.edges = bm.edges.filter(([a, b]) => !gone.has(a) && !gone.has(b));
  }
  bm.notes = bm.nodes.length;
  bm.links = bm.edges.length;
  return bm;
}

/** Everything above, as snapshot.cc. */
export async function commandParts(brain, inputs, now, today) {
  let weather = [];
  try { weather = JSON.parse(await readFile(join(brain, '.tools', 'weather.json'), 'utf8')); } catch { /* none yet */ }
  return {
    retainers: retainersFrom(inputs),
    channels: channelsFrom(inputs),
    savings: savingsFrom(inputs),
    board: boardFrom(inputs),
    weather: weatherFrom(weather),
    brainmap: await brainMapFrom(brain, now, today),
  };
}

/** Problems with snapshot.cc (empty = fine). An old snapshot without cc is fine too. */
export function validateCommand(cc) {
  if (cc === undefined) return [];
  const bad = [];
  if (!cc || typeof cc !== 'object') return ['cc is not an object'];
  for (const k of ['retainers', 'board', 'weather']) if (!Array.isArray(cc[k])) bad.push(`cc.${k} is not a list`);
  if (!cc.channels || !Array.isArray(cc.channels.rows)) bad.push('cc.channels.rows');
  if (!cc.savings || !Array.isArray(cc.savings.work)) bad.push('cc.savings.work');
  if (cc.brainmap !== null && (!cc.brainmap || !Array.isArray(cc.brainmap.nodes) || !Array.isArray(cc.brainmap.edges))) bad.push('cc.brainmap');
  return bad;
}
